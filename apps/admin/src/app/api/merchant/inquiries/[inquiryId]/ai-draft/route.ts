import { z } from 'zod'
import { aiReplyRequestSchema, draftAiReply } from '@/server/ai-reply-draft'
import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { inquiryMutation } from '@/server/inquiry-action-http'
import { discardAiReply } from '@/server/inquiry-actions'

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

/** "Keep my text": the model's draft was not taken, so it asks for no tick */
export function DELETE(request: Request, { params }: { params: Promise<{ inquiryId: string }> }): Promise<Response> {
  return inquiryMutation(request, params, z.strictObject({}), (db, session, ids) => discardAiReply(db, session, ids.inquiryId ?? ''))
}
