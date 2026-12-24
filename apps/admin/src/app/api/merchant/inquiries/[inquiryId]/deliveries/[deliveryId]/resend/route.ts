import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { requeueMerchantInquiryDelivery, requeueMerchantInquiryDeliverySchema } from '@/server/merchant-inquiry-patch-events'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, { params }: { params: Promise<{ inquiryId: string; deliveryId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const url = new URL(request.url)
    if (url.search) return jsonFailure('invalid_input')
    const { inquiryId, deliveryId } = await params
    if (!isValidUuid(inquiryId) || !isValidUuid(deliveryId)) return jsonFailure('not_found')
    const parsed = requeueMerchantInquiryDeliverySchema.safeParse(auth.body ?? {})
    if (!parsed.success) return jsonFailure('invalid_input')
    const result = await requeueMerchantInquiryDelivery(await getDb(), auth.session, inquiryId, deliveryId, parsed.data)
    return jsonOk(result)
  } catch (error) {
    return mapRouteError(error)
  }
}
