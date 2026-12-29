// 报价单详情编辑器纯同构领域模型（RSC 服务端与客户端通用，零客户端指令、零浮点金额运算）：
// - 无损 BigInt 最小货币单位单价、定点数数量缩放、整数基点（bps）税率、运费与折让汇总；
// - 多币种（2 位小数 / 0 位小数 / 3 位小数）双语格式化，支持 >2^53 超大整数；
// - 角色权限拦截（VIEWER / 403）、销售限额与折扣阈值审批门禁、旧版已替代锁定推导；
// - 全局 36 位原始 UUID 确定性短码脱敏与买家联系邮箱脱敏。

import type { EnabledAdminLocale } from '@platform/i18n'
import type zhMessages from './messages.zh-CN.json'

export type QuoteEditorMessages = typeof zhMessages

export const MAX_QUOTE_MINOR_UNITS = 9_999_999_999_999_999_999n

export const QUOTE_INCOTERMS = ['FOB', 'CIF', 'EXW', 'DDP', 'FCA', 'CFR', 'CPT', 'CIP', 'DAP', 'DPU', 'FAS'] as const
export type QuoteIncoterm = (typeof QUOTE_INCOTERMS)[number]

export const SUPPORTED_QUOTE_CURRENCIES = ['USD', 'EUR', 'CNY', 'GBP', 'JPY', 'KWD'] as const
export type SupportedQuoteCurrency = (typeof SUPPORTED_QUOTE_CURRENCIES)[number]

export const QUOTE_LIFECYCLE_STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'SENT', 'VIEWED', 'ACCEPTED', 'CONFIRMED', 'SUPERSEDED', 'WITHDRAWN', 'EXPIRED'] as const
export type QuoteLifecycleStatus = (typeof QUOTE_LIFECYCLE_STATUSES)[number]

export const READONLY_QUOTE_STATUSES = ['PENDING_APPROVAL', 'SENT', 'VIEWED', 'ACCEPTED', 'CONFIRMED', 'SUPERSEDED', 'WITHDRAWN', 'EXPIRED'] as const

export const QUOTE_ACTOR_ROLES = ['OWNER', 'ADMIN', 'SALES', 'EDITOR', 'FINANCE', 'VIEWER'] as const
export type QuoteActorRole = (typeof QUOTE_ACTOR_ROLES)[number]

export type QuoteEntityPrefix = 'QTE' | 'LIN' | 'REV' | 'APR' | 'INQ' | 'SCP' | 'REF'

export type MinorIntegerParseResult =
  | { readonly ok: true; readonly minor: bigint }
  | { readonly ok: false; readonly code: 'EMPTY' | 'INVALID_INTEGER' | 'NEGATIVE' | 'OUT_OF_RANGE' }

export type QuantityScaledParseResult =
  | { readonly ok: true; readonly scaled: bigint; readonly scale: bigint; readonly normalized: string }
  | { readonly ok: false; readonly code: 'EMPTY' | 'INVALID_FORMAT' | 'NON_POSITIVE' }

export type TaxBpsParseResult = { readonly ok: true; readonly bps: number } | { readonly ok: false; readonly code: 'INVALID_TAX_RATE' | 'OUT_OF_RANGE' }

export interface QuoteLineItemInput {
  readonly id: string
  readonly sku?: string | null
  readonly description: string
  readonly quantity: string
  readonly unit?: string | null
  readonly unitPriceMinor: bigint | number | string | null
  readonly taxBps?: number | string | null
  readonly kind?: string | null
  readonly productId?: string | null
}

export interface NormalizedQuoteLineItem {
  readonly id: string
  readonly kind?: 'ITEM' | 'SHIPPING'
  readonly productId?: string | null
  readonly shortRef: string
  readonly sku: string
  readonly description: string
  readonly quantity: string
  readonly unit: string
  readonly unitPriceMinorText: string
  readonly taxPercentText: string
}

export interface QuoteRevisionRecordInput {
  readonly id: string
  readonly quoteId: string
  readonly version: number
  readonly number?: string | null
  readonly status: QuoteLifecycleStatus | string
  readonly currency: string
  readonly totalMinor: bigint | number | string
  readonly updatedAtIso: string
  readonly updatedBy?: string | null
}

export interface NormalizedQuoteRevisionRecord {
  readonly rawId: string
  readonly shortRef: string
  readonly quoteId: string
  readonly quoteShortRef: string
  readonly version: number
  readonly numberDisplay: string
  readonly status: QuoteLifecycleStatus
  readonly currency: string
  readonly totalMinor: bigint
  readonly updatedAtIso: string
  readonly updatedAtDisplay: string
  readonly updatedByDisplay: string
}

export interface QuoteDetailRecordInput {
  readonly sellerNameMissing?: boolean
  readonly sellerNameSeen?: string
  readonly id: string
  readonly number?: string | null
  readonly version?: number
  readonly revision?: number
  readonly status: QuoteLifecycleStatus | string
  readonly currency: string
  readonly incoterm?: QuoteIncoterm | string | null
  readonly incotermPlace?: string | null
  readonly freightMinor?: bigint | number | string | null
  readonly discountMinor?: bigint | number | string | null
  readonly paymentTerms?: string | null
  readonly leadTime?: string | null
  readonly validUntilIso?: string | null
  readonly notes?: string | null
  readonly locale?: string | null
  readonly buyerCompany?: string | null
  readonly buyerEmail?: string | null
  readonly supersededByQuoteId?: string | null
  readonly supersededByVersion?: number | null
  readonly shareUrl?: string | null
  readonly updatedAtIso?: string | null
  readonly freightLabel?: string | null
  readonly lines?: readonly QuoteLineItemInput[]
}

export interface QuoteBuyerMessage {
  readonly id: string
  readonly version: number
  readonly body: string
  readonly createdAtIso: string
  /** the system's record of the acceptance, not something the buyer typed as a message */
  readonly acceptance?: boolean
}

export interface QuoteEditorSnapshotInput {
  /** E1-07: this member may open (or reopen) the draft of the next version */
  readonly canRevise?: boolean
  readonly draftRevision?: { readonly id: string; readonly version: number } | null
  /** On a new version's draft: the stored status of the version it replaces */
  readonly previousStatus?: string | null
  readonly previousWithdrawn?: boolean
  readonly paymentOpen?: boolean
  /** Why the buyer could not pay this draft, if so */
  readonly bankGap?: 'none' | 'several' | null
  readonly bankReadyAtIso?: string | null
  /** The buyer has a working link to this version */
  readonly linkLive?: boolean
  /** The inquiry the quote answers, if the member may see it */
  readonly inquiryId?: string | null
  readonly buyerMessages?: readonly QuoteBuyerMessage[]
  readonly actorRole?: QuoteActorRole | string | null
  readonly canDirectSend?: boolean
  readonly salesLimitMinor?: bigint | number | string | null
  readonly maxSelfApproveDiscountBps?: number | null
  readonly approverDisplay?: string | null
  readonly emailConfigured?: boolean
  readonly pdfServiceConnected?: boolean
  /** 快照来自数据库里的报价：隐藏库里没有的字段（SKU、税率、折扣），币种不可改 */
  readonly storedQuote?: boolean
  /** 成员没有发送权限时的提交审批状态（只有真库快照带这一项） */
  readonly approval?: QuoteApprovalState | null
  readonly quote?: QuoteDetailRecordInput | null
  readonly lines?: readonly QuoteLineItemInput[]
  readonly revisions?: readonly QuoteRevisionRecordInput[]
}

export interface QuoteApprovalState {
  readonly canSubmit: boolean
  readonly state: 'PENDING' | 'REJECTED' | null
  readonly reason: string | null
  /** Set for a member who may approve or send back the waiting request */
  readonly canDecide?: boolean
  readonly approvalId?: string | null
  readonly requestedBy?: string | null
}

export interface NormalizedQuoteSnapshot {
  readonly canRevise: boolean
  readonly draftRevision: { readonly id: string; readonly version: number } | null
  readonly previousStatus: string | null
  /** The previous version's buyer link was withdrawn, so this version gets a new one */
  readonly previousWithdrawn: boolean
  readonly paymentOpen: boolean
  readonly bankGap: 'none' | 'several' | null
  readonly bankReadyAtIso: string | null
  readonly linkLive: boolean
  readonly sellerNameMissing?: boolean
  readonly sellerNameSeen?: string
  readonly inquiryId?: string
  /** Language of the buyer-facing document */
  readonly locale: string
  readonly buyerMessages: readonly QuoteBuyerMessage[]
  readonly approval: QuoteApprovalState | null
  readonly actorRole: QuoteActorRole
  readonly canDirectSend: boolean
  readonly salesLimitMinor: bigint | null
  readonly maxSelfApproveDiscountBps: number | null
  readonly approverDisplay: string
  readonly emailConfigured: boolean
  readonly pdfServiceConnected: boolean
  readonly quoteId: string
  readonly quoteShortRef: string
  readonly quoteNumberDisplay: string
  readonly version: number
  readonly status: QuoteLifecycleStatus
  readonly currency: string
  readonly storedQuote: boolean
  readonly updatedAtIso: string | null
  readonly freightLabel: string | null
  readonly incoterm: QuoteIncoterm | ''
  readonly incotermPlace: string
  readonly freightMinorText: string
  readonly discountMinorText: string
  readonly paymentTerms: string
  readonly leadTime: string
  readonly validUntilDate: string
  readonly notes: string
  readonly buyerCompanyDisplay: string
  readonly buyerEmailMasked: string
  readonly hasBuyerEmail: boolean
  readonly supersededByQuoteId: string | null
  readonly supersededByShortRef: string | null
  readonly supersededByVersion: number | null
  readonly shareUrlDisplay: string | null
  readonly lines: readonly NormalizedQuoteLineItem[]
  readonly revisions: readonly NormalizedQuoteRevisionRecord[]
}

export interface QuoteLineCalcInput {
  readonly id: string
  readonly sku?: string
  readonly description?: string
  readonly quantity: string
  readonly unit?: string
  readonly unitPriceMinor: bigint | string
  readonly taxBps?: number | string
}

export interface QuoteLineCalcResult {
  readonly id: string
  readonly valid: boolean
  readonly subtotalMinor: bigint
  readonly taxMinor: bigint
  readonly totalMinor: bigint
}

export interface QuoteTotalsCalculation {
  readonly lines: readonly QuoteLineCalcResult[]
  readonly itemsSubtotalMinor: bigint
  readonly taxTotalMinor: bigint
  readonly freightMinor: bigint
  readonly discountMinor: bigint
  readonly grandTotalMinor: bigint
  readonly hasInvalidLines: boolean
}

export interface QuotePermissionEvaluation {
  readonly canEdit: boolean
  readonly canSaveDraft: boolean
  readonly canSendDirectly: boolean
  readonly requiresApproval: boolean
  readonly lockReason: 'NONE' | 'ROLE_VIEWER' | 'FORBIDDEN_403' | 'STATUS_SUPERSEDED' | 'STATUS_LOCKED'
  readonly approvalReason: 'NONE' | 'AMOUNT_LIMIT_EXCEEDED' | 'DISCOUNT_THRESHOLD_EXCEEDED' | 'ROLE_REQUIRES_APPROVAL'
}

const ZERO_DECIMAL_CURRENCIES = new Set(['BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF'])

const THREE_DECIMAL_CURRENCIES = new Set(['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND'])

const ZH_CURRENCY_SYMBOLS: Readonly<Record<string, string>> = {
  CNY: '¥',
  USD: 'US$',
  EUR: '€',
  GBP: '£',
  JPY: 'JP¥',
  HKD: 'HK$',
}

const RAW_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const SIGNED_INT_RE = /^-?\d+$/
const UNSIGNED_INT_RE = /^\d+$/
const QUANTITY_RE = /^(\d+)(?:\.(\d{1,3}))?$/
const TAX_PERCENT_RE = /^(\d{1,3})(?:\.(\d{1,2}))?$/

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

/** What a screen calls a draft: it has no number until it is issued. The short code only tells two drafts apart. */
export function draftQuoteName(locale: string, rawId?: string): string {
  const name = locale === 'en' ? 'Draft, not yet numbered' : '草稿，尚未编号'
  return rawId === undefined ? name : `${name} · ${toShortQuoteRef(rawId).slice(4)}`
}

export function toShortQuoteRef(rawId: string, prefix: QuoteEntityPrefix = 'QTE'): string {
  const trimmed = rawId.trim()
  if (!trimmed) return `${prefix}-000000`
  if (!containsRawUuid(trimmed) && /^[A-Z0-9][A-Z0-9_-]{2,20}$/i.test(trimmed)) {
    return trimmed.toUpperCase()
  }
  return `${prefix}-${fnv1aShortCode(trimmed.toLowerCase())}`
}

// the freight labels the editor has written itself; any other label is the merchant's own
const FREIGHT_LABELS: Record<string, string> = { en: 'Freight Charges', 'zh-CN': '运费金额', 'zh-TW': '運費金額' }

/** What the freight line is called in the document, which the buyer reads. */
export function freightLineLabel(stored: string | null | undefined, documentLanguage: string): string {
  if (stored && !Object.values(FREIGHT_LABELS).includes(stored)) return stored
  return FREIGHT_LABELS[documentLanguage] ?? 'Freight Charges'
}

export function buildScopeHashKey(tenantId: string, userId: string, quoteId: string, locale: string): string {
  return `SCP-${fnv1aShortCode(`${tenantId}|${userId}|${quoteId}|${locale}`)}`
}

export function maskBuyerEmail(email: string | null | undefined): string {
  const cleaned = redactRawUuids((email ?? '').trim(), 'REF')
  const atIndex = cleaned.indexOf('@')
  if (atIndex <= 0 || atIndex === cleaned.length - 1) {
    return ''
  }
  const local = cleaned.slice(0, atIndex)
  const domain = cleaned.slice(atIndex + 1)
  const head = local.slice(0, Math.min(2, local.length))
  return `${head}***@${domain}`
}

export function normalizeCurrencyCode(raw?: string | null): string {
  const cleaned = (raw ?? '').trim().toUpperCase()
  return /^[A-Z]{3}$/.test(cleaned) ? cleaned : 'USD'
}

export function getCurrencyExponent(currency: string): 0 | 2 | 3 {
  const code = normalizeCurrencyCode(currency)
  if (ZERO_DECIMAL_CURRENCIES.has(code)) return 0
  if (THREE_DECIMAL_CURRENCIES.has(code)) return 3
  return 2
}

export function toMinorBigInt(raw: bigint | number | string | null | undefined): bigint {
  if (typeof raw === 'bigint') {
    return raw < 0n ? 0n : raw > MAX_QUOTE_MINOR_UNITS ? MAX_QUOTE_MINOR_UNITS : raw
  }
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw < 0) return 0n
    const val = BigInt(raw)
    return val > MAX_QUOTE_MINOR_UNITS ? MAX_QUOTE_MINOR_UNITS : val
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!SIGNED_INT_RE.test(trimmed)) return 0n
    const val = BigInt(trimmed)
    if (val < 0n) return 0n
    return val > MAX_QUOTE_MINOR_UNITS ? MAX_QUOTE_MINOR_UNITS : val
  }
  return 0n
}

export function parseMinorIntegerInput(raw: string): MinorIntegerParseResult {
  const trimmed = raw.trim()
  if (!trimmed) return { ok: false, code: 'EMPTY' }
  if (trimmed.startsWith('-')) {
    return SIGNED_INT_RE.test(trimmed) ? { ok: false, code: 'NEGATIVE' } : { ok: false, code: 'INVALID_INTEGER' }
  }
  if (!UNSIGNED_INT_RE.test(trimmed)) {
    return { ok: false, code: 'INVALID_INTEGER' }
  }
  const minor = BigInt(trimmed)
  if (minor > MAX_QUOTE_MINOR_UNITS) {
    return { ok: false, code: 'OUT_OF_RANGE' }
  }
  return { ok: true, minor }
}

export function parseQuantityScaled(raw: string): QuantityScaledParseResult {
  const trimmed = raw.trim()
  if (!trimmed) return { ok: false, code: 'EMPTY' }
  const matched = QUANTITY_RE.exec(trimmed)
  if (!matched) return { ok: false, code: 'INVALID_FORMAT' }
  const whole = matched[1] ?? '0'
  const frac = matched[2] ?? ''
  const scale = 10n ** BigInt(frac.length)
  const scaled = BigInt(`${whole}${frac}`)
  if (scaled <= 0n) {
    return { ok: false, code: 'NON_POSITIVE' }
  }
  return {
    ok: true,
    scaled,
    scale,
    normalized: frac ? `${BigInt(whole).toString()}.${frac}` : BigInt(whole).toString(),
  }
}

export function parseTaxBpsInput(raw: string | number): TaxBpsParseResult {
  if (typeof raw === 'number') {
    if (!Number.isInteger(raw) || raw < 0 || raw > 10_000) {
      return { ok: false, code: 'OUT_OF_RANGE' }
    }
    return { ok: true, bps: raw }
  }
  const trimmed = raw.trim()
  if (!trimmed) return { ok: true, bps: 0 }
  const matched = TAX_PERCENT_RE.exec(trimmed)
  if (!matched) return { ok: false, code: 'INVALID_TAX_RATE' }
  const whole = Number(matched[1] ?? '0')
  const fracRaw = (matched[2] ?? '').padEnd(2, '0')
  const frac = Number(fracRaw)
  const bps = whole * 100 + frac
  if (bps < 0 || bps > 10_000) {
    return { ok: false, code: 'OUT_OF_RANGE' }
  }
  return { ok: true, bps }
}

export function formatTaxBpsToPercentText(bpsInput: number | string | null | undefined): string {
  if (bpsInput === null || bpsInput === undefined || bpsInput === '') return '0'
  if (typeof bpsInput === 'number' && Number.isInteger(bpsInput) && bpsInput >= 0) {
    const whole = Math.trunc(bpsInput / 100)
    const rem = bpsInput % 100
    if (rem === 0) return String(whole)
    if (rem % 10 === 0) return `${whole}.${Math.trunc(rem / 10)}`
    return `${whole}.${String(rem).padStart(2, '0')}`
  }
  const str = String(bpsInput).trim()
  if (UNSIGNED_INT_RE.test(str)) {
    const val = Number(str)
    if (Number.isSafeInteger(val) && val >= 0) {
      const whole = Math.trunc(val / 100)
      const rem = val % 100
      if (rem === 0) return String(whole)
      if (rem % 10 === 0) return `${whole}.${Math.trunc(rem / 10)}`
      return `${whole}.${String(rem).padStart(2, '0')}`
    }
  }
  return '0'
}

export function formatMinorMoney(minor: bigint, currency: string, locale: EnabledAdminLocale): string {
  const code = normalizeCurrencyCode(currency)
  const exponent = getCurrencyExponent(code)
  const isNegative = minor < 0n
  const abs = isNegative ? -minor : minor
  const sign = isNegative ? '-' : ''

  let numericPart: string
  if (exponent === 0) {
    numericPart = groupDigitsWithCommas(abs.toString())
  } else {
    const divisor = 10n ** BigInt(exponent)
    const major = abs / divisor
    const fraction = (abs % divisor).toString().padStart(exponent, '0')
    numericPart = `${groupDigitsWithCommas(major.toString())}.${fraction}`
  }

  if (locale === 'zh-CN') {
    const symbol = ZH_CURRENCY_SYMBOLS[code]
    if (symbol) {
      return `${sign}${symbol}${numericPart}`
    }
  }
  return `${sign}${code} ${numericPart}`
}

export function calculateQuoteTotals(input: {
  readonly lines: readonly QuoteLineCalcInput[]
  readonly freightMinor?: bigint | string
  readonly discountMinor?: bigint | string
}): QuoteTotalsCalculation {
  let itemsSubtotalMinor = 0n
  let taxTotalMinor = 0n
  let hasInvalidLines = input.lines.length === 0

  const computedLines: QuoteLineCalcResult[] = input.lines.map((line) => {
    const descOk = line.description === undefined || line.description.trim().length > 0
    const qtyParsed = parseQuantityScaled(line.quantity)
    const unitPriceResult =
      typeof line.unitPriceMinor === 'bigint'
        ? line.unitPriceMinor >= 0n && line.unitPriceMinor <= MAX_QUOTE_MINOR_UNITS
          ? ({ ok: true, minor: line.unitPriceMinor } as const)
          : ({ ok: false, code: 'OUT_OF_RANGE' } as const)
        : parseMinorIntegerInput(line.unitPriceMinor)

    const taxParsed =
      line.taxBps === undefined
        ? ({ ok: true, bps: 0 } as const)
        : typeof line.taxBps === 'number'
          ? parseTaxBpsInput(line.taxBps)
          : parseTaxBpsInput(line.taxBps)

    if (!descOk || !qtyParsed.ok || !unitPriceResult.ok || !taxParsed.ok) {
      hasInvalidLines = true
      return {
        id: line.id,
        valid: false,
        subtotalMinor: 0n,
        taxMinor: 0n,
        totalMinor: 0n,
      }
    }

    // 无损定点数乘法 + 半进位整数舍入：(qtyScaled * unitPriceMinor + scale / 2n) / scale
    const subtotalMinor = (qtyParsed.scaled * unitPriceResult.minor + qtyParsed.scale / 2n) / qtyParsed.scale
    // 无损整数基点税费：(subtotalMinor * bps + 5000n) / 10000n
    const taxMinor = (subtotalMinor * BigInt(taxParsed.bps) + 5000n) / 10_000n
    const totalMinor = subtotalMinor + taxMinor

    itemsSubtotalMinor += subtotalMinor
    taxTotalMinor += taxMinor

    return {
      id: line.id,
      valid: true,
      subtotalMinor,
      taxMinor,
      totalMinor,
    }
  })

  const freightMinor = typeof input.freightMinor === 'bigint' ? toMinorBigInt(input.freightMinor) : toMinorBigInt(input.freightMinor ?? '0')
  const rawDiscountMinor = typeof input.discountMinor === 'bigint' ? toMinorBigInt(input.discountMinor) : toMinorBigInt(input.discountMinor ?? '0')
  const grossBeforeDiscount = itemsSubtotalMinor + taxTotalMinor + freightMinor
  const discountMinor = clampBigIntCeiling(rawDiscountMinor, grossBeforeDiscount)
  const grandTotalMinor = grossBeforeDiscount - discountMinor

  return {
    lines: computedLines,
    itemsSubtotalMinor,
    taxTotalMinor,
    freightMinor,
    discountMinor,
    grandTotalMinor,
    hasInvalidLines,
  }
}

export function normalizeQuoteStatus(raw: string | null | undefined): QuoteLifecycleStatus {
  const upper = (raw ?? '').trim().toUpperCase()
  if (upper === 'REVISED') return 'SUPERSEDED'
  for (const item of QUOTE_LIFECYCLE_STATUSES) {
    if (item === upper) return item
  }
  return 'DRAFT'
}

export function normalizeActorRole(raw: string | null | undefined): QuoteActorRole {
  const upper = (raw ?? '').trim().toUpperCase()
  for (const role of QUOTE_ACTOR_ROLES) {
    if (role === upper) return role
  }
  return 'SALES'
}

export function normalizeIncoterm(raw: string | null | undefined): QuoteIncoterm {
  const upper = (raw ?? '').trim().toUpperCase()
  for (const term of QUOTE_INCOTERMS) {
    if (term === upper) return term
  }
  return 'FOB'
}

export function evaluateQuotePermissions(input: {
  readonly status: QuoteLifecycleStatus
  readonly actorRole: QuoteActorRole
  readonly forbidden403?: boolean
  readonly grandTotalMinor: bigint
  readonly salesLimitMinor?: bigint | null
  readonly discountMinor?: bigint
  readonly itemsSubtotalMinor?: bigint
  readonly maxSelfApproveDiscountBps?: number | null
  readonly canDirectSend?: boolean
}): QuotePermissionEvaluation {
  if (input.forbidden403) {
    return {
      canEdit: false,
      canSaveDraft: false,
      canSendDirectly: false,
      requiresApproval: false,
      lockReason: 'FORBIDDEN_403',
      approvalReason: 'NONE',
    }
  }

  if (input.actorRole === 'VIEWER') {
    return {
      canEdit: false,
      canSaveDraft: false,
      canSendDirectly: false,
      requiresApproval: false,
      lockReason: 'ROLE_VIEWER',
      approvalReason: 'NONE',
    }
  }

  if (input.status === 'SUPERSEDED') {
    return {
      canEdit: false,
      canSaveDraft: false,
      canSendDirectly: false,
      requiresApproval: false,
      lockReason: 'STATUS_SUPERSEDED',
      approvalReason: 'NONE',
    }
  }

  if (input.status !== 'DRAFT') {
    return {
      canEdit: false,
      canSaveDraft: false,
      canSendDirectly: false,
      requiresApproval: false,
      lockReason: 'STATUS_LOCKED',
      approvalReason: 'NONE',
    }
  }

  // DRAFT 且拥有写权限角色：检查是否超出自助签发限额或折让阈值
  const privilegedBypass = input.actorRole === 'OWNER' || input.actorRole === 'ADMIN'
  if (!privilegedBypass) {
    if (input.canDirectSend === false) {
      return {
        canEdit: true,
        canSaveDraft: true,
        canSendDirectly: false,
        requiresApproval: true,
        lockReason: 'NONE',
        approvalReason: 'ROLE_REQUIRES_APPROVAL',
      }
    }

    if (input.salesLimitMinor !== null && input.salesLimitMinor !== undefined && input.grandTotalMinor > input.salesLimitMinor) {
      return {
        canEdit: true,
        canSaveDraft: true,
        canSendDirectly: false,
        requiresApproval: true,
        lockReason: 'NONE',
        approvalReason: 'AMOUNT_LIMIT_EXCEEDED',
      }
    }

    const subtotal = input.itemsSubtotalMinor ?? 0n
    const discount = input.discountMinor ?? 0n
    if (
      input.maxSelfApproveDiscountBps !== null &&
      input.maxSelfApproveDiscountBps !== undefined &&
      subtotal > 0n &&
      discount * 10_000n > subtotal * BigInt(input.maxSelfApproveDiscountBps)
    ) {
      return {
        canEdit: true,
        canSaveDraft: true,
        canSendDirectly: false,
        requiresApproval: true,
        lockReason: 'NONE',
        approvalReason: 'DISCOUNT_THRESHOLD_EXCEEDED',
      }
    }
  }

  return {
    canEdit: true,
    canSaveDraft: true,
    canSendDirectly: true,
    requiresApproval: false,
    lockReason: 'NONE',
    approvalReason: 'NONE',
  }
}

function normalizeValidUntilDate(raw: string | null | undefined): string {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) return ''
  const datePart = trimmed.slice(0, 10)
  return /^\d{4}-\d{2}-\d{2}$/.test(datePart) ? datePart : ''
}

function formatShortTimestamp(iso: string): string {
  const trimmed = iso.trim()
  if (!trimmed) return '—'
  return trimmed.slice(0, 16).replace('T', ' ')
}

export function normalizeQuoteSnapshot(raw: QuoteEditorSnapshotInput, fallbackQuoteId: string): NormalizedQuoteSnapshot {
  const quoteObj = raw.quote
  const rawId = (quoteObj?.id ?? fallbackQuoteId).trim() || fallbackQuoteId
  const quoteShortRef = toShortQuoteRef(rawId, 'QTE')
  const rawNumber = redactRawUuids((quoteObj?.number ?? '').trim(), 'QTE')
  const quoteNumberDisplay = rawNumber || quoteShortRef
  const versionRaw = quoteObj?.version ?? quoteObj?.revision ?? 1
  const version = Number.isInteger(versionRaw) && versionRaw > 0 ? versionRaw : 1
  const status = normalizeQuoteStatus(quoteObj?.status)
  const currency = normalizeCurrencyCode(quoteObj?.currency)
  const storedQuote = raw.storedQuote === true
  const incoterm = storedQuote && !quoteObj?.incoterm ? '' : normalizeIncoterm(quoteObj?.incoterm)

  const rawLines = quoteObj?.lines ?? raw.lines ?? []
  const lines: NormalizedQuoteLineItem[] = rawLines.map((line, index) => {
    const lineId = (line.id ?? '').trim() || `line-${index + 1}`
    return {
      id: lineId,
      shortRef: toShortQuoteRef(lineId, 'LIN'),
      sku: redactRawUuids((line.sku ?? '').trim(), 'SKU'),
      description: redactRawUuids((line.description ?? '').trim(), 'ITM'),
      quantity: (line.quantity ?? '1').trim() || '1',
      unit: redactRawUuids((line.unit ?? 'pcs').trim() || 'pcs', 'UNT'),
      // 未定价的行保持空白：补成 0 会让它能按零价发出
      unitPriceMinorText: line.unitPriceMinor === null ? '' : toMinorBigInt(line.unitPriceMinor).toString(),
      kind: line.kind === 'SHIPPING' ? ('SHIPPING' as const) : ('ITEM' as const),
      productId: line.productId ?? null,
      taxPercentText: formatTaxBpsToPercentText(line.taxBps ?? 0),
    }
  })

  const revisions: NormalizedQuoteRevisionRecord[] = (raw.revisions ?? []).map((rev, idx) => {
    const revId = (rev.id ?? '').trim() || `rev-${idx + 1}`
    const revQuoteId = (rev.quoteId ?? '').trim() || rawId
    const revShortRef = toShortQuoteRef(revId, 'REV')
    const quoteRef = toShortQuoteRef(revQuoteId, 'QTE')
    const cleanNum = redactRawUuids((rev.number ?? '').trim(), 'QTE')
    return {
      rawId: revId,
      shortRef: revShortRef,
      quoteId: revQuoteId,
      quoteShortRef: quoteRef,
      version: Number.isInteger(rev.version) && rev.version > 0 ? rev.version : idx + 1,
      numberDisplay: cleanNum || `${quoteRef}-v${rev.version}`,
      status: normalizeQuoteStatus(rev.status),
      currency: normalizeCurrencyCode(rev.currency),
      totalMinor: toMinorBigInt(rev.totalMinor),
      updatedAtIso: rev.updatedAtIso,
      updatedAtDisplay: formatShortTimestamp(rev.updatedAtIso),
      updatedByDisplay: redactRawUuids((rev.updatedBy ?? '').trim(), 'USR'),
    }
  })

  // 若当前为 SUPERSEDED 且未显式传 supersededByQuoteId，尝试从 revisions 中取最高有效版本
  let supersededByQuoteId = (quoteObj?.supersededByQuoteId ?? '').trim() || null
  let supersededByVersion = quoteObj?.supersededByVersion ?? null
  if (status === 'SUPERSEDED' && !supersededByQuoteId && revisions.length > 0) {
    const latestActive = [...revisions].sort((a, b) => b.version - a.version).find((r) => r.status !== 'SUPERSEDED')
    if (latestActive) {
      supersededByQuoteId = latestActive.quoteId
      supersededByVersion = latestActive.version
    }
  }

  const maskedEmail = maskBuyerEmail(quoteObj?.buyerEmail)
  const salesLimitMinor = raw.salesLimitMinor === null || raw.salesLimitMinor === undefined ? null : toMinorBigInt(raw.salesLimitMinor)
  const shareUrlRaw = (quoteObj?.shareUrl ?? '').trim()

  return {
    approval: raw.approval ?? null,
    canRevise: raw.canRevise === true,
    draftRevision: raw.draftRevision ?? null,
    previousStatus: raw.previousStatus ?? null,
    previousWithdrawn: raw.previousWithdrawn === true,
    paymentOpen: raw.paymentOpen === true,
    bankGap: raw.bankGap ?? null,
    bankReadyAtIso: raw.bankReadyAtIso ?? null,
    linkLive: raw.linkLive === true,
    ...(quoteObj?.sellerNameMissing ? { sellerNameMissing: true } : {}),
    ...(typeof quoteObj?.sellerNameSeen === 'string' ? { sellerNameSeen: quoteObj.sellerNameSeen } : {}),
    ...(raw.inquiryId ? { inquiryId: raw.inquiryId } : {}),
    locale: quoteObj?.locale ?? '',
    buyerMessages: raw.buyerMessages ?? [],
    actorRole: normalizeActorRole(raw.actorRole),
    canDirectSend: raw.canDirectSend !== false,
    salesLimitMinor,
    maxSelfApproveDiscountBps:
      typeof raw.maxSelfApproveDiscountBps === 'number' && Number.isInteger(raw.maxSelfApproveDiscountBps) ? raw.maxSelfApproveDiscountBps : null,
    approverDisplay: redactRawUuids((raw.approverDisplay ?? '').trim(), 'APR'),
    emailConfigured: raw.emailConfigured !== false,
    pdfServiceConnected: raw.pdfServiceConnected !== false,
    quoteId: rawId,
    quoteShortRef,
    quoteNumberDisplay,
    version,
    status,
    currency,
    storedQuote,
    updatedAtIso: quoteObj?.updatedAtIso ?? null,
    freightLabel: quoteObj?.freightLabel ?? null,
    incoterm,
    incotermPlace: redactRawUuids((quoteObj?.incotermPlace ?? '').trim(), 'LOC'),
    freightMinorText: toMinorBigInt(quoteObj?.freightMinor ?? 0n).toString(),
    discountMinorText: toMinorBigInt(quoteObj?.discountMinor ?? 0n).toString(),
    paymentTerms: redactRawUuids((quoteObj?.paymentTerms ?? '').trim(), 'TRM'),
    leadTime: redactRawUuids((quoteObj?.leadTime ?? '').trim(), 'TRM'),
    validUntilDate: normalizeValidUntilDate(quoteObj?.validUntilIso),
    notes: redactRawUuids((quoteObj?.notes ?? '').trim(), 'REF'),
    buyerCompanyDisplay: redactRawUuids((quoteObj?.buyerCompany ?? '').trim(), 'BUY'),
    buyerEmailMasked: maskedEmail,
    hasBuyerEmail: maskedEmail.length > 0,
    supersededByQuoteId,
    supersededByShortRef: supersededByQuoteId ? toShortQuoteRef(supersededByQuoteId, 'QTE') : null,
    supersededByVersion: typeof supersededByVersion === 'number' && supersededByVersion > 0 ? supersededByVersion : null,
    shareUrlDisplay: shareUrlRaw ? redactRawUuids(shareUrlRaw, 'SHR') : null,
    lines,
    revisions,
  }
}
