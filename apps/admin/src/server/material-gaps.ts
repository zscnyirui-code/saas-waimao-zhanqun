// C2-06: material the site leaves out until the merchant supplies it, asked for on the home page.
import type { Db } from '@platform/db'
import { classifyHighRiskCategory } from '@/lib/fact-evidence-rule'
import type { AdminSession } from './session'

const GAPS = ['productPhotos', 'factoryPhotos', 'certificates'] as const
export type MaterialGap = (typeof GAPS)[number]

/** Empty when the read fails: a failed count claims no gap. */
export async function loadMaterialGaps(db: Db, session: AdminSession): Promise<readonly MaterialGap[]> {
  try {
    return await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const { rows } = await tx.query<Record<MaterialGap, boolean>>(
        `SELECT
           EXISTS (SELECT 1 FROM product p WHERE p.tenant_id = $1 AND p.status = 'ACTIVE'
                     AND NOT EXISTS (SELECT 1 FROM product_asset pa WHERE pa.tenant_id = p.tenant_id AND pa.product_id = p.id)) AS "productPhotos",
           NOT EXISTS (SELECT 1 FROM asset a JOIN source_file sf ON sf.tenant_id = a.tenant_id AND sf.id = a.source_file_id
                        WHERE a.tenant_id = $1 AND a.origin = 'UPLOADED' AND sf.category = 'FACTORY_PHOTO') AS "factoryPhotos",
           NOT EXISTS (SELECT 1 FROM certificate c WHERE c.tenant_id = $1) AS "certificates"`,
        [session.tenantId],
      )
      // a confirmed certificate claim with its evidence file answers the ask too
      const claims = await tx.query<{ attribute_key: string; risk_level: string }>(
        `SELECT f.attribute_key, f.risk_level FROM fact f
          WHERE f.tenant_id = $1 AND f.status = 'CONFIRMED' AND (f.valid_until IS NULL OR f.valid_until > current_date)
            AND EXISTS (SELECT 1 FROM fact_evidence e
                          LEFT JOIN source_file sf ON sf.tenant_id = e.tenant_id AND sf.id = e.source_file_id
                         WHERE e.tenant_id = f.tenant_id AND e.fact_id = f.id AND e.check_status <> 'FAILED'
                           AND (e.certificate_id IS NOT NULL OR sf.scan_status <> 'REJECTED'))`,
        [session.tenantId],
      )
      const certified = claims.rows.some((c) => classifyHighRiskCategory({ attributeKey: c.attribute_key, riskLevel: c.risk_level }) === 'certification')
      return GAPS.filter((gap) => rows[0]?.[gap] === true && !(gap === 'certificates' && certified))
    })
  } catch (error) {
    console.error('[home] material gaps failed:', error instanceof Error ? error.message : error)
    return []
  }
}
