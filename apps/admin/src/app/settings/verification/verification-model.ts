// 企业验证 KYB 专页（UI-AU-11）纯领域模型：
// - RSC-safe（无客户端指令、零硬编码色值、零 100vw）
// - 36 位原始 UUID 全量脱敏
// - 多阶段状态分支归一化（kyb / kybwait / kybpending / kybmore / kybdeny / appealed / recheck / trust）
// - 单项材料状态零前端推断原则（服务端未显式返回单项状态时严格保持 UNKNOWN）
// - 最终受益人（UBO）十进制基点整数（10000 = 100.00%）零浮点误差解析与求和校验

import type zhMessages from './messages.zh-CN.json'

export type VerificationMessages = typeof zhMessages

export const TOTAL_UBO_BASIS_POINTS = 10_000
export const RECHECK_REMINDER_WINDOW_MS = 30 * 24 * 60 * 60 * 1000
export const KYB_MAX_LICENSE_FILE_BYTES = 10 * 1024 * 1024
/** All files of one supplement together: base64 of this stays under the admin's 21 MB request limit */
export const KYB_MAX_DOCUMENTS_BYTES = 15 * 1024 * 1024

export const KYB_ALLOWED_MIME_TYPES = ['application/pdf', 'image/jpeg', 'image/png'] as const
export const KYB_ALLOWED_EXTENSIONS = ['.pdf', '.jpg', '.jpeg', '.png'] as const

export const VERIFICATION_COUNTRY_CODES = ['CN', 'HK', 'SG', 'MY', 'VN', 'US', 'GB', 'DE', 'JP', 'OTHER'] as const
export type VerificationCountryCode = (typeof VERIFICATION_COUNTRY_CODES)[number]

export const VERIFICATION_SCREEN_BRANCHES = ['kyb', 'kybwait', 'kybpending', 'kybmore', 'kybdeny', 'appealed', 'recheck', 'trust'] as const
export type VerificationScreenBranch = (typeof VERIFICATION_SCREEN_BRANCHES)[number]

export const VERIFICATION_TRUST_TIERS = ['T0', 'T1', 'T2'] as const
export type VerificationTrustTier = (typeof VERIFICATION_TRUST_TIERS)[number]

export const VERIFICATION_MATERIAL_SLOTS = ['REGISTRATION_CERT', 'LEGAL_REP_ID', 'UBO_DECLARATION', 'CONTROL_PROOF'] as const
export type VerificationMaterialSlot = (typeof VERIFICATION_MATERIAL_SLOTS)[number]

export type VerificationMaterialStatus = 'UNKNOWN' | 'PENDING' | 'ACCEPTED' | 'REJECTED'

export const VERIFICATION_CAPABILITY_KEYS = ['customDomain', 'socialAutoPost', 'onlinePayment', 'singleTxLimit'] as const
export type VerificationCapabilityKey = (typeof VERIFICATION_CAPABILITY_KEYS)[number]

export type VerificationHttpErrorCode = 'unauthenticated' | 'forbidden' | 'external_unavailable'

export type VerificationPrerequisiteCode =
  | 'FIRST_TOPUP_REQUIRED'
  | 'LEGAL_TERMS_REQUIRED'
  | 'VERIFIED_EMAIL_REQUIRED'
  | 'WALLET_FEE_BALANCE'
  | 'GENERIC_PREREQUISITE'

export type VerificationRejectionCategory = 'ENTITY_MISMATCH' | 'LICENSE_UNVERIFIABLE' | 'UBO_INCOMPLETE' | 'COMPLIANCE_RESTRICTED' | 'GENERAL_COMPLIANCE'

export interface VerificationWorkspaceContext {
  readonly workspaceRef: string
  readonly accountRef: string
}

export interface VerificationSubmittedSnapshot {
  readonly legalName: string | null
  readonly registrationNumber: string | null
  readonly countryRegion: string | null
  readonly legalRepresentative: string | null
  readonly licenseFileName: string | null
}

export interface VerificationServerContextInput {
  readonly trustTier: VerificationTrustTier
  readonly caseRef: string | null
  readonly merchantRequest: {
    readonly items: readonly string[]
    readonly note: string | null
  } | null
  readonly submittedSnapshot: VerificationSubmittedSnapshot | null
}

export interface VerificationPrerequisite {
  readonly code: VerificationPrerequisiteCode
  readonly customNote: string | null
}

export interface ResolvedVerificationCase {
  readonly hasCaseRecord: boolean
  readonly caseRef: string | null
  readonly rawStatus: string | null
  readonly branch: VerificationScreenBranch
  readonly trustTier: VerificationTrustTier
  readonly reviewRound: number | null
  readonly appealUsed: boolean
  readonly canSubmitAppeal: boolean
  readonly nextReviewAt: string | null
  readonly recheckOverdue: boolean
  readonly missingPrerequisites: readonly VerificationPrerequisite[]
  readonly supplementItems: readonly string[]
  readonly supplementNote: string | null
  readonly rejectionCategory: VerificationRejectionCategory
  readonly rejectionNote: string | null
  readonly materials: Readonly<Record<VerificationMaterialSlot, VerificationMaterialStatus>>
}

export interface UboShareholderInput {
  readonly id: string
  readonly fullName: string
  readonly nationality: string
  readonly residenceCountry: string
  readonly sharePct: string
  readonly isController: boolean
}

export interface UboSummationSummary {
  readonly totalBasisPoints: number
  readonly deltaBasisPoints: number
  readonly isExactHundredPercent: boolean
  readonly hasInvalidRowPct: boolean
  readonly status: 'EXACT_100' | 'UNDER_100' | 'OVER_100' | 'INVALID_ROW'
  readonly formattedTotal: string
  readonly formattedAbsDelta: string
  readonly rowBasisPoints: Readonly<Record<string, number | null>>
}

export interface LicenseFileCandidate {
  readonly name: string
  readonly size: number
  readonly type: string
}

export interface SubmissionFormValues {
  readonly legalName: string
  readonly countryRegion: string
  readonly registrationNumber: string
  readonly legalRepresentative: string
  readonly registeredAddress: string
  readonly licenseFile: LicenseFileCandidate | null
  readonly uboRows: readonly UboShareholderInput[]
  readonly uboDeclaration: boolean
  readonly supplementRemark: string
}

export type SubmissionFieldName =
  | 'legalName'
  | 'countryRegion'
  | 'registrationNumber'
  | 'legalRepresentative'
  | 'registeredAddress'
  | 'licenseFile'
  | 'uboRows'
  | 'uboDeclaration'

export type SubmissionValidationCode =
  | 'legal_name_required'
  | 'country_required'
  | 'reg_number_required'
  | 'reg_number_invalid'
  | 'representative_required'
  | 'address_required'
  | 'license_required'
  | 'license_invalid'
  | 'ubo_rows_invalid'
  | 'ubo_sum_mismatch'
  | 'ubo_declaration_required'

export interface AppealFormValues {
  readonly appealReason: string
  readonly evidenceSummary: string
  readonly truthfulnessConfirmed: boolean
}

export type AppealFieldName = 'appealReason' | 'evidenceSummary' | 'truthfulnessConfirmed'
export type AppealValidationCode = 'reasonRequired' | 'reasonTooLong' | 'evidenceRequired' | 'evidenceTooLong' | 'truthRequired'

const UUID_SINGLE_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const UUID_EXACT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi

const DECIMAL_PCT_RE = /^(\d{1,3})(?:\.(\d{1,2}))?$/
const CN_REG_NUMBER_RE = /^[A-Z0-9]{15}(?:[A-Z0-9]{3})?$/
const INTL_REG_NUMBER_RE = /^[A-Z0-9][A-Z0-9-]{3,31}$/

const RECOGNIZED_API_STATUSES = new Set([
  'NOT_SUBMITTED',
  'KYB_WAIT',
  'WAIT_PREREQUISITES',
  'PREREQUISITES_UNMET',
  'IN_REVIEW',
  'PENDING',
  'APPEALED',
  'APPEAL_IN_REVIEW',
  'NEEDS_INFO',
  'NEEDS_MORE_INFO',
  'ACTION_REQUIRED',
  'APPROVED',
  'RECHECK',
  'RECHECK_REQUIRED',
  'RECHECK_DUE',
  'REJECTED',
])

const KNOWN_PREREQUISITES = new Set<VerificationPrerequisiteCode>([
  'FIRST_TOPUP_REQUIRED',
  'LEGAL_TERMS_REQUIRED',
  'VERIFIED_EMAIL_REQUIRED',
  'WALLET_FEE_BALANCE',
  'GENERIC_PREREQUISITE',
])

const KNOWN_REJECTION_CATEGORIES = new Set<VerificationRejectionCategory>([
  'ENTITY_MISMATCH',
  'LICENSE_UNVERIFIABLE',
  'UBO_INCOMPLETE',
  'COMPLIANCE_RESTRICTED',
  'GENERAL_COMPLIANCE',
])

const KNOWN_MATERIAL_STATUSES = new Set<VerificationMaterialStatus>(['UNKNOWN', 'PENDING', 'ACCEPTED', 'REJECTED'])

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

function shortDeterministicHash(seed: string): string {
  let hash = 2166136261
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619) >>> 0
  }
  return hash.toString(36).toUpperCase().padStart(6, '0').slice(0, 6)
}

export function makeShortCode(seed: string, prefix: string): string {
  const safePrefix = prefix.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'REF'
  return `${safePrefix}-${shortDeterministicHash(seed || safePrefix)}`
}

export function containsRawUuid(value: string): boolean {
  if (typeof value !== 'string') return false
  return UUID_SINGLE_RE.test(value)
}

export function redactRawUuid(value: string, fallbackPrefix = 'KYB'): string {
  const safePrefix = fallbackPrefix.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'KYB'
  if (typeof value !== 'string' || value.trim().length === 0) {
    return `${safePrefix}-000000`
  }
  const trimmed = value.trim()
  if (UUID_EXACT_RE.test(trimmed)) {
    return makeShortCode(trimmed.toLowerCase(), safePrefix)
  }
  return trimmed.replace(UUID_GLOBAL_RE, (matched) => makeShortCode(matched.toLowerCase(), safePrefix))
}

export function buildDefaultVerificationContext(input?: { rawTenantId?: string; rawUserId?: string }): VerificationWorkspaceContext {
  return {
    workspaceRef: makeShortCode((input?.rawTenantId ?? 'workspace').toLowerCase(), 'WSP'),
    accountRef: makeShortCode((input?.rawUserId ?? 'owner').toLowerCase(), 'ACT'),
  }
}

export function classifyVerificationHttpError(status: number): VerificationHttpErrorCode {
  if (status === 401) return 'unauthenticated'
  if (status === 403) return 'forbidden'
  return 'external_unavailable'
}

export function isAllowedCountryCode(code: string): code is VerificationCountryCode {
  return (VERIFICATION_COUNTRY_CODES as readonly string[]).includes(code)
}

/**
 * 纯字符串十进制转整数基点（10000 = 100.00%），完全规避 IEEE-754 浮点乘法误差。
 */
export function parsePercentageToBasisPoints(
  raw: string,
): { readonly ok: true; readonly basisPoints: number } | { readonly ok: false; readonly errorCode: 'EMPTY' | 'INVALID_FORMAT' | 'OUT_OF_RANGE' } {
  if (typeof raw !== 'string') {
    return { ok: false, errorCode: 'INVALID_FORMAT' }
  }
  const trimmed = raw.trim().replace(/%$/, '').trim()
  if (trimmed.length === 0) {
    return { ok: false, errorCode: 'EMPTY' }
  }
  const matched = DECIMAL_PCT_RE.exec(trimmed)
  if (!matched) {
    return { ok: false, errorCode: 'INVALID_FORMAT' }
  }
  const whole = Number(matched[1])
  const frac = Number((matched[2] ?? '').padEnd(2, '0'))
  if (!Number.isInteger(whole) || !Number.isInteger(frac)) {
    return { ok: false, errorCode: 'INVALID_FORMAT' }
  }
  const basisPoints = whole * 100 + frac
  if (basisPoints <= 0 || basisPoints > TOTAL_UBO_BASIS_POINTS) {
    return { ok: false, errorCode: 'OUT_OF_RANGE' }
  }
  return { ok: true, basisPoints }
}

export function formatBasisPointsToPercentage(basisPoints: number): string {
  const safe = Number.isFinite(basisPoints) ? Math.trunc(basisPoints) : 0
  const sign = safe < 0 ? '-' : ''
  const abs = Math.abs(safe)
  const whole = Math.floor(abs / 100)
  const frac = String(abs % 100).padStart(2, '0')
  return `${sign}${whole}.${frac}%`
}

export function summarizeUboShareholdings(rows: readonly UboShareholderInput[]): UboSummationSummary {
  let totalBasisPoints = 0
  let hasMalformedRow = false
  let hasEmptyRow = false
  const rowBasisPoints: Record<string, number | null> = {}

  for (const row of rows) {
    const parsed = parsePercentageToBasisPoints(row.sharePct)
    if (parsed.ok) {
      totalBasisPoints += parsed.basisPoints
      rowBasisPoints[row.id] = parsed.basisPoints
    } else if (parsed.errorCode === 'EMPTY') {
      hasEmptyRow = true
      rowBasisPoints[row.id] = null
    } else {
      hasMalformedRow = true
      rowBasisPoints[row.id] = null
    }
  }

  const deltaBasisPoints = TOTAL_UBO_BASIS_POINTS - totalBasisPoints
  const hasInvalidRowPct = hasMalformedRow
  const isExactHundredPercent = rows.length > 0 && !hasMalformedRow && !hasEmptyRow && totalBasisPoints === TOTAL_UBO_BASIS_POINTS

  let status: UboSummationSummary['status']
  if (hasMalformedRow) {
    status = 'INVALID_ROW'
  } else if (totalBasisPoints > TOTAL_UBO_BASIS_POINTS) {
    status = 'OVER_100'
  } else if (totalBasisPoints < TOTAL_UBO_BASIS_POINTS || rows.length === 0) {
    status = 'UNDER_100'
  } else if (hasEmptyRow) {
    status = 'INVALID_ROW'
  } else {
    status = 'EXACT_100'
  }

  return {
    totalBasisPoints,
    deltaBasisPoints,
    isExactHundredPercent,
    hasInvalidRowPct,
    status,
    formattedTotal: formatBasisPointsToPercentage(totalBasisPoints),
    formattedAbsDelta: formatBasisPointsToPercentage(Math.abs(deltaBasisPoints)),
    rowBasisPoints,
  }
}

function buildUnknownMaterialsMap(rawMaterials?: unknown): Readonly<Record<VerificationMaterialSlot, VerificationMaterialStatus>> {
  const map: Record<VerificationMaterialSlot, VerificationMaterialStatus> = {
    REGISTRATION_CERT: 'UNKNOWN',
    LEGAL_REP_ID: 'UNKNOWN',
    UBO_DECLARATION: 'UNKNOWN',
    CONTROL_PROOF: 'UNKNOWN',
  }
  if (!isPlainObject(rawMaterials)) {
    return map
  }
  for (const slot of VERIFICATION_MATERIAL_SLOTS) {
    const reported = rawMaterials[slot]
    if (typeof reported === 'string') {
      const upper = reported.trim().toUpperCase() as VerificationMaterialStatus
      if (KNOWN_MATERIAL_STATUSES.has(upper)) {
        map[slot] = upper
      }
    }
  }
  return map
}

function sanitizeOptionalNote(raw: unknown, prefix = 'KYB'): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  return redactRawUuid(trimmed, prefix)
}

function parseMissingPrerequisites(rawList: unknown, forceFallback: boolean): readonly VerificationPrerequisite[] {
  const items: VerificationPrerequisite[] = []
  if (Array.isArray(rawList)) {
    for (const entry of rawList) {
      if (typeof entry === 'string' && entry.trim()) {
        const upper = entry.trim().toUpperCase() as VerificationPrerequisiteCode
        if (KNOWN_PREREQUISITES.has(upper)) {
          items.push({ code: upper, customNote: null })
        } else {
          items.push({ code: 'GENERIC_PREREQUISITE', customNote: redactRawUuid(entry.trim(), 'REQ') })
        }
      } else if (isPlainObject(entry)) {
        const rawCode = typeof entry.code === 'string' ? (entry.code.trim().toUpperCase() as VerificationPrerequisiteCode) : 'GENERIC_PREREQUISITE'
        const code = KNOWN_PREREQUISITES.has(rawCode) ? rawCode : 'GENERIC_PREREQUISITE'
        const customNote = sanitizeOptionalNote(entry.label ?? entry.note, 'REQ')
        items.push({ code, customNote })
      }
    }
  }
  if (items.length === 0 && forceFallback) {
    items.push({ code: 'FIRST_TOPUP_REQUIRED', customNote: null })
  }
  return items
}

function resolveTrustTier(isApprovedLike: boolean, explicitTier: unknown): VerificationTrustTier {
  if (explicitTier === 'T2') return 'T2'
  if (isApprovedLike || explicitTier === 'T1') return 'T1'
  return 'T0'
}

function parseRejectionCategory(raw: unknown): VerificationRejectionCategory {
  if (typeof raw === 'string') {
    const upper = raw.trim().toUpperCase() as VerificationRejectionCategory
    if (KNOWN_REJECTION_CATEGORIES.has(upper)) {
      return upper
    }
  }
  return 'GENERAL_COMPLIANCE'
}

export function parseVerificationStatusPayload(
  payload: unknown,
  nowMs = Date.now(),
): { readonly ok: true; readonly value: ResolvedVerificationCase } | { readonly ok: false } {
  if (!isPlainObject(payload) || !('case' in payload)) {
    return { ok: false }
  }

  const rawCase = payload.case
  const topPrereqsUnmet = payload.prerequisitesMet === false
  const topPrereqList = parseMissingPrerequisites(payload.missingPrerequisites, topPrereqsUnmet)

  if (rawCase === null) {
    const isWait = topPrereqsUnmet || topPrereqList.length > 0
    return {
      ok: true,
      value: {
        hasCaseRecord: false,
        caseRef: null,
        rawStatus: null,
        branch: isWait ? 'kybwait' : 'kyb',
        trustTier: resolveTrustTier(false, payload.trustLevel),
        reviewRound: null,
        appealUsed: false,
        canSubmitAppeal: false,
        nextReviewAt: null,
        recheckOverdue: false,
        missingPrerequisites: isWait ? topPrereqList : [],
        supplementItems: [],
        supplementNote: null,
        rejectionCategory: 'GENERAL_COMPLIANCE',
        rejectionNote: null,
        materials: buildUnknownMaterialsMap(payload.materialStatuses),
      },
    }
  }

  if (!isPlainObject(rawCase)) {
    return { ok: false }
  }

  const rawStatus = typeof rawCase.status === 'string' ? rawCase.status.trim() : ''
  if (!rawStatus || !RECOGNIZED_API_STATUSES.has(rawStatus)) {
    return { ok: false }
  }

  const rawId = typeof rawCase.id === 'string' ? rawCase.id.trim() : typeof rawCase.caseId === 'string' ? rawCase.caseId.trim() : ''
  const caseRef = rawId ? redactRawUuid(rawId, 'KYB') : null
  const reviewRound = typeof rawCase.reviewRound === 'number' && Number.isInteger(rawCase.reviewRound) && rawCase.reviewRound > 0 ? rawCase.reviewRound : null
  const appealUsed = typeof rawCase.appealUsed === 'boolean' ? rawCase.appealUsed : false
  const rawNextReview = typeof rawCase.nextReviewAt === 'string' && rawCase.nextReviewAt.trim() ? rawCase.nextReviewAt.trim() : null
  const nextReviewMs = rawNextReview ? Date.parse(rawNextReview) : Number.NaN
  const nextReviewAt = rawNextReview && Number.isFinite(nextReviewMs) && !containsRawUuid(rawNextReview) ? rawNextReview : null

  const materials = buildUnknownMaterialsMap(rawCase.materialStatuses ?? payload.materialStatuses)
  const casePrereqsUnmet =
    topPrereqsUnmet ||
    rawCase.prerequisitesMet === false ||
    rawStatus === 'KYB_WAIT' ||
    rawStatus === 'WAIT_PREREQUISITES' ||
    rawStatus === 'PREREQUISITES_UNMET'
  const mergedPrereqs = parseMissingPrerequisites(rawCase.missingPrerequisites ?? payload.missingPrerequisites, casePrereqsUnmet)

  let branch: VerificationScreenBranch = 'kyb'
  let isApprovedLike = false
  let recheckOverdue = false

  if (
    rawStatus === 'KYB_WAIT' ||
    rawStatus === 'WAIT_PREREQUISITES' ||
    rawStatus === 'PREREQUISITES_UNMET' ||
    (rawStatus === 'NOT_SUBMITTED' && (casePrereqsUnmet || mergedPrereqs.length > 0))
  ) {
    branch = 'kybwait'
  } else if (rawStatus === 'NOT_SUBMITTED') {
    branch = 'kyb'
  } else if (
    rawStatus === 'APPEALED' ||
    rawStatus === 'APPEAL_IN_REVIEW' ||
    ((rawStatus === 'IN_REVIEW' || rawStatus === 'PENDING') &&
      (appealUsed || rawCase.appealStatus === 'PENDING' || rawCase.appealStatus === 'IN_REVIEW' || rawCase.isAppealReview === true))
  ) {
    branch = 'appealed'
  } else if (rawStatus === 'IN_REVIEW' || rawStatus === 'PENDING') {
    branch = 'kybpending'
  } else if (rawStatus === 'NEEDS_INFO' || rawStatus === 'NEEDS_MORE_INFO' || rawStatus === 'ACTION_REQUIRED') {
    branch = 'kybmore'
  } else if (rawStatus === 'REJECTED') {
    branch = 'kybdeny'
  } else if (rawStatus === 'RECHECK' || rawStatus === 'RECHECK_REQUIRED' || rawStatus === 'RECHECK_DUE') {
    branch = 'recheck'
    isApprovedLike = true
    recheckOverdue = Number.isFinite(nextReviewMs) ? nextReviewMs <= nowMs : false
  } else if (rawStatus === 'APPROVED') {
    isApprovedLike = true
    const withinRecheckWindow = rawCase.recheckRequired === true || (Number.isFinite(nextReviewMs) && nextReviewMs <= nowMs + RECHECK_REMINDER_WINDOW_MS)
    branch = withinRecheckWindow ? 'recheck' : 'trust'
    recheckOverdue = Number.isFinite(nextReviewMs) ? nextReviewMs <= nowMs : false
  }

  const rawItemsSource = Array.isArray(rawCase.requiredItems) ? rawCase.requiredItems : Array.isArray(rawCase.supplementItems) ? rawCase.supplementItems : []
  const supplementItems = rawItemsSource
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => redactRawUuid(item.trim(), 'KYB'))

  const supplementNote = sanitizeOptionalNote(rawCase.supplementNote ?? rawCase.operatorNote ?? (branch === 'kybmore' ? rawCase.decisionReason : null), 'KYB')
  const rejectionCategory = parseRejectionCategory(rawCase.rejectionCategory ?? rawCase.reasonCategory ?? rawCase.decisionCategory)
  const rejectionNote = sanitizeOptionalNote(rawCase.rejectionNote ?? (branch === 'kybdeny' ? rawCase.decisionReason : null), 'KYB')
  const effectiveAppealUsed = branch === 'appealed' ? true : appealUsed

  return {
    ok: true,
    value: {
      hasCaseRecord: true,
      caseRef,
      rawStatus,
      branch,
      trustTier: resolveTrustTier(isApprovedLike, rawCase.trustTier ?? payload.trustLevel),
      reviewRound,
      appealUsed: effectiveAppealUsed,
      canSubmitAppeal: branch === 'kybdeny' && !effectiveAppealUsed,
      nextReviewAt,
      recheckOverdue,
      missingPrerequisites: branch === 'kybwait' ? mergedPrereqs : [],
      supplementItems,
      supplementNote,
      rejectionCategory,
      rejectionNote,
      materials,
    },
  }
}

export function validateLicenseFile(file: LicenseFileCandidate | null): 'license_required' | 'license_invalid' | null {
  if (!file) return 'license_required'
  if (!Number.isFinite(file.size) || file.size <= 0 || file.size > KYB_MAX_LICENSE_FILE_BYTES) {
    return 'license_invalid'
  }
  const lowerName = file.name.trim().toLowerCase()
  const hasExt = KYB_ALLOWED_EXTENSIONS.some((ext) => lowerName.endsWith(ext))
  const lowerMime = file.type.trim().toLowerCase()
  const allowedMimes = new Set<string>([...KYB_ALLOWED_MIME_TYPES, 'image/jpg'])
  const validMime = lowerMime.length === 0 ? hasExt : allowedMimes.has(lowerMime)
  if (!hasExt || !validMime) {
    return 'license_invalid'
  }
  return null
}

export function validateSubmissionField(field: SubmissionFieldName, values: SubmissionFormValues): SubmissionValidationCode | null {
  switch (field) {
    case 'legalName': {
      const len = values.legalName.trim().length
      return len >= 2 && len <= 200 ? null : 'legal_name_required'
    }
    case 'countryRegion': {
      const code = values.countryRegion.trim()
      return code && isAllowedCountryCode(code) ? null : 'country_required'
    }
    case 'registrationNumber': {
      const normalized = values.registrationNumber.trim().toUpperCase()
      if (!normalized) return 'reg_number_required'
      const country = values.countryRegion.trim()
      const ok = !country || country === 'CN' ? CN_REG_NUMBER_RE.test(normalized) : INTL_REG_NUMBER_RE.test(normalized)
      return ok ? null : 'reg_number_invalid'
    }
    case 'legalRepresentative': {
      const len = values.legalRepresentative.trim().length
      return len >= 2 && len <= 100 ? null : 'representative_required'
    }
    case 'registeredAddress': {
      const len = values.registeredAddress.trim().length
      return len >= 5 && len <= 300 ? null : 'address_required'
    }
    case 'licenseFile': {
      return validateLicenseFile(values.licenseFile)
    }
    case 'uboRows': {
      if (values.uboRows.length === 0) return 'ubo_rows_invalid'
      for (const row of values.uboRows) {
        if (row.fullName.trim().length < 2 || !isAllowedCountryCode(row.nationality.trim()) || !isAllowedCountryCode(row.residenceCountry.trim())) {
          return 'ubo_rows_invalid'
        }
        if (!parsePercentageToBasisPoints(row.sharePct).ok) {
          return 'ubo_rows_invalid'
        }
      }
      const sum = summarizeUboShareholdings(values.uboRows)
      return sum.isExactHundredPercent ? null : 'ubo_sum_mismatch'
    }
    case 'uboDeclaration': {
      return values.uboDeclaration ? null : 'ubo_declaration_required'
    }
  }
}

export const SUBMISSION_ORDERED_FIELDS: readonly SubmissionFieldName[] = [
  'legalName',
  'countryRegion',
  'registrationNumber',
  'legalRepresentative',
  'registeredAddress',
  'licenseFile',
  'uboRows',
  'uboDeclaration',
]

export function validateSubmissionForm(values: SubmissionFormValues): {
  readonly valid: boolean
  readonly errors: Partial<Record<SubmissionFieldName, SubmissionValidationCode>>
  readonly orderedFields: readonly SubmissionFieldName[]
} {
  const errors: Partial<Record<SubmissionFieldName, SubmissionValidationCode>> = {}
  const orderedFields: SubmissionFieldName[] = []

  for (const field of SUBMISSION_ORDERED_FIELDS) {
    const err = validateSubmissionField(field, values)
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

export function validateAppealForm(values: AppealFormValues): {
  readonly valid: boolean
  readonly errors: Partial<Record<AppealFieldName, AppealValidationCode>>
} {
  const errors: Partial<Record<AppealFieldName, AppealValidationCode>> = {}
  const reasonLen = values.appealReason.trim().length
  if (reasonLen < 10) {
    errors.appealReason = 'reasonRequired'
  } else if (reasonLen > 1000) {
    errors.appealReason = 'reasonTooLong'
  }

  const evidenceLen = values.evidenceSummary.trim().length
  if (evidenceLen < 2) {
    errors.evidenceSummary = 'evidenceRequired'
  } else if (evidenceLen > 200) {
    errors.evidenceSummary = 'evidenceTooLong'
  }

  if (!values.truthfulnessConfirmed) {
    errors.truthfulnessConfirmed = 'truthRequired'
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
  }
}

export function formatUtcDateTime(iso: string | null | undefined): string | null {
  if (!iso || typeof iso !== 'string') return null
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return null
  return `${parsed.toISOString().replace('T', ' ').slice(0, 16)} UTC`
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}
