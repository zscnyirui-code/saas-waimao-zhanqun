// /mobile/analytics 的真实数字：询盘与报价直接数表，浏览量读 analytics_daily（只含已结束的 UTC 日）。
// 独立访客不计（VISITORS 没有汇总，且按日换盐无法跨天去重）。与 /api/analytics/pageviews 一样只给所有者。
import { getDb } from './db'
import type { AdminSession } from './session'

export interface MobileAnalyticsWindow {
  readonly inquiries: number
  readonly firstReplyMinutes: number | null
  readonly quotesSent: number
  readonly quotesWon: number
  readonly pageviews: number | null
}

export type MobileAnalyticsMetrics = Readonly<Record<'day' | 'week' | 'month', MobileAnalyticsWindow>>

export async function loadMobileAnalytics(session: AdminSession): Promise<MobileAnalyticsMetrics | 'forbidden'> {
  const db = await getDb()
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const owner = await tx.query(`SELECT 1 FROM membership WHERE tenant_id = app_tenant_id() AND user_id = $1::uuid AND status = 'ACTIVE' AND role = 'OWNER'`, [
      session.userId,
    ])
    if (!owner.rows.length) return 'forbidden'
    const windowOf = async (days: number): Promise<MobileAnalyticsWindow> => {
      const { rows } = await tx.query<{ inquiries: number; reply: number | null; sent: number; won: number; views: string | null }>(
        `SELECT
           (SELECT count(*)::int FROM inquiry WHERE tenant_id = app_tenant_id() AND NOT is_test AND status <> 'SPAM'
               AND received_at >= now() - make_interval(days => $1)) AS inquiries,
           (SELECT (avg(extract(epoch FROM first_replied_at - received_at)) / 60)::float8 FROM inquiry
              WHERE tenant_id = app_tenant_id() AND NOT is_test AND status <> 'SPAM' AND first_replied_at IS NOT NULL
               AND received_at >= now() - make_interval(days => $1)) AS reply,
           (SELECT count(*)::int FROM quote WHERE tenant_id = app_tenant_id() AND status <> 'REVISED'
               AND sent_at >= now() - make_interval(days => $1)) AS sent,
           (SELECT count(*)::int FROM quote WHERE tenant_id = app_tenant_id() AND status = 'ACCEPTED'
               AND sent_at >= now() - make_interval(days => $1)) AS won,
           (SELECT sum(value)::text FROM analytics_daily WHERE tenant_id = app_tenant_id() AND metric = 'PAGEVIEWS' AND dimension = 'TOTAL'
               AND day >= (now() AT TIME ZONE 'UTC')::date - $1 AND day < (now() AT TIME ZONE 'UTC')::date) AS views`,
        [days],
      )
      const r = rows[0]
      return {
        inquiries: r?.inquiries ?? 0,
        firstReplyMinutes: r?.reply ?? null,
        quotesSent: r?.sent ?? 0,
        quotesWon: r?.won ?? 0,
        pageviews: r?.views == null ? null : Number(r.views),
      }
    }
    return { day: await windowOf(1), week: await windowOf(7), month: await windowOf(30) }
  })
}
