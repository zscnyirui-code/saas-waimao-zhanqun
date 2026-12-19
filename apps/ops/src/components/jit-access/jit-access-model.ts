// 运营台逐次申请临时只读访问纯状态机模型（保持无 use client 以满足服务端与客户端共享边界）：
// - 单一授权范围强制校验（inquiries / profile / kyb_documents / appeal_evidence / risk_records）；
// - 完整覆盖 9 态状态机（SELF / MFA_FAILED / WAIT / ACT / REV / CANCEL / SCOPE / STALE / STOP）与未申请/待审初始态；
// - 无生效授权读取硬拦截 403（jit_access_required）、跨范围读取硬拦截 403（scope_mismatch）；
// - 有效只读生成可见水印标识并逐次追加不可篡改只读审计记录（auditLog）。

export const JIT_ACCESS_SCOPES = ['inquiries', 'profile', 'kyb_documents', 'appeal_evidence', 'risk_records'] as const
export type JitAccessScope = (typeof JIT_ACCESS_SCOPES)[number]

export const JIT_DURATION_MINUTES = [15, 30, 60] as const
export type JitDurationMinutes = (typeof JIT_DURATION_MINUTES)[number]

export const JIT_NINE_STATES = ['SELF', 'MFA_FAILED', 'WAIT', 'ACT', 'REV', 'CANCEL', 'SCOPE', 'STALE', 'STOP'] as const
export type JitCoreNineState = (typeof JIT_NINE_STATES)[number]

export type JitAccessState = 'UNREQUESTED' | 'PENDING_REVIEW' | JitCoreNineState
export type JitReviewMode = 'SECOND_PERSON' | 'DELAYED'
export type JitStaffActionType = 'TENANT_DATA_ACCESS' | 'KYB_DOCUMENT_VIEW'
export type JitStaleReason = 'countdown_expired' | 'ticket_closed'

export type JitAccessErrorCode =
  | 'invalid_scope'
  | 'invalid_duration'
  | 'reason_too_short'
  | 'staff_id_required'
  | 'effective_at_required'
  | 'effective_at_must_be_future'
  | 'self_review_forbidden'
  | 'mfa_totp_failed'
  | 'jit_access_required'
  | 'scope_mismatch'
  | 'effective_time_not_reached'
  | 'invalid_state_transition'

export interface JitLiveTenantSummary {
  readonly legalName: string
  readonly slug: string
  readonly primaryDomain: string | null
  readonly country: string | null
  readonly status: string
  readonly siteStatus: string
  readonly trustLevel: string
  readonly openAbuseReportCount: number
}

export interface JitReadAuditEntry {
  readonly auditId: string
  readonly watermarkBadge: string
  readonly staffActionId: string
  readonly actionType: JitStaffActionType
  readonly confidential: boolean
  readonly tenantId: string
  readonly ticketId: string | null
  readonly scope: JitAccessScope
  readonly readerStaffId: string
  readonly readerDisplayName: string | null
  readonly reason: string
  readonly readAt: string
  readonly readAtKl: string
}

export interface JitReadSummaryPayload {
  readonly auditId: string
  readonly watermarkBadge: string
  readonly staffActionId: string
  readonly tenantId: string
  readonly ticketId: string | null
  readonly scope: JitAccessScope
  readonly actionType: JitStaffActionType
  readonly confidential: boolean
  readonly readerStaffId: string
  readonly readerDisplayName: string | null
  readonly readAt: string
  readonly readAtKl: string
}

export interface JitAccessSession {
  readonly id: string
  readonly requestAuditRef: string
  readonly tenantId: string
  readonly ticketId: string | null
  readonly ticketClosed: boolean
  readonly state: JitAccessState
  readonly scope: JitAccessScope | null
  readonly actionType: JitStaffActionType | null
  readonly confidential: boolean
  readonly durationMinutes: JitDurationMinutes | null
  readonly reviewMode: JitReviewMode | null
  readonly initiatorStaffId: string | null
  readonly initiatorDisplayName: string | null
  readonly requestReason: string | null
  readonly requestedAt: string | null
  readonly scheduledEffectiveAt: string | null
  readonly effectiveAt: string | null
  readonly expiresAt: string | null
  readonly reviewerStaffId: string | null
  readonly reviewerDisplayName: string | null
  readonly reviewedAt: string | null
  readonly reviewReason: string | null
  readonly postReviewRequired: boolean
  readonly postReviewCompleted: boolean
  readonly mfaFailureCount: number
  readonly cancelledByStaffId: string | null
  readonly cancelledAt: string | null
  readonly cancelReason: string | null
  readonly stoppedByStaffId: string | null
  readonly stoppedAt: string | null
  readonly stopReason: string | null
  readonly staleReason: JitStaleReason | null
  readonly staleAt: string | null
  readonly lastDeniedScope: JitAccessScope | null
  readonly lastErrorCode: JitAccessErrorCode | null
  readonly lastReadSummary: JitReadSummaryPayload | null
  readonly auditLog: readonly JitReadAuditEntry[]
}

export interface SubmitJitAccessInput {
  readonly id?: string
  readonly requestAuditRef?: string
  readonly scope: JitAccessScope
  readonly durationMinutes: JitDurationMinutes
  readonly reviewMode: JitReviewMode
  readonly initiatorStaffId: string
  readonly initiatorDisplayName?: string | null
  readonly reason: string
  readonly ticketId?: string | null
  readonly scheduledEffectiveAt?: string | null
  readonly nowMs?: number
}

export interface ApproveJitAccessInput {
  readonly reviewerStaffId: string
  readonly reviewerDisplayName?: string | null
  readonly totpCode: string
  readonly expectedTotpCode?: string
  readonly reason: string
  readonly nowMs?: number
}

export interface CancelJitAccessInput {
  readonly cancelledByStaffId: string
  readonly reason: string
  readonly nowMs?: number
}

export interface StopJitAccessInput {
  readonly stoppedByStaffId: string
  readonly reason: string
  readonly nowMs?: number
}

export interface ReadJitSummaryInput {
  readonly requestedScope: JitAccessScope
  readonly readerStaffId: string
  readonly readerDisplayName?: string | null
  readonly nowMs?: number
  readonly ticketClosed?: boolean
}

export type JitTransitionResult =
  | { readonly ok: true; readonly status: 200; readonly session: JitAccessSession }
  | {
      readonly ok: false
      readonly status: 400 | 401 | 403 | 409
      readonly errorCode: JitAccessErrorCode
      readonly session: JitAccessSession
    }

export type JitReadResult =
  | {
      readonly ok: true
      readonly status: 200
      readonly summary: JitReadSummaryPayload
      readonly auditEntry: JitReadAuditEntry
      readonly session: JitAccessSession
    }
  | {
      readonly ok: false
      readonly status: 400 | 403
      readonly errorCode: JitAccessErrorCode
      readonly session: JitAccessSession
    }

export const MIN_JIT_REASON_LENGTH = 4
export const KUALA_LUMPUR_OFFSET_MS = 8 * 60 * 60 * 1000

const SIX_DIGIT_TOTP_RE = /^[0-9]{6}$/
const NAIVE_LOCAL_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/

let requestSeq = 0
let readAuditSeq = 0

function pad2(num: number): string {
  return String(num).padStart(2, '0')
}

function formatKlYmd(nowMs: number): string {
  const klDate = new Date(nowMs + KUALA_LUMPUR_OFFSET_MS)
  return `${klDate.getUTCFullYear()}${pad2(klDate.getUTCMonth() + 1)}${pad2(klDate.getUTCDate())}`
}

function createRequestIdentifiers(nowMs: number, customId?: string, customAuditRef?: string): { id: string; requestAuditRef: string } {
  requestSeq = (requestSeq + 1) % 100_000
  const ymd = formatKlYmd(nowMs)
  const seq = String(requestSeq).padStart(4, '0')
  return {
    id: customId && customId.trim() !== '' ? customId.trim() : `jit-act-${ymd}-${seq}`,
    requestAuditRef: customAuditRef && customAuditRef.trim() !== '' ? customAuditRef.trim() : `JIT-REQ-${ymd}-${seq}`,
  }
}

function createReadAuditIdentifier(nowMs: number): { auditId: string; watermarkBadge: string } {
  readAuditSeq = (readAuditSeq + 1) % 100_000
  const ymd = formatKlYmd(nowMs)
  const seq = String(readAuditSeq).padStart(4, '0')
  const auditId = `JIT-AUD-${ymd}-${seq}`
  return {
    auditId,
    watermarkBadge: `#${auditId}`,
  }
}

export function isValidJitScope(value: unknown): value is JitAccessScope {
  return typeof value === 'string' && (JIT_ACCESS_SCOPES as readonly string[]).includes(value)
}

export function isValidJitDuration(value: unknown): value is JitDurationMinutes {
  return typeof value === 'number' && (JIT_DURATION_MINUTES as readonly number[]).includes(value)
}

export function isValidJitReason(reason: string): boolean {
  if (typeof reason !== 'string') return false
  return reason.trim().length >= MIN_JIT_REASON_LENGTH
}

export function isValidJitTotpCode(code: string): boolean {
  if (typeof code !== 'string') return false
  return SIX_DIGIT_TOTP_RE.test(code)
}

export function resolveJitStaffActionMeta(scope: JitAccessScope): {
  readonly actionType: JitStaffActionType
  readonly confidential: boolean
} {
  if (scope === 'kyb_documents') {
    return { actionType: 'KYB_DOCUMENT_VIEW', confidential: false }
  }
  return { actionType: 'TENANT_DATA_ACCESS', confidential: true }
}

export function parseJitKualaLumpurInputToIso(raw: string): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (trimmed === '') return null

  const naiveMatch = NAIVE_LOCAL_DATETIME_RE.exec(trimmed)
  if (naiveMatch) {
    const [, y, m, d, hh, mm, ss = '00', ms = '000'] = naiveMatch
    const withOffset = `${y}-${m}-${d}T${hh}:${mm}:${ss}.${ms.padEnd(3, '0')}+08:00`
    const parsed = Date.parse(withOffset)
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null
  }

  const parsed = Date.parse(trimmed)
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null
}

export function formatJitKualaLumpurDateTime(isoOrMs: string | number): string {
  const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs)
  if (!Number.isFinite(ms)) return '—'
  const shifted = new Date(ms + KUALA_LUMPUR_OFFSET_MS)
  const datePart = `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`
  const timePart = `${pad2(shifted.getUTCHours())}:${pad2(shifted.getUTCMinutes())}:${pad2(shifted.getUTCSeconds())}`
  return `${datePart} ${timePart} UTC+8`
}

export function formatJitDateTimeLocalInput(ms: number): string {
  const shifted = new Date(ms + KUALA_LUMPUR_OFFSET_MS)
  return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}T${pad2(shifted.getUTCHours())}:${pad2(shifted.getUTCMinutes())}`
}

export function formatJitCountdown(
  targetIso: string | null,
  nowMs: number,
): { readonly remainingSeconds: number; readonly formatted: string; readonly expired: boolean } {
  if (!targetIso) {
    return { remainingSeconds: 0, formatted: '00:00', expired: true }
  }
  const targetMs = Date.parse(targetIso)
  if (!Number.isFinite(targetMs) || targetMs <= nowMs) {
    return { remainingSeconds: 0, formatted: '00:00', expired: true }
  }
  const remainingSeconds = Math.ceil((targetMs - nowMs) / 1000)
  const hours = Math.floor(remainingSeconds / 3600)
  const minutes = Math.floor((remainingSeconds % 3600) / 60)
  const seconds = remainingSeconds % 60
  const formatted = hours > 0 ? `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}` : `${pad2(minutes)}:${pad2(seconds)}`
  return { remainingSeconds, formatted, expired: false }
}

export function createInitialJitAccessSession(input: { readonly tenantId: string; readonly ticketId?: string | null }): JitAccessSession {
  const cleanTicket = input.ticketId && input.ticketId.trim() !== '' ? input.ticketId.trim() : null
  return {
    id: 'jit-unrequested',
    requestAuditRef: '—',
    tenantId: input.tenantId,
    ticketId: cleanTicket,
    ticketClosed: false,
    state: 'UNREQUESTED',
    scope: null,
    actionType: null,
    confidential: false,
    durationMinutes: null,
    reviewMode: null,
    initiatorStaffId: null,
    initiatorDisplayName: null,
    requestReason: null,
    requestedAt: null,
    scheduledEffectiveAt: null,
    effectiveAt: null,
    expiresAt: null,
    reviewerStaffId: null,
    reviewerDisplayName: null,
    reviewedAt: null,
    reviewReason: null,
    postReviewRequired: false,
    postReviewCompleted: false,
    mfaFailureCount: 0,
    cancelledByStaffId: null,
    cancelledAt: null,
    cancelReason: null,
    stoppedByStaffId: null,
    stoppedAt: null,
    stopReason: null,
    staleReason: null,
    staleAt: null,
    lastDeniedScope: null,
    lastErrorCode: null,
    lastReadSummary: null,
    auditLog: [],
  }
}

export function submitJitAccessRequest(session: JitAccessSession, input: SubmitJitAccessInput): JitTransitionResult {
  const nowMs = input.nowMs ?? Date.now()
  const initiator = typeof input.initiatorStaffId === 'string' ? input.initiatorStaffId.trim() : ''
  if (initiator === '') {
    return { ok: false, status: 400, errorCode: 'staff_id_required', session }
  }

  if (!isValidJitScope(input.scope)) {
    return { ok: false, status: 400, errorCode: 'invalid_scope', session }
  }

  if (!isValidJitDuration(input.durationMinutes)) {
    return { ok: false, status: 400, errorCode: 'invalid_duration', session }
  }

  let scheduledEffectiveAt: string | null = null
  if (input.reviewMode === 'DELAYED') {
    const parsedIso = input.scheduledEffectiveAt ? parseJitKualaLumpurInputToIso(input.scheduledEffectiveAt) : null
    if (!parsedIso) {
      return { ok: false, status: 400, errorCode: 'effective_at_required', session }
    }
    if (Date.parse(parsedIso) <= nowMs) {
      return { ok: false, status: 400, errorCode: 'effective_at_must_be_future', session }
    }
    scheduledEffectiveAt = parsedIso
  }

  if (!isValidJitReason(input.reason)) {
    return { ok: false, status: 400, errorCode: 'reason_too_short', session }
  }

  const ids = createRequestIdentifiers(nowMs, input.id, input.requestAuditRef)
  const meta = resolveJitStaffActionMeta(input.scope)
  const nowIso = new Date(nowMs).toISOString()
  const resolvedTicketId = input.ticketId !== undefined ? (input.ticketId && input.ticketId.trim() !== '' ? input.ticketId.trim() : null) : session.ticketId

  const nextSession: JitAccessSession = {
    ...session,
    id: ids.id,
    requestAuditRef: ids.requestAuditRef,
    ticketId: resolvedTicketId,
    ticketClosed: false,
    state: input.reviewMode === 'DELAYED' ? 'WAIT' : 'PENDING_REVIEW',
    scope: input.scope,
    actionType: meta.actionType,
    confidential: meta.confidential,
    durationMinutes: input.durationMinutes,
    reviewMode: input.reviewMode,
    initiatorStaffId: initiator,
    initiatorDisplayName: input.initiatorDisplayName?.trim() || null,
    requestReason: input.reason.trim(),
    requestedAt: nowIso,
    scheduledEffectiveAt,
    effectiveAt: null,
    expiresAt: null,
    reviewerStaffId: null,
    reviewerDisplayName: null,
    reviewedAt: null,
    reviewReason: null,
    postReviewRequired: input.reviewMode === 'DELAYED',
    postReviewCompleted: false,
    mfaFailureCount: 0,
    cancelledByStaffId: null,
    cancelledAt: null,
    cancelReason: null,
    stoppedByStaffId: null,
    stoppedAt: null,
    stopReason: null,
    staleReason: null,
    staleAt: null,
    lastDeniedScope: null,
    lastErrorCode: null,
    lastReadSummary: null,
  }

  return { ok: true, status: 200, session: nextSession }
}

function isReviewableState(state: JitAccessState): boolean {
  return state === 'PENDING_REVIEW' || state === 'SELF' || state === 'MFA_FAILED' || state === 'REV'
}

export function canStaffApproveJitAccess(
  session: JitAccessSession,
  reviewerStaffId: string,
): { readonly allowed: boolean; readonly errorCode?: JitAccessErrorCode } {
  const reviewer = typeof reviewerStaffId === 'string' ? reviewerStaffId.trim() : ''
  if (reviewer === '') {
    return { allowed: false, errorCode: 'staff_id_required' }
  }
  if (!isReviewableState(session.state)) {
    return { allowed: false, errorCode: 'invalid_state_transition' }
  }
  if (reviewer === session.initiatorStaffId) {
    return { allowed: false, errorCode: 'self_review_forbidden' }
  }
  return { allowed: true }
}

export function approveJitAccessRequest(session: JitAccessSession, input: ApproveJitAccessInput): JitTransitionResult {
  if (!isReviewableState(session.state) || !session.scope || !session.durationMinutes) {
    return { ok: false, status: 409, errorCode: 'invalid_state_transition', session }
  }

  const reviewer = typeof input.reviewerStaffId === 'string' ? input.reviewerStaffId.trim() : ''
  if (reviewer === '') {
    return { ok: false, status: 400, errorCode: 'staff_id_required', session }
  }

  if (reviewer === session.initiatorStaffId) {
    const selfBlockedSession: JitAccessSession = {
      ...session,
      state: 'SELF',
      lastErrorCode: 'self_review_forbidden',
      lastReadSummary: null,
    }
    return {
      ok: false,
      status: 403,
      errorCode: 'self_review_forbidden',
      session: selfBlockedSession,
    }
  }

  const totpFormatOk = isValidJitTotpCode(input.totpCode)
  const totpMatchOk = input.expectedTotpCode === undefined || input.totpCode === input.expectedTotpCode
  if (!totpFormatOk || !totpMatchOk) {
    const mfaFailedSession: JitAccessSession = {
      ...session,
      state: 'MFA_FAILED',
      mfaFailureCount: session.mfaFailureCount + 1,
      lastErrorCode: 'mfa_totp_failed',
      lastReadSummary: null,
    }
    return {
      ok: false,
      status: 401,
      errorCode: 'mfa_totp_failed',
      session: mfaFailedSession,
    }
  }

  if (!isValidJitReason(input.reason)) {
    return { ok: false, status: 400, errorCode: 'reason_too_short', session }
  }

  const nowMs = input.nowMs ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()

  // 若是单人延时生效后的事后复查完成
  if (session.effectiveAt !== null && session.postReviewRequired) {
    const existingExpiryMs = session.expiresAt ? Date.parse(session.expiresAt) : 0
    const alreadyStale = session.ticketClosed || nowMs >= existingExpiryMs
    const postReviewed: JitAccessSession = {
      ...session,
      state: alreadyStale ? 'STALE' : 'ACT',
      reviewerStaffId: reviewer,
      reviewerDisplayName: input.reviewerDisplayName?.trim() || null,
      reviewedAt: nowIso,
      reviewReason: input.reason.trim(),
      postReviewCompleted: true,
      staleReason: alreadyStale ? (session.ticketClosed ? 'ticket_closed' : 'countdown_expired') : null,
      staleAt: alreadyStale ? nowIso : null,
      lastErrorCode: null,
      lastReadSummary: alreadyStale ? null : session.lastReadSummary,
    }
    return { ok: true, status: 200, session: postReviewed }
  }

  // 双人复核批准激活
  if (session.ticketClosed) {
    const staleOnApprove: JitAccessSession = {
      ...session,
      state: 'STALE',
      reviewerStaffId: reviewer,
      reviewerDisplayName: input.reviewerDisplayName?.trim() || null,
      reviewedAt: nowIso,
      reviewReason: input.reason.trim(),
      staleReason: 'ticket_closed',
      staleAt: nowIso,
      lastErrorCode: null,
      lastReadSummary: null,
    }
    return { ok: true, status: 200, session: staleOnApprove }
  }

  const expiresIso = new Date(nowMs + session.durationMinutes * 60_000).toISOString()
  const activeSession: JitAccessSession = {
    ...session,
    state: 'ACT',
    effectiveAt: nowIso,
    expiresAt: expiresIso,
    reviewerStaffId: reviewer,
    reviewerDisplayName: input.reviewerDisplayName?.trim() || null,
    reviewedAt: nowIso,
    reviewReason: input.reason.trim(),
    lastErrorCode: null,
  }

  return { ok: true, status: 200, session: activeSession }
}

export function matureDelayedJitAccess(session: JitAccessSession, nowMs: number = Date.now()): JitTransitionResult {
  if (session.state !== 'WAIT' || session.reviewMode !== 'DELAYED' || !session.scheduledEffectiveAt || !session.durationMinutes) {
    return { ok: false, status: 409, errorCode: 'invalid_state_transition', session }
  }

  const scheduledMs = Date.parse(session.scheduledEffectiveAt)
  if (!Number.isFinite(scheduledMs) || nowMs < scheduledMs) {
    return { ok: false, status: 409, errorCode: 'effective_time_not_reached', session }
  }

  const expiresMs = scheduledMs + session.durationMinutes * 60_000
  const expiresIso = new Date(expiresMs).toISOString()
  const nowIso = new Date(nowMs).toISOString()

  if (session.ticketClosed || nowMs >= expiresMs) {
    const staleSession: JitAccessSession = {
      ...session,
      state: 'STALE',
      effectiveAt: session.scheduledEffectiveAt,
      expiresAt: expiresIso,
      postReviewRequired: true,
      staleReason: session.ticketClosed ? 'ticket_closed' : 'countdown_expired',
      staleAt: nowIso,
      lastErrorCode: null,
      lastReadSummary: null,
    }
    return { ok: true, status: 200, session: staleSession }
  }

  const revSession: JitAccessSession = {
    ...session,
    state: 'REV',
    effectiveAt: session.scheduledEffectiveAt,
    expiresAt: expiresIso,
    postReviewRequired: true,
    postReviewCompleted: false,
    lastErrorCode: null,
  }
  return { ok: true, status: 200, session: revSession }
}

export function cancelJitAccessRequest(session: JitAccessSession, input: CancelJitAccessInput): JitTransitionResult {
  if (session.state !== 'PENDING_REVIEW' && session.state !== 'SELF' && session.state !== 'MFA_FAILED' && session.state !== 'WAIT') {
    return { ok: false, status: 409, errorCode: 'invalid_state_transition', session }
  }

  const actor = typeof input.cancelledByStaffId === 'string' ? input.cancelledByStaffId.trim() : ''
  if (actor === '') {
    return { ok: false, status: 400, errorCode: 'staff_id_required', session }
  }

  if (!isValidJitReason(input.reason)) {
    return { ok: false, status: 400, errorCode: 'reason_too_short', session }
  }

  const nowMs = input.nowMs ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()

  const cancelledSession: JitAccessSession = {
    ...session,
    state: 'CANCEL',
    effectiveAt: null,
    expiresAt: null,
    cancelledByStaffId: actor,
    cancelledAt: nowIso,
    cancelReason: input.reason.trim(),
    lastErrorCode: null,
    lastReadSummary: null,
  }
  return { ok: true, status: 200, session: cancelledSession }
}

export function emergencyStopJitAccess(session: JitAccessSession, input: StopJitAccessInput): JitTransitionResult {
  if (session.state === 'UNREQUESTED' || session.state === 'CANCEL' || session.state === 'STOP' || session.state === 'STALE') {
    return { ok: false, status: 409, errorCode: 'invalid_state_transition', session }
  }

  const actor = typeof input.stoppedByStaffId === 'string' ? input.stoppedByStaffId.trim() : ''
  if (actor === '') {
    return { ok: false, status: 400, errorCode: 'staff_id_required', session }
  }

  if (!isValidJitReason(input.reason)) {
    return { ok: false, status: 400, errorCode: 'reason_too_short', session }
  }

  const nowMs = input.nowMs ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()

  const stoppedSession: JitAccessSession = {
    ...session,
    state: 'STOP',
    stoppedByStaffId: actor,
    stoppedAt: nowIso,
    stopReason: input.reason.trim(),
    lastErrorCode: null,
    lastReadSummary: null,
  }
  return { ok: true, status: 200, session: stoppedSession }
}

export function syncJitAccessLifecycle(session: JitAccessSession, input?: { readonly nowMs?: number; readonly ticketClosed?: boolean }): JitAccessSession {
  const nowMs = input?.nowMs ?? Date.now()
  const ticketClosed = input?.ticketClosed ?? session.ticketClosed

  if (session.state === 'UNREQUESTED' || session.state === 'CANCEL' || session.state === 'STOP' || session.state === 'STALE') {
    return ticketClosed !== session.ticketClosed ? { ...session, ticketClosed } : session
  }

  if (ticketClosed) {
    return {
      ...session,
      ticketClosed: true,
      state: 'STALE',
      staleReason: 'ticket_closed',
      staleAt: session.staleAt ?? new Date(nowMs).toISOString(),
      lastReadSummary: null,
    }
  }

  let current = session
  if (current.state === 'WAIT' && current.scheduledEffectiveAt && nowMs >= Date.parse(current.scheduledEffectiveAt)) {
    const matured = matureDelayedJitAccess(current, nowMs)
    if (matured.ok) {
      current = matured.session
    }
  }

  if ((current.state === 'ACT' || current.state === 'REV' || current.state === 'SCOPE') && current.expiresAt) {
    const expiresMs = Date.parse(current.expiresAt)
    if (Number.isFinite(expiresMs) && nowMs >= expiresMs) {
      return {
        ...current,
        state: 'STALE',
        staleReason: 'countdown_expired',
        staleAt: new Date(nowMs).toISOString(),
        lastReadSummary: null,
      }
    }
  }

  return current
}

export function closeLinkedTicketJitAccess(session: JitAccessSession, input?: { readonly nowMs?: number }): JitTransitionResult {
  if (session.state === 'UNREQUESTED' || session.state === 'CANCEL' || session.state === 'STOP') {
    return { ok: false, status: 409, errorCode: 'invalid_state_transition', session }
  }
  const nowMs = input?.nowMs ?? Date.now()
  const synced = syncJitAccessLifecycle(session, { nowMs, ticketClosed: true })
  return { ok: true, status: 200, session: synced }
}

export function readJitTenantSummary(session: JitAccessSession, input: ReadJitSummaryInput): JitReadResult {
  const reader = typeof input.readerStaffId === 'string' ? input.readerStaffId.trim() : ''
  if (reader === '') {
    return { ok: false, status: 400, errorCode: 'staff_id_required', session }
  }

  if (!isValidJitScope(input.requestedScope)) {
    return { ok: false, status: 400, errorCode: 'invalid_scope', session }
  }

  const nowMs = input.nowMs ?? Date.now()
  const synced = syncJitAccessLifecycle(session, { nowMs, ticketClosed: input.ticketClosed })

  const hasActiveWindow =
    (synced.state === 'ACT' || synced.state === 'REV' || synced.state === 'SCOPE') &&
    synced.scope !== null &&
    synced.actionType !== null &&
    synced.effectiveAt !== null &&
    synced.expiresAt !== null &&
    nowMs < Date.parse(synced.expiresAt) &&
    !synced.ticketClosed

  if (!hasActiveWindow || !synced.scope || !synced.actionType) {
    const blockedSession: JitAccessSession = {
      ...synced,
      lastErrorCode: 'jit_access_required',
      lastReadSummary: null,
    }
    return {
      ok: false,
      status: 403,
      errorCode: 'jit_access_required',
      session: blockedSession,
    }
  }

  if (input.requestedScope !== synced.scope) {
    const scopeDeniedSession: JitAccessSession = {
      ...synced,
      state: 'SCOPE',
      lastDeniedScope: input.requestedScope,
      lastErrorCode: 'scope_mismatch',
      lastReadSummary: null,
    }
    return {
      ok: false,
      status: 403,
      errorCode: 'scope_mismatch',
      session: scopeDeniedSession,
    }
  }

  const { auditId, watermarkBadge } = createReadAuditIdentifier(nowMs)
  const readAt = new Date(nowMs).toISOString()
  const readAtKl = formatJitKualaLumpurDateTime(nowMs)
  const cleanDisplayName = input.readerDisplayName?.trim() || null
  const activeState: JitAccessState = synced.postReviewRequired && !synced.postReviewCompleted ? 'REV' : 'ACT'

  const summary: JitReadSummaryPayload = {
    auditId,
    watermarkBadge,
    staffActionId: synced.id,
    tenantId: synced.tenantId,
    ticketId: synced.ticketId,
    scope: synced.scope,
    actionType: synced.actionType,
    confidential: synced.confidential,
    readerStaffId: reader,
    readerDisplayName: cleanDisplayName,
    readAt,
    readAtKl,
  }

  const auditEntry: JitReadAuditEntry = {
    auditId,
    watermarkBadge,
    staffActionId: synced.id,
    actionType: synced.actionType,
    confidential: synced.confidential,
    tenantId: synced.tenantId,
    ticketId: synced.ticketId,
    scope: synced.scope,
    readerStaffId: reader,
    readerDisplayName: cleanDisplayName,
    reason: synced.requestReason ?? '',
    readAt,
    readAtKl,
  }

  const nextSession: JitAccessSession = {
    ...synced,
    state: activeState,
    lastDeniedScope: null,
    lastErrorCode: null,
    lastReadSummary: summary,
    auditLog: [...synced.auditLog, auditEntry],
  }

  return {
    ok: true,
    status: 200,
    summary,
    auditEntry,
    session: nextSession,
  }
}
