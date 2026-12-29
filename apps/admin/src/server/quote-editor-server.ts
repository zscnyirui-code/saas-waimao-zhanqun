// /quotes/editor/[quoteId] 的读取面：在成员事务里把已存报价整理成编辑器快照。
// 运费就是一条已定价、数量为 1 的 SHIPPING 行；库里没有税费、折扣、SKU 字段，编辑器据 storedQuote 隐藏它们。

import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { readMerchantQuoteDetail } from '@/server/merchant-quotes-payments'
import { readQuoteApproval } from '@/server/quote-approval'
import type { AdminSession } from '@/server/session'
import { quoteHasOpenPayment } from './quote-money'

/** `100.000` -> `100` */
export const trimQuantity = (value: string): string => (value.includes('.') ? value.replace(/\.?0+$/, '') : value)

/** Stored status as the merchant sees it (same CASE as quote-list.ts): a removed buyer link is a withdrawal, a passed date is expiry. */
export const quoteShownStatusSql = (quote: 'q' | 'v') => `CASE
  WHEN ${quote}.status IN ('SENT', 'VIEWED') AND ${quote}.public_token_hash IS NULL THEN 'WITHDRAWN'
  WHEN ${quote}.status IN ('SENT', 'VIEWED') AND ${quote}.valid_until <= now() THEN 'EXPIRED'
  WHEN ${quote}.status = 'EXPIRED' AND EXISTS (
    SELECT 1 FROM quote n WHERE n.tenant_id = ${quote}.tenant_id AND n.revises_quote_id = ${quote}.id AND n.status <> 'DRAFT') THEN 'REVISED'
  ELSE ${quote}.status END`

export async function readMerchantQuoteEditorSnapshot(db: Db, session: AdminSession, quoteId: string) {
  const detail = await readMerchantQuoteDetail(db, session, quoteId)
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const meta = (
      await tx.query<{
        role: string
        status: string
        can_send: boolean
        can_create: boolean
        stored_status: string
        previous_status: string | null
        previous_withdrawn: boolean
        revises_quote_id: string | null
        revision: number
        locale: string
        bank_gap: 'none' | 'several' | null
        bank_ready_at: Date | null
        link_live: boolean
        notes: string | null
        updated_at: Date
        buyer: string | null
        buyer_email: string | null
        inquiry_id: string | null
      }>(
        `SELECT app_member_role(app_tenant_id(), app_user_id()) AS role, q.locale,
                -- a draft the buyer would have nothing to pay through (send attaches the only active account of its currency)
                CASE WHEN q.status <> 'DRAFT'
                       OR EXISTS (SELECT 1 FROM psp_connection c JOIN psp_capability k ON k.tenant_id = c.tenant_id AND k.psp_connection_id = c.id
                                   WHERE c.tenant_id = q.tenant_id AND c.status = 'ACTIVE' AND k.capability = 'PAYMENTS' AND k.status = 'ACTIVE')
                       OR EXISTS (SELECT 1 FROM payment_link l WHERE l.tenant_id = q.tenant_id AND l.status = 'ACTIVE') THEN NULL
                     ELSE (SELECT CASE WHEN count(*) = 0 THEN 'none' WHEN count(*) > 1 THEN 'several' END
                             FROM payout_account a WHERE a.tenant_id = q.tenant_id AND a.status = 'ACTIVE' AND a.currency = q.currency)
                END AS bank_gap,
                (SELECT min(a.cooling_off_until) FROM payout_account a
                  WHERE a.tenant_id = q.tenant_id AND a.status = 'PENDING' AND a.currency = q.currency) AS bank_ready_at,
                q.public_token_hash IS NOT NULL
                  AND (q.status = 'ACCEPTED' OR (q.status IN ('SENT', 'VIEWED') AND q.valid_until > now())) AS link_live,
                app_member_can(app_tenant_id(), 'quote.send', 'write') AS can_send,
                app_member_can(app_tenant_id(), 'quote.create', 'write') AS can_create, q.status AS stored_status, q.revises_quote_id,
                (SELECT CASE WHEN p.status IN ('SENT', 'VIEWED') AND p.valid_until <= now() THEN 'EXPIRED' ELSE p.status END
                   FROM quote p WHERE p.tenant_id = q.tenant_id AND p.id = q.revises_quote_id) AS previous_status,
                EXISTS (SELECT 1 FROM quote p WHERE p.tenant_id = q.tenant_id AND p.id = q.revises_quote_id AND p.public_token_hash IS NULL) AS previous_withdrawn,
                q.revision, q.notes, q.updated_at, ${quoteShownStatusSql('q')} AS status,
                nullif(concat_ws(' · ', coalesce(co.name, i.buyer_company), coalesce(c.name, i.buyer_name)), '') AS buyer,
                coalesce(c.email, i.buyer_email) AS buyer_email, i.id AS inquiry_id
           FROM quote q
           LEFT JOIN inquiry i ON i.tenant_id = q.tenant_id AND i.id = q.inquiry_id
           LEFT JOIN contact c ON c.tenant_id = q.tenant_id AND c.id = q.contact_id
           LEFT JOIN company co ON co.tenant_id = c.tenant_id AND co.id = c.company_id
          WHERE q.tenant_id = app_tenant_id() AND q.id = $1::uuid`,
        [quoteId],
      )
    ).rows[0]
    if (!meta) throw new AppError('not_found', 'quote not found')

    const family = (
      await tx.query<{
        id: string
        revision: number
        number: string
        status: string
        currency: string
        total_minor: string
        updated_at: Date
      }>(
        `SELECT v.id, v.revision, v.number, ${quoteShownStatusSql('v')} AS status, v.currency, v.total_minor::text AS total_minor, v.updated_at
           FROM quote q
           JOIN quote v ON v.tenant_id = q.tenant_id AND v.kind = q.kind AND v.number_year = q.number_year AND v.number_seq = q.number_seq
          WHERE q.tenant_id = app_tenant_id() AND q.id = $1::uuid
          ORDER BY v.revision`,
        [quoteId],
      )
    ).rows
    // A draft of the next version replaces nothing until it is sent
    const newer = family.filter((v) => v.revision > meta.revision && v.status !== 'DRAFT').at(-1)
    const draft = family.find((v) => v.revision === meta.revision + 1 && v.status === 'DRAFT')
    // Buyer messages of every version of this number, so a request for a change is still there on the new draft
    const messages = (
      await tx.query<{ id: string; revision: number; body: string; created_at: Date; acceptance: boolean }>(
        // the system's note on acceptance carries the quote's accepted_at; anything else is what the buyer typed
        `SELECT m.id, v.revision, m.body, m.created_at, v.accepted_at IS NOT DISTINCT FROM m.created_at AS acceptance
           FROM quote q
           JOIN quote v ON v.tenant_id = q.tenant_id
             AND (v.id = q.id OR (v.kind = q.kind AND v.number_year = q.number_year AND v.number_seq = q.number_seq))
           JOIN quote_comment m ON m.tenant_id = v.tenant_id AND m.quote_id = v.id
          WHERE q.tenant_id = app_tenant_id() AND q.id = $1::uuid
          ORDER BY m.created_at, m.id`,
        [quoteId],
      )
    ).rows

    // The quote a new version would replace: this one, or the previous one when this is the draft of the next version
    const replaced = meta.stored_status === 'DRAFT' ? meta.revises_quote_id : ['SENT', 'VIEWED', 'EXPIRED'].includes(meta.stored_status) ? quoteId : null
    const paymentOpen = replaced ? await quoteHasOpenPayment(tx, replaced) : false

    const shipping = detail.lines.filter((l) => l.kind === 'SHIPPING')
    const first = shipping[0]
    const freight = shipping.length === 1 && first?.unitPriceMinor != null && trimQuantity(first.quantity) === '1' ? first : null

    return {
      ...detail,
      approval: await readQuoteApproval(tx, quoteId),
      actorRole: meta.role,
      canDirectSend: meta.can_send,
      storedQuote: true,
      // 本页的发送只生成买家链接，不发邮件
      emailConfigured: false,
      canRevise: meta.can_create && !newer && ['SENT', 'VIEWED', 'EXPIRED'].includes(meta.stored_status),
      draftRevision: draft ? { id: draft.id, version: draft.revision } : null,
      previousStatus: meta.previous_status,
      previousWithdrawn: meta.previous_withdrawn,
      paymentOpen,
      bankGap: meta.bank_gap,
      bankReadyAtIso: meta.bank_ready_at?.toISOString() ?? null,
      linkLive: meta.link_live,
      inquiryId: meta.inquiry_id,
      buyerMessages: messages.map((m) => ({ id: m.id, version: m.revision, body: m.body, createdAtIso: m.created_at.toISOString(), acceptance: m.acceptance })),
      quote: {
        ...detail.quote,
        status: meta.status,
        buyerCompany: meta.buyer,
        buyerEmail: meta.buyer_email,
        version: meta.revision,
        updatedAtIso: meta.updated_at.toISOString(),
        notes: meta.notes,
        locale: meta.locale,
        freightMinor: freight?.unitPriceMinor ?? '0',
        freightLabel: freight?.description ?? null,
        supersededByQuoteId: newer?.id ?? null,
        supersededByVersion: newer?.revision ?? null,
        lines: detail.lines
          .filter((l) => l !== freight)
          .map((l) => ({
            id: l.id,
            kind: l.kind,
            productId: l.productId,
            description: l.description,
            quantity: trimQuantity(l.quantity),
            unit: l.unit,
            unitPriceMinor: l.unitPriceMinor,
          })),
      },
      revisions: family.map((v) => ({
        id: v.id,
        quoteId: v.id,
        version: v.revision,
        number: v.number,
        status: v.status,
        currency: v.currency,
        totalMinor: v.total_minor,
        updatedAtIso: v.updated_at.toISOString(),
      })),
    }
  })
}
