// Stored totals for the content cards, read as the signed-in member.
import { getDb } from '@/server/db'
import type { AdminSession } from '@/server/session'
import type { ContentCounts } from './content-workbench'

export async function loadContentCounts(session: AdminSession): Promise<ContentCounts> {
  const db = await getDb()
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<Record<keyof ContentCounts, number | null>>(
      `SELECT
         CASE WHEN app_member_can(app_tenant_id(), 'product.manage', 'read')
              THEN (SELECT count(*)::int FROM product WHERE tenant_id = app_tenant_id()) END AS products,
         CASE WHEN app_member_can(app_tenant_id(), 'fact.manage', 'read')
              THEN (SELECT count(*)::int FROM fact
                     WHERE tenant_id = app_tenant_id() AND subject_type = 'COMPANY' AND status = 'CONFIRMED'
                       AND (valid_until IS NULL OR valid_until > (now() AT TIME ZONE 'UTC')::date)) END AS brand,
         (SELECT count(*)::int FROM asset WHERE tenant_id = app_tenant_id()) AS assets,
         CASE WHEN app_member_can(app_tenant_id(), 'page.edit', 'read')
              THEN (SELECT count(*)::int FROM page WHERE tenant_id = app_tenant_id()) END AS editor`,
    )
    const row = res.rows[0]
    if (!row) throw new Error('content counts query returned no row')
    return row
  })
}
