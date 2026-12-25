// 官网邀请码开户核验与一次性 Handoff 令牌交接纯领域模型（RSC-safe，无 client 指令，零硬编码色值）。
import enMessages from './messages.en.json'
import zhCnMessages from './messages.zh-CN.json'
import zhTwMessages from './messages.zh-TW.json'

export type InviteWireMessages = typeof zhCnMessages

export const INVITE_WIRE_LOCALES = ['en', 'zh-CN', 'zh-TW'] as const
export type InviteWireLocale = (typeof INVITE_WIRE_LOCALES)[number]

export const INVITE_VERIFY_ENDPOINT = '/api/signup/invite/verify'

export const SIGNUP_UTM_ALLOWED_PARAMS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'ref'] as const
export type SignupUtmParamKey = (typeof SIGNUP_UTM_ALLOWED_PARAMS)[number]

export type InviteTurnstileMode = 'configured' | 'local_dev_unconfigured' | 'production_unconfigured'

export interface InviteTurnstileConfig {
  readonly turnstileConfigured: boolean
  readonly siteKey: string | null
  readonly isProduction: boolean
  readonly mode: InviteTurnstileMode
}

export type InviteInputValidationResult =
  | { readonly ok: true; readonly normalizedCode: string }
  | { readonly ok: false; readonly reason: 'empty' | 'malformed' }

export type InviteServerVerdict = 'valid' | 'invalid' | 'used' | 'expired'

export type InviteVerifyOutcome =
  | { readonly kind: 'valid'; readonly handoffToken: string; readonly handoffRef: string; readonly expiresInSec: number; readonly referralCode?: string }
  | { readonly kind: 'invalid'; readonly refCode: string | null }
  | { readonly kind: 'used'; readonly refCode: string | null }
  | { readonly kind: 'expired'; readonly refCode: string | null }
  | { readonly kind: 'turnstile_failed' }
  | { readonly kind: 'backend_not_connected' }
  | { readonly kind: 'rate_limited'; readonly retryAfterSec: number }
  | { readonly kind: 'transient_error'; readonly refCode: string | null }

export type RawSearchParamsInput = URLSearchParams | Readonly<Record<string, string | string[] | undefined>> | string | null | undefined

export interface BuildAdminSignupHandoffUrlOptions {
  readonly handoffToken: string
  readonly referralCode?: string
  readonly searchParams?: RawSearchParamsInput
  readonly allowedAdminOrigins?: readonly string[]
}

const UUID_SINGLE_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const SAFE_HANDOFF_TOKEN_RE = /^[A-Za-z0-9_-]{8,256}$/
const SAFE_INVITE_ENVELOPE_RE = /^[A-Za-z0-9_-]{4,64}$/
const SAFE_TURNSTILE_SITE_KEY_RE = /^[A-Za-z0-9_-]{6,128}$/

function matchSingleLocaleToken(token: string): InviteWireLocale | null {
  const lower = token.trim().toLowerCase()
  if (!lower) return null
  if (lower === 'en' || lower.startsWith('en-')) return 'en'
  if (
    lower === 'zh-tw' ||
    lower === 'zh-hk' ||
    lower === 'zh-mo' ||
    lower === 'zh-hant' ||
    lower.startsWith('zh-tw-') ||
    lower.startsWith('zh-hk-') ||
    lower.startsWith('zh-mo-') ||
    lower.startsWith('zh-hant-')
  ) {
    return 'zh-TW'
  }
  if (lower === 'zh-cn' || lower === 'zh-sg' || lower === 'zh-hans' || lower === 'zh' || lower.startsWith('zh-')) {
    return 'zh-CN'
  }
  return null
}

export function normalizeInviteWireLocale(rawLocale?: string | null, acceptLanguage?: string | null): InviteWireLocale {
  if (typeof rawLocale === 'string' && rawLocale.trim().length > 0) {
    const direct = matchSingleLocaleToken(rawLocale)
    if (direct) return direct
  }
  if (typeof acceptLanguage === 'string' && acceptLanguage.trim().length > 0) {
    for (const part of acceptLanguage.split(',')) {
      const tag = part.split(';')[0] ?? ''
      const matched = matchSingleLocaleToken(tag)
      if (matched) return matched
    }
  }
  return 'zh-CN'
}

export function getInviteWireMessages(locale?: string | null): InviteWireMessages {
  const normalized = normalizeInviteWireLocale(locale)
  if (normalized === 'en') return enMessages
  if (normalized === 'zh-TW') return zhTwMessages
  return zhCnMessages
}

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

/**
 * 仅校验邀请码外层安全字符信封（非空且无空白/控制符/脚本符号），
 * 绝不在前端凭正则或白名单清单判定邀请码是否有效！有效性一律交由 POST /api/signup/invite/verify 服务端裁定。
 */
export function validateInviteCodeEnvelope(raw: string): InviteInputValidationResult {
  if (typeof raw !== 'string') return { ok: false, reason: 'empty' }
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { ok: false, reason: 'empty' }
  }
  if (!SAFE_INVITE_ENVELOPE_RE.test(trimmed)) {
    return { ok: false, reason: 'malformed' }
  }
  return { ok: true, normalizedCode: trimmed }
}

export function resolveInviteTurnstileConfig(env?: Readonly<Record<string, string | undefined>>): InviteTurnstileConfig {
  const source = env ?? (typeof process !== 'undefined' ? process.env : {})
  const candidateKey = source.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim() || source.TURNSTILE_SITE_KEY?.trim() || ''
  const turnstileConfigured = SAFE_TURNSTILE_SITE_KEY_RE.test(candidateKey)
  const siteKey = turnstileConfigured ? candidateKey : null

  const rawProfile = source.APP_PROFILE?.trim()
  const isProduction =
    rawProfile === 'production' || rawProfile === 'staging' || ((rawProfile === undefined || rawProfile === '') && source.NODE_ENV?.trim() === 'production')

  const mode: InviteTurnstileMode = turnstileConfigured ? 'configured' : isProduction ? 'production_unconfigured' : 'local_dev_unconfigured'

  return {
    turnstileConfigured,
    siteKey,
    isProduction,
    mode,
  }
}

function sanitizeAttributionValue(raw: string): string {
  const cleaned = raw.trim().slice(0, 120)
  if (!cleaned) return ''
  if (containsRawUuid(cleaned)) return ''
  for (let i = 0; i < cleaned.length; i += 1) {
    const code = cleaned.charCodeAt(i)
    if (code < 32 || code === 127) return ''
  }
  if (/[<>'"`]/.test(cleaned)) return ''
  return cleaned
}

function readRawParam(input: RawSearchParamsInput, key: string): string | undefined {
  if (!input) return undefined
  if (typeof input === 'string') {
    const params = new URLSearchParams(input.startsWith('?') ? input.slice(1) : input)
    return params.get(key) ?? undefined
  }
  if (input instanceof URLSearchParams) {
    return input.get(key) ?? undefined
  }
  const raw = input[key]
  const first = Array.isArray(raw) ? raw[0] : raw
  return typeof first === 'string' ? first : undefined
}

export function pickInviteAttributionParams(input: RawSearchParamsInput): Record<string, string> {
  const out: Record<string, string> = {}
  if (!input) return out
  for (const key of SIGNUP_UTM_ALLOWED_PARAMS) {
    const rawVal = readRawParam(input, key)
    if (rawVal) {
      const safe = sanitizeAttributionValue(rawVal)
      if (safe) out[key] = safe
    }
  }
  return out
}

function parseSingleHttpOrigin(rawUrl: string): string | null {
  if (typeof rawUrl !== 'string') return null
  const trimmed = rawUrl.trim()
  if (!trimmed || trimmed.startsWith('//')) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  if (parsed.username || parsed.password) return null
  if (!parsed.hostname) return null
  return parsed.origin
}

export function parseSafeAdminOrigin(adminUrl: string, allowedOrigins?: readonly string[]): string | null {
  const origin = parseSingleHttpOrigin(adminUrl)
  if (!origin) return null

  if (allowedOrigins && allowedOrigins.length > 0) {
    const allowSet = new Set<string>()
    for (const item of allowedOrigins) {
      const parsedAllowed = parseSingleHttpOrigin(item)
      if (parsedAllowed) allowSet.add(parsedAllowed)
    }
    if (!allowSet.has(origin)) return null
  }

  return origin
}

export function resolveSafeAdminLoginHref(adminUrl: string, allowedOrigins?: readonly string[]): string | null {
  const origin = parseSafeAdminOrigin(adminUrl, allowedOrigins)
  if (!origin) return null
  return `${origin}/login`
}

/**
 * 邀请码核验通过后，仅使用服务端返回的一次性 handoffToken 构造前往 apps/admin /signup 的安全跳转 URL：
 * - 固定目标路径为 /signup，仅校验并放行受信任白名单 ADMIN_URL 源（防开放重定向与 javascript:/data: 注入）；
 * - 仅携带 handoff=<token> 与白名单 UTM / ref 归因参数；
 * - 严禁携带原始邀请码明文（invite/inviteCode）、邮箱、公司名或任何 36 位原始 UUID。
 */
export function buildAdminSignupHandoffUrl(adminUrl: string, options: BuildAdminSignupHandoffUrlOptions): string | null {
  const origin = parseSafeAdminOrigin(adminUrl, options.allowedAdminOrigins)
  if (!origin) return null
  if (!isSafeHandoffToken(options.handoffToken)) return null

  const target = new URL('/signup', origin)
  target.searchParams.set('handoff', options.handoffToken.trim())
  if (options.referralCode) target.searchParams.set('referral', options.referralCode)

  const attribution = pickInviteAttributionParams(options.searchParams)
  for (const key of SIGNUP_UTM_ALLOWED_PARAMS) {
    // Signup reads ?ref= before ?referral=, so a campaign ref must not overwrite the verified referral code
    if (key === 'ref' && options.referralCode) continue
    const val = attribution[key]
    if (val) target.searchParams.set(key, val)
  }

  return target.toString()
}

function extractSafeDiagnosticRef(record: Record<string, unknown> | null): string | null {
  if (!record) return null
  const raw = record.requestId ?? record.auditId ?? record.inviteId ?? record.traceId
  if (typeof raw !== 'string' || raw.trim().length === 0) return null
  const trimmed = raw.trim()
  if (containsRawUuid(trimmed)) {
    return makeShortRef(trimmed.toLowerCase(), 'REF')
  }
  if (/^[A-Za-z0-9_-]{4,24}$/.test(trimmed)) {
    return trimmed
  }
  return makeShortRef(trimmed, 'REF')
}

function clampPositiveInt(candidate: unknown, min: number, max: number, fallback: number): number {
  const num = typeof candidate === 'number' ? candidate : typeof candidate === 'string' ? Number.parseInt(candidate.trim(), 10) : Number.NaN
  if (!Number.isFinite(num) || num <= 0) return fallback
  return Math.min(max, Math.max(min, Math.round(num)))
}

export function normalizeInviteVerifyResponse(status: number, body: unknown, retryAfterHeader?: string | null): InviteVerifyOutcome {
  if (status === 404 || status === 501) {
    return { kind: 'backend_not_connected' }
  }

  const record = body && typeof body === 'object' ? (body as Record<string, unknown>) : null
  const refCode = extractSafeDiagnosticRef(record)

  if (status === 429) {
    const retryAfterSec = clampPositiveInt(record?.retryAfterSec ?? retryAfterHeader, 1, 3600, 60)
    return { kind: 'rate_limited', retryAfterSec }
  }

  if (status >= 500) {
    return { kind: 'transient_error', refCode }
  }

  const rawVerdictField = record?.status ?? record?.verdict ?? record?.state ?? record?.code ?? record?.error
  const verdict = typeof rawVerdictField === 'string' ? rawVerdictField.trim().toLowerCase() : ''

  if (verdict === 'not_connected' || verdict === 'not_implemented') {
    return { kind: 'backend_not_connected' }
  }
  if (verdict === 'rate_limited' || verdict === 'too_many_requests') {
    const retryAfterSec = clampPositiveInt(record?.retryAfterSec ?? retryAfterHeader, 1, 3600, 60)
    return { kind: 'rate_limited', retryAfterSec }
  }
  if (verdict === 'turnstile_failed' || verdict === 'captcha_failed' || verdict === 'human_verification_failed') {
    return { kind: 'turnstile_failed' }
  }
  if (verdict === 'used' || verdict === 'invite_used' || verdict === 'exhausted' || verdict === 'redeemed') {
    return { kind: 'used', refCode }
  }
  if (verdict === 'expired' || verdict === 'invite_expired') {
    return { kind: 'expired', refCode }
  }
  if (verdict === 'invalid' || verdict === 'invite_invalid' || verdict === 'not_found' || verdict === 'badinvite') {
    return { kind: 'invalid', refCode }
  }
  if (status === 403) {
    return { kind: 'turnstile_failed' }
  }

  if (status >= 200 && status < 300 && verdict === 'valid') {
    const rawHandoffToken = record?.handoffToken ?? record?.token
    if (!isSafeHandoffToken(rawHandoffToken)) {
      return { kind: 'transient_error', refCode }
    }
    const cleanToken = rawHandoffToken.trim()
    const expiresInSec = clampPositiveInt(record?.expiresInSec, 60, 3600, 900)
    return {
      kind: 'valid',
      handoffToken: cleanToken,
      handoffRef: makeShortRef(cleanToken, 'HO'),
      expiresInSec,
      ...(typeof record?.referralCode === 'string' && /^[0-9A-F]{8}$/.test(record.referralCode) ? { referralCode: record.referralCode } : {}),
    }
  }

  return { kind: 'transient_error', refCode }
}
