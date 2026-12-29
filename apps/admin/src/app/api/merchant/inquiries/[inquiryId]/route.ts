import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { isPrefetch, markInquiryNoticeRead, PREVIEW_HEADER } from '@/server/inquiry-notice-read'
import { readMerchantInquiryDetail } from '@/server/merchant-inquiries-workbench'
import { parsePatchMerchantInquiryInput, patchMerchantInquiry } from '@/server/merchant-inquiry-patch-events'

export const dynamic = 'force-dynamic'

export async function GET(request: Request, { params }: { params: Promise<{ inquiryId: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const { inquiryId } = await params
    if (!isValidUuid(inquiryId)) return jsonFailure('not_found')
    const db = await getDb()
    const detail = await readMerchantInquiryDetail(db, session, inquiryId)
    // the preview header: a list showing the row it picked by itself, not the member opening the inquiry
    if (!isPrefetch(request.headers) && !request.headers.has(PREVIEW_HEADER)) await markInquiryNoticeRead(db, session, inquiryId)
    return jsonOk(detail)
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ inquiryId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request, { maxBytes: 262_144 }) // notes of up to 20,000 characters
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
