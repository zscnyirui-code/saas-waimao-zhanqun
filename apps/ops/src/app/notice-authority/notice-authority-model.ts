// 平台运营台侵权通知四步闭环、反通知强制关联原单、官方来函来源管辖核验与高危保密披露商户审计屏蔽纯同构领域模型
// 纯净 RSC / 同构边界：严禁声明 use client。

import { isRefUuid, toMerchantRef } from '@/app/merchant-ref'

export const NOTICE_AUTHORITY_TIMEZONE = 'Asia/Kuala_Lumpur' as const
export const NOTICE_AUTHORITY_SNAPSHOT_ENDPOINT = '/api/ops/notice-authority/snapshot' as const
export const NOTICE_AUTHORITY_MUTATION_ENDPOINT = '/api/ops/notice-authority/mutations' as const

export const INFRINGEMENT_NOTICE_STAGES = ['pending_evidence', 'takedown_applied', 'counter_notice_received', 'decision_recorded'] as const
export type InfringementNoticeStage = (typeof INFRINGEMENT_NOTICE_STAGES)[number]

export const FINAL_REVIEW_DECISIONS = ['uphold_takedown', 'restore_listing'] as const
export type FinalReviewDecision = (typeof FINAL_REVIEW_DECISIONS)[number]

export const INFRINGEMENT_CLAIM_TYPES = ['COPYRIGHT', 'TRADEMARK', 'DESIGN_PATENT', 'COUNTERFEIT', 'IMPERSONATION'] as const
export type InfringementClaimType = (typeof INFRINGEMENT_CLAIM_TYPES)[number]

export const AUTHORITY_VERIFICATION_STATUSES = ['pending_verification', 'rejected_verification', 'verified_scope_approved', 'disclosed_recorded'] as const
export type AuthorityVerificationStatus = (typeof AUTHORITY_VERIFICATION_STATUSES)[number]

export const AUTHORITY_JURISDICTION_CODES = ['MY', 'SG', 'EU', 'UK', 'US'] as const
export type AuthorityJurisdictionCode = (typeof AUTHORITY_JURISDICTION_CODES)[number]

export const PERMITTED_AUTHORITY_DATA_SCOPES = ['ACCOUNT_BASIC', 'ORDER_METADATA', 'PAYMENT_SUMMARY'] as const
export type PermittedAuthorityDataScope = (typeof PERMITTED_AUTHORITY_DATA_SCOPES)[number]

export const FORBIDDEN_AUTHORITY_DATA_SCOPES = ['CREDENTIAL_MATERIAL', 'CROSS_TENANT_BULK'] as const
export type ForbiddenAuthorityDataScope = (typeof FORBIDDEN_AUTHORITY_DATA_SCOPES)[number]

export type AuthorityDataScopeKey = PermittedAuthorityDataScope | ForbiddenAuthorityDataScope

export type AuthorityRejectionReasonCode = 'UNVERIFIED_SOURCE' | 'OUT_OF_JURISDICTION' | 'OVERBROAD_SCOPE'

export type OpsNoticeAuditActionType =
  | 'INFRINGEMENT_TAKEDOWN'
  | 'COUNTER_NOTICE_LINKED'
  | 'INFRINGEMENT_DECISION_RECORDED'
  | 'AUTHORITY_VERIFICATION_REJECTED'
  | 'AUTHORITY_SCOPE_VERIFIED'
  | 'AUTHORITY_DISCLOSURE'

export type OpsAuditRiskLevel = 'NORMAL' | 'HIGH'

export type OpsNoticeViewModeState = 'loading' | 'empty' | 'error' | 'not_connected' | 'forbidden'

export type NoticeAuthorityCategoryFilter = 'ALL' | 'INFRINGEMENT' | 'AUTHORITY'

export interface NoticeAuthorityFilterParams {
  readonly category: NoticeAuthorityCategoryFilter
  readonly keyword: string
}

export interface CounterNoticeRecord {
  readonly counterNoticeId: string
  readonly originalNoticeId: string
  readonly caseCode: string
  readonly tenantCode: string
  readonly respondentStatementSummary: string
  readonly receivedAtIso: string
}

export interface InfringementFinalDecisionRecord {
  readonly outcome: FinalReviewDecision
  readonly summary: string
  readonly decidedByRef: string
  readonly decidedAtIso: string
}

export interface InfringementNoticeRecord {
  readonly noticeId: string
  /** 服务端记录编号；只用于请求体，不显示。 */
  readonly rawNoticeId?: string
  readonly caseCode: string
  readonly tenantId: string
  readonly tenantCode: string
  readonly tenantName: string
  readonly claimType: InfringementClaimType
  readonly targetSummary: string
  readonly evidenceSummary: string
  readonly stage: InfringementNoticeStage
  readonly takedownSummary: string | null
  readonly counterNotice: CounterNoticeRecord | null
  readonly finalDecision: InfringementFinalDecisionRecord | null
  readonly createdAtIso: string
  readonly updatedAtIso: string
}

export interface AuthorityVerificationOutcome {
  readonly sourceVerified: boolean
  readonly jurisdictionVerified: boolean
  readonly rejectionReasonCode: AuthorityRejectionReasonCode | null
  readonly rejectionNote: string | null
  readonly verifiedByRef: string
  readonly verifiedAtIso: string
}

export interface AuthorityRegistrationSummary {
  readonly caseRegistrationNo: string
  readonly permittedScopes: readonly PermittedAuthorityDataScope[]
  readonly handlingSummary: string
  readonly confidential: boolean
  readonly reviewerRef: string
  readonly recordedAtIso: string
}

export interface PendingDisclosureRecord {
  readonly rawReviewId: string
  readonly initiatorStaffId: string
  readonly caseRegistrationNo: string
  readonly permittedScopes: readonly PermittedAuthorityDataScope[]
  readonly handlingSummary: string
  readonly reason: string
  readonly confidential: boolean
}

export interface AuthorityLetterRecord {
  readonly letterId: string
  readonly rawLetterId?: string
  readonly pendingDisclosure?: PendingDisclosureRecord | null
  readonly externalReferenceNo: string
  readonly tenantId: string
  readonly tenantCode: string
  readonly tenantName: string
  readonly authorityName: string
  readonly jurisdictionCode: string
  readonly channelDomain: string
  readonly requestedDataScopes: readonly AuthorityDataScopeKey[]
  readonly approvedDataScopes: readonly PermittedAuthorityDataScope[]
  readonly status: AuthorityVerificationStatus
  readonly verificationOutcome: AuthorityVerificationOutcome | null
  readonly registrationSummary: AuthorityRegistrationSummary | null
  readonly receivedAtIso: string
  readonly updatedAtIso: string
}

export interface OpsComplianceAuditEntry {
  readonly auditId: string
  readonly tenantCode: string
  readonly caseRef: string
  readonly actionType: OpsNoticeAuditActionType
  readonly riskLevel: OpsAuditRiskLevel
  readonly confidential: boolean
  readonly actorRef: string
  readonly reviewerRef: string | null
  readonly summary: string
  readonly permittedScopes: readonly string[]
  readonly createdAtIso: string
}

export interface MerchantVisibleAuditEntry {
  readonly auditId: string
  readonly tenantCode: string
  readonly caseRef: string
  readonly actionType: OpsNoticeAuditActionType
  readonly summary: string
  readonly occurredAtKualaLumpur: string
}

export interface NoticeAuthoritySnapshot {
  readonly canWrite: boolean
  readonly legalTemplatesConfigured: boolean
  readonly notices: readonly InfringementNoticeRecord[]
  readonly authorityLetters: readonly AuthorityLetterRecord[]
  readonly auditEntries: readonly OpsComplianceAuditEntry[]
  readonly generatedAtIso: string
}

export type NoticeAuthorityErrorCode =
  | 'forbidden_role'
  | 'notice_not_found'
  | 'letter_not_found'
  | 'invalid_notice_stage'
  | 'summary_required'
  | 'reason_too_short'
  | 'original_notice_required'
  | 'original_notice_not_found'
  | 'verification_not_approved'
  | 'already_disclosed'
  | 'scope_exceeds_approved_limit'
  | 'dual_review_required'
  | 'dual_review_self_forbidden'
  | 'case_registration_required'
  | 'conflict'
  | 'invalid_input'
  | 'write_failed'

export type NoticeAuthorityMutationResult =
  | {
      readonly ok: true
      readonly snapshot: NoticeAuthoritySnapshot
      readonly auditEntry: OpsComplianceAuditEntry
    }
  | {
      readonly ok: false
      readonly errorCode: NoticeAuthorityErrorCode
    }

const KUALA_LUMPUR_OFFSET_MS = 8 * 60 * 60 * 1000
const SAFE_SHORT_ALPHABET = '246789CDGHJKLMNPQRSTVWXYZ'
const RAW_UUID_SINGLE_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const RAW_UUID_GLOBAL_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const WRITABLE_OPS_ROLES: ReadonlySet<string> = new Set([
  'OPS_RISK',
  'OPS_LEGAL',
  'OPS_ADMIN',
  'SUPER_ADMIN',
  'OPS_SUPER_ADMIN',
  'PLATFORM_ADMIN',
  'OPERATIONS',
])
const PERMITTED_SCOPE_SET: ReadonlySet<string> = new Set(PERMITTED_AUTHORITY_DATA_SCOPES)

let auditSeq = 100

function pad2(num: number): string {
  return String(num).padStart(2, '0')
}

function hashToSafeToken(input: string, length = 6): string {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i)
    h1 ^= code
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= code + i * 17
    h2 = Math.imul(h2, 0x85ebca6b)
  }
  const base = SAFE_SHORT_ALPHABET.length
  let out = ''
  let v1 = h1 >>> 0
  let v2 = h2 >>> 0
  for (let i = 0; i < length; i += 1) {
    const mixed = i % 2 === 0 ? v1 : v2
    out += SAFE_SHORT_ALPHABET[mixed % base] ?? 'K'
    if (i % 2 === 0) {
      v1 = Math.floor(v1 / base) ^ (v2 & 0xff)
    } else {
      v2 = Math.floor(v2 / base) ^ (v1 & 0xff)
    }
  }
  return out
}

export function hasRawUuidLeakage(value: string): boolean {
  return RAW_UUID_SINGLE_RE.test(value)
}

export function scrubRawUuids(value: string, prefix = 'REF'): string {
  return value.replace(RAW_UUID_GLOBAL_RE, (matched) => `${prefix}-${hashToSafeToken(matched, 6)}`)
}

export function maskStaffShortRef(staffId: string): string {
  const trimmed = staffId.trim()
  if (!trimmed) return 'STF-UNKNOWN'
  if (!hasRawUuidLeakage(trimmed) && /^STF-[A-Z0-9]{4,10}$/.test(trimmed)) {
    return trimmed
  }
  return `STF-${hashToSafeToken(trimmed, 6)}`
}

export function maskTenantShortRef(tenantIdOrCode: string): string {
  const trimmed = tenantIdOrCode.trim()
  if (!trimmed) return 'TNT-UNKNOWN'
  if (!hasRawUuidLeakage(trimmed) && /^TNT-[A-Z0-9-]{3,12}$/.test(trimmed)) {
    return trimmed
  }
  if (isRefUuid(trimmed)) return toMerchantRef(trimmed, 'TNT')
  return `TNT-${hashToSafeToken(trimmed, 6)}`
}

export function formatKualaLumpurDateTime(isoOrMs: string | number): string {
  const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs)
  if (!Number.isFinite(ms)) return '—'
  const shifted = new Date(ms + KUALA_LUMPUR_OFFSET_MS)
  const datePart = `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`
  const timePart = `${pad2(shifted.getUTCHours())}:${pad2(shifted.getUTCMinutes())}:${pad2(shifted.getUTCSeconds())}`
  return `${datePart} ${timePart} UTC+8`
}

function nextAuditId(nowMs: number): string {
  auditSeq = (auditSeq + 1) % 9999
  const shifted = new Date(nowMs + KUALA_LUMPUR_OFFSET_MS)
  const ymd = `${shifted.getUTCFullYear()}${pad2(shifted.getUTCMonth() + 1)}${pad2(shifted.getUTCDate())}`
  return `AUD-${ymd}-${String(auditSeq).padStart(4, '0')}`
}

export function parseExplicitNoticeViewState(raw: string | string[] | undefined): OpsNoticeViewModeState | null {
  const candidate = Array.isArray(raw) ? raw[0] : raw
  if (candidate === 'loading' || candidate === 'empty' || candidate === 'error' || candidate === 'not_connected' || candidate === 'forbidden') {
    return candidate
  }
  return null
}

export function classifyHttpFailureStatus(status: number): OpsNoticeViewModeState {
  if (status === 401 || status === 403) return 'forbidden'
  if (status === 404 || status === 501) return 'not_connected'
  return 'error'
}

export function canRoleMutateNoticeAuthority(role: string | undefined | null): boolean {
  if (!role) return false
  return WRITABLE_OPS_ROLES.has(role.trim().toUpperCase())
}

export function buildNoticeSnapshotUrlWithFilters(filters: NoticeAuthorityFilterParams): string {
  const params = new URLSearchParams()
  params.set('category', filters.category)
  if (filters.keyword.trim() !== '') {
    params.set('keyword', filters.keyword.trim())
  }
  return `${NOTICE_AUTHORITY_SNAPSHOT_ENDPOINT}?${params.toString()}`
}

export function isNoticeAuthoritySnapshotEmpty(snapshot: NoticeAuthoritySnapshot): boolean {
  return snapshot.notices.length === 0 && snapshot.authorityLetters.length === 0
}

export function normalizeOpsAuditRiskLevel(actionType: OpsNoticeAuditActionType, requestedRisk?: OpsAuditRiskLevel): OpsAuditRiskLevel {
  if (actionType === 'AUTHORITY_DISCLOSURE') {
    return 'HIGH'
  }
  return requestedRisk ?? 'NORMAL'
}

export function isPermittedAuthorityDataScope(scope: string): scope is PermittedAuthorityDataScope {
  return PERMITTED_SCOPE_SET.has(scope)
}

export function createDefaultNoticeAuthoritySnapshot(options?: {
  readonly currentRole?: string
  readonly legalTemplatesConfigured?: boolean
  readonly nowMs?: number
}): NoticeAuthoritySnapshot {
  const baseMs = options?.nowMs ?? Date.parse('2026-12-17T08:00:00.000Z')
  const t1Iso = new Date(baseMs - 3 * 3600_000).toISOString()
  const t2Iso = new Date(baseMs - 2 * 3600_000).toISOString()
  const t3Iso = new Date(baseMs - 1 * 3600_000).toISOString()
  const nowIso = new Date(baseMs).toISOString()
  const canWrite = canRoleMutateNoticeAuthority(options?.currentRole ?? 'OPS_RISK')

  const notices: readonly InfringementNoticeRecord[] = [
    {
      noticeId: 'NTC-202612-0101',
      caseCode: 'CASE-IP-2026-081',
      tenantId: 'TNT-701KLP',
      tenantCode: 'TNT-0701',
      tenantName: 'Selangor Precision Lighting Sdn Bhd',
      claimType: 'COPYRIGHT',
      targetSummary: '/catalog/industrial-highbay-luminaire-v2',
      evidenceSummary: 'Claimant ownership certificate CERT-IP-8821 and timestamped capture verified',
      stage: 'pending_evidence',
      takedownSummary: null,
      counterNotice: null,
      finalDecision: null,
      createdAtIso: t1Iso,
      updatedAtIso: t1Iso,
    },
    {
      noticeId: 'NTC-202612-0102',
      caseCode: 'CASE-IP-2026-082',
      tenantId: 'TNT-702JHB',
      tenantCode: 'TNT-0702',
      tenantName: 'Johor Smart Kitchen Appliances Export Co',
      claimType: 'TRADEMARK',
      targetSummary: '/products/commercial-induction-cooker-pro',
      evidenceSummary: 'Trademark registration MY-TM-441092 verified against storefront banner',
      stage: 'takedown_applied',
      takedownSummary: 'Temporary listing takedown applied pending merchant counter-notice window',
      counterNotice: null,
      finalDecision: null,
      createdAtIso: t2Iso,
      updatedAtIso: t2Iso,
    },
    {
      noticeId: 'NTC-202612-0103',
      caseCode: 'CASE-IP-2026-083',
      tenantId: 'TNT-703PNG',
      tenantCode: 'TNT-0703',
      tenantName: 'Penang CNC Fastener Manufacturing Ltd',
      claimType: 'DESIGN_PATENT',
      targetSummary: '/products/titanium-flange-connector-kit',
      evidenceSummary: 'Design registration SG-DP-30981 archived in restricted evidence log',
      stage: 'counter_notice_received',
      takedownSummary: 'Product page suspended following initial patent claim check',
      counterNotice: {
        counterNoticeId: 'CNT-202612-0301',
        originalNoticeId: 'NTC-202612-0103',
        caseCode: 'CASE-IP-2026-083',
        tenantCode: 'TNT-0703',
        respondentStatementSummary: 'Prior art license LIC-2024-9981 and OEM authorization submitted for legal review',
        receivedAtIso: t3Iso,
      },
      finalDecision: null,
      createdAtIso: t1Iso,
      updatedAtIso: t3Iso,
    },
  ]

  const authorityLetters: readonly AuthorityLetterRecord[] = [
    {
      letterId: 'AUTH-202612-0201',
      externalReferenceNo: 'MCMC-REQ-2026-1142',
      tenantId: 'TNT-701KLP',
      tenantCode: 'TNT-0701',
      tenantName: 'Selangor Precision Lighting Sdn Bhd',
      authorityName: 'Communications & Multimedia Regulatory Office',
      jurisdictionCode: 'MY',
      channelDomain: 'gov.my',
      requestedDataScopes: ['ACCOUNT_BASIC', 'ORDER_METADATA'],
      approvedDataScopes: [],
      status: 'pending_verification',
      verificationOutcome: null,
      registrationSummary: null,
      receivedAtIso: t2Iso,
      updatedAtIso: t2Iso,
    },
    {
      letterId: 'AUTH-202612-0202',
      externalReferenceNo: 'EXT-UNVERIFIED-2026-009',
      tenantId: 'TNT-702JHB',
      tenantCode: 'TNT-0702',
      tenantName: 'Johor Smart Kitchen Appliances Export Co',
      authorityName: 'Unverified External Inquiry Mailbox',
      jurisdictionCode: 'US',
      channelDomain: 'public-mail.example',
      requestedDataScopes: ['ACCOUNT_BASIC', 'CREDENTIAL_MATERIAL'],
      approvedDataScopes: [],
      status: 'pending_verification',
      verificationOutcome: null,
      registrationSummary: null,
      receivedAtIso: t2Iso,
      updatedAtIso: t2Iso,
    },
    {
      letterId: 'AUTH-202612-0203',
      externalReferenceNo: 'SG-HC-ORDER-2026-552',
      tenantId: 'TNT-703PNG',
      tenantCode: 'TNT-0703',
      tenantName: 'Penang CNC Fastener Manufacturing Ltd',
      authorityName: 'Commercial Division Judicial Registry',
      jurisdictionCode: 'SG',
      channelDomain: 'judiciary.gov.sg',
      requestedDataScopes: ['ACCOUNT_BASIC', 'ORDER_METADATA'],
      approvedDataScopes: ['ACCOUNT_BASIC', 'ORDER_METADATA'],
      status: 'verified_scope_approved',
      verificationOutcome: {
        sourceVerified: true,
        jurisdictionVerified: true,
        rejectionReasonCode: null,
        rejectionNote: null,
        verifiedByRef: 'STF-LEGAL1',
        verifiedAtIso: t3Iso,
      },
      registrationSummary: null,
      receivedAtIso: t1Iso,
      updatedAtIso: t3Iso,
    },
  ]

  const auditEntries: readonly OpsComplianceAuditEntry[] = [
    {
      auditId: 'AUD-20261217-0011',
      tenantCode: 'TNT-0702',
      caseRef: 'CASE-IP-2026-082',
      actionType: 'INFRINGEMENT_TAKEDOWN',
      riskLevel: 'NORMAL',
      confidential: false,
      actorRef: 'STF-RISK01',
      reviewerRef: null,
      summary: 'Applied storefront listing takedown for notice NTC-202612-0102',
      permittedScopes: [],
      createdAtIso: t2Iso,
    },
    {
      auditId: 'AUD-20261217-0012',
      tenantCode: 'TNT-0703',
      caseRef: 'CASE-IP-2026-083',
      actionType: 'COUNTER_NOTICE_LINKED',
      riskLevel: 'NORMAL',
      confidential: false,
      actorRef: 'STF-RISK01',
      reviewerRef: null,
      summary: 'Linked counter-notice CNT-202612-0301 to original notice NTC-202612-0103',
      permittedScopes: [],
      createdAtIso: t3Iso,
    },
    {
      auditId: 'AUD-20261217-0013',
      tenantCode: 'TNT-0701',
      caseRef: 'REG-CONFIDENTIAL-2026-104',
      actionType: 'AUTHORITY_DISCLOSURE',
      riskLevel: 'HIGH',
      confidential: true,
      actorRef: 'STF-LEGAL1',
      reviewerRef: 'STF-RISK02',
      summary: 'Confidential statutory assistance registration completed via offline legal counsel',
      permittedScopes: ['ACCOUNT_BASIC'],
      createdAtIso: t3Iso,
    },
  ]

  return {
    canWrite,
    legalTemplatesConfigured: options?.legalTemplatesConfigured ?? false,
    notices,
    authorityLetters,
    auditEntries,
    generatedAtIso: nowIso,
  }
}

export function parseNoticeAuthoritySnapshotPayload(
  payload: unknown,
  options?: { readonly currentRole?: string },
): { readonly ok: true; readonly snapshot: NoticeAuthoritySnapshot } | { readonly ok: false } {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false }
  }
  const rec = payload as Record<string, unknown>
  if (!Array.isArray(rec.notices) || !Array.isArray(rec.authorityLetters)) {
    return { ok: false }
  }

  const fallback = createDefaultNoticeAuthoritySnapshot({ currentRole: options?.currentRole })

  const notices: InfringementNoticeRecord[] = []
  for (const rawNotice of rec.notices) {
    if (!rawNotice || typeof rawNotice !== 'object') continue
    const n = rawNotice as Record<string, unknown>
    if (typeof n.noticeId !== 'string' || typeof n.caseCode !== 'string') continue
    const stageRaw = typeof n.stage === 'string' ? n.stage : 'pending_evidence'
    const stage: InfringementNoticeStage = (INFRINGEMENT_NOTICE_STAGES as readonly string[]).includes(stageRaw)
      ? (stageRaw as InfringementNoticeStage)
      : 'pending_evidence'
    const claimRaw = typeof n.claimType === 'string' ? n.claimType : 'COPYRIGHT'
    const claimType: InfringementClaimType = (INFRINGEMENT_CLAIM_TYPES as readonly string[]).includes(claimRaw)
      ? (claimRaw as InfringementClaimType)
      : 'COPYRIGHT'

    let counterNotice: CounterNoticeRecord | null = null
    if (n.counterNotice && typeof n.counterNotice === 'object') {
      const cn = n.counterNotice as Record<string, unknown>
      if (typeof cn.counterNoticeId === 'string' && typeof cn.originalNoticeId === 'string') {
        counterNotice = {
          counterNoticeId: scrubRawUuids(cn.counterNoticeId, 'CNT'),
          originalNoticeId: scrubRawUuids(cn.originalNoticeId, 'NTC'),
          caseCode: scrubRawUuids(typeof cn.caseCode === 'string' ? cn.caseCode : n.caseCode, 'CAS'),
          tenantCode: maskTenantShortRef(typeof cn.tenantCode === 'string' ? cn.tenantCode : String(n.tenantCode ?? 'TNT-0000')),
          respondentStatementSummary: scrubRawUuids(typeof cn.respondentStatementSummary === 'string' ? cn.respondentStatementSummary : '', 'DOC'),
          receivedAtIso: typeof cn.receivedAtIso === 'string' ? cn.receivedAtIso : fallback.generatedAtIso,
        }
      }
    }

    let finalDecision: InfringementFinalDecisionRecord | null = null
    if (n.finalDecision && typeof n.finalDecision === 'object') {
      const fd = n.finalDecision as Record<string, unknown>
      const outRaw = typeof fd.outcome === 'string' ? fd.outcome : ''
      if (outRaw === 'uphold_takedown' || outRaw === 'restore_listing') {
        finalDecision = {
          outcome: outRaw,
          summary: scrubRawUuids(typeof fd.summary === 'string' ? fd.summary : '', 'DEC'),
          decidedByRef: maskStaffShortRef(typeof fd.decidedByRef === 'string' ? fd.decidedByRef : 'STF-SYSTEM'),
          decidedAtIso: typeof fd.decidedAtIso === 'string' ? fd.decidedAtIso : fallback.generatedAtIso,
        }
      }
    }

    notices.push({
      noticeId: scrubRawUuids(n.noticeId, 'NTC'),
      rawNoticeId: n.noticeId,
      caseCode: scrubRawUuids(n.caseCode, 'CAS'),
      tenantId: maskTenantShortRef(typeof n.tenantId === 'string' ? n.tenantId : 'TNT-0000'),
      tenantCode: maskTenantShortRef(typeof n.tenantCode === 'string' ? n.tenantCode : 'TNT-0000'),
      tenantName: scrubRawUuids(typeof n.tenantName === 'string' ? n.tenantName : 'Unknown Tenant', 'TNT'),
      claimType,
      targetSummary: scrubRawUuids(typeof n.targetSummary === 'string' ? n.targetSummary : '/', 'TGT'),
      evidenceSummary: scrubRawUuids(typeof n.evidenceSummary === 'string' ? n.evidenceSummary : '', 'EVD'),
      stage,
      takedownSummary: typeof n.takedownSummary === 'string' ? scrubRawUuids(n.takedownSummary, 'TKD') : null,
      counterNotice,
      finalDecision,
      createdAtIso: typeof n.createdAtIso === 'string' ? n.createdAtIso : fallback.generatedAtIso,
      updatedAtIso: typeof n.updatedAtIso === 'string' ? n.updatedAtIso : fallback.generatedAtIso,
    })
  }

  const authorityLetters: AuthorityLetterRecord[] = []
  for (const rawLetter of rec.authorityLetters) {
    if (!rawLetter || typeof rawLetter !== 'object') continue
    const l = rawLetter as Record<string, unknown>
    if (typeof l.letterId !== 'string') continue
    const stRaw = typeof l.status === 'string' ? l.status : 'pending_verification'
    const status: AuthorityVerificationStatus = (AUTHORITY_VERIFICATION_STATUSES as readonly string[]).includes(stRaw)
      ? (stRaw as AuthorityVerificationStatus)
      : 'pending_verification'
    const jurRaw = typeof l.jurisdictionCode === 'string' ? l.jurisdictionCode : 'MY'
    // 表里允许任意两位国家码，原样显示，不替换成 MY。
    const jurisdictionCode = /^[A-Z]{2}$/.test(jurRaw) ? jurRaw : 'MY'

    const reqScopes: AuthorityDataScopeKey[] = Array.isArray(l.requestedDataScopes)
      ? l.requestedDataScopes.filter(
          (s): s is AuthorityDataScopeKey =>
            typeof s === 'string' &&
            ((PERMITTED_AUTHORITY_DATA_SCOPES as readonly string[]).includes(s) || (FORBIDDEN_AUTHORITY_DATA_SCOPES as readonly string[]).includes(s)),
        )
      : ['ACCOUNT_BASIC']

    const appScopes: PermittedAuthorityDataScope[] = Array.isArray(l.approvedDataScopes)
      ? l.approvedDataScopes.filter((s): s is PermittedAuthorityDataScope => typeof s === 'string' && isPermittedAuthorityDataScope(s))
      : []

    let verificationOutcome: AuthorityVerificationOutcome | null = null
    if (l.verificationOutcome && typeof l.verificationOutcome === 'object') {
      const vo = l.verificationOutcome as Record<string, unknown>
      const rejRaw = vo.rejectionReasonCode
      const rejectionReasonCode: AuthorityRejectionReasonCode | null =
        rejRaw === 'UNVERIFIED_SOURCE' || rejRaw === 'OUT_OF_JURISDICTION' || rejRaw === 'OVERBROAD_SCOPE' ? rejRaw : null
      verificationOutcome = {
        sourceVerified: Boolean(vo.sourceVerified),
        jurisdictionVerified: Boolean(vo.jurisdictionVerified),
        rejectionReasonCode,
        rejectionNote: typeof vo.rejectionNote === 'string' ? scrubRawUuids(vo.rejectionNote, 'VER') : null,
        verifiedByRef: maskStaffShortRef(typeof vo.verifiedByRef === 'string' ? vo.verifiedByRef : 'STF-SYSTEM'),
        verifiedAtIso: typeof vo.verifiedAtIso === 'string' ? vo.verifiedAtIso : fallback.generatedAtIso,
      }
    }

    let registrationSummary: AuthorityRegistrationSummary | null = null
    if (l.registrationSummary && typeof l.registrationSummary === 'object') {
      const rs = l.registrationSummary as Record<string, unknown>
      if (typeof rs.caseRegistrationNo === 'string') {
        const permScopes: PermittedAuthorityDataScope[] = Array.isArray(rs.permittedScopes)
          ? rs.permittedScopes.filter((s): s is PermittedAuthorityDataScope => typeof s === 'string' && isPermittedAuthorityDataScope(s))
          : []
        registrationSummary = {
          caseRegistrationNo: scrubRawUuids(rs.caseRegistrationNo, 'REG'),
          permittedScopes: permScopes,
          handlingSummary: scrubRawUuids(typeof rs.handlingSummary === 'string' ? rs.handlingSummary : '', 'REG'),
          confidential: Boolean(rs.confidential),
          reviewerRef: maskStaffShortRef(typeof rs.reviewerRef === 'string' ? rs.reviewerRef : 'STF-REVIEW'),
          recordedAtIso: typeof rs.recordedAtIso === 'string' ? rs.recordedAtIso : fallback.generatedAtIso,
        }
      }
    }

    let pendingDisclosure: PendingDisclosureRecord | null = null
    if (l.pendingDisclosure && typeof l.pendingDisclosure === 'object') {
      const p = l.pendingDisclosure as Record<string, unknown>
      if (typeof p.reviewId === 'string' && typeof p.initiatorStaffId === 'string') {
        pendingDisclosure = {
          rawReviewId: p.reviewId,
          initiatorStaffId: p.initiatorStaffId,
          caseRegistrationNo: scrubRawUuids(String(p.caseRegistrationNo ?? ''), 'REG'),
          permittedScopes: Array.isArray(p.permittedScopes)
            ? p.permittedScopes.filter((s): s is PermittedAuthorityDataScope => typeof s === 'string' && isPermittedAuthorityDataScope(s))
            : [],
          handlingSummary: scrubRawUuids(String(p.handlingSummary ?? ''), 'REG'),
          reason: scrubRawUuids(String(p.reason ?? ''), 'REG'),
          confidential: Boolean(p.confidential),
        }
      }
    }

    authorityLetters.push({
      letterId: scrubRawUuids(l.letterId, 'AUT'),
      rawLetterId: l.letterId,
      pendingDisclosure,
      externalReferenceNo: scrubRawUuids(typeof l.externalReferenceNo === 'string' ? l.externalReferenceNo : l.letterId, 'EXT'),
      tenantId: maskTenantShortRef(typeof l.tenantId === 'string' ? l.tenantId : 'TNT-0000'),
      tenantCode: maskTenantShortRef(typeof l.tenantCode === 'string' ? l.tenantCode : 'TNT-0000'),
      tenantName: scrubRawUuids(typeof l.tenantName === 'string' ? l.tenantName : 'Unknown Tenant', 'TNT'),
      authorityName: scrubRawUuids(typeof l.authorityName === 'string' ? l.authorityName : 'Official Agency', 'AGY'),
      jurisdictionCode,
      channelDomain: scrubRawUuids(typeof l.channelDomain === 'string' ? l.channelDomain : 'gov.invalid', 'DOM'),
      requestedDataScopes: reqScopes,
      approvedDataScopes: appScopes,
      status,
      verificationOutcome,
      registrationSummary,
      receivedAtIso: typeof l.receivedAtIso === 'string' ? l.receivedAtIso : fallback.generatedAtIso,
      updatedAtIso: typeof l.updatedAtIso === 'string' ? l.updatedAtIso : fallback.generatedAtIso,
    })
  }

  const auditEntries: OpsComplianceAuditEntry[] = []
  if (Array.isArray(rec.auditEntries)) {
    for (const rawAudit of rec.auditEntries) {
      if (!rawAudit || typeof rawAudit !== 'object') continue
      const a = rawAudit as Record<string, unknown>
      if (typeof a.auditId !== 'string' || typeof a.actionType !== 'string') continue
      const actType = a.actionType as OpsNoticeAuditActionType
      const riskLevel = normalizeOpsAuditRiskLevel(actType, a.riskLevel === 'HIGH' ? 'HIGH' : 'NORMAL')
      auditEntries.push({
        auditId: scrubRawUuids(a.auditId, 'AUD'),
        tenantCode: maskTenantShortRef(typeof a.tenantCode === 'string' ? a.tenantCode : 'TNT-0000'),
        caseRef: scrubRawUuids(typeof a.caseRef === 'string' ? a.caseRef : '', 'CAS'),
        actionType: actType,
        riskLevel,
        confidential: Boolean(a.confidential),
        actorRef: maskStaffShortRef(typeof a.actorRef === 'string' ? a.actorRef : 'STF-SYSTEM'),
        reviewerRef: typeof a.reviewerRef === 'string' ? maskStaffShortRef(a.reviewerRef) : null,
        summary: scrubRawUuids(typeof a.summary === 'string' ? a.summary : '', 'AUD'),
        permittedScopes: Array.isArray(a.permittedScopes) ? a.permittedScopes.filter((s): s is string => typeof s === 'string') : [],
        createdAtIso: typeof a.createdAtIso === 'string' ? a.createdAtIso : fallback.generatedAtIso,
      })
    }
  }

  const roleWritable = canRoleMutateNoticeAuthority(options?.currentRole ?? 'OPS_RISK')
  const payloadWritable = typeof rec.canWrite === 'boolean' ? rec.canWrite : true

  return {
    ok: true,
    snapshot: {
      canWrite: roleWritable && payloadWritable,
      legalTemplatesConfigured: typeof rec.legalTemplatesConfigured === 'boolean' ? rec.legalTemplatesConfigured : false,
      notices,
      authorityLetters,
      auditEntries,
      generatedAtIso: typeof rec.generatedAtIso === 'string' ? rec.generatedAtIso : fallback.generatedAtIso,
    },
  }
}

export function filterNoticeAuthoritySnapshot(
  snapshot: NoticeAuthoritySnapshot,
  filters: NoticeAuthorityFilterParams,
): {
  readonly notices: readonly InfringementNoticeRecord[]
  readonly authorityLetters: readonly AuthorityLetterRecord[]
} {
  const kw = filters.keyword.trim().toLowerCase()
  const includeInfringement = filters.category === 'ALL' || filters.category === 'INFRINGEMENT'
  const includeAuthority = filters.category === 'ALL' || filters.category === 'AUTHORITY'

  const notices = includeInfringement
    ? snapshot.notices.filter((n) => {
        if (!kw) return true
        const haystack = `${n.noticeId} ${n.caseCode} ${n.tenantCode} ${n.tenantName} ${n.targetSummary} ${n.evidenceSummary}`.toLowerCase()
        return haystack.includes(kw)
      })
    : []

  const authorityLetters = includeAuthority
    ? snapshot.authorityLetters.filter((l) => {
        if (!kw) return true
        const haystack = `${l.letterId} ${l.externalReferenceNo} ${l.tenantCode} ${l.tenantName} ${l.authorityName}`.toLowerCase()
        return haystack.includes(kw)
      })
    : []

  return { notices, authorityLetters }
}

/** 步骤 1 -> 2：核验权利人取证后执行商品或页面下线处置 */
export function applyInfringementTakedown(
  snapshot: NoticeAuthoritySnapshot,
  input: {
    readonly noticeId: string
    readonly takedownSummary: string
    readonly reason: string
    readonly actorStaffId: string
    readonly actorRole: string
    readonly nowMs?: number
  },
): NoticeAuthorityMutationResult {
  if (!canRoleMutateNoticeAuthority(input.actorRole) || !snapshot.canWrite) {
    return { ok: false, errorCode: 'forbidden_role' }
  }
  const target = snapshot.notices.find((n) => n.noticeId === input.noticeId.trim())
  if (!target) {
    return { ok: false, errorCode: 'notice_not_found' }
  }
  if (target.stage !== 'pending_evidence') {
    return { ok: false, errorCode: 'invalid_notice_stage' }
  }
  const cleanSummary = scrubRawUuids(input.takedownSummary.trim(), 'TKD')
  if (cleanSummary.length < 4) {
    return { ok: false, errorCode: 'summary_required' }
  }
  const cleanReason = scrubRawUuids(input.reason.trim(), 'RSN')
  if (cleanReason.length < 4) {
    return { ok: false, errorCode: 'reason_too_short' }
  }

  const nowMs = input.nowMs ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()

  const updatedNotices = snapshot.notices.map((n) =>
    n.noticeId === target.noticeId
      ? {
          ...n,
          stage: 'takedown_applied' as const,
          takedownSummary: cleanSummary,
          updatedAtIso: nowIso,
        }
      : n,
  )

  const auditEntry: OpsComplianceAuditEntry = {
    auditId: nextAuditId(nowMs),
    tenantCode: target.tenantCode,
    caseRef: target.caseCode,
    actionType: 'INFRINGEMENT_TAKEDOWN',
    riskLevel: 'NORMAL',
    confidential: false,
    actorRef: maskStaffShortRef(input.actorStaffId),
    reviewerRef: null,
    summary: `${cleanSummary} (${target.noticeId})`,
    permittedScopes: [],
    createdAtIso: nowIso,
  }

  return {
    ok: true,
    auditEntry,
    snapshot: {
      ...snapshot,
      notices: updatedNotices,
      auditEntries: [auditEntry, ...snapshot.auditEntries],
      generatedAtIso: nowIso,
    },
  }
}

/**
 * 步骤 2 -> 3：受理反通知（硬性校验已存在且同租户/同案件的原侵权通知编号 originalNoticeId）。
 * - 缺失或空白：立即拒绝并返回 original_notice_required；
 * - 指向不存在通知编号或租户/案件不匹配：立即拒绝并返回 original_notice_not_found；
 * - 绝不允许创建游离反通知。
 */
export function submitCounterNotice(
  snapshot: NoticeAuthoritySnapshot,
  input: {
    readonly originalNoticeId: string | undefined | null
    readonly expectedTenantCode?: string
    readonly expectedCaseCode?: string
    readonly respondentStatementSummary: string
    readonly actorStaffId: string
    readonly actorRole: string
    readonly nowMs?: number
  },
): NoticeAuthorityMutationResult {
  if (!canRoleMutateNoticeAuthority(input.actorRole) || !snapshot.canWrite) {
    return { ok: false, errorCode: 'forbidden_role' }
  }

  const trimmedOriginalId = typeof input.originalNoticeId === 'string' ? input.originalNoticeId.trim() : ''
  if (!trimmedOriginalId) {
    return { ok: false, errorCode: 'original_notice_required' }
  }

  const originalNotice = snapshot.notices.find((n) => n.noticeId === trimmedOriginalId || n.caseCode === trimmedOriginalId)
  if (!originalNotice) {
    return { ok: false, errorCode: 'original_notice_not_found' }
  }

  const expectedTenant = input.expectedTenantCode?.trim() ?? ''
  if (expectedTenant !== '' && originalNotice.tenantCode !== expectedTenant) {
    return { ok: false, errorCode: 'original_notice_not_found' }
  }

  const expectedCase = input.expectedCaseCode?.trim() ?? ''
  if (expectedCase !== '' && originalNotice.caseCode !== expectedCase) {
    return { ok: false, errorCode: 'original_notice_not_found' }
  }

  if (originalNotice.stage !== 'takedown_applied') {
    return { ok: false, errorCode: 'invalid_notice_stage' }
  }

  const cleanStatement = scrubRawUuids(input.respondentStatementSummary.trim(), 'CNT')
  if (cleanStatement.length < 4) {
    return { ok: false, errorCode: 'summary_required' }
  }

  const nowMs = input.nowMs ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()
  const counterNoticeId = `CNT-${hashToSafeToken(`${originalNotice.noticeId}-${nowMs}`, 6)}`

  const linkedCounter: CounterNoticeRecord = {
    counterNoticeId,
    originalNoticeId: originalNotice.noticeId,
    caseCode: originalNotice.caseCode,
    tenantCode: originalNotice.tenantCode,
    respondentStatementSummary: cleanStatement,
    receivedAtIso: nowIso,
  }

  const updatedNotices = snapshot.notices.map((n) =>
    n.noticeId === originalNotice.noticeId
      ? {
          ...n,
          stage: 'counter_notice_received' as const,
          counterNotice: linkedCounter,
          updatedAtIso: nowIso,
        }
      : n,
  )

  const auditEntry: OpsComplianceAuditEntry = {
    auditId: nextAuditId(nowMs),
    tenantCode: originalNotice.tenantCode,
    caseRef: originalNotice.caseCode,
    actionType: 'COUNTER_NOTICE_LINKED',
    riskLevel: 'NORMAL',
    confidential: false,
    actorRef: maskStaffShortRef(input.actorStaffId),
    reviewerRef: null,
    summary: `Counter-notice ${counterNoticeId} linked to ${originalNotice.noticeId}: ${cleanStatement}`,
    permittedScopes: [],
    createdAtIso: nowIso,
  }

  return {
    ok: true,
    auditEntry,
    snapshot: {
      ...snapshot,
      notices: updatedNotices,
      auditEntries: [auditEntry, ...snapshot.auditEntries],
      generatedAtIso: nowIso,
    },
  }
}

/** 步骤 3 -> 4：登记侵权案件最终复核决定（维持下线 uphold_takedown 或恢复上架 restore_listing） */
export function recordInfringementFinalDecision(
  snapshot: NoticeAuthoritySnapshot,
  input: {
    readonly noticeId: string
    readonly outcome: FinalReviewDecision
    readonly decisionSummary: string
    readonly actorStaffId: string
    readonly actorRole: string
    readonly nowMs?: number
  },
): NoticeAuthorityMutationResult {
  if (!canRoleMutateNoticeAuthority(input.actorRole) || !snapshot.canWrite) {
    return { ok: false, errorCode: 'forbidden_role' }
  }
  const target = snapshot.notices.find((n) => n.noticeId === input.noticeId.trim())
  if (!target) {
    return { ok: false, errorCode: 'notice_not_found' }
  }
  if (target.stage !== 'counter_notice_received' || !target.counterNotice) {
    return { ok: false, errorCode: 'invalid_notice_stage' }
  }
  const cleanSummary = scrubRawUuids(input.decisionSummary.trim(), 'DEC')
  if (cleanSummary.length < 4) {
    return { ok: false, errorCode: 'summary_required' }
  }

  const nowMs = input.nowMs ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()
  const actorRef = maskStaffShortRef(input.actorStaffId)

  const updatedNotices = snapshot.notices.map((n) =>
    n.noticeId === target.noticeId
      ? {
          ...n,
          stage: 'decision_recorded' as const,
          finalDecision: {
            outcome: input.outcome,
            summary: cleanSummary,
            decidedByRef: actorRef,
            decidedAtIso: nowIso,
          },
          updatedAtIso: nowIso,
        }
      : n,
  )

  const auditEntry: OpsComplianceAuditEntry = {
    auditId: nextAuditId(nowMs),
    tenantCode: target.tenantCode,
    caseRef: target.caseCode,
    actionType: 'INFRINGEMENT_DECISION_RECORDED',
    riskLevel: 'NORMAL',
    confidential: false,
    actorRef,
    reviewerRef: null,
    summary: `Final decision ${input.outcome} recorded for ${target.noticeId}: ${cleanSummary}`,
    permittedScopes: [],
    createdAtIso: nowIso,
  }

  return {
    ok: true,
    auditEntry,
    snapshot: {
      ...snapshot,
      notices: updatedNotices,
      auditEntries: [auditEntry, ...snapshot.auditEntries],
      generatedAtIso: nowIso,
    },
  }
}

/**
 * 官方/监管来函第一步：核验发件来源真实性与法定管辖范围。
 * - 来源未核实、超出管辖或无合法最小范围时：切入 rejected_verification 驳回状态（不核准任何范围，严禁进入披露步骤）；
 * - 核验通过时：锁定最小许可数据范围并切入 verified_scope_approved。
 */
export function verifyAuthorityLetterSourceAndScope(
  snapshot: NoticeAuthoritySnapshot,
  input: {
    readonly letterId: string
    readonly sourceAuthentic: boolean
    readonly jurisdictionValid: boolean
    readonly approvedMinimalScopes: readonly AuthorityDataScopeKey[]
    readonly verificationNote: string
    readonly actorStaffId: string
    readonly actorRole: string
    readonly nowMs?: number
  },
): NoticeAuthorityMutationResult {
  if (!canRoleMutateNoticeAuthority(input.actorRole) || !snapshot.canWrite) {
    return { ok: false, errorCode: 'forbidden_role' }
  }
  const letter = snapshot.authorityLetters.find((l) => l.letterId === input.letterId.trim())
  if (!letter) {
    return { ok: false, errorCode: 'letter_not_found' }
  }
  if (letter.status === 'disclosed_recorded') {
    return { ok: false, errorCode: 'already_disclosed' }
  }
  const cleanNote = scrubRawUuids(input.verificationNote.trim(), 'VER')
  if (cleanNote.length < 4) {
    return { ok: false, errorCode: 'reason_too_short' }
  }

  const nowMs = input.nowMs ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()
  const actorRef = maskStaffShortRef(input.actorStaffId)

  const hasForbiddenRequestedInSelection = input.approvedMinimalScopes.some((s) => !isPermittedAuthorityDataScope(s))
  const hasRecordedRequestedScopes = letter.requestedDataScopes.length > 0
  const permittedSubset: PermittedAuthorityDataScope[] = []
  for (const sc of input.approvedMinimalScopes) {
    if (isPermittedAuthorityDataScope(sc) && (!hasRecordedRequestedScopes || letter.requestedDataScopes.includes(sc)) && !permittedSubset.includes(sc)) {
      permittedSubset.push(sc)
    }
  }
  const hasUnrequestedScope = hasRecordedRequestedScopes && input.approvedMinimalScopes.some((sc) => !letter.requestedDataScopes.includes(sc))

  let rejectionReason: AuthorityRejectionReasonCode | null = null
  if (!input.sourceAuthentic) {
    rejectionReason = 'UNVERIFIED_SOURCE'
  } else if (!input.jurisdictionValid) {
    rejectionReason = 'OUT_OF_JURISDICTION'
  } else if (hasForbiddenRequestedInSelection || hasUnrequestedScope || permittedSubset.length === 0) {
    rejectionReason = 'OVERBROAD_SCOPE'
  }

  if (rejectionReason !== null) {
    const updatedLetters = snapshot.authorityLetters.map((l) =>
      l.letterId === letter.letterId
        ? {
            ...l,
            status: 'rejected_verification' as const,
            approvedDataScopes: [],
            verificationOutcome: {
              sourceVerified: input.sourceAuthentic,
              jurisdictionVerified: input.jurisdictionValid,
              rejectionReasonCode: rejectionReason,
              rejectionNote: cleanNote,
              verifiedByRef: actorRef,
              verifiedAtIso: nowIso,
            },
            updatedAtIso: nowIso,
          }
        : l,
    )

    const auditEntry: OpsComplianceAuditEntry = {
      auditId: nextAuditId(nowMs),
      tenantCode: letter.tenantCode,
      caseRef: letter.externalReferenceNo,
      actionType: 'AUTHORITY_VERIFICATION_REJECTED',
      riskLevel: 'NORMAL',
      confidential: true,
      actorRef,
      reviewerRef: null,
      summary: `Authority letter ${letter.letterId} rejected (${rejectionReason}): ${cleanNote}`,
      permittedScopes: [],
      createdAtIso: nowIso,
    }

    return {
      ok: true,
      auditEntry,
      snapshot: {
        ...snapshot,
        authorityLetters: updatedLetters,
        auditEntries: [auditEntry, ...snapshot.auditEntries],
        generatedAtIso: nowIso,
      },
    }
  }

  const updatedLetters = snapshot.authorityLetters.map((l) =>
    l.letterId === letter.letterId
      ? {
          ...l,
          status: 'verified_scope_approved' as const,
          approvedDataScopes: permittedSubset,
          verificationOutcome: {
            sourceVerified: true,
            jurisdictionVerified: true,
            rejectionReasonCode: null,
            rejectionNote: null,
            verifiedByRef: actorRef,
            verifiedAtIso: nowIso,
          },
          updatedAtIso: nowIso,
        }
      : l,
  )

  const auditEntry: OpsComplianceAuditEntry = {
    auditId: nextAuditId(nowMs),
    tenantCode: letter.tenantCode,
    caseRef: letter.externalReferenceNo,
    actionType: 'AUTHORITY_SCOPE_VERIFIED',
    riskLevel: 'NORMAL',
    confidential: true,
    actorRef,
    reviewerRef: null,
    summary: `Authority letter ${letter.letterId} verified for minimal scopes [${permittedSubset.join(', ')}]: ${cleanNote}`,
    permittedScopes: permittedSubset,
    createdAtIso: nowIso,
  }

  return {
    ok: true,
    auditEntry,
    snapshot: {
      ...snapshot,
      authorityLetters: updatedLetters,
      auditEntries: [auditEntry, ...snapshot.auditEntries],
      generatedAtIso: nowIso,
    },
  }
}

/**
 * 官方/监管来函第二步：按已核准最小许可数据范围执行受限登记（AUTHORITY_DISCLOSURE）。
 * - 必须处于 verified_scope_approved（未核验或已驳回一律拒绝并返回 verification_not_approved）；
 * - 实际登记范围不得超出 approvedDataScopes（否则返回 scope_exceeds_approved_limit）；
 * - 强制要求双人复核（禁止缺失或发起人自审）且高危理由 >= 4 字；
 * - 审计记录强制标记 riskLevel: 'HIGH'，支持 confidential: true 面向商户审计 100% 屏蔽。
 */
export function executeAuthorityDisclosure(
  snapshot: NoticeAuthoritySnapshot,
  input: {
    readonly letterId: string
    readonly caseRegistrationNo: string
    readonly disclosedScopes: readonly AuthorityDataScopeKey[]
    readonly handlingSummary: string
    readonly reason: string
    readonly confidential: boolean
    readonly actorStaffId: string
    readonly actorRole: string
    readonly reviewerStaffId: string
    readonly requestedRiskLevel?: OpsAuditRiskLevel
    readonly nowMs?: number
  },
): NoticeAuthorityMutationResult {
  if (!canRoleMutateNoticeAuthority(input.actorRole) || !snapshot.canWrite) {
    return { ok: false, errorCode: 'forbidden_role' }
  }
  const letter = snapshot.authorityLetters.find((l) => l.letterId === input.letterId.trim())
  if (!letter) {
    return { ok: false, errorCode: 'letter_not_found' }
  }
  if (letter.status === 'disclosed_recorded') {
    return { ok: false, errorCode: 'already_disclosed' }
  }
  if (letter.status !== 'verified_scope_approved' || letter.approvedDataScopes.length === 0) {
    return { ok: false, errorCode: 'verification_not_approved' }
  }

  const cleanCaseRegNo = scrubRawUuids(input.caseRegistrationNo.trim(), 'REG')
  if (cleanCaseRegNo.length < 3) {
    return { ok: false, errorCode: 'case_registration_required' }
  }

  const cleanSummary = scrubRawUuids(input.handlingSummary.trim(), 'SUM')
  if (cleanSummary.length < 4) {
    return { ok: false, errorCode: 'summary_required' }
  }

  const cleanReason = scrubRawUuids(input.reason.trim(), 'RSN')
  if (cleanReason.length < 4) {
    return { ok: false, errorCode: 'reason_too_short' }
  }

  const actorTrimmed = input.actorStaffId.trim()
  const reviewerTrimmed = input.reviewerStaffId.trim()
  if (!reviewerTrimmed) {
    return { ok: false, errorCode: 'dual_review_required' }
  }
  if (reviewerTrimmed === actorTrimmed || maskStaffShortRef(reviewerTrimmed) === maskStaffShortRef(actorTrimmed)) {
    return { ok: false, errorCode: 'dual_review_self_forbidden' }
  }

  if (input.disclosedScopes.length === 0) {
    return { ok: false, errorCode: 'scope_exceeds_approved_limit' }
  }

  const validatedScopes: PermittedAuthorityDataScope[] = []
  for (const scope of input.disclosedScopes) {
    if (!isPermittedAuthorityDataScope(scope) || !letter.approvedDataScopes.includes(scope)) {
      return { ok: false, errorCode: 'scope_exceeds_approved_limit' }
    }
    if (!validatedScopes.includes(scope)) {
      validatedScopes.push(scope)
    }
  }

  const nowMs = input.nowMs ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()
  const actorRef = maskStaffShortRef(actorTrimmed)
  const reviewerRef = maskStaffShortRef(reviewerTrimmed)
  const forcedRiskLevel = normalizeOpsAuditRiskLevel('AUTHORITY_DISCLOSURE', input.requestedRiskLevel)

  const updatedLetters = snapshot.authorityLetters.map((l) =>
    l.letterId === letter.letterId
      ? {
          ...l,
          status: 'disclosed_recorded' as const,
          registrationSummary: {
            caseRegistrationNo: cleanCaseRegNo,
            permittedScopes: validatedScopes,
            handlingSummary: cleanSummary,
            confidential: input.confidential,
            reviewerRef,
            recordedAtIso: nowIso,
          },
          updatedAtIso: nowIso,
        }
      : l,
  )

  const auditEntry: OpsComplianceAuditEntry = {
    auditId: nextAuditId(nowMs),
    tenantCode: letter.tenantCode,
    caseRef: cleanCaseRegNo,
    actionType: 'AUTHORITY_DISCLOSURE',
    riskLevel: forcedRiskLevel,
    confidential: input.confidential,
    actorRef,
    reviewerRef,
    summary: cleanSummary,
    permittedScopes: validatedScopes,
    createdAtIso: nowIso,
  }

  return {
    ok: true,
    auditEntry,
    snapshot: {
      ...snapshot,
      authorityLetters: updatedLetters,
      auditEntries: [auditEntry, ...snapshot.auditEntries],
      generatedAtIso: nowIso,
    },
  }
}

/** 平台受权运营合规审计完整查询视图（保留 confidential: true 与高危 AUTHORITY_DISCLOSURE 完整留痕） */
export function queryPlatformComplianceAuditView(
  entries: readonly OpsComplianceAuditEntry[],
  options?: { readonly tenantCode?: string },
): readonly OpsComplianceAuditEntry[] {
  const tenantFilter = options?.tenantCode?.trim() ?? ''
  return entries.filter((entry) => (tenantFilter ? entry.tenantCode === tenantFilter : true))
}

/** 判断一条合规审计记录是否必须对商户侧严格屏蔽 */
export function isShieldedFromMerchantAudit(entry: OpsComplianceAuditEntry): boolean {
  if (entry.confidential) return true
  if (entry.actionType === 'AUTHORITY_VERIFICATION_REJECTED' || entry.actionType === 'AUTHORITY_SCOPE_VERIFIED') {
    return true
  }
  return false
}

/**
 * 面向商户侧的可见审计查询投影：
 * 凡 confidential: true（及受限保密官方协查记录）100% 过滤剔除，确保 0 条保密记录泄漏至商户侧。
 */
export function projectMerchantVisibleAuditEntries(entries: readonly OpsComplianceAuditEntry[], tenantCode?: string): readonly MerchantVisibleAuditEntry[] {
  const tenantFilter = tenantCode?.trim() ?? ''
  const projected: MerchantVisibleAuditEntry[] = []

  for (const entry of entries) {
    if (isShieldedFromMerchantAudit(entry)) continue
    if (tenantFilter && entry.tenantCode !== tenantFilter) continue

    projected.push({
      auditId: scrubRawUuids(entry.auditId, 'AUD'),
      tenantCode: maskTenantShortRef(entry.tenantCode),
      caseRef: scrubRawUuids(entry.caseRef, 'CAS'),
      actionType: entry.actionType,
      summary: scrubRawUuids(entry.summary, 'SUM'),
      occurredAtKualaLumpur: formatKualaLumpurDateTime(entry.createdAtIso),
    })
  }

  return projected
}

function escapeCsvCell(raw: string): string {
  const scrubbed = scrubRawUuids(raw, 'REF')
  const formulaSafe = /^[=+\-@\t\r]/.test(scrubbed) ? `'${scrubbed}` : scrubbed
  if (/[",\n\r]/.test(formulaSafe)) {
    return `"${formulaSafe.replaceAll('"', '""')}"`
  }
  return formulaSafe
}

/**
 * 面向商户侧的审计 CSV 导出：
 * 复用 projectMerchantVisibleAuditEntries 严格屏蔽 confidential: true 保密披露记录（0 泄露、0 原始 UUID、防公式注入）。
 */
export function exportMerchantAuditCsv(entries: readonly OpsComplianceAuditEntry[], tenantCode?: string): string {
  const visibleRows = projectMerchantVisibleAuditEntries(entries, tenantCode)
  const header = 'audit_id,tenant_code,case_ref,action_type,summary,occurred_at_kuala_lumpur'
  const lines = visibleRows.map((row) =>
    [
      escapeCsvCell(row.auditId),
      escapeCsvCell(row.tenantCode),
      escapeCsvCell(row.caseRef),
      escapeCsvCell(row.actionType),
      escapeCsvCell(row.summary),
      escapeCsvCell(row.occurredAtKualaLumpur),
    ].join(','),
  )
  return [header, ...lines].join('\n')
}
