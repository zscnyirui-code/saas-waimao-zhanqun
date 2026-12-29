// OPS-KYB-PROCESSING-API-WIRE（Wave 4 Track-4 P1）：
// 平台运营台企业验证（kyb_case 乐观锁 version 列表/单件快照、复核判定与双人复核）及 O30/O46 数据处理活动登记簿 HTTP 路由服务端适配层。
// 严格遵循 DB_ENTRY=ops（app_platform）最小权限边界、角色读写守卫与原始注册号明文脱敏（R-044..R-048）。

import { AppError, type DataLevel, type StaffRole } from '@platform/core'
import { toDomSafeKybKey, toShortKybRef } from '@/app/kyb/kyb-review-model'
import { appendOpsAudit } from '@/server/ops-finance-write'
import { assertKybApprovalAllowed, findKybViewGrantInDb } from '@/server/ops-kyb-manual-screening'
import type { Db } from '../../../../packages/db/src/index.ts'
import {
  type DecideKybCaseResult,
  decideKybCaseInDb,
  finalizeHighRiskKybDecisionInDb,
  getOpsKybCaseSnapshotInDb,
  KYB_CASE_DECISION_READ_ROLES,
  KYB_CASE_DECISION_WRITE_ROLES,
  KYB_DECISION_WAITING,
  KYB_SECOND_PERSON_REQUIRED,
  type OpsKybCaseSnapshot,
  type OpsKybCaseStatus,
  type OpsKybDecisionStatus,
  type OpsKybRiskLevel,
  type OpsStaffReviewMode,
  type OpsStaffRiskLevel,
} from '../../../../packages/db-repositories/src/ops-kyb-case-version-repo.ts'
import { assertOpsDbEntry, isValidOpsUuid, verifyOpsPlatformStaffInDb } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'
import {
  type AppendProcessingActivityResult,
  appendProcessingActivityVersionInDb,
  listO46DataMapViewInDb,
  listProcessingActivitiesInDb,
  type OpsO46DataMapViewItem,
  type OpsProcessingActivityRecord,
  type OpsProcessingLegalBasis,
  PROCESSING_ACTIVITY_READ_ROLES,
  PROCESSING_ACTIVITY_WRITE_ROLES,
} from '../../../../packages/db-repositories/src/ops-processing-activity-repo.ts'

export { KYB_CASE_DECISION_READ_ROLES, KYB_CASE_DECISION_WRITE_ROLES, PROCESSING_ACTIVITY_READ_ROLES, PROCESSING_ACTIVITY_WRITE_ROLES }

const VALID_KYB_STATUS_FILTER = new Set<string>(['NOT_SUBMITTED', 'IN_REVIEW', 'APPROVED', 'NEEDS_INFO', 'REJECTED'])

export interface OpsRedactedKybCaseView {
  readonly id: string
  readonly tenantId: string
  readonly version: number
  readonly status: OpsKybCaseStatus
  readonly reviewRound: number
  readonly appealUsed: boolean
  readonly registrationCountry: string | null
  readonly registrationNoMasked: string | null
  readonly legalName: string | null
  readonly riskLevel: OpsKybRiskLevel | null
  readonly riskScore: number | null
  readonly registryCheck: 'MATCH' | 'MISMATCH' | 'UNAVAILABLE' | null
  readonly decidedBy: string | null
  readonly decidedAtIso: string | null
  readonly decisionReason: string | null
  readonly approvedAtIso: string | null
  readonly submittedAtIso: string | null
  readonly updatedAtIso: string
}

export function maskRegistrationNumber(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (trimmed.length <= 4) return '****'
  return `****${trimmed.slice(-4)}`
}

export function redactOpsKybCaseSnapshot(item: OpsKybCaseSnapshot): OpsRedactedKybCaseView {
  return {
    id: item.id,
    tenantId: item.tenantId,
    version: item.version,
    status: item.status,
    reviewRound: item.reviewRound,
    appealUsed: item.appealUsed,
    registrationCountry: item.registrationCountry,
    registrationNoMasked: maskRegistrationNumber(item.registrationNo),
    legalName: item.legalName,
    riskLevel: item.riskLevel,
    riskScore: item.riskScore,
    registryCheck: item.registryCheck,
    decidedBy: item.decidedBy,
    decidedAtIso: item.decidedAtIso,
    decisionReason: item.decisionReason,
    approvedAtIso: item.approvedAtIso,
    submittedAtIso: item.submittedAtIso,
    updatedAtIso: item.updatedAtIso,
  }
}

export function canStaffReadKybCases(role: StaffRole): boolean {
  return (KYB_CASE_DECISION_READ_ROLES as readonly string[]).includes(role)
}

export function canStaffWriteKybCases(role: StaffRole): boolean {
  return (KYB_CASE_DECISION_WRITE_ROLES as readonly string[]).includes(role)
}

export function canStaffReadProcessingActivities(role: StaffRole): boolean {
  return (PROCESSING_ACTIVITY_READ_ROLES as readonly string[]).includes(role)
}

export function canStaffWriteProcessingActivities(role: StaffRole): boolean {
  return (PROCESSING_ACTIVITY_WRITE_ROLES as readonly string[]).includes(role)
}

interface SqlKybListRow {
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
  registry_check: 'MATCH' | 'MISMATCH' | 'UNAVAILABLE' | null
  decided_by: string | null
  decided_at: Date | string | null
  decision_reason: string | null
  approved_at: Date | string | null
  submitted_at: Date | string | null
  updated_at: Date | string
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function toOptionalIso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  return toIso(value)
}

export async function resolveOpsKybCaseUuidInDb(
  db: Db,
  input: { readonly staffId: string; readonly caseIdentifier: string; readonly reason: string },
): Promise<string> {
  const trimmed = input.caseIdentifier.trim()
  if (!trimmed) throw new AppError('not_found', 'KYB case not found')
  if (isValidOpsUuid(trimmed)) return trimmed.toLowerCase()

  const verified = await verifyOpsPlatformStaffInDb(db, {
    staffId: input.staffId,
    reason: input.reason,
    allowedRoles: KYB_CASE_DECISION_READ_ROLES,
  })
  const lower = String(trimmed).toLowerCase()
  const upper = String(trimmed).toUpperCase()
  return db.asPlatform({ staffId: verified.staffId, reason: input.reason }, async (tx) => {
    const res = await tx.query<{ id: string; tenant_id: string }>('SELECT id::text AS id, tenant_id::text AS tenant_id FROM kyb_case')
    const matched = res.rows.find((row) => {
      const idLower = row.id.toLowerCase()
      return toDomSafeKybKey(idLower, 'kyb').toLowerCase() === lower || toShortKybRef(idLower, 'KYB').toUpperCase() === upper
    })
    if (!matched) throw new AppError('not_found', 'KYB case not found')
    return matched.id.toLowerCase()
  })
}

export async function listRedactedOpsKybCasesFromDb(
  db: Db,
  input: {
    readonly staffId: string
    readonly caseId?: string | null
    readonly status?: string | null
    readonly queueStatus?: string | null
    readonly keyword?: string | null
    readonly limit?: number
  },
): Promise<readonly OpsRedactedKybCaseView[]> {
  assertOpsDbEntry(db)
  if (input.caseId && input.caseId.trim().length > 0) {
    const resolvedCaseUuid = await resolveOpsKybCaseUuidInDb(db, {
      staffId: input.staffId,
      caseIdentifier: input.caseId.trim(),
      reason: '运营台接口解析企业验证案件短码',
    })
    const single = await getOpsKybCaseSnapshotInDb(db, {
      staffId: input.staffId,
      caseId: resolvedCaseUuid,
      reason: '运营台接口按案件 ID 读取企业验证乐观锁快照',
    })
    return [redactOpsKybCaseSnapshot(single)]
  }

  const statusFilter = input.status?.trim() ? input.status.trim().toUpperCase() : null
  if (statusFilter !== null && !VALID_KYB_STATUS_FILTER.has(statusFilter)) {
    throw new AppError('invalid_input', `Invalid KYB status filter: ${statusFilter}`)
  }
  const queueBucket = input.queueStatus?.trim() ? input.queueStatus.trim().toUpperCase() : null
  const keywordLower = input.keyword?.trim().toLowerCase() ?? ''
  const safeLimit = typeof input.limit === 'number' && Number.isInteger(input.limit) && input.limit >= 1 && input.limit <= 200 ? input.limit : 50

  const reason = '运营台接口读取企业验证案件队列快照'
  const verified = await verifyOpsPlatformStaffInDb(db, {
    staffId: input.staffId,
    reason,
    allowedRoles: KYB_CASE_DECISION_READ_ROLES,
  })

  const allMapped = await db.asPlatform({ staffId: verified.staffId, reason }, async (tx) => {
    const cols = `
      id, tenant_id, version, status, review_round, appeal_used,
      registration_country, registration_no, legal_name, risk_level, risk_score,
      registry_check, decided_by, decided_at, decision_reason, approved_at, submitted_at, updated_at
    `
    const clauses: string[] = []
    const params: unknown[] = []
    if (statusFilter) {
      params.push(statusFilter)
      clauses.push(`status = $${params.length}`)
    } else if (queueBucket === 'PENDING') {
      clauses.push(`status IN ('NOT_SUBMITTED', 'IN_REVIEW')`)
    } else if (queueBucket === 'NEEDS_INFO') {
      clauses.push(`status = 'NEEDS_INFO'`)
    } else if (queueBucket === 'RESOLVED') {
      clauses.push(`status IN ('APPROVED', 'REJECTED')`)
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const fetchCap = keywordLower ? 200 : safeLimit
    params.push(fetchCap)
    const res = await tx.query<SqlKybListRow>(`SELECT ${cols} FROM kyb_case ${whereSql} ORDER BY updated_at DESC, id ASC LIMIT $${params.length}`, params)

    return res.rows.map((row) =>
      redactOpsKybCaseSnapshot({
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
      }),
    )
  })

  if (!keywordLower) return allMapped
  return allMapped.filter((item) => matchesKybKeyword(item.id, item.tenantId, item.legalName, item.registrationCountry, keywordLower)).slice(0, safeLimit)
}

/**
 * Totals of each queue tab, not limited to the rows of the tab being read. Counts only.
 */
export async function readOpsKybQueueTotals(
  db: Db,
  input: { readonly staffId: string; readonly keyword?: string | null },
): Promise<Record<'PENDING' | 'NEEDS_INFO' | 'RESOLVED', number>> {
  const reason = '运营台接口读取企业验证队列总数'
  const verified = await verifyOpsPlatformStaffInDb(db, { staffId: input.staffId, reason, allowedRoles: KYB_CASE_DECISION_READ_ROLES })
  const keyword = input.keyword?.trim().toLowerCase() ?? ''
  return db.asPlatform({ staffId: verified.staffId, reason }, async (tx) => {
    const cases = await tx.query<{ id: string; tenant_id: string; status: string; legal_name: string | null; registration_country: string | null }>(
      'SELECT id::text AS id, tenant_id::text AS tenant_id, status, legal_name, registration_country FROM kyb_case',
    )
    const totals = { PENDING: 0, NEEDS_INFO: 0, RESOLVED: 0 }
    for (const row of cases.rows) {
      if (keyword && !matchesKybKeyword(row.id, row.tenant_id, row.legal_name, row.registration_country, keyword)) continue
      totals[row.status === 'APPROVED' || row.status === 'REJECTED' ? 'RESOLVED' : row.status === 'NEEDS_INFO' ? 'NEEDS_INFO' : 'PENDING'] += 1
    }
    return totals
  })
}

function matchesKybKeyword(id: string, tenantId: string, legalName: string | null, country: string | null, keywordLower: string): boolean {
  const caseId = id.toLowerCase()
  return (
    (legalName?.toLowerCase().includes(keywordLower) ?? false) ||
    (country?.trim().toLowerCase().includes(keywordLower) ?? false) ||
    toShortKybRef(caseId, 'KYB').toLowerCase().includes(keywordLower) ||
    toDomSafeKybKey(caseId, 'kyb').toLowerCase().includes(keywordLower) ||
    toShortKybRef(tenantId.toLowerCase(), 'TNT').toLowerCase().includes(keywordLower)
  )
}

export interface OpsPendingKybReview {
  readonly staffActionId: string
  readonly decision: OpsKybDecisionStatus
  readonly reason: string
  readonly requestedByName: string
  readonly requestedAtIso: string
  readonly riskLevel: string | null
  readonly expectedVersion: number
  /** 这项判定生效后商户会看到的内容；没有写时为 null */
  readonly merchantRequest: { readonly items: readonly string[]; readonly note: string } | null
  /** 发起人自己不能复核，只读角色也不能 */
  readonly canConfirm: boolean
  /** The proposer withdraws; anyone else who may decide sends it back */
  readonly own: boolean
  readonly canClose: boolean
  readonly confirmRoles: readonly StaffRole[]
}

/** 案件当前版本上最新一条等待第二人复核的判定；没有返回 null */
export async function readPendingOpsKybReview(db: Db, input: { readonly staffId: string; readonly caseId: string }): Promise<OpsPendingKybReview | null> {
  const reason = '运营台读取等待第二人复核的企业验证判定'
  const resolvedCaseId = await resolveOpsKybCaseUuidInDb(db, { staffId: input.staffId, caseIdentifier: input.caseId, reason })
  const verified = await verifyOpsPlatformStaffInDb(db, { staffId: input.staffId, reason, allowedRoles: KYB_CASE_DECISION_READ_ROLES })
  return db.asPlatform({ staffId: verified.staffId, reason }, async (tx) => {
    const { rows } = await tx.query<{
      id: string
      staff_id: string
      display_name: string
      decision: OpsKybDecisionStatus
      reason: string
      requested_at: Date | string
      risk_level: string | null
      merchant_request: { items: string[]; note: string } | null
      version: number | string
    }>(
      `SELECT s.id, s.staff_id, u.display_name, s.params->>'decision' AS decision, s.reason, s.requested_at, s.params->>'riskLevel' AS risk_level,
              s.params->'merchantRequest' AS merchant_request, k.version
         FROM staff_action s
         JOIN kyb_case k ON k.id = $1::uuid AND k.id::text = s.target_ref
         JOIN user_account u ON u.id = s.staff_id
        WHERE s.action_type = 'KYB_DECISION' AND s.target_type = 'kyb_case' AND s.status = 'PENDING_REVIEW' AND s.review_mode = 'SECOND_PERSON'
          AND (s.params->>'expectedVersion')::int = k.version
        ORDER BY s.requested_at DESC LIMIT 1`,
      [resolvedCaseId],
    )
    const row = rows[0]
    if (!row) return null
    return {
      staffActionId: row.id,
      decision: row.decision,
      reason: row.reason,
      requestedByName: row.display_name,
      requestedAtIso: toIso(row.requested_at),
      riskLevel: row.risk_level,
      merchantRequest: row.merchant_request,
      expectedVersion: Number(row.version),
      canConfirm: canStaffWriteKybCases(verified.staffRole) && row.staff_id.toLowerCase() !== verified.staffId,
      own: row.staff_id.toLowerCase() === verified.staffId,
      canClose: canStaffWriteKybCases(verified.staffRole),
      confirmRoles: KYB_CASE_DECISION_WRITE_ROLES,
    }
  })
}

/** The merchant's appeal arrives as a support ticket: the case page links it */
export async function readOpsKybAppealTicket(
  db: Db,
  input: { readonly staffId: string; readonly caseId: string },
): Promise<{ readonly ticketId: string; readonly tenantId: string; readonly status: string } | null> {
  const caseId = await resolveOpsKybCaseUuidInDb(db, { staffId: input.staffId, caseIdentifier: input.caseId, reason: '运营台解析企业验证案件短码' })
  const reason = '运营台读取企业验证申诉工单'
  const verified = await verifyOpsPlatformStaffInDb(db, { staffId: input.staffId, reason, allowedRoles: KYB_CASE_DECISION_READ_ROLES })
  return db.asPlatform({ staffId: verified.staffId, reason }, async (tx) => {
    const { rows } = await tx.query<{ id: string; tenant_id: string; status: string }>(
      `SELECT t.id, t.tenant_id, t.status FROM ticket t
         JOIN kyb_case k ON k.id = $1::uuid AND k.tenant_id = t.tenant_id
        WHERE t.category = 'KYB' AND t.subject = 'KYB appeal' AND t.context->>'kybCaseId' = k.id::text
        ORDER BY t.created_at DESC LIMIT 1`,
      [caseId],
    )
    const row = rows[0]
    return row ? { ticketId: row.id, tenantId: row.tenant_id, status: row.status } : null
  })
}

export async function submitOpsKybDecisionFromApi(
  db: Db,
  input: {
    readonly staffId: string
    readonly caseId: string
    readonly body: Readonly<Record<string, unknown>>
  },
): Promise<DecideKybCaseResult> {
  const resolvedCaseId = await resolveOpsKybCaseUuidInDb(db, {
    staffId: input.staffId,
    caseIdentifier: input.caseId,
    reason: '运营台接口解析企业验证复核案件短码',
  })
  const b = input.body
  if (b.decision === 'APPROVED') {
    await assertKybApprovalAllowed(db, {
      staffId: input.staffId,
      caseId: resolvedCaseId,
      riskLevel: b.riskLevel,
      reviewMode: (b.reviewMode as string | undefined) ?? 'NONE',
    })
  }
  return decideKybCaseInDb(db, {
    staffId: input.staffId,
    caseId: resolvedCaseId,
    expectedVersion: b.expectedVersion as number,
    decision: b.decision as OpsKybDecisionStatus,
    reason: b.reason as string,
    merchantRequest: b.merchantRequest,
    idempotencyKey: b.idempotencyKey as string,
    riskLevel: (b.riskLevel as OpsKybRiskLevel | null | undefined) ?? null,
    riskScore: (b.riskScore as number | null | undefined) ?? null,
    ruleVersion: typeof b.ruleVersion === 'string' ? b.ruleVersion : null,
    nextReviewAtIso: typeof b.nextReviewAtIso === 'string' ? b.nextReviewAtIso : null,
    staffRiskLevel: (b.staffRiskLevel as OpsStaffRiskLevel | undefined) ?? 'NORMAL',
    reviewMode: (b.reviewMode as OpsStaffReviewMode | undefined) ?? 'NONE',
    delayedEffectiveAtIso: typeof b.delayedEffectiveAtIso === 'string' ? b.delayedEffectiveAtIso : null,
  })
}

export { KYB_DECISION_WAITING, KYB_SECOND_PERSON_REQUIRED }

// The row's own audit sits under the tenant, so it carries fixed text; the staff member's words are kept separately.
const CLOSE_NOTE = '运营台企业验证判定：撤回或退回'

/** The case and its version stay as they are; the closed request can never be applied. */
export async function closeOpsKybDecisionFromApi(
  db: Db,
  input: { readonly staffId: string; readonly staffActionId: string; readonly body: Readonly<Record<string, unknown>> },
): Promise<{ readonly status: 'REVOKED'; readonly staffActionId: string; readonly decision: 'withdrawn' | 'refused' }> {
  const words = typeof input.body.reason === 'string' ? input.body.reason.trim() : ''
  if (words.length < 4 || words.length > 500) throw new AppError('invalid_input', 'reason must be 4-500 characters')
  if (!isValidOpsUuid(input.staffActionId)) throw new AppError('not_found', 'request not found')
  const id = input.staffActionId.toLowerCase()
  const verified = await verifyOpsPlatformStaffInDb(db, { staffId: input.staffId, reason: CLOSE_NOTE, allowedRoles: KYB_CASE_DECISION_WRITE_ROLES })
  return db.asPlatform({ staffId: verified.staffId, reason: CLOSE_NOTE }, async (tx) => {
    const found = await tx.query<{ staff_id: string; tenant_id: string }>(
      `SELECT staff_id::text, tenant_id::text FROM staff_action WHERE id = $1::uuid AND action_type = 'KYB_DECISION' AND target_type = 'kyb_case'`,
      [id],
    )
    const request = found.rows[0]
    if (!request) throw new AppError('not_found', 'request not found')
    const closed = await tx.query(
      `UPDATE staff_action SET status = 'REVOKED', revoked_by = $2::uuid, revoke_reason = $3
        WHERE id = $1::uuid AND status = 'PENDING_REVIEW'
       RETURNING id`,
      [id, verified.staffId, CLOSE_NOTE],
    )
    if (closed.rows.length !== 1) throw new AppError('conflict', 'the request is no longer waiting')
    const decision = request.staff_id.toLowerCase() === verified.staffId ? 'withdrawn' : 'refused'
    await appendOpsAudit(tx, {
      tenantId: null,
      staffId: verified.staffId,
      action: 'kyb.decision_close',
      targetType: 'staff_action',
      targetId: id,
      reason: words,
      metadata: { note: words, tenantId: request.tenant_id, decision },
    })
    return { status: 'REVOKED', staffActionId: id, decision }
  })
}

export async function finalizeOpsHighRiskKybDecisionFromApi(
  db: Db,
  input: {
    readonly reviewerStaffId: string
    readonly staffActionId: string
    readonly body: Readonly<Record<string, unknown>>
  },
): Promise<DecideKybCaseResult> {
  const b = input.body
  const reason = '运营台读取待复核的企业验证判定'
  const verified = await verifyOpsPlatformStaffInDb(db, { staffId: input.reviewerStaffId, reason, allowedRoles: KYB_CASE_DECISION_WRITE_ROLES })
  const pending = isValidOpsUuid(input.staffActionId)
    ? await db.asPlatform({ staffId: verified.staffId, reason }, async (tx) => {
        const { rows } = await tx.query<{ target_ref: string; review_mode: string; decision: string; risk_level: string | null }>(
          `SELECT target_ref, review_mode, params->>'decision' AS decision, params->>'riskLevel' AS risk_level
             FROM staff_action WHERE id = $1::uuid AND action_type = 'KYB_DECISION' AND status = 'PENDING_REVIEW'`,
          [input.staffActionId],
        )
        return rows[0]
      })
    : undefined
  let viewActionId: string | null = null
  if (pending?.decision === 'APPROVED') {
    viewActionId = await findKybViewGrantInDb(db, { staffId: verified.staffId, caseId: pending.target_ref })
    await assertKybApprovalAllowed(db, {
      staffId: verified.staffId,
      caseId: pending.target_ref,
      riskLevel: pending.risk_level,
      reviewMode: pending.review_mode,
    })
  }
  return finalizeHighRiskKybDecisionInDb(db, {
    viewActionId,
    reviewerStaffId: input.reviewerStaffId,
    staffActionId: input.staffActionId,
    expectedVersion: b.expectedVersion as number,
    reviewNote: b.reviewNote as string,
  })
}

export async function readOpsComplianceRegistryFromDb(
  db: Db,
  input: {
    readonly staffId: string
    readonly code?: string | null
    readonly onlyLatestVersion?: boolean
    readonly locationCountry?: string | null
  },
): Promise<{
  readonly activities: readonly OpsProcessingActivityRecord[]
  readonly dataMap: readonly OpsO46DataMapViewItem[]
}> {
  const [activities, dataMap] = await Promise.all([
    listProcessingActivitiesInDb(db, {
      staffId: input.staffId,
      code: input.code ?? null,
      onlyLatestVersion: input.onlyLatestVersion ?? false,
      reason: '运营台接口读取 O30 数据处理活动登记版本列表',
    }),
    listO46DataMapViewInDb(db, {
      staffId: input.staffId,
      locationCountry: input.locationCountry ?? null,
      reason: '运营台接口读取 O46.MAP 合规数据地图最新有效视图',
    }),
  ])
  return { activities, dataMap }
}

export async function appendOpsProcessingActivityFromApi(
  db: Db,
  input: {
    readonly staffId: string
    readonly body: Readonly<Record<string, unknown>>
  },
): Promise<AppendProcessingActivityResult> {
  const b = input.body
  const effectiveFromIso = typeof b.effectiveFromIso === 'string' ? b.effectiveFromIso : typeof b.effectiveFrom === 'string' ? b.effectiveFrom : ''
  const effectiveUntilIso =
    typeof b.effectiveUntilIso === 'string'
      ? b.effectiveUntilIso
      : typeof b.effectiveUntil === 'string'
        ? b.effectiveUntil
        : b.effectiveUntilIso === null || b.effectiveUntil === null
          ? null
          : undefined

  return appendProcessingActivityVersionInDb(db, {
    staffId: input.staffId,
    code: b.code as string,
    name: b.name as string,
    purpose: b.purpose as string,
    legalBasis: b.legalBasis as OpsProcessingLegalBasis,
    dataCategories: b.dataCategories as readonly DataLevel[],
    dataSubjects: b.dataSubjects as readonly string[],
    retentionPolicyId: typeof b.retentionPolicyId === 'string' ? b.retentionPolicyId : null,
    subprocessorCodes: (b.subprocessorCodes as readonly string[] | undefined) ?? [],
    locations: (b.locations as readonly string[] | undefined) ?? [],
    effectiveFromIso,
    effectiveUntilIso,
    reason: b.reason as string,
    idempotencyKey: b.idempotencyKey as string,
  })
}

/** What the merchant wrote when sending documents or answers arrives as a support ticket too: the case page links each */
export async function readOpsKybNoteTickets(
  db: Db,
  input: { readonly staffId: string; readonly caseId: string },
): Promise<readonly { readonly ticketId: string; readonly tenantId: string; readonly status: string; readonly createdAtIso: string }[]> {
  const caseId = await resolveOpsKybCaseUuidInDb(db, { staffId: input.staffId, caseIdentifier: input.caseId, reason: '运营台解析企业验证案件短码' })
  const reason = '运营台读取企业验证补充说明工单'
  const verified = await verifyOpsPlatformStaffInDb(db, { staffId: input.staffId, reason, allowedRoles: KYB_CASE_DECISION_READ_ROLES })
  return db.asPlatform({ staffId: verified.staffId, reason }, async (tx) => {
    const { rows } = await tx.query<{ id: string; tenant_id: string; status: string; created_at: Date | string }>(
      `SELECT t.id, t.tenant_id, t.status, t.created_at FROM ticket t
         JOIN kyb_case k ON k.id = $1::uuid AND k.tenant_id = t.tenant_id
        WHERE t.category = 'KYB' AND t.subject = 'KYB submission note' AND t.context->>'kybCaseId' = k.id::text
        ORDER BY t.created_at DESC LIMIT 10`,
      [caseId],
    )
    return rows.map((row) => ({ ticketId: row.id, tenantId: row.tenant_id, status: row.status, createdAtIso: toIso(row.created_at) }))
  })
}
