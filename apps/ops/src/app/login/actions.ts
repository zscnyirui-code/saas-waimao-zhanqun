'use server'

import { isAppError } from '@platform/core'
import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { getOpsDb, hasConfiguredOpsDatabase } from '@/server/db'
import {
  getLocalDevExpectedTotp,
  isOpsLocalDevTotpFallbackAllowed,
  isValidStaffEmail,
  isValidTotpFormat,
  OPS_SESSION_COOKIE,
  OPS_SESSION_TTL_SEC,
  resolveOpsSessionSecret,
  sanitizeOpsRedirectPath,
  signOpsSession,
  verifyOpsSession,
} from '@/server/staff-session'
import { authenticateOpsStaffWithTotpInDb, revokeOpsStaffSessionInDb } from '../../../../../packages/db-repositories/src/ops-staff-auth-factor-repo.ts'

export interface OpsLoginFormState {
  readonly errorCode?: 'unavailable' | 'invalid_email' | 'invalid_totp' | 'totp_mismatch' | 'forbidden' | 'locked'
  readonly lockedUntil?: string
  readonly remainingAttempts?: number
}

async function shouldUseSecureCookie(): Promise<boolean> {
  if (process.env.NODE_ENV !== 'production') return false
  const h = await headers()
  const proto = h.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase()
  return proto !== 'http'
}

export async function signInOpsStaffAction(_prev: OpsLoginFormState, formData: FormData): Promise<OpsLoginFormState> {
  const signingKeyMaterial = resolveOpsSessionSecret()
  if (!signingKeyMaterial || !hasConfiguredOpsDatabase()) {
    return { errorCode: 'unavailable' }
  }

  const rawEmail = String(formData.get('email') ?? '')
    .trim()
    .toLowerCase()
  const rawTotp = String(formData.get('totp') ?? '').trim()
  const safeNext = sanitizeOpsRedirectPath(String(formData.get('next') ?? '/'))

  if (!isValidStaffEmail(rawEmail)) {
    return { errorCode: 'invalid_email' }
  }
  if (!isValidTotpFormat(rawTotp)) {
    return { errorCode: 'invalid_totp' }
  }

  const h = await headers()
  const forwardedIp = h.get('x-forwarded-for')?.split(',')[0]?.trim() ?? null
  const userAgent = h.get('user-agent')
  const store = await cookies()
  const secureCookie = await shouldUseSecureCookie()
  const allowLocalFallback = isOpsLocalDevTotpFallbackAllowed()

  let authOutcome: Awaited<ReturnType<typeof authenticateOpsStaffWithTotpInDb>>
  try {
    const db = await getOpsDb()
    authOutcome = await authenticateOpsStaffWithTotpInDb(db, {
      email: rawEmail,
      totpCode: rawTotp,
      ip: forwardedIp,
      userAgent,
      allowLocalDevFallback: allowLocalFallback,
      localDevExpectedTotp: allowLocalFallback ? getLocalDevExpectedTotp() : null,
    })
  } catch (error) {
    store.set(OPS_SESSION_COOKIE, '', {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      secure: secureCookie,
      maxAge: 0,
    })
    if (isAppError(error) && (error.code === 'forbidden' || error.code === 'unauthenticated')) {
      return { errorCode: 'forbidden' }
    }
    return { errorCode: 'unavailable' }
  }

  if (!authOutcome.ok) {
    store.set(OPS_SESSION_COOKIE, '', {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      secure: secureCookie,
      maxAge: 0,
    })
    return {
      errorCode: authOutcome.errorCode,
      ...(authOutcome.lockedUntil ? { lockedUntil: authOutcome.lockedUntil } : {}),
      remainingAttempts: authOutcome.remainingAttempts,
    }
  }

  const nowSec = Math.floor(Date.now() / 1000)
  // 真实员工本人 auth_factor 登录统一签发权威 STAFF_ROLES；仅非生产本机旧锁测兜底保留 opsRole 兼容
  const sessionRole = authOutcome.factorSource === 'auth_factor' ? authOutcome.staff.role : authOutcome.staff.opsRole
  const signedCookie = await signOpsSession(
    {
      staffId: authOutcome.staff.staffId,
      email: authOutcome.staff.email,
      role: sessionRole,
      staffRole: authOutcome.staff.role,
      sessionId: authOutcome.sessionId,
      mfaVerified: true,
      iat: nowSec,
      exp: nowSec + OPS_SESSION_TTL_SEC,
    },
    signingKeyMaterial,
  )

  store.set(OPS_SESSION_COOKIE, signedCookie, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: secureCookie,
    maxAge: OPS_SESSION_TTL_SEC,
  })

  redirect(safeNext)
}

export async function signOutOpsStaffAction(formData?: FormData): Promise<void> {
  const store = await cookies()
  const h = await headers()
  const signingKeyMaterial = resolveOpsSessionSecret()
  const existingCookie = store.get(OPS_SESSION_COOKIE)?.value

  if (existingCookie && signingKeyMaterial && hasConfiguredOpsDatabase()) {
    try {
      const verified = await verifyOpsSession(existingCookie, signingKeyMaterial)
      if (verified) {
        const db = await getOpsDb()
        await revokeOpsStaffSessionInDb(db, {
          staffId: verified.staffId,
          sessionId: verified.sessionId ?? null,
        })
      }
    } catch {
      // 登出路径容错：即便数据库短暂不可达也必须清除客户端会话 Cookie
    }
  }

  store.set(OPS_SESSION_COOKIE, '', {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: await shouldUseSecureCookie(),
    maxAge: 0,
  })

  let candidateNext: string | null = formData ? String(formData.get('next') ?? '') : null
  if (!candidateNext) {
    const referer = h.get('referer')
    if (referer) {
      try {
        const parsed = new URL(referer)
        candidateNext = `${parsed.pathname}${parsed.search}`
      } catch {
        candidateNext = null
      }
    }
  }
  const safeNext = sanitizeOpsRedirectPath(candidateNext)
  if (safeNext !== '/') {
    redirect(`/login?next=${encodeURIComponent(safeNext)}`)
  }
  redirect('/login')
}
