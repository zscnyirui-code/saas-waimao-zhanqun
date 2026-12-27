// 漏斗各阶段的数字：浏览、询盘、报价、商机与桌面数据概览同一份读取；同时按同一 UTC 时间窗与来源渠道加载日浏览、来源排行与热门产品，确保同屏零矛盾。仅所有者。
import { readOverviewFigures } from '@/server/analytics-measurements'
import { getDb } from '@/server/db'
import type { AdminSession } from '@/server/session'
import {
  type FunnelPageviewRow,
  type FunnelPeriod,
  type FunnelStoredCounts,
  type FunnelTopProductRow,
  type FunnelTrafficSourceRow,
  summarizeFunnelPageviews,
  TRAFFIC_CHANNELS,
  type TrafficChannel,
} from './mobile-funnel-model'

const CHANNEL_ALLOW = new Set<string>(TRAFFIC_CHANNELS)

export async function loadFunnelStoredCounts(session: AdminSession): Promise<FunnelStoredCounts | null> {
  if (!process.env.DATABASE_URL?.trim()) return null
  const db = await getDb()
  const own = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const owner = await tx.query<{ until: string }>(
      `SELECT to_char((app_utc_date(statement_timestamp()) + 1), 'YYYY-MM-DD') AS until
         FROM membership WHERE tenant_id = app_tenant_id() AND user_id = $1::uuid AND status = 'ACTIVE' AND role = 'OWNER'`,
      [session.userId],
    )
    const until = owner.rows[0]?.until
    if (!until) return null

    const { rows: days } = await tx.query<{ day: string; pageviews: string }>(
      `SELECT to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, count(*)::text AS pageviews
         FROM analytics_event
        WHERE tenant_id = app_tenant_id() AND event_type = 'PAGE_VIEW'
          AND occurred_at >= ((app_utc_date(statement_timestamp()) - 89)::timestamp AT TIME ZONE 'UTC')
        GROUP BY 1 ORDER BY 1 DESC`,
    )

    const { rows: channelDays } = await tx.query<{ channel: string; day: string; pageviews: string }>(
      `SELECT channel, to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, count(*)::text AS pageviews
         FROM analytics_event
        WHERE tenant_id = app_tenant_id() AND event_type = 'PAGE_VIEW'
          AND occurred_at >= ((app_utc_date(statement_timestamp()) - 89)::timestamp AT TIME ZONE 'UTC')
        GROUP BY 1, 2 ORDER BY 2 DESC`,
    )

    const { rows: channelSources } = await tx.query<{ window: number; channel: string; views: string }>(
      `SELECT w AS window, e.channel, count(*)::text AS views
         FROM unnest(ARRAY[7, 30, 90]) AS w
         JOIN analytics_event e
           ON e.tenant_id = app_tenant_id()
          AND e.event_type = 'PAGE_VIEW'
          AND e.occurred_at >= ((app_utc_date(statement_timestamp()) - (w - 1))::timestamp AT TIME ZONE 'UTC')
        GROUP BY w, e.channel
        ORDER BY w ASC, count(*) DESC, e.channel ASC`,
    )

    const { rows: products } = await tx.query<Record<FunnelPeriod, number>>(
      `SELECT count(*) FILTER (WHERE occurred_at >= ((app_utc_date(statement_timestamp()) - 6)::timestamp AT TIME ZONE 'UTC'))::int AS "7d",
              count(*) FILTER (WHERE occurred_at >= ((app_utc_date(statement_timestamp()) - 29)::timestamp AT TIME ZONE 'UTC'))::int AS "30d",
              count(*) FILTER (WHERE occurred_at >= ((app_utc_date(statement_timestamp()) - 89)::timestamp AT TIME ZONE 'UTC'))::int AS "90d"
         FROM analytics_event WHERE tenant_id = app_tenant_id() AND event_type = 'PRODUCT_VIEW'`,
    )

    const { rows: productChannelCounts } = await tx.query<{ window: number; channel: string; views: number }>(
      `SELECT w AS window, e.channel, count(*)::int AS views
         FROM unnest(ARRAY[7, 30, 90]) AS w
         JOIN analytics_event e
           ON e.tenant_id = app_tenant_id()
          AND e.event_type = 'PRODUCT_VIEW'
          AND e.occurred_at >= ((app_utc_date(statement_timestamp()) - (w - 1))::timestamp AT TIME ZONE 'UTC')
        GROUP BY w, e.channel`,
    )

    const { rows: topProductRows } = await tx.query<{ window: number; product_id: string; views: string }>(
      `SELECT w AS window, sub.product_id, sub.views
         FROM unnest(ARRAY[7, 30, 90]) AS w
         CROSS JOIN LATERAL (
           SELECT e.product_id::text AS product_id, count(*)::text AS views
             FROM analytics_event e
            WHERE e.tenant_id = app_tenant_id()
              AND e.event_type = 'PRODUCT_VIEW'
              AND e.product_id IS NOT NULL
              AND e.occurred_at >= ((app_utc_date(statement_timestamp()) - (w - 1))::timestamp AT TIME ZONE 'UTC')
            GROUP BY e.product_id
            ORDER BY count(*) DESC, e.product_id ASC
            LIMIT 10
         ) sub`,
    )

    const { rows: topProductChannelRows } = await tx.query<{ window: number; channel: string; product_id: string; views: string }>(
      `SELECT w AS window, ch AS channel, sub.product_id, sub.views
         FROM unnest(ARRAY[7, 30, 90]) AS w
         CROSS JOIN unnest(ARRAY['DIRECT', 'ORGANIC_SEARCH', 'PAID', 'SOCIAL', 'EMAIL', 'REFERRAL', 'OTHER']) AS ch
         CROSS JOIN LATERAL (
           SELECT e.product_id::text AS product_id, count(*)::text AS views
             FROM analytics_event e
            WHERE e.tenant_id = app_tenant_id()
              AND e.event_type = 'PRODUCT_VIEW'
              AND e.channel = ch
              AND e.product_id IS NOT NULL
              AND e.occurred_at >= ((app_utc_date(statement_timestamp()) - (w - 1))::timestamp AT TIME ZONE 'UTC')
            GROUP BY e.product_id
            ORDER BY count(*) DESC, e.product_id ASC
            LIMIT 10
         ) sub`,
    )

    const { rows: replies } = await tx.query<{ window: number; minutes: number | null; dropped: number | null }>(
      `SELECT w AS window,
              (SELECT CASE WHEN EXISTS (SELECT 1 FROM analytics_event x WHERE x.tenant_id = app_tenant_id() AND x.event_type = 'FORM_START')
                           THEN count(DISTINCT s.visitor_hash)::int END
                 FROM analytics_event s
                WHERE s.tenant_id = app_tenant_id()
                  AND s.event_type = 'FORM_START'
                  AND s.occurred_at >= now() - make_interval(days => w)
                  AND NOT EXISTS (
                    SELECT 1 FROM analytics_event f
                     WHERE f.tenant_id = s.tenant_id
                       AND f.event_type = 'FORM_SUBMIT'
                       AND f.occurred_at >= s.occurred_at - interval '1 day'
                       AND f.visitor_hash = s.visitor_hash
                  )) AS dropped,
              (SELECT round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM first_replied_at - received_at)) / 60)::numeric)::int
                 FROM inquiry
                WHERE tenant_id = app_tenant_id()
                  AND NOT is_test
                  AND status <> 'SPAM'
                  AND first_replied_at IS NOT NULL
                  AND received_at >= now() - make_interval(days => w)) AS minutes
         FROM unnest(ARRAY[7, 30, 90]) AS w`,
    )

    return {
      days,
      channelDays,
      channelSources,
      until,
      productViews: products[0] ?? { '7d': 0, '30d': 0, '90d': 0 },
      productChannelCounts,
      topProductRows,
      topProductChannelRows,
      replies,
    }
  })

  if (!own) return null
  const figures = await readOverviewFigures(session)

  const daysByChannel: Partial<Record<TrafficChannel, FunnelPageviewRow[]>> = {}
  for (const row of own.channelDays) {
    if (!CHANNEL_ALLOW.has(row.channel)) continue
    const ch = row.channel as TrafficChannel
    const bucket = daysByChannel[ch] ?? []
    bucket.push({ day: row.day, pageviews: row.pageviews })
    daysByChannel[ch] = bucket
  }

  const windowDaysNum = (period: FunnelPeriod): number => (period === '7d' ? 7 : period === '90d' ? 90 : 30)

  const windowOf = (period: FunnelPeriod) => {
    const wNum = windowDaysNum(period)
    const pvSummary = summarizeFunnelPageviews(own.days, period, own.until)
    const visits = Number(pvSummary.observedSum ?? 0)

    const trafficSources: FunnelTrafficSourceRow[] = own.channelSources
      .filter((r) => r.window === wNum && CHANNEL_ALLOW.has(r.channel))
      .map((r) => ({ channel: r.channel as TrafficChannel, views: r.views }))

    const topProducts: FunnelTopProductRow[] = own.topProductRows.filter((r) => r.window === wNum).map((r) => ({ productId: r.product_id, views: r.views }))

    const productViewsByChannel: Partial<Record<TrafficChannel, number>> = {}
    for (const r of own.productChannelCounts) {
      if (r.window === wNum && CHANNEL_ALLOW.has(r.channel)) {
        productViewsByChannel[r.channel as TrafficChannel] = r.views
      }
    }

    const topProductsByChannel: Partial<Record<TrafficChannel, FunnelTopProductRow[]>> = {}
    for (const r of own.topProductChannelRows) {
      if (r.window === wNum && CHANNEL_ALLOW.has(r.channel)) {
        const ch = r.channel as TrafficChannel
        const list = topProductsByChannel[ch] ?? []
        list.push({ productId: r.product_id, views: r.views })
        topProductsByChannel[ch] = list
      }
    }

    return {
      ...figures[period],
      visits,
      inquiries: figures[period].inquiries ?? 0,
      quotes: figures[period].quotes ?? 0,
      deals: figures[period].deals ?? 0,
      productViews: own.productViews[period],
      formDropOffs: own.replies.find((r) => `${r.window}d` === period)?.dropped ?? undefined,
      firstResponseMinutes: own.replies.find((r) => `${r.window}d` === period)?.minutes ?? null,
      trafficSources,
      topProducts,
      productViewsByChannel,
      topProductsByChannel,
    }
  }

  return {
    days: own.days,
    daysByChannel,
    until: own.until,
    windows: { '7d': windowOf('7d'), '30d': windowOf('30d'), '90d': windowOf('90d') },
  }
}
