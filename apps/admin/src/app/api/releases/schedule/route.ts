import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { changeScheduledPublish, readScheduledPublishes, scheduledPublishBodySchema } from '@/server/scheduled-publish'

export const dynamic = 'force-dynamic'

export async function GET(_request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    return jsonOk(await readScheduledPublishes(await getDb(), session))
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const parsed = scheduledPublishBodySchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const outcome = await changeScheduledPublish(await getDb(), auth.session, parsed.data)
    return jsonOk(outcome, outcome.ok ? 200 : 409)
  } catch (error) {
    return mapRouteError(error)
  }
}
