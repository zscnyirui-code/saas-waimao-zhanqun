// 平台运营台钱包人工调账与计量对账纯领域模型（纯净 RSC 边界，严禁添加 use client）：
// - 全链路无损 BigInt 整数最小货币单位与配额计算（零浮点误差）；
// - 外部银行/支付流水号幂等防重拦截、冲正原流水关联与剩余可冲正余额校验；
// - 操作与复核原因 4–500 字强校验、双人复核自审拦截与 6 位 TOTP Step-up 核验；
// - 每日计量对账 |delta| > 1%（>100 bps）无截断交叉乘法告警、供应商报告未接入诚实态与第三方费用月表净额汇总；
// - 36 位内部 UUID 确定性脱敏与马来西亚时区（Asia/Kuala_Lumpur UTC+8）时间格式化。

import { isRefUuid, toMerchantRef } from '@/app/merchant-ref'
import { formatMicrosAmount } from '@/components/workbench/money'
import type zhMessages from './messages.zh-CN.json'

export type WalletMeteringMessages = typeof zhMessages

export const WALLET_METERING_SNAPSHOT_ENDPOINT = '/api/ops/wallet-metering'
export const WALLET_ADJUSTMENTS_ENDPOINT = '/api/ops/wallet-metering/adjustments'

export const WALLET_ADJUSTMENT_ACTIONS = ['MANUAL_CREDIT', 'REVERSAL', 'COMPENSATION_GRANT', 'FREE_QUOTA_CAP_ADJUST'] as const
export type WalletAdjustmentActionType = (typeof WALLET_ADJUSTMENT_ACTIONS)[number]

export type WalletCurrency = 'USD' | 'MYR' | 'SGD' | 'VND' | 'CNY'
export type LedgerEntryType = 'MANUAL_CREDIT' | 'USAGE_DEBIT' | 'COMPENSATION_GRANT' | 'REVERSAL' | 'REFUND_DEBIT'
export type OpsViewModeState = 'loading' | 'empty' | 'error' | 'not_connected' | 'forbidden'
export type RateLimitCalibrationStatus = 'CALIBRATED' | 'THROTTLED' | 'RECALIBRATION_NEEDED'
export type ReconciliationStatus = 'MATCHED' | 'VARIANCE_ALERT' | 'VARIANCE_ACKNOWLEDGED_NO_ADJUST' | 'ADJUSTMENT_INITIATED' | 'PROVIDER_UNCONNECTED'

export type ShortRefPrefix = 'TNT' | 'LDG' | 'REV' | 'REC' | 'AUD' | 'ACK' | 'STF' | 'WLT'

export type WalletValidationErrorCode =
  | 'TENANT_REQUIRED'
  | 'EXTERNAL_REF_REQUIRED'
  | 'DUPLICATE_EXTERNAL_REFERENCE'
  | 'ORIGINAL_ENTRY_REQUIRED'
  | 'REVERSAL_EXCEEDS_REMAINING'
  | 'REFUND_REVERSED_IN_PANEL'
  | 'AMOUNT_REQUIRED'
  | 'AMOUNT_INVALID_FORMAT'
  | 'AMOUNT_MUST_BE_POSITIVE'
  | 'QUOTA_REQUIRED'
  | 'QUOTA_INVALID_FORMAT'
  | 'REASON_TOO_SHORT'
  | 'REASON_TOO_LONG'
  | 'RAW_UUID_FORBIDDEN'
  | 'FORBIDDEN_READONLY_ROLE'
  | 'SELF_REVIEW_FORBIDDEN'
  | 'INVALID_TOTP_FORMAT'
  | 'TOTP_MISMATCH'
  | 'TOTP_LOCKED'
  | 'WRITE_REQUEST_FAILED'
  | 'CONFLICT'
  | 'INSUFFICIENT_BALANCE'
  | 'PARTIAL_REVERSAL_NOT_SUPPORTED'

export const VARIANCE_ALERT_THRESHOLD_BPS = 100n
export const MIN_OPERATION_REASON_LENGTH = 4
export const MAX_OPERATION_REASON_LENGTH = 500
export const KUALA_LUMPUR_OFFSET_MS = 8 * 60 * 60 * 1000

const RAW_UUID_SINGLE_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const RAW_UUID_GLOBAL_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const DECIMAL_MAJOR_RE = /^(\d+)(?:\.(\d+))?$/
const UNSIGNED_INTEGER_RE = /^\d+$/
const SIGNED_INTEGER_RE = /^-?\d+$/
const SIX_DIGIT_TOTP_RE = /^\d{6}$/

export interface TenantWalletAccount {
  readonly rawTenantId: string
  readonly safeKey: string
  readonly shortRef: string
  readonly tenantName: string
  readonly currency: WalletCurrency
  readonly balanceMinor: bigint
  readonly compensationBalanceMinor: bigint
  readonly freeQuotaCapUnits: bigint
  /** Set when the stored amount is finer than the minor unit */
  readonly balanceMicros?: bigint
}

export interface PostedLedgerEntry {
  readonly rawEntryId: string
  readonly safeKey: string
  readonly shortRef: string
  readonly tenantSafeKey: string
  readonly tenantShortRef: string
  readonly tenantName: string
  readonly entryType: LedgerEntryType
  readonly currency: WalletCurrency
  readonly amountMinor: bigint
  readonly remainingReversibleMinor: bigint
  readonly externalReferenceId: string | null
  readonly linkedOriginalShortRef: string | null
  readonly auditRef: string
  readonly createdAtUtc8: string
  /** Set when the stored amount is finer than the minor unit */
  readonly amountMicros?: bigint
  /** The same, while the entry can still be reversed */
  readonly remainingReversibleMicros?: bigint
}

export interface PendingWalletReviewItem {
  readonly reviewId: string
  /** 服务端待复核项的编号；只用于请求体，不显示。 */
  readonly rawReviewId?: string
  readonly auditRef: string
  readonly actionType: WalletAdjustmentActionType
  readonly tenantSafeKey: string
  readonly tenantShortRef: string
  readonly tenantName: string
  readonly currency: WalletCurrency
  readonly amountMinor: bigint
  readonly amountMicros?: bigint
  readonly quotaCapUnits: bigint | null
  readonly externalReferenceId: string | null
  readonly originalEntrySafeKey: string | null
  readonly originalEntryShortRef: string | null
  readonly initiatorStaffId: string
  readonly initiatorLabel: string
  readonly reason: string
  readonly requestedAtUtc8: string
}

export interface WalletExecutionReceipt {
  readonly receiptRef: string
  readonly auditRef: string
  readonly actionType: WalletAdjustmentActionType
  readonly tenantShortRef: string
  readonly tenantName: string
  readonly currency: WalletCurrency
  readonly amountDisplay: string
  readonly updatedBalanceDisplay: string
  readonly externalReferenceId: string | null
  readonly originalEntryShortRef: string | null
  readonly reviewerLabel: string
  readonly effectiveAtUtc8: string
}

export interface MeteringReconciliationItem {
  readonly rawId: string
  readonly safeKey: string
  readonly shortRef: string
  readonly billingDate: string
  readonly periodMonth: string
  readonly tenantSafeKey: string
  readonly tenantShortRef: string
  readonly tenantName: string
  /** 供应商报告不分租户时为 true，没有可调账的对象。 */
  readonly platformWide?: boolean
  readonly providerCode: string
  readonly currency: WalletCurrency
  readonly costDailyMinor: bigint
  readonly providerUsageDailyMinor: bigint | null
  readonly providerConnected: boolean
  readonly deltaMinor: bigint | null
  readonly varianceBps: bigint | null
  readonly isVarianceAlert: boolean
  readonly status: ReconciliationStatus
  readonly ackAuditRef: string | null
  readonly ackReason: string | null
  readonly acknowledgedByLabel: string | null
  readonly acknowledgedAtUtc8: string | null
}

export interface ThirdPartyFeeMonthlyRow {
  readonly periodMonth: string
  readonly channelCode: string
  readonly currency: WalletCurrency
  readonly advancedMinor: bigint
  readonly recoveredMinor: bigint
  readonly netPendingMinor: bigint
  readonly recoveryRateBps: bigint | null
  readonly rateLimitCalibrationStatus: RateLimitCalibrationStatus
  readonly lastCalibratedAtUtc8: string
}

export interface WalletMeteringSnapshot {
  readonly canWrite: boolean
  /** What the server lets this role do (R-046); absent means everything canWrite covers */
  readonly canAcknowledge?: boolean
  readonly adjustActions?: readonly WalletAdjustmentActionType[]
  /** Roles held by some other staff member */
  readonly peerStaffRoles?: readonly string[]
  readonly providerConnected: boolean
  readonly tenants: readonly TenantWalletAccount[]
  readonly ledgerEntries: readonly PostedLedgerEntry[]
  readonly pendingReviews: readonly PendingWalletReviewItem[]
  readonly reconciliationItems: readonly MeteringReconciliationItem[]
  readonly monthlyFeeLedger: readonly ThirdPartyFeeMonthlyRow[]
}

export interface WalletMeteringFilterParams {
  readonly periodMonth: string
  readonly keyword: string
}

let idSequence = 0

function pad2(num: number): string {
  return String(num).padStart(2, '0')
}

function nextDailyRef(prefix: 'AUD' | 'WLT' | 'REV' | 'ACK', nowMs: number): string {
  idSequence = (idSequence + 1) % 10_000
  const shifted = new Date(nowMs + KUALA_LUMPUR_OFFSET_MS)
  const ymd = `${shifted.getUTCFullYear()}${pad2(shifted.getUTCMonth() + 1)}${pad2(shifted.getUTCDate())}`
  return `${prefix}-${ymd}-${String(idSequence).padStart(4, '0')}`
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

export function toShortEntityRef(rawId: string, prefix: ShortRefPrefix = 'WLT'): string {
  const normalized = rawId.trim()
  if (prefix === 'TNT' && isRefUuid(normalized)) return toMerchantRef(normalized, 'TNT')
  if (!normalized) return `${prefix}-000000`
  return `${prefix}-${fnv1aHash36(normalized)}`
}

export function toDomSafeKey(rawId: string, prefix = 'wm'): string {
  return `${prefix}-${fnv1aHash36(rawId.trim()).toLowerCase()}`
}

export function scrubRawUuids(value: string, prefix: ShortRefPrefix = 'WLT'): string {
  return value.replace(RAW_UUID_GLOBAL_RE, (matched) => toShortEntityRef(matched, prefix))
}

export function buildReconciliationAckEndpoint(itemSafeKeyOrId: string): string {
  return `/api/ops/wallet-metering/reconciliation/${encodeURIComponent(itemSafeKeyOrId)}/acknowledge`
}

export function buildSnapshotUrlWithFilters(filters: WalletMeteringFilterParams): string {
  const params = new URLSearchParams()
  const period = filters.periodMonth.trim()
  const kw = filters.keyword.trim()
  if (period && period !== 'ALL') params.set('periodMonth', period)
  if (kw) params.set('keyword', kw)
  const qs = params.toString()
  return qs ? `${WALLET_METERING_SNAPSHOT_ENDPOINT}?${qs}` : WALLET_METERING_SNAPSHOT_ENDPOINT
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

export function canRoleMutateWalletMetering(role: string): boolean {
  const normalized = role.trim().toUpperCase()
  if (!normalized) return false
  return !READONLY_ROLES.has(normalized)
}

export function classifyHttpFailureStatus(status: number): 'not_connected' | 'forbidden' | 'error' {
  if (status === 404 || status === 501) return 'not_connected'
  if (status === 403) return 'forbidden'
  return 'error'
}

export function parseExplicitWalletMeteringViewState(raw?: string | string[]): OpsViewModeState | null {
  const val = Array.isArray(raw) ? raw[0] : raw
  if (val === 'loading' || val === 'empty' || val === 'error' || val === 'not_connected' || val === 'forbidden') {
    return val
  }
  return null
}

/** The merchant app marks the payer field inside topup.note (`ref | payer:v1:name`); staff read the words, not the marker */
export function merchantNoteText(note: string, paidByLabel: string): string {
  return note.replace(' | payer:v1:', ` | ${paidByLabel}: `).replace(' | note:v1:', ' | ')
}

export function currencyDecimals(currency: WalletCurrency): number {
  return currency === 'VND' ? 0 : 2
}

/**
 * 无损字符串 -> BigInt 最小整数货币单位换算（完全不使用 parseFloat 或浮点乘法）。
 */
export function parseMajorDecimalToMinorBigInt(
  rawInput: string,
  decimals = 2,
):
  | { readonly ok: true; readonly minor: bigint }
  | { readonly ok: false; readonly errorCode: 'AMOUNT_REQUIRED' | 'AMOUNT_INVALID_FORMAT' | 'AMOUNT_MUST_BE_POSITIVE' } {
  const trimmed = rawInput.trim()
  if (trimmed === '') {
    return { ok: false, errorCode: 'AMOUNT_REQUIRED' }
  }
  const match = DECIMAL_MAJOR_RE.exec(trimmed)
  if (!match) {
    return { ok: false, errorCode: 'AMOUNT_INVALID_FORMAT' }
  }
  const wholePart = match[1] ?? '0'
  const fracPart = match[2] ?? ''
  if (fracPart.length > decimals) {
    return { ok: false, errorCode: 'AMOUNT_INVALID_FORMAT' }
  }
  const scale = 10n ** BigInt(decimals)
  const paddedFrac = fracPart.padEnd(decimals, '0')
  const minor = BigInt(wholePart) * scale + BigInt(paddedFrac || '0')
  if (minor <= 0n) {
    return { ok: false, errorCode: 'AMOUNT_MUST_BE_POSITIVE' }
  }
  return { ok: true, minor }
}

export function parseNonNegativeIntegerBigInt(
  rawInput: string,
): { readonly ok: true; readonly value: bigint } | { readonly ok: false; readonly errorCode: 'QUOTA_REQUIRED' | 'QUOTA_INVALID_FORMAT' } {
  const trimmed = rawInput.trim()
  if (trimmed === '') {
    return { ok: false, errorCode: 'QUOTA_REQUIRED' }
  }
  if (!UNSIGNED_INTEGER_RE.test(trimmed)) {
    return { ok: false, errorCode: 'QUOTA_INVALID_FORMAT' }
  }
  return { ok: true, value: BigInt(trimmed) }
}

export function formatIntegerBigInt(value: bigint): string {
  const isNeg = value < 0n
  const absStr = (isNeg ? -value : value).toString()
  const grouped = absStr.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return isNeg ? `-${grouped}` : grouped
}

export function formatMinorCurrency(minor: bigint, currency: WalletCurrency): string {
  const isNeg = minor < 0n
  const abs = isNeg ? -minor : minor
  const prefix = isNeg ? '-' : ''
  if (currencyDecimals(currency) === 0) return `${prefix}${currency} ${formatIntegerBigInt(abs)}`
  const whole = abs / 100n
  const cents = abs % 100n
  return `${prefix}${currency} ${formatIntegerBigInt(whole)}.${cents.toString().padStart(2, '0')}`
}

export function formatMinorToMajorInput(minor: bigint, currency: WalletCurrency = 'USD'): string {
  const abs = minor < 0n ? -minor : minor
  if (currencyDecimals(currency) === 0) return abs.toString()
  const whole = abs / 100n
  const cents = abs % 100n
  return `${whole.toString()}.${cents.toString().padStart(2, '0')}`
}

export function formatSignedBpsPercentage(bps: bigint): string {
  const isNeg = bps < 0n
  const abs = isNeg ? -bps : bps
  const pctWhole = abs / 100n
  const pctDec = abs % 100n
  const sign = isNeg ? '-' : bps > 0n ? '+' : ''
  return `${sign}${pctWhole.toString()}.${pctDec.toString().padStart(2, '0')}%`
}

export function normalizeExternalReferenceId(raw: string): string {
  return raw.trim().toUpperCase()
}

export function validateOperationReason(
  reason: string,
): { readonly ok: true; readonly trimmed: string } | { readonly ok: false; readonly errorCode: 'REASON_TOO_SHORT' | 'REASON_TOO_LONG' | 'RAW_UUID_FORBIDDEN' } {
  const trimmed = reason.trim()
  if (trimmed.length < MIN_OPERATION_REASON_LENGTH) {
    return { ok: false, errorCode: 'REASON_TOO_SHORT' }
  }
  if (trimmed.length > MAX_OPERATION_REASON_LENGTH) {
    return { ok: false, errorCode: 'REASON_TOO_LONG' }
  }
  if (containsRawUuid(trimmed)) {
    return { ok: false, errorCode: 'RAW_UUID_FORBIDDEN' }
  }
  return { ok: true, trimmed }
}

export function verifyStepUpTotpCode(
  totpCode: string,
  expectedTotpCode?: string,
): { readonly ok: true } | { readonly ok: false; readonly errorCode: 'INVALID_TOTP_FORMAT' | 'TOTP_MISMATCH' } {
  const trimmed = totpCode.trim()
  if (!SIX_DIGIT_TOTP_RE.test(trimmed)) {
    return { ok: false, errorCode: 'INVALID_TOTP_FORMAT' }
  }
  if (expectedTotpCode && trimmed !== expectedTotpCode.trim()) {
    return { ok: false, errorCode: 'TOTP_MISMATCH' }
  }
  return { ok: true }
}

export interface WalletAdjustmentDraftInput {
  readonly actorRole: string
  readonly actionType: WalletAdjustmentActionType
  readonly tenantSafeKey: string
  readonly amountMajor: string
  readonly quotaCapInput: string
  readonly externalReferenceId: string
  readonly originalEntrySafeKey: string
  readonly reason: string
}

export type ValidatedWalletAdjustmentDraft = {
  readonly actionType: WalletAdjustmentActionType
  readonly tenant: TenantWalletAccount
  readonly amountMinor: bigint
  /** Set when the amount typed is finer than the minor unit */
  readonly amountMicros?: bigint
  readonly quotaCapUnits: bigint | null
  readonly externalReferenceId: string | null
  readonly originalEntry: PostedLedgerEntry | null
  readonly reason: string
}

export type ValidateWalletDraftResult =
  | { readonly ok: true; readonly draft: ValidatedWalletAdjustmentDraft }
  | {
      readonly ok: false
      readonly errorCode: WalletValidationErrorCode
      readonly field: 'tenant' | 'externalReferenceId' | 'originalEntry' | 'amount' | 'quotaCap' | 'reason' | 'role'
      readonly existingEntryRef?: string
      readonly maxReversibleDisplay?: string
    }

/** Entries the general reversal offers: a refund is reversed in the refund panel. */
export function reversalCandidates(snapshot: Pick<WalletMeteringSnapshot, 'ledgerEntries'>, tenantSafeKey: string): PostedLedgerEntry[] {
  return snapshot.ledgerEntries.filter((entry) => entry.tenantSafeKey === tenantSafeKey && entry.entryType !== 'REVERSAL' && entry.entryType !== 'REFUND_DEBIT')
}

export function validateWalletAdjustmentDraft(
  input: WalletAdjustmentDraftInput,
  snapshot: Pick<WalletMeteringSnapshot, 'tenants' | 'ledgerEntries' | 'pendingReviews'>,
): ValidateWalletDraftResult {
  if (!canRoleMutateWalletMetering(input.actorRole)) {
    return { ok: false, errorCode: 'FORBIDDEN_READONLY_ROLE', field: 'role' }
  }

  const tenant = snapshot.tenants.find((t) => t.safeKey === input.tenantSafeKey)
  if (!tenant) {
    return { ok: false, errorCode: 'TENANT_REQUIRED', field: 'tenant' }
  }

  let externalRefClean: string | null = null
  let originalEntry: PostedLedgerEntry | null = null
  let amountMinor = 0n
  let amountMicros: bigint | undefined
  let quotaCapUnits: bigint | null = null

  if (input.actionType === 'MANUAL_CREDIT') {
    const trimmedExt = input.externalReferenceId.trim()
    if (!trimmedExt) {
      return { ok: false, errorCode: 'EXTERNAL_REF_REQUIRED', field: 'externalReferenceId' }
    }
    if (containsRawUuid(trimmedExt)) {
      return { ok: false, errorCode: 'RAW_UUID_FORBIDDEN', field: 'externalReferenceId' }
    }
    const normalizedTarget = normalizeExternalReferenceId(trimmedExt)
    const dupLedger = snapshot.ledgerEntries.find(
      (entry) => entry.externalReferenceId !== null && normalizeExternalReferenceId(entry.externalReferenceId) === normalizedTarget,
    )
    if (dupLedger) {
      return {
        ok: false,
        errorCode: 'DUPLICATE_EXTERNAL_REFERENCE',
        field: 'externalReferenceId',
        existingEntryRef: dupLedger.shortRef,
      }
    }
    const dupPending = snapshot.pendingReviews.find(
      (rev) => rev.externalReferenceId !== null && normalizeExternalReferenceId(rev.externalReferenceId) === normalizedTarget,
    )
    if (dupPending) {
      return {
        ok: false,
        errorCode: 'DUPLICATE_EXTERNAL_REFERENCE',
        field: 'externalReferenceId',
        existingEntryRef: dupPending.auditRef,
      }
    }
    externalRefClean = trimmedExt
  }

  if (input.actionType === 'REVERSAL') {
    const origKey = input.originalEntrySafeKey.trim()
    if (!origKey) {
      return { ok: false, errorCode: 'ORIGINAL_ENTRY_REQUIRED', field: 'originalEntry' }
    }
    const foundOrig = snapshot.ledgerEntries.find(
      (entry) => entry.safeKey === origKey && entry.tenantSafeKey === tenant.safeKey && entry.entryType !== 'REVERSAL',
    )
    if (!foundOrig) {
      return { ok: false, errorCode: 'ORIGINAL_ENTRY_REQUIRED', field: 'originalEntry' }
    }
    // the server only lets the refund panel reverse a refund
    if (foundOrig.entryType === 'REFUND_DEBIT') {
      return { ok: false, errorCode: 'REFUND_REVERSED_IN_PANEL', field: 'originalEntry' }
    }
    originalEntry = foundOrig
  }

  if (input.actionType === 'FREE_QUOTA_CAP_ADJUST') {
    const parsedQuota = parseNonNegativeIntegerBigInt(input.quotaCapInput)
    if (!parsedQuota.ok) {
      return { ok: false, errorCode: parsedQuota.errorCode, field: 'quotaCap' }
    }
    quotaCapUnits = parsedQuota.value
  } else {
    // compensations and reversals post to the ledger in micros, so they take six decimals
    const fine = input.actionType !== 'MANUAL_CREDIT' && currencyDecimals(tenant.currency) === 2
    const parsedAmt = parseMajorDecimalToMinorBigInt(input.amountMajor, fine ? 6 : currencyDecimals(tenant.currency))
    if (!parsedAmt.ok) {
      return { ok: false, errorCode: parsedAmt.errorCode, field: 'amount' }
    }
    amountMinor = fine ? parsedAmt.minor / 10_000n : parsedAmt.minor
    if (fine && parsedAmt.minor % 10_000n !== 0n) amountMicros = parsedAmt.minor
    const overFine =
      amountMicros !== undefined &&
      originalEntry !== null &&
      amountMicros > (originalEntry.remainingReversibleMicros ?? originalEntry.remainingReversibleMinor * 10_000n)
    if (originalEntry && (amountMicros === undefined ? amountMinor > originalEntry.remainingReversibleMinor : overFine)) {
      return {
        ok: false,
        errorCode: 'REVERSAL_EXCEEDS_REMAINING',
        field: 'amount',
        maxReversibleDisplay: formatMinorCurrency(originalEntry.remainingReversibleMinor, originalEntry.currency),
      }
    }
  }

  const reasonCheck = validateOperationReason(input.reason)
  if (!reasonCheck.ok) {
    return { ok: false, errorCode: reasonCheck.errorCode, field: 'reason' }
  }

  return {
    ok: true,
    draft: {
      actionType: input.actionType,
      tenant,
      amountMinor,
      ...(amountMicros === undefined ? {} : { amountMicros }),
      quotaCapUnits,
      externalReferenceId: externalRefClean,
      originalEntry,
      reason: reasonCheck.trimmed,
    },
  }
}

export function createPendingWalletReview(params: {
  readonly draft: ValidatedWalletAdjustmentDraft
  readonly initiatorStaffId: string
  readonly nowMs?: number
}): PendingWalletReviewItem {
  const nowMs = params.nowMs ?? Date.now()
  return {
    reviewId: nextDailyRef('REV', nowMs),
    auditRef: nextDailyRef('AUD', nowMs),
    actionType: params.draft.actionType,
    tenantSafeKey: params.draft.tenant.safeKey,
    tenantShortRef: params.draft.tenant.shortRef,
    tenantName: params.draft.tenant.tenantName,
    currency: params.draft.tenant.currency,
    amountMinor: params.draft.amountMinor,
    ...(params.draft.amountMicros === undefined ? {} : { amountMicros: params.draft.amountMicros }),
    quotaCapUnits: params.draft.quotaCapUnits,
    externalReferenceId: params.draft.externalReferenceId,
    originalEntrySafeKey: params.draft.originalEntry?.safeKey ?? null,
    originalEntryShortRef: params.draft.originalEntry?.shortRef ?? null,
    initiatorStaffId: params.initiatorStaffId,
    initiatorLabel: toShortEntityRef(params.initiatorStaffId, 'STF'),
    reason: params.draft.reason,
    requestedAtUtc8: formatMalaysiaDateTime(nowMs),
  }
}

const pendingAmount = (pending: PendingWalletReviewItem, currency: WalletCurrency): string =>
  pending.amountMicros === undefined ? formatMinorCurrency(pending.amountMinor, currency) : `${currency} ${formatMicrosAmount(pending.amountMicros)}`

export function approveAndApplyWalletReview(params: {
  readonly snapshot: WalletMeteringSnapshot
  readonly reviewId: string
  readonly reviewerStaffId: string
  readonly reviewerRole: string
  readonly totpCode: string
  readonly expectedTotpCode?: string
  readonly reviewReason: string
  readonly quotaUnitsSuffix: string
  readonly nowMs?: number
  /** 服务端模式下用待复核项推出的回执号，不另造一个。 */
  readonly receiptRef?: string
}):
  | { readonly ok: true; readonly nextSnapshot: WalletMeteringSnapshot; readonly receipt: WalletExecutionReceipt }
  | { readonly ok: false; readonly errorCode: WalletValidationErrorCode; readonly field: 'totp' | 'reviewReason' | 'role' } {
  if (!canRoleMutateWalletMetering(params.reviewerRole)) {
    return { ok: false, errorCode: 'FORBIDDEN_READONLY_ROLE', field: 'role' }
  }

  const pending = params.snapshot.pendingReviews.find((item) => item.reviewId === params.reviewId)
  if (!pending) {
    return { ok: false, errorCode: 'WRITE_REQUEST_FAILED', field: 'role' }
  }

  if (params.reviewerStaffId.trim() === pending.initiatorStaffId.trim()) {
    return { ok: false, errorCode: 'SELF_REVIEW_FORBIDDEN', field: 'role' }
  }

  const totpCheck = verifyStepUpTotpCode(params.totpCode, params.expectedTotpCode)
  if (!totpCheck.ok) {
    return { ok: false, errorCode: totpCheck.errorCode, field: 'totp' }
  }

  const reasonCheck = validateOperationReason(params.reviewReason)
  if (!reasonCheck.ok) {
    return { ok: false, errorCode: reasonCheck.errorCode, field: 'reviewReason' }
  }

  if (pending.actionType === 'MANUAL_CREDIT' && pending.externalReferenceId) {
    const normExt = normalizeExternalReferenceId(pending.externalReferenceId)
    const dup = params.snapshot.ledgerEntries.find((e) => e.externalReferenceId !== null && normalizeExternalReferenceId(e.externalReferenceId) === normExt)
    if (dup) {
      return { ok: false, errorCode: 'DUPLICATE_EXTERNAL_REFERENCE', field: 'role' }
    }
  }

  const nowMs = params.nowMs ?? Date.now()
  const effectiveAtUtc8 = formatMalaysiaDateTime(nowMs)
  const reviewerLabel = toShortEntityRef(params.reviewerStaffId, 'STF')
  const receiptRef = params.receiptRef ?? nextDailyRef('WLT', nowMs)

  let updatedBalanceDisplay = ''
  let amountDisplay = ''

  const nextTenants = params.snapshot.tenants.map((tenant) => {
    if (tenant.safeKey !== pending.tenantSafeKey) return tenant
    if (pending.actionType === 'MANUAL_CREDIT') {
      const nextBal = tenant.balanceMinor + pending.amountMinor
      amountDisplay = pendingAmount(pending, tenant.currency)
      updatedBalanceDisplay = formatMinorCurrency(nextBal, tenant.currency)
      return { ...tenant, balanceMinor: nextBal, balanceMicros: undefined }
    }
    if (pending.actionType === 'REVERSAL') {
      const nextBal = tenant.balanceMinor - pending.amountMinor
      amountDisplay = pendingAmount(pending, tenant.currency)
      updatedBalanceDisplay = formatMinorCurrency(nextBal, tenant.currency)
      return { ...tenant, balanceMinor: nextBal, balanceMicros: undefined }
    }
    if (pending.actionType === 'COMPENSATION_GRANT') {
      const nextComp = tenant.compensationBalanceMinor + pending.amountMinor
      amountDisplay = pendingAmount(pending, tenant.currency)
      updatedBalanceDisplay = formatMinorCurrency(nextComp, tenant.currency)
      return { ...tenant, compensationBalanceMinor: nextComp }
    }
    const nextCap = pending.quotaCapUnits ?? tenant.freeQuotaCapUnits
    amountDisplay = `${formatIntegerBigInt(nextCap)} ${params.quotaUnitsSuffix}`
    updatedBalanceDisplay = `${formatIntegerBigInt(nextCap)} ${params.quotaUnitsSuffix}`
    return { ...tenant, freeQuotaCapUnits: nextCap }
  })

  let nextLedgerEntries = params.snapshot.ledgerEntries.map((entry) => {
    if (pending.actionType === 'REVERSAL' && entry.safeKey === pending.originalEntrySafeKey) {
      const nextRem = entry.remainingReversibleMinor >= pending.amountMinor ? entry.remainingReversibleMinor - pending.amountMinor : 0n
      return { ...entry, remainingReversibleMinor: nextRem }
    }
    return entry
  })

  if (pending.actionType !== 'FREE_QUOTA_CAP_ADJUST') {
    const newEntryRawId = `${receiptRef}-${pending.auditRef}`
    const entryType: LedgerEntryType =
      pending.actionType === 'MANUAL_CREDIT' ? 'MANUAL_CREDIT' : pending.actionType === 'COMPENSATION_GRANT' ? 'COMPENSATION_GRANT' : 'REVERSAL'
    const createdEntry: PostedLedgerEntry = {
      rawEntryId: newEntryRawId,
      safeKey: toDomSafeKey(newEntryRawId, 'ldg'),
      shortRef: toShortEntityRef(newEntryRawId, 'LDG'),
      tenantSafeKey: pending.tenantSafeKey,
      tenantShortRef: pending.tenantShortRef,
      tenantName: pending.tenantName,
      entryType,
      currency: pending.currency,
      amountMinor: pending.amountMinor,
      remainingReversibleMinor: entryType === 'REVERSAL' ? 0n : pending.amountMinor,
      externalReferenceId: pending.externalReferenceId,
      linkedOriginalShortRef: pending.originalEntryShortRef,
      auditRef: pending.auditRef,
      createdAtUtc8: effectiveAtUtc8,
    }
    nextLedgerEntries = [createdEntry, ...nextLedgerEntries]
  }

  const nextPendingReviews = params.snapshot.pendingReviews.filter((item) => item.reviewId !== pending.reviewId)

  return {
    ok: true,
    nextSnapshot: {
      ...params.snapshot,
      tenants: nextTenants,
      ledgerEntries: nextLedgerEntries,
      pendingReviews: nextPendingReviews,
    },
    receipt: {
      receiptRef,
      auditRef: pending.auditRef,
      actionType: pending.actionType,
      tenantShortRef: pending.tenantShortRef,
      tenantName: pending.tenantName,
      currency: pending.currency,
      amountDisplay,
      updatedBalanceDisplay,
      externalReferenceId: pending.externalReferenceId,
      originalEntryShortRef: pending.originalEntryShortRef,
      reviewerLabel,
      effectiveAtUtc8,
    },
  }
}

/**
 * 每日计量对账无损 BigInt 差异计算：
 * - 无上游供应商凭据时返回 PROVIDER_UNCONNECTED，deltaMinor 与 varianceBps 为 null（严禁伪造 0%）；
 * - 连通时以 |delta| * 100n > baseline 精确判定 >1%（>100 bps），绝不因整数除法截断漏报 1.005% 等边界。
 */
export function computeMeteringVariance(params: {
  readonly costDailyMinor: bigint
  readonly providerUsageDailyMinor: bigint | null
  readonly providerConnected: boolean
}): {
  readonly providerConnected: boolean
  readonly deltaMinor: bigint | null
  readonly varianceBps: bigint | null
  readonly isVarianceAlert: boolean
  readonly status: ReconciliationStatus
} {
  if (!params.providerConnected || params.providerUsageDailyMinor === null) {
    return {
      providerConnected: false,
      deltaMinor: null,
      varianceBps: null,
      isVarianceAlert: false,
      status: 'PROVIDER_UNCONNECTED',
    }
  }

  const deltaMinor = params.costDailyMinor - params.providerUsageDailyMinor
  const absDelta = deltaMinor < 0n ? -deltaMinor : deltaMinor
  const baseline = params.providerUsageDailyMinor > 0n ? params.providerUsageDailyMinor : params.costDailyMinor > 0n ? params.costDailyMinor : 0n

  if (baseline === 0n) {
    return {
      providerConnected: true,
      deltaMinor: 0n,
      varianceBps: 0n,
      isVarianceAlert: false,
      status: 'MATCHED',
    }
  }

  const isVarianceAlert = absDelta * 100n > baseline
  const absBps = (absDelta * 10000n + baseline / 2n) / baseline
  const varianceBps = deltaMinor < 0n ? -absBps : absBps

  return {
    providerConnected: true,
    deltaMinor,
    varianceBps,
    isVarianceAlert,
    status: isVarianceAlert ? 'VARIANCE_ALERT' : 'MATCHED',
  }
}

export function acknowledgeReconciliationVariance(
  item: MeteringReconciliationItem,
  input: {
    readonly actorStaffId: string
    readonly actorRole: string
    readonly note: string
    readonly nowMs?: number
  },
):
  | { readonly ok: true; readonly updatedItem: MeteringReconciliationItem; readonly ackAuditRef: string }
  | { readonly ok: false; readonly errorCode: WalletValidationErrorCode } {
  if (!canRoleMutateWalletMetering(input.actorRole)) {
    return { ok: false, errorCode: 'FORBIDDEN_READONLY_ROLE' }
  }
  const reasonCheck = validateOperationReason(input.note)
  if (!reasonCheck.ok) {
    return { ok: false, errorCode: reasonCheck.errorCode }
  }
  const nowMs = input.nowMs ?? Date.now()
  const ackAuditRef = nextDailyRef('ACK', nowMs)
  return {
    ok: true,
    ackAuditRef,
    updatedItem: {
      ...item,
      status: 'VARIANCE_ACKNOWLEDGED_NO_ADJUST',
      ackAuditRef,
      ackReason: reasonCheck.trimmed,
      acknowledgedByLabel: toShortEntityRef(input.actorStaffId, 'STF'),
      acknowledgedAtUtc8: formatMalaysiaDateTime(nowMs),
    },
  }
}

export function filterReconciliationItems(
  items: readonly MeteringReconciliationItem[],
  filters: WalletMeteringFilterParams,
): readonly MeteringReconciliationItem[] {
  const period = filters.periodMonth.trim()
  const kw = filters.keyword.trim().toLowerCase()
  return items.filter((item) => {
    if (period && period !== 'ALL' && item.periodMonth !== period) return false
    if (kw) {
      const hay = `${item.tenantName} ${item.tenantShortRef} ${item.shortRef} ${item.providerCode}`.toLowerCase()
      if (!hay.includes(kw)) return false
    }
    return true
  })
}

export function summarizeMonthlyThirdPartyFees(rows: readonly ThirdPartyFeeMonthlyRow[]): {
  readonly totalAdvancedMinor: bigint
  readonly totalRecoveredMinor: bigint
  readonly totalNetPendingMinor: bigint
} {
  let totalAdvancedMinor = 0n
  let totalRecoveredMinor = 0n
  for (const row of rows) {
    totalAdvancedMinor += row.advancedMinor
    totalRecoveredMinor += row.recoveredMinor
  }
  return {
    totalAdvancedMinor,
    totalRecoveredMinor,
    totalNetPendingMinor: totalAdvancedMinor - totalRecoveredMinor,
  }
}

function parseBigIntField(raw: unknown): bigint | null {
  if (typeof raw === 'bigint') return raw
  if (typeof raw === 'number' && Number.isSafeInteger(raw)) return BigInt(raw)
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (SIGNED_INTEGER_RE.test(trimmed)) return BigInt(trimmed)
  }
  return null
}

function parseCurrency(raw: unknown): WalletCurrency {
  return raw === 'MYR' || raw === 'SGD' || raw === 'VND' || raw === 'CNY' ? raw : 'USD'
}

export function parseWalletMeteringSnapshotPayload(
  payload: unknown,
  options?: { readonly currentRole?: string; readonly forceProviderDisconnected?: boolean },
): { readonly ok: true; readonly snapshot: WalletMeteringSnapshot } | { readonly ok: false } {
  if (!payload || typeof payload !== 'object') return { ok: false }
  const obj = payload as Record<string, unknown>

  const roleWritable = options?.currentRole ? canRoleMutateWalletMetering(options.currentRole) : true
  const canWrite = Boolean(obj.canWrite ?? true) && roleWritable
  const providerConnected = options?.forceProviderDisconnected ? false : Boolean(obj.providerConnected ?? true)

  const rawTenants = Array.isArray(obj.tenants) ? obj.tenants : []
  const tenants: TenantWalletAccount[] = []
  for (const item of rawTenants) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const rawTenantId = typeof rec.tenantId === 'string' ? rec.tenantId.trim() : ''
    const tenantName = typeof rec.tenantName === 'string' ? scrubRawUuids(rec.tenantName.trim(), 'TNT') : ''
    const balanceMinor = parseBigIntField(rec.balanceMinor)
    const compensationBalanceMinor = parseBigIntField(rec.compensationBalanceMinor ?? '0')
    const freeQuotaCapUnits = parseBigIntField(rec.freeQuotaCapUnits ?? '0')
    if (!rawTenantId || !tenantName || balanceMinor === null || compensationBalanceMinor === null || freeQuotaCapUnits === null) {
      continue
    }
    tenants.push({
      rawTenantId,
      safeKey: toDomSafeKey(rawTenantId, 'tnt'),
      shortRef: toShortEntityRef(rawTenantId, 'TNT'),
      tenantName,
      currency: parseCurrency(rec.currency),
      balanceMinor,
      ...(typeof rec.balanceMicros === 'string' ? { balanceMicros: parseBigIntField(rec.balanceMicros) ?? undefined } : {}),
      compensationBalanceMinor,
      freeQuotaCapUnits: freeQuotaCapUnits < 0n ? 0n : freeQuotaCapUnits,
    })
  }

  const rawEntries = Array.isArray(obj.ledgerEntries) ? obj.ledgerEntries : []
  const ledgerEntries: PostedLedgerEntry[] = []
  for (const item of rawEntries) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const rawEntryId = typeof rec.entryId === 'string' ? rec.entryId.trim() : ''
    const rawTenantId = typeof rec.tenantId === 'string' ? rec.tenantId.trim() : ''
    const tenantName = typeof rec.tenantName === 'string' ? scrubRawUuids(rec.tenantName.trim(), 'TNT') : ''
    const amountMinor = parseBigIntField(rec.amountMinor)
    const remainingReversibleMinor = parseBigIntField(rec.remainingReversibleMinor ?? '0')
    if (!rawEntryId || !rawTenantId || !tenantName || amountMinor === null || remainingReversibleMinor === null) {
      continue
    }
    const rawType = rec.entryType
    const entryType: LedgerEntryType =
      rawType === 'USAGE_DEBIT' || rawType === 'COMPENSATION_GRANT' || rawType === 'REVERSAL' || rawType === 'REFUND_DEBIT' ? rawType : 'MANUAL_CREDIT'
    const externalReferenceId =
      typeof rec.externalReferenceId === 'string' && rec.externalReferenceId.trim() !== '' ? scrubRawUuids(rec.externalReferenceId.trim(), 'LDG') : null
    const linkedOriginalShortRef =
      typeof rec.linkedOriginalShortRef === 'string' && rec.linkedOriginalShortRef.trim() !== ''
        ? scrubRawUuids(rec.linkedOriginalShortRef.trim(), 'LDG')
        : typeof rec.originalEntryId === 'string'
          ? toShortEntityRef(rec.originalEntryId, 'LDG')
          : null
    const auditRef =
      typeof rec.auditRef === 'string' && rec.auditRef.trim() !== '' ? scrubRawUuids(rec.auditRef.trim(), 'AUD') : toShortEntityRef(rawEntryId, 'AUD')
    const createdAtRaw = typeof rec.createdAt === 'string' ? rec.createdAt : ''
    ledgerEntries.push({
      rawEntryId,
      safeKey: toDomSafeKey(rawEntryId, 'ldg'),
      shortRef: toShortEntityRef(rawEntryId, 'LDG'),
      tenantSafeKey: toDomSafeKey(rawTenantId, 'tnt'),
      tenantShortRef: toShortEntityRef(rawTenantId, 'TNT'),
      tenantName,
      entryType,
      currency: parseCurrency(rec.currency),
      amountMinor,
      ...(typeof rec.amountMicros === 'string' ? { amountMicros: parseBigIntField(rec.amountMicros) ?? undefined } : {}),
      remainingReversibleMinor: remainingReversibleMinor < 0n ? 0n : remainingReversibleMinor,
      ...(typeof rec.remainingReversibleMicros === 'string' ? { remainingReversibleMicros: parseBigIntField(rec.remainingReversibleMicros) ?? undefined } : {}),
      externalReferenceId,
      linkedOriginalShortRef,
      auditRef,
      createdAtUtc8: formatMalaysiaDateTime(createdAtRaw),
    })
  }

  const rawRecon = Array.isArray(obj.reconciliationItems) ? obj.reconciliationItems : []
  const reconciliationItems: MeteringReconciliationItem[] = []
  for (const item of rawRecon) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const rawId = typeof rec.id === 'string' ? rec.id.trim() : ''
    const platformWide = rec.scope === 'PLATFORM'
    const rawTenantId = typeof rec.tenantId === 'string' ? rec.tenantId.trim() : ''
    const tenantName = typeof rec.tenantName === 'string' ? scrubRawUuids(rec.tenantName.trim(), 'TNT') : ''
    const billingDate = typeof rec.billingDate === 'string' ? rec.billingDate.trim() : ''
    const periodMonth = typeof rec.periodMonth === 'string' ? rec.periodMonth.trim() : billingDate.slice(0, 7)
    const providerCode = typeof rec.providerCode === 'string' ? rec.providerCode.trim() : 'UPSTREAM_GATEWAY'
    const costDailyMinor = parseBigIntField(rec.costDailyMinor)
    if (!rawId || (!platformWide && (!rawTenantId || !tenantName)) || !billingDate || costDailyMinor === null) continue

    const itemConnected = providerConnected && Boolean(rec.providerConnected ?? true) && rec.providerUsageDailyMinor !== null
    const providerUsageDailyMinor = itemConnected ? parseBigIntField(rec.providerUsageDailyMinor) : null
    const variance = computeMeteringVariance({
      costDailyMinor,
      providerUsageDailyMinor,
      providerConnected: itemConnected && providerUsageDailyMinor !== null,
    })

    reconciliationItems.push({
      rawId,
      safeKey: toDomSafeKey(rawId, 'rec'),
      shortRef: toShortEntityRef(rawId, 'REC'),
      billingDate,
      periodMonth,
      tenantSafeKey: platformWide ? '' : toDomSafeKey(rawTenantId, 'tnt'),
      tenantShortRef: platformWide ? '' : toShortEntityRef(rawTenantId, 'TNT'),
      tenantName,
      platformWide,
      providerCode,
      currency: parseCurrency(rec.currency),
      costDailyMinor,
      providerUsageDailyMinor: variance.providerConnected ? providerUsageDailyMinor : null,
      providerConnected: variance.providerConnected,
      deltaMinor: variance.deltaMinor,
      varianceBps: variance.varianceBps,
      isVarianceAlert: variance.isVarianceAlert,
      status: rec.status === 'VARIANCE_ACKNOWLEDGED_NO_ADJUST' ? 'VARIANCE_ACKNOWLEDGED_NO_ADJUST' : variance.status,
      ackAuditRef: typeof rec.ackAuditRef === 'string' ? toShortEntityRef(rec.ackAuditRef, 'ACK') : null,
      ackReason: typeof rec.ackReason === 'string' ? scrubRawUuids(rec.ackReason, 'ACK') : null,
      acknowledgedByLabel: typeof rec.acknowledgedBy === 'string' ? toShortEntityRef(rec.acknowledgedBy, 'STF') : null,
      acknowledgedAtUtc8: typeof rec.acknowledgedAt === 'string' ? formatMalaysiaDateTime(rec.acknowledgedAt) : null,
    })
  }

  const rawFees = Array.isArray(obj.monthlyFeeLedger) ? obj.monthlyFeeLedger : []
  const monthlyFeeLedger: ThirdPartyFeeMonthlyRow[] = []
  for (const item of rawFees) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const periodMonth = typeof rec.periodMonth === 'string' ? rec.periodMonth.trim() : ''
    const channelCode = typeof rec.channelCode === 'string' ? rec.channelCode.trim() : ''
    const advancedMinor = parseBigIntField(rec.advancedMinor)
    const recoveredMinor = parseBigIntField(rec.recoveredMinor)
    if (!periodMonth || !channelCode || advancedMinor === null || recoveredMinor === null) continue
    const netPendingMinor = advancedMinor - recoveredMinor
    const recoveryRateBps = advancedMinor > 0n ? (recoveredMinor * 10000n + advancedMinor / 2n) / advancedMinor : null
    const rawCalib = rec.rateLimitCalibrationStatus
    const rateLimitCalibrationStatus: RateLimitCalibrationStatus = rawCalib === 'THROTTLED' || rawCalib === 'RECALIBRATION_NEEDED' ? rawCalib : 'CALIBRATED'
    const lastCalibratedAtRaw = typeof rec.lastCalibratedAt === 'string' ? rec.lastCalibratedAt : ''

    monthlyFeeLedger.push({
      periodMonth,
      channelCode,
      currency: parseCurrency(rec.currency),
      advancedMinor,
      recoveredMinor,
      netPendingMinor,
      recoveryRateBps,
      rateLimitCalibrationStatus,
      lastCalibratedAtUtc8: formatMalaysiaDateTime(lastCalibratedAtRaw),
    })
  }

  const pendingReviews: PendingWalletReviewItem[] = []
  for (const item of Array.isArray(obj.pendingReviews) ? obj.pendingReviews : []) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const actionType = WALLET_ADJUSTMENT_ACTIONS.find((action) => action === rec.actionType)
    const { reviewId, tenantId, initiatorStaffId } = rec
    if (!actionType || typeof reviewId !== 'string' || typeof tenantId !== 'string' || typeof initiatorStaffId !== 'string') continue
    const original = typeof rec.originalEntryId === 'string' ? rec.originalEntryId : null
    pendingReviews.push({
      reviewId: toShortEntityRef(reviewId, 'REV'),
      rawReviewId: reviewId,
      auditRef: toShortEntityRef(reviewId, 'AUD'),
      actionType,
      tenantSafeKey: toDomSafeKey(tenantId, 'tnt'),
      tenantShortRef: toShortEntityRef(tenantId, 'TNT'),
      tenantName: scrubRawUuids(typeof rec.tenantName === 'string' ? rec.tenantName : '', 'TNT'),
      currency: parseCurrency(rec.currency ?? tenants.find((t) => t.rawTenantId === tenantId)?.currency),
      amountMinor: parseBigIntField(rec.amountMinor) ?? 0n,
      ...(typeof rec.amountMicros === 'string' ? { amountMicros: parseBigIntField(rec.amountMicros) ?? undefined } : {}),
      quotaCapUnits: parseBigIntField(rec.quotaCapUnits),
      externalReferenceId: typeof rec.externalReferenceId === 'string' ? scrubRawUuids(rec.externalReferenceId, 'LDG') : null,
      originalEntrySafeKey: original ? toDomSafeKey(original, 'ldg') : null,
      originalEntryShortRef: original ? toShortEntityRef(original, 'LDG') : null,
      initiatorStaffId,
      initiatorLabel: toShortEntityRef(initiatorStaffId, 'STF'),
      reason: scrubRawUuids(typeof rec.reason === 'string' ? rec.reason : '', 'REV'),
      requestedAtUtc8: formatMalaysiaDateTime(typeof rec.requestedAt === 'string' ? rec.requestedAt : ''),
    })
  }

  return {
    ok: true,
    snapshot: {
      canWrite,
      canAcknowledge: obj.canAcknowledge !== false,
      ...(Array.isArray(obj.peerStaffRoles) ? { peerStaffRoles: obj.peerStaffRoles.filter((role): role is string => typeof role === 'string') } : {}),
      ...(Array.isArray(obj.adjustActions)
        ? { adjustActions: WALLET_ADJUSTMENT_ACTIONS.filter((action) => (obj.adjustActions as unknown[]).includes(action)) }
        : {}),
      providerConnected,
      tenants,
      ledgerEntries,
      pendingReviews,
      reconciliationItems,
      monthlyFeeLedger,
    },
  }
}

export function createDefaultWalletMeteringSnapshot(options?: { readonly currentRole?: string; readonly providerConnected?: boolean }): WalletMeteringSnapshot {
  const providerConnected = options?.providerConnected ?? true
  const parsed = parseWalletMeteringSnapshotPayload(
    {
      canWrite: true,
      providerConnected,
      tenants: [
        {
          tenantId: 'tnt-default-industrial-lighting',
          tenantName: 'Penang Marine Switchgear Sdn Bhd',
          currency: 'USD',
          balanceMinor: '640000',
          compensationBalanceMinor: '20000',
          freeQuotaCapUnits: '150000',
        },
        {
          tenantId: 'tnt-default-precision-valves',
          tenantName: 'Johor Precision Hydraulic Export',
          currency: 'MYR',
          balanceMinor: '910000',
          compensationBalanceMinor: '15000',
          freeQuotaCapUnits: '100000',
        },
      ],
      ledgerEntries: [
        {
          entryId: 'ldg-default-credit-0001',
          tenantId: 'tnt-default-industrial-lighting',
          tenantName: 'Penang Marine Switchgear Sdn Bhd',
          entryType: 'MANUAL_CREDIT',
          currency: 'USD',
          amountMinor: '400000',
          remainingReversibleMinor: '400000',
          externalReferenceId: 'CIMB-WIRE-20261215-0108',
          linkedOriginalShortRef: null,
          auditRef: 'AUD-20261215-0041',
          createdAt: '2026-12-15T03:20:00.000Z',
        },
        {
          entryId: 'ldg-default-debit-0002',
          tenantId: 'tnt-default-industrial-lighting',
          tenantName: 'Penang Marine Switchgear Sdn Bhd',
          entryType: 'USAGE_DEBIT',
          currency: 'USD',
          amountMinor: '65000',
          remainingReversibleMinor: '65000',
          externalReferenceId: null,
          linkedOriginalShortRef: null,
          auditRef: 'AUD-20261215-0089',
          createdAt: '2026-12-15T11:45:00.000Z',
        },
      ],
      reconciliationItems: [
        {
          id: 'rec-default-20261215-01',
          billingDate: '2026-12-15',
          periodMonth: '2026-12',
          tenantId: 'tnt-default-industrial-lighting',
          tenantName: 'Penang Marine Switchgear Sdn Bhd',
          providerCode: 'LLM_GATEWAY_PRIMARY',
          currency: 'USD',
          costDailyMinor: '124800',
          providerUsageDailyMinor: providerConnected ? '120000' : null,
          providerConnected,
        },
        {
          id: 'rec-default-20261215-02',
          billingDate: '2026-12-15',
          periodMonth: '2026-12',
          tenantId: 'tnt-default-precision-valves',
          tenantName: 'Johor Precision Hydraulic Export',
          providerCode: 'MULTILINGUAL_SEO_INDEXER',
          currency: 'MYR',
          costDailyMinor: '180900',
          providerUsageDailyMinor: providerConnected ? '180000' : null,
          providerConnected,
        },
      ],
      monthlyFeeLedger: [
        {
          periodMonth: '2026-12',
          channelCode: 'AI_MODEL_UPSTREAM',
          currency: 'USD',
          advancedMinor: '2150000',
          recoveredMinor: '2040000',
          rateLimitCalibrationStatus: 'CALIBRATED',
          lastCalibratedAt: '2026-12-16T01:30:00.000Z',
        },
        {
          periodMonth: '2026-11',
          channelCode: 'WHATSAPP_BUSINESS_RELAY',
          currency: 'USD',
          advancedMinor: '1120000',
          recoveredMinor: '1085000',
          rateLimitCalibrationStatus: 'RECALIBRATION_NEEDED',
          lastCalibratedAt: '2026-11-30T09:00:00.000Z',
        },
      ],
    },
    { currentRole: options?.currentRole, forceProviderDisconnected: !providerConnected },
  )
  if (!parsed.ok) {
    return {
      canWrite: options?.currentRole ? canRoleMutateWalletMetering(options.currentRole) : true,
      providerConnected,
      tenants: [],
      ledgerEntries: [],
      pendingReviews: [],
      reconciliationItems: [],
      monthlyFeeLedger: [],
    }
  }
  return parsed.snapshot
}

export function isSnapshotEmpty(snapshot: WalletMeteringSnapshot): boolean {
  return (
    snapshot.tenants.length === 0 && snapshot.ledgerEntries.length === 0 && snapshot.reconciliationItems.length === 0 && snapshot.monthlyFeeLedger.length === 0
  )
}
