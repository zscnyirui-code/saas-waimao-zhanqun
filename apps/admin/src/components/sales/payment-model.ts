// 收款请求领域视图模型：BigInt 零精度损失金额格式化、诚实沙盒/线下结算环境推导、状态机过滤与 UTC 时间格式化。

import { localTime } from '@/lib/local-time'
export const PAYMENT_STATUS_KEYS = ['PENDING', 'PROCESSING', 'SUCCEEDED', 'EXPIRED', 'FAILED', 'DISPUTED', 'REFUNDED'] as const

export type PaymentStatusKey = (typeof PAYMENT_STATUS_KEYS)[number]
export type PaymentFilterKey = 'ALL' | PaymentStatusKey

export const PAYMENT_FILTER_KEYS: readonly PaymentFilterKey[] = ['ALL', ...PAYMENT_STATUS_KEYS]

export type PaymentMethodKey = 'PSP' | 'BANK_TRANSFER' | 'PAYMENT_LINK'
export type SettlementEnvironmentKey = 'PSP_SANDBOX' | 'PSP_LIVE' | 'OFFLINE_MANUAL'

export interface PaymentRequestViewItem {
  readonly id: string
  readonly quoteId: string
  readonly quoteNumber: string | null
  readonly milestoneSeq: number
  readonly milestoneKind: string
  readonly label: string
  readonly method: PaymentMethodKey | string
  readonly provider: string | null
  readonly status: string
  /** A transfer proof is waiting for review; `status` stays PENDING until it is */
  readonly slipWaiting?: boolean
  readonly returnedInFull?: boolean
  readonly currency: string
  readonly amountMinor: string
  readonly livemode: boolean | null
  readonly settlementEnvironment: string
  readonly expiresAtIso: string
  readonly statusChangedAtIso?: string | null
}

export interface PaymentQuoteSummaryItem {
  readonly id: string
  readonly kind: string
  readonly status: string
  readonly number: string | null
  readonly currency: string
  readonly totalMinor: string
  readonly incoterm: string | null
  readonly incotermPlace: string | null
  readonly paymentTerms: string | null
  readonly leadTime: string | null
  readonly validUntilIso: string | null
  readonly lineCount: number
  readonly hasIssuedVersion: boolean
  /** 已存付款计划的里程碑数；没有计划为 1 */
  readonly milestoneCount?: number
  /** Bank account frozen on the quote when it was sent; null means it has none */
  readonly payoutAccountId?: string | null
  /** Accepted without a bank account: one may be added with the request, once */
  readonly payoutAddable?: boolean
  /** Every instalment has its money: there is nothing left to request */
  readonly paidInFull?: boolean
  /** The stored plan's instalments; absent without a plan */
  readonly milestones?: readonly { readonly seq: number; readonly amountMinor: string; readonly state: 'paid' | 'requested' | 'open' }[]
  /** Sent, not accepted, and the offer is withdrawn or past its date */
  readonly notRequestable?: boolean
}

export interface PaymentChannelsSnapshot {
  readonly pspConnections: ReadonlyArray<{
    readonly id: string
    readonly provider: string
    readonly mode: string
    readonly credentialLast4: string | null
  }>
  readonly payoutAccounts: ReadonlyArray<{
    readonly id: string
    readonly label: string | null
    readonly bankName: string
    readonly currency: string
    readonly accountLast4: string
  }>
  readonly paymentLinks: ReadonlyArray<{
    readonly id: string
    readonly label: string
    readonly url: string
  }>
  readonly enabledLinkDomains: readonly string[]
}

export interface PaymentWorkbenchSnapshot {
  readonly quotes?: readonly PaymentQuoteSummaryItem[]
  readonly paymentRequests: readonly PaymentRequestViewItem[]
  /** Over every request matching the search; `paymentRequests` is one page of them */
  readonly paymentRequestTotal?: number
  readonly paymentStatusCounts?: Readonly<Record<string, number>>
  readonly channels: PaymentChannelsSnapshot
}

export const EMPTY_PAYMENT_CHANNELS: PaymentChannelsSnapshot = {
  pspConnections: [],
  payoutAccounts: [],
  paymentLinks: [],
  enabledLinkDomains: [],
}

const ZERO_DECIMAL_CURRENCIES = new Set(['BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF'])

const THREE_DECIMAL_CURRENCIES = new Set(['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND'])

export function getCurrencyMinorExponent(currency: string): number {
  const upper = currency.trim().toUpperCase()
  if (ZERO_DECIMAL_CURRENCIES.has(upper)) return 0
  if (THREE_DECIMAL_CURRENCIES.has(upper)) return 3
  return 2
}

function groupDigitsWithCommas(intDigits: string): string {
  return intDigits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

/**
 * 纯 BigInt 十进制精确格式化：兼容任意 64 位数据库 bigint（例如 9007199254740993），
 * 严禁转为 Number 造成双精度浮点舍入失真，严禁跨币种虚构汇率换算。
 */
export function formatExactMinorAmount(currency: string, minorText: string): string {
  const code = currency.trim().toUpperCase() || 'USD'
  const raw = minorText.trim()
  if (!/^-?\d+$/.test(raw)) {
    return `${code} ${raw}`
  }

  const negative = raw.startsWith('-')
  const unsigned = BigInt(negative ? raw.slice(1) : raw)
  const exponent = getCurrencyMinorExponent(code)

  if (exponent === 0) {
    return `${code} ${negative ? '-' : ''}${groupDigitsWithCommas(unsigned.toString())}`
  }

  const base = 10n ** BigInt(exponent)
  const major = unsigned / base
  const fraction = (unsigned % base).toString().padStart(exponent, '0')
  return `${code} ${negative ? '-' : ''}${groupDigitsWithCommas(major.toString())}.${fraction}`
}

/**
 * 诚实推导结算与核销环境：唯有 method === 'PSP' 且 livemode === true 才视作 PSP_LIVE；
 * 测试连接一律标为 PSP_SANDBOX，银行电汇与收款链接一律标为 OFFLINE_MANUAL。
 */
export function resolveSettlementEnvironment(method: string, livemode: boolean | null): SettlementEnvironmentKey {
  if (method === 'PSP') {
    return livemode === true ? 'PSP_LIVE' : 'PSP_SANDBOX'
  }
  return 'OFFLINE_MANUAL'
}

export function normalizePaymentStatus(status: string): PaymentStatusKey {
  const upper = status.trim().toUpperCase()
  for (const key of PAYMENT_STATUS_KEYS) {
    if (key === upper) return key
  }
  return 'PENDING'
}

export function formatUtcTimestamp(iso: string | null | undefined): string {
  if (!iso) return '—'
  return localTime(iso, 'UTC')
}

/** The state a list shows: a waiting transfer proof puts a pending request in review; money all sent back reads as refunded */
export function shownPaymentStatus(row: { readonly status: string; readonly slipWaiting?: boolean; readonly returnedInFull?: boolean }): PaymentStatusKey {
  if (row.returnedInFull) return 'REFUNDED'
  const status = normalizePaymentStatus(row.status)
  return status === 'PENDING' && row.slipWaiting ? 'PROCESSING' : status
}

export function countByPaymentStatus(rows: readonly PaymentRequestViewItem[]): Record<PaymentFilterKey, number> {
  const counts: Record<PaymentFilterKey, number> = {
    ALL: rows.length,
    PENDING: 0,
    PROCESSING: 0,
    SUCCEEDED: 0,
    EXPIRED: 0,
    FAILED: 0,
    DISPUTED: 0,
    REFUNDED: 0,
  }
  for (const row of rows) {
    const key = shownPaymentStatus(row)
    counts[key] += 1
  }
  return counts
}

export function filterPaymentRequests(rows: readonly PaymentRequestViewItem[], statusFilter: PaymentFilterKey, searchQuery: string): PaymentRequestViewItem[] {
  const normalizedQuery = searchQuery.trim().toLowerCase()
  return rows.filter((row) => {
    if (statusFilter !== 'ALL' && shownPaymentStatus(row) !== statusFilter) {
      return false
    }
    if (!normalizedQuery) return true
    const haystack = [row.quoteNumber ?? '', row.label, row.provider ?? '', row.currency, row.method, row.id].join(' ').toLowerCase()
    return haystack.includes(normalizedQuery)
  })
}

export function isUuidText(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.trim())
}

export function generatePaymentIdempotencyKey(): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 14)}`
  return `adm-pr-${Date.now()}-${rand}`.slice(0, 64)
}
