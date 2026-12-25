import { createHash } from 'node:crypto'
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import {
  confirmMerchantTotpFactorInDb,
  consumeMerchantRecoveryCodeInDb,
  disableMerchantTotpFactorInDb,
  enrollMerchantTotpFactorInDb,
  getMerchantLoginLockStatusInDb,
  recordMerchantLoginEventInDb,
  regenerateMerchantRecoveryCodesInDb,
  verifyMerchantTotpFactorInDb,
} from '@platform/db-repositories/merchant-auth-pg'
import { recordSignInProtectionChange } from './audit-events'
import { totpEnv } from './auth'
import type { AdminSession } from './session'

export async function loadTwoFactorStatus(db: Db, { userId }: AdminSession) {
  return db.asAuth({ userId }, async (tx) => {
    const res = await tx.query<{ email: string; enabled_at: Date | string | null; codes_left: number }>(
      `SELECT u.email,
              (SELECT f.verified_at FROM auth_factor f WHERE f.user_id = u.id AND f.kind = 'TOTP') AS enabled_at,
              (SELECT count(*)::int FROM auth_factor f WHERE f.user_id = u.id AND f.kind = 'RECOVERY_CODE' AND f.used_at IS NULL) AS codes_left
         FROM user_account u WHERE u.id = $1::uuid`,
      [userId],
    )
    const row = res.rows[0]
    if (!row) throw new AppError('forbidden', 'Account not found')
    return {
      enabled: row.enabled_at !== null,
      boundAt: row.enabled_at ? new Date(row.enabled_at).toISOString() : null,
      recoveryCodesRemaining: row.codes_left,
      accountEmail: row.email,
    }
  })
}

/** Starting again replaces an unfinished setup, never one that is already protecting the account. */
async function requireNotEnabled(db: Db, session: AdminSession) {
  const status = await loadTwoFactorStatus(db, session)
  if (status.enabled) throw new AppError('conflict', 'Two-factor authentication is already on')
  return status
}

export async function startTwoFactorSetup(db: Db, session: AdminSession) {
  const { accountEmail } = await requireNotEnabled(db, session)
  const { otpauthUri, base32Key } = await enrollMerchantTotpFactorInDb(db, { userId: session.userId, accountEmail, env: totpEnv() })
  return { otpauthUri, manualKey: base32Key }
}

export async function confirmTwoFactorSetup(db: Db, session: AdminSession, token: string, code: string) {
  await requireNotEnabled(db, session)
  const done = await confirmMerchantTotpFactorInDb(db, { userId: session.userId, code, env: totpEnv() })
  // This browser has just proved the code, so it stays signed in; every other one has to
  await db.asAuth({ userId: session.userId }, (tx) =>
    tx.query("UPDATE session SET mfa_verified_at = now() WHERE token_hash = $1 AND user_id = app_user_id() AND app = 'ADMIN' AND revoked_at IS NULL", [
      createHash('sha256').update(token).digest(),
    ]),
  )
  await recordSignInProtectionChange(db, session, 'auth.two_factor_enabled')
  return { boundAt: done.verifiedAt, recoveryCodes: done.recoveryCodesPlainOnce, recoveryCodesRemaining: done.recoveryCodesPlainOnce.length }
}

export type StepUpResult = 'ok' | 'invalid_code' | 'locked'

/** A1-08: one unused recovery code, spent here, under the same five-failure pause as authenticator codes. */
async function recoveryStepUp(db: Db, { userId, tenantId }: AdminSession, recoveryCode: string): Promise<StepUpResult> {
  if ((await getMerchantLoginLockStatusInDb(db, { tenantId, userId })).locked) {
    await recordMerchantLoginEventInDb(db, { userId, event: 'MFA_FAILED', method: 'RECOVERY_CODE', failureReason: 'locked_15m' })
    return 'locked'
  }
  return (await consumeMerchantRecoveryCodeInDb(db, { userId, recoveryCode })).verified ? 'ok' : 'invalid_code'
}

async function stepUp(db: Db, session: AdminSession, code: string): Promise<StepUpResult> {
  if (code.includes('-')) return recoveryStepUp(db, session, code)
  const res = await verifyMerchantTotpFactorInDb(db, { userId: session.userId, tenantId: session.tenantId, code, env: totpEnv() })
  return res.verified ? 'ok' : res.reason === 'locked' ? 'locked' : 'invalid_code'
}

export async function replaceRecoveryCodes(db: Db, session: AdminSession, code: string) {
  const step = await stepUp(db, session, code)
  if (step !== 'ok') return step
  const { recoveryCodesPlainOnce } = await regenerateMerchantRecoveryCodesInDb(db, { userId: session.userId })
  return { recoveryCodes: recoveryCodesPlainOnce, recoveryCodesRemaining: recoveryCodesPlainOnce.length }
}

export async function turnOffTwoFactor(db: Db, session: AdminSession, code: string): Promise<StepUpResult> {
  const step = await stepUp(db, session, code)
  if (step === 'ok' && (await disableMerchantTotpFactorInDb(db, { userId: session.userId })).disabled) {
    await recordSignInProtectionChange(db, session, 'auth.two_factor_disabled')
  }
  return step
}
