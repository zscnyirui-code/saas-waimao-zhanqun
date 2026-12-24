import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, NO_STORE_HEADERS, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { resendTeamInvitationInDb, verifySameOriginMutationRequest } from '@/server/team-members-pg'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, context: { readonly params: Promise<{ readonly inviteId: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (!verifySameOriginMutationRequest(request)) return jsonFailure('forbidden')
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)

    const { inviteId } = await context.params
    const db = await getDb()
    const outcome = await resendTeamInvitationInDb(db, session, inviteId)
    if (!outcome.ok) {
      return Response.json({ code: outcome.code, error: outcome.code }, { status: outcome.status, headers: NO_STORE_HEADERS })
    }

    return jsonOk({
      created: true,
      mailSent: false,
      inviteUrl: outcome.inviteUrl,
      invite: {
        id: outcome.invitation.id,
        email: outcome.invitation.email,
        role: outcome.dbRole,
        status: 'PENDING',
        createdAt: new Date().toISOString(),
        expiresAt: outcome.invitation.expiresAtIso,
      },
    })
  } catch (error) {
    return mapRouteError(error)
  }
}
