// 平台运营台企业验证例外复核与乐观并发版本复核纯领域模型（纯净 RSC 边界，严禁添加 use client）：
// - 例外队列三档状态筛选（PENDING / NEEDS_INFO / RESOLVED）与关键词检索条件保持；
// - 企业主体、受益所有人与制裁筛查结构化摘要解析（自动剥离原始证件明文字段与 36 位内部 UUID 确定性脱敏）；
// - 三类复核决定（APPROVE / REQUEST_MORE_INFO / REJECT）携带 expectedVersion 校验、4–2000 字原因门禁与商户端补件清单回读字段；
// - 乐观并发版本 409 Conflict 两版字段级差异计算与本地未提交草稿（localDraft）无损保留；
// - 上游制裁筛查服务商未接入（screeningProviderConnected === false）时高风险案件（riskLevel === 'high'）严格拦截放行；
// - 马来西亚时区（Asia/Kuala_Lumpur UTC+8）时间格式化与四态/无权/锁定态 HTTP 分类。

import { isRefUuid, toMerchantRef } from '@/app/merchant-ref'
import type zhMessages from './messages.zh-CN.json'

export type KybReviewMessages = typeof zhMessages

export const KYB_CASES_SNAPSHOT_ENDPOINT = '/api/ops/kyb/cases'

export const KYB_QUEUE_STATUS_FILTERS = ['PENDING', 'NEEDS_INFO', 'RESOLVED'] as const
export type KybQueueStatusFilter = (typeof KYB_QUEUE_STATUS_FILTERS)[number]

export const KYB_REVIEW_DECISIONS = ['APPROVE', 'REQUEST_MORE_INFO', 'REJECT'] as const
export type KybReviewDecisionType = (typeof KYB_REVIEW_DECISIONS)[number]

export const KYB_RISK_LEVELS = ['low', 'medium', 'high'] as const
export type KybRiskLevel = (typeof KYB_RISK_LEVELS)[number]

export const KYB_SUPPLEMENT_CHECKLIST_CODES = [
  'BUSINESS_REGISTRATION_PROOF',
  'BENEFICIAL_OWNER_DECLARATION',
  'ADDRESS_UTILITY_STATEMENT',
  'AUTHORIZED_SIGNATORY_LETTER',
] as const
export type KybSupplementChecklistCode = (typeof KYB_SUPPLEMENT_CHECKLIST_CODES)[number]

export type KybCaseLifecycleStatus = 'PENDING_REVIEW' | 'MORE_INFO_REQUESTED' | 'APPROVED' | 'REJECTED'

export type KybMerchantReadbackStatus = 'UNDER_VERIFICATION' | 'ACTION_REQUIRED_SUPPLEMENT' | 'VERIFIED' | 'VERIFICATION_DECLINED'

export type OpsKybViewModeState = 'loading' | 'empty' | 'error' | 'not_connected' | 'forbidden' | 'locked'

export type KybShortRefPrefix = 'KYB' | 'TNT' | 'AUD' | 'RCP' | 'STF' | 'ACT'

export type KybValidationErrorCode =
  | 'REASON_TOO_SHORT'
  | 'REASON_TOO_LONG'
  | 'RAW_UUID_FORBIDDEN'
  | 'SUPPLEMENT_ITEMS_REQUIRED'
  | 'HIGH_RISK_SCREENING_UNCONNECTED'
  | 'FORBIDDEN_READONLY_OR_LOCKED'
  | 'CASE_NOT_FOUND'
  | 'WRITE_REQUEST_FAILED'
  | 'DECISION_WAITING'
  | 'SECOND_PERSON_REQUIRED'

export const MIN_KYB_REVIEW_REASON_LENGTH = 4
export const MAX_KYB_REVIEW_REASON_LENGTH = 2000
export const KUALA_LUMPUR_OFFSET_MS = 8 * 60 * 60 * 1000

const RAW_UUID_SINGLE_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const RAW_UUID_GLOBAL_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi

export interface KybQueueFilterParams {
  readonly queueStatus: KybQueueStatusFilter
  readonly keyword: string
}

export interface KybEntitySummary {
  readonly legalEntityName: string
  readonly registrationJurisdiction: string
  readonly registrationNumberMasked: string
  readonly incorporationYear: string
  readonly industryCategory: string
}

export interface KybBeneficialOwnerSummary {
  readonly uboCount: number | null
  readonly ownershipBreakdownSummary: string
  readonly controlStructureSummary: string
  readonly rawDocumentRedacted: true
}

export interface KybScreeningSummary {
  readonly screeningProviderConnected: boolean
  readonly hitSummary: string
  readonly lastScreenedAtUtc8: string
}

export interface KybCaseRecord {
  /** API-only ID, never rendered or used as a public link. */
  readonly apiCaseId?: string
  readonly apiRiskKnown?: boolean
  readonly caseSafeKey: string
  readonly caseShortRef: string
  readonly tenantShortRef: string
  readonly queueBucket: KybQueueStatusFilter
  readonly lifecycleStatus: KybCaseLifecycleStatus
  readonly riskLevel: KybRiskLevel
  readonly version: number
  readonly caseLocked: boolean
  readonly entitySummary: KybEntitySummary
  readonly beneficialOwnerSummary: KybBeneficialOwnerSummary
  readonly screeningSummary: KybScreeningSummary
  readonly requestedSupplements: readonly KybSupplementChecklistCode[]
  readonly lastReviewerLabel: string
  readonly lastDecisionReason: string
  readonly updatedAtUtc8: string
}

export interface KybLocalDraft {
  readonly decision: KybReviewDecisionType
  readonly reason: string
  readonly supplementItems: readonly KybSupplementChecklistCode[]
  readonly merchantGuidanceNote: string
}

export interface KybDecisionReceipt {
  readonly receiptRef: string
  readonly auditRef: string
  readonly actionType: 'KYB_DECISION'
  readonly caseShortRef: string
  readonly tenantShortRef: string
  readonly legalEntityName: string
  readonly decision: KybReviewDecisionType
  readonly previousVersion: number
  readonly committedVersion: number
  readonly lifecycleStatus: KybCaseLifecycleStatus
  readonly merchantReadbackStatus: KybMerchantReadbackStatus
  readonly supplementChecklistForMerchant: readonly KybSupplementChecklistCode[]
  readonly merchantGuidanceNote: string | null
  readonly payoutReleased: boolean
  readonly reviewerLabel: string
  readonly reasonSummary: string
  readonly decidedAtUtc8: string
}

export type KybVersionDiffFieldKey =
  | 'version'
  | 'lifecycleStatus'
  | 'riskLevel'
  | 'entitySummary'
  | 'beneficialOwnerSummary'
  | 'screeningSummary'
  | 'requestedSupplements'
  | 'lastReviewerLabel'
  | 'lastDecisionReason'
  | 'updatedAtUtc8'

export interface KybVersionDiffRow {
  readonly fieldKey: KybVersionDiffFieldKey
  readonly baseValue: string
  readonly latestValue: string
  readonly changed: boolean
}

export interface KybVersionConflictState {
  readonly expectedVersion: number
  readonly latestVersion: number
  readonly baseCase: KybCaseRecord
  readonly latestCase: KybCaseRecord
  readonly localDraft: KybLocalDraft
  readonly diffRows: readonly KybVersionDiffRow[]
  readonly detectedAtUtc8: string
}

export interface KybReviewSnapshot {
  readonly canWrite: boolean
  readonly screeningProviderConnected: boolean
  readonly cases: readonly KybCaseRecord[]
  /** Totals of each queue tab from the server; the rows read cover one tab only */
  readonly bucketCounts?: Readonly<Record<KybQueueStatusFilter, number>>
}

let receiptSequence = 0

function pad2(num: number): string {
  return String(num).padStart(2, '0')
}

function nextDailyRef(prefix: 'AUD' | 'RCP', nowMs: number): string {
  receiptSequence = (receiptSequence + 1) % 10_000
  const shifted = new Date(nowMs + KUALA_LUMPUR_OFFSET_MS)
  const ymd = `${shifted.getUTCFullYear()}${pad2(shifted.getUTCMonth() + 1)}${pad2(shifted.getUTCDate())}`
  return `${prefix}-${ymd}-${String(receiptSequence).padStart(4, '0')}`
}

function fnv1aHash36(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(-6)
}

export function containsRawUuid(value: string): boolean {
  return RAW_UUID_SINGLE_RE.test(value)
}

export function toShortKybRef(rawId: string, prefix: KybShortRefPrefix = 'KYB'): string {
  const normalized = rawId.trim()
  if (!normalized) return `${prefix}-000000`
  if ((prefix === 'KYB' || prefix === 'TNT') && isRefUuid(normalized)) return toMerchantRef(normalized, prefix)
  return `${prefix}-${fnv1aHash36(normalized)}`
}

export function toDomSafeKybKey(rawId: string, prefix = 'kyb'): string {
  const normalized = rawId.trim()
  if (!normalized) return `${prefix}-000000`
  if ((prefix === 'kyb' || prefix === 'tnt') && isRefUuid(normalized)) return toMerchantRef(normalized, prefix === 'kyb' ? 'KYB' : 'TNT').toLowerCase()
  return `${prefix}-${fnv1aHash36(normalized).toLowerCase()}`
}

export function scrubRawUuids(value: string, prefix: KybShortRefPrefix = 'KYB'): string {
  return value.replace(RAW_UUID_GLOBAL_RE, (matched) => toShortKybRef(matched, prefix))
}

export function formatMalaysiaDateTime(isoOrMs: string | number): string {
  const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs)
  if (!Number.isFinite(ms)) return '—'
  const shifted = new Date(ms + KUALA_LUMPUR_OFFSET_MS)
  const datePart = `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`
  const timePart = `${pad2(shifted.getUTCHours())}:${pad2(shifted.getUTCMinutes())}:${pad2(shifted.getUTCSeconds())}`
  return `${datePart} ${timePart} UTC+8`
}

const READONLY_ROLES = new Set<string>(['OPS_READONLY', 'REVIEWER', 'OPS_SUPPORT', 'SUPPORT', 'VIEWER'])

export function canRoleMutateKybReview(role: string): boolean {
  const normalized = role.trim().toUpperCase()
  if (!normalized) return false
  return !READONLY_ROLES.has(normalized)
}

export function classifyKybHttpFailureStatus(status: number): 'not_connected' | 'forbidden' | 'locked' | 'error' {
  if (status === 404 || status === 501) return 'not_connected'
  if (status === 403) return 'forbidden'
  if (status === 423) return 'locked'
  return 'error'
}

export function parseExplicitKybViewState(raw?: string | string[]): OpsKybViewModeState | null {
  const val = Array.isArray(raw) ? raw[0] : raw
  if (val === 'loading' || val === 'empty' || val === 'error' || val === 'not_connected' || val === 'forbidden' || val === 'locked') {
    return val
  }
  return null
}

export function parseKybQueueStatusFilter(raw?: string | string[]): KybQueueStatusFilter {
  const val = (Array.isArray(raw) ? raw[0] : raw)?.trim().toUpperCase()
  if (val === 'PENDING' || val === 'NEEDS_INFO' || val === 'RESOLVED') {
    return val
  }
  return 'PENDING'
}

export function buildKybCasesUrlWithFilters(filters: KybQueueFilterParams): string {
  const params = new URLSearchParams()
  params.set('queueStatus', filters.queueStatus)
  const kw = filters.keyword.trim()
  if (kw) params.set('keyword', kw)
  return `${KYB_CASES_SNAPSHOT_ENDPOINT}?${params.toString()}`
}

export function buildKybCaseDetailHref(caseIdentifier: string, filters: KybQueueFilterParams): string {
  const safeId = containsRawUuid(caseIdentifier) ? toDomSafeKybKey(caseIdentifier, 'kyb') : caseIdentifier.trim() || 'kyb-000000'
  const params = new URLSearchParams()
  params.set('queueStatus', filters.queueStatus)
  const kw = filters.keyword.trim()
  if (kw) params.set('keyword', kw)
  return `/kyb/${encodeURIComponent(safeId)}?${params.toString()}`
}

export function buildKybCaseDecisionEndpoint(caseSafeKey: string): string {
  const safeId = containsRawUuid(caseSafeKey) ? toDomSafeKybKey(caseSafeKey, 'kyb') : caseSafeKey.trim() || 'kyb-000000'
  return `/api/ops/kyb/cases/${encodeURIComponent(safeId)}/decision`
}

export function filterKybQueueCases(cases: readonly KybCaseRecord[], filters: KybQueueFilterParams): readonly KybCaseRecord[] {
  const kw = filters.keyword.trim().toLowerCase()
  return cases.filter((item) => {
    if (item.queueBucket !== filters.queueStatus) return false
    if (!kw) return true
    return (
      item.entitySummary.legalEntityName.toLowerCase().includes(kw) ||
      item.caseShortRef.toLowerCase().includes(kw) ||
      item.tenantShortRef.toLowerCase().includes(kw) ||
      item.entitySummary.registrationJurisdiction.toLowerCase().includes(kw) ||
      item.entitySummary.industryCategory.toLowerCase().includes(kw)
    )
  })
}

export function findKybCaseByParam(cases: readonly KybCaseRecord[], caseParam: string, strict = false): KybCaseRecord | null {
  if (cases.length === 0) return null
  const normalized = caseParam.trim()
  if (!normalized) return cases[0] ?? null

  const candidateSafeKey = toDomSafeKybKey(normalized, 'kyb')
  const candidateShortRef = toShortKybRef(normalized, 'KYB')

  const matched = cases.find(
    (item) =>
      item.caseSafeKey === normalized ||
      item.caseShortRef.toLowerCase() === normalized.toLowerCase() ||
      item.caseSafeKey === candidateSafeKey ||
      item.caseShortRef === candidateShortRef,
  )
  return matched ?? (strict ? null : (cases[0] ?? null))
}

export function isSnapshotEmpty(snapshot: KybReviewSnapshot): boolean {
  return snapshot.cases.length === 0
}

export function isHighRiskApproveBlocked(caseRecord: Pick<KybCaseRecord, 'riskLevel' | 'screeningSummary'>, snapshotProviderConnected = true): boolean {
  const providerOk = snapshotProviderConnected && caseRecord.screeningSummary.screeningProviderConnected
  return caseRecord.riskLevel === 'high' && !providerOk
}

export function createDefaultKybLocalDraft(caseRecord?: Pick<KybCaseRecord, 'requestedSupplements'> | null): KybLocalDraft {
  return {
    decision: 'APPROVE',
    reason: '',
    supplementItems: caseRecord?.requestedSupplements ? [...caseRecord.requestedSupplements] : [],
    merchantGuidanceNote: '',
  }
}

export function validateKybDecisionDraft(input: {
  readonly caseRecord: KybCaseRecord
  readonly draft: KybLocalDraft
  readonly canWrite: boolean
  readonly screeningProviderConnected: boolean
}):
  | { readonly ok: true; readonly normalizedReason: string; readonly normalizedGuidance: string }
  | { readonly ok: false; readonly errorCode: KybValidationErrorCode; readonly field: 'reason' | 'supplementItems' | 'decision' | 'role' } {
  if (!input.canWrite || input.caseRecord.caseLocked) {
    return { ok: false, errorCode: 'FORBIDDEN_READONLY_OR_LOCKED', field: 'role' }
  }

  if (input.draft.decision === 'APPROVE' && isHighRiskApproveBlocked(input.caseRecord, input.screeningProviderConnected)) {
    return { ok: false, errorCode: 'HIGH_RISK_SCREENING_UNCONNECTED', field: 'decision' }
  }

  const trimmedReason = input.draft.reason.trim()
  if (trimmedReason.length < MIN_KYB_REVIEW_REASON_LENGTH) {
    return { ok: false, errorCode: 'REASON_TOO_SHORT', field: 'reason' }
  }
  if (trimmedReason.length > MAX_KYB_REVIEW_REASON_LENGTH) {
    return { ok: false, errorCode: 'REASON_TOO_LONG', field: 'reason' }
  }
  if (containsRawUuid(trimmedReason) || containsRawUuid(input.draft.merchantGuidanceNote)) {
    return { ok: false, errorCode: 'RAW_UUID_FORBIDDEN', field: 'reason' }
  }

  if (input.draft.decision === 'REQUEST_MORE_INFO' && input.draft.supplementItems.length === 0) {
    return { ok: false, errorCode: 'SUPPLEMENT_ITEMS_REQUIRED', field: 'supplementItems' }
  }

  return {
    ok: true,
    normalizedReason: scrubRawUuids(trimmedReason, 'KYB'),
    normalizedGuidance: scrubRawUuids(input.draft.merchantGuidanceNote.trim(), 'KYB'),
  }
}

function summarizeEntityForDiff(entity: KybEntitySummary): string {
  return `${entity.legalEntityName} · ${entity.registrationJurisdiction} · ${entity.registrationNumberMasked}`
}

function summarizeUboForDiff(ubo: KybBeneficialOwnerSummary): string {
  return `${ubo.uboCount ?? '—'} · ${ubo.ownershipBreakdownSummary} · ${ubo.controlStructureSummary}`
}

function summarizeScreeningForDiff(screening: KybScreeningSummary): string {
  if (!screening.screeningProviderConnected) return 'UNCONNECTED'
  return `${screening.hitSummary} (${screening.lastScreenedAtUtc8})`
}

export function computeKybCaseVersionDiff(baseCase: KybCaseRecord, latestCase: KybCaseRecord): readonly KybVersionDiffRow[] {
  const pairs: readonly { fieldKey: KybVersionDiffFieldKey; baseValue: string; latestValue: string }[] = [
    { fieldKey: 'version', baseValue: `v${baseCase.version}`, latestValue: `v${latestCase.version}` },
    { fieldKey: 'lifecycleStatus', baseValue: baseCase.lifecycleStatus, latestValue: latestCase.lifecycleStatus },
    { fieldKey: 'riskLevel', baseValue: baseCase.riskLevel, latestValue: latestCase.riskLevel },
    {
      fieldKey: 'entitySummary',
      baseValue: summarizeEntityForDiff(baseCase.entitySummary),
      latestValue: summarizeEntityForDiff(latestCase.entitySummary),
    },
    {
      fieldKey: 'beneficialOwnerSummary',
      baseValue: summarizeUboForDiff(baseCase.beneficialOwnerSummary),
      latestValue: summarizeUboForDiff(latestCase.beneficialOwnerSummary),
    },
    {
      fieldKey: 'screeningSummary',
      baseValue: summarizeScreeningForDiff(baseCase.screeningSummary),
      latestValue: summarizeScreeningForDiff(latestCase.screeningSummary),
    },
    {
      fieldKey: 'requestedSupplements',
      baseValue: baseCase.requestedSupplements.join(', ') || '—',
      latestValue: latestCase.requestedSupplements.join(', ') || '—',
    },
    { fieldKey: 'lastReviewerLabel', baseValue: baseCase.lastReviewerLabel, latestValue: latestCase.lastReviewerLabel },
    { fieldKey: 'lastDecisionReason', baseValue: baseCase.lastDecisionReason, latestValue: latestCase.lastDecisionReason },
    { fieldKey: 'updatedAtUtc8', baseValue: baseCase.updatedAtUtc8, latestValue: latestCase.updatedAtUtc8 },
  ]

  return pairs.map((p) => ({
    fieldKey: p.fieldKey,
    baseValue: p.baseValue,
    latestValue: p.latestValue,
    changed: p.baseValue !== p.latestValue,
  }))
}

export function resolveDecisionTransition(decision: KybReviewDecisionType): {
  readonly queueBucket: KybQueueStatusFilter
  readonly lifecycleStatus: KybCaseLifecycleStatus
  readonly merchantReadbackStatus: KybMerchantReadbackStatus
  readonly payoutReleased: boolean
} {
  if (decision === 'APPROVE') {
    return {
      queueBucket: 'RESOLVED',
      lifecycleStatus: 'APPROVED',
      merchantReadbackStatus: 'VERIFIED',
      payoutReleased: true,
    }
  }
  if (decision === 'REQUEST_MORE_INFO') {
    return {
      queueBucket: 'NEEDS_INFO',
      lifecycleStatus: 'MORE_INFO_REQUESTED',
      merchantReadbackStatus: 'ACTION_REQUIRED_SUPPLEMENT',
      payoutReleased: false,
    }
  }
  return {
    queueBucket: 'RESOLVED',
    lifecycleStatus: 'REJECTED',
    merchantReadbackStatus: 'VERIFICATION_DECLINED',
    payoutReleased: false,
  }
}

export function applyCommittedKybDecision(input: {
  readonly snapshot: KybReviewSnapshot
  readonly targetCaseSafeKey: string
  readonly loadedBaseCase: KybCaseRecord
  readonly expectedVersion: number
  readonly draft: KybLocalDraft
  readonly reviewerStaffId: string
  readonly reviewerRole: string
  readonly screeningProviderConnected: boolean
  readonly nowMs: number
}):
  | {
      readonly ok: true
      readonly updatedSnapshot: KybReviewSnapshot
      readonly updatedCase: KybCaseRecord
      readonly receipt: KybDecisionReceipt
    }
  | { readonly ok: false; readonly status: 409; readonly conflict: KybVersionConflictState }
  | { readonly ok: false; readonly status: 400 | 403 | 404; readonly errorCode: KybValidationErrorCode } {
  const currentCase = input.snapshot.cases.find((c) => c.caseSafeKey === input.targetCaseSafeKey)
  if (!currentCase) {
    return { ok: false, status: 404, errorCode: 'CASE_NOT_FOUND' }
  }

  const canWrite = canRoleMutateKybReview(input.reviewerRole) && input.snapshot.canWrite
  const validation = validateKybDecisionDraft({
    caseRecord: currentCase,
    draft: input.draft,
    canWrite,
    screeningProviderConnected: input.screeningProviderConnected,
  })
  if (!validation.ok) {
    return {
      ok: false,
      status: validation.errorCode === 'FORBIDDEN_READONLY_OR_LOCKED' ? 403 : 400,
      errorCode: validation.errorCode,
    }
  }

  if (currentCase.version !== input.expectedVersion) {
    return {
      ok: false,
      status: 409,
      conflict: {
        expectedVersion: input.expectedVersion,
        latestVersion: currentCase.version,
        baseCase: input.loadedBaseCase,
        latestCase: currentCase,
        localDraft: input.draft,
        diffRows: computeKybCaseVersionDiff(input.loadedBaseCase, currentCase),
        detectedAtUtc8: formatMalaysiaDateTime(input.nowMs),
      },
    }
  }

  const transition = resolveDecisionTransition(input.draft.decision)
  const committedVersion = input.expectedVersion + 1
  const decidedAtUtc8 = formatMalaysiaDateTime(input.nowMs)
  const reviewerShortLabel = containsRawUuid(input.reviewerStaffId) ? toShortKybRef(input.reviewerStaffId, 'STF') : scrubRawUuids(input.reviewerStaffId, 'STF')
  const supplements = input.draft.decision === 'REQUEST_MORE_INFO' ? [...input.draft.supplementItems] : []

  const updatedCase: KybCaseRecord = {
    ...currentCase,
    queueBucket: transition.queueBucket,
    lifecycleStatus: transition.lifecycleStatus,
    version: committedVersion,
    requestedSupplements: supplements,
    lastReviewerLabel: reviewerShortLabel,
    lastDecisionReason: validation.normalizedReason,
    updatedAtUtc8: decidedAtUtc8,
  }

  const receipt: KybDecisionReceipt = {
    receiptRef: nextDailyRef('RCP', input.nowMs),
    auditRef: nextDailyRef('AUD', input.nowMs),
    actionType: 'KYB_DECISION',
    caseShortRef: updatedCase.caseShortRef,
    tenantShortRef: updatedCase.tenantShortRef,
    legalEntityName: updatedCase.entitySummary.legalEntityName,
    decision: input.draft.decision,
    previousVersion: input.expectedVersion,
    committedVersion,
    lifecycleStatus: transition.lifecycleStatus,
    merchantReadbackStatus: transition.merchantReadbackStatus,
    supplementChecklistForMerchant: supplements,
    merchantGuidanceNote: input.draft.decision === 'REQUEST_MORE_INFO' && validation.normalizedGuidance ? validation.normalizedGuidance : null,
    payoutReleased: transition.payoutReleased,
    reviewerLabel: reviewerShortLabel,
    reasonSummary: validation.normalizedReason,
    decidedAtUtc8,
  }

  return {
    ok: true,
    updatedSnapshot: {
      ...input.snapshot,
      cases: input.snapshot.cases.map((item) => (item.caseSafeKey === updatedCase.caseSafeKey ? updatedCase : item)),
    },
    updatedCase,
    receipt,
  }
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val)
}

function normalizeQueueBucket(raw: unknown): KybQueueStatusFilter {
  const s = typeof raw === 'string' ? raw.trim().toUpperCase() : ''
  if (s === 'NEEDS_INFO' || s === 'RESOLVED' || s === 'PENDING') return s
  return 'PENDING'
}

function normalizeLifecycleStatus(raw: unknown, fallbackBucket: KybQueueStatusFilter): KybCaseLifecycleStatus {
  const s = typeof raw === 'string' ? raw.trim().toUpperCase() : ''
  if (s === 'PENDING_REVIEW' || s === 'MORE_INFO_REQUESTED' || s === 'APPROVED' || s === 'REJECTED') return s
  if (fallbackBucket === 'NEEDS_INFO') return 'MORE_INFO_REQUESTED'
  if (fallbackBucket === 'RESOLVED') return 'APPROVED'
  return 'PENDING_REVIEW'
}

function normalizeRiskLevel(raw: unknown): KybRiskLevel {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  if (s === 'high' || s === 'medium' || s === 'low') return s
  return 'medium'
}

function normalizeSupplements(raw: unknown): readonly KybSupplementChecklistCode[] {
  if (!Array.isArray(raw)) return []
  const validSet = new Set<string>(KYB_SUPPLEMENT_CHECKLIST_CODES)
  const out: KybSupplementChecklistCode[] = []
  for (const item of raw) {
    if (typeof item === 'string' && validSet.has(item) && !out.includes(item as KybSupplementChecklistCode)) {
      out.push(item as KybSupplementChecklistCode)
    }
  }
  return out
}

export function parseSingleKybCasePayload(
  raw: unknown,
  options?: { readonly forceScreeningDisconnected?: boolean; readonly defaultScreeningConnected?: boolean },
): KybCaseRecord | null {
  if (!isRecord(raw)) return null
  // The live endpoint returns a redacted database row, not the preview schema.
  if (typeof raw.id === 'string' && containsRawUuid(raw.id) && typeof raw.status === 'string') {
    if (!['NOT_SUBMITTED', 'IN_REVIEW', 'NEEDS_INFO', 'APPROVED', 'REJECTED'].includes(raw.status)) return null
    const resolved = raw.status === 'APPROVED' || raw.status === 'REJECTED'
    const riskKnown = typeof raw.riskLevel === 'string' && ['LOW', 'MEDIUM', 'HIGH'].includes(raw.riskLevel.toUpperCase())
    const mapped = parseSingleKybCasePayload(
      {
        caseId: raw.id,
        tenantId: raw.tenantId,
        version: raw.version,
        queueBucket: resolved ? 'RESOLVED' : raw.status === 'NEEDS_INFO' ? 'NEEDS_INFO' : 'PENDING',
        lifecycleStatus: resolved ? raw.status : raw.status === 'NEEDS_INFO' ? 'MORE_INFO_REQUESTED' : 'PENDING_REVIEW',
        riskLevel: raw.riskLevel,
        caseLocked: resolved || raw.status === 'NOT_SUBMITTED',
        entitySummary: {
          legalEntityName: raw.legalName,
          registrationJurisdiction: raw.registrationCountry,
          registrationNumberMasked: raw.registrationNoMasked,
        },
        // A registry match is not proof of a connected sanctions screening provider.
        screeningSummary: { screeningProviderConnected: false },
        lastReviewerLabel: raw.decidedBy,
        lastDecisionReason: raw.decisionReason,
        updatedAt: raw.updatedAtIso,
      },
      options,
    )
    return mapped
      ? {
          ...mapped,
          apiCaseId: raw.id,
          apiRiskKnown: riskKnown,
          beneficialOwnerSummary: { ...mapped.beneficialOwnerSummary, uboCount: typeof raw.uboCount === 'number' ? raw.uboCount : null },
        }
      : null
  }
  const rawCaseId = typeof raw.caseId === 'string' ? raw.caseId.trim() : ''
  if (!rawCaseId) return null

  const rawTenantId = typeof raw.tenantId === 'string' ? raw.tenantId.trim() : 'tenant-default'
  const queueBucket = normalizeQueueBucket(raw.queueBucket)
  const lifecycleStatus = normalizeLifecycleStatus(raw.lifecycleStatus, queueBucket)
  const riskLevel = normalizeRiskLevel(raw.riskLevel)
  const version = typeof raw.version === 'number' && Number.isInteger(raw.version) && raw.version >= 1 ? raw.version : 1
  const caseLocked = Boolean(raw.caseLocked)

  // 严格只读取结构化脱敏摘要对象，显式丢弃 rawDocumentText / passportNumber / idCardNumber 等原始证件正文字段
  const entityRaw = isRecord(raw.entitySummary) ? raw.entitySummary : {}
  const uboRaw = isRecord(raw.beneficialOwnerSummary) ? raw.beneficialOwnerSummary : {}
  const screeningRaw = isRecord(raw.screeningSummary) ? raw.screeningSummary : {}

  const screeningConnected = options?.forceScreeningDisconnected
    ? false
    : typeof screeningRaw.screeningProviderConnected === 'boolean'
      ? screeningRaw.screeningProviderConnected
      : (options?.defaultScreeningConnected ?? true)

  const rawHitSummary = typeof screeningRaw.hitSummary === 'string' ? scrubRawUuids(screeningRaw.hitSummary.trim(), 'KYB') : '—'

  return {
    caseSafeKey: containsRawUuid(rawCaseId) ? toDomSafeKybKey(rawCaseId, 'kyb') : scrubRawUuids(rawCaseId, 'KYB'),
    caseShortRef: containsRawUuid(rawCaseId) ? toShortKybRef(rawCaseId, 'KYB') : scrubRawUuids(rawCaseId, 'KYB'),
    tenantShortRef: containsRawUuid(rawTenantId) ? toShortKybRef(rawTenantId, 'TNT') : scrubRawUuids(rawTenantId, 'TNT'),
    queueBucket,
    lifecycleStatus,
    riskLevel,
    version,
    caseLocked,
    entitySummary: {
      legalEntityName:
        typeof entityRaw.legalEntityName === 'string' && entityRaw.legalEntityName.trim() ? scrubRawUuids(entityRaw.legalEntityName.trim(), 'TNT') : '—',
      registrationJurisdiction:
        typeof entityRaw.registrationJurisdiction === 'string' && entityRaw.registrationJurisdiction.trim()
          ? scrubRawUuids(entityRaw.registrationJurisdiction.trim(), 'KYB')
          : '—',
      registrationNumberMasked:
        typeof entityRaw.registrationNumberMasked === 'string' && entityRaw.registrationNumberMasked.trim()
          ? scrubRawUuids(entityRaw.registrationNumberMasked.trim(), 'KYB')
          : '—',
      incorporationYear:
        typeof entityRaw.incorporationYear === 'string' && entityRaw.incorporationYear.trim() ? scrubRawUuids(entityRaw.incorporationYear.trim(), 'KYB') : '—',
      industryCategory:
        typeof entityRaw.industryCategory === 'string' && entityRaw.industryCategory.trim() ? scrubRawUuids(entityRaw.industryCategory.trim(), 'KYB') : '—',
    },
    beneficialOwnerSummary: {
      uboCount: typeof uboRaw.uboCount === 'number' && Number.isFinite(uboRaw.uboCount) && uboRaw.uboCount >= 0 ? Math.floor(uboRaw.uboCount) : 0,
      ownershipBreakdownSummary:
        typeof uboRaw.ownershipBreakdownSummary === 'string' && uboRaw.ownershipBreakdownSummary.trim()
          ? scrubRawUuids(uboRaw.ownershipBreakdownSummary.trim(), 'KYB')
          : '—',
      controlStructureSummary:
        typeof uboRaw.controlStructureSummary === 'string' && uboRaw.controlStructureSummary.trim()
          ? scrubRawUuids(uboRaw.controlStructureSummary.trim(), 'KYB')
          : '—',
      rawDocumentRedacted: true,
    },
    screeningSummary: {
      screeningProviderConnected: screeningConnected,
      hitSummary: screeningConnected ? rawHitSummary : 'UNCONNECTED',
      lastScreenedAtUtc8:
        typeof screeningRaw.lastScreenedAt === 'string'
          ? formatMalaysiaDateTime(screeningRaw.lastScreenedAt)
          : typeof screeningRaw.lastScreenedAtUtc8 === 'string'
            ? scrubRawUuids(screeningRaw.lastScreenedAtUtc8, 'KYB')
            : '—',
    },
    requestedSupplements: normalizeSupplements(raw.requestedSupplements),
    lastReviewerLabel: typeof raw.lastReviewerLabel === 'string' && raw.lastReviewerLabel.trim() ? scrubRawUuids(raw.lastReviewerLabel.trim(), 'STF') : '—',
    lastDecisionReason: typeof raw.lastDecisionReason === 'string' && raw.lastDecisionReason.trim() ? scrubRawUuids(raw.lastDecisionReason.trim(), 'KYB') : '—',
    updatedAtUtc8:
      typeof raw.updatedAt === 'string'
        ? formatMalaysiaDateTime(raw.updatedAt)
        : typeof raw.updatedAtUtc8 === 'string'
          ? scrubRawUuids(raw.updatedAtUtc8, 'KYB')
          : '—',
  }
}

export function parseKybSnapshotPayload(
  raw: unknown,
  options?: { readonly currentRole?: string; readonly forceScreeningDisconnected?: boolean },
): { readonly ok: true; readonly snapshot: KybReviewSnapshot } | { readonly ok: false } {
  if (!isRecord(raw) || !Array.isArray(raw.cases)) {
    return { ok: false }
  }

  const roleAllowed = options?.currentRole ? canRoleMutateKybReview(options.currentRole) : true
  const canWrite = roleAllowed && (typeof raw.canWrite === 'boolean' ? raw.canWrite : true)
  const screeningProviderConnected = options?.forceScreeningDisconnected
    ? false
    : typeof raw.screeningProviderConnected === 'boolean'
      ? raw.screeningProviderConnected
      : true

  const parsedCases: KybCaseRecord[] = []
  for (const item of raw.cases) {
    const parsed = parseSingleKybCasePayload(item, {
      forceScreeningDisconnected: !screeningProviderConnected,
      defaultScreeningConnected: screeningProviderConnected,
    })
    if (!parsed) return { ok: false }
    parsedCases.push(parsed)
  }

  return {
    ok: true,
    snapshot: {
      canWrite,
      screeningProviderConnected,
      cases: parsedCases,
      ...(isRecord(raw.bucketCounts)
        ? {
            bucketCounts: {
              PENDING: Number(raw.bucketCounts.PENDING) || 0,
              NEEDS_INFO: Number(raw.bucketCounts.NEEDS_INFO) || 0,
              RESOLVED: Number(raw.bucketCounts.RESOLVED) || 0,
            },
          }
        : {}),
    },
  }
}

export function parseKybConflictResponsePayload(input: {
  readonly rawResponse: unknown
  readonly loadedBaseCase: KybCaseRecord
  readonly localDraft: KybLocalDraft
  readonly expectedVersion: number
  readonly nowMs: number
  readonly forceScreeningDisconnected?: boolean
}): KybVersionConflictState {
  const rawObj = isRecord(input.rawResponse) ? input.rawResponse : {}
  const candidateRaw = rawObj.latestCase ?? rawObj.serverCase ?? rawObj.currentCase
  const parsedLatest = parseSingleKybCasePayload(candidateRaw, {
    forceScreeningDisconnected: input.forceScreeningDisconnected,
    defaultScreeningConnected: input.loadedBaseCase.screeningSummary.screeningProviderConnected,
  })

  const fallbackVersion =
    typeof rawObj.latestVersion === 'number' && Number.isInteger(rawObj.latestVersion) && rawObj.latestVersion > input.expectedVersion
      ? rawObj.latestVersion
      : input.expectedVersion + 1

  const latestCase: KybCaseRecord = parsedLatest ?? {
    ...input.loadedBaseCase,
    version: fallbackVersion,
    updatedAtUtc8: formatMalaysiaDateTime(input.nowMs),
  }

  return {
    expectedVersion: input.expectedVersion,
    latestVersion: latestCase.version,
    baseCase: input.loadedBaseCase,
    latestCase,
    localDraft: input.localDraft,
    diffRows: computeKybCaseVersionDiff(input.loadedBaseCase, latestCase),
    detectedAtUtc8: formatMalaysiaDateTime(input.nowMs),
  }
}

export function createDefaultKybReviewSnapshot(options?: { readonly currentRole?: string; readonly screeningProviderConnected?: boolean }): KybReviewSnapshot {
  const screeningProviderConnected = options?.screeningProviderConnected ?? true
  const roleCanWrite = options?.currentRole ? canRoleMutateKybReview(options.currentRole) : true

  const parsed = parseKybSnapshotPayload(
    {
      canWrite: roleCanWrite,
      screeningProviderConnected,
      cases: [
        {
          caseId: 'c3300000-0000-4000-8000-000000000301',
          tenantId: 'b2200000-0000-4000-8000-000000000201',
          queueBucket: 'PENDING',
          lifecycleStatus: 'PENDING_REVIEW',
          riskLevel: 'medium',
          version: 2,
          caseLocked: false,
          entitySummary: {
            legalEntityName: 'Penang Precision Industrial Sdn Bhd',
            registrationJurisdiction: 'MY',
            registrationNumberMasked: '202401****99',
            incorporationYear: '2024',
            industryCategory: 'Industrial Machinery',
          },
          beneficialOwnerSummary: {
            uboCount: 2,
            ownershipBreakdownSummary: '2 beneficial owners declared (60% / 40%)',
            controlStructureSummary: 'Direct equity holding verified via registry summary',
          },
          screeningSummary: {
            screeningProviderConnected,
            hitSummary: screeningProviderConnected ? 'Clear on primary entity; secondary namesake cleared' : 'UNCONNECTED',
            lastScreenedAt: '2026-12-16T05:10:00.000Z',
          },
          requestedSupplements: [],
          lastReviewerLabel: 'Lin Ops',
          lastDecisionReason: 'Initial exception triage queued for manual verification',
          updatedAt: '2026-12-16T05:30:00.000Z',
        },
        {
          caseId: 'c3300000-0000-4000-8000-000000000302',
          tenantId: 'b2200000-0000-4000-8000-000000000202',
          queueBucket: 'PENDING',
          lifecycleStatus: 'PENDING_REVIEW',
          riskLevel: 'high',
          version: 1,
          caseLocked: false,
          entitySummary: {
            legalEntityName: 'Johor Crossborder Logistics Hub Sdn Bhd',
            registrationJurisdiction: 'MY',
            registrationNumberMasked: '202301****45',
            incorporationYear: '2023',
            industryCategory: 'Cross-border Freight & Warehousing',
          },
          beneficialOwnerSummary: {
            uboCount: 3,
            ownershipBreakdownSummary: '3 beneficial owners declared (45% / 30% / 25%)',
            controlStructureSummary: 'Multi-layer holding company requiring cross-jurisdiction screening',
          },
          screeningSummary: {
            screeningProviderConnected,
            hitSummary: screeningProviderConnected ? '1 potential watchlist fuzzy match under review' : 'UNCONNECTED',
            lastScreenedAt: '2026-12-16T06:00:00.000Z',
          },
          requestedSupplements: [],
          lastReviewerLabel: 'System Triage',
          lastDecisionReason: 'Elevated cross-border payout risk tier triggered manual review',
          updatedAt: '2026-12-16T06:05:00.000Z',
        },
        {
          caseId: 'c3300000-0000-4000-8000-000000000303',
          tenantId: 'b2200000-0000-4000-8000-000000000203',
          queueBucket: 'NEEDS_INFO',
          lifecycleStatus: 'MORE_INFO_REQUESTED',
          riskLevel: 'low',
          version: 3,
          caseLocked: false,
          entitySummary: {
            legalEntityName: 'Selangor Smart Lighting Mfg Sdn Bhd',
            registrationJurisdiction: 'MY',
            registrationNumberMasked: '202201****18',
            incorporationYear: '2022',
            industryCategory: 'Commercial LED Fixtures',
          },
          beneficialOwnerSummary: {
            uboCount: 1,
            ownershipBreakdownSummary: '1 sole beneficial owner declared (100%)',
            controlStructureSummary: 'Direct individual ownership',
          },
          screeningSummary: {
            screeningProviderConnected,
            hitSummary: screeningProviderConnected ? '0 sanctions or watchlist hits' : 'UNCONNECTED',
            lastScreenedAt: '2026-12-15T09:00:00.000Z',
          },
          requestedSupplements: ['ADDRESS_UTILITY_STATEMENT'],
          lastReviewerLabel: 'Tan Reviewer',
          lastDecisionReason: 'Awaiting recent factory utility statement for operating address verification',
          updatedAt: '2026-12-15T09:20:00.000Z',
        },
        {
          caseId: 'c3300000-0000-4000-8000-000000000304',
          tenantId: 'b2200000-0000-4000-8000-000000000201',
          queueBucket: 'RESOLVED',
          lifecycleStatus: 'APPROVED',
          riskLevel: 'low',
          version: 4,
          caseLocked: false,
          entitySummary: {
            legalEntityName: 'Melaka Export Packaging Co Sdn Bhd',
            registrationJurisdiction: 'MY',
            registrationNumberMasked: '202101****63',
            incorporationYear: '2021',
            industryCategory: 'Packaging Materials',
          },
          beneficialOwnerSummary: {
            uboCount: 2,
            ownershipBreakdownSummary: '2 beneficial owners declared (50% / 50%)',
            controlStructureSummary: 'Verified equal partnership',
          },
          screeningSummary: {
            screeningProviderConnected,
            hitSummary: screeningProviderConnected ? '0 sanctions hits verified' : 'UNCONNECTED',
            lastScreenedAt: '2026-12-14T03:00:00.000Z',
          },
          requestedSupplements: [],
          lastReviewerLabel: 'Wong Lead',
          lastDecisionReason: 'Registry extract and beneficial owner summaries verified clean',
          updatedAt: '2026-12-14T03:30:00.000Z',
        },
      ],
    },
    {
      currentRole: options?.currentRole,
      forceScreeningDisconnected: !screeningProviderConnected,
    },
  )

  if (!parsed.ok) {
    return { canWrite: roleCanWrite, screeningProviderConnected, cases: [] }
  }
  return parsed.snapshot
}

/** Puts a re-read case in place of the loaded one and moves it between the tab totals. */
export function replaceKybSnapshotCase(snapshot: KybReviewSnapshot, next: KybCaseRecord): KybReviewSnapshot {
  const previous = snapshot.cases.find((item) => item.caseSafeKey === next.caseSafeKey)
  const counts = snapshot.bucketCounts
  return {
    ...snapshot,
    cases: snapshot.cases.map((item) => (item.caseSafeKey === next.caseSafeKey ? next : item)),
    ...(counts && previous && previous.queueBucket !== next.queueBucket
      ? {
          bucketCounts: {
            ...counts,
            [previous.queueBucket]: Math.max(0, counts[previous.queueBucket] - 1),
            [next.queueBucket]: counts[next.queueBucket] + 1,
          },
        }
      : {}),
  }
}
