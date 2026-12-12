// G1-05/06: read stored daily totals only. Missing days are unknown, not zero. No event or provider reads.
import { ERROR_CODES } from '@platform/core'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }

function failure(code: 'unauthenticated' | 'forbidden' | 'external_unavailable'): Response {
  return Response.json({ code }, { status: ERROR_CODES[code], headers })
}

export async function GET(): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const db = await getDb()
    const { rows } = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query<{ day: string | null; pageviews: string | null }>(
        `SELECT to_char(d.day, 'YYYY-MM-DD') AS day, d.value::text AS pageviews
           FROM tenant t
           JOIN membership m ON m.tenant_id = t.id AND m.user_id = $2::uuid AND m.status = 'ACTIVE' AND m.role = 'OWNER'
           LEFT JOIN analytics_daily d ON d.tenant_id = t.id AND d.metric = 'PAGEVIEWS' AND d.dimension = 'TOTAL'
             AND d.day >= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - 30
             AND d.day < (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date
          WHERE t.id = $1::uuid AND t.status = 'ACTIVE'
          ORDER BY d.day DESC LIMIT 30`,
        [session.tenantId, session.userId],
      ),
    )
    // Preserve the distinction between no eligible owner and an owner with no stored history.
    if (!rows.length) return failure('forbidden')
    return Response.json({ items: rows.filter((row) => row.day !== null) }, { headers })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
