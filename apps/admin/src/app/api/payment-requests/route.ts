import { isAppError } from '@platform/core'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import {
  createMerchantPaymentRequest,
  createPaymentRequestSchema,
  listMerchantQuotesAndPayments,
  PAYMENT_PLAN_CHANGED,
} from '@/server/merchant-quotes-payments'

export const dynamic = 'force-dynamic'

export async function GET(_request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const snapshot = await listMerchantQuotesAndPayments(await getDb(), session)
    return jsonOk({ paymentRequests: snapshot.paymentRequests, channels: snapshot.channels })
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const parsed = createPaymentRequestSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const paymentRequest = await createMerchantPaymentRequest(await getDb(), auth.session, parsed.data)
    return jsonOk({ paymentRequest }, 201)
  } catch (error) {
    if (isAppError(error) && (error.details as { reason?: string } | undefined)?.reason === PAYMENT_PLAN_CHANGED) {
      return jsonFailure('conflict', 409, { reason: PAYMENT_PLAN_CHANGED })
    }
    return mapRouteError(error)
  }
}
