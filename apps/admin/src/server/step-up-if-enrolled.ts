import type { Db } from '@platform/db'
import { verifyMerchantTotpFactorInDb } from '@platform/db-repositories/merchant-auth-pg'
import { totpEnv } from './auth'
import { hasTwoFactor } from './members-audit-pg'
import type { AdminSession } from './session'
import { stepUpFailure } from './two-factor-http'

/**
 * An account with two-factor on must prove a code; returns the refusal, or null to go on.
 * A code handed in for an account without two-factor can never be right, so it is refused
 * the same way (the Team member route already did this; the other member routes did not).
 */
export async function refusedStepUp(db: Db, session: AdminSession, body: unknown): Promise<Response | null> {
  const code = String((body as { stepUpCode?: unknown } | null)?.stepUpCode ?? '').trim()
  if (!(await hasTwoFactor(db, session))) return code ? stepUpFailure('invalid_code') : null
  const check = await verifyMerchantTotpFactorInDb(db, { userId: session.userId, tenantId: session.tenantId, code, env: totpEnv() })
  return check.verified ? null : stepUpFailure(check.reason === 'locked' ? 'locked' : 'invalid_code')
}
