// G1-05/06 + owner-approved 2026-12-28 (B2): historical pageviews come from stored
// analytics_daily totals for the preceding 30 closed UTC dates; today's row is
// realtime from analytics_event PAGE_VIEW rows, consistent with unique-visitors.
// Today is partial and flagged as such. If a daily summary for today already
// exists, GREATEST(stored, realtime) is shown so the day is never double-counted
// when the summary lands; once the day closes it is read from analytics_daily only.
// Missing days are unknown, not zero.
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
      tx.query<{ day: string | null; pageviews: string | null; partial: boolean | null }>(
        `WITH bounds AS (
           SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date AS today_utc
         ),
         eligible AS (
           SELECT t.id AS tenant_id
             FROM tenant t
             JOIN membership m ON m.tenant_id = t.id AND m.user_id = $2::uuid AND m.status = 'ACTIVE' AND m.role = 'OWNER'
            WHERE t.id = $1::uuid AND t.status = 'ACTIVE'
         ),
         history AS (
           SELECT d.day AS day, d.value AS pageviews, false AS partial
             FROM eligible el
             CROSS JOIN bounds b
             JOIN analytics_daily d ON d.tenant_id = el.tenant_id
              AND d.metric = 'PAGEVIEWS' AND d.dimension = 'TOTAL'
              AND d.day >= b.today_utc - 30
              AND d.day < b.today_utc
         ),
         today AS (
           SELECT b.today_utc AS day,
                  GREATEST(
                    COALESCE((SELECT d.value FROM analytics_daily d
                               WHERE d.tenant_id = el.tenant_id AND d.metric = 'PAGEVIEWS'
                                 AND d.dimension = 'TOTAL' AND d.day = b.today_utc), 0),
                    (SELECT count(*) FROM analytics_event e
                      WHERE e.tenant_id = el.tenant_id AND e.event_type = 'PAGE_VIEW'
                        AND e.occurred_at >= (b.today_utc::timestamp AT TIME ZONE 'UTC')
                        AND e.occurred_at < ((b.today_utc + 1)::timestamp AT TIME ZONE 'UTC'))
                  ) AS pageviews,
                  true AS partial,
                  EXISTS (SELECT 1 FROM analytics_daily d
                           WHERE d.tenant_id = el.tenant_id AND d.metric = 'PAGEVIEWS'
                             AND d.dimension = 'TOTAL' AND d.day = b.today_utc) AS stored_today
             FROM eligible el
             CROSS JOIN bounds b
         ),
         merged AS (
           SELECT day, pageviews, partial FROM history
           UNION ALL
           SELECT day, pageviews, partial FROM today WHERE pageviews > 0 OR stored_today
         )
         SELECT to_char(mg.day, 'YYYY-MM-DD') AS day, mg.pageviews::text AS pageviews, mg.partial AS partial
           FROM eligible el
           LEFT JOIN merged mg ON true
          ORDER BY mg.day DESC LIMIT 31`,
        [session.tenantId, session.userId],
      ),
    )
    // Preserve the distinction between no eligible owner and an owner with no stored history.
    if (!rows.length) return failure('forbidden')
    return Response.json(
      {
        items: rows
          .filter((row) => row.day !== null)
          .map((row) => (row.partial ? { day: row.day, pageviews: row.pageviews, partial: true } : { day: row.day, pageviews: row.pageviews })),
      },
      { headers },
    )
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
