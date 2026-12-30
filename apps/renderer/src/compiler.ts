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
  type Link,
  type PageData,
  type SitePageInput,
  type SiteSettings,
  type Theme,
  type ThemeTokens,
  validateSite,
} from '@platform/sitespec'
import { type BreadcrumbScope, type BreadcrumbScopes, canAnnotateBreadcrumb, publishedBreadcrumbScopes } from './breadcrumb.ts'
import { type BasketCatalogEntry, basketAddLinkHtml } from './buyer-basket-add.ts'
import { type BuyerChatWidgetAssets, getBuyerChatWidgetAssets, getBuyerChatWidgetCopy, renderBuyerChatWidgetHtml } from './buyer-chat-widget.ts'
import { getBuyerInquiryFlowAssets, renderBuyerInquiryFlowMainHtml } from './buyer-inquiry-flow.ts'
import { attachmentFieldHtml, basketCopy, generatedPageNavLabels } from './buyer-pages-templates.ts'
import { appendBuyerTemplatePages, type BuyerPagesCompileInput, FONT_STACK } from './buyer-site-pages.ts'
import { certificateAttr, certificateBlockAttr, markCertificateOnlyPages } from './certificate-marks.ts'
import { ALL_BLOCKS, FULL_BLOCK_REGISTRY } from './extended-blocks.ts'
import {
  annotateBlockMotionHtml,
  buildDeferredMotionJs,
  MOTION_LOADER_SNIPPET,
  MOTION_NO_PREF_CSS,
  MOTION_ROOT_TOKENS,
  MOTION_STATIC_CSS,
  motionPresetForBlock,
} from './motion-layer.ts'
import { extractRound2PlainText, ROUND2_MOTION_CSS, ROUND2_STATIC_CSS, renderRound2OrExtendedBlock } from './round2-blocks-render.ts'
import { isolateLtrText } from './rtl-isolate.ts'
import { type SiteFonts, siteFonts } from './site-fonts.ts'
import { SPEC_LABEL_TRANSLATIONS, SPEC_OPTION_TRANSLATIONS } from './spec-label-translations.ts'
import { localizeSystemLabels } from './system-labels.ts'
import type {
  CompiledReleaseArtifact,
  CompileInquiryFormFieldConfig,
  CompileInquiryFormSettings,
  CompilePublicProductItem,
  CompilePublicSpecAttribute,
  RenderAssetMeta,
  SearchIndexDocument,
  SiteSpec,
} from './types.ts'
import { hasMerchantContent, localizeDefaultWording, statedDownloadsFaq, withoutUnfilledExamples } from './unfilled-examples.ts'

export interface ResolvedPublicProductCard {
  readonly id: string
  readonly sku: string
  readonly name: string
  readonly summary: string
  readonly image: { readonly assetId: string; readonly alt: string } | null
  readonly detailHref: string
  readonly categoryIds?: readonly string[]
  /** set when a buyer may put this product in the inquiry basket */
  readonly basket?: BasketCatalogEntry
}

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

interface CompileContext {
  readonly breadcrumbScope: BreadcrumbScope | undefined
  readonly settings: SiteSettings
  readonly locale: SiteLocale
  readonly pagesById: ReadonlyMap<string, SitePageInput>
  /** menu entries for the generated pages, after the saved menu */
  readonly generatedNav: readonly NavEntry[]
  readonly confirmedFacts: ReadonlyMap<string, FactRecord>
  readonly assets: ReadonlyMap<string, RenderAssetMeta>
  readonly omitMissingImages?: boolean
  readonly publicProductsById: ReadonlyMap<string, ResolvedPublicProductCard>
  readonly publicSpecAttributes?: readonly CompilePublicSpecAttribute[]
  readonly today: string
  readonly theme: Theme
  /** 当前页面（当前语言）的规范地址，分享条等区块用 */
  readonly canonicalUrl: string
  readonly hasPageInquiryForm: boolean
  /** C10-06: the site publishes /privacy-center, so the footer may link to it */
  readonly hasPrivacyCenter?: boolean
  inquiryAnchorAssigned: boolean
  readonly inquiryForm?: CompileInquiryFormSettings
  readonly turnstileSiteKey?: string
  lcpAssigned: boolean
  // Per-page/locale, and absent unless this is an indexable FAQ page.
  readonly annotatedFaqQuestions?: Set<string>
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

const SHADOW_VALUE: Record<ThemeTokens['shadow'], string> = {
  none: 'none',
  soft: '0 4px 16px rgba(15, 23, 42, 0.08)',
  strong: '0 10px 30px rgba(15, 23, 42, 0.18)',
}

const SECTION_PADDING: Record<ThemeTokens['spacing']['section'], string> = {
  compact: '2rem',
  normal: '3.5rem',
  spacious: '5rem',
}

function sha256Short(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex').slice(0, 12)
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
}

function sanitizeHref(raw: string): string {
  const trimmed = raw.trim()
  if (/^(?:https?:|mailto:|tel:|\/|#)/i.test(trimmed)) {
    return trimmed
  }
  return '#'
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

function localizedRoute(route: string, locale: SiteLocale, defaultLocale: SiteLocale): string {
  const clean = route.startsWith('/') ? route : `/${route}`
  if (locale === defaultLocale) return clean
  return clean === '/' ? `/${locale}` : `/${locale}${clean}`
}

function routeToFilePath(route: string, pageType: SitePageInput['type'], locale: SiteLocale, defaultLocale: SiteLocale): string {
  if (pageType === 'NOT_FOUND') {
    return locale === defaultLocale ? '404.html' : `${locale}/404.html`
  }
  const locRoute = localizedRoute(route, locale, defaultLocale)
  const trimmed = locRoute.replace(/^\/+|\/+$/g, '')
  return trimmed.length === 0 ? 'index.html' : `${trimmed}/index.html`
}

function resolveLinkHref(link: Link | undefined, ctx: CompileContext): { href: string; external: boolean } {
  if (!link) return { href: '#', external: false }
  switch (link.kind) {
    case 'page': {
      const target = ctx.pagesById.get(link.pageId)
      if (!target) return { href: '#', external: false }
      return { href: localizedRoute(target.route, ctx.locale, ctx.settings.defaultLocale), external: false }
    }
    case 'product':
      return { href: localizedRoute(`/products/${link.productId}`, ctx.locale, ctx.settings.defaultLocale), external: false }
    case 'category':
      return { href: localizedRoute(`/categories/${link.categoryId}`, ctx.locale, ctx.settings.defaultLocale), external: false }
    case 'url':
      return { href: sanitizeHref(link.href), external: Boolean(link.newTab) }
    case 'inquiry':
      return { href: '#inquiry', external: false }
  }
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function resolvedImageAlt(input: unknown, asset: RenderAssetMeta | undefined): string {
  const alt = asString(input)
  return alt.trim() ? alt : (asset?.altText ?? '')
}

function renderResolvedImage(
  imageInput: unknown,
  ctx: CompileContext,
  opts: { isLcpCandidate?: boolean; isSecondaryHidden?: boolean; isLogo?: boolean; className?: string; requireAsset?: boolean },
): string {
  const imgObj = asRecord(imageInput)
  const assetId = asString(imgObj.assetId)
  if (!assetId) return ''
  const asset = ctx.assets.get(assetId)
  if (!asset && (opts.requireAsset || ctx.omitMissingImages)) return ''
  const src = asset ? asset.publicPath : `/media/${assetId}.webp`
  const width = asset ? Math.max(1, Math.trunc(asset.width)) : 800
  const height = asset ? Math.max(1, Math.trunc(asset.height)) : 600
  const alt = resolvedImageAlt(imgObj.alt, asset)
  const attrs: string[] = [`src="${escapeHtml(src)}"`, `alt="${escapeHtml(alt)}"`, `width="${width}"`, `height="${height}"`, 'decoding="async"']
  if (opts.className) {
    attrs.push(`class="${escapeHtml(opts.className)}"`)
  }
  if (opts.isLogo) {
    attrs.push('data-brand-logo="true"')
  } else if (opts.isLcpCandidate && !ctx.lcpAssigned) {
    ctx.lcpAssigned = true
    attrs.push('fetchpriority="high"')
  } else if (opts.isSecondaryHidden) {
    attrs.push('fetchpriority="low"', 'loading="lazy"')
  } else {
    attrs.push('loading="lazy"')
  }
  return `<img ${attrs.join(' ')}>`
}

function renderInlineNodes(nodes: readonly unknown[], ctx: CompileContext): string {
  return nodes
    .map((node) => {
      if (typeof node === 'string') return escapeHtml(node)
      const obj = asRecord(node)
      const text = asString(obj.text)
      if (!text) return ''
      let html = escapeHtml(text)
      if (obj.bold === true) html = `<strong>${html}</strong>`
      if (obj.italic === true) html = `<em>${html}</em>`
      if (obj.link && typeof obj.link === 'object') {
        const { href, external } = resolveLinkHref(obj.link as Link, ctx)
        const rel = external ? ' target="_blank" rel="noopener noreferrer"' : ''
        html = `<a href="${escapeHtml(href)}"${rel}>${html}</a>`
      }
      return html
    })
    .join('')
}

function renderRichText(docInput: unknown, ctx: CompileContext): string {
  const doc = asRecord(docInput)
  const blocks = asArray(doc.blocks)
  return blocks
    .map((rawBlock) => {
      const b = asRecord(rawBlock)
      switch (b.type) {
        case 'p':
          return `<p>${renderInlineNodes(asArray(b.children), ctx)}</p>`
        case 'h': {
          const level = b.level === 2 || b.level === 3 || b.level === 4 ? b.level : 2
          return `<h${level}>${renderInlineNodes(asArray(b.children), ctx)}</h${level}>`
        }
        case 'ul':
          return `<ul>${asArray(b.items)
            .map((item) => `<li>${renderInlineNodes(asArray(item), ctx)}</li>`)
            .join('')}</ul>`
        case 'ol':
          return `<ol>${asArray(b.items)
            .map((item) => `<li>${renderInlineNodes(asArray(item), ctx)}</li>`)
            .join('')}</ol>`
        case 'quote':
          return `<blockquote>${renderInlineNodes(asArray(b.children), ctx)}</blockquote>`
        default:
          return ''
      }
    })
    .join('')
}

function richTextToPlainResolved(docInput: unknown): string {
  const doc = asRecord(docInput)
  const blocks = asArray(doc.blocks)
  const line = (nodes: unknown[]): string =>
    nodes
      .map((n) => {
        if (typeof n === 'string') return n
        const obj = asRecord(n)
        return asString(obj.text)
      })
      .join('')
  return blocks
    .map((rawBlock) => {
      const b = asRecord(rawBlock)
      if (Array.isArray(b.items)) {
        return b.items.map((item) => line(asArray(item))).join(' ')
      }
      return line(asArray(b.children))
    })
    .join(' ')
}

function renderButton(btnInput: unknown, ctx: CompileContext, className = 'btn btn-primary'): string {
  const btn = asRecord(btnInput)
  const label = asString(btn.label)
  if (!label) return ''
  const { href, external } = resolveLinkHref(btn.link as Link | undefined, ctx)
  const rel = external ? ' target="_blank" rel="noopener noreferrer"' : ''
  return `<a class="${escapeHtml(className)}" href="${escapeHtml(href)}"${rel}>${escapeHtml(label)}</a>`
}

const VARIANTS_BY_TYPE: ReadonlyMap<string, readonly string[]> = new Map(ALL_BLOCKS.map((d) => [d.type, d.variants ?? []]))

/** 区块变体取值顺序：实例 _variant → 主题 blockVariants[type] → 定义里的第一个变体；定义没声明变体则为空串 */
function resolveVariant(type: string, props: Record<string, unknown>, ctx: CompileContext): string {
  const declared = VARIANTS_BY_TYPE.get(type) ?? []
  if (declared.length === 0) return ''
  return asString(props._variant) || ctx.theme.blockVariants[type] || (declared[0] as string)
}

const SOCIAL_NAMES: Record<string, string> = {
  linkedin: 'LinkedIn',
  facebook: 'Facebook',
  instagram: 'Instagram',
  x: 'X',
  youtube: 'YouTube',
  tiktok: 'TikTok',
  pinterest: 'Pinterest',
  whatsapp: 'WhatsApp',
  email: 'Email',
}

const SHARE_PREFIX: Record<string, string> = {
  linkedin: 'https://www.linkedin.com/sharing/share-offsite/?url=',
  facebook: 'https://www.facebook.com/sharer/sharer.php?u=',
  x: 'https://x.com/intent/post?url=',
  whatsapp: 'https://wa.me/?text=',
  email: 'mailto:?body=',
}

const EXTERNAL_ATTRS = ' target="_blank" rel="noopener noreferrer"'

function socialName(network: string): string {
  return SOCIAL_NAMES[network] ?? network
}

function renderPageHeader(props: Record<string, unknown>, idAttr: string, ctx: CompileContext): string {
  const variant = resolveVariant('PageHeader', props, ctx)
  const title = asString(props.title)
  const intro = asString(props.intro)
  const homeHref = localizedRoute('/', ctx.locale, ctx.settings.defaultLocale)
  const crumbs =
    props.showBreadcrumb === true
      ? `<nav aria-label="Breadcrumb" class="page-header-crumbs"><ol><li><a href="${escapeHtml(homeHref)}">${escapeHtml(siteChrome(ctx.locale).home)}</a></li><li><span aria-current="page">${escapeHtml(title)}</span></li></ol></nav>`
      : ''
  const img =
    variant === 'image' && props.image
      ? `<div class="page-header-media">${renderResolvedImage(props.image, ctx, { isLcpCandidate: true, className: 'page-header-img' })}</div>`
      : ''
  return `<header${idAttr} class="block-page-header page-header-${escapeHtml(variant)}"><div class="container page-header-inner"><div class="page-header-copy">${crumbs}<h1>${escapeHtml(title)}</h1>${intro ? `<p class="page-header-intro">${escapeHtml(intro)}</p>` : ''}</div>${img}</div></header>`
}

function renderPricing(props: Record<string, unknown>, idAttr: string, ctx: CompileContext): string {
  const variant = resolveVariant('Pricing', props, ctx)
  const title = asString(props.title)
  const note = asString(props.note)
  const plan = asRecord(props.plan)
  let body = ''
  if (plan.kind === 'ladder') {
    const rows = asArray(plan.rows)
      .map((raw) => {
        const row = asRecord(raw)
        return `<tr><th scope="row">${escapeHtml(asString(row.quantityLabel))}</th><td>${escapeHtml(asString(row.price))}</td></tr>`
      })
      .join('')
    body = `<table class="pricing-ladder"><thead><tr><th scope="col">Quantity</th><th scope="col">Price</th></tr></thead><tbody>${rows}</tbody></table>`
  } else if (plan.kind === 'tiers') {
    const tiers = asArray(plan.tiers)
      .map((raw) => {
        const tier = asRecord(raw)
        const features = asArray(tier.features)
        const price = asString(tier.price)
        return `<article class="pricing-tier card"><h3>${escapeHtml(asString(tier.name))}</h3>${price ? `<p class="pricing-price">${escapeHtml(price)}</p>` : ''}${features.length > 0 ? `<ul class="pricing-features">${features.map((f) => `<li>${escapeHtml(asString(f))}</li>`).join('')}</ul>` : ''}${tier.action ? renderButton(tier.action, ctx, 'btn btn-primary') : ''}</article>`
      })
      .join('')
    body = `<div class="pricing-tiers">${tiers}</div>`
  } else if (plan.kind === 'sample') {
    body = `<article class="pricing-sample card"><p class="pricing-description">${escapeHtml(asString(plan.description))}</p><p class="pricing-price">${escapeHtml(asString(plan.price))}</p>${renderButton(plan.action, ctx, 'btn btn-primary')}</article>`
  }
  return `<section${idAttr} class="block-pricing pricing-${escapeHtml(variant)}"><div class="container">${title ? `<h2>${escapeHtml(title)}</h2>` : ''}${body}${note ? `<p class="pricing-note">${escapeHtml(note)}</p>` : ''}</div></section>`
}

function renderCaseStudies(props: Record<string, unknown>, idAttr: string, ctx: CompileContext): string {
  const variant = resolveVariant('CaseStudies', props, ctx)
  const title = asString(props.title)
  const items = asArray(props.items)
    .map((raw) => {
      const item = asRecord(raw)
      const customer = asString(item.customer)
      const img = item.image ? renderResolvedImage(item.image, ctx, { className: 'case-img' }) : ''
      const results = asArray(item.results)
      const dl =
        results.length > 0
          ? `<dl class="case-results">${results
              .map((r) => {
                const res = asRecord(r)
                return `<div class="case-result"><dt>${escapeHtml(asString(res.label))}</dt><dd>${escapeHtml(asString(res.value))}</dd></div>`
              })
              .join('')}</dl>`
          : ''
      const link = item.link && typeof item.link === 'object' ? resolveLinkHref(item.link as Link, ctx) : null
      const linkHtml = link
        ? `<a class="case-link" href="${escapeHtml(link.href)}"${link.external ? EXTERNAL_ATTRS : ''}>${escapeHtml(ctx.locale === 'zh-CN' ? '查看详情' : siteChrome(ctx.locale).viewDetails)}</a>`
        : ''
      return `<article class="case-item card">${img}<div class="case-body"><h3>${escapeHtml(asString(item.title))}</h3>${customer ? `<p class="case-customer">${escapeHtml(customer)}</p>` : ''}<p>${escapeHtml(asString(item.summary))}</p>${dl}${linkHtml}</div></article>`
    })
    .join('')
  return `<section${idAttr} class="block-case-studies case-studies-${escapeHtml(variant)}"><div class="container">${title ? `<h2>${escapeHtml(title)}</h2>` : ''}<div class="case-list">${items}</div></div></section>`
}

// 商户区块 ID 与锚点均不允许冒号；用它分隔字段名，防止 label 指向其他区块。
function formControlId(blockId: string, field: 'email' | 'q'): string {
  return escapeHtml(`${blockId}:${field}`)
}

function renderSubscribe(props: Record<string, unknown>, idAttr: string, ctx: CompileContext): string {
  const variant = resolveVariant('Subscribe', props, ctx)
  const blockId = asString(props.id, 'subscribe')
  const intro = asString(props.intro)
  const emailId = formControlId(blockId, 'email')
  return `<section${idAttr} class="block-subscribe subscribe-${escapeHtml(variant)}"><div class="container"><h2>${escapeHtml(asString(props.title))}</h2>${intro ? `<p>${escapeHtml(intro)}</p>` : ''}<form method="post" action="/_api/subscribe" data-subscribe-form="true" data-success-message="${escapeHtml(asString(props.successMessage))}"><div class="form-field"><label for="${emailId}">${escapeHtml(siteChrome(ctx.locale).email)}</label><input id="${emailId}" name="email" type="email" required autocomplete="email"></div><div class="form-consent"><label><input type="checkbox" name="marketing_consent" required> <span>${escapeHtml(asString(props.consentText))}</span></label></div><button type="submit" class="btn btn-primary">${escapeHtml(asString(props.buttonLabel))}</button><p class="form-status" role="status" aria-live="polite"></p></form></div></section>`
}

function renderUtilityMessage(props: Record<string, unknown>, idAttr: string, ctx: CompileContext): string {
  const kind = asString(props.kind, 'not-found')
  const text = asString(props.text)
  const actions = asArray(props.actions)
    .map((a) => renderButton(a, ctx, 'btn btn-primary'))
    .join('')
  const qId = formControlId(asString(props.id, 'utility'), 'q')
  const indexPath = `/search-index.${ctx.locale}.json`
  const word = escapeHtml(searchWords(ctx.locale).search)
  const search =
    kind === 'search-results'
      ? `<form role="search" method="get" action="${escapeHtml(localizedRoute('/search', ctx.locale, ctx.settings.defaultLocale))}" class="utility-search" data-search-form="true" data-search-index="${escapeHtml(indexPath)}"><label for="${qId}">${word}</label><input id="${qId}" name="q" type="search" autocomplete="off"><button type="submit" class="btn btn-primary">${word}</button></form><p class="utility-search-status" role="status" aria-live="polite" data-search-status="true"></p><div class="utility-search-results" data-search-results="true"></div>`
      : ''
  return `<section${idAttr} class="block-utility utility-${escapeHtml(kind)}"><div class="container"><h1>${escapeHtml(asString(props.title))}</h1>${text ? `<p>${escapeHtml(text)}</p>` : ''}${search}${actions ? `<div class="utility-actions">${actions}</div>` : ''}</div></section>`
}

const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/
const VIMEO_VIDEO_ID_RE = /^\d{6,12}$/

function parseValidVideoEmbed(raw: unknown): { readonly provider: 'youtube' | 'vimeo'; readonly videoId: string } | null {
  if (!raw || typeof raw !== 'object') return null
  const rec = raw as Record<string, unknown>
  const provider = rec.provider
  const videoId = typeof rec.videoId === 'string' ? rec.videoId.trim() : ''
  if (provider === 'youtube' && YOUTUBE_VIDEO_ID_RE.test(videoId)) {
    return { provider: 'youtube', videoId }
  }
  if (provider === 'vimeo' && VIMEO_VIDEO_ID_RE.test(videoId)) {
    return { provider: 'vimeo', videoId }
  }
  return null
}

function renderVideoPlayControls(labelSubject: string): string {
  const trimmed = labelSubject.trim()
  const ariaLabel = trimmed ? `Play video: ${trimmed}` : 'Play video'
  return `<button type="button" class="btn btn-primary video-play-btn" data-video-trigger="true" aria-label="${escapeHtml(ariaLabel)}">Play video</button><p class="video-privacy-note">Video loads only after you press play.</p>`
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

function renderBlockList(blocks: readonly unknown[], ctx: CompileContext): string {
  return blocks
    .map((raw) => {
      const blk = raw as ComponentData
      const html = renderBlock(blk, ctx)
      if (!html) return ''
      const props = asRecord(blk.props)
      const preset = motionPresetForBlock(blk.type, resolveVariant(blk.type, props, ctx))
      return annotateBlockMotionHtml(html, preset)
    })
    .filter(Boolean)
    .join('\n')
}

function renderBlock(block: ComponentData, ctx: CompileContext): string {
  const props = asRecord(block.props)
  const rawId = asString(props.id)
  const idAttr = rawId && !(ctx.hasPageInquiryForm && rawId === 'inquiry') ? ` id="${escapeHtml(rawId)}"` : ''

  switch (block.type) {
    case 'Section': {
      const bg = asString(props.background, 'default')
      const width = asString(props.width, 'container')
      const padding = asString(props.padding, 'normal')
      const anchor = asString(props.anchor)
      const secId = anchor && !(ctx.hasPageInquiryForm && anchor === 'inquiry') ? ` id="${escapeHtml(anchor)}"` : idAttr
      return `<section${secId} class="block-section bg-${escapeHtml(bg)} width-${escapeHtml(width)} pad-${escapeHtml(padding)}"><div class="container">${renderBlockList(asArray(props.children), ctx)}</div></section>`
    }
    case 'Columns': {
      const ratio = asString(props.ratio, '1:1')
      const first = renderBlockList(asArray(props.first), ctx)
      const second = renderBlockList(asArray(props.second), ctx)
      const third = renderBlockList(asArray(props.third), ctx)
      return `<div${idAttr} class="block-columns" data-ratio="${escapeHtml(ratio)}"><div class="col">${first}</div><div class="col">${second}</div>${third ? `<div class="col">${third}</div>` : ''}</div>`
    }
    case 'Grid': {
      const title = asString(props.title)
      const cols = typeof props.columns === 'number' ? props.columns : 3
      return `<section${idAttr} class="block-grid cols-${cols}">${title ? `<h2>${escapeHtml(title)}</h2>` : ''}<div class="grid-items">${renderBlockList(asArray(props.items), ctx)}</div></section>`
    }
    case 'Spacer': {
      const size = asString(props.size, 'md')
      const hasDivider = props.divider === true
      return `<div${idAttr} class="block-spacer spacer-${escapeHtml(size)}"${hasDivider ? ' data-divider="true"' : ''}>${hasDivider ? '<hr>' : ''}</div>`
    }
    case 'Divider': {
      const label = asString(props.label)
      return `<div${idAttr} class="block-divider"><hr>${label ? `<span>${escapeHtml(label)}</span>` : ''}</div>`
    }
    case 'Hero': {
      const eyebrow = asString(props.eyebrow)
      const headline = asString(props.headline)
      const subheadline = asString(props.subheadline)
      const align = asString(props.align, 'start')
      const media = asRecord(props.media)
      const variant = asString(props._variant) || (ctx.theme.blockVariants.Hero ?? ctx.theme.layout.hero)
      let mediaHtml = ''
      if (media.kind === 'image') {
        const heroImg = renderResolvedImage(media.image, ctx, { isLcpCandidate: true, className: 'hero-img', requireAsset: true })
        mediaHtml = heroImg ? `<div class="hero-media">${heroImg}</div>` : ''
      } else if (media.kind === 'carousel') {
        const slides = asArray(media.images)
          .map((img, idx) => {
            const imgTag = renderResolvedImage(img, ctx, {
              isLcpCandidate: idx === 0,
              isSecondaryHidden: idx > 0,
              className: 'hero-carousel-img',
              requireAsset: true,
            })
            return imgTag ? `<div class="carousel-slide${idx === 0 ? ' is-active' : ''}" data-slide-index="${idx}">${imgTag}</div>` : ''
          })
          .filter(Boolean)
          .join('')
        mediaHtml = slides
          ? `<div class="hero-media hero-carousel" data-carousel="true"><div class="carousel-track">${slides}</div><div class="carousel-controls"><button type="button" class="carousel-prev" aria-label="Previous slide">&lsaquo;</button><button type="button" class="carousel-next" aria-label="Next slide">&rsaquo;</button></div></div>`
          : ''
      } else if (media.kind === 'video') {
        const validEmbed = parseValidVideoEmbed(media.video)
        const poster = renderResolvedImage(media.poster, ctx, { isLcpCandidate: true, className: 'hero-poster', requireAsset: true })
        mediaHtml = validEmbed
          ? `<div class="hero-media video-placeholder" data-provider="${escapeHtml(validEmbed.provider)}" data-video-id="${escapeHtml(validEmbed.videoId)}">${poster}${renderVideoPlayControls(headline)}</div>`
          : poster
            ? `<div class="hero-media">${poster}</div>`
            : ''
      }
      const actionsHtml =
        props.primaryAction || props.secondaryAction
          ? `<div class="hero-actions">${renderButton(props.primaryAction, ctx, 'btn btn-primary')}${renderButton(props.secondaryAction, ctx, 'btn btn-secondary')}</div>`
          : ''
      return `<section${idAttr} class="block-hero hero-${escapeHtml(variant)} align-${escapeHtml(align)}"><div class="container hero-inner"><div class="hero-copy">${eyebrow ? `<p class="eyebrow">${escapeHtml(eyebrow)}</p>` : ''}<h1>${escapeHtml(headline)}</h1>${subheadline ? `<p class="subheadline">${escapeHtml(subheadline)}</p>` : ''}${actionsHtml}</div>${mediaHtml}</div></section>`
    }
    case 'FeatureStrip': {
      const items = asArray(props.items)
        .map((raw) => {
          const item = asRecord(raw)
          const text = asString(item.text)
          return `<div class="feature-item" data-icon="${escapeHtml(asString(item.icon))}"><h3>${escapeHtml(asString(item.title))}</h3>${text ? `<p>${escapeHtml(text)}</p>` : ''}</div>`
        })
        .join('')
      return `<section${idAttr} class="block-feature-strip"><div class="container grid-strip">${items}</div></section>`
    }
    case 'FactoryStats': {
      const title = asString(props.title)
      const items = asArray(props.items)
        .map((raw) => {
          const item = asRecord(raw)
          return `<div class="stat-card"${certificateAttr(item.certMark)}><dt>${escapeHtml(asString(item.label))}</dt><dd>${escapeHtml(asString(item.value))}</dd></div>`
        })
        .join('')
      return `<section${idAttr} class="block-factory-stats"${certificateBlockAttr(asArray(props.items).map((i) => asRecord(i).certMark))}><div class="container">${title ? `<h2>${escapeHtml(title)}</h2>` : ''}<dl class="stats-grid">${items}</dl></div></section>`
    }
    case 'SpecTable': {
      const title = asString(props.title)
      const source = asRecord(props.source)
      const striped = props.striped === true ? ' is-striped' : ''
      if (source.kind === 'product') {
        const resolvedRows = resolveProductSpecRowsForLocale({
          productId: asString(source.productId),
          confirmedFacts: ctx.confirmedFacts,
          today: ctx.today,
          locale: ctx.locale,
          defaultLocale: ctx.settings.defaultLocale,
          publicSpecAttributes: ctx.publicSpecAttributes,
        })
        if (resolvedRows.length === 0) return ''
        const rowsHtml = resolvedRows
          .map((row) => `<tr><th scope="row">${escapeHtml(row.label)}</th><td>${isolatedValue(row.value, ctx.locale)}</td></tr>`)
          .join('')
        return `<section${idAttr} class="block-spec-table"><div class="container">${title ? `<h2>${escapeHtml(title)}</h2>` : ''}<table class="spec-table${striped}"><tbody>${rowsHtml}</tbody></table></div></section>`
      }
      const rows =
        source.kind === 'rows'
          ? asArray(source.rows)
              .map((raw) => {
                const row = asRecord(raw)
                return `<tr${certificateAttr(row.certMark)}><th scope="row">${escapeHtml(asString(row.label))}</th><td>${isolatedValue(asString(row.value), ctx.locale)}</td></tr>`
              })
              .join('')
          : ''
      return `<section${idAttr} class="block-spec-table"${certificateBlockAttr(asArray(source.rows).map((r) => asRecord(r).certMark))}><div class="container">${title ? `<h2>${escapeHtml(title)}</h2>` : ''}<table class="spec-table${striped}"><tbody>${rows}</tbody></table></div></section>`
    }
    case 'CertificateWall': {
      const title = asString(props.title)
      const source = asRecord(props.source)
      let certItems: string[] = []
      if (source.kind === 'selected') {
        const marks = asRecord(props.certMarks)
        certItems = asArray(source.certificates).map((val) => `<li${certificateAttr(marks[asString(val)])}>${escapeHtml(asString(val))}</li>`)
      } else {
        const validCerts = [...ctx.confirmedFacts.values()]
          .filter((f) => f.subjectType === 'CERTIFICATE' && isFactUsable({ status: f.status, valid_until: f.validUntil }, ctx.today))
          .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        certItems = validCerts.map((f) => `<li>${escapeHtml(formatFactValue(f.value, ctx.locale))}</li>`)
      }
      if (certItems.length === 0) return ''
      return `<section${idAttr} class="block-certificate-wall"${certificateBlockAttr(asArray(source.certificates).map((v) => asRecord(props.certMarks)[asString(v)]))}><div class="container">${title ? `<h2>${escapeHtml(title)}</h2>` : ''}<ul class="cert-list">${certItems.join('')}</ul></div></section>`
    }
    case 'RichText': {
      const width = asString(props.width, 'normal')
      return `<section${idAttr} class="block-richtext width-${escapeHtml(width)}"><div class="container prose">${renderRichText(props.content, ctx)}</div></section>`
    }
    case 'Image': {
      const imgHtml = renderResolvedImage(props.image, ctx, { className: 'content-img' })
      const caption = asString(props.caption)
      const wrapped =
        props.link && typeof props.link === 'object' ? `<a href="${escapeHtml(resolveLinkHref(props.link as Link, ctx).href)}">${imgHtml}</a>` : imgHtml
      return `<figure${idAttr} class="block-image container">${wrapped}${caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : ''}</figure>`
    }
    case 'Video': {
      const title = asString(props.title, 'Video')
      const validEmbed = parseValidVideoEmbed(props.video)
      const posterHtml = props.poster ? renderResolvedImage(props.poster, ctx, { className: 'video-poster' }) : ''
      const bodyHtml = validEmbed
        ? `<div class="video-placeholder" data-provider="${escapeHtml(validEmbed.provider)}" data-video-id="${escapeHtml(validEmbed.videoId)}">${posterHtml}${renderVideoPlayControls(title)}</div>`
        : posterHtml
          ? `<div class="video-poster-only">${posterHtml}</div>`
          : ''
      return `<section${idAttr} class="block-video container"><h2>${escapeHtml(title)}</h2>${bodyHtml}</section>`
    }
    case 'Faq': {
      const title = asString(props.title)
      const items = asArray(props.items)
        .map((raw) => {
          const item = asRecord(raw)
          const question = asString(item.question)
          const answer = renderRichText(item.answer, ctx)
          const seen = ctx.annotatedFaqQuestions
          const key = question.normalize('NFC').trim().replace(/\s+/gu, ' ')
          if (seen && key && !seen.has(key) && richTextToPlainResolved(item.answer).trim()) {
            seen.add(key)
            return `<details class="faq-item" itemprop="mainEntity" itemscope itemtype="https://schema.org/Question"><summary itemprop="name">${escapeHtml(question)}</summary><div class="faq-answer" itemprop="acceptedAnswer" itemscope itemtype="https://schema.org/Answer"><div itemprop="text">${answer}</div></div></details>`
          }
          return `<details class="faq-item"><summary>${escapeHtml(question)}</summary><div class="faq-answer">${answer}</div></details>`
        })
        .join('')
      return `<section${idAttr} class="block-faq"><div class="container">${title ? `<h2>${escapeHtml(title)}</h2>` : ''}${items}</div></section>`
    }
    case 'InquiryForm': {
      const chrome = siteChrome(ctx.locale)
      const blockId = asString(props.id, 'inquiry')
      const title = asString(props.title, 'Send us an inquiry')
      const intro = asString(props.intro)
      const extraFields = asArray(props.extraFields).map((f) => asString(f))
      const submitLabel = asString(props.submitLabel, 'Send Inquiry')
      const successMsg = asString(props.successMessage, 'Thank you.')
      const consentText = asString(props.consentText)
      const isPrimaryAnchor = !ctx.inquiryAnchorAssigned
      if (isPrimaryAnchor) {
        ctx.inquiryAnchorAssigned = true
      }
      const sectionIdAttr = isPrimaryAnchor ? ' id="inquiry"' : blockId && blockId !== 'inquiry' ? ` id="${escapeHtml(blockId)}"` : ''
      const turnstileHtml = ctx.turnstileSiteKey
        ? `<div class="cf-turnstile" data-sitekey="${escapeHtml(ctx.turnstileSiteKey)}" data-turnstile-container="true"></div>`
        : ''
      const inquiryCfg = ctx.inquiryForm
      if (!inquiryCfg) {
        const extraInputs = extraFields
          .filter((field) => field !== 'attachment')
          .map((field) => {
            const fieldId = `${blockId}-${field}`
            const labelText = (chrome as unknown as Record<string, string>)[field] ?? field.charAt(0).toUpperCase() + field.slice(1)
            const inputType = field === 'phone' ? 'tel' : 'text'
            return `<div class="form-field"><label for="${escapeHtml(fieldId)}">${escapeHtml(labelText)}</label><input id="${escapeHtml(fieldId)}" name="${escapeHtml(field)}" type="${inputType}"></div>`
          })
          .join('')
        return `<section${sectionIdAttr} class="block-inquiry-form" data-block-id="${escapeHtml(blockId)}"><div class="container"><h2>${escapeHtml(title)}</h2>${intro ? `<p>${escapeHtml(intro)}</p>` : ''}<form method="post" action="/_api/inquiry" data-inquiry-form="true" data-success-message="${escapeHtml(successMsg)}"><div class="form-field"><label for="${escapeHtml(blockId)}-name">${escapeHtml(chrome.name)}</label><input id="${escapeHtml(blockId)}-name" name="name" type="text" required autocomplete="name"></div><div class="form-field"><label for="${escapeHtml(blockId)}-email">${escapeHtml(chrome.email)}</label><input id="${escapeHtml(blockId)}-email" name="email" type="email" required autocomplete="email"></div>${extraInputs}<div class="form-field"><label for="${escapeHtml(blockId)}-message">${escapeHtml(chrome.message)}</label><textarea id="${escapeHtml(blockId)}-message" name="message" rows="4" required></textarea></div>${extraFields.includes('attachment') ? attachmentFieldHtml(ctx.locale, blockId) : ''}<div class="form-consent"><label><input type="checkbox" name="consent" required> <span>${escapeHtml(consentText)}</span></label></div>${turnstileHtml}<button type="submit" class="btn btn-primary">${escapeHtml(submitLabel)}</button><p class="form-status" role="status" aria-live="polite"></p></form></div></section>`
      }

      const isZh = ctx.locale === 'zh-CN' || ctx.locale === 'zh-TW'
      const fixedKeys = new Set(['name', 'email', 'message', 'consent'])
      const validKeyPattern = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/
      const configuredByKey = new Map<string, CompileInquiryFormFieldConfig>()
      for (const rawCfg of inquiryCfg.fields) {
        const key = rawCfg.key.trim()
        if (!validKeyPattern.test(key)) continue
        const prev = configuredByKey.get(key)
        configuredByKey.set(key, {
          key,
          labelZh: rawCfg.labelZh.trim() || prev?.labelZh || '',
          labelEn: rawCfg.labelEn.trim() || prev?.labelEn || '',
          labelZhTw: rawCfg.labelZhTw?.trim() || prev?.labelZhTw,
          labelAr: rawCfg.labelAr?.trim() || prev?.labelAr,
          required: Boolean(rawCfg.required) || Boolean(prev?.required),
        })
      }

      const resolveFieldLabel = (key: string, fallback: string): string => {
        const cfg = configuredByKey.get(key)
        if (!cfg) return fallback
        if (ctx.locale === 'zh-TW') return cfg.labelZhTw || fallback
        if (ctx.locale === 'ar') return cfg.labelAr || fallback
        const primary = (isZh ? cfg.labelZh : cfg.labelEn).trim()
        const secondary = (isZh ? cfg.labelEn : cfg.labelZh).trim()
        return primary || secondary || fallback
      }

      const mergedExtraFields: string[] = []
      const seenExtra = new Set<string>()
      for (const rawField of extraFields) {
        const key = rawField.trim()
        if (!validKeyPattern.test(key) || fixedKeys.has(key) || seenExtra.has(key)) continue
        seenExtra.add(key)
        mergedExtraFields.push(key)
      }
      for (const rawCfg of inquiryCfg.fields) {
        const key = rawCfg.key.trim()
        if (!validKeyPattern.test(key) || fixedKeys.has(key) || seenExtra.has(key)) continue
        seenExtra.add(key)
        mergedExtraFields.push(key)
      }

      const extraInputs = mergedExtraFields
        .filter((field) => field !== 'attachment')
        .map((field) => {
          const fieldId = `${blockId}-${field}`
          const defaultLabel = (chrome as unknown as Record<string, string>)[field] ?? field.charAt(0).toUpperCase() + field.slice(1)
          const labelText = resolveFieldLabel(field, defaultLabel)
          const inputType = field === 'phone' ? 'tel' : 'text'
          const requiredAttr = configuredByKey.get(field)?.required ? ' required' : ''
          return `<div class="form-field"><label for="${escapeHtml(fieldId)}">${escapeHtml(labelText)}</label><input id="${escapeHtml(fieldId)}" name="${escapeHtml(field)}" type="${inputType}"${requiredAttr}></div>`
        })
        .join('')
      // never required: a buyer without a drawing must still be able to ask
      const fileField = mergedExtraFields.includes('attachment')
        ? attachmentFieldHtml(ctx.locale, blockId, resolveFieldLabel('attachment', '') || undefined)
        : ''
      const nameLabel = resolveFieldLabel('name', chrome.name)
      const emailLabel = resolveFieldLabel('email', chrome.email)
      const messageLabel = resolveFieldLabel('message', chrome.message)
      const configuredSuccess = (isZh ? inquiryCfg.postSubmitMessageZh : inquiryCfg.postSubmitMessageEn).trim()
      // the saved message is Simplified; a zh-TW page has its own translated block text
      const translatedSuccess = ctx.locale === 'ar' ? inquiryCfg.postSubmitMessageAr : undefined
      const effectiveSuccessMsg = ctx.locale === 'zh-TW' || ctx.locale === 'ar' ? translatedSuccess || successMsg : configuredSuccess || successMsg

      return `<section${sectionIdAttr} class="block-inquiry-form" data-block-id="${escapeHtml(blockId)}"><div class="container"><h2>${escapeHtml(title)}</h2>${intro ? `<p>${escapeHtml(intro)}</p>` : ''}<form method="post" action="/_api/inquiry" data-inquiry-form="true" data-success-message="${escapeHtml(effectiveSuccessMsg)}"><div class="form-field"><label for="${escapeHtml(blockId)}-name">${escapeHtml(nameLabel)}</label><input id="${escapeHtml(blockId)}-name" name="name" type="text" required autocomplete="name"></div><div class="form-field"><label for="${escapeHtml(blockId)}-email">${escapeHtml(emailLabel)}</label><input id="${escapeHtml(blockId)}-email" name="email" type="email" required autocomplete="email"></div>${extraInputs}<div class="form-field"><label for="${escapeHtml(blockId)}-message">${escapeHtml(messageLabel)}</label><textarea id="${escapeHtml(blockId)}-message" name="message" rows="4" required></textarea></div>${fileField}<div class="form-consent"><label><input type="checkbox" name="consent" required> <span>${escapeHtml(consentText)}</span></label></div>${turnstileHtml}<button type="submit" class="btn btn-primary">${escapeHtml(submitLabel)}</button><p class="form-status" role="status" aria-live="polite"></p></form></div></section>`
    }
    case 'ContactForm': {
      const chrome = siteChrome(ctx.locale)
      const blockId = asString(props.id, 'contact-form')
      const title = asString(props.title, 'Contact Us')
      const intro = asString(props.intro)
      const submitLabel = asString(props.submitLabel, 'Send Message')
      const consentText = asString(props.consentText)
      const turnstileHtml = ctx.turnstileSiteKey
        ? `<div class="cf-turnstile" data-sitekey="${escapeHtml(ctx.turnstileSiteKey)}" data-turnstile-container="true"></div>`
        : ''
      return `<section${idAttr} class="block-contact-form"><div class="container"><h2>${escapeHtml(title)}</h2>${intro ? `<p>${escapeHtml(intro)}</p>` : ''}<form method="post" action="/_api/inquiry" data-inquiry-form="true"><div class="form-field"><label for="${escapeHtml(blockId)}-name">${escapeHtml(chrome.name)}</label><input id="${escapeHtml(blockId)}-name" name="name" type="text" required></div><div class="form-field"><label for="${escapeHtml(blockId)}-email">${escapeHtml(chrome.email)}</label><input id="${escapeHtml(blockId)}-email" name="email" type="email" required></div>${props.showPhone ? `<div class="form-field"><label for="${escapeHtml(blockId)}-phone">${escapeHtml(chrome.phone)}</label><input id="${escapeHtml(blockId)}-phone" name="phone" type="tel"></div>` : ''}${props.showSubject ? `<div class="form-field"><label for="${escapeHtml(blockId)}-subject">${escapeHtml(chrome.subject)}</label><input id="${escapeHtml(blockId)}-subject" name="subject" type="text"></div>` : ''}<div class="form-field"><label for="${escapeHtml(blockId)}-msg">${escapeHtml(chrome.message)}</label><textarea id="${escapeHtml(blockId)}-msg" name="message" rows="4" required></textarea></div>${props.showFiles ? attachmentFieldHtml(ctx.locale, blockId) : ''}<div class="form-consent"><label><input type="checkbox" name="consent" required> <span>${escapeHtml(consentText)}</span></label></div>${turnstileHtml}<button type="submit" class="btn btn-primary">${escapeHtml(submitLabel)}</button><p class="form-status" role="status" aria-live="polite"></p></form></div></section>`
    }
    case 'InquiryBar': {
      const text = asString(props.text)
      const btnLabel = asString(props.buttonLabel)
      return `<aside${idAttr} class="block-inquiry-bar"><div class="container bar-inner"><span>${escapeHtml(text)}</span><a href="#inquiry" class="btn btn-accent">${escapeHtml(btnLabel)}</a></div></aside>`
    }
    case 'CtaBanner': {
      const headline = asString(props.headline)
      const text = asString(props.text)
      return `<section${idAttr} class="block-cta-banner"><div class="container"><h2>${escapeHtml(headline)}</h2>${text ? `<p>${escapeHtml(text)}</p>` : ''}${renderButton(props.action, ctx, 'btn btn-accent')}</div></section>`
    }
    case 'InquiryCart': {
      const title = asString(props.title, 'Inquiry List')
      const emptyText = asString(props.emptyText)
      const submitLabel = asString(props.submitLabel, 'Request Quote')
      const consentText = asString(props.consentText)
      const turnstileHtml = ctx.turnstileSiteKey
        ? `<div class="cf-turnstile" data-sitekey="${escapeHtml(ctx.turnstileSiteKey)}" data-turnstile-container="true"></div>`
        : ''
      return `<section${idAttr} class="block-inquiry-cart" data-inquiry-cart="true"><div class="container"><h2>${escapeHtml(title)}</h2><p class="cart-empty">${escapeHtml(emptyText)}</p><form method="post" action="/_api/inquiry" data-inquiry-form="true"><label><input type="checkbox" name="consent" required> ${escapeHtml(consentText)}</label>${turnstileHtml}<button type="submit" class="btn btn-primary">${escapeHtml(submitLabel)}</button><p class="form-status" role="status" aria-live="polite"></p></form></div></section>`
    }
    case 'WhatsAppButton': {
      const label = asString(props.label, 'Chat on WhatsApp')
      const wa = asString(ctx.settings.contact.whatsapp)
      const message = asString(props.prefillMessage)
      const query = message ? `?${new URLSearchParams({ text: message })}` : ''
      const href = wa ? `https://wa.me/${wa.replace(/^\+/, '')}${query}` : '#inquiry'
      return `<div${idAttr} class="block-whatsapp pos-${escapeHtml(asString(props.position, 'inline'))}"><a class="btn btn-accent" href="${escapeHtml(href)}">${escapeHtml(label)}</a></div>`
    }
    case 'Breadcrumb': {
      const homeLabel = asString(props.homeLabel, 'Home')
      const items = asArray(props.items).map((raw) => {
        const item = asRecord(raw)
        return { label: asString(item.label), link: item.link && typeof item.link === 'object' ? (item.link as Link) : undefined }
      })
      const annotate = canAnnotateBreadcrumb(ctx.breadcrumbScope, items)
      const homeHref = localizedRoute('/', ctx.locale, ctx.settings.defaultLocale)
      const trail = [{ label: homeLabel, href: homeHref }, ...items.map(({ label, link }) => ({ label, href: link && resolveLinkHref(link, ctx).href }))]
      const steps = trail
        .map(({ label, href }, index) => {
          const name = annotate ? `<span itemprop="name">${escapeHtml(label)}</span>` : escapeHtml(label)
          const body = href ? `<a href="${escapeHtml(href)}"${annotate ? ' itemprop="item"' : ''}>${name}</a>` : annotate ? name : `<span>${name}</span>`
          if (!annotate) return `<li>${body}</li>`
          return `<li itemprop="itemListElement" itemscope itemtype="https://schema.org/ListItem">${body}<meta itemprop="position" content="${index + 1}"></li>`
        })
        .join('')
      return `<nav${idAttr} aria-label="Breadcrumb" class="block-breadcrumb container"><ol${annotate ? ' itemscope itemtype="https://schema.org/BreadcrumbList"' : ''}>${steps}</ol></nav>`
    }
    case 'Announcement': {
      const variant = resolveVariant('Announcement', props, ctx)
      const link = props.link && typeof props.link === 'object' ? resolveLinkHref(props.link as Link, ctx) : null
      const label = asString(props.linkLabel) || 'Learn more'
      const linkHtml = link ? `<a class="announcement-link" href="${escapeHtml(link.href)}"${link.external ? EXTERNAL_ATTRS : ''}>${escapeHtml(label)}</a>` : ''
      return `<aside${idAttr} class="block-announcement announcement-${escapeHtml(variant)} tone-${escapeHtml(asString(props.tone, 'info'))}" aria-label="Announcement"><div class="container announcement-inner"><p>${escapeHtml(asString(props.text))}</p>${linkHtml}</div></aside>`
    }
    case 'PageHeader':
      return renderPageHeader(props, idAttr, ctx)
    case 'SocialFollow': {
      const variant = resolveVariant('SocialFollow', props, ctx)
      const title = asString(props.title)
      const links = asArray(props.profiles)
        .map((raw) => {
          const p = asRecord(raw)
          const net = asString(p.network)
          return `<li><a class="social-link social-${escapeHtml(net)}" href="${escapeHtml(asString(p.url))}"${EXTERNAL_ATTRS} aria-label="Follow us on ${escapeHtml(socialName(net))}"><span class="social-name">${escapeHtml(socialName(net))}</span></a></li>`
        })
        .join('')
      return `<section${idAttr} class="block-social-follow social-follow-${escapeHtml(variant)}"><div class="container">${title ? `<h2>${escapeHtml(title)}</h2>` : ''}<ul class="social-list">${links}</ul></div></section>`
    }
    case 'SocialFeed': {
      const variant = resolveVariant('SocialFeed', props, ctx)
      const title = asString(props.title)
      const posts = asArray(props.posts)
        .map((raw) => {
          const p = asRecord(raw)
          const net = asString(p.network)
          const cover = p.cover ? renderResolvedImage(p.cover, ctx, { className: 'social-cover' }) : ''
          return `<article class="social-post card"><a href="${escapeHtml(asString(p.url))}"${EXTERNAL_ATTRS}>${cover}<span class="social-network">${escapeHtml(socialName(net))}</span><span class="social-caption">${escapeHtml(asString(p.caption))}</span></a></article>`
        })
        .join('')
      return `<section${idAttr} class="block-social-feed social-feed-${escapeHtml(variant)}"><div class="container">${title ? `<h2>${escapeHtml(title)}</h2>` : ''}<div class="social-posts">${posts}</div></div></section>`
    }
    case 'ShareBar': {
      const label = asString(props.label)
      const enc = encodeURIComponent(ctx.canonicalUrl)
      const links = asArray(props.networks)
        .map((n) => asString(n))
        .filter((n) => SHARE_PREFIX[n] !== undefined)
        .map((n) => {
          const external = n === 'email' ? '' : EXTERNAL_ATTRS
          return `<li><a class="share-link share-${escapeHtml(n)}" href="${escapeHtml(`${SHARE_PREFIX[n]}${enc}`)}"${external} aria-label="Share on ${escapeHtml(socialName(n))}">${escapeHtml(socialName(n))}</a></li>`
        })
        .join('')
      return `<aside${idAttr} class="block-share-bar" aria-label="Share"><div class="container share-inner">${label ? `<span class="share-label">${escapeHtml(label)}</span>` : ''}<ul class="share-list">${links}</ul></div></aside>`
    }
    case 'Subscribe':
      return renderSubscribe(props, idAttr, ctx)
    case 'Pricing':
      return renderPricing(props, idAttr, ctx)
    case 'CaseStudies':
      return renderCaseStudies(props, idAttr, ctx)
    case 'UtilityMessage':
      return renderUtilityMessage(props, idAttr, ctx)
    case 'ProductGrid':
      return renderProductGrid(props, idAttr, ctx)
    case 'CategoryGrid':
    case 'RelatedProducts': {
      const title = asString(props.title)
      const chosen = resolveProductGridItems(relatedProductsGrid(block.type, props), ctx)
      const cols = block.type === 'CategoryGrid' && [2, 3, 4].includes(props.columns as number) ? ` cols-${props.columns}` : ''
      const items = asArray(props.items)
        .map((raw) => {
          const item = asRecord(raw)
          const img = item.image ? renderResolvedImage(item.image, ctx, { className: 'card-img' }) : ''
          return `<article class="card">${img}<h3>${escapeHtml(asString(item.name))}</h3>${item.summary ? `<p>${escapeHtml(asString(item.summary))}</p>` : ''}</article>`
        })
        .join('')
      const gridVariant = resolveVariant(block.type, props, ctx)
      const variantClass = gridVariant ? ` product-grid-${escapeHtml(gridVariant)}` : ''
      return `<section${idAttr} class="block-${escapeHtml(block.type.toLowerCase())} container${variantClass}">${title ? `<h2>${escapeHtml(title)}</h2>` : ''}<div class="card-grid${cols}">${items}${productCards(chosen, false, ctx)}</div></section>`
    }
    case 'ProductGallery':
    case 'FactoryGallery': {
      const title = asString(props.title)
      const list = block.type === 'ProductGallery' ? asArray(props.images) : asArray(props.items)
      const imgs = list
        .map((raw) => {
          if (block.type === 'ProductGallery') {
            return `<figure>${renderResolvedImage(raw, ctx, { className: 'gallery-img' })}</figure>`
          }
          const item = asRecord(raw)
          const cap = asString(item.caption)
          return `<figure>${renderResolvedImage(item.image, ctx, { className: 'gallery-img' })}${cap ? `<figcaption>${escapeHtml(cap)}</figcaption>` : ''}</figure>`
        })
        .join('')
      // C2-06: nothing to show, so no section (a heading over an empty grid reads as a promise)
      if (!imgs.replace(/<figure><\/figure>/g, '')) return ''
      return `<section${idAttr} class="block-gallery container">${title ? `<h2>${escapeHtml(title)}</h2>` : ''}<div class="gallery-grid">${imgs}</div></section>`
    }
    case 'ComparisonTable':
    case 'DataTable': {
      const title = asString(props.title)
      const headers =
        block.type === 'ComparisonTable' ? ['Feature', ...asArray(props.columns).map((c) => asString(c))] : asArray(props.headers).map((c) => asString(c))
      const thead = `<thead><tr>${headers.map((h) => `<th scope="col">${escapeHtml(h)}</th>`).join('')}</tr></thead>`
      const tbody = asArray(props.rows)
        .map((raw) => {
          if (block.type === 'ComparisonTable') {
            const row = asRecord(raw)
            const vals = asArray(row.values)
              .map((v) => `<td>${escapeHtml(asString(v))}</td>`)
              .join('')
            return `<tr><th scope="row">${escapeHtml(asString(row.feature))}</th>${vals}</tr>`
          }
          return `<tr>${asArray(raw)
            .map((cell) => `<td>${escapeHtml(asString(cell))}</td>`)
            .join('')}</tr>`
        })
        .join('')
      return `<section${idAttr} class="block-table container">${title ? `<h2>${escapeHtml(title)}</h2>` : ''}<table>${thead}<tbody>${tbody}</tbody></table></section>`
    }
    case 'DownloadList': {
      const title = asString(props.title)
      const items = asArray(props.items)
        .map((raw) => {
          const item = asRecord(raw)
          const { href } = resolveLinkHref(item.link as Link | undefined, ctx)
          return `<li><a href="${escapeHtml(href)}">${escapeHtml(asString(item.title))} (${escapeHtml(asString(item.fileType))})</a></li>`
        })
        .join('')
      return `<section${idAttr} class="block-downloads container">${title ? `<h2>${escapeHtml(title)}</h2>` : ''}<ul>${items}</ul></section>`
    }
    case 'AboutStory': {
      const title = asString(props.title)
      const summary = asString(props.summary)
      const img = props.image ? renderResolvedImage(props.image, ctx, { className: 'about-img' }) : ''
      return `<section${idAttr} class="block-about container"><h2>${escapeHtml(title)}</h2><p class="lead">${escapeHtml(summary)}</p>${img}<div class="prose">${renderRichText(props.story, ctx)}</div></section>`
    }
    case 'OemProcess': {
      const title = asString(props.title)
      const steps = asArray(props.steps)
        .map((raw) => {
          const s = asRecord(raw)
          return `<li><strong>${escapeHtml(String(s.stepNumber ?? ''))}. ${escapeHtml(asString(s.title))}</strong><p>${escapeHtml(asString(s.description))}</p></li>`
        })
        .join('')
      return `<section${idAttr} class="block-oem container"><h2>${escapeHtml(title)}</h2><ol>${steps}</ol></section>`
    }
    case 'StaticMap': {
      const title = asString(props.title)
      const address = asString(props.address)
      const img = props.mapImage ? renderResolvedImage(props.mapImage, ctx, { className: 'map-img' }) : ''
      return `<section${idAttr} class="block-map container"><h2>${escapeHtml(title)}</h2><p>${escapeHtml(address)}</p>${img}</section>`
    }
    case 'LegalDocument': {
      const title = asString(props.title)
      const disclaimer = asString(props.templateDisclaimer)
      return `<article${idAttr} class="block-legal container"><h1>${escapeHtml(title)}</h1><p class="disclaimer">${escapeHtml(disclaimer)}</p><div class="prose">${renderRichText(props.body, ctx)}</div></article>`
    }
    case 'ArticleBody': {
      const author = asString(props.author)
      const date = asString(props.publishedDate)
      const byline = [author, date]
        .filter((value) => value.trim())
        .map(escapeHtml)
        .join(' · ')
      const cover = props.coverImage ? renderResolvedImage(props.coverImage, ctx, { className: 'article-cover' }) : ''
      return `<article${idAttr} class="block-articlebody container"><header><h2>${escapeHtml(asString(props.headline))}</h2>${byline ? `<p class="article-byline">${byline}</p>` : ''}</header>${cover}<div class="prose">${renderRichText(props.content, ctx)}</div></article>`
    }
    case 'CookieNotice': {
      const msg = asString(props.message)
      return `<aside${idAttr} class="block-cookie-notice container"><p>${escapeHtml(msg)}</p></aside>`
    }
    case 'AiDisclosureBadge': {
      return `<p${idAttr} class="block-ai-badge container"><span>${escapeHtml(asString(props.label))}</span></p>`
    }
    case 'ChatLauncher': {
      const copy = getBuyerChatWidgetCopy(ctx.locale)
      const title = asString(props.title) || copy.dialogTitle
      const intro = asString(props.intro) || copy.welcomeMessage
      const buttonLabel = asString(props.buttonLabel) || copy.launcherLabel
      const variant = resolveVariant(block.type, props, ctx)
      return `<section${idAttr} class="block-chat-launcher chat-launcher-${escapeHtml(variant)} container"><div class="chat-launcher-card"><div class="chat-launcher-copy"><h2>${escapeHtml(title)}</h2><p>${escapeHtml(intro)}</p></div><button type="button" class="btn btn-primary" data-chat-open="true" command="show-modal" commandfor="buyer-chat-dialog">${escapeHtml(buttonLabel)}</button></div></section>`
    }
    default: {
      const rendered = renderRound2OrExtendedBlock(block, idAttr, {
        viewDetailsLabel: siteChrome(ctx.locale).viewDetails,
        ...([...ctx.pagesById.values()].some((p) => p.route === '/search' && p.id !== SEARCH_PAGE_ID)
          ? { directoryHref: localizedRoute('/search', ctx.locale, ctx.settings.defaultLocale) }
          : {}),
        ...(ctx.locale.startsWith('zh') ? { catalogLabels: catalogWords(ctx.locale) } : {}),
        searchLabel: searchWords(ctx.locale).search,
        // English pages keep the form's own wording
        ...(ctx.locale === 'en' ? {} : { formLabels: { ...siteChrome(ctx.locale), close: ctx.locale.startsWith('zh') ? '关闭' : 'Close' } }),
        basketLink: (itemId) => basketLink(itemId, ctx),
        escapeHtml,
        value: (text) => isolatedValue(text, ctx.locale),
        sanitizeHref,
        resolveVariant: (type, p) => resolveVariant(type, p, ctx),
        resolveLinkHref: (link) => resolveLinkHref(link, ctx),
        renderResolvedImage: (img, opts) => renderResolvedImage(img, ctx, opts),
        renderButton: (btn, cls) => renderButton(btn, ctx, cls),
        renderRichText: (doc) => renderRichText(doc, ctx),
        localizedRoute: (route) => localizedRoute(route, ctx.locale, ctx.settings.defaultLocale),
        whatsapp: asString(ctx.settings.contact.whatsapp),
      })
      if (rendered !== null) return rendered
      const title = asString(props.title) || asString(props.headline)
      return `<section${idAttr} class="block-${escapeHtml(block.type.toLowerCase())} container">${title ? `<h2>${escapeHtml(title)}</h2>` : ''}</section>`
    }
  }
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
        const resolvedRows = resolveProductSpecRowsForLocale({
          productId: asString(source.productId),
          confirmedFacts: ctx.confirmedFacts,
          today: ctx.today,
          locale: ctx.locale,
          defaultLocale: ctx.settings.defaultLocale,
          publicSpecAttributes: ctx.publicSpecAttributes,
        })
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
        for (const item of resolveProductGridItems(relatedProductsGrid(block.type, props), ctx)) {
          parts.push(item.name)
          if (item.summary) parts.push(item.summary)
        }
      }
      if (block.type === 'CertificateWall') {
        // Match the rendered list: selected values are already localized; all-mode ignores map insertion order.
        if (source.kind === 'selected') {
          for (const value of asArray(source.certificates)) parts.push(asString(value))
        } else if (source.kind === 'all') {
          const validCerts = [...ctx.confirmedFacts.values()]
            .filter((f) => f.subjectType === 'CERTIFICATE' && isFactUsable({ status: f.status, valid_until: f.validUntil }, ctx.today))
            .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
          for (const f of validCerts) parts.push(formatFactValue(f.value, ctx.locale))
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

function buildThemeCss(theme: Theme, settings: SiteSettings): string {
  const t = applyOverrides(theme.tokens, settings.theme.overrides)
  const c = t.color
  const headingFont = FONT_STACK[t.font.heading] ?? FONT_STACK.system
  const bodyFont = FONT_STACK[t.font.body] ?? FONT_STACK.system
  const pad = SECTION_PADDING[t.spacing.section]
  const shadow = SHADOW_VALUE[t.shadow]

  return [
    `:root {`,
    `  --color-primary: ${c.primary};`,
    `  --color-on-primary: ${c.onPrimary};`,
    `  --color-accent: ${c.accent};`,
    `  --color-on-accent: ${c.onAccent};`,
    `  --color-bg: ${c.background};`,
    `  --color-surface: ${c.surface};`,
    `  --color-text: ${c.text};`,
    `  --color-text-muted: ${c.textMuted};`,
    `  --color-border: ${c.border};`,
    `  --color-inverse-bg: ${c.text};`,
    `  --color-inverse-text: ${c.background};`,
    `  --color-danger: #dc2626;`,
    `  --font-heading: ${headingFont};`,
    `  --font-body: ${bodyFont};`,
    `  --font-size-base: ${t.font.baseSize}px;`,
    `  --font-scale: ${t.font.scale};`,
    `  --heading-weight: ${t.font.headingWeight};`,
    `  --radius-sm: ${t.radius.sm}px;`,
    `  --radius-md: ${t.radius.md}px;`,
    `  --radius-lg: ${t.radius.lg}px;`,
    `  --space-unit: ${t.spacing.unit}px;`,
    `  --section-pad: ${pad};`,
    `  --container-max: ${t.spacing.container}px;`,
    `  --shadow-card: ${shadow};`,
    `  --motion-press: 80ms;`,
    `  --motion-hover: 120ms;`,
    `  --motion-state: 200ms;`,
    `  --motion-overlay: 320ms;`,
    `  --motion-slide: 480ms;`,
    `  --motion-reveal-distance: 16px;`,
    `  --motion-ease: cubic-bezier(0.2, 0, 0, 1);`,
    ...MOTION_ROOT_TOKENS,
    `}`,
    `*, *::before, *::after { box-sizing: border-box; }`,
    `body { margin: 0; font-family: var(--font-body); font-size: var(--font-size-base); line-height: 1.6; color: var(--color-text); background: var(--color-bg); }`,
    `h1, h2, h3, h4 { font-family: var(--font-heading); font-weight: var(--heading-weight); line-height: 1.25; margin: 0 0 0.75rem; }`,
    `img { max-width: 100%; height: auto; display: block; }`,
    `.container { width: 100%; max-width: var(--container-max); margin: 0 auto; padding-inline: 1rem; }`,
    `.site-header { background: var(--color-surface); border-bottom: 1px solid var(--color-border); padding-block: 1rem; }`,
    `.header-inner { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 1rem; }`,
    `.nav-list { list-style: none; display: flex; flex-wrap: wrap; gap: 1.25rem; margin: 0; padding: 0; }`,
    `.nav-list a { color: var(--color-text); text-decoration: none; font-weight: 500; }`,
    // Company name and language links sit on the header surface: theme text colour, never the browser's link blue
    `.brand-link, .lang-switcher a { color: var(--color-text); text-decoration: none; text-underline-offset: 0.2em; }`,
    `.brand-link { font-weight: 700; }`,
    // without a limit the logo shows at the size of the uploaded file and pushes the menu off the header
    `.brand-logo { inline-size: auto; block-size: auto; max-block-size: 3rem; max-inline-size: min(14rem, 100%); }`,
    `.lang-switcher a[aria-current="page"] { font-weight: 700; }`,
    `.brand-link:hover, .lang-switcher a:hover { text-decoration: underline; }`,
    `.brand-link:focus-visible, .lang-switcher a:focus-visible { outline-color: var(--color-text); }`,
    `.site-main > section, .site-main > figure, .site-main > article { padding-block: var(--section-pad); }`,
    `.btn { display: inline-flex; align-items: center; justify-content: center; min-block-size: 44px; padding: 0.65rem 1.25rem; border-radius: var(--radius-md); text-decoration: none; font-weight: 600; cursor: pointer; border: 1px solid transparent; }`,
    `.btn-primary { background: var(--color-primary); color: var(--color-on-primary); }`,
    `.btn-accent { background: var(--color-accent); color: var(--color-on-accent); }`,
    `.btn-secondary { background: var(--color-surface); color: var(--color-text); border-color: var(--color-border); }`,
    `.hero-carousel .carousel-slide { display: none; }`,
    `.hero-carousel .carousel-slide.is-active { display: block; }`,
    `.stats-grid, .grid-strip, .card-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 1rem; }`,
    `.stat-card, .card { background: var(--color-surface); border: 1px solid var(--color-border); border-radius: var(--radius-md); padding: 1rem; box-shadow: var(--shadow-card); }`,
    `table { width: 100%; border-collapse: collapse; margin-top: 1rem; }`,
    `th, td { border: 1px solid var(--color-border); padding: 0.65rem 0.85rem; text-align: start; }`,
    `.is-striped tbody tr:nth-child(even) { background: var(--color-surface); }`,
    `.form-field { display: flex; flex-direction: column; gap: 0.35rem; margin-bottom: 0.85rem; }`,
    `.form-field input, .form-field textarea { min-block-size: 44px; padding: 0.6rem 0.75rem; border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-bg); color: var(--color-text); }`,
    `.site-footer { background: var(--color-surface); border-top: 1px solid var(--color-border); padding-block: 2.5rem; margin-top: 2rem; color: var(--color-text-muted); }`,
    `.footer-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 1.5rem; }`,
    `.site-footer a { color: var(--color-text); }`,
    // A link in running text takes that text's colour (readable on every theme), never the browser's link blue
    `.site-main :is(p, li, h1, h2, h3, h4, td, blockquote) a:not([class]) { color: inherit; text-decoration: underline; text-underline-offset: 0.2em; }`,
    // Right-to-left pages: Latin names and typed text keep their own direction; addresses and numbers stay left to right
    `[dir="rtl"] :is(.brand-link span, input, textarea) { unicode-bidi: plaintext; }`,
    `[dir="rtl"] :is(input[type="email"], input[type="tel"]) { direction: ltr; text-align: end; }`,
    `.cookie-consent-bar { position: fixed; inset-inline: 0; bottom: 0; z-index: 20; background: var(--color-surface); border-top: 1px solid var(--color-border); padding-block: 0.65rem; box-shadow: var(--shadow-card); }`,
    `.cookie-consent-bar[hidden] { display: none; }`,
    `.consent-inner { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.75rem; }`,
    `.consent-text { margin: 0; font-size: 0.9rem; color: var(--color-text); }`,
    `.consent-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; }`,
    ...BLOCK_CSS,
  ].join('\n')
}

const BLOCK_CSS: readonly string[] = [
  // 颜色类过渡可常开；位移、缩放类只在 no-preference 里
  `.btn, .card, .share-link, .social-link, .announcement-link { transition: background-color var(--motion-hover) var(--motion-ease), border-color var(--motion-hover) var(--motion-ease), color var(--motion-hover) var(--motion-ease), box-shadow var(--motion-hover) var(--motion-ease); }`,
  // Hero 三个变体
  `.hero-inner { display: grid; gap: 2rem; align-items: center; }`,
  `.hero-split .hero-inner { grid-template-columns: 1fr; }`,
  `.hero-split .hero-media img { border-radius: var(--radius-lg); width: 100%; object-fit: cover; }`,
  `.hero-full-bleed { position: relative; isolation: isolate; color: var(--color-on-primary); background: var(--color-primary); overflow: hidden; }`,
  `.hero-full-bleed .hero-inner { position: static; min-height: 28rem; align-content: center; }`,
  `.hero-full-bleed .hero-media:not(.video-placeholder) { position: absolute; inset: 0; z-index: -1; }`,
  `.hero-full-bleed .hero-media.video-placeholder { position: relative; z-index: 1; color: var(--color-text); }`,
  `.hero-full-bleed .hero-media img { width: 100%; height: 100%; object-fit: cover; }`,
  `.hero-full-bleed .hero-copy { position: relative; max-width: 40rem; padding-block: 3rem; text-shadow: 0 1px 8px rgba(0, 0, 0, 0.45); }`,
  `.hero-boxed .hero-inner { background: var(--color-surface); border: 1px solid var(--color-border); border-radius: var(--radius-lg); box-shadow: var(--shadow-card); padding: 2rem; }`,
  `.hero-boxed .hero-media img { border-radius: var(--radius-md); width: 100%; }`,
  `.block-video .video-placeholder, .hero-media.video-placeholder { position: relative; border-radius: var(--radius-lg); overflow: hidden; border: 1px solid var(--color-border); background: var(--color-surface); }`,
  `.video-placeholder iframe { width: 100%; aspect-ratio: 16 / 9; border: 0; display: block; }`,
  `@media (min-width: 48rem) { .hero-split .hero-inner { grid-template-columns: 1fr 1fr; } .hero-split.align-end .hero-copy { order: 2; } }`,
  // ProductGrid 变体
  `.product-grid-image-top .card { display: flex; flex-direction: column; gap: 0.5rem; }`,
  `.product-grid-side-by-side .card-grid { grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); }`,
  `.product-grid-side-by-side .card { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 3fr); gap: 1rem; align-items: start; }`,
  `.product-grid-side-by-side .card-body:only-child { grid-column: 1 / -1; }`,
  `.product-grid-overlay .card { position: relative; padding: 0; overflow: hidden; color: #fff; }`,
  `.product-grid-overlay .card h3 { position: absolute; inset-inline: 0; bottom: 0; margin: 0; padding: 1.5rem 1rem 0.75rem; background: linear-gradient(transparent, rgba(0, 0, 0, 0.7)); }`,
  `.product-grid-overlay .card .card-body { position: relative; padding: 1rem; color: var(--color-text); }`,
  `.product-grid-overlay .card .card-body h3 { position: static; padding: 0; background: none; }`,
  `.card-body { display: flex; flex-direction: column; gap: 0.5rem; flex: 1; }`,
  `.card-summary { margin: 0; color: var(--color-text-muted); font-size: 0.92rem; }`,
  `.card-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-top: auto; padding-top: 0.35rem; }`,
  `@media (min-width: 56rem) { .block-productgrid:not(.product-grid-side-by-side) .card-grid.cols-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); } .block-productgrid:not(.product-grid-side-by-side) .card-grid.cols-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); } .block-productgrid:not(.product-grid-side-by-side) .card-grid.cols-4 { grid-template-columns: repeat(4, minmax(0, 1fr)); } }`,
  // the columns a category grid or a grid container was given
  `.block-grid .grid-items { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); gap: 1rem; }`,
  `@media (min-width: 56rem) { .block-categorygrid .card-grid.cols-2, .block-grid.cols-2 > .grid-items { grid-template-columns: repeat(2, minmax(0, 1fr)); } .block-categorygrid .card-grid.cols-3, .block-grid.cols-3 > .grid-items { grid-template-columns: repeat(3, minmax(0, 1fr)); } .block-categorygrid .card-grid.cols-4, .block-grid.cols-4 > .grid-items { grid-template-columns: repeat(4, minmax(0, 1fr)); } }`,
  // 公告条
  `.block-announcement { padding-block: 0.5rem; font-size: 0.9rem; background: var(--color-primary); color: var(--color-on-primary); }`,
  `.block-announcement p { margin: 0; }`,
  `.block-announcement a { color: inherit; font-weight: 600; text-decoration: underline; text-underline-offset: 0.2em; }`,
  `.tone-promo { background: var(--color-accent); color: var(--color-on-accent); }`,
  `.tone-notice { background: var(--color-surface); color: var(--color-text); border-block: 1px solid var(--color-border); }`,
  `.announcement-inner { display: flex; flex-wrap: wrap; gap: 0.25rem 1rem; align-items: center; }`,
  `.announcement-bar .announcement-inner { justify-content: flex-start; }`,
  `.announcement-centered .announcement-inner { justify-content: center; text-align: center; }`,
  `.announcement-split .announcement-inner { justify-content: space-between; }`,
  // 页面标题区
  `.block-page-header { padding-block: var(--section-pad); }`,
  `.page-header-crumbs ol { display: flex; flex-wrap: wrap; gap: 0.5rem; list-style: none; margin: 0 0 0.75rem; padding: 0; font-size: 0.9rem; color: var(--color-text-muted); }`,
  `.page-header-crumbs li + li::before { content: "/"; margin-inline-end: 0.5rem; }`,
  `.page-header-crumbs a { color: inherit; }`,
  `.page-header-intro { max-width: 46rem; color: var(--color-text-muted); }`,
  `.page-header-simple { border-bottom: 1px solid var(--color-border); }`,
  `.page-header-banded { background: var(--color-surface); border-block: 1px solid var(--color-border); }`,
  `.page-header-image .page-header-inner { display: grid; gap: 1.5rem; align-items: center; }`,
  `.page-header-image .page-header-img { width: 100%; border-radius: var(--radius-lg); object-fit: cover; }`,
  `@media (min-width: 48rem) { .page-header-image .page-header-inner { grid-template-columns: 3fr 2fr; } }`,
  // 社媒关注与内容
  `.block-social-follow, .block-social-feed, .block-share-bar, .site-main > section.block-social-follow, .site-main > section.block-social-feed, .site-main > section.block-share-bar { padding-block: 1.5rem; }`,
  `.social-list, .share-list { list-style: none; display: flex; flex-wrap: wrap; gap: 0.75rem; margin: 0; padding: 0; }`,
  `.social-link, .share-link { display: inline-block; padding: 0.4rem 0.9rem; border: 1px solid var(--color-border); border-radius: 999px; color: var(--color-text); text-decoration: none; background: var(--color-surface); }`,
  `.social-link:hover, .share-link:hover { border-color: var(--color-primary); color: var(--color-primary); }`,
  `.social-follow-bar .social-list { justify-content: flex-start; }`,
  `.social-follow-icons .social-list { justify-content: center; }`,
  `.social-follow-icons .social-link { min-width: 2.75rem; min-height: 2.75rem; padding: 0 0.75rem; display: inline-grid; place-items: center; border-radius: 999px; font-size: 0.8rem; white-space: nowrap; }`,
  `.social-follow-cards .social-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); }`,
  `.social-follow-cards .social-link { display: block; padding: 1rem; border-radius: var(--radius-md); box-shadow: var(--shadow-card); }`,
  `.social-posts { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 1rem; }`,
  `.social-feed-grid .social-posts { grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); }`,
  `.social-feed-carousel .social-posts { display: flex; gap: 1rem; overflow-x: auto; scroll-snap-type: x mandatory; padding-bottom: 0.5rem; }`,
  `.social-feed-carousel .social-post { flex: 0 0 min(80%, 260px); scroll-snap-align: start; }`,
  `.social-post { padding: 0; overflow: hidden; }`,
  `.social-post a { display: flex; flex-direction: column; gap: 0.5rem; color: var(--color-text); text-decoration: none; padding-bottom: 1rem; }`,
  `.social-cover { width: 100%; aspect-ratio: 1; object-fit: cover; }`,
  `.social-network { padding-inline: 1rem; font-size: 0.8rem; font-weight: 600; color: var(--color-text-muted); }`,
  `.social-caption { padding-inline: 1rem; }`,
  `.share-inner { display: flex; flex-wrap: wrap; align-items: center; gap: 0.75rem; }`,
  `.share-label { font-weight: 600; }`,
  // 订阅
  `.block-subscribe { padding-block: var(--section-pad); }`,
  `.block-subscribe form { display: grid; gap: 0.5rem; max-width: 32rem; }`,
  `.form-consent { font-size: 0.85rem; color: var(--color-text-muted); }`,
  `.subscribe-band { background: var(--color-primary); color: var(--color-on-primary); }`,
  `.subscribe-band .form-consent { color: inherit; }`,
  `.subscribe-band .btn-primary { background: var(--color-on-primary); color: var(--color-primary); }`,
  `.subscribe-card .container > form, .subscribe-card .container { max-width: 36rem; }`,
  `.subscribe-card form { background: var(--color-surface); border: 1px solid var(--color-border); border-radius: var(--radius-lg); padding: 1.5rem; box-shadow: var(--shadow-card); }`,
  `.site-main > section.subscribe-inline { padding-block: 1.5rem; }`,
  `.subscribe-inline form { max-width: none; grid-template-columns: 1fr auto; align-items: end; }`,
  `.subscribe-inline .form-field { grid-column: 1; grid-row: 1; margin-bottom: 0; }`,
  `.subscribe-inline form > button[type="submit"] { grid-column: 2; grid-row: 1; }`,
  `.subscribe-inline .form-consent, .subscribe-inline .form-status { grid-column: 1 / -1; }`,
  // 价格与合作
  `.block-pricing { padding-block: var(--section-pad); }`,
  `.pricing-tiers { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 1rem; }`,
  `.pricing-price { font-size: 1.5rem; font-weight: 700; margin: 0.25rem 0 0.75rem; }`,
  `.pricing-features { padding-inline-start: 1.1rem; margin: 0 0 1rem; }`,
  `.pricing-note { margin-top: 1rem; font-size: 0.9rem; color: var(--color-text-muted); }`,
  `.pricing-cards .pricing-ladder { max-width: 36rem; }`,
  `.pricing-table .pricing-tiers { display: block; }`,
  `.pricing-table .pricing-tier { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 1.5rem; margin-bottom: 0.75rem; }`,
  `.pricing-table .pricing-tier h3, .pricing-table .pricing-price { margin: 0; }`,
  // 客户案例
  `.block-case-studies { padding-block: var(--section-pad); }`,
  `.case-list { display: grid; gap: 1.5rem; }`,
  `.case-img { width: 100%; border-radius: var(--radius-md); object-fit: cover; }`,
  `.case-customer { color: var(--color-text-muted); font-size: 0.9rem; margin: 0 0 0.5rem; }`,
  `.case-results { display: flex; flex-wrap: wrap; gap: 1rem; margin: 1rem 0 0; }`,
  `.case-result dt { font-size: 0.8rem; color: var(--color-text-muted); }`,
  `.case-result dd { margin: 0; font-weight: 700; }`,
  `.case-studies-cards .case-list { grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); }`,
  `.case-studies-alternating .case-item { display: grid; gap: 1rem; align-items: center; }`,
  `@media (min-width: 48rem) { .case-studies-alternating .case-item { grid-template-columns: 1fr 1fr; } .case-studies-alternating .case-item:nth-child(even) .case-img { order: 2; } }`,
  `.case-studies-featured .case-item:first-child { border-width: 2px; border-color: var(--color-primary); padding: 1.5rem; }`,
  `.case-studies-featured .case-list { grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); }`,
  `.case-studies-featured .case-item:first-child { grid-column: 1 / -1; }`,
  // 功能页提示
  `.block-utility, .site-main > section.block-utility { padding-block: calc(var(--section-pad) * 1.5); text-align: center; }`,
  `.block-utility .utility-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 0.75rem; margin-top: 1.5rem; }`,
  `.utility-search-results { text-align: start; }`,
  `.utility-search { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: end; max-width: 32rem; margin-top: 1rem; }`,
  `.utility-search label { flex-basis: 100%; font-weight: 600; }`,
  `.utility-search input { flex: 1 1 12rem; padding: 0.6rem 0.75rem; border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-bg); color: var(--color-text); }`,
  // 焦点可见
  `:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; }`,
  // 主色底上的焦点框改用 on-primary，避免与背景同色看不见（WCAG 2.4.7）
  `.subscribe-band :focus-visible, .tone-info :focus-visible, .hero-full-bleed :focus-visible { outline-color: var(--color-on-primary); }`,
  ...ROUND2_STATIC_CSS,
  ...MOTION_STATIC_CSS,
  // 位移、缩放类动效：默认静态，仅在用户未要求减少动效时启用
  `@media (prefers-reduced-motion: no-preference) {
  .card, .btn { transition-property: background-color, border-color, color, box-shadow, transform; transition-duration: var(--motion-hover); transition-timing-function: var(--motion-ease); }
  .card:hover { transform: translateY(-2px); }
  .btn:active { transform: scale(0.98); transition-duration: var(--motion-press); }
  .social-link:hover, .share-link:hover { transform: translateY(-1px); }
  @keyframes reveal-up { from { opacity: 0; transform: translateY(var(--motion-reveal-distance)); } to { opacity: 1; transform: none; } }
  .block-utility .container { animation: reveal-up var(--motion-slide) var(--motion-ease) both; }
  ${ROUND2_MOTION_CSS.join('\n  ')}
  ${MOTION_NO_PREF_CSS.join('\n  ')}
}`,
]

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
  if (flags.hasForm) {
    parts.push(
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
      '          if (!id) { status.textContent = res.ok ? fm.unconfirmed : fileFault(form, res) || statusForError(res.status); return; }',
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
      '            setPlainFormStatus(status, fileFault(form, res) || copy.rejected, "error", "");',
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
      '  function rememberConsent(on) { document.cookie = "sp_buyer_consent=" + encodeURIComponent(JSON.stringify({ v: 1, n: 1, a: on ? 1 : 0 })) + "; Path=/; Max-Age=15552000; SameSite=Lax"; }',
      '  document.querySelectorAll("[data-cookie-consent-banner]").forEach(function (banner) {',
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

function detectInteractiveNeeds(settings: SiteSettings, pages: readonly SitePageInput[], registry: BlockRegistry, hasTurnstile = false): InteractiveNeeds {
  let hasForm = false
  let hasSubscribe = false
  let hasCatalogFilter = false
  let hasCarousel = false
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

  const scanBlocks = (list: readonly unknown[]): void => {
    for (const raw of list) {
      if (!raw || typeof raw !== 'object') continue
      const blk = raw as ComponentData
      const props = asRecord(blk.props)
      if (blk.type === 'InquiryForm' || blk.type === 'ContactForm' || blk.type === 'Consult') hasForm = true
      if (blk.type === 'GlobalTrade' && props._variant === 'distributor-program') hasForm = true
      if (blk.type === 'Subscribe') hasSubscribe = true
      if (blk.type === 'Catalog' && asArray(props.filterGroups).length > 0) hasCatalogFilter = true
      if (blk.type === 'OverlayPanel') {
        hasDialogFallback = true
        if (props._variant === 'subscribe-popup') hasSubscribe = true
        if (props._variant === 'video-modal' && props.video) hasVideoTrigger = true
      }
      if (blk.type === 'Consult' && props._variant === 'modal') hasDialogFallback = true
      if (blk.type === 'Purchase' && props._variant === 'quick-view') hasDialogFallback = true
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

/** 商户站点里由程序生成的固定文案。只列买家页面整套有译文的语言；商户可选的第二语言以此为准（C5-07）。 */
export interface SiteChrome {
  readonly home: string
  readonly products: string
  readonly contact: string
  readonly inquireNow: string
  readonly rights: string
  readonly storefront: string
  readonly specifications: string
  readonly sellingPoints: string
  readonly applications: string
  readonly productQuoteTitle: string
  readonly sendInquiry: string
  readonly productConsent: string
  readonly productSuccess: string
  readonly catalogTitle: string
  readonly catalogDescription: string
  readonly name: string
  readonly email: string
  readonly message: string
  readonly company: string
  readonly country: string
  readonly phone: string
  readonly attachment: string
  readonly subject: string
  readonly viewDetails: string
}

export const SITE_CHROME = {
  en: {
    home: 'Home',
    products: 'Products',
    contact: 'Contact',
    inquireNow: 'Inquire Now',
    rights: 'All rights reserved.',
    storefront: 'products and contact details.',
    specifications: 'Specifications',
    sellingPoints: 'Selling points',
    applications: 'Applications',
    productQuoteTitle: 'Request Product Quotation',
    sendInquiry: 'Send Inquiry',
    productConsent: 'Used solely to reply to this product inquiry.',
    productSuccess: 'Thank you. Our sales engineer will contact you shortly.',
    catalogTitle: 'Product Catalog',
    catalogDescription: 'Browse our export products.',
    name: 'Name',
    email: 'Email',
    message: 'Message',
    company: 'Company',
    country: 'Country',
    phone: 'Phone',
    attachment: 'Attachment',
    subject: 'Subject',
    viewDetails: 'View details',
  },
  'zh-CN': {
    home: '首页',
    products: '产品目录',
    contact: '联系我们',
    inquireNow: '立即询盘',
    rights: '保留所有权利。',
    storefront: '产品与联系方式。',
    specifications: '技术参数',
    sellingPoints: '产品卖点',
    applications: '应用场景',
    productQuoteTitle: '获取产品报价',
    sendInquiry: '发送询盘',
    productConsent: '仅用于回复本次产品询盘。',
    productSuccess: '感谢询盘，我们将尽快联系您。',
    catalogTitle: '产品目录',
    catalogDescription: '浏览我们的出口产品。',
    name: '姓名',
    email: '邮箱',
    message: '留言',
    company: '公司',
    country: '国家或地区',
    phone: '电话',
    attachment: '附件',
    subject: '主题',
    viewDetails: 'View details',
  },
  'zh-TW': {
    home: '首頁',
    products: '產品目錄',
    contact: '聯絡我們',
    inquireNow: '立即詢價',
    rights: '保留所有權利。',
    storefront: '產品與聯絡方式。',
    specifications: '技術規格',
    sellingPoints: '產品賣點',
    applications: '應用場景',
    productQuoteTitle: '索取產品報價',
    sendInquiry: '送出詢價',
    productConsent: '僅用於回覆本次產品詢價。',
    productSuccess: '感謝您的詢價，我們將盡快與您聯絡。',
    catalogTitle: '產品目錄',
    catalogDescription: '瀏覽我們的出口產品。',
    name: '姓名',
    email: '電子郵件',
    message: '留言',
    company: '公司',
    country: '國家或地區',
    phone: '電話',
    attachment: '附件',
    subject: '主旨',
    viewDetails: '檢視詳情',
  },
  ar: {
    home: 'الرئيسية',
    products: 'المنتجات',
    contact: 'اتصل بنا',
    inquireNow: 'استفسر الآن',
    rights: 'جميع الحقوق محفوظة.',
    storefront: '– المنتجات ومعلومات الاتصال.',
    specifications: 'المواصفات',
    sellingPoints: 'مزايا المنتج',
    applications: 'الاستخدامات',
    productQuoteTitle: 'اطلب عرض سعر للمنتج',
    sendInquiry: 'إرسال الاستفسار',
    productConsent: 'تُستخدم هذه البيانات للرد على استفسارك عن المنتج فقط.',
    productSuccess: 'شكرًا لك. سيتواصل معك مهندس المبيعات قريبًا.',
    catalogTitle: 'دليل المنتجات',
    catalogDescription: 'تصفّح منتجاتنا المعدّة للتصدير.',
    name: 'الاسم',
    email: 'البريد الإلكتروني',
    message: 'الرسالة',
    company: 'الشركة',
    country: 'البلد',
    phone: 'الهاتف',
    attachment: 'مرفق',
    subject: 'الموضوع',
    viewDetails: 'عرض التفاصيل',
  },
} as const satisfies Partial<Record<SiteLocale, SiteChrome>>

export type TranslatedSiteLocale = keyof typeof SITE_CHROME
export const siteChrome = (locale: string): SiteChrome => (SITE_CHROME as Partial<Record<string, SiteChrome>>)[locale] ?? SITE_CHROME.en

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

const PRODUCT_DETAIL_LINK_LABEL: Readonly<Record<SiteLocale, string>> = {
  en: 'View Details',
  'zh-CN': '查看详情',
  'zh-TW': '檢視詳情',
  es: 'Ver detalles',
  de: 'Details ansehen',
  fr: 'Voir les détails',
  pt: 'Ver detalhes',
  ar: 'عرض التفاصيل',
  ru: 'Подробнее',
  ja: '詳細を見る',
  vi: 'Xem chi tiết',
  id: 'Lihat detail',
  ms: 'Lihat butiran',
  th: 'ดูรายละเอียด',
  ko: '상세 보기',
}

const PRODUCT_INQUIRY_LINK_LABEL: Readonly<Record<SiteLocale, string>> = {
  en: 'Send Inquiry',
  'zh-CN': '发送询盘',
  'zh-TW': '發送詢價',
  es: 'Enviar consulta',
  de: 'Anfrage senden',
  fr: 'Envoyer une demande',
  pt: 'Enviar consulta',
  ar: 'إرسال استفسار',
  ru: 'Отправить запрос',
  ja: 'お問い合わせ',
  vi: 'Gửi yêu cầu',
  id: 'Kirim permintaan',
  ms: 'Hantar pertanyaan',
  th: 'ส่งคำถาม',
  ko: '문의하기',
}

const LAYOUT_SLOT_KEYS = ['children', 'first', 'second', 'third', 'items'] as const

function blocksHaveInquiryForm(blocks: readonly unknown[]): boolean {
  for (const raw of blocks) {
    if (!raw || typeof raw !== 'object') continue
    const blk = raw as ComponentData
    if (blk.type === 'InquiryForm') return true
    const props = asRecord(blk.props)
    for (const slotKey of LAYOUT_SLOT_KEYS) {
      if (Array.isArray(props[slotKey]) && blocksHaveInquiryForm(props[slotKey] as unknown[])) {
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

function resolveReachableProductInquiryHref(ctx: CompileContext): string | null {
  if (ctx.hasPageInquiryForm) return '#inquiry'
  return resolveReachableSiteInquiryHrefForLocale(ctx.settings, ctx.locale, ctx.pagesById)
}

/** The product ids a grid asks for, before the limit: hand-picked, every public product, or one category with its sub-categories. */
function productGridSourceIds(source: Record<string, unknown>, ctx: CompileContext): readonly unknown[] {
  if (source.kind === 'manual') return asArray(source.productIds)
  if (source.kind === 'all') return [...ctx.publicProductsById.keys()]
  if (source.kind !== 'category') return []
  const categoryId = asString(source.categoryId).trim()
  return [...ctx.publicProductsById.values()].filter((p) => p.categoryIds?.includes(categoryId)).map((p) => p.id)
}

function resolveProductGridItems(props: Record<string, unknown>, ctx: CompileContext): readonly ResolvedPublicProductCard[] {
  const source = asRecord(props.source)
  const rawLimit = typeof props.limit === 'number' && Number.isFinite(props.limit) ? Math.max(1, Math.trunc(props.limit)) : 12
  const seen = new Set<string>()
  const out: ResolvedPublicProductCard[] = []
  for (const rawId of productGridSourceIds(source, ctx)) {
    const id = asString(rawId).trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    const product = ctx.publicProductsById.get(id)
    if (!product) continue
    out.push(product)
    if (out.length >= rawLimit) break
  }
  return out
}

/** A value on a right-to-left page keeps its own order: "20 W" is not read as "W 20". */
const isolatedValue = (value: string, locale: SiteLocale): string => (isRtl(locale) ? `<bdi>${escapeHtml(value)}</bdi>` : escapeHtml(value))

/** On a right-to-left page each value of a card summary is isolated, so "20 W" is not read as "W 20". */
function cardSummaryHtml(summary: string, locale: SiteLocale): string {
  if (!isRtl(locale)) return escapeHtml(summary)
  return summary
    .split(' · ')
    .map((part) => {
      const [, words = '', value] = /^(الحد الأدنى للطلب )(.+)$/.exec(part) ?? []
      return `${words}<bdi>${escapeHtml(value ?? part)}</bdi>`
    })
    .join(' · ')
}

/** The products a related-products block was given, asked for as a hand-picked grid; any other block as it is */
function relatedProductsGrid(type: string, props: Record<string, unknown>): Record<string, unknown> {
  return type === 'RelatedProducts' ? { limit: props.limit, source: { kind: 'manual', productIds: props.productIds } } : props
}

function productCards(items: readonly ResolvedPublicProductCard[], showInquiryButton: boolean, ctx: CompileContext): string {
  const detailLabel = PRODUCT_DETAIL_LINK_LABEL[ctx.locale]
  const configuredHeaderInq = ctx.settings.header.inquiryButton.label[ctx.locale]?.trim()
  const inquiryLabel = configuredHeaderInq || PRODUCT_INQUIRY_LINK_LABEL[ctx.locale]
  const inquiryHref = showInquiryButton ? resolveReachableProductInquiryHref(ctx) : null
  return items
    .map((item) => {
      const imgHtml = item.image ? renderResolvedImage(item.image, ctx, { className: 'card-img' }) : ''
      const summaryHtml = item.summary ? `<p class="card-summary">${cardSummaryHtml(item.summary, ctx.locale)}</p>` : ''
      const detailLinkHtml = `<a class="btn btn-secondary" data-product-detail-link="true" href="${escapeHtml(item.detailHref)}" aria-label="${escapeHtml(`${detailLabel}: ${item.name}`)}">${escapeHtml(detailLabel)}</a>`
      const inquiryLinkHtml = inquiryHref
        ? `<a class="btn btn-primary" data-product-inquiry-link="true" href="${escapeHtml(inquiryHref)}" aria-label="${escapeHtml(`${inquiryLabel}: ${item.name}`)}">${escapeHtml(inquiryLabel)}</a>`
        : ''
      return `<article class="card" data-product-id="${escapeHtml(item.id)}">${imgHtml}<div class="card-body"><h3>${escapeHtml(item.name)}</h3>${summaryHtml}<div class="card-actions">${detailLinkHtml}${inquiryLinkHtml}${inquiryHref ? basketLink(item.id, ctx) : ''}</div></div></article>`
    })
    .join('')
}

function renderProductGrid(props: Record<string, unknown>, idAttr: string, ctx: CompileContext): string {
  const title = asString(props.title)
  const cols = props.columns === 2 || props.columns === 3 || props.columns === 4 ? props.columns : 3
  const gridVariant = resolveVariant('ProductGrid', props, ctx)
  const variantClass = gridVariant ? ` product-grid-${escapeHtml(gridVariant)}` : ''
  const source = asRecord(props.source)

  let itemsHtml = ''
  const selected = resolveProductGridItems(props, ctx)
  if (source.kind === 'manual' || selected.length > 0) {
    itemsHtml = productCards(selected, props.showInquiryButton === true, ctx)
  } else if (Array.isArray(props.items) && props.items.length > 0) {
    itemsHtml = asArray(props.items)
      .map((raw) => {
        const item = asRecord(raw)
        const img = item.image ? renderResolvedImage(item.image, ctx, { className: 'card-img' }) : ''
        return `<article class="card">${img}<h3>${escapeHtml(asString(item.name))}</h3>${item.summary ? `<p>${escapeHtml(asString(item.summary))}</p>` : ''}</article>`
      })
      .join('')
  }

  return `<section${idAttr} class="block-productgrid container${variantClass}">${title ? `<h2>${escapeHtml(title)}</h2>` : ''}<div class="card-grid cols-${cols}">${itemsHtml}</div></section>`
}

function basketPageHref(ctx: CompileContext): string {
  return localizedRoute('/inquiry-basket', ctx.locale, ctx.settings.defaultLocale)
}

function basketLink(productId: string, ctx: CompileContext, className = 'btn btn-secondary'): string {
  const entry = ctx.publicProductsById.get(productId)?.basket
  return entry ? basketAddLinkHtml(entry.sku, basketCopy(ctx.locale).add, className, basketPageHref(ctx)) : ''
}

function normalizeCatalogRoutePath(rawPath: string): string {
  const clean = rawPath.split(/[?#]/)[0] ?? '/'
  const trimmed = clean.replace(/^\/+|\/+$/g, '')
  return trimmed.length === 0 ? '/' : `/${trimmed}`
}

function resolveLinkHrefForLocale(
  link: Link | undefined,
  locale: SiteLocale,
  defaultLocale: SiteLocale,
  pagesById: ReadonlyMap<string, SitePageInput>,
): { href: string; external: boolean } {
  if (!link) return { href: '#', external: false }
  switch (link.kind) {
    case 'page': {
      const target = pagesById.get(link.pageId)
      if (!target) return { href: '#', external: false }
      return { href: localizedRoute(target.route, locale, defaultLocale), external: false }
    }
    case 'product':
      return { href: localizedRoute(`/products/${link.productId}`, locale, defaultLocale), external: false }
    case 'category':
      return { href: localizedRoute(`/categories/${link.categoryId}`, locale, defaultLocale), external: false }
    case 'url':
      return { href: sanitizeHref(link.href), external: Boolean(link.newTab) }
    case 'inquiry':
      return { href: '#inquiry', external: false }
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
  const homeName = logo && !resolvedImageAlt(logo.alt, ctx.assets.get(logo.assetId)).trim() ? ` aria-label="${HOME_LINK_LABEL[locale]}"` : ''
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

  return `<header class="site-header" data-layout="${escapeHtml(theme.layout.header)}"><div class="container header-inner"><a class="brand-link" href="${escapeHtml(homeHref)}"${homeName}>${logoHtml}</a><nav aria-label="Primary navigation"><ul class="nav-list">${navHtml}</ul></nav>${langHtml}${basketBtnHtml}${inquiryBtnHtml}</div></header>`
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
  readonly interactiveScriptGzipBytes: number
  readonly motionJsContent: string
  readonly hashedMotionJsPath: string
  readonly motionScriptGzipBytes: number
  readonly hasConsentBanner: boolean
  readonly siteNoindex: boolean
  readonly chatAssets: BuyerChatWidgetAssets | null
}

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
  const fonts = chose ? siteFonts(applyOverrides(input.theme.tokens, validation.settings.theme.overrides).font, validation.settings.locales) : null
  const cssContent = buildThemeCss(input.theme, validation.settings) + (fonts?.css ?? '')
  const hashedCssPath = `assets/site.${sha256Short(cssContent)}.css`

  const needs = detectInteractiveNeeds(validation.settings, input.site.pages, registry, Boolean(input.turnstileSiteKey?.trim()))
  let jsContent: string | null = null
  let hashedInteractiveJsPath: string | null = null
  let interactiveScriptGzipBytes = 0
  if (hasAnyInteractiveNeed(needs)) {
    jsContent = buildInteractiveJs(needs)
    hashedInteractiveJsPath = `assets/site.${sha256Short(jsContent)}.js`
    interactiveScriptGzipBytes = gzipSync(Buffer.from(jsContent, 'utf8')).byteLength
  }

  const motionJsContent = buildDeferredMotionJs()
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

// "Reset" stays as it is: a locked test (c1-catalog-reset-detail-qa-dot5) finds the link by that word on zh-CN pages
function catalogWords(locale: SiteLocale) {
  return locale === 'zh-TW'
    ? { count: (n: number) => `${n} 款產品`, apply: '篩選', reset: 'Reset' }
    : { count: (n: number) => `${n} 款产品`, apply: '筛选', reset: 'Reset' }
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

const SEARCH_PAGE_ID = '00000000-0000-4000-8000-00000000005e'
const searchWords = (locale: SiteLocale) =>
  locale === 'zh-CN'
    ? { search: '搜索', all: '全部产品' }
    : locale === 'zh-TW'
      ? { search: '搜尋', all: '全部產品' }
      : { search: 'Search', all: 'All products' }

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

/** A company page whose examples were left out still states what the merchant confirmed about the company */
function withConfirmedCompanyFacts(data: PageData, input: CompileInput, locale: SiteLocale): PageData {
  const metrics = input.buyerPages?.factory?.confirmedMetrics ?? []
  if (metrics.length === 0 || data.content.some((block) => block.type === 'SpecTable')) return data
  const after = data.content[0]?.type === 'PageHeader' ? 1 : 0
  return { ...data, content: [...data.content.slice(0, after), companyFactsTable(metrics, locale), ...data.content.slice(after)] }
}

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
      : page.type === 'FACTORY' && lostExamples
        ? withConfirmedCompanyFacts(stated, input, locale)
        : stated
  const headed = page.route === TEMPLATE_PRODUCT_ROUTE ? withHeading(informed) : informed
  const rawPageData = withCertificateRecords(headed, input, locale)

  const resolvedPage = resolveFactRefs(rawPageData, plan.resolvableFacts, {
    locale,
    today: input.today,
    replace: (fact) => formatPageFactValue(fact, locale, input.factEnumLabels),
  })
  const route = localizedRoute(page.route, locale, resolvedSettings.defaultLocale)
  const canonicalUrl = `${plan.baseUrl}${route}`
  const ctx: CompileContext = {
    generatedNav: generatedNavEntries(input, resolvedSettings, locale, plan.baseUrl, plan.pagesById),
    settings: resolvedSettings,
    breadcrumbScope: plan.siteNoindex || !plan.breadcrumbScopes.get(locale)?.pageIds.has(page.id) ? undefined : plan.breadcrumbScopes.get(locale),
    locale,
    pagesById: plan.pagesById,
    confirmedFacts: input.confirmedFacts,
    assets: input.assets,
    omitMissingImages: input.omitMissingImages,
    publicProductsById: plan.publicProductsByLocale.get(locale) ?? EMPTY_PUBLIC_PRODUCTS,
    publicSpecAttributes: input.publicSpecAttributes,
    today: input.today,
    theme: input.theme,
    canonicalUrl,
    hasPageInquiryForm: blocksHaveInquiryForm(asArray(resolvedPage.content)),
    hasPrivacyCenter: Boolean(input.buyerPages?.privacyCenter),
    inquiryAnchorAssigned: false,
    inquiryForm: input.inquiryForm,
    turnstileSiteKey: input.turnstileSiteKey?.trim() || undefined,
    lcpAssigned: false,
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
    const ogAsset = input.assets.get(ogImgRef.assetId)
    if (ogAsset) {
      const rawPath = ogAsset.publicPath
      const ogImageUrl = /^https?:\/\//i.test(rawPath) ? rawPath : `${plan.baseUrl}${rawPath.startsWith('/') ? rawPath : `/${rawPath}`}`
      ogTags.push(`<meta property="og:image" content="${escapeHtml(ogImageUrl)}">`)
      const ogAlt = ogImgRef.alt.trim().length > 0 ? ogImgRef.alt : (ogAsset.altText ?? '')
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
  const scriptTag = plan.hashedInteractiveJsPath ? `\n<script src="/${escapeHtml(plan.hashedInteractiveJsPath)}" defer></script>` : ''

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
  const effectiveMainHtml = needsFallbackH1
    ? `<h1 style="position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0">${escapeHtml(rootTitle)}</h1>${mainHtml}`
    : mainHtml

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
    `<meta name="site-motion-layer" content="/${escapeHtml(plan.hashedMotionJsPath)}">`,
    '</head>',
    '<body>',
    headerHtml,
    `<main id="main-content" class="site-main"${ctx.annotatedFaqQuestions?.size ? ' itemscope itemtype="https://schema.org/FAQPage"' : ''}>${effectiveMainHtml}</main>`,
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
  const { input, plan, resolvedSettings, locale, route, title, description, mainHtml, extraHeadHtml, extraBodyEndHtml } = options
  const locRoute = localizedRoute(route, locale, resolvedSettings.defaultLocale)
  const canonicalUrl = `${plan.baseUrl}${locRoute}`
  const shellHasInquiryAnchor = /\bid="inquiry"(?:\s|>)/.test(mainHtml)
  const ctx: CompileContext = {
    generatedNav: generatedNavEntries(input, resolvedSettings, locale, plan.baseUrl, plan.pagesById),
    settings: resolvedSettings,
    breadcrumbScope: undefined,
    locale,
    pagesById: plan.pagesById,
    confirmedFacts: input.confirmedFacts,
    assets: input.assets,
    omitMissingImages: input.omitMissingImages,
    publicProductsById: plan.publicProductsByLocale.get(locale) ?? EMPTY_PUBLIC_PRODUCTS,
    publicSpecAttributes: input.publicSpecAttributes,
    today: input.today,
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
  const scriptTag = plan.hashedInteractiveJsPath ? `\n<script src="/${escapeHtml(plan.hashedInteractiveJsPath)}" defer></script>` : ''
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
    `<meta name="site-motion-layer" content="/${escapeHtml(plan.hashedMotionJsPath)}">`,
    '</head>',
    '<body>',
    headerHtml,
    `<main id="main-content" class="site-main">${mainHtml}</main>`,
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
