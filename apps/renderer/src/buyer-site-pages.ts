// P0-2：将 11 套买家页面模板（B05–B12、P01–P05）接入静态站点发布产物。
// 不修改 buyer-pages-templates.ts 模板源；在编译期按语言生成路由页、外置内联脚本为同源哈希 JS、
// 本地化站内链接并移除指向不存在路由的导航项与语言胶囊、处理路由冲突与 sitemap/robots/canonical。

import { createHash } from 'node:crypto'
import { AppError, type SiteLocale } from '@platform/core'
import { applyOverrides, contrastRatio, type SiteSettings, type Theme } from '@platform/sitespec'
import type { BasketCatalogEntry } from './buyer-basket-add.ts'
import {
  type AntiFraudBankVerifyPageInput,
  type BuyerPageShellOptions,
  type BuyerQuotePiPageInput,
  type CatalogSearchPageInput,
  type FactoryCapabilitiesPageInput,
  type InquiryBasketPageInput,
  type MilestoneCheckoutPageInput,
  type OemOdmEngineeringPageInput,
  type PaymentOutcomeReceiptPageInput,
  type PrivacyCookieDsarPageInput,
  renderAntiFraudBankVerifyPage,
  renderBuyerQuotePiPage,
  renderFactoryCapabilitiesPage,
  renderInquiryBasketPage,
  renderMilestoneCheckoutPage,
  renderNotFoundOrSuspendedPage,
  renderOemOdmEngineeringPage,
  renderPaymentOutcomeReceiptPage,
  renderPrivacyCookieDsarPage,
  renderProductCatalogSearchPage,
  renderTechnicalDownloadsFaqPage,
  type TechnicalDownloadsFaqPageInput,
} from './buyer-pages-templates.ts'
import { type BuyerQuoteCheckoutEntryConfig, renderBuyerLiveQuoteEntryPage } from './buyer-quote-live-entry.ts'
import type { BuyerThemePresetId } from './buyer-site-themes.ts'
import type { RenderAssetMeta } from './types.ts'
import { statedDownloadsFaq } from './unfilled-examples.ts'

export interface BuyerPublicFileEntry {
  readonly content: string
  readonly contentType: string
}

export interface BuyerQuoteBundleInput {
  readonly token: string
  readonly quote: Omit<BuyerQuotePiPageInput, keyof BuyerPageShellOptions>
  readonly checkout?: Omit<MilestoneCheckoutPageInput, keyof BuyerPageShellOptions | 'verifyAccountHref'> & {
    readonly verifyAccountHref?: string
  }
  readonly bankVerify?: Omit<AntiFraudBankVerifyPageInput, keyof BuyerPageShellOptions | 'returnToCheckoutHref' | 'reportMismatchHref'> & {
    readonly returnToCheckoutHref?: string
    readonly reportMismatchHref?: string
  }
  readonly outcome?: Omit<PaymentOutcomeReceiptPageInput, keyof BuyerPageShellOptions>
}

export interface BuyerPagesCompileInput {
  readonly themePreset?: BuyerThemePresetId
  readonly brandName?: string
  readonly legalEntityName?: string
  readonly companyAddress?: string
  readonly contactEmail?: string
  readonly whatsappHref?: string
  readonly reportSiteHref?: string
  readonly publicFiles?: Readonly<Record<string, BuyerPublicFileEntry>>
  readonly basket?: Omit<InquiryBasketPageInput, keyof BuyerPageShellOptions>
  readonly catalog?: Omit<CatalogSearchPageInput, keyof BuyerPageShellOptions>
  readonly factory?: Omit<FactoryCapabilitiesPageInput, keyof BuyerPageShellOptions>
  readonly oemOdm?: Omit<OemOdmEngineeringPageInput, keyof BuyerPageShellOptions>
  readonly downloadsFaq?: Omit<TechnicalDownloadsFaqPageInput, keyof BuyerPageShellOptions>
  readonly privacyCenter?: Omit<PrivacyCookieDsarPageInput, keyof BuyerPageShellOptions>
  readonly quotes?: readonly BuyerQuoteBundleInput[]
  readonly quoteCheckoutEntry?: BuyerQuoteCheckoutEntryConfig
  /** 每个页面同一套主导航：站点自己的菜单，其后是本版生成的工厂 / 定制 / 下载页 */
  readonly siteNavigation?: boolean
  /** 平台固定的流程文案在其他语言下的版本（质检环节、打样流程），按语言覆盖 factory / oemOdm 里的同名字段 */
  /** Checked certificate records, for the editor's certificate block: the facts each stands behind and its wording */
  readonly certificateWall?: readonly {
    readonly factIds: readonly string[]
    /** what the page carries so that the storefront can drop the certificate when it ends */
    readonly mark?: string
    readonly names: Readonly<Partial<Record<SiteLocale, { readonly name: string; readonly number: string; readonly note: string }>>>
  }[]
  readonly localized?: Readonly<
    Partial<
      Record<
        SiteLocale,
        {
          qcStages?: FactoryCapabilitiesPageInput['qcStages']
          certifications?: FactoryCapabilitiesPageInput['certifications']
          certificationHolders?: CatalogSearchPageInput['certificationHolders']
          processSteps?: OemOdmEngineeringPageInput['processSteps']
        }
      >
    >
  >
}

export interface AppendBuyerTemplatePagesParams {
  readonly buyerPages: BuyerPagesCompileInput | undefined
  readonly assets?: ReadonlyMap<string, RenderAssetMeta>
  readonly settings: SiteSettings
  readonly theme: Theme
  readonly baseUrl: string
  readonly siteNoindex: boolean
  readonly files: Record<string, { readonly content: string; readonly contentType: string }>
  readonly sitemapRoutes: string[]
  /** per language, the products a buyer may put in the basket */
  readonly basketProducts?: ReadonlyMap<SiteLocale, readonly BasketCatalogEntry[]>
  /** per language, the menu the site pages show, links resolved */
  readonly siteNav?: ReadonlyMap<SiteLocale, readonly { readonly label: string; readonly href: string }[]>
}

/** Replaces the template's fixed menu with the one the site pages show. */
function applySiteNavigation(html: string, items: readonly { readonly label: string; readonly href: string }[], currentRoute: string): string {
  const current = normalizeRoutePath(currentRoute)
  const list = items.map((item) => {
    const mark = normalizeRoutePath(item.href) === current ? ' aria-current="page"' : ''
    return `<li><a href="${escapeHtml(item.href)}"${mark}>${escapeHtml(item.label)}</a></li>`
  })
  return html.replace(/<ul class="bt-nav-list">[\s\S]*?<\/ul>/, () => `<ul class="bt-nav-list">\n${list.join('\n')}\n</ul>`)
}

const QUOTE_TOKEN_RE = /^[A-Za-z0-9_-]{24,128}$/

function normalizePublicFilesRelPath(rawPath: string): string | null {
  if (typeof rawPath !== 'string' || rawPath.length === 0) return null
  if (/[?#\0\\]/.test(rawPath) || rawPath.endsWith('/')) return null
  const trimmed = rawPath.startsWith('/') ? rawPath.slice(1) : rawPath
  if (!trimmed.startsWith('files/') || trimmed.length <= 'files/'.length) return null
  const segments = trimmed.split('/')
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) return null
  return trimmed
}

function stageAndCollectPublicFiles(
  buyerPages: BuyerPagesCompileInput | undefined,
  assets: ReadonlyMap<string, RenderAssetMeta> | undefined,
  files: Record<string, { readonly content: string; readonly contentType: string }>,
): Set<string> {
  const availablePublicFiles = new Set<string>()
  if (buyerPages?.publicFiles) {
    for (const [rawKey, entry] of Object.entries(buyerPages.publicFiles)) {
      const rel = normalizePublicFilesRelPath(rawKey)
      if (!rel || !entry || typeof entry.content !== 'string' || typeof entry.contentType !== 'string' || entry.contentType.trim().length === 0) {
        throw new AppError('validation_failed', 'invalid public file entry: only explicit /files/* paths with content and contentType are allowed')
      }
      files[rel] = { content: entry.content, contentType: entry.contentType }
      availablePublicFiles.add(`/${rel}`)
    }
  }
  for (const existingKey of Object.keys(files)) {
    const rel = normalizePublicFilesRelPath(existingKey)
    if (rel) availablePublicFiles.add(`/${rel}`)
  }
  if (assets) {
    for (const meta of assets.values()) {
      const rel = normalizePublicFilesRelPath(meta.publicPath)
      if (rel) availablePublicFiles.add(`/${rel}`)
    }
  }
  return availablePublicFiles
}

function sha256Short(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex').slice(0, 12)
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

function localizedRoute(route: string, locale: SiteLocale, defaultLocale: SiteLocale): string {
  const clean = route.startsWith('/') ? route : `/${route}`
  if (locale === defaultLocale) return clean
  return clean === '/' ? `/${locale}` : `/${locale}${clean}`
}

function routeToHtmlFilePath(locRoute: string): string {
  const trimmed = locRoute.replace(/^\/+|\/+$/g, '')
  return trimmed.length === 0 ? 'index.html' : `${trimmed}/index.html`
}

function normalizeRoutePath(rawPath: string): string {
  const clean = rawPath.split(/[?#]/)[0] ?? '/'
  const trimmed = clean.replace(/^\/+|\/+$/g, '')
  return trimmed.length === 0 ? '/' : `/${trimmed}`
}

function inferThemePreset(theme: Theme, explicit?: BuyerThemePresetId): BuyerThemePresetId {
  if (explicit) return explicit
  if (theme.id.includes('industrial') || theme.id.includes('midnight')) return 'midnight-technical'
  if (theme.industry === 'small-appliance') return 'industrial-catalog'
  return 'warm-architectural'
}

function isDark(hex: string): boolean {
  const [r = 255, g = 255, b = 255] = (/^#(..)(..)(..)$/.exec(hex)?.slice(1) ?? []).map((v) => Number.parseInt(v, 16))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 128
}

/** The font stacks a site theme may name, on its own pages and on the generated ones. */
export const FONT_STACK: Record<string, string> = {
  system: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  inter: '"Inter", system-ui, -apple-system, sans-serif',
  'noto-sans': '"Noto Sans", system-ui, sans-serif',
  'noto-serif': '"Noto Serif", Georgia, serif',
  'source-sans': '"Source Sans 3", system-ui, sans-serif',
  'ibm-plex-sans': '"IBM Plex Sans", system-ui, sans-serif',
  manrope: '"Manrope", system-ui, sans-serif',
}

/** The site's colours, and the logo its own home page shows in place of the written name. */
/** The brand colour as small text: itself where it reads on every backdrop, else shaded toward the text colour until it does. */
function readableOn(colour: string, text: string, backdrops: readonly string[]): string {
  const channel = (hex: string, at: number) => Number.parseInt(hex.slice(at, at + 2), 16)
  for (let step = 0; step <= 10; step += 1) {
    const shade = `#${[1, 3, 5]
      .map((at) => Math.round(channel(colour, at) + ((channel(text, at) - channel(colour, at)) * step) / 10))
      .map((value) => value.toString(16).padStart(2, '0'))
      .join('')}`
    if (backdrops.every((backdrop) => contrastRatio(shade, backdrop) >= 4.5)) return step === 0 ? colour : shade
  }
  return text
}

function wearSiteLook(html: string, style: string, homeHtml: string | undefined, brandName: string): string {
  const styled = html.replace('</head>', () => `${style}\n</head>`)
  const logo = /<a class="brand-link"[^>]*>(<picture\b[\s\S]*?<\/picture>|<img\b[^>]*>)<\/a>/.exec(homeHtml ?? '')?.[1]
  if (!logo) return styled
  return styled.replace(/<a class="bt-brand"([^>]*)>[\s\S]*?<\/a>/, (_m, attrs: string) => {
    const name = /\salt=""/.test(logo) ? ` aria-label="${escapeHtml(brandName)}"` : ''
    return `<a class="bt-brand"${attrs}${name}>${logo}</a>`
  })
}

function inferBrandName(settings: SiteSettings, locale: SiteLocale, explicit?: string): string {
  if (explicit && explicit.trim().length > 0) return explicit
  const tpl = settings.seo.titleTemplate[locale] ?? settings.seo.titleTemplate[settings.defaultLocale] ?? ''
  const cleaned = tpl
    .replace(/%s/g, '')
    .replace(/^[\s·|—-]+|[\s·|—-]+$/g, '')
    .trim()
  return cleaned || 'Storefront'
}

function validateQuoteTokens(buyerPages: BuyerPagesCompileInput | undefined): void {
  if (!buyerPages?.quotes) return
  for (const item of buyerPages.quotes) {
    if (typeof item.token !== 'string' || !QUOTE_TOKEN_RE.test(item.token)) {
      throw new AppError('validation_failed', `invalid quote token: must be 24-128 URL-safe characters`)
    }
  }
}

interface PlannedBuyerRoute {
  readonly baseRoute: string
  readonly indexable: boolean
  readonly render: (locale: SiteLocale, shell: BuyerPageShellOptions, availableRoutes: ReadonlySet<string>) => string
}

function buildPlannedRoutes(
  buyerPages: BuyerPagesCompileInput | undefined,
  defaultLocale: SiteLocale,
  basketProducts?: ReadonlyMap<SiteLocale, readonly BasketCatalogEntry[]>,
): readonly PlannedBuyerRoute[] {
  const routes: PlannedBuyerRoute[] = []

  routes.push({
    baseRoute: '/inquiry-basket',
    indexable: false,
    render: (_locale, shell) =>
      renderInquiryBasketPage({
        ...shell,
        items: buyerPages?.basket?.items ?? [],
        // A site with a product list takes by address only what it offers
        catalog: buyerPages?.catalog ? (basketProducts?.get(_locale) ?? []) : undefined,
        attachments: buyerPages?.basket?.attachments,
        mode: buyerPages?.basket?.mode,
        receiptCode: buyerPages?.basket?.receiptCode,
        formAction: buyerPages?.basket?.formAction ?? '/_api/inquiry',
      }).html,
  })

  routes.push({
    baseRoute: '/_status/not-found',
    indexable: false,
    render: (locale, shell, availableRoutes) => {
      const homeHref = localizedRoute('/', locale, defaultLocale)
      const productsRoute = localizedRoute('/products', locale, defaultLocale)
      const catalogHref = availableRoutes.has(productsRoute) ? productsRoute : localizedRoute('/inquiry', locale, defaultLocale)
      return renderNotFoundOrSuspendedPage({
        ...shell,
        variant: 'not_found',
        homeHref,
        catalogHref,
      }).html
    },
  })

  routes.push({
    baseRoute: '/_status/suspended',
    indexable: false,
    render: (locale, shell) =>
      renderNotFoundOrSuspendedPage({
        ...shell,
        variant: 'suspended',
        homeHref: localizedRoute('/', locale, defaultLocale),
      }).html,
  })

  if (buyerPages?.catalog) {
    const catalog = buyerPages.catalog
    routes.push({
      baseRoute: '/products',
      indexable: true,
      render: (_locale, shell) =>
        renderProductCatalogSearchPage({
          ...shell,
          ...catalog,
          certificationHolders: buyerPages.localized?.[shell.locale]?.certificationHolders ?? catalog.certificationHolders,
        }).html,
    })
  }

  if (buyerPages?.factory) {
    const factory = buyerPages.factory
    routes.push({
      baseRoute: '/factory',
      indexable: true,
      render: (_locale, shell) =>
        renderFactoryCapabilitiesPage({
          ...shell,
          ...factory,
          qcStages: buyerPages.localized?.[shell.locale]?.qcStages ?? factory.qcStages,
          certifications: buyerPages.localized?.[shell.locale]?.certifications ?? factory.certifications,
        }).html,
    })
  }

  if (buyerPages?.oemOdm) {
    const oemOdm = buyerPages.oemOdm
    routes.push({
      baseRoute: '/oem-odm',
      indexable: true,
      render: (_locale, shell) =>
        renderOemOdmEngineeringPage({
          ...shell,
          ...oemOdm,
          processSteps: buyerPages.localized?.[shell.locale]?.processSteps ?? oemOdm.processSteps,
          formAction: oemOdm.formAction ?? '/_api/inquiry',
        }).html,
    })
  }

  const downloadsFaq = statedDownloadsFaq(buyerPages?.downloadsFaq)
  if (downloadsFaq) {
    routes.push({
      baseRoute: '/downloads',
      indexable: true,
      render: (_locale, shell) =>
        renderTechnicalDownloadsFaqPage({
          ...shell,
          ...downloadsFaq,
        }).html,
    })
  }

  if (buyerPages?.privacyCenter) {
    const privacyCenter = buyerPages.privacyCenter
    routes.push({
      baseRoute: '/privacy-center',
      indexable: true,
      render: (_locale, shell) =>
        renderPrivacyCookieDsarPage({
          ...shell,
          ...privacyCenter,
          dsarFormAction: privacyCenter.dsarFormAction ?? '/_api/dsar',
        }).html,
    })
  }

  for (const bundle of buyerPages?.quotes ?? []) {
    const baseQuoteRoute = `/quote/${bundle.token}`
    routes.push({
      baseRoute: baseQuoteRoute,
      indexable: false,
      render: (locale, shell) =>
        renderBuyerQuotePiPage({
          ...shell,
          ...bundle.quote,
          checkoutHref: bundle.quote.checkoutHref ?? (bundle.checkout ? localizedRoute(`${baseQuoteRoute}/checkout`, locale, defaultLocale) : '#checkout'),
          pdfHref: bundle.quote.pdfHref ?? '#pdf',
          revisionActionHref: bundle.quote.revisionActionHref ?? localizedRoute('/inquiry', locale, defaultLocale),
        }).html,
    })

    if (bundle.checkout) {
      const checkout = bundle.checkout
      routes.push({
        baseRoute: `${baseQuoteRoute}/checkout`,
        indexable: false,
        render: (locale, shell) =>
          renderMilestoneCheckoutPage({
            ...shell,
            ...checkout,
            verifyAccountHref:
              checkout.verifyAccountHref ?? (bundle.bankVerify ? localizedRoute(`${baseQuoteRoute}/verify-account`, locale, defaultLocale) : '#verify'),
            wireSlipUploadAction: checkout.wireSlipUploadAction ?? '/_api/payments/wire-slip',
          }).html,
      })
    }

    if (bundle.bankVerify) {
      const bankVerify = bundle.bankVerify
      routes.push({
        baseRoute: `${baseQuoteRoute}/verify-account`,
        indexable: false,
        render: (locale, shell) =>
          renderAntiFraudBankVerifyPage({
            ...shell,
            ...bankVerify,
            returnToCheckoutHref:
              bankVerify.returnToCheckoutHref ?? localizedRoute(bundle.checkout ? `${baseQuoteRoute}/checkout` : baseQuoteRoute, locale, defaultLocale),
            reportMismatchHref: bankVerify.reportMismatchHref ?? '/_api/report',
          }).html,
      })
    }

    if (bundle.outcome) {
      const outcome = bundle.outcome
      routes.push({
        baseRoute: `${baseQuoteRoute}/payment`,
        indexable: false,
        render: (locale, shell) =>
          renderPaymentOutcomeReceiptPage({
            ...shell,
            ...outcome,
            latestPiHref: outcome.latestPiHref ?? localizedRoute(baseQuoteRoute, locale, defaultLocale),
            contactSalesHref: outcome.contactSalesHref ?? localizedRoute('/inquiry', locale, defaultLocale),
          }).html,
      })
    }
  }

  if (buyerPages?.quoteCheckoutEntry?.enabled) {
    const entry = buyerPages.quoteCheckoutEntry
    routes.push({
      baseRoute: '/quote',
      indexable: false,
      render: (locale, shell, availableRoutes) => {
        const contactRoute = localizedRoute('/contact', locale, defaultLocale)
        const safeContactHref = availableRoutes.has(contactRoute) ? contactRoute : localizedRoute('/inquiry', locale, defaultLocale)
        return renderBuyerLiveQuoteEntryPage({
          ...shell,
          mode: 'quote',
          apiQuoteBasePath: entry.apiQuoteBasePath ?? '/_api/quote',
          wireSlipUploadAction: entry.wireSlipUploadAction ?? '/_api/payments/wire-slip',
          quoteRouteHref: localizedRoute('/quote', locale, defaultLocale),
          checkoutRouteHref: localizedRoute('/quote/checkout', locale, defaultLocale),
          safeContactHref,
        }).html
      },
    })
    routes.push({
      baseRoute: '/quote/checkout',
      indexable: false,
      render: (locale, shell, availableRoutes) => {
        const contactRoute = localizedRoute('/contact', locale, defaultLocale)
        const safeContactHref = availableRoutes.has(contactRoute) ? contactRoute : localizedRoute('/inquiry', locale, defaultLocale)
        return renderBuyerLiveQuoteEntryPage({
          ...shell,
          mode: 'checkout',
          apiQuoteBasePath: entry.apiQuoteBasePath ?? '/_api/quote',
          wireSlipUploadAction: entry.wireSlipUploadAction ?? '/_api/payments/wire-slip',
          quoteRouteHref: localizedRoute('/quote', locale, defaultLocale),
          checkoutRouteHref: localizedRoute('/quote/checkout', locale, defaultLocale),
          safeContactHref,
        }).html
      },
    })
  }

  return routes
}

function extractInlineScriptsToAssets(html: string, files: Record<string, { readonly content: string; readonly contentType: string }>): string {
  return html.replace(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/g, (full, attrs = '', body = '') => {
    if (/type="application\/ld\+json"/i.test(attrs) || /\ssrc="/i.test(attrs)) {
      return full
    }
    const trimmed = body.trim()
    if (trimmed.length === 0) return ''
    const jsPath = `assets/buyer.${sha256Short(trimmed)}.js`
    if (!files[jsPath]) {
      files[jsPath] = { content: trimmed, contentType: 'application/javascript; charset=utf-8' }
    }
    return `<script src="/${jsPath}" defer></script>`
  })
}

function hasLocalePrefix(path: string, locales: readonly SiteLocale[], defaultLocale: SiteLocale): boolean {
  for (const loc of locales) {
    if (loc === defaultLocale) continue
    if (path === `/${loc}` || path.startsWith(`/${loc}/`)) return true
  }
  return false
}

function localizeInternalHref(
  rawHref: string,
  locale: SiteLocale,
  defaultLocale: SiteLocale,
  locales: readonly SiteLocale[],
  availablePublicFiles: ReadonlySet<string>,
): { readonly href: string; readonly routePath: string; readonly isSpecial: boolean } {
  if (!rawHref.startsWith('/') || rawHref.startsWith('//')) {
    return { href: rawHref, routePath: rawHref, isSpecial: true }
  }
  const match = rawHref.match(/^([^?#]*)(.*)$/)
  const rawPath = match?.[1] ?? rawHref
  const suffix = match?.[2] ?? ''
  if (rawPath.startsWith('/_api/') || rawPath.startsWith('/assets/')) {
    return { href: rawHref, routePath: rawPath, isSpecial: true }
  }
  const normPath = normalizeRoutePath(rawPath)
  if (availablePublicFiles.has(normPath)) {
    return { href: `${normPath}${suffix}`, routePath: normPath, isSpecial: true }
  }
  const locPath = hasLocalePrefix(normPath, locales, defaultLocale) ? normPath : localizedRoute(normPath, locale, defaultLocale)
  return {
    href: `${locPath}${suffix}`,
    routePath: locPath,
    isSpecial: false,
  }
}

const BUYER_LANG_PILL_LABELS: Readonly<Partial<Record<SiteLocale, string>>> = {
  en: 'EN',
  'zh-CN': '简体',
  'zh-TW': '繁體',
  ar: 'العربية',
}

function rewriteBuyerPageLinks(
  html: string,
  locale: SiteLocale,
  baseRoute: string,
  settings: SiteSettings,
  availableRoutes: ReadonlySet<string>,
  availablePublicFiles: ReadonlySet<string>,
): string {
  const defaultLocale = settings.defaultLocale
  const locales = settings.locales
  const fallbackHref = localizedRoute('/inquiry', locale, defaultLocale)

  // 1. 清理主导航中指向不存在路由的 <li>
  let out = html.replace(/<ul class="bt-nav-list">([\s\S]*?)<\/ul>/, (_m, inner: string) => {
    const cleaned = inner.replace(/<li><a\b([^>]*)\bhref="([^"]*)"([^>]*)>([\s\S]*?)<\/a><\/li>\s*/g, (_li, pre, href, post, label) => {
      const resolved = localizeInternalHref(href, locale, defaultLocale, locales, availablePublicFiles)
      if (!resolved.isSpecial && !availableRoutes.has(resolved.routePath)) {
        return ''
      }
      return `<li><a${pre}href="${escapeHtml(resolved.href)}"${post}>${label}</a></li>\n`
    })
    return `<ul class="bt-nav-list">\n${cleaned}</ul>`
  })

  // 2. 清理页脚中指向不存在路由的链接，并将 #cookies / #dsar 对齐到同站同语已生成的 B11 /privacy-center 唯一锚点（C10-PRIVACY-PANEL）
  const privacyPolicyRoute = normalizeRoutePath(localizedRoute('/privacy', locale, defaultLocale))
  const privacyCenterRoute = normalizeRoutePath(localizedRoute('/privacy-center', locale, defaultLocale))
  const hasPrivacyCenter = availableRoutes.has(privacyCenterRoute)
  out = out.replace(/<div class="bt-footer-links">([\s\S]*?)<\/div>/, (_m, inner: string) => {
    const cleaned = inner.replace(/<a\b([^>]*)\bhref="([^"]*)"([^>]*)>([\s\S]*?)<\/a>\s*/g, (_a, pre, href, post, label) => {
      const resolved = localizeInternalHref(href, locale, defaultLocale, locales, availablePublicFiles)
      const hashIndex = resolved.href.indexOf('#')
      const anchorFragment = hashIndex >= 0 ? resolved.href.slice(hashIndex) : ''
      if (resolved.routePath === privacyPolicyRoute && (anchorFragment === '#cookies' || anchorFragment === '#dsar')) {
        if (!hasPrivacyCenter) {
          return ''
        }
        return `<a${pre}href="${escapeHtml(`${privacyCenterRoute}${anchorFragment}`)}"${post}>${label}</a>\n`
      }
      if (!resolved.isSpecial && !availableRoutes.has(resolved.routePath)) {
        return ''
      }
      return `<a${pre}href="${escapeHtml(resolved.href)}"${post}>${label}</a>\n`
    })
    return `<div class="bt-footer-links">\n${cleaned}</div>`
  })

  // 3. 重写其余所有普通站内链接：存在的按当前页语言加前缀，不存在的降级到同语言 /inquiry（避免死链）
  out = out.replace(/\bhref="(\/[^"]*)"/g, (_m, href: string) => {
    if (href.startsWith('//')) return `href="${href}"`
    const resolved = localizeInternalHref(href, locale, defaultLocale, locales, availablePublicFiles)
    if (resolved.isSpecial || availableRoutes.has(resolved.routePath)) {
      return `href="${escapeHtml(resolved.href)}"`
    }
    return `href="${escapeHtml(fallbackHref)}"`
  })

  // 4. 在普通站内链接重写之后恢复语言切换胶囊（C5-09）：
  // 严格按 settings.locales 与同版真实存在路由生成，不给无前缀默认语种误加当前页语言前缀，也不残留未开通语种胶囊
  out = out.replace(/<div class="bt-lang-switch"([^>]*)>[\s\S]*?<\/div>/, (_div, attrs: string) => {
    const pills: string[] = []
    for (const targetLocale of locales) {
      const targetRoute = normalizeRoutePath(localizedRoute(baseRoute, targetLocale, defaultLocale))
      if (!availableRoutes.has(targetRoute)) continue
      const currentAttr = targetLocale === locale ? ' aria-current="true"' : ''
      const pillLabel = BUYER_LANG_PILL_LABELS[targetLocale] ?? targetLocale.toUpperCase()
      pills.push(`<a class="bt-lang-pill" href="${escapeHtml(targetRoute)}"${currentAttr}>${escapeHtml(pillLabel)}</a>`)
    }
    return `<div class="bt-lang-switch"${attrs}>\n${pills.join('\n')}${pills.length > 0 ? '\n' : ''}</div>`
  })

  // 5. 若原本带 download 的链接因目标文件缺失降级为 /inquiry 或空锚点，剥离 download 属性，防止把缺失文件/网页伪装成文件下载
  const escapedFallback = escapeHtml(fallbackHref)
  out = out.replace(/<a\b([^>]*)>/g, (full, attrs: string) => {
    if (!/\sdownload(?:\s|=|$)/.test(attrs)) return full
    const hrefMatch = attrs.match(/\bhref="([^"]*)"/)
    const finalHref = hrefMatch?.[1] ?? ''
    if (finalHref === escapedFallback || finalHref === '#' || finalHref === '') {
      const cleanedAttrs = attrs.replace(/\s+download(?:="[^"]*")?(?=\s|$)/g, '')
      return `<a${cleanedAttrs}>`
    }
    return full
  })

  return out
}

function injectSeoMeta(params: {
  readonly html: string
  readonly canonicalUrl: string
  readonly pageNoindex: boolean
  readonly baseRoute: string
  readonly baseUrl: string
  readonly settings: SiteSettings
  readonly availableRoutes: ReadonlySet<string>
}): string {
  const robotsValue = params.pageNoindex ? 'noindex, nofollow' : 'index, follow'
  const headInsert: string[] = [`<meta name="robots" content="${robotsValue}">`, `<link rel="canonical" href="${escapeHtml(params.canonicalUrl)}">`]

  if (!params.pageNoindex) {
    const indexableLocales = params.settings.locales.filter((loc) =>
      params.availableRoutes.has(localizedRoute(params.baseRoute, loc, params.settings.defaultLocale)),
    )
    for (const loc of indexableLocales) {
      const altHref = `${params.baseUrl}${localizedRoute(params.baseRoute, loc, params.settings.defaultLocale)}`
      headInsert.push(`<link rel="alternate" hreflang="${escapeHtml(loc)}" href="${escapeHtml(altHref)}">`)
    }
    if (indexableLocales.includes(params.settings.defaultLocale)) {
      const xDefaultHref = `${params.baseUrl}${localizedRoute(params.baseRoute, params.settings.defaultLocale, params.settings.defaultLocale)}`
      headInsert.push(`<link rel="alternate" hreflang="x-default" href="${escapeHtml(xDefaultHref)}">`)
    }
  }

  const replacement = headInsert.join('\n')
  if (/<meta name="robots" content="[^"]*">/.test(params.html)) {
    return params.html.replace(/<meta name="robots" content="[^"]*">/, replacement)
  }
  return params.html.replace('</head>', `${replacement}\n</head>`)
}

export function appendBuyerTemplatePages(params: AppendBuyerTemplatePagesParams): void {
  const { buyerPages, assets, settings, theme, baseUrl, siteNoindex, files, sitemapRoutes } = params
  validateQuoteTokens(buyerPages)
  const availablePublicFiles = stageAndCollectPublicFiles(buyerPages, assets, files)

  const defaultLocale = settings.defaultLocale
  const plannedRoutes = buildPlannedRoutes(buyerPages, defaultLocale, params.basketProducts)

  // 收集已存在的站点路由与将要生成的买家页路由
  const availableRoutes = new Set<string>()
  for (const filePath of Object.keys(files)) {
    if (filePath === 'index.html') {
      availableRoutes.add('/')
    } else if (filePath.endsWith('/index.html')) {
      availableRoutes.add(`/${filePath.slice(0, -'/index.html'.length)}`)
    }
  }
  for (const planned of plannedRoutes) {
    for (const locale of settings.locales) {
      availableRoutes.add(localizedRoute(planned.baseRoute, locale, defaultLocale))
    }
  }

  // The generated pages wear the site's own colours, fonts and logo; the preset keeps the layout and the status colours.
  const tokens = applyOverrides(theme.tokens, settings.theme.overrides)
  const colour = tokens.color
  const fontStack = (name: string) => FONT_STACK[name] ?? FONT_STACK.system
  const dark = isDark(colour.background)
  const inferred = inferThemePreset(theme, buyerPages?.themePreset)
  const themePreset = dark ? 'midnight-technical' : inferred === 'midnight-technical' ? 'industrial-catalog' : inferred
  // eyebrow labels and links are set in the brand colour; a light brand on a light page needs a readable shade of it
  const label = readableOn(colour.primary, colour.text, [colour.background, colour.surface])
  const labelRule = label === colour.primary ? '' : ` a, .bt-eyebrow, .bcp-footer-link, .bcp-footer-cookie-btn { color: ${label}; }`
  const siteLook = `<style>:root { --bt-font-heading: ${fontStack(tokens.font.heading)}; --bt-font-body: ${fontStack(tokens.font.body)}; --bt-bg: ${colour.background}; --bt-surface: ${colour.surface}; --bt-surface-alt: ${colour.surface}; --bt-text: ${colour.text}; --bt-text-muted: ${colour.textMuted}; --bt-primary: ${colour.primary}; --bt-on-primary: ${colour.onPrimary}; --bt-primary-hover: ${colour.primary}; --bt-accent: ${colour.accent}; --bt-on-accent: ${colour.onAccent}; --bt-border: ${colour.border}; --bt-badge-bg: ${colour.surface}; --bt-badge-text: ${colour.text}; } .bt-brand img { display: block; inline-size: auto; block-size: auto; max-block-size: 3rem; max-inline-size: min(14rem, 100%); }${labelRule}</style>`

  for (const locale of settings.locales) {
    const brandName = inferBrandName(settings, locale, buyerPages?.brandName)
    const legalEntityName = buyerPages?.legalEntityName ?? brandName
    const whatsappRaw = settings.contact.whatsapp?.trim()
    const whatsappHref = buyerPages?.whatsappHref ?? (whatsappRaw ? `https://wa.me/${whatsappRaw.replace(/^\+/, '')}` : undefined)

    for (const planned of plannedRoutes) {
      const locRoute = localizedRoute(planned.baseRoute, locale, defaultLocale)
      const filePath = routeToHtmlFilePath(locRoute)
      // 站点自己的页面占用同一路由时以站点页为准，不被买家模板覆盖
      if (files[filePath]) continue

      const languageSwitchHrefs: Partial<Record<SiteLocale, string>> = {}
      for (const targetLocale of settings.locales) {
        languageSwitchHrefs[targetLocale] = localizedRoute(planned.baseRoute, targetLocale, defaultLocale)
      }

      const shell: BuyerPageShellOptions = {
        locale,
        themePreset,
        brandName,
        legalEntityName,
        companyAddress: buyerPages?.companyAddress ?? (typeof settings.contact.address === 'string' ? settings.contact.address : undefined),
        contactEmail: buyerPages?.contactEmail ?? (typeof settings.contact.email === 'string' ? settings.contact.email : undefined),
        basketCount: buyerPages?.basket?.items.length ?? 0,
        whatsappHref,
        reportSiteHref: buyerPages?.reportSiteHref ?? '/_api/report',
        languageSwitchHrefs,
      }

      const templateHtml = planned.render(locale, shell, availableRoutes)
      const siteNav = buyerPages?.siteNavigation ? params.siteNav?.get(locale) : undefined
      const rawHtml = siteNav?.length ? applySiteNavigation(templateHtml, siteNav, locRoute) : templateHtml
      const noInlineJsHtml = extractInlineScriptsToAssets(rawHtml, files)
      const pageNoindex = siteNoindex || !planned.indexable
      const canonicalUrl = `${baseUrl}${locRoute}`
      const rewrittenHtml = rewriteBuyerPageLinks(noInlineJsHtml, locale, planned.baseRoute, settings, availableRoutes, availablePublicFiles)
      const finalHtml = injectSeoMeta({
        html: wearSiteLook(rewrittenHtml, siteLook, files[routeToHtmlFilePath(localizedRoute('/', locale, defaultLocale))]?.content, brandName),
        canonicalUrl,
        pageNoindex,
        baseRoute: planned.baseRoute,
        baseUrl,
        settings,
        availableRoutes,
      })

      files[filePath] = {
        content: finalHtml,
        contentType: 'text/html; charset=utf-8',
      }

      if (!pageNoindex && planned.indexable) {
        sitemapRoutes.push(locRoute)
      }
    }
  }
}
