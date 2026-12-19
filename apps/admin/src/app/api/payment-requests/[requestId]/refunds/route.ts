import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { createMerchantPaymentRequestRefund, createRefundSchema, listMerchantPaymentRequestRefunds } from '@/server/payment-request-detail-api'

export const dynamic = 'force-dynamic'

export async function GET(_request: Request, { params }: { params: Promise<{ requestId: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const { requestId } = await params
    if (!isValidUuid(requestId)) return jsonFailure('not_found')
    const result = await listMerchantPaymentRequestRefunds(await getDb(), session, requestId)
    return jsonOk(result)
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ requestId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { requestId } = await params
    if (!isValidUuid(requestId)) return jsonFailure('not_found')
    const parsed = createRefundSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const stepUpCode = request.headers.get('x-step-up-code')
    const result = await createMerchantPaymentRequestRefund(await getDb(), auth.session, requestId, stepUpCode, parsed.data)
    return jsonOk(result, 201)
  } catch (error) {
    return mapRouteError(error)
  }
}
