// 纯同构询价表单字段设计器领域模型：可见度切换、邮箱必填锁定、三语标签校验、买家站编译字段裁剪与 UUID 脱敏。
// 严禁声明客户端指令或引入 Node 专属模块，确保前后端与测试环境行为一致。

import type { SiteLocale } from '@platform/core'

export type AdminUiLocale = 'zh-CN' | 'en'

export type BuyerFormLocale = 'en' | 'zh-CN' | 'zh-TW'

export type InquiryFieldVisibility = 'required' | 'optional' | 'hidden'

export type InquiryFieldInputKind = 'email' | 'text' | 'tel' | 'textarea' | 'file'

export type DesignerFieldKey = 'email' | 'name' | 'company' | 'country' | 'phone' | 'quantity' | 'message' | 'attachment'

export type DesignerRefPrefix = 'SITE' | 'ORG' | 'FRM' | 'REF'

export type TrilingualFieldLabels = Readonly<Record<BuyerFormLocale, string>>

export interface InquiryDesignerField {
  readonly key: DesignerFieldKey
  readonly visibility: InquiryFieldVisibility
  readonly lockedRequired: boolean
  readonly inputKind: InquiryFieldInputKind
  readonly labels: TrilingualFieldLabels
}

export interface CompiledBuyerFormField {
  readonly key: DesignerFieldKey
  readonly visibility: 'required' | 'optional'
  readonly required: boolean
  readonly inputKind: InquiryFieldInputKind
  readonly labels: TrilingualFieldLabels
  readonly activeLabel: string
}

export interface FormDesignerSiteSummary {
  readonly siteShortRef: string
  readonly workspaceShortRef: string
  readonly scopeKey: string
  readonly hasSite: boolean
}

export type FormDesignerLoadStatus = 'ready' | 'unconnected' | 'forbidden' | 'unauthenticated' | 'load_error'

export interface FormDesignerLoadSnapshot {
  readonly status: FormDesignerLoadStatus
  readonly canEdit: boolean
  readonly fields: readonly InquiryDesignerField[]
  readonly updatedAtIso: string | null
  readonly errorDetail: string | null
}

export type FieldValidationIssueCode = 'EMAIL_MUST_BE_REQUIRED' | 'LABEL_REQUIRED' | 'LABEL_UNSAFE_TEXT'

export interface FieldValidationIssue {
  readonly fieldKey: DesignerFieldKey
  readonly locale?: BuyerFormLocale
  readonly code: FieldValidationIssueCode
}

export interface FormDesignerValidationResult {
  readonly canSave: boolean
  readonly issues: readonly FieldValidationIssue[]
}

export type VisibilityTransitionResult =
  | { readonly ok: true; readonly fields: readonly InquiryDesignerField[] }
  | { readonly ok: false; readonly reason: 'EMAIL_LOCKED_REQUIRED'; readonly fields: readonly InquiryDesignerField[] }

export type ExtraInquiryFieldKey = 'company' | 'phone' | 'country' | 'quantity' | 'attachment'

export interface InquiryFieldsSavePayload {
  readonly fields: readonly {
    readonly key: DesignerFieldKey
    readonly visibility: InquiryFieldVisibility
    readonly required: boolean
    readonly labels: TrilingualFieldLabels
  }[]
  readonly compiledFields: readonly CompiledBuyerFormField[]
  readonly extraFields: readonly ExtraInquiryFieldKey[]
  readonly baseUpdatedAt?: string
}

export type FormDesignerSaveOutcome =
  | {
      readonly status: 'saved'
      readonly fields: readonly InquiryDesignerField[]
      readonly updatedAtIso: string | null
      readonly receiptRef: string | null
    }
  | { readonly status: 'forbidden'; readonly errorDetail: string | null }
  | { readonly status: 'unconnected'; readonly errorDetail: string | null }
  | { readonly status: 'validation_error'; readonly errorDetail: string | null }
  | { readonly status: 'save_error'; readonly errorDetail: string | null }

export const BUYER_FORM_LOCALES: readonly BuyerFormLocale[] = ['en', 'zh-CN', 'zh-TW'] as const

export const INQUIRY_FIELD_VISIBILITIES: readonly InquiryFieldVisibility[] = ['required', 'optional', 'hidden'] as const

export const DESIGNER_FIELD_KEYS: readonly DesignerFieldKey[] = ['email', 'name', 'company', 'country', 'phone', 'quantity', 'message', 'attachment'] as const

const EXTRA_FIELD_KEY_SET = new Set<string>(['company', 'phone', 'country', 'quantity', 'attachment'])
const DESIGNER_FIELD_KEY_SET = new Set<string>(DESIGNER_FIELD_KEYS)

export const FORM_DESIGNER_API_ENDPOINTS = {
  getInquiryFormFields: (siteId: string, locale: SiteLocale = 'zh-CN') =>
    `/api/merchant/sites/${encodeURIComponent(siteId)}/inquiry-form-fields?locale=${encodeURIComponent(locale)}`,
  putInquiryFormFields: (siteId: string) => `/api/merchant/sites/${encodeURIComponent(siteId)}/inquiry-form-fields`,
} as const

const MAX_LABEL_LENGTH = 80
const UUID_SINGLE_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const UUID_EXACT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const SURROGATE_RE = /[\uD800-\uDFFF]/u
// biome-ignore lint/suspicious/noControlCharactersInRegex: 拦截控制字符、HTML 尖括号与双向覆盖控制符
const UNSAFE_LABEL_RE = /[<>]|[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/u

const DEFAULT_FIELD_SPECS: readonly InquiryDesignerField[] = [
  {
    key: 'email',
    visibility: 'required',
    lockedRequired: true,
    inputKind: 'email',
    labels: {
      en: 'Business Email',
      'zh-CN': '商务邮箱',
      'zh-TW': '商務信箱',
    },
  },
  {
    key: 'name',
    visibility: 'required',
    lockedRequired: false,
    inputKind: 'text',
    labels: {
      en: 'Contact Name',
      'zh-CN': '联系人姓名',
      'zh-TW': '聯絡人姓名',
    },
  },
  {
    key: 'company',
    visibility: 'optional',
    lockedRequired: false,
    inputKind: 'text',
    labels: {
      en: 'Company Name',
      'zh-CN': '公司名称',
      'zh-TW': '公司名稱',
    },
  },
  {
    key: 'country',
    visibility: 'optional',
    lockedRequired: false,
    inputKind: 'text',
    labels: {
      en: 'Country or Region',
      'zh-CN': '国家或地区',
      'zh-TW': '國家或地區',
    },
  },
  {
    key: 'phone',
    visibility: 'optional',
    lockedRequired: false,
    inputKind: 'tel',
    labels: {
      en: 'Phone or Instant Messenger',
      'zh-CN': '电话或即时通讯',
      'zh-TW': '電話或即時通訊',
    },
  },
  {
    key: 'quantity',
    visibility: 'optional',
    lockedRequired: false,
    inputKind: 'text',
    labels: {
      en: 'Target Order Quantity',
      'zh-CN': '预计采购数量',
      'zh-TW': '預計採購數量',
    },
  },
  {
    key: 'message',
    visibility: 'required',
    lockedRequired: false,
    inputKind: 'textarea',
    labels: {
      en: 'Inquiry Details & Specifications',
      'zh-CN': '询盘需求与规格备注',
      'zh-TW': '詢盤需求與規格備註',
    },
  },
  {
    key: 'attachment',
    visibility: 'hidden',
    lockedRequired: false,
    inputKind: 'file',
    labels: {
      en: 'Files (drawings, photos)',
      'zh-CN': '文件（图纸、照片）',
      'zh-TW': '檔案（圖紙、照片）',
    },
  },
] as const

const DEFAULT_SPEC_BY_KEY: Readonly<Record<DesignerFieldKey, InquiryDesignerField>> = {
  email: DEFAULT_FIELD_SPECS[0] as InquiryDesignerField,
  name: DEFAULT_FIELD_SPECS[1] as InquiryDesignerField,
  company: DEFAULT_FIELD_SPECS[2] as InquiryDesignerField,
  country: DEFAULT_FIELD_SPECS[3] as InquiryDesignerField,
  phone: DEFAULT_FIELD_SPECS[4] as InquiryDesignerField,
  quantity: DEFAULT_FIELD_SPECS[5] as InquiryDesignerField,
  message: DEFAULT_FIELD_SPECS[6] as InquiryDesignerField,
  attachment: DEFAULT_FIELD_SPECS[7] as InquiryDesignerField,
}

/** A buyer without a drawing must still be able to ask, so the file field is never required. */
const neverRequired = (key: DesignerFieldKey, visibility: InquiryFieldVisibility): InquiryFieldVisibility =>
  key === 'attachment' && visibility === 'required' ? 'optional' : visibility

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function fnv1aHex8(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).toUpperCase().padStart(8, '0')
}

export function containsRawUuid(value: string): boolean {
  if (typeof value !== 'string') return false
  return UUID_SINGLE_RE.test(value)
}

export function toShortDesignerRef(rawId: string, prefix: DesignerRefPrefix = 'SITE'): string {
  const trimmed = String(rawId ?? '').trim()
  if (!trimmed) return `${prefix}-00000000`
  if (UUID_EXACT_RE.test(trimmed)) {
    const head = trimmed.slice(0, 4).toUpperCase()
    const tail = trimmed.slice(-4).toUpperCase()
    return `${prefix}-${head}${tail}`
  }
  const cleaned = trimmed.replace(UUID_GLOBAL_RE, (matched) => fnv1aHex8(matched))
  const alphaNum = cleaned.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
  if (alphaNum.length >= 6 && alphaNum.length <= 12) {
    return `${prefix}-${alphaNum}`
  }
  return `${prefix}-${fnv1aHex8(trimmed)}`
}

export function redactRawUuids(value: string, prefix: DesignerRefPrefix = 'REF'): string {
  if (typeof value !== 'string' || !value) return ''
  return value.replace(UUID_GLOBAL_RE, (matched) => toShortDesignerRef(matched, prefix))
}

export function buildFormDesignerSiteSummary(input: {
  readonly rawTenantId: string
  readonly rawSiteId: string | null
  readonly locale?: AdminUiLocale
}): FormDesignerSiteSummary {
  const workspaceShortRef = toShortDesignerRef(input.rawTenantId, 'ORG')
  const hasSite = typeof input.rawSiteId === 'string' && input.rawSiteId.trim().length > 0
  const siteShortRef = hasSite && input.rawSiteId ? toShortDesignerRef(input.rawSiteId, 'SITE') : ''
  const scopeSeed = `${input.rawTenantId}|${input.rawSiteId ?? 'none'}|${input.locale ?? 'zh-CN'}`
  return {
    siteShortRef,
    workspaceShortRef,
    scopeKey: `fd-${fnv1aHex8(scopeSeed).toLowerCase()}`,
    hasSite,
  }
}

export function createDefaultInquiryDesignerFields(): readonly InquiryDesignerField[] {
  return DEFAULT_FIELD_SPECS.map((spec) => ({
    key: spec.key,
    visibility: spec.lockedRequired ? 'required' : spec.visibility,
    lockedRequired: spec.lockedRequired,
    inputKind: spec.inputKind,
    labels: { ...spec.labels },
  }))
}

export function isLockedRequiredField(fieldKey: string): boolean {
  return fieldKey === 'email'
}

export function setInquiryFieldVisibility(
  fields: readonly InquiryDesignerField[],
  fieldKey: DesignerFieldKey,
  nextVisibility: InquiryFieldVisibility,
): VisibilityTransitionResult {
  if (isLockedRequiredField(fieldKey) && nextVisibility !== 'required') {
    const enforced = fields.map((field) => (field.key === 'email' ? { ...field, visibility: 'required' as const, lockedRequired: true } : field))
    return {
      ok: false,
      reason: 'EMAIL_LOCKED_REQUIRED',
      fields: enforced,
    }
  }

  const updated = fields.map((field) => {
    if (field.key === 'email') {
      return { ...field, visibility: 'required' as const, lockedRequired: true }
    }
    if (field.key !== fieldKey) return field
    return {
      ...field,
      visibility: neverRequired(field.key, nextVisibility),
    }
  })

  return { ok: true, fields: updated }
}

export function updateInquiryFieldLabel(
  fields: readonly InquiryDesignerField[],
  fieldKey: DesignerFieldKey,
  locale: BuyerFormLocale,
  nextLabel: string,
): readonly InquiryDesignerField[] {
  const sanitized = redactRawUuids(nextLabel)
  return fields.map((field) => {
    if (field.key !== fieldKey) return field
    return {
      ...field,
      labels: {
        ...field.labels,
        [locale]: sanitized,
      },
    }
  })
}

export function isUnsafeFieldLabelText(raw: string): boolean {
  const trimmed = raw.trim()
  if (trimmed.length > MAX_LABEL_LENGTH) return true
  return SURROGATE_RE.test(raw) || UNSAFE_LABEL_RE.test(raw)
}

export function validateInquiryFormDesignerDraft(fields: readonly InquiryDesignerField[]): FormDesignerValidationResult {
  const issues: FieldValidationIssue[] = []
  const emailField = fields.find((f) => f.key === 'email')
  if (emailField?.visibility !== 'required') {
    issues.push({ fieldKey: 'email', code: 'EMAIL_MUST_BE_REQUIRED' })
  }

  for (const field of fields) {
    const effectiveVisibility: InquiryFieldVisibility = field.key === 'email' ? 'required' : field.visibility
    if (effectiveVisibility === 'hidden') continue

    for (const loc of BUYER_FORM_LOCALES) {
      const rawLabel = field.labels[loc] ?? ''
      const trimmed = rawLabel.trim()
      if (trimmed.length === 0) {
        issues.push({ fieldKey: field.key, locale: loc, code: 'LABEL_REQUIRED' })
      } else if (isUnsafeFieldLabelText(rawLabel)) {
        issues.push({ fieldKey: field.key, locale: loc, code: 'LABEL_UNSAFE_TEXT' })
      }
    }
  }

  return {
    canSave: issues.length === 0,
    issues,
  }
}

export function buildCompiledBuyerFormFields(fields: readonly InquiryDesignerField[], activeLocale: BuyerFormLocale = 'en'): readonly CompiledBuyerFormField[] {
  const compiled: CompiledBuyerFormField[] = []
  const hasEmail = fields.some((f) => f.key === 'email')
  const sourceFields = hasEmail ? fields : [DEFAULT_SPEC_BY_KEY.email, ...fields]

  for (const field of sourceFields) {
    const effectiveVisibility: InquiryFieldVisibility = field.key === 'email' ? 'required' : field.visibility
    if (effectiveVisibility === 'hidden') {
      continue
    }

    const fallbackSpec = DEFAULT_SPEC_BY_KEY[field.key]
    const cleanLabels: TrilingualFieldLabels = {
      en: redactRawUuids(field.labels.en.trim()) || fallbackSpec.labels.en,
      'zh-CN': redactRawUuids(field.labels['zh-CN'].trim()) || fallbackSpec.labels['zh-CN'],
      'zh-TW': redactRawUuids(field.labels['zh-TW'].trim()) || fallbackSpec.labels['zh-TW'],
    }

    compiled.push({
      key: field.key,
      visibility: effectiveVisibility,
      required: effectiveVisibility === 'required',
      inputKind: field.inputKind,
      labels: cleanLabels,
      activeLabel: cleanLabels[activeLocale],
    })
  }

  return compiled
}

export function buildInquiryFieldsSavePayload(fields: readonly InquiryDesignerField[], baseUpdatedAt?: string | null): InquiryFieldsSavePayload {
  const normalizedFields = fields.map((field) => {
    const visibility: InquiryFieldVisibility = field.key === 'email' ? 'required' : field.visibility
    return {
      key: field.key,
      visibility,
      required: visibility === 'required',
      labels: {
        en: redactRawUuids(field.labels.en.trim()),
        'zh-CN': redactRawUuids(field.labels['zh-CN'].trim()),
        'zh-TW': redactRawUuids(field.labels['zh-TW'].trim()),
      },
    }
  })

  const compiledFields = buildCompiledBuyerFormFields(fields, 'en')
  const extraFields: ExtraInquiryFieldKey[] = []
  for (const compiled of compiledFields) {
    if (EXTRA_FIELD_KEY_SET.has(compiled.key)) {
      extraFields.push(compiled.key as ExtraInquiryFieldKey)
    }
  }

  return {
    fields: normalizedFields,
    compiledFields,
    extraFields,
    ...(typeof baseUpdatedAt === 'string' && baseUpdatedAt.trim().length > 0 ? { baseUpdatedAt: baseUpdatedAt.trim() } : {}),
  }
}

function parseFieldEntry(raw: unknown): InquiryDesignerField | null {
  if (!isPlainRecord(raw) || typeof raw.key !== 'string' || !DESIGNER_FIELD_KEY_SET.has(raw.key)) {
    return null
  }
  const key = raw.key as DesignerFieldKey
  const spec = DEFAULT_SPEC_BY_KEY[key]
  const lockedRequired = isLockedRequiredField(key)

  let visibility: InquiryFieldVisibility = spec.visibility
  if (lockedRequired) {
    visibility = 'required'
  } else if (raw.visibility === 'required' || raw.visibility === 'optional' || raw.visibility === 'hidden') {
    visibility = raw.visibility
  } else if (raw.hidden === true) {
    visibility = 'hidden'
  } else if (typeof raw.required === 'boolean') {
    visibility = raw.required ? 'required' : 'optional'
  }

  const rawLabels = isPlainRecord(raw.labels) ? raw.labels : null
  const labelEn = typeof rawLabels?.en === 'string' ? rawLabels.en : typeof raw.labelEn === 'string' ? raw.labelEn : spec.labels.en
  const labelZhCn = typeof rawLabels?.['zh-CN'] === 'string' ? rawLabels['zh-CN'] : typeof raw.labelZh === 'string' ? raw.labelZh : spec.labels['zh-CN']
  const labelZhTw = typeof rawLabels?.['zh-TW'] === 'string' ? rawLabels['zh-TW'] : typeof raw.labelZhTw === 'string' ? raw.labelZhTw : spec.labels['zh-TW']

  return {
    key,
    visibility: neverRequired(key, visibility),
    lockedRequired,
    inputKind: spec.inputKind,
    labels: {
      en: redactRawUuids(labelEn),
      'zh-CN': redactRawUuids(labelZhCn),
      'zh-TW': redactRawUuids(labelZhTw),
    },
  }
}

function normalizeFieldListFromPayload(payload: Record<string, unknown>): readonly InquiryDesignerField[] {
  const directFields = Array.isArray(payload.fields)
    ? payload.fields
    : isPlainRecord(payload.inquiryForm) && Array.isArray(payload.inquiryForm.fields)
      ? payload.inquiryForm.fields
      : null

  if (directFields && directFields.length > 0) {
    const byKey = new Map<DesignerFieldKey, InquiryDesignerField>()
    for (const item of directFields) {
      const parsed = parseFieldEntry(item)
      if (parsed && !byKey.has(parsed.key)) {
        byKey.set(parsed.key, parsed)
      }
    }
    if (byKey.size > 0) {
      return DESIGNER_FIELD_KEYS.map((key) => {
        const found = byKey.get(key)
        if (found) return found
        const fallback = DEFAULT_SPEC_BY_KEY[key]
        return {
          ...fallback,
          visibility: fallback.lockedRequired ? 'required' : 'hidden',
          labels: { ...fallback.labels },
        }
      })
    }
  }

  // 兼容既有站点草稿盘点结构 { pages: [{ forms: [{ extraFields: [...] }] }] }
  if (Array.isArray(payload.pages)) {
    const discoveredExtras = new Set<string>()
    let hasScannedForms = false
    for (const page of payload.pages) {
      if (!isPlainRecord(page) || !Array.isArray(page.forms)) continue
      for (const form of page.forms) {
        if (!isPlainRecord(form) || !Array.isArray(form.extraFields)) continue
        hasScannedForms = true
        for (const extra of form.extraFields) {
          if (typeof extra === 'string') discoveredExtras.add(extra)
        }
      }
    }
    if (hasScannedForms) {
      return createDefaultInquiryDesignerFields().map((field) => {
        if (EXTRA_FIELD_KEY_SET.has(field.key)) {
          return {
            ...field,
            visibility: discoveredExtras.has(field.key) ? 'optional' : 'hidden',
          }
        }
        return field
      })
    }
  }

  return createDefaultInquiryDesignerFields()
}

function extractSafeErrorDetail(payload: unknown): string | null {
  if (!isPlainRecord(payload)) return null
  const candidate = typeof payload.message === 'string' ? payload.message : typeof payload.error === 'string' ? payload.error : null
  if (!candidate) return null
  const clean = redactRawUuids(candidate.trim())
  return clean.length > 0 ? clean.slice(0, 160) : null
}

function resolveCanEditFlag(payload: Record<string, unknown>): boolean {
  if (payload.canEdit === false || payload.readOnly === true) return false
  const role = typeof payload.actorRole === 'string' ? payload.actorRole.toLowerCase() : typeof payload.role === 'string' ? payload.role.toLowerCase() : ''
  if (role === 'viewer' || role === 'readonly' || role === 'read_only' || role === 'finance' || role === 'sales') {
    return false
  }
  return true
}

export function normalizeInquiryFieldsLoadResponse(httpStatus: number, payload: unknown): FormDesignerLoadSnapshot {
  if (httpStatus === 401) {
    return {
      status: 'unauthenticated',
      canEdit: false,
      fields: [],
      updatedAtIso: null,
      errorDetail: null,
    }
  }

  if (httpStatus === 403) {
    return {
      status: 'forbidden',
      canEdit: false,
      fields: [],
      updatedAtIso: null,
      errorDetail: extractSafeErrorDetail(payload),
    }
  }

  if (httpStatus === 404 || httpStatus === 501 || httpStatus === 503) {
    return {
      status: 'unconnected',
      canEdit: false,
      fields: [],
      updatedAtIso: null,
      errorDetail: null,
    }
  }

  if (httpStatus !== 200 || !isPlainRecord(payload)) {
    return {
      status: 'load_error',
      canEdit: false,
      fields: [],
      updatedAtIso: null,
      errorDetail: extractSafeErrorDetail(payload),
    }
  }

  const updatedAtIso = typeof payload.updatedAt === 'string' && payload.updatedAt.trim().length > 0 ? redactRawUuids(payload.updatedAt.trim()) : null

  return {
    status: 'ready',
    canEdit: resolveCanEditFlag(payload),
    fields: normalizeFieldListFromPayload(payload),
    updatedAtIso,
    errorDetail: null,
  }
}

export function normalizeInquiryFieldsSaveResponse(
  httpStatus: number,
  payload: unknown,
  submittedFields: readonly InquiryDesignerField[],
): FormDesignerSaveOutcome {
  if (httpStatus === 200 || httpStatus === 201) {
    const rec = isPlainRecord(payload) ? payload : {}
    const fields = Array.isArray(rec.fields) || isPlainRecord(rec.inquiryForm) ? normalizeFieldListFromPayload(rec) : submittedFields
    const updatedAtIso = typeof rec.updatedAt === 'string' && rec.updatedAt.trim().length > 0 ? redactRawUuids(rec.updatedAt.trim()) : null
    const rawReceipt = typeof rec.receiptId === 'string' ? rec.receiptId : typeof rec.revisionId === 'string' ? rec.revisionId : null
    const receiptRef = rawReceipt && rawReceipt.trim().length > 0 ? toShortDesignerRef(rawReceipt, 'FRM') : null

    return {
      status: 'saved',
      fields,
      updatedAtIso,
      receiptRef,
    }
  }

  const errorDetail = extractSafeErrorDetail(payload)

  if (httpStatus === 403) {
    return { status: 'forbidden', errorDetail }
  }
  if (httpStatus === 404 || httpStatus === 501) {
    return { status: 'unconnected', errorDetail }
  }
  if (httpStatus === 400 || httpStatus === 422) {
    return { status: 'validation_error', errorDetail }
  }
  return { status: 'save_error', errorDetail }
}
