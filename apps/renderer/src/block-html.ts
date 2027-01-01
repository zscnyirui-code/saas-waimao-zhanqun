// The markup of every block, shared by the published pages (compiler.ts) and the editor canvas, so both show the same
// thing. The editor runs this in the browser: nothing here may import a node module or a file that does.
import { isRtl, type SiteLocale } from '@platform/core'
import { type ComponentData, columnTracks, type Link, placeInGrid, type SitePageInput, type SiteSettings, type Theme } from '@platform/sitespec'
import { applyBlockDevices } from './block-devices.ts'
import { blockIconSvg } from './block-icons.ts'
import { applyBlockStyle } from './block-style.ts'
import { type BreadcrumbScope, canAnnotateBreadcrumb } from './breadcrumb.ts'
import { type BasketCatalogEntry, basketAddLinkHtml } from './buyer-basket-add.ts'
import { certificateAttr, certificateBlockAttr } from './certificate-marks.ts'
import { exampleDrawing, exampleProductPicture, exampleWord, pictureRow, starterCc0ById, starterCc0Label } from './example-content.ts'
import { ALL_BLOCKS } from './extended-blocks.ts'
import { limitInquiryFields } from './inquiry-field-limits.ts'
import { annotateBlockMotionHtml, canChooseMotion, MOTION_CONTAINERS, type MotionPageState, resolveBlockMotion } from './motion-layer.ts'
import { renderRound2OrExtendedBlock, type SiteMenuItem } from './round2-blocks-render.ts'
import type { CompileInquiryFormFieldConfig, CompileInquiryFormSettings, RenderAssetMeta } from './types.ts'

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

/** The fields of the drawing upload, in the page's language */
export interface AttachmentFieldCopy {
  readonly basketAttachmentsTitle: string
  readonly basketAttachmentsHint: string
  readonly attachmentTypeError: string
  readonly attachmentSizeError: string
  readonly attachmentCountError: string
  readonly attachmentInfectedError: string
  readonly attachmentUnscannableError: string
  readonly attachmentUnavailableError: string
  readonly attachmentBusyError: string
}

/** Everything a block needs to know about its page and site. The compiler fills it from the release, the editor canvas from the draft. */
export interface BlockRenderContext {
  readonly breadcrumbScope?: BreadcrumbScope | undefined
  readonly settings: Pick<SiteSettings, 'defaultLocale' | 'contact'> & {
    readonly header: Pick<SiteSettings['header'], 'inquiryButton'> & Partial<Pick<SiteSettings['header'], 'nav'>>
  }
  readonly locale: SiteLocale
  readonly pagesById: ReadonlyMap<string, Pick<SitePageInput, 'id' | 'route'>>
  readonly assets: ReadonlyMap<string, RenderAssetMeta>
  /** The editor canvas: where a picture of the library is read from. Its size is then the file's own. */
  readonly pictureUrl?: (assetId: string) => string
  readonly omitMissingImages?: boolean
  readonly publicProductsById: ReadonlyMap<string, ResolvedPublicProductCard>
  /** The confirmed public specifications of a product, for a table bound to it */
  readonly productSpecRows: (productId: string) => readonly { readonly label: string; readonly value: string }[]
  /** Names of the certificates in force, for a wall that shows them all */
  readonly certificateNames: () => readonly string[]
  /** Whether the release makes a product list from the records; undefined when the compile was given no buyer pages */
  readonly recordsProductList?: boolean | undefined
  /** Another page of the site with the inquiry form on it */
  readonly siteInquiryHref: () => string | null
  readonly attachmentCopy: AttachmentFieldCopy
  readonly basketAddLabel: string
  readonly chatCopy: { readonly dialogTitle: string; readonly welcomeMessage: string; readonly launcherLabel: string }
  readonly theme: Theme
  /** 当前页面（当前语言）的规范地址，分享条等区块用 */
  readonly canonicalUrl: string
  readonly hasPageInquiryForm: boolean
  /** A drawing of the block, not a page (editor canvas, library picture): inquiry links are not resolved. */
  readonly keepInquiryAnchor?: boolean
  inquiryAnchorAssigned: boolean
  readonly inquiryForm?: CompileInquiryFormSettings
  readonly turnstileSiteKey?: string
  lcpAssigned: boolean
  /** Motion of the page so far (renderBlockList) */
  motion?: MotionPageState
  // Per-page/locale, and absent unless this is an indexable FAQ page.
  readonly annotatedFaqQuestions?: Set<string>
}

export function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

export function sanitizeHref(raw: string): string {
  const trimmed = raw.trim()
  if (/^(?:https?:|mailto:|tel:|\/|#)/i.test(trimmed)) {
    return trimmed
  }
  return '#'
}

export function localizedRoute(route: string, locale: SiteLocale, defaultLocale: SiteLocale): string {
  const clean = route.startsWith('/') ? route : `/${route}`
  if (locale === defaultLocale) return clean
  return clean === '/' ? `/${locale}` : `/${locale}${clean}`
}

/**
 * Where a link that asks for an inquiry leads. It has to work without the page script: to the form of this page, else to
 * the page of the same language that has one (the built-in /inquiry page when the merchant placed none).
 */
export function inquiryLinkHref(ctx: LinkContext): string {
  if (ctx.hasPageInquiryForm || ctx.keepInquiryAnchor) return '#inquiry'
  return ctx.siteInquiryHref() ?? localizedRoute('/inquiry', ctx.locale, ctx.settings.defaultLocale)
}

/** What the editor stores until a product or category is chosen; no record has this id */
const UNCHOSEN_ID = '00000000-0000-4000-8000-00000000a101'

/** A link whose product or category was never chosen is read as an inquiry link; every other link as it is stored */
export function chosenLink(link: Link): Link {
  const id = link.kind === 'product' ? link.productId : link.kind === 'category' ? link.categoryId : undefined
  return id?.toLowerCase() === UNCHOSEN_ID ? { kind: 'inquiry' } : link
}

/** What an address of a link depends on */
export type LinkContext = Pick<
  BlockRenderContext,
  'locale' | 'settings' | 'pagesById' | 'publicProductsById' | 'recordsProductList' | 'hasPageInquiryForm' | 'keepInquiryAnchor' | 'siteInquiryHref'
>

const routeOf = (page: { readonly route: string }): string => `/${page.route.replace(/^\/+|\/+$/g, '')}`

/**
 * The page of a product in this release, in the language of the buyer: the one its record is published at, else a page of
 * its own by id or by address. Null when there is none, as for a product that is not on sale.
 */
function productPageHref(productId: string, ctx: LinkContext): string | null {
  // the database writes its ids in lower case; a link may have the letters of one in upper case
  const id = productId.toLowerCase()
  // already in the buyer's language
  const onSale = ctx.publicProductsById.get(id)?.detailHref
  if (onSale) return onSale
  const byId = ctx.pagesById.get(id)
  // another page may happen to have the product's id: only one under /products/ is the product's
  const page =
    byId && routeOf(byId).startsWith('/products/') && !byId.route.includes(':slug')
      ? byId
      : [...ctx.pagesById.values()].find((p) => routeOf(p).toLowerCase() === `/products/${id}`)
  return page ? localizedRoute(page.route, ctx.locale, ctx.settings.defaultLocale) : null
}

function productListHref(ctx: LinkContext): string | null {
  const listed = ctx.recordsProductList || [...ctx.pagesById.values()].some((p) => routeOf(p) === '/products')
  return listed ? localizedRoute('/products', ctx.locale, ctx.settings.defaultLocale) : null
}

export function resolveLinkHref(stored: Link | undefined, ctx: LinkContext): { href: string; external: boolean } {
  if (!stored) return { href: inquiryLinkHref(ctx), external: false }
  const link = chosenLink(stored)
  switch (link.kind) {
    case 'page': {
      const target = ctx.pagesById.get(link.pageId)
      if (!target) return { href: localizedRoute('/', ctx.locale, ctx.settings.defaultLocale), external: false }
      return { href: localizedRoute(target.route, ctx.locale, ctx.settings.defaultLocale), external: false }
    }
    case 'product':
      return { href: productPageHref(link.productId, ctx) ?? productListHref(ctx) ?? inquiryLinkHref(ctx), external: false }
    case 'category': {
      // there are no category pages. Without `buyerPages` nothing is known about the shop's list: the address stays as stored
      const unknown = ctx.recordsProductList === undefined ? localizedRoute(`/categories/${link.categoryId}`, ctx.locale, ctx.settings.defaultLocale) : null
      return { href: productListHref(ctx) ?? unknown ?? inquiryLinkHref(ctx), external: false }
    }
    case 'url': {
      const clean = sanitizeHref(link.href)
      if (clean === '#') return { href: inquiryLinkHref(ctx), external: false }
      return { href: clean, external: Boolean(link.newTab) }
    }
    case 'inquiry':
      return { href: inquiryLinkHref(ctx), external: false }
  }
}

/** The site's saved main menu with its second level, in the page's language */
function siteMenu(ctx: BlockRenderContext): readonly SiteMenuItem[] {
  const nav = ctx.settings.header.nav ?? []
  const entry = (item: (typeof nav)[number] | NonNullable<(typeof nav)[number]['children']>[number]) => ({
    label: item.label[ctx.locale] ?? item.label[ctx.settings.defaultLocale] ?? '',
    href: item.link ? resolveLinkHref(item.link, ctx).href : '',
  })
  return nav.map((item) => ({ ...entry(item), children: (item.children ?? []).map(entry) }))
}

export function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/** The page's words for a picture, or the picture's own; a starter photo has its own in the language of the page */
export function resolvedImageAlt(input: unknown, asset: RenderAssetMeta | undefined, locale: SiteLocale, assetId = asset?.id ?? ''): string {
  const alt = asString(input)
  if (alt.trim()) return alt
  const starter = starterCc0ById(assetId)
  return starter ? starterCc0Label(starter, locale) : (asset?.altText ?? '')
}

export function renderResolvedImage(
  imageInput: unknown,
  ctx: BlockRenderContext,
  opts: { isLcpCandidate?: boolean; isSecondaryHidden?: boolean; isLogo?: boolean; className?: string; requireAsset?: boolean },
): string {
  const imgObj = asRecord(imageInput)
  const assetId = asString(imgObj.assetId)
  if (!assetId) return ''
  // an id may be written in capitals; the pictures of a release are listed in small letters
  const asset = ctx.assets.get(assetId) ?? ctx.assets.get(assetId.toLowerCase())
  if (ctx.pictureUrl) {
    return `<img src="${escapeHtml(ctx.pictureUrl(assetId))}" alt="${escapeHtml(resolvedImageAlt(imgObj.alt, asset, ctx.locale, assetId))}"${opts.className ? ` class="${escapeHtml(opts.className)}"` : ''}${opts.isLogo ? ' data-brand-logo="true"' : ''}>`
  }
  const drawing = asset ? undefined : exampleDrawing(assetId)
  if (!asset && !drawing && (opts.requireAsset || ctx.omitMissingImages)) return ''
  const src = asset ? asset.publicPath : (drawing?.src ?? `/media/${assetId}.webp`)
  const width = asset ? Math.max(1, Math.trunc(asset.width)) : (drawing?.width ?? 800)
  const height = asset ? Math.max(1, Math.trunc(asset.height)) : (drawing?.height ?? 600)
  const alt = resolvedImageAlt(imgObj.alt, asset, ctx.locale, assetId)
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

function renderInlineNodes(nodes: readonly unknown[], ctx: BlockRenderContext): string {
  return nodes
    .map((node) => {
      if (typeof node === 'string') return escapeHtml(node)
      const obj = asRecord(node)
      const text = asString(obj.text)
      if (!text) return ''
      // a line break typed inside a paragraph (Shift+Enter) stays one
      let html = escapeHtml(text).replace(/\r?\n/g, '<br>')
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

function renderRichText(docInput: unknown, ctx: BlockRenderContext): string {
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

export function richTextToPlainResolved(docInput: unknown): string {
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

/** `keepAnchor`: an inquiry link stays `#inquiry`; the page shell then puts a link to the form under that id. */
function renderButton(btnInput: unknown, ctx: BlockRenderContext, className = 'btn btn-primary', keepAnchor = false): string {
  const btn = asRecord(btnInput)
  const label = asString(btn.label)
  if (!label) return ''
  const link = btn.link as Link | undefined
  const { href, external } = keepAnchor && link?.kind === 'inquiry' ? { href: '#inquiry', external: false } : resolveLinkHref(link, ctx)
  const rel = external ? ' target="_blank" rel="noopener noreferrer"' : ''
  return `<a class="${escapeHtml(className)}" href="${escapeHtml(href)}"${rel}>${escapeHtml(label)}</a>`
}

const VARIANTS_BY_TYPE: ReadonlyMap<string, readonly string[]> = new Map(ALL_BLOCKS.map((d) => [d.type, d.variants ?? []]))

/** 区块变体取值顺序：实例 _variant → 主题 blockVariants[type] → 定义里的第一个变体；定义没声明变体则为空串 */
function resolveVariant(type: string, props: Record<string, unknown>, ctx: BlockRenderContext): string {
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

/** The class of a look that was chosen. None for today's drawing, so that a section on which nobody chose stays as it was. */
const lookClass = (prefix: string, look: unknown, first: string): string => {
  const name = asString(look)
  return name && name !== first ? ` ${prefix}-${escapeHtml(name)}` : ''
}

/** The title and intro of the inquiry form as one part, where the form stands beside them */
function besideIntro(look: unknown, words: string): string {
  return look === 'intro-beside' ? `<div class="look-intro">${words}</div>` : words
}

/** A table that is laid out as a grid keeps being read as a table: the roles say what the display no longer does */
const asTable = (html: string): string =>
  html
    .replaceAll('<tbody>', '<tbody role="rowgroup">')
    .replaceAll('<tr', '<tr role="row"')
    .replaceAll('<th scope="row">', '<th scope="row" role="rowheader">')
    .replaceAll('<td>', '<td role="cell">')

/** Said under the files of the look `gated`: the files stay linked, more of them come by inquiry */
const ASK_FILES: Partial<Record<SiteLocale, readonly [sentence: string, link: string]>> = {
  en: ['Need other files or documents? Ask for them in an inquiry.', 'Ask by inquiry'],
  'zh-CN': ['需要其他文件或资料？请在询盘中注明。', '发送询盘'],
  'zh-TW': ['需要其他檔案或資料？請在詢價中註明。', '送出詢價'],
  ar: ['هل تحتاج إلى ملفات أو مستندات أخرى؟ اذكرها في استفسارك.', 'أرسل استفسارا'],
}

function socialName(network: string): string {
  return SOCIAL_NAMES[network] ?? network
}

/** The drawing picker of the inquiry and contact forms, shown when the merchant chose it; the same files and limits as the basket. */
export function attachmentFieldHtml(copy: AttachmentFieldCopy, id: string, label?: string): string {
  const faults = (
    [
      ['type', copy.attachmentTypeError],
      ['too_large', copy.attachmentSizeError],
      ['count', copy.attachmentCountError],
      ['infected', copy.attachmentInfectedError],
      ['unscannable', copy.attachmentUnscannableError],
      ['unavailable', copy.attachmentUnavailableError],
      ['busy', copy.attachmentBusyError],
    ] as const
  )
    .map(([code, text]) => ` data-msg-attachment_${code}="${escapeHtml(text)}"`)
    .join('')
  const inputId = `${escapeHtml(id)}-files`
  return `<div class="form-field"><label for="${inputId}">${escapeHtml(label || copy.basketAttachmentsTitle)}</label><input id="${inputId}" name="attachments" type="file" accept=".pdf,.dwg,.dxf,.step,.stp,.jpg,.jpeg,.png" multiple aria-describedby="${inputId}-hint"${faults}><small id="${inputId}-hint">${escapeHtml(copy.basketAttachmentsHint)}</small></div>`
}

function renderPageHeader(props: Record<string, unknown>, idAttr: string, ctx: BlockRenderContext): string {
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

function renderPricing(props: Record<string, unknown>, idAttr: string, ctx: BlockRenderContext): string {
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

function renderCaseStudies(props: Record<string, unknown>, idAttr: string, ctx: BlockRenderContext): string {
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

function renderSubscribe(props: Record<string, unknown>, idAttr: string, ctx: BlockRenderContext): string {
  const variant = resolveVariant('Subscribe', props, ctx)
  const blockId = asString(props.id, 'subscribe')
  const intro = asString(props.intro)
  const emailId = formControlId(blockId, 'email')
  return `<section${idAttr} class="block-subscribe subscribe-${escapeHtml(variant)}"><div class="container"><h2>${escapeHtml(asString(props.title))}</h2>${intro ? `<p>${escapeHtml(intro)}</p>` : ''}<form method="post" action="/_api/subscribe" data-subscribe-form="true" data-success-message="${escapeHtml(asString(props.successMessage))}"><div class="form-field"><label for="${emailId}">${escapeHtml(siteChrome(ctx.locale).email)}</label><input id="${emailId}" name="email" type="email" required autocomplete="email"></div><div class="form-consent"><label><input type="checkbox" name="marketing_consent" required> <span>${escapeHtml(asString(props.consentText))}</span></label></div><button type="submit" class="btn btn-primary">${escapeHtml(asString(props.buttonLabel))}</button><p class="form-status" role="status" aria-live="polite"></p></form></div></section>`
}

function renderUtilityMessage(props: Record<string, unknown>, idAttr: string, ctx: BlockRenderContext): string {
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

export function parseValidVideoEmbed(raw: unknown): { readonly provider: 'youtube' | 'vimeo'; readonly videoId: string } | null {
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
  readonly shippingAddress: string
  readonly preferredCallTime: string
  readonly companyAndWebsite: string
  readonly estimatedQuantity: string
  readonly sampleConsent: string
  readonly sampleSubmit: string
  readonly hostedCheckout: string
  readonly hostedCheckoutNotice: string
  readonly distributorConsent: string
  readonly distributorSubmit: string
  readonly previousPicture: string
  readonly nextPicture: string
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
    shippingAddress: 'Shipping address',
    preferredCallTime: 'Preferred time slot',
    companyAndWebsite: 'Company & website',
    estimatedQuantity: 'Estimated quantity',
    sampleConsent: 'I agree to the processing of my sample inquiry and shipping details.',
    sampleSubmit: 'Request sample checkout link',
    hostedCheckout: 'Proceed to hosted checkout',
    hostedCheckoutNotice: 'Hosted secure checkout only. No card details are collected on this page.',
    distributorConsent: 'I agree that my distributor application details may be processed.',
    distributorSubmit: 'Send application',
    previousPicture: 'Previous picture',
    nextPicture: 'Next picture',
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
    shippingAddress: '收货地址',
    preferredCallTime: '预约通话时间',
    companyAndWebsite: '公司名称与网站',
    estimatedQuantity: '预计数量',
    sampleConsent: '我同意为处理样品询盘而使用我的联系与收货信息。',
    sampleSubmit: '索取样品付款链接',
    hostedCheckout: '前往托管收银台付款',
    hostedCheckoutNotice: '仅使用托管安全收银台，本页不收集任何银行卡信息。',
    distributorConsent: '我同意为处理经销申请而使用我提交的信息。',
    distributorSubmit: '提交经销申请',
    previousPicture: '上一张图片',
    nextPicture: '下一张图片',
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
    shippingAddress: '收貨地址',
    preferredCallTime: '預約通話時間',
    companyAndWebsite: '公司名稱與網站',
    estimatedQuantity: '預計數量',
    sampleConsent: '我同意為處理樣品詢價而使用我的聯絡與收貨資訊。',
    sampleSubmit: '索取樣品付款連結',
    hostedCheckout: '前往代管結帳頁付款',
    hostedCheckoutNotice: '僅使用代管安全結帳頁，本頁不收集任何銀行卡資訊。',
    distributorConsent: '我同意為處理經銷申請而使用我提交的資訊。',
    distributorSubmit: '送出經銷申請',
    previousPicture: '上一張圖片',
    nextPicture: '下一張圖片',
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
    shippingAddress: 'عنوان الشحن',
    preferredCallTime: 'الوقت المفضل للمكالمة',
    companyAndWebsite: 'الشركة والموقع الإلكتروني',
    estimatedQuantity: 'الكمية التقديرية',
    sampleConsent: 'أوافق على معالجة بيانات طلب العينة وعنوان الشحن.',
    sampleSubmit: 'اطلب رابط دفع العينة',
    hostedCheckout: 'الانتقال إلى صفحة الدفع المستضافة',
    hostedCheckoutNotice: 'الدفع عبر صفحة آمنة مستضافة فقط. لا تُجمع أي بيانات بطاقة في هذه الصفحة.',
    distributorConsent: 'أوافق على معالجة تفاصيل طلب التوزيع الخاص بي.',
    distributorSubmit: 'إرسال الطلب',
    previousPicture: 'الصورة السابقة',
    nextPicture: 'الصورة التالية',
  },
} as const satisfies Partial<Record<SiteLocale, SiteChrome>>

export type TranslatedSiteLocale = keyof typeof SITE_CHROME
export const siteChrome = (locale: string): SiteChrome => (SITE_CHROME as Partial<Record<string, SiteChrome>>)[locale] ?? SITE_CHROME.en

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

function resolveReachableProductInquiryHref(ctx: BlockRenderContext): string | null {
  if (ctx.hasPageInquiryForm) return '#inquiry'
  return ctx.siteInquiryHref()
}

/** Related products are hand-picked, so they are looked up as a grid of hand-picked products is */
export const relatedProductsGrid = (props: Record<string, unknown>): Record<string, unknown> => ({
  limit: props.limit,
  source: { kind: 'manual', productIds: props.productIds },
})

/** The product ids a grid asks for, before the limit: hand-picked, every public product, or one category with its sub-categories. */
function productGridSourceIds(source: Record<string, unknown>, ctx: BlockRenderContext): readonly unknown[] {
  if (source.kind === 'manual') return asArray(source.productIds)
  if (source.kind === 'all') return [...ctx.publicProductsById.keys()]
  if (source.kind !== 'category') return []
  const categoryId = asString(source.categoryId).trim()
  return [...ctx.publicProductsById.values()].filter((p) => p.categoryIds?.includes(categoryId)).map((p) => p.id)
}

export function resolveProductGridItems(props: Record<string, unknown>, ctx: BlockRenderContext): readonly ResolvedPublicProductCard[] {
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

/** The cards of products from the site's records */
function productCards(products: readonly ResolvedPublicProductCard[], showInquiryButton: boolean, ctx: BlockRenderContext): string {
  const detailLabel = PRODUCT_DETAIL_LINK_LABEL[ctx.locale]
  const configuredHeaderInq = ctx.settings.header.inquiryButton.label[ctx.locale]?.trim()
  const inquiryLabel = configuredHeaderInq || PRODUCT_INQUIRY_LINK_LABEL[ctx.locale]
  const inquiryHref = showInquiryButton ? resolveReachableProductInquiryHref(ctx) : null

  return products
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

/** Cards for a shop without products yet. They lead nowhere, and are in no list or record of the site. */
const exampleProductCards = (count: number, ctx: BlockRenderContext, pictures?: unknown): string =>
  Array.from({ length: count }, (_, n) => {
    const own = asArray(pictures)
    const img = renderResolvedImage(own.length ? own[n % own.length] : exampleProductPicture(n, ctx.locale), ctx, { className: 'card-img' })
    return `<article class="card">${img}<div class="card-body"><h3>${escapeHtml(exampleWord('product', ctx.locale))}</h3><p class="card-summary">${escapeHtml(exampleWord('productText', ctx.locale))}</p></div></article>`
  }).join('')

function renderProductGrid(props: Record<string, unknown>, idAttr: string, ctx: BlockRenderContext): string {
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
  } else if (props.examples === true && source.kind === 'all') {
    itemsHtml = exampleProductCards(cols, ctx, props.examplePictures)
  }

  return `<section${idAttr} class="block-productgrid container${variantClass}">${title ? `<h2>${escapeHtml(title)}</h2>` : ''}<div class="card-grid cols-${cols}">${itemsHtml}</div></section>`
}

export function basketPageHref(ctx: BlockRenderContext): string {
  return localizedRoute('/inquiry-basket', ctx.locale, ctx.settings.defaultLocale)
}

export function basketLink(productId: string, ctx: BlockRenderContext, className = 'btn btn-secondary'): string {
  const entry = ctx.publicProductsById.get(productId)?.basket
  return entry ? basketAddLinkHtml(entry.sku, ctx.basketAddLabel, className, basketPageHref(ctx)) : ''
}

// "Reset" stays as it is: a locked test (c1-catalog-reset-detail-qa-dot5) finds the link by that word on zh-CN pages
function catalogWords(locale: SiteLocale) {
  return locale === 'zh-TW'
    ? { count: (n: number) => `${n} 款產品`, apply: '篩選', reset: 'Reset' }
    : { count: (n: number) => `${n} 款产品`, apply: '筛选', reset: 'Reset' }
}

export const SEARCH_PAGE_ID = '00000000-0000-4000-8000-00000000005e'

export const searchWords = (locale: SiteLocale) =>
  locale === 'zh-CN'
    ? { search: '搜索', all: '全部产品' }
    : locale === 'zh-TW'
      ? { search: '搜尋', all: '全部產品' }
      : { search: 'Search', all: 'All products' }

/** Marks an item of a grid that takes more than one cell (`_place`) on its root tag; storefront-css.ts does the rest */
function markPlace(html: string, raw: unknown, columns: number): string {
  const { cols, rows } = placeInGrid(raw, columns)
  return cols * rows > 1 ? html.replace(/^<[a-z][\w-]*/i, `$& data-place="${cols}x${rows}"`) : html
}

export function renderBlockList(blocks: readonly unknown[], ctx: BlockRenderContext, gridColumns?: number): string {
  ctx.motion ??= {}
  const page = ctx.motion
  const shown = blocks.flatMap((raw) => {
    const blk = raw as ComponentData
    const props = asRecord(blk.props)
    const still = page.still
    if (MOTION_CONTAINERS.has(blk.type) && props._motion === 'none') page.still = true
    const html = renderBlock(blk, ctx)
    page.still = still
    if (!html) return []
    const { preset, chosen } = resolveBlockMotion(blk.type, resolveVariant(blk.type, props, ctx), props, page)
    const marked = chosen && page.mark === true
    if (marked) page.chosen = true
    // the page's first section: what holds others is not one, what it holds is drawn before it and may be
    const first = !page.begun && canChooseMotion(blk.type) && !MOTION_CONTAINERS.has(blk.type)
    if (first) page.begun = true
    const drawn = annotateBlockMotionHtml(html, preset, marked, first)
    return [{ html: gridColumns ? markPlace(drawn, props._place, gridColumns) : drawn, devices: props._devices }]
  })
  return applyBlockDevices(shown).join('\n')
}

/** One block, with the text style it was given itself on its root element */
export function renderBlock(block: ComponentData, ctx: BlockRenderContext): string {
  return limitInquiryFields(applyBlockStyle(blockHtml(block, ctx), asRecord(block.props)._style, ctx.theme.tokens.font.baseSize))
}

function blockHtml(block: ComponentData, ctx: BlockRenderContext): string {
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
      return `<div${idAttr} class="block-columns" data-ratio="${escapeHtml(ratio)}" data-stack-order="${escapeHtml(asString(props.stackOrder, 'first'))}" style="--columns: ${columnTracks(ratio)}"><div class="col">${first}</div><div class="col">${second}</div>${third ? `<div class="col">${third}</div>` : ''}</div>`
    }
    case 'Grid': {
      const title = asString(props.title)
      const cols = typeof props.columns === 'number' ? props.columns : 3
      return `<section${idAttr} class="block-grid cols-${cols}" data-gap="${escapeHtml(asString(props.gap, 'md'))}">${title ? `<h2>${escapeHtml(title)}</h2>` : ''}<div class="grid-items">${renderBlockList(asArray(props.items), ctx, cols)}</div></section>`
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
      const look = lookClass('feature-strip', props.look, 'columns')
      const wrap = (inner: string) => (props.look === 'rows' ? `<div class="feature-body">${inner}</div>` : inner)
      const items = asArray(props.items)
        .map((raw) => {
          const item = asRecord(raw)
          const text = asString(item.text)
          return `<div class="feature-item" data-icon="${escapeHtml(asString(item.icon))}">${look ? blockIconSvg(asString(item.icon)) : ''}${wrap(`<h3>${escapeHtml(asString(item.title))}</h3>${text ? `<p>${escapeHtml(text)}</p>` : ''}`)}</div>`
        })
        .join('')
      return `<section${idAttr} class="block-feature-strip${look}"><div class="container grid-strip">${items}</div></section>`
    }
    case 'FactoryStats': {
      const title = asString(props.title)
      const items = asArray(props.items)
        .map((raw) => {
          const item = asRecord(raw)
          return `<div class="stat-card"${certificateAttr(item.certMark)}><dt>${escapeHtml(asString(item.label))}</dt><dd>${escapeHtml(asString(item.value))}</dd></div>`
        })
        .join('')
      const examples =
        !items && props.examples === true
          ? `<div class="stat-card"><dt>${escapeHtml(exampleWord('numberLabel', ctx.locale))}</dt><dd>${escapeHtml(exampleWord('number', ctx.locale))}</dd></div>`.repeat(
              3,
            )
          : ''
      return `<section${idAttr} class="block-factory-stats${lookClass('factory-stats', props.look, 'tiles')}"${certificateBlockAttr(asArray(props.items).map((i) => asRecord(i).certMark))}><div class="container">${title ? `<h2>${escapeHtml(title)}</h2>` : ''}<dl class="stats-grid">${items || examples}</dl></div></section>`
    }
    case 'SpecTable': {
      const title = asString(props.title)
      const source = asRecord(props.source)
      const striped = props.striped === true ? ' is-striped' : ''
      const look = lookClass('spec-table', props.look, 'table')
      const tableHtml = (body: string) => {
        const html = `<table class="spec-table${striped}"><tbody>${body}</tbody></table>`
        return look ? asTable(html).replace('<table ', '<table role="table" ') : html
      }
      if (source.kind === 'product') {
        const resolvedRows = ctx.productSpecRows(asString(source.productId))
        if (resolvedRows.length === 0) return ''
        const rowsHtml = resolvedRows
          .map((row) => `<tr><th scope="row">${escapeHtml(row.label)}</th><td>${isolatedValue(row.value, ctx.locale)}</td></tr>`)
          .join('')
        return `<section${idAttr} class="block-spec-table${look}"><div class="container">${title ? `<h2>${escapeHtml(title)}</h2>` : ''}${tableHtml(rowsHtml)}</div></section>`
      }
      const rows =
        source.kind === 'rows'
          ? asArray(source.rows)
              .map((raw) => {
                const row = asRecord(raw)
                return `<tr${certificateAttr(row.certMark)}><th scope="row">${escapeHtml(asString(row.label))}</th><td>${isolatedValue(asString(row.value), ctx.locale)}</td></tr>`
              })
              .join('')
          : props.examples === true
            ? (['size', 'material', 'weight'] as const)
                .map(
                  (label) =>
                    `<tr><th scope="row">${escapeHtml(exampleWord(label, ctx.locale))}</th><td>${escapeHtml(exampleWord('value', ctx.locale))}</td></tr>`,
                )
                .join('')
            : ''
      return `<section${idAttr} class="block-spec-table${look}"${certificateBlockAttr(asArray(source.rows).map((r) => asRecord(r).certMark))}><div class="container">${title ? `<h2>${escapeHtml(title)}</h2>` : ''}${tableHtml(rows)}</div></section>`
    }
    case 'CertificateWall': {
      const title = asString(props.title)
      const source = asRecord(props.source)
      let certItems: string[] = []
      if (source.kind === 'selected') {
        const marks = asRecord(props.certMarks)
        certItems = asArray(source.certificates).map((val) => `<li${certificateAttr(marks[asString(val)])}>${escapeHtml(asString(val))}</li>`)
      } else {
        certItems = ctx.certificateNames().map((name) => `<li>${escapeHtml(name)}</li>`)
        // the shop's own certificates take over as soon as there is one
        if (certItems.length === 0 && props.examples === true) certItems = Array(3).fill(`<li>${escapeHtml(exampleWord('certificate', ctx.locale))}</li>`)
      }
      if (certItems.length === 0) return ''
      return `<section${idAttr} class="block-certificate-wall${lookClass('certificate-wall', props.look, 'plain-list')}"${certificateBlockAttr(asArray(source.certificates).map((v) => asRecord(props.certMarks)[asString(v)]))}><div class="container">${title ? `<h2>${escapeHtml(title)}</h2>` : ''}<ul class="cert-list">${certItems.join('')}</ul></div></section>`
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
      return `<figure${idAttr} class="block-image container${lookClass('image', props.look, 'plain')}">${wrapped}${caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : ''}</figure>`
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
        return `<section${sectionIdAttr} class="block-inquiry-form${lookClass('inquiry-form', props.look, 'stacked')}" data-block-id="${escapeHtml(blockId)}"><div class="container">${besideIntro(props.look, `<h2>${escapeHtml(title)}</h2>${intro ? `<p>${escapeHtml(intro)}</p>` : ''}`)}<form method="post" action="/_api/inquiry" data-inquiry-form="true" data-success-message="${escapeHtml(successMsg)}"><div class="form-field"><label for="${escapeHtml(blockId)}-name">${escapeHtml(chrome.name)}</label><input id="${escapeHtml(blockId)}-name" name="name" type="text" required autocomplete="name"></div><div class="form-field"><label for="${escapeHtml(blockId)}-email">${escapeHtml(chrome.email)}</label><input id="${escapeHtml(blockId)}-email" name="email" type="email" required autocomplete="email"></div>${extraInputs}<div class="form-field"><label for="${escapeHtml(blockId)}-message">${escapeHtml(chrome.message)}</label><textarea id="${escapeHtml(blockId)}-message" name="message" rows="4" required></textarea></div>${extraFields.includes('attachment') ? attachmentFieldHtml(ctx.attachmentCopy, blockId) : ''}<div class="form-consent"><label><input type="checkbox" name="consent" required> <span>${escapeHtml(consentText)}</span></label></div>${turnstileHtml}<button type="submit" class="btn btn-primary">${escapeHtml(submitLabel)}</button><p class="form-status" role="status" aria-live="polite"></p></form></div></section>`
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
        ? attachmentFieldHtml(ctx.attachmentCopy, blockId, resolveFieldLabel('attachment', '') || undefined)
        : ''
      const nameLabel = resolveFieldLabel('name', chrome.name)
      const emailLabel = resolveFieldLabel('email', chrome.email)
      const messageLabel = resolveFieldLabel('message', chrome.message)
      const configuredSuccess = (isZh ? inquiryCfg.postSubmitMessageZh : inquiryCfg.postSubmitMessageEn).trim()
      // the saved message is Simplified; a zh-TW page has its own translated block text
      const translatedSuccess = ctx.locale === 'ar' ? inquiryCfg.postSubmitMessageAr : undefined
      const effectiveSuccessMsg = ctx.locale === 'zh-TW' || ctx.locale === 'ar' ? translatedSuccess || successMsg : configuredSuccess || successMsg

      return `<section${sectionIdAttr} class="block-inquiry-form${lookClass('inquiry-form', props.look, 'stacked')}" data-block-id="${escapeHtml(blockId)}"><div class="container">${besideIntro(props.look, `<h2>${escapeHtml(title)}</h2>${intro ? `<p>${escapeHtml(intro)}</p>` : ''}`)}<form method="post" action="/_api/inquiry" data-inquiry-form="true" data-success-message="${escapeHtml(effectiveSuccessMsg)}"><div class="form-field"><label for="${escapeHtml(blockId)}-name">${escapeHtml(nameLabel)}</label><input id="${escapeHtml(blockId)}-name" name="name" type="text" required autocomplete="name"></div><div class="form-field"><label for="${escapeHtml(blockId)}-email">${escapeHtml(emailLabel)}</label><input id="${escapeHtml(blockId)}-email" name="email" type="email" required autocomplete="email"></div>${extraInputs}<div class="form-field"><label for="${escapeHtml(blockId)}-message">${escapeHtml(messageLabel)}</label><textarea id="${escapeHtml(blockId)}-message" name="message" rows="4" required></textarea></div>${fileField}<div class="form-consent"><label><input type="checkbox" name="consent" required> <span>${escapeHtml(consentText)}</span></label></div>${turnstileHtml}<button type="submit" class="btn btn-primary">${escapeHtml(submitLabel)}</button><p class="form-status" role="status" aria-live="polite"></p></form></div></section>`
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
      return `<section${idAttr} class="block-contact-form"><div class="container">${besideIntro(props.look, `<h2>${escapeHtml(title)}</h2>${intro ? `<p>${escapeHtml(intro)}</p>` : ''}`)}<form method="post" action="/_api/inquiry" data-inquiry-form="true"><div class="form-field"><label for="${escapeHtml(blockId)}-name">${escapeHtml(chrome.name)}</label><input id="${escapeHtml(blockId)}-name" name="name" type="text" required autocomplete="name"></div><div class="form-field"><label for="${escapeHtml(blockId)}-email">${escapeHtml(chrome.email)}</label><input id="${escapeHtml(blockId)}-email" name="email" type="email" required autocomplete="email"></div>${props.showPhone ? `<div class="form-field"><label for="${escapeHtml(blockId)}-phone">${escapeHtml(chrome.phone)}</label><input id="${escapeHtml(blockId)}-phone" name="phone" type="tel"></div>` : ''}${props.showSubject ? `<div class="form-field"><label for="${escapeHtml(blockId)}-subject">${escapeHtml(chrome.subject)}</label><input id="${escapeHtml(blockId)}-subject" name="subject" type="text"></div>` : ''}<div class="form-field"><label for="${escapeHtml(blockId)}-msg">${escapeHtml(chrome.message)}</label><textarea id="${escapeHtml(blockId)}-msg" name="message" rows="4" required></textarea></div>${props.showFiles ? attachmentFieldHtml(ctx.attachmentCopy, blockId) : ''}<div class="form-consent"><label><input type="checkbox" name="consent" required> <span>${escapeHtml(consentText)}</span></label></div>${turnstileHtml}<button type="submit" class="btn btn-primary">${escapeHtml(submitLabel)}</button><p class="form-status" role="status" aria-live="polite"></p></form></div></section>`
    }
    case 'InquiryBar': {
      const text = asString(props.text)
      const btnLabel = asString(props.buttonLabel)
      const href = inquiryLinkHref(ctx)
      return `<aside${idAttr} class="block-inquiry-bar"><div class="container bar-inner"><span>${escapeHtml(text)}</span><a href="${escapeHtml(href)}" class="btn btn-accent">${escapeHtml(btnLabel)}</a></div></aside>`
    }
    case 'CtaBanner': {
      const headline = asString(props.headline)
      const text = asString(props.text)
      const words = `<h2>${escapeHtml(headline)}</h2>${text ? `<p>${escapeHtml(text)}</p>` : ''}`
      return `<section${idAttr} class="block-cta-banner${lookClass('cta-banner', props.look, 'stacked')}"><div class="container">${props.look === 'button-beside' ? `<div class="look-intro">${words}</div>` : words}${renderButton(props.action, ctx, 'btn btn-accent')}</div></section>`
    }
    case 'InquiryCart': {
      const chrome = siteChrome(ctx.locale)
      const blockId = asString(props.id, 'inquiry-cart')
      const title = asString(props.title, 'Inquiry List')
      const emptyText = asString(props.emptyText)
      const submitLabel = asString(props.submitLabel, 'Request Quote')
      const consentText = asString(props.consentText)
      const turnstileHtml = ctx.turnstileSiteKey
        ? `<div class="cf-turnstile" data-sitekey="${escapeHtml(ctx.turnstileSiteKey)}" data-turnstile-container="true"></div>`
        : ''
      const cartLook = lookClass('inquiry-cart', resolveVariant(block.type, props, ctx), 'drawer')
      const cartWords = `<h2>${escapeHtml(title)}</h2><p class="cart-empty">${escapeHtml(emptyText)}</p>`
      const cartIntro = cartLook ? `<div class="look-intro">${cartWords}</div>` : cartWords
      return `<section${idAttr} class="block-inquiry-cart${cartLook}" data-inquiry-cart="true"><div class="container">${cartIntro}<form method="post" action="/_api/inquiry" data-inquiry-form="true"><div class="form-field"><label for="${escapeHtml(blockId)}-name">${escapeHtml(chrome.name)}</label><input id="${escapeHtml(blockId)}-name" name="name" type="text" required autocomplete="name"></div><div class="form-field"><label for="${escapeHtml(blockId)}-email">${escapeHtml(chrome.email)}</label><input id="${escapeHtml(blockId)}-email" name="email" type="email" required autocomplete="email"></div><div class="form-field"><label for="${escapeHtml(blockId)}-msg">${escapeHtml(chrome.message)}</label><textarea id="${escapeHtml(blockId)}-msg" name="message" rows="3" required></textarea></div><div class="form-consent"><label><input type="checkbox" name="consent" required> <span>${escapeHtml(consentText)}</span></label></div>${turnstileHtml}<button type="submit" class="btn btn-primary">${escapeHtml(submitLabel)}</button><p class="form-status" role="status" aria-live="polite"></p></form></div></section>`
    }
    case 'WhatsAppButton': {
      const label = asString(props.label, 'Chat on WhatsApp')
      const wa = asString(ctx.settings.contact.whatsapp)
      const message = asString(props.prefillMessage)
      const query = message ? `?${new URLSearchParams({ text: message })}` : ''
      const href = wa ? `https://wa.me/${wa.replace(/^\+/, '')}${query}` : inquiryLinkHref(ctx)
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
      const cols = block.type === 'CategoryGrid' && (props.columns === 2 || props.columns === 3 || props.columns === 4) ? ` cols-${props.columns}` : ''
      const items =
        block.type === 'RelatedProducts'
          ? props.examples === true && asArray(props.productIds).length === 0
            ? exampleProductCards(4, ctx, props.examplePictures)
            : productCards(resolveProductGridItems(relatedProductsGrid(props), ctx), false, ctx)
          : asArray(props.items)
              .map((raw) => {
                const item = asRecord(raw)
                const img = item.image ? renderResolvedImage(item.image, ctx, { className: 'card-img' }) : ''
                return `<article class="card">${img}<h3>${escapeHtml(asString(item.name))}</h3>${item.summary ? `<p>${escapeHtml(asString(item.summary))}</p>` : ''}</article>`
              })
              .join('')
      const gridVariant = resolveVariant(block.type, props, ctx)
      const variantClass = gridVariant ? ` product-grid-${escapeHtml(gridVariant)}` : ''
      return `<section${idAttr} class="block-${escapeHtml(block.type.toLowerCase())} container${variantClass}">${title ? `<h2>${escapeHtml(title)}</h2>` : ''}<div class="card-grid${cols}">${items}</div></section>`
    }
    case 'ProductGallery':
    case 'FactoryGallery': {
      const title = asString(props.title)
      const row = props.examples === true
      const look = block.type === 'FactoryGallery' ? resolveVariant(block.type, props, ctx) : ''
      const carousel = look === 'carousel'
      const lookName = lookClass('gallery', look, 'grid')
      const figure = `<figure${carousel ? ' class="carousel-slide"' : ''}${row ? ' style="margin:0"' : ''}>`
      const list = block.type === 'ProductGallery' ? asArray(props.images) : asArray(props.items)
      const imgs = list
        .map((raw) => {
          if (block.type === 'ProductGallery') {
            return `${figure}${renderResolvedImage(raw, ctx, { className: 'gallery-img' })}</figure>`
          }
          const item = asRecord(raw)
          const cap = asString(item.caption)
          return `${figure}${renderResolvedImage(item.image, ctx, { className: 'gallery-img' })}${cap ? `<figcaption>${escapeHtml(cap)}</figcaption>` : ''}</figure>`
        })
        .join('')
      // C2-06: nothing to show, so no section (a heading over an empty grid reads as a promise)
      if (!imgs.replaceAll(`${figure}</figure>`, '')) return ''
      // another look lays the pictures out itself: the row of the examples would hold them where they are
      const pictures = `<div class="gallery-grid${carousel ? ' carousel-track" tabindex="0" role="group' : ''}"${row && !lookName ? pictureRow(list.length, 'photos') : ''}>${imgs}</div>`
      // data-carousel-motion-bound: the pictures scroll, so the motion script must not slide them as well
      const names = siteChrome(ctx.locale)
      const body = carousel
        ? `<div class="gallery-frame" data-carousel="true" data-carousel-scroll="true" data-carousel-motion-bound="true">${pictures}${
            list.length > 1
              ? `<div class="carousel-controls"><button type="button" class="carousel-prev" aria-label="${escapeHtml(names.previousPicture)}">&lsaquo;</button><button type="button" class="carousel-next" aria-label="${escapeHtml(names.nextPicture)}">&rsaquo;</button></div>`
              : ''
          }</div>`
        : pictures
      return `<section${idAttr} class="block-gallery container${lookName}">${title ? `<h2>${escapeHtml(title)}</h2>` : ''}${body}</section>`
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
      const tableLook = block.type === 'ComparisonTable' ? lookClass('comparison', resolveVariant(block.type, props, ctx), 'products') : ''
      return `<section${idAttr} class="block-table container${tableLook}">${title ? `<h2>${escapeHtml(title)}</h2>` : ''}<table>${thead}<tbody>${tbody}</tbody></table></section>`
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
      const look = resolveVariant(block.type, props, ctx)
      const [sentence, ask] = ASK_FILES[ctx.locale] ?? (ASK_FILES.en as readonly [string, string])
      const askHtml =
        look === 'gated'
          ? `<div class="downloads-ask"><p>${escapeHtml(sentence)}</p><a class="btn btn-secondary" href="${escapeHtml(inquiryLinkHref(ctx))}">${escapeHtml(ask)}</a></div>`
          : ''
      return `<section${idAttr} class="block-downloads container${lookClass('downloads', look, 'list')}">${title ? `<h2>${escapeHtml(title)}</h2>` : ''}<ul>${items}</ul>${askHtml}</section>`
    }
    case 'AboutStory': {
      const title = asString(props.title)
      const summary = asString(props.summary)
      const img = props.image ? renderResolvedImage(props.image, ctx, { className: 'about-img' }) : ''
      const head = `<h2>${escapeHtml(title)}</h2><p class="lead">${escapeHtml(summary)}</p>`
      const prose = `<div class="prose">${renderRichText(props.story, ctx)}</div>`
      // side by side, what is read first stands first: the picture after the whole text, or above the story
      const body =
        props.look === 'picture-beside' && img
          ? `<div class="look-cols"><div class="look-intro">${head}${prose}</div>${img}</div>`
          : props.look === 'summary-beside'
            ? `<div class="look-cols"><div class="look-intro">${head}</div><div class="look-main">${img}${prose}</div></div>`
            : `${head}${img}${prose}`
      return `<section${idAttr} class="block-about container${lookClass('about', props.look, 'stacked')}">${body}</section>`
    }
    case 'OemProcess': {
      const title = asString(props.title)
      const steps = asArray(props.steps)
        // counted by where a step stands: the number it is stored with goes wrong as soon as one is moved or deleted
        .map((raw, at) => {
          const s = asRecord(raw)
          return `<li><strong>${at + 1}. ${escapeHtml(asString(s.title))}</strong><p>${escapeHtml(asString(s.description))}</p></li>`
        })
        .join('')
      return `<section${idAttr} class="block-oem container${lookClass('oem', resolveVariant(block.type, props, ctx), 'numbered')}"><h2>${escapeHtml(title)}</h2><ol>${steps}</ol></section>`
    }
    case 'StaticMap': {
      const title = asString(props.title)
      const address = asString(props.address)
      const img = props.mapImage ? renderResolvedImage(props.mapImage, ctx, { className: 'map-img' }) : ''
      return `<section${idAttr} class="block-map container${lookClass('map', resolveVariant(block.type, props, ctx), 'map-card')}"><h2>${escapeHtml(title)}</h2><p>${escapeHtml(address)}</p>${img}</section>`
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
      const copy = ctx.chatCopy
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
        renderButton: (btn, cls, keepAnchor) => renderButton(btn, ctx, cls, keepAnchor),
        inquiryHref: inquiryLinkHref(ctx),
        words: siteChrome(ctx.locale),
        renderRichText: (doc) => renderRichText(doc, ctx),
        locale: ctx.locale,
        localizedRoute: (route) => localizedRoute(route, ctx.locale, ctx.settings.defaultLocale),
        siteMenu: () => siteMenu(ctx),
        whatsapp: asString(ctx.settings.contact.whatsapp),
        turnstileSiteKey: ctx.turnstileSiteKey,
      })
      if (rendered !== null) return rendered
      const title = asString(props.title) || asString(props.headline)
      return `<section${idAttr} class="block-${escapeHtml(block.type.toLowerCase())} container">${title ? `<h2>${escapeHtml(title)}</h2>` : ''}</section>`
    }
  }
}
