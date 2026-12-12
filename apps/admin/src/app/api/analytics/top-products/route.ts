// G1-05: ranks observed, stored product views. No catalog join, collection, or estimate of missing traffic.
import { ERROR_CODES } from '@platform/core'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }
function failure(code: 'invalid_input' | 'unauthenticated' | 'forbidden' | 'external_unavailable') {
  return Response.json({ code }, { status: ERROR_CODES[code], headers })
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    if (new URL(request.url).searchParams.size) return failure('invalid_input')
    const db = await getDb()
    const { rows } = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query<{ productId: string | null; views: string | null }>(
        `WITH eligible AS (
          SELECT t.id FROM tenant t
           WHERE t.id = $1::uuid AND t.status = 'ACTIVE'
             AND app_member_role(t.id, $2::uuid) = 'OWNER'
        ), ranked AS (
          SELECT e.product_id, count(*) AS n
            FROM analytics_event e JOIN eligible t ON e.tenant_id = t.id
           WHERE e.event_type = 'PRODUCT_VIEW'
             AND e.occurred_at >= ((app_utc_date(statement_timestamp()) - 30)::timestamp AT TIME ZONE 'UTC')
             AND e.occurred_at < (app_utc_date(statement_timestamp())::timestamp AT TIME ZONE 'UTC')
           GROUP BY e.product_id
           ORDER BY n DESC, e.product_id ASC LIMIT 10
        )
        SELECT r.product_id AS "productId", r.n::text AS views
          FROM eligible LEFT JOIN ranked r ON true
         ORDER BY r.n DESC, r.product_id ASC`,
        [session.tenantId, session.userId],
      ),
    )
    // No eligible owner means no row; an eligible tenant with no observations gets a single null row.
    if (!rows.length) return failure('forbidden')
    return Response.json({ products: rows.filter((row) => row.productId !== null) }, { headers })
  } catch (err) {
    if (err instanceof Error && err.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
