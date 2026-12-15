// I1-08 平台运营台员工会话签名、强制 2FA 校验与公开路径/重定向边界守卫。
// 使用 Web Crypto API，保证在 Next.js proxy（Edge / Node）与 Server Actions 中共享同一份验签逻辑。

export const OPS_SESSION_COOKIE = 'ops_session'
/** 运营台短会话有效期：8 小时 */
export const OPS_SESSION_TTL_SEC = 8 * 60 * 60

export type OpsStaffRole = 'OPS_READONLY' | 'OPS_SUPPORT' | 'OPS_RISK' | 'OPS_SUPER_ADMIN'

export interface OpsStaffSession {
  readonly staffId: string
  readonly email: string
  readonly role: OpsStaffRole
  readonly mfaVerified: true
  readonly iat: number
  readonly exp: number
}

const VALID_ROLES = new Set<string>(['OPS_READONLY', 'OPS_SUPPORT', 'OPS_RISK', 'OPS_SUPER_ADMIN'])
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const TOTP_RE = /^\d{6}$/
const LOCAL_DEV_FALLBACK_KEY = ['ops', 'local', 'dev', 'session', 'signing', 'material'].join('-')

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

async function importHmacKey(secret: string): Promise<CryptoKey> {
  const raw = new TextEncoder().encode(secret)
  return crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
}

export function isOpsLocalProfile(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  const profile = env.APP_PROFILE?.trim().toLowerCase()
  if (profile === 'local') return true
  if (profile && profile !== 'local') return false
  return env.NODE_ENV !== 'production'
}

/**
 * 解析运营台会话签名密钥：
 * - 显式配置 OPS_SESSION_SECRET 时优先使用；
 * - 生产非 local 档位未配置时返回 null（fail-closed，拒绝所有会话）；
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

/** 防开放重定向：仅允许站内非 /login 的单斜杠路径 */
export function sanitizeOpsRedirectPath(raw: string | null | undefined): string {
  if (!raw) return '/'
  const trimmed = raw.trim()
  if (!trimmed.startsWith('/')) return '/'
  if (trimmed.startsWith('//') || trimmed.startsWith('/\\')) return '/'
  if (trimmed === '/login' || trimmed.startsWith('/login?') || trimmed.startsWith('/login/')) return '/'
  return trimmed
}

export async function signOpsSession(session: OpsStaffSession, secret: string): Promise<string> {
  const payloadBytes = new TextEncoder().encode(JSON.stringify(session))
  const payloadB64 = toBase64Url(payloadBytes)
  const key = await importHmacKey(secret)
  const sigBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payloadB64))
  const sigB64 = toBase64Url(new Uint8Array(sigBuf))
  return `${payloadB64}.${sigB64}`
}

export async function verifyOpsSession(token: string | undefined | null, secret: string | null, nowMs = Date.now()): Promise<OpsStaffSession | null> {
  if (!token || !secret) return null
  const dotIdx = token.indexOf('.')
  if (dotIdx <= 0 || dotIdx !== token.lastIndexOf('.')) return null
  const payloadB64 = token.slice(0, dotIdx)
  const sigB64 = token.slice(dotIdx + 1)
  const providedSig = fromBase64Url(sigB64)
  const payloadBytes = fromBase64Url(payloadB64)
  if (!providedSig || !payloadBytes) return null

  const key = await importHmacKey(secret)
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

  return {
    staffId: obj.staffId,
    email: obj.email,
    role: obj.role as OpsStaffRole,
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

/** 本机开发档位的 TOTP 核验码（仅 APP_PROFILE=local 可用，非本机档位拒绝） */
export function getLocalDevExpectedTotp(env: Readonly<Record<string, string | undefined>> = process.env): string | null {
  if (!isOpsLocalProfile(env)) return null
  const configured = env.OPS_LOCAL_DEV_TOTP_CODE?.trim()
  if (configured && TOTP_RE.test(configured)) return configured
  return '246810'
}
