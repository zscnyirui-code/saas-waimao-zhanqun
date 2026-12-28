// 运营台 /appeals 与 /api/ops/appeals：真实 PostgreSQL 商户处置申诉查询、独立复核人裁决（I2-06）与 staff_action 审计留痕。

import { createHash, randomUUID } from 'node:crypto'
import { AppError, isAppError, type StaffRole } from '@platform/core'
import { isRefUuid, toMerchantRef } from '@/app/merchant-ref'
import type { getOpsDb } from '@/server/db'
import { requireOpsApiStaff } from '@/server/ops-api-http'
import { notifyMerchantMembers } from '@/server/ops-notify'
import { isValidOpsUuid, type OpsVerifiedStaff, verifyOpsPlatformStaffInDb } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'

type OpsDb = Awaited<ReturnType<typeof getOpsDb>>

export const APPEAL_DECISION_ROLES: readonly StaffRole[] = ['PLATFORM_ADMIN', 'OPERATIONS', 'REVIEWER']

const RAW_UUID_GLOBAL_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const RAW_UUID_SINGLE_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const SHORT_ENF_REF_RE = /^ENF-[0-9A-F]{8}$/i
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_.:-]{16,128}$/

function shaHex(value: string, length: number): string {
  return createHash('sha256').update(value.trim().toLowerCase()).digest('hex').toUpperCase().slice(0, length)
}

export function toShortEnforcementRef(id: string): string {
  const trimmed = id.trim()
  if (SHORT_ENF_REF_RE.test(trimmed)) return trimmed.toUpperCase()
  return `ENF-${shaHex(trimmed, 8)}`
}

export function toShortAppealTenantRef(tenantId: string): string {
  return isRefUuid(tenantId) ? toMerchantRef(tenantId, 'TNT') : `TNT-${shaHex(tenantId, 6)}`
}

export function toShortAppealStaffRef(staffId: string): string {
  return `STF-${shaHex(staffId, 6)}`
}

export function toShortAppealAuditRef(staffActionId: string): string {
  return `AUD-${shaHex(staffActionId, 8)}`
}

export function redactAppealRawUuids(value: string): string {
  return value.replace(RAW_UUID_GLOBAL_RE, (matched) => `REF-${shaHex(matched, 8)}`)
}

export function canDecideOpsAppeals(staffRole: StaffRole, qaTenantIds?: readonly string[]): boolean {
  if (qaTenantIds) return false
  return APPEAL_DECISION_ROLES.includes(staffRole)
}

export interface OpsAppealRow {
  readonly id: string
  readonly tenant: string
  readonly submittedAtIso: string
  readonly outcome: 'UPHELD' | 'OVERTURNED' | null
  readonly appealText: string
}

export interface OpsAppealCaseItem {
  readonly actionRef: string
  readonly tenantRef: string
  readonly tenantName: string
  readonly tenantNameZh: string
  readonly tenantSlug: string
  readonly kind: 'WARNING' | 'PAGE_TAKEDOWN' | 'SITE_FREEZE' | 'SERVICE_TERMINATION'
  readonly policyCode: string
  readonly merchantNotice: string
  readonly status: 'ACTIVE' | 'LIFTED' | 'OVERTURNED'
  readonly decidedByRef: string
  readonly decidedByName: string
  readonly decidedAtIso: string
  readonly isSelfDecider: boolean
  readonly appealText: string
  readonly submittedAtIso: string
  readonly outcome: 'UPHELD' | 'OVERTURNED' | null
  readonly reviewedByRef: string | null
  readonly reviewedByName: string | null
  readonly appealDecidedAtIso: string | null
  readonly decisionNote: string | null
  readonly canCurrentStaffDecide: boolean
}

export interface OpsAppealsSnapshot {
  readonly canDecide: boolean
  readonly currentStaffRef: string
  readonly currentStaffRole: StaffRole
  readonly appeals: readonly OpsAppealCaseItem[]
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

export async function readOpsAppealsSnapshot(
  db: OpsDb,
  input: {
    readonly staff: Pick<OpsVerifiedStaff, 'staffId' | 'staffRole'>
    readonly qaTenantIds?: readonly string[]
  },
): Promise<OpsAppealsSnapshot> {
  const reason = '运营台读取商户申诉与裁决台账'
  const canDecide = canDecideOpsAppeals(input.staff.staffRole, input.qaTenantIds)
  const actorLower = input.staff.staffId.toLowerCase()
  const qaScope = input.qaTenantIds ? [...input.qaTenantIds] : null

  const appeals = await db.asPlatform({ staffId: input.staff.staffId, reason }, async (tx) => {
    const res = await tx.query<{
      id: string
      tenant_id: string
      tenant_legal_name: string
      tenant_display_zh: string
      tenant_slug: string
      kind: 'WARNING' | 'PAGE_TAKEDOWN' | 'SITE_FREEZE' | 'SERVICE_TERMINATION'
      policy_code: string
      merchant_notice: string
      status: 'ACTIVE' | 'LIFTED' | 'OVERTURNED'
      decided_by: string
      decided_by_name: string
      decided_at: Date | string
      appeal_text: string | null
      appeal_submitted_at: Date | string
      appeal_reviewed_by: string | null
      appeal_reviewed_by_name: string | null
      appeal_decided_at: Date | string | null
      appeal_outcome: 'UPHELD' | 'OVERTURNED' | null
      appeal_decision_note: string | null
    }>(
      `SELECT e.id::text AS id,
              e.tenant_id::text AS tenant_id,
              t.legal_name AS tenant_legal_name,
              COALESCE(NULLIF(btrim(t.display_name_zh), ''), t.legal_name) AS tenant_display_zh,
              t.slug AS tenant_slug,
              e.kind,
              e.policy_code,
              e.merchant_notice,
              e.status,
              e.decided_by::text AS decided_by,
              du.display_name AS decided_by_name,
              e.decided_at,
              e.appeal_text,
              e.appeal_submitted_at,
              e.appeal_reviewed_by::text AS appeal_reviewed_by,
              ru.display_name AS appeal_reviewed_by_name,
              e.appeal_decided_at,
              e.appeal_outcome,
              e.appeal_decision_note
         FROM enforcement_action e
         JOIN tenant t ON t.id = e.tenant_id
         JOIN user_account du ON du.id = e.decided_by
         LEFT JOIN user_account ru ON ru.id = e.appeal_reviewed_by
        WHERE e.appeal_submitted_at IS NOT NULL
          AND ($1::uuid[] IS NULL OR e.tenant_id = ANY($1::uuid[]))
        ORDER BY (e.appeal_outcome IS NULL) DESC, e.appeal_submitted_at DESC
        LIMIT 100`,
      [qaScope],
    )

    return res.rows.map((r): OpsAppealCaseItem => {
      const isSelfDecider = r.decided_by.toLowerCase() === actorLower
      const pending = r.appeal_outcome === null && r.status === 'ACTIVE'
      return {
        actionRef: toShortEnforcementRef(r.id),
        tenantRef: toShortAppealTenantRef(r.tenant_id),
        tenantName: redactAppealRawUuids(r.tenant_legal_name),
        tenantNameZh: redactAppealRawUuids(r.tenant_display_zh),
        tenantSlug: r.tenant_slug,
        kind: r.kind,
        policyCode: r.policy_code,
        merchantNotice: redactAppealRawUuids(r.merchant_notice),
        status: r.status,
        decidedByRef: toShortAppealStaffRef(r.decided_by),
        decidedByName: redactAppealRawUuids(r.decided_by_name),
        decidedAtIso: toIso(r.decided_at),
        isSelfDecider,
        appealText: redactAppealRawUuids(r.appeal_text ?? ''),
        submittedAtIso: toIso(r.appeal_submitted_at),
        outcome: r.appeal_outcome,
        reviewedByRef: r.appeal_reviewed_by ? toShortAppealStaffRef(r.appeal_reviewed_by) : null,
        reviewedByName: r.appeal_reviewed_by_name ? redactAppealRawUuids(r.appeal_reviewed_by_name) : null,
        appealDecidedAtIso: r.appeal_decided_at ? toIso(r.appeal_decided_at) : null,
        decisionNote: r.appeal_decision_note ? redactAppealRawUuids(r.appeal_decision_note) : null,
        canCurrentStaffDecide: canDecide && pending && !isSelfDecider,
      }
    })
  })

  return {
    canDecide,
    currentStaffRef: toShortAppealStaffRef(input.staff.staffId),
    currentStaffRole: input.staff.staffRole,
    appeals,
  }
}

/** 服务端摘要读取（按内部编号，不向页面或接口输出）；受限会话只看自己的商户；读不到返回 null */
export async function loadOpsAppeals(): Promise<readonly OpsAppealRow[] | null> {
  try {
    const reason = '运营台读取申诉记录'
    const auth = await requireOpsApiStaff(reason)
    if (auth instanceof Response) return null
    const res = await auth.db.asPlatform({ staffId: auth.staff.staffId, reason }, (tx) =>
      tx.query<{
        id: string
        tenant: string
        appeal_submitted_at: Date | string
        appeal_outcome: 'UPHELD' | 'OVERTURNED' | null
        appeal_text: string | null
      }>(
        `SELECT e.id::text AS id, t.legal_name AS tenant, e.appeal_submitted_at, e.appeal_outcome, e.appeal_text
           FROM enforcement_action e JOIN tenant t ON t.id = e.tenant_id
          WHERE e.appeal_submitted_at IS NOT NULL AND ($1::uuid[] IS NULL OR e.tenant_id = ANY($1::uuid[]))
          ORDER BY e.appeal_submitted_at DESC LIMIT 100`,
        [auth.qaTenantIds ? [...auth.qaTenantIds] : null],
      ),
    )
    return res.rows.map((r) => ({
      id: r.id,
      tenant: redactAppealRawUuids(r.tenant),
      submittedAtIso: toIso(r.appeal_submitted_at),
      outcome: r.appeal_outcome,
      appealText: redactAppealRawUuids(r.appeal_text ?? ''),
    }))
  } catch {
    return null
  }
}

export interface DecideOpsAppealResult {
  readonly ok: true
  readonly actionRef: string
  readonly auditRef: string
  readonly outcome: 'UPHELD' | 'OVERTURNED'
  readonly status: 'ACTIVE' | 'LIFTED' | 'OVERTURNED'
  readonly decidedAtIso: string
}

export async function decideOpsAppealInDb(
  db: OpsDb,
  input: {
    readonly staff: Pick<OpsVerifiedStaff, 'staffId' | 'staffRole'>
    readonly qaTenantIds?: readonly string[]
    readonly body: Readonly<Record<string, unknown>>
  },
): Promise<DecideOpsAppealResult> {
  if (!canDecideOpsAppeals(input.staff.staffRole, input.qaTenantIds)) {
    throw new AppError('forbidden', 'Staff role cannot adjudicate appeals')
  }

  const rawRefCandidate = input.body.actionRef ?? input.body.actionId
  const rawRef = typeof rawRefCandidate === 'string' ? rawRefCandidate.trim() : ''
  const isUuidRef = isValidOpsUuid(rawRef)
  const isShortRef = SHORT_ENF_REF_RE.test(rawRef)
  if (!isUuidRef && !isShortRef) {
    throw new AppError('invalid_input', 'Invalid enforcement appeal reference')
  }

  const outcome = input.body.outcome
  if (outcome !== 'UPHELD' && outcome !== 'OVERTURNED') {
    throw new AppError('invalid_input', 'Invalid appeal outcome')
  }

  const rawNote = input.body.decisionNote ?? input.body.reason
  const decisionNote = typeof rawNote === 'string' ? rawNote.trim() : ''
  if (decisionNote.length < 4 || decisionNote.length > 2000 || RAW_UUID_SINGLE_RE.test(decisionNote)) {
    throw new AppError('invalid_input', 'Invalid appeal decision note')
  }

  const idempotencyKey = typeof input.body.idempotencyKey === 'string' ? input.body.idempotencyKey.trim() : ''
  if (!IDEMPOTENCY_KEY_RE.test(idempotencyKey)) {
    throw new AppError('invalid_input', 'Invalid idempotency key')
  }

  const actor = input.staff.staffId.toLowerCase()

  return db.asPlatform({ staffId: actor, reason: decisionNote }, async (tx) => {
    let targetId: string | null = isUuidRef ? rawRef.toLowerCase() : null
    if (!targetId) {
      const normalizedShort = rawRef.toUpperCase()
      const candidates = await tx.query<{ id: string }>(
        `SELECT id::text AS id
           FROM enforcement_action
          WHERE appeal_submitted_at IS NOT NULL
          ORDER BY appeal_submitted_at DESC
          LIMIT 500`,
      )
      targetId = candidates.rows.find((row) => toShortEnforcementRef(row.id) === normalizedShort)?.id ?? null
    }

    if (!targetId) {
      throw new AppError('not_found', 'Appeal record not found')
    }

    const lockedRes = await tx.query<{
      id: string
      tenant_id: string
      kind: 'WARNING' | 'PAGE_TAKEDOWN' | 'SITE_FREEZE' | 'SERVICE_TERMINATION'
      status: 'ACTIVE' | 'LIFTED' | 'OVERTURNED'
      decided_by: string
      appeal_submitted_at: Date | string | null
      appeal_outcome: 'UPHELD' | 'OVERTURNED' | null
      appeal_decided_at: Date | string | null
    }>(
      `SELECT id::text AS id,
              tenant_id::text AS tenant_id,
              kind,
              status,
              decided_by::text AS decided_by,
              appeal_submitted_at,
              appeal_outcome,
              appeal_decided_at
         FROM enforcement_action
        WHERE id = $1::uuid
          FOR UPDATE`,
      [targetId],
    )

    const target = lockedRes.rows[0]
    if (!target?.appeal_submitted_at) {
      throw new AppError('not_found', 'Appeal record not found')
    }

    // Idempotent replay check if this exact idempotency_key already completed
    const existingAction = await tx.query<{ id: string; target_ref: string }>(
      `SELECT id::text AS id, target_ref
         FROM staff_action
        WHERE idempotency_key = $1
          AND staff_id = $2::uuid
          AND action_type = 'APPEAL_DECISION'`,
      [idempotencyKey, actor],
    )
    if (existingAction.rows[0] && existingAction.rows[0].target_ref === target.id && target.appeal_outcome === outcome && target.appeal_decided_at) {
      return {
        ok: true,
        actionRef: toShortEnforcementRef(target.id),
        auditRef: toShortAppealAuditRef(existingAction.rows[0].id),
        outcome,
        status: target.status,
        decidedAtIso: toIso(target.appeal_decided_at),
      }
    }

    if (target.appeal_outcome !== null || target.status !== 'ACTIVE') {
      throw new AppError('conflict', 'appeal_already_decided')
    }

    if (target.decided_by.toLowerCase() === actor) {
      throw new AppError('conflict', 'independent_reviewer_required')
    }

    const updatedRes = await tx.query<{
      status: 'ACTIVE' | 'LIFTED' | 'OVERTURNED'
      appeal_decided_at: Date | string
    }>(
      `UPDATE enforcement_action
          SET appeal_reviewed_by = $2::uuid,
              appeal_outcome = $3,
              appeal_decision_note = $4
        WHERE id = $1::uuid
      RETURNING status, appeal_decided_at`,
      [target.id, actor, outcome, decisionNote],
    )
    const updated = updatedRes.rows[0]
    if (!updated) {
      throw new AppError('conflict', 'appeal_update_failed')
    }

    if (target.kind === 'SITE_FREEZE' && outcome === 'OVERTURNED') {
      const remainingFreeze = await tx.query(
        `SELECT 1
           FROM enforcement_action
          WHERE tenant_id = $1::uuid
            AND kind = 'SITE_FREEZE'
            AND status = 'ACTIVE'
          LIMIT 1`,
        [target.tenant_id],
      )
      if (remainingFreeze.rows.length === 0) {
        await tx.query(
          `UPDATE tenant
              SET site_status = i2_demanded_site_status(id)
            WHERE id = $1::uuid
              AND site_status = 'FROZEN'`,
          [target.tenant_id],
        )
      }
    }

    const staffActionRes = await tx.query<{ id: string }>(
      `INSERT INTO staff_action (
         staff_id, tenant_id, action_type, target_type, target_ref, params, reason, risk_level, review_mode, idempotency_key
       ) VALUES (
         $1::uuid, $2::uuid, 'APPEAL_DECISION', 'enforcement_action', $3, jsonb_build_object('outcome', $4::text), $5, 'NORMAL', 'NONE', $6
       )
       RETURNING id::text AS id`,
      [actor, target.tenant_id, target.id, outcome, decisionNote, idempotencyKey],
    )
    const staffActionId = staffActionRes.rows[0]?.id
    if (!staffActionId) {
      throw new AppError('conflict', 'staff_action_insert_failed')
    }
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, access_reason)
       VALUES ($1::uuid, 'STAFF', $2::uuid, $3, 'enforcement', $4::uuid, $5)`,
      [target.tenant_id, actor, outcome === 'UPHELD' ? 'enforcement.appeal_upheld' : 'enforcement.appeal_overturned', target.id, decisionNote],
    )
    // the result reaches the merchant in the same transaction
    await notifyMerchantMembers(tx, {
      tenantIds: [target.tenant_id],
      roles: ['OWNER', 'ADMIN'],
      eventType: 'appeal.decided',
      payload: { enforcementId: target.id, outcome },
      dedupeKey: `appeal.decided:${target.id}`,
    })

    return {
      ok: true,
      actionRef: toShortEnforcementRef(target.id),
      auditRef: toShortAppealAuditRef(staffActionId),
      outcome,
      status: updated.status,
      decidedAtIso: toIso(updated.appeal_decided_at),
    }
  })
}

/** The same decision for a caller that holds only a staff id: the role is read from the database, and a second decision is refused. */
export async function decideOpsAppeal(db: OpsDb, staffId: string, body: Readonly<Record<string, unknown>>): Promise<void> {
  const note = typeof body.note === 'string' ? body.note.trim() : ''
  const staff = await verifyOpsPlatformStaffInDb(db, { staffId, reason: '运营台裁决商户申诉', allowedRoles: APPEAL_DECISION_ROLES })
  try {
    await decideOpsAppealInDb(db, {
      staff,
      body: { actionId: body.actionId, outcome: body.outcome, decisionNote: note, idempotencyKey: `appeal-decision:${randomUUID()}` },
    })
  } catch (error) {
    if (isAppError(error) && error.message === 'independent_reviewer_required') throw new AppError('forbidden', error.message)
    throw error
  }
}
