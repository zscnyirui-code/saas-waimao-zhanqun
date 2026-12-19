// FRZ-06 / ADR-0003 / 原则四：运行档位解析、生产防呆守卫、无卡号数据校验及公共安全辅助函数。

import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { AppError } from '@platform/core'
import { type AdapterImplementationKind, APP_PROFILES, type AppProfile } from './types.ts'

const FORBIDDEN_CARD_KEYS = new Set([
  'cardnumber',
  'pan',
  'primaryaccountnumber',
  'cvv',
  'cvv2',
  'cvc',
  'cvc2',
  'cid',
  'securitycode',
  'cardsecuritycode',
  'cardverificationvalue',
  'expirymonth',
  'expiryyear',
  'expirationmonth',
  'expirationyear',
  'cardexpiry',
  'trackdata',
  'track1',
  'track2',
  'magstripe',
])

/** FRZ-06 / §4 / B-017：解析运行档位；非生产态未配置默认 local，NODE_ENV=production 未配置失败关闭，非法取值抛 invalid_input（不回显原值） */
export function resolveAppProfile(env: Readonly<Record<string, string | undefined>> = process.env): AppProfile {
  const raw = env.APP_PROFILE
  if (raw === undefined || raw.trim() === '') {
    // B-017：生产构建下未设档位失败关闭，不落到 local 与公开签名种子
    if (env.NODE_ENV?.trim().toLowerCase() === 'production') {
      throw new AppError('precondition_failed', 'B-017: NODE_ENV=production 时必须显式设置 APP_PROFILE（local、staging 或 production），不能缺省为 local')
    }
    return 'local'
  }
  const normalized = raw.trim()
  if ((APP_PROFILES as readonly string[]).includes(normalized)) {
    return normalized as AppProfile
  }
  throw new AppError('invalid_input', 'B-017: 非法 APP_PROFILE 取值（仅允许 local、staging 或 production）')
}

/** ADR-0003：production 档位严禁启动任何 sandbox 实现 */
export function assertSandboxAllowed(profile: AppProfile, adapterName: string, impl: AdapterImplementationKind): void {
  if (profile === 'production' && impl === 'sandbox') {
    throw new AppError('precondition_failed', `production 档位禁止启用沙盒适配器: ${adapterName}`, { profile, adapterName, impl })
  }
}

/** 原则四（平台不碰卡号）：Luhn 校验，识别 13–19 位疑似银行卡号 */
function passesLuhn(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19) {
    return false
  }
  let sum = 0
  let doubleDigit = false
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    const ch = digits.charCodeAt(i) - 48
    if (ch < 0 || ch > 9) {
      return false
    }
    let val = ch
    if (doubleDigit) {
      val *= 2
      if (val > 9) {
        val -= 9
      }
    }
    sum += val
    doubleDigit = !doubleDigit
  }
  return sum % 10 === 0
}

const RFC4122_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const DIGIT_SEQUENCE_RE = /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g

function containsSuspectedPan(text: string): boolean {
  const scrubbed = text.replace(RFC4122_UUID_RE, ' ')
  DIGIT_SEQUENCE_RE.lastIndex = 0
  for (let match = DIGIT_SEQUENCE_RE.exec(scrubbed); match !== null; match = DIGIT_SEQUENCE_RE.exec(scrubbed)) {
    const digitsOnly = match[0].replace(/[ -]/g, '')
    if (passesLuhn(digitsOnly)) {
      return true
    }
  }
  return false
}

function normalizeFieldKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function scanForCardholderData(value: unknown, seen: Set<unknown>): void {
  if (value === null || value === undefined) {
    return
  }
  if (typeof value === 'string') {
    if (containsSuspectedPan(value)) {
      throw new AppError('validation_failed', '检测到疑似银行卡号（PAN），平台严禁接收或处理卡号数据')
    }
    return
  }
  if (typeof value === 'number') {
    if (Number.isInteger(value) && value >= 0) {
      const asStr = String(value)
      if (asStr.length >= 13 && asStr.length <= 19 && passesLuhn(asStr)) {
        throw new AppError('validation_failed', '检测到疑似银行卡号（PAN），平台严禁接收或处理卡号数据')
      }
    }
    return
  }
  if (typeof value !== 'object') {
    return
  }
  if (seen.has(value)) {
    return
  }
  seen.add(value)

  if (Array.isArray(value)) {
    for (const item of value) {
      scanForCardholderData(item, seen)
    }
    return
  }
  if (value instanceof Set) {
    for (const item of value) {
      scanForCardholderData(item, seen)
    }
    return
  }
  if (value instanceof Map) {
    for (const [mapKey, mapVal] of value.entries()) {
      if (typeof mapKey === 'string' && FORBIDDEN_CARD_KEYS.has(normalizeFieldKey(mapKey))) {
        throw new AppError('validation_failed', `禁止传入持卡人敏感字段: ${mapKey}`, { field: mapKey })
      }
      scanForCardholderData(mapVal, seen)
    }
    return
  }

  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_CARD_KEYS.has(normalizeFieldKey(k))) {
      throw new AppError('validation_failed', `禁止传入持卡人敏感字段: ${k}`, {
        field: k,
      })
    }
    scanForCardholderData(v, seen)
  }
}

/** 原则四：递归校验载荷中不包含卡号/CVV/磁道等持卡人数据，命中即抛 validation_failed */
export function assertNoCardholderData(payload: unknown): void {
  scanForCardholderData(payload, new Set<unknown>())
}

const LOCAL_DEV_HMAC_SEED = ['local', 'dev', 'hmac', 'seed'].join('-')

/** FRZ-06 / secret-scan 合规：只有 local 允许退回派生的本地签名键，staging 与 production 必须显式提供 */
const PUBLIC_SEED_RE = /^local-[a-z-]*seed$/i

// C0/C1 控制字符、零宽与方向控制、行分隔符、BOM
const FORBIDDEN_KEY_CHAR_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x0000, 0x001f],
  [0x007f, 0x009f],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x2064],
  [0x2066, 0x2069],
  [0x2028, 0x2029],
  [0xfeff, 0xfeff],
]

function hasForbiddenKeyChar(value: string): boolean {
  for (const ch of value) {
    const cp = ch.codePointAt(0) ?? 0
    if (FORBIDDEN_KEY_CHAR_RANGES.some(([lo, hi]) => cp >= lo && cp <= hi)) return true
  }
  return false
}

export function resolveHmacKeyMaterial(profile: AppProfile, provided?: string): string {
  if (provided !== undefined && provided.trim().length > 0) {
    if (profile !== 'local') {
      const trimmed = provided.trim()
      // FU-HMAC-CTRL-CHARS：控制、零宽与方向字符会让密钥与公开种子“看起来不同而等价”（HMAC 对短键补零），一律拒绝
      if (hasForbiddenKeyChar(trimmed)) {
        throw new AppError('precondition_failed', `${profile} 档位的签名密钥不得含控制字符或不可见字符`)
      }
      if (trimmed === LOCAL_DEV_HMAC_SEED || PUBLIC_SEED_RE.test(trimmed)) {
        throw new AppError('precondition_failed', `${profile} 档位不允许使用公开的开发签名种子`)
      }
      if (trimmed.length < 16) {
        throw new AppError('precondition_failed', `${profile} 档位的签名密钥至少 16 个字符`)
      }
    }
    return provided
  }
  if (profile !== 'local') {
    throw new AppError('precondition_failed', `${profile} 档位必须显式传入签名密钥材料`)
  }
  return LOCAL_DEV_HMAC_SEED
}

/** FU-FRZ-06-SEEDS：各包签名键按档位取；local 退回本地种子，staging/production 失败关闭 */
export function resolvePackageSigningKey(
  provided: string | undefined,
  localSeed: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const profile = resolveAppProfile(env)
  if (profile === 'local') {
    return provided !== undefined && provided.trim().length > 0 ? provided : localSeed
  }
  return resolveHmacKeyMaterial(profile, provided)
}

/** FU-FRZ-06-SEEDS：由主密钥按用途派生子密钥 */
export function deriveSigningKey(master: string, purpose: string): string {
  if (!/^[a-z][a-z0-9-]{1,39}$/.test(purpose)) {
    throw new AppError('invalid_input', `非法签名子密钥用途: ${purpose}`)
  }
  return hmacSha256Hex(master, `platform-subkey:${purpose}`)
}

export function sha256Hex(input: Uint8Array | string): string {
  return createHash('sha256').update(input).digest('hex')
}

export function hmacSha256Hex(keyMaterial: string, payload: string): string {
  return createHmac('sha256', keyMaterial).update(payload).digest('hex')
}

export function timingSafeHexEqual(expectedHex: string, actualHex: string): boolean {
  if (!/^[a-f0-9]+$/i.test(expectedHex) || !/^[a-f0-9]+$/i.test(actualHex)) {
    return false
  }
  // 奇数长度的十六进制串会被 Buffer 静默截掉尾位，必须直接拒绝
  if (expectedHex.length % 2 !== 0 || actualHex.length % 2 !== 0) {
    return false
  }
  const a = Buffer.from(expectedHex.toLowerCase(), 'hex')
  const b = Buffer.from(actualHex.toLowerCase(), 'hex')
  if (a.length === 0 || a.length !== b.length) {
    return false
  }
  return timingSafeEqual(a, b)
}

export function assertValidTenantId(tenantId: string): string {
  const trimmed = tenantId.trim()
  if (trimmed.length === 0 || trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..') || trimmed.includes('\0')) {
    throw new AppError('invalid_input', '非法 tenantId')
  }
  return trimmed
}

/** 防路径穿越：拦截空路径、绝对路径、反斜杠、.. 段及编码穿越 */
export function assertSafeStoragePath(rawPath: string): string {
  if (typeof rawPath !== 'string' || rawPath.trim().length === 0 || rawPath.includes('\0') || rawPath.includes('\\') || rawPath.startsWith('/')) {
    throw new AppError('invalid_input', `非法存储路径: ${rawPath}`)
  }
  let decoded = rawPath
  try {
    decoded = decodeURIComponent(rawPath)
  } catch {
    throw new AppError('invalid_input', `非法编码存储路径: ${rawPath}`)
  }
  if (decoded.startsWith('/') || decoded.includes('\\') || decoded.includes('\0')) {
    throw new AppError('invalid_input', `非法存储路径: ${rawPath}`)
  }
  const segments = decoded.split('/')
  for (const seg of segments) {
    if (seg === '' || seg === '.' || seg === '..') {
      throw new AppError('invalid_input', `检测到路径穿越或空路径段: ${rawPath}`)
    }
  }
  return rawPath
}

export interface TenantOrgTracker {
  provision(tenantId: string, idempotencyKey: string): string
  suspend(tenantId: string): void
  /** 对外副作用入口调用：租户被明确停用时抛 forbidden；未开户的租户不拦 */
  assertActive(tenantId: string): void
  purge(tenantId: string): number
  hasOrg(tenantId: string): boolean
  /** J5-09 导出：该租户的组织映射记录，没有则返回 undefined（只读，不改状态） */
  orgRecord(tenantId: string): { externalOrgId: string } | undefined
}

/** 各内置/沙盒适配器共用的租户组织映射追踪器 */
export function createTenantOrgTracker(systemCode: string): TenantOrgTracker {
  const orgs = new Map<string, { externalOrgId: string }>()
  // 停用状态独立于开户记录：从未开户的租户也能被停用；purge 不解除，只有 provision 解除
  const suspendedTenants = new Set<string>()
  return {
    provision(tenantId: string, _idempotencyKey: string): string {
      const tid = assertValidTenantId(tenantId)
      suspendedTenants.delete(tid)
      const existing = orgs.get(tid)
      if (existing) {
        return existing.externalOrgId
      }
      const externalOrgId = `${systemCode}-org-${tid}`
      orgs.set(tid, { externalOrgId })
      return externalOrgId
    },
    suspend(tenantId: string): void {
      suspendedTenants.add(assertValidTenantId(tenantId))
    },
    assertActive(tenantId: string): void {
      if (suspendedTenants.has(assertValidTenantId(tenantId))) {
        throw new AppError('forbidden', `租户已停用，拒绝对外副作用: ${tenantId.trim()}`)
      }
    },
    purge(tenantId: string): number {
      return orgs.delete(assertValidTenantId(tenantId)) ? 1 : 0
    },
    hasOrg(tenantId: string): boolean {
      return orgs.has(assertValidTenantId(tenantId))
    },
    orgRecord(tenantId: string) {
      const rec = orgs.get(assertValidTenantId(tenantId))
      return rec ? { externalOrgId: rec.externalOrgId } : undefined
    },
  }
}

/** 规范化 JSON：对象键排序、bigint 转字符串、Set/Map 转数组，保证哈希稳定 */
function canonicalize(value: unknown): unknown {
  if (typeof value === 'bigint') return value.toString()
  if (value instanceof Set) return [...value].map(canonicalize).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1))
  if (value instanceof Map) return canonicalize(Object.fromEntries(value))
  if (value instanceof Uint8Array) return Buffer.from(value).toString('base64')
  if (Array.isArray(value)) return value.map(canonicalize)
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[k]
      if (v !== undefined) out[k] = canonicalize(v)
    }
    return out
  }
  return value
}

/** J5-09 导出：records 按规范化 JSON 排序（确定性），sha256 覆盖全部记录；exportId 由系统码与哈希前缀决定 */
export function buildTenantExport(
  systemCode: string,
  records: readonly unknown[],
): { exportedCount: number; exportId: string; sha256: string; records: readonly unknown[] } {
  const canon = records.map((r) => canonicalize(r))
  const sorted = canon.map((r) => JSON.stringify(r)).sort()
  const sha256 = sha256Hex(JSON.stringify(sorted))
  return {
    exportedCount: sorted.length,
    exportId: `exp-${systemCode}-${sha256.slice(0, 16)}`,
    sha256,
    records: sorted.map((j) => JSON.parse(j) as unknown),
  }
}

/** J5-09 保留期清理：可注入时钟（默认真实时间） */
export type AdapterClock = () => Date

/** 给存下的业务记录打创建时间（不改变记录本身的形状，导出内容不变） */
export function createCreationStamps(now: AdapterClock = () => new Date()): {
  stamp<T extends object>(record: T): T
  olderThan(record: object, cutoffMs: number): boolean
} {
  const times = new WeakMap<object, number>()
  return {
    stamp<T extends object>(record: T): T {
      times.set(record, now().getTime())
      return record
    },
    olderThan(record: object, cutoffMs: number): boolean {
      const t = times.get(record)
      return t !== undefined && t < cutoffMs
    },
  }
}

/** 校验清理截止时间，返回毫秒时间戳 */
export function assertValidCutoff(olderThan: Date, now: AdapterClock = () => new Date()): number {
  const ms = olderThan instanceof Date ? olderThan.getTime() : Number.NaN
  if (!Number.isFinite(ms)) throw new AppError('invalid_input', '非法的保留期截止时间')
  if (ms > now().getTime()) throw new AppError('invalid_input', '保留期截止时间不能晚于当前时间')
  return ms
}

/** J5-09：清理凭证编号（租户 + 系统 + 截止时间决定） */
export function retentionProofId(systemCode: string, tenantId: string, cutoffMs: number): string {
  return `proof-retention-${systemCode}-${tenantId}-${sha256Hex(`${tenantId}:${cutoffMs}`).slice(0, 8)}`
}

/** 没有带创建时间的可清理业务记录的系统：只校验入参，清理数量恒为 0，绝不动组织/账户对象 */
export function noRetentionPurge(systemCode: string, rawTenantId: string, olderThan: Date, now?: AdapterClock): { purgedCount: number; proofId: string } {
  const tenantId = assertValidTenantId(rawTenantId)
  const cutoffMs = assertValidCutoff(olderThan, now)
  return { purgedCount: 0, proofId: retentionProofId(systemCode, tenantId, cutoffMs) }
}
