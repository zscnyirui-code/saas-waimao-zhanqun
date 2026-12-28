// 商户钱包余额概览、分页消耗流水、单笔令牌计量详情、开票税号校验与账单争议纯领域模型（服务端与客户端同构复用，零客户端指令）。
// 全程采用无损 BigInt 最小货币单位运算结合 Intl.NumberFormat 分组格式化，严格区分未连接（null -> —）与真实零余额（0n），并全局脱敏 36 位 UUID。

import { currencyExponent, isWalletCurrency, type WalletCurrency } from '@platform/core'
import type { EnabledAdminLocale } from '@platform/i18n'
import type zhMessages from './messages.zh-CN.json'

export type WalletLiveMessages = typeof zhMessages

export const MAX_INVOICE_MINOR_UNITS = 100_000_000_000n

export const DISPUTE_REASON_CODES = ['TOKEN_COUNT_MISMATCH', 'DUPLICATE_DEDUCTION', 'FAILED_TASK_CHARGED', 'UNIT_PRICE_DISCREPANCY'] as const
export type DisputeReasonCode = (typeof DISPUTE_REASON_CODES)[number]

export type UsageLedgerStatus = 'SETTLED' | 'DISPUTED' | 'DECLINED' | 'ADJUSTED'
export type WalletEntityPrefix = 'USG' | 'TSK' | 'INV' | 'DSP' | 'ADJ' | 'SCP' | 'REF'

export type InvoiceTaxIdErrorCode = 'TAX_ID_EMPTY' | 'TAX_ID_INVALID_CHARS' | 'TAX_ID_INVALID_LENGTH' | 'TAX_ID_INVALID_FORMAT'
export type InvoiceFieldErrorCode =
  | 'TITLE_REQUIRED'
  | InvoiceTaxIdErrorCode
  | 'AMOUNT_EMPTY'
  | 'AMOUNT_INVALID'
  | 'AMOUNT_EXCEEDS_AVAILABLE'
  | 'EMAIL_EMPTY'
  | 'EMAIL_INVALID'

export type InvoiceFieldErrors = Partial<Record<'invoiceTitle' | 'taxId' | 'amountMajor' | 'recipientEmail', InvoiceFieldErrorCode>>

export type DisputeFieldErrorCode = 'ITEM_NOT_DISPUTABLE' | 'REASON_REQUIRED' | 'DETAIL_TOO_SHORT' | 'DETAIL_TOO_LONG'
export type DisputeFieldErrors = Partial<Record<'usageItem' | 'disputeReason' | 'disputeDetail', DisputeFieldErrorCode>>

export interface BillingAdjustmentRecordInput {
  readonly id?: string
  readonly recordedAt?: string
  readonly direction?: 'CREDIT' | 'DEBIT' | string
  readonly deltaMicros?: bigint | number | string | null
  readonly deltaMinor?: bigint | number | string | null
  readonly currency?: WalletCurrency | string
  readonly reason?: string
  readonly relatedTicketId?: string | null
}

export interface NormalizedBillingAdjustmentRecord {
  readonly shortId: string
  readonly recordedAt: string
  readonly direction: 'CREDIT' | 'DEBIT'
  readonly deltaMicros: bigint | null
  readonly deltaMinor: bigint
  readonly currency: WalletCurrency
  readonly reason: string
  readonly relatedTicketRef: string | null
}

export interface NormalizedMerchantWalletOverview {
  readonly connected: boolean
  /** false：工作区还没有钱包，也就没有结算币种 */
  readonly walletOpened?: false
  readonly canWrite: boolean
  /** owner or finance: may file a charge dispute */
  readonly canDispute?: boolean
  readonly pspConfigured: boolean
  readonly currency: WalletCurrency | null
  readonly availableBalanceMicros: bigint | null
  readonly monthlyUsageMicros: bigint | null
  readonly monthlyBudgetCapMicros: bigint | null
  readonly availableBalanceMinor: bigint | null
  readonly monthlyUsageMinor: bigint | null
  readonly monthlyBudgetCapMinor: bigint | null
  readonly invoiceableBalanceMinor: bigint | null
  readonly isZeroBalance: boolean
  readonly adjustments: readonly NormalizedBillingAdjustmentRecord[]
  /** Set only when the adjustment entries do not fit on one page */
  readonly adjustmentsPage?: number
  readonly adjustmentsTotalPages?: number
}

export interface NormalizedUsageLedgerItem {
  readonly shortId: string
  readonly occurredAt: string
  readonly summary: string
  readonly modelName: string
  readonly inputTokens: number
  readonly outputTokens: number
  /** prompt tokens the provider had cached, charged at their own rate; not part of inputTokens */
  readonly cachedTokens: number
  readonly fxRate: string | null
  readonly memberName: string | null
  readonly blocked: boolean
  readonly failed: boolean
  /** charged less than the tokens are worth: the approved ceiling was lower */
  readonly capped: boolean
  readonly totalTokens: number
  readonly unitPriceLabel: string
  readonly deductedMicros: bigint | null
  readonly balanceAfterMicros: bigint | null
  readonly deductedMinor: bigint
  readonly balanceAfterMinor: bigint | null
  readonly taskShortRef: string
  readonly status: UsageLedgerStatus
  readonly currency: WalletCurrency
  readonly canDispute: boolean
}

export interface NormalizedUsageLedgerPage {
  readonly connected: boolean
  readonly items: readonly NormalizedUsageLedgerItem[]
  readonly page: number
  readonly pageSize: number
  readonly totalItems: number
  readonly totalPages: number
  readonly hasPrevPage: boolean
  readonly hasNextPage: boolean
}

export interface InvoiceApplicationInput {
  readonly invoiceTitle: string
  readonly taxId: string
  readonly amountMajor: string
  readonly recipientEmail: string
  readonly currency?: WalletCurrency | null
  readonly maxInvoiceableMinor?: bigint | null
}

export interface ValidatedInvoiceApplication {
  readonly invoiceTitle: string
  readonly taxId: string
  readonly amountMinor: bigint
  readonly currency: WalletCurrency
  readonly recipientEmail: string
}

export interface InvoiceApplicationReceipt {
  readonly invoiceRef: string
  readonly invoiceTitle: string
  readonly taxId: string
  readonly amountMinor: bigint
  readonly currency: WalletCurrency
  readonly recipientEmail: string
  readonly submittedAt: string
}

export interface BillingDisputeInput {
  readonly usageShortId: string
  readonly canDispute: boolean
  readonly reasonCode: string
  readonly detail: string
}

export interface ValidatedBillingDispute {
  readonly usageShortId: string
  readonly reasonCode: DisputeReasonCode
  readonly detail: string
}

export interface BillingDisputeTicketReceipt {
  readonly ticketRef: string
  readonly usageShortId: string
  readonly reasonCode: DisputeReasonCode
  readonly submittedAt: string
}

const RAW_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const SIGNED_INT_RE = /^-?\d+$/
const UNSIGNED_MAJOR_RE = /^(?:0|[1-9]\d{0,14})(?:\.(\d+))?$/
const TAX_ID_ALNUM_RE = /^[0-9A-Z]+$/
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function attachSafeBigIntToJson<T extends object>(target: T): T {
  Object.defineProperty(target, 'toJSON', {
    enumerable: false,
    configurable: true,
    value() {
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(target as Record<string, unknown>)) {
        out[k] = typeof v === 'bigint' ? v.toString() : v
      }
      return out
    },
  })
  return target
}

function fnv1aShortCode(seed: string): string {
  let hash = 2166136261
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(0, 6)
}

function pow10BigInt(exp: number): bigint {
  let out = 1n
  for (let i = 0; i < exp; i += 1) {
    out *= 10n
  }
  return out
}

export function containsRawUuid(value: string): boolean {
  return RAW_UUID_TEST_RE.test(value)
}

export function redactRawUuids(value: string, prefix = 'REF'): string {
  const cleanPrefix = prefix.trim().toUpperCase() || 'REF'
  return value.replace(RAW_UUID_GLOBAL_RE, (matched) => `${cleanPrefix}-${fnv1aShortCode(matched.toLowerCase())}`)
}

export function toShortWalletRef(rawId: string, prefix: WalletEntityPrefix = 'REF'): string {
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

export function normalizeWalletCurrency(raw?: string): WalletCurrency {
  const upper = (raw ?? '').trim().toUpperCase()
  return isWalletCurrency(upper) ? upper : 'CNY'
}

export function parseSignedMinorBigInt(raw: bigint | number | string | null | undefined): bigint | null {
  if (raw === null || raw === undefined) return null
  if (typeof raw === 'bigint') return raw
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null
    return BigInt(Math.trunc(raw))
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!SIGNED_INT_RE.test(trimmed)) return null
    return BigInt(trimmed)
  }
  return null
}

function toNonNegativeMinor(raw: unknown): bigint {
  if (typeof raw !== 'bigint' && typeof raw !== 'number' && typeof raw !== 'string') return 0n
  const parsed = parseSignedMinorBigInt(raw)
  if (parsed === null || parsed < 0n) return 0n
  return parsed
}

function toOptionalMinor(raw: unknown): bigint | null {
  if (typeof raw !== 'bigint' && typeof raw !== 'number' && typeof raw !== 'string') return null
  const parsed = parseSignedMinorBigInt(raw)
  if (parsed === null) return null
  return parsed < 0n ? 0n : parsed
}

// Exact API micros are decimal integers. Do not silently truncate a fractional number.
function toOptionalMicros(raw: unknown): bigint | null {
  if (typeof raw === 'number' && !Number.isSafeInteger(raw)) return null
  if (typeof raw !== 'string' && typeof raw !== 'number' && typeof raw !== 'bigint') return null
  return parseSignedMinorBigInt(raw)
}

export function parseMajorToMinorBigInt(
  raw: string,
  currency: WalletCurrency = 'CNY',
): { readonly ok: true; readonly minor: bigint } | { readonly ok: false; readonly code: 'EMPTY' | 'INVALID_FORMAT' | 'NON_POSITIVE' | 'OUT_OF_RANGE' } {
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
  const exp = currencyExponent(currency)
  const fracPart = matched[1] ?? ''
  if ((exp === 0 && fracPart.length > 0) || fracPart.length > exp) {
    return { ok: false, code: 'INVALID_FORMAT' }
  }
  const [wholePart = '0'] = trimmed.split('.')
  const scale = pow10BigInt(exp)
  const minor = BigInt(wholePart) * scale + (exp > 0 ? BigInt(fracPart.padEnd(exp, '0')) : 0n)
  if (minor <= 0n) {
    return { ok: false, code: 'NON_POSITIVE' }
  }
  if (minor > MAX_INVOICE_MINOR_UNITS) {
    return { ok: false, code: 'OUT_OF_RANGE' }
  }
  return { ok: true, minor }
}

const zhGroupingFormatter = new Intl.NumberFormat('zh-CN', {
  maximumFractionDigits: 0,
  useGrouping: true,
})

const enGroupingFormatter = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 0,
  useGrouping: true,
})

export function formatWalletMinorAmount(
  minor: bigint | null | undefined,
  locale: EnabledAdminLocale = 'zh-CN',
  currency: WalletCurrency | null = 'CNY',
): string {
  if (minor === null || minor === undefined || currency === null) {
    return '—'
  }
  const negative = minor < 0n
  const abs = negative ? -minor : minor
  const exp = currencyExponent(currency)
  const scale = pow10BigInt(exp)
  const whole = abs / scale
  const rem = abs % scale
  const grouped = (locale === 'en' ? enGroupingFormatter : zhGroupingFormatter).format(whole)
  const signPrefix = negative ? '-' : ''
  const currencyPrefix = currency === 'CNY' && locale !== 'en' ? '¥ ' : `${currency} `
  if (exp === 0) {
    return `${currencyPrefix}${signPrefix}${grouped}`
  }
  return `${currencyPrefix}${signPrefix}${grouped}.${String(rem).padStart(exp, '0')}`
}

/** Prefer canonical micros (one million per major currency unit) over legacy minor units.
 * Preserve all six decimal places when needed, while retaining ordinary currency scale for whole cents.
 */
export function formatWalletLedgerAmount(
  micros: bigint | null | undefined,
  legacyMinor: bigint | null | undefined,
  locale: EnabledAdminLocale = 'zh-CN',
  currency: WalletCurrency | null = 'CNY',
): string {
  if (currency === null) return '—'
  if (micros === null || micros === undefined) return formatWalletMinorAmount(legacyMinor, locale, currency)
  const negative = micros < 0n
  const abs = negative ? -micros : micros
  const whole = abs / 1_000_000n
  const rem = abs % 1_000_000n
  const grouped = (locale === 'en' ? enGroupingFormatter : zhGroupingFormatter).format(whole)
  const fraction = String(rem).padStart(6, '0').replace(/0+$/, '').padEnd(currencyExponent(currency), '0')
  const currencyPrefix = currency === 'CNY' && locale !== 'en' ? '¥ ' : `${currency} `
  return `${currencyPrefix}${negative ? '-' : ''}${grouped}${fraction.length ? `.${fraction}` : ''}`
}

export function formatTokenCount(count: number | bigint | null | undefined, locale: EnabledAdminLocale = 'zh-CN'): string {
  if (count === null || count === undefined) return '—'
  if (typeof count === 'bigint') {
    const safe = count < 0n ? 0n : count
    return (locale === 'en' ? enGroupingFormatter : zhGroupingFormatter).format(safe)
  }
  if (!Number.isFinite(count)) return '—'
  const safe = Math.max(0, Math.trunc(count))
  return (locale === 'en' ? enGroupingFormatter : zhGroupingFormatter).format(safe)
}

export function normalizeBillingAdjustmentRecord(raw: unknown, fallbackCurrency: WalletCurrency | null = 'CNY'): NormalizedBillingAdjustmentRecord {
  const obj = isRecord(raw) ? raw : {}
  const currency = normalizeWalletCurrency(typeof obj.currency === 'string' ? obj.currency : (fallbackCurrency ?? 'CNY'))
  const shortId = toShortWalletRef(typeof obj.id === 'string' ? obj.id : '', 'ADJ')
  const recordedAt = redactRawUuids(typeof obj.recordedAt === 'string' && obj.recordedAt.trim() ? obj.recordedAt.trim() : '2026-12-17 00:00 UTC', 'TIM')
  const direction: 'CREDIT' | 'DEBIT' = obj.direction === 'DEBIT' ? 'DEBIT' : 'CREDIT'
  const deltaMinor = toNonNegativeMinor(obj.deltaMinor)
  const reason = redactRawUuids(typeof obj.reason === 'string' ? obj.reason.trim() : '', 'ADJ')
  const rawTicket = typeof obj.relatedTicketId === 'string' ? obj.relatedTicketId.trim() : ''
  const relatedTicketRef = rawTicket.length > 0 ? toShortWalletRef(rawTicket, 'DSP') : null

  return attachSafeBigIntToJson({
    shortId,
    recordedAt,
    direction,
    deltaMicros: toOptionalMicros(obj.deltaMicros),
    deltaMinor,
    currency,
    reason,
    relatedTicketRef,
  })
}

export function createUnconnectedWalletOverview(): NormalizedMerchantWalletOverview {
  return attachSafeBigIntToJson({
    connected: false,
    canWrite: true,
    pspConfigured: false,
    currency: null,
    availableBalanceMicros: null,
    monthlyUsageMicros: null,
    monthlyBudgetCapMicros: null,
    availableBalanceMinor: null,
    monthlyUsageMinor: null,
    monthlyBudgetCapMinor: null,
    invoiceableBalanceMinor: null,
    isZeroBalance: false,
    adjustments: [],
  })
}

export function normalizeMerchantWalletOverview(raw: unknown): NormalizedMerchantWalletOverview {
  if (!isRecord(raw) || raw.connected === false) {
    return createUnconnectedWalletOverview()
  }
  const unopened = raw.walletOpened === false
  const currency: WalletCurrency | null = unopened
    ? typeof raw.currency === 'string' && isWalletCurrency(raw.currency.trim().toUpperCase())
      ? normalizeWalletCurrency(raw.currency)
      : null
    : normalizeWalletCurrency(typeof raw.currency === 'string' ? raw.currency : 'CNY')
  const hasBalance = raw.availableBalanceMinor !== undefined && raw.availableBalanceMinor !== null
  const availableBalanceMicros = toOptionalMicros(raw.availableBalanceMicros)
  const connected = raw.connected === true || hasBalance || availableBalanceMicros !== null
  if (!connected) {
    return createUnconnectedWalletOverview()
  }

  const availableBalanceMinor = toOptionalMinor(raw.availableBalanceMinor) ?? 0n
  const monthlyUsageMinor = toOptionalMinor(raw.monthlyUsageMinor) ?? 0n
  const monthlyBudgetCapMinor = toOptionalMinor(raw.monthlyBudgetCapMinor)
  const invoiceableBalanceMinor = toOptionalMinor(raw.invoiceableBalanceMinor)
  const canWrite = raw.canWrite !== false && raw.readOnly !== true
  const pspConfigured = raw.pspConfigured === true
  const rawAdjustments = Array.isArray(raw.adjustments) ? raw.adjustments : []

  return attachSafeBigIntToJson({
    connected: true,
    ...(unopened ? { walletOpened: false as const } : {}),
    canWrite,
    canDispute: canWrite && raw.canDispute !== false,
    pspConfigured,
    currency,
    availableBalanceMicros,
    monthlyUsageMicros: toOptionalMicros(raw.monthlyUsageMicros),
    monthlyBudgetCapMicros: toOptionalMicros(raw.monthlyBudgetCapMicros),
    availableBalanceMinor,
    monthlyUsageMinor,
    monthlyBudgetCapMinor,
    invoiceableBalanceMinor,
    isZeroBalance: !unopened && (availableBalanceMicros ?? availableBalanceMinor) === 0n,
    ...(typeof raw.adjustmentsTotalPages === 'number' && raw.adjustmentsTotalPages > 1
      ? { adjustmentsPage: typeof raw.adjustmentsPage === 'number' ? raw.adjustmentsPage : 1, adjustmentsTotalPages: raw.adjustmentsTotalPages }
      : {}),
    adjustments: rawAdjustments.map((entry) => normalizeBillingAdjustmentRecord(entry, currency)),
  })
}

export function createEmptyUsageLedgerPage(pageSize = 10): NormalizedUsageLedgerPage {
  const safeSize = Math.max(1, Math.trunc(pageSize))
  return {
    connected: false,
    items: [],
    page: 1,
    pageSize: safeSize,
    totalItems: 0,
    totalPages: 1,
    hasPrevPage: false,
    hasNextPage: false,
  }
}

export function normalizeUsageLedgerItem(raw: unknown, fallbackCurrency: WalletCurrency | null = 'CNY'): NormalizedUsageLedgerItem {
  const obj = isRecord(raw) ? raw : {}
  const currency = normalizeWalletCurrency(typeof obj.currency === 'string' ? obj.currency : (fallbackCurrency ?? 'CNY'))
  const shortId = toShortWalletRef(typeof obj.id === 'string' ? obj.id : '', 'USG')
  const occurredAt = redactRawUuids(typeof obj.occurredAt === 'string' ? obj.occurredAt.trim() : '', 'TIM')
  const summary = redactRawUuids(typeof obj.summary === 'string' ? obj.summary.trim() : '', 'REF')
  const modelName = redactRawUuids(typeof obj.modelName === 'string' && obj.modelName.trim() ? obj.modelName.trim() : '—', 'MOD')
  const inputTokens = typeof obj.inputTokens === 'number' && Number.isFinite(obj.inputTokens) ? Math.max(0, Math.trunc(obj.inputTokens)) : 0
  const outputTokens = typeof obj.outputTokens === 'number' && Number.isFinite(obj.outputTokens) ? Math.max(0, Math.trunc(obj.outputTokens)) : 0
  const cachedTokens = typeof obj.cachedTokens === 'number' && Number.isFinite(obj.cachedTokens) ? Math.max(0, Math.trunc(obj.cachedTokens)) : 0
  const totalTokens = inputTokens + cachedTokens + outputTokens
  const unitPriceLabel = redactRawUuids(typeof obj.unitPriceLabel === 'string' && obj.unitPriceLabel.trim() ? obj.unitPriceLabel.trim() : '—', 'RAT')
  const deductedMinor = toNonNegativeMinor(obj.deductedMinor)
  const balanceAfterMinor = toOptionalMinor(obj.balanceAfterMinor)
  const taskShortRef = toShortWalletRef(typeof obj.taskId === 'string' ? obj.taskId : '', 'TSK')
  const status: UsageLedgerStatus = obj.status === 'DISPUTED' || obj.status === 'DECLINED' || obj.status === 'ADJUSTED' ? obj.status : 'SETTLED'

  return attachSafeBigIntToJson({
    shortId,
    occurredAt,
    summary,
    modelName,
    inputTokens,
    outputTokens,
    cachedTokens,
    fxRate: typeof obj.fxRate === 'string' && /^\d+(\.\d+)?$/.test(obj.fxRate) ? obj.fxRate : null,
    memberName: typeof obj.memberName === 'string' && obj.memberName.trim() ? redactRawUuids(obj.memberName.trim(), 'MEM') : null,
    blocked: obj.blocked === true,
    failed: obj.failed === true,
    capped: obj.capped === true,
    totalTokens,
    unitPriceLabel,
    deductedMicros: toOptionalMicros(obj.deductedMicros),
    balanceAfterMicros: toOptionalMicros(obj.balanceAfterMicros),
    deductedMinor,
    balanceAfterMinor,
    taskShortRef,
    status,
    currency,
    canDispute: status === 'SETTLED',
  })
}

export function normalizeUsageLedgerPage(raw: unknown, fallbackCurrency: WalletCurrency | null = 'CNY'): NormalizedUsageLedgerPage {
  if (!isRecord(raw) || raw.connected === false) {
    return createEmptyUsageLedgerPage(isRecord(raw) && typeof raw.pageSize === 'number' ? raw.pageSize : 10)
  }
  const rawItems = Array.isArray(raw.items) ? raw.items : []
  const items = rawItems.map((item) => normalizeUsageLedgerItem(item, fallbackCurrency))
  const pageSize = typeof raw.pageSize === 'number' && Number.isFinite(raw.pageSize) && raw.pageSize >= 1 ? Math.trunc(raw.pageSize) : 10
  const page = typeof raw.page === 'number' && Number.isFinite(raw.page) && raw.page >= 1 ? Math.trunc(raw.page) : 1
  const totalItems =
    typeof raw.totalItems === 'number' && Number.isFinite(raw.totalItems) && raw.totalItems >= items.length ? Math.trunc(raw.totalItems) : items.length
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize))

  return {
    connected: true,
    items,
    page,
    pageSize,
    totalItems,
    totalPages,
    hasPrevPage: page > 1,
    hasNextPage: page < totalPages,
  }
}

export function validateInvoiceTaxId(
  raw: string,
): { readonly ok: true; readonly normalized: string } | { readonly ok: false; readonly code: InvoiceTaxIdErrorCode } {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { ok: false, code: 'TAX_ID_EMPTY' }
  }
  const upper = trimmed.toUpperCase()
  if (!TAX_ID_ALNUM_RE.test(upper)) {
    return { ok: false, code: 'TAX_ID_INVALID_CHARS' }
  }
  if (upper.length < 15 || upper.length > 20) {
    return { ok: false, code: 'TAX_ID_INVALID_LENGTH' }
  }
  if (/^0+$/.test(upper)) {
    return { ok: false, code: 'TAX_ID_INVALID_FORMAT' }
  }
  if (!/\d/.test(upper)) {
    return { ok: false, code: 'TAX_ID_INVALID_CHARS' }
  }
  return { ok: true, normalized: upper }
}

export function validateInvoiceApplicationInput(
  input: InvoiceApplicationInput,
): { readonly ok: true; readonly normalized: ValidatedInvoiceApplication } | { readonly ok: false; readonly errors: InvoiceFieldErrors } {
  const errors: InvoiceFieldErrors = {}
  const currency = input.currency ?? 'CNY'

  const cleanTitle = redactRawUuids(input.invoiceTitle.trim(), 'ENT')
  if (cleanTitle.length < 2) {
    errors.invoiceTitle = 'TITLE_REQUIRED'
  }

  const taxIdCheck = validateInvoiceTaxId(input.taxId)
  if (!taxIdCheck.ok) {
    errors.taxId = taxIdCheck.code
  }

  const amountCheck = parseMajorToMinorBigInt(input.amountMajor, currency)
  if (!amountCheck.ok) {
    errors.amountMajor = amountCheck.code === 'EMPTY' ? 'AMOUNT_EMPTY' : 'AMOUNT_INVALID'
  } else if (
    input.maxInvoiceableMinor !== undefined &&
    input.maxInvoiceableMinor !== null &&
    input.maxInvoiceableMinor > 0n &&
    amountCheck.minor > input.maxInvoiceableMinor
  ) {
    errors.amountMajor = 'AMOUNT_EXCEEDS_AVAILABLE'
  }

  const cleanEmail = input.recipientEmail.trim()
  if (cleanEmail.length === 0) {
    errors.recipientEmail = 'EMAIL_EMPTY'
  } else if (!EMAIL_RE.test(cleanEmail) || containsRawUuid(cleanEmail)) {
    errors.recipientEmail = 'EMAIL_INVALID'
  }

  if (Object.keys(errors).length > 0 || !taxIdCheck.ok || !amountCheck.ok) {
    return { ok: false, errors }
  }

  return {
    ok: true,
    normalized: {
      invoiceTitle: cleanTitle,
      taxId: taxIdCheck.normalized,
      amountMinor: amountCheck.minor,
      currency,
      recipientEmail: cleanEmail.toLowerCase(),
    },
  }
}

export function isDisputeReasonCode(raw: string): raw is DisputeReasonCode {
  return (DISPUTE_REASON_CODES as readonly string[]).includes(raw)
}

export function validateBillingDisputeInput(
  input: BillingDisputeInput,
): { readonly ok: true; readonly normalized: ValidatedBillingDispute } | { readonly ok: false; readonly errors: DisputeFieldErrors } {
  const errors: DisputeFieldErrors = {}
  if (!input.canDispute) {
    errors.usageItem = 'ITEM_NOT_DISPUTABLE'
  }
  if (!isDisputeReasonCode(input.reasonCode)) {
    errors.disputeReason = 'REASON_REQUIRED'
  }
  const cleanDetail = redactRawUuids(input.detail.trim(), 'DSP')
  if (cleanDetail.length < 6) {
    errors.disputeDetail = 'DETAIL_TOO_SHORT'
  } else if (cleanDetail.length > 1000) {
    errors.disputeDetail = 'DETAIL_TOO_LONG'
  }

  if (Object.keys(errors).length > 0 || !isDisputeReasonCode(input.reasonCode)) {
    return { ok: false, errors }
  }

  return {
    ok: true,
    normalized: {
      usageShortId: toShortWalletRef(input.usageShortId, 'USG'),
      reasonCode: input.reasonCode,
      detail: cleanDetail,
    },
  }
}
