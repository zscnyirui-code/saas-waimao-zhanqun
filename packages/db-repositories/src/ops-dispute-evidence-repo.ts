// OPS-DISPUTE-EVIDENCE-PG（Wave 4 Track-4 · DISPATCH-2026-12-15 §2-M3）
// O32 拒付证据清单 PG 仓储：复用 0630 dispute.evidence_checklist 与 evidence_due_at（不新建表，不扩展 staff_action 动作枚举）。
import { AppError, type StaffRole } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { assertOpsUuid, verifyOpsPlatformStaffInDb } from './ops-platform-wiring.ts'

export const DISPUTE_EVIDENCE_ITEMS = ['PROFORMA_INVOICE', 'COMMUNICATION', 'DELIVERY_PROOF', 'OTHER'] as const
export type DisputeEvidenceItemKind = (typeof DISPUTE_EVIDENCE_ITEMS)[number]

export const DISPUTE_EVIDENCE_STATUSES = ['MISSING', 'READY'] as const
export type DisputeEvidenceItemStatus = (typeof DISPUTE_EVIDENCE_STATUSES)[number]

export const DISPUTE_EVIDENCE_WRITE_ROLES: readonly StaffRole[] = ['PLATFORM_ADMIN', 'OPERATIONS', 'FINANCE_OPS'] as const
export const DISPUTE_EVIDENCE_READ_ROLES: readonly StaffRole[] = ['PLATFORM_ADMIN', 'OPERATIONS', 'FINANCE_OPS', 'SUPPORT', 'REVIEWER'] as const

const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_.:-]{16,128}$/
const MAX_CHECKLIST_ITEMS = 20

export interface DisputeEvidenceChecklistItem {
  readonly item: DisputeEvidenceItemKind
  readonly status: DisputeEvidenceItemStatus
  readonly ref?: string
  readonly note?: string
}

export interface OpsDisputeCaseRecord {
  readonly id: string
  readonly tenantId: string
  readonly paymentRequestId: string
  readonly provider: 'PAYPAL' | 'AIRWALLEX'
  readonly providerDisputeId: string
  readonly currency: string
  readonly amountMinor: number
  readonly reasonCode: string | null
  readonly status: 'OPEN' | 'SUBMITTED' | 'WON' | 'LOST'
  readonly evidenceDueAtIso: string | null
  readonly evidenceSubmittedAtIso: string | null
  readonly submittedBy: string | null
  readonly openedAtIso: string
  readonly closedAtIso: string | null
  readonly updatedAtIso: string
  readonly evidenceChecklist: readonly DisputeEvidenceChecklistItem[]
  readonly missingItems: readonly DisputeEvidenceItemKind[]
  readonly allReady: boolean
  readonly isDeadlinePassed: boolean
}

export type UpdateDisputeEvidenceResult =
  | { readonly ok: true; readonly dispute: OpsDisputeCaseRecord }
  | {
      readonly ok: false
      readonly code: 'deadline_passed' | 'already_submitted' | 'dispute_closed'
      readonly dispute: OpsDisputeCaseRecord
    }

export type SubmitDisputeEvidenceResult =
  | {
      readonly ok: true
      readonly dispute: OpsDisputeCaseRecord
      readonly staffActionId: string
      readonly receiptMode: 'SANDBOX' | 'LIVE'
      readonly receiptLabel: '沙箱' | '生产'
    }
  | {
      readonly ok: false
      readonly code: 'deadline_passed' | 'already_submitted' | 'dispute_closed'
      readonly dispute: OpsDisputeCaseRecord
    }
  | {
      readonly ok: false
      readonly code: 'evidence_incomplete'
      readonly missingItems: readonly DisputeEvidenceItemKind[]
      readonly dispute: OpsDisputeCaseRecord
    }

interface SqlDisputeRow {
  id: string
  tenant_id: string
  payment_request_id: string
  provider: 'PAYPAL' | 'AIRWALLEX'
  provider_dispute_id: string
  currency: string
  amount_minor: string | number
  reason_code: string | null
  status: 'OPEN' | 'SUBMITTED' | 'WON' | 'LOST'
  evidence_due_at: Date | string | null
  evidence_checklist: unknown
  evidence_submitted_at: Date | string | null
  submitted_by: string | null
  opened_at: Date | string
  closed_at: Date | string | null
  updated_at: Date | string
}

const DISPUTE_SELECT_COLUMNS = `
  id,
  tenant_id,
  payment_request_id,
  provider,
  provider_dispute_id,
  currency,
  amount_minor,
  reason_code,
  status,
  evidence_due_at,
  evidence_checklist,
  evidence_submitted_at,
  submitted_by,
  opened_at,
  closed_at,
  updated_at
`

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function toOptionalIso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  return toIso(value)
}

function normalizeChecklist(raw: unknown): DisputeEvidenceChecklistItem[] {
  if (!Array.isArray(raw)) return []
  const items: DisputeEvidenceChecklistItem[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const rec = entry as Record<string, unknown>
    const item = rec.item
    const status = rec.status
    if (
      typeof item !== 'string' ||
      !(DISPUTE_EVIDENCE_ITEMS as readonly string[]).includes(item) ||
      typeof status !== 'string' ||
      !(DISPUTE_EVIDENCE_STATUSES as readonly string[]).includes(status)
    ) {
      continue
    }
    const normalized: {
      item: DisputeEvidenceItemKind
      status: DisputeEvidenceItemStatus
      ref?: string
      note?: string
    } = {
      item: item as DisputeEvidenceItemKind,
      status: status as DisputeEvidenceItemStatus,
    }
    if (typeof rec.ref === 'string') normalized.ref = rec.ref
    if (typeof rec.note === 'string') normalized.note = rec.note
    items.push(normalized)
  }
  return items
}

function mapDisputeRow(row: SqlDisputeRow, nowMs: number): OpsDisputeCaseRecord {
  const checklist = normalizeChecklist(row.evidence_checklist)
  const missingItems = checklist.filter((e) => e.status !== 'READY').map((e) => e.item)
  const dueIso = toOptionalIso(row.evidence_due_at)
  const isDeadlinePassed = dueIso !== null && nowMs > Date.parse(dueIso)
  return {
    id: row.id.toLowerCase(),
    tenantId: row.tenant_id.toLowerCase(),
    paymentRequestId: row.payment_request_id.toLowerCase(),
    provider: row.provider,
    providerDisputeId: row.provider_dispute_id,
    currency: row.currency,
    amountMinor: Number(row.amount_minor),
    reasonCode: row.reason_code,
    status: row.status,
    evidenceDueAtIso: dueIso,
    evidenceSubmittedAtIso: toOptionalIso(row.evidence_submitted_at),
    submittedBy: row.submitted_by ? row.submitted_by.toLowerCase() : null,
    openedAtIso: toIso(row.opened_at),
    closedAtIso: toOptionalIso(row.closed_at),
    updatedAtIso: toIso(row.updated_at),
    evidenceChecklist: checklist,
    missingItems,
    allReady: checklist.length > 0 && missingItems.length === 0,
    isDeadlinePassed,
  }
}

function assertItemKind(value: unknown): DisputeEvidenceItemKind {
  if (typeof value !== 'string' || !(DISPUTE_EVIDENCE_ITEMS as readonly string[]).includes(value)) {
    throw new AppError('invalid_input', `item must be one of ${DISPUTE_EVIDENCE_ITEMS.join(', ')}`)
  }
  return value as DisputeEvidenceItemKind
}

function assertItemStatus(value: unknown): DisputeEvidenceItemStatus {
  if (typeof value !== 'string' || !(DISPUTE_EVIDENCE_STATUSES as readonly string[]).includes(value)) {
    throw new AppError('invalid_input', `status must be one of ${DISPUTE_EVIDENCE_STATUSES.join(', ')}`)
  }
  return value as DisputeEvidenceItemStatus
}

function assertReason(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new AppError('invalid_input', 'reason is required')
  }
  const trimmed = raw.trim()
  if (trimmed.length < 4 || trimmed.length > 2000) {
    throw new AppError('invalid_input', 'reason must be between 4 and 2000 characters')
  }
  return trimmed
}

function assertIdempotencyKey(raw: unknown): string {
  if (typeof raw !== 'string' || !IDEMPOTENCY_KEY_RE.test(raw.trim())) {
    throw new AppError('invalid_input', 'idempotencyKey must be 16-128 characters matching [A-Za-z0-9_.:-]')
  }
  return raw.trim()
}

async function appendDisputeAudit(
  tx: Tx,
  entry: {
    readonly tenantId: string
    readonly staffId: string
    readonly action: string
    readonly disputeId: string
    readonly reason: string
    readonly metadata: Readonly<Record<string, unknown>>
  },
): Promise<void> {
  await tx.query(
    `INSERT INTO audit_log (
       tenant_id, actor_type, actor_id, action, target_type, target_id, access_reason, metadata
     ) VALUES (
       $1::uuid, 'STAFF', $2::uuid, $3, 'dispute', $4::uuid, $5, $6::jsonb
     )`,
    [entry.tenantId, entry.staffId, entry.action, entry.disputeId, entry.reason, JSON.stringify(entry.metadata)],
  )
}

/** O32：按争议编号读取拒付详情与证据清单（允许含 REVIEWER 在内的运营员工只读查看） */
export async function getDisputeCase(
  db: Db,
  input: {
    readonly staffId: string
    readonly disputeId: string
    readonly reason?: string
    readonly now?: Date
  },
): Promise<OpsDisputeCaseRecord | null> {
  const disputeId = assertOpsUuid(input.disputeId, 'disputeId')
  const reason = input.reason?.trim() || '运营台查看拒付证据清单详情'
  const verified = await verifyOpsPlatformStaffInDb(db, {
    staffId: input.staffId,
    reason,
    allowedRoles: DISPUTE_EVIDENCE_READ_ROLES,
  })
  const nowMs = (input.now ?? new Date()).getTime()

  return db.asPlatform({ staffId: verified.staffId, reason }, async (tx) => {
    const res = await tx.query<SqlDisputeRow>(`SELECT ${DISPUTE_SELECT_COLUMNS} FROM dispute WHERE id = $1::uuid`, [disputeId])
    const row = res.rows[0]
    return row ? mapDisputeRow(row, nowMs) : null
  })
}

/**
 * O32：按条目合并更新 dispute.evidence_checklist。
 * - REVIEWER / SUPPORT 等非写角色一律 403 forbidden；
 * - 过了 evidence_due_at 直接返回 deadline_passed，不修改数据库；
 * - 已提交或终态返回 already_submitted / dispute_closed。
 */
export async function updateEvidenceItem(
  db: Db,
  input: {
    readonly staffId: string
    readonly disputeId: string
    readonly item: DisputeEvidenceItemKind
    readonly status: DisputeEvidenceItemStatus
    readonly ref?: string
    readonly note?: string
    readonly reason?: string
    readonly now?: Date
  },
): Promise<UpdateDisputeEvidenceResult> {
  const disputeId = assertOpsUuid(input.disputeId, 'disputeId')
  const itemKind = assertItemKind(input.item)
  const itemStatus = assertItemStatus(input.status)
  const reason = assertReason(input.reason ?? `更新拒付证据条目 ${itemKind} 为 ${itemStatus}`)

  const verified = await verifyOpsPlatformStaffInDb(db, {
    staffId: input.staffId,
    reason,
    allowedRoles: DISPUTE_EVIDENCE_WRITE_ROLES,
  })
  const nowMs = (input.now ?? new Date()).getTime()

  return db.asPlatform({ staffId: verified.staffId, reason }, async (tx) => {
    const lockRes = await tx.query<SqlDisputeRow>(`SELECT ${DISPUTE_SELECT_COLUMNS} FROM dispute WHERE id = $1::uuid FOR UPDATE`, [disputeId])
    const currentRow = lockRes.rows[0]
    if (!currentRow) {
      throw new AppError('not_found', 'Dispute case not found')
    }
    const current = mapDisputeRow(currentRow, nowMs)
    if (current.status === 'SUBMITTED') {
      return { ok: false, code: 'already_submitted', dispute: current }
    }
    if (current.status === 'WON' || current.status === 'LOST') {
      return { ok: false, code: 'dispute_closed', dispute: current }
    }
    if (current.isDeadlinePassed) {
      return { ok: false, code: 'deadline_passed', dispute: current }
    }

    const nextEntry: {
      item: DisputeEvidenceItemKind
      status: DisputeEvidenceItemStatus
      ref?: string
      note?: string
    } = {
      item: itemKind,
      status: itemStatus,
    }
    if (input.ref !== undefined) {
      const trimmedRef = input.ref.trim()
      if (trimmedRef.length > 0) nextEntry.ref = trimmedRef
    }
    if (input.note !== undefined) {
      const trimmedNote = input.note.trim()
      if (trimmedNote.length > 0) nextEntry.note = trimmedNote
    }

    const updatedChecklist = [...current.evidenceChecklist]
    const existingIndex = updatedChecklist.findIndex((e) => e.item === itemKind)
    if (existingIndex >= 0) {
      const prev = updatedChecklist[existingIndex]
      updatedChecklist[existingIndex] = {
        item: itemKind,
        status: itemStatus,
        ...(nextEntry.ref !== undefined ? { ref: nextEntry.ref } : prev?.ref !== undefined && input.ref === undefined ? { ref: prev.ref } : {}),
        ...(nextEntry.note !== undefined ? { note: nextEntry.note } : prev?.note !== undefined && input.note === undefined ? { note: prev.note } : {}),
      }
    } else {
      if (updatedChecklist.length >= MAX_CHECKLIST_ITEMS) {
        throw new AppError('invalid_input', `evidence_checklist cannot exceed ${MAX_CHECKLIST_ITEMS} items`)
      }
      updatedChecklist.push(nextEntry)
    }

    const updRes = await tx.query<SqlDisputeRow>(
      `UPDATE dispute
          SET evidence_checklist = $2::jsonb
        WHERE id = $1::uuid
        RETURNING ${DISPUTE_SELECT_COLUMNS}`,
      [disputeId, JSON.stringify(updatedChecklist)],
    )
    const updatedRow = updRes.rows[0]
    if (!updatedRow) {
      throw new AppError('internal', 'Failed to update dispute evidence checklist')
    }

    await appendDisputeAudit(tx, {
      tenantId: current.tenantId,
      staffId: verified.staffId,
      action: 'dispute.evidence.item_updated',
      disputeId,
      reason,
      metadata: {
        item: itemKind,
        status: itemStatus,
        hasRef: nextEntry.ref !== undefined,
      },
    })

    return { ok: true, dispute: mapDisputeRow(updatedRow, nowMs) }
  })
}

/**
 * O32：提交完整拒付证据清单（全部条目 READY 且未过截止时间才允许提交）。
 * - 复用既有 staff_action 枚举 REFUND_REQUEST_DECISION（所有者 2026-12-15 裁定不扩展枚举），并同步写入 audit_log；
 * - B-007 解除前默认 sandbox=true，回执标明「沙箱」。
 */
export async function submitDisputeEvidence(
  db: Db,
  input: {
    readonly staffId: string
    readonly disputeId: string
    readonly reason: string
    readonly idempotencyKey: string
    readonly sandbox?: boolean
    readonly now?: Date
  },
): Promise<SubmitDisputeEvidenceResult> {
  const disputeId = assertOpsUuid(input.disputeId, 'disputeId')
  const reason = assertReason(input.reason)
  const idempotencyKey = assertIdempotencyKey(input.idempotencyKey)
  const sandbox = input.sandbox ?? true

  const verified = await verifyOpsPlatformStaffInDb(db, {
    staffId: input.staffId,
    reason,
    allowedRoles: DISPUTE_EVIDENCE_WRITE_ROLES,
  })
  const nowMs = (input.now ?? new Date()).getTime()

  return db.asPlatform({ staffId: verified.staffId, reason }, async (tx) => {
    const lockRes = await tx.query<SqlDisputeRow>(`SELECT ${DISPUTE_SELECT_COLUMNS} FROM dispute WHERE id = $1::uuid FOR UPDATE`, [disputeId])
    const currentRow = lockRes.rows[0]
    if (!currentRow) {
      throw new AppError('not_found', 'Dispute case not found')
    }
    const current = mapDisputeRow(currentRow, nowMs)
    if (current.status === 'SUBMITTED') {
      return { ok: false, code: 'already_submitted', dispute: current }
    }
    if (current.status === 'WON' || current.status === 'LOST') {
      return { ok: false, code: 'dispute_closed', dispute: current }
    }
    if (current.isDeadlinePassed) {
      return { ok: false, code: 'deadline_passed', dispute: current }
    }
    if (!current.allReady) {
      return {
        ok: false,
        code: 'evidence_incomplete',
        missingItems: current.missingItems,
        dispute: current,
      }
    }

    const updRes = await tx.query<SqlDisputeRow>(
      `UPDATE dispute
          SET status = 'SUBMITTED',
              submitted_by = $2::uuid
        WHERE id = $1::uuid
        RETURNING ${DISPUTE_SELECT_COLUMNS}`,
      [disputeId, verified.staffId],
    )
    const submittedRow = updRes.rows[0]
    if (!submittedRow) {
      throw new AppError('internal', 'Failed to mark dispute evidence as submitted')
    }

    const receiptMode = sandbox ? 'SANDBOX' : 'LIVE'
    const receiptLabel = sandbox ? '沙箱' : '生产'

    const actionRes = await tx.query<{ id: string }>(
      `INSERT INTO staff_action (
         staff_id, tenant_id, action_type, target_type, target_ref,
         params, reason, risk_level, review_mode, idempotency_key
       ) VALUES (
         $1::uuid, $2::uuid, 'REFUND_REQUEST_DECISION', 'dispute', $3,
         $4::jsonb, $5, 'NORMAL', 'NONE', $6
       )
       RETURNING id`,
      [
        verified.staffId,
        current.tenantId,
        disputeId,
        JSON.stringify({
          operation: 'SUBMIT_DISPUTE_EVIDENCE',
          provider: current.provider,
          providerDisputeId: current.providerDisputeId,
          itemCount: current.evidenceChecklist.length,
          receiptMode,
          receiptLabel,
        }),
        reason,
        idempotencyKey,
      ],
    )
    const staffActionId = actionRes.rows[0]?.id?.toLowerCase()
    if (!staffActionId) {
      throw new AppError('internal', 'Failed to record staff_action for dispute evidence submission')
    }

    await appendDisputeAudit(tx, {
      tenantId: current.tenantId,
      staffId: verified.staffId,
      action: 'dispute.evidence.submitted',
      disputeId,
      reason,
      metadata: {
        staffActionId,
        idempotencyKey,
        provider: current.provider,
        providerDisputeId: current.providerDisputeId,
        itemCount: current.evidenceChecklist.length,
        receiptMode,
        receiptLabel,
      },
    })

    return {
      ok: true,
      dispute: mapDisputeRow(submittedRow, nowMs),
      staffActionId,
      receiptMode,
      receiptLabel,
    }
  })
}

/**
 * 幂等记录支付机构拒付回调：依赖 UNIQUE(tenant_id, provider, provider_dispute_id)，
 * 同一争议重复回调不新建第二条记录，返回既有争议快照与 created=false。
 */
export async function recordDisputeFromWebhookInDb(
  db: Db,
  input: {
    readonly staffId: string
    readonly id?: string
    readonly tenantId: string
    readonly paymentRequestId: string
    readonly provider: 'PAYPAL' | 'AIRWALLEX'
    readonly providerDisputeId: string
    readonly currency: string
    readonly amountMinor: number
    readonly reasonCode?: string | null
    readonly evidenceDueAtIso?: string | null
    readonly openedAtIso: string
    readonly reason?: string
    readonly now?: Date
  },
): Promise<{ readonly created: boolean; readonly dispute: OpsDisputeCaseRecord }> {
  const tenantId = assertOpsUuid(input.tenantId, 'tenantId')
  const paymentRequestId = assertOpsUuid(input.paymentRequestId, 'paymentRequestId')
  const explicitId = input.id !== undefined ? assertOpsUuid(input.id, 'id') : null
  const providerDisputeId = input.providerDisputeId.trim()
  if (providerDisputeId.length < 1 || providerDisputeId.length > 200) {
    throw new AppError('invalid_input', 'providerDisputeId must be 1-200 characters')
  }
  const reason = input.reason?.trim() || `接收支付机构 ${input.provider} 拒付回调`
  const verified = await verifyOpsPlatformStaffInDb(db, {
    staffId: input.staffId,
    reason,
    allowedRoles: DISPUTE_EVIDENCE_WRITE_ROLES,
  })
  const nowMs = (input.now ?? new Date()).getTime()

  return db.asPlatform({ staffId: verified.staffId, reason }, async (tx) => {
    const inserted = explicitId
      ? await tx.query<SqlDisputeRow>(
          `INSERT INTO dispute (
             id, tenant_id, payment_request_id, provider, provider_dispute_id,
             currency, amount_minor, reason_code, evidence_due_at, opened_at
           ) VALUES (
             $1::uuid, $2::uuid, $3::uuid, $4, $5,
             $6, $7::bigint, $8, $9::timestamptz, $10::timestamptz
           )
           ON CONFLICT (tenant_id, provider, provider_dispute_id) DO NOTHING
           RETURNING ${DISPUTE_SELECT_COLUMNS}`,
          [
            explicitId,
            tenantId,
            paymentRequestId,
            input.provider,
            providerDisputeId,
            input.currency,
            input.amountMinor,
            input.reasonCode ?? null,
            input.evidenceDueAtIso ?? null,
            input.openedAtIso,
          ],
        )
      : await tx.query<SqlDisputeRow>(
          `INSERT INTO dispute (
             tenant_id, payment_request_id, provider, provider_dispute_id,
             currency, amount_minor, reason_code, evidence_due_at, opened_at
           ) VALUES (
             $1::uuid, $2::uuid, $3, $4,
             $5, $6::bigint, $7, $8::timestamptz, $9::timestamptz
           )
           ON CONFLICT (tenant_id, provider, provider_dispute_id) DO NOTHING
           RETURNING ${DISPUTE_SELECT_COLUMNS}`,
          [
            tenantId,
            paymentRequestId,
            input.provider,
            providerDisputeId,
            input.currency,
            input.amountMinor,
            input.reasonCode ?? null,
            input.evidenceDueAtIso ?? null,
            input.openedAtIso,
          ],
        )

    const insertedRow = inserted.rows[0]
    if (insertedRow) {
      return { created: true, dispute: mapDisputeRow(insertedRow, nowMs) }
    }

    const existing = await tx.query<SqlDisputeRow>(
      `SELECT ${DISPUTE_SELECT_COLUMNS}
         FROM dispute
        WHERE tenant_id = $1::uuid AND provider = $2 AND provider_dispute_id = $3`,
      [tenantId, input.provider, providerDisputeId],
    )
    const existingRow = existing.rows[0]
    if (!existingRow) {
      throw new AppError('internal', 'Dispute row not found after idempotent conflict')
    }
    return { created: false, dispute: mapDisputeRow(existingRow, nowMs) }
  })
}
