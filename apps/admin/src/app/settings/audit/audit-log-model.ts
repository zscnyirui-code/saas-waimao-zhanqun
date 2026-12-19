// 商户审计日志与高敏导出二次验证（UI-MB-08）纯领域模型（RSC-safe，无 client 指令，零硬编码色值）。
import type { EnabledAdminLocale } from '@platform/i18n'
import type zhMessages from './messages.zh-CN.json'

export type AuditLogMessages = typeof zhMessages

export type AuditActionCategory = 'ALL' | 'AUTH' | 'MEMBER' | 'SITE_RELEASE' | 'CATALOG_QUOTE' | 'SETTINGS_SECURITY' | 'EXPORT'
export type AuditSpecificCategory = Exclude<AuditActionCategory, 'ALL'>
export type AuditViewPhase = 'loading' | 'ready' | 'forbidden' | 'backend_pending' | 'error'

export interface AuditFilterState {
  readonly actor: string
  readonly category: AuditActionCategory
  readonly dateFrom: string
  readonly dateTo: string
}

export interface AuditEventRecord {
  readonly code: string
  readonly actorName: string
  readonly actorRole: string
  readonly actionKey: string
  readonly actionSummary: string
  readonly category: AuditSpecificCategory
  readonly targetCode: string
  readonly targetType: string
  readonly targetLabel: string
  readonly occurredAt: string
  readonly ipDisplay: string
}

export interface AuditExportReceipt {
  readonly exportCode: string
  readonly status: 'READY' | 'QUEUED'
  readonly actorFilter: string
  readonly categoryFilter: AuditActionCategory
  readonly dateFrom: string
  readonly dateTo: string
  readonly requestedAt: string
  readonly recordCount: number | null
}

export const AUDIT_ACTION_CATEGORIES: readonly AuditActionCategory[] = [
  'ALL',
  'AUTH',
  'MEMBER',
  'SITE_RELEASE',
  'CATALOG_QUOTE',
  'SETTINGS_SECURITY',
  'EXPORT',
] as const

export const DEFAULT_AUDIT_FILTERS: AuditFilterState = {
  actor: '',
  category: 'ALL',
  dateFrom: '',
  dateTo: '',
}

const UUID_SINGLE_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const ISO_DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/
const SAFE_SHORT_OBJ_CODE_RE = /^OBJ-[A-Z0-9]{6}$/
const SAFE_SHORT_EXP_CODE_RE = /^EXP-[A-Z0-9]{6}$/

const SPECIFIC_CATEGORY_SET = new Set<AuditSpecificCategory>(['AUTH', 'MEMBER', 'SITE_RELEASE', 'CATALOG_QUOTE', 'SETTINGS_SECURITY', 'EXPORT'])

function shortDeterministicHash(seed: string): string {
  let hash = 2166136261
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619) >>> 0
  }
  return hash.toString(36).toUpperCase().padStart(6, '0').slice(0, 6)
}

function makeShortCode(seed: string, prefix: string): string {
  const safePrefix = prefix.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'REF'
  return `${safePrefix}-${shortDeterministicHash(seed || safePrefix)}`
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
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
  return value.replace(UUID_GLOBAL_RE, (matched) => makeShortCode(matched.toLowerCase(), safePrefix))
}

export function buildWorkspaceRef(rawTenantId?: string): string {
  const seed = typeof rawTenantId === 'string' && rawTenantId.trim() ? rawTenantId.trim().toLowerCase() : 'workspace-default'
  return makeShortCode(seed, 'WSP')
}

export function formatAuditIpDisplay(rawIp: string | null | undefined, fallback: string): string {
  const safeFallback = redactRawUuid(fallback || 'IP unavailable', 'IP')
  if (typeof rawIp !== 'string') return safeFallback
  const cleaned = Array.from(rawIp)
    .filter((ch) => {
      const code = ch.charCodeAt(0)
      return code > 31 && code !== 127
    })
    .join('')
    .trim()
  if (!cleaned) return safeFallback
  return redactRawUuid(cleaned, 'IP')
}

export function classifyAuditActionCategory(rawAction: string, rawCategory?: unknown): AuditSpecificCategory {
  if (typeof rawCategory === 'string') {
    const upper = rawCategory.trim().toUpperCase() as AuditSpecificCategory
    if (SPECIFIC_CATEGORY_SET.has(upper)) {
      return upper
    }
  }

  const normalized = (typeof rawAction === 'string' ? rawAction : '').trim().toLowerCase()
  if (!normalized) return 'SETTINGS_SECURITY'

  if (normalized.includes('export') || normalized.startsWith('recon.export')) {
    return 'EXPORT'
  }
  if (
    normalized.startsWith('auth.') ||
    normalized.startsWith('login.') ||
    normalized.startsWith('session.') ||
    normalized.startsWith('passkey.') ||
    normalized.includes('2fa') ||
    normalized.includes('totp')
  ) {
    return 'AUTH'
  }
  if (
    normalized.startsWith('member.') ||
    normalized.startsWith('invite.') ||
    normalized.startsWith('role.') ||
    normalized.startsWith('ownership.') ||
    normalized.startsWith('support_grant.')
  ) {
    return 'MEMBER'
  }
  if (
    normalized.startsWith('site.') ||
    normalized.startsWith('release.') ||
    normalized.startsWith('domain.') ||
    normalized.startsWith('theme.') ||
    normalized.startsWith('editor.')
  ) {
    return 'SITE_RELEASE'
  }
  if (
    normalized.startsWith('quote.') ||
    normalized.startsWith('product.') ||
    normalized.startsWith('catalog.') ||
    normalized.startsWith('fact.') ||
    normalized.startsWith('inquiry.')
  ) {
    return 'CATALOG_QUOTE'
  }

  return 'SETTINGS_SECURITY'
}

export function hasActiveAuditFilters(filters: AuditFilterState): boolean {
  return filters.actor.trim().length > 0 || filters.category !== 'ALL' || filters.dateFrom.trim().length > 0 || filters.dateTo.trim().length > 0
}

export function isAuditDateRangeValid(filters: Pick<AuditFilterState, 'dateFrom' | 'dateTo'>): boolean {
  const from = filters.dateFrom.trim()
  const to = filters.dateTo.trim()
  if (from && !ISO_DATE_ONLY_RE.test(from)) return false
  if (to && !ISO_DATE_ONLY_RE.test(to)) return false
  if (from && to && from > to) return false
  return true
}

export function buildAuditEventsUrl(filters: AuditFilterState): string {
  const params = new URLSearchParams()
  const actor = filters.actor.trim()
  const from = filters.dateFrom.trim()
  const to = filters.dateTo.trim()

  if (actor) params.set('actor', actor)
  if (filters.category !== 'ALL') params.set('category', filters.category)
  if (from && ISO_DATE_ONLY_RE.test(from)) params.set('from', from)
  if (to && ISO_DATE_ONLY_RE.test(to)) params.set('to', to)

  const qs = params.toString()
  return qs ? `/api/audit/events?${qs}` : '/api/audit/events'
}

function extractUtcDateSlice(iso: string): string | null {
  if (!iso || typeof iso !== 'string') return null
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return null
  return parsed.toISOString().slice(0, 10)
}

export function filterAuditEvents(events: readonly AuditEventRecord[], filters: AuditFilterState): readonly AuditEventRecord[] {
  const actorNeedle = filters.actor.trim().toLowerCase()
  const from = filters.dateFrom.trim()
  const to = filters.dateTo.trim()

  return events.filter((event) => {
    if (filters.category !== 'ALL' && event.category !== filters.category) {
      return false
    }
    if (actorNeedle) {
      const hay = `${event.actorName} ${event.actorRole}`.toLowerCase()
      if (!hay.includes(actorNeedle)) {
        return false
      }
    }
    if (from || to) {
      const day = extractUtcDateSlice(event.occurredAt)
      if (!day) return false
      if (from && day < from) return false
      if (to && day > to) return false
    }
    return true
  })
}

export function normalizeAuditEventsPayload(raw: unknown, fallbackIpLabel: string): { ok: true; events: readonly AuditEventRecord[] } | { ok: false } {
  if (!isPlainObject(raw)) return { ok: false }
  const listCandidate = Array.isArray(raw.events) ? raw.events : Array.isArray(raw.items) ? raw.items : null
  if (!listCandidate) return { ok: false }

  const normalized: AuditEventRecord[] = []
  const usedCodes = new Set<string>()

  for (let idx = 0; idx < listCandidate.length; idx++) {
    const item = listCandidate[idx]
    if (!isPlainObject(item)) return { ok: false }

    const rawId =
      typeof item.id === 'string' && item.id.trim() ? item.id.trim() : typeof item.eventId === 'string' && item.eventId.trim() ? item.eventId.trim() : ''
    if (!rawId) return { ok: false }

    let code = makeShortCode(rawId.toLowerCase(), 'EVT')
    if (usedCodes.has(code)) {
      code = makeShortCode(`${rawId.toLowerCase()}:${idx}`, 'EVT')
    }
    usedCodes.add(code)

    const rawActorName =
      typeof item.actorName === 'string' && item.actorName.trim()
        ? item.actorName.trim()
        : typeof item.actorEmail === 'string' && item.actorEmail.trim()
          ? item.actorEmail.trim()
          : typeof item.actorId === 'string' && item.actorId.trim()
            ? makeShortCode(item.actorId.trim().toLowerCase(), 'MBR')
            : ''
    const rawActorRole = typeof item.actorRole === 'string' ? item.actorRole.trim().toLowerCase() : ''

    const rawAction =
      typeof item.action === 'string' && item.action.trim()
        ? item.action.trim()
        : typeof item.actionKey === 'string' && item.actionKey.trim()
          ? item.actionKey.trim()
          : ''
    if (!rawAction) return { ok: false }

    const rawSummary =
      typeof item.actionSummary === 'string' && item.actionSummary.trim()
        ? item.actionSummary.trim()
        : typeof item.summary === 'string' && item.summary.trim()
          ? item.summary.trim()
          : ''

    const rawTargetId =
      typeof item.targetId === 'string' && item.targetId.trim()
        ? item.targetId.trim()
        : typeof item.resourceId === 'string' && item.resourceId.trim()
          ? item.resourceId.trim()
          : ''
    const targetCode = SAFE_SHORT_OBJ_CODE_RE.test(rawTargetId) ? rawTargetId : makeShortCode((rawTargetId || `${rawAction}:${rawId}`).toLowerCase(), 'OBJ')

    const rawTargetType =
      typeof item.targetType === 'string' && item.targetType.trim()
        ? item.targetType.trim()
        : typeof item.resourceType === 'string' && item.resourceType.trim()
          ? item.resourceType.trim()
          : ''
    const rawTargetLabel = typeof item.targetLabel === 'string' && item.targetLabel.trim() ? item.targetLabel.trim() : ''

    const rawOccurredAt =
      typeof item.occurredAt === 'string' && item.occurredAt.trim()
        ? item.occurredAt.trim()
        : typeof item.createdAt === 'string' && item.createdAt.trim()
          ? item.createdAt.trim()
          : ''

    const rawIp =
      typeof item.ipAddress === 'string' ? item.ipAddress : typeof item.ip === 'string' ? item.ip : typeof item.sourceIp === 'string' ? item.sourceIp : null

    normalized.push({
      code,
      actorName: rawActorName ? redactRawUuid(rawActorName, 'MBR') : '',
      actorRole: rawActorRole && !containsRawUuid(rawActorRole) ? rawActorRole : '',
      actionKey: redactRawUuid(rawAction, 'ACT'),
      actionSummary: rawSummary ? redactRawUuid(rawSummary, 'OBJ') : '',
      category: classifyAuditActionCategory(rawAction, item.category),
      targetCode,
      targetType: rawTargetType ? redactRawUuid(rawTargetType, 'RES') : '',
      targetLabel: rawTargetLabel ? redactRawUuid(rawTargetLabel, 'OBJ') : '',
      occurredAt: containsRawUuid(rawOccurredAt) ? '' : rawOccurredAt,
      ipDisplay: formatAuditIpDisplay(rawIp, fallbackIpLabel),
    })
  }

  return { ok: true, events: normalized }
}

export function normalizeAuditExportReceipt(raw: unknown, filters: AuditFilterState, fallbackNowIso?: string): AuditExportReceipt {
  const safeNow =
    typeof fallbackNowIso === 'string' && fallbackNowIso.trim() && !containsRawUuid(fallbackNowIso) ? fallbackNowIso.trim() : new Date().toISOString()

  const obj = isPlainObject(raw) ? raw : {}
  const rawExportId =
    typeof obj.exportId === 'string' && obj.exportId.trim()
      ? obj.exportId.trim()
      : typeof obj.id === 'string' && obj.id.trim()
        ? obj.id.trim()
        : typeof obj.code === 'string' && obj.code.trim()
          ? obj.code.trim()
          : ''

  const exportCode = SAFE_SHORT_EXP_CODE_RE.test(rawExportId) ? rawExportId : makeShortCode((rawExportId || `export:${safeNow}`).toLowerCase(), 'EXP')

  const rawStatus = typeof obj.status === 'string' ? obj.status.trim().toUpperCase() : ''
  const status: 'READY' | 'QUEUED' = rawStatus === 'QUEUED' || rawStatus === 'PENDING' ? 'QUEUED' : 'READY'

  const rawRequestedAt =
    typeof obj.createdAt === 'string' && obj.createdAt.trim() && !containsRawUuid(obj.createdAt)
      ? obj.createdAt.trim()
      : typeof obj.requestedAt === 'string' && obj.requestedAt.trim() && !containsRawUuid(obj.requestedAt)
        ? obj.requestedAt.trim()
        : safeNow

  const rawCount = typeof obj.recordCount === 'number' ? obj.recordCount : typeof obj.count === 'number' ? obj.count : null
  const recordCount = rawCount !== null && Number.isFinite(rawCount) && rawCount >= 0 ? Math.trunc(rawCount) : null

  return {
    exportCode,
    status,
    actorFilter: filters.actor.trim() ? redactRawUuid(filters.actor.trim(), 'MBR') : '',
    categoryFilter: filters.category,
    dateFrom: filters.dateFrom.trim() && !containsRawUuid(filters.dateFrom) ? filters.dateFrom.trim() : '',
    dateTo: filters.dateTo.trim() && !containsRawUuid(filters.dateTo) ? filters.dateTo.trim() : '',
    requestedAt: rawRequestedAt,
    recordCount,
  }
}

export function formatAuditUtcTimestamp(iso: string | null | undefined, locale: EnabledAdminLocale, fallback: string): string {
  if (!iso || typeof iso !== 'string') return fallback
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return fallback
  const fmtLocale = locale === 'en' ? 'en-US' : 'zh-CN'
  const formatted = new Intl.DateTimeFormat(fmtLocale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZone: 'UTC',
  }).format(parsed)
  return `${formatted} UTC`
}
