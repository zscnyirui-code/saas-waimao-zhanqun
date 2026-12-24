// 水单核销财务门禁、无损 BigInt 全额/部分退款校验、争议举证倒计时与 36 位 UUID 脱敏纯领域模型（服务端与客户端同构复用，零客户端指令）。

import type zhMessages from './messages.zh-CN.json'

export type ReconcileDisputeCopy = typeof zhMessages

export const MAX_SAFE_MINOR_UNITS = 9_999_999_999_999_999_999n

export const RECONCILE_ACTOR_ROLES = ['owner', 'finance', 'sales', 'editor', 'viewer'] as const
export type ReconcileActorRole = (typeof RECONCILE_ACTOR_ROLES)[number]

export type RefundMode = 'FULL' | 'PARTIAL'

export const DISPUTE_EVIDENCE_KINDS = ['CONTRACT_INVOICE', 'COMMUNICATION_LOG', 'LOGISTICS_PROOF'] as const
export type DisputeEvidenceKind = (typeof DISPUTE_EVIDENCE_KINDS)[number]

export type ShortRefPrefix = 'PAY' | 'SLP' | 'RCN' | 'RF' | 'DSP' | 'EVD' | 'QTE' | 'SCP' | 'REF'

export type MinorParseErrorCode = 'EMPTY' | 'INVALID_FORMAT' | 'NON_POSITIVE' | 'OUT_OF_RANGE'
export type MinorParseResult = { readonly ok: true; readonly minor: bigint } | { readonly ok: false; readonly code: MinorParseErrorCode }

export type SlipReconcileErrorCode = 'ROLE_FORBIDDEN' | 'ALREADY_RECONCILED' | 'AMOUNT_MISMATCH' | 'MEMO_MISMATCH' | 'NOTE_REQUIRED'

export type RefundValidationErrorCode =
  | 'GATEWAY_DISCONNECTED'
  | 'ROLE_FORBIDDEN'
  | 'ORDER_REQUIRED'
  | 'REFUNDABLE_EXHAUSTED'
  | 'AMOUNT_EMPTY'
  | 'AMOUNT_INVALID_FORMAT'
  | 'AMOUNT_NON_POSITIVE'
  | 'AMOUNT_OUT_OF_RANGE'
  | 'AMOUNT_EXCEEDS_BALANCE'
  | 'REASON_REQUIRED'

export interface BankSlipItemInput {
  readonly id: string
  readonly paymentRequestId: string
  readonly quoteNumber: string
  readonly payerName: string
  readonly payerAccountTail?: string | null
  readonly currency: string
  readonly expectedAmountMinor: bigint | number | string
  readonly slipAmountMinor: bigint | number | string
  readonly expectedMemo: string
  readonly slipMemo: string
  readonly slipSerial: string
  readonly slipFileName: string
  readonly submittedAtIso: string
  readonly status?: 'PENDING_REVIEW' | 'RECONCILED'
  readonly reconciledReceiptNo?: string | null
  readonly reconciledNote?: string | null
}

export interface NormalizedBankSlipItem {
  readonly rawId: string
  readonly shortRef: string
  readonly paymentRequestId: string
  readonly paymentShortRef: string
  readonly quoteNumber: string
  readonly payerMasked: string
  readonly currency: string
  readonly expectedAmountMinor: bigint
  readonly slipAmountMinor: bigint
  readonly expectedMemo: string
  readonly slipMemo: string
  readonly normalizedExpectedMemo: string
  readonly normalizedSlipMemo: string
  readonly amountMatched: boolean
  readonly memoMatched: boolean
  readonly fullyMatched: boolean
  readonly slipSerial: string
  readonly slipFileName: string
  readonly submittedAtIso: string
  readonly submittedAtDisplay: string
  readonly status: 'PENDING_REVIEW' | 'RECONCILED'
  readonly reconciledReceiptNo: string | null
  readonly reconciledNote: string | null
}

export interface RefundOrderItemInput {
  readonly paymentRequestId: string
  readonly quoteNumber: string
  readonly buyerName: string
  readonly currency: string
  readonly paidAmountMinor: bigint | number | string
  readonly refundedAmountMinor?: bigint | number | string
  readonly pendingRefundMinor?: bigint | number | string
  readonly channelLabel?: string
  readonly settledAtIso: string
}

export interface NormalizedRefundOrderItem {
  readonly paymentRequestId: string
  readonly paymentShortRef: string
  readonly quoteNumber: string
  readonly buyerDisplay: string
  readonly currency: string
  readonly paidAmountMinor: bigint
  readonly refundedAmountMinor: bigint
  /** Requested but not yet confirmed by the provider. */
  readonly pendingRefundMinor: bigint
  readonly refundableBalanceMinor: bigint
  readonly channelDisplay: string
  readonly settledAtIso: string
  readonly settledAtDisplay: string
}

export interface DisputeChecklistEntryInput {
  readonly kind?: DisputeEvidenceKind | string
  readonly item?: string
  readonly ready?: boolean
  readonly status?: 'READY' | 'MISSING'
  readonly referenceNote?: string
}

export interface DisputeChecklistItemState {
  readonly kind: DisputeEvidenceKind
  readonly ready: boolean
  readonly referenceNote: string
}

export interface DisputeCaseItemInput {
  readonly id: string
  readonly quoteNumber?: string
  readonly buyerName?: string
  readonly currency?: string
  readonly disputedAmountMinor?: bigint | number | string
  readonly reasonSummary?: string
  readonly evidenceDueAtIso: string
  readonly checklist?: readonly DisputeChecklistEntryInput[]
  readonly submittedReceiptNo?: string | null
}

export interface NormalizedDisputeCaseItem {
  readonly rawId: string
  readonly shortRef: string
  readonly quoteNumber: string
  readonly buyerDisplay: string
  readonly currency: string
  readonly disputedAmountMinor: bigint
  readonly reasonSummary: string
  readonly evidenceDueAtIso: string
  readonly evidenceDueAtDisplay: string
  readonly checklist: readonly DisputeChecklistItemState[]
  readonly submittedReceiptNo: string | null
}

export interface CountdownComputation {
  readonly isExpired: boolean
  readonly remainingMs: number
  readonly days: number
  readonly hours: number
  readonly minutes: number
  readonly isUrgent: boolean
}

export interface ReconcileDisputeSnapshotInput {
  readonly actorRole?: string
  readonly onlineGatewayConnected?: boolean
  readonly gatewayProviderName?: string | null
  readonly referenceNowIso?: string
  readonly bankSlips?: readonly BankSlipItemInput[]
  readonly refundableOrders?: readonly RefundOrderItemInput[]
  readonly refundableOrdersHasMore?: boolean
  readonly disputes?: readonly DisputeCaseItemInput[]
}

export interface NormalizedReconcileDisputeSnapshot {
  readonly actorRole: ReconcileActorRole
  readonly canWriteFinance: boolean
  readonly onlineGatewayConnected: boolean
  readonly gatewayProviderDisplay: string
  readonly referenceNowIso: string
  readonly bankSlips: readonly NormalizedBankSlipItem[]
  readonly refundableOrders: readonly NormalizedRefundOrderItem[]
  readonly refundableOrdersHasMore: boolean
  readonly disputes: readonly NormalizedDisputeCaseItem[]
}

export interface ReconcileReceiptRecord {
  readonly receiptNo: string
  readonly paymentShortRef: string
  readonly quoteNumber: string
  readonly slipSerial: string
  readonly amountDisplay: string
  readonly matchedMemo: string
  readonly note: string
  readonly reconciledAtDisplay: string
}

export interface RefundReceiptRecord {
  readonly confirmationNo: string
  readonly paymentShortRef: string
  readonly mode: RefundMode
  readonly refundedAmountDisplay: string
  readonly remainingBalanceDisplay: string
  readonly reason: string
  readonly processedAtDisplay: string
  readonly pdfHref: string
}

export interface DisputeEvidenceReceiptRecord {
  readonly receiptNo: string
  readonly caseShortRef: string
  readonly quoteNumber: string
  readonly readyKinds: readonly DisputeEvidenceKind[]
  readonly statement: string
  readonly submittedAtDisplay: string
}

const ZERO_DECIMAL_CURRENCIES = new Set(['BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF'])
const THREE_DECIMAL_CURRENCIES = new Set(['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND'])

const RAW_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const UNSIGNED_MAJOR_RE = /^(?:0|[1-9]\d{0,22})(?:\.(\d+))?$/
const SIGNED_INTEGER_RE = /^-?\d+$/
const SIX_DIGIT_CODE_RE = /^\d{6}$/

function fnv1aShortCode(seed: string): string {
  let hash = 2166136261
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(0, 6)
}

function clampBigIntCeiling(value: bigint, ceiling: bigint): bigint {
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

export function redactRawUuids(value: string, prefix = 'REF'): string {
  const cleanPrefix = prefix.trim().toUpperCase() || 'REF'
  return value.replace(RAW_UUID_GLOBAL_RE, (matched) => `${cleanPrefix}-${fnv1aShortCode(matched.toLowerCase())}`)
}

export function toShortEntityRef(rawId: string, prefix: ShortRefPrefix = 'REF'): string {
  const trimmed = rawId.trim()
  if (trimmed.length === 0) {
    return `${prefix}-000000`
  }
  if (!containsRawUuid(trimmed) && /^[A-Z0-9][A-Z0-9_-]{2,24}$/i.test(trimmed)) {
    const upper = trimmed.toUpperCase()
    if (prefix === 'RF' && !upper.startsWith('RF-')) {
      return `RF-${fnv1aShortCode(trimmed.toLowerCase())}`
    }
    return upper
  }
  return `${prefix}-${fnv1aShortCode(trimmed.toLowerCase())}`
}

export function buildScopeKey(tenantId: string, userId: string, locale: string): string {
  return `SCP-${fnv1aShortCode(`${tenantId.trim().toLowerCase()}:${userId.trim().toLowerCase()}:${locale}`)}`
}

export function maskPayerAccount(payerName: string, accountTail?: string | null): string {
  const cleanName = redactRawUuids(payerName.trim(), 'ORG') || 'Buyer Account'
  const rawTail = (accountTail ?? '').trim()
  if (!rawTail) {
    return cleanName
  }
  const alnum = redactRawUuids(rawTail, 'ACC').replace(/\s+/g, '')
  const tail4 = alnum.slice(-4)
  return tail4 ? `${cleanName} · ****${tail4}` : cleanName
}

export function normalizeActorRole(rawRole?: string | null): ReconcileActorRole {
  const normalized = (rawRole ?? '').trim().toLowerCase()
  if (normalized === 'owner') return 'owner'
  if (normalized === 'finance') return 'finance'
  if (normalized === 'sales') return 'sales'
  if (normalized === 'editor') return 'editor'
  if (normalized === 'viewer') return 'viewer'
  return 'viewer'
}

export function canAuthorizeFinanceWrite(role: ReconcileActorRole): boolean {
  return role === 'owner' || role === 'finance'
}

export function normalizeCurrencyCode(rawCurrency?: string | null): string {
  const cleaned = (rawCurrency ?? '').trim().toUpperCase()
  return /^[A-Z]{3}$/.test(cleaned) ? cleaned : 'USD'
}

export function currencyFractionDigits(currency: string): 0 | 2 | 3 {
  const code = normalizeCurrencyCode(currency)
  if (ZERO_DECIMAL_CURRENCIES.has(code)) return 0
  if (THREE_DECIMAL_CURRENCIES.has(code)) return 3
  return 2
}

export function toSafeNonNegativeMinor(input: bigint | number | string | null | undefined): bigint {
  if (typeof input === 'bigint') {
    return input > 0n ? clampBigIntCeiling(input, MAX_SAFE_MINOR_UNITS) : 0n
  }
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || input <= 0) return 0n
    return clampBigIntCeiling(BigInt(Math.trunc(input)), MAX_SAFE_MINOR_UNITS)
  }
  if (typeof input === 'string') {
    const trimmed = input.trim()
    if (!SIGNED_INTEGER_RE.test(trimmed)) return 0n
    const parsed = BigInt(trimmed)
    if (parsed <= 0n) return 0n
    return clampBigIntCeiling(parsed, MAX_SAFE_MINOR_UNITS)
  }
  return 0n
}

export function parseMajorAmountToMinor(rawInput: string, currency: string): MinorParseResult {
  const cleaned = rawInput.trim().replace(/,/g, '')
  if (cleaned.length === 0) {
    return { ok: false, code: 'EMPTY' }
  }
  if (cleaned.startsWith('-')) {
    const unsigned = cleaned.slice(1)
    if (UNSIGNED_MAJOR_RE.test(unsigned)) {
      return { ok: false, code: 'NON_POSITIVE' }
    }
    return { ok: false, code: 'INVALID_FORMAT' }
  }
  const matched = UNSIGNED_MAJOR_RE.exec(cleaned)
  if (!matched) {
    return { ok: false, code: 'INVALID_FORMAT' }
  }
  const decimals = currencyFractionDigits(currency)
  const [wholePart = '0', fracPart] = cleaned.split('.')
  if (decimals === 0 && fracPart !== undefined) {
    return { ok: false, code: 'INVALID_FORMAT' }
  }
  if (fracPart !== undefined && fracPart.length > decimals) {
    return { ok: false, code: 'INVALID_FORMAT' }
  }
  const scale = 10n ** BigInt(decimals)
  const paddedFrac = (fracPart ?? '').padEnd(decimals, '0')
  const minor = BigInt(wholePart) * scale + (paddedFrac ? BigInt(paddedFrac) : 0n)
  if (minor <= 0n) {
    return { ok: false, code: 'NON_POSITIVE' }
  }
  if (minor > MAX_SAFE_MINOR_UNITS) {
    return { ok: false, code: 'OUT_OF_RANGE' }
  }
  return { ok: true, minor }
}

export function formatMinorToMajorInput(minor: bigint, currency: string): string {
  const safe = minor < 0n ? 0n : minor
  const decimals = currencyFractionDigits(currency)
  if (decimals === 0) {
    return safe.toString()
  }
  const scale = 10n ** BigInt(decimals)
  const whole = safe / scale
  const frac = (safe % scale).toString().padStart(decimals, '0')
  return `${whole.toString()}.${frac}`
}

export function formatMinorAmount(minor: bigint, currency: string): string {
  const code = normalizeCurrencyCode(currency)
  const safe = minor < 0n ? 0n : minor
  const decimals = currencyFractionDigits(code)
  if (decimals === 0) {
    return `${code} ${groupDigitsWithCommas(safe.toString())}`
  }
  const scale = 10n ** BigInt(decimals)
  const whole = groupDigitsWithCommas((safe / scale).toString())
  const frac = (safe % scale).toString().padStart(decimals, '0')
  return `${code} ${whole}.${frac}`
}

export function formatUtcDateTime(isoString: string | null | undefined): string {
  if (!isoString) return '—'
  const date = new Date(isoString)
  if (Number.isNaN(date.getTime())) return '—'
  const yyyy = String(date.getUTCFullYear())
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(date.getUTCDate()).padStart(2, '0')
  const hh = String(date.getUTCHours()).padStart(2, '0')
  const mi = String(date.getUTCMinutes()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd} ${hh}:${mi} UTC`
}

export function normalizeMemoToken(memo: string): string {
  return redactRawUuids(memo, 'MEMO').trim().replace(/\s+/g, ' ').toUpperCase()
}

export function normalizeBankSlipItem(input: BankSlipItemInput): NormalizedBankSlipItem {
  const currency = normalizeCurrencyCode(input.currency)
  const expectedAmountMinor = toSafeNonNegativeMinor(input.expectedAmountMinor)
  const slipAmountMinor = toSafeNonNegativeMinor(input.slipAmountMinor)
  const cleanExpectedMemo = redactRawUuids(input.expectedMemo.trim(), 'MEMO')
  const cleanSlipMemo = redactRawUuids(input.slipMemo.trim(), 'MEMO')
  const normalizedExpectedMemo = normalizeMemoToken(cleanExpectedMemo)
  const normalizedSlipMemo = normalizeMemoToken(cleanSlipMemo)
  const amountMatched = expectedAmountMinor > 0n && slipAmountMinor === expectedAmountMinor
  const memoMatched = normalizedExpectedMemo.length > 0 && normalizedExpectedMemo === normalizedSlipMemo

  return {
    rawId: input.id.trim(),
    shortRef: toShortEntityRef(input.id, 'SLP'),
    paymentRequestId: input.paymentRequestId.trim(),
    paymentShortRef: toShortEntityRef(input.paymentRequestId, 'PAY'),
    quoteNumber: redactRawUuids(input.quoteNumber.trim(), 'QTE') || 'QTE-000000',
    payerMasked: maskPayerAccount(input.payerName, input.payerAccountTail),
    currency,
    expectedAmountMinor,
    slipAmountMinor,
    expectedMemo: cleanExpectedMemo || '—',
    slipMemo: cleanSlipMemo || '—',
    normalizedExpectedMemo,
    normalizedSlipMemo,
    amountMatched,
    memoMatched,
    fullyMatched: amountMatched && memoMatched,
    slipSerial: redactRawUuids(input.slipSerial.trim(), 'SER') || '—',
    slipFileName: redactRawUuids(input.slipFileName.trim(), 'DOC') || 'bank-slip.pdf',
    submittedAtIso: input.submittedAtIso,
    submittedAtDisplay: formatUtcDateTime(input.submittedAtIso),
    status: input.status === 'RECONCILED' ? 'RECONCILED' : 'PENDING_REVIEW',
    reconciledReceiptNo: input.reconciledReceiptNo ? toShortEntityRef(input.reconciledReceiptNo, 'RCN') : null,
    reconciledNote: input.reconciledNote ? redactRawUuids(input.reconciledNote.trim(), 'REF') : null,
  }
}

export function evaluateSlipReconcileGate(params: {
  readonly actorRole: ReconcileActorRole
  readonly item: Pick<NormalizedBankSlipItem, 'amountMatched' | 'memoMatched' | 'fullyMatched'> & { readonly status?: 'PENDING_REVIEW' | 'RECONCILED' }
  readonly note: string
}): { readonly ok: true; readonly cleanNote: string } | { readonly ok: false; readonly code: SlipReconcileErrorCode } {
  if (!canAuthorizeFinanceWrite(params.actorRole)) {
    return { ok: false, code: 'ROLE_FORBIDDEN' }
  }
  if (params.item.status === 'RECONCILED') {
    return { ok: false, code: 'ALREADY_RECONCILED' }
  }
  if (!params.item.amountMatched) {
    return { ok: false, code: 'AMOUNT_MISMATCH' }
  }
  if (!params.item.memoMatched) {
    return { ok: false, code: 'MEMO_MISMATCH' }
  }
  const cleanNote = redactRawUuids(params.note.trim(), 'REF')
  if (cleanNote.length === 0) {
    return { ok: false, code: 'NOTE_REQUIRED' }
  }
  return { ok: true, cleanNote }
}

export function normalizeRefundOrderItem(input: RefundOrderItemInput): NormalizedRefundOrderItem {
  const currency = normalizeCurrencyCode(input.currency)
  const paidAmountMinor = toSafeNonNegativeMinor(input.paidAmountMinor)
  const rawRefunded = toSafeNonNegativeMinor(input.refundedAmountMinor ?? 0n)
  const refundedAmountMinor = clampBigIntCeiling(rawRefunded, paidAmountMinor)
  const unrefundedMinor = paidAmountMinor - refundedAmountMinor
  const pendingRefundMinor = clampBigIntCeiling(toSafeNonNegativeMinor(input.pendingRefundMinor ?? 0n), unrefundedMinor)
  const refundableBalanceMinor = unrefundedMinor - pendingRefundMinor

  return {
    paymentRequestId: input.paymentRequestId.trim(),
    paymentShortRef: toShortEntityRef(input.paymentRequestId, 'PAY'),
    quoteNumber: redactRawUuids(input.quoteNumber.trim(), 'QTE') || 'QTE-000000',
    buyerDisplay: redactRawUuids(input.buyerName.trim(), 'ORG') || 'Buyer',
    currency,
    paidAmountMinor,
    refundedAmountMinor,
    pendingRefundMinor,
    refundableBalanceMinor,
    channelDisplay: redactRawUuids((input.channelLabel ?? 'Online Card').trim(), 'CHN') || 'Online Card',
    settledAtIso: input.settledAtIso,
    settledAtDisplay: formatUtcDateTime(input.settledAtIso),
  }
}

export function validateRefundSubmission(params: {
  readonly onlineGatewayConnected: boolean
  readonly actorRole: ReconcileActorRole
  readonly order: Pick<NormalizedRefundOrderItem, 'currency' | 'refundableBalanceMinor'> | null
  readonly mode: RefundMode
  readonly partialAmountInput: string
  readonly reason: string
}):
  | { readonly ok: true; readonly refundMinor: bigint; readonly remainingBalanceMinor: bigint; readonly cleanReason: string }
  | { readonly ok: false; readonly code: RefundValidationErrorCode } {
  if (!params.onlineGatewayConnected) {
    return { ok: false, code: 'GATEWAY_DISCONNECTED' }
  }
  if (!canAuthorizeFinanceWrite(params.actorRole)) {
    return { ok: false, code: 'ROLE_FORBIDDEN' }
  }
  if (!params.order) {
    return { ok: false, code: 'ORDER_REQUIRED' }
  }
  if (params.order.refundableBalanceMinor <= 0n) {
    return { ok: false, code: 'REFUNDABLE_EXHAUSTED' }
  }

  let refundMinor: bigint
  if (params.mode === 'FULL') {
    refundMinor = params.order.refundableBalanceMinor
  } else {
    const parsed = parseMajorAmountToMinor(params.partialAmountInput, params.order.currency)
    if (!parsed.ok) {
      if (parsed.code === 'EMPTY') return { ok: false, code: 'AMOUNT_EMPTY' }
      if (parsed.code === 'INVALID_FORMAT') return { ok: false, code: 'AMOUNT_INVALID_FORMAT' }
      if (parsed.code === 'NON_POSITIVE') return { ok: false, code: 'AMOUNT_NON_POSITIVE' }
      return { ok: false, code: 'AMOUNT_OUT_OF_RANGE' }
    }
    if (parsed.minor > params.order.refundableBalanceMinor) {
      return { ok: false, code: 'AMOUNT_EXCEEDS_BALANCE' }
    }
    refundMinor = parsed.minor
  }

  const cleanReason = redactRawUuids(params.reason.trim(), 'REF')
  if (cleanReason.length === 0) {
    return { ok: false, code: 'REASON_REQUIRED' }
  }

  return {
    ok: true,
    refundMinor,
    remainingBalanceMinor: params.order.refundableBalanceMinor - refundMinor,
    cleanReason,
  }
}

export function validateStepUpCode(rawCode: string): boolean {
  return SIX_DIGIT_CODE_RE.test(rawCode.trim())
}

export function isStepUpRequiredResponse(status: number, payload: unknown): boolean {
  if (status === 428) {
    return true
  }
  if (!payload || typeof payload !== 'object') {
    return false
  }
  const record = payload as Record<string, unknown>
  if (record.code === 'step_up_required' || record.error === 'step_up_required' || record.stepUpRequired === true) {
    return true
  }
  if (record.error && typeof record.error === 'object') {
    const nested = record.error as Record<string, unknown>
    if (nested.code === 'step_up_required') {
      return true
    }
  }
  return false
}

export function normalizeRefundConfirmationNo(rawNo?: string | null, seed = 'refund'): string {
  const candidate = (rawNo ?? '').trim()
  if (candidate.length > 0 && !containsRawUuid(candidate) && /^RF-[A-Za-z0-9_-]{2,28}$/i.test(candidate)) {
    return candidate.toUpperCase()
  }
  return toShortEntityRef(candidate || seed, 'RF')
}

export function buildRefundPdfHref(rfConfirmationNo: string): string {
  const safeNo = normalizeRefundConfirmationNo(rfConfirmationNo)
  return `/api/merchant/refunds/${encodeURIComponent(safeNo)}/confirmation.pdf`
}

function resolveEvidenceKind(rawKind?: string): DisputeEvidenceKind | null {
  const upper = (rawKind ?? '').trim().toUpperCase()
  if (upper === 'CONTRACT_INVOICE' || upper === 'PROFORMA_INVOICE') return 'CONTRACT_INVOICE'
  if (upper === 'COMMUNICATION_LOG' || upper === 'COMMUNICATION') return 'COMMUNICATION_LOG'
  if (upper === 'LOGISTICS_PROOF' || upper === 'DELIVERY_PROOF') return 'LOGISTICS_PROOF'
  return null
}

export function normalizeDisputeCaseItem(input: DisputeCaseItemInput): NormalizedDisputeCaseItem {
  const currency = normalizeCurrencyCode(input.currency)
  const byKind = new Map<DisputeEvidenceKind, DisputeChecklistItemState>()
  for (const kind of DISPUTE_EVIDENCE_KINDS) {
    byKind.set(kind, { kind, ready: false, referenceNote: '' })
  }
  for (const entry of input.checklist ?? []) {
    const resolved = resolveEvidenceKind(entry.kind ?? entry.item)
    if (!resolved) continue
    const ready = typeof entry.ready === 'boolean' ? entry.ready : entry.status === 'READY'
    const referenceNote = redactRawUuids((entry.referenceNote ?? '').trim(), 'DOC')
    byKind.set(resolved, { kind: resolved, ready, referenceNote })
  }

  return {
    rawId: input.id.trim(),
    shortRef: toShortEntityRef(input.id, 'DSP'),
    quoteNumber: redactRawUuids((input.quoteNumber ?? 'QTE-000000').trim(), 'QTE') || 'QTE-000000',
    buyerDisplay: redactRawUuids((input.buyerName ?? 'Buyer').trim(), 'ORG') || 'Buyer',
    currency,
    disputedAmountMinor: toSafeNonNegativeMinor(input.disputedAmountMinor ?? 0n),
    reasonSummary: redactRawUuids((input.reasonSummary ?? '').trim(), 'REF'),
    evidenceDueAtIso: input.evidenceDueAtIso,
    evidenceDueAtDisplay: formatUtcDateTime(input.evidenceDueAtIso),
    checklist: DISPUTE_EVIDENCE_KINDS.map((kind) => byKind.get(kind) ?? { kind, ready: false, referenceNote: '' }),
    submittedReceiptNo: input.submittedReceiptNo ? toShortEntityRef(input.submittedReceiptNo, 'EVD') : null,
  }
}

export function computeDisputeCountdown(dueAtIso: string, nowIso: string): CountdownComputation {
  const dueMs = new Date(dueAtIso).getTime()
  const nowMs = new Date(nowIso).getTime()
  if (Number.isNaN(dueMs) || Number.isNaN(nowMs) || dueMs <= nowMs) {
    return {
      isExpired: true,
      remainingMs: 0,
      days: 0,
      hours: 0,
      minutes: 0,
      isUrgent: false,
    }
  }
  const remainingMs = dueMs - nowMs
  const totalMinutes = Math.floor(remainingMs / 60_000)
  const days = Math.floor(totalMinutes / (60 * 24))
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60)
  const minutes = totalMinutes % 60
  return {
    isExpired: false,
    remainingMs,
    days,
    hours,
    minutes,
    isUrgent: remainingMs <= 24 * 60 * 60 * 1000,
  }
}

export function normalizeWorkbenchSnapshot(input?: ReconcileDisputeSnapshotInput): NormalizedReconcileDisputeSnapshot {
  const actorRole = normalizeActorRole(input?.actorRole ?? 'finance')
  const onlineGatewayConnected = Boolean(input?.onlineGatewayConnected ?? false)
  const rawProvider = redactRawUuids((input?.gatewayProviderName ?? '').trim(), 'PSP')
  const referenceNowIso = input?.referenceNowIso ?? new Date().toISOString()

  return {
    actorRole,
    canWriteFinance: canAuthorizeFinanceWrite(actorRole),
    onlineGatewayConnected,
    gatewayProviderDisplay: onlineGatewayConnected ? rawProvider || 'Online Acquiring' : '',
    referenceNowIso,
    bankSlips: (input?.bankSlips ?? []).map((item) => normalizeBankSlipItem(item)),
    refundableOrders: (input?.refundableOrders ?? []).map((item) => normalizeRefundOrderItem(item)),
    refundableOrdersHasMore: input?.refundableOrdersHasMore === true,
    disputes: (input?.disputes ?? []).map((item) => normalizeDisputeCaseItem(item)),
  }
}
