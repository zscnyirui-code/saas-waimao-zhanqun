import { isAppError } from '@platform/core'
import { REPLY_SEEN_HEADER } from '@/lib/reply-seen'
import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { generateMerchantInquiryBilingualDraft, generateReplyDraftSchema } from '@/server/inquiry-bilingual-draft'
import { saveMerchantInquiryReplyDraft, saveReplyDraftSchema } from '@/server/merchant-inquiries-workbench'

export const dynamic = 'force-dynamic'

export async function PUT(request: Request, { params }: { params: Promise<{ inquiryId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request, { maxBytes: 262_144 }) // 20,000 characters and a translation of 40,000
    if (auth instanceof Response) return auth
    const { inquiryId } = await params
    if (!isValidUuid(inquiryId)) return jsonFailure('not_found')
    if ((auth.body as { mode?: unknown } | null)?.mode === 'generate') {
      const parsedGen = generateReplyDraftSchema.safeParse(auth.body)
      if (!parsedGen.success) return jsonFailure('invalid_input')
      const generated = await generateMerchantInquiryBilingualDraft(await getDb(), auth.session, inquiryId, parsedGen.data)
      return jsonOk(generated)
    }
    const parsed = saveReplyDraftSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const result = await saveMerchantInquiryReplyDraft(await getDb(), auth.session, inquiryId, parsed.data, request.headers.get(REPLY_SEEN_HEADER) ?? undefined)
    return jsonOk(result)
  } catch (error) {
    if (isAppError(error) && (error.details as { reason?: string } | undefined)?.reason === 'draft_changed') {
      return jsonFailure('conflict', 409, { reason: 'draft_changed' })
    }
    return mapRouteError(error)
  }
}
