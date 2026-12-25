import { getDb } from '@/server/db'
import type { AdminSession } from '@/server/session'

/** A missing key means "not read": no permission, or the database could not be reached. Zero is a real count. */
export type ContentCounts = Partial<Record<'products' | 'brand' | 'assets' | 'editor', number>>

export async function loadContentCounts(session: AdminSession): Promise<ContentCounts> {
  try {
    const db = await getDb()
    return await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const { rows } = await tx.query<Record<'products' | 'brand' | 'assets' | 'editor', number | null>>(
        `SELECT
           CASE WHEN app_member_can($1::uuid, 'product.manage', 'read')
             THEN (SELECT count(*)::int FROM product WHERE tenant_id = $1::uuid AND status = 'DRAFT') END AS products,
           CASE WHEN app_member_can($1::uuid, 'fact.manage', 'read')
             THEN (SELECT count(*)::int FROM fact WHERE tenant_id = $1::uuid AND status = 'DRAFT') END AS brand,
           CASE WHEN app_member_can($1::uuid, 'product.manage', 'read')
             THEN (SELECT count(*)::int FROM asset WHERE tenant_id = $1::uuid AND kind = 'IMAGE' AND alt_text = '{}'::jsonb) END AS assets,
           CASE WHEN app_member_can($1::uuid, 'page.edit', 'read')
             THEN (SELECT count(*)::int FROM page WHERE tenant_id = $1::uuid) END AS editor`,
        [session.tenantId],
      )
      return Object.fromEntries(Object.entries(rows[0] ?? {}).filter(([, value]) => value !== null)) as ContentCounts
    })
  } catch {
    return {}
  }
}
