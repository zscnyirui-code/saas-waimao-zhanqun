// /quotes 列表：报价单摘要补上客户与列表状态，并提供复制、删除草稿、撤回买家链接。
import { AppError } from '@platform/core'
import type { Db, Queryable } from '@platform/db'
import type { MerchantQuotesSnapshotView } from '@/components/desktop/sales-quotes'
import { listMerchantQuotesAndPayments } from '@/server/merchant-quotes-payments'
import type { AdminSession } from '@/server/session'
import { withdrawQuoteApproval } from './quote-approval'
import { refuseArchivedProducts } from './quote-archived-products'

export async function listMerchantQuotesAndPaymentsWithCustomers(
  db: Db,
  session: AdminSession,
  ...paging: [search?: string, page?: number]
): Promise<MerchantQuotesSnapshotView> {
  const snapshot = await listMerchantQuotesAndPayments(db, session, ...paging)
  const extra = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ id: string; customer: string | null; display_status: string }>(
      `SELECT q.id,
              coalesce(
                nullif(concat_ws(' · ', coalesce(co.name, i.buyer_company), coalesce(c.name, i.buyer_name)), ''),
                c.email, i.buyer_email
              ) AS customer,
              CASE
                WHEN q.status = 'REVISED' THEN 'superseded'
                WHEN q.status IN ('SENT', 'VIEWED') AND q.public_token_hash IS NULL THEN 'withdrawn'
                WHEN q.status IN ('SENT', 'VIEWED') AND q.valid_until <= now() THEN 'expired'
                ELSE lower(q.status)
              END AS display_status
         FROM quote q
         LEFT JOIN inquiry i ON i.tenant_id = q.tenant_id AND i.id = q.inquiry_id
         LEFT JOIN contact c ON c.tenant_id = q.tenant_id AND c.id = q.contact_id
         LEFT JOIN company co ON co.tenant_id = c.tenant_id AND co.id = c.company_id
        WHERE q.tenant_id = app_tenant_id() AND q.id = ANY($1::uuid[])`,
      [snapshot.quotes.map((q) => q.id)],
    )
    return new Map(res.rows.map((r) => [r.id, r]))
  })
  return {
    ...snapshot,
    quotes: snapshot.quotes.map((q) => ({
      ...q,
      customerName: extra.get(q.id)?.customer ?? null,
      displayStatus: extra.get(q.id)?.display_status,
    })),
  }
}

async function requirePermission(tx: Queryable, permission: 'quote.create' | 'quote.send') {
  const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), $1, 'write') AS allowed`, [permission])
  if (!perm.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission for this quote action')
}

async function lockQuote(tx: Queryable, quoteId: string) {
  const res = await tx.query<{ status: string; number: string | null }>(
    `SELECT status, number FROM quote WHERE tenant_id = app_tenant_id() AND id = $1::uuid FOR UPDATE`,
    [quoteId],
  )
  const quote = res.rows[0]
  if (!quote) throw new AppError('not_found', 'quote not found')
  return quote
}

async function audit(tx: Queryable, action: string, quoteId: string) {
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id)
     VALUES (app_tenant_id(), 'USER', app_user_id(), $1, 'QUOTE', $2::uuid)`,
    [action, quoteId],
  )
}

/** 复制成一张新草稿：内容与行项目照抄，编号、有效期、买家链接都不带 */
export async function duplicateMerchantQuote(db: Db, session: AdminSession, quoteId: string): Promise<{ id: string }> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await requirePermission(tx, 'quote.create')
    await lockQuote(tx, quoteId)
    const lines = await tx.query<{ product_id: string | null }>(`SELECT product_id FROM quote_line WHERE tenant_id = app_tenant_id() AND quote_id = $1::uuid`, [
      quoteId,
    ])
    await refuseArchivedProducts(
      tx,
      lines.rows.map((l) => l.product_id),
    )
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO quote (tenant_id, kind, locale, currency, inquiry_id, contact_id, incoterm, incoterm_place, payment_terms,
                          lead_time, packaging, container_loading, notes, terms, prefill_sources, created_by)
       SELECT tenant_id, kind, locale, currency, inquiry_id, contact_id, incoterm, incoterm_place, payment_terms,
              lead_time, packaging, container_loading, notes, terms, prefill_sources, app_user_id()
         FROM quote WHERE tenant_id = app_tenant_id() AND id = $1::uuid
       RETURNING id`,
      [quoteId],
    )
    const id = inserted.rows[0]?.id
    if (!id) throw new AppError('conflict', 'failed to duplicate quote')
    await tx.query(
      `INSERT INTO quote_line (tenant_id, quote_id, position, kind, product_id, variant_id, price_tier_id, description,
                               quantity, unit, unit_price_minor, price_source, source_refs)
       SELECT tenant_id, $2::uuid, position, kind, product_id, variant_id, price_tier_id, description,
              quantity, unit, unit_price_minor,
              -- 价格档改过以后引用已置空，出处仍在 source_refs；按手填落库
              CASE WHEN price_source = 'PRICE_TIER' AND price_tier_id IS NULL THEN 'MANUAL' ELSE price_source END, source_refs
         FROM quote_line WHERE tenant_id = app_tenant_id() AND quote_id = $1::uuid`,
      [quoteId, id],
    )
    await audit(tx, 'quote.duplicate', id)
    return { id }
  })
}

/** 草稿直接删除；已发出的单据删不掉（编号不断号），撤回就是清掉买家链接 */
export async function withdrawMerchantQuote(db: Db, session: AdminSession, quoteId: string): Promise<{ deleted: boolean }> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const quote = await lockQuote(tx, quoteId)
    if (quote.status === 'DRAFT') {
      await requirePermission(tx, 'quote.create')
      await withdrawQuoteApproval(tx, quoteId)
      await tx.query(`DELETE FROM quote WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [quoteId])
      await audit(tx, 'quote.delete_draft', quoteId)
      return { deleted: true }
    }
    if (quote.status !== 'SENT' && quote.status !== 'VIEWED') throw new AppError('conflict', 'this quote can no longer be withdrawn')
    await requirePermission(tx, 'quote.send')
    await tx.query(`UPDATE quote SET public_token_hash = NULL WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [quoteId])
    await audit(tx, 'quote.withdraw', quoteId)
    return { deleted: false }
  })
}
