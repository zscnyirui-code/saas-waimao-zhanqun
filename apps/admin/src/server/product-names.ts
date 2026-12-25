// 热门产品表里显示产品名称，而不是产品编号。只取本工作区有浏览记录的产品。
import { getDb } from './db'
import type { AdminSession } from './session'

export async function readViewedProductNames(session: AdminSession): Promise<Record<string, string>> {
  if (!process.env.DATABASE_URL?.trim()) return {}
  const db = await getDb()
  const { rows } = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query<{ id: string; name: string }>(
      `SELECT p.id, p.name_zh AS name FROM product p
        WHERE p.tenant_id = app_tenant_id()
          AND EXISTS (SELECT 1 FROM analytics_event e WHERE e.tenant_id = p.tenant_id AND e.event_type = 'PRODUCT_VIEW' AND e.product_id = p.id)`,
    ),
  )
  return Object.fromEntries(rows.map((r) => [r.id, r.name]))
}
