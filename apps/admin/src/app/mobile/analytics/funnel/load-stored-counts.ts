// 漏斗各阶段的数字：浏览、询盘、报价、商机与桌面数据概览同一份读取；这里另补按日浏览量与产品查看数。仅所有者。
import { readOverviewFigures } from '@/server/analytics-measurements'
import { getDb } from '@/server/db'
import type { AdminSession } from '@/server/session'
import type { FunnelPeriod, FunnelStoredCounts } from './mobile-funnel-model'

export async function loadFunnelStoredCounts(session: AdminSession): Promise<FunnelStoredCounts | null> {
  if (!process.env.DATABASE_URL?.trim()) return null
  const db = await getDb()
  const own = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const owner = await tx.query<{ until: string }>(
      `SELECT to_char((now() AT TIME ZONE 'UTC')::date + 1, 'YYYY-MM-DD') AS until
         FROM membership WHERE tenant_id = app_tenant_id() AND user_id = $1::uuid AND status = 'ACTIVE' AND role = 'OWNER'`,
      [session.userId],
    )
    const until = owner.rows[0]?.until
    if (!until) return null
    const { rows: days } = await tx.query<{ day: string; pageviews: string }>(
      `SELECT to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, count(*)::text AS pageviews FROM analytics_event
        WHERE tenant_id = app_tenant_id() AND event_type = 'PAGE_VIEW'
          AND occurred_at >= ((app_utc_date(statement_timestamp()) - 89)::timestamp AT TIME ZONE 'UTC')
        GROUP BY 1 ORDER BY 1 DESC`,
    )
    const { rows: products } = await tx.query<Record<FunnelPeriod, number>>(
      `SELECT count(*) FILTER (WHERE occurred_at >= now() - interval '7 days')::int AS "7d",
              count(*) FILTER (WHERE occurred_at >= now() - interval '30 days')::int AS "30d",
              count(*) FILTER (WHERE occurred_at >= now() - interval '90 days')::int AS "90d"
         FROM analytics_event WHERE tenant_id = app_tenant_id() AND event_type = 'PRODUCT_VIEW'`,
    )
    const { rows: replies } = await tx.query<{ window: number; minutes: number | null; dropped: number | null }>(
      `SELECT w AS window, (SELECT CASE WHEN EXISTS (SELECT 1 FROM analytics_event x WHERE x.tenant_id = app_tenant_id() AND x.event_type = 'FORM_START')
                             THEN count(DISTINCT s.visitor_hash)::int END FROM analytics_event s
                             WHERE s.tenant_id = app_tenant_id() AND s.event_type = 'FORM_START' AND s.occurred_at >= now() - make_interval(days => w)
                               AND NOT EXISTS (SELECT 1 FROM analytics_event f WHERE f.tenant_id = s.tenant_id AND f.event_type = 'FORM_SUBMIT'
                                                  AND f.occurred_at >= s.occurred_at - interval '1 day' AND f.visitor_hash = s.visitor_hash)) AS dropped, (SELECT round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM first_replied_at - received_at)) / 60)::numeric)::int
                             FROM inquiry WHERE tenant_id = app_tenant_id() AND NOT is_test AND status <> 'SPAM' AND first_replied_at IS NOT NULL
                              AND received_at >= now() - make_interval(days => w)) AS minutes
         FROM unnest(ARRAY[7, 30, 90]) AS w`,
    )
    return { days, until, productViews: products[0] ?? { '7d': 0, '30d': 0, '90d': 0 }, replies }
  })
  if (!own) return null
  const figures = await readOverviewFigures(session)
  // only the owner gets here, and the owner may view every figure: none of these is null
  const windowOf = (period: FunnelPeriod) => ({
    ...figures[period],
    inquiries: figures[period].inquiries ?? 0,
    quotes: figures[period].quotes ?? 0,
    deals: figures[period].deals ?? 0,
    productViews: own.productViews[period],
    formDropOffs: own.replies.find((r) => `${r.window}d` === period)?.dropped ?? undefined,
    firstResponseMinutes: own.replies.find((r) => `${r.window}d` === period)?.minutes ?? null,
  })
  return { days: own.days, until: own.until, windows: { '7d': windowOf('7d'), '30d': windowOf('30d'), '90d': windowOf('90d') } }
}
