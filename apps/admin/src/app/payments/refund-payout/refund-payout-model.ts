// 收款退款、水单人工核销与收款账户 24 小时冷静期纯领域模型（RSC 服务端与客户端同构复用，零客户端指令）。
// 全程使用 BigInt 最小货币单位整数运算，杜绝 IEEE-754 浮点精度误差，并全局脱敏 36 位原始 UUID。

import type zhMessages from './messages.zh-CN.json'

export type PaymentRefundPayoutMessages = typeof zhMessages

export const COOLDOWN_WINDOW_MS = 24 * 60 * 60 * 1000 // 86,400,000 ms (24h)
export const MAX_PAYMENT_MINOR_UNITS = 9_999_999_999_999_999_999n

export const SUPPORTED_SETTLEMENT_CURRENCIES = ['USD', 'EUR', 'GBP', 'CNY', 'HKD', 'JPY', 'SGD', 'AUD', 'CAD', 'KWD'] as const

export const PAYMENT_REFUND_REASON_CODES = ['BUYER_ORDER_CANCELLED', 'PARTIAL_SHIPMENT_SHORTAGE', 'QUALITY_CONCESSION', 'DUPLICATE_REMITTANCE'] as const
export type PaymentRefundReasonCode = (typeof PAYMENT_REFUND_REASON_CODES)[number]

export const PSP_CHANNEL_MODES = ['PSP_LIVE', 'PSP_SANDBOX', 'OFFLINE_MANUAL', 'B007_UNCONNECTED'] as const
export type PspChannelMode = (typeof PSP_CHANNEL_MODES)[number]

export const SANDBOX_CHECK_STATES = ['RM45_CHECK_REQUIRED', 'RM46_RECEIPT_INCOMPLETE', 'RM47_SANDBOX_VERIFIED'] as const
export type SandboxCheckState = (typeof SANDBOX_CHECK_STATES)[number]

export type SandboxCheckItemKey = 'WEBHOOK_SIGNATURE' | 'TEST_CAPTURE' | 'TEST_REFUND_CALLBACK'
export type EntityRefPrefix = 'PAY' | 'RFD' | 'SLP' | 'ACC' | 'QTE' | 'PSP' | 'RCP' | 'SCP' | 'REF'

export type PaymentCollectionStatus = 'SUCCEEDED' | 'PARTIALLY_REFUNDED' | 'REFUNDED' | 'PENDING'
export type OfflineSlipStatus = 'PENDING_REVIEW' | 'RECONCILED'

export type MinorAmountParseErrorCode = 'EMPTY' | 'INVALID_FORMAT' | 'NON_POSITIVE' | 'OUT_OF_RANGE'
export type MinorAmountParseResult = { readonly ok: true; readonly minor: bigint } | { readonly ok: false; readonly code: MinorAmountParseErrorCode }

export type RefundValidationErrorCode =
  | 'PAYMENT_NOT_SELECTED'
  | 'PSP_CHANNEL_UNAVAILABLE'
  | 'PAYMENT_NOT_REFUNDABLE'
  | 'AMOUNT_EMPTY'
  | 'AMOUNT_INVALID_FORMAT'
  | 'AMOUNT_NON_POSITIVE'
  | 'AMOUNT_OUT_OF_RANGE'
  | 'AMOUNT_EXCEEDS_REFUNDABLE'
  | 'REASON_REQUIRED'

export type ReconcileValidationErrorCode =
  | 'SLIP_ALREADY_RECONCILED'
  | 'VOUCHER_CHECK_REQUIRED'
  | 'SERIAL_INVALID'
  | 'CURRENCY_MISMATCH'
  | 'AMOUNT_EMPTY'
  | 'AMOUNT_INVALID_FORMAT'
  | 'AMOUNT_MISMATCH'
  | 'FINAL_CONFIRM_REQUIRED'
  | 'SUBMIT_FAILED'
  | 'DETAILS_REJECTED'
  | 'SERIAL_RECORDED'
  | 'OVER_DUE'
  | 'POSSIBLE_DUPLICATE'

export type UpdateAccountValidationErrorCode = 'BANK_NAME_REQUIRED' | 'HOLDER_REQUIRED' | 'LAST4_INVALID' | 'ACK_REQUIRED'

export type CreateRequestValidationErrorCode =
  | 'ACCOUNT_REQUIRED'
  | 'ACCOUNT_COOLDOWN_LOCKED'
  | 'QUOTE_REF_REQUIRED'
  | 'AMOUNT_EMPTY'
  | 'AMOUNT_INVALID_FORMAT'
  | 'AMOUNT_NON_POSITIVE'
  | 'AMOUNT_OUT_OF_RANGE'
  | 'SUBMIT_FAILED'

export interface RefundablePaymentItemInput {
  readonly id: string
  readonly quoteId?: string
  readonly quoteNumber: string
  readonly buyerName: string
  readonly settlementMethod: 'PSP' | 'BANK_TRANSFER'
  readonly providerLabel?: string
  readonly currency: string
  readonly paidMinor: bigint | number | string
  readonly refundedMinor?: bigint | number | string
  /** Part of refundedMinor that is recorded here and not yet sent to the provider */
  readonly pendingRefundMinor?: bigint | number | string
  readonly status: PaymentCollectionStatus
  readonly settledAtIso: string
}

export interface NormalizedRefundablePaymentItem {
  readonly rawId: string
  readonly shortRef: string
  readonly quoteShortRef: string
  readonly quoteNumber: string
  readonly buyerName: string
  readonly settlementMethod: 'PSP' | 'BANK_TRANSFER'
  readonly providerLabel: string
  readonly currency: string
  readonly paidMinor: bigint
  readonly refundedMinor: bigint
  readonly refundableMinor: bigint
  readonly pendingRefundMinor: bigint
  readonly status: PaymentCollectionStatus
  readonly settledAtDisplay: string
}

export interface OfflineBankSlipItemInput {
  readonly id: string
  readonly paymentRequestId: string
  readonly quoteNumber: string
  readonly payerName: string
  readonly payerBankName: string
  readonly expectedCurrency: string
  readonly expectedAmountMinor: bigint | number | string
  /** What the payment request still waits for; more than the slip amount means the slip is short */
  readonly amountDueMinor?: bigint | number | string
  readonly uploadedSlipSerial?: string
  readonly voucherFileName: string
  readonly submittedAtIso: string
  readonly status?: OfflineSlipStatus
}

export interface NormalizedOfflineBankSlipItem {
  readonly rawId: string
  readonly shortRef: string
  readonly paymentShortRef: string
  readonly quoteNumber: string
  readonly payerName: string
  readonly payerBankName: string
  readonly expectedCurrency: string
  readonly expectedAmountMinor: bigint
  readonly amountDueMinor: bigint
  readonly uploadedSlipSerial: string
  readonly voucherFileName: string
  readonly submittedAtDisplay: string
  readonly status: OfflineSlipStatus
}

export interface PayoutAccountItemInput {
  readonly id: string
  readonly label: string
  readonly bankName: string
  readonly accountHolder: string
  readonly currency: string
  readonly accountLast4: string
  readonly boundAtIso?: string | null
  readonly updatedAtIso?: string | null
  readonly cooldownUntilIso?: string | null
}

export interface NormalizedPayoutAccountItem {
  readonly rawId: string
  readonly shortRef: string
  readonly label: string
  readonly bankName: string
  readonly accountHolder: string
  readonly currency: string
  readonly accountLast4: string
  readonly boundAtIso: string | null
  readonly updatedAtIso: string | null
  readonly cooldownUntilIso: string | null
}

export interface PayoutAccountCooldownEvaluation {
  readonly isLocked: boolean
  readonly remainingMs: number
  readonly remainingHours: number
  readonly remainingMinutes: number
  readonly unlockAtIso: string | null
}

export interface SandboxChecksInput {
  readonly attempted?: boolean
  readonly webhookSignatureVerified?: boolean
  readonly testCaptureSucceeded?: boolean
  readonly testRefundCallbackReceived?: boolean
  readonly liveCredentialsReady?: boolean
  readonly checkedAtIso?: string | null
}

export interface PaymentRefundPayoutSnapshotInput {
  readonly b007Connected?: boolean
  readonly pspMode?: PspChannelMode | 'UNCONNECTED'
  readonly livemode?: boolean | null
  readonly pspProviderName?: string | null
  readonly stepUpEnrolled?: boolean
  readonly sandboxChecks?: SandboxChecksInput | null
  readonly payments?: readonly RefundablePaymentItemInput[]
  readonly bankSlips?: readonly OfflineBankSlipItemInput[]
  readonly payoutAccounts?: readonly PayoutAccountItemInput[]
  readonly notOffered?: readonly string[]
}

export interface DerivedChannelAndSandboxStatus {
  readonly channelMode: PspChannelMode
  readonly sandboxState: SandboxCheckState
  readonly checkMap: Readonly<Record<SandboxCheckItemKey, boolean>>
  readonly missingSandboxReceipts: readonly SandboxCheckItemKey[]
  readonly liveCredentialsReady: boolean
  readonly canOnlinePspRefund: boolean
  readonly canActivateLiveMode: boolean
  readonly providerDisplay: string
}

export interface NormalizedPaymentRefundPayoutSnapshot {
  readonly channelStatus: DerivedChannelAndSandboxStatus
  readonly stepUpEnrolled: boolean
  readonly payments: readonly NormalizedRefundablePaymentItem[]
  readonly bankSlips: readonly NormalizedOfflineBankSlipItem[]
  readonly payoutAccounts: readonly NormalizedPayoutAccountItem[]
  readonly accountChangeOffered: boolean
  readonly payoutRequestOffered: boolean
}

const ZERO_DECIMAL_CURRENCIES = new Set(['BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF'])

const THREE_DECIMAL_CURRENCIES = new Set(['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND'])

const RAW_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const SIGNED_INTEGER_RE = /^-?\d+$/
const UNSIGNED_MAJOR_RE = /^(?:0|[1-9]\d{0,18})(?:\.(\d+))?$/
const BANK_SERIAL_RE = /^[A-Za-z0-9][A-Za-z0-9_/-]{4,63}$/
const TOTP_SIX_DIGITS_RE = /^\d{6}$/
const LAST4_DIGITS_RE = /^\d{4}$/

function fnv1aShortCode(seed: string): string {
  let hash = 2166136261
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(0, 6)
}

function clampBigIntUpper(value: bigint, ceiling: bigint): bigint {
  if (value > ceiling) return ceiling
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

export function toShortEntityRef(rawId: string, prefix: EntityRefPrefix = 'REF'): string {
  const trimmed = rawId.trim()
  if (trimmed.length === 0) {
    return `${prefix}-000000`
  }
  if (!containsRawUuid(trimmed) && /^[A-Z0-9][A-Z0-9_-]{2,23}$/i.test(trimmed)) {
    return trimmed.toUpperCase()
  }
  return `${prefix}-${fnv1aShortCode(trimmed.toLowerCase())}`
}

export function buildScopeHashKey(tenantId: string, userId: string, locale: string): string {
  return `SCP-${fnv1aShortCode(`${tenantId}:${userId}:${locale}`)}`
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
  if (minor > MAX_PAYMENT_MINOR_UNITS) {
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

export function formatUtcDisplay(iso: string | null | undefined): string {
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

export function normalizeRefundablePaymentItem(input: RefundablePaymentItemInput): NormalizedRefundablePaymentItem {
  const currency = normalizeCurrencyCode(input.currency)
  const paidMinor = toMinorBigInt(input.paidMinor)
  const rawRefunded = toMinorBigInt(input.refundedMinor)
  const refundedMinor = clampBigIntUpper(rawRefunded, paidMinor)
  const isSettledState = input.status === 'SUCCEEDED' || input.status === 'PARTIALLY_REFUNDED'
  const refundableMinor = isSettledState && paidMinor > refundedMinor ? paidMinor - refundedMinor : 0n

  return {
    rawId: input.id.trim() || 'payment-unknown',
    shortRef: toShortEntityRef(input.id, 'PAY'),
    quoteShortRef: toShortEntityRef(input.quoteId ?? input.quoteNumber, 'QTE'),
    quoteNumber: redactRawUuids(input.quoteNumber.trim() || '-'),
    buyerName: redactRawUuids(input.buyerName.trim() || '-'),
    settlementMethod: input.settlementMethod === 'BANK_TRANSFER' ? 'BANK_TRANSFER' : 'PSP',
    providerLabel: redactRawUuids((input.providerLabel ?? 'PSP').trim()),
    currency,
    paidMinor,
    refundedMinor,
    refundableMinor,
    pendingRefundMinor: clampBigIntUpper(toMinorBigInt(input.pendingRefundMinor), refundedMinor),
    status: refundableMinor === 0n && paidMinor > 0n && refundedMinor === paidMinor ? 'REFUNDED' : input.status,
    settledAtDisplay: formatUtcDisplay(input.settledAtIso),
  }
}

export function validatePaymentRefundInput(params: {
  readonly channelMode: PspChannelMode
  readonly payment: NormalizedRefundablePaymentItem | null
  readonly amountMajor: string
  readonly reasonCode: string
  readonly note?: string
}):
  | {
      readonly ok: true
      readonly refundMinor: bigint
      readonly remainingRefundableMinor: bigint
      readonly reasonCode: PaymentRefundReasonCode
      readonly cleanNote: string
    }
  | { readonly ok: false; readonly errors: Partial<Record<'payment' | 'channel' | 'amount' | 'reason', RefundValidationErrorCode>> } {
  const errors: Partial<Record<'payment' | 'channel' | 'amount' | 'reason', RefundValidationErrorCode>> = {}

  if (!params.payment) {
    errors.payment = 'PAYMENT_NOT_SELECTED'
    return { ok: false, errors }
  }

  if (params.payment.settlementMethod === 'PSP' && (params.channelMode === 'B007_UNCONNECTED' || params.channelMode === 'OFFLINE_MANUAL')) {
    errors.channel = 'PSP_CHANNEL_UNAVAILABLE'
  }

  if (params.payment.refundableMinor <= 0n || (params.payment.status !== 'SUCCEEDED' && params.payment.status !== 'PARTIALLY_REFUNDED')) {
    errors.payment = 'PAYMENT_NOT_REFUNDABLE'
  }

  const parsedAmount = parseMajorToMinorBigInt(params.amountMajor, params.payment.currency)
  let validMinor = 0n
  if (!parsedAmount.ok) {
    if (parsedAmount.code === 'EMPTY') errors.amount = 'AMOUNT_EMPTY'
    else if (parsedAmount.code === 'NON_POSITIVE') errors.amount = 'AMOUNT_NON_POSITIVE'
    else if (parsedAmount.code === 'OUT_OF_RANGE') errors.amount = 'AMOUNT_OUT_OF_RANGE'
    else errors.amount = 'AMOUNT_INVALID_FORMAT'
  } else if (parsedAmount.minor > params.payment.refundableMinor) {
    errors.amount = 'AMOUNT_EXCEEDS_REFUNDABLE'
  } else {
    validMinor = parsedAmount.minor
  }

  const matchedReason = PAYMENT_REFUND_REASON_CODES.find((code) => code === params.reasonCode)
  if (!matchedReason) {
    errors.reason = 'REASON_REQUIRED'
  }

  if (Object.keys(errors).length > 0 || !matchedReason) {
    return { ok: false, errors }
  }

  return {
    ok: true,
    refundMinor: validMinor,
    remainingRefundableMinor: params.payment.refundableMinor - validMinor,
    reasonCode: matchedReason,
    cleanNote: redactRawUuids((params.note ?? '').trim().slice(0, 400)),
  }
}

export function applyRefundToPaymentItem(item: NormalizedRefundablePaymentItem, refundedDeltaMinor: bigint): NormalizedRefundablePaymentItem {
  const delta = refundedDeltaMinor > 0n ? refundedDeltaMinor : 0n
  const nextRefunded = clampBigIntUpper(item.refundedMinor + delta, item.paidMinor)
  const nextRefundable = item.paidMinor > nextRefunded ? item.paidMinor - nextRefunded : 0n
  const nextStatus: PaymentCollectionStatus = nextRefundable === 0n ? 'REFUNDED' : 'PARTIALLY_REFUNDED'

  return {
    ...item,
    refundedMinor: nextRefunded,
    refundableMinor: nextRefundable,
    pendingRefundMinor: item.pendingRefundMinor + delta,
    status: nextStatus,
  }
}

export function normalizeOfflineBankSlipItem(input: OfflineBankSlipItemInput): NormalizedOfflineBankSlipItem {
  const expectedCurrency = normalizeCurrencyCode(input.expectedCurrency)
  return {
    rawId: input.id.trim() || 'slip-unknown',
    shortRef: toShortEntityRef(input.id, 'SLP'),
    paymentShortRef: toShortEntityRef(input.paymentRequestId, 'PAY'),
    quoteNumber: redactRawUuids(input.quoteNumber.trim() || '-'),
    payerName: redactRawUuids(input.payerName.trim() || '-'),
    payerBankName: redactRawUuids(input.payerBankName.trim() || '-'),
    expectedCurrency,
    expectedAmountMinor: toMinorBigInt(input.expectedAmountMinor),
    amountDueMinor: toMinorBigInt(input.amountDueMinor),
    uploadedSlipSerial: redactRawUuids((input.uploadedSlipSerial ?? '').trim()),
    voucherFileName: redactRawUuids(input.voucherFileName.trim() || 'bank-slip.pdf'),
    submittedAtDisplay: formatUtcDisplay(input.submittedAtIso),
    status: input.status === 'RECONCILED' ? 'RECONCILED' : 'PENDING_REVIEW',
  }
}

export function validateBankSlipReconcileInput(params: {
  readonly slip: NormalizedOfflineBankSlipItem | null
  readonly bankSerialInput: string
  readonly receivedCurrencyInput: string
  readonly receivedAmountMajor: string
  readonly voucherChecked: boolean
  readonly finalDoubleConfirmed?: boolean
  readonly requireFinalConfirm?: boolean
}):
  | {
      readonly ok: true
      readonly receivedMinor: bigint
      readonly normalizedSerial: string
      readonly currency: string
    }
  | {
      readonly ok: false
      readonly errors: Partial<Record<'slip' | 'voucher' | 'bankSerial' | 'currency' | 'amount' | 'finalConfirm', ReconcileValidationErrorCode>>
    } {
  const errors: Partial<Record<'slip' | 'voucher' | 'bankSerial' | 'currency' | 'amount' | 'finalConfirm', ReconcileValidationErrorCode>> = {}

  if (!params.slip || params.slip.status === 'RECONCILED') {
    errors.slip = 'SLIP_ALREADY_RECONCILED'
    return { ok: false, errors }
  }

  if (!params.voucherChecked) {
    errors.voucher = 'VOUCHER_CHECK_REQUIRED'
  }

  const serial = params.bankSerialInput.trim().toUpperCase()
  if (!BANK_SERIAL_RE.test(serial)) {
    errors.bankSerial = 'SERIAL_INVALID'
  }

  const normalizedCurrency = normalizeCurrencyCode(params.receivedCurrencyInput)
  if (normalizedCurrency !== params.slip.expectedCurrency) {
    errors.currency = 'CURRENCY_MISMATCH'
  }

  const parsedAmount = parseMajorToMinorBigInt(params.receivedAmountMajor, params.slip.expectedCurrency)
  let receivedMinor = 0n
  if (!parsedAmount.ok) {
    errors.amount = parsedAmount.code === 'EMPTY' ? 'AMOUNT_EMPTY' : 'AMOUNT_INVALID_FORMAT'
  } else if (parsedAmount.minor !== params.slip.expectedAmountMinor) {
    errors.amount = 'AMOUNT_MISMATCH'
  } else {
    receivedMinor = parsedAmount.minor
  }

  if (params.requireFinalConfirm && !params.finalDoubleConfirmed) {
    errors.finalConfirm = 'FINAL_CONFIRM_REQUIRED'
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors }
  }

  return {
    ok: true,
    receivedMinor,
    normalizedSerial: serial,
    currency: normalizedCurrency,
  }
}

export function normalizePayoutAccountItem(input: PayoutAccountItemInput): NormalizedPayoutAccountItem {
  const digits = input.accountLast4.replace(/\D/g, '').slice(-4).padStart(4, '0')
  return {
    rawId: input.id.trim() || 'account-unknown',
    shortRef: toShortEntityRef(input.id, 'ACC'),
    label: redactRawUuids(input.label.trim() || '-'),
    bankName: redactRawUuids(input.bankName.trim() || '-'),
    accountHolder: redactRawUuids(input.accountHolder.trim() || '-'),
    currency: normalizeCurrencyCode(input.currency),
    accountLast4: digits,
    boundAtIso: input.boundAtIso ?? null,
    updatedAtIso: input.updatedAtIso ?? null,
    cooldownUntilIso: input.cooldownUntilIso ?? null,
  }
}

export function evaluatePayoutAccountCooldown(
  account: {
    readonly boundAtIso?: string | null
    readonly updatedAtIso?: string | null
    readonly cooldownUntilIso?: string | null
  },
  nowMs: number,
): PayoutAccountCooldownEvaluation {
  const explicitUnlockMs = account.cooldownUntilIso ? Date.parse(account.cooldownUntilIso) : Number.NaN
  const anchorIso = account.updatedAtIso ?? account.boundAtIso ?? null
  const anchorMs = anchorIso ? Date.parse(anchorIso) : Number.NaN

  let unlockAtMs: number
  if (Number.isFinite(explicitUnlockMs)) {
    unlockAtMs = explicitUnlockMs
  } else if (Number.isFinite(anchorMs)) {
    unlockAtMs = anchorMs + COOLDOWN_WINDOW_MS
  } else {
    // 缺失可信绑定/变更时间戳时按失败关闭处理，防止绕过 24 小时冷静期
    return {
      isLocked: true,
      remainingMs: COOLDOWN_WINDOW_MS,
      remainingHours: 24,
      remainingMinutes: 0,
      unlockAtIso: null,
    }
  }

  const remainingMs = Math.max(0, unlockAtMs - nowMs)
  if (remainingMs <= 0) {
    return {
      isLocked: false,
      remainingMs: 0,
      remainingHours: 0,
      remainingMinutes: 0,
      unlockAtIso: new Date(unlockAtMs).toISOString(),
    }
  }

  const totalMinutes = Math.ceil(remainingMs / 60_000)
  const remainingHours = Math.floor(totalMinutes / 60)
  const remainingMinutes = totalMinutes % 60

  return {
    isLocked: true,
    remainingMs,
    remainingHours,
    remainingMinutes,
    unlockAtIso: new Date(unlockAtMs).toISOString(),
  }
}

export function validateUpdatePayoutAccountInput(params: {
  readonly bankName: string
  readonly accountHolder: string
  readonly currency: string
  readonly accountLast4: string
  readonly acknowledgeCooldown: boolean
}):
  | {
      readonly ok: true
      readonly cleanBankName: string
      readonly cleanHolder: string
      readonly currency: string
      readonly accountLast4: string
    }
  | { readonly ok: false; readonly errors: Partial<Record<'bankName' | 'accountHolder' | 'accountLast4' | 'ack', UpdateAccountValidationErrorCode>> } {
  const errors: Partial<Record<'bankName' | 'accountHolder' | 'accountLast4' | 'ack', UpdateAccountValidationErrorCode>> = {}
  const cleanBankName = redactRawUuids(params.bankName.trim())
  const cleanHolder = redactRawUuids(params.accountHolder.trim())
  const trimmedLast4 = params.accountLast4.trim()

  if (cleanBankName.length < 2) {
    errors.bankName = 'BANK_NAME_REQUIRED'
  }
  if (cleanHolder.length < 2) {
    errors.accountHolder = 'HOLDER_REQUIRED'
  }
  if (!LAST4_DIGITS_RE.test(trimmedLast4)) {
    errors.accountLast4 = 'LAST4_INVALID'
  }
  if (!params.acknowledgeCooldown) {
    errors.ack = 'ACK_REQUIRED'
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors }
  }

  return {
    ok: true,
    cleanBankName,
    cleanHolder,
    currency: normalizeCurrencyCode(params.currency),
    accountLast4: trimmedLast4,
  }
}

export function validateCreatePaymentOrPayoutInput(params: {
  readonly account: NormalizedPayoutAccountItem | null
  readonly quoteRef: string
  readonly amountMajor: string
  readonly currency?: string
  readonly nowMs: number
}):
  | {
      readonly ok: true
      readonly amountMinor: bigint
      readonly cleanQuoteRef: string
      readonly accountShortRef: string
    }
  | {
      readonly ok: false
      readonly errors: Partial<Record<'account' | 'quoteRef' | 'amount', CreateRequestValidationErrorCode>>
      readonly cooldown?: PayoutAccountCooldownEvaluation
    } {
  const errors: Partial<Record<'account' | 'quoteRef' | 'amount', CreateRequestValidationErrorCode>> = {}

  if (!params.account) {
    errors.account = 'ACCOUNT_REQUIRED'
    return { ok: false, errors }
  }

  const cooldown = evaluatePayoutAccountCooldown(params.account, params.nowMs)
  if (cooldown.isLocked) {
    errors.account = 'ACCOUNT_COOLDOWN_LOCKED'
  }

  const cleanQuoteRef = redactRawUuids(params.quoteRef.trim())
  if (cleanQuoteRef.length < 2) {
    errors.quoteRef = 'QUOTE_REF_REQUIRED'
  }

  const targetCurrency = normalizeCurrencyCode(params.currency ?? params.account.currency)
  const parsedAmount = parseMajorToMinorBigInt(params.amountMajor, targetCurrency)
  let validMinor = 0n
  if (!parsedAmount.ok) {
    if (parsedAmount.code === 'EMPTY') errors.amount = 'AMOUNT_EMPTY'
    else if (parsedAmount.code === 'NON_POSITIVE') errors.amount = 'AMOUNT_NON_POSITIVE'
    else if (parsedAmount.code === 'OUT_OF_RANGE') errors.amount = 'AMOUNT_OUT_OF_RANGE'
    else errors.amount = 'AMOUNT_INVALID_FORMAT'
  } else {
    validMinor = parsedAmount.minor
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors, cooldown }
  }

  return {
    ok: true,
    amountMinor: validMinor,
    cleanQuoteRef,
    accountShortRef: params.account.shortRef,
  }
}

export function deriveChannelAndSandboxStatus(input?: PaymentRefundPayoutSnapshotInput | null): DerivedChannelAndSandboxStatus {
  const rawMode = input?.pspMode
  const b007Connected = input?.b007Connected !== false && rawMode !== 'UNCONNECTED' && rawMode !== 'B007_UNCONNECTED'

  let channelMode: PspChannelMode
  if (!b007Connected) {
    channelMode = 'B007_UNCONNECTED'
  } else if (rawMode === 'OFFLINE_MANUAL') {
    channelMode = 'OFFLINE_MANUAL'
  } else if (rawMode === 'PSP_LIVE' && input?.livemode === true) {
    channelMode = 'PSP_LIVE'
  } else {
    channelMode = 'PSP_SANDBOX'
  }

  const checks = input?.sandboxChecks
  const checkMap: Readonly<Record<SandboxCheckItemKey, boolean>> = {
    WEBHOOK_SIGNATURE: checks?.webhookSignatureVerified === true,
    TEST_CAPTURE: checks?.testCaptureSucceeded === true,
    TEST_REFUND_CALLBACK: checks?.testRefundCallbackReceived === true,
  }

  const missing: SandboxCheckItemKey[] = []
  if (!checkMap.WEBHOOK_SIGNATURE) missing.push('WEBHOOK_SIGNATURE')
  if (!checkMap.TEST_CAPTURE) missing.push('TEST_CAPTURE')
  if (!checkMap.TEST_REFUND_CALLBACK) missing.push('TEST_REFUND_CALLBACK')

  const attempted = checks?.attempted === true || checkMap.WEBHOOK_SIGNATURE || checkMap.TEST_CAPTURE || checkMap.TEST_REFUND_CALLBACK

  let sandboxState: SandboxCheckState
  if (!attempted) {
    sandboxState = 'RM45_CHECK_REQUIRED'
  } else if (missing.length > 0) {
    sandboxState = 'RM46_RECEIPT_INCOMPLETE'
  } else {
    sandboxState = 'RM47_SANDBOX_VERIFIED'
  }

  const liveCredentialsReady = checks?.liveCredentialsReady === true
  const canOnlinePspRefund = channelMode === 'PSP_LIVE' || channelMode === 'PSP_SANDBOX'
  const canActivateLiveMode = channelMode === 'PSP_SANDBOX' && b007Connected && sandboxState === 'RM47_SANDBOX_VERIFIED' && liveCredentialsReady

  return {
    channelMode,
    sandboxState,
    checkMap,
    missingSandboxReceipts: missing,
    liveCredentialsReady,
    canOnlinePspRefund,
    canActivateLiveMode,
    providerDisplay: redactRawUuids((input?.pspProviderName ?? 'PSP').trim() || 'PSP'),
  }
}

export function normalizePaymentRefundPayoutSnapshot(input?: PaymentRefundPayoutSnapshotInput | null): NormalizedPaymentRefundPayoutSnapshot {
  return {
    channelStatus: deriveChannelAndSandboxStatus(input),
    stepUpEnrolled: input?.stepUpEnrolled !== false,
    payments: (input?.payments ?? []).map(normalizeRefundablePaymentItem),
    bankSlips: (input?.bankSlips ?? []).map(normalizeOfflineBankSlipItem),
    payoutAccounts: (input?.payoutAccounts ?? []).map(normalizePayoutAccountItem),
    accountChangeOffered: !input?.notOffered?.includes('PAYOUT_ACCOUNT_CHANGE'),
    payoutRequestOffered: !input?.notOffered?.includes('PAYOUT_REQUEST'),
  }
}

export function formatCooldownRemainingText(template: string, cooldown: PayoutAccountCooldownEvaluation): string {
  return template.replace('{hours}', String(cooldown.remainingHours)).replace('{minutes}', String(cooldown.remainingMinutes))
}
