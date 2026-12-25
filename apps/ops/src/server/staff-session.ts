// I1-08 / UI-OP-00（OPS-STAFF-IDENTITY-PG）平台运营台员工会话签名、STAFF_ROLES 角色规范化、强制 2FA 校验与公开路径/重定向边界守卫。
// 使用 Web Crypto API，保证在 Next.js proxy（Edge / Node）与 Server Actions 中共享同一份验签逻辑。

import { STAFF_ROLES, type StaffRole } from '@platform/core'

export { STAFF_ROLES, type StaffRole }

export const OPS_SESSION_COOKIE = 'ops_session'
/** 运营台短会话有效期：8 小时 */
export const OPS_SESSION_TTL_SEC = 8 * 60 * 60

export type LegacyOpsStaffRole = 'OPS_READONLY' | 'OPS_SUPPORT' | 'OPS_RISK' | 'OPS_SUPER_ADMIN'
export type OpsStaffRole = StaffRole | LegacyOpsStaffRole

export interface OpsStaffSession {
  readonly staffId: string
  readonly email: string
  readonly role: OpsStaffRole
  readonly staffRole?: StaffRole
  readonly sessionId?: string
  /** Signed restricted test session; absent for all ordinary staff sessions. */
  readonly qaTenantIds?: readonly string[]
  readonly mfaVerified: true
  readonly iat: number
  readonly exp: number
}

/** STAFF_ROLES -> 历史 OPS_* 兼容枚举显式映射表 */
export const STAFF_ROLE_TO_LEGACY_OPS_ROLE: Readonly<Record<StaffRole, LegacyOpsStaffRole>> = Object.freeze({
  PLATFORM_ADMIN: 'OPS_SUPER_ADMIN',
  OPERATIONS: 'OPS_RISK',
  SUPPORT: 'OPS_SUPPORT',
  FINANCE_OPS: 'OPS_READONLY',
  REVIEWER: 'OPS_READONLY',
})

/** 历史 OPS_* -> 权威 STAFF_ROLES 反向兼容映射表 */
export const LEGACY_OPS_ROLE_TO_STAFF_ROLE: Readonly<Record<LegacyOpsStaffRole, StaffRole>> = Object.freeze({
  OPS_SUPER_ADMIN: 'PLATFORM_ADMIN',
  OPS_RISK: 'OPERATIONS',
  OPS_SUPPORT: 'SUPPORT',
  OPS_READONLY: 'REVIEWER',
})

const CANONICAL_STAFF_ROLE_SET = new Set<string>(STAFF_ROLES)
const LEGACY_OPS_ROLE_SET = new Set<string>(['OPS_READONLY', 'OPS_SUPPORT', 'OPS_RISK', 'OPS_SUPER_ADMIN'])
const VALID_ROLES = new Set<string>([...STAFF_ROLES, ...LEGACY_OPS_ROLE_SET])

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const TOTP_RE = /^\d{6}$/
const KUALA_LUMPUR_OFFSET_MS = 8 * 3_600_000
const LOCAL_DEV_FALLBACK_KEY = ['ops', 'local', 'dev', 'session', 'signing', 'material'].join('-')

export function isCanonicalStaffRole(role: unknown): role is StaffRole {
  return typeof role === 'string' && CANONICAL_STAFF_ROLE_SET.has(role)
}

export function normalizeToStaffRole(role: unknown): StaffRole | null {
  if (typeof role !== 'string') return null
  const normalized = role.trim().toUpperCase()
  if (CANONICAL_STAFF_ROLE_SET.has(normalized)) {
    return normalized as StaffRole
  }
  if (LEGACY_OPS_ROLE_SET.has(normalized)) {
    return LEGACY_OPS_ROLE_TO_STAFF_ROLE[normalized as LegacyOpsStaffRole]
  }
  return null
}

export function mapStaffRoleToLegacyOpsRole(role: StaffRole): LegacyOpsStaffRole {
  return STAFF_ROLE_TO_LEGACY_OPS_ROLE[role]
}

export function isValidStaffUuid(staffId: unknown): staffId is string {
  return typeof staffId === 'string' && UUID_RE.test(staffId.trim())
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** 按马来西亚时区（UTC+8，决策 76）格式化锁定解除时刻或最近登录时间 */
export function formatOpsMalaysiaDateTime(isoOrMs: string | number | null | undefined, includeSeconds = false): string {
  if (isoOrMs === null || isoOrMs === undefined || isoOrMs === '') return '—'
  const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs)
  if (!Number.isFinite(ms)) return '—'
  const shifted = new Date(ms + KUALA_LUMPUR_OFFSET_MS)
  const datePart = `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`
  const hhmm = `${pad2(shifted.getUTCHours())}:${pad2(shifted.getUTCMinutes())}`
  const timePart = includeSeconds ? `${hhmm}:${pad2(shifted.getUTCSeconds())}` : hhmm
  return `${datePart} ${timePart} UTC+8`
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0)
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function fromBase64Url(input: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) return null
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4)
  try {
    const binary = atob(padded)
    const out = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i)
    }
    return out
  } catch {
    return null
  }
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i += 1) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0)
  }
  return diff === 0
}

async function importHmacKey(signingKeyMaterial: string): Promise<CryptoKey> {
  const raw = new TextEncoder().encode(signingKeyMaterial)
  return crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
}

export function isOpsLocalProfile(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  const profile = env.APP_PROFILE?.trim().toLowerCase()
  if (profile === 'local') return true
  if (profile && profile !== 'local') return false
  return env.NODE_ENV !== 'production'
}

export function isOpsLocalDevTotpFallbackAllowed(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return env.NODE_ENV !== 'production' && isOpsLocalProfile(env)
}

/**
 * 解析运营台会话签名密钥：
 * - 显式配置 OPS_SESSION_SECRET 时优先使用；
 * - 生产非 local 档位未配置时返回 null（fail-closed，拒绝所有会话与登录）；
 * - 仅 local/非生产档位允许使用本机开发签名材料。
 */
export function resolveOpsSessionSecret(env: Readonly<Record<string, string | undefined>> = process.env): string | null {
  const explicit = env.OPS_SESSION_SECRET?.trim()
  if (explicit && explicit.length >= 16) return explicit
  if (isOpsLocalProfile(env)) return LOCAL_DEV_FALLBACK_KEY
  return null
}

export function isOpsPublicPath(pathname: string): boolean {
  if (pathname === '/login' || pathname.startsWith('/login/')) return true
  if (pathname === '/api/health') return true
  if (pathname.startsWith('/_next/') || pathname === '/favicon.ico' || pathname === '/icon.svg' || pathname === '/robots.txt') return true
  return false
}

/** 防开放重定向：仅允许站内非 /login、非 /__access、无控制字符与反斜杠的单斜杠相对路径 */
export function sanitizeOpsRedirectPath(raw: string | null | undefined): string {
  if (!raw) return '/'
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.length > 2048) return '/'
  if (!trimmed.startsWith('/')) return '/'
  if (trimmed.startsWith('//') || trimmed.includes('\\')) return '/'
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return '/'
  }
  if (trimmed === '/login' || trimmed.startsWith('/login?') || trimmed.startsWith('/login/')) return '/'
  if (trimmed === '/__access' || trimmed.startsWith('/__access?') || trimmed.startsWith('/__access/')) return '/'
  return trimmed
}

export async function signOpsSession(session: OpsStaffSession, signingKeyMaterial: string): Promise<string> {
  const normalizedStaffRole = normalizeToStaffRole(session.staffRole ?? session.role) ?? undefined
  const payload: OpsStaffSession = {
    ...session,
    ...(normalizedStaffRole ? { staffRole: normalizedStaffRole } : {}),
  }
  const payloadBytes = new TextEncoder().encode(JSON.stringify(payload))
  const payloadB64 = toBase64Url(payloadBytes)
  const key = await importHmacKey(signingKeyMaterial)
  const sigBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payloadB64))
  const sigB64 = toBase64Url(new Uint8Array(sigBuf))
  return `${payloadB64}.${sigB64}`
}

export async function verifyOpsSession(
  rawCookieValue: string | undefined | null,
  signingKeyMaterial: string | null,
  nowMs = Date.now(),
): Promise<OpsStaffSession | null> {
  if (!rawCookieValue || !signingKeyMaterial) return null
  const dotIdx = rawCookieValue.indexOf('.')
  if (dotIdx <= 0 || dotIdx !== rawCookieValue.lastIndexOf('.')) return null
  const payloadB64 = rawCookieValue.slice(0, dotIdx)
  const sigB64 = rawCookieValue.slice(dotIdx + 1)
  const providedSig = fromBase64Url(sigB64)
  const payloadBytes = fromBase64Url(payloadB64)
  if (!providedSig || !payloadBytes) return null

  const key = await importHmacKey(signingKeyMaterial)
  const expectedSigBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payloadB64))
  if (!timingSafeEqual(providedSig, new Uint8Array(expectedSigBuf))) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder().decode(payloadBytes))
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const obj = parsed as Record<string, unknown>
  const nowSec = Math.floor(nowMs / 1000)

  if (
    typeof obj.staffId !== 'string' ||
    obj.staffId.trim() === '' ||
    typeof obj.email !== 'string' ||
    !EMAIL_RE.test(obj.email) ||
    typeof obj.role !== 'string' ||
    !VALID_ROLES.has(obj.role) ||
    obj.mfaVerified !== true ||
    typeof obj.iat !== 'number' ||
    typeof obj.exp !== 'number' ||
    obj.exp <= nowSec
  ) {
    return null
  }

  const normalizedStaffRole = normalizeToStaffRole(obj.staffRole ?? obj.role) ?? undefined
  const sessionId = typeof obj.sessionId === 'string' && isValidStaffUuid(obj.sessionId) ? obj.sessionId.toLowerCase() : undefined
  let qaTenantIds: readonly string[] | undefined
  if (obj.qaTenantIds !== undefined) {
    if (
      !Array.isArray(obj.qaTenantIds) ||
      obj.qaTenantIds.length < 1 ||
      obj.qaTenantIds.length > 2 ||
      obj.qaTenantIds.some((id) => !isValidStaffUuid(id)) ||
      new Set(obj.qaTenantIds).size !== obj.qaTenantIds.length ||
      (normalizedStaffRole !== 'REVIEWER' && normalizedStaffRole !== 'SUPPORT') ||
      !sessionId ||
      obj.exp - obj.iat > 900
    )
      return null
    qaTenantIds = obj.qaTenantIds.map((id) => id.toLowerCase())
  }

  return {
    staffId: obj.staffId,
    email: obj.email,
    role: obj.role as OpsStaffRole,
    ...(normalizedStaffRole ? { staffRole: normalizedStaffRole } : {}),
    ...(sessionId ? { sessionId } : {}),
    ...(qaTenantIds ? { qaTenantIds } : {}),
    mfaVerified: true,
    iat: obj.iat,
    exp: obj.exp,
  }
}

export function isValidStaffEmail(email: string): boolean {
  const normalized = email.trim().toLowerCase()
  return normalized.length <= 254 && EMAIL_RE.test(normalized)
}

export function isValidTotpFormat(code: string): boolean {
  return TOTP_RE.test(code.trim())
}

/** 本机开发档位的兜底 TOTP 核验码（仅 NODE_ENV !== 'production' 且 APP_PROFILE=local 时兼容旧锁测，生产构建一律返回 null） */
export function getLocalDevExpectedTotp(env: Readonly<Record<string, string | undefined>> = process.env): string | null {
  if (!isOpsLocalDevTotpFallbackAllowed(env)) return null
  const configured = env.OPS_LOCAL_DEV_TOTP_CODE?.trim()
  if (configured && TOTP_RE.test(configured)) return configured
  return '246810'
}
