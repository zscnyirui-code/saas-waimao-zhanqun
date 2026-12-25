// GET/POST /api/analytics/social-posts: visits and inquiries per post, and new tracked links.
import { jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { createPostLink, parsePostLink, readPostConversion } from '@/server/social-post-conversion-pg'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const rootDomain = process.env.PLATFORM_SITE_ROOT_DOMAIN?.trim() || 'residential-agent.com'
    return jsonOk({ posts: await readPostConversion(await getDb(), session, rootDomain) })
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const mutation = await requireJsonMutationSession(request)
    if (mutation instanceof Response) return mutation
    return jsonOk({ id: await createPostLink(await getDb(), mutation.session, parsePostLink(mutation.body)) }, 201)
  } catch (error) {
    return mapRouteError(error)
  }
}
