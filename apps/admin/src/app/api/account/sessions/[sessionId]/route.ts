import { signOutAccountSessionInDb } from '@/server/account-sessions-pg'
import { hasConfiguredDatabaseUrl, isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { verifySameOriginMutationRequest } from '@/server/team-members-pg'

export const dynamic = 'force-dynamic'

export async function DELETE(request: Request, context: { readonly params: Promise<{ readonly sessionId: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (!verifySameOriginMutationRequest(request)) return jsonFailure('forbidden')
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    const { sessionId } = await context.params
    if (!isValidUuid(sessionId) || !(await signOutAccountSessionInDb(await getDb(), session, sessionId))) return jsonFailure('not_found')
    return jsonOk({ revoked: true })
  } catch (error) {
    return mapRouteError(error)
  }
}
