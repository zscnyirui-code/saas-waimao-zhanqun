import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { generateMerchantInquiryBilingualDraft, generateReplyDraftSchema } from '@/server/inquiry-bilingual-draft'
import { saveMerchantInquiryReplyDraft, saveReplyDraftSchema } from '@/server/merchant-inquiries-workbench'

export const dynamic = 'force-dynamic'

export async function PUT(request: Request, { params }: { params: Promise<{ inquiryId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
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
    const result = await saveMerchantInquiryReplyDraft(await getDb(), auth.session, inquiryId, parsed.data)
    return jsonOk(result)
  } catch (error) {
    return mapRouteError(error)
  }
}
