import type { EnabledAdminLocale } from '@platform/i18n'

export const AUTOMATION_KILL_SWITCH_API_ENDPOINTS = {
  status: '/api/automation/status',
  pause: '/api/automation/pause',
  resume: '/api/automation/resume',
} as const

export const KILL_SWITCH_SCOPES = ['social_dispatch', 'all_automation'] as const

export type KillSwitchScope = (typeof KILL_SWITCH_SCOPES)[number]
export type KillSwitchActorRole = 'owner' | 'admin' | 'editor' | 'operator' | 'viewer'
export type KillSwitchRuntimeStatus = 'ready' | 'unconnected' | 'forbidden' | 'load_error'

export interface KillSwitchAccountSummary {
  readonly workspaceShortRef: string
  readonly accountShortRef: string
  readonly actorRole: KillSwitchActorRole
  readonly scopeKey: string
}

export interface AutomationQueueCounts {
  readonly socialPendingCount: number
  readonly followUpScheduledCount: number
  readonly weeklyReportScheduledCount: number
  readonly withdrawnDuringPauseCount: number
}

export interface PauseImpactPreview {
  readonly scope: KillSwitchScope
  readonly affectedSocialCount: number
  readonly affectedFollowUpCount: number
  readonly affectedWeeklyReportCount: number
  readonly totalAffectedCount: number
  readonly buyerInquiryIntakeActive: true
  readonly internalEscalationKept: boolean
}

export interface AuthoritativePauseReceipt {
  readonly receiptRef: string
  readonly pausedAtIso: string
  readonly activeScope: KillSwitchScope
  readonly frozenSocialCount: number
  readonly frozenFollowUpCount: number
  readonly frozenWeeklyReportCount: number
  readonly frozenTotalCount: number
  readonly resumableCount: number
  readonly withdrawnDuringPauseCount: number
}

export interface KillSwitchStatusSnapshot {
  readonly status: KillSwitchRuntimeStatus
  readonly actorRole: KillSwitchActorRole
  readonly paused: boolean
  readonly activeScope: KillSwitchScope | null
  readonly queueCounts: AutomationQueueCounts
  readonly activeReceipt: AuthoritativePauseReceipt | null
}

export type PauseMutationOutcome =
  | {
      readonly outcome: 'paused'
      readonly receipt: AuthoritativePauseReceipt
      readonly queueCounts: AutomationQueueCounts
    }
  | {
      readonly outcome: 'not_paused'
      readonly httpStatus: number
      readonly reasons: readonly string[]
    }
  | {
      readonly outcome: 'forbidden'
      readonly httpStatus: number
      readonly reasons: readonly string[]
    }

export type ResumeMutationOutcome =
  | {
      readonly outcome: 'resumed'
      readonly resumedAtIso: string
      readonly restoredCount: number
      readonly skippedWithdrawnCount: number
      readonly queueCounts: AutomationQueueCounts
    }
  | {
      readonly outcome: 'not_resumed'
      readonly httpStatus: number
      readonly reasons: readonly string[]
    }
  | {
      readonly outcome: 'forbidden'
      readonly httpStatus: number
      readonly reasons: readonly string[]
    }

const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const UUID_EXACT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SENSITIVE_LEAK_RE = /\b(?:postgres|postgresql|mysql|redis|mongodb):\/\/|SELECT\s+\*\s+FROM|\bat\s+\/[A-Za-z0-9_./-]+:\d+:\d+/i

export const EMPTY_QUEUE_COUNTS: AutomationQueueCounts = {
  socialPendingCount: 0,
  followUpScheduledCount: 0,
  weeklyReportScheduledCount: 0,
  withdrawnDuringPauseCount: 0,
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function toSafeCount(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value)
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number.parseInt(value, 10)
    if (Number.isFinite(parsed) && parsed >= 0) return parsed
  }
  return fallback
}

export function isKillSwitchScope(value: unknown): value is KillSwitchScope {
  return value === 'social_dispatch' || value === 'all_automation'
}

export function maskKillSwitchIdentifier(raw: string | null | undefined, prefix = 'REF'): string {
  const safePrefix = prefix.trim().toUpperCase() || 'REF'
  if (!raw || typeof raw !== 'string') return `${safePrefix}-UNKNOWN`
  const trimmed = raw.trim()
  if (trimmed.length === 0) return `${safePrefix}-UNKNOWN`
  if (UUID_EXACT_RE.test(trimmed)) {
    const compact = trimmed.replaceAll('-', '').toUpperCase()
    return `${safePrefix}-${compact.slice(0, 4)}${compact.slice(-4)}`
  }
  const maskedInline = trimmed.replace(UUID_GLOBAL_RE, (match) => {
    const compact = match.replaceAll('-', '').toUpperCase()
    return `${safePrefix}-${compact.slice(0, 4)}${compact.slice(-4)}`
  })
  return maskedInline.slice(0, 32)
}

export function sanitizeDiagnosticReason(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (SENSITIVE_LEAK_RE.test(trimmed)) return null
  const masked = trimmed.replace(UUID_GLOBAL_RE, (match) => {
    const compact = match.replaceAll('-', '').toUpperCase()
    return `NODE-${compact.slice(0, 4)}${compact.slice(-4)}`
  })
  return masked.slice(0, 240)
}

export function parseKillSwitchActorRole(raw: unknown): KillSwitchActorRole {
  if (typeof raw !== 'string') return 'admin'
  const normalized = raw.trim().toLowerCase()
  if (normalized === 'owner') return 'owner'
  if (normalized === 'admin' || normalized === 'administrator') return 'admin'
  if (normalized === 'editor') return 'editor'
  if (normalized === 'operator' || normalized === 'marketing' || normalized === 'member') return 'operator'
  if (normalized === 'viewer' || normalized === 'read_only' || normalized === 'readonly' || normalized === 'guest') {
    return 'viewer'
  }
  return 'admin'
}

export function canManageKillSwitch(role: KillSwitchActorRole): boolean {
  return role === 'owner' || role === 'admin'
}

export function buildKillSwitchAccountSummary(input: {
  rawTenantId: string
  rawUserId: string
  rawRole?: unknown
  locale: EnabledAdminLocale
}): KillSwitchAccountSummary {
  const workspaceShortRef = maskKillSwitchIdentifier(input.rawTenantId, 'ORG')
  const accountShortRef = maskKillSwitchIdentifier(input.rawUserId, 'ACT')
  const actorRole = input.rawRole === undefined ? 'admin' : parseKillSwitchActorRole(input.rawRole)
  return {
    workspaceShortRef,
    accountShortRef,
    actorRole,
    scopeKey: `${workspaceShortRef}:${accountShortRef}:${actorRole}:${input.locale}`,
  }
}

export function normalizeQueueCounts(raw: unknown, fallback: AutomationQueueCounts = EMPTY_QUEUE_COUNTS): AutomationQueueCounts {
  if (!isPlainRecord(raw)) return fallback
  const nested = isPlainRecord(raw.queueCounts) ? raw.queueCounts : raw
  return {
    socialPendingCount: toSafeCount(nested.socialPendingCount ?? nested.socialPendingPosts ?? nested.pendingSocialPosts, fallback.socialPendingCount),
    followUpScheduledCount: toSafeCount(
      nested.followUpScheduledCount ?? nested.followUpPendingCount ?? nested.scheduledFollowUps,
      fallback.followUpScheduledCount,
    ),
    weeklyReportScheduledCount: toSafeCount(
      nested.weeklyReportScheduledCount ?? nested.weeklyReportPendingCount ?? nested.scheduledWeeklyReports,
      fallback.weeklyReportScheduledCount,
    ),
    withdrawnDuringPauseCount: toSafeCount(
      nested.withdrawnDuringPauseCount ?? nested.manuallyWithdrawnCount ?? nested.withdrawnCount,
      fallback.withdrawnDuringPauseCount,
    ),
  }
}

export function computePauseImpactPreview(counts: AutomationQueueCounts, scope: KillSwitchScope): PauseImpactPreview {
  const social = toSafeCount(counts.socialPendingCount, 0)
  const followUp = scope === 'all_automation' ? toSafeCount(counts.followUpScheduledCount, 0) : 0
  const weekly = scope === 'all_automation' ? toSafeCount(counts.weeklyReportScheduledCount, 0) : 0
  return {
    scope,
    affectedSocialCount: social,
    affectedFollowUpCount: followUp,
    affectedWeeklyReportCount: weekly,
    totalAffectedCount: social + followUp + weekly,
    buyerInquiryIntakeActive: true,
    internalEscalationKept: true,
  }
}

export function createKillSwitchIdempotencyKey(action: 'pause' | 'resume', scope: KillSwitchScope, nonce?: string | number): string {
  const suffix = nonce !== undefined ? String(nonce) : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  return `ks-${action}-${scope}-${suffix}`
}

function extractSanitizedReasons(payload: unknown): string[] {
  if (!isPlainRecord(payload)) return []
  const collected: string[] = []

  const pushCandidate = (candidate: unknown) => {
    if (typeof candidate === 'string') {
      const clean = sanitizeDiagnosticReason(candidate)
      if (clean && !collected.includes(clean)) collected.push(clean)
    } else if (isPlainRecord(candidate)) {
      const target = typeof candidate.target === 'string' ? candidate.target.trim() : ''
      const detail = typeof candidate.reason === 'string' ? candidate.reason.trim() : typeof candidate.message === 'string' ? candidate.message.trim() : ''
      const combined = target && detail ? `${target}: ${detail}` : target || detail
      const clean = sanitizeDiagnosticReason(combined)
      if (clean && !collected.includes(clean)) collected.push(clean)
    }
  }

  if (Array.isArray(payload.reasons)) {
    for (const item of payload.reasons) pushCandidate(item)
  }
  if (Array.isArray(payload.failedTargets)) {
    for (const item of payload.failedTargets) pushCandidate(item)
  }
  if (Array.isArray(payload.errors)) {
    for (const item of payload.errors) pushCandidate(item)
  }
  pushCandidate(payload.reason)
  // `error` that only repeats the failure code ("conflict") is not a reason a person can read.
  if (payload.error !== payload.code) pushCandidate(payload.error)
  pushCandidate(payload.message)

  return collected
}

function normalizeIsoTimestamp(raw: unknown): string {
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const parsed = Date.parse(raw)
    if (!Number.isNaN(parsed)) return new Date(parsed).toISOString()
  }
  return new Date().toISOString()
}

export function formatKillSwitchTimestamp(iso: string | null | undefined, locale: EnabledAdminLocale): string {
  if (!iso) return '—'
  const parsed = Date.parse(iso)
  if (Number.isNaN(parsed)) return '—'
  return new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZone: 'UTC',
  }).format(new Date(parsed))
}

function buildAuthoritativeReceipt(payload: Record<string, unknown>, activeScope: KillSwitchScope, counts: AutomationQueueCounts): AuthoritativePauseReceipt {
  const impact = computePauseImpactPreview(counts, activeScope)
  const frozenSocialCount = toSafeCount(payload.frozenSocialCount, impact.affectedSocialCount)
  const frozenFollowUpCount = toSafeCount(payload.frozenFollowUpCount, activeScope === 'all_automation' ? impact.affectedFollowUpCount : 0)
  const frozenWeeklyReportCount = toSafeCount(payload.frozenWeeklyReportCount, activeScope === 'all_automation' ? impact.affectedWeeklyReportCount : 0)
  const computedSum = frozenSocialCount + frozenFollowUpCount + frozenWeeklyReportCount
  const frozenTotalCount = toSafeCount(payload.frozenTotalCount ?? payload.frozenCount, computedSum)
  const withdrawnDuringPauseCount = toSafeCount(payload.withdrawnDuringPauseCount, counts.withdrawnDuringPauseCount)
  const defaultResumable = Math.max(0, frozenTotalCount - withdrawnDuringPauseCount)
  const resumableCount = toSafeCount(payload.resumableCount, defaultResumable)

  const rawRef = typeof payload.receiptId === 'string' ? payload.receiptId : typeof payload.receiptRef === 'string' ? payload.receiptRef : 'SERVER-CONFIRMED'

  return {
    receiptRef: maskKillSwitchIdentifier(rawRef, 'RCP'),
    pausedAtIso: normalizeIsoTimestamp(payload.pausedAt ?? payload.pausedAtIso ?? payload.updatedAt),
    activeScope,
    frozenSocialCount,
    frozenFollowUpCount,
    frozenWeeklyReportCount,
    frozenTotalCount,
    resumableCount,
    withdrawnDuringPauseCount,
  }
}

export function parseKillSwitchStatusResponse(httpStatus: number, payload: unknown, fallbackRole: KillSwitchActorRole = 'admin'): KillSwitchStatusSnapshot {
  const record = isPlainRecord(payload) ? payload : null
  const queueCounts = normalizeQueueCounts(record, EMPTY_QUEUE_COUNTS)
  const rawScope = record?.activeScope ?? record?.scope
  const activeScope: KillSwitchScope | null = isKillSwitchScope(rawScope) ? rawScope : null
  const isAuthoritativelyPaused = Boolean(record?.paused === true && activeScope !== null)

  if (httpStatus === 403) {
    return {
      status: 'forbidden',
      actorRole: 'viewer',
      paused: isAuthoritativelyPaused,
      activeScope: isAuthoritativelyPaused ? activeScope : null,
      queueCounts,
      activeReceipt: isAuthoritativelyPaused && record && activeScope ? buildAuthoritativeReceipt(record, activeScope, queueCounts) : null,
    }
  }

  if (httpStatus === 404 || httpStatus === 501) {
    return {
      status: 'unconnected',
      actorRole: record?.role !== undefined ? parseKillSwitchActorRole(record.role) : fallbackRole,
      paused: false,
      activeScope: null,
      queueCounts: EMPTY_QUEUE_COUNTS,
      activeReceipt: null,
    }
  }

  if (httpStatus < 200 || httpStatus >= 300 || !record) {
    return {
      status: 'load_error',
      actorRole: fallbackRole,
      paused: false,
      activeScope: null,
      queueCounts: EMPTY_QUEUE_COUNTS,
      activeReceipt: null,
    }
  }

  const actorRole = record.role !== undefined ? parseKillSwitchActorRole(record.role) : fallbackRole
  return {
    status: 'ready',
    actorRole,
    paused: isAuthoritativelyPaused,
    activeScope: isAuthoritativelyPaused ? activeScope : null,
    queueCounts,
    activeReceipt: isAuthoritativelyPaused && activeScope ? buildAuthoritativeReceipt(record, activeScope, queueCounts) : null,
  }
}

export function parsePauseMutationResponse(
  httpStatus: number,
  payload: unknown,
  requestedScope: KillSwitchScope,
  fallbackCounts: AutomationQueueCounts,
): PauseMutationOutcome {
  const reasons = extractSanitizedReasons(payload)

  if (httpStatus === 403) {
    return {
      outcome: 'forbidden',
      httpStatus,
      reasons,
    }
  }

  if (httpStatus < 200 || httpStatus >= 300 || !isPlainRecord(payload)) {
    return {
      outcome: 'not_paused',
      httpStatus,
      reasons,
    }
  }

  const hasPartialFailure =
    payload.partialFailure === true ||
    payload.status === 'partial_failure' ||
    payload.status === 'failed' ||
    (Array.isArray(payload.failedTargets) && payload.failedTargets.length > 0) ||
    (typeof payload.failedCount === 'number' && payload.failedCount > 0)

  if (payload.paused !== true || hasPartialFailure) {
    return {
      outcome: 'not_paused',
      httpStatus,
      reasons,
    }
  }

  const rawScope = payload.activeScope ?? payload.scope
  const effectiveScope: KillSwitchScope = isKillSwitchScope(rawScope) ? rawScope : requestedScope
  const queueCounts = normalizeQueueCounts(payload, fallbackCounts)
  const receipt = buildAuthoritativeReceipt(payload, effectiveScope, queueCounts)

  return {
    outcome: 'paused',
    receipt,
    queueCounts,
  }
}

export function parseResumeMutationResponse(httpStatus: number, payload: unknown, fallbackCounts: AutomationQueueCounts): ResumeMutationOutcome {
  const reasons = extractSanitizedReasons(payload)

  if (httpStatus === 403) {
    return {
      outcome: 'forbidden',
      httpStatus,
      reasons,
    }
  }

  if (httpStatus < 200 || httpStatus >= 300 || !isPlainRecord(payload)) {
    return {
      outcome: 'not_resumed',
      httpStatus,
      reasons,
    }
  }

  const stillPausedOrFailed =
    payload.resumed === false ||
    payload.paused === true ||
    payload.partialFailure === true ||
    payload.status === 'failed' ||
    (Array.isArray(payload.failedTargets) && payload.failedTargets.length > 0)

  if (stillPausedOrFailed || (payload.resumed !== true && payload.paused !== false)) {
    return {
      outcome: 'not_resumed',
      httpStatus,
      reasons,
    }
  }

  const queueCounts = normalizeQueueCounts(payload, {
    ...fallbackCounts,
    withdrawnDuringPauseCount: 0,
  })

  return {
    outcome: 'resumed',
    resumedAtIso: normalizeIsoTimestamp(payload.resumedAt ?? payload.resumedAtIso ?? payload.updatedAt),
    restoredCount: toSafeCount(payload.restoredCount, queueCounts.socialPendingCount),
    skippedWithdrawnCount: toSafeCount(payload.skippedWithdrawnCount, fallbackCounts.withdrawnDuringPauseCount),
    queueCounts,
  }
}
