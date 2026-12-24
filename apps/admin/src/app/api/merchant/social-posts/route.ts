// GET /api/merchant/social-posts?status=pending: how many posts wait for a person.
import { jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { countPendingSocialPosts } from '@/server/pending-social-posts'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (new URL(request.url).searchParams.get('status') !== 'pending') return jsonFailure('invalid_input')
    return jsonOk({ count: await countPendingSocialPosts(await getDb(), session) })
  } catch (error) {
    return mapRouteError(error)
  }
}
