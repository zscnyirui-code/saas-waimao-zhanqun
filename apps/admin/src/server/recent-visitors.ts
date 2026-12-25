// 首页经营概览的访客数：最近 7 天记录到的访客。哈希按日换盐，所以是每日访客数相加。
import type { Db } from '@platform/db'
import type { AdminSession } from './session'

export async function countRecentVisitors(db: Db, session: AdminSession): Promise<number> {
  const { rows } = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query<{ n: number }>(
      `SELECT count(DISTINCT visitor_hash)::int AS n FROM analytics_event
        WHERE tenant_id = app_tenant_id() AND event_type = 'PAGE_VIEW' AND occurred_at >= now() - interval '7 days'`,
    ),
  )
  return rows[0]?.n ?? 0
}
