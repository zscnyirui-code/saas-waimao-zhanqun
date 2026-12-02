// M-I6 可观测性、备份恢复演练与安全工程服务（0940_i6_drill_record.sql + 信封加密 + SSRF/CSRF/上传沙箱防护）
// 覆盖规格：docs/spec/modules/I6-可观测性-备份与安全工程.md（I6-01..I6-08、I6-10、I6-11）。

import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { isIP } from 'node:net'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AppError } from '@platform/core'
import type { Db, PlatformCtx } from '@platform/db'

export type LogLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR'
export type SloBreachCode = 'BUYER_AVAILABILITY' | 'INQUIRY_INGEST' | 'PUBLISH_SUCCESS' | 'ADMIN_API_P95'
export type DrillKind = 'BACKUP_RESTORE' | 'BREACH_RESPONSE'
export type BackupDrillType = 'PITR' | 'SNAPSHOT'
export type DrillOutcome = 'PASSED' | 'FAILED'

export interface StructuredLogEntry {
  readonly id: string
  readonly timestampIso: string
  readonly level: LogLevel
  readonly tenantId: string | null
  readonly requestId: string
  readonly traceId: string
  readonly event: string
  readonly sanitizedContext: Readonly<Record<string, unknown>>
}

export interface ObservabilityMetricsSnapshot {
  readonly totalLogs: number
  readonly errorLogs: number
  readonly ssrfBlockedCount: number
  readonly rateLimitedCount: number
}

export interface DrillRecordSummary {
  readonly id: string
  readonly kind: DrillKind
  readonly breachIncidentId: string | null
  readonly backupType: BackupDrillType | null
  readonly outcome: DrillOutcome
  readonly dataVerified: boolean
  readonly durationSeconds: number
  readonly findings: string | null
}

export interface EnvelopeCiphertext {
  readonly keyVersion: string
  readonly wrapIvBase64: string
  readonly wrappedDekBase64: string
  readonly wrapTagBase64: string
  readonly dataIvBase64: string
  readonly ciphertextBase64: string
  readonly dataTagBase64: string
}

export interface EnvelopeCryptoVault {
  encryptField(input: { tenantId: string; fieldName: string; plaintext: string }): EnvelopeCiphertext
  decryptField(input: { tenantId: string; fieldName: string; ciphertext: EnvelopeCiphertext }): string
  addMasterKeyAndActivate(version: string, keyMaterial: string): void
  rewrapCiphertext(input: { tenantId: string; fieldName: string; ciphertext: EnvelopeCiphertext }): EnvelopeCiphertext
}

export interface SecurityAndObservabilityService {
  redactSensitivePayload(payload: unknown): unknown
  emitStructuredLog(input: {
    level: LogLevel
    tenantId: string | null
    requestId: string
    traceId: string
    event: string
    context?: Readonly<Record<string, unknown>>
  }): StructuredLogEntry
  listTenantLogs(tenantId: string): readonly StructuredLogEntry[]
  getObservabilityMetrics(): ObservabilityMetricsSnapshot
  evaluateSloObjectives(input: { buyerSiteAvailabilityBps: number; inquiryIngestSuccessBps: number; publishSuccessBps: number; adminApiP95Ms: number }): {
    allMet: boolean
    breaches: readonly SloBreachCode[]
  }
  classifyAlertRouting(alertKind: string): {
    paging: 'WAKE_ONCALL_24X7' | 'WORK_HOURS_ONLY'
    queue: 'CRITICAL_PAGER' | 'DAYTIME_OPS'
  }
  recordBackupRestoreDrill(
    ctx: PlatformCtx,
    input: {
      backupType: BackupDrillType
      recoveryPoint: Date
      startedAt: Date
      finishedAt: Date
      outcome: DrillOutcome
      dataVerified: boolean
      findings?: string
      performedBy?: string
    },
  ): Promise<{ id: string; durationSeconds: number }>
  recordBreachResponseDrill(
    ctx: PlatformCtx,
    input: {
      breachIncidentId?: string | null
      startedAt: Date
      finishedAt: Date
      outcome: DrillOutcome
      findings?: string
      performedBy?: string
    },
  ): Promise<{ id: string; durationSeconds: number }>
  listDrillRecords(ctx: PlatformCtx, kind?: DrillKind): Promise<readonly DrillRecordSummary[]>
  assertSafePublicWebhookOrFetchUrl(
    rawUrl: string,
    resolveIps?: (hostname: string) => Promise<readonly string[]>,
  ): Promise<{ normalizedUrl: string; verifiedIps: readonly string[] }>
  assertSafeRedirectTarget(
    fromUrl: string,
    location: string,
    resolveIps?: (hostname: string) => Promise<readonly string[]>,
  ): Promise<{ normalizedUrl: string; verifiedIps: readonly string[] }>
  encodeHtmlOutput(raw: string): string
  verifyCsrfTokenPair(cookieToken: string, headerToken: string): boolean
  consumeTenantRateLimit(input: { tenantId: string; bucket: string; maxRequests: number; windowMs: number; nowMs?: number }): {
    allowed: boolean
    remaining: number
  }
  inspectUntrustedUploadInSandbox(input: { fileName: string; declaredMime: string; bytes: Uint8Array; maxBytes?: number }): { safe: boolean; reason?: string }
  renderSecurityTxt(input: { contactEmail: string; policyUrl: string; expiresIso: string }): string
  auditIncidentRunbooksAndSupplyChain(): {
    compliant: boolean
    runbookCount: number
    supplyChainGates: readonly string[]
  }
}

const SENSITIVE_KEY_NAMES = new Set([
  'authorization',
  'proxyauthorization',
  'cookie',
  'setcookie',
  'token',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'secret',
  'clientsecret',
  'webhooksecret',
  'signingsecret',
  'password',
  'passwd',
  'pwd',
  'apikey',
  'xapikey',
  'privatekey',
  'masterkey',
])

const CRITICAL_24X7_ALERTS = new Set(['BUYER_SITE_MASS_OUTAGE', 'INQUIRY_LOSS', 'PAYMENT_WEBHOOK_BACKLOG', 'SUSPECTED_DATA_BREACH'])

/** 上传白名单：扩展名 -> 允许的声明 MIME（二者必须一致） */
const UPLOAD_ALLOWLIST: Readonly<Record<string, readonly string[]>> = {
  '.png': ['image/png'],
  '.jpg': ['image/jpeg'],
  '.jpeg': ['image/jpeg'],
  '.gif': ['image/gif'],
  '.pdf': ['application/pdf'],
  '.txt': ['text/plain'],
  '.csv': ['text/csv'],
}

function decodeNumericEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);?/gi, (_, h: string) => safeFromCodePoint(Number.parseInt(h, 16)))
    .replace(/&#(\d+);?/g, (_, d: string) => safeFromCodePoint(Number.parseInt(d, 10)))
    .replace(/&colon;/gi, ':')
    .replace(/&tab;|&newline;/gi, '')
}

function safeFromCodePoint(cp: number): string {
  return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ''
}

const LOCAL_PART_CHAR_RE = /[A-Za-z0-9._%+-]/
const DOMAIN_CHAR_RE = /[A-Za-z0-9.-]/
const ASCII_LETTER_RE = /[A-Za-z]/

/** 线性扫描式邮箱脱敏：以 @ 为锚点向两侧扩展，避免正则对长串的二次回溯（ReDoS） */
function redactEmails(text: string): string {
  if (!text.includes('@')) return text
  let out = ''
  let cursor = 0
  let at = text.indexOf('@')
  while (at !== -1) {
    let start = at
    while (start > cursor && LOCAL_PART_CHAR_RE.test(text.charAt(start - 1))) start -= 1
    let runEnd = at + 1
    while (runEnd < text.length && DOMAIN_CHAR_RE.test(text.charAt(runEnd))) runEnd += 1
    let matchEnd = -1
    if (start < at) {
      for (let dot = runEnd - 1; dot > at + 1; dot -= 1) {
        if (text.charAt(dot) !== '.') continue
        let letterEnd = dot + 1
        while (letterEnd < runEnd && ASCII_LETTER_RE.test(text.charAt(letterEnd))) letterEnd += 1
        if (letterEnd - dot - 1 >= 2) {
          matchEnd = letterEnd
          break
        }
      }
    }
    if (matchEnd !== -1) {
      out += `${text.slice(cursor, start)}[REDACTED_EMAIL]`
      cursor = matchEnd
      at = text.indexOf('@', cursor)
    } else {
      at = text.indexOf('@', at + 1)
    }
  }
  return out + text.slice(cursor)
}

const UUID_PLACEHOLDER_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const CARD_CANDIDATE_RE = /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g

const SENSITIVE_KEY_FRAGMENTS = [
  'token',
  'secret',
  'password',
  'passwd',
  'apikey',
  'privatekey',
  'masterkey',
  'accesskey',
  'authorization',
  'credential',
  'cookie',
  'sessionid',
  'sessionkey',
  'passport',
  'cardnumber',
  'creditcard',
  // 个人数据键
  'buyername',
  'contactname',
  'customername',
  'fullname',
  'firstname',
  'lastname',
  'surname',
  'givenname',
  'familyname',
  'dateofbirth',
  'nationalid',
  'idnumber',
  'phone',
  'mobile',
  'email',
  'address',
]

/** 过短的键名只做整词匹配，避免 shipping、mapping 之类被误伤 */
const SENSITIVE_EXACT_SHORT_KEYS = new Set(['pwd', 'pin', 'otp', 'cvv', 'cvc', 'ssn', 'dob', 'iban'])

function normalizeKeyForRedact(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function isSensitiveKey(key: string): boolean {
  const norm = normalizeKeyForRedact(key)
  if (SENSITIVE_KEY_NAMES.has(norm) || SENSITIVE_EXACT_SHORT_KEYS.has(norm)) return true
  return SENSITIVE_KEY_FRAGMENTS.some((frag) => norm.includes(frag))
}

const BEARER_REDACT_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi
const BASIC_REDACT_RE = /\bBasic\s+[A-Za-z0-9+/=]{8,}/gi
const JWT_REDACT_RE = /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g
const QUERY_SECRET_RE = /([?&;](?:access_token|refresh_token|id_token|token|sig|signature|api_key|apikey|client_secret|secret|password)=)[^&\s#"'<>]+/gi
/** 键名关键字紧跟 : 或 =（含 JSON 的 "key":"value"）时遮蔽其值；关键字前不带无界前缀，避免回溯 */
const KEYWORD_VALUE_RE =
  /(password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|authorization|credential)("?\s{0,8}[:=]\s{0,8}"?)[^\s"',;&}\]]+/gi
const INTL_PHONE_RE = /\+\d[\d .-]{5,17}\d/g
const BARE_PHONE_RE = /(?<![\w.-])\d{10,11}(?![\w.-])/g
const CN_SPACED_PHONE_RE = /(?<![\w.-])1[3-9]\d[ -]?\d{4}[ -]?\d{4}(?![\w.-])/g
const NA_SPACED_PHONE_RE = /(?<![\w.-])\d{3}[ -]\d{3}[ -]\d{4}(?![\w.-])/g

function redactTextValue(raw: string, seen: WeakSet<object> = new WeakSet<object>()): string {
  const trimmed = raw.trim()
  if (trimmed.length >= 2 && (trimmed.startsWith('{') || trimmed.startsWith('['))) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (parsed !== null && typeof parsed === 'object') {
        return JSON.stringify(redactRecursive(parsed, seen))
      }
    } catch {
      // 不是合法 JSON：按普通文本继续脱敏
    }
  }

  const preservedUuids: string[] = []
  const withPlaceholders = raw.replace(UUID_PLACEHOLDER_RE, (match) => {
    const idx = preservedUuids.length
    preservedUuids.push(match)
    return `__UUID_SLOT_${idx}__`
  })

  const scrubbed = redactEmails(
    withPlaceholders
      .replace(BEARER_REDACT_RE, 'Bearer [REDACTED_TOKEN]')
      .replace(BASIC_REDACT_RE, 'Basic [REDACTED_TOKEN]')
      .replace(JWT_REDACT_RE, '[REDACTED_TOKEN]')
      .replace(QUERY_SECRET_RE, '$1[REDACTED_TOKEN]')
      .replace(KEYWORD_VALUE_RE, '$1$2[REDACTED_SECRET]'),
  )
    .replace(CARD_CANDIDATE_RE, '[REDACTED_CARD]')
    .replace(INTL_PHONE_RE, '[REDACTED_PHONE]')
    .replace(CN_SPACED_PHONE_RE, '[REDACTED_PHONE]')
    .replace(NA_SPACED_PHONE_RE, '[REDACTED_PHONE]')
    .replace(BARE_PHONE_RE, '[REDACTED_PHONE]')

  return scrubbed.replace(/__UUID_SLOT_(\d+)__/g, (_, idxStr) => preservedUuids[Number(idxStr)] ?? '')
}

function setOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true })
}

/** 输出保证是纯数据：无函数、无 toJSON、二进制只留占位 */
function redactRecursive(value: unknown, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === 'string') return redactTextValue(value, seen)
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'function' || typeof value === 'symbol') return undefined
  if (typeof value !== 'object') return value

  if (ArrayBuffer.isView(value)) return `[BINARY ${value.byteLength} bytes]`
  if (value instanceof ArrayBuffer) return `[BINARY ${value.byteLength} bytes]`
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString()

  if (seen.has(value)) return '[CIRCULAR]'
  seen.add(value)

  try {
    if (Array.isArray(value)) {
      return value.map((item) => {
        const r = redactRecursive(item, seen)
        return r === undefined ? null : r
      })
    }
    if (value instanceof Set) {
      return [...value].map((item) => redactRecursive(item, seen) ?? null)
    }
    if (value instanceof Error) {
      return { name: value.name, message: redactTextValue(value.message, seen) }
    }

    const entries: [string, unknown][] =
      value instanceof Map ? [...value.entries()].map(([k, v]) => [String(k), v]) : Object.entries(value as Record<string, unknown>)
    const out: Record<string, unknown> = {}
    for (const [k, v] of entries) {
      if (k === 'toJSON' || typeof v === 'function' || typeof v === 'symbol') continue
      if (isSensitiveKey(k)) {
        setOwn(out, k, '[REDACTED_SECRET]')
      } else {
        const r = redactRecursive(v, seen)
        if (r !== undefined) setOwn(out, k, r)
      }
    }
    return out
  } finally {
    seen.delete(value)
  }
}

function deriveKek(keyMaterial: string): Buffer {
  const trimmed = keyMaterial.trim()
  if (!trimmed) {
    throw new AppError('invalid_input', '主密钥材料不能为空')
  }
  return createHash('sha256').update(`i6-envelope-kek:${trimmed}`, 'utf8').digest()
}

function buildEnvelopeAad(tenantId: string, fieldName: string): Buffer {
  const tid = tenantId.trim()
  const fld = fieldName.trim()
  if (!tid || !fld) {
    throw new AppError('invalid_input', '信封加密必须提供非空 tenantId 与 fieldName')
  }
  return Buffer.from(`tenant:${tid}|field:${fld}`, 'utf8')
}

/** I6-05：基于 AES-256-GCM 与租户+字段 AAD 绑定的两层信封加密库（支持平滑主密钥轮换） */
export function createEnvelopeCryptoVault(initialMasterKeys: Readonly<Record<string, string>>, activeKeyVersion: string): EnvelopeCryptoVault {
  const keks = new Map<string, Buffer>()
  for (const [ver, material] of Object.entries(initialMasterKeys)) {
    keks.set(ver, deriveKek(material))
  }
  if (!keks.has(activeKeyVersion)) {
    throw new AppError('invalid_input', `初始激活主密钥版本不存在: ${activeKeyVersion}`)
  }
  let currentVersion = activeKeyVersion

  const unwrapDekOrThrow = (tenantId: string, fieldName: string, ciphertext: EnvelopeCiphertext): { dek: Buffer; aad: Buffer } => {
    const kek = keks.get(ciphertext.keyVersion)
    if (!kek) {
      throw new AppError('forbidden', `未知或已吊销的主密钥版本: ${ciphertext.keyVersion}`)
    }
    const aad = buildEnvelopeAad(tenantId, fieldName)
    try {
      const wrapDecipher = createDecipheriv('aes-256-gcm', kek, Buffer.from(ciphertext.wrapIvBase64, 'base64'))
      wrapDecipher.setAAD(aad)
      wrapDecipher.setAuthTag(Buffer.from(ciphertext.wrapTagBase64, 'base64'))
      const dek = Buffer.concat([wrapDecipher.update(Buffer.from(ciphertext.wrappedDekBase64, 'base64')), wrapDecipher.final()])
      return { dek, aad }
    } catch {
      throw new AppError('forbidden', '信封密钥解包失败：租户或字段上下文不匹配或密文已被篡改')
    }
  }

  return {
    encryptField({ tenantId, fieldName, plaintext }) {
      const kek = keks.get(currentVersion)
      if (!kek) {
        throw new AppError('precondition_failed', '当前激活主密钥不可用')
      }
      const aad = buildEnvelopeAad(tenantId, fieldName)
      const dek = randomBytes(32)

      const dataIv = randomBytes(12)
      const dataCipher = createCipheriv('aes-256-gcm', dek, dataIv)
      dataCipher.setAAD(aad)
      const encryptedData = Buffer.concat([dataCipher.update(plaintext, 'utf8'), dataCipher.final()])
      const dataTag = dataCipher.getAuthTag()

      const wrapIv = randomBytes(12)
      const wrapCipher = createCipheriv('aes-256-gcm', kek, wrapIv)
      wrapCipher.setAAD(aad)
      const wrappedDek = Buffer.concat([wrapCipher.update(dek), wrapCipher.final()])
      const wrapTag = wrapCipher.getAuthTag()

      return {
        keyVersion: currentVersion,
        wrapIvBase64: wrapIv.toString('base64'),
        wrappedDekBase64: wrappedDek.toString('base64'),
        wrapTagBase64: wrapTag.toString('base64'),
        dataIvBase64: dataIv.toString('base64'),
        ciphertextBase64: encryptedData.toString('base64'),
        dataTagBase64: dataTag.toString('base64'),
      }
    },

    decryptField({ tenantId, fieldName, ciphertext }) {
      const { dek, aad } = unwrapDekOrThrow(tenantId, fieldName, ciphertext)
      try {
        const dataDecipher = createDecipheriv('aes-256-gcm', dek, Buffer.from(ciphertext.dataIvBase64, 'base64'))
        dataDecipher.setAAD(aad)
        dataDecipher.setAuthTag(Buffer.from(ciphertext.dataTagBase64, 'base64'))
        const plainBuf = Buffer.concat([dataDecipher.update(Buffer.from(ciphertext.ciphertextBase64, 'base64')), dataDecipher.final()])
        return plainBuf.toString('utf8')
      } catch {
        throw new AppError('forbidden', '字段密文鉴权解密失败：租户或字段名不匹配')
      }
    },

    addMasterKeyAndActivate(version, keyMaterial) {
      const ver = version.trim()
      if (!ver) {
        throw new AppError('invalid_input', '主密钥版本号不能为空')
      }
      if (keks.has(ver)) {
        throw new AppError('conflict', `主密钥版本号已存在，不可覆盖: ${ver}`)
      }
      keks.set(ver, deriveKek(keyMaterial))
      currentVersion = ver
    },

    rewrapCiphertext({ tenantId, fieldName, ciphertext }) {
      const { dek, aad } = unwrapDekOrThrow(tenantId, fieldName, ciphertext)
      const newKek = keks.get(currentVersion)
      if (!newKek) {
        throw new AppError('precondition_failed', '目标主密钥不存在')
      }

      const wrapIv = randomBytes(12)
      const wrapCipher = createCipheriv('aes-256-gcm', newKek, wrapIv)
      wrapCipher.setAAD(aad)
      const wrappedDek = Buffer.concat([wrapCipher.update(dek), wrapCipher.final()])
      const wrapTag = wrapCipher.getAuthTag()

      return {
        keyVersion: currentVersion,
        wrapIvBase64: wrapIv.toString('base64'),
        wrappedDekBase64: wrappedDek.toString('base64'),
        wrapTagBase64: wrapTag.toString('base64'),
        dataIvBase64: ciphertext.dataIvBase64,
        ciphertextBase64: ciphertext.ciphertextBase64,
        dataTagBase64: ciphertext.dataTagBase64,
      }
    },
  }
}

function isDisallowedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p))
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true
  }
  const [a = 0, b = 0, c = 0] = parts
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true // 链路本地与云元数据 169.254.169.254
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true
  if (a === 192 && b === 88 && c === 99) return true
  if (a === 198 && (b === 18 || b === 19 || b === 51)) return true
  if (a === 203 && b === 0 && c === 113) return true
  if (a >= 224) return true // 多播与保留段
  return false
}

function parseIpv6Bytes(ip: string): number[] | null {
  let text = ip
  const tail: number[] = []
  const lastColon = text.lastIndexOf(':')
  const maybeV4 = text.slice(lastColon + 1)
  if (maybeV4.includes('.')) {
    if (isIP(maybeV4) !== 4) return null
    const v4 = maybeV4.split('.').map(Number)
    tail.push((((v4[0] ?? 0) << 8) | (v4[1] ?? 0)) & 0xffff, (((v4[2] ?? 0) << 8) | (v4[3] ?? 0)) & 0xffff)
    text = text.slice(0, lastColon + 1) + '0:0'
  }
  const halves = text.split('::')
  if (halves.length > 2) return null
  const toGroups = (part: string): number[] | null => {
    if (part === '') return []
    const out: number[] = []
    for (const g of part.split(':')) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null
      out.push(Number.parseInt(g, 16))
    }
    return out
  }
  const head = toGroups(halves[0] ?? '')
  const rest = halves.length === 2 ? toGroups(halves[1] ?? '') : []
  if (!head || !rest) return null
  let groups: number[]
  if (halves.length === 2) {
    const fill = 8 - head.length - rest.length
    if (fill < 1) return null
    groups = [...head, ...new Array<number>(fill).fill(0), ...rest]
  } else {
    groups = head
  }
  if (groups.length !== 8) return null
  if (tail.length === 2) {
    groups[6] = tail[0] ?? 0
    groups[7] = tail[1] ?? 0
  }
  return groups.flatMap((g) => [(g >> 8) & 0xff, g & 0xff])
}

function isDisallowedIpv6(ip: string): boolean {
  const b = parseIpv6Bytes(ip)
  if (!b) return true
  const v4 = (o: number): string => `${b[o]}.${b[o + 1]}.${b[o + 2]}.${b[o + 3]}`
  const zeroUpTo = (n: number): boolean => b.slice(0, n).every((x) => x === 0)
  if (zeroUpTo(10)) {
    // ::/128、::1、::/96 IPv4 兼容、::ffff:0:0/96 IPv4 映射
    if (b[10] === 0xff && b[11] === 0xff) return isDisallowedIpv4(v4(12))
    if (b[10] === 0 && b[11] === 0) return true
  }
  // ::ffff:0:0:0/96 IPv4 转换地址（SIIT，RFC 2765）：校验内嵌 IPv4
  if (b.slice(0, 8).every((x) => x === 0) && b[8] === 0xff && b[9] === 0xff && b[10] === 0 && b[11] === 0) return isDisallowedIpv4(v4(12))
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) {
    // 64:ff9b::/96 NAT64 校验内嵌 IPv4；64:ff9b:1::/48 本地用途一律拒绝
    if (b.slice(4, 12).every((x) => x === 0)) return isDisallowedIpv4(v4(12))
    return true
  }
  if (b[0] === 0x20 && b[1] === 0x02) return isDisallowedIpv4(v4(2)) // 6to4 2002::/16
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x00 && b[3] === 0x00) return true // Teredo 2001::/32
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return true // 文档 2001:db8::/32
  if (b[0] === 0x01 && b[1] === 0x00 && b.slice(2, 8).every((x) => x === 0)) return true // 100::/64 丢弃前缀
  if (((b[0] ?? 0) & 0xfe) === 0xfc) return true // fc00::/7
  if (b[0] === 0xfe && ((b[1] ?? 0) & 0xc0) >= 0x80) return true // fe80::/10 与 fec0::/10
  if (b[0] === 0xff) return true // 多播
  return false
}

function isDisallowedIpAddress(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase()
  if (ip.includes('%')) return true
  const ver = isIP(ip)
  if (ver === 4) return isDisallowedIpv4(ip)
  if (ver === 6) return isDisallowedIpv6(ip)
  return true
}

function startsWithBytes(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.byteLength < prefix.length) return false
  for (let i = 0; i < prefix.length; i += 1) {
    if (bytes[i] !== prefix[i]) return false
  }
  return true
}

const BINARY_ACTIVE_CONTENT_RE = /<\s{0,16}(?:html|script|iframe|object|embed|!doctype)|javascript:/i
const PLAIN_NUMBER_CELL_RE = /^[+-]?\d+(?:\.\d+)?$/

/** 线性解析 CSV（支持引号），任一单元格以 = + - @ 开头（纯数字除外）即判有公式注入风险 */
function csvHasFormulaCell(text: string): boolean {
  const isFormula = (cell: string): boolean => {
    let from = 0
    while (from < cell.length && cell.charCodeAt(from) <= 0x20) from += 1
    const c = cell.slice(from)
    if (c === '' || PLAIN_NUMBER_CELL_RE.test(c.trimEnd())) return false
    return '=+-@'.includes(c.charAt(0))
  }
  let cell = ''
  let inQuotes = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charAt(i)
    if (inQuotes) {
      if (ch === '"') {
        if (text.charAt(i + 1) === '"') {
          cell += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        cell += ch
      }
    } else if (ch === '"' && cell.trim() === '') {
      inQuotes = true
      cell = ''
    } else if (ch === ',' || ch === ';' || ch === '\t' || ch === '\n' || ch === '\r') {
      if (isFormula(cell)) return true
      cell = ''
    } else {
      cell += ch
    }
  }
  return isFormula(cell)
}

/** 创建 M-I6 可观测性、真库演练账本与安全防护基线服务 */
export function createSecurityAndObservabilityService(opts: { db: Db }): SecurityAndObservabilityService {
  const { db } = opts
  const logs: StructuredLogEntry[] = []
  const rateWindows = new Map<string, number[]>()
  let errorLogs = 0
  let ssrfBlockedCount = 0
  let rateLimitedCount = 0

  const assertSafeUrl = async (
    rawUrl: string,
    resolveIps?: (hostname: string) => Promise<readonly string[]>,
  ): Promise<{ normalizedUrl: string; verifiedIps: readonly string[] }> => {
    const rejectSsrf = (reason: string): never => {
      ssrfBlockedCount += 1
      throw new AppError('forbidden', `SSRF 安全拦截：${reason}`)
    }

    let parsed: URL
    try {
      parsed = new URL(rawUrl)
    } catch {
      return rejectSsrf('URL 语法不合法')
    }

    if (parsed.protocol !== 'https:') {
      return rejectSsrf(`仅允许 https 公网协议，已拦截 ${parsed.protocol}`)
    }
    if (parsed.username || parsed.password) {
      return rejectSsrf('禁止在外部请求 URL 中携带内嵌凭据')
    }

    let host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase()
    // 去掉 FQDN 尾点（localhost. 与 localhost 等价），再查内部主机名黑名单
    while (host.endsWith('.')) host = host.slice(0, -1)
    if (
      !host ||
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host === 'metadata.google.internal'
    ) {
      return rejectSsrf(`禁止访问内部主机名: ${host}`)
    }

    let ips: readonly string[]
    if (isIP(host) !== 0) {
      ips = [host]
    } else {
      try {
        if (resolveIps) {
          ips = await resolveIps(host)
        } else {
          const records = await lookup(host, { all: true })
          ips = records.map((r) => r.address)
        }
      } catch {
        return rejectSsrf(`DNS 解析失败: ${host}`)
      }
    }

    if (ips.length === 0) {
      return rejectSsrf(`主机名未解析出有效公网 IP: ${host}`)
    }
    for (const ip of ips) {
      if (isDisallowedIpAddress(ip)) {
        return rejectSsrf(`目标解析结果包含内网、环回或云元数据地址: ${ip}`)
      }
    }

    return {
      normalizedUrl: parsed.toString(),
      verifiedIps: [...ips],
    }
  }

  return {
    redactSensitivePayload(payload) {
      return redactRecursive(payload, new WeakSet<object>())
    },

    emitStructuredLog(input) {
      const sanitized = (redactRecursive(input.context ?? {}, new WeakSet<object>()) ?? {}) as Record<string, unknown>
      const entry: StructuredLogEntry = {
        id: randomUUID(),
        timestampIso: new Date().toISOString(),
        level: input.level,
        tenantId: input.tenantId,
        requestId: input.requestId,
        traceId: input.traceId,
        event: redactTextValue(input.event),
        sanitizedContext: sanitized,
      }
      logs.push(entry)
      if (input.level === 'ERROR') {
        errorLogs += 1
      }
      return entry
    },

    listTenantLogs(tenantId) {
      if (!tenantId.trim()) return []
      return logs.filter((entry) => entry.tenantId === tenantId)
    },

    getObservabilityMetrics() {
      return {
        totalLogs: logs.length,
        errorLogs,
        ssrfBlockedCount,
        rateLimitedCount,
      }
    },

    evaluateSloObjectives(input) {
      const breaches: SloBreachCode[] = []
      if (input.buyerSiteAvailabilityBps < 9990) breaches.push('BUYER_AVAILABILITY')
      if (input.inquiryIngestSuccessBps < 9995) breaches.push('INQUIRY_INGEST')
      if (input.publishSuccessBps < 9900) breaches.push('PUBLISH_SUCCESS')
      if (input.adminApiP95Ms > 500) breaches.push('ADMIN_API_P95')
      return {
        allMet: breaches.length === 0,
        breaches,
      }
    },

    classifyAlertRouting(alertKind) {
      if (CRITICAL_24X7_ALERTS.has(alertKind)) {
        return { paging: 'WAKE_ONCALL_24X7', queue: 'CRITICAL_PAGER' }
      }
      return { paging: 'WORK_HOURS_ONLY', queue: 'DAYTIME_OPS' }
    },

    async recordBackupRestoreDrill(ctx, input) {
      if (input.outcome === 'PASSED' && !input.dataVerified) {
        throw new AppError('validation_failed', '恢复演练标记为 PASSED 前必须完成数据一致性核验（dataVerified=true）')
      }
      if (input.outcome === 'FAILED' && !input.findings?.trim()) {
        throw new AppError('validation_failed', '恢复演练失败时必须填写发现的问题与改进项（findings）')
      }
      if (input.finishedAt.getTime() > Date.now()) {
        throw new AppError('validation_failed', '演练结束时刻不能晚于当前时间')
      }

      return db.asPlatform(ctx, async (tx) => {
        const res = await tx.query<{ id: string; duration_seconds: number }>(
          `INSERT INTO drill_record (
             kind, backup_type, recovery_point, started_at, finished_at,
             outcome, data_verified, findings, performed_by
           ) VALUES (
             'BACKUP_RESTORE', $1, $2::timestamptz, $3::timestamptz, $4::timestamptz,
             $5, $6, $7, $8
           )
           RETURNING id, EXTRACT(EPOCH FROM duration)::int AS duration_seconds`,
          [
            input.backupType,
            input.recoveryPoint.toISOString(),
            input.startedAt.toISOString(),
            input.finishedAt.toISOString(),
            input.outcome,
            input.dataVerified,
            input.findings?.trim() ?? null,
            input.performedBy ?? ctx.staffId,
          ],
        )
        const row = res.rows[0]
        if (!row) {
          throw new AppError('precondition_failed', '写入恢复演练记录失败')
        }

        await tx.query(
          `INSERT INTO audit_log (actor_type, action, target_type, target_id, metadata)
           VALUES ('STAFF', 'i6.drill.backup_restore', 'drill_record', $1, $2::jsonb)`,
          [
            row.id,
            JSON.stringify({
              backupType: input.backupType,
              outcome: input.outcome,
              durationSeconds: row.duration_seconds,
            }),
          ],
        )

        return { id: row.id, durationSeconds: row.duration_seconds }
      })
    },

    async recordBreachResponseDrill(ctx, input) {
      if (input.outcome === 'FAILED' && !input.findings?.trim()) {
        throw new AppError('validation_failed', '泄露响应演练失败时必须填写 findings')
      }
      if (input.finishedAt.getTime() > Date.now()) {
        throw new AppError('validation_failed', '演练结束时刻不能晚于当前时间')
      }

      return db.asPlatform(ctx, async (tx) => {
        const res = await tx.query<{ id: string; duration_seconds: number }>(
          `INSERT INTO drill_record (
             kind, breach_incident_id, started_at, finished_at,
             outcome, data_verified, findings, performed_by
           ) VALUES (
             'BREACH_RESPONSE', $1, $2::timestamptz, $3::timestamptz,
             $4, false, $5, $6
           )
           RETURNING id, EXTRACT(EPOCH FROM duration)::int AS duration_seconds`,
          [
            input.breachIncidentId ?? null,
            input.startedAt.toISOString(),
            input.finishedAt.toISOString(),
            input.outcome,
            input.findings?.trim() ?? null,
            input.performedBy ?? ctx.staffId,
          ],
        )
        const row = res.rows[0]
        if (!row) {
          throw new AppError('precondition_failed', '写入泄露响应演练记录失败')
        }

        await tx.query(
          `INSERT INTO audit_log (actor_type, action, target_type, target_id, metadata)
           VALUES ('STAFF', 'i6.drill.breach_response', 'drill_record', $1, $2::jsonb)`,
          [
            row.id,
            JSON.stringify({
              breachIncidentId: input.breachIncidentId ?? null,
              outcome: input.outcome,
              durationSeconds: row.duration_seconds,
            }),
          ],
        )

        return { id: row.id, durationSeconds: row.duration_seconds }
      })
    },

    async listDrillRecords(ctx, kind) {
      return db.asPlatform(ctx, async (tx) => {
        const params: unknown[] = []
        const whereClause = kind ? `WHERE kind = $1` : ''
        if (kind) params.push(kind)

        const res = await tx.query<{
          id: string
          kind: DrillKind
          breach_incident_id: string | null
          backup_type: BackupDrillType | null
          outcome: DrillOutcome
          data_verified: boolean
          duration_seconds: number
          findings: string | null
        }>(
          `SELECT id, kind, breach_incident_id, backup_type, outcome, data_verified,
                  EXTRACT(EPOCH FROM duration)::int AS duration_seconds, findings
             FROM drill_record
             ${whereClause}
            ORDER BY finished_at DESC`,
          params,
        )

        return res.rows.map((r) => ({
          id: r.id,
          kind: r.kind,
          breachIncidentId: r.breach_incident_id,
          backupType: r.backup_type,
          outcome: r.outcome,
          dataVerified: r.data_verified,
          durationSeconds: r.duration_seconds,
          findings: r.findings,
        }))
      })
    },

    assertSafePublicWebhookOrFetchUrl: assertSafeUrl,

    async assertSafeRedirectTarget(fromUrl, location, resolveIps) {
      let target: URL
      try {
        target = new URL(location, fromUrl)
      } catch {
        ssrfBlockedCount += 1
        throw new AppError('forbidden', 'SSRF 安全拦截：重定向目标不合法')
      }
      return assertSafeUrl(target.toString(), resolveIps)
    },

    encodeHtmlOutput(raw) {
      return raw.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
    },

    verifyCsrfTokenPair(cookieToken, headerToken) {
      if (!cookieToken || !headerToken) return false
      const a = Buffer.from(cookieToken, 'utf8')
      const b = Buffer.from(headerToken, 'utf8')
      if (a.byteLength === 0 || a.byteLength !== b.byteLength) return false
      return timingSafeEqual(a, b)
    },

    consumeTenantRateLimit(input) {
      const now = input.nowMs ?? Date.now()
      const key = `${input.tenantId}\0${input.bucket}`
      const prev = rateWindows.get(key) ?? []
      const active = prev.filter((ts) => now - ts < input.windowMs)

      if (active.length >= input.maxRequests) {
        rateWindows.set(key, active)
        rateLimitedCount += 1
        return { allowed: false, remaining: 0 }
      }

      active.push(now)
      rateWindows.set(key, active)
      return {
        allowed: true,
        remaining: Math.max(0, input.maxRequests - active.length),
      }
    },

    inspectUntrustedUploadInSandbox(input) {
      const maxBytes = input.maxBytes ?? 10 * 1024 * 1024
      if (input.bytes.byteLength === 0) {
        return { safe: false, reason: '上传文件内容为空' }
      }
      if (input.bytes.byteLength > maxBytes) {
        return { safe: false, reason: `文件体积超出上限 ${maxBytes} 字节` }
      }

      const lowerName = input.fileName.trim().toLowerCase()
      const dotIdx = lowerName.lastIndexOf('.')
      const ext = dotIdx >= 0 ? lowerName.slice(dotIdx) : ''
      const declaredBase = (input.declaredMime.split(';')[0] ?? '').trim().toLowerCase()
      if (ext === '.svg' || declaredBase.includes('svg')) {
        return { safe: false, reason: '一律拒收 SVG 上传（可内嵌脚本、外部引用与样式表）' }
      }
      const allowedMimes = UPLOAD_ALLOWLIST[ext]
      if (!allowedMimes) {
        return { safe: false, reason: `扩展名不在上传白名单内: ${ext || '(无扩展名)'}` }
      }
      const mime = (input.declaredMime.split(';')[0] ?? '').trim().toLowerCase()
      if (!allowedMimes.includes(mime)) {
        return { safe: false, reason: `声明 MIME ${mime || '(空)'} 与扩展名 ${ext} 不一致或不在白名单内` }
      }

      // 拦截常见原生可执行文件魔数（PE MZ / ELF / Mach-O / Shebang）
      if (
        startsWithBytes(input.bytes, [0x4d, 0x5a]) ||
        startsWithBytes(input.bytes, [0x7f, 0x45, 0x4c, 0x46]) ||
        startsWithBytes(input.bytes, [0xcf, 0xfa, 0xed, 0xfe]) ||
        startsWithBytes(input.bytes, [0xfe, 0xed, 0xfa, 0xcf]) ||
        startsWithBytes(input.bytes, [0x23, 0x21])
      ) {
        return { safe: false, reason: '检测到可执行二进制或脚本文件头魔数' }
      }

      if (mime === 'image/png' && !startsWithBytes(input.bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
        return { safe: false, reason: 'PNG 文件签名魔数与声明 MIME 不一致' }
      }
      if (mime === 'image/jpeg' && !startsWithBytes(input.bytes, [0xff, 0xd8, 0xff])) {
        return { safe: false, reason: 'JPEG 文件签名魔数与声明 MIME 不一致' }
      }
      if (mime === 'image/gif' && !startsWithBytes(input.bytes, [0x47, 0x49, 0x46, 0x38])) {
        return { safe: false, reason: 'GIF 文件签名魔数与声明 MIME 不一致' }
      }
      if (mime === 'application/pdf' && !startsWithBytes(input.bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
        return { safe: false, reason: 'PDF 文件头签名与声明 MIME 不一致' }
      }

      if (mime.startsWith('image/') || mime === 'application/pdf') {
        // 魔数之后任意位置出现 HTML/脚本标记都视为多语言文件（polyglot）
        const latin1 = new TextDecoder('latin1').decode(input.bytes)
        if (BINARY_ACTIVE_CONTENT_RE.test(latin1)) {
          return { safe: false, reason: '二进制文件内含 HTML 或脚本标记，疑似拼接的多语言文件' }
        }
      }

      if (mime === 'text/plain' || mime === 'text/csv') {
        if (startsWithBytes(input.bytes, [0xff, 0xfe]) || startsWithBytes(input.bytes, [0xfe, 0xff])) {
          return { safe: false, reason: '文本文件含 UTF-16/UTF-32 字节序标记，仅接受 UTF-8' }
        }
        if (input.bytes.includes(0)) {
          return { safe: false, reason: '文本文件含 NUL 字节' }
        }
        const text = decodeNumericEntities(new TextDecoder('utf-8', { fatal: false }).decode(input.bytes))
        if (/<\s*script\b|javascript:|vbscript:|\bon[a-z]+\s*=|<\s*foreignObject\b|<\s*(?:html|iframe|object|embed)\b|<!ENTITY/i.test(text)) {
          return { safe: false, reason: '内容含有内嵌脚本、事件处理器或主动内容，已在沙箱拦截' }
        }
        if (mime === 'text/csv' && csvHasFormulaCell(new TextDecoder('utf-8', { fatal: false }).decode(input.bytes))) {
          return { safe: false, reason: 'CSV 单元格以 = + - @ 开头，存在公式注入风险' }
        }
      }

      return { safe: true }
    },

    renderSecurityTxt(input) {
      for (const v of [input.contactEmail, input.policyUrl, input.expiresIso]) {
        if (/[\r\n]/.test(v)) {
          throw new AppError('invalid_input', 'security.txt 字段不得包含换行符')
        }
      }
      return [
        `Contact: mailto:${input.contactEmail.trim()}`,
        `Expires: ${input.expiresIso.trim()}`,
        'Preferred-Languages: zh, en',
        `Policy: ${input.policyUrl.trim()}`,
        '',
      ].join('\n')
    },

    auditIncidentRunbooksAndSupplyChain() {
      const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..')
      const runbooksDir = resolve(repoRoot, 'docs/engineering/runbooks')
      let runbookCount = 0
      if (existsSync(runbooksDir)) {
        const files = readdirSync(runbooksDir).filter((name) => /^\d{2}-.+\.md$/.test(name))
        for (const file of files) {
          const text = readFileSync(resolve(runbooksDir, file), 'utf8').trim()
          if (text.length > 0) runbookCount += 1
        }
      }

      const gateDefinitions: readonly { id: string; relPath: string }[] = [
        { id: 'dep-audit', relPath: 'tools/accept/dep-audit.mjs' },
        { id: 'license-gate', relPath: 'tools/accept/license-gate.mjs' },
        { id: 'secret-scan', relPath: 'tools/accept/secret-scan.mjs' },
      ]
      const presentGates = gateDefinitions.filter((g) => existsSync(resolve(repoRoot, g.relPath))).map((g) => g.id)

      return {
        compliant: runbookCount >= 5 && presentGates.length === 3,
        runbookCount,
        supplyChainGates: presentGates,
      }
    },
  }
}
