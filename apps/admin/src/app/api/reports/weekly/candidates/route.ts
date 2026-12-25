// G4-04: the people an OWNER can add as weekly report recipients, so the form never asks for a raw user ID.
import { ERROR_CODES } from '@platform/core'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }

function failure(code: 'unauthenticated' | 'forbidden' | 'external_unavailable') {
  return Response.json({ code }, { status: ERROR_CODES[code], headers })
}

export async function GET(): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const db = await getDb()
    const items = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const owner = await tx.query("SELECT 1 FROM membership WHERE tenant_id=$1 AND user_id=$2 AND status='ACTIVE' AND role='OWNER'", [
        session.tenantId,
        session.userId,
      ])
      if (!owner.rows.length) return null
      const { rows } = await tx.query<{ userId: string; name: string | null; email: string | null }>(
        `SELECT m.user_id AS "userId", u.display_name AS name, u.email
         FROM membership m JOIN user_account u ON u.id=m.user_id
         WHERE m.tenant_id=$1 AND m.status='ACTIVE' AND m.role<>'OWNER'
         ORDER BY u.email LIMIT 200`,
        [session.tenantId],
      )
      return rows
    })
    return items === null ? failure('forbidden') : Response.json({ items }, { headers })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
