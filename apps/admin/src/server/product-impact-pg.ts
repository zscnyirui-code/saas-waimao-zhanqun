// What still refers to each product: shown before a member archives or deletes it.
import type { Db } from '@platform/db'
import type { AdminSession } from '@/server/session'

export interface ProductImpact {
  readonly linkedQuoteCount: number
  readonly activeInquiryCount: number
}

export async function listProductImpact(db: Db, session: AdminSession): Promise<ReadonlyMap<string, ProductImpact>> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ id: string; quotes: number; inquiries: number }>(
      `SELECT p.id,
              (SELECT count(DISTINCT l.quote_id)::int FROM quote_line l WHERE l.tenant_id = p.tenant_id AND l.product_id = p.id) AS quotes,
              (SELECT count(*)::int FROM inquiry i
                WHERE i.tenant_id = p.tenant_id AND NOT i.is_test AND i.status NOT IN ('WON', 'LOST', 'SPAM')
                  AND (p.id = ANY(i.product_ids) OR EXISTS (SELECT 1 FROM inquiry_item t
                        WHERE t.tenant_id = i.tenant_id AND t.inquiry_id = i.id AND t.product_id = p.id))) AS inquiries
         FROM product p
        WHERE p.tenant_id = app_tenant_id()`,
    )
    return new Map(res.rows.map((row) => [row.id, { linkedQuoteCount: row.quotes, activeInquiryCount: row.inquiries }]))
  })
}
