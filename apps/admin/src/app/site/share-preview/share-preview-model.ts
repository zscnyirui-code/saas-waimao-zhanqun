import type { EnabledAdminLocale } from '@platform/i18n'

export const PREVIEW_EXPIRY_PRESETS = ['24h', '7d', '14d'] as const
export type PreviewExpiryPreset = (typeof PREVIEW_EXPIRY_PRESETS)[number]

export const PREVIEW_TARGET_SCOPES = ['draft', 'published'] as const
export type PreviewTargetScope = (typeof PREVIEW_TARGET_SCOPES)[number]

export const WEEKLY_REPORT_LOCALES = ['zh-CN', 'en'] as const
export type WeeklyReportLocale = (typeof WEEKLY_REPORT_LOCALES)[number]

export const MAX_WEEKLY_RECIPIENTS = 10

export type SharePreviewActorRole = 'owner' | 'admin' | 'editor' | 'viewer'
export type ShortRefPrefix = 'ORG' | 'USR' | 'SIT' | 'LNK' | 'REF'

const RAW_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const LOCAL_PART_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/
const DOMAIN_LABEL_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/
const TLD_RE = /^[A-Za-z]{2,24}$/

export const SHARE_PREVIEW_API_ENDPOINTS = {
  previewLinks: (siteId: string): string => `/api/merchant/sites/${encodeURIComponent(siteId.trim() || 'current')}/preview-links`,
  revokePreviewLink: (siteId: string, linkId: string): string =>
    `/api/merchant/sites/${encodeURIComponent(siteId.trim() || 'current')}/preview-links/${encodeURIComponent(linkId.trim())}`,
  weeklyReportConfig: '/api/merchant/analytics/weekly-report',
  weeklyReportSendTest: '/api/merchant/analytics/weekly-report/send-test',
} as const

export interface SharePreviewWorkspaceSummary {
  readonly workspaceShortRef: string
  readonly operatorShortRef: string
  readonly defaultSiteKey: string
  readonly siteDisplayRef: string
  readonly actorRole: SharePreviewActorRole
  readonly readOnly: boolean
  readonly scopeKey: string
}

export interface PreviewLinkRecord {
  readonly linkId: string
  readonly displayRef: string
  readonly rawShareUrl: string
  readonly displayUrl: string
  readonly targetScope: PreviewTargetScope
  readonly expiryPreset: PreviewExpiryPreset
  readonly createdAtIso: string | null
  readonly expiresAtIso: string | null
  readonly expired: boolean
  readonly remainingHours: number
  readonly note: string | null
  readonly noindex: true
  readonly watermarked: true
  readonly adminAccess: false
}

export interface WeeklyReportConfigState {
  readonly enabled: boolean
  readonly reportLocale: WeeklyReportLocale
  readonly recipients: readonly string[]
}

export interface WeeklyReportPreviewMetrics {
  readonly periodLabel: string | null
  readonly inquiriesCount: number | null
  readonly visitorsCount: number | null
  readonly quoteConversionsCount: number | null
}

export type RecipientAdditionResult =
  | {
      readonly ok: true
      readonly recipients: readonly string[]
      readonly added: readonly string[]
    }
  | {
      readonly ok: false
      readonly reason: 'EMPTY' | 'INVALID_FORMAT' | 'DUPLICATE' | 'LIMIT_EXCEEDED'
      readonly detail?: string
    }

export type WeeklyTestSendOutcome =
  | {
      readonly kind: 'sent'
      readonly recipientCount: number
      readonly sentAtIso: string | null
      readonly summary: WeeklyReportPreviewMetrics | null
    }
  | {
      readonly kind: 'unconnected_preview'
      readonly summary: WeeklyReportPreviewMetrics | null
    }
  | {
      readonly kind: 'forbidden'
    }
  | {
      readonly kind: 'retryable_error'
    }

function isRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

export function containsRawUuid(value: string): boolean {
  return RAW_UUID_TEST_RE.test(value)
}

export function toShortRef(rawId: string, prefix: ShortRefPrefix = 'REF'): string {
  const cleaned = rawId
    .trim()
    .replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase()
  if (!cleaned) return `${prefix}-UNSET`
  if (cleaned.length <= 8) return `${prefix}-${cleaned}`
  return `${prefix}-${cleaned.slice(0, 4)}${cleaned.slice(-4)}`
}

export function redactRawUuids(value: string, prefix: ShortRefPrefix = 'REF'): string {
  return value.replace(RAW_UUID_GLOBAL_RE, (matched) => toShortRef(matched, prefix))
}

export function isReadOnlyRole(role: unknown): boolean {
  if (typeof role !== 'string') return false
  const normalized = role.trim().toLowerCase()
  return normalized === 'viewer' || normalized === 'readonly' || normalized === 'read_only' || normalized === 'billing' || normalized === 'finance'
}

export function parseActorRole(role: unknown): SharePreviewActorRole {
  if (typeof role !== 'string') return 'owner'
  const normalized = role.trim().toLowerCase()
  if (normalized === 'admin') return 'admin'
  if (normalized === 'editor') return 'editor'
  if (isReadOnlyRole(normalized)) return 'viewer'
  return 'owner'
}

export function buildSharePreviewWorkspaceSummary(input: {
  readonly rawTenantId: string
  readonly rawUserId: string
  readonly rawSiteId?: string
  readonly actorRole?: string
  readonly locale?: EnabledAdminLocale
}): SharePreviewWorkspaceSummary {
  const workspaceShortRef = toShortRef(input.rawTenantId, 'ORG')
  const operatorShortRef = toShortRef(input.rawUserId, 'USR')
  const siteDisplayRef = input.rawSiteId ? toShortRef(input.rawSiteId, 'SIT') : toShortRef(input.rawTenantId, 'SIT')
  const actorRole = parseActorRole(input.actorRole)
  const readOnly = isReadOnlyRole(input.actorRole)
  const locale = input.locale ?? 'zh-CN'
  return {
    workspaceShortRef,
    operatorShortRef,
    defaultSiteKey: 'current',
    siteDisplayRef,
    actorRole,
    readOnly,
    scopeKey: `${workspaceShortRef}:${operatorShortRef}:${actorRole}:${locale}`,
  }
}

export function presetToDurationHours(preset: PreviewExpiryPreset): 24 | 168 | 336 {
  if (preset === '7d') return 168
  if (preset === '14d') return 336
  return 24
}

export function computePreviewExpiryState(
  expiresAtIso: string | null,
  nowMs: number = Date.now(),
): { readonly expired: boolean; readonly remainingHours: number } {
  if (!expiresAtIso || typeof expiresAtIso !== 'string') {
    return { expired: true, remainingHours: 0 }
  }
  const expMs = Date.parse(expiresAtIso)
  if (Number.isNaN(expMs) || expMs <= nowMs) {
    return { expired: true, remainingHours: 0 }
  }
  const remainingHours = Math.max(1, Math.ceil((expMs - nowMs) / 3_600_000))
  return { expired: false, remainingHours }
}

export function formatUtcTimestamp(iso: string | null | undefined): string | null {
  if (!iso || typeof iso !== 'string') return null
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return null
  const yyyy = String(parsed.getUTCFullYear()).padStart(4, '0')
  const mm = String(parsed.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(parsed.getUTCDate()).padStart(2, '0')
  const hh = String(parsed.getUTCHours()).padStart(2, '0')
  const min = String(parsed.getUTCMinutes()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd} ${hh}:${min} UTC`
}

function normalizePreset(raw: unknown): PreviewExpiryPreset {
  if (raw === '7d' || raw === 168) return '7d'
  if (raw === '14d' || raw === 336) return '14d'
  return '24h'
}

function normalizeScope(raw: unknown): PreviewTargetScope {
  if (raw === 'published' || raw === 'live') return 'published'
  return 'draft'
}

export function normalizePreviewLinkRecord(raw: unknown, nowMs: number = Date.now(), indexHint = 0): PreviewLinkRecord | null {
  if (!isRecord(raw)) return null
  if (raw.revoked === true || raw.status === 'revoked') return null

  const rawIdCandidate = typeof raw.id === 'string' ? raw.id : typeof raw.linkId === 'string' ? raw.linkId : ''
  const linkId = rawIdCandidate.trim() || `lnk_${indexHint + 1}`

  const urlCandidate =
    typeof raw.url === 'string' ? raw.url : typeof raw.shareUrl === 'string' ? raw.shareUrl : typeof raw.previewUrl === 'string' ? raw.previewUrl : ''
  const rawShareUrl = urlCandidate.trim()
  if (!rawShareUrl) return null

  const targetScope = normalizeScope(raw.targetScope ?? raw.scope)
  const expiryPreset = normalizePreset(raw.expiresIn ?? raw.expiryPreset ?? raw.durationHours)
  const createdAtIso = typeof raw.createdAt === 'string' ? raw.createdAt : typeof raw.createdAtIso === 'string' ? raw.createdAtIso : null
  const expiresAtIso = typeof raw.expiresAt === 'string' ? raw.expiresAt : typeof raw.expiresAtIso === 'string' ? raw.expiresAtIso : null
  const expiryState = computePreviewExpiryState(expiresAtIso, nowMs)

  const rawNote = typeof raw.note === 'string' ? raw.note.trim() : typeof raw.label === 'string' ? raw.label.trim() : ''
  const note = rawNote ? redactRawUuids(rawNote, 'REF') : null

  return {
    linkId,
    displayRef: toShortRef(linkId, 'LNK'),
    rawShareUrl,
    displayUrl: redactRawUuids(rawShareUrl, 'LNK'),
    targetScope,
    expiryPreset,
    createdAtIso,
    expiresAtIso,
    expired: expiryState.expired,
    remainingHours: expiryState.remainingHours,
    note,
    noindex: true,
    watermarked: true,
    adminAccess: false,
  }
}

export function extractPreviewLinksFromPayload(
  payload: unknown,
  nowMs: number = Date.now(),
): { readonly siteId: string | null; readonly items: readonly PreviewLinkRecord[] } {
  if (Array.isArray(payload)) {
    const items = payload.map((item, idx) => normalizePreviewLinkRecord(item, nowMs, idx)).filter((item): item is PreviewLinkRecord => item !== null)
    return { siteId: null, items }
  }
  if (!isRecord(payload)) return { siteId: null, items: [] }

  const siteId = typeof payload.siteId === 'string' && payload.siteId.trim() ? payload.siteId.trim() : null
  const rawList = Array.isArray(payload.links) ? payload.links : Array.isArray(payload.items) ? payload.items : []
  const items = rawList.map((item, idx) => normalizePreviewLinkRecord(item, nowMs, idx)).filter((item): item is PreviewLinkRecord => item !== null)
  return { siteId, items }
}

export function isValidEmailAddress(email: string): boolean {
  const trimmed = email.trim()
  if (!trimmed || trimmed.length > 254) return false
  const atIndex = trimmed.indexOf('@')
  if (atIndex <= 0 || atIndex !== trimmed.lastIndexOf('@')) return false

  const local = trimmed.slice(0, atIndex)
  const domain = trimmed.slice(atIndex + 1)
  if (local.length === 0 || local.length > 64 || domain.length === 0 || domain.length > 253) return false
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false
  if (!LOCAL_PART_RE.test(local)) return false

  const labels = domain.split('.')
  if (labels.length < 2) return false
  for (const label of labels) {
    if (!label || label.length > 63 || !DOMAIN_LABEL_RE.test(label)) return false
  }
  const tld = labels[labels.length - 1] ?? ''
  return TLD_RE.test(tld)
}

export function validateAndAddRecipients(
  existing: readonly string[],
  rawCandidateInput: string,
  maxRecipients: number = MAX_WEEKLY_RECIPIENTS,
): RecipientAdditionResult {
  const tokens = rawCandidateInput
    .split(/[,;\s]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)

  if (tokens.length === 0) {
    return { ok: false, reason: 'EMPTY' }
  }

  for (const token of tokens) {
    if (!isValidEmailAddress(token)) {
      return { ok: false, reason: 'INVALID_FORMAT', detail: redactRawUuids(token, 'REF') }
    }
  }

  const batchUnique: string[] = []
  const batchSeen = new Set<string>()
  for (const token of tokens) {
    const lower = token.toLowerCase()
    if (!batchSeen.has(lower)) {
      batchSeen.add(lower)
      batchUnique.push(lower)
    }
  }

  const normalizedExisting = existing.map((item) => item.trim().toLowerCase()).filter((item) => item.length > 0)
  const existingSet = new Set<string>(normalizedExisting)
  const added = batchUnique.filter((email) => !existingSet.has(email))

  if (added.length === 0) {
    return { ok: false, reason: 'DUPLICATE', detail: batchUnique[0] }
  }

  if (normalizedExisting.length + added.length > maxRecipients) {
    return { ok: false, reason: 'LIMIT_EXCEEDED' }
  }

  return {
    ok: true,
    recipients: [...normalizedExisting, ...added],
    added,
  }
}

export function normalizeWeeklyConfigFromPayload(payload: unknown, fallbackLocale: WeeklyReportLocale = 'zh-CN'): WeeklyReportConfigState {
  const source = isRecord(payload) && isRecord(payload.config) ? payload.config : isRecord(payload) ? payload : {}
  const enabled = typeof source.enabled === 'boolean' ? source.enabled : true
  const reportLocale: WeeklyReportLocale =
    source.locale === 'en' || source.reportLocale === 'en' ? 'en' : source.locale === 'zh-CN' || source.reportLocale === 'zh-CN' ? 'zh-CN' : fallbackLocale

  const rawRecipients = Array.isArray(source.recipients) ? source.recipients : []
  const deduped: string[] = []
  const seen = new Set<string>()
  for (const entry of rawRecipients) {
    const emailStr =
      typeof entry === 'string' ? entry.trim().toLowerCase() : isRecord(entry) && typeof entry.email === 'string' ? entry.email.trim().toLowerCase() : ''
    if (emailStr && isValidEmailAddress(emailStr) && !seen.has(emailStr) && deduped.length < MAX_WEEKLY_RECIPIENTS) {
      seen.add(emailStr)
      deduped.push(emailStr)
    }
  }

  return {
    enabled,
    reportLocale,
    recipients: deduped,
  }
}

function parseNonNegativeInt(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val) && val >= 0) return Math.trunc(val)
  return null
}

function extractWeeklyPreviewMetrics(payload: unknown): WeeklyReportPreviewMetrics | null {
  if (!isRecord(payload)) return null
  const node = isRecord(payload.summary) ? payload.summary : payload
  const periodLabel = typeof node.periodLabel === 'string' && node.periodLabel.trim() ? redactRawUuids(node.periodLabel.trim(), 'REF') : null
  const inquiriesCount = parseNonNegativeInt(node.inquiriesCount ?? node.inquiries)
  const visitorsCount = parseNonNegativeInt(node.visitorsCount ?? node.visitors)
  const quoteConversionsCount = parseNonNegativeInt(node.quoteConversionsCount ?? node.quotes)

  if (periodLabel === null && inquiriesCount === null && visitorsCount === null && quoteConversionsCount === null) {
    return null
  }
  return {
    periodLabel,
    inquiriesCount,
    visitorsCount,
    quoteConversionsCount,
  }
}

export function resolveWeeklyTestSendOutcome(httpStatus: number, payload: unknown): WeeklyTestSendOutcome {
  if (httpStatus === 403) {
    return { kind: 'forbidden' }
  }

  const summary = extractWeeklyPreviewMetrics(payload)

  if (httpStatus === 404 || httpStatus === 501 || httpStatus === 503) {
    return { kind: 'unconnected_preview', summary }
  }

  if (httpStatus >= 200 && httpStatus < 300) {
    const obj = isRecord(payload) ? payload : {}
    if (
      obj.mailChannelConnected === false ||
      obj.delivered === false ||
      obj.deliveryStatus === 'unconnected' ||
      obj.deliveryStatus === 'preview_only' ||
      obj.channelStatus === 'unconnected'
    ) {
      return { kind: 'unconnected_preview', summary }
    }

    if (obj.delivered === true || obj.mailChannelConnected === true || obj.deliveryStatus === 'sent' || obj.deliveryStatus === 'queued') {
      const count = parseNonNegativeInt(obj.deliveredCount ?? obj.recipientCount) ?? 0
      const sentAtIso = typeof obj.sentAt === 'string' ? obj.sentAt : typeof obj.sentAtIso === 'string' ? obj.sentAtIso : null
      return {
        kind: 'sent',
        recipientCount: count,
        sentAtIso,
        summary,
      }
    }

    return { kind: 'unconnected_preview', summary }
  }

  return { kind: 'retryable_error' }
}
