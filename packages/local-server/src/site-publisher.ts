// 编辑器草稿汇总、合规必需页自动补齐、静态快照编译与边缘域名挂载发布器。

import { randomUUID } from 'node:crypto'
import { AppError, type FactRecord, type SiteLocale, scanFactRefs, type TenantContext, trustAllows } from '@platform/core'
import type { EditorAssetDescriptor, EditorPageRecord, VisualEditorEngine } from '@platform/editor-engine'
import type { PlatformBackendRuntime } from '@platform/orchestration'
import type { RenderAssetMeta, SiteSpec, StaticSiteRenderer } from '@platform/renderer'
import {
  type ComponentData,
  type Link,
  type PageData,
  type PageType,
  REQUIRED_PAGE_TYPES,
  SITESPEC_SCHEMA_VERSION,
  type SitePageInput,
  type SiteSettings,
} from '@platform/sitespec'

const FALLBACK_PAGE_IDS: Readonly<Record<PageType, string>> = {
  HOME: '00000000-0000-4000-8000-000000000201',
  CONTACT: '00000000-0000-4000-8000-000000000202',
  PRIVACY: '00000000-0000-4000-8000-000000000203',
  TERMS: '00000000-0000-4000-8000-000000000204',
  NOT_FOUND: '00000000-0000-4000-8000-000000000205',
  CATEGORY: '00000000-0000-4000-8000-000000000206',
  PRODUCT: '00000000-0000-4000-8000-000000000207',
  ABOUT: '00000000-0000-4000-8000-000000000208',
  FACTORY: '00000000-0000-4000-8000-000000000209',
  OEM: '00000000-0000-4000-8000-000000000210',
  DOWNLOADS: '00000000-0000-4000-8000-000000000211',
  FAQ: '00000000-0000-4000-8000-000000000212',
  ARTICLE_LIST: '00000000-0000-4000-8000-000000000213',
  ARTICLE: '00000000-0000-4000-8000-000000000214',
  LEGAL: '00000000-0000-4000-8000-000000000215',
  CUSTOM: '00000000-0000-4000-8000-000000000216',
}

const FALLBACK_ROUTE_CANDIDATES: Readonly<Record<string, readonly string[]>> = {
  HOME: ['/'],
  CONTACT: ['/contact', '/contact-us', '/get-in-touch'],
  PRIVACY: ['/privacy', '/privacy-policy', '/data-privacy'],
  TERMS: ['/terms', '/terms-of-service', '/commercial-terms'],
  NOT_FOUND: ['/not-found', '/page-not-found', '/missing-page'],
}

export interface TenantEditorTracker {
  readonly pageIdsByTenant: Map<string, Set<string>>
  readonly assetsByTenant: Map<string, Map<string, RenderAssetMeta>>
  recordPage(tenantId: string, pageId: string): void
  removePage(tenantId: string, pageId: string): void
  recordAsset(tenantId: string, asset: EditorAssetDescriptor): void
}

export function createTenantEditorTracker(): TenantEditorTracker {
  const pageIdsByTenant = new Map<string, Set<string>>()
  const assetsByTenant = new Map<string, Map<string, RenderAssetMeta>>()

  return {
    pageIdsByTenant,
    assetsByTenant,
    recordPage(tenantId: string, pageId: string) {
      let bucket = pageIdsByTenant.get(tenantId)
      if (!bucket) {
        bucket = new Set<string>()
        pageIdsByTenant.set(tenantId, bucket)
      }
      bucket.add(pageId)
    },
    removePage(tenantId: string, pageId: string) {
      pageIdsByTenant.get(tenantId)?.delete(pageId)
    },
    recordAsset(tenantId: string, asset: EditorAssetDescriptor) {
      let bucket = assetsByTenant.get(tenantId)
      if (!bucket) {
        bucket = new Map<string, RenderAssetMeta>()
        assetsByTenant.set(tenantId, bucket)
      }
      bucket.set(asset.assetId, {
        id: asset.assetId,
        publicPath: asset.publicPath,
        width: asset.width,
        height: asset.height,
        altText: asset.altText,
        contentSha256: asset.contentSha256,
      })
    },
  }
}

function buildLocalizedText(locales: readonly SiteLocale[], enText: string, zhText: string): Partial<Record<SiteLocale, string>> {
  const out: Partial<Record<SiteLocale, string>> = {}
  for (const loc of locales) {
    out[loc] = loc === 'zh-CN' ? zhText : enText
  }
  return out
}

function buildDefaultCompliancePageData(pageType: PageType): PageData {
  switch (pageType) {
    case 'HOME':
      return {
        root: {
          props: {
            title: 'Industrial Export Manufacturer',
            description: 'B2B OEM and ODM manufacturing solutions.',
          },
        },
        content: [
          {
            type: 'Hero',
            props: {
              id: 'auto-home-hero',
              _v: 1,
              headline: 'Industrial Manufacturing Partner',
              subheadline: 'Reliable OEM and ODM production for global buyers.',
              media: { kind: 'none' },
              align: 'start',
            },
          },
          {
            type: 'InquiryForm',
            props: {
              id: 'auto-home-inquiry',
              _v: 1,
              title: 'Request a Quotation',
              extraFields: ['company', 'country'],
              submitLabel: 'Send Inquiry',
              successMessage: 'Thank you. Our team will respond within one business day.',
              consentText: 'By submitting this form you consent to our inquiry processing terms.',
            },
          },
        ],
      }
    case 'CONTACT':
      return {
        root: {
          props: {
            title: 'Contact Our Export Team',
            description: 'Reach our engineering and export sales specialists.',
          },
        },
        content: [
          {
            type: 'InquiryForm',
            props: {
              id: 'auto-contact-inquiry',
              _v: 1,
              title: 'Send Us an Inquiry',
              extraFields: ['company', 'country'],
              submitLabel: 'Submit Inquiry',
              successMessage: 'Thank you. We will reply within one business day.',
              consentText: 'By submitting this form you agree that we process your contact details to reply.',
            },
          },
        ],
      }
    case 'PRIVACY':
      return {
        root: {
          props: {
            title: 'Privacy Policy',
            description: 'How business inquiry contact details are processed and protected.',
          },
        },
        content: [
          {
            type: 'RichText',
            props: {
              id: 'auto-privacy-richtext',
              _v: 1,
              width: 'normal',
              content: {
                blocks: [
                  {
                    type: 'p',
                    children: [
                      {
                        text: 'We collect and process business contact details solely to respond to commercial inquiries and fulfill trade quotations.',
                      },
                    ],
                  },
                ],
              },
            },
          },
        ],
      }
    case 'TERMS':
      return {
        root: {
          props: {
            title: 'Terms of Service',
            description: 'Standard B2B commercial inquiry and quotation terms.',
          },
        },
        content: [
          {
            type: 'RichText',
            props: {
              id: 'auto-terms-richtext',
              _v: 1,
              width: 'normal',
              content: {
                blocks: [
                  {
                    type: 'p',
                    children: [
                      {
                        text: 'All specifications, lead times, and commercial quotations are subject to formal written confirmation.',
                      },
                    ],
                  },
                ],
              },
            },
          },
        ],
      }
    default:
      return {
        root: {
          props: {
            title: 'Page Not Found',
            description: 'The requested page could not be located.',
            noindex: true,
          },
        },
        content: [
          {
            type: 'RichText',
            props: {
              id: 'auto-404-richtext',
              _v: 1,
              width: 'normal',
              content: {
                blocks: [
                  {
                    type: 'p',
                    children: [{ text: 'The page you requested could not be found.' }],
                  },
                ],
              },
            },
          },
        ],
      }
  }
}

function isLinkTargetValid(link: Link | undefined, validPageIds: ReadonlySet<string>): boolean {
  if (!link) return true
  if (link.kind === 'page') {
    return validPageIds.has(link.pageId)
  }
  return true
}

function readOptionalEditorSettings(editor: VisualEditorEngine, ctx: TenantContext): SiteSettings | null {
  try {
    return editor.getSiteSettings(ctx)
  } catch {
    return null
  }
}

function mirrorDefaultLocaleHtmlFiles(
  files: Readonly<Record<string, { readonly content: string; readonly contentType: string }>>,
  defaultLocale: SiteLocale,
  publishedLocales: ReadonlySet<string>,
): Readonly<Record<string, { readonly content: string; readonly contentType: string }>> {
  const out: Record<string, { readonly content: string; readonly contentType: string }> = { ...files }
  const localePrefix = `${defaultLocale}/`

  for (const [relPath, entry] of Object.entries(files)) {
    if (!entry.contentType.includes('text/html')) continue
    if (relPath === '404.html') {
      const localized404 = `${localePrefix}404.html`
      if (!out[localized404]) {
        out[localized404] = entry
      }
      continue
    }
    if (relPath === 'index.html') {
      const localizedRoot = `${localePrefix}index.html`
      if (!out[localizedRoot]) {
        out[localizedRoot] = entry
      }
      continue
    }
    const firstSegment = relPath.split('/')[0] ?? ''
    if (!publishedLocales.has(firstSegment)) {
      const localizedPath = `${localePrefix}${relPath}`
      if (!out[localizedPath]) {
        out[localizedPath] = entry
      }
    }
  }

  return out
}

function isExpiredFactRef(value: unknown, expiredFactIds: ReadonlySet<string>): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const rec = value as Record<string, unknown>
  return typeof rec.$fact === 'string' && expiredFactIds.has(rec.$fact.toLowerCase())
}

function stripExpiredCertRefsFromBlocks(blocks: readonly unknown[], expiredFactIds: ReadonlySet<string>): unknown[] {
  const next: unknown[] = []
  for (const raw of blocks) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      next.push(raw)
      continue
    }
    const block = raw as ComponentData
    const props = block.props && typeof block.props === 'object' && !Array.isArray(block.props) ? (block.props as Record<string, unknown>) : {}
    if (block.type === 'CertificateWall') {
      const source = props.source && typeof props.source === 'object' && !Array.isArray(props.source) ? (props.source as Record<string, unknown>) : null
      if (source && source.kind === 'selected' && Array.isArray(source.certificates)) {
        const remaining = source.certificates.filter((entry) => !isExpiredFactRef(entry, expiredFactIds))
        if (remaining.length === 0) {
          continue
        }
        next.push({
          ...block,
          props: {
            ...props,
            source: {
              ...source,
              certificates: remaining,
            },
          },
        })
        continue
      }
    }
    let changed = false
    const updatedProps: Record<string, unknown> = { ...props }
    for (const slotKey of ['children', 'first', 'second', 'third']) {
      if (Array.isArray(props[slotKey])) {
        updatedProps[slotKey] = stripExpiredCertRefsFromBlocks(props[slotKey] as readonly unknown[], expiredFactIds)
        changed = true
      }
    }
    next.push(changed ? { ...block, props: updatedProps } : block)
  }
  return next
}

function stripExpiredCertRefsFromPageData(pageData: PageData, expiredFactIds: ReadonlySet<string>): PageData {
  return {
    ...pageData,
    content: stripExpiredCertRefsFromBlocks(pageData.content, expiredFactIds) as PageData['content'],
  }
}

export async function compileAndPublishTenantSite(params: {
  readonly ctx: TenantContext
  readonly domainHostname: string
  readonly industry: string
  readonly reservedControlHosts: ReadonlySet<string>
  readonly runtime: PlatformBackendRuntime
  readonly editor: VisualEditorEngine
  readonly tracker: TenantEditorTracker
  readonly renderer: StaticSiteRenderer
  readonly now: () => Date
  readonly withdrawnExpiredFactIds?: ReadonlySet<string>
}): Promise<{
  readonly releaseId: string
  readonly domainHostname: string
  readonly storagePrefix: string
  readonly pageCount: number
  readonly fileCount: number
}> {
  const { ctx, industry, reservedControlHosts, runtime, editor, tracker, renderer, now, withdrawnExpiredFactIds } = params
  const normalizedDomain = params.domainHostname.trim().toLowerCase().replace(/\.+$/, '')

  if (
    normalizedDomain.length < 3 ||
    normalizedDomain.includes('/') ||
    normalizedDomain.includes('\\') ||
    normalizedDomain.includes('..') ||
    /\s/.test(normalizedDomain)
  ) {
    throw new AppError('invalid_input', `invalid domainHostname: ${params.domainHostname}`)
  }
  if (reservedControlHosts.has(normalizedDomain)) {
    throw new AppError('validation_failed', `domainHostname ${normalizedDomain} is reserved for platform control plane`)
  }

  const trackedIds = tracker.pageIdsByTenant.get(ctx.tenantId) ?? new Set<string>()
  const editorRecords: EditorPageRecord[] = []
  for (const pageId of trackedIds) {
    editorRecords.push(editor.getPage(ctx, pageId))
  }

  const editorSettings = readOptionalEditorSettings(editor, ctx)
  const industryThemes = renderer.getThemesForIndustry(industry)
  const matchedTheme = editorSettings ? renderer.builtinThemes.find((t) => t.id === editorSettings.theme.id) : undefined
  const selectedTheme = matchedTheme ?? industryThemes[0] ?? renderer.builtinThemes[0]
  if (!selectedTheme) {
    throw new AppError('internal', 'no builtin theme available in static renderer')
  }

  const defaultLocale: SiteLocale = editorSettings?.defaultLocale ?? 'en'
  const localeSet = new Set<SiteLocale>(editorSettings?.locales ?? [defaultLocale])
  localeSet.add(defaultLocale)
  for (const rec of editorRecords) {
    for (const loc of Object.keys(rec.locales) as SiteLocale[]) {
      localeSet.add(loc)
    }
  }
  const locales = [...localeSet]

  const usedIds = new Set<string>(editorRecords.map((r) => r.pageId))
  const usedRoutes = new Set<string>(editorRecords.map((r) => r.route))
  const presentTypes = new Set<PageType>(editorRecords.map((r) => r.pageType))

  const normalizedWithdrawn =
    withdrawnExpiredFactIds && withdrawnExpiredFactIds.size > 0 ? new Set<string>([...withdrawnExpiredFactIds].map((id) => id.toLowerCase())) : null

  const pages: SitePageInput[] = editorRecords.map((rec) => {
    const docLocales: Partial<Record<SiteLocale, PageData>> = {}
    for (const [loc, pageData] of Object.entries(rec.locales) as [SiteLocale, PageData | undefined][]) {
      if (!pageData) continue
      docLocales[loc] = normalizedWithdrawn ? stripExpiredCertRefsFromPageData(pageData, normalizedWithdrawn) : pageData
    }
    if (!docLocales[defaultLocale]) {
      const firstAvailable = Object.values(docLocales).find((val): val is PageData => val !== undefined)
      docLocales[defaultLocale] = firstAvailable ?? buildDefaultCompliancePageData(rec.pageType)
    }
    return {
      id: rec.pageId,
      type: rec.pageType,
      route: rec.route,
      document: {
        schemaVersion: SITESPEC_SCHEMA_VERSION,
        locales: docLocales,
      },
    }
  })

  for (const reqType of REQUIRED_PAGE_TYPES) {
    if (presentTypes.has(reqType)) continue
    const preferredId = FALLBACK_PAGE_IDS[reqType]
    const pageId = usedIds.has(preferredId) ? randomUUID() : preferredId
    usedIds.add(pageId)

    const candidates = FALLBACK_ROUTE_CANDIDATES[reqType] ?? [`/${reqType.toLowerCase().replace(/_/g, '-')}`]
    const route = candidates.find((r) => !usedRoutes.has(r)) ?? `/${reqType.toLowerCase().replace(/_/g, '-')}-${pageId.slice(0, 6)}`
    usedRoutes.add(route)
    presentTypes.add(reqType)

    const fallbackData = buildDefaultCompliancePageData(reqType)
    const docLocales: Partial<Record<SiteLocale, PageData>> = {}
    for (const loc of locales) {
      docLocales[loc] = fallbackData
    }

    pages.push({
      id: pageId,
      type: reqType,
      route,
      document: {
        schemaVersion: SITESPEC_SCHEMA_VERSION,
        locales: docLocales,
      },
    })
  }

  const validPageIds = new Set<string>(pages.map((p) => p.id))
  const homePage = pages.find((p) => p.type === 'HOME')
  const contactPage = pages.find((p) => p.type === 'CONTACT')
  const privacyPage = pages.find((p) => p.type === 'PRIVACY')
  const termsPage = pages.find((p) => p.type === 'TERMS')

  if (!homePage || !contactPage || !privacyPage || !termsPage) {
    throw new AppError('internal', 'failed to assemble required compliance pages')
  }

  const sanitizedNav = (editorSettings?.header.nav ?? [])
    .filter((item) => isLinkTargetValid(item.link, validPageIds))
    .map((item) => ({
      ...item,
      label: item.label[defaultLocale] ? item.label : { ...item.label, [defaultLocale]: 'Menu' },
      ...(item.children
        ? {
            children: item.children
              .filter((leaf) => isLinkTargetValid(leaf.link, validPageIds))
              .map((leaf) => ({
                ...leaf,
                label: leaf.label[defaultLocale] ? leaf.label : { ...leaf.label, [defaultLocale]: 'Link' },
              })),
          }
        : {}),
    }))

  const finalNav =
    sanitizedNav.length > 0
      ? sanitizedNav
      : [
          {
            label: buildLocalizedText(locales, 'Home', '首页'),
            link: { kind: 'page' as const, pageId: homePage.id },
          },
          {
            label: buildLocalizedText(locales, 'Contact', '联系我们'),
            link: { kind: 'page' as const, pageId: contactPage.id },
          },
        ]

  const sanitizedColumns = (editorSettings?.footer.columns ?? [])
    .map((col) => ({
      title: col.title[defaultLocale] ? col.title : { ...col.title, [defaultLocale]: 'Links' },
      links: col.links
        .filter((leaf) => isLinkTargetValid(leaf.link, validPageIds))
        .map((leaf) => ({
          ...leaf,
          label: leaf.label[defaultLocale] ? leaf.label : { ...leaf.label, [defaultLocale]: 'Page' },
        })),
    }))
    .filter((col) => col.links.length > 0)

  const settings: SiteSettings = {
    schemaVersion: SITESPEC_SCHEMA_VERSION,
    theme: {
      id: selectedTheme.id,
      ...(editorSettings?.theme.overrides ? { overrides: editorSettings.theme.overrides } : {}),
    },
    defaultLocale,
    locales,
    header: {
      logo: editorSettings?.header.logo ?? null,
      nav: finalNav,
      languageSwitcher: locales.length > 1,
      inquiryButton: {
        enabled: true,
        label: buildLocalizedText(locales, 'Inquire Now', '立即询盘'),
      },
    },
    footer: {
      columns: sanitizedColumns,
      legal: {
        privacyPageId: privacyPage.id,
        termsPageId: termsPage.id,
      },
      copyright:
        editorSettings?.footer.copyright[defaultLocale] !== undefined
          ? editorSettings.footer.copyright
          : buildLocalizedText(locales, 'All rights reserved.', '保留所有权利。'),
      social: editorSettings?.footer.social ?? [],
      aiNotice: editorSettings?.footer.aiNotice ?? false,
    },
    contact: {
      email: editorSettings?.contact.email ?? 'export@merchant.example',
      ...(editorSettings?.contact.phone ? { phone: editorSettings.contact.phone } : {}),
      ...(editorSettings?.contact.whatsapp ? { whatsapp: editorSettings.contact.whatsapp } : {}),
      ...(editorSettings?.contact.address ? { address: editorSettings.contact.address } : {}),
    },
    seo: {
      titleTemplate:
        editorSettings?.seo.titleTemplate[defaultLocale] !== undefined ? editorSettings.seo.titleTemplate : buildLocalizedText(locales, '%s', '%s'),
      defaultDescription:
        editorSettings?.seo.defaultDescription[defaultLocale] !== undefined
          ? editorSettings.seo.defaultDescription
          : buildLocalizedText(locales, 'Industrial B2B manufacturer storefront.', '外贸制造企业官方站点。'),
      ...(editorSettings?.seo.ogImage ? { ogImage: editorSettings.seo.ogImage } : {}),
    },
    analytics: editorSettings?.analytics ?? {},
  }

  const site: SiteSpec = { settings, pages }
  const scannedFacts = scanFactRefs(site)
  const uniqueFactIds = [...new Set(scannedFacts.refs.map((ref) => ref.factId))]
  const confirmedFacts: ReadonlyMap<string, FactRecord> =
    uniqueFactIds.length > 0 ? await runtime.catalogFacts.readerForTenant(ctx.tenantId).getMany(uniqueFactIds) : new Map<string, FactRecord>()

  const assets: ReadonlyMap<string, RenderAssetMeta> = tracker.assetsByTenant.get(ctx.tenantId) ?? new Map<string, RenderAssetMeta>()

  const releaseId = `rel-${now().getTime()}-${randomUUID().slice(0, 8)}`
  const today = now().toISOString().slice(0, 10)
  const isFrozen = runtime.growthOps.isTenantEmergencyFrozen(ctx.tenantId)
  const servingState = isFrozen ? ('FROZEN_ABUSE' as const) : ('NORMAL' as const)

  let configuredInquiryForm = null
  try {
    configuredInquiryForm = editor.getConfiguredInquiryFormSettings?.(ctx) ?? null
  } catch {
    configuredInquiryForm = null
  }

  const compiled = renderer.compileStaticSiteRelease({
    tenantId: ctx.tenantId,
    releaseId,
    baseUrl: `https://${normalizedDomain}`,
    trustLevel: ctx.trustLevel,
    servingState,
    today,
    site,
    theme: selectedTheme,
    confirmedFacts,
    assets,
    ...(configuredInquiryForm ? { inquiryForm: configuredInquiryForm } : {}),
  })

  const enrichedFiles = mirrorDefaultLocaleHtmlFiles(compiled.files, defaultLocale, localeSet)

  if (normalizedDomain.endsWith('.sites.platform.local')) {
    const subLabel = normalizedDomain.slice(0, -'.sites.platform.local'.length)
    if (!subLabel.includes('.')) {
      const check = runtime.siteEngine.validatePlatformSubdomain(subLabel)
      if (!check.allowed) {
        throw new AppError('validation_failed', `subdomain "${subLabel}" rejected: ${check.reasonCode ?? 'invalid'}`)
      }
      runtime.siteEngine.allocatePlatformSubdomain(ctx.tenantId, subLabel)
    }
  } else if (normalizedDomain.endsWith('.sites.neutral-host.test')) {
    const subLabel = normalizedDomain.slice(0, -'.sites.neutral-host.test'.length)
    if (!subLabel.includes('.')) {
      runtime.siteEngine.allocatePlatformSubdomain(ctx.tenantId, subLabel)
    }
  } else if (trustAllows(ctx.trustLevel, 'domain.bind_custom')) {
    const domainRec = await runtime.siteEngine.requestCustomDomain({
      tenantId: ctx.tenantId,
      trustLevel: ctx.trustLevel,
      hostname: normalizedDomain,
    })
    await runtime.siteEngine.verifyDomainTxtAndActivate({
      tenantId: ctx.tenantId,
      hostname: normalizedDomain,
      observedTxtValues: [domainRec.txtRecordValue],
    })
  }

  const redirectMap: Record<string, string> = {}
  for (const rule of editor.listRedirects(ctx)) {
    redirectMap[rule.fromRoute] = rule.toRoute
  }

  const { storagePrefix } = await runtime.siteEngine.publishStaticRelease({
    tenantId: ctx.tenantId,
    releaseId,
    trustLevel: ctx.trustLevel,
    servingState,
    redirectMap,
    files: { ...enrichedFiles, ...compiled.binaryFiles },
  })

  await runtime.adapters.edgeKv.putRoute({
    hostname: normalizedDomain,
    tenantId: ctx.tenantId,
    releaseId,
    storagePrefix,
  })

  const usageRecorder = runtime.catalogFacts.usageRecorderForTenant(ctx.tenantId)
  for (const page of pages) {
    const pageScan = scanFactRefs(page.document)
    await usageRecorder.replaceUsages({ type: 'PAGE_VERSION', id: page.id }, pageScan.refs)
  }

  for (const rec of editorRecords) {
    if (rec.status !== 'PUBLISHED') {
      editor.markPagePublished(ctx, rec.pageId)
    }
  }

  return {
    releaseId,
    domainHostname: normalizedDomain,
    storagePrefix,
    pageCount: pages.length,
    fileCount: Object.keys(enrichedFiles).length,
  }
}
