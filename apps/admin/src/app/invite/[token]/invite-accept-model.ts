// 邀请接受五态与回执（UI-AU-07）纯领域模型（RSC-safe，无 client 指令，零硬编码色值）。
import type { EnabledAdminLocale } from '@platform/i18n'
import { type AssignableInviteRole, containsRawUuid, isAssignableInviteRole, redactRawUuid } from '@/app/settings/members/members-invite-model'
import type zhMessages from './messages.zh-CN.json'

export type InviteAcceptMessages = typeof zhMessages

export type InviteAcceptViewState =
  | 'loading'
  | 'valid'
  | 'memberok'
  | 'expired'
  | 'email_mismatch'
  | 'already_member'
  | 'seat_full'
  | 'backend_pending'
  | 'invalid_token'
  | 'load_error'

export interface InviteAcceptSnapshot {
  readonly viewState: InviteAcceptViewState
  readonly workspaceName: string
  readonly role: AssignableInviteRole | null
  readonly invitedEmail: string
  readonly currentEmail: string | null
  readonly expiresAt: string | null
  readonly authenticated: boolean
}

const SAFE_INVITE_PARAM_RE = /^[A-Za-z0-9_-]{8,256}$/

/**
 * 严格校验邀请令牌格式：8..256 位 URL 安全字符，且严禁将原始 36 位 UUID 当作明文令牌放行。
 */
export function isSafeInviteToken(candidate: unknown): candidate is string {
  if (typeof candidate !== 'string') return false
  const trimmed = candidate.trim()
  if (!SAFE_INVITE_PARAM_RE.test(trimmed)) return false
  if (containsRawUuid(trimmed)) return false
  return true
}

export function buildInviteLoginRedirectHref(candidate: string): string {
  if (!isSafeInviteToken(candidate)) return '/login'
  const nextPath = `/invite/${candidate.trim()}`
  return `/login?next=${encodeURIComponent(nextPath)}`
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

function extractErrorCode(raw: Record<string, unknown>): string {
  if (typeof raw.code === 'string') return raw.code.trim().toLowerCase()
  if (isPlainObject(raw.error) && typeof raw.error.code === 'string') return raw.error.code.trim().toLowerCase()
  if (typeof raw.error === 'string') return raw.error.trim().toLowerCase()
  return ''
}

function extractInviteStateValue(raw: Record<string, unknown>): string {
  if (typeof raw.state === 'string') return raw.state.trim().toLowerCase()
  if (typeof raw.status === 'string') return raw.status.trim().toLowerCase()
  return ''
}

function parseSharedFields(raw: Record<string, unknown>, hasSession: boolean) {
  const source = isPlainObject(raw.invite) ? { ...raw, ...raw.invite } : raw
  const rawWorkspace =
    typeof source.workspaceName === 'string' ? source.workspaceName.trim() : typeof source.tenantName === 'string' ? source.tenantName.trim() : ''
  const rawRole = typeof source.role === 'string' ? source.role.trim().toUpperCase() : ''
  const rawInvitedEmail = typeof source.invitedEmail === 'string' ? source.invitedEmail.trim() : typeof source.email === 'string' ? source.email.trim() : ''
  const rawCurrentEmail =
    typeof source.currentEmail === 'string' ? source.currentEmail.trim() : typeof source.viewerEmail === 'string' ? source.viewerEmail.trim() : ''
  const rawExpires = typeof source.expiresAt === 'string' ? source.expiresAt.trim() : typeof source.expiresAtIso === 'string' ? source.expiresAtIso.trim() : ''

  const authenticated = typeof source.authenticated === 'boolean' ? source.authenticated : hasSession

  return {
    workspaceName: rawWorkspace ? redactRawUuid(rawWorkspace, 'WSP') : '',
    role: isAssignableInviteRole(rawRole) ? rawRole : null,
    invitedEmail: rawInvitedEmail ? redactRawUuid(rawInvitedEmail, 'EML') : '',
    currentEmail: rawCurrentEmail ? redactRawUuid(rawCurrentEmail, 'EML') : null,
    expiresAt: rawExpires && !containsRawUuid(rawExpires) ? rawExpires : null,
    authenticated,
  }
}

export function buildInitialInviteSnapshot(candidate: string, hasSession = true): InviteAcceptSnapshot {
  if (!isSafeInviteToken(candidate)) {
    return {
      viewState: 'invalid_token',
      workspaceName: '',
      role: null,
      invitedEmail: '',
      currentEmail: null,
      expiresAt: null,
      authenticated: hasSession,
    }
  }
  return {
    viewState: 'loading',
    workspaceName: '',
    role: null,
    invitedEmail: '',
    currentEmail: null,
    expiresAt: null,
    authenticated: hasSession,
  }
}

export function normalizeInviteInspectionResponse(httpStatus: number, raw: unknown, opts?: { hasSession?: boolean; nowMs?: number }): InviteAcceptSnapshot {
  const hasSession = opts?.hasSession ?? true
  const nowMs = opts?.nowMs ?? Date.now()
  const obj = isPlainObject(raw) ? raw : {}
  const fields = parseSharedFields(obj, hasSession)
  const stateVal = extractInviteStateValue(obj)
  const errCode = extractErrorCode(obj)

  if (httpStatus === 501 || (httpStatus === 404 && !stateVal && !errCode)) {
    return { ...fields, viewState: 'backend_pending' }
  }

  if (errCode === 'invalid_token' || errCode === 'invite_not_found' || stateVal === 'invalid_token') {
    return { ...fields, viewState: 'invalid_token' }
  }

  const expiresMs = fields.expiresAt ? Date.parse(fields.expiresAt) : Number.NaN
  const serverExplicitlyValid = httpStatus >= 200 && httpStatus < 300 && stateVal === 'valid'
  const expiredByTime = Number.isFinite(expiresMs) && expiresMs <= nowMs && (opts?.nowMs !== undefined || !serverExplicitlyValid)

  if (
    httpStatus === 410 ||
    stateVal === 'expired' ||
    stateVal === 'revoked' ||
    errCode === 'expired' ||
    errCode === 'invite_expired' ||
    errCode === 'revoked' ||
    expiredByTime
  ) {
    return { ...fields, viewState: 'expired' }
  }

  if (stateVal === 'already_member' || errCode === 'already_member' || (httpStatus === 409 && errCode !== 'seat_full')) {
    return { ...fields, viewState: 'already_member' }
  }

  if (
    httpStatus === 412 ||
    stateVal === 'seat_full' ||
    stateVal === 'teamcap' ||
    errCode === 'precondition_failed' ||
    errCode === 'seat_full' ||
    errCode === 'teamcap'
  ) {
    return { ...fields, viewState: 'seat_full' }
  }

  const mismatchByAddress = Boolean(fields.invitedEmail && fields.currentEmail) && fields.invitedEmail.toLowerCase() !== fields.currentEmail?.toLowerCase()

  if (stateVal === 'email_mismatch' || errCode === 'email_mismatch' || httpStatus === 403 || mismatchByAddress) {
    return { ...fields, viewState: 'email_mismatch' }
  }

  if (stateVal === 'accepted' || stateVal === 'memberok') {
    return { ...fields, viewState: 'memberok' }
  }

  if (httpStatus === 401) {
    return { ...fields, authenticated: false, viewState: 'valid' }
  }

  if (httpStatus >= 200 && httpStatus < 300 && (stateVal === 'valid' || stateVal === 'pending' || stateVal === '')) {
    return { ...fields, viewState: 'valid' }
  }

  return { ...fields, viewState: 'load_error' }
}

export function classifyInviteAcceptResult(
  httpStatus: number,
  raw: unknown,
  prev: InviteAcceptSnapshot,
): { nextSnapshot: InviteAcceptSnapshot; transientError: boolean } {
  const obj = isPlainObject(raw) ? raw : {}
  const fields = parseSharedFields(obj, prev.authenticated)

  if (httpStatus >= 200 && httpStatus < 300) {
    return {
      nextSnapshot: {
        ...prev,
        workspaceName: fields.workspaceName || prev.workspaceName,
        role: fields.role ?? prev.role,
        invitedEmail: fields.invitedEmail || prev.invitedEmail,
        viewState: 'memberok',
      },
      transientError: false,
    }
  }

  if (httpStatus === 404 || httpStatus === 501) {
    return {
      nextSnapshot: { ...prev, viewState: 'backend_pending' },
      transientError: false,
    }
  }

  const classified = normalizeInviteInspectionResponse(httpStatus, raw, { hasSession: prev.authenticated })
  if (
    classified.viewState === 'expired' ||
    classified.viewState === 'email_mismatch' ||
    classified.viewState === 'already_member' ||
    classified.viewState === 'seat_full' ||
    classified.viewState === 'invalid_token'
  ) {
    return {
      nextSnapshot: {
        ...prev,
        workspaceName: classified.workspaceName || prev.workspaceName,
        role: classified.role ?? prev.role,
        invitedEmail: classified.invitedEmail || prev.invitedEmail,
        currentEmail: classified.currentEmail ?? prev.currentEmail,
        viewState: classified.viewState,
      },
      transientError: false,
    }
  }

  return {
    nextSnapshot: prev,
    transientError: true,
  }
}

export function formatInviteExpiry(iso: string | null | undefined, locale: EnabledAdminLocale, fallback: string): string {
  if (!iso || typeof iso !== 'string') return fallback
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return fallback
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  }).format(parsed)
}
