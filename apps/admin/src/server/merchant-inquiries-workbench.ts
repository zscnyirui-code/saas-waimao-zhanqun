// Slice 4（D2 询盘收件箱 + D3 受控双语回复工作台）：
// 在 DB_ENTRY=admin（app_user）成员事务内执行：
//   - 按 PERMISSION_MATRIX 的 inquiry.view / inquiry.reply 执行权限、SALES 仅看本人开关与 VIEWER 联系方式脱敏；
//   - 认领/指派询盘（NEW -> IN_PROGRESS）；
//   - 保存受控双语回复草稿（严禁自动代填价格/交期/认证承诺，保留 pending_fields）；
//   - 人工批准发送：存在 pending_fields 时以 409 拒绝；全部填清后按列授权写入 outbound_message（默认 QUEUED），
//     由数据库触发器同步标记 reply_draft 为 SENT（PLATFORM），并如实返回 SANDBOX_QUEUE（未接外部真实发信通道）。
import { AppError, type Role } from '@platform/core'
import { deriveInquiryInsight, type InquiryInsight } from '@platform/crm-inquiries/inquiry-insight'
import type { Db } from '@platform/db'
import { extractUnboundContactFormQuantity, type OwnInquiryFormQuantity } from '@platform/db-repositories/own-inquiry-message'
import { z } from 'zod'
import { isValidUuid } from '@/server/api-http'
import { type MerchantInquiryNoteSummary, readInquiryNotesInTx } from '@/server/merchant-inquiry-patch-events'
import { dispatchQueuedReply, replySenderInTx } from '@/server/reply-dispatch'
import { hasOpenMark } from '@/server/reply-handoff'
import { answerSql, assertDraftSeenInTx, draftOutcome, draftVersion, maybeSent, replyRefused, type VersionedDraftRow } from '@/server/reply-version'
import type { AdminSession } from '@/server/session'

const IDEMPOTENCY_RE = /^[A-Za-z0-9_.:-]{16,128}$/
const LANGUAGE_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/

export const assignInquirySchema = z.strictObject({
  assigneeId: z.string().refine(isValidUuid).optional(),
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
  // the reply version the page showed; null when it showed none
  version: z.string().max(80).nullable().optional(),
})

export const sendReplyDraftSchema = z.strictObject({
  draftId: z.string().refine(isValidUuid),
  idempotencyKey: z.string().regex(IDEMPOTENCY_RE),
  version: z.string().max(80).nullable().optional(),
})

export interface MerchantInquiryListItem {
  readonly id: string
  readonly buyerName: string | null
  readonly buyerCompany: string | null
  readonly buyerCountry: string | null
  readonly buyerEmail: string | null
  readonly buyerPhone: string | null
  readonly channel: string
  readonly status: string
  readonly assigneeId: string | null
  readonly isMine: boolean
  readonly messagePreview: string
  readonly receivedAtIso: string
  readonly piiRedacted: boolean
  /** How this sender is blocked in this workspace, if it is. */
  readonly senderBlock: 'BLOCK_SENDER_EMAIL' | 'BLOCK_SENDER_DOMAIN' | null
  readonly insight: InquiryInsight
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
  readonly version?: string
  readonly maybeSent?: boolean
}

export interface MerchantInquiryDetailView {
  readonly inquiry: {
    readonly id: string
    readonly buyerName: string | null
    readonly buyerCompany: string | null
    readonly buyerCountry: string | null
    readonly buyerEmail: string | null
    readonly buyerPhone: string | null
    readonly channel: string
    readonly status: string
    readonly assigneeId: string | null
    readonly contactId: string | null
    readonly message: string
    readonly internalNote: string | null
    readonly notes: readonly MerchantInquiryNoteSummary[]
    readonly receivedAtIso: string
    readonly updatedAtIso: string
    readonly piiRedacted: boolean
    readonly formQuantity?: OwnInquiryFormQuantity
    readonly insight: InquiryInsight
  }
  readonly draft: MerchantReplyDraftView | null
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

export async function listMerchantInboxInquiries(
  db: Db,
  session: AdminSession,
  filter?: { readonly status: string; readonly after: { readonly at: string; readonly id: string } | null },
): Promise<{ readonly items: readonly MerchantInquiryListItem[]; readonly nextCursor?: string | null }> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const ctx = await resolveInquiryViewerContext(tx)

    const rowsRes = await tx.query<
      {
        id: string
        buyer_name: string | null
        buyer_company: string | null
        buyer_country: string | null
        buyer_email: string | null
        buyer_phone: string | null
        channel: string
        status: string
        assignee_id: string | null
        message: string
        received_at: Date
        sender_block: 'BLOCK_SENDER_EMAIL' | 'BLOCK_SENDER_DOMAIN' | null
        cursor_at: string
      } & InsightRow
    >(
      `SELECT id,
              to_char(received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at,
              ${INSIGHT_COLUMNS},
              buyer_name,
              buyer_company,
              buyer_country::text AS buyer_country,
              buyer_email,
              buyer_phone,
              channel,
              status,
              assignee_id,
              message,
              received_at,
              (SELECT 'BLOCK_SENDER_' || b.kind
                 FROM inquiry_sender_block b
                WHERE b.tenant_id = inquiry.tenant_id
                  AND ((b.kind = 'EMAIL' AND b.value = lower(btrim(inquiry.buyer_email)))
                    OR (b.kind = 'DOMAIN' AND b.value = split_part(lower(btrim(inquiry.buyer_email)), '@', 2)))
                ORDER BY b.kind DESC LIMIT 1) AS sender_block
         FROM inquiry
        WHERE tenant_id = app_tenant_id()
          AND is_test = false
          AND ($1::boolean = false OR assignee_id = app_user_id())
          AND ($2::text IS NULL OR status = $2)
          AND ($3::timestamptz IS NULL OR (received_at, id) < ($3::timestamptz, $4::uuid))
        ORDER BY received_at DESC, id DESC
        LIMIT 101`,
      [ctx.ownOnly, filter?.status ?? null, filter?.after?.at ?? null, filter?.after?.id ?? null],
    )
    const rows = rowsRes.rows.slice(0, 100)
    const last = rowsRes.rows.length > rows.length ? rows.at(-1) : undefined

    return {
      // only a filtered list pages on; the plain list is unchanged
      ...(filter ? { nextCursor: last ? `${last.cursor_at}_${last.id}` : null } : {}),
      items: rows.map((r) => ({
        id: r.id,
        buyerName: r.buyer_name,
        buyerCompany: r.buyer_company,
        buyerCountry: r.buyer_country?.trim() ?? null,
        buyerEmail: ctx.piiRedacted ? null : r.buyer_email,
        buyerPhone: ctx.piiRedacted ? null : r.buyer_phone,
        channel: r.channel,
        status: r.status,
        assigneeId: r.assignee_id,
        isMine: r.assignee_id === session.userId,
        messagePreview: r.message.slice(0, 200),
        receivedAtIso: r.received_at.toISOString(),
        piiRedacted: ctx.piiRedacted,
        senderBlock: r.sender_block,
        insight: insightOf(r, ctx),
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
        channel: string
        status: string
        assignee_id: string | null
        contact_id: string | null
        message: string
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
              channel,
              status,
              assignee_id,
              contact_id,
              message,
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
      outbound_status: string | null
      outbound_failure: string | null
      answer_id: string | null
    }>(
      `SELECT id, status, tone, language, subject, body, translation, translation_locale, pending_fields, sent_via, sent_at,
              (SELECT o.status FROM outbound_message o WHERE o.tenant_id = reply_draft.tenant_id AND o.reply_draft_id = reply_draft.id) AS outbound_status,
              (SELECT o.failure_reason FROM outbound_message o
                WHERE o.tenant_id = reply_draft.tenant_id AND o.reply_draft_id = reply_draft.id) AS outbound_failure,
              ${answerSql('$1::uuid')} AS answer_id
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
        WHERE tenant_id = app_tenant_id() AND inquiry_id = $1::uuid
        ORDER BY created_at DESC`,
      [inquiryId],
    )

    return {
      inquiry: {
        id: inq.id,
        buyerName: inq.buyer_name,
        buyerCompany: inq.buyer_company,
        buyerCountry: inq.buyer_country?.trim() ?? null,
        buyerEmail: ctx.piiRedacted ? null : inq.buyer_email,
        buyerPhone: ctx.piiRedacted ? null : inq.buyer_phone,
        channel: inq.channel,
        status: inq.status,
        assigneeId: inq.assignee_id,
        contactId: ctx.piiRedacted ? null : inq.contact_id,
        message: inq.message,
        internalNote: notes[0]?.body ?? null,
        notes,
        receivedAtIso: inq.received_at.toISOString(),
        updatedAtIso: inq.updated_at.toISOString(),
        piiRedacted: ctx.piiRedacted,
        ...(formQuantity ? { formQuantity } : {}),
        insight: insightOf(inq, ctx),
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
              version: draftVersion(d),
              maybeSent: d.status === 'SENT' && maybeSent(d.outbound_status ?? '', d.outbound_failure),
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
): Promise<{ readonly inquiry: { readonly id: string; readonly assigneeId: string; readonly status: string } }> {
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

    const inqRes = await tx.query<{ id: string; status: string; assignee_id: string | null }>(
      `SELECT id, status, assignee_id FROM inquiry WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND is_test = false FOR UPDATE`,
      [inquiryId],
    )
    const cur = inqRes.rows[0]
    if (!cur) throw new AppError('not_found', 'inquiry not found')
    if (ctx.ownOnly && cur.assignee_id !== session.userId) throw new AppError('not_found', 'inquiry not found')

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

    return { inquiry: { id: inquiryId, assigneeId: targetAssignee, status: nextStatus } }
  })
}

export async function saveMerchantInquiryReplyDraft(
  db: Db,
  session: AdminSession,
  inquiryId: string,
  input: z.infer<typeof saveReplyDraftSchema>,
): Promise<{ readonly draft: MerchantReplyDraftView }> {
  const hasTranslation = input.translation !== undefined && input.translation !== null
  const hasTranslationLocale = input.translationLocale !== undefined && input.translationLocale !== null
  if (hasTranslation !== hasTranslationLocale) {
    throw new AppError('invalid_input', 'translation and translationLocale must both be set or both be null')
  }

  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const ctx = await resolveInquiryViewerContext(tx)
    if (!ctx.canReply) throw new AppError('forbidden', 'insufficient permission to draft inquiry reply')

    const inqRes = await tx.query<{ id: string; assignee_id: string | null }>(
      `SELECT id, assignee_id FROM inquiry WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND is_test = false FOR UPDATE`,
      [inquiryId],
    )
    const inq = inqRes.rows[0]
    if (!inq) throw new AppError('not_found', 'inquiry not found')
    if (ctx.ownOnly && inq.assignee_id !== session.userId) {
      throw new AppError('forbidden', 'inquiry is not assigned to current sales member')
    }
    if (input.version !== undefined) {
      await assertDraftSeenInTx(tx, inquiryId, input.version, {
        id: '',
        status: 'DRAFT',
        tone: input.tone ?? 'DETAILED',
        language: input.language,
        subject: input.subject,
        body: input.body,
        translation: input.translation ?? null,
        translation_locale: input.translationLocale ?? null,
        pending_fields: input.pendingFields,
      })
    }
    const answer = (await tx.query<{ id: string | null }>(`SELECT ${answerSql('$1::uuid')} AS id`, [inquiryId])).rows[0]?.id ?? null

    const existingDraft = await tx.query<{ id: string }>(
      `SELECT id FROM reply_draft WHERE tenant_id = app_tenant_id() AND inquiry_id = $1::uuid AND status = 'DRAFT' ORDER BY updated_at DESC LIMIT 1 FOR UPDATE`,
      [inquiryId],
    )

    let draftId = existingDraft.rows[0]?.id ?? ''
    const tone = input.tone ?? 'DETAILED'
    const pendingJson = JSON.stringify(input.pendingFields)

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
        pendingFields: input.pendingFields,
        sentVia: null,
        sentAtIso: null,
        version: draftVersion({
          id: draftId,
          status: 'DRAFT',
          tone,
          language: input.language,
          subject: input.subject,
          body: input.body,
          translation: input.translation ?? null,
          translation_locale: input.translationLocale ?? null,
          pending_fields: input.pendingFields,
          answer_id: answer,
        }),
      },
    }
  })
}

export async function approveAndSendMerchantInquiryReply(
  db: Db,
  session: AdminSession,
  inquiryId: string,
  input: z.infer<typeof sendReplyDraftSchema>,
): Promise<{
  readonly outboundMessage: {
    readonly id: string
    readonly status: string
    readonly deliveryEnvironment: 'LIVE' | 'SANDBOX_QUEUE'
    readonly failureReason?: string | null
    readonly maybeSent?: boolean
    readonly toEmail: string
  }
  readonly draft: {
    readonly id: string
    readonly status: string
    readonly sentVia: string
    readonly version?: string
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
    }>(
      `SELECT id, buyer_email, status, assignee_id
         FROM inquiry
        WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND is_test = false
        FOR UPDATE`,
      [inquiryId],
    )
    const inq = inqRes.rows[0]
    if (!inq) throw new AppError('not_found', 'inquiry not found')
    if (ctx.ownOnly && inq.assignee_id !== session.userId) {
      throw new AppError('forbidden', 'inquiry is not assigned to current sales member')
    }
    const buyerEmail = inq.buyer_email?.trim().toLowerCase() ?? ''
    if (!buyerEmail || !/^[^@\s]+@[^@\s]+$/.test(buyerEmail)) {
      throw new AppError('precondition_failed', 'inquiry does not have a valid buyer email')
    }

    const draftRes = await tx.query<VersionedDraftRow & Record<string, unknown>>(
      `SELECT id, status, tone, language, subject, body, translation, translation_locale, pending_fields,
              ${answerSql('$2::uuid')} AS answer_id
         FROM reply_draft
        WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND inquiry_id = $2::uuid
        FOR UPDATE`,
      [input.draftId, inquiryId],
    )
    const draft = draftRes.rows[0]
    if (!draft) throw new AppError('not_found', 'reply draft not found')
    if (draft.status !== 'DRAFT') {
      const mail = (
        await tx.query<{ status: string; failure_reason: string | null }>(
          'SELECT status, failure_reason FROM outbound_message WHERE tenant_id = app_tenant_id() AND reply_draft_id = $1::uuid',
          [draft.id],
        )
      ).rows[0]
      const outcome = draftOutcome({ ...draft, outbound_status: mail?.status, outbound_failure: mail?.failure_reason })
      const message = 'reply draft has already been sent or discarded'
      if (outcome === 'failed') throw new AppError('conflict', message)
      throw replyRefused(outcome === 'maybe' ? 'maybe_sent' : outcome === 'answered' ? 'already_answered' : 'draft_changed', message)
    }
    // checked on the locked row: what is mailed is exactly what these checks read
    if (input.version !== undefined && input.version !== draftVersion(draft)) {
      const answered = input.version !== null && input.version.slice(28) !== (draft.answer_id ?? '')
      throw replyRefused(answered ? 'already_answered' : 'draft_changed', 'the reply was changed or answered since this page read it')
    }
    if (Array.isArray(draft.pending_fields) && draft.pending_fields.length > 0) {
      throw replyRefused('pending_fields', 'unresolved pending commercial fields must be completed before sending')
    }
    // D3-02: the text itself is read too, since the pending list can be cleared without filling in the value
    if (hasOpenMark(draft.subject, draft.body)) throw replyRefused('open_marks', 'the reply still has a value to fill in')

    const safeSlug = ctx.tenantSlug.replace(/[^a-z0-9-]/gi, '').toLowerCase() || 'merchant'
    const sender = await replySenderInTx(tx, `inquiries@${safeSlug}.platform-mail.example`)
    const subject = draft.subject?.trim() || 'Inquiry Reply'
    // the buyer keeps seeing the sender name of the confirmation they got (D1-08), e.g. the legal name for an English buyer
    const receipt = await tx.query<{ from_name: string | null }>(
      `SELECT from_name FROM outbound_message WHERE tenant_id = app_tenant_id() AND inquiry_id = $1::uuid AND kind = 'RECEIPT'`,
      [inquiryId],
    )
    const fromName = receipt.rows[0]?.from_name ?? ctx.tenantName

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
        [inquiryId, draft.id, sender.fromEmail, fromName.slice(0, 120), buyerEmail, subject, draft.body, input.idempotencyKey, sender.replyToEmail],
      )
      outboundId = outIns.rows[0]?.id ?? ''
    } catch (err) {
      const msg = (err as { message?: string } | null)?.message ?? ''
      if ((err as { code?: string } | null)?.code === '23505' || msg.includes('不再发送名单') || msg.includes('代发已暂停')) {
        throw new AppError('conflict', msg || 'reply already queued or blocked by suppression list')
      }
      throw err
    }

    const nextInqStatus = inq.status === 'NEW' ? 'IN_PROGRESS' : inq.status
    await tx.query(
      `UPDATE inquiry
          SET status = $2,
              first_replied_at = coalesce(first_replied_at, now())
        WHERE tenant_id = app_tenant_id() AND id = $1::uuid`,
      [inquiryId, nextInqStatus],
    )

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
        version: draftVersion(draft, true),
      },
    }
  })

  const delivery = await dispatchQueuedReply(db, session, queued.outboundMessage.id)
  const outboundMessage = { ...queued.outboundMessage, ...delivery }
  // no version after a failure: the page keeps the one it had, so a mail that may have arrived is not answered twice
  const { version, ...draft } = queued.draft
  return {
    draft: delivery.status === 'FAILED' ? draft : { ...draft, version },
    outboundMessage: { ...outboundMessage, maybeSent: maybeSent(delivery.status, delivery.failureReason) },
  }
}
