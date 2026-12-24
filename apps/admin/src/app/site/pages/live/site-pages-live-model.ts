// 站点真实页面清单、主题深链摘要、页面级 Meta 乐观锁保存校验与隐私同意统计状态纯同构领域模型（无客户端指令、零副作用）。
import type { EnabledAdminLocale } from '@platform/i18n'
import { getBuiltinThemeById } from '@platform/renderer/builtin-themes'

export type SiteShortRefPrefix = 'PG' | 'SITE' | 'THM' | 'TRK' | 'REF'

export const SITE_PAGES_LIVE_ENDPOINTS = {
  pagesList: '/api/merchant/pages',
  pageMeta: (pageId: string): string => `/api/merchant/pages/${encodeURIComponent(pageId)}/meta`,
  siteAnalyticsSettings: (siteId: string): string => `/api/merchant/sites/${encodeURIComponent(siteId)}/analytics-settings`,
  editorPageDeepLink: (pageId: string): string => `/editor?page=${encodeURIComponent(pageId)}`,
  editorThemeDeepLink: '/editor?panel=theme',
  editorCreatePageDeepLink: '/editor',
  themeSwitchHref: '/site/theme',
} as const

const RAW_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi

function isRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).toUpperCase().padStart(8, '0')
}

export function containsRawUuid(value: string): boolean {
  return RAW_UUID_TEST_RE.test(value)
}

export function toShortSiteRef(rawId: string, prefix: SiteShortRefPrefix = 'REF'): string {
  const cleaned = String(rawId ?? '').trim()
  if (!cleaned) return `${prefix}-00000000`
  return `${prefix}-${fnv1aHex(cleaned.toLowerCase())}`
}

export function redactRawUuids(value: string, prefix: SiteShortRefPrefix = 'REF'): string {
  if (!value) return ''
  return String(value).replace(RAW_UUID_GLOBAL_RE, (matched) => toShortSiteRef(matched, prefix))
}

export function buildSitePagesScopeKey(tenantId: string, userId: string, locale: string): string {
  return `site-pages-scope-${fnv1aHex(`${tenantId}:${userId}:${locale}`)}`
}

export function formatUtcTimestamp(iso: string | null | undefined): string | null {
  if (!iso || typeof iso !== 'string') return null
  const parsed = new Date(iso.trim())
  if (Number.isNaN(parsed.getTime())) return null
  const yyyy = String(parsed.getUTCFullYear()).padStart(4, '0')
  const mm = String(parsed.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(parsed.getUTCDate()).padStart(2, '0')
  const hh = String(parsed.getUTCHours()).padStart(2, '0')
  const min = String(parsed.getUTCMinutes()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd} ${hh}:${min} UTC`
}

/**
 * 第三方统计标识掩码脱敏：既遮蔽中间明文字符，又剥离任何 36 位原始 UUID。
 */
export function maskAnalyticsIdentifier(rawId: string | null | undefined): string | null {
  if (typeof rawId !== 'string') return null
  const trimmed = rawId.trim()
  if (!trimmed) return null
  if (containsRawUuid(trimmed)) {
    const shortHash = fnv1aHex(trimmed.toLowerCase())
    return `TRK-••••${shortHash.slice(-4)}`
  }
  const safe = redactRawUuids(trimmed, 'TRK')
  if (safe.length <= 4) {
    return `${safe.slice(0, 1)}••••`
  }
  if (safe.length <= 7) {
    return `${safe.slice(0, 2)}••••${safe.slice(-1)}`
  }
  return `${safe.slice(0, 4)}••••${safe.slice(-2)}`
}

export interface ActorPagesAccess {
  readonly actorRole: 'owner' | 'admin' | 'member' | 'viewer'
  readonly isReadOnly: boolean
  readonly canEditPageMeta: boolean
}

export function evaluatePagesActorAccess(params: {
  readonly actorRole?: string | null
  readonly canEditPages?: boolean | null
  readonly forbidden403?: boolean
}): ActorPagesAccess {
  const rawRole = String(params.actorRole ?? 'owner')
    .trim()
    .toLowerCase()
  const actorRole: ActorPagesAccess['actorRole'] =
    rawRole === 'owner'
      ? 'owner'
      : rawRole === 'admin'
        ? 'admin'
        : rawRole === 'viewer' || rawRole === 'readonly' || rawRole === 'read_only'
          ? 'viewer'
          : 'member'

  if (params.forbidden403 || params.canEditPages === false || actorRole === 'viewer') {
    return {
      actorRole,
      isReadOnly: true,
      canEditPageMeta: false,
    }
  }

  return {
    actorRole,
    isReadOnly: false,
    canEditPageMeta: true,
  }
}

export interface NormalizedPageLocaleBadge {
  readonly locale: string
  readonly status: 'up_to_date' | 'stale' | 'draft'
}

export interface NormalizedPageMeta {
  readonly title: string
  readonly description: string
  readonly ogImageRef: string
  readonly noindex: boolean
}

export interface NormalizedSitePageRow {
  readonly id: string
  readonly shortRef: string
  readonly title: string
  readonly route: string
  readonly pageType: string
  readonly publishStatus: 'published' | 'draft' | 'modified'
  readonly version: number
  readonly locales: readonly NormalizedPageLocaleBadge[]
  readonly updatedAtUtc: string | null
  readonly editorHref: string
  readonly meta: NormalizedPageMeta
}

export type OverviewMetricValue<T> = { readonly state: 'connected'; readonly value: T } | { readonly state: 'unconnected' }

export interface NormalizedThemeSummary {
  readonly state: 'connected' | 'unconnected'
  readonly themeId: string | null
  readonly themeName: string | null
  readonly industryKey: string | null
  readonly modeKey: 'light' | 'dark' | 'editorial' | 'technical'
  readonly layoutKey: string | null
  readonly editorStyleHref: string
  readonly switchThemeHref: string
}

export interface NormalizedSiteOverviewBar {
  readonly siteId: string | null
  readonly siteShortRef: string | null
  readonly liveVersion: OverviewMetricValue<number | 'unpublished'>
  readonly pendingDraftPages: OverviewMetricValue<number>
  readonly primaryDomain: OverviewMetricValue<{
    readonly status: 'active' | 'pending' | 'unbound' | 'failed'
    readonly hostname: string | null
  }>
  readonly latestQa: OverviewMetricValue<'passed' | 'blocked' | 'pending' | 'none'>
  readonly theme: NormalizedThemeSummary
}

export interface NormalizedPagesWorkspaceSnapshot {
  readonly access: ActorPagesAccess
  readonly pages: readonly NormalizedSitePageRow[]
  readonly overview: NormalizedSiteOverviewBar
  /** addresses in the live release; absent when the server did not report them */
  readonly livePages?: readonly { readonly url: string; readonly path: string }[]
}

function normalizeRoutePath(rawRoute: unknown): string {
  const cleaned = redactRawUuids(String(rawRoute ?? '').trim(), 'PG')
  if (!cleaned) return '/'
  return cleaned.startsWith('/') ? cleaned : `/${cleaned}`
}

function normalizeLocaleBadges(rawLocales: unknown): readonly NormalizedPageLocaleBadge[] {
  if (!Array.isArray(rawLocales)) return []
  const seen = new Set<string>()
  const out: NormalizedPageLocaleBadge[] = []
  for (const entry of rawLocales) {
    if (typeof entry === 'string') {
      const code = redactRawUuids(entry.trim(), 'PG')
      if (!code || seen.has(code)) continue
      seen.add(code)
      out.push({ locale: code, status: 'up_to_date' })
    } else if (isRecord(entry) && typeof entry.locale === 'string') {
      const code = redactRawUuids(entry.locale.trim(), 'PG')
      if (!code || seen.has(code)) continue
      seen.add(code)
      const rawStatus = String(entry.status ?? '')
        .trim()
        .toUpperCase()
      const status: NormalizedPageLocaleBadge['status'] = rawStatus === 'STALE' ? 'stale' : rawStatus === 'DRAFT' ? 'draft' : 'up_to_date'
      out.push({ locale: code, status })
    }
  }
  return out
}

function normalizePublishStatus(rawStatus: unknown): NormalizedSitePageRow['publishStatus'] {
  const upper = String(rawStatus ?? 'DRAFT')
    .trim()
    .toUpperCase()
  if (upper === 'PUBLISHED' || upper === 'LIVE') return 'published'
  if (upper === 'HAS_UNPUBLISHED_CHANGES' || upper === 'MODIFIED' || upper === 'DIRTY') return 'modified'
  return 'draft'
}

function normalizeSinglePageRow(raw: unknown, index: number): NormalizedSitePageRow | null {
  if (!isRecord(raw)) return null
  const rawId = String(raw.id ?? raw.pageId ?? '').trim() || `page-${index + 1}`
  const shortRef = toShortSiteRef(rawId, 'PG')
  const route = normalizeRoutePath(raw.route)
  const rawMeta = isRecord(raw.meta) ? raw.meta : null

  const rawTitle = String(raw.title ?? rawMeta?.title ?? raw.metaTitle ?? '').trim()
  const safeTitle = redactRawUuids(rawTitle, 'PG') || (route === '/' ? 'Home' : route)
  const metaTitle = redactRawUuids(String(rawMeta?.title ?? raw.metaTitle ?? safeTitle).trim(), 'PG') || safeTitle
  const metaDescription = redactRawUuids(String(rawMeta?.description ?? raw.metaDescription ?? '').trim(), 'PG')
  const metaOgImageRef = redactRawUuids(String(rawMeta?.ogImageRef ?? rawMeta?.ogImage ?? raw.ogImageRef ?? '').trim(), 'REF')
  const metaNoindex =
    typeof rawMeta?.noindex === 'boolean'
      ? rawMeta.noindex
      : typeof raw.noindex === 'boolean'
        ? raw.noindex
        : rawMeta?.allowIndex === false || raw.allowIndex === false

  const rawVersion = raw.version ?? raw.draftVersion
  const version = typeof rawVersion === 'number' && Number.isInteger(rawVersion) && rawVersion >= 0 ? rawVersion : 1
  const pageType = redactRawUuids(String(raw.pageType ?? 'CUSTOM').trim() || 'CUSTOM', 'PG')
  const locales = normalizeLocaleBadges(raw.locales ?? raw.localeCoverage)
  const updatedAtUtc = formatUtcTimestamp(typeof raw.updatedAt === 'string' ? raw.updatedAt : typeof raw.updatedAtIso === 'string' ? raw.updatedAtIso : null)

  return {
    id: rawId,
    shortRef,
    title: safeTitle,
    route,
    pageType,
    publishStatus: normalizePublishStatus(raw.status),
    version,
    locales,
    updatedAtUtc,
    editorHref: SITE_PAGES_LIVE_ENDPOINTS.editorPageDeepLink(rawId),
    meta: {
      title: metaTitle,
      description: metaDescription,
      ogImageRef: metaOgImageRef,
      noindex: Boolean(metaNoindex),
    },
  }
}

function inferThemeModeKey(themeId: string, explicitMode?: unknown): NormalizedThemeSummary['modeKey'] {
  const modeNorm = String(explicitMode ?? '')
    .trim()
    .toLowerCase()
  if (modeNorm === 'dark' || modeNorm === 'industrial' || modeNorm === 'midnight') return 'dark'
  if (modeNorm === 'editorial' || modeNorm === 'architectural' || modeNorm === 'warm' || modeNorm === 'ruby') return 'editorial'
  if (modeNorm === 'technical' || modeNorm === 'pro') return 'technical'
  if (modeNorm === 'light') return 'light'

  const suffix = themeId.split('-').at(-1)?.toLowerCase() ?? ''
  if (suffix === 'industrial' || suffix === 'midnight') return 'dark'
  if (suffix === 'architectural' || suffix === 'warm' || suffix === 'ruby') return 'editorial'
  if (suffix === 'pro') return 'technical'
  return 'light'
}

function normalizeThemeSummary(rawTheme: unknown, uiLocale: EnabledAdminLocale): NormalizedThemeSummary {
  const baseLinks = {
    editorStyleHref: SITE_PAGES_LIVE_ENDPOINTS.editorThemeDeepLink,
    switchThemeHref: SITE_PAGES_LIVE_ENDPOINTS.themeSwitchHref,
  }

  if (!rawTheme) {
    return {
      state: 'unconnected',
      themeId: null,
      themeName: null,
      industryKey: null,
      modeKey: 'light',
      layoutKey: null,
      ...baseLinks,
    }
  }

  const rawId = typeof rawTheme === 'string' ? rawTheme.trim() : isRecord(rawTheme) && typeof rawTheme.id === 'string' ? rawTheme.id.trim() : ''
  const builtin = rawId ? getBuiltinThemeById(rawId) : undefined

  if (builtin) {
    const localizedName = builtin.name[uiLocale] ?? builtin.name.en ?? builtin.id
    return {
      state: 'connected',
      themeId: redactRawUuids(builtin.id, 'THM'),
      themeName: redactRawUuids(localizedName, 'THM'),
      industryKey: builtin.industry,
      modeKey: inferThemeModeKey(builtin.id, isRecord(rawTheme) ? rawTheme.mode : undefined),
      layoutKey: builtin.layout.hero,
      ...baseLinks,
    }
  }

  if (isRecord(rawTheme)) {
    const fallbackName = typeof rawTheme.name === 'string' ? redactRawUuids(rawTheme.name.trim(), 'THM') : redactRawUuids(rawId, 'THM')
    if (!fallbackName) {
      return {
        state: 'unconnected',
        themeId: null,
        themeName: null,
        industryKey: null,
        modeKey: 'light',
        layoutKey: null,
        ...baseLinks,
      }
    }
    const industryKey = typeof rawTheme.industry === 'string' && rawTheme.industry.trim() ? redactRawUuids(rawTheme.industry.trim(), 'THM') : 'general'
    return {
      state: 'connected',
      themeId: rawId ? redactRawUuids(rawId, 'THM') : null,
      themeName: fallbackName,
      industryKey,
      modeKey: inferThemeModeKey(rawId, rawTheme.mode),
      layoutKey: typeof rawTheme.layout === 'string' ? redactRawUuids(rawTheme.layout, 'THM') : null,
      ...baseLinks,
    }
  }

  return {
    state: 'unconnected',
    themeId: null,
    themeName: null,
    industryKey: null,
    modeKey: 'light',
    layoutKey: null,
    ...baseLinks,
  }
}

function normalizeOverviewBar(rawSite: Record<string, unknown> | null, topSiteId: string | null, uiLocale: EnabledAdminLocale): NormalizedSiteOverviewBar {
  const siteIdRaw = typeof rawSite?.id === 'string' && rawSite.id.trim() ? rawSite.id.trim() : topSiteId
  const siteShortRef = siteIdRaw ? toShortSiteRef(siteIdRaw, 'SITE') : null

  // 1) 当前线上版本（未接入绝不伪造为 0）
  const rawLive = rawSite?.liveVersion ?? rawSite?.currentVersion
  let liveVersion: OverviewMetricValue<number | 'unpublished'> = { state: 'unconnected' }
  if (typeof rawLive === 'number' && Number.isInteger(rawLive) && rawLive >= 1) {
    liveVersion = { state: 'connected', value: rawLive }
  } else if (rawLive === 'unpublished' || rawLive === 'none') {
    liveVersion = { state: 'connected', value: 'unpublished' }
  }

  // 2) 待发布草稿页数（null / undefined / unconnected 一律诚实保持 unconnected，绝不伪造为 0）
  const rawPending = rawSite?.pendingDraftCount ?? rawSite?.pendingDraftPages
  let pendingDraftPages: OverviewMetricValue<number> = { state: 'unconnected' }
  if (typeof rawPending === 'number' && Number.isInteger(rawPending) && rawPending >= 0) {
    pendingDraftPages = { state: 'connected', value: rawPending }
  }

  // 3) 主域名连接状态
  const rawDomainStatus = rawSite?.primaryDomainStatus
  let primaryDomain: NormalizedSiteOverviewBar['primaryDomain'] = { state: 'unconnected' }
  if (typeof rawDomainStatus === 'string' && rawDomainStatus.trim() && rawDomainStatus.trim().toLowerCase() !== 'unconnected') {
    const norm = rawDomainStatus.trim().toLowerCase()
    const mappedStatus: 'active' | 'pending' | 'unbound' | 'failed' =
      norm === 'active' || norm === 'verified' || norm === 'live'
        ? 'active'
        : norm === 'pending' || norm === 'verifying' || norm === 'pending_probe'
          ? 'pending'
          : norm === 'failed' || norm === 'error'
            ? 'failed'
            : 'unbound'
    const rawHost = typeof rawSite?.primaryDomainHost === 'string' ? redactRawUuids(rawSite.primaryDomainHost.trim(), 'SITE') : ''
    primaryDomain = {
      state: 'connected',
      value: {
        status: mappedStatus,
        hostname: rawHost || null,
      },
    }
  }

  // 4) 最近质检状态
  const rawQa = rawSite?.latestQaStatus
  let latestQa: NormalizedSiteOverviewBar['latestQa'] = { state: 'unconnected' }
  if (typeof rawQa === 'string' && rawQa.trim() && rawQa.trim().toLowerCase() !== 'unconnected') {
    const normQa = rawQa.trim().toLowerCase()
    const mappedQa: 'passed' | 'blocked' | 'pending' | 'none' =
      normQa === 'passed' || normQa === 'ok'
        ? 'passed'
        : normQa === 'blocked' || normQa === 'failed'
          ? 'blocked'
          : normQa === 'pending' || normQa === 'running'
            ? 'pending'
            : 'none'
    latestQa = { state: 'connected', value: mappedQa }
  }

  const theme = normalizeThemeSummary(rawSite?.theme ?? rawSite?.themeId, uiLocale)

  return {
    siteId: siteIdRaw ?? null,
    siteShortRef,
    liveVersion,
    pendingDraftPages,
    primaryDomain,
    latestQa,
    theme,
  }
}

function normalizeLivePages(raw: unknown): readonly { readonly url: string; readonly path: string }[] {
  if (!Array.isArray(raw)) return []
  return raw.filter(
    (p): p is { url: string; path: string } => isRecord(p) && typeof p.path === 'string' && typeof p.url === 'string' && p.url.startsWith('https://'),
  )
}

export function normalizePagesWorkspacePayload(payload: unknown, uiLocale: EnabledAdminLocale = 'zh-CN'): NormalizedPagesWorkspaceSnapshot {
  if (Array.isArray(payload)) {
    const pages = payload.map((item, idx) => normalizeSinglePageRow(item, idx)).filter((row): row is NormalizedSitePageRow => row !== null)
    return {
      access: evaluatePagesActorAccess({ actorRole: 'owner', canEditPages: true }),
      pages,
      overview: normalizeOverviewBar(null, null, uiLocale),
    }
  }

  const root = isRecord(payload) ? (isRecord(payload.data) && !Array.isArray(payload.pages) ? payload.data : payload) : {}
  const rawPages = Array.isArray(root.pages) ? root.pages : Array.isArray(root.items) ? root.items : []
  const pages = rawPages.map((item, idx) => normalizeSinglePageRow(item, idx)).filter((row): row is NormalizedSitePageRow => row !== null)

  const access = evaluatePagesActorAccess({
    actorRole: typeof root.actorRole === 'string' ? root.actorRole : 'owner',
    canEditPages: typeof root.canEditPages === 'boolean' ? root.canEditPages : null,
  })

  const rawSite = isRecord(root.site) ? root.site : isRecord(root.overview) ? root.overview : null
  const topSiteId = typeof root.siteId === 'string' && root.siteId.trim() ? root.siteId.trim() : null

  return {
    access,
    pages,
    overview: normalizeOverviewBar(rawSite, topSiteId, uiLocale),
    ...(Array.isArray(root.livePages) ? { livePages: normalizeLivePages(root.livePages) } : {}),
  }
}

export function filterSitePages(
  pages: readonly NormalizedSitePageRow[],
  filter: { readonly status?: 'all' | 'published' | 'draft'; readonly query?: string },
): readonly NormalizedSitePageRow[] {
  const statusFilter = filter.status ?? 'all'
  const query = String(filter.query ?? '')
    .trim()
    .toLowerCase()

  return pages.filter((page) => {
    if (statusFilter === 'published' && page.publishStatus !== 'published') return false
    if (statusFilter === 'draft' && page.publishStatus === 'published') return false
    if (!query) return true
    return page.title.toLowerCase().includes(query) || page.route.toLowerCase().includes(query) || page.shortRef.toLowerCase().includes(query)
  })
}

export interface PageMetaDraftInput {
  readonly title: string
  readonly description: string
  readonly ogImageRef: string
  readonly noindex: boolean
}

export type PageMetaValidationErrorCode = 'TITLE_REQUIRED' | 'TITLE_TOO_LONG' | 'DESCRIPTION_TOO_LONG' | 'INVALID_OG_IMAGE_REF'

export type PageMetaValidationResult =
  | { readonly ok: true; readonly cleaned: NormalizedPageMeta }
  | {
      readonly ok: false
      readonly fieldErrors: Partial<Record<'title' | 'description' | 'ogImageRef', PageMetaValidationErrorCode>>
      readonly firstInvalidField: 'title' | 'description' | 'ogImageRef'
    }

const MAX_META_TITLE_LEN = 120
const MAX_META_DESCRIPTION_LEN = 320

function isSafeOgImageReference(value: string): boolean {
  if (!value) return true
  if (/\s/.test(value)) return false
  const lower = value.toLowerCase()
  if (lower.startsWith('javascript:') || lower.startsWith('data:') || lower.startsWith('vbscript:')) {
    return false
  }
  if (value.startsWith('/') && !value.startsWith('//')) {
    return true
  }
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'https:'
  } catch {
    return false
  }
}

export function validatePageMetaDraft(draft: PageMetaDraftInput): PageMetaValidationResult {
  const trimmedTitle = String(draft.title ?? '').trim()
  const trimmedDesc = String(draft.description ?? '').trim()
  const trimmedOg = String(draft.ogImageRef ?? '').trim()

  const fieldErrors: Partial<Record<'title' | 'description' | 'ogImageRef', PageMetaValidationErrorCode>> = {}
  const order: Array<'title' | 'description' | 'ogImageRef'> = []

  if (!trimmedTitle) {
    fieldErrors.title = 'TITLE_REQUIRED'
    order.push('title')
  } else if (trimmedTitle.length > MAX_META_TITLE_LEN) {
    fieldErrors.title = 'TITLE_TOO_LONG'
    order.push('title')
  }

  if (trimmedDesc.length > MAX_META_DESCRIPTION_LEN) {
    fieldErrors.description = 'DESCRIPTION_TOO_LONG'
    order.push('description')
  }

  if (!isSafeOgImageReference(trimmedOg)) {
    fieldErrors.ogImageRef = 'INVALID_OG_IMAGE_REF'
    order.push('ogImageRef')
  }

  const firstInvalidField = order[0]
  if (firstInvalidField) {
    return {
      ok: false,
      fieldErrors,
      firstInvalidField,
    }
  }

  return {
    ok: true,
    cleaned: {
      title: redactRawUuids(trimmedTitle, 'PG'),
      description: redactRawUuids(trimmedDesc, 'PG'),
      ogImageRef: redactRawUuids(trimmedOg, 'REF'),
      noindex: Boolean(draft.noindex),
    },
  }
}

export interface NormalizedAnalyticsConsentSnapshot {
  readonly firstPartyStatus: 'enabled' | 'disabled'
  readonly thirdPartyConfigured: boolean
  readonly thirdPartyProvider: string | null
  readonly thirdPartyMaskedId: string | null
  readonly consentBannerStatus: 'enforced' | 'standby_no_third_party'
  readonly rejectBlocksThirdPartyScripts: true
}

export function normalizeAnalyticsSettingsPayload(payload: unknown): NormalizedAnalyticsConsentSnapshot | null {
  if (!isRecord(payload)) return null
  const root = isRecord(payload.data) ? payload.data : payload

  const firstPartyObj = isRecord(root.firstPartyAnalytics) ? root.firstPartyAnalytics : null
  const firstPartyEnabled =
    typeof firstPartyObj?.enabled === 'boolean' ? firstPartyObj.enabled : typeof root.firstPartyEnabled === 'boolean' ? root.firstPartyEnabled : true

  const thirdPartyObj = isRecord(root.thirdPartyAnalytics) ? root.thirdPartyAnalytics : null
  const rawMeasurementId =
    typeof thirdPartyObj?.measurementId === 'string'
      ? thirdPartyObj.measurementId
      : typeof thirdPartyObj?.trackingId === 'string'
        ? thirdPartyObj.trackingId
        : typeof root.thirdPartyTrackingId === 'string'
          ? root.thirdPartyTrackingId
          : null

  const thirdPartyMaskedId = maskAnalyticsIdentifier(rawMeasurementId)
  const thirdPartyConfigured = thirdPartyMaskedId !== null
  const rawProvider =
    typeof thirdPartyObj?.provider === 'string' && thirdPartyObj.provider.trim()
      ? redactRawUuids(thirdPartyObj.provider.trim(), 'TRK')
      : thirdPartyConfigured
        ? 'Analytics'
        : null

  return {
    firstPartyStatus: firstPartyEnabled ? 'enabled' : 'disabled',
    thirdPartyConfigured,
    thirdPartyProvider: thirdPartyConfigured ? rawProvider : null,
    thirdPartyMaskedId,
    consentBannerStatus: thirdPartyConfigured ? 'enforced' : 'standby_no_third_party',
    rejectBlocksThirdPartyScripts: true,
  }
}
