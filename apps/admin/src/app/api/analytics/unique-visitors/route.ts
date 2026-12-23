// G1-05：独立访客汇总接口 GET /api/analytics/unique-visitors（直连 analytics_daily VISITORS/TOTAL，缺失日期不伪造 0）。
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
      tx.query<{ day: string | null; visitors: string | null }>(
        `SELECT to_char(d.day, 'YYYY-MM-DD') AS day, d.value::text AS visitors
           FROM tenant t
           JOIN membership m ON m.tenant_id = t.id AND m.user_id = $2::uuid AND m.status = 'ACTIVE'
           LEFT JOIN analytics_daily d ON d.tenant_id = t.id AND d.metric = 'VISITORS' AND d.dimension = 'TOTAL'
             AND d.day >= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - $3::int
             AND d.day < (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date
          WHERE t.id = $1::uuid AND t.status = 'ACTIVE'
          ORDER BY d.day DESC
          LIMIT $3::int`,
        [session.tenantId, session.userId, days],
      ),
    )

    if (!rows.length) return failure('forbidden')
    const items = rows
      .filter((row): row is { day: string; visitors: string } => row.day !== null && row.visitors !== null)
      .map((row) => ({ day: row.day, visitors: Number.parseInt(row.visitors, 10) || 0 }))

    const total = items.reduce((acc, row) => acc + row.visitors, 0)
    return Response.json({ total, value: total, windowDays: days, daysReported: items.length, items }, { headers })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
