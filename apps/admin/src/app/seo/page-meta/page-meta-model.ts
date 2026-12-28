// 页面级 SEO Meta 与站点标题模板工作台纯领域模型（RSC-safe，无客户端指令、零硬编码色值、零 100vw）：
// - 36 位原始 UUID 全量脱敏
// - 页面级 title / description / canonicalPath / noindex 校验与搜索摘要合规守卫（seo-guard）
// - 站点级 {{pageTitle}} | {{siteName}}（兼容 %s）标题模板与 defaultDescription 回退合成
// - SERP 搜索摘要 <=60 / <=160 字符实时截断与告警计算
// - 缺失 Meta 页面筛选与循环一键定位

import type zhMessages from './messages.zh-CN.json'

export type PageMetaMessages = typeof zhMessages

export const SEO_TITLE_RECOMMENDED_MAX = 60
export const SEO_DESCRIPTION_RECOMMENDED_MAX = 160
export const SEO_TEMPLATE_MAX_LENGTH = 80

export const SEO_LOCALES = ['en', 'zh-CN', 'zh-TW', 'es'] as const
export type SeoEditLocale = (typeof SEO_LOCALES)[number]

export const DEFAULT_CONFIRMED_FACTS = ['ISO 9001', 'CE', 'IP65'] as const

export type PageSlotKey = 'home' | 'products' | 'productLedHighBay' | 'productUfoSeries' | 'quality' | 'oem' | 'contact'
export type SeoPageType = 'HOME' | 'CATEGORY' | 'PRODUCT' | 'FACTORY' | 'OEM' | 'CONTACT'

export interface LocalizedPageSeoDraft {
  readonly title: string
  readonly description: string
}

export interface PageSeoRecord {
  readonly id: string
  readonly displayRef: string
  readonly slotKey: PageSlotKey
  readonly pageType: SeoPageType
  readonly isTemplatePage: boolean
  readonly route: string
  readonly canonicalPath: string
  readonly noindex: boolean
  readonly locales: Readonly<Record<SeoEditLocale, LocalizedPageSeoDraft>>
}

export interface SiteSeoLocaleTemplate {
  readonly titleTemplate: string
  readonly defaultDescription: string
}

export interface SiteSeoSettingsDraft {
  readonly locales: Readonly<Record<SeoEditLocale, SiteSeoLocaleTemplate>>
}

export interface PageMetaWorkspaceContext {
  readonly workspaceRef: string
  readonly operatorRef: string
  readonly siteApiId: string
  readonly siteDisplayRef: string
  readonly siteDomain: string
  readonly siteNames: Readonly<Record<SeoEditLocale, string>>
  /** The site's default language: its pages have no language prefix. */
  readonly siteDefaultLocale?: string
}

export interface SerpPreviewSnapshot {
  readonly rawPageTitleLength: number
  readonly rawPageDescriptionLength: number
  readonly composedTitle: string
  readonly composedTitleLength: number
  readonly displayTitle: string
  readonly isTitleTruncated: boolean
  readonly effectiveDescription: string
  readonly usingDefaultDescription: boolean
  readonly effectiveDescriptionLength: number
  readonly displayDescription: string
  readonly isDescriptionTruncated: boolean
  readonly breadcrumbUrl: string
  readonly canonicalUrl: string
  readonly noindex: boolean
}

export interface PageMetaValidationResult {
  readonly valid: boolean
  readonly titleErrorCode: 'REQUIRED' | 'TOO_LONG' | null
  readonly descriptionErrorCode: 'TOO_LONG' | null
  readonly canonicalErrorCode: 'INVALID_PATH' | null
  readonly unverifiedClaims: readonly string[]
}

export interface SiteSeoValidationResult {
  readonly valid: boolean
  readonly templateErrorCode: 'REQUIRED' | 'TOO_LONG' | 'MISSING_PAGE_TOKEN' | null
  readonly defaultDescErrorCode: 'TOO_LONG' | null
  readonly unverifiedClaims: readonly string[]
}

const RAW_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const RESERVED_PATH_PREFIXES = ['/_api', '/_assets', '/_next', '/cdn-cgi'] as const
const CANONICAL_SEGMENT_RE = /^(?:[a-z0-9]+(?:[-_][a-z0-9]+)*|:slug)$/

const KNOWN_CERT_TOKENS: readonly { label: string; pattern: RegExp }[] = [
  { label: 'ISO 9001', pattern: /\bISO[\s-]*9001\b/i },
  { label: 'ISO 14001', pattern: /\bISO[\s-]*14001\b/i },
  { label: 'CE', pattern: /\bCE\b/ },
  { label: 'IP65', pattern: /\bIP65\b/i },
  { label: 'IP67', pattern: /\bIP67\b/i },
  { label: 'UL', pattern: /\bUL\b/ },
  { label: 'FDA', pattern: /\bFDA\b/i },
  { label: 'ATEX', pattern: /\bATEX\b/i },
  { label: 'RoHS', pattern: /\bRoHS\b/i },
  { label: 'ETL', pattern: /\bETL\b/ },
  { label: 'CSA', pattern: /\bCSA\b/ },
  { label: 'TUV', pattern: /\bT[ÜU]V\b/i },
  { label: 'SGS', pattern: /\bSGS\b/ },
]

const PROHIBITED_SUPERLATIVE_CLAIMS: readonly { label: string; pattern: RegExp }[] = [
  { label: '#1', pattern: /(?:^|\s)#1(?:\b|\s|$)/i },
  { label: 'No.1', pattern: /\bNo\.?\s*1\b/i },
  { label: '100% guaranteed', pattern: /\b100%\s*guaranteed\b/i },
  { label: 'lowest price', pattern: /\blowest\s+price\b/i },
  { label: 'best in world', pattern: /\bbest\s+in\s+(?:the\s+)?world\b/i },
  { label: '全网第一', pattern: /全网第一/ },
  { label: '行业第一', pattern: /行业第一/ },
  { label: '国家级', pattern: /国家级/ },
  { label: '100%保证', pattern: /100%\s*(?:保证|正品|包过)/ },
  { label: '包收录', pattern: /包收录/ },
  { label: '最低价', pattern: /最低价/ },
]

export function containsRawUuid(value: string): boolean {
  return RAW_UUID_TEST_RE.test(value)
}

export function redactRawUuid(value: string, fallbackPrefix = 'REF'): string {
  const safePrefix =
    fallbackPrefix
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
  if (!payload || typeof payload !== 'object') return null
  const record = payload as Record<string, unknown>
  const rawCandidate = record.revisionId ?? record.receiptId ?? record.versionId ?? record.pageId ?? record.siteId
  if (typeof rawCandidate !== 'string' || !rawCandidate.trim()) return null
  return redactRawUuid(rawCandidate, prefix)
}

export function buildDefaultPageMetaWorkspace(input?: { rawTenantId?: string; rawUserId?: string; rawSiteId?: string }): PageMetaWorkspaceContext {
  const siteApiId = input?.rawSiteId?.trim() || 'site-primary'
  return {
    workspaceRef: redactRawUuid(input?.rawTenantId ?? 'WSP-LOCAL01', 'WSP'),
    operatorRef: redactRawUuid(input?.rawUserId ?? 'OPR-ADMIN1', 'OPR'),
    siteApiId,
    siteDisplayRef: containsRawUuid(siteApiId) ? redactRawUuid(siteApiId, 'SITE') : 'SITE-MAIN01',
    siteDomain: 'acme-lighting.example',
    siteNames: {
      en: 'Acme Industrial',
      'zh-CN': '华光工业照明',
      'zh-TW': '華光工業照明',
      es: 'Acme Industrial',
    },
  }
}

export function createInitialSiteSeoSettings(): SiteSeoSettingsDraft {
  return {
    locales: {
      en: {
        titleTemplate: '{{pageTitle}} | {{siteName}}',
        defaultDescription: 'Direct B2B industrial luminaire manufacturer with verified IP65 and ISO 9001 factory specifications.',
      },
      'zh-CN': {
        titleTemplate: '{{pageTitle}} | {{siteName}}',
        defaultDescription: '源头工矿照明制造商，提供经核实的 IP65 与 ISO 9001 工厂规格参数及直接外贸询盘通道。',
      },
      'zh-TW': {
        titleTemplate: '{{pageTitle}} | {{siteName}}',
        defaultDescription: '源頭工礦照明製造商，提供經核實的 IP65 與 ISO 9001 工廠規格參數及直接外貿詢盤通道。',
      },
      es: {
        titleTemplate: '{{pageTitle}} | {{siteName}}',
        defaultDescription: 'Fabricante B2B de iluminación industrial con especificaciones IP65 e ISO 9001 verificadas en fábrica.',
      },
    },
  }
}

export function createInitialPageInventory(): readonly PageSeoRecord[] {
  return [
    {
      id: 'page-home',
      displayRef: 'PAGE-HOME01',
      slotKey: 'home',
      pageType: 'HOME',
      isTemplatePage: false,
      route: '/',
      canonicalPath: '/',
      noindex: false,
      locales: {
        en: {
          title: 'Industrial LED Luminaires Direct Supply',
          description: 'Review verified IP65 and ISO 9001 factory luminaire specifications and submit B2B project inquiries.',
        },
        'zh-CN': {
          title: '工业 LED 照明源头工厂直供',
          description: '查看经核实的 IP65 与 ISO 9001 工厂照明技术规格，直接提交大宗工程与定制询盘。',
        },
        'zh-TW': { title: '', description: '' },
        es: { title: '', description: '' },
      },
    },
    {
      id: 'page-products',
      displayRef: 'PAGE-CAT002',
      slotKey: 'products',
      pageType: 'CATEGORY',
      isTemplatePage: false,
      route: '/products',
      canonicalPath: '/products',
      noindex: false,
      locales: {
        en: {
          title: 'Industrial Lighting Product Catalog',
          description: 'Browse high-bay, flood, and linear LED fixtures backed by confirmed photometric test data.',
        },
        'zh-CN': {
          title: '工业照明产品目录与技术规格',
          description: '浏览工矿灯、投光灯与三防灯规格参数，所有公开技术指标均与已确认工厂事实对齐。',
        },
        'zh-TW': { title: '', description: '' },
        es: { title: '', description: '' },
      },
    },
    {
      id: 'page-product-led-highbay',
      displayRef: 'PAGE-LED003',
      slotKey: 'productLedHighBay',
      pageType: 'PRODUCT',
      isTemplatePage: true,
      route: '/products/led-high-bay',
      canonicalPath: '/products/led-high-bay',
      noindex: false,
      locales: {
        en: {
          title: '150W Industrial LED High Bay Light',
          description: '',
        },
        'zh-CN': { title: '', description: '' },
        'zh-TW': { title: '', description: '' },
        es: { title: '', description: '' },
      },
    },
    {
      id: 'page-product-ufo-series',
      displayRef: 'PAGE-UFO004',
      slotKey: 'productUfoSeries',
      pageType: 'PRODUCT',
      isTemplatePage: true,
      route: '/products/ufo-industrial-light',
      canonicalPath: '/products/ufo-industrial-light',
      noindex: false,
      locales: {
        en: {
          title: '',
          description: '',
        },
        'zh-CN': { title: '', description: '' },
        'zh-TW': { title: '', description: '' },
        es: { title: '', description: '' },
      },
    },
    {
      id: 'page-quality',
      displayRef: 'PAGE-QMS005',
      slotKey: 'quality',
      pageType: 'FACTORY',
      isTemplatePage: false,
      route: '/quality',
      canonicalPath: '/quality',
      noindex: false,
      locales: {
        en: {
          title: 'Quality Control & ISO 9001 Process',
          description: 'Inspect documented aging tests, IP65 ingress testing, and verified CE compliance records.',
        },
        'zh-CN': {
          title: '质量检测流程与 ISO 9001 体系',
          description: '查阅老化测试记录、IP65 防护检测流程与已核实的 CE 合规文件。',
        },
        'zh-TW': { title: '', description: '' },
        es: { title: '', description: '' },
      },
    },
    {
      id: 'page-oem',
      displayRef: 'PAGE-OEM006',
      slotKey: 'oem',
      pageType: 'OEM',
      isTemplatePage: false,
      route: '/oem',
      canonicalPath: '/oem',
      noindex: false,
      locales: {
        en: {
          title: 'OEM & ODM Luminaire Engineering',
          description: '',
        },
        'zh-CN': {
          title: 'OEM / ODM 照明工程定制',
          description: '支持光学配光、驱动电源与外壳铭牌定制，提交图纸与目标交期获取工程评估。',
        },
        'zh-TW': { title: '', description: '' },
        es: { title: '', description: '' },
      },
    },
    {
      id: 'page-contact',
      displayRef: 'PAGE-CNT007',
      slotKey: 'contact',
      pageType: 'CONTACT',
      isTemplatePage: false,
      route: '/contact',
      canonicalPath: '/contact',
      noindex: false,
      locales: {
        en: {
          title: 'Contact Export Engineering Team',
          description: 'Send your model list, voltage requirements, and destination port to our B2B sales engineers.',
        },
        'zh-CN': {
          title: '联系外贸销售与照明工程团队',
          description: '发送所需型号清单、目的国电压标准与交付港口，获取针对性工程报价。',
        },
        'zh-TW': { title: '', description: '' },
        es: { title: '', description: '' },
      },
    },
  ]
}

export function isValidCanonicalPath(path: string): boolean {
  const trimmed = path.trim()
  if (!trimmed || trimmed.length > 200) return false
  if (trimmed === '/') return true
  if (!trimmed.startsWith('/') || trimmed.endsWith('/')) return false
  if (trimmed.includes('//') || trimmed.includes('?') || trimmed.includes('#') || /\s/.test(trimmed)) return false
  if (/https?:/i.test(trimmed)) return false
  if (RESERVED_PATH_PREFIXES.some((prefix) => trimmed === prefix || trimmed.startsWith(`${prefix}/`))) return false
  const segments = trimmed.slice(1).split('/')
  return segments.every((seg) => CANONICAL_SEGMENT_RE.test(seg))
}

function normalizeFactToken(token: string): string {
  return token
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '')
}

export function detectUnverifiedSeoClaims(text: string, confirmedFacts: readonly string[] = DEFAULT_CONFIRMED_FACTS): readonly string[] {
  if (!text.trim()) return []
  const confirmedNormalized = new Set(confirmedFacts.map((fact) => normalizeFactToken(fact)))
  const flagged: string[] = []

  for (const cert of KNOWN_CERT_TOKENS) {
    if (cert.pattern.test(text) && !confirmedNormalized.has(normalizeFactToken(cert.label))) {
      flagged.push(cert.label)
    }
  }
  for (const banned of PROHIBITED_SUPERLATIVE_CLAIMS) {
    if (banned.pattern.test(text)) {
      flagged.push(banned.label)
    }
  }
  return Array.from(new Set(flagged))
}

export function validatePageMetaDraft(input: {
  title: string
  description: string
  canonicalPath: string
  confirmedFacts?: readonly string[]
}): PageMetaValidationResult {
  const trimmedTitle = input.title.trim()
  const trimmedDesc = input.description.trim()
  const trimmedCanonical = input.canonicalPath.trim()

  const titleErrorCode: PageMetaValidationResult['titleErrorCode'] =
    trimmedTitle.length === 0 ? 'REQUIRED' : trimmedTitle.length > SEO_TITLE_RECOMMENDED_MAX ? 'TOO_LONG' : null

  const descriptionErrorCode: PageMetaValidationResult['descriptionErrorCode'] = trimmedDesc.length > SEO_DESCRIPTION_RECOMMENDED_MAX ? 'TOO_LONG' : null

  const canonicalErrorCode: PageMetaValidationResult['canonicalErrorCode'] = isValidCanonicalPath(trimmedCanonical) ? null : 'INVALID_PATH'

  const unverifiedClaims = detectUnverifiedSeoClaims(`${trimmedTitle} ${trimmedDesc}`, input.confirmedFacts)

  return {
    valid: !titleErrorCode && !descriptionErrorCode && !canonicalErrorCode && unverifiedClaims.length === 0,
    titleErrorCode,
    descriptionErrorCode,
    canonicalErrorCode,
    unverifiedClaims,
  }
}

export function validateSiteSeoTemplateDraft(input: {
  titleTemplate: string
  defaultDescription: string
  confirmedFacts?: readonly string[]
}): SiteSeoValidationResult {
  const trimmedTpl = input.titleTemplate.trim()
  const trimmedDesc = input.defaultDescription.trim()

  let templateErrorCode: SiteSeoValidationResult['templateErrorCode'] = null
  if (trimmedTpl.length === 0) {
    templateErrorCode = 'REQUIRED'
  } else if (trimmedTpl.length > SEO_TEMPLATE_MAX_LENGTH) {
    templateErrorCode = 'TOO_LONG'
  } else if (!trimmedTpl.includes('{{pageTitle}}') && !trimmedTpl.includes('%s')) {
    templateErrorCode = 'MISSING_PAGE_TOKEN'
  }

  const defaultDescErrorCode: SiteSeoValidationResult['defaultDescErrorCode'] = trimmedDesc.length > SEO_DESCRIPTION_RECOMMENDED_MAX ? 'TOO_LONG' : null

  const unverifiedClaims = detectUnverifiedSeoClaims(`${trimmedTpl} ${trimmedDesc}`, input.confirmedFacts)

  return {
    valid: !templateErrorCode && !defaultDescErrorCode && unverifiedClaims.length === 0,
    templateErrorCode,
    defaultDescErrorCode,
    unverifiedClaims,
  }
}

function truncateAtLimit(value: string, maxChars: number): string {
  if (!value) return ''
  if (value.length <= maxChars) return value
  return `${value.slice(0, maxChars - 1).trimEnd()}…`
}

function applySiteTitleTemplate(pageTitle: string, siteName: string, titleTemplate: string): string {
  const cleanPageTitle = pageTitle.trim()
  if (!cleanPageTitle) return ''
  const cleanTpl = titleTemplate.trim()
  if (!cleanTpl) return cleanPageTitle
  if (!cleanTpl.includes('{{pageTitle}}') && !cleanTpl.includes('%s')) {
    return `${cleanPageTitle} | ${siteName.trim()}`.trim()
  }
  return cleanTpl
    .replaceAll('{{pageTitle}}', cleanPageTitle)
    .replaceAll('%s', cleanPageTitle)
    .replaceAll('{{siteName}}', siteName.trim())
    .replace(/\s{2,}/g, ' ')
    .trim()
}

export function buildSerpPreview(input: {
  pageTitle: string
  pageDescription: string
  canonicalPath: string
  noindex: boolean
  editLocale: SeoEditLocale
  siteDomain: string
  siteName: string
  titleTemplate: string
  defaultDescription: string
  defaultLocale?: string | undefined
}): SerpPreviewSnapshot {
  const trimmedPageTitle = input.pageTitle.trim()
  const trimmedPageDesc = input.pageDescription.trim()
  const trimmedDefaultDesc = input.defaultDescription.trim()

  const composedTitle = applySiteTitleTemplate(trimmedPageTitle, input.siteName, input.titleTemplate)
  const isTitleTruncated = composedTitle.length > SEO_TITLE_RECOMMENDED_MAX || trimmedPageTitle.length > SEO_TITLE_RECOMMENDED_MAX
  const displayTitle = truncateAtLimit(composedTitle, SEO_TITLE_RECOMMENDED_MAX)

  const usingDefaultDescription = trimmedPageDesc.length === 0 && trimmedDefaultDesc.length > 0
  const effectiveDescription = trimmedPageDesc || trimmedDefaultDesc
  const isDescriptionTruncated = effectiveDescription.length > SEO_DESCRIPTION_RECOMMENDED_MAX || trimmedPageDesc.length > SEO_DESCRIPTION_RECOMMENDED_MAX
  const displayDescription = truncateAtLimit(effectiveDescription, SEO_DESCRIPTION_RECOMMENDED_MAX)

  const safePath = isValidCanonicalPath(input.canonicalPath) ? input.canonicalPath.trim() : '/'
  const segments = safePath === '/' ? [] : safePath.slice(1).split('/').filter(Boolean)
  const prefix = input.editLocale === input.defaultLocale ? [] : [input.editLocale]
  const breadcrumbUrl = [input.siteDomain, ...prefix, ...segments].join(' › ')
  const path = `${prefix.map((l) => `/${l}`).join('')}${safePath === '/' ? '' : safePath}`
  const canonicalUrl = `https://${input.siteDomain}${path || '/'}`

  return {
    rawPageTitleLength: trimmedPageTitle.length,
    rawPageDescriptionLength: trimmedPageDesc.length,
    composedTitle,
    composedTitleLength: composedTitle.length,
    displayTitle,
    isTitleTruncated,
    effectiveDescription,
    usingDefaultDescription,
    effectiveDescriptionLength: effectiveDescription.length,
    displayDescription,
    isDescriptionTruncated,
    breadcrumbUrl,
    canonicalUrl,
    noindex: input.noindex,
  }
}

export function inspectPageMissingMeta(
  page: PageSeoRecord,
  locale: SeoEditLocale,
): { missingTitle: boolean; missingDescription: boolean; isMissingAny: boolean } {
  const draft = page.locales[locale] ?? { title: '', description: '' }
  const missingTitle = draft.title.trim().length === 0
  const missingDescription = draft.description.trim().length === 0
  return {
    missingTitle,
    missingDescription,
    isMissingAny: missingTitle || missingDescription,
  }
}

export function filterPagesByMissingAndQuery(
  pages: readonly PageSeoRecord[],
  options: {
    locale: SeoEditLocale
    onlyMissing: boolean
    query: string
    pageLabels: Readonly<Record<string, string>>
  },
): readonly PageSeoRecord[] {
  const normalizedQuery = options.query.trim().toLowerCase()
  return pages.filter((page) => {
    if (options.onlyMissing && !inspectPageMissingMeta(page, options.locale).isMissingAny) {
      return false
    }
    if (!normalizedQuery) return true
    const label = (options.pageLabels[page.slotKey] ?? page.slotKey).toLowerCase()
    const route = page.route.toLowerCase()
    const canonical = page.canonicalPath.toLowerCase()
    const slot = page.slotKey.toLowerCase()
    return label.includes(normalizedQuery) || route.includes(normalizedQuery) || canonical.includes(normalizedQuery) || slot.includes(normalizedQuery)
  })
}

export function findNextMissingMetaTarget(
  pages: readonly PageSeoRecord[],
  currentPageId: string,
  currentLocale: SeoEditLocale,
  locales: readonly SeoEditLocale[] = SEO_LOCALES,
): { pageId: string; locale: SeoEditLocale; focusField: 'title' | 'description' } | null {
  if (pages.length === 0) return null

  const currentIndex = pages.findIndex((p) => p.id === currentPageId)
  const startOffset = currentIndex >= 0 ? currentIndex + 1 : 0

  for (let offset = 0; offset < pages.length; offset++) {
    const candidate = pages[(startOffset + offset) % pages.length]
    if (!candidate) continue
    const check = inspectPageMissingMeta(candidate, currentLocale)
    if (check.isMissingAny) {
      return {
        pageId: candidate.id,
        locale: currentLocale,
        focusField: check.missingTitle ? 'title' : 'description',
      }
    }
  }

  for (const locale of locales) {
    if (locale === currentLocale) continue
    for (const candidate of pages) {
      const check = inspectPageMissingMeta(candidate, locale)
      if (check.isMissingAny) {
        return {
          pageId: candidate.id,
          locale,
          focusField: check.missingTitle ? 'title' : 'description',
        }
      }
    }
  }

  return null
}
