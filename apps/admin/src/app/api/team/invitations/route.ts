import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, NO_STORE_HEADERS, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { deliverTeamInvitation } from '@/server/team-invite-mail'
import { createTeamInvitationInDb, readOptionalJsonObject, verifySameOriginMutationRequest } from '@/server/team-members-pg'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (!verifySameOriginMutationRequest(request)) return jsonFailure('forbidden')
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)

    const body = await readOptionalJsonObject(request)
    if (body instanceof Response) return body
    if (!body) return jsonFailure('invalid_input')

    const db = await getDb()
    const outcome = await createTeamInvitationInDb(db, session, body)
    if (!outcome.ok) {
      return Response.json({ code: outcome.code, error: outcome.code }, { status: outcome.status, headers: NO_STORE_HEADERS })
    }

    const { inviteUrl, dbRole, invitation, emailConfigured } = outcome
    return jsonOk(
      inviteUrl ? await deliverTeamInvitation(request, db, session, 'MEMBER_INVITE', { inviteUrl, dbRole, invitation }) : { emailConfigured, invitation },
      outcome.status,
    )
  } catch (error) {
    return mapRouteError(error)
  }
}
