// GET /api/merchant/social-posts?status=pending: how many posts wait for a person.
// ?status=board: the stored posts per status, for /marketing.
import { jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { countPendingSocialPosts, loadSocialPostBoard } from '@/server/pending-social-posts'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const status = new URL(request.url).searchParams.get('status')
    if (status === 'board') return jsonOk(await loadSocialPostBoard(await getDb(), session))
    if (status !== 'pending') return jsonFailure('invalid_input')
    return jsonOk({ count: await countPendingSocialPosts(await getDb(), session) })
  } catch (error) {
    return mapRouteError(error)
  }
}
