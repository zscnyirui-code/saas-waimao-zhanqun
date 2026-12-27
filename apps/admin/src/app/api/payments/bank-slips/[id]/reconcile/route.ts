import { isAppError } from '@platform/core'
import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { reconcileBankSlip, reconcileSlipSchema, requireRefundPayoutRole } from '@/server/refund-payout-api'
import { fireAndForgetTenantWebhookEvent } from '@/server/tenant-webhooks'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const db = await getDb()
    await requireRefundPayoutRole(db, auth.session)
    const parsed = reconcileSlipSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const result = await reconcileBankSlip(db, auth.session, (await context.params).id, parsed.data)
    // A part payment is not "payment received"; the transfer that completes the amount is.
    if (result.paymentRequest.status === 'SUCCEEDED') {
      fireAndForgetTenantWebhookEvent({
        db,
        session: auth.session,
        eventType: 'payment.received',
        payload: {
          source: 'OFFLINE_RECONCILED',
          paymentRequestId: result.paymentRequest.id,
          bankReference: parsed.data.bankSerialNumber,
          currency: result.paymentRequest.currency,
          amountMinor: result.paymentRequest.amountMinor,
          status: result.paymentRequest.status,
        },
      })
    }
    return jsonOk(result)
  } catch (error) {
    if (isAppError(error) && (error.message === 'serial_recorded' || error.message === 'over_due' || error.message === 'possible_duplicate'))
      return jsonFailure('conflict', undefined, { reason: error.message })
    return mapRouteError(error)
  }
}
