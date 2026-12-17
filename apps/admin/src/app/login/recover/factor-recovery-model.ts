// 登录第二因素核验、一次性恢复码消耗与 72 小时安全冷静期申诉纯同构领域模型（无 client 指令、零硬编码色值）。
import { formatCountdownClock, formatLoginMessage, LIMITED_LOCKOUT_SEC, MAX_INVALID_CODE_ATTEMPTS, sanitizeLoginNextPath } from '../login-guard-model'
import type zhMessages from './messages.zh-CN.json'

export type FactorRecoveryMessages = typeof zhMessages

export type FactorRecoveryMode = 'totp' | 'recovery_code' | 'appeal'

export type FactorRecoveryStage = 'form' | 'verified_totp' | 'verified_recovery_code' | 'cooldown_hold' | 'limited' | 'not_connected' | 'server_error'

export type AdminNotificationChannel = 'in_app_only' | 'in_app_and_email'

export const RECOVERY_COOLDOWN_HOURS = 72
export const RECOVERY_COOLDOWN_SEC = RECOVERY_COOLDOWN_HOURS * 3_600
export const LOW_RECOVERY_CODES_THRESHOLD = 3
export const MAX_FACTOR_VERIFY_ATTEMPTS = MAX_INVALID_CODE_ATTEMPTS
export const FACTOR_LIMITED_LOCKOUT_SEC = LIMITED_LOCKOUT_SEC

export interface AppealFormValues {
  readonly workspaceIdentifier: string
  readonly accountEmail: string
  readonly businessDocumentNumber: string
  readonly alternateContact: string
}

export type AppealFieldKey = keyof AppealFormValues
export type FieldValidationReason = 'required' | 'invalid_format'
export type AppealFieldErrors = Partial<Record<AppealFieldKey, FieldValidationReason>>

export interface RecoveryCodeVerifiedReceipt {
  readonly remainingCodes: number
  readonly lowRemainingWarning: boolean
  readonly redirectTo: string
}

export interface AppealCooldownReceipt {
  readonly ticketCode: string
  readonly cooldownHours: number
  readonly cooldownRemainingSec: number
  readonly notifiedAllAdmins: true
  readonly notificationChannel: AdminNotificationChannel
}

export type FactorVerifyOutcome =
  | { readonly outcome: 'verified_totp'; readonly sessionCompleted: true; readonly redirectTo: string }
  | { readonly outcome: 'verified_recovery_code'; readonly sessionCompleted: true; readonly receipt: RecoveryCodeVerifiedReceipt }
  | { readonly outcome: 'recovery_code_consumed'; readonly sessionCompleted: false; readonly failedAttempts: number }
  | { readonly outcome: 'invalid_code'; readonly sessionCompleted: false; readonly failedAttempts: number }
  | { readonly outcome: 'limited'; readonly sessionCompleted: false; readonly failedAttempts: number; readonly retryAfterSec: number }
  | { readonly outcome: 'not_connected'; readonly sessionCompleted: false }
  | { readonly outcome: 'server_error'; readonly sessionCompleted: false }

export type AppealSubmitOutcome =
  | { readonly outcome: 'cooldown_hold'; readonly sessionCompleted: false; readonly receipt: AppealCooldownReceipt }
  | { readonly outcome: 'limited'; readonly sessionCompleted: false; readonly retryAfterSec: number }
  | { readonly outcome: 'not_connected'; readonly sessionCompleted: false }
  | { readonly outcome: 'server_error'; readonly sessionCompleted: false }

const UUID_SINGLE_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const SAFE_CHALLENGE_TOKEN_RE = /^[A-Za-z0-9_.:-]{4,128}$/
const TOTP_SIX_DIGITS_RE = /^\d{6}$/
const RECOVERY_CODE_FORMAT_RE = /^[A-Za-z0-9]{4}-[A-Za-z0-9]{4}$/
const WORKSPACE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/
const STRICT_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const BUSINESS_DOC_RE = /^[A-Za-z0-9][A-Za-z0-9./_-]{3,63}$/
const PHONE_CONTACT_RE = /^\+?[0-9][0-9\s()-]{5,22}[0-9]$/
const SAFE_TICKET_CODE_RE = /^APL-[A-Z0-9]{6}$/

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

export function makeShortRefCode(seed: string, prefix = 'REF'): string {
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
  return value.replace(UUID_GLOBAL_RE, (matched) => makeShortRefCode(matched.toLowerCase(), safePrefix))
}

export function parseRecoveryEntryMode(raw: unknown): FactorRecoveryMode {
  if (typeof raw !== 'string') return 'totp'
  const normalized = raw.trim().toLowerCase()
  if (normalized === 'recovery_code' || normalized === 'recovery') return 'recovery_code'
  if (normalized === 'appeal') return 'appeal'
  return 'totp'
}

/**
 * 严格白名单净化核验通过后的站内回跳路径：
 * 仅允许单斜杠站内路径（且拦截 //evil、外部协议、反斜杠、.. 穿越及 /login* 自循环），不合法时一律回退到 '/'。
 */
export function sanitizeRecoveryNextPath(raw: unknown, fallback = '/'): string {
  const safePrimary = sanitizeLoginNextPath(raw)
  if (safePrimary) return safePrimary
  const safeFallback = sanitizeLoginNextPath(fallback)
  return safeFallback ?? '/'
}

/**
 * 净化 URL challenge 查询参数：拒绝超长、非法字符以及含原始 36 位 UUID 的明文标识，避免任何原始 UUID 透入组件树。
 */
export function sanitizeChallengeToken(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  if (!SAFE_CHALLENGE_TOKEN_RE.test(trimmed)) return ''
  if (containsRawUuid(trimmed)) return ''
  return trimmed
}

/**
 * 生成统一脱敏申诉工单编号（固定形如 APL-XXXXXX），彻底剥离原始 36 位 UUID 与任何可能携带账号存在性差异的前缀。
 */
export function formatSafeTicketCode(rawId: unknown, fallbackSeed = 'APPEAL'): string {
  if (typeof rawId === 'string') {
    const trimmed = rawId.trim()
    if (SAFE_TICKET_CODE_RE.test(trimmed) && !containsRawUuid(trimmed)) {
      return trimmed
    }
    if (trimmed.length > 0) {
      return makeShortRefCode(trimmed.toLowerCase(), 'APL')
    }
  }
  return makeShortRefCode(fallbackSeed, 'APL')
}

export function validateTotpCode(
  raw: string,
): { readonly valid: true; readonly normalized: string } | { readonly valid: false; readonly reason: FieldValidationReason } {
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  if (trimmed.length === 0) return { valid: false, reason: 'required' }
  if (!TOTP_SIX_DIGITS_RE.test(trimmed)) return { valid: false, reason: 'invalid_format' }
  return { valid: true, normalized: trimmed }
}

export function validateRecoveryCode(
  raw: string,
): { readonly valid: true; readonly normalized: string } | { readonly valid: false; readonly reason: FieldValidationReason } {
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  if (trimmed.length === 0) return { valid: false, reason: 'required' }
  if (!RECOVERY_CODE_FORMAT_RE.test(trimmed)) return { valid: false, reason: 'invalid_format' }
  return { valid: true, normalized: trimmed.toUpperCase() }
}

function isValidStrictEmail(candidate: string): boolean {
  return candidate.length > 0 && candidate.length <= 254 && !/\s/.test(candidate) && STRICT_EMAIL_RE.test(candidate)
}

function isValidAlternateContact(candidate: string): boolean {
  if (candidate.length === 0 || candidate.length > 254) return false
  if (isValidStrictEmail(candidate)) return true
  if (candidate.length > 32 || !PHONE_CONTACT_RE.test(candidate)) return false
  const digitCount = candidate.replace(/\D/g, '').length
  return digitCount >= 7 && digitCount <= 15
}

export function validateAppealForm(
  values: AppealFormValues,
):
  | { readonly valid: true; readonly normalized: AppealFormValues; readonly errors: AppealFieldErrors }
  | { readonly valid: false; readonly errors: AppealFieldErrors } {
  const ws = typeof values.workspaceIdentifier === 'string' ? values.workspaceIdentifier.trim() : ''
  const email = typeof values.accountEmail === 'string' ? values.accountEmail.trim() : ''
  const doc = typeof values.businessDocumentNumber === 'string' ? values.businessDocumentNumber.trim() : ''
  const contact = typeof values.alternateContact === 'string' ? values.alternateContact.trim() : ''

  const errors: AppealFieldErrors = {}

  if (!ws) errors.workspaceIdentifier = 'required'
  else if (!WORKSPACE_ID_RE.test(ws)) errors.workspaceIdentifier = 'invalid_format'

  if (!email) errors.accountEmail = 'required'
  else if (!isValidStrictEmail(email)) errors.accountEmail = 'invalid_format'

  if (!doc) errors.businessDocumentNumber = 'required'
  else if (!BUSINESS_DOC_RE.test(doc)) errors.businessDocumentNumber = 'invalid_format'

  if (!contact) errors.alternateContact = 'required'
  else if (!isValidAlternateContact(contact)) errors.alternateContact = 'invalid_format'

  if (Object.keys(errors).length > 0) {
    return { valid: false, errors }
  }

  return {
    valid: true,
    normalized: {
      workspaceIdentifier: ws,
      accountEmail: email,
      businessDocumentNumber: doc,
      alternateContact: contact,
    },
    errors: {},
  }
}

export function formatCooldownHms(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0))
  const hours = String(Math.floor(clamped / 3_600)).padStart(2, '0')
  const minutes = String(Math.floor((clamped % 3_600) / 60)).padStart(2, '0')
  const seconds = String(clamped % 60).padStart(2, '0')
  return `${hours}:${minutes}:${seconds}`
}

export { formatCountdownClock, formatLoginMessage }

function extractErrorCode(obj: Record<string, unknown>): string {
  if (typeof obj.code === 'string') return obj.code.trim().toLowerCase()
  if (typeof obj.reason === 'string') return obj.reason.trim().toLowerCase()
  if (isPlainObject(obj.error) && typeof obj.error.code === 'string') return obj.error.code.trim().toLowerCase()
  if (typeof obj.error === 'string') return obj.error.trim().toLowerCase()
  return ''
}

function extractRetryAfterSec(obj: Record<string, unknown>, fallback = FACTOR_LIMITED_LOCKOUT_SEC): number {
  const raw = typeof obj.retryAfterSec === 'number' ? obj.retryAfterSec : typeof obj.retry_after_sec === 'number' ? obj.retry_after_sec : Number.NaN
  if (Number.isFinite(raw) && raw > 0) {
    return Math.max(1, Math.min(86_400, Math.ceil(raw)))
  }
  return fallback
}

function extractRemainingRecoveryCodes(obj: Record<string, unknown>): number {
  const candidate =
    typeof obj.remainingCodes === 'number'
      ? obj.remainingCodes
      : typeof obj.remainingRecoveryCodes === 'number'
        ? obj.remainingRecoveryCodes
        : typeof obj.remaining === 'number'
          ? obj.remaining
          : 0
  if (!Number.isFinite(candidate)) return 0
  return Math.max(0, Math.min(99, Math.floor(candidate)))
}

const CONSUMED_RECOVERY_ERROR_CODES = new Set(['recovery_code_consumed', 'already_consumed', 'already_used', 'recovery_code_already_used', 'code_already_used'])

const RATE_LIMITED_ERROR_CODES = new Set(['limited', 'rate_limited', 'too_many_attempts', 'too_many_requests', 'locked'])

export function classifyFactorVerifyResponse(params: {
  readonly httpStatus: number
  readonly payload: unknown
  readonly mode: 'totp' | 'recovery_code'
  readonly normalizedCode: string
  readonly safeNextPath: string
  readonly prevFailedAttempts: number
  readonly consumedCodes: ReadonlySet<string>
}): FactorVerifyOutcome {
  const { httpStatus, payload, mode, normalizedCode, safeNextPath, prevFailedAttempts, consumedCodes } = params
  const obj = isPlainObject(payload) ? payload : {}
  const errorCode = extractErrorCode(obj)

  if (mode === 'recovery_code' && (consumedCodes.has(normalizedCode) || httpStatus === 409 || CONSUMED_RECOVERY_ERROR_CODES.has(errorCode))) {
    return {
      outcome: 'recovery_code_consumed',
      sessionCompleted: false,
      failedAttempts: prevFailedAttempts,
    }
  }

  if (httpStatus === 501 || (httpStatus === 404 && !CONSUMED_RECOVERY_ERROR_CODES.has(errorCode) && errorCode !== 'invalid_code')) {
    return {
      outcome: 'not_connected',
      sessionCompleted: false,
    }
  }

  if (httpStatus === 429 || RATE_LIMITED_ERROR_CODES.has(errorCode)) {
    return {
      outcome: 'limited',
      sessionCompleted: false,
      failedAttempts: Math.max(prevFailedAttempts + 1, MAX_FACTOR_VERIFY_ATTEMPTS + 1),
      retryAfterSec: extractRetryAfterSec(obj),
    }
  }

  const explicitlyRejected = obj.ok === false || obj.verified === false

  if (httpStatus >= 200 && httpStatus < 300 && !explicitlyRejected) {
    const safeRedirect = sanitizeRecoveryNextPath(obj.redirectTo ?? safeNextPath, safeNextPath)
    if (mode === 'totp') {
      return {
        outcome: 'verified_totp',
        sessionCompleted: true,
        redirectTo: safeRedirect,
      }
    }
    const remainingCodes = extractRemainingRecoveryCodes(obj)
    return {
      outcome: 'verified_recovery_code',
      sessionCompleted: true,
      receipt: {
        remainingCodes,
        lowRemainingWarning: remainingCodes <= LOW_RECOVERY_CODES_THRESHOLD,
        redirectTo: safeRedirect,
      },
    }
  }

  if (httpStatus === 400 || httpStatus === 401 || httpStatus === 403 || httpStatus === 422 || explicitlyRejected) {
    const nextFailed = prevFailedAttempts + 1
    if (nextFailed > MAX_FACTOR_VERIFY_ATTEMPTS) {
      return {
        outcome: 'limited',
        sessionCompleted: false,
        failedAttempts: nextFailed,
        retryAfterSec: extractRetryAfterSec(obj),
      }
    }
    return {
      outcome: 'invalid_code',
      sessionCompleted: false,
      failedAttempts: nextFailed,
    }
  }

  return {
    outcome: 'server_error',
    sessionCompleted: false,
  }
}

/**
 * 归一化 72 小时恢复申诉响应（强制执行防账号/邮箱枚举铁律）：
 * 无论后端载荷携带 accountExists / userFound / message 等何种内部状态，统一输出零差异的中性冷静期回执结构，
 * 绝不透传后端原始 message，并对工单编号执行确定性短码脱敏（零 36 位 UUID）。
 */
export function classifyAppealSubmitResponse(params: {
  readonly httpStatus: number
  readonly payload: unknown
  readonly requestSeed?: string
  readonly nowMs?: number
}): AppealSubmitOutcome {
  const { httpStatus, payload, requestSeed = 'APPEAL', nowMs = Date.now() } = params
  const obj = isPlainObject(payload) ? payload : {}
  const errorCode = extractErrorCode(obj)

  if (httpStatus === 501 || httpStatus === 404) {
    return {
      outcome: 'not_connected',
      sessionCompleted: false,
    }
  }

  if (httpStatus === 429 || RATE_LIMITED_ERROR_CODES.has(errorCode)) {
    return {
      outcome: 'limited',
      sessionCompleted: false,
      retryAfterSec: extractRetryAfterSec(obj),
    }
  }

  if (httpStatus >= 200 && httpStatus < 300) {
    const rawTicketId =
      typeof obj.ticketCode === 'string'
        ? obj.ticketCode
        : typeof obj.ticketId === 'string'
          ? obj.ticketId
          : typeof obj.caseId === 'string'
            ? obj.caseId
            : typeof obj.appealId === 'string'
              ? obj.appealId
              : ''
    const ticketCode = formatSafeTicketCode(rawTicketId, requestSeed)

    let cooldownRemainingSec = RECOVERY_COOLDOWN_SEC
    if (typeof obj.cooldownRemainingSec === 'number' && Number.isFinite(obj.cooldownRemainingSec) && obj.cooldownRemainingSec > 0) {
      cooldownRemainingSec = Math.min(RECOVERY_COOLDOWN_SEC, Math.max(1, Math.floor(obj.cooldownRemainingSec)))
    } else if (typeof obj.maturesAtIso === 'string') {
      const parsedMs = Date.parse(obj.maturesAtIso)
      if (Number.isFinite(parsedMs) && parsedMs > nowMs) {
        cooldownRemainingSec = Math.min(RECOVERY_COOLDOWN_SEC, Math.max(1, Math.ceil((parsedMs - nowMs) / 1000)))
      }
    }

    const mailConnectedAndSent = obj.mailSent === true || obj.emailDelivered === true || obj.notificationChannel === 'in_app_and_email'
    const notificationChannel: AdminNotificationChannel = mailConnectedAndSent ? 'in_app_and_email' : 'in_app_only'

    return {
      outcome: 'cooldown_hold',
      sessionCompleted: false,
      receipt: {
        ticketCode,
        cooldownHours: RECOVERY_COOLDOWN_HOURS,
        cooldownRemainingSec,
        notifiedAllAdmins: true,
        notificationChannel,
      },
    }
  }

  return {
    outcome: 'server_error',
    sessionCompleted: false,
  }
}
