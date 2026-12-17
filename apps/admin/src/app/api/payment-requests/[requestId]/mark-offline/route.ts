import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { markMerchantPaymentRequestOffline, markOfflinePaymentSchema } from '@/server/payment-request-detail-api'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, { params }: { params: Promise<{ requestId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { requestId } = await params
    if (!isValidUuid(requestId)) return jsonFailure('not_found')
    const parsed = markOfflinePaymentSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const result = await markMerchantPaymentRequestOffline(await getDb(), auth.session, requestId, parsed.data)
    return jsonOk(result)
  } catch (error) {
    return mapRouteError(error)
  }
}
