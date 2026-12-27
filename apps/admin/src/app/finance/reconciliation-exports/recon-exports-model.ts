// 财务日结与月结对账报表纯领域模型（服务端与客户端同构复用，零硬编码色值）。
// 全程采用 BigInt 整数最小货币单位（结合 @platform/core currencyExponent 支持多币种精度）无损汇总，并全局脱敏 36 位原始 UUID。

import { currencyExponent, isCurrencyCode, WALLET_CURRENCIES } from '@platform/core'
import type { EnabledAdminLocale } from '@platform/i18n'
import { CURRENCY_OPTIONS } from '@/components/desktop/quote-price-guard'
import type zhMessages from './messages.zh-CN.json'

export type FinanceReconExportsMessages = typeof zhMessages

export const FINANCE_EXPORT_ROLES = ['owner', 'finance'] as const
// The quote form's currencies and the wallet's (VND); HKD can be quoted through the API and was already offered.
export const SUPPORTED_FILTER_CURRENCIES: readonly string[] = [...new Set(['ALL', ...CURRENCY_OPTIONS, ...WALLET_CURRENCIES, 'HKD'])]
export const MAX_CSV_PREVIEW_ROWS = 20

const RAW_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const SIGNED_INTEGER_PATTERN = /^-?\d+$/
const FORMULA_INJECTION_LEADING_RE = /^[\t\r ]*[=+\-@]/

export type ReconRefPrefix = 'STL' | 'EXP' | 'TXN' | 'WSP' | 'SCP' | 'ORD' | 'REF' | 'CLR'
export type ReconPeriodType = 'daily' | 'monthly'
export type ReconPeriodFilter = 'all' | ReconPeriodType
export type ReconExportLifecyclePhase = 'ready' | 'generating' | 'completed' | 'forbidden' | 'failed'
export type ReconSourceChannelMode = 'EXTERNAL_GATEWAY' | 'INTERNAL_LEDGER_ONLY'

export interface SettlementReportItemInput {
  readonly id: string
  readonly periodType?: ReconPeriodType | string
  readonly billingPeriod: string
  readonly currency: string
  readonly grossMinor: bigint | number | string
  readonly refundMinor?: bigint | number | string
  readonly feeMinor?: bigint | number | string
  readonly netMinor?: bigint | number | string | null
  /** The payment provider has not reported a fee for part of this amount: feeMinor holds only the known part. */
  readonly feeUnknown?: boolean
  readonly transactionCount?: number
  readonly counterpartyLabel?: string | null
  readonly sourceMode?: ReconSourceChannelMode | string
  readonly externalClearingRef?: string | null
  readonly settledAt?: string | null
}

export interface NormalizedSettlementItem {
  readonly shortRef: string
  readonly periodType: ReconPeriodType
  readonly billingPeriod: string
  readonly currency: string
  readonly grossMinor: bigint
  readonly refundMinor: bigint
  readonly feeMinor: bigint
  readonly netMinor: bigint
  readonly feeUnknown?: boolean
  readonly transactionCount: number
  readonly counterpartyLabel: string
  readonly sourceMode: ReconSourceChannelMode
  readonly externalClearingRef: string | null
  readonly settledAt: string | null
}

export interface ReconFilterCriteria {
  readonly periodType: ReconPeriodFilter
  readonly currency: string
  readonly billingPeriod: string
}

export interface CurrencySummaryBucket {
  readonly currency: string
  readonly reportCount: number
  readonly transactionCount: number
  readonly grossMinor: bigint
  readonly refundMinor: bigint
  readonly feeMinor: bigint
  readonly netMinor: bigint
  readonly feeUnknown?: boolean
}

export interface UnknownFeeCopy {
  readonly fee: string
  readonly partialFee: string
  readonly net: string
}

export interface CsvPreviewTable {
  readonly headers: readonly string[]
  readonly previewRows: readonly (readonly string[])[]
  readonly totalRowCount: number
  readonly truncatedCount: number
  readonly csvText: string
  readonly checksumDigest: string
}

export interface ReconExportReceipt {
  readonly exportRef: string
  readonly rowCount: number
  readonly checksumDigest: string
  readonly generatedAt: string
  readonly filterSnapshot: ReconFilterCriteria
  readonly internalLedgerOnly: boolean
  readonly csvContent: string
  readonly downloadFilename: string
}

export interface NormalizedSettlementsPayload {
  readonly externalGatewayConnected: boolean
  readonly items: readonly NormalizedSettlementItem[]
}

export type NormalizedExportJobOutcome =
  | { readonly state: 'generating'; readonly exportRef: string; readonly pollAfterSeconds: number }
  | { readonly state: 'completed'; readonly receipt: ReconExportReceipt }
  | { readonly state: 'failed' }

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

function fnv1aHash32(seed: string, basis: number = 2166136261): number {
  let hash = basis >>> 0
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

function fnv1aShortCode(seed: string): string {
  return fnv1aHash32(seed).toString(36).toUpperCase().padStart(6, '0').slice(0, 6)
}

export function containsRawUuid(value: string): boolean {
  if (typeof value !== 'string') return false
  return RAW_UUID_TEST_RE.test(value)
}

export function redactRawUuids(value: string, prefix: string = 'REF'): string {
  const cleanPrefix = prefix.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'REF'
  if (typeof value !== 'string' || value.trim().length === 0) {
    return ''
  }
  return value.replace(RAW_UUID_GLOBAL_RE, (matched) => `${cleanPrefix}-${fnv1aShortCode(matched.toLowerCase())}`)
}

export function toShortReconRef(rawId: string, prefix: ReconRefPrefix = 'REF'): string {
  const trimmed = typeof rawId === 'string' ? rawId.trim() : ''
  if (trimmed.length === 0) {
    return `${prefix}-000000`
  }
  const expectedPrefixPattern = new RegExp(`^${prefix}-[A-Z0-9]{6,12}$`, 'i')
  if (!containsRawUuid(trimmed) && expectedPrefixPattern.test(trimmed)) {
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

export function canExportFinanceReconciliation(role?: string | null): boolean {
  if (typeof role !== 'string') return false
  const normalized = role.trim().toLowerCase()
  return (FINANCE_EXPORT_ROLES as readonly string[]).includes(normalized)
}

export function isExplicitlyForbiddenExportRole(role?: string | null): boolean {
  if (typeof role !== 'string' || role.trim().length === 0) return false
  return !canExportFinanceReconciliation(role)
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

export function toSignedMinorBigInt(raw: bigint | number | string | null | undefined): bigint {
  if (typeof raw === 'bigint') {
    return raw
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return 0n
    return BigInt(Math.trunc(raw))
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (SIGNED_INTEGER_PATTERN.test(trimmed)) {
      return BigInt(trimmed)
    }
  }
  return 0n
}

export function toNonNegativeMinorBigInt(raw: bigint | number | string | null | undefined): bigint {
  const signed = toSignedMinorBigInt(raw)
  return signed < 0n ? 0n : signed
}

export function computeNetSettlementMinor(grossMinor: bigint, refundMinor: bigint, feeMinor: bigint): bigint {
  return grossMinor - refundMinor - feeMinor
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
  const signed = toSignedMinorBigInt(minor)
  const negative = signed < 0n
  const abs = negative ? -signed : signed
  const whole = abs / scale
  const rem = abs % scale
  const signPrefix = negative ? '-' : ''
  return exp > 0 ? `${signPrefix}${String(whole)}.${String(rem).padStart(exp, '0')}` : `${signPrefix}${String(whole)}`
}

export function formatMinorToCsvAmount(minor: bigint | number | string, currency: string = 'USD'): string {
  const normCurrency = normalizeCurrencyCode(currency)
  return `${normCurrency} ${formatMinorToPlainMajor(minor, normCurrency)}`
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

// 防 CSV 公式注入：以 =、+、-、@（含前导空格或制表符）开头的文本自动前置单引号转义。
export function sanitizeCsvCell(raw: string): string {
  if (typeof raw !== 'string' || raw.length === 0) return ''
  if (FORMULA_INJECTION_LEADING_RE.test(raw)) {
    return `'${raw}`
  }
  return raw
}

function quotePreSanitizedCsvCell(sanitizedCell: string): string {
  if (/[",\r\n]/.test(sanitizedCell)) {
    return `"${sanitizedCell.replaceAll('"', '""')}"`
  }
  return sanitizedCell
}

export function encodeCsvField(raw: string): string {
  const redacted = redactRawUuids(raw, 'REF')
  const sanitized = sanitizeCsvCell(redacted)
  return quotePreSanitizedCsvCell(sanitized)
}

export function computeCsvChecksumDigest(csvText: string): string {
  const h1 = fnv1aHash32(csvText, 2166136261)
  const h2 = fnv1aHash32(`recon:${csvText.length}:${csvText}`, 16777619)
  const hex = ((h1 ^ h2) >>> 0).toString(16).toUpperCase().padStart(8, '0').slice(0, 8)
  return `CHK-${hex}`
}

function normalizePeriodType(raw?: string | null): ReconPeriodType {
  const lower = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  return lower === 'monthly' ? 'monthly' : 'daily'
}

export function normalizeSettlementItem(input: SettlementReportItemInput, options?: { readonly externalGatewayConnected?: boolean }): NormalizedSettlementItem {
  const externalConnected = Boolean(options?.externalGatewayConnected)
  const shortRef = toShortReconRef(input.id, 'STL')
  const periodType = normalizePeriodType(input.periodType)
  const rawBillingPeriod = typeof input.billingPeriod === 'string' && input.billingPeriod.trim() ? input.billingPeriod.trim() : '2026-12'
  const billingPeriod = redactRawUuids(rawBillingPeriod, 'PRD')
  const currency = normalizeCurrencyCode(input.currency)

  const grossMinor = toNonNegativeMinorBigInt(input.grossMinor)
  const refundMinor = toNonNegativeMinorBigInt(input.refundMinor ?? 0n)
  const feeMinor = toNonNegativeMinorBigInt(input.feeMinor ?? 0n)
  const netMinor =
    input.netMinor !== undefined && input.netMinor !== null && String(input.netMinor).trim() !== ''
      ? toSignedMinorBigInt(input.netMinor)
      : computeNetSettlementMinor(grossMinor, refundMinor, feeMinor)

  const rawTxnCount =
    typeof input.transactionCount === 'number' && Number.isFinite(input.transactionCount) ? Math.max(0, Math.trunc(input.transactionCount)) : 1
  const counterpartyLabel =
    typeof input.counterpartyLabel === 'string' && input.counterpartyLabel.trim() ? redactRawUuids(input.counterpartyLabel.trim(), 'ORD') : shortRef

  const requestedExternal = typeof input.sourceMode === 'string' && input.sourceMode.trim().toUpperCase() === 'EXTERNAL_GATEWAY'
  const sourceMode: ReconSourceChannelMode = externalConnected && requestedExternal ? 'EXTERNAL_GATEWAY' : 'INTERNAL_LEDGER_ONLY'

  // 严禁在外部支付渠道未接入时透传或伪造任何外部银行清算流水号。
  const externalClearingRef =
    sourceMode === 'EXTERNAL_GATEWAY' && typeof input.externalClearingRef === 'string' && input.externalClearingRef.trim()
      ? redactRawUuids(input.externalClearingRef.trim(), 'CLR')
      : null

  const settledAt = typeof input.settledAt === 'string' && input.settledAt.trim() && !containsRawUuid(input.settledAt) ? input.settledAt.trim() : null

  return {
    shortRef,
    periodType,
    billingPeriod,
    currency,
    grossMinor,
    refundMinor,
    feeMinor,
    netMinor,
    ...(input.feeUnknown === true ? { feeUnknown: true } : {}),
    transactionCount: rawTxnCount,
    counterpartyLabel,
    sourceMode,
    externalClearingRef,
    settledAt,
  }
}

export function normalizeSettlementsListPayload(payload: unknown, options?: { readonly defaultExternalConnected?: boolean }): NormalizedSettlementsPayload {
  if (!isPlainRecord(payload)) {
    return {
      externalGatewayConnected: Boolean(options?.defaultExternalConnected),
      items: [],
    }
  }

  const externalGatewayConnected =
    typeof payload.externalGatewayConnected === 'boolean'
      ? payload.externalGatewayConnected
      : payload.gatewayStatus === 'CONNECTED'
        ? true
        : Boolean(options?.defaultExternalConnected)

  const rawList = Array.isArray(payload.items)
    ? payload.items
    : Array.isArray(payload.settlements)
      ? payload.settlements
      : Array.isArray(payload.rows)
        ? payload.rows
        : []

  const items: NormalizedSettlementItem[] = rawList.flatMap((entry, idx) => {
    if (!isPlainRecord(entry)) return []
    const rawId = typeof entry.id === 'string' && entry.id.trim() ? entry.id : `settlement-${idx + 1}`
    return [
      normalizeSettlementItem(
        {
          id: rawId,
          periodType: typeof entry.periodType === 'string' ? entry.periodType : undefined,
          billingPeriod: typeof entry.billingPeriod === 'string' ? entry.billingPeriod : '2026-12',
          currency: typeof entry.currency === 'string' ? entry.currency : 'USD',
          grossMinor: (entry.grossMinor as bigint | number | string | undefined) ?? 0n,
          refundMinor: (entry.refundMinor as bigint | number | string | undefined) ?? 0n,
          feeMinor: (entry.feeMinor as bigint | number | string | undefined) ?? 0n,
          netMinor: (entry.netMinor as bigint | number | string | null | undefined) ?? null,
          feeUnknown: entry.feeUnknown === true,
          transactionCount: typeof entry.transactionCount === 'number' ? entry.transactionCount : undefined,
          counterpartyLabel: typeof entry.counterpartyLabel === 'string' ? entry.counterpartyLabel : null,
          sourceMode: typeof entry.sourceMode === 'string' ? entry.sourceMode : undefined,
          externalClearingRef: typeof entry.externalClearingRef === 'string' ? entry.externalClearingRef : null,
          settledAt: typeof entry.settledAt === 'string' ? entry.settledAt : null,
        },
        { externalGatewayConnected },
      ),
    ]
  })

  return {
    externalGatewayConnected,
    items,
  }
}

export function filterSettlementItems(items: readonly NormalizedSettlementItem[], filter: ReconFilterCriteria): NormalizedSettlementItem[] {
  const normPeriodType = filter.periodType
  const normCurrency = filter.currency.trim().toUpperCase()
  const normBilling = filter.billingPeriod.trim().toLowerCase()

  return items.filter((item) => {
    if (normPeriodType !== 'all' && item.periodType !== normPeriodType) {
      return false
    }
    if (normCurrency && normCurrency !== 'ALL' && item.currency !== normCurrency) {
      return false
    }
    if (normBilling.length > 0 && !item.billingPeriod.toLowerCase().startsWith(normBilling)) {
      return false
    }
    return true
  })
}

export function summarizeSettlementsByCurrency(items: readonly NormalizedSettlementItem[]): CurrencySummaryBucket[] {
  const map = new Map<
    string,
    {
      reportCount: number
      transactionCount: number
      grossMinor: bigint
      refundMinor: bigint
      feeMinor: bigint
      netMinor: bigint
      feeUnknown?: boolean
    }
  >()

  // A month row repeats the money of its day rows, so it is added only when those are not listed.
  const dayMonths = new Set(items.filter((i) => i.periodType === 'daily').map((i) => `${i.currency}:${i.billingPeriod.slice(0, 7)}`))

  for (const item of items) {
    if (item.periodType === 'monthly' && dayMonths.has(`${item.currency}:${item.billingPeriod}`)) continue
    const existing = map.get(item.currency)
    if (existing) {
      existing.reportCount += 1
      existing.transactionCount += item.transactionCount
      existing.grossMinor += item.grossMinor
      existing.refundMinor += item.refundMinor
      existing.feeMinor += item.feeMinor
      existing.netMinor += item.netMinor
      if (item.feeUnknown) existing.feeUnknown = true
    } else {
      map.set(item.currency, {
        reportCount: 1,
        transactionCount: item.transactionCount,
        grossMinor: item.grossMinor,
        refundMinor: item.refundMinor,
        feeMinor: item.feeMinor,
        netMinor: item.netMinor,
        ...(item.feeUnknown ? { feeUnknown: true } : {}),
      })
    }
  }

  return Array.from(map.entries()).map(([currency, bucket]) => ({
    currency,
    reportCount: bucket.reportCount,
    transactionCount: bucket.transactionCount,
    grossMinor: bucket.grossMinor,
    refundMinor: bucket.refundMinor,
    feeMinor: bucket.feeMinor,
    netMinor: bucket.netMinor,
    ...(bucket.feeUnknown ? { feeUnknown: true } : {}),
  }))
}

/** An unreported provider fee is never shown as zero, and the net figure says that it does not include it. */
export function withUnknownFee(
  text: string,
  amounts: { readonly feeMinor: bigint; readonly feeUnknown?: boolean },
  copy: UnknownFeeCopy,
  kind: 'fee' | 'net',
): string {
  if (!amounts.feeUnknown) return text
  if (kind === 'net') return copy.net.replace('{amount}', text)
  return amounts.feeMinor === 0n ? copy.fee : copy.partialFee.replace('{amount}', text)
}

export function buildSettlementCsvPreview(
  items: readonly NormalizedSettlementItem[],
  options: {
    readonly headers: readonly string[]
    readonly periodLabels: Readonly<Record<ReconPeriodType, string>>
    readonly internalLedgerLabel: string
    readonly unknownFee?: UnknownFeeCopy
  },
): CsvPreviewTable {
  const safeHeaders = options.headers.map((header) => sanitizeCsvCell(redactRawUuids(header, 'HDR')))

  const unknown = (text: string, item: NormalizedSettlementItem, kind: 'fee' | 'net') =>
    options.unknownFee ? withUnknownFee(text, item, options.unknownFee, kind) : text

  const allRows: string[][] = items.map((item) => {
    const clearingText = item.externalClearingRef ? redactRawUuids(item.externalClearingRef, 'CLR') : options.internalLedgerLabel
    return [
      sanitizeCsvCell(redactRawUuids(item.shortRef, 'STL')),
      sanitizeCsvCell(options.periodLabels[item.periodType]),
      sanitizeCsvCell(redactRawUuids(item.billingPeriod, 'PRD')),
      sanitizeCsvCell(item.currency),
      sanitizeCsvCell(formatMinorToCsvAmount(item.grossMinor, item.currency)),
      sanitizeCsvCell(formatMinorToCsvAmount(item.refundMinor, item.currency)),
      sanitizeCsvCell(unknown(formatMinorToCsvAmount(item.feeMinor, item.currency), item, 'fee')),
      sanitizeCsvCell(unknown(formatMinorToCsvAmount(item.netMinor, item.currency), item, 'net')),
      sanitizeCsvCell(redactRawUuids(item.counterpartyLabel, 'ORD')),
      sanitizeCsvCell(redactRawUuids(clearingText, 'CLR')),
    ]
  })

  const previewRows = allRows.slice(0, MAX_CSV_PREVIEW_ROWS)
  const totalRowCount = allRows.length
  const truncatedCount = Math.max(0, totalRowCount - MAX_CSV_PREVIEW_ROWS)

  const csvLines = [safeHeaders.map(quotePreSanitizedCsvCell).join(','), ...allRows.map((row) => row.map(quotePreSanitizedCsvCell).join(','))]
  const csvText = csvLines.join('\n')
  const checksumDigest = computeCsvChecksumDigest(csvText)

  return {
    headers: safeHeaders,
    previewRows,
    totalRowCount,
    truncatedCount,
    csvText,
    checksumDigest,
  }
}

export function buildSafeExportFilename(exportRef: string, filter: ReconFilterCriteria): string {
  const cycleSlug = filter.periodType === 'all' ? 'all-cycles' : filter.periodType
  const currencySlug = (filter.currency || 'ALL').replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'ALL'
  const periodSlug = filter.billingPeriod.trim().replace(/[^0-9A-Za-z_-]/g, '') || 'all-periods'
  const cleanRef = exportRef.replace(/[^A-Za-z0-9_-]/g, '') || 'EXP-000000'
  return `recon-${cycleSlug}-${currencySlug}-${periodSlug}-${cleanRef}.csv`
}

export function normalizeExportJobPayload(params: {
  readonly httpStatus: number
  readonly payload: unknown
  readonly fallbackPreview: CsvPreviewTable
  readonly filterSnapshot: ReconFilterCriteria
  readonly internalLedgerOnly: boolean
  readonly fallbackNowIso?: string
}): NormalizedExportJobOutcome {
  const { httpStatus, payload, fallbackPreview, filterSnapshot, internalLedgerOnly, fallbackNowIso } = params
  const record = isPlainRecord(payload) ? payload : {}
  const rawId =
    typeof record.exportId === 'string' && record.exportId.trim()
      ? record.exportId
      : typeof record.jobId === 'string' && record.jobId.trim()
        ? record.jobId
        : typeof record.id === 'string' && record.id.trim()
          ? record.id
          : `${filterSnapshot.periodType}:${filterSnapshot.currency}:${filterSnapshot.billingPeriod}:${fallbackPreview.checksumDigest}`

  const exportRef = toShortReconRef(rawId, 'EXP')
  const rawStatus = typeof record.status === 'string' ? record.status.trim().toLowerCase() : ''

  if (rawStatus === 'failed' || rawStatus === 'error' || httpStatus >= 500) {
    return { state: 'failed' }
  }

  if (httpStatus === 202 || rawStatus === 'pending' || rawStatus === 'processing' || rawStatus === 'running' || rawStatus === 'generating') {
    const pollAfterSeconds =
      typeof record.pollAfterSeconds === 'number' && Number.isFinite(record.pollAfterSeconds) && record.pollAfterSeconds > 0
        ? Math.min(60, Math.trunc(record.pollAfterSeconds))
        : 3
    return {
      state: 'generating',
      exportRef,
      pollAfterSeconds,
    }
  }

  const rowCount =
    typeof record.rowCount === 'number' && Number.isFinite(record.rowCount) && record.rowCount >= 0
      ? Math.trunc(record.rowCount)
      : fallbackPreview.totalRowCount

  const rawChecksum = typeof record.checksumDigest === 'string' && record.checksumDigest.trim() ? record.checksumDigest.trim() : ''
  const checksumDigest =
    rawChecksum && !containsRawUuid(rawChecksum) && /^CHK-[A-Z0-9]{6,16}$/i.test(rawChecksum) ? rawChecksum.toUpperCase() : fallbackPreview.checksumDigest

  const generatedAt =
    typeof record.generatedAt === 'string' && record.generatedAt.trim() && !containsRawUuid(record.generatedAt)
      ? record.generatedAt.trim()
      : (fallbackNowIso ?? new Date().toISOString())

  return {
    state: 'completed',
    receipt: {
      exportRef,
      rowCount,
      checksumDigest,
      generatedAt,
      filterSnapshot,
      internalLedgerOnly,
      // The receipt's digest and row count describe the server's file, so that file is what gets downloaded.
      csvContent: typeof record.csv === 'string' && record.csv ? record.csv : fallbackPreview.csvText,
      downloadFilename: buildSafeExportFilename(exportRef, filterSnapshot),
    },
  }
}
