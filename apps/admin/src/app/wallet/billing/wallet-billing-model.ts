// 钱包账单明细、发票历史与非税务核对样票纯领域模型（供 RSC 服务端与客户端切片同构复用，零客户端边界指令）。
// 全程使用整数分（CNY minor units）运算与 Intl 分组格式化，彻底消除 IEEE-754 浮点误差，并全局拦截 36 位原始 UUID 泄漏。

import type { EnabledAdminLocale } from '@platform/i18n'

export const DEFAULT_BILLING_PERIODS = ['2026-12', '2026-11', '2026-10'] as const

const RAW_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const BILLING_PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/
const TAXPAYER_ID_ALNUM_RE = /^[0-9A-Z]+$/
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

export type BillingRefPrefix = 'INV' | 'STM' | 'USG' | 'TSK' | 'ADJ' | 'SCP' | 'REF' | 'DOC'

export type BillingDocumentKind = 'official_invoice' | 'sample_statement'
export type BillingDocumentFilter = 'all' | BillingDocumentKind
export type BillingDocumentStatus = 'ISSUED' | 'SAMPLE_ONLY' | 'PENDING_REVIEW' | 'ATTACHMENT_BLOCKED' | 'DISPUTED'
export type BillingSortKey = 'issuedDate' | 'kind' | 'amountCents' | 'status'
export type BillingSortDirection = 'none' | 'asc' | 'desc'

export interface BillingSortState {
  readonly key: BillingSortKey | null
  readonly direction: BillingSortDirection
}

export interface BillingTaxProfileInput {
  readonly legalTitle: string
  readonly taxId: string
  readonly billingEmail: string
  readonly addressPhone?: string
  readonly bankAccountMasked?: string
}

export interface ValidatedBillingTaxProfile {
  readonly legalTitle: string
  readonly taxId: string
  readonly billingEmail: string
  readonly addressPhone: string
  readonly bankAccountMasked: string
}

export interface BillingDocumentRecordInput {
  readonly id: string
  readonly period: string
  readonly issuedDate: string
  readonly kind: BillingDocumentKind
  readonly title: string
  readonly amountCents: number
  readonly modelUsageCents?: number
  readonly passThroughCents?: number
  readonly adjustmentCents?: number
  readonly status: BillingDocumentStatus
  readonly officialInvoiceRef?: string | null
  readonly attachmentUrl?: string | null
  readonly attachmentTrusted?: boolean
}

export interface BillingDocumentRecord {
  readonly shortRef: string
  readonly period: string
  readonly issuedDate: string
  readonly kind: BillingDocumentKind
  readonly title: string
  readonly amountCents: number
  readonly modelUsageCents: number
  readonly passThroughCents: number
  readonly adjustmentCents: number
  readonly status: BillingDocumentStatus
  readonly officialInvoiceRef: string | null
  readonly attachmentTrusted: boolean
  readonly canDownloadAttachment: boolean
  readonly safeAttachmentUrl: string | null
}

export interface UsageLineItemInput {
  readonly id: string
  readonly period: string
  readonly occurredAt: string
  readonly category: 'model' | 'pass_through'
  readonly modelOrChannel: string
  readonly tokensCount?: number | null
  readonly unitRateNote: string
  readonly taskId: string
  readonly amountCents: number
  /** Hundredths with their fraction, when amountCents is a rounded figure */
  readonly exactCents?: number
}

export interface UsageLineItem {
  readonly shortId: string
  readonly period: string
  readonly occurredAt: string
  readonly category: 'model' | 'pass_through'
  readonly modelOrChannel: string
  readonly tokensCount: number | null
  readonly unitRateNote: string
  readonly taskShortRef: string
  readonly amountCents: number
}

export interface BillingAdjustmentEntryInput {
  readonly id: string
  readonly period: string
  readonly recordedAt: string
  readonly reason: string
  readonly deltaCents: number
}

export interface BillingAdjustmentEntry {
  readonly shortId: string
  readonly period: string
  readonly recordedAt: string
  readonly reason: string
  readonly deltaCents: number
}

export interface MonthlyBillingSummary {
  readonly period: string
  readonly modelUsageCents: number
  readonly passThroughCents: number
  readonly adjustmentCents: number
  readonly netSettlementCents: number
  readonly officialInvoiceCount: number
  readonly sampleStatementCount: number
}

export interface BillingDisputeReceipt {
  readonly inquiryRef: string
  readonly targetShortRef: string
  readonly period: string
  readonly reason: string
  readonly submittedAt: string
}

function fnv1aShortCode(seed: string): string {
  let hash = 2166136261
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(0, 6)
}

function toSafeIntCents(raw: number | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0
  // Hundredths down to one micro; this also removes floating sum noise
  return Math.round(raw * 10_000) / 10_000
}

export function containsRawUuid(value: string): boolean {
  return RAW_UUID_TEST_RE.test(value)
}

export function redactRawUuids(value: string, prefix: string = 'REF'): string {
  const cleanPrefix = prefix.trim().toUpperCase() || 'REF'
  return value.replace(RAW_UUID_GLOBAL_RE, (matched) => `${cleanPrefix}-${fnv1aShortCode(matched.toLowerCase())}`)
}

export function toShortBillingRef(rawId: string, prefix: 'INV' | 'STM' | 'USG' | 'TSK' | 'ADJ' | 'SCP' = 'STM'): string {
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

export function buildDeterministicDisputeRef(targetShortRef: string, period: string, reason: string): string {
  return `INQ-BIL-${fnv1aShortCode(`${period}:${targetShortRef}:${reason.trim()}`)}`
}

const zhIntegerFormatter = new Intl.NumberFormat('zh-CN', {
  maximumFractionDigits: 0,
  useGrouping: true,
})

const enIntegerFormatter = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 0,
  useGrouping: true,
})

export function formatBillingCents(cents: number, locale: EnabledAdminLocale = 'zh-CN', currency = 'CNY'): string {
  const micros = Math.round(toSafeIntCents(cents) * 10_000)
  const abs = Math.abs(micros)
  const grouped = (locale === 'en' ? enIntegerFormatter : zhIntegerFormatter).format(Math.floor(abs / 1_000_000))
  const fraction = String(abs % 1_000_000)
    .padStart(6, '0')
    .replace(/0+$/, '')
    .padEnd(2, '0')
  // '' is a wallet that has not been opened: the figure alone
  const currencyPrefix = !currency ? '' : currency === 'CNY' && locale !== 'en' ? '¥ ' : `${currency} `
  return `${currencyPrefix}${micros < 0 ? '-' : ''}${grouped}.${fraction}`
}

export function formatIntegerCount(count: number, locale: EnabledAdminLocale = 'zh-CN'): string {
  const safe = Math.max(0, toSafeIntCents(count))
  return (locale === 'en' ? enIntegerFormatter : zhIntegerFormatter).format(safe)
}

export function validateBillingPeriod(raw: string): boolean {
  return BILLING_PERIOD_RE.test(raw.trim())
}

export type TaxpayerIdValidationResult =
  | { readonly ok: true; readonly normalized: string }
  | { readonly ok: false; readonly code: 'EMPTY' | 'INVALID_LENGTH' | 'INVALID_CHARS' | 'ALL_ZEROS' }

export function validateTaxpayerId(raw: string): TaxpayerIdValidationResult {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { ok: false, code: 'EMPTY' }
  }
  const upper = trimmed.toUpperCase()
  if (!TAXPAYER_ID_ALNUM_RE.test(upper)) {
    return { ok: false, code: 'INVALID_CHARS' }
  }
  if (upper.length < 15 || upper.length > 20) {
    return { ok: false, code: 'INVALID_LENGTH' }
  }
  if (/^0+$/.test(upper)) {
    return { ok: false, code: 'ALL_ZEROS' }
  }
  if (!/\d/.test(upper)) {
    return { ok: false, code: 'INVALID_CHARS' }
  }
  return { ok: true, normalized: upper }
}

export type BillingEmailValidationResult = { readonly ok: true; readonly normalized: string } | { readonly ok: false; readonly code: 'EMPTY' | 'INVALID_EMAIL' }

export function validateBillingEmail(raw: string): BillingEmailValidationResult {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { ok: false, code: 'EMPTY' }
  }
  if (!EMAIL_RE.test(trimmed) || containsRawUuid(trimmed)) {
    return { ok: false, code: 'INVALID_EMAIL' }
  }
  return { ok: true, normalized: trimmed.toLowerCase() }
}

export type TaxProfileErrorCode = 'TITLE_TOO_SHORT' | 'TAX_ID_EMPTY' | 'TAX_ID_INVALID' | 'EMAIL_EMPTY' | 'EMAIL_INVALID'

export type TaxProfileValidationResult =
  | { readonly ok: true; readonly profile: ValidatedBillingTaxProfile }
  | { readonly ok: false; readonly errors: Partial<Record<'legalTitle' | 'taxId' | 'billingEmail', TaxProfileErrorCode>> }

export function validateTaxProfileInput(input: BillingTaxProfileInput): TaxProfileValidationResult {
  const errors: Partial<Record<'legalTitle' | 'taxId' | 'billingEmail', TaxProfileErrorCode>> = {}

  const cleanTitle = redactRawUuids(input.legalTitle.trim(), 'ENT')
  if (cleanTitle.length < 2) {
    errors.legalTitle = 'TITLE_TOO_SHORT'
  }

  const taxCheck = validateTaxpayerId(input.taxId)
  if (!taxCheck.ok) {
    errors.taxId = taxCheck.code === 'EMPTY' ? 'TAX_ID_EMPTY' : 'TAX_ID_INVALID'
  }

  const emailCheck = validateBillingEmail(input.billingEmail)
  if (!emailCheck.ok) {
    errors.billingEmail = emailCheck.code === 'EMPTY' ? 'EMAIL_EMPTY' : 'EMAIL_INVALID'
  }

  if (Object.keys(errors).length > 0 || !taxCheck.ok || !emailCheck.ok) {
    return { ok: false, errors }
  }

  return {
    ok: true,
    profile: {
      legalTitle: cleanTitle,
      taxId: taxCheck.normalized,
      billingEmail: emailCheck.normalized,
      addressPhone: redactRawUuids((input.addressPhone ?? '').trim(), 'ADR'),
      bankAccountMasked: redactRawUuids((input.bankAccountMasked ?? '').trim(), 'BNK'),
    },
  }
}

export function normalizeBillingDocument(input: BillingDocumentRecordInput): BillingDocumentRecord {
  const isSample = input.kind === 'sample_statement'
  const shortRef = toShortBillingRef(input.id, isSample ? 'STM' : 'INV')
  const period = validateBillingPeriod(input.period) ? input.period.trim() : DEFAULT_BILLING_PERIODS[0]
  const issuedDate = redactRawUuids(input.issuedDate.trim(), 'DAT')
  const title = redactRawUuids(input.title.trim(), 'REF')

  const rawOfficialRef = typeof input.officialInvoiceRef === 'string' ? input.officialInvoiceRef.trim() : ''
  const officialInvoiceRef = !isSample && rawOfficialRef.length > 0 ? redactRawUuids(rawOfficialRef, 'INV') : null

  const attachmentTrusted = !isSample && input.attachmentTrusted === true && input.status !== 'ATTACHMENT_BLOCKED'
  const rawUrl = typeof input.attachmentUrl === 'string' ? input.attachmentUrl.trim() : ''
  const urlIsSafeOrigin = /^(\/|https:\/\/)/i.test(rawUrl) && !containsRawUuid(rawUrl)
  const canDownloadAttachment = attachmentTrusted && urlIsSafeOrigin

  return {
    shortRef,
    period,
    issuedDate,
    kind: input.kind,
    title,
    amountCents: Math.max(0, toSafeIntCents(input.amountCents)),
    modelUsageCents: Math.max(0, toSafeIntCents(input.modelUsageCents)),
    passThroughCents: Math.max(0, toSafeIntCents(input.passThroughCents)),
    adjustmentCents: toSafeIntCents(input.adjustmentCents),
    status: isSample && input.status === 'ISSUED' ? 'SAMPLE_ONLY' : input.status,
    officialInvoiceRef,
    attachmentTrusted,
    canDownloadAttachment,
    safeAttachmentUrl: canDownloadAttachment ? rawUrl : null,
  }
}

export function normalizeUsageLineItem(input: UsageLineItemInput): UsageLineItem {
  const tokens = typeof input.tokensCount === 'number' && Number.isFinite(input.tokensCount) && input.tokensCount >= 0 ? Math.trunc(input.tokensCount) : null
  return {
    shortId: toShortBillingRef(input.id, 'USG'),
    period: validateBillingPeriod(input.period) ? input.period.trim() : DEFAULT_BILLING_PERIODS[0],
    occurredAt: redactRawUuids(input.occurredAt.trim(), 'TIM'),
    category: input.category,
    modelOrChannel: redactRawUuids(input.modelOrChannel.trim(), 'MOD'),
    tokensCount: tokens,
    unitRateNote: redactRawUuids(input.unitRateNote.trim(), 'RAT'),
    taskShortRef: toShortBillingRef(input.taskId, 'TSK'),
    amountCents: Math.max(0, toSafeIntCents(input.exactCents ?? input.amountCents)),
  }
}

export function normalizeAdjustmentEntry(input: BillingAdjustmentEntryInput): BillingAdjustmentEntry {
  return {
    shortId: toShortBillingRef(input.id, 'ADJ'),
    period: validateBillingPeriod(input.period) ? input.period.trim() : DEFAULT_BILLING_PERIODS[0],
    recordedAt: redactRawUuids(input.recordedAt.trim(), 'TIM'),
    reason: redactRawUuids(input.reason.trim(), 'REF'),
    deltaCents: toSafeIntCents(input.deltaCents),
  }
}

export function computeMonthlySummary(
  period: string,
  docs: readonly BillingDocumentRecord[],
  usageItems: readonly UsageLineItem[],
  adjustments: readonly BillingAdjustmentEntry[],
): MonthlyBillingSummary {
  const periodDocs = docs.filter((doc) => doc.period === period)
  const periodUsage = usageItems.filter((item) => item.period === period)
  const periodAdjustments = adjustments.filter((adj) => adj.period === period)

  const modelUsageCents =
    periodUsage.length > 0
      ? periodUsage.filter((u) => u.category === 'model').reduce((acc, u) => acc + u.amountCents, 0)
      : periodDocs.reduce((acc, d) => acc + d.modelUsageCents, 0)

  const passThroughCents =
    periodUsage.length > 0
      ? periodUsage.filter((u) => u.category === 'pass_through').reduce((acc, u) => acc + u.amountCents, 0)
      : periodDocs.reduce((acc, d) => acc + d.passThroughCents, 0)

  const adjustmentCents =
    periodAdjustments.length > 0 ? periodAdjustments.reduce((acc, a) => acc + a.deltaCents, 0) : periodDocs.reduce((acc, d) => acc + d.adjustmentCents, 0)

  // signed, as the balance moved: a month with more credits and reversals than charges is negative
  const netSettlementCents = modelUsageCents + passThroughCents + adjustmentCents
  const officialInvoiceCount = periodDocs.filter((d) => d.kind === 'official_invoice').length
  const sampleStatementCount = periodDocs.filter((d) => d.kind === 'sample_statement').length

  return {
    period,
    modelUsageCents,
    passThroughCents,
    adjustmentCents,
    netSettlementCents,
    officialInvoiceCount,
    sampleStatementCount,
  }
}

export function nextBillingSortState(current: BillingSortState, key: BillingSortKey): BillingSortState {
  if (current.key !== key) {
    return { key, direction: 'asc' }
  }
  return {
    key,
    direction: current.direction === 'asc' ? 'desc' : 'asc',
  }
}

const textCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

export function filterAndSortDocuments(
  docs: readonly BillingDocumentRecord[],
  period: string,
  filter: BillingDocumentFilter,
  sort: BillingSortState,
): BillingDocumentRecord[] {
  const filtered = docs.filter((doc) => {
    if (doc.period !== period) return false
    if (filter !== 'all' && doc.kind !== filter) return false
    return true
  })

  if (!sort.key || sort.direction === 'none') {
    return filtered
  }

  const factor = sort.direction === 'asc' ? 1 : -1
  const sortKey = sort.key

  return [...filtered].sort((a, b) => {
    if (sortKey === 'amountCents') {
      return factor * (a.amountCents - b.amountCents)
    }
    return factor * textCollator.compare(String(a[sortKey]), String(b[sortKey]))
  })
}

/** What the wallet balance did in one UTC month, from the ledger */
export interface BalanceMovement {
  readonly period: string
  readonly openingCents: number
  readonly topupCents: number
  /** the part of topupCents that is sandbox test credit */
  readonly sandboxTopupCents?: number
  /** everything else: charges, credits and refunds, signed */
  readonly otherCents: number
  readonly closingCents: number
}

/** A month without entries keeps the balance the month before it ended with */
export function statementBalances(movements: readonly BalanceMovement[], period: string): BalanceMovement {
  const found = movements.find((m) => m.period === period)
  if (found) return found
  const carried = movements.filter((m) => m.period < period).at(-1)?.closingCents ?? 0
  return { period, openingCents: carried, topupCents: 0, otherCents: 0, closingCents: carried }
}

/** Opening balance, what moved it and closing balance, in the words of the statement */
export function balanceRows(balances: BalanceMovement, locale: EnabledAdminLocale): readonly (readonly [label: string, cents: number])[] {
  const en = locale === 'en'
  return [
    [en ? 'Opening Balance' : '期初余额', balances.openingCents],
    [en ? 'Top-ups' : '本期充值', balances.topupCents],
    ...(balances.sandboxTopupCents
      ? [[en ? 'of which sandbox test credit, no real money' : '其中沙箱测试额度（非真实资金）', balances.sandboxTopupCents] as const]
      : []),
    [en ? 'Charges, Credits and Refunds (net)' : '扣费、补偿与退款（净额）', balances.otherCents],
    [en ? 'Closing Balance' : '期末余额', balances.closingCents],
  ]
}

const balanceLines = (balances: BalanceMovement, locale: EnabledAdminLocale, currency?: string) =>
  balanceRows(balances, locale).map(([label, cents]) => `${label}${locale === 'en' ? ': ' : '：'}${formatBillingCents(cents, locale, currency)}`)

export function buildSampleStatementPlainText(params: {
  readonly locale: EnabledAdminLocale
  readonly period: string
  readonly summary: MonthlyBillingSummary | null
  readonly ledgerConnected: boolean
  readonly currency?: string
  readonly taxProfile: ValidatedBillingTaxProfile | null
  readonly usageItems: readonly UsageLineItem[]
  readonly adjustments: readonly BillingAdjustmentEntry[]
  readonly balances?: BalanceMovement | null
}): string {
  const { locale, period, summary, ledgerConnected, taxProfile, usageItems, adjustments, currency, balances } = params
  const safePeriod = validateBillingPeriod(period) ? period.trim() : DEFAULT_BILLING_PERIODS[0]
  const periodUsage = usageItems.filter((item) => item.period === safePeriod)
  const periodAdjustments = adjustments.filter((adj) => adj.period === safePeriod)

  if (locale === 'en') {
    const lines: string[] = [
      '=== Sample statement for reference only ===',
      `Sample Reference: SAMPLE-${safePeriod}`,
      'Official Tax Invoice No.: Not applicable (non-tax sample)',
      `Billing Period: ${safePeriod}`,
      `Billing Entity: ${taxProfile ? taxProfile.legalTitle : 'Not pre-registered'}`,
      `Taxpayer ID: ${taxProfile ? taxProfile.taxId : 'Not pre-registered'}`,
      `Billing Email: ${taxProfile ? taxProfile.billingEmail : 'Not pre-registered'}`,
      `Model Usage Total: ${ledgerConnected && summary ? formatBillingCents(summary.modelUsageCents, 'en', currency) : 'Not connected'}`,
      `Pass-Through Fees Total: ${ledgerConnected && summary ? formatBillingCents(summary.passThroughCents, 'en', currency) : 'Not connected'}`,
      `Adjustments Total: ${ledgerConnected && summary ? formatBillingCents(summary.adjustmentCents, 'en', currency) : 'Not connected'}`,
      `Net Period Total: ${ledgerConnected && summary ? formatBillingCents(summary.netSettlementCents, 'en', currency) : 'Not connected'}`,
    ]
    if (balances) lines.push(...balanceLines(balances, 'en', currency))
    if (periodUsage.length > 0) {
      lines.push('--- Metered & Pass-Through Items ---')
      for (const item of periodUsage) {
        const tokenPart = item.tokensCount !== null ? ` (${formatIntegerCount(item.tokensCount, 'en')} tokens)` : ''
        lines.push(
          `[${item.shortId}] ${item.occurredAt} | ${item.modelOrChannel}${tokenPart} | ${item.taskShortRef} | ${formatBillingCents(item.amountCents, 'en', currency)}`,
        )
      }
    }
    if (periodAdjustments.length > 0) {
      lines.push('--- Read-Only Adjustment Entries ---')
      for (const adj of periodAdjustments) {
        lines.push(`[${adj.shortId}] ${adj.recordedAt} | ${adj.reason} | ${formatBillingCents(adj.deltaCents, 'en', currency)}`)
      }
    }
    lines.push('Disclaimer: Sample statement for reference only. Not valid for tax deduction or statutory accounting.')
    return redactRawUuids(lines.join('\n'), 'REF')
  }

  const lines: string[] = [
    '=== 样票仅供核对，不可作税务凭证 ===',
    `对账样票参考号：SAMPLE-${safePeriod}`,
    '正式税务发票号：不适用（非税务样票，未生成正式税票号）',
    `结算账期：${safePeriod}`,
    `开票抬头：${taxProfile ? taxProfile.legalTitle : '尚未预登记'}`,
    `纳税人识别号：${taxProfile ? taxProfile.taxId : '尚未预登记'}`,
    `接收邮箱：${taxProfile ? taxProfile.billingEmail : '尚未预登记'}`,
    `当期模型按量合计：${ledgerConnected && summary ? formatBillingCents(summary.modelUsageCents, 'zh-CN', currency) : '数据源未接入'}`,
    `当期第三方按次费用：${ledgerConnected && summary ? formatBillingCents(summary.passThroughCents, 'zh-CN', currency) : '数据源未接入'}`,
    `当期调整冲抵合计：${ledgerConnected && summary ? formatBillingCents(summary.adjustmentCents, 'zh-CN', currency) : '数据源未接入'}`,
    `当期应结净额：${ledgerConnected && summary ? formatBillingCents(summary.netSettlementCents, 'zh-CN', currency) : '数据源未接入'}`,
  ]
  if (balances) lines.push(...balanceLines(balances, 'zh-CN', currency))
  if (periodUsage.length > 0) {
    lines.push('--- 按量与按次费用核对明细 ---')
    for (const item of periodUsage) {
      const tokenPart = item.tokensCount !== null ? `（${formatIntegerCount(item.tokensCount, 'zh-CN')} tokens）` : ''
      lines.push(
        `[${item.shortId}] ${item.occurredAt} | ${item.modelOrChannel}${tokenPart} | ${item.taskShortRef} | ${formatBillingCents(item.amountCents, 'zh-CN', currency)}`,
      )
    }
  }
  if (periodAdjustments.length > 0) {
    lines.push('--- 只读账务调整分录 ---')
    for (const adj of periodAdjustments) {
      lines.push(`[${adj.shortId}] ${adj.recordedAt} | ${adj.reason} | ${formatBillingCents(adj.deltaCents, 'zh-CN', currency)}`)
    }
  }
  lines.push('声明：样票仅供核对，不可作税务凭证，亦不替代税务机关监制发票。')
  return redactRawUuids(lines.join('\n'), 'REF')
}
