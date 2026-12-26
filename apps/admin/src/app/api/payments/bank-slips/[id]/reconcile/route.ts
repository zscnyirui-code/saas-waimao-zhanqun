import { isAppError } from '@platform/core'
import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { reconcileBankSlip, reconcileSlipSchema, requireRefundPayoutRole } from '@/server/refund-payout-api'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const db = await getDb()
    await requireRefundPayoutRole(db, auth.session)
    const parsed = reconcileSlipSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    return jsonOk(await reconcileBankSlip(db, auth.session, (await context.params).id, parsed.data))
  } catch (error) {
    if (isAppError(error) && (error.message === 'serial_recorded' || error.message === 'over_due' || error.message === 'possible_duplicate'))
      return jsonFailure('conflict', undefined, { reason: error.message })
    return mapRouteError(error)
  }
}
