// G1-05：询盘转化率汇总接口 GET /api/analytics/conversion-summary（直连 analytics_daily VISITORS 与 INQUIRIES，零访客返回 null 严禁伪造转化率）。
import { ERROR_CODES } from '@platform/core'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }

function failure(code: 'unauthenticated' | 'forbidden' | 'external_unavailable'): Response {
  return Response.json({ code }, { status: ERROR_CODES[code], headers })
}

function parseWindowDays(raw: string | null): number {
  const cleaned = (raw ?? '7d').trim().toLowerCase()
  if (cleaned === '30d' || cleaned === '30') return 30
  if (cleaned === '14d' || cleaned === '14') return 14
  return 7
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')

    const days = parseWindowDays(new URL(request.url).searchParams.get('window'))
    const db = await getDb()
    const { rows } = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query<{ metric: string | null; total: string | null }>(
        `SELECT d.metric, COALESCE(SUM(d.value), 0)::text AS total
           FROM tenant t
           JOIN membership m ON m.tenant_id = t.id AND m.user_id = $2::uuid AND m.status = 'ACTIVE'
           LEFT JOIN analytics_daily d ON d.tenant_id = t.id
             AND d.metric IN ('VISITORS', 'INQUIRIES', 'VALID_INQUIRIES')
             AND d.dimension = 'TOTAL'
             AND d.day >= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - $3::int
             AND d.day < (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date
          WHERE t.id = $1::uuid AND t.status = 'ACTIVE'
          GROUP BY d.metric`,
        [session.tenantId, session.userId, days],
      ),
    )

    if (!rows.length) return failure('forbidden')

    let visitors = 0
    let inquiries = 0
    let validInquiries = 0
    for (const row of rows) {
      const val = row.total ? Number.parseInt(row.total, 10) || 0 : 0
      if (row.metric === 'VISITORS') visitors = val
      else if (row.metric === 'INQUIRIES') inquiries = val
      else if (row.metric === 'VALID_INQUIRIES') validInquiries = val
    }

    const conversionRateBps = visitors > 0 ? Math.round((inquiries * 10000) / visitors) : null
    const rate = conversionRateBps !== null ? conversionRateBps / 100 : null

    return Response.json(
      {
        windowDays: days,
        visitors,
        inquiries,
        validInquiries,
        conversionRateBps,
        rate,
        value: rate,
      },
      { headers },
    )
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
