// /mobile/analytics 的真实数字：询盘、报价与浏览量都直接数表（浏览量取 analytics_event 的 PAGE_VIEW，含今天）。
// 访客哈希按日换盐，只能按天去重：周和月是每日访客数相加。与 /api/analytics/pageviews 一样只给所有者。
import type { MobileAnalyticsMetrics, MobileAnalyticsWindow } from '../components/mobile/mobile-analytics-types'
import { getDb } from './db'
import type { AdminSession } from './session'

export async function loadMobileAnalytics(session: AdminSession): Promise<MobileAnalyticsMetrics | 'forbidden'> {
  const db = await getDb()
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const owner = await tx.query(`SELECT 1 FROM membership WHERE tenant_id = app_tenant_id() AND user_id = $1::uuid AND status = 'ACTIVE' AND role = 'OWNER'`, [
      session.userId,
    ])
    if (!owner.rows.length) return 'forbidden'
    const windowOf = async (days: number): Promise<MobileAnalyticsWindow> => {
      const { rows } = await tx.query<{ inquiries: number; reply: number | null; sent: number; won: number; views: number; visitors: number }>(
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
           (SELECT count(*)::int FROM analytics_event WHERE tenant_id = app_tenant_id() AND event_type = 'PAGE_VIEW'
               AND occurred_at >= now() - make_interval(days => $1)) AS views,
           (SELECT count(DISTINCT visitor_hash)::int FROM analytics_event WHERE tenant_id = app_tenant_id() AND event_type = 'PAGE_VIEW'
               AND occurred_at >= now() - make_interval(days => $1)) AS visitors`,
        [days],
      )
      const r = rows[0]
      return {
        inquiries: r?.inquiries ?? 0,
        firstReplyMinutes: r?.reply ?? null,
        quotesSent: r?.sent ?? 0,
        quotesWon: r?.won ?? 0,
        pageviews: r?.views ?? 0,
        visitors: r?.visitors ?? 0,
      }
    }
    return { day: await windowOf(1), week: await windowOf(7), month: await windowOf(30) }
  })
}

export interface MobileSlices {
  readonly channel: readonly { readonly key: string; readonly views: number }[]
  readonly product: readonly { readonly name: string; readonly views: number }[]
  readonly country: readonly { readonly code: string; readonly views: number }[]
}

// 最近 30 天按来源渠道、国家的浏览量，与浏览最多的三个产品。与上面的数字一样只给所有者。
export async function loadMobileSlices(session: AdminSession): Promise<MobileSlices | null> {
  const db = await getDb()
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const owner = await tx.query(`SELECT 1 FROM membership WHERE tenant_id = app_tenant_id() AND user_id = $1::uuid AND status = 'ACTIVE' AND role = 'OWNER'`, [
      session.userId,
    ])
    if (!owner.rows.length) return null
    const channel = await tx.query<{ key: string; views: number }>(
      `SELECT channel AS key, count(*)::int AS views FROM analytics_event
        WHERE tenant_id = app_tenant_id() AND event_type = 'PAGE_VIEW' AND occurred_at >= now() - interval '30 days'
        GROUP BY 1 ORDER BY 2 DESC, 1`,
    )
    const product = await tx.query<{ name: string; views: number }>(
      `SELECT p.name_zh AS name, count(*)::int AS views FROM analytics_event e
         JOIN product p ON p.tenant_id = e.tenant_id AND p.id = e.product_id
        WHERE e.tenant_id = app_tenant_id() AND e.event_type = 'PRODUCT_VIEW' AND e.occurred_at >= now() - interval '30 days'
        GROUP BY p.id, p.name_zh ORDER BY 2 DESC, 1 LIMIT 3`,
    )
    const country = await tx.query<{ code: string; views: number }>(
      `SELECT country AS code, count(*)::int AS views FROM analytics_event
        WHERE tenant_id = app_tenant_id() AND event_type = 'PAGE_VIEW' AND country IS NOT NULL AND occurred_at >= now() - interval '30 days'
        GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 5`,
    )
    return { channel: channel.rows, product: product.rows, country: country.rows }
  })
}
