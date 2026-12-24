// 出站网址与上传内容的共享安全判定（M-I6 I6-06）。纯函数，不做 DNS，不碰网络。
// growth-ops（SSRF 服务）、crm-inquiries（出站 Webhook）、storage-and-media（预签名上传）都经这里调用，不各写一份。

import { createPdfCandidateBudget } from '../internal/pdf-candidate-budget.ts'
import { AppError } from './errors.ts'
import type { PdfSandboxNormalizerAdapter } from './pdf-normalizer.ts'

// ---------------------------------------------------------------- IP 判定

function isIPv4Text(s: string): boolean {
  return /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/.test(s)
}

/** 与 node:net 的 isIP 同义（core 不依赖 node 内建模块）：4、6 或 0 */
function isIP(s: string): 0 | 4 | 6 {
  if (isIPv4Text(s)) return 4
  if (s.includes(':') && parseIpv6Bytes(s)) return 6
  return 0
}

function isDisallowedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p))
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true
  const [a = 0, b = 0, c = 0, d = 0] = parts
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true // 链路本地与云元数据
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT（含阿里云元数据）
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true
  if (a === 192 && b === 88 && c === 99) return true // 6to4 中继任播（已废止）
  if (a === 198 && (b === 18 || b === 19 || b === 51)) return true
  if (a === 203 && b === 0 && c === 113) return true
  if (a === 168 && b === 63 && c === 129 && d === 16) return true // Azure WireServer
  if (a >= 224) return true // 多播、保留、广播
  return false
}

/** 把 IPv6 文本展开为 16 字节；无法解析返回 null */
function parseIpv6Bytes(text: string): Uint8Array | null {
  if (text.includes('%')) return null
  let head = text
  let tail4: number[] | null = null
  const lastColon = text.lastIndexOf(':')
  const maybeV4 = text.slice(lastColon + 1)
  if (maybeV4.includes('.')) {
    if (!isIPv4Text(maybeV4)) return null
    tail4 = maybeV4.split('.').map(Number)
    head = `${text.slice(0, lastColon + 1)}0:0`
  }
  const halves = head.split('::')
  if (halves.length > 2) return null
  const parseGroups = (s: string): number[] | null => {
    if (s === '') return []
    const out: number[] = []
    for (const g of s.split(':')) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null
      out.push(Number.parseInt(g, 16))
    }
    return out
  }
  const left = parseGroups(halves[0] ?? '')
  const right = halves.length === 2 ? parseGroups(halves[1] ?? '') : []
  if (!left || !right) return null
  let groups: number[]
  if (halves.length === 2) {
    const fill = 8 - left.length - right.length
    if (fill < 1) return null
    groups = [...left, ...new Array<number>(fill).fill(0), ...right]
  } else {
    groups = left
  }
  if (groups.length !== 8) return null
  const bytes = new Uint8Array(16)
  groups.forEach((g, i) => {
    bytes[i * 2] = g >> 8
    bytes[i * 2 + 1] = g & 0xff
  })
  if (tail4) for (const [i, v] of tail4.entries()) bytes[12 + i] = v
  return bytes
}

function embeddedV4Disallowed(bytes: Uint8Array, offset: number): boolean {
  return isDisallowedIpv4(`${bytes[offset]}.${bytes[offset + 1]}.${bytes[offset + 2]}.${bytes[offset + 3]}`)
}

/** 可选的 IP 安全判定配置（如运营商/VPC 自定义 NAT64 前缀） */
export interface IpSafetyOptions {
  /** 自定义 NAT64 IPv6 CIDR 前缀列表（例如 `['2001:67c:2b0::/96']`）；命中任意前缀的地址一律按 fail-closed 拒绝 */
  readonly nat64Prefixes?: readonly string[]
}

/** 解析 IPv6 CIDR 前缀；格式非法返回 null */
function parseIpv6Prefix(rawCidr: string): { readonly bytes: Uint8Array; readonly prefixLen: number } | null {
  const parts = String(rawCidr ?? '')
    .trim()
    .toLowerCase()
    .split('/')
  if (parts.length !== 2) return null
  const [addr, lenText] = parts
  if (!addr || !lenText || !/^\d{1,3}$/.test(lenText)) return null
  const prefixLen = Number(lenText)
  if (!Number.isInteger(prefixLen) || prefixLen < 0 || prefixLen > 128) return null
  const bytes = parseIpv6Bytes(addr)
  if (!bytes) return null
  return { bytes, prefixLen }
}

function matchesIpv6Prefix(ipBytes: Uint8Array, prefix: { readonly bytes: Uint8Array; readonly prefixLen: number }): boolean {
  const fullBytes = Math.floor(prefix.prefixLen / 8)
  for (let i = 0; i < fullBytes; i += 1) {
    if (ipBytes[i] !== prefix.bytes[i]) return false
  }
  const remBits = prefix.prefixLen % 8
  if (remBits === 0) return true
  const mask = (0xff << (8 - remBits)) & 0xff
  return ((ipBytes[fullBytes] ?? 0) & mask) === ((prefix.bytes[fullBytes] ?? 0) & mask)
}

/** 检查自定义 NAT64 前缀；若存在非法 CIDR 配置则按 fail-closed 返回 true */
function matchesConfiguredNat64Prefix(ipBytes: Uint8Array, nat64Prefixes?: readonly string[]): boolean {
  if (!nat64Prefixes || nat64Prefixes.length === 0) return false
  for (const rawCidr of nat64Prefixes) {
    const parsed = parseIpv6Prefix(rawCidr)
    if (!parsed) return true
    if (matchesIpv6Prefix(ipBytes, parsed)) return true
  }
  return false
}

/** 判断 IP 文本是否属于不许访问的地址（私网、回环、链路本地、元数据、保留、嵌入私网的 IPv6 写法、自定义 NAT64 前缀）；不是合法 IP 一律视为不许 */
export function isDisallowedIpAddress(rawIp: string, opts?: IpSafetyOptions): boolean {
  const ip = String(rawIp ?? '')
    .trim()
    .toLowerCase()
  const ver = isIP(ip)
  if (ver === 4) return isDisallowedIpv4(ip)
  if (ver !== 6) return true
  const b = parseIpv6Bytes(ip)
  if (!b) return true
  const first80Zero = b.slice(0, 10).every((x) => x === 0)
  if (first80Zero && b[10] === 0 && b[11] === 0) return true // ::/96：未指定、回环、IPv4 兼容
  if (first80Zero && b[10] === 0xff && b[11] === 0xff) return embeddedV4Disallowed(b, 12) // IPv4 映射
  // ::ffff:0:0/96 IPv4 转换地址（SIIT），不是公网可达目标
  if (b.slice(0, 8).every((x) => x === 0) && b[8] === 0xff && b[9] === 0xff && b[10] === 0 && b[11] === 0) return true
  // 64:ff9b::/96 NAT64；64:ff9b:1::/48 本地使用
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) {
    if (b.slice(4, 12).every((x) => x === 0)) return embeddedV4Disallowed(b, 12)
    return true
  }
  if (matchesConfiguredNat64Prefix(b, opts?.nat64Prefixes)) return true
  if (b[0] === 0x20 && b[1] === 0x02) return embeddedV4Disallowed(b, 2) // 6to4
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x00 && b[3] === 0x00) return true // Teredo
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return true // 文档段
  if (b[0] === 0x01 && b[1] === 0x00 && b.slice(2, 8).every((x) => x === 0)) return true // 100::/64 丢弃段
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x00 && b[3] === 0x02 && b[4] === 0x00 && b[5] === 0x00) return true // 2001:2::/48 基准测试
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x00 && ((b[3] ?? 0) & 0xf0) === 0x10) return true // 2001:10::/28 ORCHID
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x00 && ((b[3] ?? 0) & 0xf0) === 0x20) return true // 2001:20::/28 ORCHIDv2
  if (b[0] === 0x3f && b[1] === 0xff && ((b[2] ?? 0) & 0xf0) === 0x00) return true // 3fff::/20 文档段
  if (b[0] === 0x5f && b[1] === 0x00) return true // 5f00::/16 SRv6 SID
  const b0 = b[0] ?? 0
  const b1 = b[1] ?? 0
  if ((b0 & 0xfe) === 0xfc) return true // fc00::/7
  if (b0 === 0xfe && (b1 & 0xc0) === 0x80) return true // fe80::/10
  if (b0 === 0xfe && (b1 & 0xc0) === 0xc0) return true // fec0::/10 站点本地
  if (b0 === 0xff) return true // 多播
  return false
}

// ---------------------------------------------------------------- 主机名与网址

/** 去掉结尾点并小写；方括号 IPv6 去括号 */
export function normalizeHostname(raw: string): string {
  return raw
    .replace(/^\[|\]$/g, '')
    .toLowerCase()
    .replace(/\.+$/, '')
}

/** TLS SNI 与证书校验用的主机名：去除方括号、转小写并剥离 FQDN 结尾点 */
export function normalizeTlsServername(hostname: string): string {
  return normalizeHostname(hostname)
}

const INTERNAL_SUFFIXES = ['.localhost', '.local', '.internal', '.localdomain', '.home.arpa', '.lan', '.intranet', '.corp'] as const

export function isReservedHostname(rawHost: string): boolean {
  const host = normalizeHostname(rawHost)
  if (!host || host === 'localhost' || host === 'metadata' || host === 'broadcasthost') return true
  return INTERNAL_SUFFIXES.some((s) => host.endsWith(s))
}

export interface StaticUrlCheck {
  readonly url: URL
  readonly host: string
  /** 主机部分是 IP 字面量时为该 IP（URL 解析已把十进制、八进制、十六进制写法规范化） */
  readonly literalIp: string | null
}

/**
 * 同步静态检查：协议白名单、内嵌凭据、保留主机名、IP 字面量（含可选自定义 NAT64 前缀）。不做 DNS。
 * 不合格抛 AppError('forbidden')。
 */
export function assertStaticallyPublicUrl(rawUrl: string, opts: { readonly protocols: readonly string[] } & IpSafetyOptions): StaticUrlCheck {
  const deny = (reason: string): never => {
    throw new AppError('forbidden', `SSRF 安全拦截：${reason}`)
  }
  let url: URL
  try {
    url = new URL(String(rawUrl))
  } catch {
    return deny('URL 语法不合法')
  }
  if (!opts.protocols.includes(url.protocol)) return deny(`协议不在白名单，已拦截 ${url.protocol}`)
  if (url.username || url.password) return deny('禁止在外部请求 URL 中携带内嵌凭据')
  const host = normalizeHostname(url.hostname)
  if (isReservedHostname(host)) return deny(`禁止访问内部主机名: ${host}`)
  const literalIp = isIP(host) !== 0 ? host : null
  if (literalIp && isDisallowedIpAddress(literalIp, opts)) return deny(`目标是内网、环回或云元数据地址: ${literalIp}`)
  return { url, host, literalIp }
}

/** 逐个核对解析结果；空数组或含任何不许地址、非 IP 文本或自定义 NAT64 前缀都抛 forbidden（fail-closed） */
export function assertResolvedIpsPublic(host: string, ips: readonly string[], opts?: IpSafetyOptions): void {
  if (ips.length === 0) throw new AppError('forbidden', `SSRF 安全拦截：主机名未解析出有效公网 IP: ${host}`)
  for (const ip of ips) {
    if (isDisallowedIpAddress(ip, opts)) throw new AppError('forbidden', `SSRF 安全拦截：目标解析结果包含内网、环回或云元数据地址: ${ip}`)
  }
}

// ---------------------------------------------------------------- 出站 Webhook 发送契约

export interface OutboundWebhookTarget {
  readonly href: string
  /** 投递前已解析并复核通过的公网 IP 列表（恒非空） */
  readonly pinnedIps: readonly string[]
}

export interface OutboundWebhookRequestOptions {
  readonly signal?: AbortSignal
  /** 禁止自动跟随 3xx 重定向：仅允许 'error' 或 'manual' */
  readonly redirect?: 'error' | 'manual'
}

/**
 * 出站 Webhook 发送器安全契约（I6-06 / FIX-M-I6-DNS-B）：
 * 1. 只能连接 `target.pinnedIps` 中的公网 IP，禁止再次触发 DNS 解析（防 DNS 重绑定）。
 * 2. 建立 TLS 时必须按原主机名做 SNI 与证书校验，并在构造 servername 时剥离 FQDN 结尾点（使用 `normalizeTlsServername`）。
 * 3. 禁止自动跟随 3xx 重定向（`redirect: 'error'` 或 `'manual'`）。
 */
export type OutboundWebhookSender = (
  url: string,
  bodyJson: string,
  signatureHeader: string,
  target: OutboundWebhookTarget,
  options?: OutboundWebhookRequestOptions,
) => Promise<{ readonly status: number }>

export interface VerifiedOutboundWebhookTarget {
  readonly href: string
  /** 已剥离 FQDN 结尾点的小写主机名，用于 TLS SNI 与证书校验 */
  readonly servername: string
  readonly pinnedIps: readonly string[]
  readonly redirect: 'error'
}

/** 校验出站 Webhook 目标并生成固定 IP 连接参数（默认仅允许 https，禁止 3xx 重定向，剥离 FQDN 结尾点） */
export function assertValidOutboundWebhookTarget(
  rawUrl: string,
  target: OutboundWebhookTarget,
  opts?: { readonly protocols?: readonly string[] } & IpSafetyOptions,
): VerifiedOutboundWebhookTarget {
  const checked = assertStaticallyPublicUrl(rawUrl, {
    protocols: opts?.protocols ?? ['https:'],
    nat64Prefixes: opts?.nat64Prefixes,
  })
  assertResolvedIpsPublic(checked.host, target.pinnedIps, { nat64Prefixes: opts?.nat64Prefixes })
  return {
    href: checked.url.href,
    servername: normalizeTlsServername(checked.url.hostname),
    pinnedIps: [...target.pinnedIps],
    redirect: 'error',
  }
}

// ---------------------------------------------------------------- 上传内容

export interface UploadContentVerdict {
  readonly safe: boolean
  readonly reason?: string
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const MAGIC_BY_MIME: Readonly<Record<string, (b: Uint8Array) => boolean>> = {
  'image/png': (b) => startsWith(b, PNG_MAGIC),
  'image/jpeg': (b) => startsWith(b, [0xff, 0xd8, 0xff]),
  'image/jpg': (b) => startsWith(b, [0xff, 0xd8, 0xff]),
  'image/gif': (b) => startsWith(b, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || startsWith(b, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61]),
  'image/webp': (b) => startsWith(b, [0x52, 0x49, 0x46, 0x46]) && b.byteLength >= 12 && startsWith(b.subarray(8), [0x57, 0x45, 0x42, 0x50]),
  'application/pdf': (b) => startsWith(b, [0x25, 0x50, 0x44, 0x46, 0x2d]),
}

const ACTIVE_MIME = new Set([
  'text/html',
  'application/xhtml+xml',
  'text/xhtml',
  'application/xhtml',
  'text/javascript',
  'application/javascript',
  'application/x-sh',
])
const ACTIVE_EXT = new Set([
  '.exe',
  '.dll',
  '.bat',
  '.cmd',
  '.com',
  '.msi',
  '.scr',
  '.ps1',
  '.vbs',
  '.js',
  '.mjs',
  '.cjs',
  '.sh',
  '.bash',
  '.jar',
  '.php',
  '.jsp',
  '.asp',
  '.aspx',
  '.html',
  '.htm',
  '.xhtml',
  '.xht',
  '.shtml',
  '.shtm',
])

function startsWith(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.byteLength < prefix.length) return false
  return prefix.every((v, i) => bytes[i] === v)
}

export function normalizeMime(raw: string): string {
  return (
    String(raw ?? '')
      .split(';')[0]
      ?.trim()
      .toLowerCase() ?? ''
  )
}

function fileExtension(fileName: string): string {
  const lower = fileName.trim().toLowerCase()
  const idx = lower.lastIndexOf('.')
  return idx >= 0 ? lower.slice(idx) : ''
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  colon: ':',
  tab: '\t',
  newline: '\n',
  lpar: '(',
  rpar: ')',
  quot: '"',
  apos: "'",
  amp: '&',
  lt: '<',
  gt: '>',
}

function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);?/gi, (_, h: string) => safeChar(Number.parseInt(h, 16)))
    .replace(/&#(\d+);?/g, (_, d: string) => safeChar(Number.parseInt(d, 10)))
    .replace(/&([a-z]+);/gi, (m, n: string) => NAMED_ENTITIES[n.toLowerCase()] ?? m)
}

function safeChar(code: number): string {
  return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
}

function hasActiveMarkup(text: string): boolean {
  const decoded = decodeEntities(decodeEntities(text))
  const squeezed = [...decoded]
    .filter((ch) => (ch.codePointAt(0) ?? 0) > 0x20 && !/\s/.test(ch))
    .join('')
    .toLowerCase()
  if (squeezed.includes('javascript:') || squeezed.includes('vbscript:') || squeezed.includes('data:text/html')) return true
  // 元素名允许任意命名空间前缀（s:script、x:foreignObject）；前缀只匹配一段，不含嵌套量词
  return /<\s*(?:[a-z_][\w.-]*:)?(?:script|foreignobject|iframe|embed|object)\b/i.test(decoded) || /[\s"'/]on[a-z]+\s*=/i.test(decoded)
}

/** 文本嗅探（HTML / 类型判定）只看前 64KB；声明为 SVG 的内容整份扫描 */
const SNIFF_BYTES = 65536
/** 整份扫描的字节上限；超出上限的 SVG / XML 直接拒（不能保证扫完） */
const MAX_FULL_SCAN_BYTES = 2 * 1024 * 1024
const XML_MIMES: ReadonlySet<string> = new Set(['application/xml', 'text/xml'])

/** 按 BOM 解码：UTF-16LE/BE 先转成 UTF-16LE 再解码，其余按 UTF-8（去掉 UTF-8 BOM） */
function decodeUploadText(bytes: Uint8Array): string {
  if (bytes.byteLength >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le', { fatal: false }).decode(bytes.subarray(2))
  }
  if (bytes.byteLength >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const n = (bytes.byteLength - 2) & ~1
    const swapped = new Uint8Array(n)
    for (let i = 0; i < n; i += 2) {
      swapped[i] = bytes[i + 3] as number
      swapped[i + 1] = bytes[i + 2] as number
    }
    return new TextDecoder('utf-16le', { fatal: false }).decode(swapped)
  }
  const guess = guessBomlessUtf16(bytes)
  if (guess) return decodeUtf16(bytes, guess)
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes)
}

/**
 * 无 BOM 的 UTF-16：开头（可带空白）是 `<` 的 UTF-16 写法就直接认定（与浏览器按 3C 00 / 00 3C 识别一致）；
 * 否则看前 512 字节里奇偶位上的零字节分布。
 */
function guessBomlessUtf16(bytes: Uint8Array): 'le' | 'be' | null {
  let i = 0
  while (i + 1 < bytes.byteLength && i < 64) {
    const lo = bytes[i] as number
    const hi = bytes[i + 1] as number
    if (hi === 0 && isWs(lo)) {
      i += 2
      continue
    }
    if (lo === 0 && isWs(hi)) {
      i += 2
      continue
    }
    if (lo === 0x3c && hi === 0) return 'le'
    if (lo === 0 && hi === 0x3c) return 'be'
    break
  }
  const n = Math.min(bytes.byteLength, 512) & ~1
  if (n < 4) return null
  let zeroEven = 0
  let zeroOdd = 0
  for (let j = 0; j < n; j += 2) {
    if (bytes[j] === 0) zeroEven++
    if (bytes[j + 1] === 0) zeroOdd++
  }
  const pairs = n / 2
  if (zeroOdd * 2 >= pairs && zeroEven * 8 < pairs) return 'le'
  if (zeroEven * 2 >= pairs && zeroOdd * 8 < pairs) return 'be'
  return null
}

function decodeUtf16(bytes: Uint8Array, order: 'le' | 'be'): string {
  if (order === 'le') return new TextDecoder('utf-16le', { fatal: false }).decode(bytes)
  const n = bytes.byteLength & ~1
  const swapped = new Uint8Array(n)
  for (let i = 0; i < n; i += 2) {
    swapped[i] = bytes[i + 1] as number
    swapped[i + 1] = bytes[i] as number
  }
  return new TextDecoder('utf-16le', { fatal: false }).decode(swapped)
}

/** SVG / XML 整份扫描用：按 BOM 或猜测解码一份，再强制按 UTF-8、UTF-16LE、UTF-16BE 各解一份，任一命中即拦（猜测可被人为打破） */
function allTextDecodings(bytes: Uint8Array): string[] {
  const body = bytes.byteLength >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) ? bytes.subarray(2) : bytes
  return [decodeUploadText(bytes), new TextDecoder('utf-8', { fatal: false }).decode(body), decodeUtf16(body, 'le'), decodeUtf16(body, 'be')]
}

/** 按 latin1 把字节逐个映射成字符并转小写（不解码），用于在二进制里找 ASCII 标记 */
export function latin1Lower(bytes: Uint8Array): string {
  // 按 UTF-16LE 一次解码（每个字节一个码元，高位为 0），比分块 fromCharCode 拼接再转小写快一个数量级
  const units = new Uint8Array(bytes.byteLength * 2)
  for (let i = 0; i < bytes.byteLength; i++) units[i * 2] = LATIN1_LOWER[bytes[i] as number] as number
  return new TextDecoder('utf-16le').decode(units)
}

/** 每个 latin1 字节的小写结果（和 String.prototype.toLowerCase 一致，都仍在 latin1 范围内） */
const LATIN1_LOWER = Uint8Array.from({ length: 256 }, (_, c) => String.fromCharCode(c).toLowerCase().charCodeAt(0))

/**
 * 多语言文件：二进制格式里夹带的 HTML 或脚本标记（浏览器内容嗅探或另一个服务按 HTML 处理时会执行）。
 * 标签名后必须跟空白、`>` 或 `/`，避免高熵图片里随机字节误中短标记。
 */
const BINARY_HTML_MARKER_RE = /<(?:script|html|iframe|body|object|embed|svg|img|meta|style|math|form|frameset|frame|link|base)[\s>/]|<!doctype html/
/** PDF 里会执行动作的名字；名字后必须是 PDF 分隔符、空白或 NUL，/JSON 这类前缀相同的名字不算 */
const PDF_ACTIVE_NAME_RE = /\/(?:javascript|js|launch)(?=[\s\0()<>[\]{}/%]|$)/i
/** 分块扫描：每块 1MB，相邻块重叠 256 字节，标记跨块也能命中；整份扫完，不跳过中段 */
const BINARY_SCAN_CHUNK = 1024 * 1024
const BINARY_SCAN_OVERLAP = 256

function binaryPolyglotReason(mime: string, bytes: Uint8Array): string | null {
  for (let start = 0; start < bytes.byteLength; start += BINARY_SCAN_CHUNK) {
    const chunk = latin1Lower(bytes.subarray(Math.max(0, start - BINARY_SCAN_OVERLAP), start + BINARY_SCAN_CHUNK))
    // UTF-16 写法的标记：去掉 NUL 后再找一遍
    if (BINARY_HTML_MARKER_RE.test(chunk) || (chunk.includes('\0') && BINARY_HTML_MARKER_RE.test(chunk.replace(/\0/g, '')))) {
      return `${mime} 文件里夹带 HTML 或脚本标记（多语言文件），已拦截`
    }
    if (mime === 'application/pdf') {
      // PDF 名字允许 #xx 转义（/J#53 即 /JS），先还原再判定（正则不分大小写）
      const names = chunk.replace(/#([0-9a-f]{2})/g, (_, h: string) => String.fromCharCode(Number.parseInt(h, 16)))
      if (PDF_ACTIVE_NAME_RE.test(names)) return 'PDF 含 JavaScript 或 Launch 动作，已拦截'
    }
  }
  return null
}

export type PdfInflate = (data: Uint8Array, maxOutputBytes: number) => Uint8Array

const PDF_STREAM_MAX_BYTES = 8 * 1024 * 1024
const PDF_STREAMS_TOTAL_MAX_BYTES = 32 * 1024 * 1024
const PDF_STREAM_MAX_COUNT = 1000

// 注意：下列正则作用于“已把注释替换成空白”的文本，不含 % 分支、不含嵌套量词（避免回溯爆炸）
const NAME_END = String.raw`(?=[\s\0()<>[\]{}/%]|$)`
const NUM = String.raw`([+-]?\d+(?:\.\d*)?)?([\s\0]+\d+[\s\0]+r${NAME_END})?`
const PDF_LONG_UNSUPPORTED_FILTER_RE = new RegExp(String.raw`/(?:asciihexdecode|ascii85decode|lzwdecode|runlengthdecode|crypt)${NAME_END}`)
const PDF_ABBR_UNSUPPORTED_FILTER_RE = new RegExp(String.raw`/(?:ahx|a85|lzw|rl)${NAME_END}`, 'g')
const PDF_ENCRYPT_RE = new RegExp(String.raw`/encrypt${NAME_END}`)
/** /Filter、/F、/DecodeParms、/DP 的值是间接引用 N G R */
const PDF_INDIRECT_PARAM_RE = new RegExp(String.raw`/(?:filter|f|decodeparms|dp)(?=[\s\0])[\s\0]*\d+[\s\0]+\d+[\s\0]+r${NAME_END}`)
const PDF_PREDICTOR_RE = new RegExp(String.raw`/predictor${NAME_END}[\s\0]*${NUM}`, 'g')
const PDF_COLUMNS_RE = new RegExp(String.raw`/columns${NAME_END}[\s\0]*${NUM}`, 'g')
const PDF_COLORS_RE = new RegExp(String.raw`/colors${NAME_END}[\s\0]*${NUM}`)
const PDF_BPC_RE = new RegExp(String.raw`/bitspercomponent${NAME_END}[\s\0]*${NUM}`)
const PDF_DECODEPARMS_RE = new RegExp(String.raw`/(?:decodeparms|dp)${NAME_END}`, 'g')
const PDF_INLINE_BI_RE = /(?<![^\s\0])bi(?![^\s\0])/g
const PDF_INLINE_ID_RE = /(?<![^\s\0])id(?![^\s\0])/
const PDF_UNSUPPORTED_REASON = '不支持的 PDF 编码，已拦截（失败关闭）'
const PDF_STREAM_KEYWORD_MAX = 1000
const PDF_DICT_LOOKBACK = 512
const PDF_MAX_FLATE_LEVELS = 3
const PDF_SCAN_BUDGET_BYTES = 64 * 1024 * 1024
const PDF_MAX_COLUMN_WIDTHS = 64

function isFlateHeader(b0: number | undefined, b1: number | undefined): boolean {
  return b0 !== undefined && b1 !== undefined && (b0 & 0x0f) === 8 && (b0 * 256 + b1) % 31 === 0
}

function unescapePdfNames(lower: string): string {
  if (!lower.includes('#')) return lower // 入参已是小写：没有 #xx 就没有可还原的
  return lower.replace(/#([0-9a-f]{2})/g, (_, h: string) => String.fromCharCode(Number.parseInt(h, 16))).toLowerCase()
}

function hexDigit(c: number): number {
  return c >= 0x30 && c <= 0x39 ? c - 0x30 : c >= 0x41 && c <= 0x46 ? c - 0x37 : c >= 0x61 && c <= 0x66 ? c - 0x57 : -1
}

/** 先判定原有十六进制候选并计算精确长度；分隔空白不占输出，只有预留成功才创建缓冲区。 */
function planHexCandidate(data: Uint8Array): { length: number; build(): Uint8Array } | null {
  if (data.byteLength < 8) return null
  let start = 0
  while (start < data.byteLength && (isWs(data[start] as number) || data[start] === 0)) start++
  if (data[start] === 0x3c) start++ // 允许 PDF 十六进制字符串前导 <
  let end = start
  let seen = 0
  let distinctive = false
  for (; end < data.byteLength; end++) {
    const c = data[end] as number
    if (isWs(c) || c === 0) {
      distinctive = true
      continue
    }
    if (c === 0x3e) break
    const v = hexDigit(c)
    if (v < 0) return null
    if (v > 9) distinctive = true
    seen++
  }
  if (seen < 8 || !distinctive) return null
  const length = Math.ceil(seen / 2)
  return {
    length,
    build() {
      const out = new Uint8Array(length)
      let n = 0
      let hi = -1
      for (let i = start; i < end; i++) {
        const v = hexDigit(data[i] as number)
        if (v < 0) continue // 判定阶段已确认这些字节为空白
        if (hi < 0) hi = v
        else {
          out[n++] = (hi << 4) | v
          hi = -1
        }
      }
      if (hi >= 0) out[n] = hi << 4
      return out
    },
  }
}

/** 计算 pngUnpredict 输出字节数（含末尾不满一整行的残行），供预算前置校验 */
function pngUnpredictLength(dataLen: number, rowBytes: number): number {
  const stride = rowBytes + 1
  const fullRows = Math.floor(dataLen / stride)
  const rem = dataLen - fullRows * stride
  const partialBytes = rem > 1 ? rem - 1 : 0
  return fullRows * rowBytes + partialBytes
}

/** PNG 预测器还原：rowBytes 为每行数据字节数，bpp 为每像素字节数；包含末尾不满一整行的残行，畸形行类型按 0 处理 */
function pngUnpredict(data: Uint8Array, rowBytes: number, bpp: number, length: number): Uint8Array {
  const stride = rowBytes + 1
  const fullRows = Math.floor(data.byteLength / stride)
  const rem = data.byteLength - fullRows * stride
  const partialBytes = rem > 1 ? rem - 1 : 0
  const out = new Uint8Array(length)
  const totalRows = fullRows + (partialBytes > 0 ? 1 : 0)
  for (let r = 0; r < totalRows; r++) {
    const type = data[r * stride] as number
    const src = r * stride + 1
    const dst = r * rowBytes
    const limit = r < fullRows ? rowBytes : partialBytes
    for (let i = 0; i < limit; i++) {
      const x = data[src + i] as number
      const a = i >= bpp ? (out[dst + i - bpp] as number) : 0
      const b = r > 0 ? (out[dst - rowBytes + i] as number) : 0
      const c = r > 0 && i >= bpp ? (out[dst - rowBytes + i - bpp] as number) : 0
      let v = x
      if (type === 1) v = x + a
      else if (type === 2) v = x + b
      else if (type === 3) v = x + ((a + b) >> 1)
      else if (type === 4) {
        const p = a + b - c
        const pa = Math.abs(p - a)
        const pb = Math.abs(p - b)
        const pc = Math.abs(p - c)
        v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)
      }
      out[dst + i] = v & 0xff
    }
  }
  return out
}

/** 线性把 % 到行尾的注释替换成等长空白；字符串 ( … ) 内的 % 不算（跟踪括号深度与 \ 转义） */
function stripPdfComments(text: string): string {
  if (!text.includes('%')) return text
  const out: string[] = []
  let depth = 0
  let last = 0
  const n = text.length
  for (let i = 0; i < n; i++) {
    const c = text.charCodeAt(i)
    if (depth > 0) {
      if (c === 0x5c) i++
      else if (c === 0x28) depth++
      else if (c === 0x29) depth--
    } else if (c === 0x28) {
      depth = 1
    } else if (c === 0x25) {
      let e = i
      while (e < n && text.charCodeAt(e) !== 0x0a && text.charCodeAt(e) !== 0x0d) e++
      out.push(text.slice(last, i), ' '.repeat(e - i))
      last = e
      i = e - 1
    }
  }
  if (last === 0) return text
  out.push(text.slice(last))
  return out.join('')
}

interface PdfParamState {
  hasPredictor: boolean
  badColorsOrBpc: boolean
  widths: Set<number>
  /** 文件里实际出现过的 /Columns 取值（用于种数上限；widths 另含默认 1） */
  explicitWidths: Set<number>
  /** 解码参数字典里出现过的 (Colors, BitsPerComponent) 组合，默认 1×8 */
  pixelFormats: Map<string, { colors: number; bpc: number }>
}

/** PDF 词法意义上的 stream 关键字：前一字节是空白或 > ] ) }（不是字母数字，也不是 end），后一字节是空白或分隔符 */
function isPdfStreamKeyword(bytes: Uint8Array, kw: number): boolean {
  const isWsOrDelim = (c: number) =>
    c === 0 ||
    c === 0x09 ||
    c === 0x0a ||
    c === 0x0c ||
    c === 0x0d ||
    c === 0x20 ||
    c === 0x28 ||
    c === 0x29 ||
    c === 0x3c ||
    c === 0x3e ||
    c === 0x5b ||
    c === 0x5d ||
    c === 0x7b ||
    c === 0x7d ||
    c === 0x2f ||
    c === 0x25
  if (kw > 0) {
    const p = bytes[kw - 1] as number
    const ok = p === 0 || p === 0x09 || p === 0x0a || p === 0x0c || p === 0x0d || p === 0x20 || p === 0x3e || p === 0x5d || p === 0x29 || p === 0x7d
    if (!ok) return false
  }
  const n = bytes[kw + 6]
  return n === undefined || isWsOrDelim(n)
}

/** 失败关闭类检查（非图像过滤器、/Encrypt、间接引用）；exemptInline 为真时内联图像 BI…ID 段内的缩写过滤器名不算 */
function pdfFailClosedReason(norm: string, exemptInline: boolean): string | null {
  const unsupported = `PDF 含${PDF_UNSUPPORTED_REASON}`
  if (PDF_LONG_UNSUPPORTED_FILTER_RE.test(norm) || PDF_ENCRYPT_RE.test(norm) || PDF_INDIRECT_PARAM_RE.test(norm)) return unsupported
  // 缩写过滤器名：在内联图像 BI … ID 段内不算。先线性算出各段（每段不超过 512 字节、互不重叠），再用指针比对
  const inlineRanges: Array<[number, number]> = []
  let skipUntil = 0
  for (const m of norm.matchAll(PDF_INLINE_BI_RE)) {
    const i = m.index as number
    if (i < skipUntil) continue
    const rest = norm.slice(i + 2, i + 514)
    const id = PDF_INLINE_ID_RE.exec(rest)
    const end = i + 2 + (id ? id.index : rest.length)
    inlineRanges.push([i, end])
    skipUntil = end
  }
  let ri = 0
  for (const m of norm.matchAll(PDF_ABBR_UNSUPPORTED_FILTER_RE)) {
    const at = m.index as number
    while (ri < inlineRanges.length && (inlineRanges[ri] as [number, number])[1] <= at) ri++
    const range = inlineRanges[ri]
    if (!exemptInline || !(range && range[0] <= at)) return unsupported
  }
  return null
}

const PDF_DECODEPARMS_MAX_SCAN = 4096

/** 线性解析 /DecodeParms 或 /DP 后的字典 <<...>> 或字典数组 [<<...>> ...]，跟踪嵌套字典与字符串括号 */
function scanDecodeParmsContainer(text: string, from: number): { dicts: string[]; closed: boolean; end: number } {
  const limit = Math.min(text.length, from + PDF_DECODEPARMS_MAX_SCAN)
  let i = from
  while (i < limit && isWs(text.charCodeAt(i))) i++
  if (i >= limit) return { dicts: [], closed: false, end: i }

  const scanDict = (start: number): { end: number; closed: boolean } => {
    let dictDepth = 1
    let strDepth = 0
    let j = start + 2
    while (j < limit && dictDepth > 0) {
      const ch = text.charCodeAt(j)
      if (strDepth > 0) {
        if (ch === 0x5c) j += 2
        else {
          if (ch === 0x28) strDepth++
          else if (ch === 0x29) strDepth--
          j++
        }
        continue
      }
      if (ch === 0x28) {
        strDepth = 1
        j++
      } else if (ch === 0x3c && text.charCodeAt(j + 1) === 0x3c) {
        dictDepth++
        j += 2
      } else if (ch === 0x3e && text.charCodeAt(j + 1) === 0x3e) {
        dictDepth--
        j += 2
      } else {
        j++
      }
    }
    return { end: j, closed: dictDepth === 0 }
  }

  if (text.charCodeAt(i) === 0x3c && text.charCodeAt(i + 1) === 0x3c) {
    const res = scanDict(i)
    return { dicts: res.closed ? [text.slice(i, res.end)] : [], closed: res.closed, end: res.end }
  }

  if (text.charCodeAt(i) === 0x5b) {
    const dicts: string[] = []
    let arrDepth = 1
    let strDepth = 0
    let j = i + 1
    while (j < limit && arrDepth > 0) {
      const ch = text.charCodeAt(j)
      if (strDepth > 0) {
        if (ch === 0x5c) j += 2
        else {
          if (ch === 0x28) strDepth++
          else if (ch === 0x29) strDepth--
          j++
        }
        continue
      }
      if (ch === 0x28) {
        strDepth = 1
        j++
      } else if (ch === 0x3c && text.charCodeAt(j + 1) === 0x3c) {
        const res = scanDict(j)
        if (!res.closed) return { dicts: [], closed: false, end: res.end }
        dicts.push(text.slice(j, res.end))
        j = res.end
      } else if (ch === 0x5b) {
        arrDepth++
        j++
      } else if (ch === 0x5d) {
        arrDepth--
        j++
      } else {
        j++
      }
    }
    return { dicts, closed: arrDepth === 0, end: j }
  }

  return { dicts: [], closed: true, end: i }
}

/** 从一段规范化 PDF 文本提取 /Predictor、/Columns、/DecodeParms 参数并更新状态 */
function extractPdfParams(norm: string, state: PdfParamState): string | null {
  const unsupported = `PDF 含${PDF_UNSUPPORTED_REASON}`
  for (const m of norm.matchAll(PDF_PREDICTOR_RE)) {
    state.hasPredictor = true
    const t = m[1]
    if (t === undefined || m[2] || !/^[+-]?\d+$/.test(t)) return unsupported
    const v = Number(t)
    if (v !== 1 && !(v >= 10 && v <= 15)) return unsupported
  }
  for (const m of norm.matchAll(PDF_COLUMNS_RE)) {
    const t = m[1]
    if (t === undefined || m[2] || !/^[+-]?\d+$/.test(t)) return unsupported
    const w = Number(t)
    if (!(w >= 1 && w <= 65536)) return unsupported
    state.widths.add(w)
    state.explicitWidths.add(w)
    if (state.explicitWidths.size > PDF_MAX_COLUMN_WIDTHS) return unsupported
  }
  let covered = 0
  for (const m of norm.matchAll(PDF_DECODEPARMS_RE)) {
    const at = m.index as number
    if (at < covered) continue
    const after = at + m[0].length
    const parsed = scanDecodeParmsContainer(norm, after)
    covered = parsed.end
    if (!parsed.closed) {
      state.badColorsOrBpc = true
      continue
    }
    // 若 /DecodeParms 字典“闭合”后跳过空白直接就是 stream 关键字，说明唯一那个 >> 属于外层流对象字典，/DecodeParms 实际未闭合
    let nextPos = parsed.end
    while (nextPos < norm.length && isWs(norm.charCodeAt(nextPos))) nextPos++
    if (norm.startsWith('stream', nextPos)) {
      state.badColorsOrBpc = true
      continue
    }
    for (const dict of parsed.dicts) {
      let colors = 1
      let bpc = 8
      const cm = PDF_COLORS_RE.exec(dict)
      if (cm) {
        if (cm[1] === undefined || cm[2] || !/^\d+$/.test(cm[1])) state.badColorsOrBpc = true
        else colors = Number(cm[1])
      }
      const bm = PDF_BPC_RE.exec(dict)
      if (bm) {
        if (bm[1] === undefined || bm[2] || !/^\d+$/.test(bm[1])) state.badColorsOrBpc = true
        else bpc = Number(bm[1])
      }
      if (colors < 1 || colors > 4 || (bpc !== 8 && bpc !== 16)) state.badColorsOrBpc = true
      else state.pixelFormats.set(`${colors}x${bpc}`, { colors, bpc })
    }
  }
  return null
}

/** isDecoded：解出的内容才适用内联图像豁免；原文里不豁免 */
function pdfParamReason(content: Uint8Array | string, state: PdfParamState, isDecoded: boolean): string | null {
  const lower = typeof content === 'string' ? content : latin1Lower(content)
  // 剥离注释前后各检查并提取一遍，任一处命中即拦（防前一流末尾 % 跨对象吞噬后续字典）
  const preNorm = unescapePdfNames(lower)
  const pre = pdfFailClosedReason(preNorm, isDecoded)
  if (pre) return pre
  const preParam = extractPdfParams(preNorm, state)
  if (preParam) return preParam
  const stripped = stripPdfComments(lower)
  if (stripped === lower) return null // 没有注释：和剥离前是同一段文本，检查与提取结果不会变
  const postNorm = unescapePdfNames(stripped)
  const post = pdfFailClosedReason(postNorm, isDecoded)
  if (post) return post
  return extractPdfParams(postNorm, state)
}

/**
 * PDF 压缩流（失败关闭）：不解析字典；对每个 stream 关键字，若其后是合法 zlib 头就把“到文件末尾的视图”交给注入的 inflate，
 * 最多再解 3 层；原文与每个解出内容都做失败关闭检查，再对内容及其十六进制、PNG 预测器还原变体做与原文相同的主动内容检查。
 * 每个关键字只做常数量工作加有界解压，无向后搜索。单流 8 MiB、累计 32 MiB、关键字 1000 个、扫描预算 64 MiB。
 */
function pdfCompressedStreamReason(bytes: Uint8Array, inflate: PdfInflate): string | null {
  const text = latin1Lower(bytes)
  const state: PdfParamState = {
    hasPredictor: false,
    badColorsOrBpc: false,
    widths: new Set<number>([1]),
    explicitWidths: new Set<number>(),
    pixelFormats: new Map([['1x8', { colors: 1, bpc: 8 }]]),
  }
  const unsupported = `PDF 含${PDF_UNSUPPORTED_REASON}`
  const rawReason = pdfParamReason(text, state, false)
  if (rawReason) return rawReason
  const contents: Uint8Array[] = []
  let pos = 0
  let keywords = 0
  let total = 0
  for (;;) {
    const kw = text.indexOf('stream', pos)
    if (kw < 0) break
    pos = kw + 6
    if (!isPdfStreamKeyword(bytes, kw)) continue
    keywords += 1
    if (keywords > PDF_STREAM_KEYWORD_MAX) return `PDF 压缩流检查：${PDF_UNSUPPORTED_REASON}（stream 关键字超过上限 ${PDF_STREAM_KEYWORD_MAX}）`
    // 两处尝试 zlib 头：跳过空白后的位置；其后第一个换行（256 字节内）之后的位置
    let at = kw + 6
    let sawEol = false
    while (at < bytes.byteLength && isPdfWsByte(bytes[at] as number)) {
      if (bytes[at] === 0x0a || bytes[at] === 0x0d) sawEol = true
      at++
    }
    if (!isFlateHeader(bytes[at], bytes[at + 1])) {
      let q = kw + 6
      const limit = Math.min(bytes.byteLength, kw + 6 + 256)
      while (q < limit && bytes[q] !== 0x0a && bytes[q] !== 0x0d) q++
      if (q < limit) {
        q += bytes[q] === 0x0d && bytes[q + 1] === 0x0a ? 2 : 1
        if (isFlateHeader(bytes[q], bytes[q + 1])) at = q
      }
    }
    const flateHeader = isFlateHeader(bytes[at], bytes[at + 1])
    // 头部不合法时，若 stream 后紧跟换行且前 512 字节里标了 /FlateDecode 或缩写 /Fl，也要求能解压（数据损坏或 raw deflate 则失败关闭）
    const declared =
      !flateHeader && sawEol && /(?:\/flatedecode|\/fl)(?=[\s/<>[\]()%]|$)/.test(unescapePdfNames(text.slice(Math.max(0, kw - PDF_DICT_LOOKBACK), kw)))
    if (!flateHeader && !declared) continue
    let view = bytes.subarray(at)
    for (let level = 0; ; level++) {
      if (level >= 1 && !isFlateHeader(view[0], view[1])) break
      if (level >= PDF_MAX_FLATE_LEVELS) return `PDF 压缩流嵌套超过 ${PDF_MAX_FLATE_LEVELS} 层，已拦截（失败关闭）`
      let out: Uint8Array
      try {
        out = inflate(view, PDF_STREAM_MAX_BYTES)
      } catch {
        return 'PDF 压缩流无法解压或解压后超过单流上限，已拦截（失败关闭）'
      }
      if (out.byteLength > PDF_STREAM_MAX_BYTES) return 'PDF 压缩流解压后超过单流上限，已拦截'
      total += out.byteLength
      if (total > PDF_STREAMS_TOTAL_MAX_BYTES) return 'PDF 压缩流解压后累计超过上限，已拦截'
      const reason = pdfParamReason(out, state, true)
      if (reason) return reason
      contents.push(out)
      view = out
    }
  }
  if (state.hasPredictor && state.badColorsOrBpc) return unsupported
  const budget = createPdfCandidateBudget(PDF_SCAN_BUDGET_BYTES)
  const budgetReason = 'PDF 压缩流内容扫描量超过预算，已拦截（失败关闭）'
  const withBudget = (length: number, work: () => string | null): string | null => {
    const result = budget.build(length, work)
    return result.ok ? result.value : budgetReason
  }
  const scanCandidate = (v: Uint8Array): string | null => {
    const reason = binaryPolyglotReason('application/pdf', v)
    return reason ? `PDF 压缩流里发现：${reason}` : null
  }
  const scanWithHex = (v: Uint8Array): string | null => {
    const reason = scanCandidate(v)
    if (reason) return reason
    const hex = planHexCandidate(v)
    return hex ? withBudget(hex.length, () => scanCandidate(hex.build())) : null
  }
  for (const out of contents) {
    const r0 = withBudget(out.byteLength, () => scanWithHex(out))
    if (r0) return r0
    if (state.hasPredictor) {
      // 先保留原有的整批下界检查；每个实际生成的变体还要按当时余额逐项预留。
      let headroom = budget.remaining
      for (const { colors, bpc } of state.pixelFormats.values()) {
        for (const w of state.widths) {
          const length = pngUnpredictLength(out.byteLength, Math.ceil((colors * bpc * w) / 8))
          if (length > headroom) return budgetReason
          headroom -= length
        }
      }
      for (const { colors, bpc } of state.pixelFormats.values()) {
        const bpp = Math.ceil((colors * bpc) / 8)
        for (const w of state.widths) {
          const rowBytes = Math.ceil((colors * bpc * w) / 8)
          const length = pngUnpredictLength(out.byteLength, rowBytes)
          const rp = withBudget(length, () => scanWithHex(pngUnpredict(out, rowBytes, bpp, length)))
          if (rp) return rp
        }
      }
    }
  }
  return null
}

function isPdfWsByte(c: number): boolean {
  return c === 0 || c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d || c === 0x20
}

function isWs(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d || code === 0x0c || code === 0xfeff
}

/**
 * 线性扫描 XML 序言（空白、<?xml?>、注释、DOCTYPE），返回根元素起点；不使用带嵌套量词的正则。
 * 返回 -1 表示序言未结束（例如注释没闭合）。
 */
function skipXmlProlog(text: string): number {
  const lower = text.toLowerCase()
  let i = 0
  const n = text.length
  for (;;) {
    while (i < n && isWs(text.charCodeAt(i))) i++
    if (lower.startsWith('<!--', i)) {
      const end = text.indexOf('-->', i + 4)
      if (end < 0) return -1
      i = end + 3
    } else if (lower.startsWith('<?', i)) {
      const end = text.indexOf('?>', i + 2)
      if (end < 0) return -1
      i = end + 2
    } else if (lower.startsWith('<!doctype', i)) {
      const gt = text.indexOf('>', i)
      const lb = text.indexOf('[', i)
      let end = gt
      if (lb >= 0 && (gt < 0 || lb < gt)) {
        const rb = text.indexOf(']', lb)
        end = rb < 0 ? -1 : text.indexOf('>', rb)
      }
      if (end < 0) return -1
      i = end + 1
    } else {
      return i
    }
  }
}

function startsWithSvgRoot(text: string): boolean {
  const at = skipXmlProlog(text)
  if (at < 0) return false
  if (text.slice(at, at + 4).toLowerCase() !== '<svg') return false
  const next = text.charCodeAt(at + 4)
  return Number.isNaN(next) || !/[\w.-]/.test(String.fromCharCode(next))
}

const HTML_START_RE = /^(?:<!doctype\s+html|<html\b|<head\b|<body\b|<script\b|<iframe\b|<meta\b|<!--#)/i
/** WHATWG MIME Sniffing 的 HTML 模式：标签后是空格或 > 即按 HTML 处理；<!-- 不需要结束字节 */
/** 只对这些“类型未知或纯文本”的声明按 WHATWG 模式嗅探；SVG / XML / Markdown 等有自己的语法，开头是注释或 <p> 是合法的 */
const SNIFF_UNKNOWN_MIMES: ReadonlySet<string> = new Set([
  '',
  'application/octet-stream',
  'text/plain',
  'application/json',
  'text/csv',
  'application/unknown',
  'unknown/unknown',
  'application/x-unknown',
])
const WHATWG_HTML_SNIFF_RE = /^(?:(?:<!doctype html|<html|<head|<script|<iframe|<h1|<div|<font|<table|<a|<style|<title|<b|<body|<br|<p)[ >]|<!--)/i

/**
 * 按魔数核对声明 MIME，并拦可执行、HTML、含主动内容的 SVG。纯字节检查，不做解码以外的解析。
 * 未知 MIME（如 octet-stream、JSON、CSV）只做可执行、HTML、SVG 主动内容检查，魔数不强求。
 */
function inspectNormalizedPdfBytesReason(rawBytes: Uint8Array, normalizedBytes: Uint8Array, encrypted: boolean): string | null {
  const rawReason = binaryPolyglotReason('application/pdf', rawBytes)
  if (rawReason) return rawReason
  if (encrypted) return 'PDF 含加密字典 /Encrypt，已拦截（失败关闭）'
  const normReason = binaryPolyglotReason('application/pdf', normalizedBytes)
  return normReason ? `PDF 压缩流或规范化对象流里发现：${normReason}` : null
}

function inspectPdfViaNormalizerSync(bytes: Uint8Array, normalizer: PdfSandboxNormalizerAdapter): string | null {
  if (!normalizer.normalizeSync) {
    return 'PDF 规范化适配器未提供同步入口，已拦截（失败关闭）'
  }
  try {
    const doc = normalizer.normalizeSync(bytes)
    return inspectNormalizedPdfBytesReason(bytes, doc.normalizedBytes, doc.encrypted)
  } catch (err) {
    return `PDF 压缩流或结构规范化无法解压/解码，已拦截（失败关闭）：${err instanceof Error ? err.message : 'invalid pdf'}`
  }
}

async function inspectPdfViaNormalizerAsync(
  bytes: Uint8Array,
  normalizer: PdfSandboxNormalizerAdapter,
  yieldToEventLoop?: () => Promise<void>,
): Promise<string | null> {
  const rawReason = binaryPolyglotReason('application/pdf', bytes)
  if (rawReason) return rawReason
  try {
    const doc = await normalizer.normalize(bytes)
    if (doc.encrypted) return 'PDF 含加密字典 /Encrypt，已拦截（失败关闭）'
    const out = doc.normalizedBytes
    for (let start = 0; start < out.byteLength; start += BINARY_SCAN_CHUNK) {
      if (start > 0 && yieldToEventLoop) await yieldToEventLoop()
      const slice = out.subarray(Math.max(0, start - BINARY_SCAN_OVERLAP), Math.min(out.byteLength, start + BINARY_SCAN_CHUNK))
      const chunkReason = binaryPolyglotReason('application/pdf', slice)
      if (chunkReason) return `PDF 压缩流或规范化对象流里发现：${chunkReason}`
    }
    return null
  } catch (err) {
    return `PDF 压缩流或结构规范化无法解压/解码，已拦截（失败关闭）：${err instanceof Error ? err.message : 'invalid pdf'}`
  }
}

export function inspectUploadContent(input: {
  fileName: string
  declaredMime: string
  bytes: Uint8Array
  /** 可选：解压 FlateDecode 数据；超过 maxOutputBytes 时应抛错。core 不依赖 Node 内置模块，由调用方注入 */
  inflate?: PdfInflate
  /** 可选：沙箱 PDF 结构规范化适配器（FU-M-I6-PDF-NORMALIZE），传入后取代启发式扫描 */
  pdfNormalizer?: PdfSandboxNormalizerAdapter
}): UploadContentVerdict {
  const { bytes } = input
  const mime = normalizeMime(input.declaredMime)
  const ext = fileExtension(input.fileName)

  if (ACTIVE_EXT.has(ext)) return { safe: false, reason: `禁止上传可执行或主动脚本扩展名: ${ext}` }
  if (ACTIVE_MIME.has(mime)) return { safe: false, reason: `禁止上传主动内容类型: ${mime}` }

  if (
    startsWith(bytes, [0x4d, 0x5a]) ||
    startsWith(bytes, [0x7f, 0x45, 0x4c, 0x46]) ||
    startsWith(bytes, [0xcf, 0xfa, 0xed, 0xfe]) ||
    startsWith(bytes, [0xce, 0xfa, 0xed, 0xfe]) ||
    startsWith(bytes, [0xfe, 0xed, 0xfa, 0xce]) ||
    startsWith(bytes, [0xfe, 0xed, 0xfa, 0xcf]) ||
    startsWith(bytes, [0xca, 0xfe, 0xba, 0xbe]) ||
    startsWith(bytes, [0x23, 0x21])
  ) {
    return { safe: false, reason: '检测到可执行二进制或脚本文件头魔数' }
  }

  const magicCheck = MAGIC_BY_MIME[mime]
  if (magicCheck && !magicCheck(bytes)) {
    return { safe: false, reason: `文件头魔数与声明 MIME ${mime} 不一致` }
  }

  // 已通过魔数的二进制格式：优先经沙箱 PDF 规范化适配器检查，否则走既有启发式检查
  if (magicCheck) {
    if (mime === 'application/pdf' && input.pdfNormalizer) {
      const reason = inspectPdfViaNormalizerSync(bytes, input.pdfNormalizer)
      return reason ? { safe: false, reason } : { safe: true }
    }
    const reason = binaryPolyglotReason(mime, bytes) ?? (mime === 'application/pdf' && input.inflate ? pdfCompressedStreamReason(bytes, input.inflate) : null)
    return reason ? { safe: false, reason } : { safe: true }
  }

  // 未声明为 application/pdf 但以 %PDF- 魔数开头的文件：在接入 PDF 规范化适配器时同样按 PDF 规范化扫描主动动作
  if (input.pdfNormalizer && startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
    const pdfReason = inspectPdfViaNormalizerSync(bytes, input.pdfNormalizer)
    if (pdfReason) return { safe: false, reason: pdfReason }
  }
  const declaredSvg = mime === 'image/svg+xml' || ext === '.svg'
  const declaredXml = XML_MIMES.has(mime) || ext === '.xml'
  const sniff = decodeUploadText(bytes.subarray(0, SNIFF_BYTES)).replace(/^[\uFEFF\s]+/, '')
  if (HTML_START_RE.test(sniff) || (SNIFF_UNKNOWN_MIMES.has(mime) && WHATWG_HTML_SNIFF_RE.test(sniff)))
    return { safe: false, reason: '内容是 HTML 或脚本，不是声明的文件类型' }
  const looksSvg = declaredSvg || startsWithSvgRoot(sniff)
  if (!(looksSvg || declaredXml)) return { safe: true }
  if (bytes.byteLength > MAX_FULL_SCAN_BYTES) return { safe: false, reason: 'SVG / XML 超过可完整检查的大小上限，已拦截' }
  for (const text of allTextDecodings(bytes)) {
    if (text.toLowerCase().includes('<!entity')) return { safe: false, reason: 'DOCTYPE 含实体声明（可拼出脚本），已拦截' }
    if (hasActiveMarkup(text)) return { safe: false, reason: 'SVG 含有内嵌脚本、事件处理器或主动内容，已拦截' }
  }
  return { safe: true }
}

/**
 * 异步版上传安全检查（FU-M-I6-PDF-NORMALIZE）：对 PDF 走异步沙箱规范化适配器并分块让出事件循环，大文件不阻塞主线程。
 */
export async function inspectUploadContentAsync(input: {
  fileName: string
  declaredMime: string
  bytes: Uint8Array
  inflate?: PdfInflate
  pdfNormalizer?: PdfSandboxNormalizerAdapter
  yieldToEventLoop?: () => Promise<void>
}): Promise<UploadContentVerdict> {
  const { bytes } = input
  const mime = normalizeMime(input.declaredMime)
  const isDeclaredPdf = mime === 'application/pdf'
  const hasPdfMagic = startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])

  if (input.pdfNormalizer && (isDeclaredPdf || (!MAGIC_BY_MIME[mime] && hasPdfMagic))) {
    const ext = fileExtension(input.fileName)
    if (ACTIVE_EXT.has(ext)) return { safe: false, reason: `禁止上传可执行或主动脚本扩展名: ${ext}` }
    if (ACTIVE_MIME.has(mime)) return { safe: false, reason: `禁止上传主动内容类型: ${mime}` }
    if (isDeclaredPdf && !hasPdfMagic) {
      return { safe: false, reason: `文件头魔数与声明 MIME ${mime} 不一致` }
    }
    const reason = await inspectPdfViaNormalizerAsync(bytes, input.pdfNormalizer, input.yieldToEventLoop)
    return reason ? { safe: false, reason } : { safe: true }
  }

  return inspectUploadContent(input)
}
