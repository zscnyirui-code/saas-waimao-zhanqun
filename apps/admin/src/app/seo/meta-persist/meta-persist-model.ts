// 逐页多语标题与描述服务端持久化、站点级标题模板组装与脱敏领域模型（纯同构函数，零客户端指令）：
// - 动态解析服务端页面清单（含首页、分类页、内容页、产品模板页，零写死固定槽位；404/501/503 诚实降级）
// - 按页面 × 三语（en / zh-CN / zh-TW）校验标题与描述长度及未核实声明
// - 编译组装发布产物 <title> 标签并与保存值及 titleTemplate 保持一致
// - 全量脱敏 36 位原始 UUID，确保不向 DOM 透传内部标识符

import { scanSeoSnippetClaims, type UnverifiedSeoClaimHit } from './seo-claim-guard'

export const META_PERSIST_LOCALES = ['en', 'zh-CN', 'zh-TW'] as const
export type MetaPersistLocale = (typeof META_PERSIST_LOCALES)[number]

export const SEO_TITLE_MAX_CHARS = 60
export const SEO_DESCRIPTION_MAX_CHARS = 160
export const SEO_TITLE_TEMPLATE_MAX_CHARS = 80
export const DEFAULT_TITLE_TEMPLATE = '{{pageTitle}} | {{siteName}}'

export const META_PERSIST_ENDPOINTS = {
  inventory: '/api/merchant/pages/meta',
  pageMeta: (pageId: string) => `/api/merchant/pages/${encodeURIComponent(pageId)}/meta`,
  siteSeoSettings: (siteId: string) => `/api/merchant/sites/${encodeURIComponent(siteId)}/settings/seo`,
} as const

export type MetaPersistActorRole = 'owner' | 'admin' | 'editor' | 'viewer'
export type MetaPersistPageKind = 'home' | 'category' | 'content' | 'product_template' | 'custom'
export type MetaPersistLoadStatus = 'ready' | 'unconnected' | 'forbidden' | 'load_error'

export interface LocalizedMetaDraft {
  readonly title: string
  readonly description: string
}

export interface MerchantSeoPageItem {
  readonly pageId: string
  readonly displayRef: string
  readonly slugPath: string
  readonly pageName: string
  readonly pageKind: MetaPersistPageKind
  readonly isProductTemplate: boolean
  readonly noindex: boolean
  readonly locales: Readonly<Record<MetaPersistLocale, LocalizedMetaDraft>>
}

export interface MerchantSiteSeoConfig {
  readonly siteId: string
  readonly siteDisplayRef: string
  readonly siteDomain: string
  readonly siteNames: Readonly<Record<MetaPersistLocale, string>>
  readonly titleTemplates: Readonly<Record<MetaPersistLocale, string>>
  /** Pages in the default language have no language prefix. */
  readonly defaultLocale?: string
}

export interface MetaPersistWorkspaceSummary {
  readonly workspaceRef: string
  readonly operatorRef: string
  readonly scopeKey: string
  readonly actorRole: MetaPersistActorRole
}

export interface MetaPersistInventorySnapshot {
  readonly status: MetaPersistLoadStatus
  readonly httpStatus: number
  readonly actorRole: MetaPersistActorRole
  readonly site: MerchantSiteSeoConfig
  readonly pages: readonly MerchantSeoPageItem[]
  readonly confirmedFacts: readonly string[]
}

export interface MetaDraftValidationResult {
  readonly valid: boolean
  readonly titleError: 'REQUIRED' | 'TOO_LONG' | null
  readonly descriptionError: 'TOO_LONG' | null
  readonly unverifiedClaims: readonly UnverifiedSeoClaimHit[]
}

export interface SiteTemplateValidationResult {
  readonly valid: boolean
  readonly templateError: 'REQUIRED' | 'TOO_LONG' | 'MISSING_PAGE_TOKEN' | null
  readonly unverifiedClaims: readonly UnverifiedSeoClaimHit[]
}

const RAW_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function containsRawUuid(value: string): boolean {
  return RAW_UUID_TEST_RE.test(value)
}

export function redactRawUuid(value: string, prefix = 'REF'): string {
  const safePrefix =
    prefix
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '') || 'REF'
  const trimmed = value.trim()
  if (!trimmed) return `${safePrefix}-000000`
  if (!containsRawUuid(trimmed)) return trimmed
  return trimmed.replace(RAW_UUID_GLOBAL_RE, (matched) => {
    const compact = matched.replace(/-/g, '').toUpperCase()
    return `${safePrefix}-${compact.slice(0, 6)}`
  })
}

export function extractRedactedReceiptRef(payload: unknown, prefix = 'REV'): string | null {
  if (!isRecord(payload)) return null
  const candidate = payload.revisionId ?? payload.receiptId ?? payload.versionId
  if (typeof candidate !== 'string' || !candidate.trim()) return null
  return redactRawUuid(candidate, prefix)
}

export function parseActorRole(raw: unknown, fallback: MetaPersistActorRole = 'editor'): MetaPersistActorRole {
  if (typeof raw !== 'string') return fallback
  const normalized = raw.trim().toLowerCase()
  if (normalized === 'owner' || normalized === 'admin' || normalized === 'editor' || normalized === 'viewer') {
    return normalized
  }
  if (normalized === 'readonly' || normalized === 'read_only' || normalized === 'member_readonly') {
    return 'viewer'
  }
  return fallback
}

export function canEditSeoMeta(role: MetaPersistActorRole): boolean {
  return role !== 'viewer'
}

export function buildMetaPersistWorkspaceSummary(input: {
  readonly rawTenantId?: string
  readonly rawUserId?: string
  readonly actorRole?: MetaPersistActorRole
}): MetaPersistWorkspaceSummary {
  const workspaceRef = redactRawUuid(input.rawTenantId ?? 'WSP-LOCAL1', 'WSP')
  const operatorRef = redactRawUuid(input.rawUserId ?? 'OPR-USER01', 'OPR')
  const actorRole = input.actorRole ?? 'editor'
  return {
    workspaceRef,
    operatorRef,
    scopeKey: `${workspaceRef}:${operatorRef}:${actorRole}`,
    actorRole,
  }
}

function escapeHtmlEntities(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

export function compilePublishedHtmlTitle(input: { readonly pageTitle: string; readonly siteName: string; readonly titleTemplate: string }): string {
  const cleanPageTitle = input.pageTitle.trim()
  const cleanSiteName = input.siteName.trim()
  const cleanTemplate = input.titleTemplate.trim()

  if (!cleanPageTitle) return cleanSiteName
  if (!cleanTemplate) {
    return cleanSiteName ? `${cleanPageTitle} | ${cleanSiteName}` : cleanPageTitle
  }
  if (!cleanTemplate.includes('{{pageTitle}}') && !cleanTemplate.includes('%s')) {
    return cleanSiteName ? `${cleanPageTitle} | ${cleanSiteName}` : cleanPageTitle
  }

  return cleanTemplate
    .replaceAll('{{pageTitle}}', cleanPageTitle)
    .replaceAll('%s', cleanPageTitle)
    .replaceAll('{{siteName}}', cleanSiteName)
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+[|·—-]\s*$/u, '')
    .trim()
}

export function compilePublishedTitleTag(input: { readonly pageTitle: string; readonly siteName: string; readonly titleTemplate: string }): string {
  const compiled = compilePublishedHtmlTitle(input)
  return `<title>${escapeHtmlEntities(compiled)}</title>`
}

export function validatePageLocaleMetaDraft(input: {
  readonly title: string
  readonly description: string
  readonly confirmedFacts: readonly string[]
}): MetaDraftValidationResult {
  const trimmedTitle = input.title.trim()
  const titleError: MetaDraftValidationResult['titleError'] =
    trimmedTitle.length === 0 ? 'REQUIRED' : input.title.length > SEO_TITLE_MAX_CHARS ? 'TOO_LONG' : null

  const descriptionError: MetaDraftValidationResult['descriptionError'] = input.description.length > SEO_DESCRIPTION_MAX_CHARS ? 'TOO_LONG' : null

  const claimScan = scanSeoSnippetClaims({
    title: input.title,
    description: input.description,
    confirmedFacts: input.confirmedFacts,
  })

  return {
    valid: titleError === null && descriptionError === null && claimScan.allowed,
    titleError,
    descriptionError,
    unverifiedClaims: claimScan.hits,
  }
}

export function validateSiteTitleTemplateDraft(input: {
  readonly titleTemplate: string
  readonly confirmedFacts: readonly string[]
}): SiteTemplateValidationResult {
  const trimmed = input.titleTemplate.trim()
  let templateError: SiteTemplateValidationResult['templateError'] = null
  if (trimmed.length === 0) {
    templateError = 'REQUIRED'
  } else if (input.titleTemplate.length > SEO_TITLE_TEMPLATE_MAX_CHARS) {
    templateError = 'TOO_LONG'
  } else if (!trimmed.includes('{{pageTitle}}') && !trimmed.includes('%s')) {
    templateError = 'MISSING_PAGE_TOKEN'
  }

  const claimScan = scanSeoSnippetClaims({
    title: input.titleTemplate,
    description: '',
    confirmedFacts: input.confirmedFacts,
  })

  return {
    valid: templateError === null && claimScan.allowed,
    templateError,
    unverifiedClaims: claimScan.hits,
  }
}

function normalizePageKind(rawKind: unknown, isProductTemplate: boolean, slugPath: string): MetaPersistPageKind {
  if (isProductTemplate) return 'product_template'
  if (typeof rawKind === 'string') {
    const lower = rawKind.trim().toLowerCase()
    if (lower === 'home') return 'home'
    if (lower === 'category' || lower === 'collection') return 'category'
    if (lower === 'product_template' || lower === 'product' || lower === 'template') return 'product_template'
    if (lower === 'content' || lower === 'factory' || lower === 'article' || lower === 'about' || lower === 'contact') return 'content'
  }
  if (slugPath === '/') return 'home'
  return 'custom'
}

function normalizeLocalizedDraft(rawLocales: unknown, locale: MetaPersistLocale): LocalizedMetaDraft {
  if (!isRecord(rawLocales)) return { title: '', description: '' }
  const entry = rawLocales[locale]
  if (!isRecord(entry)) return { title: '', description: '' }
  return {
    title: typeof entry.title === 'string' ? entry.title : '',
    description: typeof entry.description === 'string' ? entry.description : '',
  }
}

export function normalizeInventoryPageItem(raw: unknown, indexHint = 0): MerchantSeoPageItem | null {
  if (!isRecord(raw)) return null
  const rawId = typeof raw.pageId === 'string' ? raw.pageId.trim() : typeof raw.id === 'string' ? raw.id.trim() : ''
  if (!rawId) return null

  const rawPath =
    typeof raw.slugPath === 'string'
      ? raw.slugPath.trim()
      : typeof raw.route === 'string'
        ? raw.route.trim()
        : typeof raw.path === 'string'
          ? raw.path.trim()
          : `/${indexHint + 1}`
  const slugPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`

  const explicitTemplate = Boolean(raw.isProductTemplate ?? raw.isTemplatePage)
  const pageKind = normalizePageKind(raw.pageKind ?? raw.kind ?? raw.pageType, explicitTemplate, slugPath)
  const isProductTemplate = explicitTemplate || pageKind === 'product_template'

  const rawName =
    typeof raw.pageName === 'string'
      ? raw.pageName.trim()
      : typeof raw.name === 'string'
        ? raw.name.trim()
        : typeof raw.title === 'string'
          ? raw.title.trim()
          : slugPath
  const safeDisplayRef = typeof raw.displayRef === 'string' && raw.displayRef.trim() ? redactRawUuid(raw.displayRef, 'PAGE') : redactRawUuid(rawId, 'PAGE')

  const rawLocales = raw.locales ?? raw.metaByLocale

  return {
    pageId: rawId,
    displayRef: safeDisplayRef,
    slugPath,
    pageName: redactRawUuid(rawName || slugPath, 'PAGE'),
    pageKind,
    isProductTemplate,
    noindex: Boolean(raw.noindex),
    locales: {
      en: normalizeLocalizedDraft(rawLocales, 'en'),
      'zh-CN': normalizeLocalizedDraft(rawLocales, 'zh-CN'),
      'zh-TW': normalizeLocalizedDraft(rawLocales, 'zh-TW'),
    },
  }
}

function createEmptySiteConfig(): MerchantSiteSeoConfig {
  return {
    siteId: 'site-default',
    siteDisplayRef: 'SITE-DEFAULT',
    siteDomain: 'merchant-site.example',
    siteNames: {
      en: 'Merchant Official Site',
      'zh-CN': '商户官方站点',
      'zh-TW': '商戶官方站點',
    },
    titleTemplates: {
      en: DEFAULT_TITLE_TEMPLATE,
      'zh-CN': DEFAULT_TITLE_TEMPLATE,
      'zh-TW': DEFAULT_TITLE_TEMPLATE,
    },
  }
}

function normalizeSiteConfig(rawPayload: Record<string, unknown>): MerchantSiteSeoConfig {
  const base = createEmptySiteConfig()
  const siteObj = isRecord(rawPayload.site) ? rawPayload.site : rawPayload

  const rawSiteId = typeof siteObj.siteId === 'string' && siteObj.siteId.trim() ? siteObj.siteId.trim() : base.siteId
  const siteDisplayRef = containsRawUuid(rawSiteId) ? redactRawUuid(rawSiteId, 'SITE') : redactRawUuid(rawSiteId, 'SITE')
  const siteDomain =
    typeof siteObj.siteDomain === 'string' && siteObj.siteDomain.trim()
      ? redactRawUuid(siteObj.siteDomain.trim(), 'SITE')
      : typeof siteObj.domain === 'string' && siteObj.domain.trim()
        ? redactRawUuid(siteObj.domain.trim(), 'SITE')
        : base.siteDomain

  const rawNames = isRecord(siteObj.siteNames) ? siteObj.siteNames : null
  const fallbackName = typeof siteObj.siteName === 'string' && siteObj.siteName.trim() ? redactRawUuid(siteObj.siteName.trim(), 'SITE') : null

  const siteNames: Record<MetaPersistLocale, string> = {
    en: typeof rawNames?.en === 'string' && rawNames.en.trim() ? redactRawUuid(rawNames.en.trim(), 'SITE') : (fallbackName ?? base.siteNames.en),
    'zh-CN':
      typeof rawNames?.['zh-CN'] === 'string' && rawNames['zh-CN'].trim()
        ? redactRawUuid(rawNames['zh-CN'].trim(), 'SITE')
        : (fallbackName ?? base.siteNames['zh-CN']),
    'zh-TW':
      typeof rawNames?.['zh-TW'] === 'string' && rawNames['zh-TW'].trim()
        ? redactRawUuid(rawNames['zh-TW'].trim(), 'SITE')
        : (fallbackName ?? base.siteNames['zh-TW']),
  }

  const rawTemplates = isRecord(siteObj.titleTemplates) ? siteObj.titleTemplates : null
  const singleTemplate = typeof siteObj.titleTemplate === 'string' && siteObj.titleTemplate.trim() ? siteObj.titleTemplate.trim() : null

  const titleTemplates: Record<MetaPersistLocale, string> = {
    en: typeof rawTemplates?.en === 'string' && rawTemplates.en.trim() ? rawTemplates.en.trim() : (singleTemplate ?? base.titleTemplates.en),
    'zh-CN':
      typeof rawTemplates?.['zh-CN'] === 'string' && rawTemplates['zh-CN'].trim()
        ? rawTemplates['zh-CN'].trim()
        : (singleTemplate ?? base.titleTemplates['zh-CN']),
    'zh-TW':
      typeof rawTemplates?.['zh-TW'] === 'string' && rawTemplates['zh-TW'].trim()
        ? rawTemplates['zh-TW'].trim()
        : (singleTemplate ?? base.titleTemplates['zh-TW']),
  }

  return {
    siteId: rawSiteId,
    siteDisplayRef,
    siteDomain,
    siteNames,
    titleTemplates,
    ...(typeof siteObj.defaultLocale === 'string' ? { defaultLocale: siteObj.defaultLocale } : {}),
  }
}

export function resolveInventorySnapshotFromHttp(
  httpStatus: number,
  payload: unknown,
  fallbackRole: MetaPersistActorRole = 'editor',
): MetaPersistInventorySnapshot {
  const emptySite = createEmptySiteConfig()

  if (httpStatus === 403) {
    return {
      status: 'forbidden',
      httpStatus,
      actorRole: 'viewer',
      site: emptySite,
      pages: [],
      confirmedFacts: [],
    }
  }

  if (httpStatus === 404 || httpStatus === 501 || httpStatus === 503) {
    return {
      status: 'unconnected',
      httpStatus,
      actorRole: fallbackRole,
      site: emptySite,
      pages: [],
      confirmedFacts: [],
    }
  }

  if (httpStatus < 200 || httpStatus >= 300 || !isRecord(payload)) {
    return {
      status: 'load_error',
      httpStatus,
      actorRole: fallbackRole,
      site: emptySite,
      pages: [],
      confirmedFacts: [],
    }
  }

  const actorRole = parseActorRole(payload.actorRole ?? payload.role, fallbackRole)
  const site = normalizeSiteConfig(payload)

  const rawPages = Array.isArray(payload.pages) ? payload.pages : Array.isArray(payload.items) ? payload.items : []
  const pages: MerchantSeoPageItem[] = []
  rawPages.forEach((entry, idx) => {
    const normalized = normalizeInventoryPageItem(entry, idx)
    if (normalized) pages.push(normalized)
  })

  const rawFacts = Array.isArray(payload.confirmedFacts) ? payload.confirmedFacts : []
  const confirmedFacts = rawFacts
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => redactRawUuid(item.trim(), 'FACT'))

  return {
    status: 'ready',
    httpStatus,
    actorRole,
    site,
    pages,
    confirmedFacts,
  }
}

export function isPageLocaleComplete(page: MerchantSeoPageItem, locale: MetaPersistLocale): boolean {
  const draft = page.locales[locale]
  return draft.title.trim().length > 0 && draft.description.trim().length > 0
}
