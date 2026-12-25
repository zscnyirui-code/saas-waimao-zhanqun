import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { revokeStandingGrant } from '@/server/automation-inbox-pg'
import { getDb } from '@/server/db'
import { refusedStepUp } from '@/server/step-up-if-enrolled'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, context: { params: Promise<{ grantId: string }> }): Promise<Response> {
  try {
    const input = await requireJsonMutationSession(request, { maxBytes: 4096 })
    if (input instanceof Response) return input
    const { grantId } = await context.params
    if (!isValidUuid(grantId)) return jsonFailure('invalid_input')
    const db = await getDb()
    // Accounts without two-factor have no code to give: stopping automation is never blocked.
    const refused = await refusedStepUp(db, input.session, input.body)
    if (refused) return refused
    const { outcome, receiptId } = await revokeStandingGrant(db, input.session, grantId)
    return outcome === 'ok' ? jsonOk({ receiptId, status: 'revoked' }) : jsonFailure(outcome)
  } catch (error) {
    return mapRouteError(error)
  }
}
