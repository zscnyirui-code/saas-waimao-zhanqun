import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { saveMerchantInquiryReplyDraft, saveReplyDraftSchema } from '@/server/merchant-inquiries-workbench'
import { replyRefusalResponse } from '@/server/reply-version'

export const dynamic = 'force-dynamic'

export async function PUT(request: Request, { params }: { params: Promise<{ inquiryId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { inquiryId } = await params
    if (!isValidUuid(inquiryId)) return jsonFailure('not_found')
    const parsed = saveReplyDraftSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const result = await saveMerchantInquiryReplyDraft(await getDb(), auth.session, inquiryId, parsed.data)
    return jsonOk(result)
  } catch (error) {
    return replyRefusalResponse(error) ?? mapRouteError(error)
  }
}
