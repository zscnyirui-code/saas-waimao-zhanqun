// 企业品牌故事基线、贸易条款与收款方式、数字事实与待同步页面纯领域模型（无客户端指令，严守 RSC 边界与 Tokens v2 零硬编码色值）。

import { isSiteLocale } from '@platform/core'
import { z } from 'zod'

export type CompanyWorkbenchLocale = 'zh-CN' | 'en'

export const COMPANY_STORY_PRIMARY_LOCALES = ['zh-CN', 'en'] as const

export const INCOTERM_2020_CODES = ['FOB', 'CIF', 'EXW', 'DDP', 'FCA', 'CFR', 'CPT', 'CIP', 'DAP', 'DPU', 'FAS'] as const
export type Incoterm2020Code = (typeof INCOTERM_2020_CODES)[number]

export const PRESET_PAYMENT_METHODS = ['T/T', 'L/C', 'D/P', 'D/A', 'PayPal', 'Credit Card', 'Western Union'] as const

export const MOQ_UNIT_OPTIONS = ['pcs', 'sets', 'units', 'cartons', 'kg'] as const
export type MoqUnitOption = (typeof MOQ_UNIT_OPTIONS)[number]

export const COMPANY_NUMERIC_FACT_KEYS = ['founded_year', 'employee_count', 'factory_area_sqm', 'production_lines', 'annual_capacity'] as const
export type CompanyNumericFactKey = (typeof COMPANY_NUMERIC_FACT_KEYS)[number]

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SHA256_HEX_RE = /^[0-9a-f]{64}$/
const MAX_STORY_CHARS_PER_LOCALE = 12_000
const MAX_STORY_JSON_BYTES = 128 * 1024
const MAX_PAYMENT_METHODS = 32
const MAX_PAYMENT_METHOD_LABEL_LEN = 128

const ALLOWED_INCOTERMS_SET = new Set<string>(INCOTERM_2020_CODES)

export type CompanyHttpErrorKind = 'unauthenticated' | 'forbidden' | 'not_found' | 'conflict' | 'invalid_input' | 'external_unavailable'

export function classifyCompanyHttpError(status: number): CompanyHttpErrorKind {
  if (status === 401) return 'unauthenticated'
  if (status === 403) return 'forbidden'
  if (status === 404) return 'not_found'
  if (status === 409) return 'conflict'
  if (status === 400 || status === 413 || status === 415) return 'invalid_input'
  return 'external_unavailable'
}

function hasDisallowedStoryControlChars(text: string, reviewed: boolean): boolean {
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    if (code === 0 || (code >= 0xd800 && code <= 0xdfff)) return true
    if (reviewed && ((code < 32 && code !== 9 && code !== 10 && code !== 13) || (code >= 127 && code <= 159))) {
      return true
    }
  }
  return false
}

function isPrintableSingleLineLabel(text: string): boolean {
  if (text.length < 1 || text.length > MAX_PAYMENT_METHOD_LABEL_LEN || text.trim().length === 0) return false
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    if (code < 32 || (code >= 127 && code <= 159) || (code >= 0xd800 && code <= 0xdfff)) {
      return false
    }
  }
  return true
}

// ---------------------------------------------------------------- 1. 品牌故事基线与冲突合并

export interface StoryEditBaselineSnapshot {
  readonly expectedStory: Record<string, string>
  readonly expectedRevision: string
}

export function parseStoryEditBaselineResponse(raw: unknown): StoryEditBaselineSnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  if (typeof rec.expectedRevision !== 'string' || !UUID_RE.test(rec.expectedRevision)) return null
  if (!rec.expectedStory || typeof rec.expectedStory !== 'object' || Array.isArray(rec.expectedStory)) return null

  const expectedStory: Record<string, string> = {}
  for (const [locale, val] of Object.entries(rec.expectedStory as Record<string, unknown>)) {
    if (!isSiteLocale(locale) || typeof val !== 'string') return null
    if (hasDisallowedStoryControlChars(val, false)) return null
    expectedStory[locale] = val
  }

  return {
    expectedStory,
    expectedRevision: rec.expectedRevision.toLowerCase(),
  }
}

export interface StoryConfirmReceipt {
  readonly changed: boolean
  readonly revision: string
}

export function parseStoryConfirmResponse(raw: unknown): StoryConfirmReceipt | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  if (typeof rec.changed !== 'boolean') return null
  if (typeof rec.revision !== 'string' || !UUID_RE.test(rec.revision)) return null
  return {
    changed: rec.changed,
    revision: rec.revision.toLowerCase(),
  }
}

export function resolveEditableStoryLocales(expectedStory: Record<string, string>, draftStory: Record<string, string>): string[] {
  const ordered: string[] = [...COMPANY_STORY_PRIMARY_LOCALES]
  for (const key of [...Object.keys(expectedStory), ...Object.keys(draftStory)]) {
    if (isSiteLocale(key) && !ordered.includes(key)) {
      ordered.push(key)
    }
  }
  return ordered
}

export function createDraftFromExpectedStory(expectedStory: Record<string, string>): Record<string, string> {
  const next: Record<string, string> = {}
  for (const locale of COMPANY_STORY_PRIMARY_LOCALES) {
    next[locale] = expectedStory[locale] ?? ''
  }
  for (const [locale, text] of Object.entries(expectedStory)) {
    if (isSiteLocale(locale)) {
      next[locale] = text
    }
  }
  return next
}

export function isStoryDraftDirty(expectedStory: Record<string, string>, draftStory: Record<string, string>): boolean {
  const keys = new Set([...Object.keys(expectedStory), ...Object.keys(draftStory)])
  for (const key of keys) {
    const baseVal = expectedStory[key] ?? ''
    const draftVal = draftStory[key] ?? ''
    if (baseVal !== draftVal) return true
  }
  return false
}

export type StoryValidationErrorCode =
  | 'invalid_revision'
  | 'story_empty'
  | 'story_baseline_locale_empty'
  | 'story_too_long'
  | 'story_control_chars'
  | 'story_payload_too_large'

export type StoryConfirmValidationResult =
  | {
      readonly ok: true
      readonly payload: {
        readonly expectedStory: Record<string, string>
        readonly story: Record<string, string>
        readonly expectedRevision: string
      }
    }
  | {
      readonly ok: false
      readonly errorCode: StoryValidationErrorCode
      readonly offendingLocale?: string
    }

export function validateAndBuildStoryConfirmPayload(input: {
  expectedStory: Record<string, string>
  draftStory: Record<string, string>
  expectedRevision: string
}): StoryConfirmValidationResult {
  const { expectedStory, draftStory, expectedRevision } = input
  if (typeof expectedRevision !== 'string' || !UUID_RE.test(expectedRevision)) {
    return { ok: false, errorCode: 'invalid_revision' }
  }

  const story: Record<string, string> = {}

  // 绝不静默丢弃服务端基线已有的任何语种
  for (const baseLocale of Object.keys(expectedStory)) {
    if (!isSiteLocale(baseLocale)) continue
    const candidate = draftStory[baseLocale] ?? ''
    if (candidate.trim().length === 0) {
      return { ok: false, errorCode: 'story_baseline_locale_empty', offendingLocale: baseLocale }
    }
    if (candidate.length > MAX_STORY_CHARS_PER_LOCALE) {
      return { ok: false, errorCode: 'story_too_long', offendingLocale: baseLocale }
    }
    if (hasDisallowedStoryControlChars(candidate, true)) {
      return { ok: false, errorCode: 'story_control_chars', offendingLocale: baseLocale }
    }
    story[baseLocale] = candidate
  }

  for (const [locale, rawText] of Object.entries(draftStory)) {
    if (!isSiteLocale(locale) || Object.hasOwn(story, locale)) continue
    if (typeof rawText !== 'string' || rawText.trim().length === 0) continue
    if (rawText.length > MAX_STORY_CHARS_PER_LOCALE) {
      return { ok: false, errorCode: 'story_too_long', offendingLocale: locale }
    }
    if (hasDisallowedStoryControlChars(rawText, true)) {
      return { ok: false, errorCode: 'story_control_chars', offendingLocale: locale }
    }
    story[locale] = rawText
  }

  if (Object.keys(story).length === 0) {
    return { ok: false, errorCode: 'story_empty' }
  }

  const encodedBytes = new TextEncoder().encode(JSON.stringify(story)).byteLength
  if (encodedBytes > MAX_STORY_JSON_BYTES) {
    return { ok: false, errorCode: 'story_payload_too_large' }
  }

  return {
    ok: true,
    payload: {
      expectedStory: { ...expectedStory },
      story,
      expectedRevision: expectedRevision.toLowerCase(),
    },
  }
}

export function mergeStoryDraftOntoLatestBaseline(input: {
  previousExpectedStory: Record<string, string>
  currentDraftStory: Record<string, string>
  latestExpectedStory: Record<string, string>
  latestRevision: string
}): {
  readonly expectedStory: Record<string, string>
  readonly expectedRevision: string
  readonly draftStory: Record<string, string>
  readonly conflictingLocales: readonly string[]
} {
  const { previousExpectedStory, currentDraftStory, latestExpectedStory, latestRevision } = input
  const allLocales = new Set<string>([
    ...COMPANY_STORY_PRIMARY_LOCALES,
    ...Object.keys(previousExpectedStory),
    ...Object.keys(currentDraftStory),
    ...Object.keys(latestExpectedStory),
  ])

  const mergedDraft: Record<string, string> = {}
  const conflictingLocales: string[] = []

  for (const locale of allLocales) {
    if (!isSiteLocale(locale)) continue
    const prevBase = previousExpectedStory[locale] ?? ''
    const userDraft = currentDraftStory[locale] ?? ''
    const latestBase = latestExpectedStory[locale] ?? ''

    const userChanged = userDraft !== prevBase
    const serverChanged = latestBase !== prevBase

    if (userChanged) {
      // 若用户清空了服务端新增或既有语种，回退至服务端最新文本以免丢失语种
      if (userDraft.trim().length === 0 && latestBase.trim().length > 0) {
        mergedDraft[locale] = latestBase
      } else {
        mergedDraft[locale] = userDraft
        if (serverChanged && userDraft !== latestBase) {
          conflictingLocales.push(locale)
        }
      }
    } else {
      mergedDraft[locale] = latestBase
    }
  }

  // 移除既不在服务端最新基线也无草稿内容的非主语种空键
  for (const key of Object.keys(mergedDraft)) {
    const isPrimary = (COMPANY_STORY_PRIMARY_LOCALES as readonly string[]).includes(key)
    if (!isPrimary && !Object.hasOwn(latestExpectedStory, key) && (mergedDraft[key] ?? '').trim().length === 0) {
      delete mergedDraft[key]
    }
  }

  return {
    expectedStory: { ...latestExpectedStory },
    expectedRevision: latestRevision.toLowerCase(),
    draftStory: mergedDraft,
    conflictingLocales,
  }
}

// ---------------------------------------------------------------- 2. 贸易条款与收款方式

export interface StoredTradeTermsSnapshot {
  readonly hasProfile: boolean
  readonly incoterms: readonly Incoterm2020Code[]
  readonly ports: readonly string[]
  readonly expectedPaymentMethods: readonly string[] | null
  readonly paymentMethods: readonly string[]
  readonly samplePolicy: string | null
  readonly warranty: string | null
  readonly afterSales: string | null
}

const ALLOWED_TRADE_TERM_KEYS = new Set(['incoterms', 'ports', 'payment_methods', 'sample_policy', 'warranty', 'after_sales'])

export function parseTradeTermsResponse(raw: unknown): StoredTradeTermsSnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Object.hasOwn(raw, 'tradeTerms')) return null
  const tradeTerms = (raw as { tradeTerms: unknown }).tradeTerms
  if (tradeTerms === null) {
    return {
      hasProfile: false,
      incoterms: [],
      ports: [],
      expectedPaymentMethods: null,
      paymentMethods: [],
      samplePolicy: null,
      warranty: null,
      afterSales: null,
    }
  }
  if (typeof tradeTerms !== 'object' || Array.isArray(tradeTerms)) return null
  const rec = tradeTerms as Record<string, unknown>
  for (const key of Object.keys(rec)) {
    if (!ALLOWED_TRADE_TERM_KEYS.has(key)) return null
  }

  const incoterms: Incoterm2020Code[] = []
  if (Array.isArray(rec.incoterms)) {
    for (const code of rec.incoterms) {
      if (typeof code === 'string' && ALLOWED_INCOTERMS_SET.has(code) && !incoterms.includes(code as Incoterm2020Code)) {
        incoterms.push(code as Incoterm2020Code)
      }
    }
  }

  const ports: string[] = []
  if (Array.isArray(rec.ports)) {
    for (const port of rec.ports) {
      if (typeof port === 'string' && port.trim().length > 0) {
        ports.push(port.trim())
      }
    }
  }

  let expectedPaymentMethods: string[] | null = null
  let paymentMethods: string[] = []
  if (Object.hasOwn(rec, 'payment_methods')) {
    if (rec.payment_methods === null) {
      expectedPaymentMethods = null
      paymentMethods = []
    } else if (Array.isArray(rec.payment_methods) && rec.payment_methods.every((item): item is string => typeof item === 'string')) {
      expectedPaymentMethods = [...rec.payment_methods]
      paymentMethods = [...new Set(rec.payment_methods.filter((item) => item.trim().length > 0))]
    } else {
      return null
    }
  }

  const readOptionalPolicy = (val: unknown): string | null => (typeof val === 'string' && val.trim().length > 0 ? val.trim() : null)

  return {
    hasProfile: true,
    incoterms,
    ports,
    expectedPaymentMethods,
    paymentMethods,
    samplePolicy: readOptionalPolicy(rec.sample_policy),
    warranty: readOptionalPolicy(rec.warranty),
    afterSales: readOptionalPolicy(rec.after_sales),
  }
}

export interface IncotermsVersionedSnapshot {
  readonly incoterms: readonly Incoterm2020Code[]
  readonly revision: string
}

export function parseIncotermsSnapshotResponse(raw: unknown): IncotermsVersionedSnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  if (typeof rec.revision !== 'string' || !SHA256_HEX_RE.test(rec.revision)) return null
  if (!Array.isArray(rec.incoterms)) return null
  const list: Incoterm2020Code[] = []
  for (const item of rec.incoterms) {
    if (typeof item !== 'string' || !ALLOWED_INCOTERMS_SET.has(item) || list.includes(item as Incoterm2020Code)) {
      return null
    }
    list.push(item as Incoterm2020Code)
  }
  return { incoterms: list, revision: rec.revision }
}

export interface PaymentMethodsPutReceipt {
  readonly paymentMethods: readonly string[] | null
  readonly changed: boolean
}

export function parsePaymentMethodsPutResponse(raw: unknown): PaymentMethodsPutReceipt | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  if (typeof rec.changed !== 'boolean') return null
  if (rec.paymentMethods !== null && (!Array.isArray(rec.paymentMethods) || !rec.paymentMethods.every((s): s is string => typeof s === 'string'))) {
    return null
  }
  return {
    paymentMethods: rec.paymentMethods === null ? null : [...rec.paymentMethods],
    changed: rec.changed,
  }
}

export type TradeTermsFieldKey = 'incoterms' | 'moq' | 'moqUnit' | 'leadTimeDays' | 'paymentMethods'
export type TradeTermsFieldErrorCode =
  | 'incoterms_required'
  | 'incoterms_invalid'
  | 'moq_invalid'
  | 'moq_unit_invalid'
  | 'lead_time_invalid'
  | 'payment_methods_required'
  | 'payment_methods_too_many'
  | 'payment_method_invalid'

export interface TradeTermsValidationResult {
  readonly valid: boolean
  readonly errors: Partial<Record<TradeTermsFieldKey, TradeTermsFieldErrorCode>>
  readonly normalized: {
    readonly incoterms: Incoterm2020Code[]
    readonly moq: number | null
    readonly moqUnit: string
    readonly leadTimeDays: number | null
    readonly paymentMethods: string[]
  }
}

const POSITIVE_INT_RE = /^[1-9]\d*$/

export function validateTradeTermsForm(input: {
  incoterms: readonly string[]
  moqText: string
  moqUnit: string
  leadTimeDaysText: string
  paymentMethods: readonly string[]
}): TradeTermsValidationResult {
  const errors: Partial<Record<TradeTermsFieldKey, TradeTermsFieldErrorCode>> = {}

  const normalizedIncoterms: Incoterm2020Code[] = []
  if (input.incoterms.length === 0) {
    errors.incoterms = 'incoterms_required'
  } else {
    const seen = new Set<string>()
    for (const code of input.incoterms) {
      if (!ALLOWED_INCOTERMS_SET.has(code) || seen.has(code)) {
        errors.incoterms = 'incoterms_invalid'
        break
      }
      seen.add(code)
      normalizedIncoterms.push(code as Incoterm2020Code)
    }
  }

  let parsedMoq: number | null = null
  const trimmedMoq = input.moqText.trim()
  if (trimmedMoq.length > 0) {
    if (!POSITIVE_INT_RE.test(trimmedMoq)) {
      errors.moq = 'moq_invalid'
    } else {
      const n = Number(trimmedMoq)
      if (!Number.isSafeInteger(n) || n < 1 || n > 10_000_000) {
        errors.moq = 'moq_invalid'
      } else {
        parsedMoq = n
      }
    }
  }

  const trimmedUnit = input.moqUnit.trim()
  if (trimmedUnit.length === 0 || trimmedUnit.length > 24) {
    errors.moqUnit = 'moq_unit_invalid'
  }

  let parsedLeadTime: number | null = null
  const trimmedLead = input.leadTimeDaysText.trim()
  if (trimmedLead.length > 0) {
    if (!POSITIVE_INT_RE.test(trimmedLead)) {
      errors.leadTimeDays = 'lead_time_invalid'
    } else {
      const days = Number(trimmedLead)
      if (!Number.isSafeInteger(days) || days < 1 || days > 365) {
        errors.leadTimeDays = 'lead_time_invalid'
      } else {
        parsedLeadTime = days
      }
    }
  }

  const normalizedPaymentMethods: string[] = []
  if (input.paymentMethods.length === 0) {
    errors.paymentMethods = 'payment_methods_required'
  } else if (input.paymentMethods.length > MAX_PAYMENT_METHODS) {
    errors.paymentMethods = 'payment_methods_too_many'
  } else {
    const seen = new Set<string>()
    for (const item of input.paymentMethods) {
      if (!isPrintableSingleLineLabel(item) || seen.has(item)) {
        errors.paymentMethods = 'payment_method_invalid'
        break
      }
      seen.add(item)
      normalizedPaymentMethods.push(item)
    }
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    normalized: {
      incoterms: normalizedIncoterms,
      moq: parsedMoq,
      moqUnit: trimmedUnit,
      leadTimeDays: parsedLeadTime,
      paymentMethods: normalizedPaymentMethods,
    },
  }
}

export type CustomPaymentMethodValidationResult =
  | { readonly ok: true; readonly label: string }
  | { readonly ok: false; readonly errorCode: 'empty' | 'invalid' | 'duplicate' | 'limit_reached' }

export function validateCustomPaymentMethod(candidate: string, existing: readonly string[]): CustomPaymentMethodValidationResult {
  const trimmed = candidate.trim()
  if (trimmed.length === 0) return { ok: false, errorCode: 'empty' }
  if (!isPrintableSingleLineLabel(trimmed)) return { ok: false, errorCode: 'invalid' }
  if (existing.some((item) => item.toLowerCase() === trimmed.toLowerCase())) {
    return { ok: false, errorCode: 'duplicate' }
  }
  if (existing.length >= MAX_PAYMENT_METHODS) {
    return { ok: false, errorCode: 'limit_reached' }
  }
  return { ok: true, label: trimmed }
}

export function buildPaymentMethodsPutPayload(input: { expectedPaymentMethods: readonly string[] | null; paymentMethods: readonly string[] | null }): {
  readonly expectedPaymentMethods: string[] | null
  readonly paymentMethods: string[] | null
} {
  return {
    expectedPaymentMethods: input.expectedPaymentMethods === null ? null : [...input.expectedPaymentMethods],
    paymentMethods: input.paymentMethods === null ? null : [...input.paymentMethods],
  }
}

// ---------------------------------------------------------------- 3. 企业数字事实、认证资质与待同步页面

export interface ConfirmedCompanyNumericFact {
  readonly n: number
  readonly unit?: string
}

export type CompanyNumericFactsMap = Partial<Record<CompanyNumericFactKey, ConfirmedCompanyNumericFact>>

const numericFactItemSchema = z.object({
  t: z.literal('number'),
  n: z.number().finite(),
  unit: z.string().optional(),
})

const numericFactsEnvelopeSchema = z.object({
  numericFacts: z.record(z.string(), numericFactItemSchema),
})

export function parseNumericFactsResponse(raw: unknown): CompanyNumericFactsMap | null {
  const parsed = numericFactsEnvelopeSchema.safeParse(raw)
  if (!parsed.success) return null
  const result: Partial<Record<CompanyNumericFactKey, ConfirmedCompanyNumericFact>> = {}
  for (const key of COMPANY_NUMERIC_FACT_KEYS) {
    const entry = parsed.data.numericFacts[key]
    if (entry) {
      result[key] = { n: entry.n, unit: entry.unit }
    }
  }
  return result
}

export function formatCompanyNumericFact(key: CompanyNumericFactKey, fact: ConfirmedCompanyNumericFact, locale: CompanyWorkbenchLocale): string {
  const numText = key === 'founded_year' ? String(Math.trunc(fact.n)) : new Intl.NumberFormat(locale).format(fact.n)
  return fact.unit ? `${numText} ${fact.unit}` : numText
}

export interface ConfirmedCertificationBadge {
  readonly label: string
  readonly validUntil: string | null
}

const companyFactRowSchema = z.object({
  subjectType: z.string(),
  attributeKey: z.string(),
  valueDisplay: z.string(),
  effectiveStatus: z.string(),
  validUntil: z.string().nullable().optional(),
})

const companyFactsSnapshotSchema = z.object({
  items: z.array(companyFactRowSchema),
})

const CERTIFICATION_ATTR_RE = /(?:^|_)(?:cert|certification|certifications|iso|ce|rohs|ul|fda|qualification|standard)(?:_|$|[0-9])/i

export function extractConfirmedCompanyCertifications(raw: unknown): ConfirmedCertificationBadge[] {
  const parsed = companyFactsSnapshotSchema.safeParse(raw)
  if (!parsed.success) return []
  const badges: ConfirmedCertificationBadge[] = []
  const seen = new Set<string>()
  for (const row of parsed.data.items) {
    if (row.subjectType !== 'COMPANY' || row.effectiveStatus !== 'confirmed') continue
    if (!CERTIFICATION_ATTR_RE.test(row.attributeKey)) continue
    const label = row.valueDisplay.trim()
    if (!label || seen.has(label)) continue
    seen.add(label)
    badges.push({ label, validUntil: row.validUntil ?? null })
  }
  return badges
}

export interface CompanyTermFact {
  readonly n: number
  readonly unit: string
}

export interface CompanyTermFacts {
  readonly moq?: CompanyTermFact
  readonly leadTimeDays?: CompanyTermFact
}

/** MOQ and lead time live in the fact ledger. Rows arrive newest first; only pending or confirmed ones prefill the form. */
export function extractCompanyTermFacts(raw: unknown): CompanyTermFacts {
  const parsed = companyFactsSnapshotSchema.safeParse(raw)
  if (!parsed.success) return {}
  const latest = (attributeKey: string): CompanyTermFact | undefined => {
    const row = parsed.data.items.find(
      (item) =>
        item.subjectType === 'COMPANY' && item.attributeKey === attributeKey && (item.effectiveStatus === 'pending' || item.effectiveStatus === 'confirmed'),
    )
    const match = row?.valueDisplay.match(/^(\d+)(?: (\S+))?$/)
    return match ? { n: Number(match[1]), unit: match[2] ?? '' } : undefined
  }
  const moq = latest('moq')
  const leadTimeDays = latest('lead_time_days')
  return { ...(moq ? { moq } : {}), ...(leadTimeDays ? { leadTimeDays } : {}) }
}

export interface SafePendingSyncPageView {
  readonly route: string
  readonly draftVersion: number
}

export interface PendingSyncPagesBatch {
  readonly pages: readonly SafePendingSyncPageView[]
  readonly nextCursor: string | null
}

export function parsePendingSyncPagesResponse(raw: unknown): PendingSyncPagesBatch | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  if (!Array.isArray(rec.pages)) return null
  if (rec.nextCursor !== null && (typeof rec.nextCursor !== 'string' || !UUID_RE.test(rec.nextCursor))) {
    return null
  }

  const pages: SafePendingSyncPageView[] = []
  for (const item of rec.pages) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null
    const row = item as Record<string, unknown>
    if (typeof row.pageId !== 'string' || !UUID_RE.test(row.pageId)) return null
    if (typeof row.siteId !== 'string' || !UUID_RE.test(row.siteId)) return null
    if (typeof row.route !== 'string' || !row.route.startsWith('/') || row.route.length > 512) return null
    if (typeof row.draftVersion !== 'number' || !Number.isInteger(row.draftVersion) || row.draftVersion < 1) return null
    // 严格剥离 pageId / siteId，仅向视图层传递路由路径与草稿版本号
    pages.push({
      route: row.route,
      draftVersion: row.draftVersion,
    })
  }

  return {
    pages,
    nextCursor: typeof rec.nextCursor === 'string' ? rec.nextCursor : null,
  }
}
