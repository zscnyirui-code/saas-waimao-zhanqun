// 企业验证（KYB）纯领域模型、后端状态归一化、信任阶梯推导与材料预检校验（无客户端指令，供服务端与客户端共用）。

export const KYB_MAX_LICENSE_FILE_BYTES = 10 * 1024 * 1024

export const KYB_ALLOWED_MIME_TYPES = ['application/pdf', 'image/jpeg', 'image/png'] as const
export const KYB_ALLOWED_EXTENSIONS = ['.pdf', '.jpg', '.jpeg', '.png'] as const

export const KYB_COUNTRY_CODES = ['CN', 'HK', 'SG', 'US', 'GB', 'DE', 'JP', 'OTHER'] as const
export type KybCountryCode = (typeof KYB_COUNTRY_CODES)[number]

export const KYB_CANONICAL_PHASES = ['NOT_SUBMITTED', 'IN_REVIEW', 'NEEDS_INFO', 'APPROVED', 'REJECTED'] as const
export type KybCanonicalPhase = (typeof KYB_CANONICAL_PHASES)[number]

export const KYB_TRUST_TIERS = ['T0', 'T1', 'T2'] as const
export type KybTrustTier = (typeof KYB_TRUST_TIERS)[number]

export type KybHttpErrorCode = 'unauthenticated' | 'forbidden' | 'external_unavailable'

export const KYB_DRAFT_STORAGE_KEY = 'admin_kyb_preflight_draft_v1'

export const KYB_ORDERED_FIELDS = ['legalName', 'countryRegion', 'registrationNumber', 'legalRepresentative', 'uboDeclaration', 'licenseFile'] as const

export type KybFieldName = (typeof KYB_ORDERED_FIELDS)[number]

export type KybFieldErrorCode =
  | 'legal_name_required'
  | 'legal_name_too_short'
  | 'legal_name_too_long'
  | 'country_required'
  | 'country_invalid'
  | 'reg_number_required'
  | 'reg_number_invalid_cn'
  | 'reg_number_invalid_intl'
  | 'representative_required'
  | 'representative_invalid'
  | 'ubo_declaration_required'
  | 'license_required'
  | 'license_empty'
  | 'license_invalid_format'
  | 'license_oversize'

export interface KybLicenseFileCandidate {
  readonly name: string
  readonly size: number
  readonly type: string
}

export interface KybSubmittedItemsSnapshot {
  readonly legalName?: string | null
  readonly registrationNumber?: string | null
  readonly countryRegion?: string | null
  readonly legalRepresentative?: string | null
  readonly licenseFileName?: string | null
}

export interface KybResolvedStatus {
  readonly hasCaseRecord: boolean
  readonly rawStatus: string | null
  readonly phase: KybCanonicalPhase
  readonly trustTier: KybTrustTier
  readonly reviewRound: number | null
  readonly appealUsed: boolean
  readonly nextReviewAt: string | null
  readonly supplementNote: string | null
  readonly requiredItems: readonly string[]
  readonly submittedSnapshot: KybSubmittedItemsSnapshot | null
}

export interface KybServerContextInput {
  readonly trustTier: KybTrustTier
  readonly caseRef: string | null
  readonly merchantRequest: {
    readonly items: readonly string[]
    readonly note: string | null
  } | null
  readonly submittedSnapshot: KybSubmittedItemsSnapshot | null
}

export interface KybFormValues {
  readonly legalName: string
  readonly countryRegion: string
  readonly registrationNumber: string
  readonly legalRepresentative: string
  readonly uboDeclaration: boolean
  readonly licenseFile: KybLicenseFileCandidate | null
  readonly supplementRemark: string
}

export interface KybStoredDraft {
  readonly legalName: string
  readonly countryRegion: string
  readonly registrationNumber: string
  readonly legalRepresentative: string
  readonly uboDeclaration: boolean
  readonly licenseFileMeta: KybLicenseFileCandidate | null
  readonly supplementRemark: string
  readonly savedAt: string
}

export interface KybValidationResult {
  readonly valid: boolean
  readonly errors: Partial<Record<KybFieldName, KybFieldErrorCode>>
  readonly orderedFields: readonly KybFieldName[]
}

export interface KybSubmissionPayload {
  readonly legalName: string
  readonly registrationNumber: string
  readonly countryRegion: KybCountryCode
  readonly legalRepresentative: string
  readonly uboDeclaration: true
  readonly licenseFile: KybLicenseFileCandidate
  readonly supplementRemark: string
  readonly isSupplement: boolean
}

export interface KybSubmissionReceipt {
  readonly submissionId: string
  readonly submittedAt: string
  readonly nextPhase?: 'IN_REVIEW' | 'NEEDS_INFO'
}

const RECOGNIZED_API_STATUSES = new Set(['NOT_SUBMITTED', 'IN_REVIEW', 'PENDING', 'NEEDS_INFO', 'NEEDS_MORE_INFO', 'ACTION_REQUIRED', 'APPROVED', 'REJECTED'])

const CN_REG_NUMBER_RE = /^[A-Z0-9]{15}(?:[A-Z0-9]{3})?$/
const INTL_REG_NUMBER_RE = /^[A-Z0-9][A-Z0-9-]{3,31}$/

export function classifyKybHttpError(status: number): KybHttpErrorCode {
  if (status === 401) return 'unauthenticated'
  if (status === 403) return 'forbidden'
  return 'external_unavailable'
}

export function normalizeKybPhase(rawStatus: unknown): KybCanonicalPhase {
  if (rawStatus === 'APPROVED') return 'APPROVED'
  if (rawStatus === 'IN_REVIEW' || rawStatus === 'PENDING') return 'IN_REVIEW'
  if (rawStatus === 'NEEDS_INFO' || rawStatus === 'NEEDS_MORE_INFO' || rawStatus === 'ACTION_REQUIRED') {
    return 'NEEDS_INFO'
  }
  if (rawStatus === 'REJECTED') return 'REJECTED'
  return 'NOT_SUBMITTED'
}

export function resolveTrustTier(phase: KybCanonicalPhase, explicitTier?: unknown): KybTrustTier {
  if (explicitTier === 'T2') return 'T2'
  if (phase === 'APPROVED' || explicitTier === 'T1') return 'T1'
  return 'T0'
}

function sanitizeOptionalText(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : null
}

function sanitizeSubmittedSnapshot(raw: unknown): KybSubmittedItemsSnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  const legalName = sanitizeOptionalText(rec.legalName)
  const registrationNumber = sanitizeOptionalText(rec.registrationNumber)
  const countryRegion = sanitizeOptionalText(rec.countryRegion)
  const legalRepresentative = sanitizeOptionalText(rec.legalRepresentative)
  const licenseFileName = sanitizeOptionalText(rec.licenseFileName)
  if (!legalName && !registrationNumber && !countryRegion && !legalRepresentative && !licenseFileName) {
    return null
  }
  return {
    legalName,
    registrationNumber,
    countryRegion,
    legalRepresentative,
    licenseFileName,
  }
}

export function parseKybStatusPayload(payload: unknown): { readonly ok: true; readonly value: KybResolvedStatus } | { readonly ok: false } {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false }
  }
  const top = payload as Record<string, unknown>
  if (!('case' in top)) {
    return { ok: false }
  }

  const rawCase = top.case
  if (rawCase === null) {
    return {
      ok: true,
      value: {
        hasCaseRecord: false,
        rawStatus: null,
        phase: 'NOT_SUBMITTED',
        trustTier: resolveTrustTier('NOT_SUBMITTED', top.trustLevel),
        reviewRound: null,
        appealUsed: false,
        nextReviewAt: null,
        supplementNote: null,
        requiredItems: [],
        submittedSnapshot: null,
      },
    }
  }

  if (typeof rawCase !== 'object' || Array.isArray(rawCase)) {
    return { ok: false }
  }

  const caseObj = rawCase as Record<string, unknown>
  if (typeof caseObj.status !== 'string' || !RECOGNIZED_API_STATUSES.has(caseObj.status)) {
    return { ok: false }
  }

  const phase = normalizeKybPhase(caseObj.status)
  const trustTier = resolveTrustTier(phase, caseObj.trustTier ?? top.trustLevel)
  const reviewRound = typeof caseObj.reviewRound === 'number' && Number.isInteger(caseObj.reviewRound) && caseObj.reviewRound > 0 ? caseObj.reviewRound : null
  const appealUsed = typeof caseObj.appealUsed === 'boolean' ? caseObj.appealUsed : false
  const nextReviewAt = sanitizeOptionalText(caseObj.nextReviewAt)
  const supplementNote = sanitizeOptionalText(caseObj.supplementNote ?? caseObj.operatorNote)
  const requiredItems = Array.isArray(caseObj.requiredItems)
    ? caseObj.requiredItems.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map((item) => item.trim())
    : []
  const submittedSnapshot = sanitizeSubmittedSnapshot(caseObj.submittedSnapshot)

  return {
    ok: true,
    value: {
      hasCaseRecord: true,
      rawStatus: caseObj.status,
      phase,
      trustTier,
      reviewRound,
      appealUsed,
      nextReviewAt,
      supplementNote,
      requiredItems,
      submittedSnapshot,
    },
  }
}

export function isAllowedCountryCode(value: string): value is KybCountryCode {
  return (KYB_COUNTRY_CODES as readonly string[]).includes(value)
}

export function validateLicenseFile(file: KybLicenseFileCandidate | null): KybFieldErrorCode | null {
  if (!file) return 'license_required'
  if (file.size <= 0) return 'license_empty'

  const lowerName = file.name.trim().toLowerCase()
  const hasAllowedExtension = KYB_ALLOWED_EXTENSIONS.some((ext) => lowerName.endsWith(ext))
  const normalizedMime = file.type.trim().toLowerCase()
  const allowedMimes = new Set<string>([...KYB_ALLOWED_MIME_TYPES, 'image/jpg'])
  const hasValidMime = normalizedMime === '' ? hasAllowedExtension : allowedMimes.has(normalizedMime)

  if (!hasAllowedExtension || !hasValidMime) {
    return 'license_invalid_format'
  }
  if (file.size > KYB_MAX_LICENSE_FILE_BYTES) {
    return 'license_oversize'
  }
  return null
}

export function validateKybField(field: KybFieldName, values: KybFormValues): KybFieldErrorCode | null {
  switch (field) {
    case 'legalName': {
      const trimmed = values.legalName.trim()
      if (!trimmed) return 'legal_name_required'
      if (trimmed.length < 2) return 'legal_name_too_short'
      if (trimmed.length > 200) return 'legal_name_too_long'
      return null
    }
    case 'countryRegion': {
      const trimmed = values.countryRegion.trim()
      if (!trimmed) return 'country_required'
      if (!isAllowedCountryCode(trimmed)) return 'country_invalid'
      return null
    }
    case 'registrationNumber': {
      const normalized = values.registrationNumber.trim().toUpperCase()
      if (!normalized) return 'reg_number_required'
      const country = values.countryRegion.trim()
      if (!country || country === 'CN') {
        return CN_REG_NUMBER_RE.test(normalized) ? null : 'reg_number_invalid_cn'
      }
      return INTL_REG_NUMBER_RE.test(normalized) ? null : 'reg_number_invalid_intl'
    }
    case 'legalRepresentative': {
      const trimmed = values.legalRepresentative.trim()
      if (!trimmed) return 'representative_required'
      if (trimmed.length < 2 || trimmed.length > 100) return 'representative_invalid'
      return null
    }
    case 'uboDeclaration': {
      return values.uboDeclaration ? null : 'ubo_declaration_required'
    }
    case 'licenseFile': {
      return validateLicenseFile(values.licenseFile)
    }
  }
}

export function validateKybForm(values: KybFormValues): KybValidationResult {
  const errors: Partial<Record<KybFieldName, KybFieldErrorCode>> = {}
  const orderedFields: KybFieldName[] = []

  for (const field of KYB_ORDERED_FIELDS) {
    const err = validateKybField(field, values)
    if (err) {
      errors[field] = err
      orderedFields.push(field)
    }
  }

  return {
    valid: orderedFields.length === 0,
    errors,
    orderedFields,
  }
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function formatUtcDateTime(iso: string | null | undefined): string | null {
  if (!iso) return null
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return null
  return `${parsed.toISOString().replace('T', ' ').slice(0, 16)} UTC`
}
