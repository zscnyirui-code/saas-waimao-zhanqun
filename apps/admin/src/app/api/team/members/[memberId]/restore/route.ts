import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, NO_STORE_HEADERS, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { hasTwoFactor } from '@/server/members-audit-pg'
import { refusedStepUp } from '@/server/step-up-if-enrolled'
import { deliverRestoreMail } from '@/server/team-invite-mail'
import { readOptionalJsonObject, restoreTeamMemberInDb, verifySameOriginMutationRequest } from '@/server/team-members-pg'

export const dynamic = 'force-dynamic'

/** Gives a removed member access again. Asks for the two-factor code as removal does. */
export async function POST(request: Request, context: { readonly params: Promise<{ readonly memberId: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (!verifySameOriginMutationRequest(request)) return jsonFailure('forbidden')
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)

    const body = await readOptionalJsonObject(request)
    if (body instanceof Response) return body

    const { memberId } = await context.params
    const db = await getDb()
    if (await hasTwoFactor(db, session)) {
      const refusal = await refusedStepUp(db, session, body)
      if (refusal) return refusal
    }

    const outcome = await restoreTeamMemberInDb(db, session, memberId, body)
    if (!outcome.ok) {
      return Response.json({ code: outcome.code, error: outcome.code }, { status: outcome.status, headers: NO_STORE_HEADERS })
    }
    // only a restore that changed something gets here, so each one sends at most one mail
    return jsonOk({ restored: true, id: outcome.restoredId, mail: await deliverRestoreMail(request, db, session, outcome.restoredId) })
  } catch (error) {
    return mapRouteError(error)
  }
}
