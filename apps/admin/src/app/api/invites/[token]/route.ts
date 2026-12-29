import { createHash } from 'node:crypto'
import { DEFAULT_FREE_LIMIT_MEMBERS } from '@platform/db-repositories'
import { isSafeInviteToken } from '@/app/invite/[token]/invite-accept-model'
import { hasConfiguredDatabaseUrl, jsonFailure, mapRouteError, NO_STORE_HEADERS } from '@/server/api-http'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

interface RawInviteInspectionPayload {
  readonly found?: boolean
  readonly status?: string
  readonly isExpired?: boolean
  readonly workspaceName?: string
  readonly role?: string
  readonly invitedEmail?: string
  readonly expiresAt?: string
  readonly seatLimit?: number
  readonly activeSeats?: number
  readonly currentEmail?: string | null
  readonly alreadyActiveMember?: boolean
  readonly acceptedByCurrentUser?: boolean
}

export async function GET(_request: Request, context: { readonly params: Promise<{ token: string }> }): Promise<Response> {
  try {
    const resolved = await context.params
    const rawToken = typeof resolved?.token === 'string' ? resolved.token.trim() : ''
    if (!isSafeInviteToken(rawToken)) {
      return Response.json({ code: 'invalid_token', state: 'invalid_token' }, { status: 400, headers: NO_STORE_HEADERS })
    }
    if (!hasConfiguredDatabaseUrl()) {
      return jsonFailure('external_unavailable', 503)
    }

    const session = await currentSession()
    const tokenHash = createHash('sha256').update(rawToken, 'utf8').digest()
    const db = await getDb()
    const inspected = await db.asAuth({ userId: session?.userId ?? null }, async (tx) => {
      const res = await tx.query<{ payload: RawInviteInspectionPayload }>('SELECT a2_inspect_member_invite_by_token($1::bytea) AS payload', [tokenHash])
      return res.rows[0]?.payload ?? null
    })

    if (!inspected?.found) {
      return Response.json({ code: 'invalid_token', state: 'invalid_token' }, { status: 400, headers: NO_STORE_HEADERS })
    }

    const shared = {
      workspaceName: inspected.workspaceName ?? '',
      role: inspected.role ?? null,
      invitedEmail: inspected.invitedEmail ?? '',
      currentEmail: inspected.currentEmail ?? null,
      expiresAt: inspected.expiresAt ?? null,
      authenticated: Boolean(session),
    }

    // Signing in from the invitation already joins them; tell them that happened instead of "already a member"
    if (inspected.alreadyActiveMember === true && inspected.acceptedByCurrentUser === true) {
      return Response.json({ ...shared, state: 'accepted' }, { status: 200, headers: NO_STORE_HEADERS })
    }

    if (inspected.alreadyActiveMember === true) {
      return Response.json({ ...shared, state: 'already_member', code: 'already_member' }, { status: 409, headers: NO_STORE_HEADERS })
    }

    if (inspected.status !== 'PENDING' || inspected.isExpired === true) {
      return Response.json({ ...shared, state: 'expired', code: 'invite_expired' }, { status: 410, headers: NO_STORE_HEADERS })
    }

    const activeSeats = typeof inspected.activeSeats === 'number' ? inspected.activeSeats : 0
    const seatLimit = typeof inspected.seatLimit === 'number' && inspected.seatLimit > 0 ? inspected.seatLimit : DEFAULT_FREE_LIMIT_MEMBERS
    if (activeSeats >= seatLimit) {
      return Response.json({ ...shared, state: 'seat_full', code: 'seat_full' }, { status: 412, headers: NO_STORE_HEADERS })
    }

    if (!session) {
      return Response.json({ ...shared, authenticated: false, state: 'valid' }, { status: 401, headers: NO_STORE_HEADERS })
    }

    if (shared.currentEmail && shared.invitedEmail && shared.currentEmail.toLowerCase() !== shared.invitedEmail.toLowerCase()) {
      return Response.json({ ...shared, state: 'email_mismatch', code: 'email_mismatch' }, { status: 403, headers: NO_STORE_HEADERS })
    }

    return Response.json({ ...shared, state: 'valid' }, { status: 200, headers: NO_STORE_HEADERS })
  } catch (error) {
    return mapRouteError(error)
  }
}
