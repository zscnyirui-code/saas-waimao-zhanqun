// 纯同构数据主体请求（查阅 / 可携带导出 / 资料更正 / 账户与工作区删除）领域模型。
// 严禁声明客户端指令或引入 Node 专属模块，确保前后端与测试环境行为一致。

export type DsarLocale = 'zh-CN' | 'en'

export type DsarRequestKind = 'lookup' | 'portability' | 'rectification' | 'erasure'

export type DsarActorRole = 'owner' | 'admin' | 'editor' | 'sales' | 'finance' | 'viewer'

export type DsarCollectionStatus = 'ready' | 'unconnected' | 'forbidden' | 'load_error'

export type DsarLifecycleStatus = 'pending' | 'ready' | 'partial' | 'legal_hold' | 'denied'

export type DsarExportFormat = 'json' | 'csv' | 'zip'

export type DsarRefPrefix = 'ORG' | 'ACT' | 'DSR' | 'REF'

export interface DsarAccountSummary {
  readonly workspaceShortRef: string
  readonly accountShortRef: string
  readonly actorRole: DsarActorRole
  readonly scopeKey: string
}

export interface DsarExcludedCategory {
  readonly category: string
  readonly reason: string
}

export interface DsarRequestRecord {
  readonly requestId: string
  readonly displayRef: string
  readonly kind: DsarRequestKind
  readonly status: DsarLifecycleStatus
  readonly createdAtIso: string | null
  readonly updatedAtIso: string | null
  readonly summaryNote: string | null
  readonly supportReplies: readonly string[]
  readonly statutoryDays: number
  readonly dueAtIso: string | null
  readonly downloadUrl: string | null
  readonly downloadExpiresAtIso: string | null
  /** 本人数据文件已备好（凭动态码下载） */
  readonly fileReady: boolean
  readonly exportFormat: DsarExportFormat | null
  readonly completedCategories: readonly string[]
  readonly excludedCategories: readonly DsarExcludedCategory[]
  readonly legalHoldReason: string | null
  readonly legalHoldHref: '/legal-hold'
  readonly denialReason: string | null
  readonly denialRegulationRef: string | null
  readonly recoveryWindowDays: number
  readonly recoveryDeadlineIso: string | null
}

export interface DsarCollectionSnapshot {
  readonly status: DsarCollectionStatus
  readonly actorRole: DsarActorRole
  readonly legalHoldActive: boolean
  readonly items: readonly DsarRequestRecord[]
}

export type DsarDetailSnapshot =
  | { readonly status: 'ready'; readonly record: DsarRequestRecord }
  | { readonly status: 'unconnected' | 'forbidden' | 'load_error'; readonly record: null }

export type StepUpCodeValidationResult =
  | { readonly ok: true; readonly code: string }
  | { readonly ok: false; readonly reason: 'REQUIRED' | 'INVALID_SIX_DIGITS' }

export type RectificationValidationResult =
  | { readonly ok: true; readonly targetField: string; readonly proposedCorrection: string }
  | { readonly ok: false; readonly field: 'targetField' | 'proposedCorrection' }

export const PRIVACY_DSAR_API_ENDPOINTS = {
  requests: '/api/privacy/requests',
  requestDetail: (requestId: string) => `/api/privacy/requests/${encodeURIComponent(requestId)}`,
} as const

export const DSAR_REQUEST_KINDS: readonly DsarRequestKind[] = ['lookup', 'portability', 'rectification', 'erasure'] as const

export const DSAR_LIFECYCLE_STATUSES: readonly DsarLifecycleStatus[] = ['pending', 'ready', 'partial', 'legal_hold', 'denied'] as const

export const ERASURE_RECOVERY_WINDOW_DAYS = 90
export const DEFAULT_STATUTORY_SLA_DAYS = 30
export const MAX_STEP_UP_ATTEMPTS = 5
export const LEGAL_HOLD_ROUTE = '/legal-hold' as const

const DAY_MS = 86_400_000
const UUID_SINGLE_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const UUID_EXACT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi

function isRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

function fnv1aHex8(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).toUpperCase().padStart(8, '0')
}

export function containsRawUuid(value: string): boolean {
  if (typeof value !== 'string') return false
  return UUID_SINGLE_RE.test(value)
}

export function toShortDsarRef(rawId: string, prefix: DsarRefPrefix = 'DSR'): string {
  const trimmed = String(rawId ?? '').trim()
  if (!trimmed) return `${prefix}-00000000`
  if (UUID_EXACT_RE.test(trimmed)) {
    const head = trimmed.slice(0, 4).toUpperCase()
    const tail = trimmed.slice(-4).toUpperCase()
    return `${prefix}-${head}${tail}`
  }
  const cleaned = trimmed.replace(UUID_GLOBAL_RE, (m) => fnv1aHex8(m))
  const alphaNum = cleaned.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
  if (alphaNum.length >= 6 && alphaNum.length <= 12) {
    return `${prefix}-${alphaNum}`
  }
  return `${prefix}-${fnv1aHex8(trimmed)}`
}

export function redactRawUuids(value: string, prefix: DsarRefPrefix = 'REF'): string {
  if (typeof value !== 'string' || !value) return ''
  return value.replace(UUID_GLOBAL_RE, (matched) => toShortDsarRef(matched, prefix))
}

export function parseDsarActorRole(raw: unknown, fallback: DsarActorRole = 'owner'): DsarActorRole {
  if (typeof raw !== 'string' || !raw.trim()) return fallback
  const normalized = raw.trim().toLowerCase().replace(/-/g, '_')
  switch (normalized) {
    case 'owner':
      return 'owner'
    case 'admin':
      return 'admin'
    case 'editor':
      return 'editor'
    case 'sales':
      return 'sales'
    case 'finance':
      return 'finance'
    case 'viewer':
    case 'read_only':
    case 'readonly':
    case 'member':
      return 'viewer'
    default:
      return fallback
  }
}

export function canInitiateErasure(role: DsarActorRole): boolean {
  return role === 'owner'
}

export function requiresStepUpVerification(kind: DsarRequestKind): boolean {
  return kind === 'portability' || kind === 'erasure'
}

export function buildDsarAccountSummary(input: {
  readonly rawTenantId: string
  readonly rawUserId: string
  readonly actorRole?: DsarActorRole
  readonly locale?: string
}): DsarAccountSummary {
  const workspaceShortRef = toShortDsarRef(input.rawTenantId, 'ORG')
  const accountShortRef = toShortDsarRef(input.rawUserId, 'ACT')
  const actorRole = input.actorRole ?? 'owner'
  const safeLocale = input.locale === 'en' ? 'en' : 'zh-CN'
  return {
    workspaceShortRef,
    accountShortRef,
    actorRole,
    scopeKey: `${workspaceShortRef}:${accountShortRef}:${actorRole}:${safeLocale}`,
  }
}

export function validateSixDigitStepUpCode(raw: string): StepUpCodeValidationResult {
  const trimmed = String(raw ?? '').trim()
  if (trimmed.length === 0) {
    return { ok: false, reason: 'REQUIRED' }
  }
  if (!/^\d{6}$/.test(trimmed)) {
    return { ok: false, reason: 'INVALID_SIX_DIGITS' }
  }
  return { ok: true, code: trimmed }
}

export function evaluateStepUpLockout(failedAttempts: number, httpStatus?: number): { readonly locked: boolean; readonly remainingAttempts: number } {
  const safeCount = Math.max(0, Math.trunc(failedAttempts))
  const remainingAttempts = Math.max(0, MAX_STEP_UP_ATTEMPTS - safeCount)
  const locked = httpStatus === 429 || safeCount >= MAX_STEP_UP_ATTEMPTS
  return { locked, remainingAttempts }
}

export function validateRectificationInput(input: { readonly targetField: string; readonly proposedCorrection: string }): RectificationValidationResult {
  const cleanField = redactRawUuids(String(input.targetField ?? '').trim(), 'DSR')
  if (!cleanField) {
    return { ok: false, field: 'targetField' }
  }
  const cleanCorrection = redactRawUuids(String(input.proposedCorrection ?? '').trim(), 'DSR')
  if (!cleanCorrection) {
    return { ok: false, field: 'proposedCorrection' }
  }
  return {
    ok: true,
    targetField: cleanField.slice(0, 160),
    proposedCorrection: cleanCorrection.slice(0, 1200),
  }
}

function sanitizeIsoTimestamp(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  const ms = Date.parse(raw.trim())
  if (!Number.isFinite(ms)) return null
  return new Date(ms).toISOString()
}

function sanitizeText(raw: unknown, maxLen = 600): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  return redactRawUuids(trimmed, 'DSR').slice(0, maxLen)
}

function sanitizeDownloadUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return redactRawUuids(trimmed, 'DSR')
  }
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === 'https:') {
      return redactRawUuids(parsed.toString(), 'DSR')
    }
    return null
  } catch {
    return null
  }
}

function normalizeRequestKind(raw: unknown): DsarRequestKind | null {
  if (typeof raw !== 'string') return null
  const lower = raw.trim().toLowerCase().replace(/-/g, '_')
  switch (lower) {
    case 'lookup':
    case 'access':
    case 'inspect':
      return 'lookup'
    case 'portability':
    case 'export':
    case 'takeout':
      return 'portability'
    case 'rectification':
    case 'rectify':
    case 'correction':
    case 'fix':
      return 'rectification'
    case 'erasure':
    case 'erase':
    case 'delete':
    case 'deletion':
      return 'erasure'
    default:
      return null
  }
}

function normalizeLifecycleStatus(raw: unknown): DsarLifecycleStatus {
  if (typeof raw !== 'string') return 'pending'
  const lower = raw.trim().toLowerCase().replace(/-/g, '_')
  switch (lower) {
    case 'pending':
    case 'processing':
    case 'in_progress':
    case 'queued':
      return 'pending'
    case 'ready':
    case 'completed':
    case 'available':
      return 'ready'
    case 'partial':
    case 'partially_completed':
      return 'partial'
    case 'legal_hold':
    case 'hold':
    case 'on_hold':
    case 'paused_legal_hold':
      return 'legal_hold'
    case 'denied':
    case 'rejected':
    case 'declined':
      return 'denied'
    default:
      return 'pending'
  }
}

function normalizeExportFormat(raw: unknown): DsarExportFormat | null {
  if (typeof raw !== 'string') return null
  const lower = raw.trim().toLowerCase()
  if (lower === 'json' || lower === 'csv' || lower === 'zip') return lower
  return null
}

function normalizePositiveDays(raw: unknown, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return fallback
  return Math.max(1, Math.min(365, Math.trunc(raw)))
}

function normalizeStringList(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const item of raw) {
    if (typeof item === 'string' && item.trim()) {
      out.push(redactRawUuids(item.trim(), 'DSR').slice(0, 200))
    }
  }
  return Object.freeze(out)
}

function normalizeExcludedCategories(raw: unknown): readonly DsarExcludedCategory[] {
  if (!Array.isArray(raw)) return []
  const out: DsarExcludedCategory[] = []
  for (const entry of raw) {
    if (!isRecord(entry)) continue
    const category = sanitizeText(entry.category ?? entry.name ?? entry.scope, 200)
    const reason = sanitizeText(entry.reason ?? entry.complianceReason ?? entry.explanation, 400)
    if (category && reason) {
      out.push({ category, reason })
    }
  }
  return Object.freeze(out)
}

export function computeRemainingDays(dueAtIso: string | null, nowMs = Date.now(), fallbackDays = DEFAULT_STATUTORY_SLA_DAYS): number {
  if (!dueAtIso) return Math.max(0, Math.trunc(fallbackDays))
  const dueMs = Date.parse(dueAtIso)
  if (!Number.isFinite(dueMs) || !Number.isFinite(nowMs)) return Math.max(0, Math.trunc(fallbackDays))
  const diff = dueMs - nowMs
  if (diff <= 0) return 0
  return Math.ceil(diff / DAY_MS)
}

export function isDownloadExpired(expiresAtIso: string | null, nowMs = Date.now()): boolean {
  if (!expiresAtIso) return false
  const expMs = Date.parse(expiresAtIso)
  if (!Number.isFinite(expMs) || !Number.isFinite(nowMs)) return false
  return expMs <= nowMs
}

export function formatDsarTimestamp(iso: string | null, locale: DsarLocale): string | null {
  if (!iso) return null
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return null
  try {
    return new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'UTC',
      hour12: false,
    }).format(new Date(ms))
  } catch {
    return new Date(ms).toISOString().slice(0, 16).replace('T', ' ')
  }
}

export function normalizeDsarRecord(raw: unknown, indexHint = 0): DsarRequestRecord | null {
  if (!isRecord(raw)) return null

  const rawIdCandidate =
    typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : typeof raw.requestId === 'string' && raw.requestId.trim() ? raw.requestId.trim() : ''
  if (!rawIdCandidate) return null

  const kind = normalizeRequestKind(raw.kind ?? raw.type ?? raw.requestType) ?? 'lookup'
  const status = normalizeLifecycleStatus(raw.status ?? raw.state)

  const rawDisplayCode =
    typeof raw.code === 'string' && raw.code.trim() && !containsRawUuid(raw.code)
      ? raw.code.trim()
      : typeof raw.displayRef === 'string' && raw.displayRef.trim() && !containsRawUuid(raw.displayRef)
        ? raw.displayRef.trim()
        : ''
  const displayRef = rawDisplayCode ? redactRawUuids(rawDisplayCode, 'DSR') : toShortDsarRef(rawIdCandidate || `idx-${String(indexHint)}`, 'DSR')

  const statutoryDays = normalizePositiveDays(raw.statutoryDays ?? raw.slaDays, DEFAULT_STATUTORY_SLA_DAYS)
  const recoveryWindowDays = normalizePositiveDays(raw.recoveryWindowDays ?? raw.coolingOffDays, ERASURE_RECOVERY_WINDOW_DAYS)

  return {
    requestId: rawIdCandidate,
    displayRef,
    kind,
    status,
    createdAtIso: sanitizeIsoTimestamp(raw.createdAt ?? raw.createdAtIso ?? raw.submittedAt),
    updatedAtIso: sanitizeIsoTimestamp(raw.updatedAt ?? raw.updatedAtIso),
    summaryNote: sanitizeText(raw.note ?? raw.summaryNote ?? raw.reason, 400),
    supportReplies: (Array.isArray(raw.supportReplies) ? raw.supportReplies : []).flatMap((reply) => sanitizeText(reply, 4000) ?? []),
    statutoryDays,
    dueAtIso: sanitizeIsoTimestamp(raw.dueAt ?? raw.dueAtIso ?? raw.statutoryDueAt),
    downloadUrl: sanitizeDownloadUrl(raw.downloadUrl ?? raw.signedDownloadUrl),
    downloadExpiresAtIso: sanitizeIsoTimestamp(raw.downloadExpiresAt ?? raw.downloadExpiresAtIso ?? raw.expiresAt ?? raw.exportFileUntil),
    fileReady: sanitizeIsoTimestamp(raw.exportFileUntil) !== null,
    exportFormat: normalizeExportFormat(raw.exportFormat ?? raw.format),
    completedCategories: normalizeStringList(raw.completedCategories ?? raw.includedCategories),
    excludedCategories: normalizeExcludedCategories(raw.excludedCategories ?? raw.omittedCategories),
    legalHoldReason: sanitizeText(raw.legalHoldReason ?? raw.holdReason, 500),
    legalHoldHref: LEGAL_HOLD_ROUTE,
    denialReason: sanitizeText(raw.denialReason ?? raw.rejectReason ?? raw.declineReason, 500),
    denialRegulationRef: sanitizeText(raw.denialRegulationRef ?? raw.complianceBasis, 200),
    recoveryWindowDays,
    recoveryDeadlineIso: sanitizeIsoTimestamp(raw.recoveryDeadline ?? raw.recoveryDeadlineIso ?? raw.coolingOffUntil),
  }
}

export function resolveDsarCollectionFromHttp(httpStatus: number, payload: unknown, fallbackRole: DsarActorRole = 'owner'): DsarCollectionSnapshot {
  if (httpStatus === 403) {
    return { status: 'forbidden', actorRole: fallbackRole === 'owner' ? 'viewer' : fallbackRole, legalHoldActive: false, items: [] }
  }
  if (httpStatus === 404 || httpStatus === 501) {
    return { status: 'unconnected', actorRole: fallbackRole, legalHoldActive: false, items: [] }
  }
  if (httpStatus < 200 || httpStatus >= 300) {
    return { status: 'load_error', actorRole: fallbackRole, legalHoldActive: false, items: [] }
  }

  if (Array.isArray(payload)) {
    const items = dedupeDisplayRefs(payload.map((entry, idx) => normalizeDsarRecord(entry, idx)).filter((r): r is DsarRequestRecord => r !== null))
    return {
      status: 'ready',
      actorRole: fallbackRole,
      legalHoldActive: items.some((r) => r.status === 'legal_hold'),
      items,
    }
  }

  if (!isRecord(payload)) {
    return { status: 'load_error', actorRole: fallbackRole, legalHoldActive: false, items: [] }
  }

  if (payload.status === 'forbidden') {
    return { status: 'forbidden', actorRole: 'viewer', legalHoldActive: false, items: [] }
  }
  if (payload.status === 'unconnected' || payload.unconnected === true) {
    return { status: 'unconnected', actorRole: fallbackRole, legalHoldActive: false, items: [] }
  }
  if (payload.status === 'load_error') {
    return { status: 'load_error', actorRole: fallbackRole, legalHoldActive: false, items: [] }
  }

  const rawRole = payload.actorRole ?? payload.viewerRole ?? payload.currentRole ?? payload.role
  const actorRole: DsarActorRole =
    typeof rawRole === 'string'
      ? parseDsarActorRole(rawRole, fallbackRole)
      : payload.isOwner === false || payload.canRequestErasure === false
        ? 'admin'
        : payload.isOwner === true
          ? 'owner'
          : fallbackRole

  const rawList = Array.isArray(payload.requests)
    ? payload.requests
    : Array.isArray(payload.items)
      ? payload.items
      : Array.isArray(payload.data)
        ? payload.data
        : []

  const parsedItems = dedupeDisplayRefs(rawList.map((entry, idx) => normalizeDsarRecord(entry, idx)).filter((r): r is DsarRequestRecord => r !== null))
  const legalHoldActive = payload.legalHoldActive === true || payload.underLegalHold === true || parsedItems.some((item) => item.status === 'legal_hold')

  return {
    status: 'ready',
    actorRole,
    legalHoldActive,
    items: parsedItems,
  }
}

function dedupeDisplayRefs(items: readonly DsarRequestRecord[]): readonly DsarRequestRecord[] {
  const seen = new Set<string>()
  const result: DsarRequestRecord[] = []
  items.forEach((item, index) => {
    let ref = item.displayRef
    if (seen.has(ref)) {
      ref = `${item.displayRef}-${String(index + 1)}`
    }
    seen.add(ref)
    result.push(ref === item.displayRef ? item : { ...item, displayRef: ref })
  })
  return Object.freeze(result)
}

export function resolveDsarDetailFromHttp(httpStatus: number, payload: unknown): DsarDetailSnapshot {
  if (httpStatus === 403) {
    return { status: 'forbidden', record: null }
  }
  if (httpStatus === 404 || httpStatus === 501) {
    return { status: 'unconnected', record: null }
  }
  if (httpStatus < 200 || httpStatus >= 300) {
    return { status: 'load_error', record: null }
  }

  const candidate = isRecord(payload) && isRecord(payload.request) ? payload.request : payload
  const normalized = normalizeDsarRecord(candidate, 0)
  if (!normalized) {
    return { status: 'load_error', record: null }
  }
  return { status: 'ready', record: normalized }
}
