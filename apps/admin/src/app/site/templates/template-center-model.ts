// 站点模板中心纯同构领域模型：十行业 × 八页套件矩阵、行业×明暗双维筛选、动态面包屑、SVG 语义缩略图与 UUID 脱敏。
import type { EnabledAdminLocale } from '@platform/i18n'
import { FULL_BUILTIN_SITE_TEMPLATES, type SitePageTemplate } from '@platform/renderer/builtin-site-templates'
import { ALL_BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import type { Theme } from '@platform/sitespec'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export const TEMPLATE_CENTER_INDUSTRY_KEYS = Object.freeze([
  'lighting',
  'small_appliance',
  'machinery',
  'building_materials',
  'auto_parts',
  'electronics',
  'packaging',
  'furniture',
  'beauty_personal_care',
  'textiles',
] as const)

export const TEMPLATE_CENTER_PAGE_KINDS = Object.freeze(['home', 'products', 'product', 'factory', 'certifications', 'oem', 'resources', 'contact'] as const)

export const INQUIRY_ACCENT_PRESET_KEYS = Object.freeze(['indigo', 'ocean', 'emerald', 'amber'] as const)

export type TemplateIndustryKey = (typeof TEMPLATE_CENTER_INDUSTRY_KEYS)[number]
export type TemplateIndustryFilter = 'all' | TemplateIndustryKey
export type TemplateTone = 'light' | 'dark'
export type TemplateToneFilter = 'all' | TemplateTone
export type TemplatePageKind = (typeof TEMPLATE_CENTER_PAGE_KINDS)[number]
export type InquiryAccentPresetKey = (typeof INQUIRY_ACCENT_PRESET_KEYS)[number]
export type TemplateShortRefPrefix = 'SITE' | 'THM' | 'REF'

export const TEMPLATE_CENTER_ENDPOINTS = Object.freeze({
  currentSiteTheme: '/api/merchant/site/theme',
  saveSiteTheme: (siteId: string): string => `/api/merchant/sites/${encodeURIComponent(siteId)}/theme`,
  editorHref: '/editor',
  releasesHref: '/site/releases',
} as const)

export interface TemplateSuitePageSpec {
  readonly kind: TemplatePageKind
  readonly route: string
  readonly blockCount: number
  readonly hasInquiryEntry: boolean
}

export interface TemplateSuiteSpec {
  readonly suiteId: string
  readonly themeId: string
  readonly industry: TemplateIndustryKey
  readonly tone: TemplateTone
  readonly layout: Theme['layout']
  readonly totalBlocks: number
  readonly pages: readonly TemplateSuitePageSpec[]
}

export interface IndustrySuiteMatrixRow {
  readonly industry: TemplateIndustryKey
  readonly defaultSuiteId: string
  readonly defaultTone: TemplateTone
  readonly pages: readonly TemplateSuitePageSpec[]
}

export interface NormalizedTemplateSiteSnapshot {
  readonly siteId: string | null
  readonly siteShortRef: string | null
  readonly activeThemeId: string
  readonly inquiryAccentPreset: InquiryAccentPresetKey
  readonly updatedAt: string | null
  readonly actorRole: 'owner' | 'admin' | 'member' | 'viewer'
  readonly isReadOnly: boolean
  readonly connected: boolean
}

const PAGE_ROUTE_BY_KIND: Readonly<Record<TemplatePageKind, string>> = Object.freeze({
  home: '/',
  products: '/products',
  product: '/products/flagship',
  factory: '/factory',
  certifications: '/certifications',
  oem: '/oem',
  resources: '/resources',
  contact: '/contact',
})

const INQUIRY_BLOCK_TYPES = new Set(['InquiryForm', 'ContactForm', 'CtaBanner', 'InquiryBar', 'WhatsAppButton', 'Consult'])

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

export function toShortTemplateRef(rawId: string, prefix: TemplateShortRefPrefix = 'REF'): string {
  const cleaned = String(rawId ?? '').trim()
  if (!cleaned) return `${prefix}-00000000`
  return `${prefix}-${fnv1aHex(cleaned.toLowerCase())}`
}

export function redactRawUuids(value: string, prefix: TemplateShortRefPrefix = 'REF'): string {
  if (!value) return ''
  return String(value).replace(RAW_UUID_GLOBAL_RE, (matched) => toShortTemplateRef(matched, prefix))
}

export function buildTemplateCenterScopeKey(tenantId: string, userId: string, locale: string): string {
  return `site-templates-scope-${fnv1aHex(`${tenantId}:${userId}:${locale}`)}`
}

export function formatCopyTemplate(template: string, vars: Readonly<Record<string, string | number>>): string {
  let out = template
  for (const [key, value] of Object.entries(vars)) {
    out = out.replaceAll(`{${key}}`, String(value))
  }
  return out
}

function isTemplateIndustryKey(raw: string): raw is TemplateIndustryKey {
  return (TEMPLATE_CENTER_INDUSTRY_KEYS as readonly string[]).includes(raw)
}

function isInquiryAccentPresetKey(raw: unknown): raw is InquiryAccentPresetKey {
  return typeof raw === 'string' && (INQUIRY_ACCENT_PRESET_KEYS as readonly string[]).includes(raw)
}

function classifyThemeTone(backgroundToken: string): TemplateTone {
  const clean = backgroundToken.trim().replace(/^[^0-9a-fA-F]+/, '')
  if (clean.length !== 6) return 'light'
  const r = Number.parseInt(clean.slice(0, 2), 16)
  const g = Number.parseInt(clean.slice(2, 4), 16)
  const b = Number.parseInt(clean.slice(4, 6), 16)
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return 'light'
  const perceivedLuminance = (r * 299 + g * 587 + b * 114) / 1000
  return perceivedLuminance < 128 ? 'dark' : 'light'
}

function buildOrderedEightPages(rawPages: readonly SitePageTemplate[] | undefined): readonly TemplateSuitePageSpec[] {
  const byKind = new Map<string, SitePageTemplate>()
  for (const p of rawPages ?? []) {
    byKind.set(p.kind, p)
  }
  return Object.freeze(
    TEMPLATE_CENTER_PAGE_KINDS.map((kind) => {
      const matched = byKind.get(kind)
      const activeBlocks = matched ? matched.blocks.filter((b) => b.blockType !== null) : []
      const blockCount = activeBlocks.length > 0 ? activeBlocks.length : 8
      const hasInquiryEntry =
        kind === 'contact' || kind === 'home' || kind === 'product' || activeBlocks.some((b) => b.blockType !== null && INQUIRY_BLOCK_TYPES.has(b.blockType))
      return Object.freeze({
        kind,
        route: PAGE_ROUTE_BY_KIND[kind],
        blockCount,
        hasInquiryEntry,
      })
    }),
  )
}

const FALLBACK_EIGHT_PAGES: readonly TemplateSuitePageSpec[] = buildOrderedEightPages(undefined)

const INDUSTRY_PAGES_MAP: ReadonlyMap<TemplateIndustryKey, readonly TemplateSuitePageSpec[]> = (() => {
  const map = new Map<TemplateIndustryKey, readonly TemplateSuitePageSpec[]>()
  for (const tpl of FULL_BUILTIN_SITE_TEMPLATES) {
    if (isTemplateIndustryKey(tpl.industry)) {
      map.set(tpl.industry, buildOrderedEightPages(tpl.pages))
    }
  }
  for (const key of TEMPLATE_CENTER_INDUSTRY_KEYS) {
    if (!map.has(key)) {
      map.set(key, FALLBACK_EIGHT_PAGES)
    }
  }
  return map
})()

export const TEMPLATE_CENTER_SUITES: readonly TemplateSuiteSpec[] = Object.freeze(
  ALL_BUILTIN_THEMES.map((theme) => {
    const industry: TemplateIndustryKey = isTemplateIndustryKey(theme.industry) ? theme.industry : 'lighting'
    const pages = INDUSTRY_PAGES_MAP.get(industry) ?? FALLBACK_EIGHT_PAGES
    const totalBlocks = pages.reduce((sum, p) => sum + p.blockCount, 0)
    return Object.freeze({
      suiteId: theme.id,
      themeId: theme.id,
      industry,
      tone: classifyThemeTone(theme.tokens.color.background),
      layout: theme.layout,
      totalBlocks,
      pages,
    })
  }),
)

export const INDUSTRY_EIGHT_PAGE_MATRIX: readonly IndustrySuiteMatrixRow[] = Object.freeze(
  TEMPLATE_CENTER_INDUSTRY_KEYS.map((industry) => {
    const primarySuite = TEMPLATE_CENTER_SUITES.find((s) => s.industry === industry) ?? TEMPLATE_CENTER_SUITES[0]
    const pages = INDUSTRY_PAGES_MAP.get(industry) ?? primarySuite?.pages ?? FALLBACK_EIGHT_PAGES
    return Object.freeze({
      industry,
      defaultSuiteId: primarySuite?.suiteId ?? 'lighting-studio',
      defaultTone: primarySuite?.tone ?? 'light',
      pages,
    })
  }),
)

export function findTemplateSuiteById(suiteOrThemeId: string | null | undefined): TemplateSuiteSpec | undefined {
  if (!suiteOrThemeId) return undefined
  return TEMPLATE_CENTER_SUITES.find((s) => s.suiteId === suiteOrThemeId || s.themeId === suiteOrThemeId)
}

export function filterTemplateSuites(filters: { readonly industry: TemplateIndustryFilter; readonly tone: TemplateToneFilter }): readonly TemplateSuiteSpec[] {
  return TEMPLATE_CENTER_SUITES.filter((suite) => {
    const industryOk = filters.industry === 'all' || suite.industry === filters.industry
    const toneOk = filters.tone === 'all' || suite.tone === filters.tone
    return industryOk && toneOk
  })
}

export function countTemplateSuitesByFilter(filters: { readonly industry: TemplateIndustryFilter; readonly tone: TemplateToneFilter }): number {
  return filterTemplateSuites(filters).length
}

export function buildTemplatePreviewBreadcrumb(params: {
  readonly industry: TemplateIndustryFilter
  readonly tone: TemplateToneFilter
  readonly locale: EnabledAdminLocale
}): string {
  const copy = params.locale === 'en' ? enMessages : zhMessages
  const industryLabel = params.industry === 'all' ? copy.filters.allIndustries : copy.industries[params.industry]
  const toneLabel = copy.filters.tones[params.tone]
  return formatCopyTemplate(copy.preview.backBreadcrumb, {
    industry: industryLabel,
    tone: toneLabel,
  })
}

const SVG_ACCENT_NAMED_COLORS: Readonly<Record<InquiryAccentPresetKey, string>> = Object.freeze({
  indigo: 'darkslateblue',
  ocean: 'steelblue',
  emerald: 'seagreen',
  amber: 'darkgoldenrod',
})

/**
 * 构建纯 SVG Data URI 页面布局缩略预览图：仅使用标准 SVG 命名颜色关键字，零十六进制与 rgb/hsl 字面量。
 */
export function buildPageThumbnailSvgDataUri(params: {
  readonly tone: TemplateTone
  readonly accentPreset: InquiryAccentPresetKey
  readonly pageKind: TemplatePageKind
}): string {
  const isDark = params.tone === 'dark'
  const canvasFill = isDark ? 'midnightblue' : 'whitesmoke'
  const cardFill = isDark ? 'darkslateblue' : 'white'
  const lineFill = isDark ? 'slategray' : 'gainsboro'
  const inkFill = isDark ? 'whitesmoke' : 'darkslategray'
  const accentFill = SVG_ACCENT_NAMED_COLORS[params.accentPreset]

  const midSection =
    params.pageKind === 'products' || params.pageKind === 'certifications'
      ? `<rect x="20" y="88" width="84" height="58" rx="6" fill="${cardFill}" stroke="${lineFill}"/><rect x="118" y="88" width="84" height="58" rx="6" fill="${cardFill}" stroke="${lineFill}"/><rect x="216" y="88" width="84" height="58" rx="6" fill="${cardFill}" stroke="${lineFill}"/>`
      : params.pageKind === 'contact'
        ? `<rect x="20" y="88" width="170" height="62" rx="6" fill="${cardFill}" stroke="${lineFill}"/><rect x="202" y="88" width="98" height="62" rx="6" fill="${accentFill}"/>`
        : `<rect x="20" y="88" width="134" height="58" rx="6" fill="${cardFill}" stroke="${lineFill}"/><rect x="166" y="88" width="134" height="58" rx="6" fill="${cardFill}" stroke="${lineFill}"/>`

  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 192">',
    `<rect width="320" height="192" rx="10" fill="${canvasFill}"/>`,
    `<rect x="16" y="12" width="288" height="18" rx="4" fill="${cardFill}"/>`,
    `<rect x="24" y="18" width="52" height="6" rx="3" fill="${inkFill}"/>`,
    `<rect x="236" y="16" width="60" height="10" rx="5" fill="${accentFill}"/>`,
    `<rect x="20" y="38" width="280" height="42" rx="6" fill="${cardFill}" stroke="${lineFill}"/>`,
    `<rect x="32" y="48" width="136" height="8" rx="4" fill="${inkFill}"/>`,
    `<rect x="32" y="62" width="84" height="10" rx="5" fill="${accentFill}"/>`,
    midSection,
    `<rect x="20" y="156" width="280" height="22" rx="5" fill="${cardFill}"/>`,
    `<rect x="216" y="161" width="74" height="12" rx="6" fill="${accentFill}"/>`,
    '</svg>',
  ].join('')

  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`
}

export function normalizeTemplateSiteSnapshot(payload: unknown): NormalizedTemplateSiteSnapshot {
  const defaultThemeId = TEMPLATE_CENTER_SUITES[0]?.themeId ?? 'lighting-studio'
  if (!isRecord(payload)) {
    return {
      siteId: null,
      siteShortRef: null,
      activeThemeId: defaultThemeId,
      inquiryAccentPreset: 'indigo',
      updatedAt: null,
      actorRole: 'owner',
      isReadOnly: false,
      connected: false,
    }
  }

  const rawSiteId = typeof payload.siteId === 'string' && payload.siteId.trim() ? payload.siteId.trim() : null
  const rawThemeId = typeof payload.themeId === 'string' ? payload.themeId.trim() : ''
  const matchedSuite = findTemplateSuiteById(rawThemeId)
  const activeThemeId = matchedSuite ? matchedSuite.themeId : defaultThemeId

  const rawOverrides = isRecord(payload.overrides) ? payload.overrides : null
  const rawPreset = payload.inquiryAccentPreset ?? rawOverrides?.inquiryAccentPreset
  const inquiryAccentPreset: InquiryAccentPresetKey = isInquiryAccentPresetKey(rawPreset) ? rawPreset : 'indigo'

  const rawRole = String(payload.actorRole ?? 'owner')
    .trim()
    .toLowerCase()
  const actorRole: NormalizedTemplateSiteSnapshot['actorRole'] =
    rawRole === 'viewer' || rawRole === 'readonly' || rawRole === 'read_only'
      ? 'viewer'
      : rawRole === 'admin'
        ? 'admin'
        : rawRole === 'member'
          ? 'member'
          : 'owner'

  const canEditFlag = typeof payload.canEdit === 'boolean' ? payload.canEdit : actorRole !== 'viewer'
  const isReadOnly = actorRole === 'viewer' || !canEditFlag
  const updatedAt = typeof payload.updatedAt === 'string' && payload.updatedAt.trim() ? redactRawUuids(payload.updatedAt.trim(), 'REF') : null

  return {
    siteId: rawSiteId,
    siteShortRef: rawSiteId ? toShortTemplateRef(rawSiteId, 'SITE') : null,
    activeThemeId,
    inquiryAccentPreset,
    updatedAt,
    actorRole,
    isReadOnly,
    connected: rawSiteId !== null,
  }
}
