// What a buyer will not find on the public site: the publish check names it and says where it is entered.

import type { Db } from '@platform/db'
import type { AdminSession } from './session.ts'

export type PublicSiteGap = 'contact' | 'address' | 'companyFacts'

export async function readPublicSiteGaps(db: Db, session: AdminSession): Promise<readonly PublicSiteGap[]> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const row = (
      await tx.query<{ contact: boolean; address: boolean; facts: boolean }>(
        `SELECT coalesce(c.contacts #>> '{email,public}' = 'true', false) OR coalesce(c.contacts #>> '{phone,public}' = 'true', false) AS contact,
                coalesce(c.contacts #>> '{address,public}' = 'true', false) AS address,
                EXISTS (SELECT 1 FROM fact f WHERE f.tenant_id = t.id AND f.subject_type IN ('COMPANY', 'FACTORY') AND f.status = 'CONFIRMED'
                          AND (f.valid_until IS NULL OR f.valid_until >= current_date)
                          AND f.attribute_key !~* '^(x_)?contact_') AS facts
           FROM tenant t LEFT JOIN company_profile c ON c.tenant_id = t.id
          WHERE t.id = $1::uuid`,
        [session.tenantId],
      )
    ).rows[0]
    if (!row) return []
    return [...(row.contact ? [] : ['contact' as const]), ...(row.address ? [] : ['address' as const]), ...(row.facts ? [] : ['companyFacts' as const])]
  })
}
