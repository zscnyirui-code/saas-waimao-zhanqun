import { jsonOk, mapRouteError, NO_STORE_HEADERS, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { refusedStepUp } from '@/server/step-up-if-enrolled'
import { removeTeamMemberInDb, revokeTeamInvitationInDb, updateTeamMemberRoleInDb } from '@/server/team-members-pg'

export const dynamic = 'force-dynamic'

type Context = { readonly params: Promise<{ readonly memberId: string }> }

const refused = (outcome: { readonly status: number; readonly code: string }) =>
  Response.json({ code: outcome.code, error: outcome.code }, { status: outcome.status, headers: NO_STORE_HEADERS })

export async function PATCH(request: Request, context: Context): Promise<Response> {
  try {
    const input = await requireJsonMutationSession(request, { maxBytes: 4096 })
    if (input instanceof Response) return input
    const { memberId } = await context.params
    const outcome = await updateTeamMemberRoleInDb(await getDb(), input.session, memberId, input.body as Record<string, unknown>)
    return outcome.ok ? jsonOk({ member: outcome.member }) : refused(outcome)
  } catch (error) {
    return mapRouteError(error)
  }
}

/** Removes a member, or withdraws a pending invitation listed beside them */
export async function DELETE(request: Request, context: Context): Promise<Response> {
  try {
    const input = await requireJsonMutationSession(request, { maxBytes: 4096 })
    if (input instanceof Response) return input
    const { memberId } = await context.params
    const db = await getDb()
    const refusal = await refusedStepUp(db, input.session, input.body)
    if (refusal) return refusal
    const removed = await removeTeamMemberInDb(db, input.session, memberId, null)
    if (removed.ok) return jsonOk({ removed: true, id: removed.removedId })
    if (removed.status !== 404) return refused(removed)
    const revoked = await revokeTeamInvitationInDb(db, input.session, memberId)
    return revoked.ok ? jsonOk({ removed: true, id: memberId }) : refused(revoked)
  } catch (error) {
    return mapRouteError(error)
  }
}
