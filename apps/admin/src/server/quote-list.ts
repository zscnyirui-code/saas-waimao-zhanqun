// /quotes 列表：报价单摘要补上客户与列表状态，并提供复制、出新版本、删除草稿、撤回买家链接。

import { createHash, randomBytes } from 'node:crypto'
import { AppError } from '@platform/core'
import type { Db, Queryable, Tx } from '@platform/db'
import type { MerchantQuotesSnapshotView } from '@/components/desktop/sales-quotes'
import { listMerchantQuotesAndPayments } from '@/server/merchant-quotes-payments'
import type { AdminSession } from '@/server/session'
import { quoteBuyerLinks } from './merchant-quotes-payments'
import { withdrawQuoteApproval } from './quote-approval'
import { refuseArchivedProducts } from './quote-archived-products'
import { quoteHasOpenPayment } from './quote-money'

export async function listMerchantQuotesAndPaymentsWithCustomers(
  db: Db,
  session: AdminSession,
  ...paging: [search?: string, page?: number, waitingOnly?: boolean]
): Promise<MerchantQuotesSnapshotView> {
  const [search, page, waitingOnly] = paging
  const snapshot = waitingOnly
    ? await listMerchantQuotesAndPayments(db, session, search, page, undefined, true)
    : await listMerchantQuotesAndPayments(db, session, ...(paging as [string?, number?]))
  const extra = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{
      id: string
      customer: string | null
      buyer_name: string | null
      buyer_company: string | null
      buyer_email: string | null
      display_status: string
      version_label: number | null
    }>(
      `SELECT q.id,
              coalesce(
                nullif(concat_ws(' · ', coalesce(co.name, i.buyer_company), coalesce(c.name, i.buyer_name)), ''),
                c.email, i.buyer_email
              ) AS customer,
              coalesce(nullif(btrim(c.name), ''), nullif(btrim(i.buyer_name), '')) AS buyer_name,
              coalesce(nullif(btrim(co.name), ''), nullif(btrim(i.buyer_company), '')) AS buyer_company,
              coalesce(nullif(btrim(c.email), ''), nullif(btrim(i.buyer_email), '')) AS buyer_email,
              -- only a number with more than one version needs telling apart
              CASE WHEN q.revision > 1 OR EXISTS (SELECT 1 FROM quote n WHERE n.tenant_id = q.tenant_id AND n.revises_quote_id = q.id)
                   THEN q.revision END AS version_label,
              CASE
                WHEN q.status = 'REVISED' THEN 'superseded'
                -- an expired version cannot be marked revised; a newer issued one still replaces it
                WHEN q.status = 'EXPIRED' AND EXISTS (SELECT 1 FROM quote n WHERE n.tenant_id = q.tenant_id AND n.revises_quote_id = q.id AND n.status <> 'DRAFT') THEN 'superseded'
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
    quotes: snapshot.quotes.map((q) => {
      const row = extra.get(q.id)
      return {
        ...q,
        customerName: row?.customer ?? null,
        buyerName: row?.buyer_name ?? null,
        buyerCompany: row?.buyer_company ?? null,
        buyerEmail: row?.buyer_email ?? null,
        displayStatus: row?.display_status,
        versionLabel: row?.version_label ?? undefined,
      }
    }),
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

/** Copies content and lines into a new draft; `revises` makes it the next version of that quote (same number, same link). */
async function copyToDraft(tx: Tx, quoteId: string, revises: string | null): Promise<string> {
  const lines = await tx.query<{ product_id: string | null }>(`SELECT product_id FROM quote_line WHERE tenant_id = app_tenant_id() AND quote_id = $1::uuid`, [
    quoteId,
  ])
  await refuseArchivedProducts(
    tx,
    lines.rows.map((l) => l.product_id),
  )
  const inserted = await tx.query<{ id: string }>(
    `INSERT INTO quote (tenant_id, kind, locale, currency, inquiry_id, contact_id, incoterm, incoterm_place, payment_terms,
                        lead_time, packaging, container_loading, notes, terms, prefill_sources, created_by, revises_quote_id, valid_until)
     SELECT tenant_id, kind, locale, currency, inquiry_id, contact_id, incoterm, incoterm_place, payment_terms,
            lead_time, packaging, container_loading, notes, terms, prefill_sources, app_user_id(), $2::uuid,
            -- a new version keeps the chosen date while it is still ahead; a copy starts without one
            CASE WHEN $2::uuid IS NOT NULL AND valid_until > now() THEN valid_until END
       FROM quote WHERE tenant_id = app_tenant_id() AND id = $1::uuid
     RETURNING id`,
    [quoteId, revises],
  )
  const id = inserted.rows[0]?.id
  if (!id) throw new AppError('conflict', 'failed to copy quote')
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
  return id
}

/** 复制成一张新草稿：内容与行项目照抄，编号、有效期、买家链接都不带 */
export async function duplicateMerchantQuote(db: Db, session: AdminSession, quoteId: string): Promise<{ id: string }> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await requirePermission(tx, 'quote.create')
    await lockQuote(tx, quoteId)
    const id = await copyToDraft(tx, quoteId, null)
    await audit(tx, 'quote.duplicate', id)
    return { id }
  })
}

/**
 * E1-07: opens the draft of the next version. The sent one stays what the buyer sees until the draft is sent; pressing
 * again returns the same draft (the row lock makes a double click wait for the first one).
 */
export async function reviseMerchantQuote(db: Db, session: AdminSession, quoteId: string): Promise<{ id: string }> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await requirePermission(tx, 'quote.create')
    const quote = await lockQuote(tx, quoteId)
    if (!['SENT', 'VIEWED', 'EXPIRED'].includes(quote.status)) throw new AppError('conflict', 'this quote cannot be revised')
    if (await quoteHasOpenPayment(tx, quoteId)) {
      throw new AppError('conflict', 'this quote has an open or paid payment request', { reason: 'payment_open' })
    }
    const next = (
      await tx.query<{ id: string; status: string }>(`SELECT id, status FROM quote WHERE tenant_id = app_tenant_id() AND revises_quote_id = $1::uuid`, [
        quoteId,
      ])
    ).rows[0]
    if (next) {
      if (next.status !== 'DRAFT') throw new AppError('conflict', 'a newer version of this quote was already sent')
      return { id: next.id }
    }
    const id = await copyToDraft(tx, quoteId, quoteId)
    await audit(tx, 'quote.revise', id)
    return { id }
  })
}

/**
 * A lost link: only its hash is stored, so the way back is a new one, as a payment request is reissued. The old link stops
 * working at once; the quote, its requests and messages are reached by the new one. Older versions are not buyer-readable.
 */
export async function reissueMerchantQuoteLink(db: Db, session: AdminSession, quoteId: string): Promise<{ buyerViewUrl: string }> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await requirePermission(tx, 'quote.send')
    await lockQuote(tx, quoteId)
    const quote = (
      await tx.query<{ locale: string; tenant_slug: string; live: boolean }>(
        `SELECT q.locale, t.slug AS tenant_slug,
                q.public_token_hash IS NOT NULL
                  AND (q.status = 'ACCEPTED' OR (q.status IN ('SENT', 'VIEWED') AND q.valid_until > now())) AS live
           FROM quote q JOIN tenant t ON t.id = q.tenant_id
          WHERE q.tenant_id = app_tenant_id() AND q.id = $1::uuid`,
        [quoteId],
      )
    ).rows[0]
    if (!quote?.live) throw new AppError('conflict', 'this quote has no buyer link to replace')
    const token = randomBytes(24).toString('base64url')
    await tx.query(`UPDATE quote SET public_token_hash = decode($2, 'hex') WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [
      quoteId,
      createHash('sha256').update(token, 'utf8').digest('hex'),
    ])
    await audit(tx, 'quote.link_reissue', quoteId)
    return { buyerViewUrl: (await quoteBuyerLinks(tx, session, quote.tenant_slug, quote.locale, token)).buyerViewUrl }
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
