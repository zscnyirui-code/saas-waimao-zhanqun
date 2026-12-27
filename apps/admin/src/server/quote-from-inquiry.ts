// "Create quote" on the inquiry page: a link into the existing quote form, filled from the stored inquiry.
import type { Db } from '@platform/db'
import { readMerchantInquiryDetail } from './merchant-inquiries-workbench'
import type { AdminSession } from './session'

/** null when the member may not create quotes; the inquiry read itself applies tenant and own-only visibility */
export async function readQuoteFromInquiryHref(db: Db, session: AdminSession, inquiryId: string): Promise<string | null> {
  const { inquiry } = await readMerchantInquiryDetail(db, session, inquiryId)
  const found = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'quote.create', 'write') AS allowed`)
    if (!perm.rows[0]?.allowed) return null
    const item = await tx.query<{ product_name: string; quantity: string | null }>(
      `SELECT product_name, quantity::text AS quantity FROM inquiry_item
        WHERE tenant_id = app_tenant_id() AND inquiry_id = $1::uuid ORDER BY position LIMIT 1`,
      [inquiry.id],
    )
    return { line: item.rows[0]?.product_name, quantity: item.rows[0]?.quantity }
  })
  // nobody to quote once the buyer's data was erased
  if (!found || inquiry.buyerErased) return null
  const params = new URLSearchParams({ fromInquiry: inquiry.id, new: '1' })
  if (inquiry.buyerName) params.set('buyer', inquiry.buyerName)
  if (inquiry.buyerCompany) params.set('company', inquiry.buyerCompany)
  if (found.line) params.set('line', found.line)
  const quantity = Number(found.quantity ?? inquiry.formQuantity?.quantity)
  if (quantity > 0) params.set('qty', String(quantity))
  return `/quotes?${params}`
}
