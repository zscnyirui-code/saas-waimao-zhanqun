// 手机端报价审批、发送前价格/权限/过期守卫与快照解析纯函数模型（无 'use client'，零硬编码色值）。

const ZERO_DECIMAL_CURRENCIES = new Set(['JPY', 'KRW', 'VND'])
const PENDING_QUOTE_STATUSES = new Set(['DRAFT', 'PENDING', 'PENDING_APPROVAL', 'NEEDS_REVIEW'])
const STALE_PRICE_STATUSES = new Set(['PENDING', 'EXPIRED', 'STALE', 'OUTDATED'])

export const REVISION_REASON_KEYS = ['price_margin', 'payment_terms', 'spec_clarification'] as const
export type RevisionReasonKey = (typeof REVISION_REASON_KEYS)[number]

export interface MobileQuoteSummaryItem {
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
  readonly updatedAtIso?: string | null
  readonly lineCount: number
  readonly hasIssuedVersion: boolean
  readonly locale: string | null
  readonly recipientEmail: string | null
  readonly buyerName: string | null
  readonly buyerCompany: string | null
  readonly notes: string | null
  readonly hasStaleVariantPrice: boolean
  /** the buyer would read a Chinese company name only */
  readonly sellerNameMissing?: boolean
  readonly sellerNameSeen?: string
  /** the last approval request was rejected: nobody is waiting for an answer */
  readonly sentBack?: boolean
  readonly sentBackReason?: string | null
}

export interface MobileQuoteLineItem {
  readonly id: string
  readonly position: number
  readonly kind: string
  readonly productId: string | null
  readonly description: string
  readonly quantity: string
  readonly unit: string | null
  readonly unitPriceMinor: string | null
  readonly amountMinor: string | null
  readonly priceStatus: string | null
  readonly variantStale: boolean
}

export interface MobilePayoutAccountItem {
  readonly id: string
  readonly label: string | null
  readonly bankName: string
  readonly currency: string
  readonly accountLast4: string
}

export interface MobileQuotesSnapshot {
  readonly pendingQuotes: readonly MobileQuoteSummaryItem[]
  readonly payoutAccounts: readonly MobilePayoutAccountItem[]
}

export type PriceExpiryRiskKind = 'expired' | 'variant' | 'combined' | null

export interface MobileQuoteGuardEvaluation {
  readonly isDraft: boolean
  readonly linesLoaded: boolean
  readonly hasMissingUnitPrice: boolean
  readonly isValidityExpired: boolean
  readonly hasStaleVariantOrPrice: boolean
  readonly priceExpiryRisk: PriceExpiryRiskKind
  readonly permissionDenied: boolean
  readonly canSend: boolean
  readonly canSaveRevision: boolean
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

function nonEmptyStringOrNull(val: unknown): string | null {
  if (typeof val !== 'string') return null
  const trimmed = val.trim()
  return trimmed.length > 0 ? trimmed : null
}

export function isPendingQuoteStatus(status: string): boolean {
  return PENDING_QUOTE_STATUSES.has(status.trim().toUpperCase())
}

export function parseQuoteSummaryItem(raw: unknown): MobileQuoteSummaryItem | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.status !== 'string') {
    return null
  }
  return {
    id: raw.id,
    kind: typeof raw.kind === 'string' && raw.kind.trim() ? raw.kind.trim().toUpperCase() : 'QUOTE',
    status: raw.status.trim().toUpperCase(),
    number: nonEmptyStringOrNull(raw.number),
    currency: typeof raw.currency === 'string' && raw.currency.trim() ? raw.currency.trim().toUpperCase() : 'USD',
    totalMinor: typeof raw.totalMinor === 'string' ? raw.totalMinor.trim() : '0',
    incoterm: nonEmptyStringOrNull(raw.incoterm),
    incotermPlace: nonEmptyStringOrNull(raw.incotermPlace),
    paymentTerms: nonEmptyStringOrNull(raw.paymentTerms),
    leadTime: nonEmptyStringOrNull(raw.leadTime),
    validUntilIso: nonEmptyStringOrNull(raw.validUntilIso),
    updatedAtIso: nonEmptyStringOrNull(raw.updatedAtIso),
    lineCount: typeof raw.lineCount === 'number' && Number.isFinite(raw.lineCount) ? Math.max(0, Math.floor(raw.lineCount)) : 0,
    hasIssuedVersion: Boolean(raw.hasIssuedVersion),
    locale: nonEmptyStringOrNull(raw.locale),
    recipientEmail: nonEmptyStringOrNull(raw.recipientEmail),
    buyerName: nonEmptyStringOrNull(raw.buyerName),
    buyerCompany: nonEmptyStringOrNull(raw.buyerCompany),
    notes: nonEmptyStringOrNull(raw.notes),
    hasStaleVariantPrice: Boolean(raw.hasStaleVariantPrice),
    ...(raw.sellerNameMissing === true ? { sellerNameMissing: true } : {}),
    ...(typeof raw.sellerNameSeen === 'string' ? { sellerNameSeen: raw.sellerNameSeen } : {}),
    sentBack: raw.sentBack === true,
    sentBackReason: nonEmptyStringOrNull(raw.sentBackReason),
  }
}

export function parseMobileQuotesSnapshot(payload: unknown): MobileQuotesSnapshot | null {
  if (!isRecord(payload) || !Array.isArray(payload.quotes)) {
    return null
  }
  const pendingQuotes: MobileQuoteSummaryItem[] = []
  for (const row of payload.quotes) {
    const item = parseQuoteSummaryItem(row)
    if (item && isPendingQuoteStatus(item.status)) {
      pendingQuotes.push(item)
    }
  }

  const payoutAccounts: MobilePayoutAccountItem[] = []
  if (isRecord(payload.channels) && Array.isArray(payload.channels.payoutAccounts)) {
    for (const acc of payload.channels.payoutAccounts) {
      if (!isRecord(acc) || typeof acc.id !== 'string') continue
      payoutAccounts.push({
        id: acc.id,
        label: nonEmptyStringOrNull(acc.label),
        bankName: typeof acc.bankName === 'string' && acc.bankName.trim() ? acc.bankName.trim() : 'Bank',
        currency: typeof acc.currency === 'string' && acc.currency.trim() ? acc.currency.trim().toUpperCase() : 'USD',
        accountLast4: typeof acc.accountLast4 === 'string' ? acc.accountLast4.trim() : '',
      })
    }
  }

  return { pendingQuotes, payoutAccounts }
}

export function parseMobileQuoteDetailPayload(payload: unknown): {
  readonly quote: MobileQuoteSummaryItem | null
  readonly lines: readonly MobileQuoteLineItem[]
  /** Set while an approval request waits for this member: they decide it instead of sending or editing */
  readonly approvalId: string | null
  /** A request is waiting, whoever may decide it */
  readonly waiting: boolean
} | null {
  if (!isRecord(payload) || !Array.isArray(payload.lines)) {
    return null
  }
  const quote = isRecord(payload.quote) ? parseQuoteSummaryItem(payload.quote) : null
  const lines: MobileQuoteLineItem[] = payload.lines.filter(isRecord).map((line, idx) => ({
    id: typeof line.id === 'string' && line.id.trim() ? line.id : `line-${idx}`,
    position: typeof line.position === 'number' && Number.isFinite(line.position) ? Math.floor(line.position) : idx,
    kind: typeof line.kind === 'string' && line.kind.trim() ? line.kind.trim().toUpperCase() : 'ITEM',
    productId: nonEmptyStringOrNull(line.productId),
    description: typeof line.description === 'string' && line.description.trim() ? line.description.trim() : '—',
    quantity: typeof line.quantity === 'string' && line.quantity.trim() ? line.quantity.trim() : '0',
    unit: nonEmptyStringOrNull(line.unit),
    unitPriceMinor: nonEmptyStringOrNull(line.unitPriceMinor),
    amountMinor: nonEmptyStringOrNull(line.amountMinor),
    priceStatus: nonEmptyStringOrNull(line.priceStatus),
    variantStale: Boolean(line.variantStale) || Boolean(line.priceExpired),
  }))

  const approval = isRecord(payload.approval) ? payload.approval : null
  const approvalId = approval?.state === 'PENDING' && approval.canDecide === true ? nonEmptyStringOrNull(approval.approvalId) : null

  return { quote, lines, approvalId, waiting: approval?.state === 'PENDING' }
}

export function formatMinorCurrency(currency: string, minorText: string | null): string {
  const code = currency.trim().toUpperCase() || 'USD'
  if (minorText === null || minorText.trim() === '') {
    return `${code} —`
  }
  const num = Number(minorText.trim())
  if (!Number.isFinite(num)) {
    return `${code} —`
  }
  const isZeroDecimal = ZERO_DECIMAL_CURRENCIES.has(code)
  const major = isZeroDecimal ? num : num / 100
  const formatted = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: isZeroDecimal ? 0 : 2,
    maximumFractionDigits: isZeroDecimal ? 0 : 2,
  }).format(major)
  return `${code} ${formatted}`
}

export function formatIsoDateShort(iso: string | null): string | null {
  if (!iso) return null
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return null
  return new Date(ms).toISOString().slice(0, 10)
}

export function formatTradeTerms(incoterm: string | null, incotermPlace: string | null, fallback: string): string {
  if (!incoterm) return fallback
  return incotermPlace ? `${incoterm} ${incotermPlace}` : incoterm
}

export function formatRecipientDisplay(quote: MobileQuoteSummaryItem, fallback: string): string {
  const parts: string[] = []
  if (quote.buyerCompany) parts.push(quote.buyerCompany)
  if (quote.buyerName && quote.buyerName !== quote.buyerCompany) parts.push(quote.buyerName)
  if (quote.recipientEmail) parts.push(quote.recipientEmail)
  return parts.length > 0 ? parts.join(' · ') : fallback
}

export function evaluateMobileQuoteGuards(params: {
  readonly quote: MobileQuoteSummaryItem | null
  readonly lines: readonly MobileQuoteLineItem[] | null
  readonly permissionDenied: boolean
  readonly nowMs?: number
}): MobileQuoteGuardEvaluation {
  const { quote, lines, permissionDenied, nowMs = Date.now() } = params
  if (!quote) {
    return {
      isDraft: false,
      linesLoaded: false,
      hasMissingUnitPrice: false,
      isValidityExpired: false,
      hasStaleVariantOrPrice: false,
      priceExpiryRisk: null,
      permissionDenied,
      canSend: false,
      canSaveRevision: false,
    }
  }

  const isDraft = isPendingQuoteStatus(quote.status)
  const linesLoaded = lines !== null
  const hasMissingUnitPrice = linesLoaded && (lines.length === 0 || lines.some((line) => line.unitPriceMinor === null || line.unitPriceMinor.trim() === ''))

  const validUntilMs = quote.validUntilIso ? Date.parse(quote.validUntilIso) : Number.NaN
  const isValidityExpired = (Number.isFinite(validUntilMs) && validUntilMs < nowMs) || quote.status === 'EXPIRED'

  const hasStaleLine = Boolean(
    lines?.some((line) => line.variantStale || (line.priceStatus !== null && STALE_PRICE_STATUSES.has(line.priceStatus.trim().toUpperCase()))),
  )
  const hasStaleVariantOrPrice = quote.hasStaleVariantPrice || hasStaleLine

  let priceExpiryRisk: PriceExpiryRiskKind = null
  if (isValidityExpired && hasStaleVariantOrPrice) {
    priceExpiryRisk = 'combined'
  } else if (isValidityExpired) {
    priceExpiryRisk = 'expired'
  } else if (hasStaleVariantOrPrice) {
    priceExpiryRisk = 'variant'
  }

  const canSend = isDraft && linesLoaded && !hasMissingUnitPrice && !permissionDenied
  const canSaveRevision = isDraft && !permissionDenied

  return {
    isDraft,
    linesLoaded,
    hasMissingUnitPrice,
    isValidityExpired,
    hasStaleVariantOrPrice,
    priceExpiryRisk,
    permissionDenied,
    canSend,
    canSaveRevision,
  }
}
