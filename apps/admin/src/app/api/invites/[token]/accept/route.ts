import { createHash } from 'node:crypto'
import { publicUrl } from '@platform/access-gate'
import { cookies } from 'next/headers'
import { isSafeInviteToken } from '@/app/invite/[token]/invite-accept-model'
import { hasConfiguredDatabaseUrl, isValidUuid, jsonFailure, mapRouteError, NO_STORE_HEADERS } from '@/server/api-http'
import { SESSION_COOKIE } from '@/server/auth'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'
import { verifySameOriginMutationRequest } from '@/server/team-members-pg'

export const dynamic = 'force-dynamic'

interface RawAcceptInvitePayload {
  readonly ok?: boolean
  readonly state?: string
  readonly code?: string
  readonly inviteId?: string
  readonly tenantId?: string
  readonly membershipId?: string
  readonly workspaceName?: string
  readonly role?: string
  readonly invitedEmail?: string
  readonly currentEmail?: string | null
  readonly expiresAt?: string | null
}

function httpStatusForInviteFailure(state: string | undefined): number {
  switch (state) {
    case 'expired':
      return 410
    case 'email_mismatch':
      return 403
    case 'already_member':
      return 409
    case 'seat_full':
      return 412
    default:
      return 400
  }
}

export async function POST(request: Request, context: { readonly params: Promise<{ token: string }> }): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) {
      return Response.json({ code: 'unauthenticated' }, { status: 401, headers: NO_STORE_HEADERS })
    }

    const url = publicUrl(request)
    const origin = request.headers.get('origin')?.trim()
    if (!origin || (origin !== url.origin && !verifySameOriginMutationRequest(request))) {
      return jsonFailure('forbidden')
    }

    const resolved = await context.params
    const rawToken = typeof resolved?.token === 'string' ? resolved.token.trim() : ''
    if (!isSafeInviteToken(rawToken)) {
      return Response.json({ code: 'invalid_token', state: 'invalid_token' }, { status: 400, headers: NO_STORE_HEADERS })
    }
    if (!hasConfiguredDatabaseUrl()) {
      return jsonFailure('external_unavailable', 503)
    }

    const inviteTokenHash = createHash('sha256').update(rawToken, 'utf8').digest()
    const store = await cookies()
    const rawSessionToken = store.get(SESSION_COOKIE)?.value ?? ''
    const sessionTokenHash = rawSessionToken ? createHash('sha256').update(rawSessionToken, 'utf8').digest() : null

    const db = await getDb()
    const outcome = await db.asAuth({ userId: session.userId }, async (tx) => {
      const res = await tx.query<{ payload: RawAcceptInvitePayload }>('SELECT a2_accept_member_invite_by_token($1::bytea) AS payload', [inviteTokenHash])
      const payload = res.rows[0]?.payload ?? null
      if (payload?.ok && payload.tenantId && isValidUuid(payload.tenantId) && sessionTokenHash) {
        await tx.query('SELECT a2_open_workspace($1::bytea, $2::uuid)', [sessionTokenHash, payload.tenantId])
      }
      return payload
    })

    if (!outcome) {
      return Response.json({ code: 'invalid_token', state: 'invalid_token' }, { status: 400, headers: NO_STORE_HEADERS })
    }

    if (outcome.ok && outcome.tenantId && isValidUuid(outcome.tenantId) && outcome.inviteId && isValidUuid(outcome.inviteId)) {
      await db.asTenant({ tenantId: outcome.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
        await tx.query(
          `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
           VALUES ($1::uuid, 'USER', $2::uuid, 'member.invite_accepted', 'member_invite', $3::uuid, $4::jsonb)`,
          [outcome.tenantId, session.userId, outcome.inviteId, JSON.stringify({ membershipId: outcome.membershipId ?? null, role: outcome.role ?? null })],
        )
      })
    }

    if (!outcome.ok) {
      return Response.json(
        {
          state: outcome.state ?? 'invalid_token',
          code: outcome.code ?? 'invalid_token',
          workspaceName: outcome.workspaceName ?? '',
          role: outcome.role ?? null,
          invitedEmail: outcome.invitedEmail ?? '',
          currentEmail: outcome.currentEmail ?? null,
          expiresAt: outcome.expiresAt ?? null,
        },
        { status: httpStatusForInviteFailure(outcome.state), headers: NO_STORE_HEADERS },
      )
    }

    return Response.json(
      {
        status: 'memberok',
        state: 'memberok',
        workspaceName: outcome.workspaceName ?? '',
        role: outcome.role ?? null,
        invitedEmail: outcome.invitedEmail ?? '',
        expiresAt: outcome.expiresAt ?? null,
      },
      { status: 200, headers: NO_STORE_HEADERS },
    )
  } catch (error) {
    return mapRouteError(error)
  }
}
