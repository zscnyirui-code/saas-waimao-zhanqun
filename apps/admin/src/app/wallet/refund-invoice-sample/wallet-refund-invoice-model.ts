// 钱包未用余额退款、单笔按量消耗争议、无税率开票申请登记与已开具样票安全预览纯领域模型（RSC 与客户端同构复用，零客户端指令）。
// 核心契约：
// 1. 退款金额各项字段与服务端返回逐字一致，严禁在前端用减法或费率自行重算预计实退净额；
// 2. 全局确定性脱敏 36 位原始 UUID，确保 DOM 零原始内部标识符泄漏；
// 3. 开票申请与回执严格剥离任何税率百分比字样；
// 4. 已开具样票附件执行受信 HTTPS 域名白名单 + 签名/扫描状态 + SHA-256 摘要多重校验，未通过一律降级为 blocked 且绝不暴露下载 URL。

import type { EnabledAdminLocale } from '@platform/i18n'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export type RefundInvoiceMessages = typeof zhMessages
export type SupportedWorkbenchLocale = EnabledAdminLocale | 'zh-TW'

export type EntityShortPrefix = 'RFD' | 'USG' | 'TCK' | 'INV' | 'SMP' | 'FEE' | 'GRT' | 'SCP'

export const MIN_DISPUTE_REASON_LENGTH = 10
export const MAX_DISPUTE_REASON_LENGTH = 500

export const DISPUTE_CATEGORIES = ['DUPLICATE_DEDUCTION', 'FAILED_TASK_CHARGED', 'QUANTITY_MISMATCH', 'OTHER_BILLING_ISSUE'] as const
export type DisputeCategory = (typeof DISPUTE_CATEGORIES)[number]

export type UsageLineStatus = 'settled' | 'disputed' | 'declined' | 'refunded' | 'pending'

export const TRUSTED_SAMPLE_PDF_HOSTS = ['files.saaszhanqun.com', 'billing-cdn.saaszhanqun.com', 'vault.saaszhanqun.com'] as const

const RAW_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_UUID_REPLACE_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const TAX_ID_FORMAT_RE = /^[A-Z0-9][A-Z0-9-]{4,30}[A-Z0-9]$/
const EMAIL_FORMAT_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const SHA256_HEX_RE = /^[0-9a-f]{16,64}$/i

export interface ServerFeeBreakdownItemInput {
  readonly id?: string
  readonly label: string
  readonly amountDisplay: string
  readonly note?: string
}

export interface ServerNonRefundableGrantItemInput {
  readonly id?: string
  readonly label: string
  readonly amountDisplay: string
  readonly reason?: string
}

export interface ServerRefundQuoteInput {
  readonly refundableTopupDisplay: string
  readonly channelFeeDeductionDisplay: string
  readonly nonRefundableGrantDisplay: string
  readonly estimatedNetRefundDisplay: string
  readonly originalChannelDisplay?: string
  readonly canSubmitRefund?: boolean
  readonly feeBreakdown?: readonly ServerFeeBreakdownItemInput[]
  readonly nonRefundableItems?: readonly ServerNonRefundableGrantItemInput[]
}

export interface NormalizedFeeBreakdownItem {
  readonly shortRef: string
  readonly label: string
  readonly amountDisplay: string
  readonly note: string
}

export interface NormalizedNonRefundableGrantItem {
  readonly shortRef: string
  readonly label: string
  readonly amountDisplay: string
  readonly reason: string
}

export interface NormalizedRefundQuote {
  readonly refundableTopupDisplay: string
  readonly channelFeeDeductionDisplay: string
  readonly nonRefundableGrantDisplay: string
  readonly estimatedNetRefundDisplay: string
  readonly originalChannelDisplay: string
  readonly canSubmitRefund: boolean
  readonly feeBreakdown: readonly NormalizedFeeBreakdownItem[]
  readonly nonRefundableItems: readonly NormalizedNonRefundableGrantItem[]
}

export interface NormalizedRefundPendingReceipt {
  readonly state: 'refund_pending'
  readonly applicationNo: string
  readonly refundableTopupDisplay: string
  readonly channelFeeDeductionDisplay: string
  readonly nonRefundableGrantDisplay: string
  readonly estimatedNetRefundDisplay: string
  readonly returnRouteDisplay: string
  readonly submittedAt: string
}

export interface ServerUsageLineInput {
  readonly id: string
  readonly title: string
  readonly serviceModule?: string
  readonly occurredAt: string
  readonly quantityDisplay?: string
  readonly billedAmountDisplay: string
  readonly status?: UsageLineStatus
  /** false when the signed-in member may not file a dispute */
  readonly canDispute?: boolean
}

export interface NormalizedUsageLine {
  readonly apiId: string
  readonly shortRef: string
  readonly title: string
  readonly serviceModule: string
  readonly occurredAt: string
  readonly quantityDisplay: string
  readonly billedAmountDisplay: string
  readonly status: UsageLineStatus
  readonly canDispute: boolean
}

export type DisputeValidationErrorCode = 'USAGE_REQUIRED' | 'USAGE_NOT_DISPUTABLE' | 'REASON_TOO_SHORT' | 'REASON_TOO_LONG'

export type DisputeValidationResult =
  | {
      readonly ok: true
      readonly category: DisputeCategory
      readonly normalizedReason: string
    }
  | {
      readonly ok: false
      readonly errors: Partial<Record<'usage' | 'reason', DisputeValidationErrorCode>>
    }

export interface NormalizedDisputeTicketReceipt {
  readonly state: 'ticket'
  readonly ticketNo: string
  readonly usageShortRef: string
  readonly usageTitle: string
  readonly billedAmountDisplay: string
  readonly category: DisputeCategory
  readonly reason: string
  readonly submittedAt: string
}

export type InvoiceValidationErrorCode = 'TAX_ID_REQUIRED' | 'TAX_ID_INVALID' | 'TITLE_REQUIRED' | 'TITLE_TOO_LONG' | 'AMOUNT_RANGE_REQUIRED' | 'EMAIL_INVALID'

export interface InvoiceApplicationDraft {
  readonly taxId: string
  readonly invoiceTitle: string
  readonly amountRangeNote: string
  readonly contactEmail?: string
}

export type InvoiceValidationResult =
  | {
      readonly ok: true
      readonly sanitizedDraft: {
        readonly taxId: string
        readonly invoiceTitle: string
        readonly amountRangeNote: string
        readonly contactEmail: string
      }
    }
  | {
      readonly ok: false
      readonly errors: Partial<Record<'taxId' | 'invoiceTitle' | 'amountRangeNote' | 'contactEmail', InvoiceValidationErrorCode>>
    }

export interface NormalizedInvoicePendingReceipt {
  readonly state: 'invoice_pending'
  readonly registrationNo: string
  readonly taxId: string
  readonly invoiceTitle: string
  readonly amountRangeNote: string
  readonly contactEmail: string
  readonly submittedAt: string
}

export interface ServerIssuedSampleRecordInput {
  readonly id: string
  readonly sampleNo: string
  readonly issuedAt: string
  readonly invoiceTitle: string
  readonly faceAmountDisplay: string
  readonly attachmentStatus?: 'ready' | 'trusted' | 'preview' | 'blocked'
}

export interface NormalizedIssuedSampleRecord {
  readonly apiId: string
  readonly shortRef: string
  readonly sampleNo: string
  readonly issuedAt: string
  readonly invoiceTitle: string
  readonly faceAmountDisplay: string
  readonly initialAttachmentStatus: 'ready' | 'blocked'
}

export interface ServerIssuedSampleDetailInput extends ServerIssuedSampleRecordInput {
  readonly attachmentUrl?: string | null
  readonly fileName?: string | null
  readonly byteSize?: number | null
  readonly sha256?: string | null
  readonly signatureVerified?: boolean | null
  readonly scanStatus?: string | null
  readonly previewNote?: string | null
  readonly blockReason?: string | null
}

export interface TrustedPdfMetadata {
  readonly fileName: string
  readonly byteSize: number
  readonly byteSizeDisplay: string
  readonly sha256Snippet: string
  readonly previewNote: string
  readonly safePreviewUrl: string
}

export interface NormalizedIssuedSampleDetail {
  readonly shortRef: string
  readonly sampleNo: string
  readonly issuedAt: string
  readonly invoiceTitle: string
  readonly faceAmountDisplay: string
  readonly viewState: 'preview' | 'blocked'
  readonly pdfMeta: TrustedPdfMetadata | null
  readonly blockReasonKind: 'NONE' | 'SIGNATURE_OR_SCAN_BLOCKED' | 'ORIGIN_UNTRUSTED'
}

export interface NormalizedOwnRequest {
  readonly number: string
  readonly kind: 'REFUND' | 'DISPUTE' | 'INVOICE'
  readonly submittedAt: string
  readonly amountDisplay: string | null
  readonly detail: string | null
  readonly status: string
  readonly decided?: { readonly fee: string; readonly transfer: string }
}

export interface ServerWorkbenchSnapshotInput {
  readonly requests?: readonly NormalizedOwnRequest[]
  readonly serviceConnected?: boolean
  readonly canManageWallet?: boolean
  readonly readOnlyRole?: boolean
  readonly stepUpRequired?: boolean
  readonly refundQuote?: ServerRefundQuoteInput | null
  readonly usageItems?: readonly ServerUsageLineInput[]
  readonly issuedSamples?: readonly ServerIssuedSampleRecordInput[]
}

export interface NormalizedWorkbenchSnapshot {
  /** null when the server sent no list */
  readonly requests: readonly NormalizedOwnRequest[] | null
  readonly serviceConnected: boolean
  readonly readOnlyRole: boolean
  readonly stepUpRequired: boolean
  readonly refundQuote: NormalizedRefundQuote | null
  readonly usageItems: readonly NormalizedUsageLine[]
  readonly issuedSamples: readonly NormalizedIssuedSampleRecord[]
}

export interface PersistedWorkbenchDraft {
  readonly refundNote: string
  readonly selectedUsageRef: string
  readonly disputeCategory: DisputeCategory
  readonly disputeReason: string
  readonly taxId: string
  readonly invoiceTitle: string
  readonly amountRangeNote: string
  readonly contactEmail: string
}

function fnv1aHex8(input: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i)
    h1 ^= code
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= code + (i & 0xff)
    h2 = Math.imul(h2, 0x85ebca6b)
  }
  const combined = (((h1 >>> 0) ^ (h2 >>> 0)) >>> 0).toString(16).toUpperCase().padStart(8, '0')
  return combined.slice(0, 8)
}

export function containsRawUuid(value: string): boolean {
  return RAW_UUID_TEST_RE.test(value)
}

export function maskUuidToShortRef(rawId: string, prefix: EntityShortPrefix): string {
  const normalized = String(rawId ?? '').trim() || 'EMPTY'
  return `${prefix}-${fnv1aHex8(normalized)}`
}

export function scrubEmbeddedUuids(value: string, prefix: EntityShortPrefix = 'RFD'): string {
  return String(value ?? '').replace(RAW_UUID_REPLACE_RE, (matched) => maskUuidToShortRef(matched, prefix))
}

function sanitizeHumanRef(rawRef: unknown, fallbackId: unknown, prefix: EntityShortPrefix): string {
  const candidate = typeof rawRef === 'string' ? rawRef.trim() : ''
  if (candidate.length > 0 && !containsRawUuid(candidate)) {
    return candidate
  }
  if (candidate.length > 0) {
    return maskUuidToShortRef(candidate, prefix)
  }
  const fb = typeof fallbackId === 'string' && fallbackId.trim().length > 0 ? fallbackId.trim() : `${prefix}-DEFAULT`
  return containsRawUuid(fb) ? maskUuidToShortRef(fb, prefix) : fb
}

export function buildScopeHashKey(tenantId: string, userId: string, locale: string): string {
  const raw = `${tenantId}:${userId}:${locale}`
  return `${maskUuidToShortRef(raw, 'SCP')}-${locale}`
}

export function stripTaxRateTokens(raw: string): string {
  const withoutParenRates = String(raw ?? '')
    .replace(/[（(][^）)]*(?:\d+(?:\.\d+)?\s*%|\bVAT\b)[^）)]*[）)]/gi, '')
    .replace(/\bVAT\s*\d*(?:\.\d+)?\s*%?/gi, '')
    .replace(/\d+(?:\.\d+)?\s*%/g, '')
    .replace(/(?:税率|稅率)\s*[:：]?\s*/g, '')
  return withoutParenRates.replace(/\s{2,}/g, ' ').trim()
}

const ZH_CN_TO_TW_PAIRS: readonly (readonly [string, string])[] = [
  ['开票', '開票'],
  ['样票', '樣票'],
  ['余额', '餘額'],
  ['账单', '帳單'],
  ['账务', '帳務'],
  ['账本', '帳本'],
  ['账期', '帳期'],
  ['对账', '對帳'],
  ['争议', '爭議'],
  ['申请', '申請'],
  ['单笔', '單筆'],
  ['单号', '單號'],
  ['记录', '記錄'],
  ['明细', '明細'],
  ['核对', '核對'],
  ['核验', '核驗'],
  ['校验', '校驗'],
  ['拦截', '攔截'],
  ['服务端', '服務端'],
  ['手续费', '手續費'],
  ['运营', '運營'],
  ['补偿', '補償'],
  ['赠送', '贈送'],
  ['额度', '額度'],
  ['实退', '實退'],
  ['净额', '淨額'],
  ['处理', '處理'],
  ['选填', '選填'],
  ['确认', '確認'],
  ['关闭', '關閉'],
  ['发起', '發起'],
  ['类型', '類型'],
  ['计量', '計量'],
  ['说明', '說明'],
  ['复制', '複製'],
  ['工单', '工單'],
  ['纳税人识别号', '納稅人識別號'],
  ['税务', '稅務'],
  ['税点', '稅點'],
  ['登记', '登記'],
  ['企业', '企業'],
  ['执照', '執照'],
  ['区间', '區間'],
  ['邮箱', '郵箱'],
  ['预览', '預覽'],
  ['时间', '時間'],
  ['编号', '編號'],
  ['状态', '狀態'],
  ['下载', '下載'],
  ['字节', '位元組'],
  ['连接', '連接'],
  ['总览', '總覽'],
  ['冻结', '凍結'],
  ['预算', '預算'],
  ['只读', '唯讀'],
  ['权限', '權限'],
  ['重试', '重試'],
  ['网络', '網路'],
]

function toTraditionalChineseText(text: string): string {
  let out = text
  for (const [simplified, traditional] of ZH_CN_TO_TW_PAIRS) {
    out = out.replaceAll(simplified, traditional)
  }
  return out
}

function mapCopyTree<T>(node: T, mapper: (text: string) => string): T {
  if (typeof node === 'string') {
    return mapper(node) as unknown as T
  }
  if (Array.isArray(node)) {
    return node.map((item) => mapCopyTree(item, mapper)) as unknown as T
  }
  if (node && typeof node === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      out[k] = mapCopyTree(v, mapper)
    }
    return out as T
  }
  return node
}

const ZH_TW_MESSAGES: RefundInvoiceMessages = mapCopyTree(zhMessages, toTraditionalChineseText)

export function resolveWorkbenchCopy(locale: string): RefundInvoiceMessages {
  const normalized = String(locale ?? '')
    .trim()
    .toLowerCase()
  if (normalized === 'en' || normalized.startsWith('en-')) {
    return enMessages
  }
  if (normalized === 'zh-tw' || normalized === 'zh-hk' || normalized === 'zh-hant') {
    return ZH_TW_MESSAGES
  }
  return zhMessages
}

/**
 * 服务端退款核定金额权威直出归一化：
 * 严格逐字保留后端返回的字符串展示值（仅做首尾空白修剪与意外 UUID 脱敏），绝对不在前端执行任何减法或费率重算。
 */
export function normalizeRefundQuote(raw: ServerRefundQuoteInput): NormalizedRefundQuote {
  const refundableTopupDisplay = scrubEmbeddedUuids(String(raw.refundableTopupDisplay ?? '').trim(), 'RFD')
  const channelFeeDeductionDisplay = scrubEmbeddedUuids(String(raw.channelFeeDeductionDisplay ?? '').trim(), 'FEE')
  const nonRefundableGrantDisplay = scrubEmbeddedUuids(String(raw.nonRefundableGrantDisplay ?? '').trim(), 'GRT')
  const estimatedNetRefundDisplay = scrubEmbeddedUuids(String(raw.estimatedNetRefundDisplay ?? '').trim(), 'RFD')
  const originalChannelDisplay = scrubEmbeddedUuids(String(raw.originalChannelDisplay ?? '').trim(), 'RFD')

  const feeBreakdown: NormalizedFeeBreakdownItem[] = (raw.feeBreakdown ?? []).map((item, idx) => ({
    shortRef: maskUuidToShortRef(item.id ?? `fee-${idx}-${item.label}`, 'FEE'),
    label: scrubEmbeddedUuids(String(item.label ?? '').trim(), 'FEE'),
    amountDisplay: scrubEmbeddedUuids(String(item.amountDisplay ?? '').trim(), 'FEE'),
    note: scrubEmbeddedUuids(String(item.note ?? '').trim(), 'FEE'),
  }))

  const nonRefundableItems: NormalizedNonRefundableGrantItem[] = (raw.nonRefundableItems ?? []).map((item, idx) => ({
    shortRef: maskUuidToShortRef(item.id ?? `grant-${idx}-${item.label}`, 'GRT'),
    label: scrubEmbeddedUuids(String(item.label ?? '').trim(), 'GRT'),
    amountDisplay: scrubEmbeddedUuids(String(item.amountDisplay ?? '').trim(), 'GRT'),
    reason: scrubEmbeddedUuids(String(item.reason ?? '').trim(), 'GRT'),
  }))

  return {
    refundableTopupDisplay,
    channelFeeDeductionDisplay,
    nonRefundableGrantDisplay,
    estimatedNetRefundDisplay,
    originalChannelDisplay,
    canSubmitRefund: raw.canSubmitRefund !== false && estimatedNetRefundDisplay.length > 0,
    feeBreakdown,
    nonRefundableItems,
  }
}

export function normalizeRefundReceipt(raw: Record<string, unknown>, fallbackQuote: NormalizedRefundQuote): NormalizedRefundPendingReceipt {
  const applicationNo = sanitizeHumanRef(raw.applicationNo ?? raw.refundNo, raw.id ?? 'RFD-PENDING', 'RFD')
  const refundableTopupDisplay =
    typeof raw.refundableTopupDisplay === 'string' && raw.refundableTopupDisplay.trim().length > 0
      ? scrubEmbeddedUuids(raw.refundableTopupDisplay.trim(), 'RFD')
      : fallbackQuote.refundableTopupDisplay
  const channelFeeDeductionDisplay =
    typeof raw.channelFeeDeductionDisplay === 'string' && raw.channelFeeDeductionDisplay.trim().length > 0
      ? scrubEmbeddedUuids(raw.channelFeeDeductionDisplay.trim(), 'FEE')
      : fallbackQuote.channelFeeDeductionDisplay
  const nonRefundableGrantDisplay =
    typeof raw.nonRefundableGrantDisplay === 'string' && raw.nonRefundableGrantDisplay.trim().length > 0
      ? scrubEmbeddedUuids(raw.nonRefundableGrantDisplay.trim(), 'GRT')
      : fallbackQuote.nonRefundableGrantDisplay
  const estimatedNetRefundDisplay =
    typeof raw.estimatedNetRefundDisplay === 'string' && raw.estimatedNetRefundDisplay.trim().length > 0
      ? scrubEmbeddedUuids(raw.estimatedNetRefundDisplay.trim(), 'RFD')
      : fallbackQuote.estimatedNetRefundDisplay
  const returnRouteDisplay =
    typeof raw.returnRouteDisplay === 'string' && raw.returnRouteDisplay.trim().length > 0
      ? scrubEmbeddedUuids(raw.returnRouteDisplay.trim(), 'RFD')
      : fallbackQuote.originalChannelDisplay
  const submittedAt = typeof raw.submittedAt === 'string' && raw.submittedAt.trim().length > 0 ? scrubEmbeddedUuids(raw.submittedAt.trim(), 'RFD') : 'UTC'

  return {
    state: 'refund_pending',
    applicationNo,
    refundableTopupDisplay,
    channelFeeDeductionDisplay,
    nonRefundableGrantDisplay,
    estimatedNetRefundDisplay,
    returnRouteDisplay,
    submittedAt,
  }
}

export function normalizeUsageLines(items: readonly ServerUsageLineInput[] | null | undefined): readonly NormalizedUsageLine[] {
  if (!Array.isArray(items)) return []
  return items.map((item, idx) => {
    const apiId = String(item.id ?? `usage-${idx}`).trim()
    const status: UsageLineStatus =
      item.status === 'disputed' || item.status === 'declined' || item.status === 'refunded' || item.status === 'pending' ? item.status : 'settled'
    return {
      apiId,
      shortRef: maskUuidToShortRef(apiId, 'USG'),
      title: scrubEmbeddedUuids(String(item.title ?? '').trim(), 'USG'),
      serviceModule: scrubEmbeddedUuids(String(item.serviceModule ?? '').trim(), 'USG'),
      occurredAt: scrubEmbeddedUuids(String(item.occurredAt ?? '').trim(), 'USG'),
      quantityDisplay: scrubEmbeddedUuids(String(item.quantityDisplay ?? '').trim(), 'USG'),
      billedAmountDisplay: scrubEmbeddedUuids(String(item.billedAmountDisplay ?? '').trim(), 'USG'),
      status,
      canDispute: status === 'settled' && item.canDispute !== false,
    }
  })
}

export function validateDisputeDraft(input: {
  readonly selectedUsage: { readonly canDispute: boolean } | null
  readonly category: DisputeCategory
  readonly reason: string
}): DisputeValidationResult {
  const errors: Partial<Record<'usage' | 'reason', DisputeValidationErrorCode>> = {}
  if (!input.selectedUsage) {
    errors.usage = 'USAGE_REQUIRED'
  } else if (!input.selectedUsage.canDispute) {
    errors.usage = 'USAGE_NOT_DISPUTABLE'
  }

  const trimmedReason = String(input.reason ?? '').trim()
  if (trimmedReason.length < MIN_DISPUTE_REASON_LENGTH) {
    errors.reason = 'REASON_TOO_SHORT'
  } else if (trimmedReason.length > MAX_DISPUTE_REASON_LENGTH) {
    errors.reason = 'REASON_TOO_LONG'
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors }
  }

  const category: DisputeCategory = (DISPUTE_CATEGORIES as readonly string[]).includes(input.category) ? input.category : 'DUPLICATE_DEDUCTION'
  return {
    ok: true,
    category,
    normalizedReason: scrubEmbeddedUuids(trimmedReason, 'TCK'),
  }
}

export function normalizeDisputeTicketReceipt(
  raw: Record<string, unknown>,
  usage: NormalizedUsageLine,
  category: DisputeCategory,
  reason: string,
): NormalizedDisputeTicketReceipt {
  const ticketNo = sanitizeHumanRef(raw.ticketNo ?? raw.ticketNumber, raw.id ?? usage.apiId, 'TCK')
  const submittedAt = typeof raw.submittedAt === 'string' && raw.submittedAt.trim().length > 0 ? scrubEmbeddedUuids(raw.submittedAt.trim(), 'TCK') : 'UTC'

  return {
    state: 'ticket',
    ticketNo,
    usageShortRef: usage.shortRef,
    usageTitle: usage.title,
    billedAmountDisplay: usage.billedAmountDisplay,
    category,
    reason: scrubEmbeddedUuids(reason.trim(), 'TCK'),
    submittedAt,
  }
}

export function validateInvoiceApplicationDraft(draft: InvoiceApplicationDraft): InvoiceValidationResult {
  const errors: Partial<Record<'taxId' | 'invoiceTitle' | 'amountRangeNote' | 'contactEmail', InvoiceValidationErrorCode>> = {}

  const normalizedTaxId = String(draft.taxId ?? '')
    .trim()
    .toUpperCase()
  if (normalizedTaxId.length === 0) {
    errors.taxId = 'TAX_ID_REQUIRED'
  } else if (!TAX_ID_FORMAT_RE.test(normalizedTaxId)) {
    errors.taxId = 'TAX_ID_INVALID'
  }

  const normalizedTitle = stripTaxRateTokens(scrubEmbeddedUuids(String(draft.invoiceTitle ?? '').trim(), 'INV'))
  if (normalizedTitle.length < 2) {
    errors.invoiceTitle = 'TITLE_REQUIRED'
  } else if (normalizedTitle.length > 120) {
    errors.invoiceTitle = 'TITLE_TOO_LONG'
  }

  const normalizedRange = stripTaxRateTokens(scrubEmbeddedUuids(String(draft.amountRangeNote ?? '').trim(), 'INV'))
  if (normalizedRange.length < 2) {
    errors.amountRangeNote = 'AMOUNT_RANGE_REQUIRED'
  }

  const normalizedEmail = String(draft.contactEmail ?? '').trim()
  if (normalizedEmail.length > 0 && !EMAIL_FORMAT_RE.test(normalizedEmail)) {
    errors.contactEmail = 'EMAIL_INVALID'
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors }
  }

  return {
    ok: true,
    sanitizedDraft: {
      taxId: normalizedTaxId,
      invoiceTitle: normalizedTitle,
      amountRangeNote: normalizedRange,
      contactEmail: normalizedEmail,
    },
  }
}

export function normalizeInvoicePendingReceipt(raw: Record<string, unknown>, draft: InvoiceApplicationDraft): NormalizedInvoicePendingReceipt {
  const registrationNo = stripTaxRateTokens(sanitizeHumanRef(raw.registrationNo ?? raw.applicationNo, raw.id ?? draft.taxId, 'INV'))
  const submittedAt =
    typeof raw.submittedAt === 'string' && raw.submittedAt.trim().length > 0 ? stripTaxRateTokens(scrubEmbeddedUuids(raw.submittedAt.trim(), 'INV')) : 'UTC'

  return {
    state: 'invoice_pending',
    registrationNo,
    taxId: stripTaxRateTokens(
      String(draft.taxId ?? '')
        .trim()
        .toUpperCase(),
    ),
    invoiceTitle: stripTaxRateTokens(scrubEmbeddedUuids(String(draft.invoiceTitle ?? '').trim(), 'INV')),
    amountRangeNote: stripTaxRateTokens(scrubEmbeddedUuids(String(draft.amountRangeNote ?? '').trim(), 'INV')),
    contactEmail: String(draft.contactEmail ?? '').trim(),
    submittedAt,
  }
}

export function isTrustedSamplePdfUrl(rawUrl: string | null | undefined): boolean {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) return false
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    return false
  }
  if (parsed.protocol !== 'https:') return false
  if (parsed.username !== '' || parsed.password !== '') return false
  const host = parsed.hostname.toLowerCase()
  if (!(TRUSTED_SAMPLE_PDF_HOSTS as readonly string[]).includes(host)) return false
  if (!parsed.pathname.toLowerCase().endsWith('.pdf')) return false
  return true
}

function formatByteSize(bytes: number): string {
  const formattedBytes = new Intl.NumberFormat('en-US').format(bytes)
  const kb = (bytes / 1024).toFixed(1)
  return `${formattedBytes} Bytes (${kb} KB)`
}

function formatSha256Snippet(rawHex: string): string {
  const clean = rawHex.trim().toLowerCase()
  if (clean.length <= 20) return clean
  return `${clean.slice(0, 12)}…${clean.slice(-8)}`
}

export function normalizeIssuedSampleRecords(items: readonly ServerIssuedSampleRecordInput[] | null | undefined): readonly NormalizedIssuedSampleRecord[] {
  if (!Array.isArray(items)) return []
  return items.map((item, idx) => {
    const apiId = String(item.id ?? `sample-${idx}`).trim()
    return {
      apiId,
      shortRef: maskUuidToShortRef(apiId, 'SMP'),
      sampleNo: stripTaxRateTokens(sanitizeHumanRef(item.sampleNo, apiId, 'SMP')),
      issuedAt: scrubEmbeddedUuids(String(item.issuedAt ?? '').trim(), 'SMP'),
      invoiceTitle: stripTaxRateTokens(scrubEmbeddedUuids(String(item.invoiceTitle ?? '').trim(), 'SMP')),
      faceAmountDisplay: stripTaxRateTokens(scrubEmbeddedUuids(String(item.faceAmountDisplay ?? '').trim(), 'SMP')),
      initialAttachmentStatus: item.attachmentStatus === 'blocked' ? 'blocked' : 'ready',
    }
  })
}

export function evaluateIssuedSampleDetail(raw: ServerIssuedSampleDetailInput): NormalizedIssuedSampleDetail {
  const apiId = String(raw.id ?? raw.sampleNo ?? 'SMP').trim()
  const shortRef = maskUuidToShortRef(apiId, 'SMP')
  const sampleNo = stripTaxRateTokens(sanitizeHumanRef(raw.sampleNo, apiId, 'SMP'))
  const issuedAt = scrubEmbeddedUuids(String(raw.issuedAt ?? '').trim(), 'SMP')
  const invoiceTitle = stripTaxRateTokens(scrubEmbeddedUuids(String(raw.invoiceTitle ?? '').trim(), 'SMP'))
  const faceAmountDisplay = stripTaxRateTokens(scrubEmbeddedUuids(String(raw.faceAmountDisplay ?? '').trim(), 'SMP'))

  const scanLower = String(raw.scanStatus ?? '')
    .trim()
    .toLowerCase()
  const explicitlyBlocked =
    raw.attachmentStatus === 'blocked' ||
    raw.signatureVerified === false ||
    scanLower === 'blocked' ||
    scanLower === 'infected' ||
    scanLower === 'failed' ||
    scanLower === 'untrusted'

  const urlTrusted = isTrustedSamplePdfUrl(raw.attachmentUrl)
  const rawSha = typeof raw.sha256 === 'string' ? raw.sha256.trim() : ''
  const shaValid = SHA256_HEX_RE.test(rawSha)
  const byteSize = typeof raw.byteSize === 'number' && Number.isFinite(raw.byteSize) ? Math.trunc(raw.byteSize) : 0
  const rawFileName = typeof raw.fileName === 'string' ? scrubEmbeddedUuids(raw.fileName.trim(), 'SMP') : ''
  const fileNameValid = rawFileName.length > 0 && rawFileName.toLowerCase().endsWith('.pdf') && !rawFileName.includes('/') && !rawFileName.includes('\\')

  if (explicitlyBlocked || !urlTrusted || !shaValid || byteSize <= 0 || !fileNameValid) {
    return {
      shortRef,
      sampleNo,
      issuedAt,
      invoiceTitle,
      faceAmountDisplay,
      viewState: 'blocked',
      pdfMeta: null,
      blockReasonKind: !explicitlyBlocked && !urlTrusted ? 'ORIGIN_UNTRUSTED' : 'SIGNATURE_OR_SCAN_BLOCKED',
    }
  }

  return {
    shortRef,
    sampleNo,
    issuedAt,
    invoiceTitle,
    faceAmountDisplay,
    viewState: 'preview',
    pdfMeta: {
      fileName: rawFileName,
      byteSize,
      byteSizeDisplay: formatByteSize(byteSize),
      sha256Snippet: formatSha256Snippet(rawSha),
      previewNote:
        typeof raw.previewNote === 'string' && raw.previewNote.trim().length > 0 ? stripTaxRateTokens(scrubEmbeddedUuids(raw.previewNote.trim(), 'SMP')) : '',
      safePreviewUrl: String(raw.attachmentUrl).trim(),
    },
    blockReasonKind: 'NONE',
  }
}

export function normalizeWorkbenchSnapshot(raw: unknown): NormalizedWorkbenchSnapshot {
  if (!raw || typeof raw !== 'object') {
    return {
      serviceConnected: false,
      readOnlyRole: false,
      stepUpRequired: false,
      requests: null,
      refundQuote: null,
      usageItems: [],
      issuedSamples: [],
    }
  }
  const record = raw as ServerWorkbenchSnapshotInput
  const serviceConnected = record.serviceConnected !== false
  const readOnlyRole = record.readOnlyRole === true || record.canManageWallet === false
  const stepUpRequired = record.stepUpRequired === true
  return {
    serviceConnected,
    readOnlyRole,
    stepUpRequired,
    requests: Array.isArray(record.requests) ? record.requests : null,
    refundQuote: record.refundQuote ? normalizeRefundQuote(record.refundQuote) : null,
    usageItems: normalizeUsageLines(record.usageItems),
    issuedSamples: normalizeIssuedSampleRecords(record.issuedSamples),
  }
}
