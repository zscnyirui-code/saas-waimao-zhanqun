import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, NO_STORE_HEADERS, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { sendInviteMail } from '@/server/invite-mail'
import { configuredAdminOrigin } from '@/server/public-admin-origin'
import { inviteMailContent } from '@/server/team-invite-mail'
import { resendTeamInvitationInDb, verifySameOriginMutationRequest } from '@/server/team-members-pg'
import { isVerificationMailConfigured } from '@/server/verification-mail'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, context: { readonly params: Promise<{ inviteId: string }> }): Promise<Response> {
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

    let mailSent = false
    const origin = configuredAdminOrigin()
    if (origin && isVerificationMailConfigured()) {
      const absoluteInviteUrl = `${origin}${outcome.inviteUrl}`
      mailSent = await sendInviteMail(db, session, {
        kind: 'MEMBER_INVITE_RESEND',
        invitationId: outcome.invitation.id,
        email: outcome.invitation.email,
        ...(await inviteMailContent(db, session, { dbRole: outcome.dbRole, url: absoluteInviteUrl, again: true })),
      })
    }

    return jsonOk(
      {
        created: true,
        mailSent,
        inviteUrl: outcome.inviteUrl,
        invite: {
          id: outcome.invitation.id,
          email: outcome.invitation.email,
          role: outcome.dbRole,
          status: 'PENDING',
          createdAt: new Date().toISOString(),
          expiresAt: outcome.invitation.expiresAtIso,
        },
      },
      200,
    )
  } catch (error) {
    return mapRouteError(error)
  }
}
