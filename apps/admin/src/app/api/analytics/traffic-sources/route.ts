// G1-05: report only recorded pageview acquisition channels; never expose referrer URLs, UTM values or visitor identifiers.
import { ERROR_CODES } from '@platform/core'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }
function failure(code: 'unauthenticated' | 'invalid_input' | 'forbidden' | 'external_unavailable') {
  return Response.json({ code }, { status: ERROR_CODES[code], headers })
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    if (new URL(request.url).searchParams.size) return failure('invalid_input')
    const db = await getDb()
    const { rows } = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query<{ channel: string | null; views: string | null }>(
        `WITH eligible AS (
          SELECT t.id FROM tenant t
          WHERE t.id=$1::uuid AND t.status='ACTIVE' AND app_member_role(t.id,$2::uuid)='OWNER'
        ),
        daily_ch AS (
          SELECT d.day, d.dimension_value AS channel, d.value::bigint AS pv
            FROM analytics_daily d JOIN eligible t ON d.tenant_id=t.id
           WHERE d.metric='PAGEVIEWS'
             AND d.dimension='CHANNEL'
             AND d.dimension_value IN ('DIRECT','ORGANIC_SEARCH','PAID','SOCIAL','EMAIL','REFERRAL','OTHER')
             AND d.day >= app_utc_date(statement_timestamp())-30
             AND d.day < app_utc_date(statement_timestamp())
        ),
        event_ch AS (
          SELECT (e.occurred_at AT TIME ZONE 'UTC')::date AS day, e.channel::text AS channel, count(*)::bigint AS pv
            FROM analytics_event e JOIN eligible t ON e.tenant_id=t.id
           WHERE e.event_type='PAGE_VIEW'
             AND e.occurred_at >= ((app_utc_date(statement_timestamp())-30)::timestamp AT TIME ZONE 'UTC')
             AND e.occurred_at < (app_utc_date(statement_timestamp())::timestamp AT TIME ZONE 'UTC')
           GROUP BY 1, 2
        ),
        counts AS (
          SELECT COALESCE(dc.channel, ec.channel) AS channel,
                 SUM(GREATEST(COALESCE(dc.pv, 0), COALESCE(ec.pv, 0)))::bigint AS n
            FROM daily_ch dc
            FULL OUTER JOIN event_ch ec ON dc.day = ec.day AND dc.channel = ec.channel
           GROUP BY 1
        )
        SELECT c.channel, c.n::text AS views FROM eligible LEFT JOIN counts c ON true
        ORDER BY c.n DESC, c.channel COLLATE "C" ASC`,
        [session.tenantId, session.userId],
      ),
    )
    // A null channel here is the outer-join sentinel for an authorized tenant without pageviews.
    if (!rows.length) return failure('forbidden')
    return Response.json({ sources: rows.filter(({ channel }) => channel !== null) }, { headers })
  } catch (err) {
    if (err instanceof Error && err.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
