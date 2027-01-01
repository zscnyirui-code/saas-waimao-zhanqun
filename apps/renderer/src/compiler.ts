// C7-01/02/07/10 确定性静态站点快照编译器：事实确认拦截与多语言格式化、HTML 转义、图片优先级、按需交互脚本、哈希样式与离线搜索索引。

import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import {
  AppError,
  type FactRecord,
  formatFactValue,
  isFactUsable,
  isRtl,
  type ResolvableFact,
  resolveFactRefs,
  type SiteLocale,
  scanFactRefs,
  type TrustLevel,
  trustAllows,
} from '@platform/core'
import type { StorefrontServingState } from '@platform/site-engine'
import {
  applyOverrides,
  type BlockRegistry,
  type ComponentData,
  DEFAULT_SITE_MOTION,
  type Link,
  type PageData,
  type SitePageInput,
  type SiteSettings,
  type Theme,
  validateSite,
} from '@platform/sitespec'
import { DEVICE_CSS } from './block-devices.ts'
import {
  asArray,
  asRecord,
  asString,
  type BlockRenderContext,
  basketLink,
  basketPageHref,
  chosenLink,
  escapeHtml,
  localizedRoute,
  parseValidVideoEmbed,
  type ResolvedPublicProductCard,
  relatedProductsGrid,
  renderBlockList,
  renderResolvedImage,
  resolvedImageAlt,
  resolveLinkHref,
  resolveProductGridItems,
  richTextToPlainResolved,
  SEARCH_PAGE_ID,
  SITE_CHROME,
  sanitizeHref,
  searchWords,
  siteChrome,
  type TranslatedSiteLocale,
} from './block-html.ts'
import { blockStylesInUse } from './block-style.ts'
import { type BreadcrumbScopes, publishedBreadcrumbScopes } from './breadcrumb.ts'
import { type BuyerChatWidgetAssets, getBuyerChatWidgetAssets, getBuyerChatWidgetCopy, renderBuyerChatWidgetHtml } from './buyer-chat-widget.ts'
import { getBuyerInquiryFlowAssets, renderBuyerInquiryFlowMainHtml } from './buyer-inquiry-flow.ts'
import { attachmentFieldCopy, basketCopy, generatedPageNavLabels } from './buyer-pages-templates.ts'
import { appendBuyerTemplatePages, type BuyerPagesCompileInput } from './buyer-site-pages.ts'
import { markCertificateOnlyPages } from './certificate-marks.ts'
import { FULL_BLOCK_REGISTRY } from './extended-blocks.ts'
import { scaleFontSizes } from './font-scale.ts'
import { limitInquiryFields, REFUSED_FIELD_JS } from './inquiry-field-limits.ts'
import { buildDeferredMotionJs, MOTION_LOADER_SNIPPET } from './motion-layer.ts'
import { extractRound2PlainText } from './round2-blocks-render.ts'
import { isolateLtrText } from './rtl-isolate.ts'
import { withCompanyFigures } from './shop-content.ts'
import { type SiteFonts, siteFonts } from './site-fonts.ts'
import { SPEC_LABEL_TRANSLATIONS, SPEC_OPTION_TRANSLATIONS } from './spec-label-translations.ts'
import { buildThemeCss } from './storefront-css.ts'
import { localizeSystemLabels } from './system-labels.ts'
import type {
  CompiledReleaseArtifact,
  CompileInquiryFormSettings,
  CompilePublicProductItem,
  CompilePublicSpecAttribute,
  RenderAssetMeta,
  SearchIndexDocument,
  SiteSpec,
} from './types.ts'
import { hasMerchantContent, localizeDefaultWording, statedDownloadsFaq, withoutUnfilledExamples } from './unfilled-examples.ts'

export { type ResolvedPublicProductCard, SITE_CHROME, type SiteChrome, siteChrome, type TranslatedSiteLocale } from './block-html.ts'

const EMPTY_PUBLIC_PRODUCTS: ReadonlyMap<string, ResolvedPublicProductCard> = new Map()

export interface CompileInput {
  readonly tenantId: string
  readonly releaseId: string
  readonly baseUrl: string
  readonly trustLevel: TrustLevel
  readonly servingState?: StorefrontServingState
  readonly today: string
  readonly site: SiteSpec
  readonly theme: Theme
  readonly confirmedFacts: ReadonlyMap<string, FactRecord>
  readonly assets: ReadonlyMap<string, RenderAssetMeta>
  /** A published site: an image that is not in `assets` is left out, never linked to an address without a file */
  readonly omitMissingImages?: boolean
  readonly products?: readonly CompilePublicProductItem[]
  readonly publicSpecAttributes?: readonly CompilePublicSpecAttribute[]
  /** Names of option codes, by attribute key and language */
  readonly factEnumLabels?: FactEnumLabels
  readonly buyerPages?: BuyerPagesCompileInput
  readonly enableStorefrontChat?: boolean
  readonly inquiryForm?: CompileInquiryFormSettings
  readonly turnstileSiteKey?: string
}

interface CompileContext extends BlockRenderContext {
  readonly settings: SiteSettings
  readonly pagesById: ReadonlyMap<string, SitePageInput>
  /** menu entries for the generated pages, after the saved menu */
  readonly generatedNav: readonly NavEntry[]
  /** C10-06: the site publishes /privacy-center, so the footer may link to it */
  readonly hasPrivacyCenter?: boolean
}

const SOCIAL_PLATFORM_NAMES: Record<SiteSettings['footer']['social'][number]['platform'], string> = {
  facebook: 'Facebook',
  instagram: 'Instagram',
  linkedin: 'LinkedIn',
  youtube: 'YouTube',
  tiktok: 'TikTok',
  x: 'X',
  pinterest: 'Pinterest',
  whatsapp: 'WhatsApp',
  wechat: 'WeChat',
  zalo: 'Zalo',
}

function sha256Short(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex').slice(0, 12)
}

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
}

function localizeText(map: Partial<Record<SiteLocale, string>> | undefined, locale: SiteLocale, defaultLocale: SiteLocale, fallback = ''): string {
  if (!map) return fallback
  const direct = map[locale]
  if (typeof direct === 'string' && direct.length > 0) return direct
  const def = map[defaultLocale]
  if (typeof def === 'string' && def.length > 0) return def
  const first = Object.values(map).find((v) => typeof v === 'string' && v.length > 0)
  return first ?? fallback
}

function routeToFilePath(route: string, pageType: SitePageInput['type'], locale: SiteLocale, defaultLocale: SiteLocale): string {
  if (pageType === 'NOT_FOUND') {
    return locale === defaultLocale ? '404.html' : `${locale}/404.html`
  }
  const locRoute = localizedRoute(route, locale, defaultLocale)
  const trimmed = locRoute.replace(/^\/+|\/+$/g, '')
  return trimmed.length === 0 ? 'index.html' : `${trimmed}/index.html`
}

const NEVER_PUBLIC_SPEC_KEYS: ReadonlySet<string> = new Set(['cost_price', 'floor_price', 'unit_cost', 'bottom_price'])

const ORIGIN_COUNTRY_ENUM_LABELS: Readonly<Partial<Record<SiteLocale, Readonly<Record<string, string>>>>> = {
  en: { CN: 'China', VN: 'Vietnam', MY: 'Malaysia', SG: 'Singapore', OTHER: 'Other' },
  'zh-CN': { CN: '中国', VN: '越南', MY: '马来西亚', SG: '新加坡', OTHER: '其他地区' },
  'zh-TW': { CN: '中國', VN: '越南', MY: '馬來西亞', SG: '新加坡', OTHER: '其他地區' },
}

const CRI_RA_ENUM_LABELS: Readonly<Partial<Record<SiteLocale, Readonly<Record<string, string>>>>> = {
  en: { ra70: 'CRI ≥ 70', ra80: 'CRI ≥ 80', ra90: 'CRI ≥ 90', ra95: 'CRI ≥ 95' },
  'zh-CN': { ra70: 'Ra ≥ 70', ra80: 'Ra ≥ 80', ra90: 'Ra ≥ 90', ra95: 'Ra ≥ 95' },
  'zh-TW': { ra70: 'Ra ≥ 70', ra80: 'Ra ≥ 80', ra90: 'Ra ≥ 90', ra95: 'Ra ≥ 95' },
}

/** B6 通用层与行业包明确定义的对外公开产品规格属性顺序与多语言标签（严禁含成本/底价等内部属性） */
const PUBLIC_SPEC_ATTRIBUTES: readonly CompilePublicSpecAttribute[] = [
  { key: 'model_number', labels: { en: 'Model Number / SKU', 'zh-CN': '产品型号 / SKU', 'zh-TW': '產品型號 / SKU' } },
  { key: 'dimensions', labels: { en: 'Product Dimensions', 'zh-CN': '外形尺寸', 'zh-TW': '外形尺寸' } },
  { key: 'weight', labels: { en: 'Net Weight', 'zh-CN': '产品净重', 'zh-TW': '產品淨重' } },
  { key: 'material', labels: { en: 'Primary Material', 'zh-CN': '主体材质', 'zh-TW': '主體材質' } },
  { key: 'color_options', labels: { en: 'Available Colors / Finishes', 'zh-CN': '可选颜色 / 表面处理', 'zh-TW': '可選顏色 / 表面處理' } },
  { key: 'moq', labels: { en: 'Minimum Order Quantity (MOQ)', 'zh-CN': '最小起订量 (MOQ)', 'zh-TW': '最小起訂量 (MOQ)' } },
  { key: 'lead_time_days', labels: { en: 'Standard Lead Time', 'zh-CN': '标准交期', 'zh-TW': '標準交期' } },
  {
    key: 'origin_country',
    labels: { en: 'Country of Origin', 'zh-CN': '原产地', 'zh-TW': '原產地' },
    enumLabels: ORIGIN_COUNTRY_ENUM_LABELS,
  },
  { key: 'warranty_months', labels: { en: 'Warranty Period', 'zh-CN': '质保期限', 'zh-TW': '質保期限' } },
  { key: 'certifications', labels: { en: 'Product Certifications', 'zh-CN': '持有产品认证', 'zh-TW': '持有產品認證' } },
  { key: 'packaging_spec', labels: { en: 'Packaging Specification', 'zh-CN': '包装规格与箱规', 'zh-TW': '包裝規格與箱規' } },
  { key: 'oem_odm_supported', labels: { en: 'OEM / ODM Customization', 'zh-CN': '支持 OEM / ODM 定制', 'zh-TW': '支援 OEM / ODM 客製' } },
  { key: 'spec_effective_date', labels: { en: 'Specification Effective Date', 'zh-CN': '规格生效日期', 'zh-TW': '規格生效日期' } },
  { key: 'wattage', labels: { en: 'Rated Wattage', 'zh-CN': '额定功率', 'zh-TW': '額定功率' } },
  { key: 'luminous_flux', labels: { en: 'Luminous Flux', 'zh-CN': '光通量', 'zh-TW': '光通量' } },
  { key: 'luminous_efficacy', labels: { en: 'Luminous Efficacy', 'zh-CN': '光效', 'zh-TW': '光效' } },
  { key: 'color_temperature_cct', labels: { en: 'Color Temperature (CCT)', 'zh-CN': '色温 (CCT)', 'zh-TW': '色溫 (CCT)' } },
  {
    key: 'cri_ra',
    labels: { en: 'Color Rendering Index (CRI)', 'zh-CN': '显色指数 (CRI)', 'zh-TW': '演色性指數 (CRI)' },
    enumLabels: CRI_RA_ENUM_LABELS,
  },
  { key: 'beam_angle', labels: { en: 'Beam Angle', 'zh-CN': '光束角', 'zh-TW': '光束角' } },
  { key: 'ip_rating', labels: { en: 'Ingress Protection (IP)', 'zh-CN': '防护等级 (IP)', 'zh-TW': '防護等級 (IP)' } },
  { key: 'ik_rating', labels: { en: 'Impact Protection (IK)', 'zh-CN': '抗冲击等级 (IK)', 'zh-TW': '抗衝擊等級 (IK)' } },
  { key: 'input_voltage', labels: { en: 'Input Voltage', 'zh-CN': '输入电压', 'zh-TW': '輸入電壓' } },
  { key: 'power_factor', labels: { en: 'Power Factor (PF)', 'zh-CN': '功率因数 (PF)', 'zh-TW': '功率因數 (PF)' } },
  { key: 'lifespan_hours', labels: { en: 'Rated Lifespan', 'zh-CN': '额定寿命', 'zh-TW': '額定壽命' } },
  { key: 'dimming_protocol', labels: { en: 'Dimming Protocol', 'zh-CN': '调光协议', 'zh-TW': '調光協定' } },
  { key: 'rated_power', labels: { en: 'Rated Power', 'zh-CN': '额定功率', 'zh-TW': '額定功率' } },
  { key: 'voltage_frequency', labels: { en: 'Voltage & Frequency', 'zh-CN': '额定电压与频率', 'zh-TW': '額定電壓與頻率' } },
  { key: 'capacity_liters', labels: { en: 'Capacity', 'zh-CN': '额定容量', 'zh-TW': '額定容量' } },
  { key: 'noise_level_db', labels: { en: 'Noise Level', 'zh-CN': '运行噪音', 'zh-TW': '運行噪音' } },
  { key: 'cord_length', labels: { en: 'Power Cord Length', 'zh-CN': '电源线长度', 'zh-TW': '電源線長度' } },
  { key: 'plug_type', labels: { en: 'Plug Standard', 'zh-CN': '插头制式', 'zh-TW': '插頭制式' } },
  { key: 'food_contact_material', labels: { en: 'Food-Contact Material', 'zh-CN': '食品接触材质', 'zh-TW': '食品接觸材質' } },
  { key: 'heating_method', labels: { en: 'Heating Method', 'zh-CN': '加热方式', 'zh-TW': '加熱方式' } },
]

const DEFAULT_PUBLIC_SPEC_ATTRIBUTES: readonly CompilePublicSpecAttribute[] = PUBLIC_SPEC_ATTRIBUTES.map((a) => ({
  ...a,
  labels: { ...a.labels, ...(SPEC_LABEL_TRANSLATIONS.ar?.[a.key] ? { ar: SPEC_LABEL_TRANSLATIONS.ar[a.key] } : {}) },
  ...(a.enumLabels ? { enumLabels: { ...SPEC_OPTION_TRANSLATIONS[a.key], ...a.enumLabels } } : {}),
}))

export type FactEnumLabels = Readonly<Record<string, Partial<Record<SiteLocale, Readonly<Record<string, string>>>>>>

/** The name of a known specification attribute in the page's language, if it has one there */
export function publicSpecLabel(attributeKey: string, locale: SiteLocale): string | undefined {
  return DEFAULT_PUBLIC_SPEC_ATTRIBUTES.find((a) => a.key === attributeKey)?.labels?.[locale] ?? SPEC_LABEL_TRANSLATIONS[locale]?.[attributeKey]
}

/** A fact as page text: an option code reads as its name, and IP or IK ratings in their usual capitals */
function formatPageFactValue(fact: ResolvableFact, locale: SiteLocale, enumLabels: FactEnumLabels | undefined): string {
  const attributeKey = fact.attributeKey ?? ''
  if (fact.value.t === 'enum' && (attributeKey === 'ip_rating' || attributeKey === 'ik_rating')) return fact.value.code.toUpperCase()
  const labels = enumLabels?.[attributeKey]?.[locale] ?? DEFAULT_PUBLIC_SPEC_ATTRIBUTES.find((a) => a.key === attributeKey)?.enumLabels?.[locale]
  return formatFactValue(fact.value, locale, { ...(attributeKey ? { attributeKey } : {}), ...(labels ? { enumLabels: labels } : {}) })
}

function humanizeSpecAttributeKey(rawKey: string): string {
  return rawKey
    .replace(/^x_/, '')
    .replace(/[_-]+/g, ' ')
    .trim()
    .replace(/\b[a-z]/g, (ch) => ch.toUpperCase())
}

function isFactExplicitlyNonPublic(fact: FactRecord): boolean {
  const extra = fact as unknown as {
    dataLevel?: unknown
    publicVisible?: unknown
    publicOnSite?: unknown
    isPublic?: unknown
    supersededByFactId?: unknown
  }
  if (typeof extra.supersededByFactId === 'string' && extra.supersededByFactId.length > 0) return true
  if (extra.dataLevel !== undefined && extra.dataLevel !== 'PUBLIC') return true
  if (extra.publicVisible === false || extra.publicOnSite === false || extra.isPublic === false) return true
  return false
}

function isFactExplicitlyMarkedPublic(fact: FactRecord): boolean {
  const extra = fact as unknown as {
    dataLevel?: unknown
    publicVisible?: unknown
    publicOnSite?: unknown
    isPublic?: unknown
  }
  return extra.dataLevel === 'PUBLIC' || extra.publicVisible === true || extra.publicOnSite === true || extra.isPublic === true
}

export function resolveProductSpecRowsForLocale(params: {
  readonly productId: string
  readonly confirmedFacts: ReadonlyMap<string, FactRecord>
  readonly today: string
  readonly locale: SiteLocale
  readonly defaultLocale: SiteLocale
  readonly publicSpecAttributes?: readonly CompilePublicSpecAttribute[]
}): readonly { readonly label: string; readonly value: string }[] {
  const targetProductId = params.productId.trim().toLowerCase()
  if (!targetProductId) return []

  const sortedFacts = [...params.confirmedFacts.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const factByAttrKey = new Map<string, FactRecord>()
  for (const fact of sortedFacts) {
    if (fact.subjectType !== 'PRODUCT') continue
    if (typeof fact.subjectId !== 'string' || fact.subjectId.trim().toLowerCase() !== targetProductId) continue
    if (!isFactUsable({ status: fact.status, valid_until: fact.validUntil }, params.today)) continue
    if (isFactExplicitlyNonPublic(fact)) continue
    const attrKey = fact.attributeKey.trim().toLowerCase()
    if (!attrKey || NEVER_PUBLIC_SPEC_KEYS.has(attrKey)) continue
    if (!factByAttrKey.has(attrKey)) {
      factByAttrKey.set(attrKey, fact)
    }
  }
  if (factByAttrKey.size === 0) return []

  const dictionary = params.publicSpecAttributes ?? DEFAULT_PUBLIC_SPEC_ATTRIBUTES
  const rows: { readonly label: string; readonly value: string }[] = []

  for (const def of dictionary) {
    const attrKey = def.key.trim().toLowerCase()
    if (!attrKey || NEVER_PUBLIC_SPEC_KEYS.has(attrKey)) continue
    if (def.publicVisible === false) continue
    if (def.dataLevel !== undefined && def.dataLevel !== 'PUBLIC') continue
    const fact = factByAttrKey.get(attrKey)
    if (!fact) continue
    factByAttrKey.delete(attrKey)

    const label = (localizeText(def.labels, params.locale, params.defaultLocale) || humanizeSpecAttributeKey(attrKey)).trim()
    const enumMap = def.enumLabels?.[params.locale] ?? def.enumLabels?.[params.defaultLocale]
    const value = formatFactValue(fact.value, params.locale, { attributeKey: fact.attributeKey, ...(enumMap ? { enumLabels: enumMap } : {}) }).trim()
    if (label && value) {
      rows.push({ label, value })
    }
  }

  if (params.publicSpecAttributes === undefined && factByAttrKey.size > 0) {
    const remaining = [...factByAttrKey.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    for (const [attrKey, fact] of remaining) {
      if (!isFactExplicitlyMarkedPublic(fact)) continue
      const label = humanizeSpecAttributeKey(attrKey).trim()
      const value = formatFactValue(fact.value, params.locale, { attributeKey: fact.attributeKey }).trim()
      if (label && value) {
        rows.push({ label, value })
      }
    }
  }

  return rows
}

function extractPlainTextFromBlocks(blocks: readonly unknown[], ctx: CompileContext): string {
  const parts: string[] = []
  const appendTableCells = (cells: unknown): void => {
    for (const cell of asArray(cells)) parts.push(asString(cell))
  }
  const visit = (list: readonly unknown[]): void => {
    for (const raw of list) {
      const block = raw as ComponentData
      const props = asRecord(block.props)
      const source = asRecord(props.source)
      if (block.type === 'SpecTable' && source.kind === 'product') {
        const resolvedRows = ctx.productSpecRows(asString(source.productId))
        if (resolvedRows.length === 0) continue
        if (typeof props.title === 'string' && props.title.trim().length > 0) parts.push(props.title.trim())
        for (const row of resolvedRows) {
          parts.push(row.label)
          parts.push(row.value)
        }
        continue
      }
      for (const key of ['eyebrow', 'headline', 'subheadline', 'title', 'intro', 'summary', 'text', 'address', 'caption', 'templateDisclaimer']) {
        const val = props[key]
        if (typeof val === 'string' && val.trim().length > 0) parts.push(val.trim())
      }
      for (const extra of extractRound2PlainText(block)) parts.push(extra)
      if (block.type === 'OemProcess') {
        // Index only the two step fields rendered on the page, in display order.
        for (const rawStep of asArray(props.steps)) {
          const step = asRecord(rawStep)
          parts.push(asString(step.title), asString(step.description))
        }
      }
      if (block.type === 'VariantSelector') {
        parts.push(asString(props.attributeLabel))
        for (const option of asArray(props.options)) parts.push(asString(asRecord(option).label))
      }
      if (block.type === 'ComparisonTable') {
        appendTableCells(props.columns)
        for (const rawRow of asArray(props.rows)) {
          const row = asRecord(rawRow)
          parts.push(asString(row.feature))
          appendTableCells(row.values)
        }
      } else if (block.type === 'DataTable') {
        appendTableCells(props.headers)
        for (const row of asArray(props.rows)) appendTableCells(row)
      }
      if (block.type === 'Pricing') {
        const plan = asRecord(props.plan)
        if (plan.kind === 'tiers') {
          for (const tier of asArray(plan.tiers)) parts.push(asString(asRecord(tier).name))
        }
      }
      if (Array.isArray(props.posts)) {
        for (const post of props.posts) {
          const caption = asRecord(post).caption
          if (typeof caption === 'string') parts.push(caption)
        }
      }
      if (props.content) parts.push(richTextToPlainResolved(props.content))
      if (props.story) parts.push(richTextToPlainResolved(props.story))
      if (props.body) parts.push(richTextToPlainResolved(props.body))
      if (Array.isArray(props.items)) {
        for (const item of props.items) {
          if (item && typeof item === 'object') {
            const rec = item as Record<string, unknown>
            if (typeof rec.type === 'string' && rec.props) {
              visit([rec])
            } else {
              for (const k of ['label', 'title', 'text', 'value', 'question', 'heading', 'quote', 'company', 'name', 'caption']) {
                if (typeof rec[k] === 'string') parts.push(rec[k] as string)
              }
              if (block.type === 'CaseStudies' && typeof rec.summary === 'string') parts.push(rec.summary)
              if (rec.answer) parts.push(richTextToPlainResolved(rec.answer))
              if (rec.body) parts.push(richTextToPlainResolved(rec.body))
              if (rec.content) parts.push(richTextToPlainResolved(rec.content))
            }
          }
        }
      }
      if (Array.isArray(source.rows)) {
        for (const row of source.rows) {
          const r = asRecord(row)
          if (typeof r.label === 'string') parts.push(r.label)
          if (typeof r.value === 'string') parts.push(r.value)
        }
      }
      if (block.type === 'ProductGrid' || block.type === 'RelatedProducts') {
        for (const item of resolveProductGridItems(block.type === 'RelatedProducts' ? relatedProductsGrid(props) : props, ctx)) {
          parts.push(item.name)
          if (item.summary) parts.push(item.summary)
        }
      }
      if (block.type === 'CertificateWall') {
        // Match the rendered list: selected values are already localized; all-mode ignores map insertion order.
        if (source.kind === 'selected') {
          for (const value of asArray(source.certificates)) parts.push(asString(value))
        } else if (source.kind === 'all') {
          for (const name of ctx.certificateNames()) parts.push(name)
        }
      }
      for (const slotKey of ['children', 'first', 'second', 'third']) {
        if (Array.isArray(props[slotKey])) visit(props[slotKey] as unknown[])
      }
    }
  }
  visit(blocks)
  return parts.join(' ').replace(/\s+/g, ' ').trim()
}

function extractKeywords(title: string, excerpt: string): string[] {
  const tokens = `${title} ${excerpt}`
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fff]+/i)
    .filter((w) => w.length >= 2)
  const seen = new Set<string>()
  const out: string[] = []
  for (const t of tokens) {
    if (!seen.has(t)) {
      seen.add(t)
      out.push(t)
      if (out.length >= 16) break
    }
  }
  return out
}

interface InteractiveNeeds {
  readonly hasForm: boolean
  readonly hasSubscribe: boolean
  readonly hasCatalogFilter: boolean
  readonly hasCarousel: boolean
  readonly hasScrollingCarousel: boolean
  readonly hasLangSwitcher: boolean
  readonly hasCart: boolean
  readonly hasVideoTrigger: boolean
  readonly hasDialogFallback: boolean
  readonly hasShowcaseControls: boolean
  readonly hasSearch: boolean
  readonly hasTurnstile: boolean
  readonly ga4MeasurementId: string | null
  readonly metaPixelId: string | null
}

function hasAnyInteractiveNeed(needs: InteractiveNeeds): boolean {
  return (
    needs.hasForm ||
    needs.hasSubscribe ||
    needs.hasCatalogFilter ||
    needs.hasCarousel ||
    needs.hasLangSwitcher ||
    needs.hasCart ||
    needs.hasVideoTrigger ||
    needs.hasDialogFallback ||
    needs.hasShowcaseControls ||
    needs.hasSearch ||
    needs.ga4MeasurementId !== null ||
    needs.metaPixelId !== null
  )
}

function buildInteractiveJs(flags: InteractiveNeeds): string {
  const parts: string[] = ['(function () {', '  "use strict";']
  parts.push(...MOTION_LOADER_SNIPPET)
  if (flags.hasCarousel) {
    parts.push(
      '  document.querySelectorAll("[data-carousel]").forEach(function (root) {',
      '    var slides = root.querySelectorAll(".carousel-slide");',
      '    if (slides.length < 2) return;',
      '    var idx = 0;',
      '    function show(n) {',
      '      slides[idx].classList.remove("is-active");',
      '      idx = (n + slides.length) % slides.length;',
      '      slides[idx].classList.add("is-active");',
      '    }',
      '    var prev = root.querySelector(".carousel-prev");',
      '    var next = root.querySelector(".carousel-next");',
      '    if (prev) prev.addEventListener("click", function () { show(idx - 1); });',
      '    if (next) next.addEventListener("click", function () { show(idx + 1); });',
      '  });',
    )
  }
  if (flags.hasScrollingCarousel) {
    // where the pictures stand says which one is shown, so a swipe and the buttons never disagree
    parts.push(
      '  document.querySelectorAll("[data-carousel-scroll]").forEach(function (root) {',
      '    var track = root.querySelector(".carousel-track");',
      '    var slides = root.querySelectorAll(".carousel-slide");',
      '    if (!track || slides.length < 2) return;',
      '    var target = null, idle;',
      '    function step(by) {',
      '      var rtl = getComputedStyle(track).direction === "rtl";',
      '      var edge = rtl ? "right" : "left";',
      '      var start = track.getBoundingClientRect()[edge];',
      '      var away = Array.prototype.map.call(slides, function (s) { return Math.abs(s.getBoundingClientRect()[edge] - start); });',
      // while the pictures are still on their way, the next click counts from where they are going
      '      var at = target === null ? away.indexOf(Math.min.apply(null, away)) : target;',
      '      target = (at + by + slides.length) % slides.length;',
      '      var to = slides[target];',
      '      track.scrollTo({ left: track.scrollLeft + to.getBoundingClientRect()[edge] - start });',
      '    }',
      '    function settled() { clearTimeout(idle); idle = setTimeout(function () { target = null; }, 200); }',
      '    track.addEventListener("scroll", settled);',
      '    ["pointerdown", "touchstart", "wheel", "keydown"].forEach(function (type) { track.addEventListener(type, function () { target = null; }, { passive: true }); });',
      '    var prev = root.querySelector(".carousel-prev");',
      '    var next = root.querySelector(".carousel-next");',
      '    if (prev) prev.addEventListener("click", function () { step(-1); });',
      '    if (next) next.addEventListener("click", function () { step(1); });',
      '  });',
    )
  }
  if (flags.hasForm) {
    parts.push(
      '  if (typeof document.addEventListener === "function") document.addEventListener("click", function (ev) {',
      '    var el = ev.target && typeof ev.target.closest === "function" ? ev.target.closest(\'a[href="#inquiry"]\') : null;',
      '    if (!el) return;',
      // the line the shell adds under #inquiry only links on to the form: the script goes there at once
      '    var anchor = document.getElementById("inquiry");',
      '    if (anchor && !(anchor.getAttribute && anchor.getAttribute("data-inquiry-fallback"))) return;',
      '    var localForm = document.querySelector("form[data-inquiry-form]");',
      '    if (localForm) {',
      '      ev.preventDefault();',
      '      var dlg = typeof localForm.closest === "function" ? localForm.closest("dialog") : null;',
      '      if (dlg && typeof dlg.showModal === "function" && !dlg.open) { dlg.showModal(); return; }',
      '      var target = (typeof localForm.closest === "function" && localForm.closest("section")) || localForm;',
      '      if (typeof target.scrollIntoView === "function") target.scrollIntoView({ behavior: "smooth", block: "start" });',
      '      return;',
      '    }',
      '    var meta = document.querySelector(\'meta[name="inquiry-fallback"]\');',
      '    var fb = meta && meta.getAttribute("content");',
      '    if (fb && typeof window !== "undefined" && window.location && typeof window.location.assign === "function") {',
      '      ev.preventDefault();',
      '      window.location.assign(fb);',
      '    }',
      '  });',
      REFUSED_FIELD_JS,
      // 202 只认 /inquiry 页面同款耐久回执；重试沿用同一幂等键，改过内容才换新键。
      '  function extractPlainVerifiedInquiryId(httpStatus, parsedOk, data) {',
      '    if (!parsedOk || !data || typeof data !== "object" || Array.isArray(data)) return "";',
      '    if (data.error !== undefined || data.code !== undefined || data.ok === false) return "";',
      '    if (httpStatus === 202) return data.accepted === true && typeof data.receiptRef === "string" && /^INQ-[0-9A-F]{16}$/.test(data.receiptRef) ? data.receiptRef : "";',
      '    if (httpStatus !== 200 && httpStatus !== 201) return "";',
      '    if (data.deduplicated !== undefined && typeof data.deduplicated !== "boolean") return "";',
      '    if (typeof data.inquiryId !== "string") return "";',
      '    var trimmed = data.inquiryId.trim();',
      '    if (!trimmed || !/^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/.test(trimmed)) return "";',
      '    if (/^(null|undefined|true|false|nan|none|pending|unknown)$/i.test(trimmed)) return "";',
      '    return trimmed;',
      '  }',
      // Without a chosen file the empty picker is left out; with files the fields travel as one JSON part, as from the basket page
      '  function withFiles(form, body) {',
      '    var picker = typeof form.querySelector === "function" ? form.querySelector(\'input[type="file"]\') : null;',
      '    var files = picker && picker.files ? Array.prototype.slice.call(picker.files) : [];',
      '    if (typeof body.delete === "function") body.delete("attachments");',
      '    if (!files.length) return { body: body, headers: { "X-Inquiry-Receipt-Mode": "durable-ref" } };',
      '    var fields = {};',
      '    body.forEach(function (value, name) { fields[name] = String(value); });',
      '    if (fields.consent) fields.consent = true;',
      '    if (fields.quantity) fields.requestedQuantity = Number(fields.quantity);',
      '    if (location.pathname) fields.landingPath = location.pathname;',
      '    var data = new FormData();',
      '    data.append("payload", JSON.stringify(fields));',
      '    files.forEach(function (file) { data.append("attachments", file); });',
      '    return { body: data, headers: { "X-Inquiry-Receipt-Mode": "durable-ref", "X-Inquiry-Attachments": "1" }, files: files.map(function (f) { return [f.name, f.size]; }) };',
      '  }',
      '  function fileFault(form, res) {',
      '    var picker = typeof form.querySelector === "function" ? form.querySelector(\'input[type="file"]\') : null;',
      '    var code = res.data && res.data.code ? res.data.code : res.status === 413 ? "attachment_too_large" : "";',
      '    return picker && code ? picker.getAttribute("data-msg-" + code) || "" : "";',
      '  }',
      // A confirmed receipt takes the place of the form, so nothing is left to send twice; focus reads it out
      '  function settlePlainForm(form, text, id) {',
      '    if (typeof form.before !== "function") return;',
      '    var done = document.createElement("div");',
      '    done.className = "card";',
      '    done.setAttribute("data-inquiry-done", "");',
      '    done.setAttribute("tabindex", "-1");',
      '    var at = text.lastIndexOf(id);',
      '    done.textContent = text.slice(0, at);',
      '    var code = document.createElement("bdi");',
      '    code.textContent = id;',
      '    code.style.whiteSpace = "nowrap";',
      '    done.appendChild(code);',
      '    done.appendChild(document.createTextNode(text.slice(at + id.length)));',
      '    form.before(done);',
      '    form.hidden = true;',
      '    done.focus();',
      '  }',
      '  function postPlainForm(form, body) {',
      '    var sent = "";',
      '    if (typeof body.forEach === "function") body.forEach(function (value, name) { if (name !== "cf-turnstile-response" && name !== "idempotencyKey") sent += JSON.stringify([name, String(value)]); });',
      '    var out = withFiles(form, body);',
      '    if (out.files) sent += JSON.stringify(out.files);',
      '    if (!form.plainFormKey || form.plainFormSent !== sent) form.plainFormKey = typeof crypto === "object" && crypto && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : "inq-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 12);',
      '    form.plainFormSent = sent;',
      '    if (typeof body.set === "function") body.set("idempotencyKey", form.plainFormKey);',
      '    if (out.files) out.body.set("payload", JSON.stringify(Object.assign(JSON.parse(out.body.get("payload")), { idempotencyKey: form.plainFormKey })));',
      '    return fetch(form.getAttribute("action") || "/_api/inquiry", { method: "POST", headers: out.headers, body: out.body })',
      '      .then(function (r) {',
      '        var reader = typeof r.clone === "function" ? r.clone() : r;',
      '        var readText = typeof reader.text === "function" ? reader.text() : Promise.resolve("");',
      '        return readText.then(function (raw) {',
      '          try {',
      '            return { ok: r.ok, status: r.status, parsedOk: true, data: JSON.parse(raw) };',
      '          } catch (_e) {',
      '            return { ok: r.ok, status: r.status, parsedOk: false, data: null };',
      '          }',
      '        });',
      '      });',
      '  }',
    )
  }
  if (flags.hasForm && flags.hasTurnstile) {
    parts.push(
      '  var formLocale = (function () {',
      '    var rootEl = typeof document !== "undefined" ? document.documentElement : null;',
      '    var l = (rootEl && typeof rootEl.getAttribute === "function" ? rootEl.getAttribute("lang") || "en" : "en").toLowerCase();',
      '    if (l.indexOf("zh-tw") === 0 || l.indexOf("zh-hk") === 0 || l.indexOf("zh-hant") === 0) return "zh-TW";',
      '    if (l.indexOf("zh") === 0) return "zh-CN";',
      '    if (l.indexOf("ar") === 0) return "ar";',
      '    return "en";',
      '  })();',
      '  var formMessages = {',
      '    en: { submitted: "Submitted", reference: "Reference: {id}", unconfirmed: "Acceptance could not be confirmed. Your entries are preserved.", subscribed: "Subscribed", turnstileRequired: "Please complete the human verification check before submitting.", forbidden: "Human verification failed. Please retry.", rateLimited: "Too many submissions. Please try again later.", unavailable: "Verification service is temporarily unavailable. Please try again shortly.", failed: "Submission failed. Please check your input and try again.", network: "Network error. Please check your connection and try again." },',
      '    "zh-CN": { submitted: "已提交", reference: "回执编号：{id}", unconfirmed: "未能确认受理回执，您填写的内容已保留。", subscribed: "已订阅", turnstileRequired: "请先完成人机验证后再提交。", forbidden: "人机验证未通过，请重试。", rateLimited: "提交过于频繁，请稍后再试。", unavailable: "验证服务暂不可用，请稍后再试。", failed: "提交失败，请检查填写内容后重试。", network: "网络异常，请检查网络连接后重试。" },',
      '    "zh-TW": { submitted: "已提交", reference: "回執編號：{id}", unconfirmed: "未能確認受理回執，您填寫的內容已保留。", subscribed: "已訂閱", turnstileRequired: "請先完成人機驗證後再提交。", forbidden: "人機驗證未通過，請重試。", rateLimited: "提交過於頻繁，請稍後再試。", unavailable: "驗證服務暫不可用，請稍後再試。", failed: "提交失敗，請檢查填寫內容後重試。", network: "網路異常，請檢查網路連線後重試。" },',
      '    ar: { submitted: "تم الإرسال", reference: "المرجع: {id}", unconfirmed: "تعذّر تأكيد استلام الطلب. تم الاحتفاظ بما أدخلته.", subscribed: "تم الاشتراك", turnstileRequired: "يرجى إكمال التحقق من أنك إنسان قبل الإرسال.", forbidden: "فشل التحقق. يرجى المحاولة مرة أخرى.", rateLimited: "محاولات كثيرة جداً. يرجى المحاولة لاحقاً.", unavailable: "خدمة التحقق غير متاحة مؤقتاً. يرجى المحاولة بعد قليل.", failed: "تعذّر الإرسال. يرجى التحقق من المدخلات والمحاولة مرة أخرى.", network: "خطأ في الشبكة. يرجى التحقق من اتصالك والمحاولة مرة أخرى." }',
      '  };',
      '  var fm = formMessages[formLocale] || formMessages.en;',
      '  function statusForError(code) {',
      '    if (code === 403) return fm.forbidden;',
      '    if (code === 429) return fm.rateLimited;',
      '    if (code === 503) return fm.unavailable;',
      '    return fm.failed;',
      '  }',
      '  var turnstileLoaded = false;',
      '  function ensureTurnstileScript() {',
      '    if (turnstileLoaded || !document.querySelector("[data-turnstile-container][data-sitekey]")) return;',
      '    turnstileLoaded = true;',
      '    if (document.querySelector(\'script[src*="challenges.cloudflare.com/turnstile/"]\')) return;',
      '    var s = document.createElement("script");',
      '    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js";',
      '    s.async = true;',
      '    s.defer = true;',
      '    if (document.head) document.head.appendChild(s);',
      '  }',
      '  document.querySelectorAll("form[data-inquiry-form]").forEach(function (form) {',
      '    var tsBox = form.querySelector("[data-turnstile-container][data-sitekey]");',
      '    if (tsBox) {',
      '      form.addEventListener("focusin", ensureTurnstileScript, { once: true });',
      '      form.addEventListener("pointerenter", ensureTurnstileScript, { once: true });',
      '    }',
      '    form.addEventListener("submit", function (ev) {',
      '      ev.preventDefault();',
      '      var status = form.querySelector(".form-status");',
      '      var body = new FormData(form);',
      '      if (tsBox) {',
      '        ensureTurnstileScript();',
      '        var tsToken = String(body.get("cf-turnstile-response") || "").trim();',
      '        if (!tsToken) {',
      '          if (status) status.textContent = fm.turnstileRequired;',
      '          return;',
      '        }',
      '      }',
      '      var button = form.querySelector(\'[type="submit"]\');',
      '      if (button) button.disabled = true;',
      '      function freshCheck() { if (button) button.disabled = false; if (tsBox && window.turnstile) window.turnstile.reset(tsBox); }',
      '      postPlainForm(form, body)',
      '        .then(function (res) {',
      '          var id = res.ok ? extractPlainVerifiedInquiryId(res.status, res.parsedOk, res.data) : "";',
      '          freshCheck();',
      '          if (!status) return;',
      '          if (!id) { status.textContent = res.ok ? fm.unconfirmed : fileFault(form, res) || refusedField(form, res.data) || statusForError(res.status); return; }',
      '          var note = (form.getAttribute("data-success-message") || fm.submitted) + (res.status === 202 ? " " + fm.reference.replace("{id}", id) : "");',
      '          status.textContent = note;',
      '          settlePlainForm(form, note.indexOf(id) < 0 ? note + " " + fm.reference.replace("{id}", id) : note, id);',
      '        })',
      '        .catch(function () { freshCheck(); if (status) status.textContent = fm.network; });',
      '    });',
      '  });',
    )
  } else if (flags.hasForm) {
    parts.push(
      '  function resolvePlainFormCopy(form) {',
      '    var langEl = typeof form.closest === "function" ? form.closest("[lang]") : null;',
      '    var rawLang = (langEl && typeof langEl.getAttribute === "function" && langEl.getAttribute("lang")) || (document.documentElement && typeof document.documentElement.getAttribute === "function" && document.documentElement.getAttribute("lang")) || (document.documentElement && document.documentElement.lang) || "en";',
      '    var low = String(rawLang).trim().toLowerCase();',
      '    if (low === "zh-tw" || low === "zh-hk" || low === "zh-mo" || low.indexOf("zh-hant") === 0) {',
      '      return {',
      '        sending: "正在送出…",',
      '        accepted: "已受理本次提交（回執編號：{id}）。",',
      '        reference: "回執編號：{id}",',
      '        unconfirmed: "未能確認受理回執（未取得有效回執編號），您填寫的內容已保留。",',
      '        network: "連線異常，受理狀態未確認，您填寫的內容已保留。",',
      '        rejected: "本次送出未被受理，您填寫的內容已保留，請檢查後重試。"',
      '      };',
      '    }',
      '    if (low.indexOf("ar") === 0) {',
      '      return {',
      '        sending: "جارٍ الإرسال…",',
      '        accepted: "تم قبول طلبك (المرجع: {id}).",',
      '        reference: "المرجع: {id}",',
      '        unconfirmed: "تعذّر تأكيد استلام الطلب. تم الاحتفاظ بما أدخلته.",',
      '        network: "انقطع الاتصال ولم يتم تأكيد القبول. تم الاحتفاظ بما أدخلته.",',
      '        rejected: "لم يُقبل الإرسال. تم الاحتفاظ بما أدخلته، يرجى التحقق والمحاولة مرة أخرى."',
      '      };',
      '    }',
      '    if (low.indexOf("zh") === 0) {',
      '      return {',
      '        sending: "正在提交…",',
      '        accepted: "已受理本次提交（回执编号：{id}）。",',
      '        reference: "回执编号：{id}",',
      '        unconfirmed: "未能确认受理回执（未返回有效回执编号），您填写的内容已保留。",',
      '        network: "连接异常，受理状态未确认，您填写的内容已保留。",',
      '        rejected: "本次提交未被受理，您填写的内容已保留，请检查后重试。"',
      '      };',
      '    }',
      '    return {',
      '      sending: "Submitting…",',
      '      accepted: "Submission accepted (reference: {id}).",',
      '      reference: "Reference: {id}",',
      '      unconfirmed: "Acceptance receipt could not be confirmed (missing valid inquiry ID). Your entries are preserved.",',
      '      network: "Connection interrupted; acceptance could not be confirmed. Your entries are preserved.",',
      '      rejected: "Submission was not accepted. Your entries are preserved—please check and try again."',
      '    };',
      '  }',
      '  function setPlainFormStatus(statusEl, text, state, inquiryId) {',
      '    if (!statusEl) return;',
      '    statusEl.textContent = text;',
      '    if (typeof statusEl.setAttribute === "function") {',
      '      if (state) statusEl.setAttribute("data-state", state);',
      '      else if (typeof statusEl.removeAttribute === "function") statusEl.removeAttribute("data-state");',
      '      if (inquiryId) statusEl.setAttribute("data-inquiry-id", inquiryId);',
      '      else if (typeof statusEl.removeAttribute === "function") statusEl.removeAttribute("data-inquiry-id");',
      '    }',
      '  }',
      '  document.querySelectorAll("form[data-inquiry-form]").forEach(function (form) {',
      '    form.addEventListener("submit", function (ev) {',
      '      ev.preventDefault();',
      '      if (typeof form.reportValidity === "function" && !form.reportValidity()) return;',
      '      var status = form.querySelector(".form-status");',
      '      var submitBtn = form.querySelector(\'[type="submit"]\');',
      '      var copy = resolvePlainFormCopy(form);',
      '      if (submitBtn) submitBtn.disabled = true;',
      '      setPlainFormStatus(status, copy.sending, "sending", "");',
      '      var body = new FormData(form);',
      '      postPlainForm(form, body)',
      '        .then(function (res) {',
      '          if (submitBtn) submitBtn.disabled = false;',
      '          if (!res.ok) {',
      '            setPlainFormStatus(status, fileFault(form, res) || refusedField(form, res.data) || copy.rejected, "error", "");',
      '            return;',
      '          }',
      '          var verifiedId = extractPlainVerifiedInquiryId(res.status, res.parsedOk, res.data);',
      '          if (!verifiedId) {',
      '            setPlainFormStatus(status, copy.unconfirmed, "unconfirmed", "");',
      '            return;',
      '          }',
      '          var customSuccess = (form.getAttribute("data-success-message") || "").trim();',
      '          var msg = !customSuccess ? copy.accepted.replace("{id}", verifiedId) : res.status === 202 ? customSuccess + " " + copy.reference.replace("{id}", verifiedId) : customSuccess;',
      '          setPlainFormStatus(status, msg, "accepted", verifiedId);',
      '          settlePlainForm(form, msg.indexOf(verifiedId) < 0 ? msg + " " + copy.reference.replace("{id}", verifiedId) : msg, verifiedId);',
      '        })',
      '        .catch(function () {',
      '          if (submitBtn) submitBtn.disabled = false;',
      '          setPlainFormStatus(status, copy.network, "unconfirmed", "");',
      '        });',
      '    });',
      '  });',
    )
  }
  if (flags.hasSubscribe) {
    parts.push(
      '  document.querySelectorAll("form[data-subscribe-form]").forEach(function (form) {',
      '    form.addEventListener("submit", function (ev) {',
      '      ev.preventDefault();',
      '      var status = form.querySelector(".form-status");',
      '      var body = new FormData(form);',
      '      fetch(form.getAttribute("action") || "/_api/subscribe", { method: "POST", body: body })',
      '        .then(function (r) { if (status) status.textContent = r.ok ? (form.getAttribute("data-success-message") || "Subscribed") : "Error"; })',
      '        .catch(function () { if (status) status.textContent = "Network error"; });',
      '    });',
      '  });',
    )
  }
  if (flags.hasCatalogFilter) {
    // a card stays when it shows one of the ticked options of every ticked group
    parts.push(
      '  document.querySelectorAll("form[data-catalog-filter]").forEach(function (form) {',
      '    var chosen = new URLSearchParams(window.location.search);',
      '    var groups = {};',
      '    form.querySelectorAll("input[type=checkbox]").forEach(function (box) {',
      '      if (chosen.getAll(box.name).indexOf(box.value) === -1) return;',
      '      box.checked = true;',
      '      (groups[box.name] = groups[box.name] || []).push(box.value.toLowerCase());',
      '    });',
      '    form.closest(".catalog-layout").querySelectorAll(".catalog-card").forEach(function (card) {',
      '      var text = card.textContent.toLowerCase();',
      '      var shown = Object.keys(groups).every(function (name) {',
      '        return groups[name].some(function (option) { return text.indexOf(option) !== -1; });',
      '      });',
      '      card.style.display = shown ? "" : "none";',
      '    });',
      '  });',
    )
  }
  if (flags.hasVideoTrigger) {
    parts.push(
      '  function activateVideoTrigger(btn) {',
      '    var box = btn.closest(".video-placeholder");',
      '    if (!box || box.querySelector("iframe")) return;',
      '    var provider = box.getAttribute("data-provider");',
      '    var vid = box.getAttribute("data-video-id") || "";',
      '    var src = provider === "youtube" ? "https://www.youtube-nocookie.com/embed/" + encodeURIComponent(vid) + "?autoplay=1" : provider === "vimeo" ? "https://player.vimeo.com/video/" + encodeURIComponent(vid) + "?autoplay=1" : "";',
      '    if (!src) return;',
      '    var frame = document.createElement("iframe");',
      '    frame.src = src;',
      '    frame.title = btn.getAttribute("aria-label") || "Video player";',
      '    frame.allow = "autoplay; fullscreen; picture-in-picture";',
      '    frame.allowFullscreen = true;',
      '    box.innerHTML = "";',
      '    box.appendChild(frame);',
      '    if (typeof frame.focus === "function") frame.focus();',
      '  }',
      '  document.querySelectorAll("[data-video-trigger]").forEach(function (btn) {',
      '    btn.addEventListener("click", function () { activateVideoTrigger(btn); });',
      '    btn.addEventListener("keydown", function (ev) {',
      '      if (ev.key === "Enter") { ev.preventDefault(); activateVideoTrigger(btn); }',
      '      else if (ev.key === " " || ev.key === "Spacebar") { ev.preventDefault(); }',
      '    });',
      '    btn.addEventListener("keyup", function (ev) {',
      '      if (ev.key === " " || ev.key === "Spacebar") { ev.preventDefault(); activateVideoTrigger(btn); }',
      '    });',
      '  });',
    )
  }
  if (flags.hasDialogFallback) {
    parts.push(
      '  if (typeof HTMLButtonElement !== "undefined" && !("commandForElement" in HTMLButtonElement.prototype)) {',
      '    document.querySelectorAll("[data-dialog-open]").forEach(function (btn) {',
      '      btn.addEventListener("click", function () {',
      '        var dlg = document.getElementById(btn.getAttribute("data-dialog-open") || "");',
      '        if (dlg && typeof dlg.showModal === "function") dlg.showModal();',
      '      });',
      '    });',
      '  }',
    )
  }
  if (flags.hasShowcaseControls) {
    parts.push(
      '  (function () {',
      '    var mqReduced = Boolean(typeof window === "object" && window && window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);',
      '    var mqLang = (document.documentElement && document.documentElement.lang) || "en";',
      '    var mqCopy = /^zh-(tw|hk|mo|hant)/i.test(mqLang)',
      '      ? { pause: "暫停", play: "播放", pauseLabel: "暫停自動捲動", playLabel: "恢復自動捲動", pausedMsg: "已暫停自動捲動", playingMsg: "已恢復自動捲動", staticNote: "已啟用減少動態效果，目前為靜態展示" }',
      '      : /^zh/i.test(mqLang)',
      '        ? { pause: "暂停", play: "播放", pauseLabel: "暂停自动滚动", playLabel: "恢复自动滚动", pausedMsg: "已暂停自动滚动", playingMsg: "已恢复自动滚动", staticNote: "已启用减少动效，当前为静态展示" }',
      '        : { pause: "Pause", play: "Play", pauseLabel: "Pause auto-scrolling", playLabel: "Play auto-scrolling", pausedMsg: "Auto-scrolling paused", playingMsg: "Auto-scrolling playing", staticNote: "Static display (reduced motion enabled)" };',
      '    document.querySelectorAll(".showcase-logo-marquee").forEach(function (sec) {',
      '      if (sec.getAttribute("data-marquee-motion-bound") === "true") return;',
      '      var vp = sec.querySelector("[data-marquee-root]");',
      '      var btn = sec.querySelector("[data-marquee-toggle]");',
      '      var controls = sec.querySelector(".marquee-controls") || (btn && btn.parentElement);',
      '      if (!vp || !btn) return;',
      '      if (mqReduced) {',
      '        vp.setAttribute("data-marquee-paused", "true");',
      '        btn.hidden = true;',
      '        btn.disabled = true;',
      '        btn.setAttribute("aria-hidden", "true");',
      '        btn.setAttribute("aria-pressed", "true");',
      '        if (controls && !controls.querySelector("[data-marquee-static-note]")) {',
      '          var note = document.createElement("p");',
      '          note.className = "marquee-static-note";',
      '          note.setAttribute("data-marquee-static-note", "true");',
      '          note.setAttribute("role", "status");',
      '          note.setAttribute("aria-live", "polite");',
      '          note.textContent = mqCopy.staticNote;',
      '          controls.appendChild(note);',
      '        }',
      '        return;',
      '      }',
      '      var statusNode = controls && controls.querySelector("[data-motion-status]");',
      '      if (!statusNode && controls) {',
      '        statusNode = document.createElement("span");',
      '        statusNode.className = "motion-live-status";',
      '        statusNode.setAttribute("data-motion-status", "true");',
      '        statusNode.setAttribute("aria-live", "polite");',
      '        statusNode.setAttribute("aria-atomic", "true");',
      '        controls.appendChild(statusNode);',
      '      }',
      '      var paused = vp.getAttribute("data-marquee-paused") === "true";',
      '      var sync = function (announce) {',
      '        vp.setAttribute("data-marquee-paused", paused ? "true" : "false");',
      '        btn.setAttribute("aria-pressed", paused ? "true" : "false");',
      '        btn.setAttribute("aria-label", paused ? mqCopy.playLabel : mqCopy.pauseLabel);',
      '        btn.textContent = paused ? mqCopy.play : mqCopy.pause;',
      '        if (announce && statusNode) statusNode.textContent = paused ? mqCopy.pausedMsg : mqCopy.playingMsg;',
      '      };',
      '      sync(false);',
      '      btn.addEventListener("click", function () {',
      '        if (sec.getAttribute("data-marquee-motion-bound") === "true") return;',
      '        paused = !paused;',
      '        sync(true);',
      '      });',
      '    });',
      '  })();',
      '  document.querySelectorAll("[data-before-after-range]").forEach(function (input) {',
      '    input.addEventListener("input", function () {',
      '      var stage = input.closest(".before-after-stage");',
      '      if (stage) stage.style.setProperty("--compare-pos", input.value + "%");',
      '    });',
      '  });',
      '  document.querySelectorAll("[data-tab-list]").forEach(function (list) {',
      '    var root = list.closest("[data-tab-root]");',
      '    if (!root) return;',
      '    var tabs = list.querySelectorAll("[role=tab]");',
      '    tabs.forEach(function (tab) {',
      '      tab.addEventListener("click", function () {',
      '        tabs.forEach(function (t) {',
      '          var active = t === tab;',
      '          t.setAttribute("aria-selected", active ? "true" : "false");',
      '          t.classList.toggle("is-active", active);',
      '          var panel = document.getElementById(t.getAttribute("aria-controls") || "");',
      '          if (panel) panel.hidden = !active;',
      '        });',
      '      });',
      '    });',
      '  });',
    )
  }
  if (flags.hasSearch) {
    parts.push(
      '  (function () {',
      '    var sLang = (document.documentElement && document.documentElement.lang) || "en";',
      '    var sCopy = /^zh-(tw|hk|mo|hant)/i.test(sLang)',
      '      ? { empty: "", none: "找不到符合的結果", count: "找到 {n} 筆結果" }',
      '      : /^zh/i.test(sLang)',
      '        ? { empty: "", none: "未找到匹配结果", count: "找到 {n} 条结果" }',
      '        : { empty: "", none: "No matching results found", count: "{n} result(s) found" };',
      '    var indexCache = {};',
      '    var loadIndex = function (url) {',
      '      if (!url || !/^\\/[^/]/.test(url)) return Promise.resolve([]);',
      '      if (indexCache[url]) return indexCache[url];',
      '      indexCache[url] = fetch(url)',
      '        .then(function (r) { return r.ok ? r.json() : []; })',
      '        .then(function (data) { return Array.isArray(data) ? data : []; })',
      '        .catch(function () { return []; });',
      '      return indexCache[url];',
      '    };',
      '    document.querySelectorAll("form[data-search-form]").forEach(function (form) {',
      '      var input = form.querySelector("input[name=\\"q\\"]");',
      '      var root = form.parentElement || document;',
      '      var status = root.querySelector("[data-search-status]");',
      '      var results = root.querySelector("[data-search-results]");',
      '      var indexUrl = form.getAttribute("data-search-index") || "";',
      '      if (!input || !results) return;',
      '      var renderMatches = function (docs, rawQuery) {',
      '        results.textContent = "";',
      '        var kw = String(rawQuery || "").trim().toLowerCase();',
      '        if (!kw) { if (status) status.textContent = sCopy.empty; return; }',
      '        var terms = kw.split(/\\s+/).filter(Boolean);',
      '        var hits = docs.filter(function (d) {',
      '          if (!d || typeof d !== "object") return false;',
      '          var route = String(d.route || "");',
      '          if (!route || !/^\\/[^/]?/.test(route)) return false;',
      '          var hay = [d.title || "", d.excerpt || "", route, Array.isArray(d.keywords) ? d.keywords.join(" ") : ""].join(" ").toLowerCase();',
      '          return terms.every(function (t) { return hay.indexOf(t) !== -1; });',
      '        });',
      '        if (hits.length === 0) { if (status) status.textContent = sCopy.none; return; }',
      '        if (status) status.textContent = sCopy.count.replace("{n}", String(hits.length));',
      '        hits.forEach(function (doc) {',
      '          var art = document.createElement("article");',
      '          art.className = "utility-search-item";',
      '          var a = document.createElement("a");',
      '          a.href = String(doc.route || "/");',
      '          a.textContent = String(doc.title || doc.route || "");',
      '          var h3 = document.createElement("h3");',
      '          h3.appendChild(a);',
      '          art.appendChild(h3);',
      '          if (doc.excerpt) {',
      '            var p = document.createElement("p");',
      '            p.textContent = String(doc.excerpt);',
      '            art.appendChild(p);',
      '          }',
      '          results.appendChild(art);',
      '        });',
      '      };',
      '      var run = function () {',
      '        var currentVal = input.value || "";',
      '        if (!currentVal.trim()) { results.textContent = ""; if (status) status.textContent = sCopy.empty; return; }',
      '        loadIndex(indexUrl).then(function (docs) { renderMatches(docs, input.value || ""); });',
      '      };',
      '      form.addEventListener("submit", function (ev) { ev.preventDefault(); run(); });',
      '      input.addEventListener("input", run);',
      '      var qs = new URLSearchParams((typeof window === "object" && window && window.location && window.location.search) || (typeof location === "object" && location && location.search) || "");',
      '      var initQ = qs.get("q");',
      '      if (initQ && !input.value) { input.value = initQ; }',
      '      if (input.value && input.value.trim()) { run(); }',
      '    });',
      '  })();',
    )
  }
  if (flags.hasLangSwitcher) {
    parts.push(
      '  document.querySelectorAll("[data-lang-select]").forEach(function (sel) {',
      '    sel.addEventListener("change", function () {',
      '      if (sel.value) window.location.assign(sel.value);',
      '    });',
      '  });',
    )
  }
  if (flags.hasCart) {
    parts.push('  document.querySelectorAll("[data-inquiry-cart]").forEach(function (cart) {', '    cart.setAttribute("data-cart-ready", "true");', '  });')
  }
  if (flags.ga4MeasurementId !== null || flags.metaPixelId !== null) {
    parts.push('  var analyticsLoaded = false;', '  function loadConsentedAnalytics() {', '    if (analyticsLoaded) return;', '    analyticsLoaded = true;')
    if (flags.ga4MeasurementId !== null) {
      const safeGa4 = JSON.stringify(flags.ga4MeasurementId)
      parts.push(
        `    var gaId = ${safeGa4};`,
        '    var gaScript = document.createElement("script");',
        '    gaScript.async = true;',
        '    gaScript.src = "https://www.googletagmanager.com/gtag/js?id=" + encodeURIComponent(gaId);',
        '    document.head.appendChild(gaScript);',
        '    window.dataLayer = window.dataLayer || [];',
        '    function gtag() { window.dataLayer.push(arguments); }',
        '    gtag("js", new Date());',
        '    gtag("config", gaId);',
      )
    }
    if (flags.metaPixelId !== null) {
      const safePixel = JSON.stringify(flags.metaPixelId)
      parts.push(
        `    var pixelId = ${safePixel};`,
        '    var fbScript = document.createElement("script");',
        '    fbScript.async = true;',
        '    fbScript.src = "https://connect.facebook.net/en_US/fbevents.js";',
        '    fbScript.setAttribute("data-meta-pixel-id", pixelId);',
        '    document.head.appendChild(fbScript);',
      )
    }
    parts.push(
      '  }',
      // 把买家的选择写进一方 Cookie，买家站服务只在统计项为开时记事件。
      '  function readSavedConsent() {',
      '    if (typeof window !== "object" || !window || !window.location) return null;',
      '    var raw = typeof document.cookie === "string" ? document.cookie : "";',
      '    var m = /(?:^|;\\s*)sp_buyer_consent=([^;]+)/.exec(raw);',
      '    if (!m) return null;',
      '    try { var parsed = JSON.parse(decodeURIComponent(m[1])); return parsed && parsed.v === 1 ? parsed : null; } catch (_e) { return null; }',
      '  }',
      '  function rememberConsent(on) { document.cookie = "sp_buyer_consent=" + encodeURIComponent(JSON.stringify({ v: 1, n: 1, a: on ? 1 : 0 })) + "; Path=/; Max-Age=15552000; SameSite=Lax"; }',
      '  var priorConsent = readSavedConsent();',
      '  if (priorConsent && priorConsent.a === 1) loadConsentedAnalytics();',
      '  document.querySelectorAll("[data-cookie-consent-banner]").forEach(function (banner) {',
      '    if (priorConsent) { banner.setAttribute("hidden", ""); return; }',
      '    var rejectBtn = banner.querySelector("[data-consent-reject]");',
      '    var acceptBtn = banner.querySelector("[data-consent-accept]");',
      '    if (rejectBtn) {',
      '      rejectBtn.addEventListener("click", function () {',
      '        rememberConsent(false);',
      '        banner.setAttribute("hidden", "");',
      '      });',
      '    }',
      '    if (acceptBtn) {',
      '      acceptBtn.addEventListener("click", function () {',
      '        rememberConsent(true);',
      '        banner.setAttribute("hidden", "");',
      '        loadConsentedAnalytics();',
      '      });',
      '    }',
      '  });',
    )
  }
  parts.push('})();')
  return parts.join('\n')
}

/**
 * What one page loads of the site's script: the parts of the blocks on it, and with any of them the base every page of
 * the site shares (forms and the links to them, search, language menu, consent), so that such pages share one file.
 * A page that needs none of it takes none of it.
 */
function pageNeeds(site: InteractiveNeeds, html: string): InteractiveNeeds {
  const has = (needed: boolean, found: RegExp) => needed && found.test(html)
  const own = {
    ...site,
    hasForm: has(site.hasForm, /data-inquiry-form|href="#inquiry"/),
    hasSubscribe: has(site.hasSubscribe, /data-subscribe-form/),
    hasCatalogFilter: has(site.hasCatalogFilter, /data-catalog-filter/),
    hasCarousel: has(site.hasCarousel, /data-carousel(?![\w-])/),
    hasScrollingCarousel: has(site.hasScrollingCarousel, /data-carousel-scroll/),
    hasCart: has(site.hasCart, /data-inquiry-cart/),
    hasVideoTrigger: has(site.hasVideoTrigger, /data-video-trigger/),
    hasDialogFallback: has(site.hasDialogFallback, /data-dialog-open/),
    hasShowcaseControls: has(site.hasShowcaseControls, /showcase-logo-marquee|data-before-after-range|data-tab-list/),
    hasSearch: has(site.hasSearch, /data-search-form/),
  }
  return hasAnyInteractiveNeed(own) ? { ...own, hasForm: site.hasForm, hasSearch: site.hasSearch } : own
}

/** The script tag of a page with this body; the file it names is kept in the plan until the release or preview is put together. */
function pageScriptTag(plan: PreparedCompilePlan, body: string, motionChosen: boolean): string {
  if (!plan.hashedInteractiveJsPath || plan.jsContent === null) return ''
  let path = plan.hashedInteractiveJsPath
  let content = plan.jsContent
  if (plan.loaderOnly) {
    if (!motionChosen) return ''
  } else {
    const needs = pageNeeds(plan.needs, body)
    // a page that needs nothing keeps only the loader of the motion script, and none where motion is off
    if (!hasAnyInteractiveNeed(needs) && plan.validatedSettings.motion?.enabled === false) return ''
    content = buildInteractiveJs(needs)
    path = `assets/site.${sha256Short(content)}.js`
  }
  plan.scripts.set(path, content)
  return `\n<script src="/${escapeHtml(path)}" defer></script>`
}

/** Adds the script files the pages name: new ones from the plan, those of pages kept from the last release from there. */
export function addPageScripts(
  files: Record<string, { readonly content: string; readonly contentType: string }>,
  plan: PreparedCompilePlan,
  previous?: CompiledReleaseArtifact,
): void {
  for (const [name, page] of Object.entries(files)) {
    if (!name.endsWith('.html')) continue
    for (const [, path] of page.content.matchAll(/<script src="\/(assets\/site\.[0-9a-f]+\.js)"/g)) {
      const content = plan.scripts.get(path as string) ?? previous?.files[path as string]?.content
      if (content !== undefined) files[path as string] = { content, contentType: 'application/javascript; charset=utf-8' }
    }
  }
}

/** A page of more sections than this draws the later ones only when they come near the window */
const LONG_PAGE_SECTIONS = 40
/** On screen only, so print shows all. A skipped section clips its paint: the margin keeps focus outlines whole. */
const LONG_PAGE_STYLE =
  '<style>@media screen{main>[data-later]{content-visibility:auto;contain-intrinsic-block-size:auto 500px;overflow-clip-margin:8px}}</style>'
/** What must be drawn at once: a form, a window or pop-up, `#inquiry`, and a part that sticks or stands fixed */
const DRAWN_AT_ONCE = /<(form|dialog)\b|\spopover[\s=>]| id="inquiry"|purchase-sticky-bar|chat-launcher-floating/
const VOID_TAG = /^(area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/

/**
 * Marks the direct children of a long page's <main> that may be drawn later: not the first four, none with what must be
 * there at once, and none that a link of the merchant's own (a named section) can lead to. The HTML is the renderer's own.
 */
function markDrawnLater(mainHtml: string, content: PageData['content']): string {
  const anchors = [...JSON.stringify(content).matchAll(/"anchor":"([a-z][a-z0-9-]*)"/g)].map(([, name]) => ` id="${name}"`)
  let out = ''
  let done = 0
  let depth = 0
  let child = 0
  let start = 0
  for (const tag of mainHtml.matchAll(/<(\/?)([a-z][a-z0-9-]*)\b[^>]*>/gi)) {
    const [whole, closing, name] = tag as unknown as [string, string, string]
    const alone = VOID_TAG.test(name) || whole.endsWith('/>')
    if (!closing && depth === 0) start = tag.index
    if (closing) depth--
    else if (!alone) depth++
    if (depth !== 0 || ++child <= 4) continue
    const element = mainHtml.slice(start, tag.index + whole.length)
    if (DRAWN_AT_ONCE.test(element) || anchors.some((id) => element.includes(id))) continue
    const afterName = start + element.search(/[\s/>]/)
    out += `${mainHtml.slice(done, afterName)} data-later`
    done = afterName
  }
  return out + mainHtml.slice(done)
}

/** Whether any section of the site chose its motion, and whether any of those choices moves */
function motionChoices(pages: readonly SitePageInput[]): { any: boolean; moving: boolean } {
  const chosen = new Set<unknown>()
  const walk = (value: unknown): void => {
    if (!value || typeof value !== 'object') return
    const own = (value as { _motion?: unknown })._motion
    if (own !== undefined) chosen.add(own)
    for (const item of Object.values(value)) walk(item)
  }
  for (const page of pages) walk(page.document)
  return { any: chosen.size > 0, moving: [...chosen].some((motion) => motion !== 'none') }
}

function detectInteractiveNeeds(
  settings: SiteSettings,
  pages: readonly SitePageInput[],
  registry: BlockRegistry,
  hasTurnstile = false,
  activeTheme?: Theme,
): InteractiveNeeds {
  let hasForm = false
  let hasSubscribe = false
  let hasCatalogFilter = false
  let hasCarousel = false
  let hasScrollingCarousel = false
  let hasCart = false
  let hasVideoTrigger = false
  let hasDialogFallback = false
  let hasShowcaseControls = false
  let hasSearch = false
  const hasLangSwitcher = settings.header.languageSwitcher && settings.locales.length > 1
  const ga4Raw = settings.analytics.ga4MeasurementId?.trim() ?? ''
  const pixelRaw = settings.analytics.metaPixelId?.trim() ?? ''
  const ga4MeasurementId = ga4Raw.length > 0 ? ga4Raw : null
  const metaPixelId = pixelRaw.length > 0 ? pixelRaw : null

  const effectiveVariant = (type: string, props: Record<string, unknown>, fallback: string): string =>
    asString(props._variant) || activeTheme?.blockVariants?.[type] || fallback

  const scanBlocks = (list: readonly unknown[]): void => {
    for (const raw of list) {
      if (!raw || typeof raw !== 'object') continue
      const blk = raw as ComponentData
      const props = asRecord(blk.props)
      if (blockRendersInquiryForm(blk, activeTheme)) hasForm = true
      if (blk.type === 'Subscribe') hasSubscribe = true
      if (blk.type === 'Catalog' && asArray(props.filterGroups).length > 0) hasCatalogFilter = true
      if (blk.type === 'OverlayPanel') {
        hasDialogFallback = true
        const ovVar = effectiveVariant('OverlayPanel', props, 'mobile-menu')
        if (ovVar === 'subscribe-popup') hasSubscribe = true
        if (ovVar === 'video-modal' && props.video) hasVideoTrigger = true
      }
      if (blk.type === 'Consult' && effectiveVariant('Consult', props, 'modal') === 'modal') hasDialogFallback = true
      if (blk.type === 'Purchase' && effectiveVariant('Purchase', props, 'buy-box') === 'quick-view') hasDialogFallback = true
      if ((blk.type === 'GlobalTrade' || blk.type === 'Showcase') && props.video) hasVideoTrigger = true
      if (blk.type === 'Hero' && asRecord(props.media).kind === 'video' && parseValidVideoEmbed(asRecord(props.media).video) !== null) {
        hasVideoTrigger = true
      }
      if (blk.type === 'Video' && parseValidVideoEmbed(props.video) !== null) {
        hasVideoTrigger = true
      }
      if (blk.type === 'Showcase' || blk.type === 'Tabs') hasShowcaseControls = true
      if (blk.type === 'UtilityMessage' && props.kind === 'search-results') hasSearch = true
      if (blk.type === 'InquiryCart') hasCart = true
      if (blk.type === 'Hero' && asRecord(props.media).kind === 'carousel') hasCarousel = true
      if ((blk.type === 'ProductGallery' || blk.type === 'FactoryGallery') && props.layout === 'carousel') hasCarousel = true
      // the gallery's look `carousel`: the same script, and its pictures scroll into view
      if (blk.type === 'FactoryGallery' && effectiveVariant('FactoryGallery', props, 'grid') === 'carousel') {
        hasCarousel = true
        hasScrollingCarousel = true
      }
      const def = registry.get(blk.type)
      for (const s of def?.slots ?? []) {
        if (Array.isArray(props[s])) scanBlocks(props[s] as unknown[])
      }
    }
  }

  for (const page of pages) {
    const doc = asRecord(page.document)
    const locales = asRecord(doc.locales)
    for (const loc of settings.locales) {
      const pageData = locales[loc]
      if (pageData && typeof pageData === 'object') {
        scanBlocks(asArray((pageData as PageData).content))
      }
    }
  }

  return {
    hasForm,
    hasSubscribe,
    hasCatalogFilter,
    hasCarousel,
    hasScrollingCarousel,
    hasLangSwitcher,
    hasCart,
    hasVideoTrigger,
    hasDialogFallback,
    hasShowcaseControls,
    hasSearch,
    hasTurnstile,
    ga4MeasurementId,
    metaPixelId,
  }
}

const CONSENT_COPY: Partial<Record<SiteLocale, { message: string; accept: string; reject: string }>> = {
  en: {
    message: 'We use optional analytics cookies only with your explicit consent.',
    accept: 'Accept',
    reject: 'Decline',
  },
  de: {
    message: 'Wir verwenden optionale Analyse-Cookies nur mit Ihrer Zustimmung.',
    accept: 'Akzeptieren',
    reject: 'Ablehnen',
  },
  ar: {
    message: 'نستخدم ملفات تعريف الارتباط التحليلية الاختيارية بموافقتك فقط.',
    accept: 'قبول',
    reject: 'رفض',
  },
  'zh-CN': {
    message: '我们仅在征得您同意后启用可选的访问统计分析。',
    accept: '接受',
    reject: '拒绝',
  },
  'zh-TW': {
    message: '我們僅在徵得您同意後啟用可選的造訪統計分析。',
    accept: '接受',
    reject: '拒絕',
  },
}

function renderConsentBanner(locale: SiteLocale, hasConsentBanner: boolean): string {
  if (!hasConsentBanner) return ''
  const copy = CONSENT_COPY[locale] ?? {
    message: 'We use optional analytics cookies only with your explicit consent.',
    accept: 'Accept',
    reject: 'Decline',
  }
  return `<aside class="cookie-consent-bar" role="region" aria-label="Cookie consent" data-cookie-consent-banner="true"><div class="container consent-inner"><p class="consent-text">${escapeHtml(copy.message)}</p><div class="consent-actions"><button type="button" class="btn btn-secondary" data-consent-reject="true">${escapeHtml(copy.reject)}</button><button type="button" class="btn btn-primary" data-consent-accept="true">${escapeHtml(copy.accept)}</button></div></div></aside>`
}

const HOME_LINK_LABEL: Readonly<Record<SiteLocale, string>> = {
  en: 'Home',
  'zh-CN': '首页',
  'zh-TW': '首頁',
  es: 'Inicio',
  de: 'Startseite',
  fr: 'Accueil',
  pt: 'Início',
  ar: 'الرئيسية',
  ru: 'Главная',
  ja: 'ホーム',
  vi: 'Trang chủ',
  id: 'Beranda',
  ms: 'Laman utama',
  th: 'หน้าหลัก',
  ko: '홈',
}

const LAYOUT_SLOT_KEYS = ['children', 'first', 'second', 'third', 'items'] as const

function blockRendersInquiryForm(blk: ComponentData, theme?: Theme): boolean {
  const props = asRecord(blk.props)
  if (blk.type === 'InquiryForm' || blk.type === 'ContactForm' || blk.type === 'InquiryCart') return true
  if (blk.type === 'Consult') {
    const v = asString(props._variant) || theme?.blockVariants?.Consult || 'modal'
    return v !== 'regional-sales' && v !== 'contact-dock'
  }
  if (blk.type === 'Purchase') {
    const v = asString(props._variant) || theme?.blockVariants?.Purchase || 'buy-box'
    return v === 'sample-checkout'
  }
  if (blk.type === 'GlobalTrade') {
    const v = asString(props._variant) || theme?.blockVariants?.GlobalTrade || 'export-map'
    return v === 'distributor-program'
  }
  return false
}

function blocksHaveInquiryForm(blocks: readonly unknown[], theme?: Theme): boolean {
  for (const raw of blocks) {
    if (!raw || typeof raw !== 'object') continue
    const blk = raw as ComponentData
    if (blockRendersInquiryForm(blk, theme)) return true
    const props = asRecord(blk.props)
    for (const slotKey of LAYOUT_SLOT_KEYS) {
      if (Array.isArray(props[slotKey]) && blocksHaveInquiryForm(props[slotKey] as unknown[], theme)) {
        return true
      }
    }
  }
  return false
}

function resolveReachableContactInquiryHref(ctx: CompileContext): string | null {
  const { settings, locale, pagesById } = ctx
  for (const candidate of pagesById.values()) {
    if (candidate.type !== 'CONTACT') continue
    if (!candidate.route || candidate.route.includes(':slug')) continue
    const doc = asRecord(candidate.document)
    const localesMap = asRecord(doc.locales)
    const pageData = (localesMap[locale] ?? localesMap[settings.defaultLocale]) as PageData | undefined
    if (!pageData || !blocksHaveInquiryForm(asArray(pageData.content))) continue
    return `${localizedRoute(candidate.route, locale, settings.defaultLocale)}#inquiry`
  }
  return null
}

function resolveReachableSiteInquiryHrefForLocale(settings: SiteSettings, locale: SiteLocale, pagesById: ReadonlyMap<string, SitePageInput>): string | null {
  for (const candidate of pagesById.values()) {
    if (candidate.type !== 'CONTACT') continue
    if (!candidate.route || candidate.route.includes(':slug')) continue
    const doc = asRecord(candidate.document)
    const localesMap = asRecord(doc.locales)
    const pageData = (localesMap[locale] ?? localesMap[settings.defaultLocale]) as PageData | undefined
    if (pageData && blocksHaveInquiryForm(asArray(pageData.content))) {
      return `${localizedRoute(candidate.route, locale, settings.defaultLocale)}#inquiry`
    }
  }
  for (const candidate of pagesById.values()) {
    if (candidate.type === 'CONTACT' || candidate.type === 'NOT_FOUND') continue
    if (!candidate.route || candidate.route.includes(':slug')) continue
    const doc = asRecord(candidate.document)
    const localesMap = asRecord(doc.locales)
    const pageData = (localesMap[locale] ?? localesMap[settings.defaultLocale]) as PageData | undefined
    if (pageData && blocksHaveInquiryForm(asArray(pageData.content))) {
      return `${localizedRoute(candidate.route, locale, settings.defaultLocale)}#inquiry`
    }
  }
  return null
}

function normalizeCatalogRoutePath(rawPath: string): string {
  const clean = rawPath.split(/[?#]/)[0] ?? '/'
  const trimmed = clean.replace(/^\/+|\/+$/g, '')
  return trimmed.length === 0 ? '/' : `/${trimmed}`
}

function resolveLinkHrefForLocale(
  stored: Link | undefined,
  locale: SiteLocale,
  defaultLocale: SiteLocale,
  pagesById: ReadonlyMap<string, SitePageInput>,
): { href: string; external: boolean } {
  const fallbackInquiry = localizedRoute('/inquiry', locale, defaultLocale)
  if (!stored) return { href: fallbackInquiry, external: false }
  const link = chosenLink(stored)
  switch (link.kind) {
    case 'page': {
      const target = pagesById.get(link.pageId)
      if (!target) return { href: localizedRoute('/', locale, defaultLocale), external: false }
      return { href: localizedRoute(target.route, locale, defaultLocale), external: false }
    }
    case 'product':
      return { href: localizedRoute(`/products/${link.productId}`, locale, defaultLocale), external: false }
    case 'category':
      return { href: localizedRoute(`/categories/${link.categoryId}`, locale, defaultLocale), external: false }
    case 'url': {
      const clean = sanitizeHref(link.href)
      if (clean === '#') return { href: fallbackInquiry, external: false }
      return { href: clean, external: Boolean(link.newTab) }
    }
    case 'inquiry':
      return { href: fallbackInquiry, external: false }
  }
}

interface NavEntry {
  readonly label: string
  readonly href: string
}

/** The saved header menu with its links resolved for one language. */
function resolveSiteNav(settings: SiteSettings, locale: SiteLocale, pagesById: ReadonlyMap<string, SitePageInput>): readonly NavEntry[] {
  const { defaultLocale } = settings
  return settings.header.nav.map((item) => ({
    label: localizeText(item.label, locale, defaultLocale, 'Link'),
    href: resolveLinkHrefForLocale(item.link, locale, defaultLocale, pagesById).href,
  }))
}

/**
 * The factory, OEM and downloads pages generated from the merchant's content are not site pages, so the saved menu
 * cannot name them. Returns those this release has and the menu does not already link; the saved menu is not changed.
 */
function generatedNavEntries(
  input: CompileInput,
  settings: SiteSettings,
  locale: SiteLocale,
  baseUrl: string,
  pagesById: ReadonlyMap<string, SitePageInput>,
): readonly NavEntry[] {
  const buyerPages = input.buyerPages
  if (!buyerPages?.siteNavigation) return []
  const { defaultLocale } = settings
  const address = (href: string) => normalizeCatalogRoutePath(href.startsWith(`${baseUrl}/`) ? href.slice(baseUrl.length) : href)
  const linked = new Set(resolveSiteNav(settings, locale, pagesById).map((entry) => address(entry.href)))
  const labels = generatedPageNavLabels(locale)
  // the merchant's own pages at the addresses a template fills: a visitor must be able to reach them. The saved menu
  // stays as saved, and these follow it, as the generated pages do
  const own = TEMPLATE_PAGE_ROUTES.flatMap((route) => {
    const page = input.site.pages.find((candidate) => candidate.route === route)
    const href = localizedRoute(route, locale, defaultLocale)
    if (!page || linked.has(address(href)) || linked.has(route)) return []
    const locales = asRecord(asRecord(page.document).locales)
    const data = (locales[locale] ?? locales[defaultLocale]) as PageData | undefined
    const label = route === '/factory' ? labels.factory : String(data?.root.props.title ?? '').trim()
    return data && label ? [{ label, href }] : []
  })
  const generated = (
    [
      ['/factory', buyerPages.factory, labels.factory],
      ['/oem-odm', buyerPages.oemOdm, labels.oem],
      ['/downloads', statedDownloadsFaq(buyerPages.downloadsFaq), labels.downloads],
    ] as const
  ).flatMap(([route, content, label]) => {
    const href = localizedRoute(route, locale, defaultLocale)
    // the merchant's own page at that address is listed above, under its own name
    const taken = input.site.pages.some((page) => page.route === route)
    return content && !taken && !linked.has(address(href)) && !linked.has(route) ? [{ label, href }] : []
  })
  return [...own, ...generated]
}

const TEMPLATE_PAGE_ROUTES = ['/factory', '/certifications', '/oem', '/resources']

function collectCatalogBlockItems(blocks: readonly unknown[], out: Record<string, unknown>[]): void {
  for (const raw of blocks) {
    if (!raw || typeof raw !== 'object') continue
    const blk = raw as ComponentData
    const props = asRecord(blk.props)
    if (blk.type === 'Catalog' && Array.isArray(props.items)) {
      for (const rawItem of props.items) {
        if (rawItem && typeof rawItem === 'object' && !Array.isArray(rawItem)) {
          out.push(rawItem as Record<string, unknown>)
        }
      }
    }
    for (const slotKey of LAYOUT_SLOT_KEYS) {
      if (slotKey === 'items' && blk.type === 'Catalog') continue
      if (Array.isArray(props[slotKey])) {
        collectCatalogBlockItems(props[slotKey] as unknown[], out)
      }
    }
  }
}

function buildPublicProductsByLocale(
  input: CompileInput,
  validatedSettings: SiteSettings,
  resolvableFacts: ReadonlyMap<string, ResolvableFact>,
  pagesById: ReadonlyMap<string, SitePageInput>,
): ReadonlyMap<SiteLocale, ReadonlyMap<string, ResolvedPublicProductCard>> {
  const defaultLocale = validatedSettings.defaultLocale
  const locales = validatedSettings.locales
  const out = new Map<SiteLocale, ReadonlyMap<string, ResolvedPublicProductCard>>()

  const blockedIds = new Set<string>()
  for (const item of input.products ?? []) {
    const id = asString(item.id).trim()
    if (!id) continue
    if ((item.status ?? 'ACTIVE') !== 'ACTIVE' || item.publicVisible === false) {
      blockedIds.add(id)
    }
  }
  for (const rawCatProd of input.buyerPages?.catalog?.products ?? []) {
    const rec = rawCatProd as unknown as Record<string, unknown>
    const id = asString(rec.id).trim()
    if (!id) continue
    const st = typeof rec.status === 'string' ? rec.status : 'ACTIVE'
    if (st !== 'ACTIVE' || rec.publicVisible === false) {
      blockedIds.add(id)
    }
  }

  for (const locale of locales) {
    const publishedRoutes = new Set<string>()
    const detailTitleByRoute = new Map<string, { readonly localeTitle: string; readonly defaultTitle: string; readonly hasExplicitLocale: boolean }>()

    for (const page of input.site.pages) {
      if (page.type === 'NOT_FOUND' || !page.route || page.route.includes(':slug')) continue
      const doc = asRecord(page.document)
      const localesMap = asRecord(doc.locales)
      const rawLocaleData = localesMap[locale] as PageData | undefined
      const rawDefaultData = localesMap[defaultLocale] as PageData | undefined
      const effectiveData = rawLocaleData ?? rawDefaultData
      if (!effectiveData) continue

      const locRoute = normalizeCatalogRoutePath(localizedRoute(page.route, locale, defaultLocale))
      publishedRoutes.add(locRoute)
      const resolvedLocaleTitle = rawLocaleData
        ? asString(resolveFactRefs(rawLocaleData.root.props.title, resolvableFacts, { locale, today: input.today })).trim()
        : ''
      const resolvedDefaultTitle = rawDefaultData
        ? asString(resolveFactRefs(rawDefaultData.root.props.title, resolvableFacts, { locale: defaultLocale, today: input.today })).trim()
        : ''
      detailTitleByRoute.set(locRoute, {
        localeTitle: resolvedLocaleTitle,
        defaultTitle: resolvedDefaultTitle,
        hasExplicitLocale: Boolean(rawLocaleData),
      })
    }

    if (input.buyerPages?.catalog) {
      publishedRoutes.add(normalizeCatalogRoutePath(localizedRoute('/products', locale, defaultLocale)))
    }

    const resolveReachableDetailHref = (rawHref: string): string | null => {
      const trimmed = rawHref.trim()
      if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return null
      const match = trimmed.match(/^([^?#]*)(.*)$/)
      const rawPath = match?.[1] ?? trimmed
      const suffix = match?.[2] ?? ''
      if (rawPath.startsWith('/_api/') || rawPath.startsWith('/assets/')) return null
      const normPath = normalizeCatalogRoutePath(rawPath)
      const alreadyPrefixed = locales.some((loc) => loc !== defaultLocale && (normPath === `/${loc}` || normPath.startsWith(`/${loc}/`)))
      const locPath = alreadyPrefixed ? normPath : normalizeCatalogRoutePath(localizedRoute(normPath, locale, defaultLocale))
      if (!publishedRoutes.has(locPath)) return null
      return `${locPath}${suffix}`
    }

    const byId = new Map<string, ResolvedPublicProductCard>()

    for (const item of input.products ?? []) {
      const id = asString(item.id).trim()
      if (!id || blockedIds.has(id) || byId.has(id)) continue
      const detailHref = resolveReachableDetailHref(asString(item.detailHref))
      if (!detailHref) continue
      const name = (typeof item.name === 'string' ? item.name : localizeText(item.name, locale, defaultLocale)).trim()
      if (!name) continue
      const summary = (typeof item.summary === 'string' ? item.summary : item.summary ? localizeText(item.summary, locale, defaultLocale) : '').trim()
      let image: { readonly assetId: string; readonly alt: string } | null = null
      if (item.image && typeof item.image.assetId === 'string' && item.image.assetId.trim().length > 0) {
        const alt = typeof item.image.alt === 'string' ? item.image.alt : localizeText(item.image.alt, locale, defaultLocale)
        image = { assetId: item.image.assetId.trim(), alt }
      }
      byId.set(id, { id, sku: asString(item.sku).trim(), name, summary, image, detailHref })
    }

    for (const p of input.buyerPages?.catalog?.products ?? []) {
      const id = asString(p.id).trim()
      if (!id || blockedIds.has(id) || byId.has(id)) continue
      const detailHref = resolveReachableDetailHref(asString(p.detailHref))
      if (!detailHref) continue
      const routeOnly = normalizeCatalogRoutePath(detailHref)
      const detailMeta = detailTitleByRoute.get(routeOnly)
      let name = asString(p.name).trim()
      if (locale !== defaultLocale && detailMeta?.hasExplicitLocale && detailMeta.localeTitle && (!name || name === detailMeta.defaultTitle)) {
        name = detailMeta.localeTitle
      }
      if (!name) continue
      const moq = asString(p.moqLabel).trim()
      const summary = [asString(p.powerLabel).trim(), locale === 'ar' ? moq.replace(/^MOQ /, 'الحد الأدنى للطلب ') : moq].filter(Boolean).join(' · ')
      byId.set(id, { id, sku: asString(p.sku).trim(), name, summary, image: null, detailHref, categoryIds: p.categoryIds })
    }

    for (const page of input.site.pages) {
      if (page.type === 'NOT_FOUND' || !page.route || page.route.includes(':slug')) continue
      const doc = asRecord(page.document)
      const localesMap = asRecord(doc.locales)
      const rawPageData = (localesMap[locale] ?? localesMap[defaultLocale]) as PageData | undefined
      if (!rawPageData) continue
      const resolvedPage = resolveFactRefs(rawPageData, resolvableFacts, { locale, today: input.today })
      const catalogItems: Record<string, unknown>[] = []
      collectCatalogBlockItems(asArray(resolvedPage.content), catalogItems)
      for (const item of catalogItems) {
        const id = asString(item.id).trim()
        const known = byId.get(id)
        if (!id || blockedIds.has(id) || known?.image) continue
        if ((typeof item.status === 'string' && item.status !== 'ACTIVE') || item.publicVisible === false) {
          if (!known) blockedIds.add(id)
          continue
        }
        const imgRec = asRecord(item.image)
        const image = asString(imgRec.assetId).trim() ? { assetId: asString(imgRec.assetId).trim(), alt: asString(imgRec.alt) } : null
        // the card from the product records has no photo of its own: the catalogue list's one is its photo
        if (known) {
          if (image) byId.set(id, { ...known, image })
          continue
        }
        if (!item.link || typeof item.link !== 'object') continue
        const resolvedLink = resolveLinkHrefForLocale(item.link as Link, locale, defaultLocale, pagesById)
        if (resolvedLink.external) continue
        const detailHref = resolveReachableDetailHref(resolvedLink.href)
        if (!detailHref) continue
        const name = asString(item.name).trim()
        if (!name) continue
        const summary = [
          asString(item.specSummary).trim(),
          asString(item.moq).trim() ? `MOQ: ${asString(item.moq).trim()}` : '',
          asString(item.priceHint).trim(),
        ]
          .filter(Boolean)
          .join(' · ')
        byId.set(id, { id, sku: '', name, summary, image, detailHref })
      }
    }

    // The basket takes the products on sale that have a SKU and a published page
    for (const p of input.buyerPages?.catalog?.products ?? []) {
      const card = byId.get(asString(p.id).trim())
      const sku = asString(p.sku).trim()
      if (!card || !sku || p.noBasket) continue
      const moq = Number(/\d+/.exec(asString(p.moqLabel))?.[0] ?? 0)
      byId.set(card.id, { ...card, basket: { sku, name: card.name, moq } })
    }

    out.set(locale, byId)
  }

  return out
}

function renderHeader(ctx: CompileContext, currentRoute: string): string {
  const { settings, locale, theme } = ctx
  const defLoc = settings.defaultLocale
  const homeHref = localizedRoute('/', locale, defLoc)
  const logo = settings.header.logo
  const logoHtml = logo
    ? renderResolvedImage(logo, ctx, { isLogo: true, className: 'brand-logo' })
    : `<span>${escapeHtml(localizeText(settings.header.name, locale, defLoc, HOME_LINK_LABEL[locale]))}</span>`
  // An image-only link still needs a name when its brand artwork is decorative.
  const homeName = logo && !resolvedImageAlt(logo.alt, ctx.assets.get(logo.assetId), locale).trim() ? ` aria-label="${HOME_LINK_LABEL[locale]}"` : ''
  const saved = settings.header.nav.map((item) => ({
    label: localizeText(item.label, locale, defLoc, 'Link'),
    href: resolveLinkHref(item.link, ctx).href,
  }))
  const navHtml = [...saved, ...ctx.generatedNav].map((entry) => `<li><a href="${escapeHtml(entry.href)}">${escapeHtml(entry.label)}</a></li>`).join('')

  let langHtml = ''
  if (settings.header.languageSwitcher && settings.locales.length > 1) {
    const links = settings.locales
      .map((loc) => {
        const href = localizedRoute(currentRoute, loc, defLoc)
        const current = loc === locale ? ' aria-current="page"' : ''
        return `<a href="${escapeHtml(href)}"${current}>${escapeHtml(loc.toUpperCase())}</a>`
      })
      .join(' ')
    langHtml = `<div class="lang-switcher" data-lang-switcher="true">${links}</div>`
  }

  const inquiryHref = settings.header.inquiryButton.enabled ? (ctx.hasPageInquiryForm ? '#inquiry' : resolveReachableContactInquiryHref(ctx)) : null
  const inquiryBtnHtml = inquiryHref
    ? `<a class="btn btn-primary" href="${escapeHtml(inquiryHref)}">${escapeHtml(localizeText(settings.header.inquiryButton.label, locale, defLoc, 'Get a Quote'))}</a>`
    : ''

  const basketBtnHtml = [...ctx.publicProductsById.values()].some((p) => p.basket)
    ? `<a class="btn btn-secondary" href="${escapeHtml(basketPageHref(ctx))}">${escapeHtml(basketCopy(locale).nav)}</a>`
    : ''

  const brandHtml = `<a class="brand-link" href="${escapeHtml(homeHref)}"${homeName}>${logoHtml}</a>`
  const menuHtml = `<nav aria-label="Primary navigation"><ul class="nav-list">${navHtml}</ul></nav>`
  const actionsHtml = `${langHtml}${basketBtnHtml}${inquiryBtnHtml}`
  // every layout writes the name first; split moves the menu before it on wide screens (stylesheet), buttons are one group there
  const headerHtml = `${brandHtml}${menuHtml}${theme.layout.header === 'split' ? `<div class="header-actions">${actionsHtml}</div>` : actionsHtml}`

  return `<header class="site-header" data-layout="${escapeHtml(theme.layout.header)}"><div class="container header-inner">${headerHtml}</div></header>`
}

interface FooterLegalCopy {
  readonly heading: string
  readonly privacy: string
  readonly terms: string
  readonly report: string
  readonly aiNotice: string
  readonly dataRequest: string
}

// BUYER-FOOTER-I18N (UI-BY-04): 对齐 buyer-pages-templates.ts 的各语种隐私与举报文案，并指向 #1265 GET /_api/report 表单页
const BUYER_REPORT_FORM_HREF = '/_api/report'

const FOOTER_LEGAL_COPY: Readonly<Record<SiteLocale, FooterLegalCopy>> = {
  en: {
    heading: 'Legal',
    privacy: 'Privacy Policy',
    terms: 'Terms of Use',
    report: 'Report this site',
    aiNotice: 'Some visual materials may be AI-assisted.',
    dataRequest: 'Your data requests',
  },
  'zh-CN': {
    heading: '法律',
    privacy: '隐私政策',
    terms: '条款',
    report: '举报此网站',
    aiNotice: '部分视觉素材可能由 AI 辅助生成。',
    dataRequest: '个人数据请求',
  },
  'zh-TW': {
    heading: '法律',
    privacy: '隱私權政策',
    terms: '條款',
    report: '檢舉此網站',
    aiNotice: '部分視覺素材可能由 AI 輔助生成。',
    dataRequest: '個人資料請求',
  },
  es: {
    heading: 'Legal',
    privacy: 'Política de privacidad',
    terms: 'Términos de uso',
    report: 'Denunciar este sitio',
    aiNotice: 'Algunos materiales visuales pueden contar con asistencia de IA.',
    dataRequest: 'Solicitudes sobre sus datos',
  },
  de: {
    heading: 'Rechtliches',
    privacy: 'Datenschutzerklärung',
    terms: 'Nutzungsbedingungen',
    report: 'Diese Website melden',
    aiNotice: 'Einige visuelle Materialien können KI-gestützt sein.',
    dataRequest: 'Anfragen zu Ihren Daten',
  },
  fr: {
    heading: 'Mentions légales',
    privacy: 'Politique de confidentialité',
    terms: 'Conditions d’utilisation',
    report: 'Signaler ce site',
    aiNotice: 'Certains éléments visuels peuvent être assistés par l’IA.',
    dataRequest: 'Demandes sur vos données',
  },
  pt: {
    heading: 'Legal',
    privacy: 'Política de privacidade',
    terms: 'Termos de uso',
    report: 'Denunciar este site',
    aiNotice: 'Alguns materiais visuais podem contar com assistência de IA.',
    dataRequest: 'Solicitações sobre seus dados',
  },
  ar: {
    heading: 'قانوني',
    privacy: 'سياسة الخصوصية',
    terms: 'شروط الاستخدام',
    report: 'الإبلاغ عن هذا الموقع',
    aiNotice: 'قد تكون بعض المواد المرئية مدعومة بالذكاء الاصطناعي.',
    dataRequest: 'طلبات البيانات',
  },
  ru: {
    heading: 'Правовая информация',
    privacy: 'Политика конфиденциальности',
    terms: 'Условия использования',
    report: 'Пожаловаться на сайт',
    aiNotice: 'Некоторые визуальные материалы могут быть созданы с помощью ИИ.',
    dataRequest: 'Запросы о данных',
  },
  ja: {
    heading: '法務情報',
    privacy: 'プライバシーポリシー',
    terms: '利用規約',
    report: 'このサイトを通報する',
    aiNotice: '一部の視覚素材はAI支援により作成されている場合があります。',
    dataRequest: '個人データに関するご請求',
  },
  vi: {
    heading: 'Pháp lý',
    privacy: 'Chính sách bảo mật',
    terms: 'Điều khoản sử dụng',
    report: 'Báo cáo trang web này',
    aiNotice: 'Một số tư liệu hình ảnh có thể được hỗ trợ bởi AI.',
    dataRequest: 'Yêu cầu về dữ liệu của bạn',
  },
  id: {
    heading: 'Hukum',
    privacy: 'Kebijakan Privasi',
    terms: 'Ketentuan Penggunaan',
    report: 'Laporkan situs ini',
    aiNotice: 'Beberapa materi visual mungkin dibantu oleh AI.',
    dataRequest: 'Permintaan data Anda',
  },
  ms: {
    heading: 'Undang-undang',
    privacy: 'Dasar Privasi',
    terms: 'Terma Penggunaan',
    report: 'Laporkan laman ini',
    aiNotice: 'Sesetengah bahan visual mungkin dibantu oleh AI.',
    dataRequest: 'Permintaan data anda',
  },
  th: {
    heading: 'ข้อมูลทางกฎหมาย',
    privacy: 'นโยบายความเป็นส่วนตัว',
    terms: 'ข้อกำหนดการใช้งาน',
    report: 'รายงานเว็บไซต์นี้',
    aiNotice: 'สื่อภาพบางส่วนอาจได้รับการช่วยเหลือจาก AI',
    dataRequest: 'คำขอเกี่ยวกับข้อมูลของคุณ',
  },
  ko: {
    heading: '법적 고지',
    privacy: '개인정보 처리방침',
    terms: '이용약관',
    report: '이 사이트 신고하기',
    aiNotice: '일부 시각 자료는 AI의 도움을 받아 제작되었을 수 있습니다.',
    dataRequest: '개인정보 요청',
  },
}

/** On a right-to-left page the company name before the rights sentence keeps its own direction, so "Co., Ltd." stays whole. */
function copyrightHtml(copyright: string, locale: SiteLocale): string {
  const rights = isRtl(locale) && locale in SITE_CHROME ? SITE_CHROME[locale as TranslatedSiteLocale].rights : ''
  if (!rights || !copyright.endsWith(rights)) return escapeHtml(copyright)
  return `<bdi>${escapeHtml(copyright.slice(0, -rights.length).trim())}</bdi> ${escapeHtml(rights)}`
}

function renderFooter(ctx: CompileContext): string {
  const { settings, locale, theme } = ctx
  const defLoc = settings.defaultLocale

  const columns = settings.footer.columns.map((col) => {
    const title = localizeText(col.title, locale, defLoc)
    const links = col.links
      .map((l) => {
        const { href, external } = resolveLinkHref(l.link, ctx)
        const rel = external ? ' target="_blank" rel="noopener noreferrer"' : ''
        return `<li><a href="${escapeHtml(href)}"${rel}>${escapeHtml(localizeText(l.label, locale, defLoc))}</a></li>`
      })
      .join('')
    return `<div class="footer-col"><h2>${escapeHtml(title)}</h2><ul>${links}</ul></div>`
  })
  if (settings.footer.social.length > 0) {
    const links = settings.footer.social
      .map(({ platform, url }) => `<li><a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${SOCIAL_PLATFORM_NAMES[platform]}</a></li>`)
      .join('')
    columns.push(`<div class="footer-col footer-social"><ul>${links}</ul></div>`)
  }
  const colsHtml = columns.join('')

  const privacyPage = ctx.pagesById.get(settings.footer.legal.privacyPageId)
  const termsPage = ctx.pagesById.get(settings.footer.legal.termsPageId)
  const privacyHref = localizedRoute(privacyPage?.route ?? '/privacy', locale, defLoc)
  const termsHref = localizedRoute(termsPage?.route ?? '/terms', locale, defLoc)
  const legalCopy = FOOTER_LEGAL_COPY[locale] ?? FOOTER_LEGAL_COPY.en

  const contactItems: string[] = []
  if (typeof settings.contact.email === 'string') contactItems.push(`<span>${escapeHtml(settings.contact.email)}</span>`)
  if (typeof settings.contact.phone === 'string') contactItems.push(`<span>${escapeHtml(settings.contact.phone)}</span>`)
  if (typeof settings.contact.address === 'string') contactItems.push(`<span>${escapeHtml(settings.contact.address)}</span>`)

  const copyright = localizeText(settings.footer.copyright, locale, defLoc)
  const aiNote = settings.footer.aiNotice ? `<p class="ai-notice">${escapeHtml(legalCopy.aiNotice)}</p>` : ''
  // C10-06: only when the page is published, so there is never a dead link
  const dataRequest = ctx.hasPrivacyCenter
    ? `<li><a href="${escapeHtml(`${localizedRoute('/privacy-center', locale, defLoc)}#dsar`)}">${escapeHtml(legalCopy.dataRequest)}</a></li>`
    : ''

  return `<footer class="site-footer" data-layout="${escapeHtml(theme.layout.footer)}"><div class="container footer-grid">${colsHtml}<div class="footer-legal"><h2>${escapeHtml(legalCopy.heading)}</h2><ul><li><a href="${escapeHtml(privacyHref)}">${escapeHtml(legalCopy.privacy)}</a></li><li><a href="${escapeHtml(termsHref)}">${escapeHtml(legalCopy.terms)}</a></li><li><a href="${BUYER_REPORT_FORM_HREF}" rel="nofollow">${escapeHtml(legalCopy.report)}</a></li>${dataRequest}</ul>${contactItems.length > 0 ? `<div class="footer-contact">${contactItems.join(' | ')}</div>` : ''}</div></div><div class="container footer-bottom"><p>${copyrightHtml(copyright, locale)}</p>${aiNote}</div></footer>`
}

function findChatLauncherBlockProps(blocks: readonly unknown[]): Record<string, unknown> | null {
  for (const raw of blocks) {
    if (!raw || typeof raw !== 'object') continue
    const blk = raw as ComponentData
    const props = asRecord(blk.props)
    if (blk.type === 'ChatLauncher') return props
    for (const slotKey of ['children', 'first', 'second', 'third', 'items']) {
      if (Array.isArray(props[slotKey])) {
        const nested = findChatLauncherBlockProps(props[slotKey] as unknown[])
        if (nested) return nested
      }
    }
  }
  return null
}

function siteHasChatLauncherBlock(pages: readonly SitePageInput[], locales: readonly SiteLocale[]): boolean {
  for (const page of pages) {
    const doc = asRecord(page.document)
    const localesMap = asRecord(doc.locales)
    for (const loc of locales) {
      const pageData = localesMap[loc]
      if (pageData && typeof pageData === 'object' && findChatLauncherBlockProps(asArray((pageData as PageData).content))) {
        return true
      }
    }
  }
  return false
}

function collectPublishedFactsSummary(input: CompileInput, locale: SiteLocale, blockFacts?: readonly string[]): readonly string[] {
  if (blockFacts && blockFacts.length > 0) {
    return blockFacts.slice(0, 20)
  }
  const usable = [...input.confirmedFacts.values()]
    .filter((f) => isFactUsable({ status: f.status, valid_until: f.validUntil }, input.today))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, 12)
  return usable.map((f) => formatFactValue(f.value, locale, { attributeKey: f.attributeKey })).filter((v) => v.trim().length > 0)
}

/** What blocks show of the site's own records and of the platform's wording, for a page in this language */
export function siteBlockData(
  input: Pick<CompileInput, 'confirmedFacts' | 'today' | 'publicSpecAttributes'>,
  settings: SiteSettings,
  locale: SiteLocale,
  pagesById: ReadonlyMap<string, SitePageInput>,
): Pick<BlockRenderContext, 'productSpecRows' | 'certificateNames' | 'siteInquiryHref' | 'attachmentCopy' | 'basketAddLabel' | 'chatCopy'> {
  return {
    productSpecRows: (productId) =>
      resolveProductSpecRowsForLocale({
        productId,
        confirmedFacts: input.confirmedFacts,
        today: input.today,
        locale,
        defaultLocale: settings.defaultLocale,
        publicSpecAttributes: input.publicSpecAttributes,
      }),
    certificateNames: () =>
      [...input.confirmedFacts.values()]
        .filter((f) => f.subjectType === 'CERTIFICATE' && isFactUsable({ status: f.status, valid_until: f.validUntil }, input.today))
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .map((f) => formatFactValue(f.value, locale)),
    siteInquiryHref: () => resolveReachableSiteInquiryHrefForLocale(settings, locale, pagesById),
    attachmentCopy: attachmentFieldCopy(locale),
    basketAddLabel: basketCopy(locale).add,
    chatCopy: getBuyerChatWidgetCopy(locale),
  }
}

export interface PreparedCompilePlan {
  readonly breadcrumbScopes: BreadcrumbScopes
  readonly validatedSettings: SiteSettings
  readonly servingState: StorefrontServingState
  readonly baseUrl: string
  readonly resolvableFacts: ReadonlyMap<string, ResolvableFact>
  readonly pagesById: ReadonlyMap<string, SitePageInput>
  readonly publicProductsByLocale: ReadonlyMap<SiteLocale, ReadonlyMap<string, ResolvedPublicProductCard>>
  readonly cssContent: string
  readonly fonts: SiteFonts | null
  readonly hashedCssPath: string
  readonly jsContent: string | null
  readonly hashedInteractiveJsPath: string | null
  /** The script only loads the motion script, so only a page with a chosen motion names it */
  readonly loaderOnly: boolean
  /** Everything some page of the site needs; each page takes its own part of it */
  readonly needs: InteractiveNeeds
  /** Path to text of the script files the pages compiled with this plan name */
  readonly scripts: Map<string, string>
  readonly interactiveScriptGzipBytes: number
  readonly motionJsContent: string
  readonly hashedMotionJsPath: string
  readonly motionScriptGzipBytes: number
  readonly hasConsentBanner: boolean
  readonly siteNoindex: boolean
  readonly chatAssets: BuyerChatWidgetAssets | null
}

/** Where the page finds the motion script; a site that switched animation off names none, and the page then loads none. */
const motionLayerMeta = (plan: PreparedCompilePlan): string =>
  plan.validatedSettings.motion?.enabled === false ? '' : `<meta name="site-motion-layer" content="/${escapeHtml(plan.hashedMotionJsPath)}">`

export function prepareCompilePlan(input: CompileInput, registry: BlockRegistry): PreparedCompilePlan {
  const validation = validateSite({ settings: input.site.settings, pages: input.site.pages }, registry)
  if (!validation.ok || !validation.settings) {
    const firstError = validation.issues.find((i) => i.level === 'error')
    throw new AppError('validation_failed', firstError?.message ?? 'invalid site specification', {
      issues: validation.issues.filter((i) => i.level === 'error'),
    })
  }

  const servingState: StorefrontServingState = input.servingState ?? 'NORMAL'
  const baseUrl = input.baseUrl.trim().replace(/\/+$/, '')

  const resolvableFacts = new Map<string, ResolvableFact>()
  for (const [id, fact] of input.confirmedFacts.entries()) {
    resolvableFacts.set(id.toLowerCase(), {
      status: fact.status,
      valid_until: fact.validUntil,
      value: fact.value,
      attributeKey: fact.attributeKey,
    })
  }

  const pagesById = new Map<string, SitePageInput>()
  for (const page of input.site.pages) {
    pagesById.set(page.id, page)
  }

  const publicProductsByLocale = buildPublicProductsByLocale(input, validation.settings, resolvableFacts, pagesById)

  // Without a choice of the merchant's own the stylesheet is exactly the theme's. Once any font was chosen, every family
  // the site is set in is served, the theme's own included.
  const chose = Object.values(validation.settings.theme.overrides?.font ?? {}).some(Boolean)
  const blockStyles = blockStylesInUse(input.site.pages, registry)
  const siteFont = chose ? applyOverrides(input.theme.tokens, validation.settings.theme.overrides).font : {}
  const fonts = siteFonts({ ...siteFont, blocks: blockStyles.fonts }, validation.settings.locales)
  const choices = motionChoices(input.site.pages)
  const themeCss = buildThemeCss(input.theme, validation.settings, choices.any)
  const cssContent = (blockStyles.sized ? scaleFontSizes(themeCss) : themeCss) + (blockStyles.devices ? `\n${DEVICE_CSS}\n` : '') + (fonts?.css ?? '')
  const hashedCssPath = `assets/site.${sha256Short(cssContent)}.css`

  const needs = detectInteractiveNeeds(validation.settings, input.site.pages, registry, Boolean(input.turnstileSiteKey?.trim()), input.theme)
  let jsContent: string | null = null
  let hashedInteractiveJsPath: string | null = null
  let interactiveScriptGzipBytes = 0
  // a section that chose a motion needs the script that loads the motion script, also where nothing else needs one
  const interactive = hasAnyInteractiveNeed(needs)
  const loaderOnly = !interactive && choices.moving && validation.settings.motion?.enabled !== false
  if (interactive || loaderOnly) {
    jsContent = buildInteractiveJs(needs)
    hashedInteractiveJsPath = `assets/site.${sha256Short(jsContent)}.js`
    interactiveScriptGzipBytes = gzipSync(Buffer.from(jsContent, 'utf8')).byteLength
  }

  const motionJsContent = buildDeferredMotionJs(choices.any ? (validation.settings.motion ?? DEFAULT_SITE_MOTION) : undefined)
  const hashedMotionJsPath = `assets/motion.${sha256Short(motionJsContent)}.js`
  const motionScriptGzipBytes = gzipSync(Buffer.from(motionJsContent, 'utf8')).byteLength

  const hasConsentBanner = needs.ga4MeasurementId !== null || needs.metaPixelId !== null
  const siteNoindex = !trustAllows(input.trustLevel, 'site.indexable') || servingState !== 'NORMAL'
  const chatEnabled = input.enableStorefrontChat === true || siteHasChatLauncherBlock(input.site.pages, validation.settings.locales)
  const chatAssets = chatEnabled ? getBuyerChatWidgetAssets(validation.settings.locales.some(isRtl)) : null

  return {
    validatedSettings: validation.settings,
    breadcrumbScopes: publishedBreadcrumbScopes(input.site.pages, validation.settings),
    servingState,
    baseUrl,
    resolvableFacts,
    pagesById,
    publicProductsByLocale,
    cssContent,
    fonts,
    hashedCssPath,
    jsContent,
    hashedInteractiveJsPath,
    loaderOnly,
    needs,
    scripts: new Map(),
    interactiveScriptGzipBytes,
    motionJsContent,
    hashedMotionJsPath,
    motionScriptGzipBytes,
    hasConsentBanner,
    siteNoindex,
    chatAssets,
  }
}

export function buildProductGridDependencySnapshot(input: CompileInput, plan: PreparedCompilePlan): string {
  const locales = [...plan.validatedSettings.locales].sort()
  const snapshot = locales.map((locale) => {
    const byId = plan.publicProductsByLocale.get(locale) ?? EMPTY_PUBLIC_PRODUCTS
    const entries = [...byId.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, card]) => ({
        card,
        asset: card.image ? (input.assets.get(card.image.assetId) ?? null) : null,
      }))
    return {
      locale,
      inquiryTarget: resolveReachableSiteInquiryHrefForLocale(plan.validatedSettings, locale, plan.pagesById),
      // An "all" or category grid lists products in this order, so a reorder alone must count as a change.
      order: [...byId.keys()],
      entries,
    }
  })
  return JSON.stringify(snapshot)
}

export function resolvePageFilePath(route: string, pageType: SitePageInput['type'], locale: SiteLocale, defaultLocale: SiteLocale): string {
  return routeToFilePath(route, pageType, locale, defaultLocale)
}

export function resolveLocalizedPageRoute(route: string, locale: SiteLocale, defaultLocale: SiteLocale): string {
  return localizedRoute(route, locale, defaultLocale)
}

export function formatSitemapXml(baseUrl: string, sitemapRoutes: readonly string[], today: string): string {
  const sitemapEntries = sitemapRoutes
    .map((r) => `  <url>\n    <loc>${escapeXml(`${baseUrl}${r}`)}</loc>\n    <lastmod>${escapeXml(today)}</lastmod>\n  </url>`)
    .join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${sitemapEntries}\n</urlset>`
}

export interface CompiledPageLocaleOutput {
  readonly filePath: string
  readonly html: string
  readonly isIndexablePage: boolean
  readonly route: string
  readonly searchDoc: SearchIndexDocument | null
}

/** Leaves out certificate blocks, and the figures and spec rows that cite a certificate. */
function withoutCertificates(value: unknown): unknown {
  if (Array.isArray(value))
    return value.flatMap((entry) => {
      const node = asRecord(entry)
      const wall = node.type === 'CertificateWall' && Object.keys(asRecord(asRecord(node.props).certMarks)).length > 0
      return wall || node.certMark ? [] : [withoutCertificates(entry)]
    })
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, withoutCertificates(child)]))
}

/** Writes the checked certificate records into the certificate blocks: all of them, or those behind the picked facts. */
function withCertificateRecords(data: PageData, input: CompileInput, locale: SiteLocale): PageData {
  const records = input.buyerPages?.certificateWall
  if (!records?.length) return data
  type Wall = { showNumber?: boolean; source?: { kind?: string; certificates?: unknown[] } }
  const label = (record: (typeof records)[number], showNumber: boolean) => {
    const words = record.names[locale] ?? record.names.en
    return words ? [words.name, showNumber ? words.number : '', words.note].filter(Boolean).join(' · ') : ''
  }
  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(visit)
    if (!value || typeof value !== 'object') return value
    const node = Object.fromEntries(Object.entries(value).map(([key, child]) => [key, visit(child)]))
    // figures and spec rows that cite a checked certificate go with it when it ends
    const marked = (entries: unknown[]) =>
      entries.map((entry) => {
        const cited = scanFactRefs(entry).refs.map((ref) => ref.factId.toLowerCase())
        const marks = records.filter((r) => r.mark && r.factIds.some((id) => cited.includes(id))).map((r) => r.mark)
        return marks.length ? { ...(entry as object), certMark: marks.join(' ') } : entry
      })
    const given = node.props as { items?: unknown[]; source?: { rows?: unknown[] } } | undefined
    if (node.type === 'FactoryStats' && Array.isArray(given?.items)) return { ...node, props: { ...given, items: marked(given.items) } }
    if (node.type === 'SpecTable' && Array.isArray(given?.source?.rows))
      return { ...node, props: { ...given, source: { ...given.source, rows: marked(given.source.rows) } } }
    if (node.type !== 'CertificateWall') return node
    const props = node.props as Wall
    const listed =
      props.source?.kind === 'selected'
        ? (props.source.certificates ?? []).map((picked) => {
            const id = asString(asRecord(picked).$fact).toLowerCase()
            const record = records.find((r) => r.factIds.includes(id))
            return record ? label(record, props.showNumber === true) : picked
          })
        : (() => {
            // certificate-subject facts stay listed as before; a record one of them already stands for is not repeated
            const own = [...input.confirmedFacts.values()].filter(
              (f) => f.subjectType === 'CERTIFICATE' && isFactUsable({ status: f.status, valid_until: f.validUntil }, input.today),
            )
            const listedIds = new Set(own.map((f) => f.id.toLowerCase()))
            return [
              ...own.map((f) => formatFactValue(f.value, locale)),
              ...records.filter((record) => !record.factIds.some((id) => listedIds.has(id))).map((record) => label(record, props.showNumber === true)),
            ]
          })()
    const certMarks = Object.fromEntries(records.flatMap((r) => (r.mark ? [[label(r, props.showNumber === true), r.mark]] : [])))
    return { ...node, props: { ...props, certMarks, source: { kind: 'selected', certificates: [...new Set(listed)] } } }
  }
  return visit(data) as PageData
}

/** A page with the shop's checked certificates and confirmed facts in it, as text in the page's language. The editor canvas uses it too. */
export function withRecordsAndFacts(input: CompileInput, plan: PreparedCompilePlan, data: PageData, locale: SiteLocale): PageData {
  return resolveFactRefs(withCertificateRecords(data, input, locale), plan.resolvableFacts, {
    locale,
    today: input.today,
    replace: (fact) => formatPageFactValue(fact, locale, input.factEnumLabels),
  })
}

// the product page a template switch adds: it is the merchant's to fill, and is not published until they have
const TEMPLATE_PRODUCT_ROUTE = '/products/flagship'

function withHeading(data: PageData): PageData {
  if (data.content.some((block) => block.type === 'PageHeader' || block.type === 'Hero')) return data
  const defaults = FULL_BLOCK_REGISTRY.get('PageHeader')?.defaults as Record<string, unknown>
  const heading = { type: 'PageHeader', props: { ...defaults, id: 'page-heading', _v: 1, title: String(data.root.props.title ?? '') } }
  return { ...data, content: [heading, ...data.content] }
}

/** Without the template's product page while it holds nothing of the merchant's */
function withoutEmptyProductPage(input: CompileInput): CompileInput {
  const pages = input.site.pages.filter(
    (page) =>
      page.route !== TEMPLATE_PRODUCT_ROUTE || Object.values(asRecord(asRecord(page.document).locales)).some((data) => hasMerchantContent(data as PageData)),
  )
  return pages.length === input.site.pages.length ? input : { ...input, site: { ...input.site, pages } }
}

/** Whether any block gives the visitor a form or a link that goes to /search */
function sendsToSearch(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(sendsToSearch)
  if (!value || typeof value !== 'object') return false
  const node = value as Record<string, unknown>
  const props = asRecord(node.props)
  if (!props.hidden) {
    if (node.type === 'UtilityMessage' && props.kind === 'search-results') return true
    if (node.type === 'OverlayPanel' && props._variant === 'search') return true
    if (node.type === 'Catalog' && props._variant === 'no-results' && asArray(props.suggestions).length > 0) return true
  }
  return Object.values(node).some(sendsToSearch)
}

/**
 * The page those lead to, when the merchant has none: the search over the published index, and below it every published
 * product and the way to ask, which is also what a visitor without scripts gets.
 */
function withSearchPage(input: CompileInput): CompileInput {
  if (input.site.pages.some((page) => page.route === '/search') || !input.site.pages.some((page) => sendsToSearch(page.document))) return input
  const contact = input.site.pages.find((page) => page.type === 'CONTACT')
  const defaultsOf = (type: string) => structuredClone(FULL_BLOCK_REGISTRY.get(type)?.defaults) as Record<string, unknown>
  const locales = Object.fromEntries(
    input.site.settings.locales.map((locale) => {
      const words = searchWords(locale)
      const actions = contact ? [{ label: siteChrome(locale).contact, link: { kind: 'page', pageId: contact.id } }] : []
      const content = [
        {
          type: 'UtilityMessage',
          props: { ...defaultsOf('UtilityMessage'), id: 'site-search', _v: 1, kind: 'search-results', title: words.search, actions },
        },
        {
          type: 'ProductGrid',
          props: { ...defaultsOf('ProductGrid'), id: 'site-search-products', _v: 1, title: words.all, source: { kind: 'all' }, limit: 48, columns: 3 },
        },
      ]
      return [locale, { root: { props: { title: words.search, noindex: true } }, content }]
    }),
  )
  const page = { id: SEARCH_PAGE_ID, route: '/search', type: 'CUSTOM' as const, document: { schemaVersion: 1, locales } }
  return { ...input, site: { ...input.site, pages: [...input.site.pages, page] } }
}

const COMPANY_FACTS_TITLE: Partial<Record<SiteLocale, string>> = { 'zh-CN': '公司信息', 'zh-TW': '公司資訊', ar: 'معلومات الشركة' }

/** The shop's own figures take the place of a numbers section's examples, in that section; a page without one gets them as a table when it lost examples */
function withCompanyFacts(data: PageData, input: CompileInput, locale: SiteLocale, lostExamples: boolean): PageData {
  const content = withCompanyFigures(data.content, companyFigures(input))
  return lostExamples && content === data.content ? withConfirmedCompanyFacts(data, input, locale) : { ...data, content }
}

/** A company page whose examples were left out still states what the merchant confirmed about the company */
function withConfirmedCompanyFacts(data: PageData, input: CompileInput, locale: SiteLocale): PageData {
  const metrics = input.buyerPages?.factory?.confirmedMetrics ?? []
  if (metrics.length === 0 || data.content.some((block) => block.type === 'SpecTable')) return data
  const after = data.content[0]?.type === 'PageHeader' ? 1 : 0
  return { ...data, content: [...data.content.slice(0, after), companyFactsTable(metrics, locale), ...data.content.slice(after)] }
}

/** What the shop has confirmed about itself, as the figures of a numbers section. The editor canvas shows the same ones. */
export const companyFigures = (input: Pick<CompileInput, 'buyerPages'>) =>
  (input.buyerPages?.factory?.confirmedMetrics ?? [])
    .slice(0, 40)
    .map((m) => ({ label: m.label.slice(0, 60), value: m.value, ...(m.mark ? { certMark: m.mark } : {}) }))

type ConfirmedMetric = NonNullable<NonNullable<CompileInput['buyerPages']>['factory']>['confirmedMetrics'][number]

function companyFactsTable(metrics: readonly ConfirmedMetric[], locale: SiteLocale) {
  return {
    type: 'SpecTable' as const,
    props: {
      id: 'confirmed-company-facts',
      _v: 1,
      title: COMPANY_FACTS_TITLE[locale] ?? 'Company information',
      striped: true,
      source: { kind: 'rows' as const, rows: metrics.slice(0, 40).map((m) => ({ label: m.label.slice(0, 60), value: m.value })) },
    },
  }
}

/**
 * The generated company page is not editable and lists only the facts confirmed by the day it was made: add the ones
 * confirmed since, to its own table when it has one.
 */
function withFactsConfirmedSince(data: PageData, input: CompileInput, locale: SiteLocale): PageData {
  const listed = JSON.stringify(data.content)
  const metrics = (input.buyerPages?.factory?.confirmedMetrics ?? []).filter((m) => m.factRefId && !listed.includes(m.factRefId))
  if (metrics.length === 0) return data
  const table = companyFactsTable(metrics, locale)
  const at = data.content.findIndex((block) => block.type === 'SpecTable' && block.props.id === 'company-facts')
  if (at >= 0) {
    const own = data.content[at] as unknown as { props: { source: { rows: unknown[] } } }
    const source = { ...own.props.source, rows: [...own.props.source.rows, ...table.props.source.rows] }
    const merged = { ...data.content[at], props: { ...own.props, source } } as unknown as PageData['content'][number]
    return { ...data, content: data.content.map((block, i) => (i === at ? merged : block)) }
  }
  // under the headline
  return { ...data, content: [...data.content.slice(0, 1), table, ...data.content.slice(1)] as PageData['content'] }
}

export function compileSinglePageForLocale(
  input: CompileInput,
  plan: PreparedCompilePlan,
  resolvedSettings: SiteSettings,
  locale: SiteLocale,
  page: SitePageInput,
): CompiledPageLocaleOutput | null {
  const doc = asRecord(page.document)
  const localesMap = asRecord(doc.locales)
  const pageDataFor = (loc: SiteLocale) => (localesMap[loc] ?? localesMap[resolvedSettings.defaultLocale]) as PageData | undefined
  const sourcePageData = pageDataFor(locale)
  if (!sourcePageData) return null
  const localized = localizeSystemLabels(sourcePageData, page.type, locale)
  const published = withoutUnfilledExamples(localized, locale)
  const stated = localizeDefaultWording(published, locale)
  const lostExamples = published.content.length < localized.content.length
  const informed =
    page.type === 'ABOUT'
      ? withFactsConfirmedSince(stated, input, locale)
      : page.type === 'FACTORY'
        ? withCompanyFacts(stated, input, locale, lostExamples)
        : stated
  const headed = page.route === TEMPLATE_PRODUCT_ROUTE ? withHeading(informed) : informed
  const resolvedPage = withRecordsAndFacts(input, plan, headed, locale)
  const route = localizedRoute(page.route, locale, resolvedSettings.defaultLocale)
  const canonicalUrl = `${plan.baseUrl}${route}`
  const ctx: CompileContext = {
    generatedNav: generatedNavEntries(input, resolvedSettings, locale, plan.baseUrl, plan.pagesById),
    settings: resolvedSettings,
    breadcrumbScope: plan.siteNoindex || !plan.breadcrumbScopes.get(locale)?.pageIds.has(page.id) ? undefined : plan.breadcrumbScopes.get(locale),
    locale,
    pagesById: plan.pagesById,
    assets: input.assets,
    omitMissingImages: input.omitMissingImages,
    publicProductsById: plan.publicProductsByLocale.get(locale) ?? EMPTY_PUBLIC_PRODUCTS,
    ...siteBlockData(input, resolvedSettings, locale, plan.pagesById),
    theme: input.theme,
    canonicalUrl,
    hasPageInquiryForm: blocksHaveInquiryForm(asArray(resolvedPage.content)),
    hasPrivacyCenter: Boolean(input.buyerPages?.privacyCenter),
    inquiryAnchorAssigned: false,
    inquiryForm: input.inquiryForm,
    turnstileSiteKey: input.turnstileSiteKey?.trim() || undefined,
    lcpAssigned: false,
    motion: { mark: resolvedSettings.motion?.enabled !== false },
    annotatedFaqQuestions: page.type === 'FAQ' && !plan.siteNoindex && resolvedPage.root.props.noindex !== true ? new Set() : undefined,
  }

  const rootTitle = resolvedPage.root.props.title
  const titleTpl = localizeText(resolvedSettings.seo.titleTemplate, locale, resolvedSettings.defaultLocale, '%s')
  const fullTitle = titleTpl.includes('%s') ? titleTpl.replace('%s', rootTitle) : `${rootTitle} | ${titleTpl}`
  const desc = resolvedPage.root.props.description ?? localizeText(resolvedSettings.seo.defaultDescription, locale, resolvedSettings.defaultLocale)
  const pageNoindex = plan.siteNoindex || page.type === 'NOT_FOUND' || resolvedPage.root.props.noindex === true
  const robotsContent = pageNoindex ? 'noindex, nofollow' : 'index, follow'
  const isIndexablePage = page.type !== 'NOT_FOUND' && resolvedPage.root.props.noindex !== true && !page.route.includes(':slug')

  // C5-04/09：互链只指向同页可收录的版本；缺译时与实际渲染使用同一份回退数据。
  let hreflangLinksHtml = ''
  if (!pageNoindex && isIndexablePage) {
    const indexableLocales = resolvedSettings.locales.filter((loc) => {
      const sibling = pageDataFor(loc)
      return sibling && sibling.root.props.noindex !== true
    })
    const alternateTags = indexableLocales.map((loc) => {
      const altHref = `${plan.baseUrl}${localizedRoute(page.route, loc, resolvedSettings.defaultLocale)}`
      return `<link rel="alternate" hreflang="${escapeHtml(loc)}" href="${escapeHtml(altHref)}">`
    })
    if (indexableLocales.includes(resolvedSettings.defaultLocale)) {
      const xDefaultHref = `${plan.baseUrl}${localizedRoute(page.route, resolvedSettings.defaultLocale, resolvedSettings.defaultLocale)}`
      alternateTags.push(`<link rel="alternate" hreflang="x-default" href="${escapeHtml(xDefaultHref)}">`)
    }
    hreflangLinksHtml = alternateTags.join('\n')
  }

  // C9-01：Open Graph 标签（标题、描述、地址、类型、语言，以及可选的 ogImage，全部严格 HTML 转义）
  const ogTags: string[] = [
    `<meta property="og:title" content="${escapeHtml(fullTitle)}">`,
    ...(desc ? [`<meta property="og:description" content="${escapeHtml(desc)}">`] : []),
    `<meta property="og:url" content="${escapeHtml(canonicalUrl)}">`,
    '<meta property="og:type" content="website">',
    `<meta property="og:locale" content="${escapeHtml(locale)}">`,
  ]
  const ogImgRef = resolvedPage.root.props.ogImage ?? resolvedSettings.seo.ogImage
  if (ogImgRef?.assetId) {
    const ogAsset = input.assets.get(ogImgRef.assetId) ?? input.assets.get(ogImgRef.assetId.toLowerCase())
    if (ogAsset) {
      const rawPath = ogAsset.publicPath
      const ogImageUrl = /^https?:\/\//i.test(rawPath) ? rawPath : `${plan.baseUrl}${rawPath.startsWith('/') ? rawPath : `/${rawPath}`}`
      ogTags.push(`<meta property="og:image" content="${escapeHtml(ogImageUrl)}">`)
      const ogAlt = resolvedImageAlt(ogImgRef.alt, ogAsset, locale)
      if (ogAlt.length > 0) {
        ogTags.push(`<meta property="og:image:alt" content="${escapeHtml(ogAlt)}">`)
      }
    }
  }

  const headerHtml = renderHeader(ctx, page.route)
  // A product page offers its own product for the basket, under the first block, and names it for inquiries sent from here
  const ownProduct = [...ctx.publicProductsById.values()].find((p) => p.basket && normalizeCatalogRoutePath(p.detailHref) === normalizeCatalogRoutePath(route))
  const mainHtml = ownProduct
    ? [
        renderBlockList(resolvedPage.content.slice(0, 1), ctx),
        `<div class="container card-actions" data-page-product="${escapeHtml(ownProduct.id)}">${basketLink(ownProduct.id, ctx, 'btn btn-primary')}</div>`,
        renderBlockList(resolvedPage.content.slice(1), ctx),
      ].join('\n')
    : renderBlockList(resolvedPage.content, ctx)
  const consentHtml = renderConsentBanner(locale, plan.hasConsentBanner)
  const footerHtml = renderFooter(ctx)

  const chatBlockProps = findChatLauncherBlockProps(resolvedPage.content)
  const shouldInjectChat = Boolean(plan.chatAssets && (input.enableStorefrontChat === true || chatBlockProps !== null))
  let chatCssTag = ''
  let chatWidgetHtml = ''
  let chatScriptTag = ''
  if (shouldInjectChat && plan.chatAssets) {
    const blockFacts = Array.isArray(chatBlockProps?.publishedFactsSummary)
      ? (chatBlockProps.publishedFactsSummary as unknown[]).filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      : undefined
    chatCssTag = `<link rel="stylesheet" href="/${escapeHtml(plan.chatAssets.cssPath)}">`
    chatWidgetHtml = renderBuyerChatWidgetHtml({
      locale,
      launcherLabel: typeof chatBlockProps?.buttonLabel === 'string' ? chatBlockProps.buttonLabel : undefined,
      welcomeMessage: typeof chatBlockProps?.welcomeMessage === 'string' ? chatBlockProps.welcomeMessage : undefined,
      publishedFactsSummary: collectPublishedFactsSummary(input, locale, blockFacts),
      turnstileSiteKey: ctx.turnstileSiteKey,
    })
    chatScriptTag = `\n<script src="/${escapeHtml(plan.chatAssets.jsPath)}" defer></script>`
  }

  const needsFallbackH1 =
    (page.type === 'CONTACT' || page.type === 'PRIVACY' || page.type === 'TERMS' || page.type === 'NOT_FOUND') &&
    !/<h1\b/i.test(mainHtml) &&
    rootTitle.trim().length > 0
  const shownMainHtml = needsFallbackH1
    ? `<h1 style="position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0">${escapeHtml(rootTitle)}</h1>${mainHtml}`
    : mainHtml
  const longPage = resolvedPage.content.length > LONG_PAGE_SECTIONS
  const anchored = limitInquiryFields(placeInquiryAnchor(shownMainHtml))
  const effectiveMainHtml = longPage ? markDrawnLater(anchored, resolvedPage.content) : anchored
  const fallbackHtml = inquiryFallbackHtml(ctx, headerHtml, effectiveMainHtml, footerHtml)
  const scriptTag = pageScriptTag(plan, headerHtml + effectiveMainHtml + fallbackHtml + consentHtml + chatWidgetHtml + footerHtml, Boolean(ctx.motion?.chosen))

  const html = [
    '<!doctype html>',
    `<html lang="${escapeHtml(locale)}"${isRtl(locale) ? ' dir="rtl"' : ''}>`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(fullTitle)}</title>`,
    desc ? `<meta name="description" content="${escapeHtml(desc)}">` : '',
    `<meta name="robots" content="${robotsContent}">`,
    `<link rel="canonical" href="${escapeHtml(canonicalUrl)}">`,
    hreflangLinksHtml,
    ogTags.join('\n'),
    `<link rel="stylesheet" href="/${escapeHtml(plan.hashedCssPath)}">`,
    chatCssTag,
    longPage ? LONG_PAGE_STYLE : '',
    !ctx.hasPageInquiryForm
      ? `<meta name="inquiry-fallback" content="${escapeHtml(ctx.siteInquiryHref() ?? localizedRoute('/inquiry', locale, resolvedSettings.defaultLocale))}">`
      : '',
    motionLayerMeta(plan),
    '</head>',
    '<body>',
    headerHtml,
    `<main id="main-content" class="site-main"${ctx.annotatedFaqQuestions?.size ? ' itemscope itemtype="https://schema.org/FAQPage"' : ''}>${effectiveMainHtml}</main>`,
    fallbackHtml,
    consentHtml,
    chatWidgetHtml,
    footerHtml + scriptTag + chatScriptTag,
    '</body>',
    '</html>',
  ]
    .filter(Boolean)
    .join('\n')

  const filePath = routeToFilePath(page.route, page.type, locale, resolvedSettings.defaultLocale)
  let searchDoc: SearchIndexDocument | null = null
  if (isIndexablePage) {
    // the search index is a file of its own that nothing filters: it does not name certificates
    const plainBody = extractPlainTextFromBlocks(withoutCertificates(resolvedPage.content) as unknown[], ctx)
    let excerpt = plainBody || desc || rootTitle
    const excerptLimit = 220
    if (excerpt.length > excerptLimit) {
      const ellipsis = '...'
      const end = excerptLimit - ellipsis.length
      const splitsPair = (excerpt.codePointAt(end - 1) ?? 0) > 0xffff
      excerpt = excerpt.slice(0, splitsPair ? end - 1 : end) + ellipsis
    }
    searchDoc = {
      id: `${locale}:${page.id}`,
      route,
      locale,
      title: rootTitle,
      excerpt,
      keywords: extractKeywords(rootTitle, excerpt),
    }
  }

  return {
    filePath,
    html,
    isIndexablePage,
    route,
    searchDoc,
  }
}

/**
 * `#inquiry` where no element carries that id (a page without a form, or with one that has its own id): one visible line
 * under the page that leads to the form, so that the link also works without the script.
 */
/** A form that sends an inquiry, as it stands in a page; the chat window's lead form is not one. */
const INQUIRY_FORM_TAG = /<form\b(?![^>]*data-chat-lead-form)[^>]*(?:data-inquiry-form="true"|action="\/_api\/inquiry")/
const INQUIRY_ID = / id="inquiry"(?=[\s/>])/g

/**
 * `#inquiry` lands at the first inquiry form of a page, whatever block draws it, and the page carries the id once. A page
 * without a form keeps the first such anchor the merchant set.
 */
function placeInquiryAnchor(mainHtml: string): string {
  const formAt = INQUIRY_FORM_TAG.exec(mainHtml)?.index
  if (formAt === undefined) {
    let seen = false
    return mainHtml.replace(INQUIRY_ID, (id) => {
      const first = !seen
      seen = true
      return first ? id : ''
    })
  }
  // the sections still open where the form starts; the innermost is the form's own block
  const open: { at: number; tag: string }[] = []
  for (const found of mainHtml.slice(0, formAt).matchAll(/<section\b[^>]*>|<\/section>/g)) {
    if (found[0] === '</section>') open.pop()
    else open.push({ at: found.index, tag: found[0] })
  }
  const own = open.at(-1)
  // another block that had the id gets its own back
  const unnamed = (html: string) =>
    html.replace(/<[a-z][^<>]* id="inquiry"(?=[\s/>])[^<>]*>/g, (tag) => {
      const blockId = /\sdata-block-id="([^"]+)"/.exec(tag)?.[1]
      return tag.replace(new RegExp(INQUIRY_ID.source), blockId && blockId !== 'inquiry' ? ` id="${blockId}"` : '')
    })
  if (own && new RegExp(INQUIRY_ID.source).test(own.tag)) return unnamed(mainHtml.slice(0, own.at)) + own.tag + unnamed(mainHtml.slice(own.at + own.tag.length))
  // else a section around the form's block, so that the buyer lands at its heading and the block keeps its own id
  const start = own?.at ?? formAt
  let end = mainHtml.indexOf('</form>', formAt) + '</form>'.length
  if (own) {
    let depth = 0
    for (const found of mainHtml.slice(own.at).matchAll(/<section\b|<\/section>/g)) {
      depth += found[0] === '</section>' ? -1 : 1
      end = own.at + found.index + found[0].length
      if (depth === 0) break
    }
  }
  return `${unnamed(mainHtml.slice(0, start))}<section id="inquiry" class="inquiry-anchor">${unnamed(mainHtml.slice(start, end))}</section>${unnamed(mainHtml.slice(end))}`
}

/** On a page without any inquiry form, `#inquiry` is a line that links on to the form. */
function inquiryFallbackHtml(ctx: CompileContext, headerHtml: string, mainHtml: string, footerHtml: string): string {
  const shell = `${headerHtml}${mainHtml}${footerHtml}`
  if (!shell.includes('href="#inquiry"') || INQUIRY_FORM_TAG.test(mainHtml) || new RegExp(INQUIRY_ID.source).test(shell)) return ''
  const href = escapeHtml(ctx.siteInquiryHref() ?? localizedRoute('/inquiry', ctx.locale, ctx.settings.defaultLocale))
  return `<p id="inquiry" class="inquiry-fallback" data-inquiry-fallback="true"><a href="${href}">${escapeHtml(siteChrome(ctx.locale).inquireNow)}</a></p>`
}

export interface SiteShellDocumentOptions {
  readonly input: CompileInput
  readonly plan: PreparedCompilePlan
  readonly resolvedSettings: SiteSettings
  readonly locale: SiteLocale
  readonly route: string
  readonly title: string
  readonly description?: string
  readonly noindex?: boolean
  readonly mainHtml: string
  readonly extraHeadHtml?: string
  readonly extraBodyEndHtml?: string
}

export function renderSiteShellDocument(options: SiteShellDocumentOptions): string {
  const { input, plan, resolvedSettings, locale, route, title, description, extraHeadHtml, extraBodyEndHtml } = options
  const mainHtml = limitInquiryFields(placeInquiryAnchor(options.mainHtml))
  const locRoute = localizedRoute(route, locale, resolvedSettings.defaultLocale)
  const canonicalUrl = `${plan.baseUrl}${locRoute}`
  const shellHasInquiryAnchor = /\bid="inquiry"(?:\s|>)/.test(mainHtml)
  const ctx: CompileContext = {
    generatedNav: generatedNavEntries(input, resolvedSettings, locale, plan.baseUrl, plan.pagesById),
    settings: resolvedSettings,
    breadcrumbScope: undefined,
    locale,
    pagesById: plan.pagesById,
    assets: input.assets,
    omitMissingImages: input.omitMissingImages,
    publicProductsById: plan.publicProductsByLocale.get(locale) ?? EMPTY_PUBLIC_PRODUCTS,
    ...siteBlockData(input, resolvedSettings, locale, plan.pagesById),
    theme: input.theme,
    canonicalUrl,
    hasPageInquiryForm: shellHasInquiryAnchor,
    hasPrivacyCenter: Boolean(input.buyerPages?.privacyCenter),
    inquiryAnchorAssigned: shellHasInquiryAnchor,
    inquiryForm: input.inquiryForm,
    lcpAssigned: false,
  }

  const titleTpl = localizeText(resolvedSettings.seo.titleTemplate, locale, resolvedSettings.defaultLocale, '%s')
  const fullTitle = titleTpl.includes('%s') ? titleTpl.replace('%s', title) : `${title} | ${titleTpl}`
  const desc = description ?? localizeText(resolvedSettings.seo.defaultDescription, locale, resolvedSettings.defaultLocale)
  const pageNoindex = plan.siteNoindex || options.noindex === true
  const robotsContent = pageNoindex ? 'noindex, nofollow' : 'index, follow'

  const headerHtml = renderHeader(ctx, route)
  const consentHtml = renderConsentBanner(locale, plan.hasConsentBanner)
  const footerHtml = renderFooter(ctx)
  const fallbackHtml = inquiryFallbackHtml(ctx, headerHtml, mainHtml, footerHtml)
  const scriptTag = pageScriptTag(plan, headerHtml + mainHtml + fallbackHtml + consentHtml + footerHtml, false)
  const extraEnd = extraBodyEndHtml ? `\n${extraBodyEndHtml}` : ''

  return [
    '<!doctype html>',
    `<html lang="${escapeHtml(locale)}"${isRtl(locale) ? ' dir="rtl"' : ''}>`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(fullTitle)}</title>`,
    desc ? `<meta name="description" content="${escapeHtml(desc)}">` : '',
    `<meta name="robots" content="${robotsContent}">`,
    `<link rel="canonical" href="${escapeHtml(canonicalUrl)}">`,
    `<link rel="stylesheet" href="/${escapeHtml(plan.hashedCssPath)}">`,
    extraHeadHtml ?? '',
    motionLayerMeta(plan),
    '</head>',
    '<body>',
    headerHtml,
    `<main id="main-content" class="site-main">${mainHtml}</main>`,
    fallbackHtml,
    consentHtml,
    footerHtml + scriptTag + extraEnd,
    '</body>',
    '</html>',
  ]
    .filter(Boolean)
    .join('\n')
}

export function appendBuyerPagesToRelease(
  input: CompileInput,
  plan: PreparedCompilePlan,
  files: Record<string, { readonly content: string; readonly contentType: string }>,
  sitemapRoutes: string[],
): void {
  const turnstileSiteKey = input.turnstileSiteKey?.trim() || undefined
  const inquiryAssets = getBuyerInquiryFlowAssets({ hasTurnstile: Boolean(turnstileSiteKey) })
  let emittedInquiryPage = false

  for (const locale of plan.validatedSettings.locales) {
    const locRoute = localizedRoute('/inquiry', locale, plan.validatedSettings.defaultLocale)
    const trimmed = locRoute.replace(/^\/+|\/+$/g, '')
    const filePath = trimmed.length === 0 ? 'index.html' : `${trimmed}/index.html`
    if (files[filePath]) continue

    const resolvedSettings = resolveFactRefs(plan.validatedSettings, plan.resolvableFacts, { locale, today: input.today })
    const homeHref = localizedRoute('/', locale, resolvedSettings.defaultLocale)
    const flow = renderBuyerInquiryFlowMainHtml({ locale, homeHref, turnstileSiteKey })
    const html = renderSiteShellDocument({
      input,
      plan,
      resolvedSettings,
      locale,
      route: '/inquiry',
      title: flow.title,
      description: flow.description,
      noindex: true,
      mainHtml: flow.mainHtml,
      extraHeadHtml: `<link rel="stylesheet" href="/${escapeHtml(inquiryAssets.cssPath)}">`,
      extraBodyEndHtml: `<script src="/${escapeHtml(inquiryAssets.jsPath)}" defer></script>`,
    })
    files[filePath] = { content: html, contentType: 'text/html; charset=utf-8' }
    emittedInquiryPage = true
  }

  if (emittedInquiryPage) {
    files[inquiryAssets.cssPath] = { content: inquiryAssets.cssContent, contentType: 'text/css; charset=utf-8' }
    files[inquiryAssets.jsPath] = { content: inquiryAssets.jsContent, contentType: 'application/javascript; charset=utf-8' }
  }

  if (plan.chatAssets) {
    files[plan.chatAssets.cssPath] = { content: plan.chatAssets.cssContent, contentType: 'text/css; charset=utf-8' }
    files[plan.chatAssets.jsPath] = { content: plan.chatAssets.jsContent, contentType: 'application/javascript; charset=utf-8' }
  }

  appendBuyerTemplatePages({
    buyerPages: input.buyerPages,
    basketProducts: new Map([...plan.publicProductsByLocale].map(([loc, byId]) => [loc, [...byId.values()].flatMap((p) => (p.basket ? [p.basket] : []))])),
    assets: input.assets,
    settings: plan.validatedSettings,
    theme: input.theme,
    baseUrl: plan.baseUrl,
    siteNoindex: plan.siteNoindex,
    files,
    sitemapRoutes,
    // Buyer template pages have no inline form, so an inquiry link goes to /inquiry
    siteNav: new Map(
      plan.validatedSettings.locales.map((locale) => [
        locale,
        [
          ...resolveSiteNav(plan.validatedSettings, locale, plan.pagesById),
          ...generatedNavEntries(input, plan.validatedSettings, locale, plan.baseUrl, plan.pagesById),
        ].flatMap((entry) => (entry.href === '#' ? [] : [entry.href === '#inquiry' ? { ...entry, href: '/inquiry' } : entry])),
      ]),
    ),
  })
}

/**
 * The files the stylesheet's font rules need, and an early fetch of at most two of them on every page. Pages with styles
 * of their own (catalog, quote and legal centre) link no site stylesheet, so they get the font rules as one of their own.
 * Pages kept from the last release already have all this: a different choice changes the site stylesheet's name, which
 * rebuilds every page.
 */
export function addFontFiles(
  files: Record<string, { readonly content: string; readonly contentType: string }>,
  plan: PreparedCompilePlan,
): SiteFonts['binaryFiles'] | null {
  const { fonts, validatedSettings } = plan
  if (!fonts) return null
  const fontCssPath = `assets/fonts.${sha256Short(fonts.css)}.css`
  for (const [name, page] of Object.entries(files)) {
    if (!name.endsWith('.html')) continue
    const ownStyles = !page.content.includes(`href="/${plan.hashedCssPath}"`)
    if (ownStyles) files[fontCssPath] = { content: fonts.css, contentType: 'text/css; charset=utf-8' }
    if (page.content.includes('<link rel="preload" as="font"')) continue
    const locale = /<html lang="([^"]+)"/.exec(page.content)?.[1] ?? validatedSettings.defaultLocale
    const links = fonts
      .preload(locale)
      .map((href) => `<link rel="preload" as="font" type="font/woff2" href="/${href}" crossorigin>`)
      .concat(ownStyles ? [`<link rel="stylesheet" href="/${fontCssPath}">`] : [])
      .join('\n')
    files[name] = { ...page, content: page.content.replace('</head>', () => `${links}\n</head>`) }
  }
  Object.assign(files, fonts.files)
  return fonts.binaryFiles
}

/** Every right-to-left page of a release, whichever renderer wrote it; the others are not touched. */
export function isolateRightToLeftPages(files: Record<string, { readonly content: string; readonly contentType: string }>): void {
  for (const [path, file] of Object.entries(files)) {
    if (path.endsWith('.html')) files[path] = { ...file, content: isolateLtrText(file.content) }
  }
}

export function compileStaticSiteRelease(source: CompileInput, registry: BlockRegistry): CompiledReleaseArtifact {
  const input = withSearchPage(withoutEmptyProductPage(source))
  const plan = prepareCompilePlan(input, registry)
  const files: Record<string, { readonly content: string; readonly contentType: string }> = {}

  files[plan.hashedCssPath] = { content: plan.cssContent, contentType: 'text/css; charset=utf-8' }
  if (plan.hashedInteractiveJsPath && plan.jsContent !== null) {
    files[plan.hashedInteractiveJsPath] = { content: plan.jsContent, contentType: 'application/javascript; charset=utf-8' }
  }
  files[plan.hashedMotionJsPath] = { content: plan.motionJsContent, contentType: 'application/javascript; charset=utf-8' }

  const sitemapRoutes: string[] = []
  let searchDocumentsCount = 0

  for (const locale of plan.validatedSettings.locales) {
    const resolvedSettings = resolveFactRefs(plan.validatedSettings, plan.resolvableFacts, { locale, today: input.today })
    const searchDocs: SearchIndexDocument[] = []

    for (const page of input.site.pages) {
      const compiledPage = compileSinglePageForLocale(input, plan, resolvedSettings, locale, page)
      if (!compiledPage) continue

      files[compiledPage.filePath] = { content: compiledPage.html, contentType: 'text/html; charset=utf-8' }
      if (compiledPage.isIndexablePage) {
        sitemapRoutes.push(compiledPage.route)
        if (compiledPage.searchDoc) {
          searchDocs.push(compiledPage.searchDoc)
        }
      }
    }

    searchDocumentsCount += searchDocs.length
    files[`search-index.${locale}.json`] = {
      content: JSON.stringify(searchDocs),
      contentType: 'application/json; charset=utf-8',
    }
  }

  appendBuyerPagesToRelease(input, plan, files, sitemapRoutes)
  isolateRightToLeftPages(files)

  files['robots.txt'] = {
    content: plan.siteNoindex ? 'User-agent: *\nDisallow: /' : `User-agent: *\nAllow: /\nSitemap: ${plan.baseUrl}/sitemap.xml`,
    contentType: 'text/plain; charset=utf-8',
  }

  files['sitemap.xml'] = {
    content: formatSitemapXml(plan.baseUrl, sitemapRoutes, input.today),
    contentType: 'application/xml; charset=utf-8',
  }
  markCertificateOnlyPages(files, plan.baseUrl)

  addPageScripts(files, plan)
  const binaryFiles = addFontFiles(files, plan)

  return {
    ...(binaryFiles ? { binaryFiles } : {}),
    files,
    hashedCssPath: plan.hashedCssPath,
    hashedInteractiveJsPath: plan.hashedInteractiveJsPath,
    interactiveScriptGzipBytes: plan.interactiveScriptGzipBytes,
    hashedMotionJsPath: plan.hashedMotionJsPath,
    motionScriptGzipBytes: plan.motionScriptGzipBytes,
    searchDocumentsCount,
  }
}
