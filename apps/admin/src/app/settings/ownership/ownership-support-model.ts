// 所有权转让 24h 冷静期与客服临时只读授权纯领域模型（RSC-safe，无客户端指令，零硬编码色值）。
import type { EnabledAdminLocale } from '@platform/i18n'
import type zhMessages from './messages.zh-CN.json'

export type OwnershipSupportMessages = typeof zhMessages

export const OWNERSHIP_COOLING_OFF_HOURS = 24
export const OWNERSHIP_COOLING_OFF_MS = OWNERSHIP_COOLING_OFF_HOURS * 60 * 60 * 1000
export const MAX_SUPPORT_GRANT_MINUTES = 120
export const SUPPORT_DURATION_PRESETS = [30, 60, 120] as const
export const SUPPORT_ACCESS_SCOPE = 'READ_ONLY' as const

export type WorkspaceActorRole = 'OWNER' | 'ADMIN' | 'EDITOR' | 'SALES' | 'FINANCE' | 'READ_ONLY'
export type SupportGrantLifecycleState = 'IDLE' | 'LIVE' | 'NO_ACCESS'
export type SupportGrantEndReason = 'REVOKED' | 'EXPIRED'

export interface TransferCandidateMember {
  readonly code: string
  readonly memberId: string
  readonly displayName: string
  readonly email: string
  readonly role: WorkspaceActorRole
  readonly isSelf: boolean
}

export interface ActiveOwnershipTransfer {
  readonly code: string
  readonly transferId: string
  readonly status: 'PENDING' | 'COOLING_OFF'
  readonly recipientCode: string
  readonly recipientName: string
  readonly recipientEmail: string
  readonly fromConfirmed: boolean
  readonly toConfirmed: boolean
  readonly coolingOffStartedAt: string
  readonly coolingOffUntil: string
}

export interface ActiveSupportGrant {
  readonly code: string
  readonly grantId: string
  readonly accessMode: 'READ_ONLY'
  readonly durationMinutes: number
  readonly approvedAt: string
  readonly expiresAt: string
  readonly ticketCode: string | null
  readonly staffLabel: string
}

export interface EndedSupportGrantReceipt {
  readonly code: string
  readonly reason: SupportGrantEndReason
  readonly endedAt: string
  readonly ticketCode: string | null
}

export interface SupportAccessEntry {
  readonly id: string
  readonly status: 'REQUESTED' | 'APPROVED' | 'DENIED' | 'REVOKED' | 'EXPIRED'
  readonly reason: string
  readonly ticketSubject: string | null
  readonly staffName: string
  readonly requestedMinutes: number
  readonly requestedAt: string
}

export interface SupportAccessDesk {
  readonly request: SupportAccessEntry | null
  readonly history: readonly SupportAccessEntry[]
}

export interface OwnershipSupportSnapshot {
  readonly accountRef: string
  readonly workspaceRef: string
  readonly actorRole: WorkspaceActorRole
  readonly ownershipBackendConnected: boolean
  readonly candidates: readonly TransferCandidateMember[]
  readonly activeTransfer: ActiveOwnershipTransfer | null
  readonly supportBackendConnected: boolean
  readonly supportLifecycle: SupportGrantLifecycleState
  readonly activeGrant: ActiveSupportGrant | null
  readonly endedGrant: EndedSupportGrantReceipt | null
}

const UUID_SINGLE_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const UUID_EXACT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi

const VALID_ROLES = new Set<WorkspaceActorRole>(['OWNER', 'ADMIN', 'EDITOR', 'SALES', 'FINANCE', 'READ_ONLY'])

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

export function redactRawUuid(value: string, fallbackPrefix = 'REF'): string {
  const safePrefix = fallbackPrefix.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'REF'
  if (typeof value !== 'string' || value.trim().length === 0) {
    return `${safePrefix}-000000`
  }
  const trimmed = value.trim()
  if (UUID_EXACT_RE.test(trimmed)) {
    return makeShortCode(trimmed.toLowerCase(), safePrefix)
  }
  return trimmed.replace(UUID_GLOBAL_RE, (matched) => makeShortCode(matched.toLowerCase(), safePrefix))
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

export function parseActorRole(raw: unknown, fallback: WorkspaceActorRole = 'ADMIN'): WorkspaceActorRole {
  if (typeof raw !== 'string') return fallback
  const upper = raw.trim().toUpperCase().replace(/-/g, '_')
  if (VALID_ROLES.has(upper as WorkspaceActorRole)) {
    return upper as WorkspaceActorRole
  }
  if (upper === 'READONLY' || upper === 'VIEWER') return 'READ_ONLY'
  return fallback
}

export function canManageOwnershipTransfer(actorRole: WorkspaceActorRole): boolean {
  return actorRole === 'OWNER'
}

export function validateTransferInitiation(input: {
  actorRole: WorkspaceActorRole
  selectedCandidateCode: string
  candidates: readonly TransferCandidateMember[]
  riskAccepted: boolean
}):
  | { ok: true; candidate: TransferCandidateMember }
  | { ok: false; errorCode: 'NOT_OWNER' | 'RECIPIENT_REQUIRED' | 'INVALID_RECIPIENT' | 'RISK_NOT_ACCEPTED' } {
  if (!canManageOwnershipTransfer(input.actorRole)) {
    return { ok: false, errorCode: 'NOT_OWNER' }
  }
  const code = typeof input.selectedCandidateCode === 'string' ? input.selectedCandidateCode.trim() : ''
  if (!code) {
    return { ok: false, errorCode: 'RECIPIENT_REQUIRED' }
  }
  const candidate = input.candidates.find((item) => item.code === code)
  if (!candidate || candidate.isSelf || candidate.role === 'OWNER') {
    return { ok: false, errorCode: 'INVALID_RECIPIENT' }
  }
  if (!input.riskAccepted) {
    return { ok: false, errorCode: 'RISK_NOT_ACCEPTED' }
  }
  return { ok: true, candidate }
}

export function validateSupportGrantInitiation(input: {
  durationMinutes: number
  accessMode: string
}):
  | { ok: true; durationMinutes: number; accessMode: 'READ_ONLY' }
  | { ok: false; errorCode: 'INVALID_DURATION' | 'DURATION_EXCEEDS_MAX' | 'SCOPE_MUST_BE_READ_ONLY' } {
  if (input.accessMode !== SUPPORT_ACCESS_SCOPE) {
    return { ok: false, errorCode: 'SCOPE_MUST_BE_READ_ONLY' }
  }
  if (typeof input.durationMinutes !== 'number' || !Number.isInteger(input.durationMinutes) || input.durationMinutes <= 0) {
    return { ok: false, errorCode: 'INVALID_DURATION' }
  }
  if (input.durationMinutes > MAX_SUPPORT_GRANT_MINUTES) {
    return { ok: false, errorCode: 'DURATION_EXCEEDS_MAX' }
  }
  return { ok: true, durationMinutes: input.durationMinutes, accessMode: SUPPORT_ACCESS_SCOPE }
}

export function computeRemainingMs(targetIso: string | null | undefined, nowMs = Date.now()): number {
  if (!targetIso || typeof targetIso !== 'string') return 0
  const targetMs = Date.parse(targetIso)
  if (!Number.isFinite(targetMs) || !Number.isFinite(nowMs)) return 0
  return Math.max(0, targetMs - nowMs)
}

export function formatCountdown(remainingMs: number, locale: EnabledAdminLocale): string {
  const totalSeconds = Math.max(0, Math.ceil((Number.isFinite(remainingMs) ? remainingMs : 0) / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60

  const hh = String(hours).padStart(2, '0')
  const mm = String(minutes).padStart(2, '0')
  const ss = String(seconds).padStart(2, '0')

  if (locale === 'en') {
    return `${hh}h ${mm}m ${ss}s`
  }
  return `${hh} 小时 ${mm} 分 ${ss} 秒`
}

export function buildDefaultOwnershipSupportSnapshot(input?: {
  rawTenantId?: string
  rawUserId?: string
  actorRole?: WorkspaceActorRole
}): OwnershipSupportSnapshot {
  const accountRef = makeShortCode(input?.rawUserId ?? 'local-account', 'ACT')
  const workspaceRef = makeShortCode(input?.rawTenantId ?? 'local-workspace', 'WSP')

  return {
    accountRef,
    workspaceRef,
    actorRole: input?.actorRole ?? 'OWNER',
    ownershipBackendConnected: false,
    candidates: [],
    activeTransfer: null,
    supportBackendConnected: false,
    supportLifecycle: 'IDLE',
    activeGrant: null,
    endedGrant: null,
  }
}

export function normalizeMembersCandidatesPayload(
  raw: unknown,
  currentUserId?: string,
): { ok: true; actorRole?: WorkspaceActorRole; candidates: readonly TransferCandidateMember[] } | { ok: false } {
  if (!isPlainObject(raw)) return { ok: false }
  const listCandidate = Array.isArray(raw.members) ? raw.members : Array.isArray(raw.items) ? raw.items : Array.isArray(raw.candidates) ? raw.candidates : null
  if (!listCandidate) return { ok: false }

  const rawActorRole = raw.actorRole ?? raw.currentRole
  const actorRole = typeof rawActorRole === 'string' ? parseActorRole(rawActorRole, 'OWNER') : undefined

  const candidates: TransferCandidateMember[] = []
  const usedCodes = new Set<string>()

  for (let idx = 0; idx < listCandidate.length; idx++) {
    const item = listCandidate[idx]
    if (!isPlainObject(item)) return { ok: false }

    const rawId =
      typeof item.id === 'string' && item.id.trim()
        ? item.id.trim()
        : typeof item.userId === 'string' && item.userId.trim()
          ? item.userId.trim()
          : typeof item.memberId === 'string' && item.memberId.trim()
            ? item.memberId.trim()
            : ''
    if (!rawId) return { ok: false }

    if (typeof item.status === 'string' && item.status.trim().toUpperCase() !== 'ACTIVE') {
      continue
    }

    const role = parseActorRole(item.role, 'READ_ONLY')
    const isSelf = item.isSelf === true || (typeof currentUserId === 'string' && currentUserId.trim().length > 0 && rawId === currentUserId.trim())
    if (isSelf || role === 'OWNER') {
      continue
    }

    let code = makeShortCode(rawId.toLowerCase(), 'MBR')
    if (usedCodes.has(code)) {
      code = makeShortCode(`${rawId.toLowerCase()}:${idx}`, 'MBR')
    }
    usedCodes.add(code)

    const rawName =
      typeof item.displayName === 'string' && item.displayName.trim()
        ? item.displayName.trim()
        : typeof item.name === 'string' && item.name.trim()
          ? item.name.trim()
          : code
    const rawEmail = typeof item.email === 'string' && item.email.trim() ? item.email.trim() : ''

    candidates.push({
      code,
      memberId: rawId,
      displayName: redactRawUuid(rawName, 'MBR'),
      email: rawEmail ? redactRawUuid(rawEmail, 'EML') : '',
      role,
      isSelf: false,
    })
  }

  return {
    ok: true,
    ...(actorRole ? { actorRole } : {}),
    candidates,
  }
}

export function normalizeOwnershipStatePayload(
  raw: unknown,
  nowIso?: string,
):
  | {
      ok: true
      actorRole?: WorkspaceActorRole
      candidates?: readonly TransferCandidateMember[]
      activeTransfer: ActiveOwnershipTransfer | null
    }
  | { ok: false } {
  if (!isPlainObject(raw)) return { ok: false }

  const rawActorRole = raw.actorRole ?? raw.currentRole
  const actorRole = raw.canTransfer === false ? 'ADMIN' : typeof rawActorRole === 'string' ? parseActorRole(rawActorRole, 'OWNER') : undefined

  let parsedCandidates: readonly TransferCandidateMember[] | undefined
  if (Array.isArray(raw.members) || Array.isArray(raw.candidates)) {
    const membersParsed = normalizeMembersCandidatesPayload(raw)
    if (membersParsed.ok) {
      parsedCandidates = membersParsed.candidates
    }
  }

  const transferCandidate =
    'transfer' in raw
      ? raw.transfer
      : 'activeTransfer' in raw
        ? raw.activeTransfer
        : typeof raw.id === 'string' && typeof raw.status === 'string'
          ? raw
          : undefined

  if (transferCandidate === null || transferCandidate === undefined) {
    if (!('transfer' in raw) && !('activeTransfer' in raw) && actorRole === undefined && parsedCandidates === undefined) {
      return { ok: false }
    }
    return {
      ok: true,
      ...(actorRole ? { actorRole } : {}),
      ...(parsedCandidates ? { candidates: parsedCandidates } : {}),
      activeTransfer: null,
    }
  }

  if (!isPlainObject(transferCandidate)) return { ok: false }

  const rawId =
    typeof transferCandidate.id === 'string' && transferCandidate.id.trim()
      ? transferCandidate.id.trim()
      : typeof transferCandidate.transferId === 'string' && transferCandidate.transferId.trim()
        ? transferCandidate.transferId.trim()
        : ''
  if (!rawId) return { ok: false }

  const statusUpper = typeof transferCandidate.status === 'string' ? transferCandidate.status.trim().toUpperCase() : ''
  if (statusUpper === 'CANCELLED' || statusUpper === 'COMPLETED') {
    return {
      ok: true,
      ...(actorRole ? { actorRole } : {}),
      ...(parsedCandidates ? { candidates: parsedCandidates } : {}),
      activeTransfer: null,
    }
  }
  if (statusUpper !== 'PENDING' && statusUpper !== 'COOLING_OFF') {
    return { ok: false }
  }

  const fallbackNow = typeof nowIso === 'string' && nowIso.trim() ? nowIso.trim() : new Date().toISOString()
  const startedAtRaw =
    typeof transferCandidate.coolingOffStartedAt === 'string' && transferCandidate.coolingOffStartedAt.trim()
      ? transferCandidate.coolingOffStartedAt.trim()
      : typeof transferCandidate.createdAt === 'string' && transferCandidate.createdAt.trim()
        ? transferCandidate.createdAt.trim()
        : fallbackNow
  const startedMs = Number.isFinite(Date.parse(startedAtRaw)) ? Date.parse(startedAtRaw) : Date.now()
  const fallbackUntilIso = new Date(startedMs + OWNERSHIP_COOLING_OFF_MS).toISOString()

  const untilRaw =
    typeof transferCandidate.coolingOffUntil === 'string' && transferCandidate.coolingOffUntil.trim()
      ? transferCandidate.coolingOffUntil.trim()
      : fallbackUntilIso

  const rawToId =
    typeof transferCandidate.toUserId === 'string' && transferCandidate.toUserId.trim()
      ? transferCandidate.toUserId.trim()
      : typeof transferCandidate.recipientId === 'string' && transferCandidate.recipientId.trim()
        ? transferCandidate.recipientId.trim()
        : rawId
  const recipientCode = makeShortCode(rawToId.toLowerCase(), 'MBR')

  const rawRecipientName =
    typeof transferCandidate.recipientName === 'string' && transferCandidate.recipientName.trim()
      ? transferCandidate.recipientName.trim()
      : typeof transferCandidate.toDisplayName === 'string' && transferCandidate.toDisplayName.trim()
        ? transferCandidate.toDisplayName.trim()
        : recipientCode
  const rawRecipientEmail =
    typeof transferCandidate.recipientEmail === 'string' && transferCandidate.recipientEmail.trim()
      ? transferCandidate.recipientEmail.trim()
      : typeof transferCandidate.toEmail === 'string' && transferCandidate.toEmail.trim()
        ? transferCandidate.toEmail.trim()
        : ''

  const fromConfirmed =
    transferCandidate.fromConfirmed === false ? false : Boolean(transferCandidate.fromConfirmed ?? transferCandidate.fromConfirmedAt ?? true)
  const toConfirmed = Boolean(transferCandidate.toConfirmed ?? transferCandidate.toConfirmedAt ?? statusUpper === 'COOLING_OFF')

  return {
    ok: true,
    ...(actorRole ? { actorRole } : {}),
    ...(parsedCandidates ? { candidates: parsedCandidates } : {}),
    activeTransfer: {
      code: makeShortCode(rawId.toLowerCase(), 'TRF'),
      transferId: rawId,
      status: statusUpper,
      recipientCode,
      recipientName: redactRawUuid(rawRecipientName, 'MBR'),
      recipientEmail: rawRecipientEmail ? redactRawUuid(rawRecipientEmail, 'EML') : '',
      fromConfirmed,
      toConfirmed,
      coolingOffStartedAt: containsRawUuid(startedAtRaw) ? fallbackNow : startedAtRaw,
      coolingOffUntil: containsRawUuid(untilRaw) ? fallbackUntilIso : untilRaw,
    },
  }
}

export function normalizeSupportGrantsPayload(
  raw: unknown,
  nowMs = Date.now(),
):
  | {
      ok: true
      lifecycle: SupportGrantLifecycleState
      activeGrant: ActiveSupportGrant | null
      endedGrant: EndedSupportGrantReceipt | null
    }
  | { ok: false } {
  if (!isPlainObject(raw)) return { ok: false }

  let grantCandidate: unknown
  if ('grant' in raw) {
    grantCandidate = raw.grant
  } else if ('activeGrant' in raw) {
    grantCandidate = raw.activeGrant
  } else if (Array.isArray(raw.grants)) {
    grantCandidate = raw.grants[0] ?? null
  } else if (typeof raw.id === 'string' && typeof raw.status === 'string') {
    grantCandidate = raw
  } else {
    return { ok: false }
  }

  if (grantCandidate === null) {
    return {
      ok: true,
      lifecycle: 'IDLE',
      activeGrant: null,
      endedGrant: null,
    }
  }

  if (!isPlainObject(grantCandidate)) return { ok: false }

  const rawId =
    typeof grantCandidate.id === 'string' && grantCandidate.id.trim()
      ? grantCandidate.id.trim()
      : typeof grantCandidate.grantId === 'string' && grantCandidate.grantId.trim()
        ? grantCandidate.grantId.trim()
        : ''
  if (!rawId) return { ok: false }

  const accessModeUpper =
    typeof grantCandidate.accessMode === 'string' && grantCandidate.accessMode.trim() ? grantCandidate.accessMode.trim().toUpperCase() : SUPPORT_ACCESS_SCOPE
  if (accessModeUpper !== SUPPORT_ACCESS_SCOPE) {
    return { ok: false }
  }

  const code = makeShortCode(rawId.toLowerCase(), 'SUP')
  const rawTicket =
    typeof grantCandidate.ticketRef === 'string' && grantCandidate.ticketRef.trim()
      ? grantCandidate.ticketRef.trim()
      : typeof grantCandidate.ticketId === 'string' && grantCandidate.ticketId.trim()
        ? grantCandidate.ticketId.trim()
        : null
  const ticketCode = rawTicket ? redactRawUuid(rawTicket, 'TKT') : null

  const statusUpper = typeof grantCandidate.status === 'string' ? grantCandidate.status.trim().toUpperCase() : ''

  if (statusUpper === 'REVOKED' || statusUpper === 'EXPIRED' || statusUpper === 'DENIED') {
    const rawEndedAt =
      typeof grantCandidate.endedAt === 'string' && grantCandidate.endedAt.trim()
        ? grantCandidate.endedAt.trim()
        : typeof grantCandidate.expiresAt === 'string' && grantCandidate.expiresAt.trim()
          ? grantCandidate.expiresAt.trim()
          : new Date(nowMs).toISOString()
    return {
      ok: true,
      lifecycle: 'NO_ACCESS',
      activeGrant: null,
      endedGrant: {
        code,
        reason: statusUpper === 'REVOKED' ? 'REVOKED' : 'EXPIRED',
        endedAt: containsRawUuid(rawEndedAt) ? new Date(nowMs).toISOString() : rawEndedAt,
        ticketCode,
      },
    }
  }

  if (statusUpper !== 'APPROVED' && statusUpper !== 'LIVE' && statusUpper !== 'ACTIVE') {
    return { ok: false }
  }

  const rawApprovedAt =
    typeof grantCandidate.approvedAt === 'string' && grantCandidate.approvedAt.trim()
      ? grantCandidate.approvedAt.trim()
      : typeof grantCandidate.decidedAt === 'string' && grantCandidate.decidedAt.trim()
        ? grantCandidate.decidedAt.trim()
        : new Date(nowMs).toISOString()

  const rawExpiresAt = typeof grantCandidate.expiresAt === 'string' && grantCandidate.expiresAt.trim() ? grantCandidate.expiresAt.trim() : ''
  if (!rawExpiresAt || !Number.isFinite(Date.parse(rawExpiresAt)) || containsRawUuid(rawExpiresAt)) {
    return { ok: false }
  }

  const remaining = computeRemainingMs(rawExpiresAt, nowMs)
  if (remaining <= 0) {
    return {
      ok: true,
      lifecycle: 'NO_ACCESS',
      activeGrant: null,
      endedGrant: {
        code,
        reason: 'EXPIRED',
        endedAt: rawExpiresAt,
        ticketCode,
      },
    }
  }

  const rawDuration =
    typeof grantCandidate.durationMinutes === 'number' && Number.isFinite(grantCandidate.durationMinutes)
      ? Math.min(MAX_SUPPORT_GRANT_MINUTES, Math.max(1, Math.round(grantCandidate.durationMinutes)))
      : Math.min(MAX_SUPPORT_GRANT_MINUTES, Math.max(1, Math.ceil(remaining / 60_000)))

  const rawStaff =
    typeof grantCandidate.staffName === 'string' && grantCandidate.staffName.trim()
      ? grantCandidate.staffName.trim()
      : typeof grantCandidate.staffLabel === 'string' && grantCandidate.staffLabel.trim()
        ? grantCandidate.staffLabel.trim()
        : 'Platform Support'

  return {
    ok: true,
    lifecycle: 'LIVE',
    activeGrant: {
      code,
      grantId: rawId,
      accessMode: SUPPORT_ACCESS_SCOPE,
      durationMinutes: rawDuration,
      approvedAt: containsRawUuid(rawApprovedAt) ? new Date(nowMs).toISOString() : rawApprovedAt,
      expiresAt: rawExpiresAt,
      ticketCode,
      staffLabel: redactRawUuid(rawStaff, 'STF'),
    },
    endedGrant: null,
  }
}

export function expireSupportGrantIfNeeded(snapshot: OwnershipSupportSnapshot, nowMs = Date.now()): OwnershipSupportSnapshot {
  if (snapshot.supportLifecycle !== 'LIVE' || !snapshot.activeGrant) {
    return snapshot
  }
  if (computeRemainingMs(snapshot.activeGrant.expiresAt, nowMs) > 0) {
    return snapshot
  }
  return {
    ...snapshot,
    supportLifecycle: 'NO_ACCESS',
    activeGrant: null,
    endedGrant: {
      code: snapshot.activeGrant.code,
      reason: 'EXPIRED',
      endedAt: snapshot.activeGrant.expiresAt,
      ticketCode: snapshot.activeGrant.ticketCode,
    },
  }
}

export function formatUtcTimestamp(iso: string | null | undefined, locale: EnabledAdminLocale, fallback: string): string {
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
