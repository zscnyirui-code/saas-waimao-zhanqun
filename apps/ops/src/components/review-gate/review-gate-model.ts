// 运营台高危处置双人复核、单人值守延时生效、自审拦截、排程撤销与事后复查纯状态机模型（不加 use client 以保持 RSC 边界纯净）。

export type ReviewRiskLevel = 'NORMAL' | 'HIGH'
export type ReviewMode = 'NONE' | 'SECOND_PERSON' | 'DELAYED'
export type ReviewGateStatus = 'PENDING_REVIEW' | 'SCHEDULED_DELAYED' | 'POST_REVIEW_REQUIRED' | 'EFFECTIVE' | 'REVOKED'

export type ReviewGateErrorCode =
  | 'high_risk_review_required'
  | 'effective_at_required'
  | 'effective_at_must_be_future'
  | 'reason_too_short'
  | 'self_review_forbidden'
  | 'invalid_totp_code'
  | 'totp_verification_failed'
  | 'invalid_state_transition'
  | 'effective_time_not_reached'
  | 'staff_id_required'

export interface ReviewGateRecord {
  readonly id: string
  readonly auditRef: string
  readonly tenantId: string
  readonly actionType: string
  readonly riskLevel: ReviewRiskLevel
  readonly reviewMode: ReviewMode
  readonly status: ReviewGateStatus
  readonly initiatorStaffId: string
  readonly initiatorDisplayName: string | null
  readonly requestReason: string
  readonly requestedAt: string
  readonly scheduledEffectiveAt: string | null
  readonly effectiveAt: string | null
  readonly reviewerStaffId: string | null
  readonly reviewerDisplayName: string | null
  readonly reviewedAt: string | null
  readonly reviewReason: string | null
  readonly revokedByStaffId: string | null
  readonly revokedAt: string | null
  readonly revokeReason: string | null
  readonly siteRemainsOnline: boolean
}

export type ReviewGateTransitionResult =
  | { readonly ok: true; readonly record: ReviewGateRecord }
  | { readonly ok: false; readonly errorCode: ReviewGateErrorCode }

export interface SubmitReviewGateInput {
  readonly id?: string
  readonly auditRef?: string
  readonly tenantId: string
  readonly actionType: string
  readonly riskLevel: ReviewRiskLevel
  readonly reviewMode: ReviewMode
  readonly initiatorStaffId: string
  readonly initiatorDisplayName?: string | null
  readonly reason: string
  readonly effectiveAt?: string | null
  readonly nowMs?: number
}

export interface ApproveReviewGateInput {
  readonly reviewerStaffId: string
  readonly reviewerDisplayName?: string | null
  readonly totpCode: string
  readonly expectedTotpCode?: string
  readonly reason: string
  readonly nowMs?: number
}

export interface RevokeReviewGateInput {
  readonly revokedByStaffId: string
  readonly reason: string
  readonly nowMs?: number
}

export interface OpsStaffActionLike {
  readonly id: string
  readonly staffId: string
  readonly tenantId: string | null
  readonly actionType: string
  readonly status: 'PENDING_REVIEW' | 'EFFECTIVE' | 'REVOKED'
  readonly riskLevel: 'NORMAL' | 'HIGH'
  readonly reviewMode: 'NONE' | 'SECOND_PERSON' | 'DELAYED'
  readonly reason: string
  readonly requestedAt: string
  readonly effectiveAt: string | null
  readonly reviewedBy: string | null
  readonly reviewedAt: string | null
  readonly reviewNote: string | null
}

export const MIN_REVIEW_REASON_LENGTH = 4
export const KUALA_LUMPUR_OFFSET_MS = 8 * 60 * 60 * 1000

const SIX_DIGIT_TOTP_RE = /^[0-9]{6}$/
const NAIVE_LOCAL_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/

let sequenceCounter = 0

function pad2(num: number): string {
  return String(num).padStart(2, '0')
}

function createRecordIdentifiers(nowMs: number, customId?: string, customAuditRef?: string): { id: string; auditRef: string } {
  sequenceCounter = (sequenceCounter + 1) % 100_000
  const klDate = new Date(nowMs + KUALA_LUMPUR_OFFSET_MS)
  const ymd = `${klDate.getUTCFullYear()}${pad2(klDate.getUTCMonth() + 1)}${pad2(klDate.getUTCDate())}`
  const seq = String(sequenceCounter).padStart(4, '0')
  return {
    id: customId && customId.trim() !== '' ? customId.trim() : `rg-${ymd}-${seq}`,
    auditRef: customAuditRef && customAuditRef.trim() !== '' ? customAuditRef.trim() : `AUD-${ymd}-${seq}`,
  }
}

export function isValidTotpCode(code: string): boolean {
  if (typeof code !== 'string') return false
  return SIX_DIGIT_TOTP_RE.test(code)
}

export function isValidReviewReason(reason: string): boolean {
  if (typeof reason !== 'string') return false
  return reason.trim().length >= MIN_REVIEW_REASON_LENGTH
}

/**
 * 将表单 datetime-local（默认按吉隆坡 UTC+8 解释）或完整 ISO-8601 时间字符串解析为标准 UTC ISO 字符串。
 */
export function parseKualaLumpurInputToIso(raw: string): string | null {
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

/**
 * 按马来西亚吉隆坡时区（UTC+8）确定性格式化为 YYYY-MM-DD HH:mm:ss UTC+8。
 */
export function formatKualaLumpurDateTime(isoOrMs: string | number): string {
  const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs)
  if (!Number.isFinite(ms)) return '—'
  const shifted = new Date(ms + KUALA_LUMPUR_OFFSET_MS)
  const datePart = `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`
  const timePart = `${pad2(shifted.getUTCHours())}:${pad2(shifted.getUTCMinutes())}:${pad2(shifted.getUTCSeconds())}`
  return `${datePart} ${timePart} UTC+8`
}

/**
 * 生成供原生 <input type="datetime-local"> 使用的吉隆坡时区（UTC+8）YYYY-MM-DDTHH:mm 值。
 */
export function formatKualaLumpurDateTimeLocalInput(ms: number): string {
  const shifted = new Date(ms + KUALA_LUMPUR_OFFSET_MS)
  return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}T${pad2(shifted.getUTCHours())}:${pad2(shifted.getUTCMinutes())}`
}

export function formatRemainingCountdown(
  targetIso: string,
  nowMs: number,
): { readonly remainingSeconds: number; readonly formatted: string; readonly expired: boolean } {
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

export function canStaffApproveReview(
  record: ReviewGateRecord,
  currentStaffId: string,
): { readonly allowed: boolean; readonly errorCode?: ReviewGateErrorCode } {
  const reviewer = typeof currentStaffId === 'string' ? currentStaffId.trim() : ''
  if (reviewer === '') {
    return { allowed: false, errorCode: 'staff_id_required' }
  }
  if (record.status === 'REVOKED' || record.status === 'EFFECTIVE') {
    return { allowed: false, errorCode: 'invalid_state_transition' }
  }
  if (reviewer === record.initiatorStaffId) {
    return { allowed: false, errorCode: 'self_review_forbidden' }
  }
  if (record.status !== 'PENDING_REVIEW' && record.status !== 'POST_REVIEW_REQUIRED') {
    return { allowed: false, errorCode: 'invalid_state_transition' }
  }
  return { allowed: true }
}

export function submitReviewGateAction(input: SubmitReviewGateInput): ReviewGateTransitionResult {
  const nowMs = input.nowMs ?? Date.now()
  const initiator = typeof input.initiatorStaffId === 'string' ? input.initiatorStaffId.trim() : ''
  if (initiator === '') {
    return { ok: false, errorCode: 'staff_id_required' }
  }

  if (input.riskLevel === 'HIGH' && input.reviewMode === 'NONE') {
    return { ok: false, errorCode: 'high_risk_review_required' }
  }

  let scheduledEffectiveAt: string | null = null
  if (input.reviewMode === 'DELAYED') {
    const parsedIso = input.effectiveAt ? parseKualaLumpurInputToIso(input.effectiveAt) : null
    if (!parsedIso) {
      return { ok: false, errorCode: 'effective_at_required' }
    }
    if (Date.parse(parsedIso) <= nowMs) {
      return { ok: false, errorCode: 'effective_at_must_be_future' }
    }
    scheduledEffectiveAt = parsedIso
  }

  if (!isValidReviewReason(input.reason)) {
    return { ok: false, errorCode: 'reason_too_short' }
  }

  const nowIso = new Date(nowMs).toISOString()
  const ids = createRecordIdentifiers(nowMs, input.id, input.auditRef)
  const status: ReviewGateStatus = input.reviewMode === 'SECOND_PERSON' ? 'PENDING_REVIEW' : input.reviewMode === 'DELAYED' ? 'SCHEDULED_DELAYED' : 'EFFECTIVE'
  const isImmediate = status === 'EFFECTIVE'

  return {
    ok: true,
    record: {
      id: ids.id,
      auditRef: ids.auditRef,
      tenantId: input.tenantId,
      actionType: input.actionType,
      riskLevel: input.riskLevel,
      reviewMode: input.reviewMode,
      status,
      initiatorStaffId: initiator,
      initiatorDisplayName: input.initiatorDisplayName?.trim() || null,
      requestReason: input.reason.trim(),
      requestedAt: nowIso,
      scheduledEffectiveAt,
      effectiveAt: isImmediate ? nowIso : null,
      reviewerStaffId: null,
      reviewerDisplayName: null,
      reviewedAt: null,
      reviewReason: null,
      revokedByStaffId: null,
      revokedAt: null,
      revokeReason: null,
      siteRemainsOnline: !isImmediate,
    },
  }
}

export function approveReviewGateAction(record: ReviewGateRecord, input: ApproveReviewGateInput): ReviewGateTransitionResult {
  if (record.status === 'REVOKED' || record.status === 'EFFECTIVE') {
    return { ok: false, errorCode: 'invalid_state_transition' }
  }

  const reviewer = typeof input.reviewerStaffId === 'string' ? input.reviewerStaffId.trim() : ''
  if (reviewer === '') {
    return { ok: false, errorCode: 'staff_id_required' }
  }

  if (reviewer === record.initiatorStaffId) {
    return { ok: false, errorCode: 'self_review_forbidden' }
  }

  if (record.status !== 'PENDING_REVIEW' && record.status !== 'POST_REVIEW_REQUIRED') {
    return { ok: false, errorCode: 'invalid_state_transition' }
  }

  if (!isValidTotpCode(input.totpCode)) {
    return { ok: false, errorCode: 'invalid_totp_code' }
  }

  if (input.expectedTotpCode !== undefined && input.totpCode !== input.expectedTotpCode) {
    return { ok: false, errorCode: 'totp_verification_failed' }
  }

  if (!isValidReviewReason(input.reason)) {
    return { ok: false, errorCode: 'reason_too_short' }
  }

  const nowMs = input.nowMs ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()

  return {
    ok: true,
    record: {
      ...record,
      status: 'EFFECTIVE',
      effectiveAt: record.effectiveAt ?? nowIso,
      reviewerStaffId: reviewer,
      reviewerDisplayName: input.reviewerDisplayName?.trim() || null,
      reviewedAt: nowIso,
      reviewReason: input.reason.trim(),
      siteRemainsOnline: false,
    },
  }
}

export function matureDelayedReviewGateAction(record: ReviewGateRecord, nowMs: number = Date.now()): ReviewGateTransitionResult {
  if (record.status !== 'SCHEDULED_DELAYED' || record.reviewMode !== 'DELAYED' || !record.scheduledEffectiveAt) {
    return { ok: false, errorCode: 'invalid_state_transition' }
  }

  const scheduledMs = Date.parse(record.scheduledEffectiveAt)
  if (!Number.isFinite(scheduledMs) || nowMs < scheduledMs) {
    return { ok: false, errorCode: 'effective_time_not_reached' }
  }

  return {
    ok: true,
    record: {
      ...record,
      status: 'POST_REVIEW_REQUIRED',
      effectiveAt: record.scheduledEffectiveAt,
      siteRemainsOnline: false,
    },
  }
}

export function revokeReviewGateAction(record: ReviewGateRecord, input: RevokeReviewGateInput): ReviewGateTransitionResult {
  if (record.status !== 'PENDING_REVIEW' && record.status !== 'SCHEDULED_DELAYED') {
    return { ok: false, errorCode: 'invalid_state_transition' }
  }

  const revoker = typeof input.revokedByStaffId === 'string' ? input.revokedByStaffId.trim() : ''
  if (revoker === '') {
    return { ok: false, errorCode: 'staff_id_required' }
  }

  if (!isValidReviewReason(input.reason)) {
    return { ok: false, errorCode: 'reason_too_short' }
  }

  const nowMs = input.nowMs ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()

  return {
    ok: true,
    record: {
      ...record,
      status: 'REVOKED',
      effectiveAt: null,
      revokedByStaffId: revoker,
      revokedAt: nowIso,
      revokeReason: input.reason.trim(),
      siteRemainsOnline: true,
    },
  }
}

export function fromOpsStaffActionRecord(action: OpsStaffActionLike, fallbackTenantId: string): ReviewGateRecord {
  const shortSuffix = action.id.replace(/-/g, '').slice(0, 8).toUpperCase()
  const mappedStatus: ReviewGateStatus =
    action.status === 'PENDING_REVIEW'
      ? action.reviewMode === 'DELAYED' && action.effectiveAt
        ? 'SCHEDULED_DELAYED'
        : 'PENDING_REVIEW'
      : action.status === 'REVOKED'
        ? 'REVOKED'
        : action.reviewMode === 'DELAYED' && !action.reviewedBy
          ? 'POST_REVIEW_REQUIRED'
          : 'EFFECTIVE'

  const siteRemainsOnline = mappedStatus === 'PENDING_REVIEW' || mappedStatus === 'SCHEDULED_DELAYED' || mappedStatus === 'REVOKED'

  return {
    id: action.id,
    auditRef: `AUD-${shortSuffix}`,
    tenantId: action.tenantId ?? fallbackTenantId,
    actionType: action.actionType,
    riskLevel: action.riskLevel,
    reviewMode: action.reviewMode,
    status: mappedStatus,
    initiatorStaffId: action.staffId,
    initiatorDisplayName: null,
    requestReason: action.reason,
    requestedAt: action.requestedAt,
    scheduledEffectiveAt: action.reviewMode === 'DELAYED' ? action.effectiveAt : null,
    effectiveAt: mappedStatus === 'EFFECTIVE' || mappedStatus === 'POST_REVIEW_REQUIRED' ? action.effectiveAt : null,
    reviewerStaffId: action.reviewedBy,
    reviewerDisplayName: null,
    reviewedAt: action.reviewedAt,
    reviewReason: action.reviewNote,
    revokedByStaffId: mappedStatus === 'REVOKED' ? action.reviewedBy : null,
    revokedAt: mappedStatus === 'REVOKED' ? action.reviewedAt : null,
    revokeReason: mappedStatus === 'REVOKED' ? action.reviewNote : null,
    siteRemainsOnline,
  }
}
