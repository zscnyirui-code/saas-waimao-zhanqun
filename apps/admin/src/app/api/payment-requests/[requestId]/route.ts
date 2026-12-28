import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { patchMerchantPaymentRequest, patchPaymentRequestSchema, readMerchantPaymentRequestDetail } from '@/server/payment-request-detail-api'
import { mailNewPaymentRequest } from '@/server/payment-request-mail'

export const dynamic = 'force-dynamic'

export async function GET(_request: Request, { params }: { params: Promise<{ requestId: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const { requestId } = await params
    if (!isValidUuid(requestId)) return jsonFailure('not_found')
    const detail = await readMerchantPaymentRequestDetail(await getDb(), session, requestId)
    return jsonOk(detail)
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ requestId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { requestId } = await params
    if (!isValidUuid(requestId)) return jsonFailure('not_found')
    const parsed = patchPaymentRequestSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const stepUpCode = request.headers.get('x-step-up-code')
    const db = await getDb()
    const result = await patchMerchantPaymentRequest(db, auth.session, requestId, stepUpCode, parsed.data)
    // the replacement is a new request: the buyer is told its new due date
    return jsonOk({ ...result, buyerMail: await mailNewPaymentRequest(db, auth.session, result.paymentRequest.id) })
  } catch (error) {
    return mapRouteError(error)
  }
}
