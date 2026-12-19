// 站点维护台纯 RSC 安全领域模型：严格校验 5 个后端接口载荷、构造精确查询参数契约，并彻底剥离 36 位原始内部 UUID。
import { z } from 'zod'

export const PAGE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const GLOBAL_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const MAX_PG_INT = 2147483647

export type PageLocaleCode = 'en' | 'zh-CN' | 'zh-TW'
export type PageTranslationStatus = 'UP_TO_DATE' | 'STALE' | 'MANUAL_LOCKED' | null
export type PageCompletenessState = 'READY' | 'STALE' | 'MANUAL_LOCKED' | 'DRAFT_UNTRACKED' | 'MISSING_DRAFT' | 'DISABLED'
export type VersionAuthorType = 'USER' | 'AI' | 'SYSTEM'
export type VersionLocaleChange = 'ADDED' | 'REMOVED' | 'CHANGED' | 'UNCHANGED' | 'ABSENT_BOTH' | 'UNAVAILABLE'
export type MaintenanceFaultKind = 'unauthenticated' | 'forbidden' | 'not_found' | 'invalid_input' | 'unavailable'

export type BoundDomainStatus = 'PENDING_DNS' | 'VERIFYING' | 'ACTIVE' | 'FAILED'
export type BoundDomainSslStatus = 'PENDING' | 'ISSUING' | 'ACTIVE' | 'FAILED' | 'EXPIRED' | null

export interface SiteReleaseItemSummary {
  readonly version: number
  readonly status: string
  readonly qaStatus: string | null
  readonly blockingCount: number
  readonly warningCount: number
  readonly rollbackOfVersion: number | null
  readonly publishedAtUtc: string | null
  readonly createdAtUtc: string | null
}

export interface SiteReleasesOverviewView {
  readonly hasSite: boolean
  readonly defaultLocale: string | null
  readonly configuredLocales: readonly string[]
  readonly liveRelease: SiteReleaseItemSummary | null
  readonly latestRelease: SiteReleaseItemSummary | null
  readonly totalReleases: number
  readonly pendingDraftReleaseCount: number
  readonly failedOrBlockedCount: number
  readonly analyticsStat: {
    readonly firstPartyStatus: 'ACTIVE' | 'AWAITING_RELEASE'
    readonly thirdPartyIdStatus: 'NOT_CONFIGURED'
    readonly consentBannerStatus: 'STANDBY_NO_THIRD_PARTY'
  }
}

export interface SiteDomainItemSummary {
  readonly hostname: string
  readonly isPrimary: boolean
  readonly status: BoundDomainStatus
  readonly sslStatus: BoundDomainSslStatus
  readonly cnameTarget: string
  readonly updatedAtUtc: string | null
}

export interface SiteDomainsOverviewView {
  readonly hasSite: boolean
  readonly boundCount: number
  readonly activeCount: number
  readonly pendingVerificationCount: number
  readonly failedCount: number
  readonly tlsActiveCount: number
  readonly tlsPendingCount: number
  readonly tlsAlertCount: number
  readonly recentCheckCount: number
  readonly primaryDomain: SiteDomainItemSummary | null
  readonly domains: readonly SiteDomainItemSummary[]
}

export interface PageLocaleCoverageItemView {
  readonly locale: PageLocaleCode
  readonly enabled: boolean
  readonly hasDraft: boolean
  readonly status: PageTranslationStatus
  readonly sourceLocale: PageLocaleCode | null
  readonly completenessState: PageCompletenessState
}

export interface SavedVersionItemView {
  readonly version: number
  readonly authorType: VersionAuthorType
  readonly createdAtIso: string
  readonly createdAtUtc: string | null
}

export interface PageSavedVersionsView {
  readonly currentDraftVersion: number
  readonly versions: readonly SavedVersionItemView[]
  readonly nextBefore: number | null
}

export interface PageVersionCompareLocaleItem {
  readonly locale: PageLocaleCode
  readonly change: VersionLocaleChange
}

export interface PageVersionCompareView {
  readonly fromVersion: number
  readonly toVersion: number
  readonly locales: readonly PageVersionCompareLocaleItem[]
}

export function isValidPageUuid(value: string): boolean {
  return PAGE_UUID_RE.test(value.trim())
}

export function isPositiveVersionInt(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= MAX_PG_INT
}

export function scrubUuidText(text: string): string {
  return text.replace(GLOBAL_UUID_RE, (matched) => {
    const shortHex = matched.replace(/-/g, '').slice(0, 6).toUpperCase()
    return `REF-${shortHex}`
  })
}

export function formatPageRefCode(pageId: string): string {
  const cleanHex = pageId
    .trim()
    .replace(/[^0-9a-f]/gi, '')
    .slice(0, 6)
    .toUpperCase()
  return `PG-${cleanHex || 'UNSET'}`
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

export function mapHttpStatusToFaultKind(status: number): MaintenanceFaultKind {
  if (status === 401) return 'unauthenticated'
  if (status === 403) return 'forbidden'
  if (status === 404) return 'not_found'
  if (status === 400) return 'invalid_input'
  return 'unavailable'
}

export function buildLocaleCoverageUrl(pageId: string): string | null {
  const trimmed = pageId.trim()
  if (!isValidPageUuid(trimmed)) return null
  return `/api/merchant/pages/${trimmed}/locale-coverage`
}

/**
 * 严格匹配 saved-versions/route.ts:
 * query.size !== (raw === null ? 0 : 1) —— 首页 0 参数，续查仅携带唯一 ?before=<version> 参数。
 */
export function buildSavedVersionsUrl(pageId: string, before: number | null = null): string | null {
  const trimmed = pageId.trim()
  if (!isValidPageUuid(trimmed)) return null
  if (before === null) return `/api/merchant/pages/${trimmed}/saved-versions`
  if (!isPositiveVersionInt(before)) return null
  return `/api/merchant/pages/${trimmed}/saved-versions?before=${before}`
}

/**
 * 严格匹配 saved-versions/compare/route.ts:
 * query.size === 2 且仅包含正整数 ?from=<from>&to=<to>。
 */
export function buildCompareVersionsUrl(pageId: string, fromVersion: number, toVersion: number): string | null {
  const trimmed = pageId.trim()
  if (!isValidPageUuid(trimmed)) return null
  if (!isPositiveVersionInt(fromVersion) || !isPositiveVersionInt(toVersion)) return null
  return `/api/merchant/pages/${trimmed}/saved-versions/compare?from=${fromVersion}&to=${toVersion}`
}

const rawReleaseItemSchema = z.object({
  id: z.string().min(1),
  version: z.number().int().min(1),
  status: z.string().min(1),
  qaStatus: z.string().nullable().optional(),
  blockingCount: z.number().int().min(0).optional(),
  warningCount: z.number().int().min(0).optional(),
  rollbackOfVersion: z.number().int().min(1).nullable().optional(),
  publishedAt: z.string().nullable().optional(),
  createdAt: z.string().min(1),
})

const rawReleasesPayloadSchema = z.object({
  site: z
    .object({
      id: z.string().min(1),
      defaultLocale: z.string().min(1),
      locales: z.array(z.string().min(1)),
      currentReleaseId: z.string().nullable(),
    })
    .nullable(),
  releases: z.array(rawReleaseItemSchema),
})

function toReleaseSummary(raw: z.infer<typeof rawReleaseItemSchema>): SiteReleaseItemSummary {
  return {
    version: raw.version,
    status: scrubUuidText(raw.status.toUpperCase()),
    qaStatus: raw.qaStatus ? scrubUuidText(raw.qaStatus.toUpperCase()) : null,
    blockingCount: raw.blockingCount ?? 0,
    warningCount: raw.warningCount ?? 0,
    rollbackOfVersion: raw.rollbackOfVersion ?? null,
    publishedAtUtc: formatUtcTimestamp(raw.publishedAt ?? null),
    createdAtUtc: formatUtcTimestamp(raw.createdAt),
  }
}

const PENDING_RELEASE_STATUSES = new Set(['DRAFT', 'PENDING', 'BUILDING', 'QUEUED', 'SCHEDULED'])

export function parseSiteReleasesOverview(payload: unknown): SiteReleasesOverviewView | null {
  const parsed = rawReleasesPayloadSchema.safeParse(payload)
  if (!parsed.success) return null

  const { site, releases } = parsed.data
  const currentId = site?.currentReleaseId ?? null
  const matchedLive =
    (currentId ? releases.find((item) => item.id === currentId) : undefined) ?? releases.find((item) => item.status.toUpperCase() === 'LIVE') ?? null

  const sortedByVersion = [...releases].sort((a, b) => b.version - a.version)
  const latestRaw = sortedByVersion[0] ?? null

  let pendingDraftReleaseCount = 0
  let failedOrBlockedCount = 0

  for (const item of releases) {
    const normalizedStatus = item.status.toUpperCase()
    const normalizedQa = item.qaStatus?.toUpperCase() ?? null
    if (PENDING_RELEASE_STATUSES.has(normalizedStatus)) {
      pendingDraftReleaseCount += 1
    }
    if (normalizedStatus === 'FAILED' || normalizedQa === 'FAILED' || (item.blockingCount ?? 0) > 0) {
      failedOrBlockedCount += 1
    }
  }

  const liveRelease = matchedLive ? toReleaseSummary(matchedLive) : null

  return {
    hasSite: site !== null,
    defaultLocale: site ? scrubUuidText(site.defaultLocale) : null,
    configuredLocales: site ? site.locales.map((loc) => scrubUuidText(loc)) : [],
    liveRelease,
    latestRelease: latestRaw ? toReleaseSummary(latestRaw) : null,
    totalReleases: releases.length,
    pendingDraftReleaseCount,
    failedOrBlockedCount,
    analyticsStat: {
      firstPartyStatus: liveRelease ? 'ACTIVE' : 'AWAITING_RELEASE',
      thirdPartyIdStatus: 'NOT_CONFIGURED',
      consentBannerStatus: 'STANDBY_NO_THIRD_PARTY',
    },
  }
}

const rawDomainItemSchema = z.object({
  id: z.string().min(1),
  hostname: z.string().min(1),
  isPrimary: z.boolean(),
  status: z.enum(['PENDING_DNS', 'VERIFYING', 'ACTIVE', 'FAILED', 'REMOVED']),
  sslStatus: z.enum(['PENDING', 'ISSUING', 'ACTIVE', 'FAILED', 'EXPIRED']).nullable(),
  verification: z
    .object({
      cnameTarget: z.string().optional(),
    })
    .optional(),
  updatedAt: z.string().optional(),
})

const rawDomainsPayloadSchema = z.object({
  siteId: z.string().nullable(),
  domains: z.array(rawDomainItemSchema),
  recentChecks: z.array(z.unknown()).optional(),
})

export function parseSiteDomainsOverview(payload: unknown): SiteDomainsOverviewView | null {
  const parsed = rawDomainsPayloadSchema.safeParse(payload)
  if (!parsed.success) return null

  const boundRaw = parsed.data.domains.filter((item) => item.status !== 'REMOVED')
  const mapped: SiteDomainItemSummary[] = boundRaw.map((item) => ({
    hostname: scrubUuidText(item.hostname),
    isPrimary: item.isPrimary,
    status: item.status as BoundDomainStatus,
    sslStatus: item.sslStatus,
    cnameTarget: scrubUuidText(item.verification?.cnameTarget ?? ''),
    updatedAtUtc: formatUtcTimestamp(item.updatedAt ?? null),
  }))

  const primaryDomain = mapped.find((d) => d.isPrimary) ?? mapped[0] ?? null

  let activeCount = 0
  let pendingVerificationCount = 0
  let failedCount = 0
  let tlsActiveCount = 0
  let tlsPendingCount = 0
  let tlsAlertCount = 0

  for (const item of mapped) {
    if (item.status === 'ACTIVE') activeCount += 1
    else if (item.status === 'PENDING_DNS' || item.status === 'VERIFYING') pendingVerificationCount += 1
    else if (item.status === 'FAILED') failedCount += 1

    if (item.sslStatus === 'ACTIVE') tlsActiveCount += 1
    else if (item.sslStatus === 'PENDING' || item.sslStatus === 'ISSUING') tlsPendingCount += 1
    else if (item.sslStatus === 'FAILED' || item.sslStatus === 'EXPIRED') tlsAlertCount += 1
  }

  return {
    hasSite: parsed.data.siteId !== null,
    boundCount: mapped.length,
    activeCount,
    pendingVerificationCount,
    failedCount,
    tlsActiveCount,
    tlsPendingCount,
    tlsAlertCount,
    recentCheckCount: parsed.data.recentChecks?.length ?? 0,
    primaryDomain,
    domains: mapped,
  }
}

const localeCodeSchema = z.enum(['en', 'zh-CN', 'zh-TW'])

const rawLocaleCoveragePayloadSchema = z.strictObject({
  locales: z.array(
    z.strictObject({
      locale: localeCodeSchema,
      enabled: z.boolean(),
      hasDraft: z.boolean(),
      status: z.enum(['UP_TO_DATE', 'STALE', 'MANUAL_LOCKED']).nullable(),
      sourceLocale: localeCodeSchema.nullable(),
    }),
  ),
})

function deriveCompletenessState(item: {
  readonly enabled: boolean
  readonly hasDraft: boolean
  readonly status: PageTranslationStatus
}): PageCompletenessState {
  if (!item.enabled) return 'DISABLED'
  if (!item.hasDraft) return 'MISSING_DRAFT'
  if (item.status === 'STALE') return 'STALE'
  if (item.status === 'MANUAL_LOCKED') return 'MANUAL_LOCKED'
  if (item.status === 'UP_TO_DATE') return 'READY'
  return 'DRAFT_UNTRACKED'
}

export function parseLocaleCoveragePayload(payload: unknown): readonly PageLocaleCoverageItemView[] | null {
  const parsed = rawLocaleCoveragePayloadSchema.safeParse(payload)
  if (!parsed.success) return null
  return parsed.data.locales.map((item) => ({
    locale: item.locale,
    enabled: item.enabled,
    hasDraft: item.hasDraft,
    status: item.status,
    sourceLocale: item.sourceLocale,
    completenessState: deriveCompletenessState(item),
  }))
}

const nonNegativePgInt = z.number().int().min(0).max(MAX_PG_INT)
const positivePgInt = z.number().int().min(1).max(MAX_PG_INT)

const rawSavedVersionsPayloadSchema = z.strictObject({
  currentDraftVersion: nonNegativePgInt,
  versions: z
    .array(
      z.strictObject({
        version: positivePgInt,
        authorType: z.enum(['USER', 'AI', 'SYSTEM']),
        createdAt: z.string().min(1),
      }),
    )
    .max(50),
  nextBefore: positivePgInt.nullable(),
})

export function parseSavedVersionsPayload(payload: unknown, beforeCursor: number | null = null): PageSavedVersionsView | null {
  const parsed = rawSavedVersionsPayloadSchema.safeParse(payload)
  if (!parsed.success) return null

  const { currentDraftVersion, versions, nextBefore } = parsed.data
  let upper = beforeCursor
  const mapped: SavedVersionItemView[] = []

  for (const entry of versions) {
    if (upper !== null && entry.version >= upper) return null
    const createdAtUtc = formatUtcTimestamp(entry.createdAt)
    if (!createdAtUtc) return null
    upper = entry.version
    mapped.push({
      version: entry.version,
      authorType: entry.authorType,
      createdAtIso: entry.createdAt,
      createdAtUtc,
    })
  }

  if (nextBefore !== null && (mapped.length === 0 || nextBefore !== upper || nextBefore <= 1)) {
    return null
  }

  return {
    currentDraftVersion,
    versions: mapped,
    nextBefore,
  }
}

export function mergeSavedVersionPages(existing: readonly SavedVersionItemView[], incoming: readonly SavedVersionItemView[]): readonly SavedVersionItemView[] {
  const byVersion = new Map<number, SavedVersionItemView>()
  for (const item of existing) byVersion.set(item.version, item)
  for (const item of incoming) byVersion.set(item.version, item)
  return [...byVersion.values()].sort((a, b) => b.version - a.version)
}

const rawVersionComparePayloadSchema = z.strictObject({
  fromVersion: positivePgInt,
  toVersion: positivePgInt,
  locales: z.array(
    z.strictObject({
      locale: localeCodeSchema,
      change: z.enum(['ADDED', 'REMOVED', 'CHANGED', 'UNCHANGED', 'ABSENT_BOTH', 'UNAVAILABLE']),
    }),
  ),
})

export function parseVersionComparePayload(payload: unknown): PageVersionCompareView | null {
  const parsed = rawVersionComparePayloadSchema.safeParse(payload)
  if (!parsed.success) return null
  return {
    fromVersion: parsed.data.fromVersion,
    toVersion: parsed.data.toVersion,
    locales: parsed.data.locales.map((item) => ({
      locale: item.locale,
      change: item.change,
    })),
  }
}
