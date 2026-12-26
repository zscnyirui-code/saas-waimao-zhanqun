import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { withdrawModelConsent } from '@/server/model-consent-pg'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  try {
    const input = await requireJsonMutationSession(request)
    if (input instanceof Response) return input
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    const version = (input.body as { version?: unknown } | null)?.version
    if (typeof version !== 'string') return jsonFailure('invalid_input')
    return jsonOk(await withdrawModelConsent(await getDb(), input.session, version))
  } catch (error) {
    return mapRouteError(error)
  }
}
