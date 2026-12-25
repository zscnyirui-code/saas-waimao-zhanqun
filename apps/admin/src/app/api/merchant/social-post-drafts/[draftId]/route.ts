// PUT /api/merchant/social-post-drafts/:id: edit a draft, or withdraw it with { "status": "WITHDRAWN" }.
import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { changeDraft, parseDraft } from '@/server/social-post-drafts-pg'

export const dynamic = 'force-dynamic'

export async function PUT(request: Request, context: { params: Promise<{ draftId: string }> }): Promise<Response> {
  try {
    const mutation = await requireJsonMutationSession(request)
    if (mutation instanceof Response) return mutation
    const { draftId } = await context.params
    if (!isValidUuid(draftId)) return jsonFailure('not_found')
    const change = (mutation.body as { status?: unknown }).status === 'WITHDRAWN' ? 'withdraw' : parseDraft(mutation.body)
    await changeDraft(await getDb(), mutation.session, draftId, change)
    return jsonOk({})
  } catch (error) {
    return mapRouteError(error)
  }
}
