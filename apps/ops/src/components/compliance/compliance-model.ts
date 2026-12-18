// 运营台合规三工作台纯领域模型（不声明 use client 以保持 RSC 边界纯净）：
// 1. DSAR 数据主体请求（GDPR/CCPA）：30 天法定时限（SLA）倒计时、前置三项核验清单与 <ReviewGate> 双人复核永久擦除；
// 2. 租户停用与跨系统清理：30 天保留冷静期倒计时、数据导出确认、域名/DNS/SSL 释放清单、法律保全（Legal Hold）最高优先级阻断与 <ReviewGate> 终局确认；
// 3. 平台通知与公告编排：受众范围（全体租户/套餐层级/运营区域）、双语文案校验、UTC+8 生效窗口格式化及商户可见文案零原始内部 ID 泄漏守卫。

import type { ReviewGateRecord } from '../review-gate/review-gate-model'

export const DSAR_STATUTORY_WINDOW_DAYS = 30
export const OFFBOARDING_RETENTION_DAYS = 30
export const COMPLIANCE_UTC8_OFFSET_MS = 8 * 60 * 60 * 1000
export const DAY_MS = 24 * 60 * 60 * 1000
export const HOUR_MS = 60 * 60 * 1000

const NAIVE_LOCAL_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/
const CJK_CHAR_RE = /[\u4e00-\u9fff]/
const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const INTERNAL_TOKEN_RE =
  /\b(?:UI-OP-\d+[a-z]?|OPS-[A-Z0-9-]{4,}|O(?:17|31|32|35|36|41)(?:\.\d+)?)\b|\b(?:tenant_id|staff_id|staff_action_id|pg_dsn)\s*[:=]\s*[^\s,;]+/gi

let complianceSequence = 0

function pad2(num: number): string {
  return String(num).padStart(2, '0')
}

function nextComplianceCode(prefix: string, nowMs: number): string {
  complianceSequence = (complianceSequence + 1) % 10_000
  const shifted = new Date(nowMs + COMPLIANCE_UTC8_OFFSET_MS)
  const ymd = `${shifted.getUTCFullYear()}${pad2(shifted.getUTCMonth() + 1)}${pad2(shifted.getUTCDate())}`
  const seq = String(complianceSequence).padStart(4, '0')
  return `${prefix}-${ymd}-${seq}`
}

/**
 * 按吉隆坡标准时间（UTC+8）确定性格式化为 YYYY-MM-DD HH:mm:ss UTC+8。
 */
export function formatComplianceUtc8DateTime(isoOrMs: string | number): string {
  const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs)
  if (!Number.isFinite(ms)) return '—'
  const shifted = new Date(ms + COMPLIANCE_UTC8_OFFSET_MS)
  const datePart = `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`
  const timePart = `${pad2(shifted.getUTCHours())}:${pad2(shifted.getUTCMinutes())}:${pad2(shifted.getUTCSeconds())}`
  return `${datePart} ${timePart} UTC+8`
}

/**
 * 按吉隆坡标准时间（UTC+8）确定性格式化起止时间窗口。
 */
export function formatComplianceUtc8Window(startIsoOrMs: string | number, endIsoOrMs: string | number): string {
  const start = formatComplianceUtc8DateTime(startIsoOrMs)
  const end = formatComplianceUtc8DateTime(endIsoOrMs)
  if (start === '—' || end === '—') return '—'
  return `${start} — ${end}`
}

/**
 * 将 datetime-local 输入（按吉隆坡 UTC+8 解释）或 ISO 字符串解析为标准 UTC ISO 字符串。
 */
export function parseComplianceUtc8InputToIso(raw: string): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (trimmed === '') return null

  const naiveMatch = NAIVE_LOCAL_DATETIME_RE.exec(trimmed)
  if (naiveMatch) {
    const [, y, m, d, hh, mm, ss = '00', ms = '000'] = naiveMatch
    const parsed = Date.parse(`${y}-${m}-${d}T${hh}:${mm}:${ss}.${ms.padEnd(3, '0')}+08:00`)
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null
  }

  const parsed = Date.parse(trimmed)
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null
}

/**
 * 生成供原生 <input type="datetime-local"> 使用的吉隆坡时区（UTC+8）YYYY-MM-DDTHH:mm 值。
 */
export function formatComplianceUtc8DateTimeLocalInput(ms: number): string {
  const shifted = new Date(ms + COMPLIANCE_UTC8_OFFSET_MS)
  return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}T${pad2(shifted.getUTCHours())}:${pad2(shifted.getUTCMinutes())}`
}

function upsertReviewRecord(list: readonly ReviewGateRecord[], updated: ReviewGateRecord): readonly ReviewGateRecord[] {
  const exists = list.some((item) => item.id === updated.id)
  if (exists) {
    return list.map((item) => (item.id === updated.id ? updated : item))
  }
  return [updated, ...list]
}

// ============================================================================
// 1. DSAR 数据主体请求模型（dsar）
// ============================================================================

export type DsarRegulation = 'GDPR' | 'CCPA'
export type DsarControllerRole = 'CONTROLLER' | 'PROCESSOR'
export type DsarRequestType = 'EXPORT' | 'ERASURE'
export type DsarVerificationKey = 'identityVerified' | 'tenantScopeVerified' | 'legalExemptionCleared'
export type DsarRequestStatus = 'PENDING_VERIFICATION' | 'READY_FOR_ACTION' | 'EXPORT_READY' | 'PENDING_ERASURE_REVIEW' | 'ERASED_FINAL'
export type DsarSlaUrgency = 'NORMAL' | 'DUE_SOON' | 'OVERDUE'
export type DsarErrorCode = 'verification_incomplete' | 'invalid_request_type' | 'dual_review_required' | 'self_review_forbidden' | 'already_finalized'

export interface DsarVerificationChecklist {
  readonly identityVerified: boolean
  readonly tenantScopeVerified: boolean
  readonly legalExemptionCleared: boolean
}

export interface DsarRequestRecord {
  readonly requestId: string
  readonly tenantId: string
  readonly tenantSlug: string
  readonly tenantDisplayName?: string | null
  readonly regulation: DsarRegulation
  readonly controllerRole: DsarControllerRole
  readonly requestType: DsarRequestType
  readonly subjectMaskedEmail: string
  readonly submittedAt: string
  readonly slaDeadlineAt?: string | null
  readonly checklist: DsarVerificationChecklist
  readonly status: DsarRequestStatus
  readonly exportBundleRef: string | null
  readonly erasureReviewRecords: readonly ReviewGateRecord[]
  readonly completedAuditRef: string | null
  readonly completedAt: string | null
}

export interface DsarSlaCountdown {
  readonly deadlineIso: string
  readonly deadlineUtc8: string
  readonly remainingMs: number
  readonly remainingDays: number
  readonly remainingHours: number
  readonly overdue: boolean
  readonly urgency: DsarSlaUrgency
}

export type DsarTransitionResult = { readonly ok: true; readonly record: DsarRequestRecord } | { readonly ok: false; readonly errorCode: DsarErrorCode }

export const DSAR_CHECKLIST_KEYS: readonly DsarVerificationKey[] = ['identityVerified', 'tenantScopeVerified', 'legalExemptionCleared']

export function computeDsarSlaCountdown(input: {
  readonly submittedAt: string
  readonly slaDeadlineAt?: string | null
  readonly nowMs: number
}): DsarSlaCountdown {
  const submittedMs = Date.parse(input.submittedAt)
  const explicitDeadlineMs = input.slaDeadlineAt ? Date.parse(input.slaDeadlineAt) : Number.NaN
  const deadlineMs = Number.isFinite(explicitDeadlineMs)
    ? explicitDeadlineMs
    : (Number.isFinite(submittedMs) ? submittedMs : input.nowMs) + DSAR_STATUTORY_WINDOW_DAYS * DAY_MS

  const deadlineIso = new Date(deadlineMs).toISOString()
  const deadlineUtc8 = formatComplianceUtc8DateTime(deadlineMs)

  if (deadlineMs <= input.nowMs) {
    return {
      deadlineIso,
      deadlineUtc8,
      remainingMs: 0,
      remainingDays: 0,
      remainingHours: 0,
      overdue: true,
      urgency: 'OVERDUE',
    }
  }

  const remainingMs = deadlineMs - input.nowMs
  const remainingDays = Math.floor(remainingMs / DAY_MS)
  const remainingHours = Math.floor((remainingMs % DAY_MS) / HOUR_MS)
  const urgency: DsarSlaUrgency = remainingMs <= 5 * DAY_MS ? 'DUE_SOON' : 'NORMAL'

  return {
    deadlineIso,
    deadlineUtc8,
    remainingMs,
    remainingDays,
    remainingHours,
    overdue: false,
    urgency,
  }
}

export function evaluateDsarChecklist(checklist: DsarVerificationChecklist): {
  readonly allVerified: boolean
  readonly missingKeys: readonly DsarVerificationKey[]
} {
  const missingKeys = DSAR_CHECKLIST_KEYS.filter((key) => !checklist[key])
  return {
    allVerified: missingKeys.length === 0,
    missingKeys,
  }
}

export function toggleDsarChecklistItem(record: DsarRequestRecord, key: DsarVerificationKey, checked: boolean): DsarRequestRecord {
  if (record.status === 'EXPORT_READY' || record.status === 'ERASED_FINAL') {
    return record
  }
  const nextChecklist: DsarVerificationChecklist = {
    ...record.checklist,
    [key]: checked,
  }
  const { allVerified } = evaluateDsarChecklist(nextChecklist)
  const hasActiveReview = record.erasureReviewRecords.some((r) => r.status === 'PENDING_REVIEW' || r.status === 'SCHEDULED_DELAYED')
  const nextStatus: DsarRequestStatus = hasActiveReview ? 'PENDING_ERASURE_REVIEW' : allVerified ? 'READY_FOR_ACTION' : 'PENDING_VERIFICATION'

  return {
    ...record,
    checklist: nextChecklist,
    status: nextStatus,
  }
}

export function completeDsarExport(
  record: DsarRequestRecord,
  input?: { readonly nowMs?: number; readonly auditRef?: string; readonly exportBundleRef?: string },
): DsarTransitionResult {
  if (record.requestType !== 'EXPORT') {
    return { ok: false, errorCode: 'invalid_request_type' }
  }
  if (record.status === 'EXPORT_READY' || record.status === 'ERASED_FINAL') {
    return { ok: false, errorCode: 'already_finalized' }
  }
  if (!evaluateDsarChecklist(record.checklist).allVerified) {
    return { ok: false, errorCode: 'verification_incomplete' }
  }
  const nowMs = input?.nowMs ?? Date.now()
  return {
    ok: true,
    record: {
      ...record,
      status: 'EXPORT_READY',
      exportBundleRef: input?.exportBundleRef?.trim() || nextComplianceCode('DSAR-EXP', nowMs),
      completedAuditRef: input?.auditRef?.trim() || nextComplianceCode('AUD', nowMs),
      completedAt: new Date(nowMs).toISOString(),
    },
  }
}

export function attachDsarErasureReviewSubmission(record: DsarRequestRecord, gateRecord: ReviewGateRecord): DsarTransitionResult {
  if (record.requestType !== 'ERASURE') {
    return { ok: false, errorCode: 'invalid_request_type' }
  }
  if (record.status === 'ERASED_FINAL') {
    return { ok: false, errorCode: 'already_finalized' }
  }
  if (!evaluateDsarChecklist(record.checklist).allVerified) {
    return { ok: false, errorCode: 'verification_incomplete' }
  }
  const nextRecords = upsertReviewRecord(record.erasureReviewRecords, gateRecord)
  const hasPending = nextRecords.some((r) => r.status === 'PENDING_REVIEW' || r.status === 'SCHEDULED_DELAYED')
  return {
    ok: true,
    record: {
      ...record,
      erasureReviewRecords: nextRecords,
      status: hasPending ? 'PENDING_ERASURE_REVIEW' : 'READY_FOR_ACTION',
    },
  }
}

export function finalizeDsarErasureFromReview(record: DsarRequestRecord, approvedGateRecord: ReviewGateRecord, nowMs?: number): DsarTransitionResult {
  if (record.requestType !== 'ERASURE') {
    return { ok: false, errorCode: 'invalid_request_type' }
  }
  if (record.status === 'ERASED_FINAL') {
    return { ok: false, errorCode: 'already_finalized' }
  }
  if (!evaluateDsarChecklist(record.checklist).allVerified) {
    return { ok: false, errorCode: 'verification_incomplete' }
  }
  if (approvedGateRecord.status !== 'EFFECTIVE' || !approvedGateRecord.reviewerStaffId) {
    return { ok: false, errorCode: 'dual_review_required' }
  }
  if (approvedGateRecord.reviewerStaffId === approvedGateRecord.initiatorStaffId) {
    return { ok: false, errorCode: 'self_review_forbidden' }
  }
  const effectiveNowIso = approvedGateRecord.effectiveAt ?? new Date(nowMs ?? Date.now()).toISOString()
  return {
    ok: true,
    record: {
      ...record,
      erasureReviewRecords: upsertReviewRecord(record.erasureReviewRecords, approvedGateRecord),
      status: 'ERASED_FINAL',
      completedAuditRef: approvedGateRecord.auditRef,
      completedAt: effectiveNowIso,
    },
  }
}

// ============================================================================
// 2. 租户停用与跨系统清理模型（offboarding）
// ============================================================================

export type OffboardingDnsCheckKey = 'customDomainsUnbound' | 'dnsCnameReleased' | 'sslCertificatesRevoked'
export type OffboardingStatus = 'COOLING_OFF' | 'LEGAL_HOLD_BLOCKED' | 'READY_FOR_FINAL_GATE' | 'PENDING_FINAL_REVIEW' | 'OFFBOARDED_PURGED'
export type OffboardingBlockerCode = 'legal_hold_active' | 'cooling_off_active' | 'export_not_confirmed' | 'dns_release_incomplete'
export type OffboardingErrorCode = OffboardingBlockerCode | 'dual_review_required' | 'self_review_forbidden' | 'already_offboarded'

export interface OffboardingLegalHoldInfo {
  readonly active: boolean
  readonly holdRef?: string | null
  readonly reason?: string | null
  readonly placedAt?: string | null
}

export interface OffboardingDnsChecklist {
  readonly customDomainsUnbound: boolean
  readonly dnsCnameReleased: boolean
  readonly sslCertificatesRevoked: boolean
}

export interface TenantOffboardingJob {
  readonly jobId: string
  readonly tenantId: string
  readonly tenantSlug: string
  readonly tenantDisplayName?: string | null
  readonly primaryDomain: string
  readonly deactivatedAt: string
  readonly retentionEndsAt?: string | null
  readonly dataExportConfirmed: boolean
  readonly exportArchiveRef?: string | null
  readonly dnsChecklist: OffboardingDnsChecklist
  readonly legalHold: OffboardingLegalHoldInfo
  readonly status: OffboardingStatus
  readonly reviewRecords: readonly ReviewGateRecord[]
  readonly finalAuditRef: string | null
  readonly purgedAt: string | null
}

export interface OffboardingRetentionCountdown {
  readonly retentionEndIso: string
  readonly retentionEndUtc8: string
  readonly remainingMs: number
  readonly remainingDays: number
  readonly remainingHours: number
  readonly coolingOffElapsed: boolean
}

export type OffboardingTransitionResult =
  | { readonly ok: true; readonly job: TenantOffboardingJob }
  | { readonly ok: false; readonly errorCode: OffboardingErrorCode }

export const OFFBOARDING_DNS_KEYS: readonly OffboardingDnsCheckKey[] = ['customDomainsUnbound', 'dnsCnameReleased', 'sslCertificatesRevoked']

export function computeOffboardingCountdown(input: {
  readonly deactivatedAt: string
  readonly retentionEndsAt?: string | null
  readonly nowMs: number
}): OffboardingRetentionCountdown {
  const deactivatedMs = Date.parse(input.deactivatedAt)
  const explicitEndMs = input.retentionEndsAt ? Date.parse(input.retentionEndsAt) : Number.NaN
  const endMs = Number.isFinite(explicitEndMs)
    ? explicitEndMs
    : (Number.isFinite(deactivatedMs) ? deactivatedMs : input.nowMs) + OFFBOARDING_RETENTION_DAYS * DAY_MS

  const retentionEndIso = new Date(endMs).toISOString()
  const retentionEndUtc8 = formatComplianceUtc8DateTime(endMs)

  if (endMs <= input.nowMs) {
    return {
      retentionEndIso,
      retentionEndUtc8,
      remainingMs: 0,
      remainingDays: 0,
      remainingHours: 0,
      coolingOffElapsed: true,
    }
  }

  const remainingMs = endMs - input.nowMs
  const remainingDays = Math.floor(remainingMs / DAY_MS)
  const remainingHours = Math.floor((remainingMs % DAY_MS) / HOUR_MS)
  return {
    retentionEndIso,
    retentionEndUtc8,
    remainingMs,
    remainingDays,
    remainingHours,
    coolingOffElapsed: false,
  }
}

export function evaluateOffboardingReadiness(
  job: TenantOffboardingJob,
  nowMs: number,
): {
  readonly readyForFinalGate: boolean
  readonly blockers: readonly OffboardingBlockerCode[]
  readonly primaryBlocker: OffboardingBlockerCode | null
} {
  const blockers: OffboardingBlockerCode[] = []
  if (job.legalHold.active) {
    blockers.push('legal_hold_active')
  }
  const countdown = computeOffboardingCountdown({
    deactivatedAt: job.deactivatedAt,
    retentionEndsAt: job.retentionEndsAt,
    nowMs,
  })
  if (!countdown.coolingOffElapsed) {
    blockers.push('cooling_off_active')
  }
  if (!job.dataExportConfirmed) {
    blockers.push('export_not_confirmed')
  }
  const dnsAllDone = OFFBOARDING_DNS_KEYS.every((key) => job.dnsChecklist[key])
  if (!dnsAllDone) {
    blockers.push('dns_release_incomplete')
  }
  return {
    readyForFinalGate: blockers.length === 0,
    blockers,
    primaryBlocker: blockers[0] ?? null,
  }
}

export function updateOffboardingChecks(
  job: TenantOffboardingJob,
  patch: { readonly dataExportConfirmed?: boolean; readonly dnsKey?: OffboardingDnsCheckKey; readonly dnsChecked?: boolean },
  nowMs: number,
): TenantOffboardingJob {
  if (job.status === 'OFFBOARDED_PURGED' || job.legalHold.active) {
    return job
  }
  const nextExportConfirmed = patch.dataExportConfirmed !== undefined ? patch.dataExportConfirmed : job.dataExportConfirmed
  const nextDns: OffboardingDnsChecklist =
    patch.dnsKey !== undefined && patch.dnsChecked !== undefined ? { ...job.dnsChecklist, [patch.dnsKey]: patch.dnsChecked } : job.dnsChecklist

  const draft: TenantOffboardingJob = {
    ...job,
    dataExportConfirmed: nextExportConfirmed,
    dnsChecklist: nextDns,
  }
  const readiness = evaluateOffboardingReadiness(draft, nowMs)
  const hasPendingReview = draft.reviewRecords.some((r) => r.status === 'PENDING_REVIEW' || r.status === 'SCHEDULED_DELAYED')
  const nextStatus: OffboardingStatus = hasPendingReview ? 'PENDING_FINAL_REVIEW' : readiness.readyForFinalGate ? 'READY_FOR_FINAL_GATE' : 'COOLING_OFF'

  return {
    ...draft,
    status: nextStatus,
  }
}

export function attachOffboardingReviewSubmission(job: TenantOffboardingJob, gateRecord: ReviewGateRecord, nowMs: number): OffboardingTransitionResult {
  if (job.status === 'OFFBOARDED_PURGED') {
    return { ok: false, errorCode: 'already_offboarded' }
  }
  const readiness = evaluateOffboardingReadiness(job, nowMs)
  if (!readiness.readyForFinalGate && readiness.primaryBlocker) {
    return { ok: false, errorCode: readiness.primaryBlocker }
  }
  const nextRecords = upsertReviewRecord(job.reviewRecords, gateRecord)
  const hasPending = nextRecords.some((r) => r.status === 'PENDING_REVIEW' || r.status === 'SCHEDULED_DELAYED')
  return {
    ok: true,
    job: {
      ...job,
      reviewRecords: nextRecords,
      status: hasPending ? 'PENDING_FINAL_REVIEW' : 'READY_FOR_FINAL_GATE',
    },
  }
}

export function finalizeTenantOffboardingFromReview(
  job: TenantOffboardingJob,
  approvedGateRecord: ReviewGateRecord,
  nowMs: number,
): OffboardingTransitionResult {
  if (job.status === 'OFFBOARDED_PURGED') {
    return { ok: false, errorCode: 'already_offboarded' }
  }
  const readiness = evaluateOffboardingReadiness(job, nowMs)
  if (!readiness.readyForFinalGate && readiness.primaryBlocker) {
    return { ok: false, errorCode: readiness.primaryBlocker }
  }
  if (approvedGateRecord.status !== 'EFFECTIVE' || !approvedGateRecord.reviewerStaffId) {
    return { ok: false, errorCode: 'dual_review_required' }
  }
  if (approvedGateRecord.reviewerStaffId === approvedGateRecord.initiatorStaffId) {
    return { ok: false, errorCode: 'self_review_forbidden' }
  }
  const purgedIso = approvedGateRecord.effectiveAt ?? new Date(nowMs).toISOString()
  return {
    ok: true,
    job: {
      ...job,
      reviewRecords: upsertReviewRecord(job.reviewRecords, approvedGateRecord),
      status: 'OFFBOARDED_PURGED',
      finalAuditRef: approvedGateRecord.auditRef,
      purgedAt: purgedIso,
    },
  }
}

// ============================================================================
// 3. 平台通知与公告编排模型（notices）
// ============================================================================

export type PlatformNoticeCategory = 'SCHEDULED_MAINTENANCE' | 'POLICY_UPDATE' | 'SECURITY_ADVISORY'
export type PlatformNoticeAudienceScope = 'ALL_TENANTS' | 'PLAN_TIER' | 'REGION'
export type PlatformNoticePlanTier = 'STARTER' | 'GROWTH' | 'ENTERPRISE'
export type PlatformNoticeRegionCode = 'SEA_MY_SG' | 'EU_EEA' | 'NA_US_CA' | 'GLOBAL_EDGE'
export type PlatformNoticeDeliveryMode = 'SCHEDULE_WINDOW' | 'PUBLISH_NOW'
export type PlatformNoticeStatus = 'SCHEDULED' | 'PUBLISHED'
export type PlatformNoticeFieldKey = 'audienceTarget' | 'effectiveStart' | 'effectiveEnd' | 'titleZh' | 'bodyZh' | 'titleEn' | 'bodyEn'

export type PlatformNoticeErrorCode =
  | 'title_zh_required'
  | 'body_zh_required'
  | 'title_en_required'
  | 'body_en_required'
  | 'english_contains_cjk'
  | 'internal_id_leak_detected'
  | 'effective_window_required'
  | 'effective_end_before_start'
  | 'schedule_start_must_be_future'
  | 'plan_tier_required'
  | 'region_required'

export interface PlatformNoticeRecord {
  readonly noticeCode: string
  readonly category: PlatformNoticeCategory
  readonly audienceScope: PlatformNoticeAudienceScope
  readonly planTier: PlatformNoticePlanTier | null
  readonly regionCode: PlatformNoticeRegionCode | null
  readonly status: PlatformNoticeStatus
  readonly effectiveStartAt: string
  readonly effectiveEndAt: string
  readonly effectiveWindowUtc8: string
  readonly titleZh: string
  readonly bodyZh: string
  readonly titleEn: string
  readonly bodyEn: string
  readonly createdAt: string
}

export interface CreatePlatformNoticeInput {
  readonly noticeCode?: string
  readonly category: PlatformNoticeCategory
  readonly audienceScope: PlatformNoticeAudienceScope
  readonly planTier?: PlatformNoticePlanTier | null
  readonly regionCode?: PlatformNoticeRegionCode | null
  readonly deliveryMode: PlatformNoticeDeliveryMode
  readonly effectiveStartInput: string
  readonly effectiveEndInput: string
  readonly titleZh: string
  readonly bodyZh: string
  readonly titleEn: string
  readonly bodyEn: string
  readonly nowMs?: number
}

export type CreatePlatformNoticeResult =
  | { readonly ok: true; readonly record: PlatformNoticeRecord }
  | { readonly ok: false; readonly errorCode: PlatformNoticeErrorCode; readonly field: PlatformNoticeFieldKey }

/**
 * 检测商户可见通知文案中是否误混入原始内部 UUID、内部规格代号或数据库字段键值。
 */
export function hasInternalIdLeakage(text: string): boolean {
  if (typeof text !== 'string' || text.trim() === '') return false
  RAW_UUID_RE.lastIndex = 0
  INTERNAL_TOKEN_RE.lastIndex = 0
  return RAW_UUID_RE.test(text) || INTERNAL_TOKEN_RE.test(text)
}

/**
 * 对未提交草稿实时预览文本进行脱敏保护，确保商户端预览卡片 DOM 绝不暴露原始内部 ID。
 */
export function sanitizeMerchantNoticePreviewText(text: string): string {
  if (typeof text !== 'string') return ''
  return text.replace(RAW_UUID_RE, '[REDACTED-ID]').replace(INTERNAL_TOKEN_RE, '[REDACTED-INTERNAL]')
}

export function createPlatformNotice(input: CreatePlatformNoticeInput): CreatePlatformNoticeResult {
  const nowMs = input.nowMs ?? Date.now()

  if (input.audienceScope === 'PLAN_TIER' && !input.planTier) {
    return { ok: false, errorCode: 'plan_tier_required', field: 'audienceTarget' }
  }
  if (input.audienceScope === 'REGION' && !input.regionCode) {
    return { ok: false, errorCode: 'region_required', field: 'audienceTarget' }
  }

  const startIso = parseComplianceUtc8InputToIso(input.effectiveStartInput)
  if (!startIso) {
    return { ok: false, errorCode: 'effective_window_required', field: 'effectiveStart' }
  }
  const endIso = parseComplianceUtc8InputToIso(input.effectiveEndInput)
  if (!endIso) {
    return { ok: false, errorCode: 'effective_window_required', field: 'effectiveEnd' }
  }

  const startMs = Date.parse(startIso)
  const endMs = Date.parse(endIso)
  if (endMs <= startMs) {
    return { ok: false, errorCode: 'effective_end_before_start', field: 'effectiveEnd' }
  }
  if (input.deliveryMode === 'SCHEDULE_WINDOW' && startMs <= nowMs) {
    return { ok: false, errorCode: 'schedule_start_must_be_future', field: 'effectiveStart' }
  }

  const titleZh = input.titleZh.trim()
  const bodyZh = input.bodyZh.trim()
  const titleEn = input.titleEn.trim()
  const bodyEn = input.bodyEn.trim()

  if (titleZh.length < 4) {
    return { ok: false, errorCode: 'title_zh_required', field: 'titleZh' }
  }
  if (hasInternalIdLeakage(titleZh)) {
    return { ok: false, errorCode: 'internal_id_leak_detected', field: 'titleZh' }
  }
  if (bodyZh.length < 10) {
    return { ok: false, errorCode: 'body_zh_required', field: 'bodyZh' }
  }
  if (hasInternalIdLeakage(bodyZh)) {
    return { ok: false, errorCode: 'internal_id_leak_detected', field: 'bodyZh' }
  }
  if (titleEn.length < 4) {
    return { ok: false, errorCode: 'title_en_required', field: 'titleEn' }
  }
  if (CJK_CHAR_RE.test(titleEn)) {
    return { ok: false, errorCode: 'english_contains_cjk', field: 'titleEn' }
  }
  if (hasInternalIdLeakage(titleEn)) {
    return { ok: false, errorCode: 'internal_id_leak_detected', field: 'titleEn' }
  }
  if (bodyEn.length < 10) {
    return { ok: false, errorCode: 'body_en_required', field: 'bodyEn' }
  }
  if (CJK_CHAR_RE.test(bodyEn)) {
    return { ok: false, errorCode: 'english_contains_cjk', field: 'bodyEn' }
  }
  if (hasInternalIdLeakage(bodyEn)) {
    return { ok: false, errorCode: 'internal_id_leak_detected', field: 'bodyEn' }
  }

  const noticeCode = input.noticeCode && input.noticeCode.trim() !== '' ? input.noticeCode.trim() : nextComplianceCode('NTC', nowMs)
  return {
    ok: true,
    record: {
      noticeCode,
      category: input.category,
      audienceScope: input.audienceScope,
      planTier: input.audienceScope === 'PLAN_TIER' ? (input.planTier ?? null) : null,
      regionCode: input.audienceScope === 'REGION' ? (input.regionCode ?? null) : null,
      status: input.deliveryMode === 'SCHEDULE_WINDOW' ? 'SCHEDULED' : 'PUBLISHED',
      effectiveStartAt: startIso,
      effectiveEndAt: endIso,
      effectiveWindowUtc8: formatComplianceUtc8Window(startIso, endIso),
      titleZh,
      bodyZh,
      titleEn,
      bodyEn,
      createdAt: new Date(nowMs).toISOString(),
    },
  }
}
