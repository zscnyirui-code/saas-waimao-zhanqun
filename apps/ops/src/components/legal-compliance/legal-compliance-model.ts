// 平台运营台法律侵权来函受限证据流与合规数据地图登记册纯领域状态机模型（保持纯净 RSC 边界，不声明 use client，零硬编码色值）。

import type { ReviewGateRecord } from '../review-gate/review-gate-model'

export const KUALA_LUMPUR_OFFSET_MS = 8 * 60 * 60 * 1000
export const COUNTER_NOTICE_RESTORATION_DAYS = 14
export const REGISTRY_DUE_SOON_DAYS = 30
export const SUBPROCESSOR_NOTICE_LEAD_DAYS = 30
export const STATUTORY_SLA_DUE_SOON_HOURS = 12
export const MIN_VAULT_AUDIT_REASON_LENGTH = 4
export const MIN_AUTHORITY_VERIFY_NOTE_LENGTH = 4
export const MIN_COUNTER_NOTICE_STATEMENT_LENGTH = 10

export const COMPLIANCE_REGISTRY_TABS = ['MAP', 'JUR', 'SUB', 'POLICY', 'CONTACT'] as const
export type ComplianceRegistryTab = (typeof COMPLIANCE_REGISTRY_TABS)[number]

export const SUPPORTED_JURISDICTION_CODES = ['EU', 'UK', 'US', 'SG', 'CN'] as const
export type SupportedJurisdictionCode = (typeof SUPPORTED_JURISDICTION_CODES)[number]

export type LegalRequestCategory = 'DMCA_TAKEDOWN' | 'TRADEMARK_TAKEDOWN' | 'COURT_ORDER' | 'LAW_ENFORCEMENT_ORDER'
export type LegalActionDisposition = 'EXECUTE_TAKEDOWN' | 'PLACE_LEGAL_HOLD'
export type AuthorityVerificationStatus = 'NOT_REQUIRED' | 'PENDING_VERIFICATION' | 'VERIFIED_VALID' | 'REJECTED_INVALID'
export type CounterNoticeStatus = 'NONE' | 'COUNTER_NOTICE_FILED' | 'RESTORED_AFTER_WINDOW' | 'COURT_ACTION_FILED'
export type LegalCaseStatus =
  | 'INTAKE_REVIEW'
  | 'AUTHORITY_REJECTED'
  | 'PENDING_DUAL_REVIEW'
  | 'TAKEDOWN_EXECUTED'
  | 'LEGAL_HOLD_ACTIVE'
  | 'COUNTER_NOTICE_PENDING'
export type StatutorySlaUrgency = 'NORMAL' | 'DUE_SOON' | 'OVERDUE'

export type VaultUnsealErrorCode = 'vault_role_forbidden' | 'vault_reason_too_short'
export type AuthorityVerifyErrorCode = 'verification_note_too_short'
export type LegalGateBlockerCode = 'authority_verification_pending' | 'authority_verification_rejected' | 'case_already_finalized'
export type CounterNoticeErrorCode =
  | 'counter_notice_not_allowed_for_official_order'
  | 'counter_notice_parent_mismatch'
  | 'jurisdiction_consent_required'
  | 'statement_too_short'
  | 'raw_uuid_forbidden'

export interface VaultAccessState {
  readonly unsealed: true
  readonly vaultAccessRef: string
  readonly accessedAtUtc8: string
  readonly accessorBadge: string
  readonly reason: string
}

export interface RedactedEvidenceView {
  readonly badge: 'RESTRICTED'
  readonly isUnsealed: boolean
  readonly complainantEntityDisplay: string
  readonly complainantContactDisplay: string
  readonly complainantPhoneDisplay: string
  readonly evidenceHashDisplay: string
  readonly vaultAccessRef: string | null
  readonly accessedAtUtc8: string | null
}

export interface CounterNoticeRecord {
  readonly counterNoticeRef: string
  readonly parentNoticeRef: string
  readonly respondentStatement: string
  readonly jurisdictionConsent: true
  readonly filedAtIso: string
  readonly filedAtUtc8: string
  readonly restorationWindowEndsIso: string
  readonly restorationWindowEndsUtc8: string
  readonly status: CounterNoticeStatus
}

export interface LegalExecutionReceipt {
  readonly receiptRef: string
  readonly auditRef: string
  readonly disposition: LegalActionDisposition
  readonly effectiveAtIso: string
  readonly effectiveAtUtc8: string
  readonly reviewerBadge: string
  readonly confidentialToMerchant: boolean
  readonly offlineExternalReplyOnly: true
}

export interface LegalRequestRecord {
  readonly caseId: string
  readonly caseRef: string
  readonly category: LegalRequestCategory
  readonly tenantSlug: string
  readonly tenantNameZh: string
  readonly tenantNameEn: string
  readonly targetUrlPath: string
  readonly summaryZh: string
  readonly summaryEn: string
  readonly claimantOrgZh: string
  readonly claimantOrgEn: string
  readonly rawComplainantEmail: string
  readonly rawComplainantPhone: string
  readonly sealedEvidenceSha256: string
  readonly submittedAt: string
  readonly statutoryWindowHours: number
  readonly authorityVerification: AuthorityVerificationStatus
  readonly authorityVerificationNote: string | null
  readonly confidentialToMerchant: boolean
  readonly status: LegalCaseStatus
  readonly pendingDisposition: LegalActionDisposition | null
  readonly reviewRecords: readonly ReviewGateRecord[]
  readonly executionReceipt: LegalExecutionReceipt | null
  readonly counterNotice: CounterNoticeRecord | null
}

export type RegistryReviewHealth = 'CURRENT' | 'DUE_SOON' | 'OVERDUE'

export interface DataMapCategoryEntry {
  readonly code: string
  readonly categoryZh: string
  readonly categoryEn: string
  readonly purposeZh: string
  readonly purposeEn: string
  readonly legalBasisZh: string
  readonly legalBasisEn: string
  readonly residencyRegionZh: string
  readonly residencyRegionEn: string
  readonly recipientsZh: string
  readonly recipientsEn: string
  readonly retentionPeriodZh: string
  readonly retentionPeriodEn: string
  readonly lastReviewedAt: string
  readonly reviewDueAt: string
}

export interface JurisdictionRegistryEntry {
  readonly jurisdictionCode: SupportedJurisdictionCode
  readonly nameZh: string
  readonly nameEn: string
  readonly frameworkZh: string
  readonly frameworkEn: string
  readonly transferMechanismZh: string
  readonly transferMechanismEn: string
  readonly residencyPolicyZh: string
  readonly residencyPolicyEn: string
  readonly breachNoticeHours: number
  readonly reviewDueAt: string
}

export type SubprocessorDpaStatus = 'ACTIVE' | 'RENEWAL_REQUIRED' | 'PENDING_30D_NOTICE'

export interface SubprocessorRegistryEntry {
  readonly code: string
  readonly vendorName: string
  readonly serviceScopeZh: string
  readonly serviceScopeEn: string
  readonly processingRegionZh: string
  readonly processingRegionEn: string
  readonly dpaStatus: SubprocessorDpaStatus
  readonly dpaRenewalAt: string
  readonly plannedChangeEffectiveAt: string | null
  readonly reviewDueAt: string
}

export type PolicyDocumentKind = 'TOS' | 'PRIVACY_POLICY' | 'DPA' | 'ACCEPTABLE_USE'

export interface PolicyVersionEntry {
  readonly code: string
  readonly documentKind: PolicyDocumentKind
  readonly titleZh: string
  readonly titleEn: string
  readonly activeVersion: string
  readonly effectiveAt: string
  readonly requiresMerchantReconsent: boolean
  readonly reviewDueAt: string
}

export type LegalContactRoleKind = 'DPO' | 'LEGAL_NOTICES' | 'LAW_ENFORCEMENT' | 'SECURITY_INCIDENT'

export interface LegalContactChannelEntry {
  readonly code: string
  readonly roleKind: LegalContactRoleKind
  readonly channelTitleZh: string
  readonly channelTitleEn: string
  readonly publicEndpoint: string
  readonly keyFingerprint: string
  readonly responseSlaHours: number
  readonly lastVerifiedAt: string
  readonly reviewDueAt: string
}

export interface ComplianceRegistryDataset {
  readonly MAP: readonly DataMapCategoryEntry[]
  readonly JUR: readonly JurisdictionRegistryEntry[]
  readonly SUB: readonly SubprocessorRegistryEntry[]
  readonly POLICY: readonly PolicyVersionEntry[]
  readonly CONTACT: readonly LegalContactChannelEntry[]
}

export interface ComplianceRegistryTabMap {
  readonly MAP: DataMapCategoryEntry
  readonly JUR: JurisdictionRegistryEntry
  readonly SUB: SubprocessorRegistryEntry
  readonly POLICY: PolicyVersionEntry
  readonly CONTACT: LegalContactChannelEntry
}

export interface ComplianceAuditSnapshotResult {
  readonly snapshotRef: string
  readonly format: 'JSON' | 'CSV'
  readonly generatedAtUtc8: string
  readonly totalEntries: number
  readonly overdueCount: number
  readonly dueSoonCount: number
  readonly tabCounts: Readonly<Record<ComplianceRegistryTab, { readonly total: number; readonly overdue: number }>>
  readonly jurisdictions: readonly SupportedJurisdictionCode[]
  readonly activePolicyVersions: Readonly<Record<PolicyDocumentKind, string>>
  readonly payload: string
}

const RAW_UUID_GLOBAL_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const RAW_UUID_TEST_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const CJK_RE = /[\u4e00-\u9fff]/

const RESTRICTED_VAULT_PRIVILEGED_ROLES = new Set<string>(['OPS_RISK', 'OPS_SUPER_ADMIN', 'PLATFORM_ADMIN', 'OPERATIONS'])

let legalSeq = 0

function pad2(num: number): string {
  return String(num).padStart(2, '0')
}

function nextRef(prefix: string, nowMs: number): string {
  legalSeq = (legalSeq + 1) % 10_000
  const kl = new Date(nowMs + KUALA_LUMPUR_OFFSET_MS)
  const ymd = `${kl.getUTCFullYear()}${pad2(kl.getUTCMonth() + 1)}${pad2(kl.getUTCDate())}`
  const seq = String(legalSeq === 0 ? 1 : legalSeq).padStart(4, '0')
  return `${prefix}-${ymd}-${seq}`
}

export function formatLegalUtc8DateTime(isoOrMs: string | number): string {
  const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs)
  if (!Number.isFinite(ms)) return '—'
  const shifted = new Date(ms + KUALA_LUMPUR_OFFSET_MS)
  const datePart = `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`
  const timePart = `${pad2(shifted.getUTCHours())}:${pad2(shifted.getUTCMinutes())}:${pad2(shifted.getUTCSeconds())}`
  return `${datePart} ${timePart} UTC+8`
}

export function hasRawUuidLeakage(text: string): boolean {
  if (typeof text !== 'string' || text === '') return false
  return RAW_UUID_TEST_RE.test(text)
}

export function scrubRawUuids(text: string, replacement = '[REDACTED-ID]'): string {
  if (typeof text !== 'string' || text === '') return ''
  return text.replace(RAW_UUID_GLOBAL_RE, replacement)
}

export function formatSafeStaffLabel(staffId: string, displayName: string | null | undefined, locale: string): string {
  const isEn = locale === 'en'
  const cleanedName = displayName ? scrubRawUuids(displayName).trim() : ''
  if (cleanedName !== '' && cleanedName !== '[REDACTED-ID]' && !(isEn && CJK_RE.test(cleanedName))) {
    return cleanedName
  }
  const compact = staffId.replace(/[^A-Za-z0-9]/g, '')
  const tail = (compact.slice(-4) || '0000').toUpperCase()
  return isEn ? `Legal Ops · S-${tail}` : `法务专员 · S-${tail}`
}

export function canRoleUnsealEvidenceVault(role: string): boolean {
  if (typeof role !== 'string') return false
  return RESTRICTED_VAULT_PRIVILEGED_ROLES.has(role.trim().toUpperCase())
}

export function computeStatutorySlaCountdown(input: {
  readonly submittedAt: string
  readonly statutoryWindowHours: number
  readonly deadlineAt?: string | null
  readonly nowMs: number
}): {
  readonly deadlineIso: string
  readonly deadlineUtc8: string
  readonly remainingHours: number
  readonly remainingMinutes: number
  readonly overdue: boolean
  readonly urgency: StatutorySlaUrgency
} {
  const submittedMs = Date.parse(input.submittedAt)
  const explicitDeadlineMs = input.deadlineAt ? Date.parse(input.deadlineAt) : Number.NaN
  const deadlineMs = Number.isFinite(explicitDeadlineMs)
    ? explicitDeadlineMs
    : (Number.isFinite(submittedMs) ? submittedMs : input.nowMs) + input.statutoryWindowHours * 3_600_000
  const deadlineIso = new Date(deadlineMs).toISOString()
  const deadlineUtc8 = formatLegalUtc8DateTime(deadlineMs)
  const deltaMs = deadlineMs - input.nowMs

  if (deltaMs <= 0) {
    return {
      deadlineIso,
      deadlineUtc8,
      remainingHours: 0,
      remainingMinutes: 0,
      overdue: true,
      urgency: 'OVERDUE',
    }
  }

  const totalMinutes = Math.ceil(deltaMs / 60_000)
  const remainingHours = Math.floor(totalMinutes / 60)
  const remainingMinutes = totalMinutes % 60
  const urgency: StatutorySlaUrgency = deltaMs <= STATUTORY_SLA_DUE_SOON_HOURS * 3_600_000 ? 'DUE_SOON' : 'NORMAL'

  return {
    deadlineIso,
    deadlineUtc8,
    remainingHours,
    remainingMinutes,
    overdue: false,
    urgency,
  }
}

function maskEmailAddress(rawEmail: string): string {
  const atIdx = rawEmail.indexOf('@')
  if (atIdx <= 0) return 'r***@restricted-vault.invalid'
  const firstChar = rawEmail[0] ?? 'r'
  const domainParts = rawEmail.slice(atIdx + 1).split('.')
  const tld = domainParts[domainParts.length - 1] ?? 'invalid'
  return `${firstChar}***@•••.${tld}`
}

export function redactRestrictedEvidence(record: LegalRequestRecord, vaultAccess?: VaultAccessState | null, locale = 'zh-CN'): RedactedEvidenceView {
  const orgName = locale === 'en' ? record.claimantOrgEn : record.claimantOrgZh
  if (vaultAccess?.unsealed) {
    return {
      badge: 'RESTRICTED',
      isUnsealed: true,
      complainantEntityDisplay: scrubRawUuids(orgName),
      complainantContactDisplay: scrubRawUuids(record.rawComplainantEmail),
      complainantPhoneDisplay: scrubRawUuids(record.rawComplainantPhone),
      evidenceHashDisplay: scrubRawUuids(record.sealedEvidenceSha256),
      vaultAccessRef: vaultAccess.vaultAccessRef,
      accessedAtUtc8: vaultAccess.accessedAtUtc8,
    }
  }

  const hashTail = record.sealedEvidenceSha256.slice(-6)
  return {
    badge: 'RESTRICTED',
    isUnsealed: false,
    complainantEntityDisplay: scrubRawUuids(orgName),
    complainantContactDisplay: maskEmailAddress(record.rawComplainantEmail),
    complainantPhoneDisplay: '+••-••••-•••',
    evidenceHashDisplay: `sha256:••••-RESTRICTED-VAULT-${hashTail}`,
    vaultAccessRef: null,
    accessedAtUtc8: null,
  }
}

export function unsealRestrictedEvidence(input: {
  readonly record: LegalRequestRecord
  readonly actorStaffId: string
  readonly actorRole: string
  readonly reason: string
  readonly locale?: string
  readonly nowMs: number
}): { readonly ok: true; readonly vaultState: VaultAccessState } | { readonly ok: false; readonly errorCode: VaultUnsealErrorCode } {
  if (!canRoleUnsealEvidenceVault(input.actorRole)) {
    return { ok: false, errorCode: 'vault_role_forbidden' }
  }
  const trimmedReason = typeof input.reason === 'string' ? scrubRawUuids(input.reason.trim()) : ''
  if (trimmedReason.length < MIN_VAULT_AUDIT_REASON_LENGTH) {
    return { ok: false, errorCode: 'vault_reason_too_short' }
  }

  return {
    ok: true,
    vaultState: {
      unsealed: true,
      vaultAccessRef: nextRef('VLT', input.nowMs),
      accessedAtUtc8: formatLegalUtc8DateTime(input.nowMs),
      accessorBadge: formatSafeStaffLabel(input.actorStaffId, null, input.locale ?? 'zh-CN'),
      reason: trimmedReason,
    },
  }
}

export function isOfficialAuthorityOrder(category: LegalRequestCategory): boolean {
  return category === 'COURT_ORDER' || category === 'LAW_ENFORCEMENT_ORDER'
}

export function verifyOfficialAuthoritySource(
  record: LegalRequestRecord,
  input: {
    readonly decision: 'VERIFIED_VALID' | 'REJECTED_INVALID'
    readonly verificationNote: string
    readonly nowMs: number
  },
): { readonly ok: true; readonly record: LegalRequestRecord } | { readonly ok: false; readonly errorCode: AuthorityVerifyErrorCode } {
  const note = typeof input.verificationNote === 'string' ? scrubRawUuids(input.verificationNote.trim()) : ''
  if (note.length < MIN_AUTHORITY_VERIFY_NOTE_LENGTH) {
    return { ok: false, errorCode: 'verification_note_too_short' }
  }

  return {
    ok: true,
    record: {
      ...record,
      authorityVerification: input.decision,
      authorityVerificationNote: `${note} (${formatLegalUtc8DateTime(input.nowMs)})`,
      status: input.decision === 'REJECTED_INVALID' ? 'AUTHORITY_REJECTED' : record.status,
    },
  }
}

export function evaluateLegalGateEligibility(
  record: LegalRequestRecord,
): { readonly eligible: true } | { readonly eligible: false; readonly blockerCode: LegalGateBlockerCode } {
  if (record.status === 'AUTHORITY_REJECTED' || record.authorityVerification === 'REJECTED_INVALID') {
    return { eligible: false, blockerCode: 'authority_verification_rejected' }
  }
  if (isOfficialAuthorityOrder(record.category) && record.authorityVerification !== 'VERIFIED_VALID') {
    return { eligible: false, blockerCode: 'authority_verification_pending' }
  }
  if (record.status === 'TAKEDOWN_EXECUTED' || record.status === 'LEGAL_HOLD_ACTIVE') {
    return { eligible: false, blockerCode: 'case_already_finalized' }
  }
  return { eligible: true }
}

export function attachLegalReviewGateSubmission(
  record: LegalRequestRecord,
  disposition: LegalActionDisposition,
  gateRecord: ReviewGateRecord,
): LegalRequestRecord {
  const existingIdx = record.reviewRecords.findIndex((r) => r.id === gateRecord.id)
  const nextReviews = existingIdx >= 0 ? record.reviewRecords.map((r) => (r.id === gateRecord.id ? gateRecord : r)) : [gateRecord, ...record.reviewRecords]

  return {
    ...record,
    status: 'PENDING_DUAL_REVIEW',
    pendingDisposition: disposition,
    reviewRecords: nextReviews,
  }
}

export function finalizeLegalActionFromReviewGate(
  record: LegalRequestRecord,
  approvedGateRecord: ReviewGateRecord,
  nowMs: number = Date.now(),
  locale = 'zh-CN',
): { readonly ok: true; readonly record: LegalRequestRecord } | { readonly ok: false; readonly errorCode: 'review_not_effective' | 'self_review_forbidden' } {
  if (approvedGateRecord.status !== 'EFFECTIVE' || !approvedGateRecord.reviewerStaffId) {
    return { ok: false, errorCode: 'review_not_effective' }
  }
  if (approvedGateRecord.reviewerStaffId === approvedGateRecord.initiatorStaffId) {
    return { ok: false, errorCode: 'self_review_forbidden' }
  }

  const disposition: LegalActionDisposition =
    record.pendingDisposition ?? (approvedGateRecord.actionType === 'SITE_TAKEDOWN' ? 'EXECUTE_TAKEDOWN' : 'PLACE_LEGAL_HOLD')
  const effectiveIso = approvedGateRecord.effectiveAt ?? new Date(nowMs).toISOString()
  const effectiveMs = Date.parse(effectiveIso)
  const receiptNowMs = Number.isFinite(effectiveMs) ? effectiveMs : nowMs

  const nextReviews = record.reviewRecords.some((r) => r.id === approvedGateRecord.id)
    ? record.reviewRecords.map((r) => (r.id === approvedGateRecord.id ? approvedGateRecord : r))
    : [approvedGateRecord, ...record.reviewRecords]

  const receipt: LegalExecutionReceipt = {
    receiptRef: nextRef('LGL', receiptNowMs),
    auditRef: approvedGateRecord.auditRef,
    disposition,
    effectiveAtIso: effectiveIso,
    effectiveAtUtc8: formatLegalUtc8DateTime(effectiveIso),
    reviewerBadge: formatSafeStaffLabel(approvedGateRecord.reviewerStaffId, approvedGateRecord.reviewerDisplayName, locale),
    confidentialToMerchant: record.confidentialToMerchant,
    offlineExternalReplyOnly: true,
  }

  return {
    ok: true,
    record: {
      ...record,
      status: disposition === 'EXECUTE_TAKEDOWN' ? 'TAKEDOWN_EXECUTED' : 'LEGAL_HOLD_ACTIVE',
      pendingDisposition: disposition,
      reviewRecords: nextReviews,
      executionReceipt: receipt,
    },
  }
}

export function registerCounterNotice(
  record: LegalRequestRecord,
  input: {
    readonly parentNoticeRef: string
    readonly respondentStatement: string
    readonly jurisdictionConsent: boolean
    readonly nowMs: number
  },
): { readonly ok: true; readonly record: LegalRequestRecord } | { readonly ok: false; readonly errorCode: CounterNoticeErrorCode } {
  if (isOfficialAuthorityOrder(record.category)) {
    return { ok: false, errorCode: 'counter_notice_not_allowed_for_official_order' }
  }
  const parentRef = typeof input.parentNoticeRef === 'string' ? input.parentNoticeRef.trim() : ''
  if (parentRef !== record.caseRef) {
    return { ok: false, errorCode: 'counter_notice_parent_mismatch' }
  }
  const statement = typeof input.respondentStatement === 'string' ? input.respondentStatement.trim() : ''
  if (hasRawUuidLeakage(statement)) {
    return { ok: false, errorCode: 'raw_uuid_forbidden' }
  }
  if (statement.length < MIN_COUNTER_NOTICE_STATEMENT_LENGTH) {
    return { ok: false, errorCode: 'statement_too_short' }
  }
  if (!input.jurisdictionConsent) {
    return { ok: false, errorCode: 'jurisdiction_consent_required' }
  }

  const filedAtIso = new Date(input.nowMs).toISOString()
  const restorationMs = input.nowMs + COUNTER_NOTICE_RESTORATION_DAYS * 86_400_000
  const restorationIso = new Date(restorationMs).toISOString()

  return {
    ok: true,
    record: {
      ...record,
      status: 'COUNTER_NOTICE_PENDING',
      counterNotice: {
        counterNoticeRef: nextRef('CNT', input.nowMs),
        parentNoticeRef: record.caseRef,
        respondentStatement: statement,
        jurisdictionConsent: true,
        filedAtIso,
        filedAtUtc8: formatLegalUtc8DateTime(input.nowMs),
        restorationWindowEndsIso: restorationIso,
        restorationWindowEndsUtc8: formatLegalUtc8DateTime(restorationMs),
        status: 'COUNTER_NOTICE_FILED',
      },
    },
  }
}

export function createDefaultLegalRequests(): readonly LegalRequestRecord[] {
  return [
    {
      caseId: 'lgl-case-20261215-01',
      caseRef: 'NTC-20261215-0101',
      category: 'DMCA_TAKEDOWN',
      tenantSlug: 'nordic-luminaire-export',
      tenantNameZh: '北欧商业照明出口有限公司',
      tenantNameEn: 'Nordic Commercial Luminaire Export Ltd.',
      targetUrlPath: '/products/architectural-linear-pendant-x9',
      summaryZh: '权利人指控独立站商品主图与光学配光曲线手册未经授权复制其受版权保护目录',
      summaryEn: 'Copyright claimant alleges unauthorized reproduction of product photography and photometric catalog diagrams',
      claimantOrgZh: '苏黎世光学设计版权代理事务所',
      claimantOrgEn: 'Zurich Architectural Lighting IP Counsel LLP',
      rawComplainantEmail: 'enforcement.counsel@zurich-lighting-ip.example',
      rawComplainantPhone: '+41-44-580-2910',
      sealedEvidenceSha256: 'sha256:9f84c2e1b7a04d5381e6c3f2a90d4b71e82563c04f19a7d2b58e3104c6a97f21',
      submittedAt: '2026-12-13T16:00:00.000Z', // 48h 窗口，距 2026-12-15T08:00Z 剩余 8 小时（DUE_SOON）
      statutoryWindowHours: 48,
      authorityVerification: 'NOT_REQUIRED',
      authorityVerificationNote: null,
      confidentialToMerchant: false,
      status: 'INTAKE_REVIEW',
      pendingDisposition: null,
      reviewRecords: [],
      executionReceipt: null,
      counterNotice: null,
    },
    {
      caseId: 'lgl-case-20261214-02',
      caseRef: 'NTC-20261214-0102',
      category: 'TRADEMARK_TAKEDOWN',
      tenantSlug: 'apex-kitchen-appliances',
      tenantNameZh: '巅峰商用厨电制造有限公司',
      tenantNameEn: 'Apex Commercial Kitchen Appliances Co.',
      targetUrlPath: '/collections/espresso-pro-series',
      summaryZh: '欧盟注册商标持有人投诉型号页标题不当使用其受保护图形与文字商标标识',
      summaryEn: 'Registered EU trademark holder alleges unauthorized brand mark usage in espresso machine collection headings',
      claimantOrgZh: '米兰工业家电商标保护联盟',
      claimantOrgEn: ' Milan Industrial Appliance Brand Protection Group',
      rawComplainantEmail: 'trademark.watch@milan-brandguard.example',
      rawComplainantPhone: '+39-02-9475-1180',
      sealedEvidenceSha256: 'sha256:4a17d9c83e205f6b71c9e4082d3a6f518b2904e7c6d13a85f9027e4b1c38d640',
      submittedAt: '2026-12-12T04:00:00.000Z', // 已超 48h（OVERDUE）
      statutoryWindowHours: 48,
      authorityVerification: 'NOT_REQUIRED',
      authorityVerificationNote: null,
      confidentialToMerchant: false,
      status: 'INTAKE_REVIEW',
      pendingDisposition: null,
      reviewRecords: [],
      executionReceipt: null,
      counterNotice: null,
    },
    {
      caseId: 'lgl-case-20261215-03',
      caseRef: 'ORD-20261215-0201',
      category: 'COURT_ORDER',
      tenantSlug: 'pacific-precision-valves',
      tenantNameZh: '太平洋精密阀门进出口有限公司',
      tenantNameEn: 'Pacific Precision Valves Trading Pte. Ltd.',
      targetUrlPath: '/tenant-vault/inquiry-and-ledger-records',
      summaryZh: '跨境商事法院签发证据保全裁定书，要求在核验管辖权后冻结目标租户日志与询盘快照并禁止对商户披露',
      summaryEn: 'Commercial High Court preservation order requiring confidential legal hold on tenant inquiry logs after source verification',
      claimantOrgZh: '新加坡高等法院商事执行书记官处',
      claimantOrgEn: 'Commercial High Court Judicial Registry Office',
      rawComplainantEmail: 'judicial.orders@highcourt-registry.example',
      rawComplainantPhone: '+65-6332-4901',
      sealedEvidenceSha256: 'sha256:7c53e0a92d184b6f30e5a7c19d824f63b0175c9e24a8d3f671b90e52c4a81d93',
      submittedAt: '2026-12-15T02:00:00.000Z', // 24h 窗口，剩余 18h
      statutoryWindowHours: 24,
      authorityVerification: 'PENDING_VERIFICATION',
      authorityVerificationNote: null,
      confidentialToMerchant: true,
      status: 'INTAKE_REVIEW',
      pendingDisposition: null,
      reviewRecords: [],
      executionReceipt: null,
      counterNotice: null,
    },
  ]
}

export function evaluateRegistryReviewHealth(
  reviewDueAtIso: string,
  nowMs: number,
): {
  readonly health: RegistryReviewHealth
  readonly overdue: boolean
  readonly daysDelta: number
  readonly reviewDueUtc8: string
} {
  const dueMs = Date.parse(reviewDueAtIso)
  const safeDueMs = Number.isFinite(dueMs) ? dueMs : nowMs
  const diffMs = safeDueMs - nowMs
  const daysDelta = Math.ceil(diffMs / 86_400_000)
  const reviewDueUtc8 = formatLegalUtc8DateTime(safeDueMs)

  if (diffMs < 0) {
    return { health: 'OVERDUE', overdue: true, daysDelta, reviewDueUtc8 }
  }
  if (diffMs <= REGISTRY_DUE_SOON_DAYS * 86_400_000) {
    return { health: 'DUE_SOON', overdue: false, daysDelta, reviewDueUtc8 }
  }
  return { health: 'CURRENT', overdue: false, daysDelta, reviewDueUtc8 }
}

export function evaluateSubprocessorNoticeWindow(
  plannedEffectiveAtIso: string | null,
  nowMs: number,
): {
  readonly canDispatchNotice: boolean
  readonly holdCode: 'SUBHOLD_UNDER_30_DAYS' | null
  readonly remainingLeadDays: number | null
} {
  if (!plannedEffectiveAtIso) {
    return { canDispatchNotice: true, holdCode: null, remainingLeadDays: null }
  }
  const targetMs = Date.parse(plannedEffectiveAtIso)
  if (!Number.isFinite(targetMs)) {
    return { canDispatchNotice: false, holdCode: 'SUBHOLD_UNDER_30_DAYS', remainingLeadDays: 0 }
  }
  const remainingLeadDays = Math.floor((targetMs - nowMs) / 86_400_000)
  if (remainingLeadDays < SUBPROCESSOR_NOTICE_LEAD_DAYS) {
    return {
      canDispatchNotice: false,
      holdCode: 'SUBHOLD_UNDER_30_DAYS',
      remainingLeadDays,
    }
  }
  return {
    canDispatchNotice: true,
    holdCode: null,
    remainingLeadDays,
  }
}

export function createDefaultComplianceRegistry(): ComplianceRegistryDataset {
  return {
    MAP: [
      {
        code: 'MAP-BUYER-INQ',
        categoryZh: '海外买家询盘与名片联络数据',
        categoryEn: 'Buyer Inquiry & Business Card Contact Data',
        purposeZh: 'B2B 报价撮合、售前跟进通知与防垃圾询盘风控',
        purposeEn: 'B2B quotation routing, sales follow-up delivery, and anti-spam abuse protection',
        legalBasisZh: '履行合同前应数据主体要求采取措施（GDPR Art. 6(1)(b)）',
        legalBasisEn: 'Pre-contractual measures at buyer request & legitimate B2B trade interest',
        residencyRegionZh: '新加坡主集群（ap-southeast-1）与法兰克福欧盟边缘缓存',
        residencyRegionEn: 'Singapore Primary Cluster (ap-southeast-1) & Frankfurt EU Edge Relay',
        recipientsZh: '被询盘商户授权销售席位、事务邮件网关子处理方',
        recipientsEn: 'Authorized merchant sales seats & transactional mail relay subprocessor',
        retentionPeriodZh: '活跃商机保留 24 个月，退租后 30 天滚动销毁',
        retentionPeriodEn: '24 months active retention; 30-day rolling purge after offboarding',
        lastReviewedAt: '2026-05-10T04:00:00.000Z',
        reviewDueAt: '2026-11-10T04:00:00.000Z', // OVERDUE
      },
      {
        code: 'MAP-MERCHANT-KYB',
        categoryZh: '商户企业工商登记与受益所有人核验档案',
        categoryEn: 'Merchant Corporate Registration & UBO Verification Dossier',
        purposeZh: '外贸主体真实性核验、制裁名单筛查与防欺诈准入',
        purposeEn: 'Exporter entity verification, sanctions screening, and anti-fraud onboarding',
        legalBasisZh: '法定义务与反洗钱合规（GDPR Art. 6(1)(c) / 新加坡 PDPA）',
        legalBasisEn: 'Statutory KYB/AML compliance obligation & platform trust safeguard',
        residencyRegionZh: '新加坡受限加密对象存储保险库（信封加密）',
        residencyRegionEn: 'Singapore Restricted Object Vault (AES-256 envelope encryption)',
        recipientsZh: '平台企业验证专员（限时只读授权）、合规制裁筛查网关',
        recipientsEn: 'Platform KYB reviewers (time-boxed JIT access) & sanctions screening provider',
        retentionPeriodZh: '合同存续期加终止后 5 年法定审计留存',
        retentionPeriodEn: 'Contract term plus 5 years statutory audit retention',
        lastReviewedAt: '2026-10-15T04:00:00.000Z',
        reviewDueAt: '2027-04-15T04:00:00.000Z', // CURRENT
      },
      {
        code: 'MAP-BILLING-LEDGER',
        categoryZh: '平台钱包流水、发票抬头与拒付争议凭证',
        categoryEn: 'Wallet Ledger Entries, Tax Invoicing & Chargeback Evidence',
        purposeZh: '用量计费结算、税务合规开票与卡组织争议举证',
        purposeEn: 'Metered usage settlement, tax invoicing, and payment network dispute defense',
        legalBasisZh: '履行服务合同与财税法定义务',
        legalBasisEn: 'Contractual performance & statutory financial tax record-keeping',
        residencyRegionZh: '新加坡主账本库与异地灾备只读副本',
        residencyRegionEn: 'Singapore Primary Ledger DB & Geo-Redundant Read Replica',
        recipientsZh: '平台财务运营、持牌支付清算机构',
        recipientsEn: 'Platform Finance Ops & licensed payment settlement processor',
        retentionPeriodZh: '7 年法定财税账簿保留期',
        retentionPeriodEn: '7 years statutory financial accounting retention',
        lastReviewedAt: '2026-06-28T04:00:00.000Z',
        reviewDueAt: '2026-12-28T04:00:00.000Z', // DUE_SOON
      },
    ],
    JUR: [
      {
        jurisdictionCode: 'EU',
        nameZh: '欧盟与欧洲经济区（EU / EEA）',
        nameEn: 'European Union & EEA (EU)',
        frameworkZh: '欧盟《通用数据保护条例》（GDPR）与《数字服务法》（DSA）',
        frameworkEn: 'EU GDPR & Digital Services Act (DSA)',
        transferMechanismZh: '欧盟标准合同条款（2021 SCCs Module 2/3）+ 传输影响评估',
        transferMechanismEn: 'EU Standard Contractual Clauses (2021 SCCs) + TIA',
        residencyPolicyZh: '静态站点边缘分发驻留法兰克福，核心库跨境加密同步',
        residencyPolicyEn: 'Frankfurt edge PoP caching with encrypted cross-border SCC sync',
        breachNoticeHours: 72,
        reviewDueAt: '2027-03-01T00:00:00.000Z',
      },
      {
        jurisdictionCode: 'UK',
        nameZh: '英国（UK）',
        nameEn: 'United Kingdom (UK)',
        frameworkZh: '英国 GDPR 与《2018 数据保护法》（UK DPA 2018）',
        frameworkEn: 'UK GDPR & Data Protection Act 2018',
        transferMechanismZh: '英国国际数据传输附录（ICO IDTA Addendum）',
        transferMechanismEn: 'UK ICO International Data Transfer Addendum (IDTA)',
        residencyPolicyZh: '伦敦边缘节点接入，遵循英国充分性与附录保护',
        residencyPolicyEn: 'London edge PoP ingress governed by UK IDTA safeguards',
        breachNoticeHours: 72,
        reviewDueAt: '2027-03-01T00:00:00.000Z',
      },
      {
        jurisdictionCode: 'US',
        nameZh: '美国（US · 联邦及加州）',
        nameEn: 'United States (US · Federal & California)',
        frameworkZh: 'CCPA / CPRA 服务提供商条款与 DMCA 17 U.S.C. § 512 安全港',
        frameworkEn: 'CCPA / CPRA Service Provider Addendum & DMCA Safe Harbor',
        transferMechanismZh: '服务商数据处理附录（禁止出售或跨站共享买家个人数据）',
        transferMechanismEn: 'CCPA Service Provider DPA (strict no-sale / no-cross-context sharing)',
        residencyPolicyZh: '北美边缘加速节点，无广告画像共享',
        residencyPolicyEn: 'North America edge PoPs with zero ad-network profiling',
        breachNoticeHours: 72,
        reviewDueAt: '2027-02-15T00:00:00.000Z',
      },
      {
        jurisdictionCode: 'SG',
        nameZh: '新加坡（SG · 亚太主运营中心）',
        nameEn: 'Singapore (SG · APAC Primary Hub)',
        frameworkZh: '新加坡《个人数据保护法》（PDPA）及跨境可比保护标准',
        frameworkEn: 'Singapore Personal Data Protection Act (PDPA)',
        transferMechanismZh: '主控制中心本地驻留 + PDPA 第 26 条跨境传输约束',
        transferMechanismEn: 'Primary hub residency + PDPA Section 26 comparable protection',
        residencyPolicyZh: '主数据库与加密证据保险库落盘新加坡可用区',
        residencyPolicyEn: 'Primary database & encrypted evidence vault hosted in Singapore AZs',
        breachNoticeHours: 72,
        reviewDueAt: '2027-05-01T00:00:00.000Z',
      },
      {
        jurisdictionCode: 'CN',
        nameZh: '中国境内出口商户合规（CN）',
        nameEn: 'Mainland China Exporter Compliance (CN)',
        frameworkZh: '《个人信息保护法》（PIPL）与《数据安全法》B2B 出海指引',
        frameworkEn: 'China PIPL & Data Security Law Cross-Border B2B Guidelines',
        transferMechanismZh: '个人信息出境标准合同备案与最小必要商户席位采集',
        transferMechanismEn: 'Standard Contract for Cross-Border Transfer & minimal seat minimization',
        residencyPolicyZh: '仅采集企业商务联络信息，海外买家流量直达境外边缘节点',
        residencyPolicyEn: 'Corporate exporter contact minimization; buyer traffic served offshore',
        breachNoticeHours: 72,
        reviewDueAt: '2026-12-01T00:00:00.000Z', // OVERDUE
      },
    ],
    SUB: [
      {
        code: 'SUB-EDGE-CDN',
        vendorName: 'Cloudflare Enterprise Edge Network',
        serviceScopeZh: '全球独立站静态站点边缘渲染、WAF 防护与 TLS 证书托管',
        serviceScopeEn: 'Global storefront edge rendering, WAF protection, and TLS certificate hosting',
        processingRegionZh: '全球任播边缘节点（欧盟/英国/北美/亚太）',
        processingRegionEn: 'Global Anycast Edge PoPs (EU / UK / US / APAC)',
        dpaStatus: 'ACTIVE',
        dpaRenewalAt: '2027-06-30T00:00:00.000Z',
        plannedChangeEffectiveAt: null,
        reviewDueAt: '2027-06-01T00:00:00.000Z',
      },
      {
        code: 'SUB-MAIL-RELAY',
        vendorName: 'Postmark Transactional Mail Relay',
        serviceScopeZh: '买家询盘即时通知、一次性签名操作短链与合规通告投递',
        serviceScopeEn: 'Buyer inquiry alerts, signed quick-action links, and compliance notice delivery',
        processingRegionZh: '美国与欧盟双区邮件投递队列',
        processingRegionEn: 'US & EU regional transactional mail queues',
        dpaStatus: 'RENEWAL_REQUIRED',
        dpaRenewalAt: '2026-12-05T00:00:00.000Z',
        plannedChangeEffectiveAt: null,
        reviewDueAt: '2026-12-05T00:00:00.000Z', // OVERDUE
      },
      {
        code: 'SUB-OBJ-VAULT',
        vendorName: 'Regional S3 Object Storage & Media Vault',
        serviceScopeZh: '商品图册、证书 PDF、受限法务证据包与 DSAR 导出归档',
        serviceScopeEn: 'Product media catalogs, certificate PDFs, restricted evidence vault, and DSAR bundles',
        processingRegionZh: '新加坡主存储桶（ap-southeast-1）',
        processingRegionEn: 'Singapore Primary Object Bucket (ap-southeast-1)',
        dpaStatus: 'PENDING_30D_NOTICE',
        dpaRenewalAt: '2027-03-15T00:00:00.000Z',
        plannedChangeEffectiveAt: '2026-12-28T00:00:00.000Z', // 距 2026-12-15 仅 12 天 < 30 天 -> SUBHOLD!
        reviewDueAt: '2026-12-28T00:00:00.000Z',
      },
    ],
    POLICY: [
      {
        code: 'POL-MSA-TOS',
        documentKind: 'TOS',
        titleZh: '平台主服务协议与外贸独立站商户条款（ToS）',
        titleEn: 'Master Subscription Agreement & Merchant Terms of Service (ToS)',
        activeVersion: 'v2026.12',
        effectiveAt: '2026-12-01T00:00:00.000Z',
        requiresMerchantReconsent: true,
        reviewDueAt: '2027-06-01T00:00:00.000Z',
      },
      {
        code: 'POL-PRIVACY',
        documentKind: 'PRIVACY_POLICY',
        titleZh: '平台全球隐私声明与买家 Cookie 同意规范',
        titleEn: 'Global Privacy Notice & Storefront Consent Disclosure',
        activeVersion: 'v2026.11',
        effectiveAt: '2026-11-15T00:00:00.000Z',
        requiresMerchantReconsent: false,
        reviewDueAt: '2027-05-15T00:00:00.000Z',
      },
      {
        code: 'POL-DPA-SCC',
        documentKind: 'DPA',
        titleZh: '数据处理附录（DPA · 含 EU SCCs / UK IDTA / SG PDPA 附件）',
        titleEn: 'Data Processing Addendum (DPA · EU SCCs / UK IDTA / SG PDPA)',
        activeVersion: 'v2026.10',
        effectiveAt: '2026-10-01T00:00:00.000Z',
        requiresMerchantReconsent: true,
        reviewDueAt: '2027-04-01T00:00:00.000Z',
      },
      {
        code: 'POL-AUP-IP',
        documentKind: 'ACCEPTABLE_USE',
        titleZh: '可接受使用政策与知识产权侵权处置规则（AUP / DMCA）',
        titleEn: 'Acceptable Use Policy & IP Takedown Procedure (AUP / DMCA)',
        activeVersion: 'v2026.05',
        effectiveAt: '2026-05-01T00:00:00.000Z',
        requiresMerchantReconsent: false,
        reviewDueAt: '2026-12-10T00:00:00.000Z', // OVERDUE
      },
    ],
    CONTACT: [
      {
        code: 'CNT-DPO',
        roleKind: 'DPO',
        channelTitleZh: '数据保护官（DPO）与跨境隐私问询通道',
        channelTitleEn: 'Data Protection Officer (DPO) & Privacy Supervisory Desk',
        publicEndpoint: 'dpo@platform-compliance.example',
        keyFingerprint: 'PGP 8F4A-2C91-E703-B612',
        responseSlaHours: 48,
        lastVerifiedAt: '2026-12-01T03:00:00.000Z',
        reviewDueAt: '2027-06-01T03:00:00.000Z',
      },
      {
        code: 'CNT-LEGAL-IP',
        roleKind: 'LEGAL_NOTICES',
        channelTitleZh: 'DMCA 指定版权代理人与商标侵权通知收件箱',
        channelTitleEn: 'Designated DMCA Copyright Agent & Trademark Notice Intake',
        publicEndpoint: 'ip-takedown@platform-compliance.example',
        keyFingerprint: 'PGP 3D19-7B40-A58E-9104',
        responseSlaHours: 24,
        lastVerifiedAt: '2026-11-25T03:00:00.000Z',
        reviewDueAt: '2027-05-25T03:00:00.000Z',
      },
      {
        code: 'CNT-AUTHORITY',
        roleKind: 'LAW_ENFORCEMENT',
        channelTitleZh: '司法法院裁定与执法机关官方核验专线',
        channelTitleEn: 'Judicial Court Order & Law-Enforcement Official Intake',
        publicEndpoint: 'authority-legal@platform-compliance.example',
        keyFingerprint: 'PGP 6E92-4F18-C307-D855',
        responseSlaHours: 12,
        lastVerifiedAt: '2026-06-01T03:00:00.000Z',
        reviewDueAt: '2026-12-08T03:00:00.000Z', // OVERDUE
      },
      {
        code: 'CNT-SECURITY',
        roleKind: 'SECURITY_INCIDENT',
        channelTitleZh: '安全事件通报与漏洞披露应急响应（CERT / PSIRT）',
        channelTitleEn: 'Security Incident & Vulnerability Disclosure Desk (PSIRT)',
        publicEndpoint: 'security-incident@platform-compliance.example',
        keyFingerprint: 'PGP 9A71-5E23-B840-126F',
        responseSlaHours: 4,
        lastVerifiedAt: '2026-12-10T03:00:00.000Z',
        reviewDueAt: '2027-06-10T03:00:00.000Z',
      },
    ],
  }
}

function entrySearchBlob(tab: ComplianceRegistryTab, entry: ComplianceRegistryTabMap[ComplianceRegistryTab], isEn: boolean): string {
  switch (tab) {
    case 'MAP': {
      const e = entry as DataMapCategoryEntry
      return `${e.code} ${isEn ? e.categoryEn : e.categoryZh} ${isEn ? e.purposeEn : e.purposeZh} ${isEn ? e.residencyRegionEn : e.residencyRegionZh}`
    }
    case 'JUR': {
      const e = entry as JurisdictionRegistryEntry
      return `${e.jurisdictionCode} ${isEn ? e.nameEn : e.nameZh} ${isEn ? e.frameworkEn : e.frameworkZh} ${isEn ? e.transferMechanismEn : e.transferMechanismZh}`
    }
    case 'SUB': {
      const e = entry as SubprocessorRegistryEntry
      return `${e.code} ${e.vendorName} ${isEn ? e.serviceScopeEn : e.serviceScopeZh} ${isEn ? e.processingRegionEn : e.processingRegionZh} ${e.dpaStatus}`
    }
    case 'POLICY': {
      const e = entry as PolicyVersionEntry
      return `${e.code} ${e.documentKind} ${e.activeVersion} ${isEn ? e.titleEn : e.titleZh}`
    }
    case 'CONTACT': {
      const e = entry as LegalContactChannelEntry
      return `${e.code} ${e.roleKind} ${e.publicEndpoint} ${isEn ? e.channelTitleEn : e.channelTitleZh}`
    }
  }
}

export function filterComplianceRegistryTab<T extends ComplianceRegistryTab>(
  dataset: ComplianceRegistryDataset,
  tab: T,
  options: {
    readonly locale: string
    readonly query?: string
    readonly overdueOnly?: boolean
    readonly nowMs: number
  },
): {
  readonly items: readonly ComplianceRegistryTabMap[T][]
  readonly totalInTab: number
  readonly overdueInTab: number
} {
  const isEn = options.locale === 'en'
  const q = typeof options.query === 'string' ? options.query.trim().toLowerCase() : ''
  const rawList = dataset[tab] as readonly ComplianceRegistryTabMap[T][]

  let overdueInTab = 0
  const filtered: ComplianceRegistryTabMap[T][] = []

  for (const item of rawList) {
    const health = evaluateRegistryReviewHealth(item.reviewDueAt, options.nowMs)
    if (health.overdue) overdueInTab += 1
    if (options.overdueOnly && !health.overdue) continue
    if (q !== '' && !entrySearchBlob(tab, item, isEn).toLowerCase().includes(q)) continue
    filtered.push(item)
  }

  return {
    items: filtered,
    totalInTab: rawList.length,
    overdueInTab,
  }
}

function escapeCsvCell(raw: string): string {
  const clean = scrubRawUuids(raw)
  if (clean.includes(',') || clean.includes('"') || clean.includes('\n')) {
    return `"${clean.replaceAll('"', '""')}"`
  }
  return clean
}

export function buildComplianceAuditSnapshot(input: {
  readonly dataset: ComplianceRegistryDataset
  readonly format: 'JSON' | 'CSV'
  readonly locale: string
  readonly nowMs: number
}): ComplianceAuditSnapshotResult {
  const isEn = input.locale === 'en'
  const snapshotRef = nextRef('SNAP', input.nowMs)
  const generatedAtUtc8 = formatLegalUtc8DateTime(input.nowMs)

  let totalEntries = 0
  let overdueCount = 0
  let dueSoonCount = 0

  const tabCounts: Record<ComplianceRegistryTab, { total: number; overdue: number }> = {
    MAP: { total: 0, overdue: 0 },
    JUR: { total: 0, overdue: 0 },
    SUB: { total: 0, overdue: 0 },
    POLICY: { total: 0, overdue: 0 },
    CONTACT: { total: 0, overdue: 0 },
  }

  const normalizedRows: Array<{
    readonly section: ComplianceRegistryTab
    readonly code: string
    readonly title: string
    readonly regionOrScope: string
    readonly status: string
    readonly reviewDueUtc8: string
  }> = []

  const trackRow = (section: ComplianceRegistryTab, code: string, title: string, regionOrScope: string, statusExtra: string, reviewDueAt: string) => {
    const rev = evaluateRegistryReviewHealth(reviewDueAt, input.nowMs)
    totalEntries += 1
    tabCounts[section].total += 1
    if (rev.overdue) {
      overdueCount += 1
      tabCounts[section].overdue += 1
    } else if (rev.health === 'DUE_SOON') {
      dueSoonCount += 1
    }
    normalizedRows.push({
      section,
      code: scrubRawUuids(code),
      title: scrubRawUuids(title),
      regionOrScope: scrubRawUuids(regionOrScope),
      status: scrubRawUuids(`${statusExtra}:${rev.health}`),
      reviewDueUtc8: rev.reviewDueUtc8,
    })
  }

  for (const row of input.dataset.MAP) {
    trackRow(
      'MAP',
      row.code,
      isEn ? row.categoryEn : row.categoryZh,
      isEn ? `${row.residencyRegionEn} | ${row.purposeEn}` : `${row.residencyRegionZh} | ${row.purposeZh}`,
      'DATA_MAP',
      row.reviewDueAt,
    )
  }

  for (const row of input.dataset.JUR) {
    trackRow(
      'JUR',
      row.jurisdictionCode,
      isEn ? row.nameEn : row.nameZh,
      isEn ? row.transferMechanismEn : row.transferMechanismZh,
      `${row.breachNoticeHours}H_SLA`,
      row.reviewDueAt,
    )
  }

  for (const row of input.dataset.SUB) {
    const hold = evaluateSubprocessorNoticeWindow(row.plannedChangeEffectiveAt, input.nowMs)
    trackRow(
      'SUB',
      row.code,
      row.vendorName,
      isEn ? row.processingRegionEn : row.processingRegionZh,
      hold.holdCode ? `${row.dpaStatus}_${hold.holdCode}` : row.dpaStatus,
      row.reviewDueAt,
    )
  }

  for (const row of input.dataset.POLICY) {
    trackRow('POLICY', row.code, isEn ? row.titleEn : row.titleZh, row.documentKind, row.activeVersion, row.reviewDueAt)
  }

  for (const row of input.dataset.CONTACT) {
    trackRow(
      'CONTACT',
      row.code,
      isEn ? row.channelTitleEn : row.channelTitleZh,
      row.publicEndpoint,
      `${row.roleKind}_${row.responseSlaHours}H`,
      row.reviewDueAt,
    )
  }

  const activePolicyVersions: Record<PolicyDocumentKind, string> = {
    TOS: '—',
    PRIVACY_POLICY: '—',
    DPA: '—',
    ACCEPTABLE_USE: '—',
  }
  for (const pol of input.dataset.POLICY) {
    activePolicyVersions[pol.documentKind] = scrubRawUuids(pol.activeVersion)
  }

  const jurisdictions = input.dataset.JUR.map((j) => j.jurisdictionCode)

  const payload =
    input.format === 'JSON'
      ? scrubRawUuids(
          JSON.stringify(
            {
              snapshotRef,
              generatedAtUtc8,
              totalEntries,
              overdueCount,
              dueSoonCount,
              jurisdictions,
              activePolicyVersions,
              tabCounts,
              entries: normalizedRows,
            },
            null,
            2,
          ),
        )
      : [
          'section,code,title,region_or_scope,status,review_due_utc8',
          ...normalizedRows.map((r) =>
            [
              escapeCsvCell(r.section),
              escapeCsvCell(r.code),
              escapeCsvCell(r.title),
              escapeCsvCell(r.regionOrScope),
              escapeCsvCell(r.status),
              escapeCsvCell(r.reviewDueUtc8),
            ].join(','),
          ),
        ].join('\n')

  return {
    snapshotRef,
    format: input.format,
    generatedAtUtc8,
    totalEntries,
    overdueCount,
    dueSoonCount,
    tabCounts,
    jurisdictions,
    activePolicyVersions,
    payload,
  }
}
