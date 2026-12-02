'use server'

import { AppError } from '@platform/core'
import { cookies } from 'next/headers'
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
import { cookieSecure } from '@/server/profile'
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
    const store = await cookies()
    store.set(CHALLENGE_COOKIE, challengeId, { ...(await cookieBase()), maxAge: CHALLENGE_MAX_AGE_SEC })
    return devCode ? { step: 'code', email, devCode } : { step: 'code', email }
  } catch (e) {
    if (e instanceof AppError && e.code === 'invalid_input') return { step: 'email', email, error: 'invalidEmail' }
    if (e instanceof AppError && e.code === 'forbidden') return { step: 'email', error: 'unavailable' }
    throw e
  }
}

/** 第二步：填验证码，建会话，进首页 */
export async function verifyCode(prev: LoginState, formData: FormData): Promise<LoginState> {
  if (!isLoginAvailable()) return { step: 'email', error: 'unavailable' }
  const raw = formData.get('code')
  const code = typeof raw === 'string' ? raw.trim() : ''
  const store = await cookies()
  const challengeId = store.get(CHALLENGE_COOKIE)?.value ?? ''
  const result = await completeEmailLogin(challengeId, code)
  if (!result) {
    return { step: 'code', ...(prev.email ? { email: prev.email } : {}), ...(prev.devCode ? { devCode: prev.devCode } : {}), error: 'invalidCode' }
  }
  store.set(SESSION_COOKIE, result.token, { ...(await cookieBase()), maxAge: SESSION_TTL_SEC })
  store.delete(CHALLENGE_COOKIE)
  redirect('/')
}

/** 退出：会话在服务端作废，再删 Cookie */
export async function signOut(): Promise<void> {
  const store = await cookies()
  await endSession(store.get(SESSION_COOKIE)?.value)
  store.delete(SESSION_COOKIE)
  redirect('/login')
}
