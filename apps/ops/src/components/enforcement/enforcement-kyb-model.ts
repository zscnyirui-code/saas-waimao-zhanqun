// 运营台四级渐进违规处置（UI-OP-06）与企业验证乐观锁 409 版本冲突消解（UI-OP-03）纯状态机模型。
// 不声明 'use client' 以严格保持服务端 RSC 导入边界纯净。

import {
  formatKualaLumpurDateTime,
  KUALA_LUMPUR_OFFSET_MS,
  type ReviewGateRecord,
  type ReviewMode,
  type ReviewRiskLevel,
  submitReviewGateAction,
} from '../review-gate/review-gate-model'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'

export const ENFORCEMENT_LEVELS = ['L1_WARNING', 'L2_THROTTLE', 'L3_SUSPEND', 'L4_BAN'] as const
export type EnforcementLevel = (typeof ENFORCEMENT_LEVELS)[number]

export type EnforcementDbKind = 'WARNING' | 'PAGE_TAKEDOWN' | 'SITE_FREEZE' | 'SERVICE_TERMINATION'

export const ENFORCEMENT_POLICY_CODES = [
  'COUNTERFEIT',
  'PROHIBITED_GOODS',
  'EXPORT_CONTROLLED',
  'FRAUD',
  'COPYRIGHT',
  'TRADEMARK',
  'IMPERSONATION',
  'OTHER',
] as const
export type EnforcementPolicyCode = (typeof ENFORCEMENT_POLICY_CODES)[number]

export const MIN_MERCHANT_NOTICE_LENGTH = 10
export const MAX_MERCHANT_NOTICE_LENGTH = 5000
export const APPEAL_WINDOW_DAYS = 14
const DAY_MS = 24 * 60 * 60 * 1000

export type EnforcementStatus = 'AWAITING_REVIEW_GATE' | 'EFFECTIVE' | 'REVOKED'

export type EnforcementErrorCode =
  | 'tenant_target_required'
  | 'invalid_level'
  | 'policy_code_required'
  | 'merchant_notice_too_short'
  | 'merchant_notice_too_long'
  | 'page_target_required'
  | 'staff_id_required'
  | 'review_gate_required'
  | 'self_review_forbidden'
  | 'invalid_state_transition'

export interface EnforcementLevelMeta {
  readonly level: EnforcementLevel
  readonly order: 1 | 2 | 3 | 4
  readonly dbKind: EnforcementDbKind
  readonly staffActionType: 'ENFORCEMENT_WARNING' | 'PAGE_TAKEDOWN' | 'SITE_FREEZE' | 'SERVICE_TERMINATION'
  readonly reviewGateActionType: 'SITE_FREEZE' | 'TENANT_FREEZE' | null
  readonly riskLevel: ReviewRiskLevel
  readonly requiresReviewGate: boolean
}

export interface EnforcementAuditReceipt {
  readonly receiptRef: string
  readonly auditRef: string
  readonly level: EnforcementLevel
  readonly dbKind: EnforcementDbKind
  readonly policyCode: EnforcementPolicyCode
  readonly decidedAtIso: string
  readonly decidedAtUtc8: string
  readonly effectiveAtIso: string
  readonly effectiveAtUtc8: string
  readonly appealEligibleOnce: true
  readonly appealDeadlineUtc8: string
  readonly initiatorDisplay: string
  readonly reviewerDisplay: string | null
  readonly merchantFacingNotice: string
}

export interface EnforcementActionRecord {
  readonly id: string
  readonly receiptRef: string
  readonly auditRef: string
  readonly tenantTarget: string
  readonly tenantDisplayName: string | null
  readonly reportId: string | null
  readonly pageTarget: string | null
  readonly level: EnforcementLevel
  readonly dbKind: EnforcementDbKind
  readonly policyCode: EnforcementPolicyCode
  readonly merchantNotice: string
  readonly status: EnforcementStatus
  readonly requiresReviewGate: boolean
  readonly reviewGateRecord: ReviewGateRecord | null
  readonly initiatorStaffId: string
  readonly initiatorDisplayName: string | null
  readonly reviewerStaffId: string | null
  readonly reviewerDisplayName: string | null
  readonly createdAtIso: string
  readonly effectiveAtIso: string | null
  readonly receipt: EnforcementAuditReceipt | null
}

export interface SubmitEnforcementInput {
  readonly id?: string
  readonly receiptRef?: string
  readonly auditRef?: string
  readonly tenantTarget: string
  readonly tenantDisplayName?: string | null
  readonly reportId?: string | null
  readonly pageTarget?: string | null
  readonly level: string
  readonly policyCode: string
  readonly merchantNotice: string
  readonly initiatorStaffId: string
  readonly initiatorDisplayName?: string | null
  readonly reviewMode?: ReviewMode
  readonly scheduledEffectiveAt?: string | null
  readonly locale?: string
  readonly nowMs?: number
}

export type EnforcementTransitionResult =
  | { readonly ok: true; readonly record: EnforcementActionRecord }
  | { readonly ok: false; readonly errorCode: EnforcementErrorCode }

const ENFORCEMENT_META_MAP: Record<EnforcementLevel, EnforcementLevelMeta> = {
  L1_WARNING: {
    level: 'L1_WARNING',
    order: 1,
    dbKind: 'WARNING',
    staffActionType: 'ENFORCEMENT_WARNING',
    reviewGateActionType: null,
    riskLevel: 'NORMAL',
    requiresReviewGate: false,
  },
  L2_THROTTLE: {
    level: 'L2_THROTTLE',
    order: 2,
    dbKind: 'PAGE_TAKEDOWN',
    staffActionType: 'PAGE_TAKEDOWN',
    reviewGateActionType: null,
    riskLevel: 'NORMAL',
    requiresReviewGate: false,
  },
  L3_SUSPEND: {
    level: 'L3_SUSPEND',
    order: 3,
    dbKind: 'SITE_FREEZE',
    staffActionType: 'SITE_FREEZE',
    reviewGateActionType: 'SITE_FREEZE',
    riskLevel: 'HIGH',
    requiresReviewGate: true,
  },
  L4_BAN: {
    level: 'L4_BAN',
    order: 4,
    dbKind: 'SERVICE_TERMINATION',
    staffActionType: 'SERVICE_TERMINATION',
    reviewGateActionType: 'TENANT_FREEZE',
    riskLevel: 'HIGH',
    requiresReviewGate: true,
  },
}

const RAW_INTERNAL_ID_DETECT_RE =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\bstaff-[0-9a-fA-Z_-]{4,}\b|\brg-\d{8}-\d{3,6}\b|\bAUD-[0-9A-Z-]{6,}\b|\b(?:staff_action_id|abuse_report_id|ops_queue_item|initiator_staff_id)\b/i

const RAW_INTERNAL_ID_SCRUB_RE =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\bstaff-[0-9a-fA-Z_-]{4,}\b|\brg-\d{8}-\d{3,6}\b|\bAUD-[0-9A-Z-]{6,}\b|\b(?:staff_action_id|abuse_report_id|ops_queue_item|initiator_staff_id)\b/gi

let enforcementSeq = 0
let kybAuditSeq = 0

function pad2(num: number): string {
  return String(num).padStart(2, '0')
}

function createEnforcementIdentifiers(
  nowMs: number,
  customId?: string,
  customReceiptRef?: string,
  customAuditRef?: string,
): { id: string; receiptRef: string; auditRef: string } {
  enforcementSeq = (enforcementSeq + 1) % 100_000
  const klDate = new Date(nowMs + KUALA_LUMPUR_OFFSET_MS)
  const ymd = `${klDate.getUTCFullYear()}${pad2(klDate.getUTCMonth() + 1)}${pad2(klDate.getUTCDate())}`
  const seq = String(enforcementSeq).padStart(4, '0')
  return {
    id: customId && customId.trim() !== '' ? customId.trim() : `enf-${ymd}-${seq}`,
    receiptRef: customReceiptRef && customReceiptRef.trim() !== '' ? customReceiptRef.trim() : `ENF-${ymd}-${seq}`,
    auditRef: customAuditRef && customAuditRef.trim() !== '' ? customAuditRef.trim() : `AUD-ENF-${ymd}-${seq}`,
  }
}

export function getEnforcementLevelMeta(level: EnforcementLevel): EnforcementLevelMeta {
  return ENFORCEMENT_META_MAP[level]
}

export function isEnforcementLevel(value: string): value is EnforcementLevel {
  return (ENFORCEMENT_LEVELS as readonly string[]).includes(value)
}

export function isValidPolicyCode(code: string): code is EnforcementPolicyCode {
  if (typeof code !== 'string') return false
  return (ENFORCEMENT_POLICY_CODES as readonly string[]).includes(code.trim())
}

export function isValidMerchantNotice(notice: string): boolean {
  if (typeof notice !== 'string') return false
  const len = notice.trim().length
  return len >= MIN_MERCHANT_NOTICE_LENGTH && len <= MAX_MERCHANT_NOTICE_LENGTH
}

export function containsRawInternalIdentifier(text: string): boolean {
  if (typeof text !== 'string' || text.trim() === '') return false
  return RAW_INTERNAL_ID_DETECT_RE.test(text)
}

export function sanitizeMerchantFacingCopy(text: string): string {
  if (typeof text !== 'string') return ''
  return text
    .replace(RAW_INTERNAL_ID_SCRUB_RE, '')
    .replace(/\(\s*[/·,，、\s]*\)/g, '')
    .replace(/（\s*[/·,，、\s]*）/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

function buildMerchantFacingNoticeText(params: {
  readonly level: EnforcementLevel
  readonly policyCode: EnforcementPolicyCode
  readonly rawNotice: string
  readonly effectiveAtUtc8: string
  readonly appealDeadlineUtc8: string
  readonly locale?: string
}): string {
  const isEn = params.locale === 'en'
  const dict = isEn ? enCopy.enforcement : zhCopy.enforcement
  const levelTitle = dict.form.levels[params.level].title
  const policyTitle = dict.form.policyCodes[params.policyCode]
  const cleanBody = sanitizeMerchantFacingCopy(params.rawNotice)

  return dict.receipt.merchantCopyTemplate
    .replace('{level}', levelTitle)
    .replace('{policy}', policyTitle)
    .replace('{notice}', cleanBody)
    .replace('{effectiveAt}', params.effectiveAtUtc8)
    .replace('{appealDeadline}', params.appealDeadlineUtc8)
}

function buildEnforcementReceipt(params: {
  readonly receiptRef: string
  readonly auditRef: string
  readonly level: EnforcementLevel
  readonly dbKind: EnforcementDbKind
  readonly policyCode: EnforcementPolicyCode
  readonly merchantNotice: string
  readonly decidedAtIso: string
  readonly effectiveAtIso: string
  readonly initiatorDisplay: string
  readonly reviewerDisplay: string | null
  readonly locale?: string
}): EnforcementAuditReceipt {
  const decidedAtUtc8 = formatKualaLumpurDateTime(params.decidedAtIso)
  const effectiveMs = Date.parse(params.effectiveAtIso)
  const effectiveAtUtc8 = formatKualaLumpurDateTime(effectiveMs)
  const appealDeadlineUtc8 = formatKualaLumpurDateTime(effectiveMs + APPEAL_WINDOW_DAYS * DAY_MS)

  return {
    receiptRef: params.receiptRef,
    auditRef: params.auditRef,
    level: params.level,
    dbKind: params.dbKind,
    policyCode: params.policyCode,
    decidedAtIso: params.decidedAtIso,
    decidedAtUtc8,
    effectiveAtIso: params.effectiveAtIso,
    effectiveAtUtc8,
    appealEligibleOnce: true,
    appealDeadlineUtc8,
    initiatorDisplay: params.initiatorDisplay,
    reviewerDisplay: params.reviewerDisplay,
    merchantFacingNotice: buildMerchantFacingNoticeText({
      level: params.level,
      policyCode: params.policyCode,
      rawNotice: params.merchantNotice,
      effectiveAtUtc8,
      appealDeadlineUtc8,
      locale: params.locale,
    }),
  }
}

export function submitEnforcementDecision(input: SubmitEnforcementInput): EnforcementTransitionResult {
  const nowMs = input.nowMs ?? Date.now()
  const initiator = typeof input.initiatorStaffId === 'string' ? input.initiatorStaffId.trim() : ''
  if (initiator === '') {
    return { ok: false, errorCode: 'staff_id_required' }
  }

  const tenantTarget = typeof input.tenantTarget === 'string' ? input.tenantTarget.trim() : ''
  if (tenantTarget === '') {
    return { ok: false, errorCode: 'tenant_target_required' }
  }

  if (!isEnforcementLevel(input.level)) {
    return { ok: false, errorCode: 'invalid_level' }
  }

  const trimmedPolicy = typeof input.policyCode === 'string' ? input.policyCode.trim() : ''
  if (!isValidPolicyCode(trimmedPolicy)) {
    return { ok: false, errorCode: 'policy_code_required' }
  }

  const trimmedNotice = typeof input.merchantNotice === 'string' ? input.merchantNotice.trim() : ''
  if (trimmedNotice.length < MIN_MERCHANT_NOTICE_LENGTH) {
    return { ok: false, errorCode: 'merchant_notice_too_short' }
  }
  if (trimmedNotice.length > MAX_MERCHANT_NOTICE_LENGTH) {
    return { ok: false, errorCode: 'merchant_notice_too_long' }
  }

  const meta = getEnforcementLevelMeta(input.level)
  const nowIso = new Date(nowMs).toISOString()
  const ids = createEnforcementIdentifiers(nowMs, input.id, input.receiptRef, input.auditRef)
  const initiatorDisplay = input.initiatorDisplayName?.trim() || initiator
  const pageTarget = input.pageTarget?.trim() || null

  if (!meta.requiresReviewGate) {
    const receipt = buildEnforcementReceipt({
      receiptRef: ids.receiptRef,
      auditRef: ids.auditRef,
      level: meta.level,
      dbKind: meta.dbKind,
      policyCode: trimmedPolicy,
      merchantNotice: trimmedNotice,
      decidedAtIso: nowIso,
      effectiveAtIso: nowIso,
      initiatorDisplay,
      reviewerDisplay: null,
      locale: input.locale,
    })

    return {
      ok: true,
      record: {
        id: ids.id,
        receiptRef: ids.receiptRef,
        auditRef: ids.auditRef,
        tenantTarget,
        tenantDisplayName: input.tenantDisplayName?.trim() || null,
        reportId: input.reportId?.trim() || null,
        pageTarget,
        level: meta.level,
        dbKind: meta.dbKind,
        policyCode: trimmedPolicy,
        merchantNotice: trimmedNotice,
        status: 'EFFECTIVE',
        requiresReviewGate: false,
        reviewGateRecord: null,
        initiatorStaffId: initiator,
        initiatorDisplayName: input.initiatorDisplayName?.trim() || null,
        reviewerStaffId: null,
        reviewerDisplayName: null,
        createdAtIso: nowIso,
        effectiveAtIso: nowIso,
        receipt,
      },
    }
  }

  const effectiveReviewMode: ReviewMode = input.reviewMode ?? 'SECOND_PERSON'
  if (effectiveReviewMode === 'NONE') {
    return { ok: false, errorCode: 'review_gate_required' }
  }

  const gateActionType = meta.reviewGateActionType ?? 'SITE_FREEZE'
  const gateResult = submitReviewGateAction({
    id: `rg-${ids.id}`,
    auditRef: ids.auditRef,
    tenantId: tenantTarget,
    actionType: gateActionType,
    riskLevel: 'HIGH',
    reviewMode: effectiveReviewMode,
    initiatorStaffId: initiator,
    initiatorDisplayName: input.initiatorDisplayName ?? null,
    reason: `[${trimmedPolicy}] ${trimmedNotice}`,
    effectiveAt: effectiveReviewMode === 'DELAYED' ? (input.scheduledEffectiveAt ?? null) : null,
    nowMs,
  })

  if (!gateResult.ok) {
    return { ok: false, errorCode: 'review_gate_required' }
  }

  return {
    ok: true,
    record: {
      id: ids.id,
      receiptRef: ids.receiptRef,
      auditRef: ids.auditRef,
      tenantTarget,
      tenantDisplayName: input.tenantDisplayName?.trim() || null,
      reportId: input.reportId?.trim() || null,
      pageTarget,
      level: meta.level,
      dbKind: meta.dbKind,
      policyCode: trimmedPolicy,
      merchantNotice: trimmedNotice,
      status: 'AWAITING_REVIEW_GATE',
      requiresReviewGate: true,
      reviewGateRecord: gateResult.record,
      initiatorStaffId: initiator,
      initiatorDisplayName: input.initiatorDisplayName?.trim() || null,
      reviewerStaffId: null,
      reviewerDisplayName: null,
      createdAtIso: nowIso,
      effectiveAtIso: null,
      receipt: null,
    },
  }
}

export function finalizeEnforcementViaReviewGate(
  record: EnforcementActionRecord,
  approvedGateRecord: ReviewGateRecord,
  options?: { readonly locale?: string; readonly nowMs?: number },
): EnforcementTransitionResult {
  if (record.status !== 'AWAITING_REVIEW_GATE') {
    return { ok: false, errorCode: 'invalid_state_transition' }
  }

  if (approvedGateRecord.status !== 'EFFECTIVE' && approvedGateRecord.status !== 'POST_REVIEW_REQUIRED') {
    return { ok: false, errorCode: 'review_gate_required' }
  }

  if (approvedGateRecord.reviewerStaffId && approvedGateRecord.reviewerStaffId === record.initiatorStaffId) {
    return { ok: false, errorCode: 'self_review_forbidden' }
  }

  if (approvedGateRecord.status === 'EFFECTIVE' && !approvedGateRecord.reviewerStaffId) {
    return { ok: false, errorCode: 'review_gate_required' }
  }

  const nowMs = options?.nowMs ?? Date.now()
  const effectiveAtIso = approvedGateRecord.effectiveAt ?? new Date(nowMs).toISOString()
  const initiatorDisplay = record.initiatorDisplayName || record.initiatorStaffId
  const reviewerDisplay = approvedGateRecord.reviewerDisplayName || approvedGateRecord.reviewerStaffId

  const receipt = buildEnforcementReceipt({
    receiptRef: record.receiptRef,
    auditRef: approvedGateRecord.auditRef || record.auditRef,
    level: record.level,
    dbKind: record.dbKind,
    policyCode: record.policyCode,
    merchantNotice: record.merchantNotice,
    decidedAtIso: record.createdAtIso,
    effectiveAtIso,
    initiatorDisplay,
    reviewerDisplay,
    locale: options?.locale,
  })

  return {
    ok: true,
    record: {
      ...record,
      status: 'EFFECTIVE',
      reviewGateRecord: approvedGateRecord,
      reviewerStaffId: approvedGateRecord.reviewerStaffId,
      reviewerDisplayName: approvedGateRecord.reviewerDisplayName,
      effectiveAtIso,
      receipt,
    },
  }
}

export function revokeEnforcementViaReviewGate(record: EnforcementActionRecord, revokedGateRecord: ReviewGateRecord): EnforcementTransitionResult {
  if (record.status !== 'AWAITING_REVIEW_GATE' || revokedGateRecord.status !== 'REVOKED') {
    return { ok: false, errorCode: 'invalid_state_transition' }
  }

  return {
    ok: true,
    record: {
      ...record,
      status: 'REVOKED',
      reviewGateRecord: revokedGateRecord,
      effectiveAtIso: null,
      receipt: null,
    },
  }
}

// ============================================================================
// UI-OP-03 · KYB F07 乐观锁版本复核与 HTTP 409 冲突消解纯状态机
// ============================================================================

export const KYB_DECISIONS = ['APPROVED', 'NEEDS_INFO', 'REJECTED'] as const
export type KybDecisionKind = (typeof KYB_DECISIONS)[number]

export type KybCaseStatus = 'IN_REVIEW' | 'NEEDS_INFO' | 'APPROVED' | 'REJECTED'
export type KybRiskLevel = 'LOW' | 'MEDIUM' | 'HIGH'

export const MIN_KYB_DECISION_REASON_LENGTH = 4

export const KYB_COMPARABLE_FIELDS = [
  'status',
  'updatedAtUtc8',
  'lastReviewerDisplay',
  'lastDecisionReason',
  'riskLevel',
  'screeningSummary',
  'uboSummary',
  'registrationNo',
] as const
export type KybComparableField = (typeof KYB_COMPARABLE_FIELDS)[number]

export interface KybCaseVersionSnapshot {
  readonly caseId: string
  readonly tenantName: string
  readonly registrationCountry: string
  readonly registrationNo: string
  readonly version: number
  readonly status: KybCaseStatus
  readonly riskLevel: KybRiskLevel
  readonly screeningSummary: string
  readonly uboSummary: string
  readonly updatedAtIso: string
  readonly lastReviewerDisplay: string | null
  readonly lastDecisionReason: string | null
}

export interface KybReviewerDraft {
  readonly baseVersion: number
  readonly decision: KybDecisionKind
  readonly decisionReason: string
  readonly reviewerStaffId: string
  readonly reviewerDisplay: string
}

export interface KybFieldDiffEntry {
  readonly field: KybComparableField
  readonly staleValue: string
  readonly latestValue: string
  readonly changed: boolean
}

export interface KybVersionConflictDiff {
  readonly caseId: string
  readonly httpStatus: 409
  readonly staleVersion: number
  readonly latestVersion: number
  readonly staleUpdatedAtUtc8: string
  readonly latestUpdatedAtUtc8: string
  readonly staleReviewerDisplay: string | null
  readonly latestReviewerDisplay: string | null
  readonly staleStatus: KybCaseStatus
  readonly latestStatus: KybCaseStatus
  readonly reviewerDraft: KybReviewerDraft
  readonly fields: readonly KybFieldDiffEntry[]
  readonly changedFields: readonly KybFieldDiffEntry[]
}

export interface KybDecisionReceipt {
  readonly auditRef: string
  readonly caseId: string
  readonly previousVersion: number
  readonly committedVersion: number
  readonly decision: KybDecisionKind
  readonly decisionReason: string
  readonly reviewerDisplay: string
  readonly committedAtIso: string
  readonly committedAtUtc8: string
  readonly payoutHoldActive: boolean
}

export type KybReviewErrorCode =
  | 'decision_required'
  | 'reason_too_short'
  | 'screening_unconnected_high_risk'
  | 'version_conflict_409'
  | 'conflict_reload_required'
  | 'staff_id_required'

export interface KybReviewSessionState {
  readonly loadedSnapshot: KybCaseVersionSnapshot
  readonly serverSnapshot: KybCaseVersionSnapshot
  readonly draftDecision: KybDecisionKind
  readonly draftReason: string
  readonly screeningProviderConnected: boolean
  readonly conflict: KybVersionConflictDiff | null
  readonly lastReceipt: KybDecisionReceipt | null
}

export type KybVersionedSubmitResult =
  | {
      readonly ok: true
      readonly session: KybReviewSessionState
      readonly receipt: KybDecisionReceipt
    }
  | {
      readonly ok: false
      readonly status: 400 | 403 | 409
      readonly errorCode: KybReviewErrorCode
      readonly session: KybReviewSessionState
      readonly conflict?: KybVersionConflictDiff
    }

function isKybDecision(val: string | undefined): val is KybDecisionKind {
  return typeof val === 'string' && (KYB_DECISIONS as readonly string[]).includes(val)
}

function readComparableFieldValue(snapshot: KybCaseVersionSnapshot, field: KybComparableField): string {
  switch (field) {
    case 'status':
      return snapshot.status
    case 'updatedAtUtc8':
      return formatKualaLumpurDateTime(snapshot.updatedAtIso)
    case 'lastReviewerDisplay':
      return snapshot.lastReviewerDisplay?.trim() || '—'
    case 'lastDecisionReason':
      return snapshot.lastDecisionReason?.trim() || '—'
    case 'riskLevel':
      return snapshot.riskLevel
    case 'screeningSummary':
      return snapshot.screeningSummary
    case 'uboSummary':
      return snapshot.uboSummary
    case 'registrationNo':
      return `${snapshot.registrationCountry} · ${snapshot.registrationNo}`
  }
}

export function createKybReviewSession(
  initialSnapshot: KybCaseVersionSnapshot,
  options?: {
    readonly serverSnapshot?: KybCaseVersionSnapshot
    readonly draftDecision?: KybDecisionKind
    readonly draftReason?: string
    readonly screeningProviderConnected?: boolean
  },
): KybReviewSessionState {
  const defaultDecision: KybDecisionKind =
    options?.draftDecision ?? (options?.screeningProviderConnected === false && initialSnapshot.riskLevel === 'HIGH' ? 'NEEDS_INFO' : 'NEEDS_INFO')

  return {
    loadedSnapshot: initialSnapshot,
    serverSnapshot: options?.serverSnapshot ?? initialSnapshot,
    draftDecision: defaultDecision,
    draftReason: options?.draftReason ?? '',
    screeningProviderConnected: options?.screeningProviderConnected ?? true,
    conflict: null,
    lastReceipt: null,
  }
}

export function computeKybVersionDiff(
  staleSnapshot: KybCaseVersionSnapshot,
  latestSnapshot: KybCaseVersionSnapshot,
  reviewerDraft: KybReviewerDraft,
): KybVersionConflictDiff {
  const fields: KybFieldDiffEntry[] = KYB_COMPARABLE_FIELDS.map((field) => {
    const staleValue = readComparableFieldValue(staleSnapshot, field)
    const latestValue = readComparableFieldValue(latestSnapshot, field)
    return {
      field,
      staleValue,
      latestValue,
      changed: staleValue !== latestValue,
    }
  })

  return {
    caseId: staleSnapshot.caseId,
    httpStatus: 409,
    staleVersion: staleSnapshot.version,
    latestVersion: latestSnapshot.version,
    staleUpdatedAtUtc8: formatKualaLumpurDateTime(staleSnapshot.updatedAtIso),
    latestUpdatedAtUtc8: formatKualaLumpurDateTime(latestSnapshot.updatedAtIso),
    staleReviewerDisplay: staleSnapshot.lastReviewerDisplay,
    latestReviewerDisplay: latestSnapshot.lastReviewerDisplay,
    staleStatus: staleSnapshot.status,
    latestStatus: latestSnapshot.status,
    reviewerDraft,
    fields,
    changedFields: fields.filter((entry) => entry.changed),
  }
}

export function simulateConcurrentServerKybUpdate(
  session: KybReviewSessionState,
  remoteUpdate: Partial<Omit<KybCaseVersionSnapshot, 'caseId' | 'version'>> & {
    readonly version?: number
    readonly updatedAtIso: string
  },
): KybReviewSessionState {
  const nextVersion = remoteUpdate.version ?? session.serverSnapshot.version + 1
  const updatedServer: KybCaseVersionSnapshot = {
    ...session.serverSnapshot,
    ...remoteUpdate,
    caseId: session.serverSnapshot.caseId,
    version: nextVersion,
  }
  return {
    ...session,
    serverSnapshot: updatedServer,
  }
}

export function submitKybVersionedDecision(
  session: KybReviewSessionState,
  input: {
    readonly decision?: KybDecisionKind
    readonly decisionReason?: string
    readonly reviewerStaffId: string
    readonly reviewerDisplay?: string
    readonly expectedVersion?: number
    readonly latestServerSnapshot?: KybCaseVersionSnapshot
    readonly forceConflict409?: boolean
    readonly nowMs?: number
  },
): KybVersionedSubmitResult {
  // 已处于 409 冲突锁定态时严禁任何形式的盲目覆盖，必须先走 reloadLatestKybVersionForReReview
  if (session.conflict !== null) {
    return {
      ok: false,
      status: 409,
      errorCode: 'conflict_reload_required',
      session,
      conflict: session.conflict,
    }
  }

  const reviewerStaffId = typeof input.reviewerStaffId === 'string' ? input.reviewerStaffId.trim() : ''
  if (reviewerStaffId === '') {
    return {
      ok: false,
      status: 400,
      errorCode: 'staff_id_required',
      session,
    }
  }

  const decision = input.decision ?? session.draftDecision
  if (!isKybDecision(decision)) {
    return {
      ok: false,
      status: 400,
      errorCode: 'decision_required',
      session,
    }
  }

  const rawReason = input.decisionReason ?? session.draftReason
  const trimmedReason = typeof rawReason === 'string' ? rawReason.trim() : ''
  if (trimmedReason.length < MIN_KYB_DECISION_REASON_LENGTH) {
    return {
      ok: false,
      status: 400,
      errorCode: 'reason_too_short',
      session: {
        ...session,
        draftDecision: decision,
        draftReason: rawReason,
      },
    }
  }

  const authoritativeServer = input.latestServerSnapshot ?? session.serverSnapshot
  if (
    !session.screeningProviderConnected &&
    (session.loadedSnapshot.riskLevel === 'HIGH' || authoritativeServer.riskLevel === 'HIGH') &&
    decision === 'APPROVED'
  ) {
    return {
      ok: false,
      status: 403,
      errorCode: 'screening_unconnected_high_risk',
      session: {
        ...session,
        draftDecision: decision,
        draftReason: trimmedReason,
      },
    }
  }

  const expectedVersion = input.expectedVersion ?? session.loadedSnapshot.version
  const reviewerDisplay = input.reviewerDisplay?.trim() || reviewerStaffId

  if (input.forceConflict409 || expectedVersion !== authoritativeServer.version) {
    const draft: KybReviewerDraft = {
      baseVersion: expectedVersion,
      decision,
      decisionReason: trimmedReason,
      reviewerStaffId,
      reviewerDisplay,
    }
    const conflict = computeKybVersionDiff(session.loadedSnapshot, authoritativeServer, draft)
    const conflictedSession: KybReviewSessionState = {
      ...session,
      serverSnapshot: authoritativeServer,
      draftDecision: decision,
      draftReason: trimmedReason,
      conflict,
    }
    return {
      ok: false,
      status: 409,
      errorCode: 'version_conflict_409',
      session: conflictedSession,
      conflict,
    }
  }

  const nowMs = input.nowMs ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()
  const committedVersion = authoritativeServer.version + 1
  kybAuditSeq = (kybAuditSeq + 1) % 100_000
  const klDate = new Date(nowMs + KUALA_LUMPUR_OFFSET_MS)
  const ymd = `${klDate.getUTCFullYear()}${pad2(klDate.getUTCMonth() + 1)}${pad2(klDate.getUTCDate())}`
  const auditRef = `AUD-KYB-${ymd}-${String(kybAuditSeq).padStart(4, '0')}`

  const committedSnapshot: KybCaseVersionSnapshot = {
    ...authoritativeServer,
    version: committedVersion,
    status: decision,
    updatedAtIso: nowIso,
    lastReviewerDisplay: reviewerDisplay,
    lastDecisionReason: trimmedReason,
  }

  const receipt: KybDecisionReceipt = {
    auditRef,
    caseId: committedSnapshot.caseId,
    previousVersion: expectedVersion,
    committedVersion,
    decision,
    decisionReason: trimmedReason,
    reviewerDisplay,
    committedAtIso: nowIso,
    committedAtUtc8: formatKualaLumpurDateTime(nowMs),
    payoutHoldActive: decision !== 'APPROVED',
  }

  const nextSession: KybReviewSessionState = {
    ...session,
    loadedSnapshot: committedSnapshot,
    serverSnapshot: committedSnapshot,
    draftDecision: decision,
    draftReason: '',
    conflict: null,
    lastReceipt: receipt,
  }

  return {
    ok: true,
    session: nextSession,
    receipt,
  }
}

export function reloadLatestKybVersionForReReview(session: KybReviewSessionState, latestServerSnapshot?: KybCaseVersionSnapshot): KybReviewSessionState {
  const latest = latestServerSnapshot ?? session.serverSnapshot
  const safeDecision: KybDecisionKind =
    !session.screeningProviderConnected && latest.riskLevel === 'HIGH' && session.draftDecision === 'APPROVED' ? 'NEEDS_INFO' : session.draftDecision

  return {
    ...session,
    loadedSnapshot: latest,
    serverSnapshot: latest,
    draftDecision: safeDecision,
    conflict: null,
    lastReceipt: null,
  }
}
