// 运营台申诉复核工作台纯状态机模型：
// 覆盖一次申诉额度守卫、申诉证据临时只读授权范围核验、原处置人自审硬拦截、复核结论说明长度与 6 位 TOTP 校验、
// 维持原处置终态回执以及撤销原处置触发站点恢复（含部分子项失败与仅重试失败子项）闭环。

export type AppealEnforcementActionType = 'WARNING' | 'PAGE_TAKEDOWN' | 'SITE_FREEZE' | 'SERVICE_TERMINATION'

export type AppealCaseStatus = 'PENDING_REVIEW' | 'UPHELD_FINAL' | 'OVERTURNED_RESTORING' | 'OVERTURNED_RESTORED' | 'OVERTURNED_RESTORE_PARTIAL_FAILED'

export type AppealDecisionVerdict = 'UPHOLD' | 'OVERTURN_AND_RESTORE'

export type JitAccessScope = 'INQUIRIES' | 'PROFILE' | 'KYB_DOCUMENTS' | 'APPEAL_EVIDENCE' | 'RISK_MATERIALS'

export type AppealErrorCode =
  | 'staff_id_required'
  | 'original_decider_forbidden'
  | 'second_appeal_forbidden'
  | 'appeal_already_decided'
  | 'review_note_too_short'
  | 'invalid_totp_code'
  | 'totp_verification_failed'
  | 'restore_not_applicable'
  | 'no_failed_restore_steps'

export type EvidenceAccessDenyCode = 'jit_authorization_required' | 'scope_mismatch' | 'grant_expired' | 'tenant_mismatch' | 'staff_mismatch'

export type SiteRestoreStepKey = 'release_rollback' | 'edge_route' | 'ssl_certificate' | 'merchant_notice'

export type SiteRestoreStepStatus = 'SUCCEEDED' | 'FAILED'

export interface AppealOriginalEnforcement {
  readonly enforcementId: string
  readonly actionType: AppealEnforcementActionType
  readonly policyCode: string
  readonly decidedByStaffId: string
  readonly decidedByDisplayName?: string | null
  readonly decidedAt: string
  readonly summary: string
  readonly appealQuotaTotal?: number
  readonly appealCountUsed?: number
}

export interface AppealEvidenceItem {
  readonly evidenceId: string
  readonly title: string
  readonly kind: 'INVOICE' | 'LOGISTICS' | 'AUTHORIZATION' | 'SITE_SNAPSHOT' | 'COMMUNICATION'
  readonly digestRef: string
  readonly submittedAt: string
  readonly indexSummary: string
  readonly bodyText: string
}

export interface AppealEvidenceJitGrant {
  readonly staffActionId: string
  readonly auditRef: string
  readonly tenantId: string
  readonly granteeStaffId: string
  readonly scope: JitAccessScope
  readonly status: 'ACTIVE' | 'EXPIRED' | 'PENDING' | 'REVOKED'
  readonly expiresAt: string
}

export interface SiteRestoreStepOutcomeInput {
  readonly key: SiteRestoreStepKey
  readonly status: SiteRestoreStepStatus
  readonly errorMessage?: string | null
}

export interface SiteRestoreStepRecord {
  readonly key: SiteRestoreStepKey
  readonly status: SiteRestoreStepStatus
  readonly errorMessage: string | null
  readonly attemptCount: number
  readonly updatedAt: string
}

export interface SiteRestoreReceipt {
  readonly restoreAuditRef: string
  readonly hostname: string
  readonly routeStatus: 'RESTORED' | 'DEGRADED'
  readonly sslStatus: 'ACTIVE' | 'PENDING_VERIFY'
  readonly completedAt: string | null
  readonly lastAttemptAt: string
  readonly steps: readonly SiteRestoreStepRecord[]
}

export interface AppealDecisionRecord {
  readonly verdict: AppealDecisionVerdict
  readonly reviewerStaffId: string
  readonly reviewerDisplayName: string | null
  readonly reviewNote: string
  readonly decidedAt: string
  readonly decisionAuditRef: string
}

export interface AppealCaseRecord {
  readonly appealId: string
  readonly tenantId: string
  readonly tenantSlug?: string | null
  readonly tenantDisplayName?: string | null
  readonly siteHostname: string
  readonly status: AppealCaseStatus
  readonly submittedAt: string
  readonly appealText: string
  readonly appealQuotaExhausted: boolean
  readonly originalEnforcement: AppealOriginalEnforcement
  readonly evidenceItems: readonly AppealEvidenceItem[]
  readonly decision: AppealDecisionRecord | null
  readonly restoreReceipt: SiteRestoreReceipt | null
}

export interface DecideAppealInput {
  readonly verdict: AppealDecisionVerdict
  readonly reviewerStaffId: string
  readonly reviewerDisplayName?: string | null
  readonly reviewNote: string
  readonly totpCode: string
  readonly expectedTotpCode?: string
  readonly decisionAuditRef?: string
  readonly restoreAuditRef?: string
  readonly initialRestoreOutcomes?: readonly SiteRestoreStepOutcomeInput[]
  readonly nowMs?: number
}

export interface RetryFailedRestoreInput {
  readonly retryOutcomes?: readonly SiteRestoreStepOutcomeInput[]
  readonly nowMs?: number
}

export type AppealTransitionResult =
  | { readonly ok: true; readonly record: AppealCaseRecord }
  | { readonly ok: false; readonly errorCode: AppealErrorCode; readonly httpStatus: 400 | 403 | 409 }

export type EvidenceAccessEvaluation =
  | { readonly allowed: true; readonly auditRef: string; readonly staffActionId: string }
  | { readonly allowed: false; readonly denyCode: EvidenceAccessDenyCode }

export const MIN_APPEAL_REVIEW_NOTE_LENGTH = 10
export const KUALA_LUMPUR_OFFSET_MS = 8 * 60 * 60 * 1000
export const APPEAL_EVIDENCE_JIT_SCOPE = 'APPEAL_EVIDENCE' as const
export const DEFAULT_RESTORE_STEP_KEYS: readonly SiteRestoreStepKey[] = ['release_rollback', 'edge_route', 'ssl_certificate', 'merchant_notice']

const SIX_DIGIT_TOTP_RE = /^[0-9]{6}$/
let auditSequence = 0

function pad2(num: number): string {
  return String(num).padStart(2, '0')
}

function createAuditReferences(
  nowMs: number,
  customDecisionRef?: string,
  customRestoreRef?: string,
): { readonly decisionAuditRef: string; readonly restoreAuditRef: string } {
  auditSequence = (auditSequence + 1) % 100_000
  const shifted = new Date(nowMs + KUALA_LUMPUR_OFFSET_MS)
  const ymd = `${shifted.getUTCFullYear()}${pad2(shifted.getUTCMonth() + 1)}${pad2(shifted.getUTCDate())}`
  const seq = String(auditSequence).padStart(4, '0')
  return {
    decisionAuditRef: customDecisionRef && customDecisionRef.trim() !== '' ? customDecisionRef.trim() : `AUD-${ymd}-${seq}`,
    restoreAuditRef: customRestoreRef && customRestoreRef.trim() !== '' ? customRestoreRef.trim() : `RST-${ymd}-${seq}`,
  }
}

export function isValidAppealReviewNote(note: string): boolean {
  if (typeof note !== 'string') return false
  return note.trim().length >= MIN_APPEAL_REVIEW_NOTE_LENGTH
}

export function isValidAppealTotpCode(code: string): boolean {
  if (typeof code !== 'string') return false
  return SIX_DIGIT_TOTP_RE.test(code)
}

/**
 * 按马来西亚吉隆坡时区（UTC+8）确定性格式化为 YYYY-MM-DD HH:mm:ss UTC+8。
 */
export function formatAppealUtc8DateTime(isoOrMs: string | number): string {
  const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs)
  if (!Number.isFinite(ms)) return '—'
  const shifted = new Date(ms + KUALA_LUMPUR_OFFSET_MS)
  const datePart = `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`
  const timePart = `${pad2(shifted.getUTCHours())}:${pad2(shifted.getUTCMinutes())}:${pad2(shifted.getUTCSeconds())}`
  return `${datePart} ${timePart} UTC+8`
}

/**
 * 生成前往租户详情申请“申诉证据”范围临时只读授权的标准入口路径。
 */
export function buildTenantEvidenceJitHref(tenantId: string): string {
  return `/tenants/${encodeURIComponent(tenantId)}?jit=unrequested&scope=appeal_evidence`
}

/**
 * 同一笔处置仅允许一次申诉，二次申诉严格拒绝。
 */
export function canSubmitEnforcementAppeal(input: {
  readonly appealCountUsed: number
  readonly maxAppeals?: number
}): { readonly allowed: true } | { readonly allowed: false; readonly errorCode: 'second_appeal_forbidden' } {
  const maxAppeals = input.maxAppeals ?? 1
  if (input.appealCountUsed >= maxAppeals) {
    return { allowed: false, errorCode: 'second_appeal_forbidden' }
  }
  return { allowed: true }
}

/**
 * 校验当前复核员工是否持有对应租户、未过期且范围严格为 APPEAL_EVIDENCE 的临时只读授权。
 */
export function evaluateEvidenceBodyAccess(input: {
  readonly appealCase: Pick<AppealCaseRecord, 'tenantId'>
  readonly currentStaffId?: string | null
  readonly jitGrant?: AppealEvidenceJitGrant | null
  readonly nowMs?: number
}): EvidenceAccessEvaluation {
  const grant = input.jitGrant
  if (!grant) {
    return { allowed: false, denyCode: 'jit_authorization_required' }
  }
  if (grant.status === 'EXPIRED') {
    return { allowed: false, denyCode: 'grant_expired' }
  }
  if (grant.status !== 'ACTIVE') {
    return { allowed: false, denyCode: 'jit_authorization_required' }
  }
  if (grant.tenantId !== input.appealCase.tenantId) {
    return { allowed: false, denyCode: 'tenant_mismatch' }
  }
  if (grant.scope !== APPEAL_EVIDENCE_JIT_SCOPE) {
    return { allowed: false, denyCode: 'scope_mismatch' }
  }
  const staffId = typeof input.currentStaffId === 'string' ? input.currentStaffId.trim() : ''
  if (staffId !== '' && grant.granteeStaffId !== staffId) {
    return { allowed: false, denyCode: 'staff_mismatch' }
  }
  const nowMs = input.nowMs ?? Date.now()
  const expiresMs = Date.parse(grant.expiresAt)
  if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) {
    return { allowed: false, denyCode: 'grant_expired' }
  }
  return {
    allowed: true,
    auditRef: grant.auditRef,
    staffActionId: grant.staffActionId,
  }
}

/**
 * 校验复核人是否允许裁决当前申诉案件（原处置人本人必须严格回避，返回 403 original_decider_forbidden）。
 */
export function canReviewerDecideAppeal(
  appealCase: AppealCaseRecord,
  currentReviewerStaffId: string,
): { readonly allowed: true } | { readonly allowed: false; readonly errorCode: AppealErrorCode; readonly httpStatus: 400 | 403 | 409 } {
  const reviewer = typeof currentReviewerStaffId === 'string' ? currentReviewerStaffId.trim() : ''
  if (reviewer === '') {
    return { allowed: false, errorCode: 'staff_id_required', httpStatus: 400 }
  }
  if (reviewer === appealCase.originalEnforcement.decidedByStaffId.trim()) {
    return { allowed: false, errorCode: 'original_decider_forbidden', httpStatus: 403 }
  }
  if (appealCase.status !== 'PENDING_REVIEW') {
    return { allowed: false, errorCode: 'appeal_already_decided', httpStatus: 409 }
  }
  return { allowed: true }
}

function summarizeRestoreReceipt(
  restoreAuditRef: string,
  hostname: string,
  steps: readonly SiteRestoreStepRecord[],
  nowIso: string,
): { readonly status: 'OVERTURNED_RESTORED' | 'OVERTURNED_RESTORE_PARTIAL_FAILED'; readonly receipt: SiteRestoreReceipt } {
  const allSucceeded = steps.every((step) => step.status === 'SUCCEEDED')
  const releaseOk = steps.find((step) => step.key === 'release_rollback')?.status === 'SUCCEEDED'
  const edgeOk = steps.find((step) => step.key === 'edge_route')?.status === 'SUCCEEDED'
  const sslOk = steps.find((step) => step.key === 'ssl_certificate')?.status === 'SUCCEEDED'

  return {
    status: allSucceeded ? 'OVERTURNED_RESTORED' : 'OVERTURNED_RESTORE_PARTIAL_FAILED',
    receipt: {
      restoreAuditRef,
      hostname,
      routeStatus: releaseOk && edgeOk ? 'RESTORED' : 'DEGRADED',
      sslStatus: sslOk ? 'ACTIVE' : 'PENDING_VERIFY',
      completedAt: allSucceeded ? nowIso : null,
      lastAttemptAt: nowIso,
      steps,
    },
  }
}

export function decideAppealCase(appealCase: AppealCaseRecord, input: DecideAppealInput): AppealTransitionResult {
  const eligibility = canReviewerDecideAppeal(appealCase, input.reviewerStaffId)
  if (!eligibility.allowed) {
    return { ok: false, errorCode: eligibility.errorCode, httpStatus: eligibility.httpStatus }
  }

  if (!isValidAppealReviewNote(input.reviewNote)) {
    return { ok: false, errorCode: 'review_note_too_short', httpStatus: 400 }
  }

  if (!isValidAppealTotpCode(input.totpCode)) {
    return { ok: false, errorCode: 'invalid_totp_code', httpStatus: 400 }
  }

  if (input.expectedTotpCode !== undefined && input.totpCode !== input.expectedTotpCode) {
    return { ok: false, errorCode: 'totp_verification_failed', httpStatus: 403 }
  }

  const nowMs = input.nowMs ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()
  const refs = createAuditReferences(nowMs, input.decisionAuditRef, input.restoreAuditRef)
  const reviewer = input.reviewerStaffId.trim()

  const decision: AppealDecisionRecord = {
    verdict: input.verdict,
    reviewerStaffId: reviewer,
    reviewerDisplayName: input.reviewerDisplayName?.trim() || null,
    reviewNote: input.reviewNote.trim(),
    decidedAt: nowIso,
    decisionAuditRef: refs.decisionAuditRef,
  }

  if (input.verdict === 'UPHOLD') {
    return {
      ok: true,
      record: {
        ...appealCase,
        status: 'UPHELD_FINAL',
        appealQuotaExhausted: true,
        decision,
        restoreReceipt: null,
      },
    }
  }

  const outcomeByKey = new Map<SiteRestoreStepKey, SiteRestoreStepOutcomeInput>()
  for (const item of input.initialRestoreOutcomes ?? []) {
    outcomeByKey.set(item.key, item)
  }

  const steps: SiteRestoreStepRecord[] = DEFAULT_RESTORE_STEP_KEYS.map((key) => {
    const outcome = outcomeByKey.get(key)
    const status: SiteRestoreStepStatus = outcome?.status ?? 'SUCCEEDED'
    return {
      key,
      status,
      errorMessage: status === 'FAILED' ? outcome?.errorMessage?.trim() || null : null,
      attemptCount: 1,
      updatedAt: nowIso,
    }
  })

  const summary = summarizeRestoreReceipt(refs.restoreAuditRef, appealCase.siteHostname, steps, nowIso)
  return {
    ok: true,
    record: {
      ...appealCase,
      status: summary.status,
      appealQuotaExhausted: true,
      decision,
      restoreReceipt: summary.receipt,
    },
  }
}

export function getFailedRestoreStepKeys(appealCase: Pick<AppealCaseRecord, 'restoreReceipt'>): readonly SiteRestoreStepKey[] {
  if (!appealCase.restoreReceipt) return []
  return appealCase.restoreReceipt.steps.filter((step) => step.status === 'FAILED').map((step) => step.key)
}

/**
 * 仅重试当前状态为 FAILED 的恢复子项，已成功的子项绝不重复执行。
 */
export function retryFailedRestoreSteps(appealCase: AppealCaseRecord, input?: RetryFailedRestoreInput): AppealTransitionResult {
  if (appealCase.status !== 'OVERTURNED_RESTORE_PARTIAL_FAILED' || !appealCase.restoreReceipt) {
    return { ok: false, errorCode: 'restore_not_applicable', httpStatus: 409 }
  }

  const failedKeys = getFailedRestoreStepKeys(appealCase)
  if (failedKeys.length === 0) {
    return { ok: false, errorCode: 'no_failed_restore_steps', httpStatus: 409 }
  }

  const nowMs = input?.nowMs ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()
  const outcomeByKey = new Map<SiteRestoreStepKey, SiteRestoreStepOutcomeInput>()
  for (const item of input?.retryOutcomes ?? []) {
    outcomeByKey.set(item.key, item)
  }

  const nextSteps: SiteRestoreStepRecord[] = appealCase.restoreReceipt.steps.map((step) => {
    if (step.status === 'SUCCEEDED') {
      return step
    }
    const outcome = outcomeByKey.get(step.key)
    const nextStatus: SiteRestoreStepStatus = outcome?.status ?? 'SUCCEEDED'
    return {
      key: step.key,
      status: nextStatus,
      errorMessage: nextStatus === 'FAILED' ? outcome?.errorMessage?.trim() || step.errorMessage : null,
      attemptCount: step.attemptCount + 1,
      updatedAt: nowIso,
    }
  })

  const summary = summarizeRestoreReceipt(appealCase.restoreReceipt.restoreAuditRef, appealCase.restoreReceipt.hostname, nextSteps, nowIso)

  return {
    ok: true,
    record: {
      ...appealCase,
      status: summary.status,
      restoreReceipt: summary.receipt,
    },
  }
}
