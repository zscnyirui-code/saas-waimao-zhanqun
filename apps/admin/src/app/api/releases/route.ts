import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { listSiteReleasesSnapshot, publishReleaseBodySchema, triggerExplicitSitePublish } from '@/server/site-releases'

export const dynamic = 'force-dynamic'

export async function GET(_request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const snapshot = await listSiteReleasesSnapshot(await getDb(), session)
    return jsonOk(snapshot)
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const parsed = publishReleaseBodySchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const outcome = await triggerExplicitSitePublish(await getDb(), auth.session, parsed.data.locale)
    if (!outcome.ok) {
      return jsonOk(outcome, 422)
    }
    return jsonOk(outcome)
  } catch (error) {
    return mapRouteError(error)
  }
}
