// 对账流水、水单核销三态、无损 BigInt 退款上限校验、角色授权门禁与机构退款回执时间线纯领域模型（RSC 服务端与客户端同构复用，零客户端指令）。
// 全程采用 BigInt 整数最小货币单位核算，杜绝 IEEE-754 浮点精度损耗，并全局脱敏 36 位原始 UUID 与付款方长账号。

import type zhMessages from './messages.zh-CN.json'

export type ReconciliationMessages = typeof zhMessages

export const MAX_RECON_MINOR_UNITS = 9_999_999_999_999_999_999n

export const LEDGER_MATCH_FILTERS = ['ALL', 'UNMATCHED', 'MATCHED', 'AUTO_LOCKED'] as const
export type LedgerMatchFilter = (typeof LEDGER_MATCH_FILTERS)[number]
export type LedgerMatchStatus = 'UNMATCHED' | 'MATCHED' | 'AUTO_LOCKED'

export const LEDGER_CHANNEL_SOURCES = ['PSP_ONLINE', 'OFFLINE_WIRE', 'MANUAL_LEDGER'] as const
export type LedgerChannelSource = (typeof LEDGER_CHANNEL_SOURCES)[number]

export const MANUAL_MATCH_LOCK_REASONS = ['PSP_AUTO_SETTLED', 'DISPUTE_FROZEN', 'PERIOD_CLOSED'] as const
export type ManualMatchLockReasonCode = (typeof MANUAL_MATCH_LOCK_REASONS)[number]

export const MERCHANT_ACTOR_ROLES = ['OWNER', 'FINANCE', 'SALES', 'VIEWER'] as const
export type MerchantActorRole = (typeof MERCHANT_ACTOR_ROLES)[number]

export const REFUND_REASON_CODES = ['ORDER_CANCELLED', 'SHORT_SHIPMENT', 'QUALITY_CONCESSION', 'OVERPAYMENT_RETURN'] as const
export type RefundReasonCode = (typeof REFUND_REASON_CODES)[number]

export const REFUND_TIMELINE_STAGES = ['SUBMITTED', 'PSP_PROCESSING', 'SUCCEEDED', 'FAILED'] as const
export type RefundTimelineStatus = (typeof REFUND_TIMELINE_STAGES)[number]

export type ReconEntityPrefix = 'TXN' | 'PAY' | 'QTE' | 'SLP' | 'MCH' | 'RFD' | 'SCP' | 'REF'

export type MinorAmountParseErrorCode = 'EMPTY' | 'INVALID_FORMAT' | 'NON_POSITIVE' | 'OUT_OF_RANGE'
export type MinorAmountParseResult = { readonly ok: true; readonly minor: bigint } | { readonly ok: false; readonly code: MinorAmountParseErrorCode }

export type SlipMatchValidationErrorCode =
  | 'TRANSACTION_REQUIRED'
  | 'MANUAL_MATCH_LOCKED'
  | 'ALREADY_MATCHED'
  | 'VOUCHER_FILE_REQUIRED'
  | 'VOUCHER_SERIAL_INVALID'

export type RefundValidationErrorCode =
  | 'PSP_UNCONNECTED'
  | 'ROLE_UNAUTHORIZED'
  | 'TRANSACTION_REQUIRED'
  | 'OFFLINE_CHANNEL_UNSUPPORTED'
  | 'REFUNDABLE_EXHAUSTED'
  | 'AMOUNT_EMPTY'
  | 'AMOUNT_INVALID_FORMAT'
  | 'AMOUNT_NON_POSITIVE'
  | 'AMOUNT_OUT_OF_RANGE'
  | 'AMOUNT_EXCEEDS_REFUNDABLE'
  | 'REASON_REQUIRED'

export interface LedgerTransactionInput {
  readonly id: string
  readonly paymentRequestId?: string | null
  readonly quoteNumber?: string | null
  readonly occurredAtIso: string
  readonly currency: string
  readonly amountMinor: bigint | number | string
  readonly refundedMinor?: bigint | number | string
  readonly awaitingPayment?: boolean
  readonly payerName: string
  readonly payerAccountTail?: string | null
  readonly channelSource: LedgerChannelSource
  readonly providerLabel?: string | null
  readonly matchStatus: LedgerMatchStatus
  readonly manualMatchAllowed?: boolean
  readonly lockReasonCode?: ManualMatchLockReasonCode | null
  readonly matchedReceiptId?: string | null
  readonly matchedVoucherSerial?: string | null
}

export interface NormalizedLedgerTransaction {
  readonly rawId: string
  readonly shortRef: string
  readonly paymentRequestId: string | null
  readonly paymentShortRef: string | null
  readonly quoteNumber: string
  readonly occurredAtIso: string
  readonly occurredAtDisplay: string
  readonly currency: string
  readonly amountMinor: bigint
  readonly refundedMinor: bigint
  readonly refundableMinor: bigint
  /** Set while the buyer has not paid: the amount is the amount due, and nothing can be refunded. */
  readonly awaitingPayment?: true
  readonly payerMaskedSummary: string
  readonly channelSource: LedgerChannelSource
  readonly providerDisplay: string
  readonly matchStatus: LedgerMatchStatus
  readonly manualMatchAllowed: boolean
  readonly lockReasonCode: ManualMatchLockReasonCode | null
  readonly matchedReceiptShortRef: string | null
  readonly matchedVoucherSerial: string | null
}

export interface PendingSlipVoucherInput {
  readonly id: string
  readonly voucherSerial: string
  readonly voucherFileName: string
  readonly payerName?: string
  readonly currency?: string
  readonly amountMinor?: bigint | number | string
}

export interface NormalizedPendingSlipVoucher {
  readonly rawId: string
  readonly shortRef: string
  readonly voucherSerial: string
  readonly voucherFileName: string
  readonly payerDisplay: string
  readonly currency: string
  readonly amountMinor: bigint
}

export interface RefundRecordInput {
  readonly id: string
  readonly paymentRequestId: string
  readonly currency: string
  readonly amountMinor: bigint | number | string
  readonly reason?: RefundReasonCode | string
  readonly status: RefundTimelineStatus
  readonly providerRef?: string | null
  readonly submittedAtIso: string
  readonly processingAtIso?: string | null
  readonly completedAtIso?: string | null
  readonly failureReason?: string | null
}

export interface NormalizedRefundRecord {
  readonly rawId: string
  readonly shortRef: string
  readonly paymentRequestId: string
  readonly paymentShortRef: string
  readonly currency: string
  readonly amountMinor: bigint
  readonly reason: RefundReasonCode | 'OTHER'
  readonly status: RefundTimelineStatus
  readonly providerShortRef: string | null
  readonly submittedAtDisplay: string
  readonly processingAtDisplay: string | null
  readonly completedAtDisplay: string | null
  readonly failureReason: string | null
}

export interface RefundTimelineStepDescriptor {
  readonly stepKey: 'SUBMITTED' | 'PSP_PROCESSING' | 'OUTCOME'
  readonly state: 'done' | 'current' | 'pending' | 'failed'
  readonly outcomeKind?: 'SUCCEEDED' | 'FAILED' | 'PENDING'
  readonly timestampDisplay: string | null
}

/** Money the merchant recorded as sent back from its own bank. Never a provider refund. */
export interface BankReturnInput {
  readonly id: string
  readonly paymentRequestId: string
  readonly currency: string
  readonly amountMinor: string
  readonly returnedOn: string
  readonly bankReference: string
  readonly reason: string
}

export interface ReconciliationSnapshotInput {
  readonly bankReturns?: readonly BankReturnInput[]
  readonly pspConnected?: boolean
  readonly pspProviderName?: string | null
  readonly actorRole?: MerchantActorRole
  readonly canInitiateRefund?: boolean
  readonly transactions?: readonly LedgerTransactionInput[]
  readonly pendingSlips?: readonly PendingSlipVoucherInput[]
  readonly refunds?: readonly RefundRecordInput[]
}

export interface NormalizedReconciliationSnapshot {
  readonly bankReturns: readonly BankReturnInput[]
  readonly pspConnected: boolean
  readonly pspProviderDisplay: string
  readonly actorRole: MerchantActorRole
  readonly authorizedForRefund: boolean
  readonly transactions: readonly NormalizedLedgerTransaction[]
  readonly pendingSlips: readonly NormalizedPendingSlipVoucher[]
  readonly refunds: readonly NormalizedRefundRecord[]
}

const ZERO_DECIMAL_CURRENCIES = new Set(['BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF'])

const THREE_DECIMAL_CURRENCIES = new Set(['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND'])

const RAW_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const SIGNED_INTEGER_RE = /^-?\d+$/
const UNSIGNED_MAJOR_RE = /^(?:0|[1-9]\d{0,18})(?:\.(\d+))?$/
const VOUCHER_SERIAL_RE = /^[A-Za-z0-9][A-Za-z0-9_/-]{3,63}$/
const TOTP_SIX_DIGITS_RE = /^\d{6}$/

function fnv1aShortCode(seed: string): string {
  let hash = 2166136261
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(0, 6)
}

export function clampBigIntUpper(value: bigint, ceiling: bigint): bigint {
  if (value > ceiling) {
    return ceiling
  }
  return value
}

function groupDigitsWithCommas(intDigits: string): string {
  return intDigits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

export function containsRawUuid(value: string): boolean {
  return RAW_UUID_TEST_RE.test(value)
}

export function redactRawUuids(value: string, prefix: string = 'REF'): string {
  const cleanPrefix = prefix.trim().toUpperCase() || 'REF'
  return value.replace(RAW_UUID_GLOBAL_RE, (matched) => `${cleanPrefix}-${fnv1aShortCode(matched.toLowerCase())}`)
}

export function toShortReconRef(rawId: string, prefix: ReconEntityPrefix = 'REF'): string {
  const trimmed = rawId.trim()
  if (trimmed.length === 0) {
    return `${prefix}-000000`
  }
  if (!containsRawUuid(trimmed) && /^[A-Z0-9][A-Z0-9_-]{2,20}$/i.test(trimmed)) {
    return trimmed.toUpperCase()
  }
  return `${prefix}-${fnv1aShortCode(trimmed.toLowerCase())}`
}

export function buildScopeHashKey(tenantId: string, userId: string, locale: string): string {
  return `SCP-${fnv1aShortCode(`${tenantId}:${userId}:${locale}`)}`
}

export function maskPayerSummary(payerName: string, accountIdentifier?: string | null): string {
  const cleanName = redactRawUuids(payerName.trim() || '-', 'REF')
  const rawAccount = (accountIdentifier ?? '').trim()
  if (rawAccount.length === 0) {
    return cleanName
  }
  const alnumOnly = redactRawUuids(rawAccount, 'ACC').replace(/[^A-Za-z0-9]/g, '')
  if (alnumOnly.length === 0) {
    return cleanName
  }
  const tail4 = alnumOnly.slice(-4).toUpperCase()
  return `${cleanName} (•••• ${tail4})`
}

export function normalizeCurrencyCode(raw?: string): string {
  const upper = (raw ?? '').trim().toUpperCase()
  return /^[A-Z]{3}$/.test(upper) ? upper : 'USD'
}

export function getCurrencyExponent(currency: string): number {
  const code = normalizeCurrencyCode(currency)
  if (ZERO_DECIMAL_CURRENCIES.has(code)) return 0
  if (THREE_DECIMAL_CURRENCIES.has(code)) return 3
  return 2
}

function toSignedMinorBigInt(raw: bigint | number | string | null | undefined): bigint {
  if (raw === null || raw === undefined) return 0n
  if (typeof raw === 'bigint') return raw
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return 0n
    return BigInt(Math.trunc(raw))
  }
  const trimmed = raw.trim()
  if (!SIGNED_INTEGER_RE.test(trimmed)) return 0n
  return BigInt(trimmed)
}

export function toMinorBigInt(raw: bigint | number | string | null | undefined): bigint {
  const signed = toSignedMinorBigInt(raw)
  return signed < 0n ? 0n : signed
}

export function parseMajorToMinorBigInt(raw: string, currency: string = 'USD'): MinorAmountParseResult {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { ok: false, code: 'EMPTY' }
  }
  if (trimmed.startsWith('-')) {
    return { ok: false, code: 'NON_POSITIVE' }
  }
  const matched = UNSIGNED_MAJOR_RE.exec(trimmed)
  if (!matched) {
    return { ok: false, code: 'INVALID_FORMAT' }
  }

  const exponent = getCurrencyExponent(currency)
  const fracPart = matched[1] ?? ''
  if (exponent === 0 && fracPart.length > 0) {
    return { ok: false, code: 'INVALID_FORMAT' }
  }
  if (fracPart.length > exponent) {
    return { ok: false, code: 'INVALID_FORMAT' }
  }

  const dotIdx = trimmed.indexOf('.')
  const intText = dotIdx >= 0 ? trimmed.slice(0, dotIdx) : trimmed
  const paddedFrac = fracPart.padEnd(exponent, '0')
  const scale = 10n ** BigInt(exponent)
  const minor = BigInt(intText) * scale + (paddedFrac.length > 0 ? BigInt(paddedFrac) : 0n)

  if (minor <= 0n) {
    return { ok: false, code: 'NON_POSITIVE' }
  }
  if (minor > MAX_RECON_MINOR_UNITS) {
    return { ok: false, code: 'OUT_OF_RANGE' }
  }
  return { ok: true, minor }
}

export function formatExactMinorAmount(minor: bigint | number | string, currency: string = 'USD'): string {
  const code = normalizeCurrencyCode(currency)
  const signed = toSignedMinorBigInt(minor)
  const negative = signed < 0n
  const unsigned = negative ? -signed : signed
  const exponent = getCurrencyExponent(code)

  if (exponent === 0) {
    return `${code} ${negative ? '-' : ''}${groupDigitsWithCommas(unsigned.toString())}`
  }

  const scale = 10n ** BigInt(exponent)
  const major = unsigned / scale
  const fraction = (unsigned % scale).toString().padStart(exponent, '0')
  return `${code} ${negative ? '-' : ''}${groupDigitsWithCommas(major.toString())}.${fraction}`
}

export function formatMinorToPlainMajor(minor: bigint | number | string, currency: string = 'USD'): string {
  const code = normalizeCurrencyCode(currency)
  const clamped = toMinorBigInt(minor)
  const exponent = getCurrencyExponent(code)
  if (exponent === 0) {
    return clamped.toString()
  }
  const scale = 10n ** BigInt(exponent)
  const major = clamped / scale
  const fraction = (clamped % scale).toString().padStart(exponent, '0')
  return `${major.toString()}.${fraction}`
}

export function formatUtcTimestamp(iso: string | null | undefined): string {
  if (!iso) return '-'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return redactRawUuids(iso)
  const yyyy = d.getUTCFullYear()
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(d.getUTCDate()).padStart(2, '0')
  const hh = String(d.getUTCHours()).padStart(2, '0')
  const min = String(d.getUTCMinutes()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd} ${hh}:${min} UTC`
}

function normalizeLockReason(raw: ManualMatchLockReasonCode | null | undefined, channelSource: LedgerChannelSource): ManualMatchLockReasonCode {
  if (raw && (MANUAL_MATCH_LOCK_REASONS as readonly string[]).includes(raw)) {
    return raw
  }
  return channelSource === 'PSP_ONLINE' ? 'PSP_AUTO_SETTLED' : 'PERIOD_CLOSED'
}

// Stored reasons are "CODE" or "CODE: note"; anything else is free text and is shown as another reason.
function normalizeRefundReason(raw: string | undefined): RefundReasonCode | 'OTHER' {
  const code = raw?.split(':', 1)[0]?.trim()
  if (code && (REFUND_REASON_CODES as readonly string[]).includes(code)) {
    return code as RefundReasonCode
  }
  return 'OTHER'
}

function normalizeActorRole(raw: MerchantActorRole | undefined): MerchantActorRole {
  if (raw && (MERCHANT_ACTOR_ROLES as readonly string[]).includes(raw)) {
    return raw
  }
  return 'FINANCE'
}

export function normalizeLedgerTransaction(input: LedgerTransactionInput): NormalizedLedgerTransaction {
  const currency = normalizeCurrencyCode(input.currency)
  const amountMinor = toMinorBigInt(input.amountMinor)
  const refundedMinor = clampBigIntUpper(toMinorBigInt(input.refundedMinor), amountMinor)
  const awaitingPayment = input.awaitingPayment === true
  const refundableMinor = !awaitingPayment && amountMinor > refundedMinor ? amountMinor - refundedMinor : 0n
  const channelSource: LedgerChannelSource = (LEDGER_CHANNEL_SOURCES as readonly string[]).includes(input.channelSource) ? input.channelSource : 'OFFLINE_WIRE'

  const matchStatus: LedgerMatchStatus = input.matchStatus === 'MATCHED' || input.matchStatus === 'AUTO_LOCKED' ? input.matchStatus : 'UNMATCHED'
  const isLocked = matchStatus === 'AUTO_LOCKED' || input.manualMatchAllowed === false
  const manualMatchAllowed = matchStatus === 'UNMATCHED' && !isLocked
  const lockReasonCode =
    matchStatus === 'AUTO_LOCKED' || (matchStatus === 'UNMATCHED' && isLocked) ? normalizeLockReason(input.lockReasonCode, channelSource) : null

  const rawPayId = (input.paymentRequestId ?? '').trim()
  const paymentRequestId = rawPayId.length > 0 ? rawPayId : null
  const rawMatchedReceipt = (input.matchedReceiptId ?? '').trim()
  const rawVoucherSerial = (input.matchedVoucherSerial ?? '').trim()

  return {
    rawId: input.id.trim() || 'txn-unknown',
    shortRef: toShortReconRef(input.id, 'TXN'),
    paymentRequestId,
    paymentShortRef: paymentRequestId ? toShortReconRef(paymentRequestId, 'PAY') : null,
    quoteNumber: redactRawUuids((input.quoteNumber ?? '-').trim() || '-', 'QTE'),
    occurredAtIso: input.occurredAtIso,
    occurredAtDisplay: formatUtcTimestamp(input.occurredAtIso),
    currency,
    amountMinor,
    refundedMinor,
    refundableMinor,
    ...(awaitingPayment ? { awaitingPayment: true as const } : {}),
    payerMaskedSummary: maskPayerSummary(input.payerName, input.payerAccountTail),
    channelSource,
    providerDisplay: redactRawUuids((input.providerLabel ?? '').trim(), 'PSP'),
    matchStatus: matchStatus === 'UNMATCHED' && isLocked ? 'AUTO_LOCKED' : matchStatus,
    manualMatchAllowed,
    lockReasonCode,
    matchedReceiptShortRef: rawMatchedReceipt.length > 0 ? toShortReconRef(rawMatchedReceipt, 'MCH') : null,
    matchedVoucherSerial: rawVoucherSerial.length > 0 ? redactRawUuids(rawVoucherSerial, 'SLP') : null,
  }
}

export function normalizePendingSlipVoucher(input: PendingSlipVoucherInput): NormalizedPendingSlipVoucher {
  const currency = normalizeCurrencyCode(input.currency)
  return {
    rawId: input.id.trim() || 'slip-unknown',
    shortRef: toShortReconRef(input.id, 'SLP'),
    voucherSerial: redactRawUuids(input.voucherSerial.trim(), 'SLP'),
    voucherFileName: redactRawUuids(input.voucherFileName.trim(), 'SLP'),
    payerDisplay: redactRawUuids((input.payerName ?? '-').trim() || '-', 'REF'),
    currency,
    amountMinor: toMinorBigInt(input.amountMinor),
  }
}

export function normalizeRefundRecord(input: RefundRecordInput): NormalizedRefundRecord {
  const currency = normalizeCurrencyCode(input.currency)
  const status: RefundTimelineStatus = (REFUND_TIMELINE_STAGES as readonly string[]).includes(input.status) ? input.status : 'PSP_PROCESSING'
  const rawProviderRef = (input.providerRef ?? '').trim()
  const rawFailure = (input.failureReason ?? '').trim()

  return {
    rawId: input.id.trim() || 'refund-unknown',
    shortRef: toShortReconRef(input.id, 'RFD'),
    paymentRequestId: input.paymentRequestId.trim(),
    paymentShortRef: toShortReconRef(input.paymentRequestId, 'PAY'),
    currency,
    amountMinor: toMinorBigInt(input.amountMinor),
    reason: normalizeRefundReason(input.reason),
    status,
    providerShortRef: rawProviderRef.length > 0 ? redactRawUuids(rawProviderRef, 'PSP') : null,
    submittedAtDisplay: formatUtcTimestamp(input.submittedAtIso),
    processingAtDisplay: input.processingAtIso ? formatUtcTimestamp(input.processingAtIso) : null,
    completedAtDisplay: input.completedAtIso ? formatUtcTimestamp(input.completedAtIso) : null,
    failureReason: rawFailure.length > 0 ? redactRawUuids(rawFailure, 'REF') : null,
  }
}

export function canRoleInitiateRefund(role: MerchantActorRole, explicitPermission?: boolean): boolean {
  if (explicitPermission === false) return false
  return role === 'OWNER' || role === 'FINANCE'
}

export function normalizeReconciliationSnapshot(input?: ReconciliationSnapshotInput): NormalizedReconciliationSnapshot {
  const pspConnected = input?.pspConnected ?? false
  const actorRole = normalizeActorRole(input?.actorRole)
  const authorizedForRefund = canRoleInitiateRefund(actorRole, input?.canInitiateRefund)
  const rawProvider = (input?.pspProviderName ?? '').trim()

  return {
    pspConnected,
    pspProviderDisplay: rawProvider.length > 0 ? redactRawUuids(rawProvider, 'PSP') : 'PSP',
    actorRole,
    authorizedForRefund,
    transactions: (input?.transactions ?? []).map((item) => normalizeLedgerTransaction(item)),
    pendingSlips: (input?.pendingSlips ?? []).map((slip) => normalizePendingSlipVoucher(slip)),
    refunds: (input?.refunds ?? []).map((rfd) => normalizeRefundRecord(rfd)),
    bankReturns: input?.bankReturns ?? [],
  }
}

export function filterLedgerTransactions(items: readonly NormalizedLedgerTransaction[], filter: LedgerMatchFilter): readonly NormalizedLedgerTransaction[] {
  if (filter === 'ALL') return items
  return items.filter((tx) => tx.matchStatus === filter)
}

export function countLedgerTransactionsByFilter(items: readonly NormalizedLedgerTransaction[]): Readonly<Record<LedgerMatchFilter, number>> {
  let unmatched = 0
  let matched = 0
  let autoLocked = 0
  for (const tx of items) {
    if (tx.matchStatus === 'UNMATCHED') unmatched += 1
    else if (tx.matchStatus === 'MATCHED') matched += 1
    else if (tx.matchStatus === 'AUTO_LOCKED') autoLocked += 1
  }
  return {
    ALL: items.length,
    UNMATCHED: unmatched,
    MATCHED: matched,
    AUTO_LOCKED: autoLocked,
  }
}

export function validateSlipMatchDraft(input: {
  readonly transaction: NormalizedLedgerTransaction | null
  readonly voucherSerial: string
  readonly voucherFileName: string
}): { readonly ok: true; readonly cleanSerial: string; readonly cleanFileName: string } | { readonly ok: false; readonly code: SlipMatchValidationErrorCode } {
  const { transaction } = input
  if (!transaction) {
    return { ok: false, code: 'TRANSACTION_REQUIRED' }
  }
  if (transaction.matchStatus === 'AUTO_LOCKED' || !transaction.manualMatchAllowed) {
    return { ok: false, code: 'MANUAL_MATCH_LOCKED' }
  }
  if (transaction.matchStatus === 'MATCHED') {
    return { ok: false, code: 'ALREADY_MATCHED' }
  }

  const cleanFileName = redactRawUuids(input.voucherFileName.trim(), 'SLP')
  if (cleanFileName.length < 3) {
    return { ok: false, code: 'VOUCHER_FILE_REQUIRED' }
  }

  const cleanSerial = input.voucherSerial.trim()
  if (!VOUCHER_SERIAL_RE.test(cleanSerial) || containsRawUuid(cleanSerial)) {
    return { ok: false, code: 'VOUCHER_SERIAL_INVALID' }
  }

  return {
    ok: true,
    cleanSerial,
    cleanFileName,
  }
}

export function validateRefundDraft(input: {
  readonly pspConnected: boolean
  readonly actorRole: MerchantActorRole
  readonly canInitiateRefund?: boolean
  readonly transaction: NormalizedLedgerTransaction | null
  readonly amountMajor: string
  readonly reason: string
  readonly note?: string
}):
  | {
      readonly ok: true
      readonly refundMinor: bigint
      readonly remainingMinor: bigint
      readonly reason: RefundReasonCode
      readonly cleanNote: string
    }
  | { readonly ok: false; readonly code: RefundValidationErrorCode } {
  if (!input.pspConnected) {
    return { ok: false, code: 'PSP_UNCONNECTED' }
  }
  if (!canRoleInitiateRefund(input.actorRole, input.canInitiateRefund)) {
    return { ok: false, code: 'ROLE_UNAUTHORIZED' }
  }
  const { transaction } = input
  if (!transaction?.paymentRequestId) {
    return { ok: false, code: 'TRANSACTION_REQUIRED' }
  }
  if (transaction.channelSource !== 'PSP_ONLINE') {
    return { ok: false, code: 'OFFLINE_CHANNEL_UNSUPPORTED' }
  }
  if (transaction.refundableMinor <= 0n) {
    return { ok: false, code: 'REFUNDABLE_EXHAUSTED' }
  }

  const parsed = parseMajorToMinorBigInt(input.amountMajor, transaction.currency)
  if (!parsed.ok) {
    if (parsed.code === 'EMPTY') return { ok: false, code: 'AMOUNT_EMPTY' }
    if (parsed.code === 'NON_POSITIVE') return { ok: false, code: 'AMOUNT_NON_POSITIVE' }
    if (parsed.code === 'OUT_OF_RANGE') return { ok: false, code: 'AMOUNT_OUT_OF_RANGE' }
    return { ok: false, code: 'AMOUNT_INVALID_FORMAT' }
  }

  if (parsed.minor > transaction.refundableMinor) {
    return { ok: false, code: 'AMOUNT_EXCEEDS_REFUNDABLE' }
  }

  if (!(REFUND_REASON_CODES as readonly string[]).includes(input.reason)) {
    return { ok: false, code: 'REASON_REQUIRED' }
  }

  return {
    ok: true,
    refundMinor: parsed.minor,
    remainingMinor: transaction.refundableMinor - parsed.minor,
    reason: input.reason as RefundReasonCode,
    cleanNote: redactRawUuids((input.note ?? '').trim().slice(0, 280), 'REF'),
  }
}

export function validateOx01TotpCode(
  raw: string,
): { readonly ok: true; readonly code: string } | { readonly ok: false; readonly reason: 'EMPTY' | 'INVALID_FORMAT' } {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { ok: false, reason: 'EMPTY' }
  }
  if (!TOTP_SIX_DIGITS_RE.test(trimmed)) {
    return { ok: false, reason: 'INVALID_FORMAT' }
  }
  return { ok: true, code: trimmed }
}

export function deriveRefundTimelineSteps(record: NormalizedRefundRecord): readonly RefundTimelineStepDescriptor[] {
  if (record.status === 'SUBMITTED') {
    return [
      { stepKey: 'SUBMITTED', state: 'current', timestampDisplay: record.submittedAtDisplay },
      { stepKey: 'PSP_PROCESSING', state: 'pending', timestampDisplay: null },
      { stepKey: 'OUTCOME', state: 'pending', outcomeKind: 'PENDING', timestampDisplay: null },
    ]
  }
  if (record.status === 'PSP_PROCESSING') {
    return [
      { stepKey: 'SUBMITTED', state: 'done', timestampDisplay: record.submittedAtDisplay },
      { stepKey: 'PSP_PROCESSING', state: 'current', timestampDisplay: record.processingAtDisplay ?? record.submittedAtDisplay },
      { stepKey: 'OUTCOME', state: 'pending', outcomeKind: 'PENDING', timestampDisplay: null },
    ]
  }
  if (record.status === 'FAILED') {
    return [
      { stepKey: 'SUBMITTED', state: 'done', timestampDisplay: record.submittedAtDisplay },
      { stepKey: 'PSP_PROCESSING', state: 'done', timestampDisplay: record.processingAtDisplay ?? record.submittedAtDisplay },
      { stepKey: 'OUTCOME', state: 'failed', outcomeKind: 'FAILED', timestampDisplay: record.completedAtDisplay },
    ]
  }
  return [
    { stepKey: 'SUBMITTED', state: 'done', timestampDisplay: record.submittedAtDisplay },
    { stepKey: 'PSP_PROCESSING', state: 'done', timestampDisplay: record.processingAtDisplay ?? record.submittedAtDisplay },
    { stepKey: 'OUTCOME', state: 'done', outcomeKind: 'SUCCEEDED', timestampDisplay: record.completedAtDisplay },
  ]
}
