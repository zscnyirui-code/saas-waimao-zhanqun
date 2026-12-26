import type { Db } from '@platform/db'
import { verifyMerchantTotpFactorInDb } from '@platform/db-repositories/merchant-auth-pg'
import { totpEnv } from './auth'
import { hasTwoFactor } from './members-audit-pg'
import type { AdminSession } from './session'
import { stepUpFailure } from './two-factor-http'

/** An account with two-factor on must prove a code; returns the refusal, or null to go on. */
export async function refusedStepUp(db: Db, session: AdminSession, body: unknown): Promise<Response | null> {
  if (!(await hasTwoFactor(db, session))) return null
  const code = String((body as { stepUpCode?: unknown } | null)?.stepUpCode ?? '').trim()
  const check = await verifyMerchantTotpFactorInDb(db, { userId: session.userId, tenantId: session.tenantId, code, env: totpEnv() })
  return check.verified ? null : stepUpFailure(check.reason === 'locked' ? 'locked' : 'invalid_code')
}
