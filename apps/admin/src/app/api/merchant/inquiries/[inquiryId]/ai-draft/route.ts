import { aiReplyRequestSchema, draftAiReply } from '@/server/ai-reply-draft'
import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, { params }: { params: Promise<{ inquiryId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { inquiryId } = await params
    if (!isValidUuid(inquiryId)) return jsonFailure('not_found')
    const parsed = aiReplyRequestSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    // a refusal is an answer: the page words the reason and keeps what was typed
    return jsonOk(await draftAiReply(await getDb(), auth.session, inquiryId, parsed.data))
  } catch (error) {
    return mapRouteError(error)
  }
}
