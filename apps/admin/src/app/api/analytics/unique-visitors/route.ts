// G1-02 / G1-05：访客日汇总接口 GET /api/analytics/unique-visitors（合并实时 analytics_event PAGE_VIEW 与历史 analytics_daily VISITORS/TOTAL，含今天）。
// 严格遵守 0800_g1_analytics.sql:229-230 隐私设计：
//   - 访客哈希按 UTC 日换盐去重，单日（0 或 1 个活跃 UTC 日）内 periodUniqueVisitors 精确等于该日去重访客数；
//   - 跨多日（daysReported > 1）时，跨天真去重人数诚实标记 periodUniqueAvailable: false, periodUniqueVisitors: null；
//   - value / uniqueVisitors / dailyUniqueVisitorSum 与首页经营概览（GET /api/merchant/home/summary 及卡片文案「最近七天的每日访客数相加」）一致返回真实非空计数。
import { ERROR_CODES } from '@platform/core'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }

function failure(code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'external_unavailable'): Response {
  return Response.json({ code }, { status: ERROR_CODES[code], headers })
}

function parseWindowDays(raw: string | null): 1 | 7 | 14 | 30 | 90 | null {
  if (raw === null || raw.trim() === '') return 7
  const cleaned = raw.trim().toLowerCase()
  if (cleaned === '1d' || cleaned === '1') return 1
  if (cleaned === '7d' || cleaned === '7') return 7
  if (cleaned === '14d' || cleaned === '14') return 14
  if (cleaned === '30d' || cleaned === '30') return 30
  if (cleaned === '90d' || cleaned === '90') return 90
  return null
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')

    const days = parseWindowDays(new URL(request.url).searchParams.get('window'))
    if (days === null) return failure('invalid_input')

    const db = await getDb()
    const { rows } = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query<{ today_utc: string; day: string | null; visitors: string | null }>(
        `WITH bounds AS (
           SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date AS today_utc,
                  ((CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - ($3::int - 1)) AS start_utc
         ),
         eligible AS (
           SELECT t.id AS tenant_id
             FROM tenant t
             JOIN membership m ON m.tenant_id = t.id AND m.user_id = $2::uuid AND m.status = 'ACTIVE'
            WHERE t.id = $1::uuid AND t.status = 'ACTIVE'
         ),
         daily_rows AS (
           SELECT d.day AS day, d.value::bigint AS visitors
             FROM eligible el
             CROSS JOIN bounds b
             JOIN analytics_daily d ON d.tenant_id = el.tenant_id
            WHERE d.metric = 'VISITORS'
              AND d.dimension = 'TOTAL'
              AND d.day >= b.start_utc
              AND d.day <= b.today_utc
         ),
         event_rows AS (
           SELECT (e.occurred_at AT TIME ZONE 'UTC')::date AS day,
                  count(DISTINCT e.visitor_hash)::bigint AS visitors
             FROM eligible el
             CROSS JOIN bounds b
             JOIN analytics_event e ON e.tenant_id = el.tenant_id
            WHERE e.event_type = 'PAGE_VIEW'
              AND e.visitor_hash IS NOT NULL
              AND e.occurred_at >= (b.start_utc::timestamp AT TIME ZONE 'UTC')
              AND e.occurred_at < ((b.today_utc + 1)::timestamp AT TIME ZONE 'UTC')
            GROUP BY (e.occurred_at AT TIME ZONE 'UTC')::date
         ),
         merged AS (
           SELECT COALESCE(dr.day, er.day) AS day,
                  GREATEST(COALESCE(dr.visitors, 0), COALESCE(er.visitors, 0)) AS visitors
             FROM daily_rows dr
             FULL OUTER JOIN event_rows er ON dr.day = er.day
         )
         SELECT to_char(b.today_utc, 'YYYY-MM-DD') AS today_utc,
                to_char(mg.day, 'YYYY-MM-DD') AS day,
                mg.visitors::text AS visitors
           FROM eligible el
           CROSS JOIN bounds b
           LEFT JOIN merged mg ON true
          ORDER BY mg.day DESC`,
        [session.tenantId, session.userId, days],
      ),
    )

    if (!rows.length) return failure('forbidden')
    const todayUtc = rows[0]?.today_utc ?? ''
    const dailyBreakdown = rows
      .filter((row): row is { today_utc: string; day: string; visitors: string } => row.day !== null && row.visitors !== null)
      .map((row) => ({ day: row.day, dailyUniqueVisitors: Number.parseInt(row.visitors, 10) || 0 }))

    const dailyUniqueVisitorSum = dailyBreakdown.reduce((acc, row) => acc + row.dailyUniqueVisitors, 0)
    const todayUniqueVisitors = dailyBreakdown.find((row) => row.day === todayUtc)?.dailyUniqueVisitors ?? 0
    const periodUniqueAvailable = dailyBreakdown.length <= 1
    const periodUniqueVisitors = periodUniqueAvailable ? dailyUniqueVisitorSum : null

    return Response.json(
      {
        windowDays: days,
        daysReported: dailyBreakdown.length,
        dedupScope: 'DAILY_ROTATING_SALT',
        periodUniqueAvailable,
        periodUniqueVisitors,
        todayUniqueVisitors,
        uniqueVisitors: dailyUniqueVisitorSum,
        value: dailyUniqueVisitorSum,
        dailyUniqueVisitorSum,
        dailyBreakdown,
      },
      { headers },
    )
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
