import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { verifySameOriginMutationRequest } from '@/server/team-members-pg'
import { startTwoFactorSetup } from '@/server/two-factor-pg'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (!verifySameOriginMutationRequest(request)) return jsonFailure('forbidden')
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    return jsonOk(await startTwoFactorSetup(await getDb(), session))
  } catch (error) {
    return mapRouteError(error)
  }
}
