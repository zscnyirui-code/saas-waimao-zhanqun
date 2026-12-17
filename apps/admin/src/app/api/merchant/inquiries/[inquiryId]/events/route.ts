import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { listMerchantInquiryEvents } from '@/server/merchant-inquiry-patch-events'

export const dynamic = 'force-dynamic'

export async function GET(request: Request, { params }: { params: Promise<{ inquiryId: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const url = new URL(request.url)
    if (url.search) return jsonFailure('invalid_input')
    const { inquiryId } = await params
    if (!isValidUuid(inquiryId)) return jsonFailure('not_found')
    const events = await listMerchantInquiryEvents(await getDb(), session, inquiryId)
    return jsonOk(events)
  } catch (error) {
    return mapRouteError(error)
  }
}
