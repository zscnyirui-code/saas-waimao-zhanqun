// RSC-safe pure domain model for /mobile/lists (ADM-MOBILE-LISTS-WIRE / UI-MB-03).
// Enforces:
// 1) Strict 4-state distinction: loading / empty (HTTP 200 & []) / error (500/401/403/malformed) / unconnected (404/501);
// 2) Full 36-char UUID scrubbing across IDs, names, storage keys, and option values so zero raw UUIDs leak into DOM;
// 3) Calendar date validation (non-0000 YYYY-MM-DD) for RM09 /api/crm/deals/due-followups?throughOn=YYYY-MM-DD.

export const MOBILE_LIST_TABS = ['contacts', 'products', 'assets'] as const
export type MobileListTab = (typeof MOBILE_LIST_TABS)[number]

export const MOBILE_LIST_PAGE_SIZE = 12

export type ContactStageKey = 'NEW_LEAD' | 'ACTIVE' | 'WON' | 'DORMANT' | 'BLOCKED'
export type ProductStatusKey = 'ACTIVE' | 'DRAFT' | 'DISCONTINUED'
export type ProductPriceModeKey = 'AUTO' | 'INQUIRY'
export type AssetMediaKindKey = 'IMAGE' | 'VIDEO' | 'PDF' | 'CAD' | 'OTHER'
export type AssetSourceKindKey = 'REAL_SHOOT' | 'RENDER_3D' | 'CATALOG' | 'OTHER'

export type EndpointErrorReason = 'unauthenticated' | 'forbidden' | 'server_error'

export type EndpointResourceState<T> =
  | { readonly kind: 'loading' }
  | { readonly kind: 'empty' }
  | { readonly kind: 'ready'; readonly items: readonly T[] }
  | { readonly kind: 'unconnected'; readonly httpStatus: 404 | 501 }
  | { readonly kind: 'error'; readonly reason: EndpointErrorReason; readonly httpStatus: number | null }

export interface HandoverMemberOption {
  readonly optionKey: string
  readonly rawId: string
  readonly displayName: string
  readonly roleLabel: string | null
}

export interface MobileContactItem {
  readonly rawId: string
  readonly refCode: string
  readonly displayName: string
  readonly companyName: string | null
  readonly email: string | null
  readonly phone: string | null
  readonly country: string | null
  readonly stage: ContactStageKey
  readonly ownerDisplay: string | null
  readonly updatedDay: string | null
}

export interface MobileContactsParsed {
  readonly items: readonly MobileContactItem[]
  readonly members: readonly HandoverMemberOption[]
}

export interface MobileProductItem {
  readonly refCode: string
  readonly nameDisplay: string
  readonly slug: string
  readonly skuDisplay: string | null
  readonly modelDisplay: string | null
  readonly categoryDisplay: string | null
  readonly status: ProductStatusKey
  readonly priceDisplay: ProductPriceModeKey
  readonly confirmedFactCount: number
  readonly expiredFactCount: number
  readonly localesCount: number
  readonly updatedDay: string | null
}

export interface MobileAssetItem {
  readonly refCode: string
  readonly titleDisplay: string
  readonly mediaKind: AssetMediaKindKey
  readonly sourceKind: AssetSourceKindKey
  readonly sizeLabel: string | null
  readonly updatedDay: string | null
}

export interface MobileDueFollowUpItem {
  readonly refCode: string
  readonly expectedNextFollowUpOn: string
  readonly summaryDisplay: string | null
}

const ISO_CALENDAR_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const FULL_UUID_EXACT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const HASH_PREFIX = String.fromCharCode(35)

function firstSearchParam(raw?: string | string[] | null): string | null {
  if (Array.isArray(raw)) return typeof raw[0] === 'string' ? raw[0] : null
  return typeof raw === 'string' ? raw : null
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function normalizeMobileListTab(raw?: string | string[] | null): MobileListTab {
  const val = firstSearchParam(raw)?.trim()
  if (val === 'contacts' || val === 'products' || val === 'assets') return val
  return 'contacts'
}

export function isValidThroughOnDate(value: string): boolean {
  const match = ISO_CALENDAR_DAY_RE.exec(value.trim())
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year <= 0 || month < 1 || month > 12 || day < 1 || day > 31) return false
  const probe = new Date(Date.UTC(year, month - 1, day))
  return probe.getUTCFullYear() === year && probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day
}

export function normalizeThroughOnDate(raw?: string | string[] | null, fallbackIsoDay?: string): string {
  const candidate = firstSearchParam(raw)?.trim() ?? ''
  if (isValidThroughOnDate(candidate)) return candidate
  if (fallbackIsoDay && isValidThroughOnDate(fallbackIsoDay)) return fallbackIsoDay
  return new Date().toISOString().slice(0, 10)
}

export function formatShortRefCode(rawId: string): string {
  const trimmed = rawId.trim()
  if (FULL_UUID_EXACT_RE.test(trimmed)) {
    const compact = trimmed.replace(/-/g, '').slice(0, 6).toUpperCase()
    return `${HASH_PREFIX}${compact}`
  }
  const scrubbed = trimmed.replace(RAW_UUID_GLOBAL_RE, (uuid) => `${HASH_PREFIX}${uuid.replace(/-/g, '').slice(0, 6).toUpperCase()}`)
  if (!scrubbed) return `${HASH_PREFIX}000000`
  return scrubbed.length > 16 ? `${HASH_PREFIX}${scrubbed.slice(0, 8).toUpperCase()}` : scrubbed
}

export function scrubUuidText(input: string, fallbackPrefix = 'Ref'): string {
  const trimmed = input.trim()
  if (!trimmed) return fallbackPrefix
  if (FULL_UUID_EXACT_RE.test(trimmed)) {
    return `${fallbackPrefix} ${formatShortRefCode(trimmed)}`
  }
  return trimmed.replace(RAW_UUID_GLOBAL_RE, (uuid) => formatShortRefCode(uuid))
}

const PLACEHOLDER_COMPANY_SET = new Set(['—', '–', '--', '-', 'n/a'])

function cleanOptionalText(raw: unknown, fallbackPrefix?: string): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  return scrubUuidText(trimmed, fallbackPrefix)
}

function cleanCompanyText(raw: unknown): string | null {
  if (isPlainRecord(raw)) {
    return cleanCompanyText(raw.name)
  }
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || PLACEHOLDER_COMPANY_SET.has(trimmed.toLowerCase())) return null
  return scrubUuidText(trimmed)
}

function extractIsoDay(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (trimmed.length < 10) return null
  const day = trimmed.slice(0, 10)
  return isValidThroughOnDate(day) ? day : null
}

export function classifyNon200Status<T>(
  status: number,
): Exclude<EndpointResourceState<T>, { readonly kind: 'loading' } | { readonly kind: 'ready' } | { readonly kind: 'empty' }> {
  if (status === 404 || status === 501) {
    return { kind: 'unconnected', httpStatus: status }
  }
  if (status === 401) {
    return { kind: 'error', reason: 'unauthenticated', httpStatus: 401 }
  }
  if (status === 403) {
    return { kind: 'error', reason: 'forbidden', httpStatus: 403 }
  }
  return { kind: 'error', reason: 'server_error', httpStatus: status }
}

function normalizeContactStage(raw: unknown): ContactStageKey {
  const upper = typeof raw === 'string' ? raw.trim().toUpperCase() : ''
  if (upper === 'NEW_LEAD' || upper === 'NEWLEAD') return 'NEW_LEAD'
  if (upper === 'WON') return 'WON'
  if (upper === 'DORMANT' || upper === 'ARCHIVED') return 'DORMANT'
  if (upper === 'BLOCKED') return 'BLOCKED'
  return 'ACTIVE'
}

function normalizeProductStatus(raw: unknown): ProductStatusKey {
  const upper = typeof raw === 'string' ? raw.trim().toUpperCase() : ''
  if (upper === 'ACTIVE') return 'ACTIVE'
  if (upper === 'DISCONTINUED') return 'DISCONTINUED'
  return 'DRAFT'
}

function normalizePriceMode(raw: unknown): ProductPriceModeKey {
  const upper = typeof raw === 'string' ? raw.trim().toUpperCase() : ''
  return upper === 'AUTO' ? 'AUTO' : 'INQUIRY'
}

function normalizeAssetMediaKind(raw: unknown, fileHint: string): AssetMediaKindKey {
  const upper = typeof raw === 'string' ? raw.trim().toUpperCase() : ''
  if (upper.includes('IMAGE') || upper.startsWith('IMAGE/')) return 'IMAGE'
  if (upper.includes('VIDEO') || upper.startsWith('VIDEO/')) return 'VIDEO'
  if (upper.includes('PDF')) return 'PDF'
  if (upper.includes('CAD') || upper.includes('DWG') || upper.includes('STEP')) return 'CAD'
  const lowerFile = fileHint.toLowerCase()
  if (/\.(png|jpe?g|webp|avif|svg)$/.test(lowerFile)) return 'IMAGE'
  if (/\.(mp4|webm|mov)$/.test(lowerFile)) return 'VIDEO'
  if (/\.pdf$/.test(lowerFile)) return 'PDF'
  if (/\.(dwg|dxf|step|stp|iges)$/.test(lowerFile)) return 'CAD'
  return 'OTHER'
}

function normalizeAssetSourceKind(raw: unknown): AssetSourceKindKey {
  const upper = typeof raw === 'string' ? raw.trim().toUpperCase() : ''
  if (upper === 'REAL_SHOOT' || upper === 'PHOTO') return 'REAL_SHOOT'
  if (upper === 'RENDER_3D' || upper === 'RENDER') return 'RENDER_3D'
  if (upper === 'CATALOG' || upper === 'DOCUMENT') return 'CATALOG'
  return 'OTHER'
}

export function formatBytesLabel(raw: unknown): string | null {
  const num = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : Number.NaN
  if (!Number.isFinite(num) || num < 0) return null
  if (num < 1024) return `${Math.round(num)} B`
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(0)} KB`
  return `${(num / (1024 * 1024)).toFixed(1)} MB`
}

function parseMemberOptions(rawList: unknown): readonly HandoverMemberOption[] {
  if (!Array.isArray(rawList)) return []
  const out: HandoverMemberOption[] = []
  const seenIds = new Set<string>()
  for (let idx = 0; idx < rawList.length; idx += 1) {
    const row = rawList[idx]
    if (!isPlainRecord(row)) continue
    const rawId = typeof row.id === 'string' ? row.id.trim() : ''
    if (!rawId || seenIds.has(rawId)) continue
    seenIds.add(rawId)
    const rawName =
      typeof row.displayName === 'string' && row.displayName.trim()
        ? row.displayName
        : typeof row.name === 'string' && row.name.trim()
          ? row.name
          : typeof row.email === 'string' && row.email.trim()
            ? row.email
            : rawId
    out.push({
      optionKey: `member-${idx + 1}`,
      rawId,
      displayName: scrubUuidText(rawName, 'Member'),
      roleLabel: cleanOptionalText(row.role),
    })
  }
  return out
}

export function parseContactsPayload(payload: unknown, fallbackLabel: string): MobileContactsParsed | null {
  if (!isPlainRecord(payload)) return null
  const rawArray = Array.isArray(payload.contacts) ? payload.contacts : Array.isArray(payload.items) ? payload.items : null
  if (!rawArray) return null

  const members = parseMemberOptions(payload.members ?? payload.assignableMembers ?? payload.teamMembers)
  const memberNameById = new Map<string, string>()
  for (const m of members) {
    memberNameById.set(m.rawId, m.displayName)
  }

  const items: MobileContactItem[] = []
  for (const row of rawArray) {
    if (!isPlainRecord(row)) return null
    const rawId = typeof row.id === 'string' ? row.id.trim() : ''
    if (!rawId) return null

    const refCode = formatShortRefCode(rawId)
    const candidateName =
      cleanOptionalText(row.name, fallbackLabel) ??
      cleanOptionalText(row.fullName, fallbackLabel) ??
      cleanOptionalText(row.contactName, fallbackLabel) ??
      cleanOptionalText(row.buyerName, fallbackLabel) ??
      `${fallbackLabel} ${refCode}`

    const rawOwnerName = cleanOptionalText(row.ownerName) ?? cleanOptionalText(row.assigneeName)
    const rawAssigneeId = typeof row.assigneeId === 'string' ? row.assigneeId.trim() : typeof row.ownerId === 'string' ? row.ownerId.trim() : ''
    const resolvedOwner = rawOwnerName ?? (rawAssigneeId ? (memberNameById.get(rawAssigneeId) ?? formatShortRefCode(rawAssigneeId)) : null)

    items.push({
      rawId,
      refCode,
      displayName: candidateName,
      companyName:
        cleanCompanyText(row.companyName) ?? cleanCompanyText(row.company) ?? cleanCompanyText(row.buyerCompany) ?? cleanCompanyText(row.organization),
      email: cleanOptionalText(row.email),
      phone: cleanOptionalText(row.phone),
      country: cleanOptionalText(row.country) ?? cleanOptionalText(row.countryCode),
      stage: normalizeContactStage(row.stage ?? row.status),
      ownerDisplay: resolvedOwner,
      updatedDay: extractIsoDay(row.updatedAtIso ?? row.lastContactedAt ?? row.updatedAt),
    })
  }

  return { items, members }
}

export function parseProductsPayload(payload: unknown, fallbackLabel: string): readonly MobileProductItem[] | null {
  if (!isPlainRecord(payload)) return null
  const rawArray = Array.isArray(payload.products) ? payload.products : Array.isArray(payload.items) ? payload.items : null
  if (!rawArray) return null

  const items: MobileProductItem[] = []
  for (const row of rawArray) {
    if (!isPlainRecord(row)) return null
    const rawId = typeof row.id === 'string' ? row.id.trim() : ''
    if (!rawId) return null
    const refCode = formatShortRefCode(rawId)
    const nameDisplay =
      cleanOptionalText(row.nameZh, fallbackLabel) ??
      cleanOptionalText(row.name, fallbackLabel) ??
      cleanOptionalText(row.title, fallbackLabel) ??
      `${fallbackLabel} ${refCode}`
    const slug = cleanOptionalText(row.slug) ?? refCode.toLowerCase()
    const confirmedRaw = Number(row.confirmedFactCount ?? 0)
    const expiredRaw = Number(row.expiredFactCount ?? 0)
    const localesCount = Array.isArray(row.localesWithCopy) ? row.localesWithCopy.length : 0

    items.push({
      refCode,
      nameDisplay,
      slug,
      skuDisplay: cleanOptionalText(row.sku),
      modelDisplay: cleanOptionalText(row.modelNo),
      categoryDisplay: cleanOptionalText(row.categoryNameZh) ?? cleanOptionalText(row.categoryName),
      status: normalizeProductStatus(row.status),
      priceDisplay: normalizePriceMode(row.priceDisplay),
      confirmedFactCount: Number.isFinite(confirmedRaw) && confirmedRaw >= 0 ? Math.floor(confirmedRaw) : 0,
      expiredFactCount: Number.isFinite(expiredRaw) && expiredRaw >= 0 ? Math.floor(expiredRaw) : 0,
      localesCount,
      updatedDay: extractIsoDay(row.updatedAtIso ?? row.updatedAt),
    })
  }
  return items
}

export function parseAssetsPayload(payload: unknown, fallbackLabel: string): readonly MobileAssetItem[] | null {
  if (!isPlainRecord(payload)) return null
  const rawArray = Array.isArray(payload.assets) ? payload.assets : Array.isArray(payload.items) ? payload.items : null
  if (!rawArray) return null

  const items: MobileAssetItem[] = []
  for (const row of rawArray) {
    if (!isPlainRecord(row)) return null
    const rawId = typeof row.id === 'string' ? row.id.trim() : ''
    if (!rawId) return null
    const refCode = formatShortRefCode(rawId)

    const rawStorageKey = typeof row.storageKey === 'string' ? row.storageKey.trim() : ''
    const fileTail = rawStorageKey.includes('/') ? (rawStorageKey.split('/').at(-1) ?? rawStorageKey) : rawStorageKey
    const titleDisplay =
      cleanOptionalText(row.title, fallbackLabel) ??
      cleanOptionalText(row.fileName, fallbackLabel) ??
      cleanOptionalText(row.name, fallbackLabel) ??
      cleanOptionalText(fileTail, fallbackLabel) ??
      `${fallbackLabel} ${refCode}`

    items.push({
      refCode,
      titleDisplay,
      mediaKind: normalizeAssetMediaKind(row.mediaType ?? row.mimeType ?? row.kind, titleDisplay),
      sourceKind: normalizeAssetSourceKind(row.sourceTag ?? row.provenance ?? row.origin),
      sizeLabel: formatBytesLabel(row.sizeBytes ?? row.size),
      updatedDay: extractIsoDay(row.updatedAtIso ?? row.createdAtIso ?? row.updatedAt),
    })
  }
  return items
}

export function parseDueFollowUpsPayload(payload: unknown, throughOn: string): readonly MobileDueFollowUpItem[] | null {
  if (!isPlainRecord(payload) || !Array.isArray(payload.items)) return null
  if (!isValidThroughOnDate(throughOn)) return null

  const seenIds = new Set<string>()
  const items: MobileDueFollowUpItem[] = []
  for (const row of payload.items) {
    if (!isPlainRecord(row)) return null
    const rawId = typeof row.id === 'string' ? row.id.trim() : ''
    const followUpDay = typeof row.expectedNextFollowUpOn === 'string' ? row.expectedNextFollowUpOn.trim() : ''
    if (!rawId || !isValidThroughOnDate(followUpDay)) return null
    if (followUpDay > throughOn) return null
    const lowerId = rawId.toLowerCase()
    if (seenIds.has(lowerId)) return null
    seenIds.add(lowerId)

    items.push({
      refCode: formatShortRefCode(rawId),
      expectedNextFollowUpOn: followUpDay,
      summaryDisplay: cleanOptionalText(row.companyName) ?? cleanOptionalText(row.title),
    })
  }
  return items
}

export function paginateSlice<T>(
  items: readonly T[],
  requestedPage: number,
  pageSize = MOBILE_LIST_PAGE_SIZE,
): {
  readonly pageItems: readonly T[]
  readonly currentPage: number
  readonly totalPages: number
  readonly totalItems: number
} {
  const safeSize = pageSize > 0 ? Math.floor(pageSize) : MOBILE_LIST_PAGE_SIZE
  const totalItems = items.length
  const totalPages = Math.max(1, Math.ceil(totalItems / safeSize))
  const currentPage = Number.isFinite(requestedPage) ? Math.min(Math.max(1, Math.floor(requestedPage)), totalPages) : 1
  const start = (currentPage - 1) * safeSize
  return {
    pageItems: items.slice(start, start + safeSize),
    currentPage,
    totalPages,
    totalItems,
  }
}

export function interpolateTemplate(template: string, vars: Readonly<Record<string, string | number>>): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, key: string) => (Object.hasOwn(vars, key) ? String(vars[key]) : ''))
}
