import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { hasTwoFactor } from '@/server/members-audit-pg'
import { createMerchantPaymentRequestRefund } from '@/server/payment-request-detail-api'
import { refundRequestSchema, requireRefundPayoutRole } from '@/server/refund-payout-api'

export const dynamic = 'force-dynamic'

/** Records a refund of a provider payment. Nothing here sends it to the provider. */
export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const db = await getDb()
    await requireRefundPayoutRole(db, auth.session)
    const parsed = refundRequestSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    // A refund always needs the person's own authenticator: without one there is nothing to check the code against.
    if (!(await hasTwoFactor(db, auth.session))) return jsonFailure('forbidden')
    const { paymentId, refundMinor, currency, reasonCode, note, idempotencyKey } = parsed.data
    const result = await createMerchantPaymentRequestRefund(db, auth.session, paymentId, request.headers.get('x-step-up-code'), {
      amountMinor: refundMinor,
      currency,
      reason: reasonCode,
      note,
      idempotencyKey,
    })
    return jsonOk({ refund: result.refund, pspGatewayConnected: result.pspGatewayConnected }, 201)
  } catch (error) {
    return mapRouteError(error)
  }
}
