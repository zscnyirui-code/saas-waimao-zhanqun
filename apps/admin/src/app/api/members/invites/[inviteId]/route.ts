import { hasConfiguredDatabaseUrl, jsonFailure, mapRouteError, NO_STORE_HEADERS, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { revokeTeamInvitationInDb, verifySameOriginMutationRequest } from '@/server/team-members-pg'

export const dynamic = 'force-dynamic'

export async function DELETE(request: Request, context: { readonly params: Promise<{ readonly inviteId: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (!verifySameOriginMutationRequest(request)) return jsonFailure('forbidden')
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)

    const { inviteId } = await context.params
    const db = await getDb()
    const outcome = await revokeTeamInvitationInDb(db, session, inviteId)
    if (!outcome.ok) {
      return Response.json({ code: outcome.code, error: outcome.code }, { status: outcome.status, headers: NO_STORE_HEADERS })
    }

    return new Response(null, { status: 204, headers: NO_STORE_HEADERS })
  } catch (error) {
    return mapRouteError(error)
  }
}
