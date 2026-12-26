// GET/POST /api/merchant/social-post-drafts: the workspace's post drafts.
import { jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { createDraft, listDrafts, parseDraft } from '@/server/social-post-drafts-pg'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    return jsonOk(await listDrafts(await getDb(), session))
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const mutation = await requireJsonMutationSession(request)
    if (mutation instanceof Response) return mutation
    return jsonOk({ id: await createDraft(await getDb(), mutation.session, parseDraft(mutation.body)) }, 201)
  } catch (error) {
    return mapRouteError(error)
  }
}
