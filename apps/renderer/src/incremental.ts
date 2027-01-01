// PKG-31（C6-12）：静态站点增量编译器契约与入口（单页或单条事实变更仅重编受影响页面，主题或全局导航页脚变更自动全量重编）。

import { type FactRecord, isFactUsable, resolveFactRefs, type SiteLocale, scanFactRefs } from '@platform/core'
import type { BlockRegistry, Link, PageData, SitePageInput } from '@platform/sitespec'
import { resolveLinkHref } from './block-html.ts'
import { breadcrumbEligibilityChanged, changedBreadcrumbLocales, publishedBreadcrumbScopes } from './breadcrumb.ts'
import { markCertificateOnlyPages } from './certificate-marks.ts'
import {
  addFontFiles,
  addPageScripts,
  appendBuyerPagesToRelease,
  buildProductGridDependencySnapshot,
  type CompileInput,
  compileSinglePageForLocale,
  compileStaticSiteRelease,
  formatSitemapXml,
  isolateRightToLeftPages,
  linkContext,
  type PreparedCompilePlan,
  prepareCompilePlan,
  resolveLocalizedPageRoute,
  resolvePageFilePath,
  resolveProductSpecRowsForLocale,
  siteBlockData,
} from './compiler.ts'
import type { CompiledReleaseArtifact, RenderAssetMeta, SearchIndexDocument } from './types.ts'

export interface IncrementalCompileResult {
  readonly artifact: CompiledReleaseArtifact
  readonly mode: 'INCREMENTAL' | 'FULL_REBUILD'
  readonly recompiledPageIds: readonly string[]
  readonly reusedPageIds: readonly string[]
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, val: unknown) => {
    if (val !== null && typeof val === 'object' && !Array.isArray(val)) {
      const entries = Object.entries(val as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      return Object.fromEntries(entries)
    }
    return val
  })
}

function collectReferencedAssetIds(root: unknown): Set<string> {
  const out = new Set<string>()
  const stack: unknown[] = [root]
  while (stack.length > 0) {
    const node = stack.pop()
    if (node === null || typeof node !== 'object') continue
    if (Array.isArray(node)) {
      for (const item of node) stack.push(item)
      continue
    }
    const obj = node as Record<string, unknown>
    if (typeof obj.assetId === 'string' && obj.assetId.length > 0) {
      out.add(obj.assetId)
    }
    for (const val of Object.values(obj)) {
      stack.push(val)
    }
  }
  return out
}

function collectReferencedPageIds(root: unknown): Set<string> {
  const out = new Set<string>()
  const stack: unknown[] = [root]
  while (stack.length > 0) {
    const node = stack.pop()
    if (node === null || typeof node !== 'object') continue
    if (Array.isArray(node)) {
      for (const item of node) stack.push(item)
      continue
    }
    const obj = node as Record<string, unknown>
    if (obj.kind === 'page' && typeof obj.pageId === 'string') {
      out.add(obj.pageId)
    }
    if (typeof obj.privacyPageId === 'string') out.add(obj.privacyPageId)
    if (typeof obj.termsPageId === 'string') out.add(obj.termsPageId)
    if (Array.isArray(obj.morePageIds)) {
      for (const id of obj.morePageIds) {
        if (typeof id === 'string') out.add(id)
      }
    }
    for (const val of Object.values(obj)) {
      stack.push(val)
    }
  }
  return out
}

/** The links to a product or a category anywhere under `root` */
function collectRecordLinks(root: unknown): Link[] {
  if (root === null || typeof root !== 'object') return []
  const { kind, productId, categoryId } = root as Record<string, unknown>
  const own = (kind === 'product' && typeof productId === 'string') || (kind === 'category' && typeof categoryId === 'string')
  return [...(own ? [root as Link] : []), ...Object.values(root).flatMap(collectRecordLinks)]
}

/** Where these links lead in a release, in each of its languages */
function recordAddresses(links: readonly Link[], input: CompileInput, plan: PreparedCompilePlan): string {
  const { validatedSettings: settings } = plan
  return JSON.stringify(
    settings.locales.map((locale) => {
      const ctx = linkContext(input, settings, locale, plan.pagesById, plan.publicProductsByLocale.get(locale) ?? new Map())
      return links.map((link) => resolveLinkHref(link, ctx).href)
    }),
  )
}

/** The inquiry page that every page's inquiry button and broken links lead to, in each language */
function inquiryAddresses(input: CompileInput, settings: PreparedCompilePlan['validatedSettings']): string {
  const pagesById = new Map(input.site.pages.map((page) => [page.id, page]))
  return JSON.stringify(settings.locales.map((locale) => siteBlockData(input, settings, locale, pagesById).siteInquiryHref()))
}

function usesDynamicAllCertificates(root: unknown): boolean {
  const stack: unknown[] = [root]
  while (stack.length > 0) {
    const node = stack.pop()
    if (node === null || typeof node !== 'object') continue
    if (Array.isArray(node)) {
      for (const item of node) stack.push(item)
      continue
    }
    const obj = node as Record<string, unknown>
    if (obj.type === 'CertificateWall' && obj.props && typeof obj.props === 'object') {
      const source = (obj.props as Record<string, unknown>).source
      if (source && typeof source === 'object' && (source as Record<string, unknown>).kind === 'all') {
        return true
      }
    }
    for (const val of Object.values(obj)) {
      stack.push(val)
    }
  }
  return false
}

function usesProductGrid(root: unknown): boolean {
  const stack: unknown[] = [root]
  while (stack.length > 0) {
    const node = stack.pop()
    if (node === null || typeof node !== 'object') continue
    if (Array.isArray(node)) {
      for (const item of node) stack.push(item)
      continue
    }
    const obj = node as Record<string, unknown>
    if (obj.type === 'ProductGrid' && obj.props && typeof obj.props === 'object') {
      const source = (obj.props as Record<string, unknown>).source
      if (source && typeof source === 'object' && ['manual', 'all', 'category'].includes((source as Record<string, unknown>).kind as string)) {
        return true
      }
    }
    if (obj.type === 'RelatedProducts') return true
    for (const val of Object.values(obj)) {
      stack.push(val)
    }
  }
  return false
}

function collectProductSpecProductIds(root: unknown): Set<string> {
  const out = new Set<string>()
  const stack: unknown[] = [root]
  while (stack.length > 0) {
    const node = stack.pop()
    if (node === null || typeof node !== 'object') continue
    if (Array.isArray(node)) {
      for (const item of node) stack.push(item)
      continue
    }
    const obj = node as Record<string, unknown>
    if (obj.type === 'SpecTable' && obj.props && typeof obj.props === 'object') {
      const source = (obj.props as Record<string, unknown>).source
      if (source && typeof source === 'object' && (source as Record<string, unknown>).kind === 'product') {
        const pid = (source as Record<string, unknown>).productId
        if (typeof pid === 'string' && pid.trim().length > 0) {
          out.add(pid.trim().toLowerCase())
        }
      }
    }
    for (const val of Object.values(obj)) {
      stack.push(val)
    }
  }
  return out
}

function productSpecSnapshotForProduct(productId: string, input: CompileInput, locales: readonly SiteLocale[], defaultLocale: SiteLocale): string {
  const sortedLocales = [...locales].sort()
  const perLocale = sortedLocales.map((locale) => ({
    locale,
    rows: resolveProductSpecRowsForLocale({
      productId,
      confirmedFacts: input.confirmedFacts,
      today: input.today,
      locale,
      defaultLocale,
      publicSpecAttributes: input.publicSpecAttributes,
    }),
  }))
  return JSON.stringify(perLocale)
}

function buildFactLookup(facts: ReadonlyMap<string, FactRecord>): Map<string, FactRecord> {
  const map = new Map<string, FactRecord>()
  for (const [id, rec] of facts.entries()) {
    map.set(id.toLowerCase(), rec)
  }
  return map
}

function didFactChange(
  factId: string,
  prevFacts: ReadonlyMap<string, FactRecord>,
  prevToday: string,
  nextFacts: ReadonlyMap<string, FactRecord>,
  nextToday: string,
): boolean {
  const key = factId.toLowerCase()
  const prev = prevFacts.get(key)
  const next = nextFacts.get(key)
  if (!prev || !next) return prev !== next
  const prevUsable = isFactUsable({ status: prev.status, valid_until: prev.validUntil }, prevToday)
  const nextUsable = isFactUsable({ status: next.status, valid_until: next.validUntil }, nextToday)
  if (prevUsable !== nextUsable) return true
  return canonicalJson(prev) !== canonicalJson(next)
}

function didAssetChange(assetId: string, prevAssets: ReadonlyMap<string, RenderAssetMeta>, nextAssets: ReadonlyMap<string, RenderAssetMeta>): boolean {
  const prev = prevAssets.get(assetId)
  const next = nextAssets.get(assetId)
  if (!prev || !next) return prev !== next
  return canonicalJson(prev) !== canonicalJson(next)
}

function usableCertificateSnapshot(facts: ReadonlyMap<string, FactRecord>, today: string): string {
  const certs = [...facts.values()]
    .filter((f) => f.subjectType === 'CERTIFICATE' && isFactUsable({ status: f.status, valid_until: f.validUntil }, today))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return canonicalJson(certs)
}

function findChatLauncherBlockProps(blocks: readonly unknown[]): Record<string, unknown> | null {
  for (const raw of blocks) {
    if (!raw || typeof raw !== 'object') continue
    const blk = raw as { type?: unknown; props?: unknown }
    const props = blk.props && typeof blk.props === 'object' && !Array.isArray(blk.props) ? (blk.props as Record<string, unknown>) : {}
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

function hasExplicitChatFacts(chatProps: Record<string, unknown> | null): boolean {
  if (!Array.isArray(chatProps?.publishedFactsSummary)) return false
  return (chatProps.publishedFactsSummary as unknown[]).some((v) => typeof v === 'string' && v.trim().length > 0)
}

function usableChatFactsSnapshot(facts: ReadonlyMap<string, FactRecord>, today: string): string {
  const usable = [...facts.values()]
    .filter((f) => isFactUsable({ status: f.status, valid_until: f.validUntil }, today))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, 12)
  return canonicalJson(usable)
}

function parsePreviousSearchIndex(previousArtifact: CompiledReleaseArtifact, locales: readonly SiteLocale[]): Map<string, SearchIndexDocument> | null {
  const map = new Map<string, SearchIndexDocument>()
  for (const locale of locales) {
    const file = previousArtifact.files[`search-index.${locale}.json`]
    if (!file) return null
    try {
      const parsed = JSON.parse(file.content) as unknown
      if (!Array.isArray(parsed)) return null
      for (const item of parsed) {
        if (item && typeof item === 'object' && typeof (item as SearchIndexDocument).id === 'string') {
          map.set((item as SearchIndexDocument).id, item as SearchIndexDocument)
        }
      }
    } catch {
      return null
    }
  }
  return map
}

export function compileIncrementalSiteRelease(
  previousArtifact: CompiledReleaseArtifact,
  previousInput: CompileInput,
  nextInput: CompileInput,
  registry: BlockRegistry,
): IncrementalCompileResult {
  const nextPlan = prepareCompilePlan(nextInput, registry)
  const prevFacts = buildFactLookup(previousInput.confirmedFacts)
  const nextFacts = buildFactLookup(nextInput.confirmedFacts)

  const prevPagesById = new Map<string, SitePageInput>()
  for (const page of previousInput.site.pages) {
    prevPagesById.set(page.id, page)
  }

  const prevBaseUrl = previousInput.baseUrl.trim().replace(/\/+$/, '')
  const prevServingState = previousInput.servingState ?? 'NORMAL'

  // 1. 检查全局设置、主题、域名、信任等级、生成的哈希 CSS/JS、全局链接或全局引用事实/素材是否发生变更
  let requiresFullRebuild =
    prevBaseUrl !== nextPlan.baseUrl ||
    previousInput.trustLevel !== nextInput.trustLevel ||
    prevServingState !== nextPlan.servingState ||
    canonicalJson(previousInput.theme) !== canonicalJson(nextInput.theme) ||
    canonicalJson(previousInput.site.settings) !== canonicalJson(nextInput.site.settings) ||
    canonicalJson(previousInput.buyerPages ?? null) !== canonicalJson(nextInput.buyerPages ?? null) ||
    canonicalJson(previousInput.inquiryForm ?? null) !== canonicalJson(nextInput.inquiryForm ?? null) ||
    (previousInput.turnstileSiteKey?.trim() || '') !== (nextInput.turnstileSiteKey?.trim() || '') ||
    previousArtifact.hashedCssPath !== nextPlan.hashedCssPath ||
    previousArtifact.hashedInteractiveJsPath !== nextPlan.hashedInteractiveJsPath

  if (!requiresFullRebuild) {
    const settingsFactRefs = scanFactRefs(nextInput.site.settings)
    if (
      settingsFactRefs.malformed.length > 0 ||
      settingsFactRefs.refs.some((ref) => didFactChange(ref.factId, prevFacts, previousInput.today, nextFacts, nextInput.today))
    ) {
      requiresFullRebuild = true
    }
  }

  if (!requiresFullRebuild) {
    for (const assetId of collectReferencedAssetIds(nextInput.site.settings)) {
      if (didAssetChange(assetId, previousInput.assets, nextInput.assets)) {
        requiresFullRebuild = true
        break
      }
    }
  }

  if (!requiresFullRebuild) {
    for (const linkedPageId of collectReferencedPageIds(nextInput.site.settings)) {
      const prevTarget = prevPagesById.get(linkedPageId)
      const nextTarget = nextPlan.pagesById.get(linkedPageId)
      if ((prevTarget?.route ?? null) !== (nextTarget?.route ?? null)) {
        requiresFullRebuild = true
        break
      }
    }
  }

  // built only when a link asks for it
  let prevPlan: PreparedCompilePlan | undefined
  const recordLinksMoved = (root: unknown): boolean => {
    const links = collectRecordLinks(root)
    if (links.length === 0) return false
    prevPlan ??= prepareCompilePlan(previousInput, registry)
    return recordAddresses(links, previousInput, prevPlan) !== recordAddresses(links, nextInput, nextPlan)
  }
  requiresFullRebuild ||=
    inquiryAddresses(previousInput, nextPlan.validatedSettings) !== inquiryAddresses(nextInput, nextPlan.validatedSettings) ||
    recordLinksMoved(nextInput.site.settings)

  const prevSearchDocsById = requiresFullRebuild ? null : parsePreviousSearchIndex(previousArtifact, nextPlan.validatedSettings.locales)
  if (!requiresFullRebuild && prevSearchDocsById === null) {
    requiresFullRebuild = true
  }

  if (requiresFullRebuild) {
    const artifact = compileStaticSiteRelease(nextInput, registry)
    return {
      artifact,
      mode: 'FULL_REBUILD',
      recompiledPageIds: nextInput.site.pages.map((p) => p.id),
      reusedPageIds: [],
    }
  }

  // 2. 逐页判定是否发生局部修改、引用事实变更、引用素材变更、客服开关有效态变更或站内链接目标路由变化
  const prevChatEnabled = previousInput.enableStorefrontChat === true
  const nextChatEnabled = nextInput.enableStorefrontChat === true
  let certSnapshotChanged: boolean | null = null
  let chatFactsChanged: boolean | null = null
  let productGridSnapshotChanged: boolean | null = null
  const productSpecChangedById = new Map<string, boolean>()
  const dirtyPageIds = new Set<string>()
  const prevBreadcrumbs = publishedBreadcrumbScopes(previousInput.site.pages, previousInput.site.settings)
  const changedLocales = nextPlan.siteNoindex ? [] : changedBreadcrumbLocales(prevBreadcrumbs, nextPlan.breadcrumbScopes)
  const recompiledPageIds: string[] = []
  const reusedPageIds: string[] = []

  for (const page of nextInput.site.pages) {
    const prevPage = prevPagesById.get(page.id)
    let pageDirty =
      !prevPage || prevPage.type !== page.type || prevPage.route !== page.route || canonicalJson(prevPage.document) !== canonicalJson(page.document)

    if (!pageDirty && changedLocales.length) {
      pageDirty = breadcrumbEligibilityChanged(page, nextPlan.validatedSettings, registry, changedLocales, prevBreadcrumbs, nextPlan.breadcrumbScopes)
    }

    if (!pageDirty) {
      const factScan = scanFactRefs(page.document)
      if (factScan.malformed.length > 0 || factScan.refs.some((ref) => didFactChange(ref.factId, prevFacts, previousInput.today, nextFacts, nextInput.today))) {
        pageDirty = true
      }
    }

    if (!pageDirty && usesDynamicAllCertificates(page.document)) {
      if (certSnapshotChanged === null) {
        certSnapshotChanged = usableCertificateSnapshot(prevFacts, previousInput.today) !== usableCertificateSnapshot(nextFacts, nextInput.today)
      }
      if (certSnapshotChanged) {
        pageDirty = true
      }
    }

    if (!pageDirty && usesProductGrid(page.document)) {
      if (productGridSnapshotChanged === null) {
        try {
          prevPlan ??= prepareCompilePlan(previousInput, registry)
          productGridSnapshotChanged = buildProductGridDependencySnapshot(previousInput, prevPlan) !== buildProductGridDependencySnapshot(nextInput, nextPlan)
        } catch {
          productGridSnapshotChanged = true
        }
      }
      if (productGridSnapshotChanged) {
        pageDirty = true
      }
    }

    if (!pageDirty) {
      const specProductIds = collectProductSpecProductIds(page.document)
      for (const pid of specProductIds) {
        let changed = productSpecChangedById.get(pid)
        if (changed === undefined) {
          const locales = nextPlan.validatedSettings.locales
          const defLocale = nextPlan.validatedSettings.defaultLocale
          changed = productSpecSnapshotForProduct(pid, previousInput, locales, defLocale) !== productSpecSnapshotForProduct(pid, nextInput, locales, defLocale)
          productSpecChangedById.set(pid, changed)
        }
        if (changed) {
          pageDirty = true
          break
        }
      }
    }

    if (!pageDirty) {
      for (const assetId of collectReferencedAssetIds(page.document)) {
        if (didAssetChange(assetId, previousInput.assets, nextInput.assets)) {
          pageDirty = true
          break
        }
      }
    }

    pageDirty ||= recordLinksMoved(page.document)

    if (!pageDirty) {
      for (const linkedPageId of collectReferencedPageIds(page.document)) {
        const prevTarget = prevPagesById.get(linkedPageId)
        const nextTarget = nextPlan.pagesById.get(linkedPageId)
        if ((prevTarget?.route ?? null) !== (nextTarget?.route ?? null)) {
          pageDirty = true
          break
        }
      }
    }

    if (!pageDirty) {
      const docObj = page.document as { locales?: Record<string, PageData | undefined> }
      const localesMap = docObj.locales ?? {}
      for (const locale of nextPlan.validatedSettings.locales) {
        const rawPageData = localesMap[locale] ?? localesMap[nextPlan.validatedSettings.defaultLocale]
        if (!rawPageData) continue
        const chatProps = findChatLauncherBlockProps(Array.isArray(rawPageData.content) ? rawPageData.content : [])
        const prevInjectsChat = prevChatEnabled || chatProps !== null
        const nextInjectsChat = nextChatEnabled || chatProps !== null
        if (prevInjectsChat !== nextInjectsChat) {
          pageDirty = true
          break
        }
        if (nextInjectsChat && !hasExplicitChatFacts(chatProps)) {
          if (chatFactsChanged === null) {
            chatFactsChanged = usableChatFactsSnapshot(prevFacts, previousInput.today) !== usableChatFactsSnapshot(nextFacts, nextInput.today)
          }
          if (chatFactsChanged) {
            pageDirty = true
            break
          }
        }
        const expectedFilePath = resolvePageFilePath(page.route, page.type, locale, nextPlan.validatedSettings.defaultLocale)
        if (!previousArtifact.files[expectedFilePath]) {
          pageDirty = true
          break
        }
        const isIndexable = page.type !== 'NOT_FOUND' && rawPageData.root.props.noindex !== true && !page.route.includes(':slug')
        if (isIndexable && !prevSearchDocsById?.has(`${locale}:${page.id}`)) {
          pageDirty = true
          break
        }
      }
    }

    if (pageDirty) {
      dirtyPageIds.add(page.id)
      recompiledPageIds.push(page.id)
    } else {
      reusedPageIds.push(page.id)
    }
  }

  // 3. 仅重编受影响页面，未受影响页面直接复用上一版 HTML 与离线搜索索引条目
  const files: Record<string, { readonly content: string; readonly contentType: string }> = {}
  files[nextPlan.hashedCssPath] = { content: nextPlan.cssContent, contentType: 'text/css; charset=utf-8' }
  if (nextPlan.hashedInteractiveJsPath && nextPlan.jsContent !== null) {
    files[nextPlan.hashedInteractiveJsPath] = { content: nextPlan.jsContent, contentType: 'application/javascript; charset=utf-8' }
  }
  files[nextPlan.hashedMotionJsPath] = { content: nextPlan.motionJsContent, contentType: 'application/javascript; charset=utf-8' }

  const sitemapRoutes: string[] = []
  let searchDocumentsCount = 0

  for (const locale of nextPlan.validatedSettings.locales) {
    const resolvedSettings =
      dirtyPageIds.size > 0
        ? resolveFactRefs(nextPlan.validatedSettings, nextPlan.resolvableFacts, { locale, today: nextInput.today })
        : nextPlan.validatedSettings
    const searchDocs: SearchIndexDocument[] = []

    for (const page of nextInput.site.pages) {
      if (dirtyPageIds.has(page.id)) {
        const compiled = compileSinglePageForLocale(nextInput, nextPlan, resolvedSettings, locale, page)
        if (!compiled) continue
        files[compiled.filePath] = { content: compiled.html, contentType: 'text/html; charset=utf-8' }
        if (compiled.isIndexablePage) {
          sitemapRoutes.push(compiled.route)
          if (compiled.searchDoc) {
            searchDocs.push(compiled.searchDoc)
          }
        }
      } else {
        const docObj = page.document as { locales?: Record<string, PageData | undefined> }
        const localesMap = docObj.locales ?? {}
        const rawPageData = localesMap[locale] ?? localesMap[nextPlan.validatedSettings.defaultLocale]
        if (!rawPageData) continue

        const filePath = resolvePageFilePath(page.route, page.type, locale, nextPlan.validatedSettings.defaultLocale)
        const reusedFile = previousArtifact.files[filePath]
        if (reusedFile) {
          files[filePath] = reusedFile
        }

        const isIndexablePage = page.type !== 'NOT_FOUND' && rawPageData.root.props.noindex !== true && !page.route.includes(':slug')
        if (isIndexablePage) {
          sitemapRoutes.push(resolveLocalizedPageRoute(page.route, locale, nextPlan.validatedSettings.defaultLocale))
          const reusedDoc = prevSearchDocsById?.get(`${locale}:${page.id}`)
          if (reusedDoc) {
            searchDocs.push(reusedDoc)
          }
        }
      }
    }

    searchDocumentsCount += searchDocs.length
    files[`search-index.${locale}.json`] = {
      content: JSON.stringify(searchDocs),
      contentType: 'application/json; charset=utf-8',
    }
  }

  appendBuyerPagesToRelease(nextInput, nextPlan, files, sitemapRoutes)
  isolateRightToLeftPages(files)

  files['robots.txt'] = {
    content: nextPlan.siteNoindex ? 'User-agent: *\nDisallow: /' : `User-agent: *\nAllow: /\nSitemap: ${nextPlan.baseUrl}/sitemap.xml`,
    contentType: 'text/plain; charset=utf-8',
  }

  files['sitemap.xml'] = {
    content: formatSitemapXml(nextPlan.baseUrl, sitemapRoutes, nextInput.today),
    contentType: 'application/xml; charset=utf-8',
  }
  markCertificateOnlyPages(files, nextPlan.baseUrl)

  addPageScripts(files, nextPlan, previousArtifact)
  const binaryFiles = addFontFiles(files, nextPlan, nextInput.theme)

  return {
    artifact: {
      ...(binaryFiles ? { binaryFiles } : {}),
      files,
      hashedCssPath: nextPlan.hashedCssPath,
      hashedInteractiveJsPath: nextPlan.hashedInteractiveJsPath,
      interactiveScriptGzipBytes: nextPlan.interactiveScriptGzipBytes,
      hashedMotionJsPath: nextPlan.hashedMotionJsPath,
      motionScriptGzipBytes: nextPlan.motionScriptGzipBytes,
      searchDocumentsCount,
    },
    mode: prevChatEnabled !== nextChatEnabled && reusedPageIds.length === 0 ? 'FULL_REBUILD' : 'INCREMENTAL',
    recompiledPageIds,
    reusedPageIds,
  }
}
