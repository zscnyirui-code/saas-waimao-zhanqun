// 拒付举证、水单流水匹配与退款授权检查工作台纯领域模型（RSC 服务端与客户端切片同构复用，零客户端指令，零硬编码色值）。
// 全程采用 BigInt 整数最小货币单位（结合 @platform/core currencyExponent 支持多币种精度）精确运算，并全局脱敏 36 位原始 UUID。

import { currencyExponent, isCurrencyCode } from '@platform/core'
import type { EnabledAdminLocale } from '@platform/i18n'
import type zhMessages from './messages.zh-CN.json'

export type FinanceDisputesMessages = typeof zhMessages

export const MAX_FINANCE_AMOUNT_MINOR = 100_000_000_000n
export const FINANCE_WRITE_ROLES = ['owner', 'finance'] as const

const RAW_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const SIGNED_INTEGER_PATTERN = /^-?\d+$/
const STRICT_DECIMAL_MAJOR_PATTERN = /^(-?)(0|[1-9]\d{0,11})(?:\.(\d+))?$/

export type FinanceActorRole = 'owner' | 'finance' | 'admin' | 'operations' | 'sales' | 'viewer' | 'unknown'
export type FinanceRefPrefix = 'DSP' | 'SLP' | 'TXN' | 'RFD' | 'WSP' | 'SCP' | 'RCP' | 'ORD' | 'REF'
export type DisputeChecklistItemKind = 'PROFORMA_INVOICE' | 'COMMUNICATION' | 'DELIVERY_PROOF' | 'OTHER'
export type DisputeChecklistStatus = 'MISSING' | 'READY'
export type DisputeRulingStatus = 'open' | 'under_review' | 'won' | 'lost'
export type DisputeCasePhase = 'actionable' | 'deadline_passed' | 'under_review' | 'closed_won' | 'closed_lost'
export type BankSlipBlockReason = 'NONE' | 'AMOUNT_MISMATCH' | 'CURRENCY_MISMATCH' | 'ALREADY_RECONCILED' | 'CHANNEL_ESCROW' | 'LEDGER_PENDING'
export type RefundOrderStatus = 'refundable' | 'awaiting_issuer_receipt'

export type AmountParseErrorCode = 'EMPTY' | 'INVALID_FORMAT' | 'TOO_MANY_DECIMALS' | 'NON_POSITIVE' | 'OUT_OF_RANGE'
export type RefundValidationErrorCode = AmountParseErrorCode | 'EXCEEDS_REFUNDABLE_BALANCE' | 'REASON_REQUIRED' | 'AUTH_NOT_CONFIRMED'
export type DisputeEvidenceErrorCode = 'DEADLINE_PASSED' | 'CASE_NOT_EDITABLE' | 'PROOF_REQUIRED' | 'SUMMARY_TOO_SHORT'

export interface DisputeChecklistEntry {
  readonly item: DisputeChecklistItemKind
  readonly status: DisputeChecklistStatus
}

export interface DisputeCaseInput {
  readonly id: string
  readonly orderLabel?: string
  readonly status?: string
  readonly rulingStatus?: DisputeRulingStatus
  readonly evidenceDueAt: string | null
  readonly deadlinePassed?: boolean
  readonly amountMinor?: bigint | number | string | null
  readonly currency?: string
  readonly checklist: readonly DisputeChecklistEntry[]
  readonly deliveryProofRef?: string | null
  readonly evidenceSummary?: string | null
}

export interface NormalizedDisputeCase {
  readonly shortRef: string
  readonly orderLabel: string
  readonly rulingStatus: DisputeRulingStatus
  readonly phase: DisputeCasePhase
  readonly evidenceDueAt: string | null
  readonly isDeadlinePassed: boolean
  readonly canSubmitEvidence: boolean
  readonly amountMinor: bigint | null
  readonly currency: string
  readonly checklist: readonly DisputeChecklistEntry[]
  readonly missingCount: number
  readonly deliveryProofRef: string
  readonly evidenceSummary: string
  readonly rulingManualOnly: boolean
}

export interface DisputeEvidenceReceipt {
  readonly receiptRef: string
  readonly caseShortRef: string
  readonly deliveryProofRef: string
  readonly submittedAt: string
  readonly manualRulingOnly: boolean
}

export interface BankSlipMatchInput {
  readonly id: string
  readonly orderRef?: string
  readonly payerName: string
  readonly bankReference?: string
  readonly slipAmountMinor: bigint | number | string
  readonly slipCurrency: string
  readonly ledgerTxnId?: string | null
  readonly ledgerAmountMinor?: bigint | number | string | null
  readonly ledgerCurrency?: string | null
  readonly channelMode?: 'BANK_TRANSFER' | 'CHANNEL_ESCROW'
  readonly status?: 'PENDING_MATCH' | 'RECONCILED'
  readonly submittedAt?: string
  readonly writeOffNote?: string | null
}

export interface NormalizedBankSlipMatch {
  readonly shortRef: string
  readonly orderShortRef: string
  readonly payerName: string
  readonly bankReference: string
  readonly slipAmountMinor: bigint
  readonly slipCurrency: string
  readonly ledgerTxnShortRef: string | null
  readonly ledgerAmountMinor: bigint | null
  readonly ledgerCurrency: string | null
  readonly signedDeltaMinor: bigint | null
  readonly absDeltaMinor: bigint | null
  readonly channelMode: 'BANK_TRANSFER' | 'CHANNEL_ESCROW'
  readonly status: 'PENDING_MATCH' | 'RECONCILED'
  readonly blockReason: BankSlipBlockReason
  readonly canManualWriteOff: boolean
  readonly submittedAt: string
  readonly writeOffNote: string
}

export interface BankSlipWriteOffReceipt {
  readonly receiptRef: string
  readonly slipShortRef: string
  readonly reconciledAmountMinor: bigint
  readonly currency: string
  readonly reconciledAt: string
  readonly note: string
}

export interface RefundablePaymentInput {
  readonly id: string
  readonly orderTitle: string
  readonly buyerLabel?: string
  readonly currency: string
  readonly capturedMinor: bigint | number | string
  readonly alreadyRefundedMinor?: bigint | number | string
  readonly pendingRefundMinor?: bigint | number | string
  readonly status?: RefundOrderStatus
  readonly activeRefundRef?: string | null
  readonly updatedAt?: string
}

export interface NormalizedRefundablePayment {
  readonly shortRef: string
  readonly orderTitle: string
  readonly buyerLabel: string
  readonly currency: string
  readonly capturedMinor: bigint
  readonly alreadyRefundedMinor: bigint
  /** Requested but not yet confirmed by the provider; not refundable again, and not refunded either. */
  readonly pendingRefundMinor: bigint
  readonly refundableBalanceMinor: bigint
  readonly status: RefundOrderStatus
  readonly activeRefundRef: string | null
  readonly updatedAt: string
}

export interface RefundAwaitingReceiptRecord {
  readonly refundRef: string
  readonly paymentShortRef: string
  readonly orderTitle: string
  readonly refundMinor: bigint
  readonly currency: string
  readonly remainingAfterRefundMinor: bigint
  readonly reason: string
  readonly requestedAt: string
  readonly status: 'awaiting_issuer_receipt'
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

function fnv1aShortCode(seed: string): string {
  let hash = 2166136261
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(0, 6)
}

export function containsRawUuid(value: string): boolean {
  if (typeof value !== 'string') return false
  return RAW_UUID_TEST_RE.test(value)
}

export function redactRawUuids(value: string, prefix: string = 'REF'): string {
  const cleanPrefix = prefix.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'REF'
  if (typeof value !== 'string' || value.trim().length === 0) {
    return `${cleanPrefix}-000000`
  }
  return value.replace(RAW_UUID_GLOBAL_RE, (matched) => `${cleanPrefix}-${fnv1aShortCode(matched.toLowerCase())}`)
}

export function toShortFinanceRef(rawId: string, prefix: FinanceRefPrefix = 'REF'): string {
  const trimmed = typeof rawId === 'string' ? rawId.trim() : ''
  if (trimmed.length === 0) {
    return `${prefix}-000000`
  }
  if (!containsRawUuid(trimmed) && /^[A-Z0-9][A-Z0-9_-]{2,27}$/i.test(trimmed)) {
    return trimmed.toUpperCase()
  }
  return `${prefix}-${fnv1aShortCode(trimmed.toLowerCase())}`
}

export function buildWorkspaceRef(rawTenantId?: string): string {
  const seed = typeof rawTenantId === 'string' && rawTenantId.trim() ? rawTenantId.trim().toLowerCase() : 'workspace-default'
  return `WSP-${fnv1aShortCode(seed)}`
}

export function buildScopeHashKey(tenantId: string, userId: string, locale: string): string {
  return `SCP-${fnv1aShortCode(`${tenantId}:${userId}:${locale}`)}`
}

export function canManageFinanceDisputes(role?: string | null): boolean {
  if (typeof role !== 'string') return false
  const normalized = role.trim().toLowerCase()
  return (FINANCE_WRITE_ROLES as readonly string[]).includes(normalized)
}

export function isExplicitlyForbiddenRole(role?: string | null): boolean {
  if (typeof role !== 'string' || role.trim().length === 0) return false
  return !canManageFinanceDisputes(role)
}

export function normalizeCurrencyCode(raw?: string | null): string {
  const upper = typeof raw === 'string' ? raw.trim().toUpperCase() : ''
  return isCurrencyCode(upper) ? upper : 'USD'
}

function powerOfTenBigInt(exp: number): bigint {
  let acc = 1n
  for (let i = 0; i < exp; i += 1) {
    acc *= 10n
  }
  return acc
}

function toSignedMinorBigInt(raw: bigint | number | string): bigint {
  if (typeof raw === 'bigint') {
    return raw
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return 0n
    return BigInt(Math.trunc(raw))
  }
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  if (!SIGNED_INTEGER_PATTERN.test(trimmed)) {
    return 0n
  }
  return BigInt(trimmed)
}

export function toMinorUnitsBigInt(raw: bigint | number | string): bigint {
  const signed = toSignedMinorBigInt(raw)
  return signed < 0n ? 0n : signed
}

export type AmountParseResult =
  | { readonly ok: true; readonly minor: bigint; readonly currency: string }
  | { readonly ok: false; readonly code: AmountParseErrorCode }

export function parseMajorToMinorBigInt(raw: string, currency?: string): AmountParseResult {
  const normCurrency = normalizeCurrencyCode(currency)
  const exp = currencyExponent(normCurrency)
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  if (trimmed.length === 0) {
    return { ok: false, code: 'EMPTY' }
  }
  const match = STRICT_DECIMAL_MAJOR_PATTERN.exec(trimmed)
  if (!match) {
    return { ok: false, code: 'INVALID_FORMAT' }
  }
  const sign = match[1] ?? ''
  const wholePart = match[2] ?? '0'
  const fracPart = match[3] ?? ''
  if (sign === '-') {
    return { ok: false, code: 'NON_POSITIVE' }
  }
  if (fracPart.length > exp) {
    return { ok: false, code: 'TOO_MANY_DECIMALS' }
  }
  const scale = powerOfTenBigInt(exp)
  const fracMinor = exp > 0 ? BigInt(fracPart.padEnd(exp, '0')) : 0n
  const minor = BigInt(wholePart) * scale + fracMinor
  if (minor <= 0n) {
    return { ok: false, code: 'NON_POSITIVE' }
  }
  if (minor > MAX_FINANCE_AMOUNT_MINOR) {
    return { ok: false, code: 'OUT_OF_RANGE' }
  }
  return { ok: true, minor, currency: normCurrency }
}

const zhIntegerFormatter = new Intl.NumberFormat('zh-CN', {
  maximumFractionDigits: 0,
  useGrouping: true,
})

const enIntegerFormatter = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 0,
  useGrouping: true,
})

export function formatMinorAmount(minor: bigint | number | string, currency: string = 'USD', locale: EnabledAdminLocale = 'zh-CN'): string {
  const normCurrency = normalizeCurrencyCode(currency)
  const exp = currencyExponent(normCurrency)
  const scale = powerOfTenBigInt(exp)
  const signed = toSignedMinorBigInt(minor)
  const negative = signed < 0n
  const abs = negative ? -signed : signed
  const whole = abs / scale
  const rem = abs % scale
  const grouped = (locale === 'en' ? enIntegerFormatter : zhIntegerFormatter).format(whole)
  const signPrefix = negative ? '-' : ''
  const fracSuffix = exp > 0 ? `.${String(rem).padStart(exp, '0')}` : ''
  return `${normCurrency} ${signPrefix}${grouped}${fracSuffix}`
}

export function formatMinorToPlainMajor(minor: bigint | number | string, currency: string = 'USD'): string {
  const normCurrency = normalizeCurrencyCode(currency)
  const exp = currencyExponent(normCurrency)
  const scale = powerOfTenBigInt(exp)
  const safe = toMinorUnitsBigInt(minor)
  const whole = safe / scale
  const rem = safe % scale
  return exp > 0 ? `${String(whole)}.${String(rem).padStart(exp, '0')}` : String(whole)
}

export function formatUtcTimestamp(iso: string | null | undefined, locale: EnabledAdminLocale, fallback: string): string {
  if (!iso || typeof iso !== 'string') return fallback
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return fallback
  const fmtLocale = locale === 'en' ? 'en-US' : 'zh-CN'
  const formatted = new Intl.DateTimeFormat(fmtLocale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'UTC',
  }).format(parsed)
  return `${formatted} UTC`
}

// ---------------------------------------------------------------------------
// 1. 拒付举证与裁决进度模型
// ---------------------------------------------------------------------------

const CHECKLIST_KINDS = new Set<DisputeChecklistItemKind>(['PROFORMA_INVOICE', 'COMMUNICATION', 'DELIVERY_PROOF', 'OTHER'])

export function isDisputeDeadlinePassed(evidenceDueAt: string | null, referenceNowIso?: string, explicitDeadlinePassed?: boolean): boolean {
  if (typeof explicitDeadlinePassed === 'boolean') {
    return explicitDeadlinePassed
  }
  if (!evidenceDueAt || typeof evidenceDueAt !== 'string') {
    return false
  }
  const dueMs = Date.parse(evidenceDueAt)
  const nowMs = typeof referenceNowIso === 'string' && referenceNowIso.trim() ? Date.parse(referenceNowIso) : Date.now()
  if (Number.isNaN(dueMs) || Number.isNaN(nowMs)) {
    return false
  }
  return dueMs <= nowMs
}

function resolveRulingStatus(rawRuling?: DisputeRulingStatus, rawStatus?: string): DisputeRulingStatus {
  if (rawRuling === 'won' || rawRuling === 'lost' || rawRuling === 'under_review' || rawRuling === 'open') {
    return rawRuling
  }
  const upper = typeof rawStatus === 'string' ? rawStatus.trim().toUpperCase() : ''
  if (upper === 'WON') return 'won'
  if (upper === 'LOST') return 'lost'
  if (upper === 'SUBMITTED' || upper === 'UNDER_REVIEW') return 'under_review'
  return 'open'
}

export function normalizeDisputeCase(
  input: DisputeCaseInput,
  options?: { readonly referenceNowIso?: string; readonly pspDisputeConnected?: boolean },
): NormalizedDisputeCase {
  const shortRef = toShortFinanceRef(input.id, 'DSP')
  const cleanOrderLabel = input.orderLabel?.trim() ? redactRawUuids(input.orderLabel.trim(), 'ORD') : shortRef
  const rulingStatus = resolveRulingStatus(input.rulingStatus, input.status)
  const dueAt =
    typeof input.evidenceDueAt === 'string' && input.evidenceDueAt.trim() && !containsRawUuid(input.evidenceDueAt) ? input.evidenceDueAt.trim() : null

  const rawExpired = isDisputeDeadlinePassed(dueAt, options?.referenceNowIso, input.deadlinePassed)
  const isDeadlinePassed = rulingStatus === 'open' && rawExpired

  let phase: DisputeCasePhase
  if (rulingStatus === 'won') {
    phase = 'closed_won'
  } else if (rulingStatus === 'lost') {
    phase = 'closed_lost'
  } else if (rulingStatus === 'under_review') {
    phase = 'under_review'
  } else if (isDeadlinePassed) {
    phase = 'deadline_passed'
  } else {
    phase = 'actionable'
  }

  const checklist: DisputeChecklistEntry[] = Array.isArray(input.checklist)
    ? input.checklist.flatMap((entry) => {
        if (!entry || !CHECKLIST_KINDS.has(entry.item)) return []
        const status: DisputeChecklistStatus = entry.status === 'READY' ? 'READY' : 'MISSING'
        return [{ item: entry.item, status }]
      })
    : []

  const missingCount = checklist.filter((c) => c.status === 'MISSING').length
  const currency = normalizeCurrencyCode(input.currency)
  const amountMinor = input.amountMinor !== null && input.amountMinor !== undefined ? toMinorUnitsBigInt(input.amountMinor) : null

  return {
    shortRef,
    orderLabel: cleanOrderLabel,
    rulingStatus,
    phase,
    evidenceDueAt: dueAt,
    isDeadlinePassed,
    canSubmitEvidence: phase === 'actionable' && !isDeadlinePassed,
    amountMinor,
    currency,
    checklist,
    missingCount,
    deliveryProofRef: input.deliveryProofRef?.trim() ? redactRawUuids(input.deliveryProofRef.trim(), 'POD') : '',
    evidenceSummary: input.evidenceSummary?.trim() ? redactRawUuids(input.evidenceSummary.trim(), 'SUM') : '',
    rulingManualOnly: !(options?.pspDisputeConnected ?? false),
  }
}

export function normalizeDisputeQueuePayload(
  raw: unknown,
  options?: { readonly referenceNowIso?: string; readonly pspDisputeConnected?: boolean },
): { readonly ok: true; readonly items: readonly NormalizedDisputeCase[]; readonly hasMore: boolean } | { readonly ok: false } {
  if (!isPlainObject(raw) || !Array.isArray(raw.items)) {
    return { ok: false }
  }
  const items: NormalizedDisputeCase[] = []
  for (const row of raw.items) {
    if (!isPlainObject(row) || typeof row.id !== 'string' || !row.id.trim()) {
      return { ok: false }
    }
    const rawChecklist = Array.isArray(row.checklist) ? row.checklist : []
    const checklist: DisputeChecklistEntry[] = []
    for (const c of rawChecklist) {
      if (!isPlainObject(c) || typeof c.item !== 'string' || !CHECKLIST_KINDS.has(c.item as DisputeChecklistItemKind)) {
        continue
      }
      checklist.push({
        item: c.item as DisputeChecklistItemKind,
        status: c.status === 'READY' ? 'READY' : 'MISSING',
      })
    }
    items.push(
      normalizeDisputeCase(
        {
          id: row.id,
          orderLabel: typeof row.orderLabel === 'string' ? row.orderLabel : undefined,
          status: typeof row.status === 'string' ? row.status : 'OPEN',
          rulingStatus:
            row.rulingStatus === 'won' || row.rulingStatus === 'lost' || row.rulingStatus === 'under_review' || row.rulingStatus === 'open'
              ? row.rulingStatus
              : undefined,
          evidenceDueAt: typeof row.evidenceDueAt === 'string' ? row.evidenceDueAt : null,
          deadlinePassed: typeof row.deadlinePassed === 'boolean' ? row.deadlinePassed : undefined,
          amountMinor:
            typeof row.amountMinor === 'number' || typeof row.amountMinor === 'string' || typeof row.amountMinor === 'bigint' ? row.amountMinor : null,
          currency: typeof row.currency === 'string' ? row.currency : 'USD',
          checklist,
        },
        options,
      ),
    )
  }
  return {
    ok: true,
    items,
    hasMore: Boolean(raw.hasMore),
  }
}

export type DisputeEvidenceValidationResult =
  | { readonly ok: true; readonly deliveryProofRef: string; readonly evidenceSummary: string }
  | {
      readonly ok: false
      readonly code: DisputeEvidenceErrorCode
      readonly fieldErrors?: Partial<Record<'deliveryProofRef' | 'evidenceSummary', DisputeEvidenceErrorCode>>
    }

export function validateDisputeEvidenceInput(
  caseItem: NormalizedDisputeCase,
  draft: { readonly deliveryProofRef: string; readonly evidenceSummary: string },
): DisputeEvidenceValidationResult {
  if (caseItem.isDeadlinePassed || caseItem.phase === 'deadline_passed') {
    return { ok: false, code: 'DEADLINE_PASSED' }
  }
  if (!caseItem.canSubmitEvidence) {
    return { ok: false, code: 'CASE_NOT_EDITABLE' }
  }
  const fieldErrors: Partial<Record<'deliveryProofRef' | 'evidenceSummary', DisputeEvidenceErrorCode>> = {}
  const trimmedProof = draft.deliveryProofRef.trim()
  const trimmedSummary = draft.evidenceSummary.trim()

  if (trimmedProof.length < 3) {
    fieldErrors.deliveryProofRef = 'PROOF_REQUIRED'
  }
  if (trimmedSummary.length < 8) {
    fieldErrors.evidenceSummary = 'SUMMARY_TOO_SHORT'
  }

  if (fieldErrors.deliveryProofRef) {
    return { ok: false, code: 'PROOF_REQUIRED', fieldErrors }
  }
  if (fieldErrors.evidenceSummary) {
    return { ok: false, code: 'SUMMARY_TOO_SHORT', fieldErrors }
  }

  return {
    ok: true,
    deliveryProofRef: redactRawUuids(trimmedProof, 'POD'),
    evidenceSummary: redactRawUuids(trimmedSummary, 'SUM'),
  }
}

export function applyDisputeEvidenceSubmission(
  caseItem: NormalizedDisputeCase,
  payload: {
    readonly deliveryProofRef: string
    readonly evidenceSummary: string
    readonly submittedAt: string
    readonly receiptRef?: string
  },
):
  | { readonly ok: true; readonly caseItem: NormalizedDisputeCase; readonly receipt: DisputeEvidenceReceipt }
  | { readonly ok: false; readonly code: DisputeEvidenceErrorCode } {
  const checked = validateDisputeEvidenceInput(caseItem, payload)
  if (!checked.ok) {
    return { ok: false, code: checked.code }
  }
  const hasDeliveryEntry = caseItem.checklist.some((c) => c.item === 'DELIVERY_PROOF')
  const updatedChecklist: DisputeChecklistEntry[] = hasDeliveryEntry
    ? caseItem.checklist.map((c) => (c.item === 'DELIVERY_PROOF' ? { ...c, status: 'READY' } : c))
    : [...caseItem.checklist, { item: 'DELIVERY_PROOF', status: 'READY' }]

  const cleanSubmittedAt = payload.submittedAt.trim() && !containsRawUuid(payload.submittedAt) ? payload.submittedAt.trim() : '2026-12-16T12:00:00Z'
  const receiptRef = payload.receiptRef?.trim()
    ? toShortFinanceRef(payload.receiptRef.trim(), 'RCP')
    : `EVD-${fnv1aShortCode(`${caseItem.shortRef}:${checked.deliveryProofRef}:${cleanSubmittedAt}`)}`

  const updatedCase: NormalizedDisputeCase = {
    ...caseItem,
    rulingStatus: 'under_review',
    phase: 'under_review',
    canSubmitEvidence: false,
    checklist: updatedChecklist,
    missingCount: updatedChecklist.filter((c) => c.status === 'MISSING').length,
    deliveryProofRef: checked.deliveryProofRef,
    evidenceSummary: checked.evidenceSummary,
  }

  return {
    ok: true,
    caseItem: updatedCase,
    receipt: {
      receiptRef,
      caseShortRef: caseItem.shortRef,
      deliveryProofRef: checked.deliveryProofRef,
      submittedAt: cleanSubmittedAt,
      manualRulingOnly: caseItem.rulingManualOnly,
    },
  }
}

// ---------------------------------------------------------------------------
// 2. 银行水单与入账流水匹配模型
// ---------------------------------------------------------------------------

export function normalizeBankSlipMatch(input: BankSlipMatchInput): NormalizedBankSlipMatch {
  const shortRef = toShortFinanceRef(input.id, 'SLP')
  const orderShortRef = input.orderRef?.trim() ? toShortFinanceRef(input.orderRef.trim(), 'ORD') : toShortFinanceRef(`${input.id}:ord`, 'ORD')
  const payerName = redactRawUuids(input.payerName.trim() || 'Unknown Payer', 'PYR')
  const bankReference = input.bankReference?.trim() ? redactRawUuids(input.bankReference.trim(), 'BNK') : shortRef
  const slipCurrency = normalizeCurrencyCode(input.slipCurrency)
  const slipAmountMinor = toMinorUnitsBigInt(input.slipAmountMinor)

  const hasLedger = input.ledgerAmountMinor !== null && input.ledgerAmountMinor !== undefined && Boolean(input.ledgerCurrency?.trim())
  const ledgerCurrency = hasLedger ? normalizeCurrencyCode(input.ledgerCurrency) : null
  const ledgerAmountMinor =
    hasLedger && input.ledgerAmountMinor !== null && input.ledgerAmountMinor !== undefined ? toMinorUnitsBigInt(input.ledgerAmountMinor) : null
  const ledgerTxnShortRef = input.ledgerTxnId?.trim() ? toShortFinanceRef(input.ledgerTxnId.trim(), 'TXN') : null

  const channelMode: 'BANK_TRANSFER' | 'CHANNEL_ESCROW' = input.channelMode === 'CHANNEL_ESCROW' ? 'CHANNEL_ESCROW' : 'BANK_TRANSFER'
  const status: 'PENDING_MATCH' | 'RECONCILED' = input.status === 'RECONCILED' ? 'RECONCILED' : 'PENDING_MATCH'

  let signedDeltaMinor: bigint | null = null
  let absDeltaMinor: bigint | null = null
  if (ledgerAmountMinor !== null && ledgerCurrency === slipCurrency) {
    signedDeltaMinor = ledgerAmountMinor - slipAmountMinor
    absDeltaMinor = signedDeltaMinor < 0n ? -signedDeltaMinor : signedDeltaMinor
  }

  let blockReason: BankSlipBlockReason
  if (status === 'RECONCILED') {
    blockReason = 'ALREADY_RECONCILED'
  } else if (channelMode === 'CHANNEL_ESCROW') {
    blockReason = 'CHANNEL_ESCROW'
  } else if (ledgerAmountMinor === null || ledgerCurrency === null) {
    blockReason = 'LEDGER_PENDING'
  } else if (slipCurrency !== ledgerCurrency) {
    blockReason = 'CURRENCY_MISMATCH'
  } else if (slipAmountMinor !== ledgerAmountMinor || slipAmountMinor <= 0n) {
    blockReason = 'AMOUNT_MISMATCH'
  } else {
    blockReason = 'NONE'
  }

  const submittedAt = input.submittedAt?.trim() && !containsRawUuid(input.submittedAt) ? input.submittedAt.trim() : '2026-12-16T08:00:00Z'
  const writeOffNote = input.writeOffNote?.trim() ? redactRawUuids(input.writeOffNote.trim(), 'NTE') : ''

  return {
    shortRef,
    orderShortRef,
    payerName,
    bankReference,
    slipAmountMinor,
    slipCurrency,
    ledgerTxnShortRef,
    ledgerAmountMinor,
    ledgerCurrency,
    signedDeltaMinor,
    absDeltaMinor,
    channelMode,
    status,
    blockReason,
    canManualWriteOff: blockReason === 'NONE',
    submittedAt,
    writeOffNote,
  }
}

export function normalizeBankSlipsPayload(raw: unknown): { readonly ok: true; readonly items: readonly NormalizedBankSlipMatch[] } | { readonly ok: false } {
  if (!isPlainObject(raw)) return { ok: false }
  const candidate = Array.isArray(raw.items) ? raw.items : Array.isArray(raw.slips) ? raw.slips : null
  if (!candidate) return { ok: false }

  const items: NormalizedBankSlipMatch[] = []
  for (const entry of candidate) {
    if (!isPlainObject(entry) || typeof entry.id !== 'string' || !entry.id.trim()) {
      return { ok: false }
    }
    const rawSlipAmount =
      typeof entry.slipAmountMinor === 'bigint' || typeof entry.slipAmountMinor === 'number' || typeof entry.slipAmountMinor === 'string'
        ? entry.slipAmountMinor
        : 0n
    const rawLedgerAmount =
      typeof entry.ledgerAmountMinor === 'bigint' || typeof entry.ledgerAmountMinor === 'number' || typeof entry.ledgerAmountMinor === 'string'
        ? entry.ledgerAmountMinor
        : null
    items.push(
      normalizeBankSlipMatch({
        id: entry.id,
        orderRef: typeof entry.orderRef === 'string' ? entry.orderRef : undefined,
        payerName: typeof entry.payerName === 'string' ? entry.payerName : 'Buyer Transfer',
        bankReference: typeof entry.bankReference === 'string' ? entry.bankReference : undefined,
        slipAmountMinor: rawSlipAmount,
        slipCurrency: typeof entry.slipCurrency === 'string' ? entry.slipCurrency : 'USD',
        ledgerTxnId: typeof entry.ledgerTxnId === 'string' ? entry.ledgerTxnId : null,
        ledgerAmountMinor: rawLedgerAmount,
        ledgerCurrency: typeof entry.ledgerCurrency === 'string' ? entry.ledgerCurrency : null,
        channelMode: entry.channelMode === 'CHANNEL_ESCROW' ? 'CHANNEL_ESCROW' : 'BANK_TRANSFER',
        status: entry.status === 'RECONCILED' ? 'RECONCILED' : 'PENDING_MATCH',
        submittedAt: typeof entry.submittedAt === 'string' ? entry.submittedAt : undefined,
        writeOffNote: typeof entry.writeOffNote === 'string' ? entry.writeOffNote : null,
      }),
    )
  }
  return { ok: true, items }
}

export function validateBankSlipWriteOff(
  item: NormalizedBankSlipMatch,
  note: string,
):
  | { readonly ok: true; readonly cleanNote: string }
  | { readonly ok: false; readonly code: 'WRITE_OFF_BLOCKED' | 'NOTE_REQUIRED'; readonly blockReason?: BankSlipBlockReason } {
  if (!item.canManualWriteOff || item.blockReason !== 'NONE') {
    return { ok: false, code: 'WRITE_OFF_BLOCKED', blockReason: item.blockReason }
  }
  const trimmed = note.trim()
  if (trimmed.length < 4) {
    return { ok: false, code: 'NOTE_REQUIRED' }
  }
  return { ok: true, cleanNote: redactRawUuids(trimmed, 'NTE') }
}

export function applyBankSlipWriteOff(
  item: NormalizedBankSlipMatch,
  params: { readonly note: string; readonly reconciledAt: string; readonly receiptRef?: string },
):
  | { readonly ok: true; readonly item: NormalizedBankSlipMatch; readonly receipt: BankSlipWriteOffReceipt }
  | { readonly ok: false; readonly code: 'WRITE_OFF_BLOCKED' | 'NOTE_REQUIRED' } {
  const checked = validateBankSlipWriteOff(item, params.note)
  if (!checked.ok) {
    return { ok: false, code: checked.code }
  }
  const cleanAt = params.reconciledAt.trim() && !containsRawUuid(params.reconciledAt) ? params.reconciledAt.trim() : '2026-12-16T12:10:00Z'
  const receiptRef = params.receiptRef?.trim()
    ? toShortFinanceRef(params.receiptRef.trim(), 'RCP')
    : `SLP-REC-${fnv1aShortCode(`${item.shortRef}:${String(item.slipAmountMinor)}:${cleanAt}`)}`

  const updated: NormalizedBankSlipMatch = {
    ...item,
    status: 'RECONCILED',
    blockReason: 'ALREADY_RECONCILED',
    canManualWriteOff: false,
    writeOffNote: checked.cleanNote,
  }

  return {
    ok: true,
    item: updated,
    receipt: {
      receiptRef,
      slipShortRef: item.shortRef,
      reconciledAmountMinor: item.slipAmountMinor,
      currency: item.slipCurrency,
      reconciledAt: cleanAt,
      note: checked.cleanNote,
    },
  }
}

// ---------------------------------------------------------------------------
// 3. 退款金额与原路授权检查模型
// ---------------------------------------------------------------------------

export function normalizeRefundablePayment(input: RefundablePaymentInput): NormalizedRefundablePayment {
  const shortRef = toShortFinanceRef(input.id, 'ORD')
  const orderTitle = redactRawUuids(input.orderTitle.trim() || shortRef, 'ORD')
  const buyerLabel = input.buyerLabel?.trim() ? redactRawUuids(input.buyerLabel.trim(), 'BYR') : ''
  const currency = normalizeCurrencyCode(input.currency)
  const capturedMinor = toMinorUnitsBigInt(input.capturedMinor)
  const alreadyRefundedMinor = input.alreadyRefundedMinor !== undefined ? toMinorUnitsBigInt(input.alreadyRefundedMinor) : 0n
  const pendingRefundMinor = input.pendingRefundMinor !== undefined ? toMinorUnitsBigInt(input.pendingRefundMinor) : 0n
  const committedMinor = alreadyRefundedMinor + pendingRefundMinor
  const refundableBalanceMinor = capturedMinor > committedMinor ? capturedMinor - committedMinor : 0n
  const status: RefundOrderStatus = input.status === 'awaiting_issuer_receipt' ? 'awaiting_issuer_receipt' : 'refundable'
  const activeRefundRef = input.activeRefundRef?.trim() ? toShortFinanceRef(input.activeRefundRef.trim(), 'RFD') : null
  const updatedAt = input.updatedAt?.trim() && !containsRawUuid(input.updatedAt) ? input.updatedAt.trim() : '2026-12-16T08:00:00Z'

  return {
    shortRef,
    orderTitle,
    buyerLabel,
    currency,
    capturedMinor,
    alreadyRefundedMinor,
    pendingRefundMinor,
    refundableBalanceMinor,
    status,
    activeRefundRef,
    updatedAt,
  }
}

export type RefundAmountDraftEvaluation =
  | { readonly state: 'empty' }
  | { readonly state: 'invalid'; readonly code: AmountParseErrorCode }
  | {
      readonly state: 'over_limit'
      readonly code: 'EXCEEDS_REFUNDABLE_BALANCE'
      readonly requestedMinor: bigint
      readonly maxMinor: bigint
      readonly excessMinor: bigint
    }
  | {
      readonly state: 'valid'
      readonly requestedMinor: bigint
      readonly remainingAfterRefundMinor: bigint
      readonly isFullRefund: boolean
    }

export function evaluateRefundAmountDraft(
  rawMajor: string,
  payment: Pick<NormalizedRefundablePayment, 'currency' | 'refundableBalanceMinor'>,
): RefundAmountDraftEvaluation {
  if (typeof rawMajor !== 'string' || rawMajor.trim().length === 0) {
    return { state: 'empty' }
  }
  const parsed = parseMajorToMinorBigInt(rawMajor, payment.currency)
  if (!parsed.ok) {
    return { state: 'invalid', code: parsed.code }
  }
  if (parsed.minor > payment.refundableBalanceMinor) {
    return {
      state: 'over_limit',
      code: 'EXCEEDS_REFUNDABLE_BALANCE',
      requestedMinor: parsed.minor,
      maxMinor: payment.refundableBalanceMinor,
      excessMinor: parsed.minor - payment.refundableBalanceMinor,
    }
  }
  return {
    state: 'valid',
    requestedMinor: parsed.minor,
    remainingAfterRefundMinor: payment.refundableBalanceMinor - parsed.minor,
    isFullRefund: parsed.minor === payment.refundableBalanceMinor,
  }
}

export function validateRefundPreDialogInput(params: {
  readonly payment: NormalizedRefundablePayment
  readonly rawMajor: string
  readonly reason: string
}):
  | { readonly ok: true; readonly refundMinor: bigint; readonly remainingAfterRefundMinor: bigint; readonly cleanReason: string }
  | { readonly ok: false; readonly errors: Partial<Record<'amount' | 'reason', RefundValidationErrorCode>> } {
  const errors: Partial<Record<'amount' | 'reason', RefundValidationErrorCode>> = {}
  const evaluated = evaluateRefundAmountDraft(params.rawMajor, params.payment)

  if (evaluated.state === 'empty') {
    errors.amount = 'EMPTY'
  } else if (evaluated.state === 'invalid') {
    errors.amount = evaluated.code
  } else if (evaluated.state === 'over_limit') {
    errors.amount = 'EXCEEDS_REFUNDABLE_BALANCE'
  }

  const trimmedReason = params.reason.trim()
  if (trimmedReason.length < 4) {
    errors.reason = 'REASON_REQUIRED'
  }

  if (Object.keys(errors).length > 0 || evaluated.state !== 'valid') {
    return { ok: false, errors }
  }

  return {
    ok: true,
    refundMinor: evaluated.requestedMinor,
    remainingAfterRefundMinor: evaluated.remainingAfterRefundMinor,
    cleanReason: redactRawUuids(trimmedReason, 'RSN'),
  }
}

export function validateRefundDialogSubmission(params: {
  readonly payment: NormalizedRefundablePayment
  readonly rawMajor: string
  readonly reason: string
  readonly authConfirmed: boolean
}):
  | { readonly ok: true; readonly refundMinor: bigint; readonly remainingAfterRefundMinor: bigint; readonly cleanReason: string }
  | { readonly ok: false; readonly errors: Partial<Record<'amount' | 'reason' | 'authConfirmed', RefundValidationErrorCode>> } {
  const pre = validateRefundPreDialogInput(params)
  const errors: Partial<Record<'amount' | 'reason' | 'authConfirmed', RefundValidationErrorCode>> = pre.ok ? {} : { ...pre.errors }

  if (!params.authConfirmed) {
    errors.authConfirmed = 'AUTH_NOT_CONFIRMED'
  }

  if (Object.keys(errors).length > 0 || !pre.ok) {
    return { ok: false, errors }
  }

  return pre
}

export function applyRefundSubmissionAwaitingReceipt(
  payment: NormalizedRefundablePayment,
  params: {
    readonly refundMinor: bigint
    readonly reason: string
    readonly requestedAt: string
    readonly refundRef?: string
  },
):
  | {
      readonly ok: true
      readonly payment: NormalizedRefundablePayment
      readonly receipt: RefundAwaitingReceiptRecord
    }
  | { readonly ok: false } {
  if (params.refundMinor <= 0n || params.refundMinor > payment.refundableBalanceMinor) {
    return { ok: false }
  }
  const cleanAt = params.requestedAt.trim() && !containsRawUuid(params.requestedAt) ? params.requestedAt.trim() : '2026-12-16T12:20:00Z'
  const refundRef = params.refundRef?.trim()
    ? toShortFinanceRef(params.refundRef.trim(), 'RFD')
    : `RFD-${fnv1aShortCode(`${payment.shortRef}:${String(params.refundMinor)}:${cleanAt}`)}`
  const cleanReason = redactRawUuids(params.reason.trim(), 'RSN')
  const remainingAfterRefundMinor = payment.refundableBalanceMinor - params.refundMinor

  const updatedPayment: NormalizedRefundablePayment = {
    ...payment,
    pendingRefundMinor: payment.pendingRefundMinor + params.refundMinor,
    refundableBalanceMinor: remainingAfterRefundMinor,
    status: 'awaiting_issuer_receipt',
    activeRefundRef: refundRef,
    updatedAt: cleanAt,
  }

  return {
    ok: true,
    payment: updatedPayment,
    receipt: {
      refundRef,
      paymentShortRef: payment.shortRef,
      orderTitle: payment.orderTitle,
      refundMinor: params.refundMinor,
      currency: payment.currency,
      remainingAfterRefundMinor,
      reason: cleanReason,
      requestedAt: cleanAt,
      status: 'awaiting_issuer_receipt',
    },
  }
}
