// 数据导出隐私脱敏（OT07）、垃圾询盘归档/永久拉黑（OT08）、新建产品与商品生命周期高危确认（OT11）纯领域模型。
// RSC 服务端与客户端同构复用，零客户端指令，全局确定性脱敏 36 字符原始 UUID。

import type zhMessages from './messages.zh-CN.json'

export type ExportSpamProductMessages = typeof zhMessages

export const DEFAULT_PII_REDACTION_ENABLED = true as const

export const EXPORT_DATASET_SCOPES = ['CUSTOMERS_CONTACTS', 'INQUIRIES_LEADS', 'PRODUCTS_CATALOG'] as const
export type ExportDatasetScope = (typeof EXPORT_DATASET_SCOPES)[number]

export const EXPORT_FILE_FORMATS = ['CSV', 'JSON'] as const
export type ExportFileFormat = (typeof EXPORT_FILE_FORMATS)[number]

export const SPAM_DISPOSITION_MODES = ['ARCHIVE_ONLY', 'BLOCK_SENDER_EMAIL', 'BLOCK_SENDER_DOMAIN'] as const
export type SpamDispositionMode = (typeof SPAM_DISPOSITION_MODES)[number]

export const SPAM_REASON_CODES = ['UNSOLICITED_SEO_AD', 'PHISHING_SCAM', 'COMPETITOR_SCRAPING', 'MALICIOUS_ATTACHMENT'] as const
export type SpamReasonCode = (typeof SPAM_REASON_CODES)[number]

export const PRODUCT_LIFECYCLE_STATUSES = ['DRAFT', 'ACTIVE', 'DISCONTINUED'] as const
export type ProductLifecycleStatus = (typeof PRODUCT_LIFECYCLE_STATUSES)[number]

export const PRODUCT_LIFECYCLE_ACTIONS = ['PUBLISH', 'UNPUBLISH', 'ARCHIVE', 'DELETE'] as const
export type ProductLifecycleAction = (typeof PRODUCT_LIFECYCLE_ACTIONS)[number]

export type DialogEntityRefPrefix = 'EXP' | 'INQ' | 'PRD' | 'CAT' | 'BLK' | 'RCP' | 'SCP' | 'REF'

export type ExportValidationErrorCode = 'EXPORT_FORBIDDEN' | 'UNMASKED_COMPLIANCE_ACK_REQUIRED' | 'INVALID_SCOPE' | 'INVALID_FORMAT'

export type SpamValidationErrorCode = 'INQUIRY_REQUIRED' | 'SENDER_MISSING_FOR_BLOCK' | 'PERMANENT_BLOCK_ACK_REQUIRED'

export type CreateProductErrorCode = 'NAME_REQUIRED' | 'SLUG_INVALID' | 'MODEL_REQUIRED' | 'SUBMIT_FAILED'

export type LifecycleConfirmErrorCode = 'PRODUCT_REQUIRED' | 'INVALID_TRANSITION' | 'PHRASE_MISMATCH' | 'IMPACT_ACK_REQUIRED' | 'SUBMIT_FAILED' | 'FORBIDDEN'

export interface ExportDatasetSummaryInput {
  readonly scope: ExportDatasetScope
  readonly recordCount: number
  readonly piiFieldCount: number
  readonly sampleEmail?: string
  readonly samplePhone?: string
}

export interface NormalizedExportDatasetSummary {
  readonly scope: ExportDatasetScope
  readonly recordCount: number
  readonly piiFieldCount: number
  readonly rawSampleEmail: string
  readonly maskedSampleEmail: string
  readonly rawSamplePhone: string
  readonly maskedSamplePhone: string
}

export interface SpamCandidateInquiryInput {
  readonly id: string
  readonly buyerName: string | null
  readonly buyerCompany: string | null
  readonly buyerEmail: string | null
  readonly buyerCountry: string | null
  readonly channel: string
  readonly status: string
  readonly messagePreview: string
  readonly receivedAtIso: string
  readonly senderBlock?: 'BLOCK_SENDER_EMAIL' | 'BLOCK_SENDER_DOMAIN' | null
}

export interface NormalizedSpamCandidateInquiry {
  readonly rawId: string
  readonly shortRef: string
  readonly buyerDisplay: string
  readonly companyDisplay: string
  readonly senderEmail: string | null
  readonly senderDomain: string | null
  readonly countryDisplay: string
  readonly channel: string
  readonly status: string
  readonly messagePreview: string
  readonly receivedAtDisplay: string
  readonly markedSpam: boolean
  readonly appliedMode: SpamDispositionMode | null
}

export interface ProductLifecycleItemInput {
  readonly id: string
  readonly nameZh: string
  readonly nameEn?: string | null
  readonly slug: string
  readonly sku: string | null
  readonly modelNo: string | null
  readonly categoryId?: string | null
  readonly categoryLabel?: string | null
  readonly status: ProductLifecycleStatus | string
  readonly linkedQuoteCount?: number
  readonly activeInquiryCount?: number
  readonly confirmedFactCount?: number
  readonly updatedAtIso: string
}

export interface NormalizedProductLifecycleItem {
  readonly rawId: string
  readonly shortRef: string
  readonly nameZh: string
  readonly nameEn: string
  readonly slug: string
  readonly sku: string
  readonly modelNo: string
  readonly categoryLabel: string
  readonly status: ProductLifecycleStatus
  readonly linkedQuoteCount: number
  readonly activeInquiryCount: number
  readonly confirmedFactCount: number
  readonly confirmToken: string
  readonly updatedAtDisplay: string
}

export interface ProductCategoryOptionInput {
  readonly id: string
  readonly labelZh: string
  readonly labelEn: string
}

export interface NormalizedProductCategoryOption {
  readonly rawId: string
  readonly shortRef: string
  readonly labelZh: string
  readonly labelEn: string
}

export interface ExportSpamProductSnapshotInput {
  readonly exportAllowed?: boolean
  readonly exportBackendConnected?: boolean
  readonly spamBackendConnected?: boolean
  readonly productDeleteConnected?: boolean
  readonly datasets?: readonly ExportDatasetSummaryInput[]
  readonly inquiries?: readonly SpamCandidateInquiryInput[]
  readonly products?: readonly ProductLifecycleItemInput[]
  readonly categories?: readonly ProductCategoryOptionInput[]
}

export interface NormalizedExportSpamProductSnapshot {
  readonly exportAllowed: boolean
  readonly exportBackendConnected: boolean
  readonly spamBackendConnected: boolean
  readonly productDeleteConnected: boolean
  readonly datasets: readonly NormalizedExportDatasetSummary[]
  readonly inquiries: readonly NormalizedSpamCandidateInquiry[]
  readonly products: readonly NormalizedProductLifecycleItem[]
  readonly categories: readonly NormalizedProductCategoryOption[]
}

export interface ProductLifecycleTransitionEvaluation {
  readonly allowed: boolean
  readonly targetStatus: ProductLifecycleStatus | 'DELETED'
  readonly isHighRisk: boolean
  readonly isIrreversible: boolean
  readonly requiresPhraseMatch: boolean
  readonly requiresImpactAck: boolean
  readonly hasActiveDependencies: boolean
}

const RAW_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const TOTP_SIX_DIGITS_RE = /^\d{6}$/
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const EMAIL_BASIC_RE = /^([^@\s]+)@([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/i

function fnv1aShortCode(seed: string): string {
  let hash = 2166136261
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(0, 6)
}

export function containsRawUuid(value: string): boolean {
  return RAW_UUID_TEST_RE.test(value)
}

export function redactRawUuids(value: string, prefix: string = 'REF'): string {
  const cleanPrefix = prefix.trim().toUpperCase() || 'REF'
  return value.replace(RAW_UUID_GLOBAL_RE, (matched) => `${cleanPrefix}-${fnv1aShortCode(matched.toLowerCase())}`)
}

export function toShortEntityRef(rawId: string, prefix: DialogEntityRefPrefix = 'REF'): string {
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

export function formatIsoDateShort(iso: string | null | undefined): string {
  if (!iso) return '—'
  const parsed = Date.parse(iso)
  if (!Number.isFinite(parsed)) return '—'
  return new Date(parsed).toISOString().slice(0, 16).replace('T', ' ')
}

export function extractEmailDomain(email: string | null | undefined): string | null {
  if (!email) return null
  const trimmed = email.trim().toLowerCase()
  const match = EMAIL_BASIC_RE.exec(trimmed)
  if (!match?.[2]) return null
  return match[2].toLowerCase()
}

export function maskEmailForPreview(email: string): string {
  const trimmed = email.trim()
  const match = EMAIL_BASIC_RE.exec(trimmed)
  if (!match?.[1] || !match[2]) {
    return '***@***'
  }
  const local = match[1]
  const domain = match[2].toLowerCase()
  const lead = local.slice(0, 1)
  return `${lead}***@${domain}`
}

export function maskPhoneForPreview(phone: string): string {
  const clean = phone.trim()
  const digits = clean.replace(/\D/g, '')
  if (digits.length < 5) {
    return '***-****'
  }
  const prefix = clean.startsWith('+') ? `+${digits.slice(0, 2)} ` : `${digits.slice(0, 2)} `
  const tail = digits.slice(-2)
  return `${prefix}***-**${tail}`
}

export function slugifyProductKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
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

export function validateExportRequestInput(params: {
  readonly exportAllowed: boolean
  readonly scope: ExportDatasetScope
  readonly format: ExportFileFormat
  readonly piiRedacted: boolean
  readonly unmaskedComplianceConfirmed: boolean
}):
  | {
      readonly ok: true
      readonly scope: ExportDatasetScope
      readonly format: ExportFileFormat
      readonly piiRedacted: boolean
    }
  | { readonly ok: false; readonly errorCode: ExportValidationErrorCode } {
  if (!params.exportAllowed) {
    return { ok: false, errorCode: 'EXPORT_FORBIDDEN' }
  }
  if (!EXPORT_DATASET_SCOPES.includes(params.scope)) {
    return { ok: false, errorCode: 'INVALID_SCOPE' }
  }
  if (!EXPORT_FILE_FORMATS.includes(params.format)) {
    return { ok: false, errorCode: 'INVALID_FORMAT' }
  }
  if (!params.piiRedacted && !params.unmaskedComplianceConfirmed) {
    return { ok: false, errorCode: 'UNMASKED_COMPLIANCE_ACK_REQUIRED' }
  }
  return {
    ok: true,
    scope: params.scope,
    format: params.format,
    piiRedacted: params.piiRedacted,
  }
}

export function normalizeExportDatasetSummary(input: ExportDatasetSummaryInput): NormalizedExportDatasetSummary {
  const rawEmail = redactRawUuids((input.sampleEmail ?? 'buyer@global-partner.example').trim(), 'EXP')
  const rawPhone = redactRawUuids((input.samplePhone ?? '+49 170 4401920').trim(), 'EXP')
  return {
    scope: input.scope,
    recordCount: Math.max(0, Math.trunc(Number(input.recordCount) || 0)),
    piiFieldCount: Math.max(0, Math.trunc(Number(input.piiFieldCount) || 0)),
    rawSampleEmail: rawEmail,
    maskedSampleEmail: maskEmailForPreview(rawEmail),
    rawSamplePhone: rawPhone,
    maskedSamplePhone: maskPhoneForPreview(rawPhone),
  }
}

export function normalizeSpamCandidateInquiry(input: SpamCandidateInquiryInput): NormalizedSpamCandidateInquiry {
  const rawEmail = input.buyerEmail ? redactRawUuids(input.buyerEmail.trim().toLowerCase(), 'INQ') : null
  const validDomain = extractEmailDomain(rawEmail)
  const cleanBuyer = redactRawUuids((input.buyerName ?? '').trim(), 'INQ') || 'Unknown Sender'
  const cleanCompany = redactRawUuids((input.buyerCompany ?? '').trim(), 'INQ') || '—'
  const cleanCountry = redactRawUuids((input.buyerCountry ?? '').trim().toUpperCase(), 'INQ') || '—'
  const cleanPreview = redactRawUuids((input.messagePreview ?? '').trim(), 'INQ') || '—'
  const upperStatus = (input.status ?? 'NEW').trim().toUpperCase()
  const isSpam = upperStatus === 'SPAM'

  return {
    rawId: input.id,
    shortRef: toShortEntityRef(input.id, 'INQ'),
    buyerDisplay: cleanBuyer,
    companyDisplay: cleanCompany,
    senderEmail: validDomain ? rawEmail : null,
    senderDomain: validDomain,
    countryDisplay: cleanCountry,
    channel: redactRawUuids((input.channel ?? 'WEB_FORM').trim().toUpperCase(), 'INQ'),
    status: upperStatus,
    messagePreview: cleanPreview,
    receivedAtDisplay: formatIsoDateShort(input.receivedAtIso),
    markedSpam: isSpam,
    appliedMode: isSpam ? (input.senderBlock ?? 'ARCHIVE_ONLY') : null,
  }
}

export function validateSpamActionInput(params: {
  readonly inquiry: NormalizedSpamCandidateInquiry | null
  readonly mode: SpamDispositionMode
  readonly reasonCode: SpamReasonCode
  readonly permanentBlockConfirmed: boolean
  readonly note?: string
}):
  | {
      readonly ok: true
      readonly mode: SpamDispositionMode
      readonly reasonCode: SpamReasonCode
      readonly blockTarget: string | null
      readonly cleanNote: string
    }
  | {
      readonly ok: false
      readonly errors: Partial<Record<'inquiry' | 'mode' | 'reason' | 'permanentConfirm', SpamValidationErrorCode>>
    } {
  if (!params.inquiry) {
    return { ok: false, errors: { inquiry: 'INQUIRY_REQUIRED' } }
  }

  let blockTarget: string | null = null
  if (params.mode === 'BLOCK_SENDER_EMAIL') {
    if (!params.inquiry.senderEmail) {
      return { ok: false, errors: { mode: 'SENDER_MISSING_FOR_BLOCK' } }
    }
    blockTarget = params.inquiry.senderEmail
  } else if (params.mode === 'BLOCK_SENDER_DOMAIN') {
    if (!params.inquiry.senderDomain) {
      return { ok: false, errors: { mode: 'SENDER_MISSING_FOR_BLOCK' } }
    }
    blockTarget = params.inquiry.senderDomain
  }

  if (params.mode !== 'ARCHIVE_ONLY' && !params.permanentBlockConfirmed) {
    return { ok: false, errors: { permanentConfirm: 'PERMANENT_BLOCK_ACK_REQUIRED' } }
  }

  const cleanNote = redactRawUuids((params.note ?? '').trim().slice(0, 400), 'INQ')

  return {
    ok: true,
    mode: params.mode,
    reasonCode: params.reasonCode,
    blockTarget,
    cleanNote,
  }
}

export function validateCreateProductInput(params: {
  readonly nameZh: string
  readonly slug: string
  readonly modelNo: string
  readonly sku?: string
  readonly categoryId?: string | null
}):
  | {
      readonly ok: true
      readonly nameZh: string
      readonly slug: string
      readonly modelNo: string
      readonly sku: string | null
      readonly categoryId: string | null
    }
  | {
      readonly ok: false
      readonly errors: Partial<Record<'nameZh' | 'slug' | 'modelNo', 'NAME_REQUIRED' | 'SLUG_INVALID' | 'MODEL_REQUIRED'>>
    } {
  const errors: Partial<Record<'nameZh' | 'slug' | 'modelNo', 'NAME_REQUIRED' | 'SLUG_INVALID' | 'MODEL_REQUIRED'>> = {}
  const cleanName = redactRawUuids(params.nameZh.trim(), 'PRD')
  const cleanSlug = params.slug.trim().toLowerCase()
  const cleanModel = redactRawUuids(params.modelNo.trim(), 'PRD')
  const cleanSkuRaw = redactRawUuids((params.sku ?? '').trim(), 'PRD')

  if (cleanName.length === 0) {
    errors.nameZh = 'NAME_REQUIRED'
  }
  if (cleanSlug.length === 0 || cleanSlug.length > 120 || !SLUG_RE.test(cleanSlug)) {
    errors.slug = 'SLUG_INVALID'
  }
  if (cleanModel.length === 0) {
    errors.modelNo = 'MODEL_REQUIRED'
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors }
  }

  const cleanCategoryId = params.categoryId && params.categoryId.trim().length > 0 ? params.categoryId.trim() : null

  return {
    ok: true,
    nameZh: cleanName.slice(0, 200),
    slug: cleanSlug,
    modelNo: cleanModel.slice(0, 120),
    sku: cleanSkuRaw.length > 0 ? cleanSkuRaw.slice(0, 120) : null,
    categoryId: cleanCategoryId,
  }
}

function normalizeProductStatus(raw: string): ProductLifecycleStatus {
  const upper = raw.trim().toUpperCase()
  if (upper === 'ACTIVE') return 'ACTIVE'
  if (upper === 'DISCONTINUED') return 'DISCONTINUED'
  return 'DRAFT'
}

export function normalizeProductLifecycleItem(input: ProductLifecycleItemInput): NormalizedProductLifecycleItem {
  const shortRef = toShortEntityRef(input.id, 'PRD')
  const cleanSlug = redactRawUuids((input.slug ?? '').trim().toLowerCase(), 'PRD') || shortRef.toLowerCase()
  const cleanSku = redactRawUuids((input.sku ?? '').trim(), 'PRD')
  const cleanModel = redactRawUuids((input.modelNo ?? '').trim(), 'PRD') || '—'
  const cleanNameZh = redactRawUuids((input.nameZh ?? '').trim(), 'PRD') || shortRef
  const cleanNameEn = redactRawUuids((input.nameEn ?? '').trim(), 'PRD') || cleanNameZh
  const cleanCat = redactRawUuids((input.categoryLabel ?? '').trim(), 'CAT') || '—'
  const confirmToken = cleanSku.length > 0 ? cleanSku : cleanSlug

  return {
    rawId: input.id,
    shortRef,
    nameZh: cleanNameZh,
    nameEn: cleanNameEn,
    slug: cleanSlug,
    sku: cleanSku || shortRef,
    modelNo: cleanModel,
    categoryLabel: cleanCat,
    status: normalizeProductStatus(String(input.status ?? 'DRAFT')),
    linkedQuoteCount: Math.max(0, Math.trunc(Number(input.linkedQuoteCount) || 0)),
    activeInquiryCount: Math.max(0, Math.trunc(Number(input.activeInquiryCount) || 0)),
    confirmedFactCount: Math.max(0, Math.trunc(Number(input.confirmedFactCount) || 0)),
    confirmToken,
    updatedAtDisplay: formatIsoDateShort(input.updatedAtIso),
  }
}

export function evaluateProductLifecycleTransition(
  product: NormalizedProductLifecycleItem,
  action: ProductLifecycleAction,
): ProductLifecycleTransitionEvaluation {
  const hasActiveDependencies = product.linkedQuoteCount > 0 || product.activeInquiryCount > 0

  if (action === 'PUBLISH') {
    return {
      allowed: product.status !== 'ACTIVE',
      targetStatus: 'ACTIVE',
      isHighRisk: false,
      isIrreversible: false,
      requiresPhraseMatch: false,
      requiresImpactAck: false,
      hasActiveDependencies,
    }
  }

  if (action === 'UNPUBLISH') {
    return {
      allowed: product.status === 'ACTIVE',
      targetStatus: 'DRAFT',
      isHighRisk: false,
      isIrreversible: false,
      requiresPhraseMatch: false,
      requiresImpactAck: false,
      hasActiveDependencies,
    }
  }

  if (action === 'ARCHIVE') {
    return {
      allowed: product.status !== 'DISCONTINUED',
      targetStatus: 'DISCONTINUED',
      isHighRisk: true,
      isIrreversible: false,
      requiresPhraseMatch: true,
      requiresImpactAck: true,
      hasActiveDependencies,
    }
  }

  return {
    allowed: true,
    targetStatus: 'DELETED',
    isHighRisk: true,
    isIrreversible: true,
    requiresPhraseMatch: true,
    requiresImpactAck: true,
    hasActiveDependencies,
  }
}

export function validateProductLifecycleConfirmInput(params: {
  readonly product: NormalizedProductLifecycleItem | null
  readonly action: ProductLifecycleAction
  readonly typedPhrase: string
  readonly impactAcknowledged: boolean
}):
  | {
      readonly ok: true
      readonly targetStatus: ProductLifecycleStatus | 'DELETED'
    }
  | {
      readonly ok: false
      readonly errors: Partial<
        Record<'product' | 'transition' | 'phrase' | 'impactAck', 'PRODUCT_REQUIRED' | 'INVALID_TRANSITION' | 'PHRASE_MISMATCH' | 'IMPACT_ACK_REQUIRED'>
      >
    } {
  if (!params.product) {
    return { ok: false, errors: { product: 'PRODUCT_REQUIRED' } }
  }

  const evaluation = evaluateProductLifecycleTransition(params.product, params.action)
  if (!evaluation.allowed) {
    return { ok: false, errors: { transition: 'INVALID_TRANSITION' } }
  }

  const errors: Partial<Record<'phrase' | 'impactAck', 'PHRASE_MISMATCH' | 'IMPACT_ACK_REQUIRED'>> = {}
  if (evaluation.requiresPhraseMatch && params.typedPhrase.trim() !== params.product.confirmToken) {
    errors.phrase = 'PHRASE_MISMATCH'
  }
  if (evaluation.requiresImpactAck && !params.impactAcknowledged) {
    errors.impactAck = 'IMPACT_ACK_REQUIRED'
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors }
  }

  return {
    ok: true,
    targetStatus: evaluation.targetStatus,
  }
}

export function normalizeExportSpamProductSnapshot(input?: ExportSpamProductSnapshotInput | null): NormalizedExportSpamProductSnapshot {
  const inquiries = (input?.inquiries ?? []).map(normalizeSpamCandidateInquiry)
  const products = (input?.products ?? []).map(normalizeProductLifecycleItem)
  const categories: NormalizedProductCategoryOption[] = (input?.categories ?? []).map((cat) => ({
    rawId: cat.id,
    shortRef: toShortEntityRef(cat.id, 'CAT'),
    labelZh: redactRawUuids(cat.labelZh.trim(), 'CAT') || '未分类',
    labelEn: redactRawUuids(cat.labelEn.trim(), 'CAT') || 'Uncategorized',
  }))

  const defaultDatasets: readonly ExportDatasetSummaryInput[] = [
    {
      scope: 'CUSTOMERS_CONTACTS',
      recordCount: inquiries.length,
      piiFieldCount: 4,
      sampleEmail: inquiries[0]?.senderEmail ?? 'procurement@buyer-corp.example',
      samplePhone: '+49 170 4401920',
    },
    {
      scope: 'INQUIRIES_LEADS',
      recordCount: inquiries.length,
      piiFieldCount: 3,
      sampleEmail: inquiries[0]?.senderEmail ?? 'inquiry@industrial-client.example',
      samplePhone: '+41 44 5802911',
    },
    {
      scope: 'PRODUCTS_CATALOG',
      recordCount: products.length,
      piiFieldCount: 0,
    },
  ]

  const sourceDatasets = input?.datasets && input.datasets.length > 0 ? input.datasets : defaultDatasets

  return {
    exportAllowed: input?.exportAllowed ?? true,
    exportBackendConnected: input?.exportBackendConnected ?? true,
    spamBackendConnected: input?.spamBackendConnected ?? true,
    productDeleteConnected: input?.productDeleteConnected ?? true,
    datasets: sourceDatasets.map(normalizeExportDatasetSummary),
    inquiries,
    products,
    categories,
  }
}
