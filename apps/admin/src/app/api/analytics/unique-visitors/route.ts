// G1-05：访客日汇总接口 GET /api/analytics/unique-visitors（直连 analytics_daily VISITORS/TOTAL）。
// 严格遵守 0800_g1_analytics.sql:229-230 隐私设计：VISITORS 每日换盐去重，跨天总和仅为「日去重人次累加（dailyUniqueVisitorSum）」，
// 绝不可冒充跨天周期独立访客（periodUniqueVisitors 诚实返回 null，value 返回 null，且每日明细命名为 dailyBreakdown 以防 fallback 卡片误取 items.length）。
import { ERROR_CODES } from '@platform/core'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }

function failure(code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'external_unavailable'): Response {
  return Response.json({ code }, { status: ERROR_CODES[code], headers })
}

function parseWindowDays(raw: string | null): 7 | 14 | 30 | null {
  if (raw === null || raw.trim() === '') return 7
  const cleaned = raw.trim().toLowerCase()
  if (cleaned === '7d' || cleaned === '7') return 7
  if (cleaned === '14d' || cleaned === '14') return 14
  if (cleaned === '30d' || cleaned === '30') return 30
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
      tx.query<{ day: string | null; visitors: string | null }>(
        `SELECT to_char(d.day, 'YYYY-MM-DD') AS day, d.value::text AS visitors
           FROM tenant t
           JOIN membership m ON m.tenant_id = t.id AND m.user_id = $2::uuid AND m.status = 'ACTIVE'
           LEFT JOIN analytics_daily d ON d.tenant_id = t.id
             AND d.metric = 'VISITORS'
             AND d.dimension = 'TOTAL'
             AND d.day >= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - $3::int
             AND d.day < (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date
          WHERE t.id = $1::uuid AND t.status = 'ACTIVE'
          ORDER BY d.day DESC`,
        [session.tenantId, session.userId, days],
      ),
    )

    if (!rows.length) return failure('forbidden')
    const dailyBreakdown = rows
      .filter((row): row is { day: string; visitors: string } => row.day !== null && row.visitors !== null)
      .map((row) => ({ day: row.day, dailyUniqueVisitors: Number.parseInt(row.visitors, 10) || 0 }))

    const dailyUniqueVisitorSum = dailyBreakdown.reduce((acc, row) => acc + row.dailyUniqueVisitors, 0)
    return Response.json(
      {
        windowDays: days,
        daysReported: dailyBreakdown.length,
        dedupScope: 'DAILY_ROTATING_SALT',
        periodUniqueAvailable: false,
        periodUniqueVisitors: null,
        value: null,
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
