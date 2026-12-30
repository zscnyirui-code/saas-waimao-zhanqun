// ADM-INQ-PATCH-EVENTS-API：商户询盘状态与备注 PATCH 接口及投递记录、事件时间线只读接口
// 在 DB_ENTRY=admin（app_user）成员事务内执行严格租户隔离（RLS + app_tenant_id() + ownOnly 销售隔离 + VIEWER 脱敏）：
//   - PATCH /api/merchant/inquiries/[inquiryId]：更新询盘状态（兼容数据库大写枚举与前端工作台小写阶段别名）与追加内部协作备注（NOTE 事件）；
//   - GET /api/merchant/inquiries/[inquiryId]/deliveries：读取本询盘关联的平台代发邮件投递记录与当前成员本人通知站外渠道送达记录；
//   - GET /api/merchant/inquiries/[inquiryId]/events：读取本询盘完整事件时间线（稳定排序、VIEWER 安全脱敏）。

import { AppError, canTransition, inquiryMachine, type Role } from '@platform/core'
import type { Db } from '@platform/db'
import { z } from 'zod'
import type { AdminSession } from '@/server/session'
import { resendConfig } from '@/server/verification-mail'
import { FROM_REPLY_BOX, mayHaveArrived, replyOrder } from './reply-order'

export type CanonicalInquiryStatus = (typeof inquiryMachine.states)[number]

const STATUS_ALIAS_MAP: Readonly<Record<string, CanonicalInquiryStatus>> = {
  NEW: 'NEW',
  new: 'NEW',
  IN_PROGRESS: 'IN_PROGRESS',
  in_progress: 'IN_PROGRESS',
  processing: 'IN_PROGRESS',
  PROCESSING: 'IN_PROGRESS',
  QUOTED: 'QUOTED',
  quoted: 'QUOTED',
  NEGOTIATING: 'NEGOTIATING',
  negotiating: 'NEGOTIATING',
  WON: 'WON',
  won: 'WON',
  LOST: 'LOST',
  lost: 'LOST',
  archived: 'LOST',
  ARCHIVED: 'LOST',
  SPAM: 'SPAM',
  spam: 'SPAM',
  quarantine: 'SPAM',
  QUARANTINE: 'SPAM',
}

function normalizeStatusInput(raw: string): CanonicalInquiryStatus | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  return STATUS_ALIAS_MAP[trimmed] ?? STATUS_ALIAS_MAP[trimmed.toUpperCase()] ?? STATUS_ALIAS_MAP[trimmed.toLowerCase()] ?? null
}

function isValidNoteText(value: string): boolean {
  const trimmed = value.trim()
  return trimmed.length > 0 && value.length <= 20_000 && !value.includes('\0') && !/[\uD800-\uDFFF]/u.test(value)
}

const rawPatchSchema = z.strictObject({
  status: z.string().min(1).max(40).optional(),
  note: z.string().max(20_000).optional(),
  notes: z.string().max(20_000).optional(),
  internalNote: z.string().max(20_000).optional(),
  /** A lost inquiry goes back to where it was */
  reopen: z.literal(true).optional(),
})

export interface NormalizedPatchInquiryInput {
  readonly status: CanonicalInquiryStatus | null
  readonly noteBody: string | null
  /** Hold for review: stored as SPAM so that nothing goes out, but shown as quarantined and never deleted as spam */
  readonly quarantine?: true
  readonly reopen?: true
}

export function parsePatchMerchantInquiryInput(body: unknown): NormalizedPatchInquiryInput | null {
  const parsed = rawPatchSchema.safeParse(body)
  if (!parsed.success) return null

  const { status, note, notes, internalNote, reopen } = parsed.data
  if (reopen && status !== undefined) return null
  const providedNotes = [note, notes, internalNote].filter((v): v is string => v !== undefined)
  if (providedNotes.length > 1) {
    // 若客户端同时传入多个别名字段，要求它们内容一致，避免歧义覆盖
    const first = providedNotes[0]?.trim() ?? ''
    if (providedNotes.some((v) => v.trim() !== first)) {
      return null
    }
  }

  let normalizedStatus: CanonicalInquiryStatus | null = null
  if (status !== undefined) {
    normalizedStatus = normalizeStatusInput(status)
    if (!normalizedStatus) return null
  }

  let noteBody: string | null = null
  if (providedNotes.length > 0) {
    const candidate = providedNotes[0] ?? ''
    if (!isValidNoteText(candidate)) return null
    noteBody = candidate.trim()
  }

  if (normalizedStatus === null && noteBody === null && !reopen) {
    return null
  }

  return {
    status: normalizedStatus,
    noteBody,
    ...(status?.trim().toLowerCase() === 'quarantine' ? { quarantine: true as const } : {}),
    ...(reopen ? { reopen } : {}),
  }
}

type TenantTx = Parameters<Parameters<Db['asTenant']>[1]>[0]

interface InquiryViewerCtx {
  readonly role: Role
  readonly canReply: boolean
  readonly ownOnly: boolean
  readonly piiRedacted: boolean
}

async function resolveViewerCtx(tx: TenantTx): Promise<InquiryViewerCtx> {
  const res = await tx.query<{
    role: Role
    can_view: boolean
    can_reply: boolean
    sales_own_only: boolean
  }>(
    `SELECT m.role,
            app_member_can(app_tenant_id(), 'inquiry.view', 'read') AS can_view,
            app_member_can(app_tenant_id(), 'inquiry.reply', 'write') AS can_reply,
            t.sales_sees_own_inquiries_only AS sales_own_only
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
  }
}

export interface MerchantInquiryNoteSummary {
  readonly id: string
  readonly body: string
  readonly actorId: string | null
  readonly createdAtIso: string
}

export interface PatchMerchantInquiryResult {
  readonly inquiry: {
    readonly id: string
    readonly status: CanonicalInquiryStatus
    readonly previousStatus: CanonicalInquiryStatus
    readonly assigneeId: string | null
    readonly internalNote: string | null
    readonly notes: readonly MerchantInquiryNoteSummary[]
    readonly updatedAtIso: string
  }
  readonly noteEvent: MerchantInquiryNoteSummary | null
  readonly statusEventId: string | null
  /** Sent quotes the buyer can still open, named when the inquiry is marked lost; nothing is done to them. */
  readonly openQuotes: readonly { readonly id: string; readonly number: string }[]
}

async function lockInquiryMoney(tx: TenantTx, inquiryId: string): Promise<void> {
  // Two others lock these in their own order, so follow it: a customer merge takes the contact first, and sending a new
  // version takes the new quote before the old one. A merge may have moved the inquiry while we waited for the contact.
  let held: string | null = null
  for (;;) {
    const { rows } = await tx.query<{ contact_id: string | null }>('SELECT contact_id FROM inquiry WHERE tenant_id = app_tenant_id() AND id = $1::uuid', [
      inquiryId,
    ])
    const contactId = rows[0]?.contact_id ?? null
    if (contactId === held) break
    await tx.query('SELECT id FROM contact WHERE tenant_id = app_tenant_id() AND id = $1::uuid FOR KEY SHARE', [contactId])
    held = contactId
  }
  await tx.query('SELECT id FROM quote WHERE tenant_id = app_tenant_id() AND inquiry_id = $1::uuid ORDER BY revision DESC, id FOR NO KEY UPDATE', [inquiryId])
  await tx.query(
    `SELECT p.id FROM payment_request p
      WHERE p.tenant_id = app_tenant_id()
        AND p.quote_id IN (SELECT q.id FROM quote q WHERE q.tenant_id = app_tenant_id() AND q.inquiry_id = $1::uuid)
      ORDER BY p.id FOR NO KEY UPDATE`,
    [inquiryId],
  )
}

/**
 * The status a lost inquiry had, as far as the state machine leads back to it: LOST only returns to IN_PROGRESS, and from
 * there to QUOTED, NEGOTIATING or WON. Nothing leads back to NEW.
 */
async function statusBeforeLost(tx: TenantTx, inquiryId: string): Promise<CanonicalInquiryStatus> {
  const { rows } = await tx.query<{ from: string | null }>(
    `SELECT payload->>'from' AS "from" FROM inquiry_event
      WHERE tenant_id = app_tenant_id() AND inquiry_id = $1::uuid AND type = 'STATUS_CHANGE' AND payload->>'to' = 'LOST'
      ORDER BY created_at DESC, id DESC LIMIT 1`,
    [inquiryId],
  )
  // accepted or paid while it was lost (the database moves only an open inquiry to won)
  const won = await tx.query(
    `SELECT 1 FROM quote q
      WHERE q.tenant_id = app_tenant_id() AND q.inquiry_id = $1::uuid
        AND (q.status = 'ACCEPTED' OR EXISTS (SELECT 1 FROM payment_request p
              WHERE p.tenant_id = q.tenant_id AND p.quote_id = q.id AND p.status = 'SUCCEEDED' AND p.livemode IS DISTINCT FROM false))
      LIMIT 1`,
    [inquiryId],
  )
  if (won.rows.length > 0) return 'WON'
  const before = rows[0]?.from
  return before === 'QUOTED' || before === 'NEGOTIATING' ? before : 'IN_PROGRESS'
}

export function redactEmailsInText(text: string): string {
  return text.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '***@***')
}

function extractNoteBody(payload: unknown, piiRedacted = false): string | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
  const rec = payload as Record<string, unknown>
  for (const key of ['body', 'note', 'internalNote']) {
    const val = rec[key]
    if (typeof val === 'string' && val.trim().length > 0) {
      const cleaned = val.trim()
      return piiRedacted ? redactEmailsInText(cleaned) : cleaned
    }
  }
  return null
}

export async function readInquiryNotesInTx(tx: TenantTx, inquiryId: string, piiRedacted = false): Promise<readonly MerchantInquiryNoteSummary[]> {
  const res = await tx.query<{
    id: string
    actor_id: string | null
    payload: unknown
    created_at: Date | string
  }>(
    `SELECT id, actor_id, payload, created_at
       FROM inquiry_event
      WHERE tenant_id = app_tenant_id()
        AND inquiry_id = $1::uuid
        AND type = 'NOTE'
      ORDER BY created_at DESC, id DESC
      LIMIT 50`,
    [inquiryId],
  )
  const notes: MerchantInquiryNoteSummary[] = []
  for (const row of res.rows) {
    const body = extractNoteBody(row.payload, piiRedacted)
    if (body !== null) {
      notes.push({
        id: row.id,
        body,
        actorId: row.actor_id,
        createdAtIso: new Date(row.created_at).toISOString(),
      })
    }
  }
  return notes
}

export async function patchMerchantInquiry(
  db: Db,
  session: AdminSession,
  inquiryId: string,
  input: NormalizedPatchInquiryInput,
): Promise<PatchMerchantInquiryResult> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const ctx = await resolveViewerCtx(tx)
    if (!ctx.canReply) {
      throw new AppError('forbidden', 'insufficient permission to update inquiry')
    }

    // An acceptance or a payment arriving now locks its quote or payment request and then the inquiry (1219), and leaves
    // a lost one alone. Reopening takes the same locks first, in that order, so it sees the result or is seen by it.
    if (input.reopen) await lockInquiryMoney(tx, inquiryId)

    const inqRes = await tx.query<{
      id: string
      status: CanonicalInquiryStatus
      assignee_id: string | null
      updated_at: Date | string
      held_for_review: boolean
    }>(
      `SELECT id, status, assignee_id, updated_at, held_for_review
         FROM inquiry
        WHERE tenant_id = app_tenant_id()
          AND id = $1::uuid
          AND is_test = false
        FOR UPDATE`,
      [inquiryId],
    )
    const cur = inqRes.rows[0]
    if (!cur) {
      throw new AppError('not_found', 'inquiry not found')
    }
    if (ctx.ownOnly && cur.assignee_id !== session.userId) {
      throw new AppError('not_found', 'inquiry not found')
    }

    const prevStatus = cur.status
    let nextStatus = cur.status
    let updatedAtIso = new Date(cur.updated_at).toISOString()
    let statusEventId: string | null = null

    if (input.reopen && prevStatus !== 'LOST') throw new AppError('conflict', 'only a lost inquiry can be reopened')
    const target = input.reopen ? await statusBeforeLost(tx, inquiryId) : input.status
    const held = cur.held_for_review
    // "Mark as spam" on an inquiry held for review confirms it; holding one that is already spam takes it back for review
    const reviewed = input.status === 'SPAM' && prevStatus === 'SPAM' && held !== (input.quarantine === true)

    if (target !== null && (target !== prevStatus || reviewed)) {
      // reopening to anything past IN_PROGRESS is two moves of the state machine, written as one change
      const via = input.reopen && target !== 'IN_PROGRESS' ? 'IN_PROGRESS' : prevStatus
      if (
        !reviewed &&
        !(canTransition(inquiryMachine, via, target, 'human') && (via === prevStatus || canTransition(inquiryMachine, prevStatus, via, 'human')))
      ) {
        throw new AppError('conflict', `inquiry status cannot transition from ${prevStatus} to ${target}`)
      }
      const marks = { ...(input.quarantine ? { quarantine: true } : {}), ...(input.reopen ? { reopened: true } : {}) }

      const updRes = await tx.query<{ status: CanonicalInquiryStatus; updated_at: Date | string }>(
        `UPDATE inquiry
            SET status = $2, held_for_review = $3
          WHERE tenant_id = app_tenant_id()
            AND id = $1::uuid
          RETURNING status, updated_at`,
        [inquiryId, target, input.quarantine === true],
      )
      const updatedRow = updRes.rows[0]
      if (updatedRow) {
        nextStatus = updatedRow.status
        updatedAtIso = new Date(updatedRow.updated_at).toISOString()
      }

      const evRes = await tx.query<{ id: string }>(
        `INSERT INTO inquiry_event (tenant_id, inquiry_id, actor_type, actor_id, type, payload)
         VALUES (
           app_tenant_id(),
           $1::uuid,
           'USER',
           app_user_id(),
           'STATUS_CHANGE',
           jsonb_build_object('from', $2::text, 'to', $3::text) || $4::jsonb
         )
         RETURNING id`,
        [inquiryId, held ? 'QUARANTINED' : prevStatus, nextStatus, JSON.stringify(marks)],
      )
      statusEventId = evRes.rows[0]?.id ?? null

      await tx.query(
        `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
         VALUES (
           app_tenant_id(),
           'USER',
           app_user_id(),
           'inquiry.status_changed',
           'INQUIRY',
           $1::uuid,
           jsonb_build_object('from', $2::text, 'to', $3::text)
         )`,
        [inquiryId, held ? 'QUARANTINED' : prevStatus, input.quarantine ? 'QUARANTINED' : nextStatus],
      )
    }

    let noteEvent: MerchantInquiryNoteSummary | null = null
    if (input.noteBody !== null) {
      const notePayload = JSON.stringify({
        kind: 'inquiry.merchant_note',
        schema: 1,
        body: input.noteBody,
      })
      const noteIns = await tx.query<{ id: string; created_at: Date | string }>(
        `INSERT INTO inquiry_event (tenant_id, inquiry_id, actor_type, actor_id, type, payload)
         VALUES (app_tenant_id(), $1::uuid, 'USER', app_user_id(), 'NOTE', $2::jsonb)
         RETURNING id, created_at`,
        [inquiryId, notePayload],
      )
      const noteRow = noteIns.rows[0]
      if (noteRow) {
        noteEvent = {
          id: noteRow.id,
          body: input.noteBody,
          actorId: session.userId,
          createdAtIso: new Date(noteRow.created_at).toISOString(),
        }
      }

      // 同步刷新 inquiry.updated_at 以便列表与详情感知最新协作时间
      const touchRes = await tx.query<{ updated_at: Date | string }>(
        `UPDATE inquiry
            SET updated_at = now()
          WHERE tenant_id = app_tenant_id()
            AND id = $1::uuid
          RETURNING updated_at`,
        [inquiryId],
      )
      if (touchRes.rows[0]) {
        updatedAtIso = new Date(touchRes.rows[0].updated_at).toISOString()
      }

      await tx.query(
        `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
         VALUES (
           app_tenant_id(),
           'USER',
           app_user_id(),
           'inquiry.internal_note_added',
           'INQUIRY',
           $1::uuid,
           '{}'::jsonb
         )`,
        [inquiryId],
      )
    }

    // nobody else would see it: a reopened inquiry of someone since removed goes to whoever reopens it
    let assigneeId = cur.assignee_id
    if (input.reopen && assigneeId !== null) {
      const taken = await tx.query(
        `UPDATE inquiry SET assignee_id = app_user_id()
          WHERE tenant_id = app_tenant_id() AND id = $1::uuid
            AND NOT EXISTS (SELECT 1 FROM membership m
                             WHERE m.tenant_id = inquiry.tenant_id AND m.user_id = inquiry.assignee_id AND m.status = 'ACTIVE')
          RETURNING id`,
        [inquiryId],
      )
      if (taken.rows.length > 0) {
        assigneeId = session.userId
        await tx.query(
          `INSERT INTO inquiry_event (tenant_id, inquiry_id, actor_type, actor_id, type, payload)
           VALUES (app_tenant_id(), $1::uuid, 'USER', app_user_id(), 'ASSIGN', jsonb_build_object('assigneeId', $2::text))`,
          [inquiryId, session.userId],
        )
        await tx.query(
          `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
           VALUES (app_tenant_id(), 'USER', app_user_id(), 'inquiry.assign', 'INQUIRY', $1::uuid, jsonb_build_object('assigneeId', $2::text))`,
          [inquiryId, session.userId],
        )
      }
    }

    const notes = await readInquiryNotesInTx(tx, inquiryId, ctx.piiRedacted)
    const openQuotes =
      statusEventId !== null && nextStatus === 'LOST'
        ? (
            await tx.query<{ id: string; number: string }>(
              `SELECT id, number FROM quote
                WHERE tenant_id = app_tenant_id() AND inquiry_id = $1::uuid AND status IN ('SENT', 'VIEWED') AND public_token_hash IS NOT NULL
                  AND (valid_until IS NULL OR valid_until > now())
                ORDER BY sent_at DESC, id`,
              [inquiryId],
            )
          ).rows
        : []

    return {
      openQuotes,
      inquiry: {
        id: inquiryId,
        status: nextStatus,
        previousStatus: prevStatus,
        assigneeId,
        internalNote: notes[0]?.body ?? null,
        notes,
        updatedAtIso,
      },
      noteEvent,
      statusEventId,
    }
  })
}

export interface MerchantInquiryDeliveryItem {
  readonly id: string
  readonly source: 'OUTBOUND_EMAIL' | 'MEMBER_NOTIFICATION'
  readonly channel: string
  readonly kind: string
  readonly status: string
  readonly recipient: string | null
  readonly subject: string | null
  readonly attempts: number
  readonly fallbackOfId: string | null
  readonly skipReason: string | null
  readonly failureReason: string | null
  readonly deliveryEnvironment: 'SANDBOX_QUEUE' | 'LIVE_PROVIDER'
  readonly createdAtIso: string
  readonly sentAtIso: string | null
  readonly deliveredAtIso: string | null
  readonly failedAtIso: string | null
  /** A newer live copy of this failed row exists. */
  readonly resent?: boolean
  /** a failed reply that a later reply of this inquiry replaced: not to be sent again */
  readonly superseded?: boolean
}

export interface MerchantInquiryDeliveriesView {
  readonly inquiryId: string
  readonly items: readonly MerchantInquiryDeliveryItem[]
  readonly deliveries: ReadonlyArray<{
    readonly id: string
    readonly channel: string
    readonly status: string
    readonly recipientMasked: string | null
    readonly attempts: number
    readonly updatedAtIso: string
    readonly failureReason: string | null
  }>
  readonly outboundMessages: ReadonlyArray<{
    readonly id: string
    readonly kind: string
    readonly status: string
    readonly toEmail: string
    readonly subject: string
    readonly provider: string | null
    readonly failureReason: string | null
    readonly deliveryEnvironment: 'SANDBOX_QUEUE' | 'LIVE_PROVIDER'
    readonly createdAtIso: string
    readonly sentAtIso: string | null
  }>
  readonly notificationDeliveries: ReadonlyArray<{
    readonly id: string
    readonly notificationId: string
    readonly eventType: string | null
    readonly channel: string
    readonly status: string
    readonly attempts: number
    readonly fallbackOfId: string | null
    readonly skipReason: string | null
    readonly createdAtIso: string
    readonly sentAtIso: string | null
    readonly deliveredAtIso: string | null
    readonly failedAtIso: string | null
  }>
}

function maskRecipient(email: string): string {
  const at = email.indexOf('@')
  return at > 0 ? `${email.slice(0, Math.min(2, at - 1))}***${email.slice(at)}` : '***'
}

function toIsoOrNull(val: Date | string | null): string | null {
  return val === null ? null : new Date(val).toISOString()
}

export async function listMerchantInquiryDeliveries(db: Db, session: AdminSession, inquiryId: string): Promise<MerchantInquiryDeliveriesView> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const ctx = await resolveViewerCtx(tx)

    const inqCheck = await tx.query<{ id: string }>(
      `SELECT id
         FROM inquiry
        WHERE tenant_id = app_tenant_id()
          AND id = $1::uuid
          AND is_test = false
          AND ($2::boolean = false OR assignee_id = app_user_id())`,
      [inquiryId, ctx.ownOnly],
    )
    if (!inqCheck.rows[0]) {
      throw new AppError('not_found', 'inquiry not found')
    }

    const outRes = await tx.query<{
      id: string
      kind: string
      status: string
      to_email: string
      subject: string
      idempotency_key: string
      provider: string | null
      failure_reason: string | null
      created_at: Date | string
      sent_at: Date | string | null
      from_reply_box: boolean
    }>(
      `SELECT id, kind, status, to_email, subject, idempotency_key, provider, failure_reason, created_at, sent_at,
              ${FROM_REPLY_BOX} AS from_reply_box
         FROM outbound_message
        WHERE tenant_id = app_tenant_id()
          AND inquiry_id = $1::uuid
        ORDER BY created_at DESC, id DESC`,
      [inquiryId],
    )

    // 读取当前登录成员本人在本询盘下的站外渠道通知送达记录（遵循 notification / notification_delivery 本人可见 RLS 策略）
    const notifRes = await tx.query<{
      id: string
      notification_id: string
      event_type: string | null
      template_key: string
      channel: string
      status: string
      attempts: number
      fallback_of_id: string | null
      skip_reason: string | null
      created_at: Date | string
      sent_at: Date | string | null
      delivered_at: Date | string | null
      failed_at: Date | string | null
      provider_message_id: string | null
      not_before: Date | string | null
    }>(
      `SELECT d.id,
              d.notification_id,
              n.event_type,
              n.template_key,
              d.channel,
              d.status,
              d.attempts,
              d.fallback_of_id,
              d.skip_reason,
              d.created_at,
              d.sent_at,
              d.delivered_at,
              d.failed_at,
              d.provider_message_id,
              d.not_before
         FROM notification n
         JOIN notification_delivery d
           ON d.tenant_id = n.tenant_id
          AND d.notification_id = n.id
        WHERE n.tenant_id = app_tenant_id()
          AND n.user_id = app_user_id()
          -- being given the inquiry is not a delivery of anything about it
          AND n.event_type IS DISTINCT FROM 'inquiry.assigned'
          AND (
            n.payload->>'inquiry_id' = $1::text
            OR n.payload->>'inquiryId' = $1::text
          )
        ORDER BY d.created_at DESC, d.id DESC`,
      [inquiryId],
    )

    // With mail configured a row still QUEUED after 2 minutes was never sent: show it as failed so it can be resent.
    const stuck = (status: string, createdAt: Date | string) =>
      status === 'QUEUED' && resendConfig() !== null && Date.now() - new Date(createdAt).getTime() > 120_000

    const outboundMessages = outRes.rows.map((row) => {
      const o = stuck(row.status, row.created_at) ? { ...row, status: 'FAILED', failure_reason: 'not_sent' } : row
      const env: 'SANDBOX_QUEUE' | 'LIVE_PROVIDER' = o.provider ? 'LIVE_PROVIDER' : 'SANDBOX_QUEUE'
      return {
        id: o.id,
        kind: o.kind,
        status: o.status,
        toEmail: ctx.piiRedacted ? '***' : o.to_email,
        subject: o.subject,
        provider: o.provider,
        failureReason: o.failure_reason,
        deliveryEnvironment: env,
        createdAtIso: new Date(o.created_at).toISOString(),
        sentAtIso: toIsoOrNull(o.sent_at),
      }
    })

    // A QUEUED row with a provider message id was handed over with a later send time (quiet hours, migration 1211):
    // it is queued until then and sent from then on. Without one, the stuck rule above applies.
    const memberRows = notifRes.rows.map((row) => {
      if (row.status === 'QUEUED' && row.provider_message_id) {
        const due = row.not_before
        return due && new Date(due).getTime() > Date.now() ? row : { ...row, status: 'SENT', sent_at: due ?? row.created_at }
      }
      return row.channel === 'EMAIL' && stuck(row.status, row.created_at) ? { ...row, status: 'FAILED' } : row
    })

    const notificationDeliveries = memberRows.map((d) => ({
      id: d.id,
      notificationId: d.notification_id,
      eventType: d.event_type ?? d.template_key,
      channel: d.channel,
      status: d.status,
      attempts: d.attempts,
      fallbackOfId: d.fallback_of_id,
      skipReason: d.skip_reason,
      createdAtIso: new Date(d.created_at).toISOString(),
      sentAtIso: toIsoOrNull(d.sent_at),
      deliveredAtIso: toIsoOrNull(d.delivered_at),
      failedAtIso: toIsoOrNull(d.failed_at),
    }))

    const NOT_SENT = ['FAILED', 'BOUNCED', 'SUPPRESSED', 'SKIPPED']
    const unified: Array<MerchantInquiryDeliveryItem & { readonly idempotencyKey: string | null; readonly fromReplyBox?: boolean }> = [
      ...outboundMessages.map((o, index) => ({
        idempotencyKey: outRes.rows[index]?.idempotency_key ?? null,
        fromReplyBox: outRes.rows[index]?.from_reply_box ?? false,
        id: o.id,
        source: 'OUTBOUND_EMAIL' as const,
        channel: 'EMAIL',
        kind: o.kind,
        status: o.status,
        recipient: o.toEmail,
        subject: o.subject,
        attempts: o.sentAtIso ? 1 : 0,
        fallbackOfId: null,
        skipReason: null,
        failureReason: o.failureReason,
        deliveryEnvironment: o.deliveryEnvironment,
        createdAtIso: o.createdAtIso,
        sentAtIso: o.sentAtIso,
        deliveredAtIso: o.status === 'DELIVERED' ? o.sentAtIso : null,
        failedAtIso: o.status === 'FAILED' || o.status === 'BOUNCED' || o.status === 'SUPPRESSED' ? o.createdAtIso : null,
      })),
      ...memberRows.map((d) => ({
        id: d.id,
        source: 'MEMBER_NOTIFICATION' as const,
        idempotencyKey: null,
        channel: d.channel,
        kind: d.event_type ?? d.template_key,
        status: d.status,
        recipient: null,
        subject: null,
        attempts: d.attempts,
        fallbackOfId: d.fallback_of_id,
        skipReason: d.skip_reason,
        failureReason: null,
        deliveryEnvironment: 'SANDBOX_QUEUE' as const,
        createdAtIso: new Date(d.created_at).toISOString(),
        sentAtIso: toIsoOrNull(d.sent_at),
        deliveredAtIso: toIsoOrNull(d.delivered_at),
        failedAtIso: toIsoOrNull(d.failed_at),
      })),
    ].sort((a, b) => {
      const cmp = b.createdAtIso.localeCompare(a.createdAtIso)
      return cmp !== 0 ? cmp : b.id.localeCompare(a.id)
    })

    // a failed row that already has a live copy (see inquiry-actions) is marked so it is not offered again
    const order = replyOrder(unified.map((d) => ({ id: d.id, idempotencyKey: d.idempotencyKey, at: Date.parse(d.createdAtIso), fromReplyBox: d.fromReplyBox })))
    // a stuck row is shown as failed above; whether it was handed over is read from the stored row
    const arrived = new Set(
      outRes.rows
        .filter(
          (r) =>
            r.kind === 'REPLY' &&
            mayHaveArrived({ status: r.status, failureReason: r.failure_reason, provider: r.provider, stuck: stuck(r.status, r.created_at) }),
        )
        .map((r) => r.id),
    )
    const items = unified.map(({ idempotencyKey: _key, fromReplyBox: _box, ...d }) => ({
      ...d,
      resent: unified.some((n) => (n.fallbackOfId === d.id || n.idempotencyKey === `resend:${d.id}`) && !NOT_SENT.includes(n.status)),
      superseded:
        d.source === 'OUTBOUND_EMAIL' &&
        d.kind === 'REPLY' &&
        NOT_SENT.includes(d.status) &&
        unified.some((n) => arrived.has(n.id) && order(n.id) > order(d.id)),
    }))

    return {
      inquiryId,
      items,
      // the reply studio lists these rows; its status set has no "suppressed" or "skipped"
      deliveries: items
        .filter((d) => !d.resent && !d.superseded)
        .map((d) => ({
          id: d.id,
          channel: d.channel.toLowerCase(),
          status: d.status === 'SUPPRESSED' ? 'failed' : d.status === 'SKIPPED' ? 'unconfigured' : d.status.toLowerCase(),
          recipientMasked: d.recipient ? maskRecipient(d.recipient) : null,
          attempts: d.attempts,
          updatedAtIso: d.sentAtIso ?? d.failedAtIso ?? d.createdAtIso,
          failureReason: d.failureReason ?? d.skipReason,
        })),
      outboundMessages,
      notificationDeliveries,
    }
  })
}

export interface MerchantInquiryEventItem {
  readonly id: string
  readonly type: string
  readonly actorType: string
  readonly actorId: string | null
  readonly payload: Readonly<Record<string, unknown>>
  readonly noteBody: string | null
  readonly createdAtIso: string
}

export interface MerchantInquiryEventsView {
  readonly inquiryId: string
  readonly items: readonly MerchantInquiryEventItem[]
  readonly events: ReadonlyArray<{
    readonly id: string
    readonly kind: string
    readonly actorDisplay: string
    readonly summary: string | null
    readonly occurredAtIso: string
  }>
}

function sanitizeEventPayload(type: string, rawPayload: unknown, piiRedacted: boolean): Readonly<Record<string, unknown>> {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return {}
  }
  const src = rawPayload as Record<string, unknown>
  const out: Record<string, unknown> = {}

  for (const [k, v] of Object.entries(src)) {
    // 不向前端暴露内部幂等摘要哈希 keyDigest
    if (k === 'keyDigest') continue
    if (piiRedacted && (k === 'buyerEmail' || k === 'toEmail' || k === 'email' || k === 'buyerPhone' || k === 'phone')) {
      out[k] = '***'
      continue
    }
    out[k] = v
  }

  // VIEWER 角色对可能含个人联系信息的 NOTE 正文保持可读内部协作说明，但对显式邮箱模式脱敏
  if (piiRedacted && (type === 'NOTE' || typeof out.note === 'string')) {
    for (const key of ['body', 'note', 'internalNote']) {
      if (typeof out[key] === 'string') {
        out[key] = redactEmailsInText(out[key] as string)
      }
    }
  }

  return out
}

export async function listMerchantInquiryEvents(db: Db, session: AdminSession, inquiryId: string): Promise<MerchantInquiryEventsView> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const ctx = await resolveViewerCtx(tx)

    const inqCheck = await tx.query<{ id: string }>(
      `SELECT id
         FROM inquiry
        WHERE tenant_id = app_tenant_id()
          AND id = $1::uuid
          AND is_test = false
          AND ($2::boolean = false OR assignee_id = app_user_id())`,
      [inquiryId, ctx.ownOnly],
    )
    if (!inqCheck.rows[0]) {
      throw new AppError('not_found', 'inquiry not found')
    }

    const evRes = await tx.query<{
      id: string
      type: string
      actor_type: string
      actor_id: string | null
      payload: unknown
      created_at: Date | string
    }>(
      `SELECT id, type, actor_type, actor_id, payload, created_at
         FROM inquiry_event
        WHERE tenant_id = app_tenant_id()
          AND inquiry_id = $1::uuid
        ORDER BY created_at DESC, id DESC
        LIMIT 200`,
      [inquiryId],
    )

    const items = evRes.rows.map((e) => {
      const safePayload = sanitizeEventPayload(e.type, e.payload, ctx.piiRedacted)
      return {
        id: e.id,
        type: e.type,
        actorType: e.actor_type,
        actorId: e.actor_id,
        payload: safePayload,
        noteBody: e.type === 'NOTE' ? extractNoteBody(safePayload, ctx.piiRedacted) : null,
        createdAtIso: new Date(e.created_at).toISOString(),
      }
    })
    return {
      inquiryId,
      items,
      events: items.map((e) => ({
        id: e.id,
        kind: e.type,
        actorDisplay: e.actorType === 'USER' ? 'Member' : e.actorType,
        summary:
          e.noteBody ?? (typeof e.payload.to === 'string' ? `${e.payload.from} > ${e.payload.quarantine === true ? 'QUARANTINED' : e.payload.to}` : null),
        occurredAtIso: e.createdAtIso,
      })),
    }
  })
}
