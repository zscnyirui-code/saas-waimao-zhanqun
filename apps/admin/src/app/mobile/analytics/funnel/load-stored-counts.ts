// 漏斗各阶段从本工作区已落库的记录现算，口径与桌面数据概览一致：浏览量取 analytics_event 的 PAGE_VIEW（含今天）。仅所有者。
import { getDb } from '@/server/db'
import type { AdminSession } from '@/server/session'
import type { FunnelPageviewRow, FunnelPeriod } from './mobile-funnel-model'

export interface FunnelStoredCounts {
  /** 按 UTC 日统计的浏览量（含今天）；没有记录的日期不补零 */
  days: FunnelPageviewRow[]
  /** 明天的 UTC 日期，作为按日表格时间窗的开区间上界 */
  until: string
  windows: Record<FunnelPeriod, { visits: number; productViews: number; inquiries: number; quotes: number; deals: number }>
}

export async function loadFunnelStoredCounts(session: AdminSession): Promise<FunnelStoredCounts | null> {
  if (!process.env.DATABASE_URL?.trim()) return null
  const db = await getDb()
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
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
    const windowOf = async (length: number) => {
      const { rows } = await tx.query<FunnelStoredCounts['windows'][FunnelPeriod]>(
        `SELECT
           (SELECT count(*)::int FROM analytics_event WHERE tenant_id = app_tenant_id() AND event_type = 'PAGE_VIEW'
               AND occurred_at >= now() - make_interval(days => $1)) AS visits,
           (SELECT count(*)::int FROM analytics_event WHERE tenant_id = app_tenant_id() AND event_type = 'PRODUCT_VIEW'
               AND occurred_at >= now() - make_interval(days => $1)) AS "productViews",
           (SELECT count(*)::int FROM inquiry WHERE tenant_id = app_tenant_id() AND NOT is_test AND status <> 'SPAM'
               AND created_at >= now() - make_interval(days => $1)) AS inquiries,
           (SELECT count(*)::int FROM quote WHERE tenant_id = app_tenant_id() AND created_at >= now() - make_interval(days => $1)) AS quotes,
           (SELECT count(*)::int FROM deal WHERE tenant_id = app_tenant_id() AND created_at >= now() - make_interval(days => $1)) AS deals`,
        [length],
      )
      return rows[0] ?? { visits: 0, productViews: 0, inquiries: 0, quotes: 0, deals: 0 }
    }
    return { days, until, windows: { '7d': await windowOf(7), '30d': await windowOf(30), '90d': await windowOf(90) } }
  })
}
