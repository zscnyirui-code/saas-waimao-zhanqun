// OPS-MIG-KYB-CASE-VERSION（Wave 4 Track-4 P1 · DISPATCH-2026-12-15 §2-M4）：
// 平台运营台企业验证（kyb_case）乐观并发版本（version）快照读取、乐观锁判定与高危双人复核（SECOND_PERSON / DELAYED）PostgreSQL 仓储。
// 严格遵循 DB_ENTRY=ops（app_platform）最小权限边界、UUID 员工会话核验与 0130 / 0920 / 0960 / 1016 数据库约束。

import { AppError, type StaffRole } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { assertOpsDbEntry, assertOpsUuid, verifyOpsPlatformStaffInDb } from './ops-platform-wiring.ts'

export const KYB_CASE_DECISION_WRITE_ROLES: readonly StaffRole[] = ['PLATFORM_ADMIN', 'OPERATIONS'] as const
export const KYB_CASE_DECISION_READ_ROLES: readonly StaffRole[] = ['PLATFORM_ADMIN', 'OPERATIONS', 'REVIEWER', 'SUPPORT', 'FINANCE_OPS'] as const

/** The refusal of a second proposal while one waits */
export const KYB_DECISION_WAITING = 'a decision on this case is already waiting for the second person'

/** The refusal of a one-person decision on a high-risk case, or on one that neither the row nor the request assesses */
export const KYB_SECOND_PERSON_REQUIRED = 'this case needs a second staff member'

export const KYB_CASE_DECISION_STATUSES = ['APPROVED', 'NEEDS_INFO', 'REJECTED'] as const
export type OpsKybDecisionStatus = (typeof KYB_CASE_DECISION_STATUSES)[number]

export type OpsKybCaseStatus = 'NOT_SUBMITTED' | 'IN_REVIEW' | 'APPROVED' | 'NEEDS_INFO' | 'REJECTED'
export type OpsKybRiskLevel = 'LOW' | 'MEDIUM' | 'HIGH'
export type OpsKybRegistryCheck = 'MATCH' | 'MISMATCH' | 'UNAVAILABLE'
export type OpsStaffRiskLevel = 'NORMAL' | 'HIGH'
export type OpsStaffReviewMode = 'NONE' | 'SECOND_PERSON' | 'DELAYED'

const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_.:-]{16,128}$/

export interface OpsKybCaseSnapshot {
  readonly id: string
  readonly tenantId: string
  readonly version: number
  readonly status: OpsKybCaseStatus
  readonly reviewRound: number
  readonly appealUsed: boolean
  readonly registrationCountry: string | null
  readonly registrationNo: string | null
  readonly legalName: string | null
  readonly riskLevel: OpsKybRiskLevel | null
  readonly riskScore: number | null
  readonly registryCheck: OpsKybRegistryCheck | null
  readonly decidedBy: string | null
  readonly decidedAtIso: string | null
  readonly decisionReason: string | null
  readonly approvedAtIso: string | null
  readonly submittedAtIso: string | null
  readonly updatedAtIso: string
}

export type DecideKybCaseResult =
  | {
      readonly ok: true
      readonly status: 'EFFECTIVE' | 'PENDING_REVIEW'
      readonly staffActionId: string
      readonly previousVersion: number
      readonly committedVersion: number
      readonly kybCase: OpsKybCaseSnapshot
    }
  | {
      readonly ok: false
      readonly code: 'version_conflict'
      readonly expectedVersion: number
      readonly latestVersion: number
      readonly latestCase: OpsKybCaseSnapshot
    }

interface SqlKybCaseRow {
  id: string
  tenant_id: string
  version: number | string
  status: OpsKybCaseStatus
  review_round: number | string
  appeal_used: boolean
  registration_country: string | null
  registration_no: string | null
  legal_name: string | null
  risk_level: OpsKybRiskLevel | null
  risk_score: number | string | null
  registry_check: OpsKybRegistryCheck | null
  decided_by: string | null
  decided_at: Date | string | null
  decision_reason: string | null
  approved_at: Date | string | null
  submitted_at: Date | string | null
  updated_at: Date | string
}

interface SqlPendingStaffActionRow {
  id: string
  staff_id: string
  tenant_id: string | null
  action_type: string
  target_type: string | null
  target_ref: string | null
  params: unknown
  reason: string
  review_mode: OpsStaffReviewMode
  status: 'PENDING_REVIEW' | 'EFFECTIVE' | 'REVOKED'
}

const KYB_CASE_SELECT_COLUMNS = `
  id,
  tenant_id,
  version,
  status,
  review_round,
  appeal_used,
  registration_country,
  registration_no,
  legal_name,
  risk_level,
  risk_score,
  registry_check,
  decided_by,
  decided_at,
  decision_reason,
  approved_at,
  submitted_at,
  updated_at
`

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function toOptionalIso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  return toIso(value)
}

function mapKybCaseRow(row: SqlKybCaseRow): OpsKybCaseSnapshot {
  return {
    id: row.id.toLowerCase(),
    tenantId: row.tenant_id.toLowerCase(),
    version: Number(row.version),
    status: row.status,
    reviewRound: Number(row.review_round),
    appealUsed: Boolean(row.appeal_used),
    registrationCountry: row.registration_country ? row.registration_country.trim() : null,
    registrationNo: row.registration_no,
    legalName: row.legal_name,
    riskLevel: row.risk_level,
    riskScore: row.risk_score === null || row.risk_score === undefined ? null : Number(row.risk_score),
    registryCheck: row.registry_check,
    decidedBy: row.decided_by ? row.decided_by.toLowerCase() : null,
    decidedAtIso: toOptionalIso(row.decided_at),
    decisionReason: row.decision_reason,
    approvedAtIso: toOptionalIso(row.approved_at),
    submittedAtIso: toOptionalIso(row.submitted_at),
    updatedAtIso: toIso(row.updated_at),
  }
}

function assertPositiveExpectedVersion(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1) {
    throw new AppError('invalid_input', 'expectedVersion must be a positive integer (>= 1)')
  }
  return raw
}

function assertDecisionStatus(raw: unknown): OpsKybDecisionStatus {
  if (typeof raw !== 'string' || !(KYB_CASE_DECISION_STATUSES as readonly string[]).includes(raw)) {
    throw new AppError('invalid_input', 'decision must be APPROVED, NEEDS_INFO, or REJECTED')
  }
  return raw as OpsKybDecisionStatus
}

function assertDecisionReason(raw: unknown, fieldName = 'reason'): string {
  if (typeof raw !== 'string') {
    throw new AppError('invalid_input', `${fieldName} is required`)
  }
  const trimmed = raw.trim()
  if (trimmed.length < 4 || trimmed.length > 2000) {
    throw new AppError('invalid_input', `${fieldName} must be between 4 and 2000 characters`)
  }
  return trimmed
}

/** What "request more information" asks of the merchant (A4-12): item codes plus a note written for the merchant */
function assertMerchantRequest(raw: unknown): { items: string[]; note: string } | null {
  if (raw === undefined || raw === null) return null
  const { items = [], note = '' } = raw as { items?: unknown; note?: unknown }
  if (!Array.isArray(items) || items.length > 10 || !items.every((item) => typeof item === 'string' && /^[A-Z_]{3,60}$/.test(item))) {
    throw new AppError('invalid_input', 'merchantRequest.items must be a list of item codes')
  }
  if (typeof note !== 'string' || note.length > 2000) throw new AppError('invalid_input', 'merchantRequest.note must be at most 2000 characters')
  return { items: items as string[], note: note.trim() }
}

/** what this decision tells the merchant: items only with a request for information, a note also with a rejection */
function merchantMessageFor(decision: string, raw: unknown) {
  if (decision !== 'NEEDS_INFO' && decision !== 'REJECTED') return null
  const message = assertMerchantRequest(raw)
  return message && decision === 'REJECTED' ? { items: [], note: message.note } : message
}

function assertIdempotencyKey(raw: unknown): string {
  if (typeof raw !== 'string' || !IDEMPOTENCY_KEY_RE.test(raw.trim())) {
    throw new AppError('invalid_input', 'idempotencyKey must be 16-128 characters matching [A-Za-z0-9_.:-]')
  }
  return raw.trim()
}

function assertOptionalRiskLevel(raw: unknown): OpsKybRiskLevel | null {
  if (raw === undefined || raw === null) return null
  if (raw === 'LOW' || raw === 'MEDIUM' || raw === 'HIGH') return raw
  throw new AppError('invalid_input', 'riskLevel must be LOW, MEDIUM, or HIGH')
}

function assertOptionalRiskScore(raw: unknown): number | null {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 || raw > 100) {
    throw new AppError('invalid_input', 'riskScore must be a finite number between 0 and 100')
  }
  return raw
}

async function readKybCaseByIdOrThrow(tx: Tx, caseId: string, forUpdate = false): Promise<SqlKybCaseRow> {
  const lockClause = forUpdate ? ' FOR UPDATE' : ''
  const res = await tx.query<SqlKybCaseRow>(
    `SELECT ${KYB_CASE_SELECT_COLUMNS}
       FROM kyb_case
      WHERE id = $1::uuid${lockClause}`,
    [caseId],
  )
  const row = res.rows[0]
  if (!row) {
    throw new AppError('not_found', `KYB case not found: ${caseId}`)
  }
  return row
}

function parseActionParamsObject(raw: unknown): Record<string, unknown> {
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      return {}
    }
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>
  }
  return {}
}

/** 读取单件企业验证案件快照（含乐观锁 version），要求 DB_ENTRY=ops 及有效员工会话 */
export async function getOpsKybCaseSnapshotInDb(
  db: Db,
  input: {
    readonly staffId: string
    readonly caseId: string
    readonly reason?: string
  },
): Promise<OpsKybCaseSnapshot> {
  assertOpsDbEntry(db)
  const caseId = assertOpsUuid(input.caseId, 'caseId')
  const reason = input.reason?.trim() && input.reason.trim().length >= 4 ? input.reason.trim() : '查看企业验证案件状态与乐观锁版本快照'
  const verified = await verifyOpsPlatformStaffInDb(db, {
    staffId: input.staffId,
    reason,
    allowedRoles: KYB_CASE_DECISION_READ_ROLES,
  })

  return db.asPlatform({ staffId: verified.staffId, reason }, async (tx) => {
    const row = await readKybCaseByIdOrThrow(tx, caseId, false)
    return mapKybCaseRow(row)
  })
}

/** A4-01：企业验证通过的商户由 T0 升为 T1（域名、收录等能力以此为准） */
async function grantVerifiedTrust(tx: { query: (sql: string, params?: unknown[]) => Promise<unknown> }, tenantId: string): Promise<void> {
  await tx.query(`UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now() WHERE id = $1::uuid AND trust_level = 'T0'`, [tenantId])
}

/** The merchant's appeal is answered by the approval: close its ticket in the same transaction */
async function closeKybAppealTickets(tx: Tx, caseId: string, staffId: string, reason: string): Promise<void> {
  const closed = await tx.query<{ id: string; tenant_id: string }>(
    `UPDATE ticket SET status = 'CLOSED', assignee_id = COALESCE(assignee_id, $2::uuid)
      WHERE category = 'KYB' AND subject = 'KYB appeal' AND context->>'kybCaseId' = $1 AND status <> 'CLOSED'
        AND tenant_id = (SELECT tenant_id FROM kyb_case WHERE id = $1::uuid)
      RETURNING id, tenant_id`,
    [caseId, staffId],
  )
  for (const ticket of closed.rows) {
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, access_reason)
       VALUES ($1::uuid, 'STAFF', $2::uuid, 'support.ticket.close', 'ticket', $3::uuid, $4)`,
      [ticket.tenant_id, staffId, ticket.id, reason.slice(0, 500)],
    )
  }
}

/**
 * 按 expectedVersion 乐观锁对企业验证案件作出平台判定（APPROVED / NEEDS_INFO / REJECTED）：
 * - 若当前库内 version !== expectedVersion，返回 `{ ok: false, code: 'version_conflict', expectedVersion, latestVersion, latestCase }`，不改写案件、不生成 staff_action；
 * - 若 reviewMode 为 NONE（常规 NORMAL 风险），在同一事务内执行 `UPDATE kyb_case ... WHERE id = $1 AND version = $2`（触发器自动递增 version）并落盘 EFFECTIVE staff_action（KYB_DECISION）；
 * - 若 staffRiskLevel 为 HIGH（必须显式带 SECOND_PERSON 或 DELAYED），校验版本一致后仅写入 PENDING_REVIEW staff_action，待复核生效后再原子更新案件。
 */
export async function decideKybCaseInDb(
  db: Db,
  input: {
    readonly staffId: string
    readonly caseId: string
    readonly expectedVersion: number
    readonly decision: OpsKybDecisionStatus
    readonly reason: string
    readonly idempotencyKey: string
    /** shown to the merchant with NEEDS_INFO or REJECTED; ignored for other decisions */
    readonly merchantRequest?: unknown
    readonly riskLevel?: OpsKybRiskLevel | null
    readonly riskScore?: number | null
    readonly ruleVersion?: string | null
    readonly nextReviewAtIso?: string | null
    readonly staffRiskLevel?: OpsStaffRiskLevel
    readonly reviewMode?: OpsStaffReviewMode
    readonly delayedEffectiveAtIso?: string | null
  },
): Promise<DecideKybCaseResult> {
  assertOpsDbEntry(db)
  const caseId = assertOpsUuid(input.caseId, 'caseId')
  const expectedVersion = assertPositiveExpectedVersion(input.expectedVersion)
  const decision = assertDecisionStatus(input.decision)
  const reason = assertDecisionReason(input.reason, 'reason')
  const idempotencyKey = assertIdempotencyKey(input.idempotencyKey)
  const merchantRequest = merchantMessageFor(decision, input.merchantRequest)
  const riskLevel = assertOptionalRiskLevel(input.riskLevel)
  const riskScore = assertOptionalRiskScore(input.riskScore)
  const ruleVersion = input.ruleVersion?.trim() || null
  const nextReviewAtIso = input.nextReviewAtIso?.trim() || null

  const staffRiskLevel: OpsStaffRiskLevel = input.staffRiskLevel ?? 'NORMAL'
  if (staffRiskLevel !== 'NORMAL' && staffRiskLevel !== 'HIGH') {
    throw new AppError('invalid_input', 'staffRiskLevel must be NORMAL or HIGH')
  }
  const reviewMode: OpsStaffReviewMode = input.reviewMode ?? 'NONE'
  if (reviewMode !== 'NONE' && reviewMode !== 'SECOND_PERSON' && reviewMode !== 'DELAYED') {
    throw new AppError('invalid_input', 'reviewMode must be NONE, SECOND_PERSON, or DELAYED')
  }
  if (staffRiskLevel === 'HIGH' && reviewMode === 'NONE') {
    throw new AppError('invalid_input', 'High-risk KYB decision requires reviewMode SECOND_PERSON or DELAYED')
  }
  if (reviewMode === 'DELAYED' && (!input.delayedEffectiveAtIso || Number.isNaN(Date.parse(input.delayedEffectiveAtIso)))) {
    throw new AppError('invalid_input', 'delayedEffectiveAtIso is required when reviewMode is DELAYED')
  }

  const verified = await verifyOpsPlatformStaffInDb(db, {
    staffId: input.staffId,
    reason,
    allowedRoles: KYB_CASE_DECISION_WRITE_ROLES,
  })

  return db.asPlatform({ staffId: verified.staffId, reason }, async (tx) => {
    const currentRow = await readKybCaseByIdOrThrow(tx, caseId, true)
    const currentSnapshot = mapKybCaseRow(currentRow)
    if (currentSnapshot.version !== expectedVersion) {
      return {
        ok: false,
        code: 'version_conflict',
        expectedVersion,
        latestVersion: currentSnapshot.version,
        latestCase: currentSnapshot,
      }
    }

    // one person alone never decides a case whose stored or chosen risk is high, nor one nobody has assessed. A request that
    // itself assesses an unassessed case as LOW or MEDIUM still counts: the page sends no level and asks for two there.
    const stored = currentSnapshot.riskLevel
    if (reviewMode === 'NONE' && (stored === 'HIGH' || riskLevel === 'HIGH' || (!stored && !riskLevel))) {
      throw new AppError('precondition_failed', KYB_SECOND_PERSON_REQUIRED)
    }
    // one open request per case, and nobody decides past it: the case row is locked above, so two proposals cannot pass this
    // together. A request made for an older version of the case can no longer take effect and does not stand in the way.
    const open = await tx.query(
      `SELECT 1 FROM staff_action
        WHERE action_type = 'KYB_DECISION' AND target_type = 'kyb_case' AND target_ref = $1 AND status = 'PENDING_REVIEW'
          AND params->>'expectedVersion' = $2`,
      [caseId, String(expectedVersion)],
    )
    if (open.rows.length > 0) throw new AppError('conflict', KYB_DECISION_WAITING)

    if (reviewMode !== 'NONE') {
      const actionParams = {
        decision,
        expectedVersion,
        riskLevel,
        riskScore,
        ruleVersion,
        nextReviewAtIso,
        merchantRequest,
      }
      const pendingRes = await tx.query<{ id: string }>(
        `INSERT INTO staff_action (
           staff_id, tenant_id, action_type, target_type, target_ref,
           params, reason, risk_level, review_mode, status, effective_at, idempotency_key
         ) VALUES (
           $1::uuid, $2::uuid, 'KYB_DECISION', 'kyb_case', $3,
           $4::jsonb, $5, $6, $7, 'PENDING_REVIEW', $8::timestamptz, $9
         )
         RETURNING id`,
        [
          verified.staffId,
          currentSnapshot.tenantId,
          caseId,
          JSON.stringify(actionParams),
          reason,
          staffRiskLevel,
          reviewMode,
          reviewMode === 'DELAYED' ? (input.delayedEffectiveAtIso ?? null) : null,
          idempotencyKey,
        ],
      )
      const staffActionId = pendingRes.rows[0]?.id?.toLowerCase()
      if (!staffActionId) {
        throw new AppError('internal', 'Failed to insert pending KYB_DECISION staff_action')
      }
      return {
        ok: true,
        status: 'PENDING_REVIEW',
        staffActionId,
        previousVersion: expectedVersion,
        committedVersion: currentSnapshot.version,
        kybCase: currentSnapshot,
      }
    }

    const updatedRes = await tx.query<SqlKybCaseRow>(
      `UPDATE kyb_case
          SET status = $3,
              decided_by = $4::uuid,
              decision_reason = $5,
              risk_level = COALESCE($6, risk_level),
              risk_score = COALESCE($7::numeric, risk_score),
              rule_version = COALESCE($8, rule_version),
              next_review_at = COALESCE(
                $9::timestamptz,
                CASE WHEN $3 = 'APPROVED' THEN COALESCE(next_review_at, now() + interval '12 months') ELSE next_review_at END
              ),
              merchant_request = $10::jsonb
        WHERE id = $1::uuid AND version = $2
        RETURNING ${KYB_CASE_SELECT_COLUMNS}`,
      [
        caseId,
        expectedVersion,
        decision,
        verified.staffId,
        reason,
        riskLevel,
        riskScore,
        ruleVersion,
        nextReviewAtIso,
        merchantRequest && JSON.stringify(merchantRequest),
      ],
    )
    const updatedRow = updatedRes.rows[0]
    if (!updatedRow) {
      const latestRow = await readKybCaseByIdOrThrow(tx, caseId, false)
      const latestSnapshot = mapKybCaseRow(latestRow)
      return {
        ok: false,
        code: 'version_conflict',
        expectedVersion,
        latestVersion: latestSnapshot.version,
        latestCase: latestSnapshot,
      }
    }

    const updatedSnapshot = mapKybCaseRow(updatedRow)
    if (decision === 'APPROVED') {
      await grantVerifiedTrust(tx, updatedSnapshot.tenantId)
      await closeKybAppealTickets(tx, caseId, verified.staffId, reason)
    }
    const actionRes = await tx.query<{ id: string }>(
      `INSERT INTO staff_action (
         staff_id, tenant_id, action_type, target_type, target_ref,
         params, reason, risk_level, review_mode, status, idempotency_key
       ) VALUES (
         $1::uuid, $2::uuid, 'KYB_DECISION', 'kyb_case', $3,
         $4::jsonb, $5, 'NORMAL', 'NONE', 'EFFECTIVE', $6
       )
       RETURNING id`,
      [
        verified.staffId,
        updatedSnapshot.tenantId,
        caseId,
        JSON.stringify({
          decision,
          expectedVersion,
          committedVersion: updatedSnapshot.version,
          riskLevel: updatedSnapshot.riskLevel,
          riskScore: updatedSnapshot.riskScore,
          ruleVersion,
        }),
        reason,
        idempotencyKey,
      ],
    )
    const staffActionId = actionRes.rows[0]?.id?.toLowerCase()
    if (!staffActionId) {
      throw new AppError('internal', 'Failed to record KYB_DECISION staff_action')
    }

    return {
      ok: true,
      status: 'EFFECTIVE',
      staffActionId,
      previousVersion: expectedVersion,
      committedVersion: updatedSnapshot.version,
      kybCase: updatedSnapshot,
    }
  })
}

export const decideKybCase = decideKybCaseInDb

/**
 * 独立第二人复核并原子执行高危企业验证判定（SECOND_PERSON）：
 * - 强制拦截发起人自审（应用层与数据库 trg_staff_action_guard 双重防护）；
 * - 校验 expectedVersion 与案件当前 version 一致（若待复核期间案件被商户或他处更新，返回 version_conflict 且不推进）；
 * - 版本匹配时在同一事务内将 staff_action 置为 EFFECTIVE 并推进 kyb_case（version + 1）。
 */
export async function finalizeHighRiskKybDecisionInDb(
  db: Db,
  input: {
    /** 已批准的验证资料查看申请：带上它，数据库守卫才读得到受益人逐个核对 */
    readonly viewActionId?: string | null
    readonly reviewerStaffId: string
    readonly staffActionId: string
    readonly expectedVersion: number
    readonly reviewNote: string
  },
): Promise<DecideKybCaseResult> {
  assertOpsDbEntry(db)
  const staffActionId = assertOpsUuid(input.staffActionId, 'staffActionId')
  const expectedVersion = assertPositiveExpectedVersion(input.expectedVersion)
  const reviewNote = assertDecisionReason(input.reviewNote, 'reviewNote')
  const verifiedReviewer = await verifyOpsPlatformStaffInDb(db, {
    staffId: input.reviewerStaffId,
    reason: reviewNote,
    allowedRoles: KYB_CASE_DECISION_WRITE_ROLES,
  })

  return db.asPlatform({ staffId: verifiedReviewer.staffId, reason: reviewNote, staffActionId: input.viewActionId ?? null }, async (tx) => {
    const actionRes = await tx.query<SqlPendingStaffActionRow>(
      `SELECT id, staff_id, tenant_id, action_type, target_type, target_ref, params, reason, review_mode, status
         FROM staff_action
        WHERE id = $1::uuid
        FOR UPDATE`,
      [staffActionId],
    )
    const actionRow = actionRes.rows[0]
    if (!actionRow) {
      throw new AppError('not_found', `staff_action not found: ${staffActionId}`)
    }
    if (actionRow.action_type !== 'KYB_DECISION' || actionRow.target_type !== 'kyb_case' || !actionRow.target_ref) {
      throw new AppError('invalid_input', 'staff_action is not a KYB_DECISION on kyb_case')
    }
    if (actionRow.status !== 'PENDING_REVIEW') {
      throw new AppError('conflict', `staff_action is already ${actionRow.status}`)
    }
    if (actionRow.staff_id.toLowerCase() === verifiedReviewer.staffId) {
      throw new AppError('forbidden', 'Second-person review cannot be approved by the initiator')
    }

    const caseId = assertOpsUuid(actionRow.target_ref, 'target_ref')
    const currentRow = await readKybCaseByIdOrThrow(tx, caseId, true)
    const currentSnapshot = mapKybCaseRow(currentRow)
    if (currentSnapshot.version !== expectedVersion) {
      return {
        ok: false,
        code: 'version_conflict',
        expectedVersion,
        latestVersion: currentSnapshot.version,
        latestCase: currentSnapshot,
      }
    }

    const params = parseActionParamsObject(actionRow.params)
    const decision = assertDecisionStatus(params.decision)
    const riskLevel = assertOptionalRiskLevel(params.riskLevel)
    const riskScore = assertOptionalRiskScore(params.riskScore)
    const ruleVersion = typeof params.ruleVersion === 'string' && params.ruleVersion.trim() ? params.ruleVersion.trim() : null
    const merchantRequest = merchantMessageFor(decision, params.merchantRequest)
    const nextReviewAtIso = typeof params.nextReviewAtIso === 'string' && params.nextReviewAtIso.trim() ? params.nextReviewAtIso.trim() : null

    await tx.query(
      `UPDATE staff_action
          SET status = 'EFFECTIVE',
              reviewed_by = $2::uuid,
              review_note = $3
        WHERE id = $1::uuid`,
      [staffActionId, verifiedReviewer.staffId, reviewNote],
    )

    const updatedRes = await tx.query<SqlKybCaseRow>(
      `UPDATE kyb_case
          SET status = $3,
              decided_by = $4::uuid,
              decision_reason = $5,
              risk_level = COALESCE($6, risk_level),
              risk_score = COALESCE($7::numeric, risk_score),
              rule_version = COALESCE($8, rule_version),
              next_review_at = COALESCE(
                $9::timestamptz,
                CASE WHEN $3 = 'APPROVED' THEN COALESCE(next_review_at, now() + interval '12 months') ELSE next_review_at END
              ),
              merchant_request = $10::jsonb
        WHERE id = $1::uuid AND version = $2
        RETURNING ${KYB_CASE_SELECT_COLUMNS}`,
      [
        caseId,
        expectedVersion,
        decision,
        verifiedReviewer.staffId,
        actionRow.reason,
        riskLevel,
        riskScore,
        ruleVersion,
        nextReviewAtIso,
        merchantRequest && JSON.stringify(merchantRequest),
      ],
    )
    const updatedRow = updatedRes.rows[0]
    if (!updatedRow) {
      throw new AppError('conflict', 'Concurrent version drift detected during second-person KYB finalization')
    }
    const updatedSnapshot = mapKybCaseRow(updatedRow)
    if (decision === 'APPROVED') {
      await grantVerifiedTrust(tx, updatedSnapshot.tenantId)
      await closeKybAppealTickets(tx, actionRow.target_ref, verifiedReviewer.staffId, reviewNote)
    }

    return {
      ok: true,
      status: 'EFFECTIVE',
      staffActionId,
      previousVersion: expectedVersion,
      committedVersion: updatedSnapshot.version,
      kybCase: updatedSnapshot,
    }
  })
}
