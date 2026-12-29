import { NextResponse } from 'next/server'
import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, NO_STORE_HEADERS, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { sendInviteMail } from '@/server/invite-mail'
import { configuredAdminOrigin } from '@/server/public-admin-origin'
import { currentSession } from '@/server/session'
import { inviteMailContent } from '@/server/team-invite-mail'
import {
  createTeamInvitationInDb,
  loadMembersDirectoryApiPayloadFromDb,
  readOptionalJsonObject,
  verifySameOriginMutationRequest,
} from '@/server/team-members-pg'
import { isVerificationMailConfigured } from '@/server/verification-mail'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return NextResponse.json({ code: 'unauthenticated' }, { status: 401, headers: NO_STORE_HEADERS })
    if (!hasConfiguredDatabaseUrl()) return NextResponse.json({ code: 'unconnected' }, { status: 503, headers: NO_STORE_HEADERS })

    const db = await getDb()
    const payload = await loadMembersDirectoryApiPayloadFromDb(db, session)
    if (!payload) {
      return NextResponse.json({ code: 'forbidden' }, { status: 403, headers: NO_STORE_HEADERS })
    }

    return NextResponse.json({ invites: payload.invites }, { headers: NO_STORE_HEADERS })
  } catch (error) {
    return mapRouteError(error)
  }
}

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
      const httpStatus = outcome.code === 'SEAT_LIMIT_REACHED' ? 412 : outcome.status
      return Response.json({ code: outcome.code, error: outcome.code }, { status: httpStatus, headers: NO_STORE_HEADERS })
    }

    let mailSent = false
    const origin = configuredAdminOrigin()
    if (origin && isVerificationMailConfigured()) {
      const absoluteInviteUrl = `${origin}${outcome.inviteUrl}`
      mailSent = await sendInviteMail(db, session, {
        kind: 'MEMBER_INVITE',
        invitationId: outcome.invitation.id,
        email: outcome.invitation.email,
        ...(await inviteMailContent(db, session, { dbRole: outcome.dbRole, url: absoluteInviteUrl, again: false })),
      })
    }

    return jsonOk(
      {
        created: outcome.status === 201,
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
      outcome.status,
    )
  } catch (error) {
    return mapRouteError(error)
  }
}
