import { verifyMerchantTotpFactorInDb } from '@platform/db-repositories/merchant-auth-pg'
import { jsonFailure, jsonOk, mapRouteError, NO_STORE_HEADERS, requireJsonMutationSession } from '@/server/api-http'
import { totpEnv } from '@/server/auth'
import { getDb } from '@/server/db'
import { hasTwoFactor } from '@/server/members-audit-pg'
import { removeTeamMemberInDb, revokeTeamInvitationInDb, updateTeamMemberRoleInDb } from '@/server/team-members-pg'
import { stepUpFailure } from '@/server/two-factor-http'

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
    const { tenantId, userId } = input.session
    if (await hasTwoFactor(db, input.session)) {
      const code = String((input.body as { stepUpCode?: unknown } | null)?.stepUpCode ?? '').trim()
      if (!/^\d{6}$/.test(code)) return jsonFailure('invalid_input')
      const check = await verifyMerchantTotpFactorInDb(db, { userId, tenantId, code, env: totpEnv() })
      if (!check.verified) return stepUpFailure(check.reason === 'locked' ? 'locked' : 'invalid_code')
    }
    const removed = await removeTeamMemberInDb(db, input.session, memberId, null)
    if (removed.ok) return jsonOk({ removed: true, id: removed.removedId })
    if (removed.status !== 404) return refused(removed)
    const revoked = await revokeTeamInvitationInDb(db, input.session, memberId)
    return revoked.ok ? jsonOk({ removed: true, id: memberId }) : refused(revoked)
  } catch (error) {
    return mapRouteError(error)
  }
}
