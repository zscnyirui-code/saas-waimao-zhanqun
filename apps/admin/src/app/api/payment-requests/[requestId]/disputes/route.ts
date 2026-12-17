import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { listMerchantPaymentRequestDisputes, updateDisputeSchema, updateMerchantPaymentRequestDispute } from '@/server/payment-request-detail-api'

export const dynamic = 'force-dynamic'

export async function GET(_request: Request, { params }: { params: Promise<{ requestId: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const { requestId } = await params
    if (!isValidUuid(requestId)) return jsonFailure('not_found')
    const result = await listMerchantPaymentRequestDisputes(await getDb(), session, requestId)
    return jsonOk(result)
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
    const parsed = updateDisputeSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const result = await updateMerchantPaymentRequestDispute(await getDb(), auth.session, requestId, parsed.data)
    return jsonOk(result)
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request, ctx: { params: Promise<{ requestId: string }> }): Promise<Response> {
  return PATCH(request, ctx)
}
