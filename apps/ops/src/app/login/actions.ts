'use server'

import { createHash } from 'node:crypto'
import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'
import {
  getLocalDevExpectedTotp,
  isOpsLocalProfile,
  isValidStaffEmail,
  isValidTotpFormat,
  OPS_SESSION_COOKIE,
  OPS_SESSION_TTL_SEC,
  resolveOpsSessionSecret,
  sanitizeOpsRedirectPath,
  signOpsSession,
} from '@/server/staff-session'

export interface OpsLoginFormState {
  readonly errorCode?: 'unavailable' | 'invalid_email' | 'invalid_totp' | 'totp_mismatch'
}

async function shouldUseSecureCookie(): Promise<boolean> {
  if (process.env.NODE_ENV !== 'production') return false
  const h = await headers()
  const proto = h.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase()
  return proto !== 'http'
}

export async function signInOpsStaffAction(_prev: OpsLoginFormState, formData: FormData): Promise<OpsLoginFormState> {
  if (!isOpsLocalProfile()) {
    return { errorCode: 'unavailable' }
  }
  const secret = resolveOpsSessionSecret()
  if (!secret) {
    return { errorCode: 'unavailable' }
  }

  const rawEmail = String(formData.get('email') ?? '').trim().toLowerCase()
  const rawTotp = String(formData.get('totp') ?? '').trim()
  const safeNext = sanitizeOpsRedirectPath(String(formData.get('next') ?? '/'))

  if (!isValidStaffEmail(rawEmail)) {
    return { errorCode: 'invalid_email' }
  }
  if (!isValidTotpFormat(rawTotp)) {
    return { errorCode: 'invalid_totp' }
  }

  const expectedTotp = getLocalDevExpectedTotp()
  if (!expectedTotp || rawTotp !== expectedTotp) {
    return { errorCode: 'totp_mismatch' }
  }

  const nowSec = Math.floor(Date.now() / 1000)
  const staffId = `staff-${createHash('sha256').update(rawEmail).digest('hex').slice(0, 12)}`
  const token = await signOpsSession(
    {
      staffId,
      email: rawEmail,
      role: 'OPS_SUPER_ADMIN',
      mfaVerified: true,
      iat: nowSec,
      exp: nowSec + OPS_SESSION_TTL_SEC,
    },
    secret,
  )

  const store = await cookies()
  store.set(OPS_SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: await shouldUseSecureCookie(),
    maxAge: OPS_SESSION_TTL_SEC,
  })

  redirect(safeNext)
}

export async function signOutOpsStaffAction(): Promise<void> {
  const store = await cookies()
  store.set(OPS_SESSION_COOKIE, '', {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 0,
  })
  redirect('/login')
}
