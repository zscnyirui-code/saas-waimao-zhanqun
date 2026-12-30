'use server'

import { isIP } from 'node:net'
import { AppError } from '@platform/core'
import { negotiateAdminLocale } from '@platform/i18n'
import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'
import {
  CHALLENGE_COOKIE,
  completeEmailLogin,
  endSession,
  isLoginAvailable,
  normalizeEmail,
  SESSION_COOKIE,
  SESSION_TTL_SEC,
  startEmailLogin,
} from '@/server/auth'
import { inviteTokenFromPath } from '@/server/invite-join'
import { cookieSecure } from '@/server/profile'
import { checkPreLockedChallenge, LIMITED_LOCKOUT_SEC, recordFailedChallengeAttempt, resetChallengeAttempts, sanitizeLoginNextPath } from './login-guard-model'
import type { LoginState } from './state'

/** 验证码 10 分钟内有效，记着它的 Cookie 也只留 10 分钟 */
const CHALLENGE_MAX_AGE_SEC = 10 * 60

const cookieBase = async () => ({ httpOnly: true, sameSite: 'lax' as const, path: '/', secure: await cookieSecure() })

/** 第一步：填邮箱，发验证码 */
export async function requestCode(_prev: LoginState, formData: FormData): Promise<LoginState> {
  if (!isLoginAvailable()) return { step: 'email', error: 'unavailable' }
  const raw = formData.get('email')
  const email = typeof raw === 'string' ? normalizeEmail(raw) : ''
  try {
    const { challengeId, devCode } = await startEmailLogin(email)
    resetChallengeAttempts(challengeId)
    const store = await cookies()
    store.set(CHALLENGE_COOKIE, challengeId, { ...(await cookieBase()), maxAge: CHALLENGE_MAX_AGE_SEC })
    return devCode ? { step: 'code', email, devCode } : { step: 'code', email }
  } catch (e) {
    if (e instanceof AppError && e.code === 'invalid_input') return { step: 'email', email, error: 'invalidEmail' }
    if (e instanceof AppError && e.code === 'forbidden') return { step: 'email', error: 'unavailable' }
    if (e instanceof AppError && e.code === 'external_unavailable') return { step: 'email', email, error: 'mailFailed' }
    throw e
  }
}

/** 第二步：填验证码，建会话，跳回安全站内目标页或首页 */
export async function verifyCode(prev: LoginState, formData: FormData): Promise<LoginState> {
  if (!isLoginAvailable()) return { step: 'email', error: 'unavailable' }
  const raw = formData.get('code')
  const code = typeof raw === 'string' ? raw.trim() : ''
  const safeNext = sanitizeLoginNextPath(formData.get('next'))
  const store = await cookies()
  const challengeId = store.get(CHALLENGE_COOKIE)?.value ?? ''

  const preLocked = checkPreLockedChallenge({
    challengeId,
    prevFailedAttempts: prev.failedAttempts,
  })
  if (preLocked.locked) {
    return {
      step: 'code',
      ...(prev.email ? { email: prev.email } : {}),
      ...(prev.devCode ? { devCode: prev.devCode } : {}),
      error: 'limited',
      failedAttempts: preLocked.failedAttempts,
      retryAfterSec: preLocked.retryAfterSec,
    }
  }

  const requestHeaders = await headers()
  const ip = requestHeaders.get('x-forwarded-for')?.split(',')[0]?.trim() ?? ''
  let refusal: Parameters<NonNullable<NonNullable<Parameters<typeof completeEmailLogin>[2]>['onRefused']>>[0] | undefined
  const result = await completeEmailLogin(challengeId, code, {
    userAgent: requestHeaders.get('user-agent'),
    ip: isIP(ip) ? ip : null,
    invite: inviteTokenFromPath(safeNext),
    locale: negotiateAdminLocale(store.get('locale')?.value, requestHeaders.get('accept-language')),
    onRefused: (r) => {
      refusal = r
    },
  })
  if (refusal) {
    const shown = { step: 'code' as const, ...(prev.email ? { email: prev.email } : {}), ...(prev.devCode ? { devCode: prev.devCode } : {}) }
    if (refusal.reason === 'noAccount') return { ...shown, error: 'noAccount' }
    if (refusal.reason === 'accessEnded') return { ...shown, error: 'accessEnded' }
    if (refusal.reason === 'suspended') return { ...shown, error: 'suspended', suspendedCategory: refusal.category }
    const until = refusal.lockedUntil ? Date.parse(refusal.lockedUntil) : Date.now() + LIMITED_LOCKOUT_SEC * 1000
    return { ...shown, error: 'limited', retryAfterSec: Math.max(1, Math.ceil((until - Date.now()) / 1000)) }
  }
  if (!result) {
    const tracked = recordFailedChallengeAttempt({
      challengeId,
      prevFailedAttempts: prev.failedAttempts,
    })
    return {
      step: 'code',
      ...(prev.email ? { email: prev.email } : {}),
      ...(prev.devCode ? { devCode: prev.devCode } : {}),
      error: tracked.error,
      failedAttempts: tracked.failedAttempts,
      ...(tracked.retryAfterSec !== undefined ? { retryAfterSec: tracked.retryAfterSec } : {}),
    }
  }

  resetChallengeAttempts(challengeId)
  store.set(SESSION_COOKIE, result.token, { ...(await cookieBase()), maxAge: SESSION_TTL_SEC })
  store.delete(CHALLENGE_COOKIE)
  // The session opens nothing until the authenticator or recovery code is accepted
  if (result.requiresMfa) redirect(`/login/recover${safeNext ? `?next=${encodeURIComponent(safeNext)}` : ''}`)
  redirect(safeNext ?? '/')
}

/** 退出：会话在服务端作废，再删 Cookie */
export async function signOut(): Promise<void> {
  const store = await cookies()
  await endSession(store.get(SESSION_COOKIE)?.value)
  store.delete(SESSION_COOKIE)
  redirect('/login')
}
