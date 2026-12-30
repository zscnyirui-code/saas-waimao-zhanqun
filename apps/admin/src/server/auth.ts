// 商户后台身份认证与服务端会话管理（FRZ-09 本机骨架 + M-A1 / AUTH-MERCHANT-SESSION-FACTOR-PG 真库仓储）：
// - 无数据库本机档位（APP_PROFILE 未设或为 local，且未注入 PG 认证后端）：保留 @platform/adapters 内置内存实现，100% 兼容既有锁定单测；
// - 配置真实 PostgreSQL 认证后端（configureAdminAuthBackend 或生产/预发配置 DATABASE_URL）：
//   接入 @platform/db-repositories/merchant-auth-pg（user_account + ACTIVE membership、0105 session SHA-256 令牌哈希、
//   0105 auth_factor TOTP / 10 个一次性恢复码第二因子门禁与 login_event 审计限速），非 local 档位绝不回显 devCode。

import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import {
  consumeMerchantRecoveryCodeInDb,
  createMerchantSessionInDb,
  findMerchantUserByEmailInDb,
  findSuspendedMerchantWorkspaceInDb,
  findSuspendedWorkspaceForSessionInDb,
  getMerchantLoginLockStatusInDb,
  hasEndedMerchantAccessInDb,
  readMerchantSessionInDb,
  recordMerchantLoginEventInDb,
  revokeMerchantSessionInDb,
  verifyMerchantTotpFactorInDb,
} from '@platform/db-repositories/merchant-auth-pg'
import { getDb } from './db'
import { joinInvitedWorkspace } from './invite-join'
import { noticeNewDevice } from './new-device-notice'
import { mayShowCodeOnPage } from './on-page-code'
import { isLocalProfile } from './profile'
import { sendVerificationEmail } from './verification-mail'

export const SESSION_COOKIE = 'admin_session'
export const CHALLENGE_COOKIE = 'admin_login_challenge'
/** A1-05：空闲 14 天过期 */
export const SESSION_TTL_SEC = 14 * 24 * 60 * 60
/** 本机演示租户：无真库本机档位下登录进入该演示租户 */
export const LOCAL_DEV_TENANT_ID = '00000000-0000-4000-8000-00000000a001'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const MAX_EMAIL_LENGTH = 254
/** 同一个验证码最多答错几次 */
const MAX_CODE_ATTEMPTS = 5
/** 计数表上限：满了淘汰最早的挑战，防止进程内存膨胀 */
const MAX_TRACKED_CHALLENGES = 10_000
/** 验证码挑战有效期：10 分钟 */
const CHALLENGE_TTL_MS = 10 * 60 * 1000
/** 后台本机内存会话表上限：满了淘汰最早建立的会话 */
export const MAX_ADMIN_SESSIONS = 10_000

type BuiltinAuth = ReturnType<typeof createBuiltinAuthAdapter>

export interface AdminOtpDeliveryPayload {
  readonly email: string
  readonly code: string
  readonly challengeId: string
}

export interface AdminAuthBackendConfig {
  readonly db: Db
  readonly otpDeliverer?: (payload: AdminOtpDeliveryPayload) => Promise<void> | void
  readonly env?: Readonly<Record<string, string | undefined>>
}

export type AdminSecondFactorResult =
  | {
      readonly ok: true
      readonly tenantId: string
      readonly userId: string
      readonly remainingCodes?: number
    }
  | {
      readonly ok: false
      readonly reason: 'invalid_session' | 'invalid_code' | 'already_used' | 'locked'
      readonly lockedUntil?: string | null
    }

interface PgOtpChallenge {
  readonly email: string
  readonly codeHash: string
  readonly expiresAtMs: number
  failedAttempts: number
  used: boolean
}

interface AuthState {
  adapter: BuiltinAuth
  /** sha256(浏览器令牌) → 适配器会话摘要与到期时间（毫秒）；Map 保持建立顺序 */
  sessions: Map<string, { adapterHash: string; expiresAtMs: number }>
  failedAttempts: Map<string, number>
}

interface PgAuthRuntimeState {
  config: AdminAuthBackendConfig | null
  challenges: Map<string, PgOtpChallenge>
  challengeByEmail: Map<string, string>
}

const globalForAuth = globalThis as unknown as {
  __adminLocalAuth?: AuthState
  __adminPgAuth?: PgAuthRuntimeState
}

function state(): AuthState {
  if (!globalForAuth.__adminLocalAuth) {
    globalForAuth.__adminLocalAuth = {
      adapter: createBuiltinAuthAdapter('local'),
      sessions: new Map(),
      failedAttempts: new Map(),
    }
  }
  return globalForAuth.__adminLocalAuth
}

function pgRuntime(): PgAuthRuntimeState {
  if (!globalForAuth.__adminPgAuth) {
    globalForAuth.__adminPgAuth = {
      config: null,
      challenges: new Map(),
      challengeByEmail: new Map(),
    }
  }
  return globalForAuth.__adminPgAuth
}

const sha256Hex = (s: string): string => createHash('sha256').update(s).digest('hex')

function safeEqualHex(aHex: string, bHex: string): boolean {
  const a = Buffer.from(aHex, 'hex')
  const b = Buffer.from(bHex, 'hex')
  if (a.byteLength !== b.byteLength) return false
  return timingSafeEqual(a, b)
}

function isAllowedDeploymentProfile(): boolean {
  if (isLocalProfile()) return true
  const profile = process.env.APP_PROFILE?.trim().toLowerCase()
  return profile === 'staging' || profile === 'production'
}

function isPgBackendEnabled(): boolean {
  const rt = pgRuntime()
  if (rt.config !== null) {
    return isAllowedDeploymentProfile()
  }
  const hasDbUrl = Boolean(process.env.DATABASE_URL?.trim())
  if (!hasDbUrl) return false
  if (isLocalProfile()) {
    return process.env.ADMIN_AUTH_BACKEND?.trim().toLowerCase() === 'pg'
  }
  return isAllowedDeploymentProfile()
}

async function emailSignInCode({ email, code }: AdminOtpDeliveryPayload): Promise<void> {
  const sent = await sendVerificationEmail({ email, code, purpose: 'sign-in', expiresInSec: CHALLENGE_TTL_MS / 1000 })
  if (!sent) throw new AppError('external_unavailable', 'Sign-in code email was not accepted by the mail provider')
}

/** Encrypts authenticator keys with the server's own secret instead of the built-in development key. */
export function totpEnv(): Readonly<Record<string, string | undefined>> {
  return { ...process.env, ADMIN_SESSION_SECRET: process.env.ADMIN_SESSION_SECRET?.trim() || process.env.SESSION_SECRET }
}

async function resolveActivePgBackend(): Promise<AdminAuthBackendConfig | null> {
  if (!isPgBackendEnabled()) return null
  const rt = pgRuntime()
  if (rt.config !== null) return rt.config
  const db = await getDb()
  // A code that may not be shown on the page has to be emailed
  return (await mayShowCodeOnPage()) ? { db, env: totpEnv() } : { db, env: totpEnv(), otpDeliverer: emailSignInCode }
}

export function configureAdminAuthBackend(config: AdminAuthBackendConfig | null): void {
  const rt = pgRuntime()
  rt.config = config
  rt.challenges.clear()
  rt.challengeByEmail.clear()
}

export function isLoginAvailable(): boolean {
  if (isPgBackendEnabled()) return true
  return isLocalProfile()
}

function assertAvailable(): void {
  if (!isLoginAvailable()) {
    throw new AppError('forbidden', 'PostgreSQL authentication repository is not configured for the active deployment profile')
  }
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

/** 同一个邮箱在本机无库演示模式下总是得到同一个确定性 UUID */
function localUserIdFor(email: string): string {
  const h = sha256Hex(`admin-local-user:${email}`)
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}

function dropPgChallenge(rt: PgAuthRuntimeState, challengeId: string): void {
  const rec = rt.challenges.get(challengeId)
  if (!rec) return
  rt.challenges.delete(challengeId)
  if (rt.challengeByEmail.get(rec.email) === challengeId) {
    rt.challengeByEmail.delete(rec.email)
  }
}

function issuePgOtpChallenge(rt: PgAuthRuntimeState, normalizedEmail: string): { challengeId: string; code: string } {
  const now = Date.now()
  for (const [id, rec] of rt.challenges) {
    if (!rec.used && now <= rec.expiresAtMs) break
    dropPgChallenge(rt, id)
  }
  const prior = rt.challengeByEmail.get(normalizedEmail)
  if (prior !== undefined) {
    dropPgChallenge(rt, prior)
  }
  while (rt.challenges.size >= MAX_TRACKED_CHALLENGES) {
    const oldest = rt.challenges.keys().next().value
    if (oldest === undefined) break
    dropPgChallenge(rt, oldest)
  }
  const challengeId = randomUUID()
  const code = String(randomInt(100000, 1000000))
  rt.challenges.set(challengeId, {
    email: normalizedEmail,
    codeHash: sha256Hex(code),
    expiresAtMs: now + CHALLENGE_TTL_MS,
    failedAttempts: 0,
    used: false,
  })
  rt.challengeByEmail.set(normalizedEmail, challengeId)
  return { challengeId, code }
}

export async function startEmailLogin(email: string): Promise<{ challengeId: string; devCode?: string }> {
  assertAvailable()
  const normalized = normalizeEmail(email)
  if (normalized.length > MAX_EMAIL_LENGTH || !EMAIL_RE.test(normalized)) {
    throw new AppError('invalid_input', 'Invalid email address format')
  }

  const pgBackend = await resolveActivePgBackend()
  if (pgBackend) {
    const rt = pgRuntime()
    const { challengeId, code } = issuePgOtpChallenge(rt, normalized)
    const merchant = await findMerchantUserByEmailInDb(pgBackend.db, { email: normalized })
    if (pgBackend.otpDeliverer) {
      await pgBackend.otpDeliverer({ email: normalized, code, challengeId })
    }
    await recordMerchantLoginEventInDb(pgBackend.db, {
      userId: merchant?.userId ?? null,
      email: normalized,
      event: 'CODE_SENT',
      method: 'EMAIL_CODE',
    })
    return (await mayShowCodeOnPage()) ? { challengeId, devCode: code } : { challengeId }
  }

  const res = await state().adapter.issueEmailOtp(normalized)
  return res.codeForLocalDevOnly ? { challengeId: res.challengeId, devCode: res.codeForLocalDevOnly } : { challengeId: res.challengeId }
}

export async function completeEmailLogin(
  challengeId: string,
  code: string,
  client: {
    readonly userAgent?: string | null
    readonly ip?: string | null
    readonly invite?: string | null
    /** Language of the sign-in page; a new invited account keeps it for its mails */
    readonly locale?: string
    /** Told why a CORRECT code still signs nobody in. Never called for a wrong or spent code. */
    readonly onRefused?: (
      refusal:
        | { reason: 'noAccount' }
        | { reason: 'accessEnded' }
        | { reason: 'suspended'; category: string }
        | { reason: 'locked'; lockedUntil: string | null },
    ) => void
  } = {},
): Promise<{ token: string; tenantId: string; userId: string; email: string; requiresMfa?: boolean } | null> {
  assertAvailable()
  const trimmedCode = typeof code === 'string' ? code.trim() : ''
  if (!challengeId || challengeId.length > 64 || !/^\d{6}$/.test(trimmedCode)) return null

  const pgBackend = await resolveActivePgBackend()
  if (pgBackend) {
    const rt = pgRuntime()
    const rec = rt.challenges.get(challengeId)
    if (!rec || rec.used || Date.now() > rec.expiresAtMs) {
      if (rec) dropPgChallenge(rt, challengeId)
      return null
    }
    if (rec.failedAttempts >= MAX_CODE_ATTEMPTS) {
      dropPgChallenge(rt, challengeId)
      return null
    }

    // 先扣减尝试额度再异步核验，防止并发撞码绕过次数上限
    rec.failedAttempts += 1
    const matched = safeEqualHex(rec.codeHash, sha256Hex(trimmedCode))
    let merchant = await findMerchantUserByEmailInDb(pgBackend.db, { email: rec.email })

    // An invited email joins the inviting workspace; it never gets a workspace of its own on the way in
    if (matched && !merchant && client.invite) {
      if (await joinInvitedWorkspace(pgBackend.db, rec.email, client.invite, client.locale)) {
        merchant = await findMerchantUserByEmailInDb(pgBackend.db, { email: rec.email })
      }
    } else if (matched && !merchant && isLocalProfile() && process.env.ADMIN_AUTO_PROVISION_ON_LOGIN === '1') {
      await pgBackend.db.asAuth({}, (tx) =>
        tx.query('SELECT * FROM a1_self_service_provision_workspace($1, $2, NULL, $3, $4, NULL)', [
          rec.email,
          rec.email.split('@')[0] ?? 'Merchant Workspace',
          'lighting',
          'zh-CN',
        ]),
      )
      merchant = await findMerchantUserByEmailInDb(pgBackend.db, { email: rec.email })
    }

    if (!matched) {
      if (rec.failedAttempts >= MAX_CODE_ATTEMPTS) {
        rec.used = true
        dropPgChallenge(rt, challengeId)
      }
      await recordMerchantLoginEventInDb(pgBackend.db, {
        userId: merchant?.userId ?? null,
        email: rec.email,
        event: 'LOGIN_FAILED',
        method: 'EMAIL_CODE',
        failureReason: 'wrong_code',
      })
      return null
    }

    rec.used = true
    dropPgChallenge(rt, challengeId)

    if (!merchant) {
      await recordMerchantLoginEventInDb(pgBackend.db, {
        userId: null,
        email: rec.email,
        event: 'LOGIN_FAILED',
        method: 'EMAIL_CODE',
        failureReason: 'account_not_found',
      })
      const suspended = await findSuspendedMerchantWorkspaceInDb(pgBackend.db, { email: rec.email })
      const ended = !suspended && (await hasEndedMerchantAccessInDb(pgBackend.db, { email: rec.email }))
      client.onRefused?.(suspended ? { reason: 'suspended', category: suspended.category } : ended ? { reason: 'accessEnded' } : { reason: 'noAccount' })
      return null
    }

    const lockStatus = await getMerchantLoginLockStatusInDb(pgBackend.db, {
      tenantId: merchant.tenantId,
      userId: merchant.userId,
    })
    if (lockStatus.locked) {
      await recordMerchantLoginEventInDb(pgBackend.db, {
        userId: merchant.userId,
        email: merchant.email,
        event: 'LOGIN_FAILED',
        method: 'EMAIL_CODE',
        failureReason: 'locked_15m',
      })
      client.onRefused?.({ reason: 'locked', lockedUntil: lockStatus.lockedUntil })
      return null
    }

    const created = await createMerchantSessionInDb(pgBackend.db, {
      userId: merchant.userId,
      email: merchant.email,
      loginMethod: 'EMAIL_CODE',
      idleTtlSec: SESSION_TTL_SEC,
      userAgent: client.userAgent ?? null,
      ip: client.ip ?? null,
    })
    await noticeNewDevice(pgBackend.db, created.token)

    return created.requiresMfa
      ? {
          token: created.token,
          tenantId: created.tenantId,
          userId: created.userId,
          email: merchant.email,
          requiresMfa: true,
        }
      : {
          token: created.token,
          tenantId: created.tenantId,
          userId: created.userId,
          email: merchant.email,
        }
  }

  const s = state()
  const failed = s.failedAttempts.get(challengeId) ?? 0
  if (failed >= MAX_CODE_ATTEMPTS) return null
  if (!s.failedAttempts.has(challengeId) && s.failedAttempts.size >= MAX_TRACKED_CHALLENGES) {
    const oldest = s.failedAttempts.keys().next().value
    if (oldest !== undefined) s.failedAttempts.delete(oldest)
  }
  s.failedAttempts.set(challengeId, failed + 1)
  const verified = await s.adapter.verifyEmailOtp(challengeId, trimmedCode)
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

export async function completeAdminSecondFactor(input: {
  readonly token: string
  readonly mode: 'totp' | 'recovery_code'
  readonly code: string
  readonly timestampMs?: number
}): Promise<AdminSecondFactorResult> {
  if (typeof input.token !== 'string' || input.token.length === 0 || input.token.length > 256) {
    return { ok: false, reason: 'invalid_session' }
  }
  const pgBackend = await resolveActivePgBackend()
  if (!pgBackend) {
    return { ok: false, reason: 'invalid_session' }
  }

  const pending = await readMerchantSessionInDb(pgBackend.db, {
    token: input.token,
    allowPendingMfa: true,
    touchIdle: false,
  })
  if (!pending) {
    return { ok: false, reason: 'invalid_session' }
  }

  if (input.mode === 'totp') {
    const trimmed = String(input.code ?? '').trim()
    if (!/^\d{6}$/.test(trimmed)) {
      return { ok: false, reason: 'invalid_code' }
    }
    const res = await verifyMerchantTotpFactorInDb(pgBackend.db, {
      userId: pending.userId,
      tenantId: pending.tenantId,
      sessionId: pending.sessionId,
      code: trimmed,
      timestampMs: input.timestampMs,
      env: pgBackend.env ?? totpEnv(),
    })
    if (res.verified) {
      await noticeNewDevice(pgBackend.db, input.token)
      return { ok: true, tenantId: pending.tenantId, userId: pending.userId }
    }
    if (res.reason === 'locked') {
      return res.lockedUntil ? { ok: false, reason: 'locked', lockedUntil: res.lockedUntil } : { ok: false, reason: 'locked' }
    }
    return { ok: false, reason: 'invalid_code' }
  }

  const consumed = await consumeMerchantRecoveryCodeInDb(pgBackend.db, {
    userId: pending.userId,
    sessionId: pending.sessionId,
    recoveryCode: input.code,
    ...(input.timestampMs !== undefined ? { now: input.timestampMs } : {}),
  })
  if (consumed.verified) {
    await noticeNewDevice(pgBackend.db, input.token)
    return {
      ok: true,
      tenantId: pending.tenantId,
      userId: pending.userId,
      remainingCodes: consumed.remainingCodes,
    }
  }
  return consumed.reason === 'locked' ? { ok: false, reason: 'locked', lockedUntil: consumed.lockedUntil } : { ok: false, reason: consumed.reason }
}

export async function hasPendingSecondFactorSession(token: string | undefined | null): Promise<boolean> {
  if (!isLoginAvailable() || typeof token !== 'string' || token.length === 0 || token.length > 256) return false
  const pgBackend = await resolveActivePgBackend()
  if (!pgBackend) return false
  const pending = await readMerchantSessionInDb(pgBackend.db, {
    token,
    allowPendingMfa: true,
    touchIdle: false,
  })
  return Boolean(pending?.requiresMfa)
}

export async function readSession(token: string | undefined | null): Promise<{ tenantId: string; userId: string } | null> {
  if (!isLoginAvailable() || typeof token !== 'string' || token.length === 0 || token.length > 128) return null

  const pgBackend = await resolveActivePgBackend()
  if (pgBackend) {
    const active = await readMerchantSessionInDb(pgBackend.db, { token })
    return active ? { tenantId: active.tenantId, userId: active.userId } : null
  }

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

/** Why a still-held session no longer opens, when the reason is a suspended workspace. */
export async function suspendedSessionCategory(token: string | undefined): Promise<string | null> {
  if (!token) return null
  const pgBackend = await resolveActivePgBackend()
  if (!pgBackend) return null
  return (await findSuspendedWorkspaceForSessionInDb(pgBackend.db, { token }))?.category ?? null
}

export async function endSession(token: string | undefined | null): Promise<void> {
  if (typeof token !== 'string' || token.length === 0) return
  state().sessions.delete(sha256Hex(token))
  const pgBackend = await resolveActivePgBackend()
  if (pgBackend) {
    await revokeMerchantSessionInDb(pgBackend.db, { token, reason: 'LOGOUT' })
  }
}
