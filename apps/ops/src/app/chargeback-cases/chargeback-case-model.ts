// 平台运营台拒付专案举证与收款限制复核纯领域模型（纯净 RSC/共享边界，严禁添加 use client）：
// - 三项法定核心举证清单（形式发票 proforma_invoice、买卖双方沟通记录 communication_log、物流妥投签收凭证 delivery_receipt）与动态缺项诊断；
// - 专案全生命周期状态流转与举证截止时间（nowMs > evidenceDeadlineMs）硬性阻断（deadline_passed）；
// - 同一外部 disputeId 渠道回调幂等归并至原专案（绝不新建重复专案，仅累加 deduplicatedCallbackCount 与时间线回执）；
// - 商户收款限制处置双人异体复核（发起人自审拒绝报 self_review_forbidden）与 REVIEWER 审计角色只读硬保护；
// - 全链路无损 BigInt 整数最小货币单位核算、马来西亚时区（Asia/Kuala_Lumpur UTC+8）格式化与 36 位内部 UUID 全量脱敏。

import { currencyExponent } from '@platform/core'
import { isRefUuid, toMerchantRef } from '@/app/merchant-ref'
import type zhMessages from './messages.zh-CN.json'

export type ChargebackMessages = typeof zhMessages

export const CHARGEBACK_CASES_SNAPSHOT_ENDPOINT = '/api/ops/chargeback-cases'

export const REQUIRED_CHARGEBACK_EVIDENCE_TYPES = ['proforma_invoice', 'communication_log', 'delivery_receipt'] as const
export type ChargebackEvidenceType = (typeof REQUIRED_CHARGEBACK_EVIDENCE_TYPES)[number]

export type EvidenceItemStatus = 'READY' | 'MISSING'
export type ChargebackCurrency = 'USD' | 'MYR'

export type ChargebackCaseStatus =
  | 'EVIDENCE_INCOMPLETE'
  | 'EVIDENCE_READY'
  | 'UNDER_INSTITUTION_REVIEW'
  | 'ADJUDICATED_MERCHANT_WON'
  | 'ADJUDICATED_MERCHANT_LOST'

export type AdjudicationOutcome = 'MERCHANT_WON' | 'MERCHANT_LOST'
export type PayoutRestrictionDecision = 'MAINTAIN_RESTRICTION' | 'CONDITIONAL_RESTORE_CAP'
export type PayoutRestrictionStatus = 'RESTRICTED' | 'CONDITIONALLY_RESTORED'
export type OpsChargebackViewState = 'loading' | 'empty' | 'error' | 'not_connected' | 'forbidden'
export type ShortRefPrefix = 'CBC' | 'TNT' | 'STF' | 'AUD' | 'RCP' | 'CBK' | 'REV'

export type ChargebackErrorCode =
  | 'deadline_passed'
  | 'self_review_forbidden'
  | 'forbidden_readonly_role'
  | 'evidence_incomplete'
  | 'case_not_found'
  | 'case_already_submitted'
  | 'case_not_under_review'
  | 'reason_too_short'
  | 'reason_too_long'
  | 'raw_uuid_forbidden'
  | 'invalid_cap_amount'
  | 'no_pending_review'
  | 'evidence_summary_too_short'

export const MIN_CHARGEBACK_REASON_LENGTH = 4
export const MAX_CHARGEBACK_REASON_LENGTH = 2000
export const KUALA_LUMPUR_OFFSET_MS = 8 * 60 * 60 * 1000

const RAW_UUID_SINGLE_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const RAW_UUID_GLOBAL_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const UNSIGNED_INTEGER_RE = /^\d+$/
const DECIMAL_MAJOR_RE = /^(\d+)(?:\.(\d{1,2}))?$/

const READONLY_STAFF_ROLES = new Set<string>(['REVIEWER', 'OPS_READONLY', 'OPS_SUPPORT', 'SUPPORT', 'VIEWER'])

export interface ChargebackEvidenceEntry {
  readonly evidenceType: ChargebackEvidenceType
  readonly status: EvidenceItemStatus
  readonly documentRef: string | null
  readonly summary: string | null
  readonly updatedAtUtc8: string | null
}

export interface DiagnosedEvidenceItem {
  readonly evidenceType: ChargebackEvidenceType
  readonly status: EvidenceItemStatus
  readonly isReady: boolean
  readonly documentRef: string | null
  readonly summary: string | null
  readonly updatedAtUtc8: string | null
}

export interface EvidenceChecklistDiagnosis {
  readonly allReady: boolean
  readonly readyCount: number
  readonly totalRequired: 3
  readonly items: readonly DiagnosedEvidenceItem[]
  readonly missingTypes: readonly ChargebackEvidenceType[]
  readonly diagnosisText: string
}

export interface DisputeCallbackRecord {
  readonly callbackRef: string
  readonly externalEventId: string
  readonly disputeId: string
  readonly kind: 'INITIAL_INGESTED' | 'DUPLICATE_MERGED' | 'INSTITUTION_RULING'
  readonly receivedAtUtc8: string
  readonly sandboxMode: boolean
  readonly note: string
}

export interface PendingPayoutRestrictionReview {
  readonly reviewRef: string
  readonly auditRef: string
  readonly decision: PayoutRestrictionDecision
  readonly capAmountMinor: bigint | null
  readonly initiatorStaffId: string
  readonly initiatorShortRef: string
  readonly reason: string
  readonly requestedAtUtc8: string
}

export interface ChargebackActionReceipt {
  readonly receiptRef: string
  readonly auditRef: string
  readonly caseSafeKey: string
  readonly caseShortRef: string
  readonly disputeId: string
  readonly tenantShortRef: string
  readonly tenantName: string
  readonly receiptKind: 'EVIDENCE_SUBMITTED' | 'INSTITUTION_ADJUDICATED' | 'PAYOUT_RESTRICTION_REVIEWED' | 'CALLBACK_DEDUPLICATED'
  readonly sandboxMode: boolean
  readonly currency: ChargebackCurrency
  readonly amountDisplay: string
  readonly outcomeCode: string
  readonly operatorShortRef: string
  readonly reviewerShortRef: string | null
  readonly createdAtUtc8: string
}

export interface ChargebackCaseRecord {
  readonly rawCaseId: string
  readonly safeKey: string
  readonly shortRef: string
  readonly disputeId: string
  readonly rawTenantId: string
  readonly tenantShortRef: string
  readonly tenantName: string
  readonly channelCode: string
  readonly reasonCode: string
  readonly currency: ChargebackCurrency
  readonly amountMinor: bigint
  readonly evidenceDeadlineMs: number
  readonly evidenceDeadlineUtc8: string
  readonly status: ChargebackCaseStatus
  readonly evidenceChecklist: readonly ChargebackEvidenceEntry[]
  readonly deduplicatedCallbackCount: number
  readonly callbackTimeline: readonly DisputeCallbackRecord[]
  readonly payoutRestrictionStatus: PayoutRestrictionStatus
  readonly restoredDailyCapMinor: bigint | null
  readonly pendingPayoutReview: PendingPayoutRestrictionReview | null
  readonly institutionCaseRef: string | null
  readonly createdAtUtc8: string
  readonly updatedAtUtc8: string
}

export interface ChargebackCasesSnapshot {
  readonly canWrite: boolean
  readonly sandboxMode: boolean
  readonly cases: readonly ChargebackCaseRecord[]
  readonly receipts: readonly ChargebackActionReceipt[]
}

export interface ChargebackFilterParams {
  readonly statusFilter: 'ALL' | ChargebackCaseStatus
  readonly keyword: string
}

let refSequence = 0

function pad2(num: number): string {
  return String(num).padStart(2, '0')
}

export function nextTimestampedRef(prefix: 'AUD' | 'RCP' | 'CBK' | 'REV' | 'INS', nowMs: number): string {
  refSequence = (refSequence + 1) % 10_000
  const shifted = new Date(nowMs + KUALA_LUMPUR_OFFSET_MS)
  const ymd = `${shifted.getUTCFullYear()}${pad2(shifted.getUTCMonth() + 1)}${pad2(shifted.getUTCDate())}`
  return `${prefix}-${ymd}-${String(refSequence).padStart(4, '0')}`
}

function fnv1aHash36(input: string): string {
  let hash = 2166136261
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(-6)
}

export function containsRawUuid(value: string): boolean {
  return RAW_UUID_SINGLE_RE.test(value)
}

export function toShortEntityRef(rawId: string, prefix: ShortRefPrefix = 'CBC'): string {
  const normalized = rawId.trim()
  if (prefix === 'TNT' && isRefUuid(normalized)) return toMerchantRef(normalized, 'TNT')
  if (!normalized) return `${prefix}-000000`
  return `${prefix}-${fnv1aHash36(normalized)}`
}

export function toDomSafeKey(rawId: string, prefix = 'cbc'): string {
  return `${prefix}-${fnv1aHash36(rawId.trim()).toLowerCase()}`
}

export function scrubRawUuids(value: string, prefix: 'CBC' | 'TNT' | 'STF' = 'CBC'): string {
  return value.replace(RAW_UUID_GLOBAL_RE, (matched) => toShortEntityRef(matched, prefix))
}

export function formatMalaysiaDateTime(isoOrMs: string | number): string {
  const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs)
  if (!Number.isFinite(ms)) return '-'
  const shifted = new Date(ms + KUALA_LUMPUR_OFFSET_MS)
  const datePart = `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`
  const timePart = `${pad2(shifted.getUTCHours())}:${pad2(shifted.getUTCMinutes())}:${pad2(shifted.getUTCSeconds())}`
  return `${datePart} ${timePart} UTC+8`
}

function addThousandCommas(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

export function parseMinorBigInt(raw: bigint | string | number): bigint | null {
  if (typeof raw === 'bigint') {
    return raw >= 0n ? raw : null
  }
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw < 0) return null
    return BigInt(raw)
  }
  const trimmed = raw.trim()
  if (!UNSIGNED_INTEGER_RE.test(trimmed)) return null
  return BigInt(trimmed)
}

export function parseMajorToMinorBigInt(rawMajor: string): bigint | null {
  const trimmed = rawMajor.trim()
  if (!trimmed) return null
  const match = DECIMAL_MAJOR_RE.exec(trimmed)
  if (!match) return null
  const wholePart = match[1] ?? '0'
  const fracPart = (match[2] ?? '').padEnd(2, '0')
  return BigInt(wholePart) * 100n + BigInt(fracPart)
}

export function formatMinorCurrencyAmount(amountMinor: bigint, currency: string): string {
  const exponent = currencyExponent(currency)
  const isNegative = amountMinor < 0n
  const absVal = isNegative ? -amountMinor : amountMinor
  const scale = 10n ** BigInt(exponent)
  const formattedWhole = addThousandCommas((absVal / scale).toString())
  const fraction = exponent === 0 ? '' : `.${(absVal % scale).toString().padStart(exponent, '0')}`
  return `${isNegative ? '-' : ''}${currency} ${formattedWhole}${fraction}`
}

export function canRoleMutateChargebackCases(role: string): boolean {
  const normalized = role.trim().toUpperCase()
  if (!normalized) return false
  return !READONLY_STAFF_ROLES.has(normalized)
}

export function classifyHttpFailureStatus(status: number): 'not_connected' | 'forbidden' | 'error' {
  if (status === 404 || status === 501) return 'not_connected'
  if (status === 403) return 'forbidden'
  return 'error'
}

export function parseExplicitChargebackViewState(raw?: string | string[]): OpsChargebackViewState | null {
  const value = Array.isArray(raw) ? raw[0] : raw
  if (value === 'loading' || value === 'empty' || value === 'error' || value === 'not_connected' || value === 'forbidden') {
    return value
  }
  return null
}

export function isCaseDeadlinePassed(caseItem: Pick<ChargebackCaseRecord, 'evidenceDeadlineMs'>, nowMs: number): boolean {
  return nowMs > caseItem.evidenceDeadlineMs
}

export function isCaseSubmissionLocked(caseItem: Pick<ChargebackCaseRecord, 'evidenceDeadlineMs' | 'status'>, nowMs: number): boolean {
  if (isCaseDeadlinePassed(caseItem, nowMs)) return true
  return caseItem.status === 'UNDER_INSTITUTION_REVIEW' || caseItem.status === 'ADJUDICATED_MERCHANT_WON' || caseItem.status === 'ADJUDICATED_MERCHANT_LOST'
}

export function diagnoseChargebackEvidenceChecklist(checklist: readonly ChargebackEvidenceEntry[], copy: ChargebackMessages): EvidenceChecklistDiagnosis {
  const byType = new Map<ChargebackEvidenceType, ChargebackEvidenceEntry>()
  for (const item of checklist) {
    byType.set(item.evidenceType, item)
  }

  const items: DiagnosedEvidenceItem[] = []
  const missingTypes: ChargebackEvidenceType[] = []
  let readyCount = 0

  for (const reqType of REQUIRED_CHARGEBACK_EVIDENCE_TYPES) {
    const found = byType.get(reqType)
    const isReady = found?.status === 'READY'
    if (isReady) {
      readyCount += 1
    } else {
      missingTypes.push(reqType)
    }
    items.push({
      evidenceType: reqType,
      status: isReady ? 'READY' : 'MISSING',
      isReady,
      documentRef: found?.documentRef ?? null,
      summary: found?.summary ?? null,
      updatedAtUtc8: found?.updatedAtUtc8 ?? null,
    })
  }

  const allReady = missingTypes.length === 0
  const diagnosisText = allReady
    ? copy.evidence.allReadySummary
    : `${copy.evidence.missingPrefix}${missingTypes.map((t) => copy.evidence.missingShortNames[t]).join(copy.evidence.missingSeparator)}`

  return {
    allReady,
    readyCount,
    totalRequired: 3,
    items,
    missingTypes,
    diagnosisText,
  }
}

export function attachChargebackEvidenceItem(
  snapshot: ChargebackCasesSnapshot,
  input: {
    readonly caseSafeKey: string
    readonly evidenceType: ChargebackEvidenceType
    readonly documentRef: string
    readonly summary: string
    readonly actorStaffId: string
    readonly actorRole: string
    readonly nowMs: number
  },
):
  | { readonly ok: true; readonly snapshot: ChargebackCasesSnapshot; readonly updatedCase: ChargebackCaseRecord }
  | { readonly ok: false; readonly errorCode: ChargebackErrorCode } {
  if (!canRoleMutateChargebackCases(input.actorRole) || !snapshot.canWrite) {
    return { ok: false, errorCode: 'forbidden_readonly_role' }
  }
  const target = snapshot.cases.find((item) => item.safeKey === input.caseSafeKey)
  if (!target) {
    return { ok: false, errorCode: 'case_not_found' }
  }
  if (target.status === 'UNDER_INSTITUTION_REVIEW' || target.status === 'ADJUDICATED_MERCHANT_WON' || target.status === 'ADJUDICATED_MERCHANT_LOST') {
    return { ok: false, errorCode: 'case_already_submitted' }
  }
  if (isCaseDeadlinePassed(target, input.nowMs)) {
    return { ok: false, errorCode: 'deadline_passed' }
  }

  const cleanDocRef = input.documentRef.trim()
  const cleanSummary = input.summary.trim()
  if (cleanDocRef.length < 2 || cleanSummary.length < MIN_CHARGEBACK_REASON_LENGTH) {
    return { ok: false, errorCode: 'evidence_summary_too_short' }
  }
  if (cleanSummary.length > MAX_CHARGEBACK_REASON_LENGTH) {
    return { ok: false, errorCode: 'reason_too_long' }
  }
  if (containsRawUuid(cleanDocRef) || containsRawUuid(cleanSummary)) {
    return { ok: false, errorCode: 'raw_uuid_forbidden' }
  }

  const nowUtc8 = formatMalaysiaDateTime(input.nowMs)
  const existingMap = new Map<ChargebackEvidenceType, ChargebackEvidenceEntry>()
  for (const entry of target.evidenceChecklist) {
    existingMap.set(entry.evidenceType, entry)
  }
  existingMap.set(input.evidenceType, {
    evidenceType: input.evidenceType,
    status: 'READY',
    documentRef: cleanDocRef,
    summary: cleanSummary,
    updatedAtUtc8: nowUtc8,
  })

  const nextChecklist: ChargebackEvidenceEntry[] = REQUIRED_CHARGEBACK_EVIDENCE_TYPES.map((reqType) => {
    const found = existingMap.get(reqType)
    return (
      found ?? {
        evidenceType: reqType,
        status: 'MISSING',
        documentRef: null,
        summary: null,
        updatedAtUtc8: null,
      }
    )
  })

  const allReady = nextChecklist.every((entry) => entry.status === 'READY')
  const updatedCase: ChargebackCaseRecord = {
    ...target,
    evidenceChecklist: nextChecklist,
    status: allReady ? 'EVIDENCE_READY' : 'EVIDENCE_INCOMPLETE',
    updatedAtUtc8: nowUtc8,
  }

  return {
    ok: true,
    updatedCase,
    snapshot: {
      ...snapshot,
      cases: snapshot.cases.map((item) => (item.safeKey === target.safeKey ? updatedCase : item)),
    },
  }
}

export function submitChargebackEvidencePackage(
  snapshot: ChargebackCasesSnapshot,
  input: {
    readonly caseSafeKey: string
    readonly actorStaffId: string
    readonly actorRole: string
    readonly nowMs: number
  },
):
  | {
      readonly ok: true
      readonly snapshot: ChargebackCasesSnapshot
      readonly updatedCase: ChargebackCaseRecord
      readonly receipt: ChargebackActionReceipt
    }
  | {
      readonly ok: false
      readonly errorCode: ChargebackErrorCode
      readonly missingTypes?: readonly ChargebackEvidenceType[]
    } {
  if (!canRoleMutateChargebackCases(input.actorRole) || !snapshot.canWrite) {
    return { ok: false, errorCode: 'forbidden_readonly_role' }
  }
  const target = snapshot.cases.find((item) => item.safeKey === input.caseSafeKey)
  if (!target) {
    return { ok: false, errorCode: 'case_not_found' }
  }
  if (target.status === 'UNDER_INSTITUTION_REVIEW' || target.status === 'ADJUDICATED_MERCHANT_WON' || target.status === 'ADJUDICATED_MERCHANT_LOST') {
    return { ok: false, errorCode: 'case_already_submitted' }
  }
  if (isCaseDeadlinePassed(target, input.nowMs)) {
    return { ok: false, errorCode: 'deadline_passed' }
  }

  const readySet = new Set<ChargebackEvidenceType>()
  for (const item of target.evidenceChecklist) {
    if (item.status === 'READY') readySet.add(item.evidenceType)
  }
  const missingTypes = REQUIRED_CHARGEBACK_EVIDENCE_TYPES.filter((reqType) => !readySet.has(reqType))
  if (missingTypes.length > 0) {
    return { ok: false, errorCode: 'evidence_incomplete', missingTypes }
  }

  const nowUtc8 = formatMalaysiaDateTime(input.nowMs)
  const institutionRef = nextTimestampedRef('INS', input.nowMs)
  const updatedCase: ChargebackCaseRecord = {
    ...target,
    status: 'UNDER_INSTITUTION_REVIEW',
    institutionCaseRef: institutionRef,
    updatedAtUtc8: nowUtc8,
  }

  const receipt: ChargebackActionReceipt = {
    receiptRef: nextTimestampedRef('RCP', input.nowMs),
    auditRef: nextTimestampedRef('AUD', input.nowMs),
    caseSafeKey: target.safeKey,
    caseShortRef: target.shortRef,
    disputeId: target.disputeId,
    tenantShortRef: target.tenantShortRef,
    tenantName: target.tenantName,
    receiptKind: 'EVIDENCE_SUBMITTED',
    sandboxMode: snapshot.sandboxMode,
    currency: target.currency,
    amountDisplay: formatMinorCurrencyAmount(target.amountMinor, target.currency),
    outcomeCode: 'UNDER_INSTITUTION_REVIEW',
    operatorShortRef: toShortEntityRef(input.actorStaffId, 'STF'),
    reviewerShortRef: null,
    createdAtUtc8: nowUtc8,
  }

  return {
    ok: true,
    updatedCase,
    receipt,
    snapshot: {
      ...snapshot,
      cases: snapshot.cases.map((item) => (item.safeKey === target.safeKey ? updatedCase : item)),
      receipts: [receipt, ...snapshot.receipts],
    },
  }
}

export function recordInstitutionAdjudication(
  snapshot: ChargebackCasesSnapshot,
  input: {
    readonly caseSafeKey: string
    readonly outcome: AdjudicationOutcome
    readonly actorStaffId: string
    readonly actorRole: string
    readonly nowMs: number
    readonly externalEventId?: string
  },
):
  | {
      readonly ok: true
      readonly snapshot: ChargebackCasesSnapshot
      readonly updatedCase: ChargebackCaseRecord
      readonly receipt: ChargebackActionReceipt
    }
  | { readonly ok: false; readonly errorCode: ChargebackErrorCode } {
  if (!canRoleMutateChargebackCases(input.actorRole) || !snapshot.canWrite) {
    return { ok: false, errorCode: 'forbidden_readonly_role' }
  }
  const target = snapshot.cases.find((item) => item.safeKey === input.caseSafeKey)
  if (!target) {
    return { ok: false, errorCode: 'case_not_found' }
  }
  if (target.status !== 'UNDER_INSTITUTION_REVIEW') {
    return { ok: false, errorCode: 'case_not_under_review' }
  }

  const nowUtc8 = formatMalaysiaDateTime(input.nowMs)
  const nextStatus: ChargebackCaseStatus = input.outcome === 'MERCHANT_WON' ? 'ADJUDICATED_MERCHANT_WON' : 'ADJUDICATED_MERCHANT_LOST'
  const rulingCallback: DisputeCallbackRecord = {
    callbackRef: nextTimestampedRef('CBK', input.nowMs),
    externalEventId: input.externalEventId?.trim() || `evt_ruling_${target.disputeId}`,
    disputeId: target.disputeId,
    kind: 'INSTITUTION_RULING',
    receivedAtUtc8: nowUtc8,
    sandboxMode: snapshot.sandboxMode,
    note: nextStatus,
  }

  const updatedCase: ChargebackCaseRecord = {
    ...target,
    status: nextStatus,
    callbackTimeline: [...target.callbackTimeline, rulingCallback],
    updatedAtUtc8: nowUtc8,
  }

  const receipt: ChargebackActionReceipt = {
    receiptRef: nextTimestampedRef('RCP', input.nowMs),
    auditRef: nextTimestampedRef('AUD', input.nowMs),
    caseSafeKey: target.safeKey,
    caseShortRef: target.shortRef,
    disputeId: target.disputeId,
    tenantShortRef: target.tenantShortRef,
    tenantName: target.tenantName,
    receiptKind: 'INSTITUTION_ADJUDICATED',
    sandboxMode: snapshot.sandboxMode,
    currency: target.currency,
    amountDisplay: formatMinorCurrencyAmount(target.amountMinor, target.currency),
    outcomeCode: nextStatus,
    operatorShortRef: toShortEntityRef(input.actorStaffId, 'STF'),
    reviewerShortRef: null,
    createdAtUtc8: nowUtc8,
  }

  return {
    ok: true,
    updatedCase,
    receipt,
    snapshot: {
      ...snapshot,
      cases: snapshot.cases.map((item) => (item.safeKey === target.safeKey ? updatedCase : item)),
      receipts: [receipt, ...snapshot.receipts],
    },
  }
}

export function ingestDisputeWebhookCallback(
  snapshot: ChargebackCasesSnapshot,
  input: {
    readonly disputeId: string
    readonly externalEventId: string
    readonly rawCaseId?: string
    readonly rawTenantId: string
    readonly tenantName: string
    readonly channelCode?: string
    readonly reasonCode?: string
    readonly currency: ChargebackCurrency
    readonly amountMinor: bigint
    readonly evidenceDeadlineMs: number
    readonly actorRole?: string
    readonly nowMs: number
    readonly initialReadyTypes?: readonly ChargebackEvidenceType[]
  },
):
  | {
      readonly ok: true
      readonly deduplicated: boolean
      readonly caseSafeKey: string
      readonly deduplicatedCallbackCount: number
      readonly totalCases: number
      readonly snapshot: ChargebackCasesSnapshot
      readonly receipt: ChargebackActionReceipt | null
    }
  | { readonly ok: false; readonly errorCode: ChargebackErrorCode } {
  if (input.actorRole !== undefined && (!canRoleMutateChargebackCases(input.actorRole) || !snapshot.canWrite)) {
    return { ok: false, errorCode: 'forbidden_readonly_role' }
  }

  const normalizedDisputeId = input.disputeId.trim()
  const nowUtc8 = formatMalaysiaDateTime(input.nowMs)
  const existing = snapshot.cases.find((item) => item.disputeId === normalizedDisputeId)

  if (existing) {
    const nextDedupCount = existing.deduplicatedCallbackCount + 1
    const dupCallback: DisputeCallbackRecord = {
      callbackRef: nextTimestampedRef('CBK', input.nowMs),
      externalEventId: input.externalEventId.trim() || `evt_dup_${nextDedupCount}`,
      disputeId: existing.disputeId,
      kind: 'DUPLICATE_MERGED',
      receivedAtUtc8: nowUtc8,
      sandboxMode: snapshot.sandboxMode,
      note: `DEDUPLICATED_RETRY_${nextDedupCount}`,
    }

    const updatedCase: ChargebackCaseRecord = {
      ...existing,
      deduplicatedCallbackCount: nextDedupCount,
      callbackTimeline: [...existing.callbackTimeline, dupCallback],
      updatedAtUtc8: nowUtc8,
    }

    const receipt: ChargebackActionReceipt = {
      receiptRef: nextTimestampedRef('RCP', input.nowMs),
      auditRef: nextTimestampedRef('AUD', input.nowMs),
      caseSafeKey: existing.safeKey,
      caseShortRef: existing.shortRef,
      disputeId: existing.disputeId,
      tenantShortRef: existing.tenantShortRef,
      tenantName: existing.tenantName,
      receiptKind: 'CALLBACK_DEDUPLICATED',
      sandboxMode: snapshot.sandboxMode,
      currency: existing.currency,
      amountDisplay: formatMinorCurrencyAmount(existing.amountMinor, existing.currency),
      outcomeCode: `DEDUP_COUNT_${nextDedupCount}`,
      operatorShortRef: 'CBC-SYSTEM',
      reviewerShortRef: null,
      createdAtUtc8: nowUtc8,
    }

    const nextSnapshot: ChargebackCasesSnapshot = {
      ...snapshot,
      cases: snapshot.cases.map((item) => (item.safeKey === existing.safeKey ? updatedCase : item)),
      receipts: [receipt, ...snapshot.receipts],
    }

    return {
      ok: true,
      deduplicated: true,
      caseSafeKey: existing.safeKey,
      deduplicatedCallbackCount: nextDedupCount,
      totalCases: nextSnapshot.cases.length,
      snapshot: nextSnapshot,
      receipt,
    }
  }

  const rawCaseId = input.rawCaseId?.trim() || `case-${normalizedDisputeId}`
  const readyTypes = new Set<ChargebackEvidenceType>(input.initialReadyTypes ?? [])
  const checklist: ChargebackEvidenceEntry[] = REQUIRED_CHARGEBACK_EVIDENCE_TYPES.map((reqType) =>
    readyTypes.has(reqType)
      ? {
          evidenceType: reqType,
          status: 'READY',
          documentRef: `AUTO-${reqType.toUpperCase()}`,
          summary: 'Initial channel attachment verified',
          updatedAtUtc8: nowUtc8,
        }
      : {
          evidenceType: reqType,
          status: 'MISSING',
          documentRef: null,
          summary: null,
          updatedAtUtc8: null,
        },
  )
  const allReady = checklist.every((entry) => entry.status === 'READY')
  const createdCase: ChargebackCaseRecord = {
    rawCaseId,
    safeKey: toDomSafeKey(rawCaseId),
    shortRef: toShortEntityRef(rawCaseId, 'CBC'),
    disputeId: normalizedDisputeId,
    rawTenantId: input.rawTenantId,
    tenantShortRef: toShortEntityRef(input.rawTenantId, 'TNT'),
    tenantName: scrubRawUuids(input.tenantName.trim(), 'TNT'),
    channelCode: input.channelCode?.trim() || 'CARD_ACQUIRER_GLOBAL',
    reasonCode: input.reasonCode?.trim() || 'PRODUCT_NOT_RECEIVED',
    currency: input.currency,
    amountMinor: input.amountMinor,
    evidenceDeadlineMs: input.evidenceDeadlineMs,
    evidenceDeadlineUtc8: formatMalaysiaDateTime(input.evidenceDeadlineMs),
    status: allReady ? 'EVIDENCE_READY' : 'EVIDENCE_INCOMPLETE',
    evidenceChecklist: checklist,
    deduplicatedCallbackCount: 0,
    callbackTimeline: [
      {
        callbackRef: nextTimestampedRef('CBK', input.nowMs),
        externalEventId: input.externalEventId.trim() || `evt_init_${normalizedDisputeId}`,
        disputeId: normalizedDisputeId,
        kind: 'INITIAL_INGESTED',
        receivedAtUtc8: nowUtc8,
        sandboxMode: snapshot.sandboxMode,
        note: 'CASE_OPENED',
      },
    ],
    payoutRestrictionStatus: 'RESTRICTED',
    restoredDailyCapMinor: null,
    pendingPayoutReview: null,
    institutionCaseRef: null,
    createdAtUtc8: nowUtc8,
    updatedAtUtc8: nowUtc8,
  }

  const nextSnapshot: ChargebackCasesSnapshot = {
    ...snapshot,
    cases: [...snapshot.cases, createdCase],
  }

  return {
    ok: true,
    deduplicated: false,
    caseSafeKey: createdCase.safeKey,
    deduplicatedCallbackCount: 0,
    totalCases: nextSnapshot.cases.length,
    snapshot: nextSnapshot,
    receipt: null,
  }
}

export function proposePayoutRestrictionReview(
  snapshot: ChargebackCasesSnapshot,
  input: {
    readonly caseSafeKey: string
    readonly decision: PayoutRestrictionDecision
    readonly capAmountMajor?: string
    readonly reason: string
    readonly initiatorStaffId: string
    readonly actorRole: string
    readonly nowMs: number
  },
):
  | {
      readonly ok: true
      readonly snapshot: ChargebackCasesSnapshot
      readonly updatedCase: ChargebackCaseRecord
      readonly pendingReview: PendingPayoutRestrictionReview
    }
  | { readonly ok: false; readonly errorCode: ChargebackErrorCode } {
  if (!canRoleMutateChargebackCases(input.actorRole) || !snapshot.canWrite) {
    return { ok: false, errorCode: 'forbidden_readonly_role' }
  }
  const target = snapshot.cases.find((item) => item.safeKey === input.caseSafeKey)
  if (!target) {
    return { ok: false, errorCode: 'case_not_found' }
  }

  const cleanReason = input.reason.trim()
  if (cleanReason.length < MIN_CHARGEBACK_REASON_LENGTH) {
    return { ok: false, errorCode: 'reason_too_short' }
  }
  if (cleanReason.length > MAX_CHARGEBACK_REASON_LENGTH) {
    return { ok: false, errorCode: 'reason_too_long' }
  }
  if (containsRawUuid(cleanReason)) {
    return { ok: false, errorCode: 'raw_uuid_forbidden' }
  }

  let capMinor: bigint | null = null
  if (input.decision === 'CONDITIONAL_RESTORE_CAP') {
    const parsedCap = parseMajorToMinorBigInt(input.capAmountMajor ?? '')
    if (parsedCap === null || parsedCap <= 0n) {
      return { ok: false, errorCode: 'invalid_cap_amount' }
    }
    capMinor = parsedCap
  }

  const nowUtc8 = formatMalaysiaDateTime(input.nowMs)
  const pendingReview: PendingPayoutRestrictionReview = {
    reviewRef: nextTimestampedRef('REV', input.nowMs),
    auditRef: nextTimestampedRef('AUD', input.nowMs),
    decision: input.decision,
    capAmountMinor: capMinor,
    initiatorStaffId: input.initiatorStaffId.trim(),
    initiatorShortRef: toShortEntityRef(input.initiatorStaffId, 'STF'),
    reason: cleanReason,
    requestedAtUtc8: nowUtc8,
  }

  const updatedCase: ChargebackCaseRecord = {
    ...target,
    pendingPayoutReview: pendingReview,
    updatedAtUtc8: nowUtc8,
  }

  return {
    ok: true,
    updatedCase,
    pendingReview,
    snapshot: {
      ...snapshot,
      cases: snapshot.cases.map((item) => (item.safeKey === target.safeKey ? updatedCase : item)),
    },
  }
}

export function confirmPayoutRestrictionReview(
  snapshot: ChargebackCasesSnapshot,
  input: {
    readonly caseSafeKey: string
    readonly reviewerStaffId: string
    readonly reviewerRole: string
    readonly reviewComment: string
    readonly nowMs: number
  },
):
  | {
      readonly ok: true
      readonly snapshot: ChargebackCasesSnapshot
      readonly updatedCase: ChargebackCaseRecord
      readonly receipt: ChargebackActionReceipt
    }
  | { readonly ok: false; readonly errorCode: ChargebackErrorCode } {
  if (!canRoleMutateChargebackCases(input.reviewerRole) || !snapshot.canWrite) {
    return { ok: false, errorCode: 'forbidden_readonly_role' }
  }
  const target = snapshot.cases.find((item) => item.safeKey === input.caseSafeKey)
  if (!target) {
    return { ok: false, errorCode: 'case_not_found' }
  }
  const pending = target.pendingPayoutReview
  if (!pending) {
    return { ok: false, errorCode: 'no_pending_review' }
  }

  if (input.reviewerStaffId.trim().toLowerCase() === pending.initiatorStaffId.trim().toLowerCase()) {
    return { ok: false, errorCode: 'self_review_forbidden' }
  }

  const cleanComment = input.reviewComment.trim()
  if (cleanComment.length < MIN_CHARGEBACK_REASON_LENGTH) {
    return { ok: false, errorCode: 'reason_too_short' }
  }
  if (cleanComment.length > MAX_CHARGEBACK_REASON_LENGTH) {
    return { ok: false, errorCode: 'reason_too_long' }
  }
  if (containsRawUuid(cleanComment)) {
    return { ok: false, errorCode: 'raw_uuid_forbidden' }
  }

  const nowUtc8 = formatMalaysiaDateTime(input.nowMs)
  const nextPayoutStatus: PayoutRestrictionStatus = pending.decision === 'CONDITIONAL_RESTORE_CAP' ? 'CONDITIONALLY_RESTORED' : 'RESTRICTED'
  const nextDailyCapMinor = pending.decision === 'CONDITIONAL_RESTORE_CAP' ? pending.capAmountMinor : null

  const updatedCase: ChargebackCaseRecord = {
    ...target,
    payoutRestrictionStatus: nextPayoutStatus,
    restoredDailyCapMinor: nextDailyCapMinor,
    pendingPayoutReview: null,
    updatedAtUtc8: nowUtc8,
  }

  const amountDisplay =
    nextDailyCapMinor !== null ? formatMinorCurrencyAmount(nextDailyCapMinor, target.currency) : formatMinorCurrencyAmount(target.amountMinor, target.currency)

  const receipt: ChargebackActionReceipt = {
    receiptRef: nextTimestampedRef('RCP', input.nowMs),
    auditRef: pending.auditRef,
    caseSafeKey: target.safeKey,
    caseShortRef: target.shortRef,
    disputeId: target.disputeId,
    tenantShortRef: target.tenantShortRef,
    tenantName: target.tenantName,
    receiptKind: 'PAYOUT_RESTRICTION_REVIEWED',
    sandboxMode: snapshot.sandboxMode,
    currency: target.currency,
    amountDisplay,
    outcomeCode: nextPayoutStatus,
    operatorShortRef: pending.initiatorShortRef,
    reviewerShortRef: toShortEntityRef(input.reviewerStaffId, 'STF'),
    createdAtUtc8: nowUtc8,
  }

  return {
    ok: true,
    updatedCase,
    receipt,
    snapshot: {
      ...snapshot,
      cases: snapshot.cases.map((item) => (item.safeKey === target.safeKey ? updatedCase : item)),
      receipts: [receipt, ...snapshot.receipts],
    },
  }
}

export function filterChargebackCases(cases: readonly ChargebackCaseRecord[], filters: ChargebackFilterParams): readonly ChargebackCaseRecord[] {
  const kw = filters.keyword.trim().toLowerCase()
  return cases.filter((item) => {
    if (filters.statusFilter !== 'ALL' && item.status !== filters.statusFilter) {
      return false
    }
    if (!kw) return true
    return (
      item.tenantName.toLowerCase().includes(kw) ||
      item.shortRef.toLowerCase().includes(kw) ||
      item.disputeId.toLowerCase().includes(kw) ||
      item.tenantShortRef.toLowerCase().includes(kw)
    )
  })
}
