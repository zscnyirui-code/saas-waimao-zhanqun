import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { readModelConsent, signModelConsent } from '@/server/model-consent-pg'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  const session = await requireApiSession()
  if (session instanceof Response) return session
  if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
  try {
    return jsonOk(await readModelConsent(await getDb(), session))
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const input = await requireJsonMutationSession(request)
    if (input instanceof Response) return input
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    const body = input.body as { version?: unknown; acknowledged?: unknown } | null
    if (typeof body?.version !== 'string' || body.acknowledged !== true) return jsonFailure('invalid_input')
    return jsonOk(await signModelConsent(await getDb(), input.session, body.version))
  } catch (error) {
    return mapRouteError(error)
  }
}
