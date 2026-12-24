// ADM-INQ-PATCH-EVENTS-API：商户询盘状态与备注 PATCH 接口及投递记录、事件时间线只读接口
// 在 DB_ENTRY=admin（app_user）成员事务内执行严格租户隔离（RLS + app_tenant_id() + ownOnly 销售隔离 + VIEWER 脱敏）：
//   - PATCH /api/merchant/inquiries/[inquiryId]：更新询盘状态（兼容数据库大写枚举与前端工作台小写阶段别名）与追加内部协作备注（NOTE 事件）；
//   - GET /api/merchant/inquiries/[inquiryId]/deliveries：读取本询盘关联的平台代发邮件投递记录与当前成员本人通知站外渠道送达记录；
//   - GET /api/merchant/inquiries/[inquiryId]/events：读取本询盘完整事件时间线（稳定排序、VIEWER 安全脱敏）。
import { AppError, canTransition, inquiryMachine, type Role } from '@platform/core'
import type { Db } from '@platform/db'
import { z } from 'zod'
import type { AdminSession } from '@/server/session'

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
})

export interface NormalizedPatchInquiryInput {
  readonly status: CanonicalInquiryStatus | null
  readonly noteBody: string | null
}

export function parsePatchMerchantInquiryInput(body: unknown): NormalizedPatchInquiryInput | null {
  const parsed = rawPatchSchema.safeParse(body)
  if (!parsed.success) return null

  const { status, note, notes, internalNote } = parsed.data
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

  if (normalizedStatus === null && noteBody === null) {
    return null
  }

  return {
    status: normalizedStatus,
    noteBody,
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
}

function redactEmailsInText(text: string): string {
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

    const inqRes = await tx.query<{
      id: string
      status: CanonicalInquiryStatus
      assignee_id: string | null
      updated_at: Date | string
    }>(
      `SELECT id, status, assignee_id, updated_at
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

    if (input.status !== null && input.status !== prevStatus) {
      if (!canTransition(inquiryMachine, prevStatus, input.status, 'human')) {
        throw new AppError('conflict', `inquiry status cannot transition from ${prevStatus} to ${input.status}`)
      }

      const updRes = await tx.query<{ status: CanonicalInquiryStatus; updated_at: Date | string }>(
        `UPDATE inquiry
            SET status = $2
          WHERE tenant_id = app_tenant_id()
            AND id = $1::uuid
          RETURNING status, updated_at`,
        [inquiryId, input.status],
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
           jsonb_build_object('from', $2::text, 'to', $3::text)
         )
         RETURNING id`,
        [inquiryId, prevStatus, nextStatus],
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
        [inquiryId, prevStatus, nextStatus],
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

    const notes = await readInquiryNotesInTx(tx, inquiryId, ctx.piiRedacted)

    return {
      inquiry: {
        id: inquiryId,
        status: nextStatus,
        previousStatus: prevStatus,
        assigneeId: cur.assignee_id,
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
}

export interface MerchantInquiryDeliveriesView {
  readonly inquiryId: string
  readonly items: readonly MerchantInquiryDeliveryItem[]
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
      provider: string | null
      failure_reason: string | null
      created_at: Date | string
      sent_at: Date | string | null
    }>(
      `SELECT id, kind, status, to_email, subject, provider, failure_reason, created_at, sent_at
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
              d.failed_at
         FROM notification n
         JOIN notification_delivery d
           ON d.tenant_id = n.tenant_id
          AND d.notification_id = n.id
        WHERE n.tenant_id = app_tenant_id()
          AND n.user_id = app_user_id()
          AND (
            n.payload->>'inquiry_id' = $1::text
            OR n.payload->>'inquiryId' = $1::text
          )
        ORDER BY d.created_at DESC, d.id DESC`,
      [inquiryId],
    )

    const outboundMessages = outRes.rows.map((o) => {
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

    const notificationDeliveries = notifRes.rows.map((d) => ({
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

    const unified: MerchantInquiryDeliveryItem[] = [
      ...outboundMessages.map((o) => ({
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
      ...notifRes.rows.map((d) => ({
        id: d.id,
        source: 'MEMBER_NOTIFICATION' as const,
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

    return {
      inquiryId,
      items: unified,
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
  if (piiRedacted && type === 'NOTE') {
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

    return {
      inquiryId,
      items: evRes.rows.map((e) => {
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
      }),
    }
  })
}

const FALLBACK_EMAIL_RE = /^[^@\s]+@[^@\s]+\.[A-Za-z]{2,24}$/

export const requeueMerchantInquiryDeliverySchema = z
  .strictObject({
    mode: z.enum(['original', 'fallback']).optional(),
    fallbackEmail: z
      .string()
      .trim()
      .max(320)
      .refine((value) => FALLBACK_EMAIL_RE.test(value))
      .optional(),
    channel: z.string().trim().min(1).max(40).optional(),
  })
  .refine((data) => data.mode !== 'fallback' || Boolean(data.fallbackEmail), {
    message: 'fallbackEmail required when mode is fallback',
  })

export type RequeueMerchantInquiryDeliveryInput = z.infer<typeof requeueMerchantInquiryDeliverySchema>

export interface RequeuedMerchantInquiryDeliveryResult {
  readonly id: string
  readonly deliveryId: string
  readonly queueJobId: string
  readonly source: 'OUTBOUND_EMAIL' | 'MEMBER_NOTIFICATION'
  readonly channel: string
  readonly status: 'QUEUED'
  readonly mode: 'original' | 'fallback'
  readonly targetEmail: string | null
  readonly retryCount: number
  readonly attempts: number
  readonly queuedAtIso: string
  readonly updatedAtIso: string
  readonly delivery: {
    readonly id: string
    readonly channel: string
    readonly status: 'queued'
    readonly recipientMasked: string | null
    readonly attempts: number
    readonly updatedAtIso: string
  }
}

export async function requeueMerchantInquiryDelivery(
  db: Db,
  session: AdminSession,
  inquiryId: string,
  deliveryId: string,
  input: RequeueMerchantInquiryDeliveryInput,
): Promise<RequeuedMerchantInquiryDeliveryResult> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const ctx = await resolveViewerCtx(tx)
    if (!ctx.canReply) {
      throw new AppError('forbidden', 'insufficient permission to requeue inquiry delivery')
    }

    const inqRes = await tx.query<{ id: string; slug: string; display_name_zh: string | null }>(
      `SELECT i.id, t.slug, t.display_name_zh
         FROM inquiry i
         JOIN tenant t ON t.id = i.tenant_id
        WHERE i.tenant_id = app_tenant_id()
          AND i.id = $1::uuid
          AND i.is_test = false
          AND ($2::boolean = false OR i.assignee_id = app_user_id())
        FOR SHARE OF i`,
      [inquiryId, ctx.ownOnly],
    )
    const inq = inqRes.rows[0]
    if (!inq) {
      throw new AppError('not_found', 'inquiry not found')
    }

    const mode: 'original' | 'fallback' = input.mode ?? 'original'

    // 1. Check member notification_delivery belonging to current member on this inquiry
    const notifDelivRes = await tx.query<{
      id: string
      notification_id: string
      channel: string
      status: string
      attempts: number
      push_subscription_id: string | null
    }>(
      `SELECT d.id, d.notification_id, d.channel, d.status, d.attempts, d.push_subscription_id
         FROM notification_delivery d
         JOIN notification n
           ON n.tenant_id = d.tenant_id
          AND n.id = d.notification_id
        WHERE d.tenant_id = app_tenant_id()
          AND d.id = $1::uuid
          AND n.user_id = app_user_id()
          AND (
            n.payload->>'inquiry_id' = $2::text
            OR n.payload->>'inquiryId' = $2::text
          )
        FOR SHARE OF d`,
      [deliveryId, inquiryId],
    )
    const notifDeliv = notifDelivRes.rows[0]
    if (notifDeliv) {
      if (mode === 'fallback') {
        throw new AppError('invalid_input', 'fallback email applies only to outbound email deliveries')
      }
      if (notifDeliv.status !== 'FAILED' && notifDeliv.status !== 'SKIPPED') {
        throw new AppError('conflict', 'delivery is not in a failed or skipped state')
      }
      if (notifDeliv.channel === 'WEB_PUSH' && !notifDeliv.push_subscription_id) {
        throw new AppError('conflict', 'web push subscription is missing or expired')
      }
      const alreadyRetried = await tx.query<{ id: string }>(
        `SELECT id FROM notification_delivery WHERE tenant_id = app_tenant_id() AND fallback_of_id = $1::uuid`,
        [deliveryId],
      )
      if (alreadyRetried.rows[0]) {
        throw new AppError('conflict', 'delivery has already been re-queued')
      }
      const nextAttempts = notifDeliv.attempts + 1
      const idemKey = `${notifDeliv.notification_id}:retry:${deliveryId}`
      let newDelivId = ''
      let createdAt: Date | string = new Date()
      try {
        const ins = await tx.query<{ id: string; created_at: Date | string }>(
          `INSERT INTO notification_delivery (
             tenant_id, notification_id, channel, status, idempotency_key, push_subscription_id, fallback_of_id, attempts
           ) VALUES (
             app_tenant_id(), $1::uuid, $2, 'QUEUED', $3, $4::uuid, $5::uuid, $6
           ) RETURNING id, created_at`,
          [notifDeliv.notification_id, notifDeliv.channel, idemKey, notifDeliv.push_subscription_id, deliveryId, nextAttempts],
        )
        newDelivId = ins.rows[0]?.id ?? ''
        createdAt = ins.rows[0]?.created_at ?? createdAt
      } catch (err) {
        const msg = (err as { message?: string } | null)?.message ?? ''
        if ((err as { code?: string } | null)?.code === '23505' || msg.includes('失效') || msg.includes('终态')) {
          throw new AppError('conflict', msg || 'delivery retry already queued or subscription inactive')
        }
        throw err
      }
      const tsIso = new Date(createdAt).toISOString()
      const lowerChannel = notifDeliv.channel.toLowerCase()
      return {
        id: newDelivId,
        deliveryId: newDelivId,
        queueJobId: newDelivId,
        source: 'MEMBER_NOTIFICATION',
        channel: notifDeliv.channel,
        status: 'QUEUED',
        mode: 'original',
        targetEmail: null,
        retryCount: nextAttempts,
        attempts: nextAttempts,
        queuedAtIso: tsIso,
        updatedAtIso: tsIso,
        delivery: {
          id: newDelivId,
          channel: lowerChannel,
          status: 'queued',
          recipientMasked: null,
          attempts: nextAttempts,
          updatedAtIso: tsIso,
        },
      }
    }

    // 2. Check outbound_message belonging to this inquiry
    const outRes = await tx.query<{
      id: string
      kind: string
      status: string
      from_email: string
      from_name: string | null
      to_email: string
      reply_to_email: string | null
      subject: string
      body_text: string
      reply_draft_id: string | null
    }>(
      `SELECT id, kind, status, from_email, from_name, to_email, reply_to_email, subject, body_text, reply_draft_id
         FROM outbound_message
        WHERE tenant_id = app_tenant_id()
          AND inquiry_id = $1::uuid
          AND id = $2::uuid`,
      [inquiryId, deliveryId],
    )
    const outMsg = outRes.rows[0]
    if (!outMsg) {
      throw new AppError('not_found', 'delivery not found')
    }
    if (outMsg.status !== 'FAILED' && outMsg.status !== 'BOUNCED' && outMsg.status !== 'SUPPRESSED') {
      throw new AppError('conflict', 'outbound message is not in a failed or bounced state')
    }
    if (outMsg.kind !== 'REPLY') {
      throw new AppError('conflict', 'only merchant reply deliveries can be re-queued by workspace members')
    }

    const nextTargetEmail = (mode === 'fallback' && input.fallbackEmail ? input.fallbackEmail : outMsg.to_email).trim().toLowerCase()

    let draftLanguage = 'en'
    let draftTone: 'SHORT' | 'DETAILED' | 'FOLLOW_UP' = 'DETAILED'
    if (outMsg.reply_draft_id) {
      const priorDraft = await tx.query<{ language: string; tone: 'SHORT' | 'DETAILED' | 'FOLLOW_UP' | null }>(
        `SELECT language, tone
           FROM reply_draft
          WHERE tenant_id = app_tenant_id()
            AND id = $1::uuid`,
        [outMsg.reply_draft_id],
      )
      if (priorDraft.rows[0]?.language) draftLanguage = priorDraft.rows[0].language
      if (priorDraft.rows[0]?.tone) draftTone = priorDraft.rows[0].tone
    }

    const clonedDraft = await tx.query<{ id: string }>(
      `INSERT INTO reply_draft (
         tenant_id, inquiry_id, author_type, tone, language, subject, body, pending_fields, created_by
       ) VALUES (
         app_tenant_id(), $1::uuid, 'USER', $2, $3, $4, $5, '[]'::jsonb, app_user_id()
       ) RETURNING id`,
      [inquiryId, draftTone, draftLanguage, outMsg.subject, outMsg.body_text],
    )
    const clonedDraftId = clonedDraft.rows[0]?.id ?? ''
    const safeSlug = inq.slug.replace(/[^a-z0-9-]/gi, '').toLowerCase() || 'merchant'
    const fromEmail = outMsg.from_email || `inquiries@${safeSlug}.platform-mail.example`
    const fromName = (outMsg.from_name ?? inq.display_name_zh ?? safeSlug).slice(0, 120)
    const idemKey = `resend:${deliveryId}:${crypto.randomUUID()}`

    let queuedOutboundId = ''
    let createdAt: Date | string = new Date()
    try {
      const outIns = await tx.query<{ id: string; created_at: Date | string }>(
        `INSERT INTO outbound_message (
           tenant_id, inquiry_id, reply_draft_id, kind, from_email, from_name, to_email, reply_to_email,
           subject, body_text, idempotency_key, approved_by, approved_at
         ) VALUES (
           app_tenant_id(), $1::uuid, $2::uuid, 'REPLY', $3, $4, $5, $6,
           $7, $8, $9, app_user_id(), now()
         ) RETURNING id, created_at`,
        [inquiryId, clonedDraftId, fromEmail, fromName, nextTargetEmail, outMsg.reply_to_email, outMsg.subject, outMsg.body_text, idemKey],
      )
      queuedOutboundId = outIns.rows[0]?.id ?? ''
      createdAt = outIns.rows[0]?.created_at ?? createdAt
    } catch (err) {
      const msg = (err as { message?: string } | null)?.message ?? ''
      if ((err as { code?: string } | null)?.code === '23505' || msg.includes('不再发送名单') || msg.includes('代发已暂停')) {
        throw new AppError('conflict', msg || 'resend blocked by suppression list or paused sending')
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
         jsonb_build_object('outboundMessageId', $2::text, 'replyDraftId', $3::text, 'resendOf', $4::text, 'mode', $5::text)
       )`,
      [inquiryId, queuedOutboundId, clonedDraftId, deliveryId, mode],
    )

    const countRes = await tx.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt
         FROM outbound_message
        WHERE tenant_id = app_tenant_id()
          AND inquiry_id = $1::uuid`,
      [inquiryId],
    )
    const attempts = Math.max(1, Number.parseInt(countRes.rows[0]?.cnt ?? '1', 10) || 1)
    const tsIso = new Date(createdAt).toISOString()

    return {
      id: queuedOutboundId,
      deliveryId: queuedOutboundId,
      queueJobId: queuedOutboundId,
      source: 'OUTBOUND_EMAIL',
      channel: 'EMAIL',
      status: 'QUEUED',
      mode,
      targetEmail: nextTargetEmail,
      retryCount: attempts,
      attempts,
      queuedAtIso: tsIso,
      updatedAtIso: tsIso,
      delivery: {
        id: queuedOutboundId,
        channel: 'email',
        status: 'queued',
        recipientMasked: nextTargetEmail,
        attempts,
        updatedAtIso: tsIso,
      },
    }
  })
}
