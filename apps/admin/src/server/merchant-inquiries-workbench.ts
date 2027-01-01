// Slice 4（D2 询盘收件箱 + D3 受控双语回复工作台）：
// 在 DB_ENTRY=admin（app_user）成员事务内执行：
//   - 按 PERMISSION_MATRIX 的 inquiry.view / inquiry.reply 执行权限、SALES 仅看本人开关与 VIEWER 联系方式脱敏；
//   - 认领/指派询盘（NEW -> IN_PROGRESS）；
//   - 保存受控双语回复草稿（严禁自动代填价格/交期/认证承诺，保留 pending_fields）；
//   - 人工批准发送：存在 pending_fields 时以 409 拒绝；全部填清后按列授权写入 outbound_message（默认 QUEUED），
//     由数据库触发器同步标记 reply_draft 为 SENT（PLATFORM），并如实返回 SANDBOX_QUEUE（未接外部真实发信通道）。

import { AppError, inquiryMachine, type Role } from '@platform/core'
import { deriveInquiryInsight, detectMessageLanguage, type InquiryInsight } from '@platform/crm-inquiries/inquiry-insight'
import type { Db, Tx } from '@platform/db'
import { extractUnboundContactFormQuantity, type OwnInquiryFormQuantity } from '@platform/db-repositories/own-inquiry-message'
import { z } from 'zod'
import { LIST_PAGE_SIZE, likeTerm } from '@/components/list-cap'
import type { InquiryThreadEntry } from '@/lib/inquiry-thread-entry'
import { isValidUuid } from '@/server/api-http'
import { chineseNameAbroad, sellerNameInTx } from '@/server/buyer-seller-name'
import { BUYER_ERASED, isErasedBuyer } from '@/server/erased-inquiry'
import { SHOWN_STATUS_SQL } from '@/server/inquiry-actions'
import { readInquiryThreadInTx } from '@/server/inquiry-thread'
import { type MerchantInquiryNoteSummary, readInquiryNotesInTx } from '@/server/merchant-inquiry-patch-events'
import { dispatchQueuedReply, MAYBE_ACCEPTED, replySenderInTx } from '@/server/reply-dispatch'
import type { AdminSession } from '@/server/session'
import { replyMark } from '../lib/reply-seen'
import { hasPendingMark } from './ai-claim-filter'
import { AI_CHECK_KEY, aiCheckItem, recordReplyCheck, replyNeedsAiCheck } from './ai-confirmation'
import { assertClaimed } from './inquiry-claim'
import { newBuyerMessageSql } from './own-inquiry-sql'
import { mayHaveArrived, STUCK } from './reply-order'
import { resendConfig } from './verification-mail'

const IDEMPOTENCY_RE = /^[A-Za-z0-9_.:-]{16,128}$/
const LANGUAGE_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/

export const assignInquirySchema = z.strictObject({
  assigneeId: z.string().refine(isValidUuid).optional(),
  /** a claim from a list that may be old: never take the inquiry from a colleague */
  onlyIfFree: z.boolean().optional(),
  /** the claim is on the way to a quote, which spam and held inquiries do not get */
  forQuote: z.boolean().optional(),
})

export const pendingFieldSchema = z.strictObject({
  key: z.string().trim().min(1).max(80),
  kind: z.enum(['PRICE', 'LEAD_TIME', 'CERTIFICATION', 'OTHER']),
  label: z.string().trim().min(1).max(160),
})

export const saveReplyDraftSchema = z.strictObject({
  language: z.string().regex(LANGUAGE_RE),
  tone: z.enum(['SHORT', 'DETAILED', 'FOLLOW_UP']).optional(),
  subject: z.string().trim().min(1).max(500),
  body: z.string().trim().min(1).max(20_000),
  translation: z.string().trim().min(1).max(40_000).nullable().optional(),
  translationLocale: z.enum(['zh-CN', 'en', 'vi']).nullable().optional(),
  pendingFields: z.array(pendingFieldSchema).max(30),
  /** the member ticked "I have checked prices, terms and certificates" for a model-written reply */
  aiChecked: z.boolean().optional(),
})

export const sendReplyDraftSchema = z.strictObject({
  draftId: z.string().refine(isValidUuid),
  idempotencyKey: z.string().regex(IDEMPOTENCY_RE),
})

export interface MerchantInquiryListItem {
  readonly id: string
  readonly reference: string | null
  readonly buyerName: string | null
  readonly buyerCompany: string | null
  readonly buyerCountry: string | null
  readonly buyerEmail: string | null
  readonly buyerPhone: string | null
  readonly shippingAddress: string | null
  readonly hasShippingAddress?: boolean
  readonly preferredCallTime: string | null
  readonly channel: string
  readonly status: string
  readonly assigneeId: string | null
  readonly assigneeName?: string
  readonly isMine: boolean
  readonly messagePreview: string
  readonly receivedAtIso: string
  readonly piiRedacted: boolean
  /** Set when the buyer's data was erased: nothing can be replied. */
  readonly buyerErased?: boolean
  /** Linked to a saved customer (contact details visible to this role). */
  readonly hasCustomer?: boolean
  /** How this sender is blocked in this workspace, if it is. */
  readonly senderBlock: 'BLOCK_SENDER_EMAIL' | 'BLOCK_SENDER_DOMAIN' | null
  readonly insight: InquiryInsight
  /** D3-11: the buyer wrote by mail and nobody has replied since. */
  readonly newBuyerMessage?: boolean
  /** The reply would reach a buyer who does not write Chinese under a company name in Chinese only. */
  readonly sellerNameMissing?: boolean
  readonly sellerNameSeen?: string
  readonly firstRepliedAtIso?: string | null
  readonly unreplied?: boolean
}

export interface MerchantReplyDraftView {
  readonly id: string
  readonly status: string
  readonly tone: string | null
  readonly language: string
  readonly subject: string | null
  readonly body: string
  readonly translation: string | null
  readonly translationLocale: string | null
  readonly pendingFields: ReadonlyArray<z.infer<typeof pendingFieldSchema>>
  readonly sentVia: string | null
  readonly sentAtIso: string | null
}

export interface MerchantInquiryDetailView {
  readonly inquiry: {
    readonly id: string
    readonly buyerName: string | null
    readonly buyerCompany: string | null
    readonly buyerCountry: string | null
    readonly buyerEmail: string | null
    readonly buyerPhone: string | null
    readonly shippingAddress: string | null
    readonly hasShippingAddress?: boolean
    readonly preferredCallTime: string | null
    readonly channel: string
    readonly status: string
    readonly assigneeId: string | null
    readonly assigneeName: string | null
    readonly contactId: string | null
    readonly message: string
    readonly subject: string | null
    readonly internalNote: string | null
    readonly notes: readonly MerchantInquiryNoteSummary[]
    readonly receivedAtIso: string
    readonly updatedAtIso: string
    readonly piiRedacted: boolean
    readonly buyerErased?: boolean
    readonly formQuantity?: OwnInquiryFormQuantity
    readonly insight: InquiryInsight
    /** The reply would reach a buyer who does not write Chinese under a company name in Chinese only. */
    readonly sellerNameMissing?: boolean
    readonly sellerNameSeen?: string
  }
  readonly draft: MerchantReplyDraftView | null
  readonly thread: readonly InquiryThreadEntry[]
  readonly outboundMessages: ReadonlyArray<{
    readonly id: string
    readonly kind: string
    readonly status: string
    readonly toEmail: string
    readonly subject: string
    readonly createdAtIso: string
    readonly deliveryEnvironment: 'LIVE' | 'SANDBOX_QUEUE'
  }>
}

async function resolveInquiryViewerContext(tx: Parameters<Parameters<Db['asTenant']>[1]>[0]) {
  const res = await tx.query<{
    role: Role
    can_view: boolean
    can_reply: boolean
    sales_own_only: boolean
    tenant_slug: string
    tenant_name: string
    target_markets: string[] | null
  }>(
    `SELECT m.role,
            app_member_can(app_tenant_id(), 'inquiry.view', 'read') AS can_view,
            app_member_can(app_tenant_id(), 'inquiry.reply', 'write') AS can_reply,
            t.sales_sees_own_inquiries_only AS sales_own_only,
            t.slug AS tenant_slug,
            coalesce(t.display_name_zh, t.legal_name) AS tenant_name,
            (SELECT c.target_markets FROM company_profile c WHERE c.tenant_id = t.id) AS target_markets
       FROM membership m
       JOIN tenant t ON t.id = m.tenant_id
      WHERE m.tenant_id = app_tenant_id()
        AND m.user_id = app_user_id()
        AND m.status = 'ACTIVE'
        AND t.status IN ('ONBOARDING', 'ACTIVE')`,
  )
  const row = res.rows[0]
  if (!row?.can_view) {
    throw new AppError('forbidden', 'insufficient permission to access inquiries')
  }
  return {
    role: row.role,
    canReply: row.can_reply,
    ownOnly: row.role === 'SALES' && row.sales_own_only,
    piiRedacted: row.role === 'VIEWER',
    tenantSlug: row.tenant_slug,
    tenantName: row.tenant_name,
    targetMarkets: row.target_markets ?? [],
  }
}

/** As the send does: what the buyer wrote in, else the language stored with the inquiry. */
const writesForeign = (message: string, stored: string | null) => !(detectMessageLanguage(message) ?? stored)?.startsWith('zh')

// The columns the insight is worked out from (D1-09, D1-10).
const INSIGHT_COLUMNS = `language, buyer_time_zone,
              CASE WHEN jsonb_typeof(intake_signals->'requestedQuantity') = 'number' THEN intake_signals->>'requestedQuantity' END AS requested_quantity,
              cardinality(viewed_product_ids) + cardinality(product_ids) > 0 AS product_viewed`

interface InsightRow {
  readonly message: string
  readonly buyer_email: string | null
  readonly buyer_company: string | null
  readonly buyer_country: string | null
  readonly language: string | null
  readonly buyer_time_zone: string | null
  readonly requested_quantity: string | null
  readonly product_viewed: boolean
}

function insightOf(row: InsightRow, ctx: { readonly targetMarkets: readonly string[]; readonly piiRedacted: boolean }): InquiryInsight {
  const insight = deriveInquiryInsight({
    message: row.message,
    buyerEmail: row.buyer_email,
    buyerCompany: row.buyer_company,
    buyerCountry: row.buyer_country,
    language: row.language,
    buyerTimeZone: row.buyer_time_zone,
    requestedQuantity: row.requested_quantity,
    productViewed: row.product_viewed,
    targetMarkets: ctx.targetMarkets,
  })
  if (!ctx.piiRedacted) return insight
  // a read-only role does not see the address, so not its domain either
  return { ...insight, companyWebsite: null, reasons: insight.reasons.map((r) => (r.code === 'business_email' ? { code: r.code } : r)) }
}

/** The inbox tabs, applied in the database when the list holds only the newest inquiries */
export const INQUIRY_GROUPS = {
  new: ['NEW'],
  quoted: ['QUOTED'],
  negotiating: ['NEGOTIATING'],
  won: ['WON'],
  spam: ['SPAM'],
  /** Everything the desktop calls processing: not one of the five above. An inquiry held for review stays here, not in spam */
  processing: ['IN_PROGRESS', 'LOST', 'QUARANTINED'],
  /** The phone's "in progress" tab */
  open: ['IN_PROGRESS', 'QUOTED', 'NEGOTIATING', 'QUARANTINED'],
} as const

/** A tab group, or one stored status by itself; null (every status) for anything else */
function statusesOf(group: string | undefined): string[] | null {
  if (!group) return null
  if (Object.hasOwn(INQUIRY_GROUPS, group)) return [...INQUIRY_GROUPS[group as keyof typeof INQUIRY_GROUPS]]
  return [...inquiryMachine.states, 'QUARANTINED'].includes(group) ? [group] : null
}

/** What the pages show and filter by: an inquiry held for review is not spam */
const SHOWN_STATUS = SHOWN_STATUS_SQL

/** `$2` is the search term (null for all), `$3` whether contact details are hidden from this role */
const INQUIRY_MATCHES = `($2::text IS NULL OR buyer_name ILIKE $2 OR buyer_company ILIKE $2 OR subject ILIKE $2 OR message ILIKE $2 OR receipt_ref ILIKE $2
  OR preferred_call_time ILIKE $2
  OR (NOT $3::boolean AND (buyer_email ILIKE $2 OR shipping_address ILIKE $2))
  OR array_to_string(inquiry.tags, E'\\n') ILIKE $2
  OR EXISTS (SELECT 1 FROM outbound_message o
              WHERE o.tenant_id = inquiry.tenant_id AND o.inquiry_id = inquiry.id AND o.kind = 'REPLY'
                AND (o.subject ILIKE $2 OR o.body_text ILIKE $2))
  OR EXISTS (SELECT 1 FROM inbound_message m
              WHERE m.tenant_id = inquiry.tenant_id AND m.inquiry_id = inquiry.id AND NOT m.automatic
                AND (m.subject ILIKE $2 OR m.body_text ILIKE $2)))`

export interface InquiryInboxTotals {
  readonly total: number
  /** Matches in the requested status group (all matches without one): what the pages run through */
  readonly matched: number
  /** Received in the last seven days */
  readonly recent: number
  readonly statusCounts: Readonly<Record<'NEW' | 'QUOTED' | 'NEGOTIATING' | 'WON' | 'SPAM', number>>
}

/** One page, newest first; `search` looks through all of them. The counts cover every match, not only the listed ones. */
export async function listMerchantInboxInquiries(
  db: Db,
  session: AdminSession,
  search?: string,
  group?: string,
  page = 1,
  /**
   * Narrows everything, the totals too: `true` to inquiries with no first reply that are still new or in progress,
   * `'new-messages'` to those, not spam, where the buyer wrote after the last reply
   */
  narrow: boolean | 'new-messages' = false,
): Promise<
  { readonly items: readonly MerchantInquiryListItem[]; readonly counts?: { readonly unreplied: number; readonly last7Days: number } } & InquiryInboxTotals
> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const ctx = await resolveInquiryViewerContext(tx)

    const matching = [likeTerm(search), ctx.piiRedacted]
    const asked = group?.trim().toLowerCase()
    const newOnly = narrow === 'new-messages' || asked === 'new-messages'
    const unanswered = narrow === true
    const unrepliedOnly = unanswered || asked === 'unreplied'
    const groupStatuses = unrepliedOnly || asked === 'new-messages' ? null : statusesOf(group)
    const newOnlySql = `(status <> 'SPAM' AND ${newBuyerMessageSql('inquiry')})`
    const rowsRes = await tx.query<
      {
        id: string
        receipt_ref: string | null
        buyer_name: string | null
        buyer_company: string | null
        buyer_country: string | null
        buyer_email: string | null
        buyer_phone: string | null
        shipping_address: string | null
        preferred_call_time: string | null
        channel: string
        raw_status: string
        status: string
        assignee_id: string | null
        assignee_name: string | null
        contact_id: string | null
        message: string
        received_at: Date
        first_replied_at: Date | null
        sender_block: 'BLOCK_SENDER_EMAIL' | 'BLOCK_SENDER_DOMAIN' | null
        new_buyer_message: boolean
      } & InsightRow
    >(
      `SELECT id,
              receipt_ref,
              ${INSIGHT_COLUMNS},
              buyer_name,
              buyer_company,
              buyer_country::text AS buyer_country,
              buyer_email,
              buyer_phone,
              shipping_address,
              preferred_call_time,
              channel,
              inquiry.status AS raw_status,
              ${SHOWN_STATUS} AS status,
              assignee_id,
              (SELECT coalesce(nullif(btrim(u.display_name), ''), split_part(u.email, '@', 1)) FROM user_account u WHERE u.id = inquiry.assignee_id) AS assignee_name,
              contact_id,
              message,
              received_at,
              first_replied_at,
              (SELECT 'BLOCK_SENDER_' || b.kind
                 FROM inquiry_sender_block b
                WHERE b.tenant_id = inquiry.tenant_id
                  AND ((b.kind = 'EMAIL' AND b.value = lower(btrim(inquiry.buyer_email)))
                    OR (b.kind = 'DOMAIN' AND b.value = split_part(lower(btrim(inquiry.buyer_email)), '@', 2)))
                ORDER BY b.kind DESC LIMIT 1) AS sender_block,
              ${newBuyerMessageSql('inquiry')} AS new_buyer_message
         FROM inquiry
        WHERE tenant_id = app_tenant_id()
          AND is_test = false
          AND ($1::boolean = false OR assignee_id = app_user_id())
          AND ${INQUIRY_MATCHES}
          AND ($4::text[] IS NULL OR ${SHOWN_STATUS} = ANY($4))
          AND (NOT $5::boolean OR (first_replied_at IS NULL AND status IN ('NEW', 'IN_PROGRESS')))
          AND (NOT $8::boolean OR ${newOnlySql})
        ORDER BY received_at DESC, id DESC
        LIMIT $6 OFFSET $7`,
      [ctx.ownOnly, ...matching, groupStatuses, unrepliedOnly, LIST_PAGE_SIZE, (page - 1) * LIST_PAGE_SIZE, newOnly],
    )
    // #24：首页数字数整张表，不受上面列表 100 条的限制，垃圾询盘不算。
    const counted = await tx.query<{ unreplied: number; last7Days: number }>(
      `SELECT count(*) FILTER (WHERE first_replied_at IS NULL AND status IN ('NEW', 'IN_PROGRESS'))::int AS unreplied,
              count(*) FILTER (WHERE status <> 'SPAM' AND received_at >= now() - interval '7 days')::int AS "last7Days"
         FROM inquiry
        WHERE tenant_id = app_tenant_id() AND is_test = false AND ($1::boolean = false OR assignee_id = app_user_id())`,
      [ctx.ownOnly],
    )

    // Counted apart from the listed rows, so the figures cover every match
    const countRes = await tx.query<{
      total: number
      matched: number
      recent: number
      NEW: number
      QUOTED: number
      NEGOTIATING: number
      WON: number
      SPAM: number
    }>(
      `SELECT count(*)::int AS total,
              (count(*) FILTER (
                WHERE ($4::text[] IS NULL OR ${SHOWN_STATUS} = ANY($4))
                  AND (NOT $5::boolean OR (first_replied_at IS NULL AND status IN ('NEW', 'IN_PROGRESS')))
              ))::int AS matched,
              (count(*) FILTER (WHERE received_at >= now() - interval '7 days'))::int AS recent,
              (count(*) FILTER (WHERE status = 'NEW'))::int AS "NEW",
              (count(*) FILTER (WHERE status = 'QUOTED'))::int AS "QUOTED",
              (count(*) FILTER (WHERE status = 'NEGOTIATING'))::int AS "NEGOTIATING",
              (count(*) FILTER (WHERE status = 'WON'))::int AS "WON",
              (count(*) FILTER (WHERE ${SHOWN_STATUS} = 'SPAM'))::int AS "SPAM"
         FROM inquiry
        WHERE tenant_id = app_tenant_id() AND is_test = false AND ($1::boolean = false OR assignee_id = app_user_id())
          AND ${INQUIRY_MATCHES}
          AND (NOT $6::boolean OR (first_replied_at IS NULL AND status IN ('NEW', 'IN_PROGRESS')))
          AND (NOT $7::boolean OR ${newOnlySql})`,
      [ctx.ownOnly, ...matching, groupStatuses, unrepliedOnly, unanswered, newOnly],
    )
    const { total = 0, matched = 0, recent = 0, ...statusCounts } = countRes.rows[0] ?? {}
    const chineseName = await chineseNameAbroad(tx)

    return {
      ...(counted.rows[0] ? { counts: counted.rows[0] } : {}),
      total,
      matched,
      recent,
      statusCounts: statusCounts as InquiryInboxTotals['statusCounts'],
      items: rowsRes.rows.map((r) => ({
        id: r.id,
        reference: r.receipt_ref,
        buyerName: r.buyer_name,
        buyerCompany: r.buyer_company,
        buyerCountry: r.buyer_country?.trim() ?? null,
        buyerEmail: ctx.piiRedacted ? null : r.buyer_email,
        buyerPhone: ctx.piiRedacted ? null : r.buyer_phone,
        shippingAddress: ctx.piiRedacted ? null : r.shipping_address,
        ...(r.shipping_address ? { hasShippingAddress: true } : {}),
        preferredCallTime: r.preferred_call_time,
        channel: r.channel,
        status: r.status,
        assigneeId: r.assignee_id,
        ...(r.assignee_name ? { assigneeName: r.assignee_name } : {}),
        isMine: r.assignee_id === session.userId,
        messagePreview: r.message.slice(0, 200),
        receivedAtIso: r.received_at.toISOString(),
        firstRepliedAtIso: r.first_replied_at ? r.first_replied_at.toISOString() : null,
        unreplied: r.first_replied_at === null && (r.raw_status === 'NEW' || r.raw_status === 'IN_PROGRESS'),
        piiRedacted: ctx.piiRedacted,
        ...(isErasedBuyer(r) ? { buyerErased: true } : {}),
        ...(r.contact_id && !ctx.piiRedacted ? { hasCustomer: true } : {}),
        senderBlock: r.sender_block,
        insight: insightOf(r, ctx),
        newBuyerMessage: r.new_buyer_message,
        ...(chineseName && writesForeign(r.message, r.language) ? { sellerNameMissing: true, sellerNameSeen: chineseName } : {}),
      })),
    }
  })
}

export async function readMerchantInquiryDetail(db: Db, session: AdminSession, inquiryId: string): Promise<MerchantInquiryDetailView> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const ctx = await resolveInquiryViewerContext(tx)

    const inqRes = await tx.query<
      {
        id: string
        buyer_name: string | null
        buyer_company: string | null
        buyer_country: string | null
        buyer_email: string | null
        buyer_phone: string | null
        shipping_address: string | null
        preferred_call_time: string | null
        channel: string
        status: string
        assignee_id: string | null
        assignee_name: string | null
        contact_id: string | null
        message: string
        subject: string | null
        received_at: Date
        updated_at: Date
        intake_entry_kind: string | null
        intake_requested_quantity_text: string | null
        is_unbound: boolean
      } & InsightRow
    >(
      `SELECT id,
              ${INSIGHT_COLUMNS},
              buyer_name,
              buyer_company,
              buyer_country::text AS buyer_country,
              buyer_email,
              buyer_phone,
              shipping_address,
              preferred_call_time,
              channel,
              ${SHOWN_STATUS} AS status,
              assignee_id,
              (SELECT coalesce(nullif(btrim(u.display_name), ''), split_part(u.email, '@', 1)) FROM user_account u WHERE u.id = inquiry.assignee_id) AS assignee_name,
              contact_id,
              message,
              subject,
              received_at,
              updated_at,
              intake_signals->>'entryKind' AS intake_entry_kind,
              CASE
                WHEN jsonb_typeof(intake_signals->'requestedQuantity') = 'number'
                THEN intake_signals->>'requestedQuantity'
                ELSE NULL
              END AS intake_requested_quantity_text,
              (
                COALESCE(cardinality(viewed_product_ids), 0) = 0
                AND COALESCE(cardinality(product_ids), 0) = 0
                AND NOT EXISTS (
                  SELECT 1
                    FROM inquiry_item it
                   WHERE it.tenant_id = inquiry.tenant_id
                     AND it.inquiry_id = inquiry.id
                )
              ) AS is_unbound
         FROM inquiry
        WHERE tenant_id = app_tenant_id()
          AND id = $1::uuid
          AND is_test = false
          AND ($2::boolean = false OR assignee_id = app_user_id())`,
      [inquiryId, ctx.ownOnly],
    )
    const inq = inqRes.rows[0]
    if (!inq) throw new AppError('not_found', 'inquiry not found')

    const formQuantity = extractUnboundContactFormQuantity({
      channel: inq.channel,
      status: inq.status,
      isTest: false,
      intakeEntryKind: inq.intake_entry_kind,
      intakeRequestedQuantityText: inq.intake_requested_quantity_text,
      isUnbound: inq.is_unbound,
    })

    const notes = await readInquiryNotesInTx(tx, inquiryId, ctx.piiRedacted)

    const draftRes = await tx.query<{
      id: string
      status: string
      tone: string | null
      language: string
      subject: string | null
      body: string
      translation: string | null
      translation_locale: string | null
      pending_fields: unknown
      sent_via: string | null
      sent_at: Date | null
    }>(
      `SELECT id, status, tone, language, subject, body, translation, translation_locale, pending_fields, sent_via, sent_at
         FROM reply_draft
        WHERE tenant_id = app_tenant_id() AND inquiry_id = $1::uuid
        ORDER BY (status = 'DRAFT') DESC, updated_at DESC, created_at DESC
        LIMIT 1`,
      [inquiryId],
    )
    const d = draftRes.rows[0]
    const parsedPending = d && Array.isArray(d.pending_fields) ? z.array(pendingFieldSchema).safeParse(d.pending_fields) : null

    const outRes = await tx.query<{
      provider: string | null
      id: string
      kind: string
      status: string
      to_email: string
      subject: string
      created_at: Date
    }>(
      `SELECT provider, id, kind, status, to_email, subject, created_at
         FROM outbound_message
        WHERE tenant_id = app_tenant_id() AND inquiry_id = $1::uuid AND kind <> 'FORWARD'
        ORDER BY created_at DESC`,
      [inquiryId],
    )

    const sellerNameSeen = writesForeign(inq.message, inq.language) ? await chineseNameAbroad(tx) : undefined

    const thread = await readInquiryThreadInTx(tx, { id: inq.id, message: inq.message, receivedAt: inq.received_at }, ctx.piiRedacted)

    return {
      thread,
      inquiry: {
        id: inq.id,
        buyerName: inq.buyer_name,
        buyerCompany: inq.buyer_company,
        buyerCountry: inq.buyer_country?.trim() ?? null,
        buyerEmail: ctx.piiRedacted ? null : inq.buyer_email,
        buyerPhone: ctx.piiRedacted ? null : inq.buyer_phone,
        shippingAddress: ctx.piiRedacted ? null : inq.shipping_address,
        ...(inq.shipping_address ? { hasShippingAddress: true } : {}),
        preferredCallTime: inq.preferred_call_time,
        channel: inq.channel,
        status: inq.status,
        assigneeId: inq.assignee_id,
        assigneeName: inq.assignee_name,
        contactId: ctx.piiRedacted ? null : inq.contact_id,
        message: inq.message,
        // the buyer's own words: withheld from those who do not see contact details
        subject: ctx.piiRedacted ? null : inq.subject,
        internalNote: notes[0]?.body ?? null,
        notes,
        receivedAtIso: inq.received_at.toISOString(),
        updatedAtIso: inq.updated_at.toISOString(),
        piiRedacted: ctx.piiRedacted,
        ...(isErasedBuyer(inq) ? { buyerErased: true } : {}),
        ...(formQuantity ? { formQuantity } : {}),
        insight: insightOf(inq, ctx),
        ...(sellerNameSeen ? { sellerNameMissing: true, sellerNameSeen } : {}),
      },
      // Reply text can carry the buyer's contact details, so roles that see those redacted get no draft.
      draft:
        d && !ctx.piiRedacted
          ? {
              id: d.id,
              status: d.status,
              tone: d.tone,
              language: d.language,
              subject: d.subject,
              body: d.body,
              translation: d.translation,
              translationLocale: d.translation_locale,
              pendingFields: parsedPending?.success ? parsedPending.data : [],
              sentVia: d.sent_via,
              sentAtIso: d.sent_at ? d.sent_at.toISOString() : null,
            }
          : null,
      outboundMessages: outRes.rows.map((o) => ({
        id: o.id,
        kind: o.kind,
        status: o.status,
        toEmail: ctx.piiRedacted ? '***' : o.to_email,
        subject: o.subject,
        createdAtIso: o.created_at.toISOString(),
        deliveryEnvironment: o.provider ? 'LIVE' : 'SANDBOX_QUEUE',
      })),
    }
  })
}

export async function assignMerchantInquiry(
  db: Db,
  session: AdminSession,
  inquiryId: string,
  input: z.infer<typeof assignInquirySchema>,
): Promise<{ readonly inquiry: { readonly id: string; readonly assigneeId: string; readonly assigneeName: string | null; readonly status: string } }> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const ctx = await resolveInquiryViewerContext(tx)
    if (!ctx.canReply) throw new AppError('forbidden', 'insufficient permission to assign inquiry')

    const targetAssignee = input.assigneeId ?? session.userId
    if (targetAssignee !== session.userId && ctx.role !== 'OWNER' && ctx.role !== 'ADMIN') {
      throw new AppError('forbidden', 'only OWNER or ADMIN can assign inquiries to other members')
    }

    // a colleague must be able to open and answer the inquiry: the same roles website inquiries are assigned to
    const memberCheck = await tx.query(
      `SELECT 1 FROM membership WHERE tenant_id = app_tenant_id() AND user_id = $1::uuid AND status = 'ACTIVE'
          AND (user_id = $2::uuid OR role IN ('OWNER', 'ADMIN', 'SALES'))`,
      [targetAssignee, session.userId],
    )
    if (!memberCheck.rows.length) throw new AppError('not_found', 'assignee member not found')

    const inqRes = await tx.query<{ id: string; status: string; assignee_id: string | null; held_for_review: boolean }>(
      `SELECT id, status, assignee_id, held_for_review FROM inquiry WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND is_test = false FOR UPDATE`,
      [inquiryId],
    )
    const cur = inqRes.rows[0]
    if (!cur) throw new AppError('not_found', 'inquiry not found')
    if (ctx.ownOnly && cur.assignee_id !== session.userId) throw new AppError('not_found', 'inquiry not found')

    if (input.onlyIfFree && cur.assignee_id && cur.assignee_id !== session.userId)
      throw new AppError('conflict', 'inquiry is assigned to someone else', { reason: 'assigned_elsewhere' })
    if (input.forQuote && (cur.status === 'SPAM' || cur.held_for_review))
      throw new AppError('conflict', 'inquiry is in spam or under review', { reason: 'not_claimable' })

    const nextStatus = cur.status === 'NEW' ? 'IN_PROGRESS' : cur.status
    await tx.query(`UPDATE inquiry SET assignee_id = $2::uuid, status = $3 WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [
      inquiryId,
      targetAssignee,
      nextStatus,
    ])

    await tx.query(
      `INSERT INTO inquiry_event (tenant_id, inquiry_id, actor_type, actor_id, type, payload)
       VALUES (app_tenant_id(), $1::uuid, 'USER', app_user_id(), 'ASSIGN', jsonb_build_object('assigneeId', $2::text))`,
      [inquiryId, targetAssignee],
    )

    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES (app_tenant_id(), 'USER', app_user_id(), 'inquiry.assign', 'INQUIRY', $1::uuid, jsonb_build_object('assigneeId', $2::text))`,
      [inquiryId, targetAssignee],
    )

    const named = await tx.query<{ name: string | null }>(
      `SELECT (SELECT coalesce(nullif(btrim(u.display_name), ''), split_part(u.email, '@', 1)) FROM user_account u WHERE u.id = $1::uuid) AS name`,
      [targetAssignee],
    )
    return { inquiry: { id: inquiryId, assigneeId: targetAssignee, assigneeName: named.rows[0]?.name ?? null, status: nextStatus } }
  })
}

/** The database does not show a restricted member a colleague's inquiry, so ask whether there is one. */
async function isHiddenInquiry(tx: Tx, inquiryId: string): Promise<boolean> {
  const res = await tx.query<{ found: boolean }>('SELECT d4_inquiry_is_in_workspace($1::uuid) AS found', [inquiryId])
  return res.rows[0]?.found === true
}

export async function saveMerchantInquiryReplyDraft(
  db: Db,
  session: AdminSession,
  inquiryId: string,
  input: z.infer<typeof saveReplyDraftSchema>,
  seen?: string,
): Promise<{ readonly draft: MerchantReplyDraftView }> {
  const hasTranslation = input.translation !== undefined && input.translation !== null
  const hasTranslationLocale = input.translationLocale !== undefined && input.translationLocale !== null
  if (hasTranslation !== hasTranslationLocale) {
    throw new AppError('invalid_input', 'translation and translationLocale must both be set or both be null')
  }

  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const ctx = await resolveInquiryViewerContext(tx)
    if (!ctx.canReply) throw new AppError('forbidden', 'insufficient permission to draft inquiry reply')

    const inqRes = await tx.query<{
      id: string
      assignee_id: string | null
      message: string
      buyer_name: string | null
      buyer_company: string | null
      buyer_email: string | null
      buyer_phone: string | null
      shipping_address: string | null
    }>(
      `SELECT id, assignee_id, message, buyer_name, buyer_company, buyer_email, buyer_phone, shipping_address
         FROM inquiry WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND is_test = false FOR UPDATE`,
      [inquiryId],
    )
    const inq = inqRes.rows[0]
    if (ctx.ownOnly && (inq ? inq.assignee_id !== session.userId : await isHiddenInquiry(tx, inquiryId))) {
      throw new AppError('forbidden', 'inquiry is not assigned to current sales member')
    }
    if (!inq) throw new AppError('not_found', 'inquiry not found')
    if (isErasedBuyer(inq)) throw new AppError('precondition_failed', "the buyer's data was erased", { reason: BUYER_ERASED })
    await assertClaimed(tx, inquiryId)

    const existingDraft = await tx.query<{ id: string; subject: string | null; body: string; pending_fields: unknown }>(
      `SELECT id, subject, body, pending_fields FROM reply_draft WHERE tenant_id = app_tenant_id() AND inquiry_id = $1::uuid AND status = 'DRAFT' ORDER BY updated_at DESC LIMIT 1 FOR UPDATE`,
      [inquiryId],
    )

    const current = existingDraft.rows[0]
    // `seen` is the mark of the reply the member had in front of them; a repeat of a save that already landed is no change
    if (seen !== undefined && seen !== replyMark(current) && replyMark(input) !== replyMark(current)) {
      throw new AppError('conflict', 'the reply was changed meanwhile', { reason: 'draft_changed' })
    }

    let draftId = current?.id ?? ''
    const tone = input.tone ?? 'DETAILED'
    // a model-drafted reply stays unsendable until the member says they checked it: leaving the item out is not saying so
    const pendingFields = input.pendingFields.filter((f) => f.key !== AI_CHECK_KEY)
    // only the member's tick lifts the item: not leaving it out, and not another reply going out in between
    const flagged =
      pendingFields.length < input.pendingFields.length ||
      (Array.isArray(current?.pending_fields) && current.pending_fields.some((f) => (f as { key?: unknown })?.key === AI_CHECK_KEY))
    if (!input.aiChecked && (flagged || (await replyNeedsAiCheck(tx, inquiryId)))) pendingFields.unshift(aiCheckItem(input.translationLocale))
    const pendingJson = JSON.stringify(pendingFields)
    if (input.aiChecked) await recordReplyCheck(tx, session.userId, inquiryId)

    if (draftId) {
      await tx.query(
        `UPDATE reply_draft
            SET tone = $2,
                language = $3,
                subject = $4,
                body = $5,
                translation = $6,
                translation_locale = $7,
                pending_fields = $8::jsonb
          WHERE tenant_id = app_tenant_id() AND id = $1::uuid`,
        [draftId, tone, input.language, input.subject, input.body, input.translation ?? null, input.translationLocale ?? null, pendingJson],
      )
    } else {
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO reply_draft (
           tenant_id, inquiry_id, author_type, tone, language, subject, body, translation, translation_locale, pending_fields, created_by
         ) VALUES (
           app_tenant_id(), $1::uuid, 'USER', $2, $3, $4, $5, $6, $7, $8::jsonb, app_user_id()
         ) RETURNING id`,
        [inquiryId, tone, input.language, input.subject, input.body, input.translation ?? null, input.translationLocale ?? null, pendingJson],
      )
      draftId = ins.rows[0]?.id ?? ''
    }

    return {
      draft: {
        id: draftId,
        status: 'DRAFT',
        tone,
        language: input.language,
        subject: input.subject,
        body: input.body,
        translation: input.translation ?? null,
        translationLocale: input.translationLocale ?? null,
        pendingFields,
        sentVia: null,
        sentAtIso: null,
      },
    }
  })
}

export const NEWER_REPLY = 'newer_reply_sent'

/** the latest reply the buyer may have that was made after `seenId` ('none': the member saw no reply) */
async function newerReplyInTx(tx: Tx, inquiryId: string, seenId: string) {
  const { rows } = await tx.query<{
    id: string
    status: string
    failure_reason: string | null
    provider: string | null
    body_text: string
    created_at: Date
    stuck: boolean
  }>(
    `SELECT id, status, failure_reason, provider, body_text, created_at, ${STUCK} AS stuck
       FROM outbound_message
      WHERE tenant_id = app_tenant_id() AND inquiry_id = $1::uuid AND kind = 'REPLY'
        AND created_at > coalesce((SELECT s.created_at FROM outbound_message s
                                    WHERE s.tenant_id = app_tenant_id() AND s.inquiry_id = $1::uuid AND s.id::text = $2), '-infinity')
      ORDER BY created_at DESC, id DESC`,
    [inquiryId, seenId],
  )
  const mail = resendConfig() !== null
  const newer = rows.find((r) => mayHaveArrived({ ...r, failureReason: r.failure_reason, stuck: mail && r.stuck }))
  return newer && { id: newer.id, body: newer.body_text, sentAtIso: new Date(newer.created_at).toISOString() }
}

export async function approveAndSendMerchantInquiryReply(
  db: Db,
  session: AdminSession,
  inquiryId: string,
  input: z.infer<typeof sendReplyDraftSchema>,
  seen?: string,
  lastReply?: string,
): Promise<{
  readonly outboundMessage: {
    readonly id: string
    readonly status: string
    readonly deliveryEnvironment: 'LIVE' | 'SANDBOX_QUEUE'
    readonly failureReason?: string | null
    readonly toEmail: string
  }
  readonly draft: {
    readonly id: string
    readonly status: string
    readonly sentVia: string
  }
}> {
  const queued = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const ctx = await resolveInquiryViewerContext(tx)
    if (!ctx.canReply) throw new AppError('forbidden', 'insufficient permission to send inquiry reply')

    const inqRes = await tx.query<{
      id: string
      buyer_email: string | null
      status: string
      assignee_id: string | null
      message: string
      buyer_name: string | null
      buyer_company: string | null
      buyer_phone: string | null
      shipping_address: string | null
      language: string | null
    }>(
      `SELECT id, buyer_email, status, assignee_id, message, buyer_name, buyer_company, buyer_phone, shipping_address, language
         FROM inquiry
        WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND is_test = false
        FOR UPDATE`,
      [inquiryId],
    )
    const inq = inqRes.rows[0]
    if (ctx.ownOnly && (inq ? inq.assignee_id !== session.userId : await isHiddenInquiry(tx, inquiryId))) {
      throw new AppError('forbidden', 'inquiry is not assigned to current sales member')
    }
    if (!inq) throw new AppError('not_found', 'inquiry not found')
    if (isErasedBuyer(inq)) throw new AppError('precondition_failed', "the buyer's data was erased", { reason: BUYER_ERASED })
    await assertClaimed(tx, inquiryId)
    const buyerEmail = inq.buyer_email?.trim().toLowerCase() ?? ''
    if (!buyerEmail || !/^[^@\s]+@[^@\s]+$/.test(buyerEmail)) {
      throw new AppError('precondition_failed', 'inquiry does not have a valid buyer email')
    }

    const draftRes = await tx.query<{
      id: string
      status: string
      subject: string | null
      body: string
      pending_fields: unknown
    }>(
      `SELECT id, status, subject, body, pending_fields
         FROM reply_draft
        WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND inquiry_id = $2::uuid
        FOR UPDATE`,
      [input.draftId, inquiryId],
    )
    const draft = draftRes.rows[0]
    if (!draft) throw new AppError('not_found', 'reply draft not found')
    if (draft.status !== 'DRAFT') throw new AppError('conflict', 'reply draft has already been sent or discarded')
    // `seen` is the mark of the reply on the sender's screen: a colleague's save since then is not sent in their name
    if (seen !== undefined && seen !== replyMark(draft)) {
      throw new AppError('conflict', 'the reply was changed meanwhile', { reason: 'draft_changed' })
    }
    if (Array.isArray(draft.pending_fields) && draft.pending_fields.length > 0) {
      throw new AppError('conflict', 'unresolved pending commercial fields must be completed before sending')
    }
    // whatever was ticked or cleared, a placeholder never reaches a buyer
    if (hasPendingMark(`${draft.subject ?? ''}\n${draft.body}`)) {
      throw new AppError('conflict', 'the reply still holds a [TBD] placeholder', { reason: 'reply_has_placeholder' })
    }
    // a reply went to the buyer after the last one this member saw: they read it first, then may send on purpose
    if (lastReply !== undefined) {
      const newer = await newerReplyInTx(tx, inquiryId, lastReply)
      if (newer) throw new AppError('conflict', 'a newer reply has gone to the buyer', { reason: NEWER_REPLY, newer })
    }

    const safeSlug = ctx.tenantSlug.replace(/[^a-z0-9-]/gi, '').toLowerCase() || 'merchant'
    const sender = await replySenderInTx(tx, `inquiries@${safeSlug}.platform-mail.example`)
    const subject = draft.subject?.trim() || 'Inquiry Reply'
    // the buyer keeps seeing the sender name of the confirmation they got (D1-08), e.g. the legal name for an English buyer
    const receipt = await tx.query<{ from_name: string | null }>(
      `SELECT from_name FROM outbound_message WHERE tenant_id = app_tenant_id() AND inquiry_id = $1::uuid AND kind = 'RECEIPT'`,
      [inquiryId],
    )
    // the name the conversation started with stays, unless it is Chinese to a buyer who writes another language and another
    // one is saved now. Without a confirmation and no sign of the language, the buyer counts as not Chinese.
    const written = detectMessageLanguage(inq.message) ?? inq.language
    const foreign = written ? !written.startsWith('zh') : !receipt.rows[0]
    const started = receipt.rows[0]?.from_name ?? ctx.tenantName
    const fromName = (foreign && /\p{Script=Han}/u.test(started) && (await sellerNameInTx(tx, 'en')).name) || started
    // D3-11: with inbound mail configured the database makes this inquiry's own address the reply-to
    const inboundDomain = process.env.INBOUND_MAIL_DOMAIN?.trim()
    if (inboundDomain && process.env.RESEND_API_KEY?.trim()) {
      await tx.query(`SELECT set_config('app.inbound_mail_domain', $1, true)`, [inboundDomain])
    }

    // The newest identical mail failed without saying it was refused: queue this one as its resend, so the provider gets the
    // first mail's key again and does not deliver it twice.
    const lost = await tx.query<{ id: string }>(
      `SELECT id FROM (
         SELECT id, status, failure_reason FROM outbound_message
          WHERE tenant_id = app_tenant_id() AND inquiry_id = $1::uuid AND kind = 'REPLY' AND to_email = $2 AND subject = $3 AND body_text = $4
          ORDER BY created_at DESC, id DESC LIMIT 1) last
        WHERE status = 'FAILED' AND failure_reason ~ $5`,
      [inquiryId, buyerEmail, subject, draft.body, MAYBE_ACCEPTED],
    )
    const idempotencyKey = lost.rows[0] ? `resend:${lost.rows[0].id}` : input.idempotencyKey

    // 注意：0540 对 app_user 的 outbound_message 仅授予指定列 INSERT（不含 status），由数据库 DEFAULT 'QUEUED' 与触发器盖章
    let outboundId = ''
    try {
      const outIns = await tx.query<{ id: string }>(
        `INSERT INTO outbound_message (
           tenant_id, inquiry_id, reply_draft_id, kind, from_email, from_name, to_email,
           subject, body_text, idempotency_key, approved_by, approved_at, reply_to_email
         ) VALUES (
           app_tenant_id(), $1::uuid, $2::uuid, 'REPLY', $3, $4, $5,
           $6, $7, $8, app_user_id(), now(), $9
         ) RETURNING id`,
        [inquiryId, draft.id, sender.fromEmail, fromName.slice(0, 120), buyerEmail, subject, draft.body, idempotencyKey, sender.replyToEmail],
      )
      outboundId = outIns.rows[0]?.id ?? ''
    } catch (err) {
      const msg = (err as { message?: string } | null)?.message ?? ''
      // the trigger of migration 1400 names the list entry: 收件人在不再发送名单里（HARD_BOUNCE）
      const listed = msg.match(/不再发送名单里（(\w+)）/)?.[1]
      // the daily limit (migration 1209) also says 代发已暂停, so it is read first
      const overLimit = msg.includes('每日代发上限')
      // the same trigger refuses while platform sending is paused for this workspace
      const paused = !overLimit && msg.includes('代发已暂停')
      if ((err as { code?: string } | null)?.code === '23505' || listed || paused) {
        const reason = listed ? `suppressed:${listed.toLowerCase()}` : overLimit ? 'daily_limit' : paused ? 'sending_paused' : null
        const details = reason ? { reason } : undefined
        throw new AppError('conflict', msg || 'reply already queued or blocked by suppression list', details)
      }
      throw err
    }

    await tx.query(
      `INSERT INTO inquiry_event (tenant_id, inquiry_id, actor_type, actor_id, type, payload)
       VALUES (
         app_tenant_id(),
         $1::uuid,
         'USER',
         app_user_id(),
         'REPLY_SENT',
         jsonb_build_object('outboundMessageId', $2::text, 'replyDraftId', $3::text, 'mode', 'SANDBOX_QUEUE')
       )`,
      [inquiryId, outboundId, draft.id],
    )

    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES (
         app_tenant_id(),
         'USER',
         app_user_id(),
         'inquiry.reply_send',
         'OUTBOUND_MESSAGE',
         $1::uuid,
         jsonb_build_object('inquiryId', $2::text, 'draftId', $3::text)
       )`,
      [outboundId, inquiryId, draft.id],
    )

    const outRead = await tx.query<{ status: string }>(`SELECT status FROM outbound_message WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [outboundId])
    const draftRead = await tx.query<{ status: string; sent_via: string | null }>(
      `SELECT status, sent_via FROM reply_draft WHERE tenant_id = app_tenant_id() AND id = $1::uuid`,
      [draft.id],
    )

    return {
      outboundMessage: {
        id: outboundId,
        status: outRead.rows[0]?.status ?? 'QUEUED',
        deliveryEnvironment: 'SANDBOX_QUEUE',
        toEmail: buyerEmail,
      },
      draft: {
        id: draft.id,
        status: draftRead.rows[0]?.status ?? 'SENT',
        sentVia: draftRead.rows[0]?.sent_via ?? 'PLATFORM',
      },
    }
  })

  const delivery = await dispatchQueuedReply(db, session, queued.outboundMessage.id)
  return { ...queued, outboundMessage: { ...queued.outboundMessage, ...delivery } }
}
