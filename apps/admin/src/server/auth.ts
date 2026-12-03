// 商户后台的本机登录（FRZ-09 的骨架范围）：邮箱验证码 → 服务端会话 → 空首页。
//
// 只在本机档位（APP_PROFILE 未设或为 local）可用，经 @platform/adapters 的内置实现（builtin，进程内存）完成；
// 其他档位一律拒绝，不能把内置实现当成真实身份服务。真实登录（Logto、限速、两步验证、设备管理）在 M-A1 做。
//
// 会话令牌：浏览器拿到的是随机令牌；这里只按它的 SHA-256 摘要查找，摘要再对应到适配器里的会话。
// 登出时删掉这条对应关系，同一令牌立即失效（不只是删 Cookie）。

import { createHash, randomBytes } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import { AppError } from '@platform/core'
import { isLocalProfile } from './profile'

export const SESSION_COOKIE = 'admin_session'
export const CHALLENGE_COOKIE = 'admin_login_challenge'
/** A1-05：空闲 14 天过期 */
export const SESSION_TTL_SEC = 14 * 24 * 60 * 60
/** 本机演示租户：模块接入真实租户与成员之前，本机登录都进这个租户 */
export const LOCAL_DEV_TENANT_ID = '00000000-0000-4000-8000-00000000a001'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const MAX_EMAIL_LENGTH = 254
/** 同一个验证码最多答错几次（本机骨架的最低防护；正式的限速在 M-A1 的 A1-11） */
const MAX_CODE_ATTEMPTS = 5
/** 计数表的上限：伪造的挑战号也会占一条，满了就丢掉最早的，进程内存不会被撑大 */
const MAX_TRACKED_CHALLENGES = 10_000
/** 后台会话表上限：满了淘汰最早建立的会话（被淘汰的令牌立即失效） */
export const MAX_ADMIN_SESSIONS = 10_000

type BuiltinAuth = ReturnType<typeof createBuiltinAuthAdapter>

interface AuthState {
  adapter: BuiltinAuth
  /** sha256(浏览器令牌) → 适配器会话摘要与到期时间（毫秒）；Map 保持建立顺序 */
  sessions: Map<string, { adapterHash: string; expiresAtMs: number }>
  /**
   * 每个验证码挑战答错的次数；到上限后这个挑战作废，要重新发码。
   * 说明：app 层计数只是冗余，真正的次数防线是适配器的每挑战计数（MAX_OTP_FAILED_ATTEMPTS）；
   * 换成远程身份服务时，必须保留服务端的每挑战计数。
   */
  failedAttempts: Map<string, number>
}

const globalForAuth = globalThis as unknown as { __adminLocalAuth?: AuthState }

/** 开发模式下模块会被反复重新加载：把状态挂在 globalThis 上，免得热更新后全部掉线 */
function state(): AuthState {
  if (!globalForAuth.__adminLocalAuth) {
    globalForAuth.__adminLocalAuth = { adapter: createBuiltinAuthAdapter('local'), sessions: new Map(), failedAttempts: new Map() }
  }
  return globalForAuth.__adminLocalAuth
}

const sha256Hex = (s: string): string => createHash('sha256').update(s).digest('hex')

export function isLoginAvailable(): boolean {
  return isLocalProfile()
}

function assertAvailable(): void {
  if (!isLoginAvailable()) {
    throw new AppError('forbidden', '本机登录只在 APP_PROFILE=local 下可用；其他档位要接真实身份服务（M-A1）')
  }
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

/** 同一个邮箱总是得到同一个用户编号（UUID 形状），不同邮箱不同 */
export function localUserIdFor(email: string): string {
  const h = sha256Hex(`admin-local-user:${email}`)
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}

export async function startEmailLogin(email: string): Promise<{ challengeId: string; devCode?: string }> {
  assertAvailable()
  const normalized = normalizeEmail(email)
  if (normalized.length > MAX_EMAIL_LENGTH || !EMAIL_RE.test(normalized)) {
    throw new AppError('invalid_input', '邮箱格式不对')
  }
  const res = await state().adapter.issueEmailOtp(normalized)
  return res.codeForLocalDevOnly ? { challengeId: res.challengeId, devCode: res.codeForLocalDevOnly } : { challengeId: res.challengeId }
}

export async function completeEmailLogin(
  challengeId: string,
  code: string,
): Promise<{ token: string; tenantId: string; userId: string; email: string } | null> {
  assertAvailable()
  if (!challengeId || challengeId.length > 64 || !/^\d{6}$/.test(code.trim())) return null
  const s = state()
  const failed = s.failedAttempts.get(challengeId) ?? 0
  if (failed >= MAX_CODE_ATTEMPTS) return null
  // 先记一次尝试再去核对：并发提交时每个请求都先占掉一次，不会因为“读旧值、await、写回”丢计数
  if (!s.failedAttempts.has(challengeId) && s.failedAttempts.size >= MAX_TRACKED_CHALLENGES) {
    const oldest = s.failedAttempts.keys().next().value
    if (oldest !== undefined) s.failedAttempts.delete(oldest)
  }
  s.failedAttempts.set(challengeId, failed + 1)
  const verified = await s.adapter.verifyEmailOtp(challengeId, code)
  if (!verified.verified || !verified.email) return null
  s.failedAttempts.delete(challengeId)
  const email = normalizeEmail(verified.email)
  const userId = localUserIdFor(email)
  const { tokenHash } = await s.adapter.createSession({ tenantId: LOCAL_DEV_TENANT_ID, userId, ttlSec: SESSION_TTL_SEC })
  const token = randomBytes(32).toString('base64url')
  const now = Date.now()
  for (const [k, v] of s.sessions) if (now > v.expiresAtMs) s.sessions.delete(k)
  while (s.sessions.size >= MAX_ADMIN_SESSIONS) {
    const oldest = s.sessions.keys().next().value
    if (oldest === undefined) break
    s.sessions.delete(oldest)
  }
  s.sessions.set(sha256Hex(token), { adapterHash: tokenHash, expiresAtMs: now + SESSION_TTL_SEC * 1000 })
  return { token, tenantId: LOCAL_DEV_TENANT_ID, userId, email }
}

export async function readSession(token: string | undefined | null): Promise<{ tenantId: string; userId: string } | null> {
  if (!isLoginAvailable() || typeof token !== 'string' || token.length === 0 || token.length > 128) return null
  const s = state()
  const key = sha256Hex(token)
  const entry = s.sessions.get(key)
  if (!entry) return null
  if (Date.now() > entry.expiresAtMs) {
    s.sessions.delete(key)
    return null
  }
  const session = await s.adapter.verifySession(entry.adapterHash)
  if (!session) {
    s.sessions.delete(key)
    return null
  }
  return { tenantId: session.tenantId, userId: session.userId }
}

export async function endSession(token: string | undefined | null): Promise<void> {
  if (typeof token !== 'string' || token.length === 0) return
  state().sessions.delete(sha256Hex(token))
}

/**
 * 敏感操作前的再次验证（D2-10 导出等）：给会话本人的邮箱发验证码。邮箱必须对应当前会话的用户，否则拒绝。
 * 只核验，不建会话；验证码答错的计数与登录共用。
 */
export async function startStepUp(email: string, userId: string): Promise<{ challengeId: string; devCode?: string }> {
  assertAvailable()
  const normalized = normalizeEmail(email)
  if (localUserIdFor(normalized) !== userId) throw new AppError('invalid_input', '邮箱与当前登录的账户不符')
  return startEmailLogin(normalized)
}

export async function verifyStepUp(challengeId: string, code: string, userId: string): Promise<boolean> {
  assertAvailable()
  if (!challengeId || challengeId.length > 64 || !/^\d{6}$/.test(code.trim())) return false
  const s = state()
  const failed = s.failedAttempts.get(challengeId) ?? 0
  if (failed >= MAX_CODE_ATTEMPTS) return false
  // 计数表有上限：挑战号来自 Cookie，可被伪造，满了丢掉最早的一条（与登录路径相同，预审 C2）
  if (!s.failedAttempts.has(challengeId) && s.failedAttempts.size >= MAX_TRACKED_CHALLENGES) {
    const oldest = s.failedAttempts.keys().next().value
    if (oldest !== undefined) s.failedAttempts.delete(oldest)
  }
  s.failedAttempts.set(challengeId, failed + 1)
  const verified = await s.adapter.verifyEmailOtp(challengeId, code.trim())
  if (!verified.verified || !verified.email) return false
  s.failedAttempts.delete(challengeId)
  return localUserIdFor(normalizeEmail(verified.email)) === userId
}
