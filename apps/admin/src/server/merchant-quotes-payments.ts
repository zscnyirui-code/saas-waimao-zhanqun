// Slice 5（E1 报价单/形式发票 + E3 收款计划与收款请求）：
// 在 DB_ENTRY=admin（app_user）成员事务内执行：
//   - 报价草稿创建、行项目更新与数据库触发器自动重算 total_minor；
//   - 人工批准签发（quote.send）：分配连续单号，并在同一事务内写入不可变的 quote_version（满足延迟约束触发器 quote_issued_has_version）；
//   - 基于已签发报价生成里程碑付款计划与收款请求（PSP / BANK_TRANSFER / PAYMENT_LINK），
//     如实暴露 livemode 与结算环境（PSP_SANDBOX 测试模式 / PSP_LIVE 正式模式 / OFFLINE_MANUAL 线下人工核销）。

import { createHash, randomBytes } from 'node:crypto'
import { AppError, canTransition, inquiryMachine, isCurrencyCode, OPEN_SITE_LOCALES } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { z } from 'zod'
import type { MerchantPaymentRequestSummaryView, MerchantQuoteSummaryView, MerchantQuotesSnapshotView } from '@/components/desktop/sales-quotes'
import { LIST_PAGE_SIZE, likeTerm } from '@/components/list-cap'
import { isValidUuid } from '@/server/api-http'
import { contactPrivacyAccess } from '@/server/contact-privacy'
import { buildMerchantBuyerQuoteLinks, hasPublishedQuoteLocale } from '@/server/merchant-site-compile'
import type { AdminSession } from '@/server/session'
import { chineseNameAbroad, sellerNameInTx } from './buyer-seller-name'
import { KEPT, PAID } from './order-tracking'
import { approveRequestOnSend, refuseNoteOverRequest, withdrawQuoteApproval } from './quote-approval'
import { refuseArchivedProducts } from './quote-archived-products'
import { defaultQuoteLocale } from './quote-locale'
import { expireLapsedRequests, quoteHasOpenPayment } from './quote-money'
import { quoteLinePriceSource, storedLinePriceSources } from './quote-price-link'

export interface MerchantIssuedQuoteSummaryView extends MerchantQuoteSummaryView {
  readonly buyerViewToken: string
  readonly buyerViewUrl: string
  readonly buyerCheckoutUrl: string
  /** A new version took over the link the buyer already holds (only its hash is stored): the three fields above are empty */
  readonly keptBuyerLink: boolean
}

const INCOTERMS = ['EXW', 'FCA', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP', 'FAS', 'FOB', 'CFR', 'CIF'] as const
const POSITIVE_INT_TEXT_RE = /^[1-9][0-9]{0,14}$/
const NON_NEG_INT_TEXT_RE = /^(0|[1-9][0-9]{0,14})$/
const POSITIVE_DECIMAL_RE = /^(?:[1-9][0-9]{0,10}|0)(?:\.[0-9]{1,3})?$/
const IDEMPOTENCY_RE = /^[A-Za-z0-9_.:-]{16,128}$/

export const quoteLineInputSchema = z.strictObject({
  kind: z.enum(['ITEM', 'SHIPPING']).optional(),
  productId: z.string().refine(isValidUuid).nullable().optional(),
  description: z.string().trim().min(1).max(2000),
  quantity: z
    .string()
    .regex(POSITIVE_DECIMAL_RE)
    .refine((v) => Number(v) > 0),
  unit: z.string().trim().min(1).max(30).nullable().optional(),
  unitPriceMinor: z.string().regex(NON_NEG_INT_TEXT_RE).nullable().optional(),
  /** 单价取自哪一档产品公开价（手填的不带） */
  priceTierId: z.string().refine(isValidUuid).nullable().optional(),
})

/** Goods are counted in pieces unless another unit is named; a freight line is counted in nothing */
const lineUnit = (line: z.infer<typeof quoteLineInputSchema>) => line.unit ?? (line.kind === 'SHIPPING' ? null : 'pcs')

export const createQuoteDraftSchema = z.strictObject({
  kind: z.enum(['QUOTE', 'PROFORMA', 'SAMPLE']).optional(),
  currency: z.string().refine(isCurrencyCode),
  locale: z
    .string()
    .regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/)
    .optional(),
  inquiryId: z.string().refine(isValidUuid).nullable().optional(),
  contactId: z.string().refine(isValidUuid).nullable().optional(),
  incoterm: z.enum(INCOTERMS).nullable().optional(),
  incotermPlace: z.string().trim().min(1).max(200).nullable().optional(),
  paymentTerms: z.string().trim().min(1).max(2000).nullable().optional(),
  leadTime: z.string().trim().min(1).max(200).nullable().optional(),
  validUntil: z.string().datetime().nullable().optional(),
  notes: z.string().max(5000).nullable().optional(),
  lines: z.array(quoteLineInputSchema).min(1).max(50),
})

// 编辑器带上它读到的版本；不一致就是别人改过了
const expectedQuoteState = { expectedVersion: z.number().int().min(1).optional(), expectedUpdatedAt: z.string().datetime().optional() }

export const updateQuoteDraftSchema = z.strictObject({
  ...expectedQuoteState,
  // the document language can change while the quote is a draft; an issued one is frozen by the database
  locale: z.enum(OPEN_SITE_LOCALES).optional(),
  incoterm: z.enum(INCOTERMS).nullable().optional(),
  incotermPlace: z.string().trim().min(1).max(200).nullable().optional(),
  paymentTerms: z.string().trim().min(1).max(2000).nullable().optional(),
  leadTime: z.string().trim().min(1).max(200).nullable().optional(),
  validUntil: z.string().datetime().nullable().optional(),
  notes: z.string().max(5000).nullable().optional(),
  lines: z.array(quoteLineInputSchema).min(1).max(50).optional(),
})

export const sendQuoteBodySchema = z.strictObject({
  ...expectedQuoteState,
  // 只有买家链接这一种交付方式
  deliveryChannel: z.enum(['SHARE_LINK_ONLY', 'EMAIL_AND_PORTAL']).optional(),
  validUntil: z.string().datetime().optional(),
})

export const planMilestoneInputSchema = z.strictObject({
  seq: z.number().int().min(1).max(10),
  kind: z.enum(['SAMPLE_FEE', 'DEPOSIT', 'BALANCE', 'CUSTOM']),
  label: z.string().trim().min(1).max(100),
  amountMinor: z.string().regex(POSITIVE_INT_TEXT_RE),
})

/** 409 里区分“付款计划已不同”与“已有有效收款请求”。 */
export const PAYMENT_PLAN_CHANGED = 'payment_plan_changed'
export const PAYMENT_REQUEST_EXISTS = 'payment_request_exists'
export const PAYMENT_LINK_HOST_NOT_ALLOWED = 'payment_link_host_not_allowed'

export const createPaymentRequestSchema = z.strictObject({
  quoteId: z.string().refine(isValidUuid),
  planMilestones: z.array(planMilestoneInputSchema).min(1).max(10).optional(),
  milestoneSeq: z.number().int().min(1).max(10).optional(),
  method: z.enum(['PSP', 'BANK_TRANSFER', 'PAYMENT_LINK']),
  pspConnectionId: z.string().refine(isValidUuid).optional(),
  payoutAccountId: z.string().refine(isValidUuid).optional(),
  paymentLinkId: z.string().refine(isValidUuid).optional(),
  paymentLinkLabel: z.string().trim().min(1).max(100).optional(),
  paymentLinkUrl: z.string().url().max(2048).optional(),
  transferReference: z
    .string()
    .regex(/^[A-Z0-9][A-Z0-9-]{5,34}$/)
    .optional(),
  expiresAt: z.string().datetime(),
  note: z.string().max(500).nullable().optional(),
  idempotencyKey: z.string().regex(IDEMPOTENCY_RE),
})

interface QuoteSummaryLineSqlRow {
  id: string
  position: number
  kind: string
  description: string
  quantity: string
  unit: string | null
  unitPriceMinor: string | null
  amountMinor: string | null
}

interface QuoteSqlRow {
  seller_name_seen?: string
  awaiting_approval?: boolean
  sent_back?: boolean
  sent_back_reason?: string | null
  notes?: string | null
  inquiry_id: string | null
  id: string
  kind: string
  status: string
  number: string | null
  locale: string
  currency: string
  total_minor: string
  incoterm: string | null
  incoterm_place: string | null
  payment_terms: string | null
  lead_time: string | null
  valid_until: Date | null
  updated_at: Date
  line_count: number
  has_issued_version: boolean
  milestone_count: number
  payout_account_id?: string | null
  paid_minor?: string
  paid_in_full?: boolean
  milestones?: MerchantQuoteSummaryView['milestones'] | null
  not_requestable?: boolean
  lines?: QuoteSummaryLineSqlRow[] | null
}

function normalizeDecimalQuantityText(raw: string): string {
  return raw.includes('.') ? raw.replace(/\.?0+$/, '') : raw
}

function toQuoteSummaryView(row: QuoteSqlRow): MerchantQuoteSummaryView {
  const rawLines = Array.isArray(row.lines) ? row.lines : []
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    number: row.number,
    locale: row.locale,
    currency: row.currency,
    totalMinor: row.total_minor,
    incoterm: row.incoterm,
    incotermPlace: row.incoterm_place,
    paymentTerms: row.payment_terms,
    leadTime: row.lead_time,
    validUntilIso: row.valid_until ? row.valid_until.toISOString() : null,
    updatedAtIso: row.updated_at.toISOString(),
    lineCount: Number(row.line_count ?? 0),
    hasIssuedVersion: Boolean(row.has_issued_version),
    milestoneCount: Number(row.milestone_count ?? 1),
    payoutAccountId: row.payout_account_id,
    // an accepted quote that went out without an account may still get one, with its first transfer request
    ...(row.status === 'ACCEPTED' && row.payout_account_id === null ? { payoutAddable: true } : {}),
    ...(row.inquiry_id ? { inquiryId: row.inquiry_id } : {}),
    ...(row.seller_name_seen ? { sellerNameMissing: true, sellerNameSeen: row.seller_name_seen } : {}),
    ...(row.awaiting_approval ? { awaitingApproval: true } : {}),
    ...(row.sent_back ? { sentBack: true } : {}),
    ...(row.sent_back && row.sent_back_reason ? { sentBackReason: row.sent_back_reason } : {}),
    ...(row.notes ? { notes: row.notes } : {}),
    ...(row.paid_minor && row.paid_minor !== '0' ? { paidMinor: row.paid_minor } : {}),
    ...(row.paid_in_full ? { paidInFull: true } : {}),
    ...(row.milestones ? { milestones: row.milestones } : {}),
    ...(row.not_requestable ? { notRequestable: true } : {}),
    lines: rawLines.map((line, index) => ({
      id: String(line.id ?? `line-${index + 1}`),
      position: Number(line.position ?? index),
      kind: String(line.kind ?? 'ITEM'),
      description: String(line.description ?? ''),
      quantity: normalizeDecimalQuantityText(String(line.quantity ?? '1')),
      unit: line.unit ?? null,
      unitPriceMinor: line.unitPriceMinor ?? null,
      amountMinor: line.amountMinor ?? null,
    })),
  }
}

interface PaymentRequestSqlRow {
  id: string
  quote_id: string
  quote_number: string | null
  milestone_seq: number
  milestone_kind: string
  label: string
  method: 'PSP' | 'BANK_TRANSFER' | 'PAYMENT_LINK'
  provider: string | null
  status: string
  slip_waiting?: boolean
  returned_in_full?: boolean
  currency: string
  amount_minor: string
  livemode: boolean | null
  expires_at: Date
}

function classifySettlementEnvironment(method: 'PSP' | 'BANK_TRANSFER' | 'PAYMENT_LINK', livemode: boolean | null): string {
  if (method === 'PSP') {
    return livemode === true ? 'PSP_LIVE' : 'PSP_SANDBOX'
  }
  return 'OFFLINE_MANUAL'
}

function toPaymentRequestSummaryView(row: PaymentRequestSqlRow): MerchantPaymentRequestSummaryView {
  return {
    id: row.id,
    quoteId: row.quote_id,
    quoteNumber: row.quote_number,
    milestoneSeq: Number(row.milestone_seq),
    milestoneKind: row.milestone_kind,
    label: row.label,
    method: row.method,
    provider: row.provider,
    status: row.status,
    ...(row.slip_waiting ? { slipWaiting: true } : {}),
    ...(row.returned_in_full ? { returnedInFull: true } : {}),
    currency: row.currency,
    amountMinor: row.amount_minor,
    livemode: row.livemode,
    settlementEnvironment: classifySettlementEnvironment(row.method, row.livemode),
    expiresAtIso: row.expires_at.toISOString(),
  }
}

/** A draft somebody submitted and nobody has decided yet; the list, its filter and its count all read this */
const SENT_BACK = `(q.status = 'DRAFT' AND (SELECT a.status FROM approval_request a
  WHERE a.tenant_id = q.tenant_id AND a.subject_type = 'QUOTE' AND a.subject_id = q.id
  ORDER BY a.created_at DESC, a.id DESC LIMIT 1) IS NOT DISTINCT FROM 'REJECTED')`

const WAITING_FOR_APPROVAL = `(q.status = 'DRAFT' AND EXISTS (SELECT 1 FROM approval_request a
  WHERE a.tenant_id = q.tenant_id AND a.subject_type = 'QUOTE' AND a.subject_id = q.id AND a.status = 'PENDING' AND a.expires_at > now()))`

/** Every instalment of quote `q` has a succeeded or disputed request. One refunded or returned in full is REFUNDED
 *  (1420 for transfers), so its instalment is free again */
const NOTHING_LEFT_TO_REQUEST = `EXISTS (SELECT 1 FROM payment_plan p
   WHERE p.tenant_id = q.tenant_id AND p.quote_id = q.id AND p.status = 'ACTIVE'
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p.milestones) m
                      WHERE NOT EXISTS (SELECT 1 FROM payment_request r
                                         WHERE r.tenant_id = p.tenant_id AND r.plan_id = p.id AND r.milestone_seq = (m->>'seq')::int
                                           AND r.status IN ('SUCCEEDED', 'DISPUTED'))))`

/** A request holds its instalment in these states (the unique index payment_request_one_live_per_milestone) */
const holdsInstalment = (states: string) => `EXISTS (SELECT 1 FROM payment_request r
   WHERE r.tenant_id = p.tenant_id AND r.plan_id = p.id AND r.milestone_seq = (m->>'seq')::int AND r.status IN (${states}))`

/** The instalments of quote `q`'s plan with what stands against each; null without a plan */
const INSTALMENTS = `(SELECT jsonb_agg(jsonb_build_object('seq', (m->>'seq')::int, 'amountMinor', m->>'amount_minor', 'state',
     CASE WHEN ${holdsInstalment("'SUCCEEDED', 'DISPUTED'")} THEN 'paid' WHEN ${holdsInstalment("'PENDING', 'PROCESSING'")} THEN 'requested' ELSE 'open' END)
     ORDER BY (m->>'seq')::int)
   FROM payment_plan p, jsonb_array_elements(p.milestones) m
  WHERE p.tenant_id = q.tenant_id AND p.quote_id = q.id AND p.status = 'ACTIVE')`

/** Sent and not accepted, and the buyer's offer is withdrawn or past its date: no request can be made for it */
const OFFER_CLOSED = `(q.status IN ('SENT', 'VIEWED') AND (q.public_token_hash IS NULL OR q.valid_until <= now()))`

const QUOTE_SUMMARY_QUERY = `
  SELECT q.id,
         q.kind,
         q.status,
         q.updated_at,
         q.locale,
         q.number,
         q.currency,
         q.total_minor::text AS total_minor,
         q.incoterm,
         q.incoterm_place,
         q.payment_terms,
         q.lead_time,
         q.valid_until,
         q.notes,
         q.payout_account_id,
         q.inquiry_id,
         ${NOTHING_LEFT_TO_REQUEST} AS paid_in_full,
         ${INSTALMENTS} AS milestones,
         ${OFFER_CLOSED} IS TRUE AS not_requestable,
         ${WAITING_FOR_APPROVAL} AS awaiting_approval,
         ${SENT_BACK} AS sent_back,
         (SELECT a.decision_note FROM approval_request a
           WHERE a.tenant_id = q.tenant_id AND a.subject_type = 'QUOTE' AND a.subject_id = q.id
           ORDER BY a.created_at DESC, a.id DESC LIMIT 1) AS sent_back_reason,
         ${PAID}::text AS paid_minor,
         coalesce((SELECT count(*)::int FROM quote_line l WHERE l.tenant_id = q.tenant_id AND l.quote_id = q.id), 0) AS line_count,
         EXISTS (SELECT 1 FROM quote_version v WHERE v.tenant_id = q.tenant_id AND v.quote_id = q.id) AS has_issued_version,
         coalesce((SELECT jsonb_array_length(p.milestones) FROM payment_plan p
                    WHERE p.tenant_id = q.tenant_id AND p.quote_id = q.id AND p.status = 'ACTIVE'), 1) AS milestone_count,
         coalesce((
           SELECT jsonb_agg(
                    jsonb_build_object(
                      'id', l.id::text,
                      'position', l.position,
                      'kind', l.kind,
                      'description', l.description,
                      'quantity', l.quantity::text,
                      'unit', l.unit,
                      'unitPriceMinor', l.unit_price_minor::text,
                      'amountMinor', l.amount_minor::text
                    )
                    ORDER BY l.position ASC, l.id ASC
                  )
             FROM quote_line l
            WHERE l.tenant_id = q.tenant_id AND l.quote_id = q.id
         ), '[]'::jsonb) AS lines
    FROM quote q
`

/** Quote rows, with the company name on a draft its foreign buyer would read in Chinese only */
async function queryQuotes(tx: Tx, sql: string, params: unknown[]) {
  const res = await tx.query<QuoteSqlRow>(sql, params)
  const seen = res.rows.some((q) => q.status === 'DRAFT') ? await chineseNameAbroad(tx) : undefined
  if (seen) for (const q of res.rows) if (q.status === 'DRAFT' && !q.locale.startsWith('zh')) q.seller_name_seen = seen
  return res
}

/** `$1` is the search term of the quote list, null for all quotes */
const QUOTE_MATCHES = `
  ($1::text IS NULL OR q.number ILIKE $1
              OR EXISTS (SELECT 1 FROM contact c LEFT JOIN company co ON co.tenant_id = c.tenant_id AND co.id = c.company_id
                          WHERE c.tenant_id = q.tenant_id AND c.id = q.contact_id AND (c.name ILIKE $1 OR c.email ILIKE $1 OR co.name ILIKE $1))
              OR EXISTS (SELECT 1 FROM inquiry i WHERE i.tenant_id = q.tenant_id AND i.id = q.inquiry_id
                                                  AND (i.buyer_name ILIKE $1 OR i.buyer_company ILIKE $1))
              OR EXISTS (SELECT 1 FROM quote_line l WHERE l.tenant_id = q.tenant_id AND l.quote_id = q.id AND l.description ILIKE $1))
`

/** A transfer proof the merchant has not reviewed yet. The stored status stays PENDING; lists show it as in review. */
const SLIP_WAITING = `(pr.status = 'PENDING' AND EXISTS (SELECT 1 FROM bank_transfer_claim c
   WHERE c.tenant_id = pr.tenant_id AND c.payment_request_id = pr.id AND c.status = 'SUBMITTED'))`
// All of the money went back: the stored state stays, the lists show it as refunded
const RETURNED_IN_FULL = `(pr.status = 'SUCCEEDED' AND ${KEPT} = 0)`
const LISTED_STATUS = `CASE WHEN ${SLIP_WAITING} THEN 'PROCESSING' WHEN ${RETURNED_IN_FULL} THEN 'REFUNDED' ELSE pr.status END`

const PAYMENT_REQUEST_SUMMARY_QUERY = `
  SELECT pr.id,
         pr.quote_id,
         q.number AS quote_number,
         pr.milestone_seq,
         pr.milestone_kind,
         pr.label,
         pr.method,
         pr.provider,
         pr.status,
         ${SLIP_WAITING} AS slip_waiting,
         ${RETURNED_IN_FULL} AS returned_in_full,
         pr.currency,
         pr.amount_minor::text AS amount_minor,
         pr.livemode,
         pr.expires_at
    FROM payment_request pr
    LEFT JOIN quote q ON q.tenant_id = pr.tenant_id AND q.id = pr.quote_id
`

/** One page of quotes, newest first; `search` looks through all of them by number, buyer or line text */
export async function listMerchantQuotesAndPayments(
  db: Db,
  session: AdminSession,
  search?: string,
  page = 1,
  paymentStatus?: string,
  /** Only the quotes waiting for approval, and their count as `quoteTotal` */
  waitingOnly = false,
): Promise<MerchantQuotesSnapshotView> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'quote.create', 'read') AS allowed`)
    if (!perm.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission to view quotes')

    const quotesRes = await queryQuotes(
      tx,
      `${QUOTE_SUMMARY_QUERY}
       WHERE q.tenant_id = app_tenant_id()
         AND ${QUOTE_MATCHES}
         AND (NOT $4::boolean OR ${WAITING_FOR_APPROVAL})
       ORDER BY q.updated_at DESC, q.created_at DESC, q.id
       LIMIT $2 OFFSET $3`,
      [likeTerm(search), LIST_PAGE_SIZE, (page - 1) * LIST_PAGE_SIZE, waitingOnly],
    )

    // Counted in the database, so the figures stay true when the list holds only the newest quotes
    const totalsRes = await tx.query<{ total: number; awaiting: number; waiting: number }>(
      `SELECT (count(*) FILTER (WHERE ${QUOTE_MATCHES} AND (NOT $2::boolean OR ${WAITING_FOR_APPROVAL})))::int AS total,
              (count(*) FILTER (WHERE ${WAITING_FOR_APPROVAL}))::int AS waiting,
              (count(*) FILTER (WHERE q.status = 'SENT' AND q.public_token_hash IS NOT NULL AND q.valid_until > now()))::int AS awaiting
         FROM quote q WHERE q.tenant_id = app_tenant_id()`,
      [likeTerm(search), waitingOnly],
    )

    const prsRes = await tx.query<PaymentRequestSqlRow>(
      `${PAYMENT_REQUEST_SUMMARY_QUERY}
       WHERE pr.tenant_id = app_tenant_id()
         AND (${QUOTE_MATCHES} OR pr.label ILIKE $1)
         AND ($4::text IS NULL OR ${LISTED_STATUS} = $4)
       ORDER BY pr.created_at DESC, pr.id
       LIMIT $2 OFFSET $3`,
      [likeTerm(search), LIST_PAGE_SIZE, (page - 1) * LIST_PAGE_SIZE, paymentStatus ?? null],
    )
    // Per status over every request: `n` follows the search, `all_n` does not
    const prCounts = await tx.query<{ status: string; n: number; all_n: number }>(
      `SELECT ${LISTED_STATUS} AS status, (count(*) FILTER (WHERE ${QUOTE_MATCHES} OR pr.label ILIKE $1))::int AS n, count(*)::int AS all_n
         FROM payment_request pr LEFT JOIN quote q ON q.tenant_id = pr.tenant_id AND q.id = pr.quote_id
        WHERE pr.tenant_id = app_tenant_id()
        GROUP BY 1`,
      [likeTerm(search)],
    )

    const receivedRes = await tx.query<{ currency: string; amount: string }>(
      `SELECT pr.currency, sum(${KEPT})::text AS amount FROM payment_request pr
        WHERE pr.tenant_id = app_tenant_id() AND pr.status = 'SUCCEEDED' AND pr.livemode IS DISTINCT FROM false
          AND pr.paid_at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
        GROUP BY pr.currency ORDER BY pr.currency`,
    )

    const pspRes = await tx.query<{
      id: string
      provider: string
      mode: string
      credential_last4: string | null
    }>(
      `SELECT c.id, c.provider, c.mode, c.credential_last4
         FROM psp_connection c
        WHERE c.tenant_id = app_tenant_id()
          AND c.status = 'ACTIVE'
          AND EXISTS (
            SELECT 1 FROM psp_capability k
            WHERE k.tenant_id = c.tenant_id
              AND k.psp_connection_id = c.id
              AND k.capability = 'PAYMENTS'
              AND k.status = 'ACTIVE'
          )
        ORDER BY c.created_at DESC`,
    )

    const payoutRes = await tx.query<{
      id: string
      label: string | null
      bank_name: string
      currency: string
      account_last4: string
    }>(
      `SELECT id, label, bank_name, currency, account_last4
         FROM payout_account
        WHERE tenant_id = app_tenant_id() AND status = 'ACTIVE'
        ORDER BY created_at DESC`,
    )

    const pendingRes = await tx.query<{ currency: string; ready_at: Date }>(
      `SELECT currency, min(cooling_off_until) AS ready_at FROM payout_account
        WHERE tenant_id = app_tenant_id() AND status = 'PENDING' GROUP BY currency`,
    )

    const linksRes = await tx.query<{ id: string; label: string; url: string }>(
      `SELECT id, label, url FROM payment_link WHERE tenant_id = app_tenant_id() AND status = 'ACTIVE' ORDER BY created_at DESC`,
    )

    const domainsRes = await tx.query<{ host: string }>(`SELECT host FROM payment_link_domain WHERE enabled = true ORDER BY host ASC`)

    return {
      quotes: quotesRes.rows.map(toQuoteSummaryView),
      quoteTotal: totalsRes.rows[0]?.total ?? 0,
      awaitingTotal: totalsRes.rows[0]?.awaiting ?? 0,
      awaitingApprovalTotal: totalsRes.rows[0]?.waiting ?? 0,
      paymentRequests: prsRes.rows.map(toPaymentRequestSummaryView),
      receivedThisMonth: receivedRes.rows.map((r) => ({ currency: r.currency, amountMinor: r.amount })),
      paymentRequestTotal: prCounts.rows.reduce((sum, r) => sum + r.n, 0),
      paymentStatusCounts: Object.fromEntries(prCounts.rows.map((r) => [r.status, r.n])),
      pendingPaymentTotal: prCounts.rows.find((r) => r.status === 'PENDING')?.all_n ?? 0,
      channels: {
        pspConnections: pspRes.rows.map((r) => ({
          id: r.id,
          provider: r.provider,
          mode: r.mode,
          credentialLast4: r.credential_last4,
        })),
        payoutAccounts: payoutRes.rows.map((r) => ({
          id: r.id,
          label: r.label,
          bankName: r.bank_name,
          currency: r.currency,
          accountLast4: r.account_last4,
        })),
        pendingPayoutAccounts: pendingRes.rows.map((r) => ({ currency: r.currency, readyAtIso: r.ready_at.toISOString() })),
        paymentLinks: linksRes.rows,
        enabledLinkDomains: domainsRes.rows.map((r) => r.host),
      },
    }
  })
}

export async function readMerchantQuoteDetail(db: Db, session: AdminSession, quoteId: string) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'quote.create', 'read') AS allowed`)
    if (!perm.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission to view quote')

    const qRes = await queryQuotes(tx, `${QUOTE_SUMMARY_QUERY} WHERE q.tenant_id = app_tenant_id() AND q.id = $1::uuid`, [quoteId])
    const q = qRes.rows[0]
    if (!q) throw new AppError('not_found', 'quote not found')

    const linesRes = await tx.query<{
      id: string
      position: number
      kind: string
      product_id: string | null
      description: string
      quantity: string
      unit: string | null
      unit_price_minor: string | null
      amount_minor: string | null
    }>(
      `SELECT id,
              position,
              kind,
              product_id,
              description,
              quantity::text AS quantity,
              unit,
              unit_price_minor::text AS unit_price_minor,
              amount_minor::text AS amount_minor
         FROM quote_line
        WHERE tenant_id = app_tenant_id() AND quote_id = $1::uuid
        ORDER BY position ASC, id ASC`,
      [quoteId],
    )

    return {
      quote: toQuoteSummaryView(q),
      lines: linesRes.rows.map((l) => ({
        id: l.id,
        position: Number(l.position),
        kind: l.kind,
        productId: l.product_id,
        description: l.description,
        quantity: l.quantity,
        unit: l.unit,
        unitPriceMinor: l.unit_price_minor,
        amountMinor: l.amount_minor,
      })),
    }
  })
}

function assertFutureQuoteValidity(validUntilIso: string | null | undefined): void {
  if (validUntilIso === undefined || validUntilIso === null) return
  const ts = Date.parse(validUntilIso)
  if (!Number.isFinite(ts) || ts <= Date.now()) {
    throw new AppError('validation_failed', 'quote validity date has expired; choose a future validity date', {
      reason: 'expired_validity',
    })
  }
}

export async function createMerchantQuoteDraft(
  db: Db,
  session: AdminSession,
  input: z.infer<typeof createQuoteDraftSchema>,
): Promise<MerchantQuoteSummaryView> {
  if (input.incotermPlace && !input.incoterm) {
    throw new AppError('invalid_input', 'incotermPlace requires incoterm')
  }
  assertFutureQuoteValidity(input.validUntil)

  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'quote.create', 'write') AS allowed`)
    if (!perm.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission to create quote')

    if (input.inquiryId) {
      const inq = await tx.query(`SELECT 1 FROM inquiry WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [input.inquiryId])
      if (!inq.rows.length) throw new AppError('not_found', 'linked inquiry not found')
    }
    if (input.contactId && (await contactPrivacyAccess(tx, session, input.contactId)) !== 'ok') {
      throw new AppError('not_found', 'linked contact not found')
    }

    await refuseArchivedProducts(
      tx,
      input.lines.map((line) => (line.kind === 'SHIPPING' ? null : line.productId)),
    )

    const qRes = await tx.query<{ id: string }>(
      `INSERT INTO quote (
         tenant_id, kind, locale, currency, inquiry_id, incoterm, incoterm_place,
         payment_terms, lead_time, valid_until, notes, contact_id, created_by
       ) VALUES (
         app_tenant_id(), $1, $2, $3, $4::uuid, $5, $6,
         $7, $8, $9::timestamptz, $10, $11::uuid, app_user_id()
       ) RETURNING id`,
      [
        input.kind ?? 'QUOTE',
        input.locale ?? (await defaultQuoteLocale(tx, input.inquiryId ?? null, input.contactId ?? null)),
        input.currency,
        input.inquiryId ?? null,
        input.incoterm ?? null,
        input.incotermPlace ?? null,
        input.paymentTerms ?? null,
        input.leadTime ?? null,
        input.validUntil ?? null,
        input.notes ?? null,
        input.contactId ?? null,
      ],
    )
    const quoteId = qRes.rows[0]?.id ?? ''

    for (let idx = 0; idx < input.lines.length; idx++) {
      const line = input.lines[idx]
      if (!line) continue
      const kind = line.kind ?? 'ITEM'
      const productId = kind === 'SHIPPING' ? null : (line.productId ?? null)
      const unitPrice = line.unitPriceMinor ?? null
      const source = await quoteLinePriceSource(tx, line, productId, input.currency)
      await tx.query(
        `INSERT INTO quote_line (
           tenant_id, quote_id, position, kind, product_id, description, quantity, unit, unit_price_minor, price_source,
           price_tier_id, source_refs
         ) VALUES (
           app_tenant_id(), $1::uuid, $2::smallint, $3, $4::uuid, $5, $6::numeric, $7, $8::bigint, $9, $10::uuid, $11::jsonb
         )`,
        [quoteId, idx, kind, productId, line.description, line.quantity, lineUnit(line), unitPrice, ...source],
      )
    }

    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES (app_tenant_id(), 'USER', app_user_id(), 'quote.create', 'QUOTE', $1::uuid, jsonb_build_object('currency', $2::text))`,
      [quoteId, input.currency],
    )

    const readback = await queryQuotes(tx, `${QUOTE_SUMMARY_QUERY} WHERE q.tenant_id = app_tenant_id() AND q.id = $1::uuid`, [quoteId])
    const row = readback.rows[0]
    if (!row) throw new AppError('not_found', 'created quote not found')
    return toQuoteSummaryView(row)
  })
}

export async function updateMerchantQuoteDraft(
  db: Db,
  session: AdminSession,
  quoteId: string,
  input: z.infer<typeof updateQuoteDraftSchema>,
): Promise<MerchantQuoteSummaryView> {
  assertFutureQuoteValidity(input.validUntil)

  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'quote.create', 'write') AS allowed`)
    if (!perm.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission to update quote')

    const curRes = await tx.query<{
      id: string
      status: string
      incoterm: string | null
      incoterm_place: string | null
      payment_terms: string | null
      lead_time: string | null
      valid_until: Date | null
      notes: string | null
      updated_at: Date
      currency: string
    }>(
      `SELECT id, status, currency, incoterm, incoterm_place, payment_terms, lead_time, valid_until, notes, updated_at
         FROM quote
        WHERE tenant_id = app_tenant_id() AND id = $1::uuid
        FOR UPDATE`,
      [quoteId],
    )
    const cur = curRes.rows[0]
    if (!cur) throw new AppError('not_found', 'quote not found')
    if (cur.status !== 'DRAFT') throw new AppError('conflict', 'only DRAFT quotes can be modified directly')
    if (input.expectedUpdatedAt && input.expectedUpdatedAt !== cur.updated_at.toISOString()) {
      throw new AppError('conflict', 'quote was changed by someone else')
    }
    if (Object.entries(input).every(([key, value]) => value === undefined || key === 'notes' || key === 'expectedUpdatedAt')) {
      await refuseNoteOverRequest(tx, quoteId, session.userId)
    }

    const nextIncoterm = input.incoterm !== undefined ? input.incoterm : cur.incoterm
    const nextIncotermPlace = input.incotermPlace !== undefined ? input.incotermPlace : cur.incoterm_place
    if (nextIncotermPlace && !nextIncoterm) {
      throw new AppError('invalid_input', 'incotermPlace requires incoterm')
    }

    if (input.lines) {
      await refuseArchivedProducts(
        tx,
        input.lines.map((line) => (line.kind === 'SHIPPING' ? null : line.productId)),
        quoteId,
      )
      // 重存时保留没改过价的行原来的价格出处
      const kept = await storedLinePriceSources(tx, quoteId)
      await tx.query(`DELETE FROM quote_line WHERE tenant_id = app_tenant_id() AND quote_id = $1::uuid`, [quoteId])
      for (let idx = 0; idx < input.lines.length; idx++) {
        const line = input.lines[idx]
        if (!line) continue
        const kind = line.kind ?? 'ITEM'
        const productId = kind === 'SHIPPING' ? null : (line.productId ?? null)
        const unitPrice = line.unitPriceMinor ?? null
        const source = await quoteLinePriceSource(tx, line, productId, cur.currency, kept)
        await tx.query(
          `INSERT INTO quote_line (
             tenant_id, quote_id, position, kind, product_id, description, quantity, unit, unit_price_minor, price_source,
             price_tier_id, source_refs
           ) VALUES (
             app_tenant_id(), $1::uuid, $2::smallint, $3, $4::uuid, $5, $6::numeric, $7, $8::bigint, $9, $10::uuid, $11::jsonb
           )`,
          [quoteId, idx, kind, productId, line.description, line.quantity, lineUnit(line), unitPrice, ...source],
        )
      }
    }

    await tx.query(
      `UPDATE quote
          SET incoterm = $2,
              incoterm_place = $3,
              payment_terms = $4,
              lead_time = $5,
              valid_until = $6::timestamptz,
              notes = $7,
              locale = coalesce($8, locale)
        WHERE tenant_id = app_tenant_id() AND id = $1::uuid`,
      [
        quoteId,
        nextIncoterm,
        nextIncotermPlace,
        input.paymentTerms !== undefined ? input.paymentTerms : cur.payment_terms,
        input.leadTime !== undefined ? input.leadTime : cur.lead_time,
        input.validUntil !== undefined ? input.validUntil : cur.valid_until ? cur.valid_until.toISOString() : null,
        input.notes !== undefined ? input.notes : cur.notes,
        input.locale ?? null,
      ],
    )
    await withdrawQuoteApproval(tx, quoteId)

    const readback = await queryQuotes(tx, `${QUOTE_SUMMARY_QUERY} WHERE q.tenant_id = app_tenant_id() AND q.id = $1::uuid`, [quoteId])
    const row = readback.rows[0]
    if (!row) throw new AppError('not_found', 'updated quote not found')
    return toQuoteSummaryView(row)
  })
}

export async function approveAndSendMerchantQuote(
  db: Db,
  session: AdminSession,
  quoteId: string,
  input?: z.infer<typeof sendQuoteBodySchema>,
  /** Runs in the issuing transaction once the draft is locked and unchanged; throwing stops the issue. */
  beforeIssue?: (tx: Tx) => Promise<void>,
): Promise<MerchantIssuedQuoteSummaryView> {
  if (input?.validUntil !== undefined) {
    assertFutureQuoteValidity(input.validUntil)
  }

  return db
    .asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'quote.send', 'write') AS allowed`)
      if (!perm.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission to approve and send quote')

      const qRes = await tx.query<{
        id: string
        status: string
        kind: string
        locale: string
        currency: string
        incoterm: string | null
        incoterm_place: string | null
        payment_terms: string | null
        lead_time: string | null
        valid_until: Date | null
        terms: string | null
        updated_at: Date
        tenant_slug: string
        revises_quote_id: string | null
      }>(
        `SELECT q.id, q.revises_quote_id, q.status, q.kind, q.locale, q.currency, q.incoterm, q.incoterm_place, q.payment_terms, q.lead_time, q.valid_until, q.terms, q.updated_at,
              t.slug AS tenant_slug
         FROM quote q
         JOIN tenant t ON t.id = q.tenant_id
        WHERE q.tenant_id = app_tenant_id() AND q.id = $1::uuid
        FOR UPDATE`,
        [quoteId],
      )
      const cur = qRes.rows[0]
      if (!cur) throw new AppError('not_found', 'quote not found')
      if (cur.status !== 'DRAFT') throw new AppError('conflict', 'only DRAFT quotes can be issued')
      if (input?.expectedUpdatedAt && input.expectedUpdatedAt !== cur.updated_at.toISOString()) {
        throw new AppError('conflict', 'quote was changed by someone else')
      }
      if (beforeIssue) await beforeIssue(tx)
      else await approveRequestOnSend(tx, quoteId, session.userId, input?.expectedUpdatedAt !== undefined)
      await withdrawQuoteApproval(tx, quoteId)

      const linesRes = await tx.query<{
        position: number
        kind: string
        description: string
        quantity: string
        unit: string | null
        unit_price_minor: string | null
        amount_minor: string | null
      }>(
        `SELECT position, kind, description, quantity::text AS quantity, unit,
              unit_price_minor::text AS unit_price_minor, amount_minor::text AS amount_minor
         FROM quote_line
        WHERE tenant_id = app_tenant_id() AND quote_id = $1::uuid
        ORDER BY position ASC`,
        [quoteId],
      )
      if (linesRes.rows.length === 0 || linesRes.rows.some((l) => l.unit_price_minor === null)) {
        throw new AppError('conflict', 'all quote lines must be priced before sending')
      }

      let effectiveValidUntil: string
      if (input?.validUntil !== undefined) {
        assertFutureQuoteValidity(input.validUntil)
        effectiveValidUntil = input.validUntil
      } else if (cur.valid_until !== null) {
        if (cur.valid_until.getTime() <= Date.now()) {
          throw new AppError('validation_failed', 'quote validity date has expired; choose a future validity date before sending', {
            reason: 'expired_validity',
          })
        }
        effectiveValidUntil = cur.valid_until.toISOString()
      } else {
        effectiveValidUntil = new Date(Date.now() + 14 * 24 * 3600 * 1000).toISOString()
      }

      const rawBuyerToken = randomBytes(24).toString('base64url')
      const tokenHashHex = createHash('sha256').update(rawBuyerToken, 'utf8').digest('hex')

      // E1-07: issuing a new version voids the previous one in this same transaction. The lock waits for a buyer who is
      // accepting it right now; an accepted quote is final.
      if (cur.revises_quote_id) {
        const prior = (
          await tx.query<{ status: string }>(`SELECT status FROM quote WHERE tenant_id = app_tenant_id() AND id = $1::uuid FOR UPDATE`, [cur.revises_quote_id])
        ).rows[0]
        if (prior?.status === 'ACCEPTED') {
          throw new AppError('conflict', 'the buyer already accepted the previous version', { reason: 'previous_accepted' })
        }
        await expireLapsedRequests(tx, cur.revises_quote_id)
        // under the same lock a new payment request takes, so one created since the draft was opened is seen
        if (await quoteHasOpenPayment(tx, cur.revises_quote_id)) {
          throw new AppError('conflict', 'the previous version has an open or paid payment request', { reason: 'payment_open' })
        }
        if (prior?.status === 'SENT' || prior?.status === 'VIEWED') {
          await tx.query(`UPDATE quote SET status = 'REVISED' WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [cur.revises_quote_id])
        }
      }

      const issuedRes = await tx.query<{ number: string; revision: number; total_minor: string; token_hash: string }>(
        `UPDATE quote
          SET status = 'SENT',
              approved_by = app_user_id(),
              -- E1-08: a bank transfer can only be requested into the account on the quote, which is frozen from now on.
              -- Attach it only when the quote currency has exactly one active account; never pick among several.
              -- A draft that still names an account that is no longer active takes the current one.
              payout_account_id = coalesce((
                SELECT p.id FROM payout_account p
                 WHERE p.tenant_id = app_tenant_id() AND p.id = quote.payout_account_id AND p.status = 'ACTIVE'), (
                SELECT CASE WHEN count(*) = 1 THEN min(p.id::text)::uuid END
                  FROM payout_account p
                 WHERE p.tenant_id = app_tenant_id() AND p.status = 'ACTIVE' AND p.currency = quote.currency)),
              valid_until = $2::timestamptz,
              public_token_hash = decode($3, 'hex')
        WHERE tenant_id = app_tenant_id() AND id = $1::uuid
        RETURNING number, revision, total_minor::text AS total_minor, encode(public_token_hash, 'hex') AS token_hash`,
        [quoteId, effectiveValidUntil, tokenHashHex],
      )
      const issued = issuedRes.rows[0]
      if (!issued) throw new AppError('conflict', 'failed to issue quote')

      // 0610 延迟约束触发器 quote_issued_has_version：必须在同一事务写入冻结且不含买家 PII 的 quote_version
      // sending freezes the name into the version; later profile changes do not reach sent quotes
      const frozenDocument = {
        schemaVersion: 1,
        sellerLegalName: (await sellerNameInTx(tx, cur.locale)).documentName,
        kind: cur.kind,
        number: issued.number,
        revision: issued.revision,
        currency: cur.currency,
        totalMinor: issued.total_minor,
        incoterm: cur.incoterm,
        incotermPlace: cur.incoterm_place,
        paymentTerms: cur.payment_terms,
        leadTime: cur.lead_time,
        validUntil: effectiveValidUntil,
        terms: cur.terms,
        lines: linesRes.rows,
      }

      await tx.query(
        `INSERT INTO quote_version (
         tenant_id, quote_id, kind, number, revision, currency, total_minor, approved_by, document, content_sha256
       ) VALUES (
         app_tenant_id(), $1::uuid, $2, $3, $4::int, $5, $6::bigint, app_user_id(), $7::jsonb, decode(repeat('00', 32), 'hex')
       )`,
        [quoteId, cur.kind, issued.number, issued.revision, cur.currency, issued.total_minor, JSON.stringify(frozenDocument)],
      )

      await tx.query(
        `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES (app_tenant_id(), 'USER', app_user_id(), 'quote.send', 'QUOTE', $1::uuid, jsonb_build_object('number', $2::text))`,
        [quoteId, issued.number],
      )

      // D2-03: issuing a quote moves its inquiry to 已报价; only along the edges inquiryMachine allows (e.g. not from WON).
      const inq = (
        await tx.query<{ id: string; status: (typeof inquiryMachine.states)[number] }>(
          `SELECT i.id, i.status FROM quote q JOIN inquiry i ON i.tenant_id = q.tenant_id AND i.id = q.inquiry_id
            WHERE q.tenant_id = app_tenant_id() AND q.id = $1::uuid FOR UPDATE OF i`,
          [quoteId],
        )
      ).rows[0]
      if (inq && canTransition(inquiryMachine, inq.status, 'QUOTED', 'human')) {
        await tx.query(`UPDATE inquiry SET status = 'QUOTED' WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [inq.id])
        await tx.query(
          `INSERT INTO inquiry_event (tenant_id, inquiry_id, actor_type, actor_id, type, payload)
           VALUES (app_tenant_id(), $1::uuid, 'USER', app_user_id(), 'STATUS_CHANGE', jsonb_build_object('from', $2::text, 'to', 'QUOTED'))`,
          [inq.id, inq.status],
        )
      }

      const links = await quoteBuyerLinks(tx, session, cur.tenant_slug, cur.locale, rawBuyerToken)

      const readback = await queryQuotes(tx, `${QUOTE_SUMMARY_QUERY} WHERE q.tenant_id = app_tenant_id() AND q.id = $1::uuid`, [quoteId])
      const row = readback.rows[0]
      if (!row) throw new AppError('not_found', 'issued quote not found')
      // The database keeps the previous version's token on a new version, so the one made above opens nothing
      const keptBuyerLink = issued.token_hash !== tokenHashHex
      return {
        ...toQuoteSummaryView(row),
        buyerViewToken: keptBuyerLink ? '' : rawBuyerToken,
        buyerViewUrl: keptBuyerLink ? '' : links.buyerViewUrl,
        buyerCheckoutUrl: keptBuyerLink ? '' : links.buyerCheckoutUrl,
        keptBuyerLink,
      }
    })
    .then((issuedQuote) => {
      void import('@/server/tenant-webhooks')
        .then(({ fireAndForgetTenantWebhookEvent }) => {
          fireAndForgetTenantWebhookEvent({
            db,
            session,
            eventType: 'quote.sent',
            payload: {
              quoteId: issuedQuote.id,
              quoteNumber: issuedQuote.number,
              kind: issuedQuote.kind,
              currency: issuedQuote.currency,
              totalMinor: issuedQuote.totalMinor,
              incoterm: issuedQuote.incoterm,
              validUntilIso: issuedQuote.validUntilIso,
            },
          })
        })
        .catch(() => {})
      return issuedQuote
    })
}

/** The buyer addresses for a token just issued; only its hash is stored, so this is the one time they exist. */
export async function quoteBuyerLinks(tx: Tx, session: AdminSession, tenantSlug: string, locale: string, buyerToken: string) {
  const siteMeta = (
    await tx.query<{ default_locale: string | null; active_hostname: string | null }>(
      `SELECT (SELECT s.default_locale FROM site s WHERE s.tenant_id = app_tenant_id() ORDER BY s.created_at ASC LIMIT 1) AS default_locale,
              (SELECT d.hostname FROM site_domain d WHERE d.tenant_id = app_tenant_id() AND d.status = 'ACTIVE' ORDER BY d.is_primary DESC, d.created_at ASC LIMIT 1) AS active_hostname`,
    )
  ).rows[0]
  const linkParams = {
    tenantId: session.tenantId,
    tenantSlug,
    buyerToken,
    activePrimaryHostname: siteMeta?.active_hostname ?? null,
    defaultLocale: siteMeta?.default_locale ?? 'en',
  }
  // 报价语种只有在线上站点真的发布了它时才进链接，否则买家会打开 404
  const plain = buildMerchantBuyerQuoteLinks(linkParams)
  const platform = buildMerchantBuyerQuoteLinks({ ...linkParams, activePrimaryHostname: null })
  const published = await hasPublishedQuoteLocale({
    tenantId: session.tenantId,
    hostnames: [new URL(plain.storefrontBaseUrl).hostname, new URL(platform.storefrontBaseUrl).hostname],
    locale,
  })
  return published ? buildMerchantBuyerQuoteLinks({ ...linkParams, locale }) : plain
}

export async function createMerchantPaymentRequest(
  db: Db,
  session: AdminSession,
  input: z.infer<typeof createPaymentRequestSchema>,
): Promise<MerchantPaymentRequestSummaryView> {
  if (new Date(input.expiresAt).getTime() <= Date.now()) {
    throw new AppError('invalid_input', 'expiresAt must be in the future', { reason: 'expired_request_window' })
  }

  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'payment_request.create', 'write') AS allowed`)
    if (!perm.rows[0]?.allowed) {
      throw new AppError('forbidden', 'insufficient permission to create payment request', { reason: 'forbidden' })
    }

    const qRes = await tx.query<{
      id: string
      status: string
      currency: string
      total_minor: string
      inquiry_id: string | null
      payout_account_id: string | null
      valid_until: Date | null
      has_public_token: boolean
      paid_in_full: boolean
    }>(
      `SELECT id,
              status,
              currency,
              total_minor::text AS total_minor,
              inquiry_id,
              payout_account_id,
              valid_until,
              public_token_hash IS NOT NULL AS has_public_token,
              ${NOTHING_LEFT_TO_REQUEST} AS paid_in_full
         FROM quote q
        WHERE tenant_id = app_tenant_id() AND id = $1::uuid
        FOR UPDATE`,
      [input.quoteId],
    )
    const quote = qRes.rows[0]
    if (!quote) throw new AppError('not_found', 'quote not found', { reason: 'quote_not_found' })
    if (quote.status === 'DRAFT') {
      throw new AppError('conflict', 'payment requests can only be created from issued active quotes', { reason: 'quote_not_issued' })
    }
    if (quote.status === 'EXPIRED' || (['SENT', 'VIEWED'].includes(quote.status) && quote.valid_until !== null && quote.valid_until.getTime() <= Date.now())) {
      throw new AppError('conflict', 'quote validity date has expired', { reason: 'quote_expired' })
    }
    if (['SENT', 'VIEWED'].includes(quote.status) && !quote.has_public_token) {
      throw new AppError('conflict', 'this quote has been withdrawn', { reason: 'quote_withdrawn' })
    }
    if (!['SENT', 'VIEWED', 'ACCEPTED'].includes(quote.status)) {
      throw new AppError('conflict', 'payment requests can only be created from issued active quotes', { reason: 'quote_not_active' })
    }
    if (quote.paid_in_full) throw new AppError('conflict', 'this quote is already paid in full', { reason: 'quote_paid_in_full' })
    const quoteTotal = BigInt(quote.total_minor)
    if (quoteTotal <= 0n) {
      throw new AppError('conflict', 'quote total must be greater than zero', { reason: 'zero_quote_total' })
    }

    // 读取已有 ACTIVE payment_plan；若不存在则按传入里程碑或默认 100% 单里程碑创建
    let planId = ''
    const existingPlanRes = await tx.query<{ id: string; milestones: { seq: number; kind: string; amount_minor: number }[] }>(
      `SELECT id, milestones FROM payment_plan WHERE tenant_id = app_tenant_id() AND quote_id = $1::uuid AND status = 'ACTIVE' FOR UPDATE`,
      [quote.id],
    )
    const existingPlan = existingPlanRes.rows[0]
    if (existingPlan) {
      // 已定的计划不能被请求里的另一套里程碑悄悄替换；名称不同不算。
      const sent = input.planMilestones
      const differs =
        sent !== undefined &&
        (sent.length !== existingPlan.milestones.length ||
          existingPlan.milestones.some((m, i) => {
            const s = sent[i]
            return s?.seq !== m.seq || s.kind !== m.kind || BigInt(s.amountMinor) !== BigInt(m.amount_minor)
          }))
      if (differs) throw new AppError('conflict', 'the quote already has a different payment plan', { reason: PAYMENT_PLAN_CHANGED })
      planId = existingPlan.id
    } else {
      const milestones =
        input.planMilestones && input.planMilestones.length > 0
          ? input.planMilestones.map((m) => ({
              seq: m.seq,
              kind: m.kind,
              label: m.label,
              amount_minor: Number(m.amountMinor),
            }))
          : [
              {
                seq: 1,
                kind: 'DEPOSIT',
                label: '100% Order Settlement',
                amount_minor: Number(quote.total_minor),
              },
            ]

      let sum = 0n
      for (let i = 0; i < milestones.length; i++) {
        const m = milestones[i]
        if (!m || m.seq !== i + 1) throw new AppError('invalid_input', 'planMilestones seq must be 1..N', { reason: 'invalid_milestone_plan' })
        sum += BigInt(m.amount_minor)
      }
      if (sum !== quoteTotal) {
        throw new AppError('invalid_input', 'planMilestones amounts must sum exactly to quote total', { reason: 'invalid_milestone_plan' })
      }

      const insPlan = await tx.query<{ id: string }>(
        `INSERT INTO payment_plan (tenant_id, quote_id, currency, total_minor, milestones, created_by)
         VALUES (app_tenant_id(), $1::uuid, $2, $3::bigint, $4::jsonb, app_user_id())
         RETURNING id`,
        [quote.id, quote.currency, quote.total_minor, JSON.stringify(milestones)],
      )
      planId = insPlan.rows[0]?.id ?? ''
    }

    // none named: the lowest instalment not yet paid. A live request on it refuses the insert below, so only a named one goes ahead
    const milestoneSeq =
      input.milestoneSeq ??
      (
        await tx.query<{ seq: number | null }>(
          `SELECT min((m->>'seq')::int) AS seq FROM payment_plan p, jsonb_array_elements(p.milestones) m
            WHERE p.tenant_id = app_tenant_id() AND p.id = $1::uuid
              AND NOT ${holdsInstalment("'SUCCEEDED', 'DISPUTED'")}`,
          [planId],
        )
      ).rows[0]?.seq ??
      1
    const inPlan = await tx.query<{ n: number }>(
      `SELECT jsonb_array_length(milestones) AS n FROM payment_plan WHERE tenant_id = app_tenant_id() AND id = $1::uuid`,
      [planId],
    )
    // 里程碑按 1..N 编号；超出时在这里报 400，连同刚建的计划一起回滚
    if (milestoneSeq > Number(inPlan.rows[0]?.n ?? 0)) {
      throw new AppError('invalid_input', `the payment plan has no milestone ${milestoneSeq}`, { reason: 'invalid_milestone_plan' })
    }

    let pspConnectionId: string | null = null
    let provider: string | null = null
    let livemode: boolean | null = null
    let payoutAccountId: string | null = null
    let paymentLinkId: string | null = null
    let transferReference: string | null = null

    if (input.method === 'PSP') {
      const connRes = await tx.query<{ id: string; provider: string; mode: string }>(
        `SELECT c.id, c.provider, c.mode
           FROM psp_connection c
          WHERE c.tenant_id = app_tenant_id()
            AND ($1::uuid IS NULL OR c.id = $1::uuid)
            AND c.status = 'ACTIVE'
            AND EXISTS (
              SELECT 1 FROM psp_capability k
              WHERE k.tenant_id = c.tenant_id
                AND k.psp_connection_id = c.id
                AND k.capability = 'PAYMENTS'
                AND k.status = 'ACTIVE'
            )
          ORDER BY c.created_at DESC
          LIMIT 1`,
        [input.pspConnectionId ?? null],
      )
      const conn = connRes.rows[0]
      if (!conn) {
        throw new AppError('precondition_failed', 'no active PSP connection with PAYMENTS capability', { reason: 'psp_not_connected' })
      }
      pspConnectionId = conn.id
      provider = conn.provider
      livemode = conn.mode === 'LIVE'
    } else if (input.method === 'BANK_TRANSFER') {
      // payment_request_quote_payout_fkey: only the quote's own account can be used. An accepted quote that went out
      // without one gets the named account here, once, together with its request (E1-08; the database checks and records it).
      let accountId = quote.payout_account_id
      if (!accountId) {
        if (quote.status !== 'ACCEPTED' || !input.payoutAccountId) {
          throw new AppError('precondition_failed', 'this quote was sent without a bank account', { reason: 'payout_account_missing' })
        }
        const named = (
          await tx.query<{ currency: string }>(
            // locked: a retirement in progress finishes first, then this finds no active account
            `SELECT currency FROM payout_account WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND status = 'ACTIVE' FOR SHARE`,
            [input.payoutAccountId],
          )
        ).rows[0]
        if (!named) throw new AppError('precondition_failed', 'no active locked payout account available', { reason: 'payout_account_inactive' })
        if (named.currency !== quote.currency) {
          throw new AppError('precondition_failed', 'the account is in another currency', { reason: 'payout_account_mismatch' })
        }
        accountId = input.payoutAccountId
        await tx.query(`UPDATE quote SET payout_account_id = $2::uuid WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [quote.id, accountId])
      }
      if (input.payoutAccountId && input.payoutAccountId !== accountId) {
        throw new AppError('precondition_failed', 'the quote carries a different bank account', { reason: 'payout_account_mismatch' })
      }
      const paRes = await tx.query<{ id: string }>(
        `SELECT id FROM payout_account WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND status = 'ACTIVE' FOR SHARE`,
        [accountId],
      )
      const pa = paRes.rows[0]
      if (!pa) {
        throw new AppError('precondition_failed', 'no active locked payout account available', { reason: 'payout_account_inactive' })
      }
      payoutAccountId = pa.id
      transferReference = input.transferReference ?? `BT-${randomBytes(5).toString('hex').toUpperCase()}`
    } else {
      if (input.paymentLinkId) {
        const linkRes = await tx.query<{ id: string }>(
          `SELECT id FROM payment_link WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND status = 'ACTIVE'`,
          [input.paymentLinkId],
        )
        if (!linkRes.rows[0]) {
          throw new AppError('not_found', 'active payment link not found', { reason: 'payment_link_inactive' })
        }
        paymentLinkId = linkRes.rows[0].id
      } else if (input.paymentLinkUrl) {
        const trimmedUrl = input.paymentLinkUrl.trim()
        const domainsRes = await tx.query<{ host: string; enabled: boolean }>(`SELECT host, enabled FROM payment_link_domain ORDER BY host ASC`)
        const allowedDomains = domainsRes.rows.filter((d) => d.enabled).map((d) => d.host)
        try {
          const insLink = await tx.query<{ id: string }>(
            `INSERT INTO payment_link (tenant_id, kind, label, url, created_by)
             VALUES (app_tenant_id(), 'URL', $1, $2, app_user_id())
             RETURNING id`,
            [input.paymentLinkLabel ?? 'External Payment Link', trimmedUrl],
          )
          paymentLinkId = insLink.rows[0]?.id ?? null
        } catch (err) {
          const { code, constraint } = (err ?? {}) as { code?: string; constraint?: string }
          if (code === '23503' || code === '23514') {
            // the foreign key (host not listed) and the guard trigger (host switched off, no constraint name) are about the list;
            // a named check constraint refuses the link's shape
            throw new AppError(
              'invalid_input',
              'payment link URL host is not in platform allowlist',
              code === '23503' || !constraint ? { reason: PAYMENT_LINK_HOST_NOT_ALLOWED, allowedDomains } : undefined,
            )
          }
          throw err
        }
      } else {
        throw new AppError('invalid_input', 'PAYMENT_LINK requires paymentLinkId or allowlisted paymentLinkUrl', {
          reason: 'payment_link_missing',
        })
      }
    }

    let requestId = ''
    try {
      const prIns = await tx.query<{ id: string }>(
        `INSERT INTO payment_request (
           tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label,
           method, psp_connection_id, provider, payout_account_id, payment_link_id,
           currency, amount_minor, livemode, expires_at, note, idempotency_key,
           transfer_reference, created_by
         ) VALUES (
           app_tenant_id(), $1::uuid, $2::uuid, $3::smallint, 'DEPOSIT', 'Milestone',
           $4, $5::uuid, $6, $7::uuid, $8::uuid,
           $9, 1, $10::boolean, $11::timestamptz, $12, $13,
           $14, app_user_id()
         ) RETURNING id`,
        [
          planId,
          quote.id,
          milestoneSeq,
          input.method,
          pspConnectionId,
          provider,
          payoutAccountId,
          paymentLinkId,
          quote.currency,
          livemode,
          input.expiresAt,
          input.note ?? null,
          input.idempotencyKey,
          transferReference,
        ],
      )
      requestId = prIns.rows[0]?.id ?? ''
    } catch (err) {
      const { code, constraint } = (err ?? {}) as { code?: string; constraint?: string }
      if (code === '23505') {
        // a repeated transfer reference is another request's number, not a request for this quote
        throw new AppError(
          'conflict',
          'active payment request already exists for this milestone or idempotencyKey',
          constraint?.includes('transfer_reference') ? undefined : { reason: PAYMENT_REQUEST_EXISTS },
        )
      }
      throw err
    }

    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES (
         app_tenant_id(),
         'USER',
         app_user_id(),
         'payment_request.create',
         'PAYMENT_REQUEST',
         $1::uuid,
         jsonb_build_object('quoteId', $2::text, 'method', $3::text, 'milestoneSeq', $4::int)
       )`,
      [requestId, quote.id, input.method, milestoneSeq],
    )

    const readback = await tx.query<PaymentRequestSqlRow>(`${PAYMENT_REQUEST_SUMMARY_QUERY} WHERE pr.tenant_id = app_tenant_id() AND pr.id = $1::uuid`, [
      requestId,
    ])
    const row = readback.rows[0]
    if (!row) throw new AppError('not_found', 'created payment request not found')
    return toPaymentRequestSummaryView(row)
  })
}
