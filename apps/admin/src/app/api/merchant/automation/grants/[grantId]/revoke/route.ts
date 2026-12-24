import { verifyMerchantTotpFactorInDb } from '@platform/db-repositories/merchant-auth-pg'
import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { totpEnv } from '@/server/auth'
import { revokeStandingGrant } from '@/server/automation-inbox-pg'
import { getDb } from '@/server/db'
import { stepUpFailure } from '@/server/two-factor-http'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, context: { params: Promise<{ grantId: string }> }): Promise<Response> {
  try {
    const input = await requireJsonMutationSession(request, { maxBytes: 4096 })
    if (input instanceof Response) return input
    const { grantId } = await context.params
    if (!isValidUuid(grantId)) return jsonFailure('invalid_input')
    const db = await getDb()
    const { tenantId, userId } = input.session
    // Accounts with two-factor on must prove the code. Without it, stopping automation is never blocked.
    const enrolled = await db.asAuth({ userId }, (tx) =>
      tx.query("SELECT 1 FROM auth_factor WHERE user_id = app_user_id() AND kind = 'TOTP' AND verified_at IS NOT NULL LIMIT 1"),
    )
    if (enrolled.rows.length > 0) {
      const code = String((input.body as { stepUpCode?: unknown } | null)?.stepUpCode ?? '').trim()
      const check = await verifyMerchantTotpFactorInDb(db, { userId, tenantId, code, env: totpEnv() })
      if (!check.verified) return stepUpFailure(check.reason === 'locked' ? 'locked' : 'invalid_code')
    }
    const { outcome, receiptId } = await revokeStandingGrant(db, input.session, grantId)
    return outcome === 'ok' ? jsonOk({ receiptId, status: 'revoked' }) : jsonFailure(outcome)
  } catch (error) {
    return mapRouteError(error)
  }
}
