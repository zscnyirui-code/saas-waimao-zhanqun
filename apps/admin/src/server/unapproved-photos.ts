// C6-03: active products whose photo the site leaves out because nobody approved it for public use.
import type { Db } from '@platform/db'
import type { AdminSession } from '@/server/session'

export interface UnapprovedPhoto {
  readonly product: string
  readonly assetId: string
}

export async function unapprovedProductPhotos(db: Db, session: AdminSession): Promise<readonly UnapprovedPhoto[]> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ product: string; asset_id: string }>(
      `SELECT p.name_zh AS product, a.id AS asset_id
         FROM product_asset pa
         JOIN product p ON p.tenant_id = pa.tenant_id AND p.id = pa.product_id
         JOIN asset a ON a.tenant_id = pa.tenant_id AND a.id = pa.asset_id
         LEFT JOIN source_file sf ON sf.tenant_id = a.tenant_id AND sf.id = a.source_file_id
        WHERE pa.tenant_id = app_tenant_id() AND p.status = 'ACTIVE' AND pa.variant_id IS NULL AND pa.role IN ('MAIN', 'GALLERY')
          AND pa.confirmed_at IS NOT NULL AND a.kind = 'IMAGE' AND a.origin = 'UPLOADED'
          AND (sf.data_level IS DISTINCT FROM 'PUBLIC' OR sf.data_level_confirmed_at IS NULL)
        ORDER BY p.name_zh, pa.sort_order, a.id
        LIMIT 20`,
    )
    return res.rows.map((row) => ({ product: row.product, assetId: row.asset_id }))
  })
}
