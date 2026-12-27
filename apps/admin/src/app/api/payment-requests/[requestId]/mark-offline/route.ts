import { isAppError } from '@platform/core'
import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { markMerchantPaymentRequestOffline, markOfflinePaymentSchema } from '@/server/payment-request-detail-api'
import { fireAndForgetTenantWebhookEvent } from '@/server/tenant-webhooks'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, { params }: { params: Promise<{ requestId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { requestId } = await params
    if (!isValidUuid(requestId)) return jsonFailure('not_found')
    const parsed = markOfflinePaymentSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const db = await getDb()
    const result = await markMerchantPaymentRequestOffline(db, auth.session, requestId, parsed.data)
    // A part payment is not "payment received"; the transfer that completes the amount is.
    if (result.paymentRequest.status === 'SUCCEEDED') {
      fireAndForgetTenantWebhookEvent({
        db,
        session: auth.session,
        eventType: 'payment.received',
        payload: {
          source: 'OFFLINE_RECONCILED',
          paymentRequestId: requestId,
          bankReference: parsed.data.bankReference,
          currency: result.paymentRequest.currency,
          amountMinor: result.paymentRequest.amountMinor,
          status: result.paymentRequest.status,
        },
      })
    }
    return jsonOk(result)
  } catch (error) {
    // The form explains these in words.
    if (isAppError(error) && ['over_due', 'serial_recorded', 'amount_mismatch', 'possible_duplicate'].includes(error.message)) {
      return jsonFailure('conflict', 409, { reason: error.message })
    }
    return mapRouteError(error)
  }
}
