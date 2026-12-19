import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { readMerchantInquiryDetail } from '@/server/merchant-inquiries-workbench'
import { parsePatchMerchantInquiryInput, patchMerchantInquiry } from '@/server/merchant-inquiry-patch-events'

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

export async function PATCH(request: Request, { params }: { params: Promise<{ inquiryId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { inquiryId } = await params
    if (!isValidUuid(inquiryId)) return jsonFailure('not_found')
    const parsed = parsePatchMerchantInquiryInput(auth.body)
    if (!parsed) return jsonFailure('invalid_input')
    const result = await patchMerchantInquiry(await getDb(), auth.session, inquiryId, parsed)
    return jsonOk(result)
  } catch (error) {
    return mapRouteError(error)
  }
}
