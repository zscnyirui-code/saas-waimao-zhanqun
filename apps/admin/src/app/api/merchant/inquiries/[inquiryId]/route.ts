import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { readMerchantInquiryDetail } from '@/server/merchant-inquiries-workbench'

export const dynamic = 'force-dynamic'

export async function GET(_request: Request, { params }: { params: Promise<{ inquiryId: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const { inquiryId } = await params
    if (!isValidUuid(inquiryId)) return jsonFailure('not_found')
    const detail = await readMerchantInquiryDetail(await getDb(), session, inquiryId)
    return jsonOk(detail)
  } catch (error) {
    return mapRouteError(error)
  }
}
