// G4-04: remove one explicit recipient. The owner subscription is implicit and cannot be removed.
import { publicUrl } from '@platform/access-gate'
import { ERROR_CODES } from '@platform/core'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

const headers = { 'Cache-Control': 'private, no-store' }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
function failure(code: 'unauthenticated' | 'invalid_input' | 'forbidden' | 'external_unavailable') {
  return Response.json({ code }, { status: ERROR_CODES[code], headers })
}

export async function DELETE(request: Request, context: { params: Promise<{ userId: string }> }): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const url = publicUrl(request)
    if (request.headers.get('origin') !== url.origin) return failure('forbidden')
    const { userId } = await context.params
    // The server hands every DELETE a body stream, so only its content tells whether a body was sent.
    if (userId.length !== 36 || !uuid.test(userId) || url.searchParams.size || (await request.text())) return failure('invalid_input')

    const db = await getDb()
    const authorized = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
      // Hold the canonical membership and tenant state until deletion and its audit have both committed.
      const actor = await tx.query(
        `SELECT 1 FROM tenant t JOIN membership m ON m.tenant_id=t.id
        WHERE t.id=$1 AND t.status IN ('ONBOARDING','ACTIVE') AND m.user_id=$2 AND m.status='ACTIVE' AND m.role='OWNER'
        FOR SHARE OF t,m`,
        [session.tenantId, session.userId],
      )
      if (!actor.rows.length) return false
      // Nonmembers and absent registrations are indistinguishable; never modify the owner's implicit subscription.
      await tx.query(
        `WITH removed AS (
        DELETE FROM weekly_report_recipient r WHERE r.tenant_id=$1 AND r.user_id=$3
          AND NOT EXISTS (SELECT 1 FROM membership m WHERE m.tenant_id=r.tenant_id AND m.user_id=r.user_id AND m.role='OWNER')
          RETURNING r.id
      ) INSERT INTO audit_log(tenant_id,actor_type,actor_id,action,target_type,target_id)
        SELECT $1::uuid,'USER',$2::uuid,'weekly_report_recipient.remove','weekly_report_recipient',id FROM removed`,
        [session.tenantId, session.userId, userId],
      )
      return true
    })
    return authorized ? new Response(null, { status: 204, headers }) : failure('forbidden')
  } catch (err) {
    if (err instanceof Error && err.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
