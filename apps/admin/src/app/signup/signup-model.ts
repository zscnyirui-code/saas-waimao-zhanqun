// 公开开户邮箱核验、协议逐份确认与建租户工作台纯领域模型（RSC-safe，无 client 指令，零硬编码色值）。
import { type SignupIndustry as IndustryCode, parseIndustry } from '@platform/core/industries'
import { matchesProtectedBrand, RESERVED_SUBDOMAIN_WORDS } from '@platform/core/subdomain-names'
import type zhMessages from './messages.zh-CN.json'

export type SignupMessages = typeof zhMessages

export type SignupMailTransportMode = 'connected' | 'local_dev' | 'production_unconfigured'

export type SignupLegalDocKind = 'TERMS' | 'PRIVACY' | 'ACCEPTABLE_USE' | 'DPA'

export type SlugValidationErrorKind = 'empty' | 'reserved' | 'brand' | 'double_hyphen' | 'invalid_format'

export type SlugValidationResult = { readonly ok: true; readonly slug: string } | { readonly ok: false; readonly reason: SlugValidationErrorKind }

export type RiskRejectionCategory = 'account_environment' | 'verification_anomaly' | 'policy_restriction' | 'general_review'

export type SignupViewState = 'form' | 'already_member' | 'completed' | 'risk_rejected' | 'device_limited' | 'backend_pending'

export interface SignupLegalDocVersion {
  readonly kind: SignupLegalDocKind
  readonly version: string
  readonly required: boolean
  readonly finalized: boolean
  readonly documentUrl: string | null
}

export const REFERRAL_CODE_RE = /^[0-9A-F]{8}$/

export const REFERRAL_REASON_CODES = [
  'INVALID_CODE',
  'NOT_FOUND',
  'SELF_REFERRAL',
  'SHARED_MEMBER',
  'SAME_LEGAL_NAME',
  'REFERRER_NOT_ACTIVE',
  'CYCLE',
  'WINDOW_EXPIRED',
  'ALREADY_BOUND',
  'HAS_WALLET_ACTIVITY',
] as const

export type ReferralReasonCode = (typeof REFERRAL_REASON_CODES)[number]

export type ReferralBindOutcome =
  | { readonly bound: true; readonly code?: string }
  | { readonly bound: false; readonly reason: ReferralReasonCode; readonly code?: string }

export interface SignupHandoffContext {
  readonly handoffToken: string | null
  readonly handoffRef: string | null
  readonly inviteCode: string | null
  readonly hadUnsafeParam: boolean
  readonly referralCode?: string | null
  readonly referralInvalid?: boolean
  /** The URL value looks like a referral code with the wrong length; anything else in ?ref= is a campaign tag */
  readonly referralMistyped?: boolean
  /** Industry template picked on the public site */
  readonly industry?: SignupIndustry
}

/** A trade code, or the website's old value for small appliances, which is passed on as it came */
export type SignupIndustry = IndustryCode | 'appliances'

/** The value in the address is untrusted: anything but a known industry is ignored */
export function parseSignupIndustry(value: unknown): SignupIndustry | undefined {
  return parseIndustry(value) ? (value as SignupIndustry) : undefined
}

export interface SignupCompleteSuccessSummary {
  readonly workspaceName: string
  readonly workspaceSlug: string
  readonly subdomainHost: string
  readonly ownerEmail: string
  readonly workspaceRef: string
  readonly onboardingPath: string
  readonly referralOutcome?: ReferralBindOutcome
}

export type EmailCodeSendOutcome =
  | {
      readonly kind: 'sent'
      readonly challengeId: string
      readonly devCode: string | null
      readonly expiresInSec: number
      readonly cooldownSec: number
      readonly legalDocs?: readonly SignupLegalDocVersion[]
    }
  | { readonly kind: 'mail_unconfigured' }
  | { readonly kind: 'device_limited'; readonly retryAfterHours: number }
  | { readonly kind: 'backend_pending' }
  | { readonly kind: 'invalid_email' }
  | { readonly kind: 'transient_error' }

export type SignupCompleteOutcome =
  | { readonly kind: 'completed'; readonly summary: SignupCompleteSuccessSummary }
  | { readonly kind: 'referral_invalid'; readonly reason: ReferralReasonCode }
  | { readonly kind: 'code_expired' }
  | { readonly kind: 'code_invalid' }
  | { readonly kind: 'slug_conflict' }
  | { readonly kind: 'industry_unavailable' }
  | { readonly kind: 'already_member' }
  | { readonly kind: 'device_limited'; readonly retryAfterHours: number }
  | { readonly kind: 'risk_rejected'; readonly category: RiskRejectionCategory }
  | { readonly kind: 'backend_pending' }
  | { readonly kind: 'transient_error' }

export const WORKSPACE_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/

export const RESERVED_WORKSPACE_SLUGS: readonly string[] = [
  'admin',
  'api',
  'www',
  'ops',
  'mail',
  'smtp',
  'imap',
  'pop',
  'ftp',
  'cdn',
  'static',
  'assets',
  'auth',
  'login',
  'signup',
  'join',
  'onboarding',
  'status',
  'support',
  'help',
  'billing',
  'pay',
  'webhook',
  'webhooks',
  'root',
  'system',
  'platform',
  'localhost',
] as const

const RESERVED_SLUG_SET = new Set<string>(RESERVED_WORKSPACE_SLUGS)

const UUID_SINGLE_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const SAFE_HANDOFF_TOKEN_RE = /^[A-Za-z0-9_-]{8,256}$/
const SAFE_INVITE_CODE_RE = /^[A-Za-z0-9_-]{6,64}$/
const STRICT_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const EMAIL_CODE_RE = /^\d{6}$/
const MAX_EMAIL_LENGTH = 254

const ALLOWED_LEGAL_KINDS: readonly SignupLegalDocKind[] = ['TERMS', 'PRIVACY', 'ACCEPTABLE_USE', 'DPA'] as const
const ALLOWED_LEGAL_KIND_SET = new Set<string>(ALLOWED_LEGAL_KINDS)
const SAFE_VERSION_RE = /^v?\d+(?:\.\d+){0,3}(?:-[A-Za-z0-9._-]+)?$/

export const DEFAULT_SIGNUP_LEGAL_LEDGER: readonly SignupLegalDocVersion[] = [
  { kind: 'TERMS', version: 'v2.0', required: true, finalized: false, documentUrl: null },
  { kind: 'PRIVACY', version: 'v2.0', required: true, finalized: false, documentUrl: null },
  { kind: 'ACCEPTABLE_USE', version: 'v1.1', required: true, finalized: false, documentUrl: null },
  { kind: 'DPA', version: 'v2.0', required: true, finalized: false, documentUrl: null },
] as const

function shortDeterministicHash(seed: string): string {
  let hash = 2166136261
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619) >>> 0
  }
  return hash.toString(36).toUpperCase().padStart(6, '0').slice(0, 6)
}

export function makeShortRef(seed: string, prefix = 'REF'): string {
  const safePrefix = prefix.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'REF'
  return `${safePrefix}-${shortDeterministicHash(seed || safePrefix)}`
}

export function containsRawUuid(value: string): boolean {
  if (typeof value !== 'string') return false
  return UUID_SINGLE_RE.test(value)
}

export function redactRawUuid(value: string, fallbackPrefix = 'REF'): string {
  const safePrefix = fallbackPrefix.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'REF'
  if (typeof value !== 'string' || value.trim().length === 0) {
    return `${safePrefix}-000000`
  }
  return value.replace(UUID_GLOBAL_RE, (matched) => makeShortRef(matched.toLowerCase(), safePrefix))
}

export function isSafeHandoffToken(candidate: unknown): candidate is string {
  if (typeof candidate !== 'string') return false
  const trimmed = candidate.trim()
  if (!SAFE_HANDOFF_TOKEN_RE.test(trimmed)) return false
  if (containsRawUuid(trimmed)) return false
  return true
}

function isSafeInviteCode(candidate: unknown): candidate is string {
  if (typeof candidate !== 'string') return false
  const trimmed = candidate.trim()
  if (!SAFE_INVITE_CODE_RE.test(trimmed)) return false
  if (containsRawUuid(trimmed)) return false
  return true
}

function readFirstSearchParam(raw: Record<string, string | string[] | undefined>, key: string): string | undefined {
  const val = raw[key]
  const first = Array.isArray(val) ? val[0] : val
  return typeof first === 'string' ? first : undefined
}

const REFERRAL_REASON_LOOKUP: Readonly<Record<string, ReferralReasonCode>> = {
  invalid_code: 'INVALID_CODE',
  invalid_format: 'INVALID_CODE',
  not_found: 'NOT_FOUND',
  unknown_code: 'NOT_FOUND',
  self_referral: 'SELF_REFERRAL',
  shared_member: 'SHARED_MEMBER',
  same_legal_name: 'SAME_LEGAL_NAME',
  same_company: 'SAME_LEGAL_NAME',
  referrer_not_active: 'REFERRER_NOT_ACTIVE',
  referrer_inactive: 'REFERRER_NOT_ACTIVE',
  cycle: 'CYCLE',
  window_expired: 'WINDOW_EXPIRED',
  window_closed: 'WINDOW_EXPIRED',
  already_bound: 'ALREADY_BOUND',
  has_wallet_activity: 'HAS_WALLET_ACTIVITY',
}

export function normalizeReferralCodeInput(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const cleaned = raw.replace(/[\s-]/g, '').toUpperCase()
  return REFERRAL_CODE_RE.test(cleaned) ? cleaned : null
}

export function mapReferralReasonCode(raw: unknown): ReferralReasonCode {
  if (typeof raw !== 'string') return 'INVALID_CODE'
  const key = raw.trim().toLowerCase()
  return REFERRAL_REASON_LOOKUP[key] ?? 'INVALID_CODE'
}

export function normalizeReferralOutcome(raw: unknown): ReferralBindOutcome | undefined {
  if (!isPlainObject(raw)) return undefined
  const safeCode = normalizeReferralCodeInput(raw.code)
  if (raw.bound === true) {
    return safeCode ? { bound: true, code: safeCode } : { bound: true }
  }
  if (raw.bound === false) {
    const reason = mapReferralReasonCode(raw.reason)
    return safeCode ? { bound: false, reason, code: safeCode } : { bound: false, reason }
  }
  return undefined
}

export function parseSignupHandoffParams(rawSearchParams: Record<string, string | string[] | undefined> | null | undefined): SignupHandoffContext {
  if (!rawSearchParams) {
    return { handoffToken: null, handoffRef: null, inviteCode: null, hadUnsafeParam: false, referralCode: null, referralInvalid: false }
  }

  let hadUnsafeParam = false
  const rawHandoff =
    readFirstSearchParam(rawSearchParams, 'handoff') ?? readFirstSearchParam(rawSearchParams, 'handoffToken') ?? readFirstSearchParam(rawSearchParams, 'token')
  const rawInvite = readFirstSearchParam(rawSearchParams, 'invite')
  // ?ref= also carries campaign tags, so take whichever of the two is a referral code
  const refParams = [readFirstSearchParam(rawSearchParams, 'referral'), readFirstSearchParam(rawSearchParams, 'ref')]
  const rawRef = refParams.find((value) => normalizeReferralCodeInput(value) !== null) ?? refParams.find((value) => value?.trim())

  let handoffToken: string | null = null
  if (rawHandoff !== undefined && rawHandoff.trim().length > 0) {
    if (isSafeHandoffToken(rawHandoff)) {
      handoffToken = rawHandoff.trim()
    } else {
      hadUnsafeParam = true
    }
  }

  let inviteCode: string | null = null
  if (rawInvite !== undefined && rawInvite.trim().length > 0) {
    if (isSafeInviteCode(rawInvite)) {
      inviteCode = rawInvite.trim()
    } else {
      hadUnsafeParam = true
    }
  }

  let referralCode: string | null = null
  let referralInvalid = false
  if (rawRef !== undefined && rawRef.trim().length > 0) {
    if (containsRawUuid(rawRef)) {
      hadUnsafeParam = true
      referralInvalid = true
    } else {
      const normalized = normalizeReferralCodeInput(rawRef)
      if (normalized) {
        referralCode = normalized
      } else {
        referralInvalid = true
      }
    }
  }

  const referralMistyped = referralInvalid && /^[0-9a-f]{6,12}$/i.test(rawRef?.replace(/[\s-]/g, '') ?? '')

  const industry = parseSignupIndustry(readFirstSearchParam(rawSearchParams, 'industry'))

  return {
    ...(industry ? { industry } : {}),
    handoffToken,
    handoffRef: handoffToken ? makeShortRef(handoffToken, 'HO') : null,
    inviteCode,
    hadUnsafeParam,
    referralCode,
    referralInvalid,
    referralMistyped,
  }
}

export function resolveSignupMailTransportMode(env?: Readonly<Record<string, string | undefined>>): SignupMailTransportMode {
  const source = env ?? (typeof process !== 'undefined' ? process.env : {})
  const rawProfile = source.APP_PROFILE?.trim()
  const isLocal = rawProfile === undefined || rawProfile === '' || rawProfile === 'local'

  const sesConfigured = Boolean(source.AWS_SES_REGION?.trim() && source.AWS_SES_ACCESS_KEY_ID?.trim() && source.AWS_SES_SECRET_ACCESS_KEY?.trim())
  const explicitMailFlag = source.SIGNUP_MAIL_CONNECTED?.trim() === 'true' || source.SIGNUP_MAIL_CONNECTED?.trim() === '1'

  if (sesConfigured || explicitMailFlag) {
    return 'connected'
  }
  if (isLocal) {
    return 'local_dev'
  }
  return 'production_unconfigured'
}

export function isValidSignupEmail(value: string): boolean {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_EMAIL_LENGTH) return false
  return STRICT_EMAIL_RE.test(trimmed)
}

export function isValidEmailVerificationCode(value: string): boolean {
  if (typeof value !== 'string') return false
  return EMAIL_CODE_RE.test(value.trim())
}

export function isValidWorkspaceName(value: string): boolean {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  return trimmed.length >= 2 && trimmed.length <= 80
}

export function validateWorkspaceSlug(raw: string): SlugValidationResult {
  if (typeof raw !== 'string') return { ok: false, reason: 'empty' }
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { ok: false, reason: 'empty' }
  }
  if (RESERVED_SLUG_SET.has(trimmed.toLowerCase()) || RESERVED_SUBDOMAIN_WORDS.has(trimmed.toLowerCase())) {
    return { ok: false, reason: 'reserved' }
  }
  if (trimmed.includes('--')) {
    return { ok: false, reason: 'double_hyphen' }
  }
  if (!WORKSPACE_SLUG_RE.test(trimmed)) {
    return { ok: false, reason: 'invalid_format' }
  }
  if (matchesProtectedBrand(trimmed)) {
    return { ok: false, reason: 'brand' }
  }
  return { ok: true, slug: trimmed }
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

function sanitizeDocUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || containsRawUuid(trimmed)) return null
  if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.startsWith('/\\')) {
    return trimmed
  }
  if (trimmed.startsWith('https://')) {
    try {
      const parsed = new URL(trimmed)
      if (parsed.protocol === 'https:') return parsed.toString()
    } catch {
      return null
    }
  }
  return null
}

export function normalizeLegalLedger(raw: unknown): readonly SignupLegalDocVersion[] {
  if (!Array.isArray(raw) || raw.length === 0) return DEFAULT_SIGNUP_LEGAL_LEDGER
  const parsed: SignupLegalDocVersion[] = []
  const seen = new Set<SignupLegalDocKind>()

  for (const item of raw) {
    if (!isPlainObject(item)) continue
    const rawKind = typeof item.kind === 'string' ? item.kind.trim().toUpperCase() : ''
    if (!ALLOWED_LEGAL_KIND_SET.has(rawKind)) continue
    const kind = rawKind as SignupLegalDocKind
    if (seen.has(kind)) continue
    seen.add(kind)

    const rawVersion = typeof item.version === 'string' ? item.version.trim() : ''
    const version = SAFE_VERSION_RE.test(rawVersion) ? rawVersion : 'v1.0'
    const required = typeof item.required === 'boolean' ? item.required : true
    const finalized = item.finalized === true
    const documentUrl = finalized ? sanitizeDocUrl(item.documentUrl) : null

    parsed.push({ kind, version, required, finalized, documentUrl })
  }

  return parsed.length > 0 ? parsed : DEFAULT_SIGNUP_LEGAL_LEDGER
}

export function areAllRequiredAgreementsAccepted(ledger: readonly SignupLegalDocVersion[], acceptedKinds: ReadonlySet<SignupLegalDocKind>): boolean {
  if (ledger.length === 0) return false
  const requiredDocs = ledger.filter((doc) => doc.required)
  if (requiredDocs.length === 0) return false
  return requiredDocs.every((doc) => acceptedKinds.has(doc.kind))
}

export function sanitizeOnboardingPath(raw: unknown): string {
  if (typeof raw !== 'string') return '/onboarding'
  const trimmed = raw.trim()
  if (!trimmed || containsRawUuid(trimmed)) return '/onboarding'
  if (trimmed === '/onboarding' || trimmed.startsWith('/onboarding?') || trimmed.startsWith('/onboarding/')) {
    if (!trimmed.startsWith('//') && !trimmed.startsWith('/\\')) {
      return trimmed
    }
  }
  return '/onboarding'
}

function extractErrorCode(obj: Record<string, unknown>): string {
  if (typeof obj.code === 'string') return obj.code.trim().toLowerCase()
  if (isPlainObject(obj.error) && typeof obj.error.code === 'string') return obj.error.code.trim().toLowerCase()
  if (typeof obj.error === 'string') return obj.error.trim().toLowerCase()
  return ''
}

function extractStateString(obj: Record<string, unknown>): string {
  if (typeof obj.state === 'string') return obj.state.trim().toLowerCase()
  if (typeof obj.status === 'string') return obj.status.trim().toLowerCase()
  return ''
}

function resolveRetryAfterHours(obj: Record<string, unknown>): number {
  const sec =
    typeof obj.retryAfterSec === 'number' && Number.isFinite(obj.retryAfterSec) && obj.retryAfterSec > 0
      ? obj.retryAfterSec
      : typeof obj.cooldownSec === 'number' && Number.isFinite(obj.cooldownSec) && obj.cooldownSec > 0
        ? obj.cooldownSec
        : 24 * 3600
  const hours = Math.ceil(sec / 3600)
  return Math.min(Math.max(hours, 1), 72)
}

function normalizeRiskCategory(raw: unknown): RiskRejectionCategory {
  if (typeof raw !== 'string') return 'general_review'
  const cleaned = raw.trim().toLowerCase()
  if (cleaned === 'account_environment' || cleaned === 'verification_anomaly' || cleaned === 'policy_restriction' || cleaned === 'general_review') {
    return cleaned
  }
  return 'general_review'
}

export function normalizeEmailCodeResponse(httpStatus: number, raw: unknown, currentTransportMode: SignupMailTransportMode): EmailCodeSendOutcome {
  const obj = isPlainObject(raw) ? raw : {}
  const errCode = extractErrorCode(obj)

  if (httpStatus === 404 || httpStatus === 501 || errCode === 'not_implemented') {
    return { kind: 'backend_pending' }
  }

  if (
    currentTransportMode === 'production_unconfigured' ||
    errCode === 'mail_not_connected' ||
    errCode === 'email_channel_unconfigured' ||
    obj.mailChannelConnected === false
  ) {
    return { kind: 'mail_unconfigured' }
  }

  if (httpStatus === 429 || errCode === 'device_limit_exceeded' || errCode === 'signup_device_rate_limited' || errCode === 'too_many_signups_on_device') {
    return { kind: 'device_limited', retryAfterHours: resolveRetryAfterHours(obj) }
  }

  if (httpStatus === 400 && (errCode === 'invalid_email' || errCode === 'invalid_input')) {
    return { kind: 'invalid_email' }
  }

  if (httpStatus >= 200 && httpStatus < 300) {
    const rawChallenge = typeof obj.challengeId === 'string' && obj.challengeId.trim().length > 0 ? obj.challengeId.trim() : 'chg_default'
    const rawDevCode = typeof obj.devCode === 'string' ? obj.devCode.trim() : ''
    const devCode = EMAIL_CODE_RE.test(rawDevCode) ? rawDevCode : null
    const expiresInSec = typeof obj.expiresInSec === 'number' && Number.isFinite(obj.expiresInSec) && obj.expiresInSec >= 1 ? Math.floor(obj.expiresInSec) : 600
    const cooldownSec = typeof obj.cooldownSec === 'number' && Number.isFinite(obj.cooldownSec) && obj.cooldownSec >= 0 ? Math.floor(obj.cooldownSec) : 60
    const legalDocs = Array.isArray(obj.legalDocs) ? normalizeLegalLedger(obj.legalDocs) : undefined

    return {
      kind: 'sent',
      challengeId: rawChallenge,
      devCode,
      expiresInSec,
      cooldownSec,
      ...(legalDocs ? { legalDocs } : {}),
    }
  }

  return { kind: 'transient_error' }
}

export function normalizeSignupCompleteResponse(
  httpStatus: number,
  raw: unknown,
  fallbackInput: {
    readonly workspaceName: string
    readonly workspaceSlug: string
    readonly email: string
    readonly siteDomain?: string
  },
): SignupCompleteOutcome {
  const obj = isPlainObject(raw) ? raw : {}
  const errCode = extractErrorCode(obj)
  const stateVal = extractStateString(obj)

  if (httpStatus === 404 || httpStatus === 501 || errCode === 'not_implemented') {
    return { kind: 'backend_pending' }
  }

  if (httpStatus === 429 || errCode === 'device_limit_exceeded' || errCode === 'signup_device_rate_limited' || errCode === 'too_many_signups_on_device') {
    return { kind: 'device_limited', retryAfterHours: resolveRetryAfterHours(obj) }
  }

  // 风控拒绝严格白名单脱敏：丢弃一切 ruleId、threshold、riskScore、fingerprintScore 与原始文案
  if (
    errCode === 'risk_rejected' ||
    errCode === 'risk_denied' ||
    errCode === 'compliance_hold' ||
    stateVal === 'risk_rejected' ||
    stateVal === 'risk_denied' ||
    (httpStatus === 403 && (Boolean(obj.reasonCategory) || Boolean(obj.riskCategory) || errCode.includes('risk')))
  ) {
    return {
      kind: 'risk_rejected',
      category: normalizeRiskCategory(obj.reasonCategory ?? obj.riskCategory ?? obj.category),
    }
  }

  if (httpStatus === 410 || errCode === 'code_expired' || errCode === 'otp_expired' || errCode === 'expired' || stateVal === 'code_expired') {
    return { kind: 'code_expired' }
  }

  if (httpStatus === 401 || errCode === 'invalid_code' || errCode === 'otp_invalid' || errCode === 'unauthenticated') {
    return { kind: 'code_invalid' }
  }

  if (errCode === 'already_member') {
    return { kind: 'already_member' }
  }

  if (errCode === 'industry_unavailable') {
    return { kind: 'industry_unavailable' }
  }

  if ((httpStatus === 409 && errCode !== 'legal_version_changed') || errCode === 'slug_taken' || errCode === 'conflict' || errCode === 'slug_conflict') {
    return { kind: 'slug_conflict' }
  }

  if (httpStatus >= 400 && httpStatus < 500 && errCode === 'referral_invalid') {
    const rawReason = obj.reason ?? (isPlainObject(obj.referralOutcome) ? obj.referralOutcome.reason : undefined)
    return { kind: 'referral_invalid', reason: mapReferralReasonCode(rawReason) }
  }

  if (httpStatus >= 200 && httpStatus < 300) {
    const tenantObj = isPlainObject(obj.tenant) ? obj.tenant : null
    const rawName =
      typeof obj.workspaceName === 'string' && obj.workspaceName.trim().length > 0
        ? obj.workspaceName.trim()
        : tenantObj && typeof tenantObj.name === 'string' && tenantObj.name.trim().length > 0
          ? tenantObj.name.trim()
          : fallbackInput.workspaceName.trim()
    const rawSlugCandidate =
      typeof obj.workspaceSlug === 'string' && obj.workspaceSlug.trim().length > 0
        ? obj.workspaceSlug.trim()
        : tenantObj && typeof tenantObj.slug === 'string' && tenantObj.slug.trim().length > 0
          ? tenantObj.slug.trim()
          : fallbackInput.workspaceSlug.trim()
    const validSlugRes = validateWorkspaceSlug(rawSlugCandidate)
    const safeSlug = validSlugRes.ok ? validSlugRes.slug : fallbackInput.workspaceSlug.trim()

    const rawTenantId =
      typeof obj.tenantId === 'string' && obj.tenantId.trim().length > 0
        ? obj.tenantId.trim()
        : tenantObj && typeof tenantObj.id === 'string' && tenantObj.id.trim().length > 0
          ? tenantObj.id.trim()
          : safeSlug

    const safeDomain =
      fallbackInput.siteDomain && /^[a-z0-9.-]+$/i.test(fallbackInput.siteDomain.trim()) && !containsRawUuid(fallbackInput.siteDomain)
        ? fallbackInput.siteDomain.trim().toLowerCase()
        : 'sites.localhost'

    const referralOutcome = normalizeReferralOutcome(obj.referralOutcome)

    return {
      kind: 'completed',
      summary: {
        workspaceName: redactRawUuid(rawName, 'WSP'),
        workspaceSlug: safeSlug,
        subdomainHost: `${safeSlug}.${safeDomain}`,
        ownerEmail: redactRawUuid(fallbackInput.email.trim().toLowerCase(), 'EML'),
        workspaceRef: makeShortRef(rawTenantId, 'TNT'),
        onboardingPath: sanitizeOnboardingPath(obj.onboardingPath ?? obj.redirectTo),
        ...(referralOutcome ? { referralOutcome } : {}),
      },
    }
  }

  return { kind: 'transient_error' }
}
