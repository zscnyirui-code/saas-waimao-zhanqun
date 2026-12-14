// PKG-31：C6-07/09/11 发布预热、线上冒烟检查、失败自动回滚与最近10版淘汰、草稿vs线上差异摘要 + C2-01..10 AI 建站全链路规划器。

import { createHash } from 'node:crypto'
import type { EdgeKvAdapter, ObjectStorageAdapter } from '@platform/adapters'
import {
  AppError,
  type AuditSink,
  checkFactRefs,
  type FactRecord,
  type FactState,
  factRef,
  formatFactValue,
  isFactUsable,
  type SiteLocale,
  SYSTEM_ACTOR,
  type TrustLevel,
} from '@platform/core'
import { type BlockRegistry, type ComponentData, instantiateBlock, type PageData, type PageType, type SitePageInput } from '@platform/sitespec'
import { assertSafeIdentifier, normalizeHostname } from './shared.ts'
import type { SiteEngine, StorefrontServingState } from './types.ts'

export interface IndustryPresetInput {
  readonly code: string
  readonly faqSeeds?: readonly {
    readonly questionEn: string
    readonly questionZh: string
    readonly answerGuideEn?: string
  }[]
  readonly pagePresets?: Readonly<Partial<Record<string, readonly string[]>>>
}

export interface SmokeCheckProbeResult {
  readonly passed: boolean
  readonly checkedPaths: readonly string[]
  readonly failedReason?: string
}

export interface ManagedReleaseRecord {
  readonly releaseId: string
  readonly tenantId: string
  readonly specVersion: number
  readonly publishedAtIso: string
  readonly status: 'LIVE' | 'ROLLED_BACK' | 'SUPERSEDED'
  readonly files: Readonly<Record<string, { readonly content: string; readonly contentType: string }>>
}

export interface ManagedPublishResult {
  readonly outcome: 'PUBLISHED_LIVE' | 'AUTO_ROLLED_BACK'
  readonly activeReleaseId: string | null
  readonly prewarmedPaths: readonly string[]
  readonly smokeResult: SmokeCheckProbeResult
  readonly alertEmitted: boolean
  readonly retainedReleaseIds: readonly string[]
}

export interface DraftVsLiveDiffSummary {
  readonly hasUnpublishedChanges: boolean
  readonly liveReleaseId: string | null
  readonly liveSpecVersion: number | null
  readonly draftSpecVersion: number
  readonly addedRoutes: readonly string[]
  readonly modifiedRoutes: readonly string[]
  readonly removedRoutes: readonly string[]
}

export interface PlannedNavNode {
  readonly pageType: PageType
  readonly route: string
  readonly labelEn: string
  readonly labelZh: string
}

export interface SiteSimilarityReport {
  readonly maxCosineSimilarity: number
  readonly mostSimilarTenantId: string | null
  readonly passesUniquenessGate: boolean
}

export interface ReleaseLifecycleAndAiBuilderDeps {
  readonly siteEngine: SiteEngine
  readonly edgeKv: EdgeKvAdapter
  readonly storage: ObjectStorageAdapter
  readonly blockRegistry: BlockRegistry
  readonly audit?: AuditSink
  readonly now?: () => Date
}

export interface ReleaseLifecycleAndAiBuilder {
  // C6-07 / C6-09 / C6-11：预热、冒烟自愈自动切回上一版并告警、最多保留最近 10 个版本、草稿 vs 线上对比
  publishWithPrewarmAndAutoRollback(input: {
    readonly tenantId: string
    readonly releaseId: string
    readonly specVersion: number
    readonly hostname: string
    readonly trustLevel: TrustLevel
    readonly servingState?: StorefrontServingState
    readonly redirectMap?: Readonly<Record<string, string>>
    readonly files: Readonly<Record<string, { readonly content: string; readonly contentType: string }>>
    readonly customSmokeInspector?: (hostname: string) => Promise<SmokeCheckProbeResult>
  }): Promise<ManagedPublishResult>
  rollbackToHistoricalRelease(input: {
    readonly tenantId: string
    readonly targetReleaseId: string
    readonly trustLevel: TrustLevel
  }): Promise<{ readonly activeReleaseId: string }>
  listRetainedReleases(tenantId: string): readonly ManagedReleaseRecord[]
  computeDraftVsLiveDiff(input: {
    readonly tenantId: string
    readonly draftSpecVersion: number
    readonly draftPages: readonly { readonly route: string; readonly contentFingerprint: string }[]
    readonly livePages?: readonly { readonly route: string; readonly contentFingerprint: string }[]
  }): DraftVsLiveDiffSummary

  // C2-01..10：AI 建站导航树规划、行业区块编排、缺事实自动隐藏区块、素材智能配槽、FAQ/技术文章生成、局部单区块重生成与跨租户整站相似度检测
  planSiteNavigationTree(input: {
    readonly companyType: 'MANUFACTURER' | 'TRADING_COMPANY' | 'COMBINED'
    readonly productCount: number
    readonly hasOemCapability: boolean
    readonly hasEngineeringDownloads: boolean
    readonly hasTechnicalArticles?: boolean
  }): readonly PlannedNavNode[]
  selectIndustryPageBlocks(input: {
    readonly pack: IndustryPresetInput
    readonly pageType: PageType
    readonly confirmedFacts: readonly FactRecord[]
  }): readonly ComponentData[]
  pruneBlocksMissingConfirmedFacts(input: { readonly pageData: PageData; readonly confirmedFacts: ReadonlyMap<string, FactRecord>; readonly today: string }): {
    readonly prunedPageData: PageData
    readonly hiddenBlockIds: readonly string[]
  }
  assignMerchantAssetsToSlots(input: {
    readonly slots: readonly { readonly slotId: string; readonly requiresRealMerchantPhoto: boolean; readonly preferredAspectRatio: number }[]
    readonly availableAssets: readonly {
      readonly assetId: string
      readonly origin: 'MERCHANT' | 'LICENSED_STOCK' | 'AI'
      readonly width: number
      readonly height: number
      readonly publishable: boolean
    }[]
  }): Readonly<Record<string, { readonly assetId: string | null; readonly placeholderNeeded: boolean }>>
  draftFaqAndSelectionGuide(input: {
    readonly pack: IndustryPresetInput
    readonly locale: SiteLocale
    readonly confirmedFacts: readonly FactRecord[]
    readonly historicalBuyerQuestions: readonly string[]
  }): {
    readonly faqItems: readonly { readonly question: string; readonly answer: string; readonly sourceFactIds: readonly string[] }[]
    readonly technicalArticleTitle: string
    readonly technicalArticleSections: readonly { readonly heading: string; readonly body: string }[]
  }
  regenerateSingleBlockOnly(input: {
    readonly pageData: PageData
    readonly targetBlockId: string
    readonly confirmedFacts: readonly FactRecord[]
    readonly instruction: string
  }): PageData
  registerTenantSiteCorpusAndCheckSimilarity(input: {
    readonly tenantId: string
    readonly pages: readonly SitePageInput[]
    readonly threshold?: number
  }): SiteSimilarityReport
}

const MAX_RETAINED_RELEASES = 10

interface StoredReleaseEntry {
  record: ManagedReleaseRecord
  readonly trustLevel: TrustLevel
  readonly servingState?: StorefrontServingState
  readonly redirectMap?: Readonly<Record<string, string>>
  readonly hostname: string
}

const DEFAULT_PAGE_PRESETS: Readonly<Partial<Record<PageType, readonly string[]>>> = {
  HOME: ['Hero', 'FeatureStrip', 'ProductGrid', 'FactoryStats', 'CertificateWall', 'Faq', 'InquiryForm'],
  CATEGORY: ['Hero', 'ProductGrid', 'Faq', 'InquiryForm'],
  PRODUCT: ['Hero', 'SpecTable', 'CertificateWall', 'Faq', 'InquiryForm'],
  ABOUT: ['Hero', 'RichText', 'FactoryStats', 'CertificateWall', 'CtaBanner'],
  FACTORY: ['Hero', 'FactoryStats', 'CertificateWall', 'RichText', 'InquiryForm'],
  OEM: ['Hero', 'FeatureStrip', 'SpecTable', 'RichText', 'InquiryForm'],
  DOWNLOADS: ['Hero', 'RichText', 'CtaBanner', 'InquiryForm'],
  FAQ: ['Hero', 'Faq', 'CtaBanner', 'InquiryForm'],
  CONTACT: ['Hero', 'RichText', 'InquiryForm'],
  PRIVACY: ['RichText'],
  TERMS: ['RichText'],
  LEGAL: ['RichText'],
  NOT_FOUND: ['RichText', 'CtaBanner'],
}

const STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'are',
  'was',
  'were',
  'our',
  'your',
  'you',
  'all',
  'can',
  'has',
  'have',
  'will',
  'into',
  'more',
  'than',
  'page',
  'section',
])

function normalizeRoutePath(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed || trimmed === '/') return '/'
  const withSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`
  return withSlash.length > 1 ? withSlash.replace(/\/+$/, '') : '/'
}

function deriveHtmlRoutesFromFiles(files: Readonly<Record<string, { readonly content: string; readonly contentType: string }>>): string[] {
  const routes: string[] = []
  const seen = new Set<string>()
  const add = (r: string) => {
    if (!seen.has(r)) {
      seen.add(r)
      routes.push(r)
    }
  }
  if (files['index.html']) add('/')
  for (const rawKey of Object.keys(files)) {
    const clean = rawKey.replace(/^\/+/, '')
    if (clean === 'index.html' || clean === '404.html' || clean.endsWith('/404.html')) continue
    if (clean.endsWith('/index.html')) {
      const route = `/${clean.slice(0, -'/index.html'.length)}`
      add(route)
    }
  }
  return routes
}

function humanizeAttributeKey(key: string): string {
  return key
    .replace(/[_-]+/g, ' ')
    .trim()
    .replace(/\b[a-z]/g, (ch) => ch.toUpperCase())
}

function sanitizePlainText(raw: string, maxLen: number): string {
  const withoutControls = Array.from(raw, (ch) => {
    const code = ch.charCodeAt(0)
    return code <= 0x1f || (code >= 0x7f && code <= 0x9f) ? ' ' : ch
  }).join('')
  const cleaned = withoutControls
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (cleaned.length <= maxLen) return cleaned
  return cleaned.slice(0, maxLen).trim()
}

function extractCorpusTokens(pages: readonly SitePageInput[]): Map<string, number> {
  const texts: string[] = []

  const collectFromBlocks = (blocks: readonly unknown[]): void => {
    for (const raw of blocks) {
      if (!raw || typeof raw !== 'object') continue
      const blk = raw as ComponentData
      const props = (blk.props ?? {}) as Record<string, unknown>
      for (const k of ['eyebrow', 'headline', 'subheadline', 'title', 'intro', 'summary', 'text', 'caption', 'address']) {
        if (typeof props[k] === 'string') texts.push(props[k] as string)
      }
      for (const rtKey of ['content', 'story', 'body']) {
        const doc = props[rtKey]
        if (doc && typeof doc === 'object') {
          const rtBlocks = (doc as { blocks?: unknown[] }).blocks
          if (Array.isArray(rtBlocks)) {
            for (const node of rtBlocks) {
              if (!node || typeof node !== 'object') continue
              const rec = node as { children?: unknown[]; items?: unknown[] }
              const pushInlines = (inlines: unknown[]) => {
                for (const inline of inlines) {
                  if (inline && typeof inline === 'object' && typeof (inline as { text?: unknown }).text === 'string') {
                    texts.push((inline as { text: string }).text)
                  }
                }
              }
              if (Array.isArray(rec.children)) pushInlines(rec.children)
              if (Array.isArray(rec.items)) {
                for (const item of rec.items) {
                  if (Array.isArray(item)) pushInlines(item)
                }
              }
            }
          }
        }
      }
      if (Array.isArray(props.items)) {
        for (const item of props.items) {
          if (item && typeof item === 'object') {
            const rec = item as Record<string, unknown>
            if (typeof rec.type === 'string' && rec.props) {
              collectFromBlocks([rec])
            } else {
              for (const k of ['label', 'title', 'text', 'question', 'heading', 'quote', 'name', 'summary']) {
                if (typeof rec[k] === 'string') texts.push(rec[k] as string)
              }
            }
          }
        }
      }
      for (const slotKey of ['children', 'first', 'second', 'third']) {
        if (Array.isArray(props[slotKey])) collectFromBlocks(props[slotKey] as unknown[])
      }
    }
  }

  for (const page of pages) {
    const doc = page.document as { locales?: Record<string, PageData | undefined> }
    const locales = doc?.locales ?? {}
    for (const pageData of Object.values(locales)) {
      if (!pageData) continue
      if (typeof pageData.root?.props?.description === 'string') {
        texts.push(pageData.root.props.description)
      }
      if (Array.isArray(pageData.content)) {
        collectFromBlocks(pageData.content)
      }
    }
  }

  const tf = new Map<string, number>()
  const combined = texts.join(' ').toLowerCase()
  const latinWords = combined.match(/[a-z0-9]{2,}/g) ?? []
  for (const word of latinWords) {
    if (STOPWORDS.has(word) || /^\d+$/.test(word)) continue
    tf.set(word, (tf.get(word) ?? 0) + 1)
  }

  const cjkRuns = combined.match(/[\u4e00-\u9fff]{2,}/g) ?? []
  for (const run of cjkRuns) {
    for (let i = 0; i < run.length - 1; i += 1) {
      const bigram = run.slice(i, i + 2)
      tf.set(bigram, (tf.get(bigram) ?? 0) + 1)
    }
  }

  return tf
}

function computeCosineSimilarity(vecA: ReadonlyMap<string, number>, vecB: ReadonlyMap<string, number>): number {
  if (vecA.size === 0 || vecB.size === 0) return 0
  let dot = 0
  let normA = 0
  let normB = 0
  for (const [token, countA] of vecA.entries()) {
    normA += countA * countA
    const countB = vecB.get(token)
    if (countB !== undefined) {
      dot += countA * countB
    }
  }
  for (const countB of vecB.values()) {
    normB += countB * countB
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB)
  return denom === 0 ? 0 : dot / denom
}

export function createReleaseLifecycleAndAiBuilder(deps: ReleaseLifecycleAndAiBuilderDeps): ReleaseLifecycleAndAiBuilder {
  const nowFn = deps.now ?? (() => new Date())
  const retainedByTenant = new Map<string, StoredReleaseEntry[]>()
  const corpusVectorsByTenant = new Map<string, ReadonlyMap<string, number>>()

  const currentTodayIso = (): string => nowFn().toISOString().slice(0, 10)

  const filterConfirmedUsableFacts = (facts: readonly FactRecord[], today: string): FactRecord[] =>
    facts.filter((f) => isFactUsable({ status: f.status, valid_until: f.validUntil }, today))

  const getActiveEntry = (tenantId: string): StoredReleaseEntry | null => {
    const entries = retainedByTenant.get(tenantId) ?? []
    return entries.find((e) => e.record.status === 'LIVE') ?? null
  }

  return {
    async publishWithPrewarmAndAutoRollback(input) {
      const tid = assertSafeIdentifier(input.tenantId, 'tenantId')
      const rid = assertSafeIdentifier(input.releaseId, 'releaseId')
      const host = normalizeHostname(input.hostname)
      const previousLive = getActiveEntry(tid)

      await deps.siteEngine.publishStaticRelease({
        tenantId: tid,
        releaseId: rid,
        trustLevel: input.trustLevel,
        servingState: input.servingState,
        redirectMap: input.redirectMap,
        files: input.files,
      })

      // C6-07：边缘节点关键路径预热
      const htmlRoutes = deriveHtmlRoutesFromFiles(input.files)
      const prewarmTargets = htmlRoutes.slice(0, 8)
      const prewarmedPaths: string[] = []
      for (const path of prewarmTargets) {
        const res = await deps.siteEngine.handleStorefrontRequest({
          method: 'GET',
          hostname: host,
          pathname: path,
        })
        if (res.status === 200) {
          prewarmedPaths.push(path)
        }
      }

      // C6-09：线上内置冒烟检查（必须包含首页 '/' 200 正常响应且内容非空）+ 可选自定义冒烟探针
      const checkedPaths: string[] = ['/']
      const homeRes = await deps.siteEngine.handleStorefrontRequest({
        method: 'GET',
        hostname: host,
        pathname: '/',
      })

      let smokeResult: SmokeCheckProbeResult
      if (!input.files['index.html'] || homeRes.status !== 200 || homeRes.body.trim().length === 0) {
        smokeResult = {
          passed: false,
          checkedPaths,
          failedReason: `Built-in smoke probe failed on /: HTTP ${homeRes.status}`,
        }
      } else {
        let secondaryFailure: string | null = null
        for (const extraPath of prewarmTargets.filter((p) => p !== '/').slice(0, 3)) {
          checkedPaths.push(extraPath)
          const extraRes = await deps.siteEngine.handleStorefrontRequest({
            method: 'GET',
            hostname: host,
            pathname: extraPath,
          })
          if (extraRes.status >= 400) {
            secondaryFailure = `Built-in smoke probe failed on ${extraPath}: HTTP ${extraRes.status}`
            break
          }
        }

        if (secondaryFailure) {
          smokeResult = {
            passed: false,
            checkedPaths,
            failedReason: secondaryFailure,
          }
        } else if (input.customSmokeInspector) {
          smokeResult = await input.customSmokeInspector(host)
        } else {
          smokeResult = {
            passed: true,
            checkedPaths,
          }
        }
      }

      if (!smokeResult.passed) {
        if (previousLive) {
          await deps.siteEngine.publishStaticRelease({
            tenantId: tid,
            releaseId: previousLive.record.releaseId,
            trustLevel: previousLive.trustLevel,
            servingState: previousLive.servingState,
            redirectMap: previousLive.redirectMap,
            files: previousLive.record.files,
          })
        } else {
          await deps.edgeKv.deleteRoute(host, tid)
        }

        await deps.audit?.record({
          tenantId: tid,
          actor: SYSTEM_ACTOR,
          action: 'site.publish_auto_rollback',
          targetType: 'site_release',
          targetId: rid,
          metadata: {
            rolledBackToReleaseId: previousLive?.record.releaseId ?? null,
            failedReason: smokeResult.failedReason ?? 'smoke_check_failed',
          },
        })

        const currentEntries = retainedByTenant.get(tid) ?? []
        return {
          outcome: 'AUTO_ROLLED_BACK',
          activeReleaseId: previousLive?.record.releaseId ?? null,
          prewarmedPaths,
          smokeResult,
          alertEmitted: true,
          retainedReleaseIds: currentEntries.map((e) => e.record.releaseId),
        }
      }

      const publishedAtIso = nowFn().toISOString()
      const existing = retainedByTenant.get(tid) ?? []
      const updatedEntries: StoredReleaseEntry[] = existing
        .filter((e) => e.record.releaseId !== rid)
        .map((e) => ({
          ...e,
          record: e.record.status === 'LIVE' ? { ...e.record, status: 'SUPERSEDED' as const } : e.record,
        }))

      updatedEntries.push({
        record: {
          releaseId: rid,
          tenantId: tid,
          specVersion: input.specVersion,
          publishedAtIso,
          status: 'LIVE',
          files: { ...input.files },
        },
        trustLevel: input.trustLevel,
        servingState: input.servingState,
        redirectMap: input.redirectMap ? { ...input.redirectMap } : undefined,
        hostname: host,
      })

      // C6-09：最多保留最近 10 个成功发布版本，淘汰最早的历史版本
      while (updatedEntries.length > MAX_RETAINED_RELEASES) {
        const oldestSupersedeIdx = updatedEntries.findIndex((e) => e.record.status !== 'LIVE')
        if (oldestSupersedeIdx >= 0) {
          updatedEntries.splice(oldestSupersedeIdx, 1)
        } else {
          updatedEntries.shift()
        }
      }

      retainedByTenant.set(tid, updatedEntries)

      await deps.audit?.record({
        tenantId: tid,
        actor: SYSTEM_ACTOR,
        action: 'site.release_published',
        targetType: 'site_release',
        targetId: rid,
        metadata: {
          specVersion: input.specVersion,
          previousReleaseId: previousLive?.record.releaseId ?? null,
        },
      })

      return {
        outcome: 'PUBLISHED_LIVE',
        activeReleaseId: rid,
        prewarmedPaths,
        smokeResult,
        alertEmitted: false,
        retainedReleaseIds: updatedEntries.map((e) => e.record.releaseId),
      }
    },

    async rollbackToHistoricalRelease(input) {
      const tid = assertSafeIdentifier(input.tenantId, 'tenantId')
      const targetId = assertSafeIdentifier(input.targetReleaseId, 'targetReleaseId')
      const entries = retainedByTenant.get(tid) ?? []
      const targetEntry = entries.find((e) => e.record.releaseId === targetId)
      if (!targetEntry) {
        throw new AppError('not_found', `Historical release ${targetId} is not retained or does not exist for tenant ${tid}`)
      }

      await deps.siteEngine.publishStaticRelease({
        tenantId: tid,
        releaseId: targetEntry.record.releaseId,
        trustLevel: input.trustLevel,
        servingState: targetEntry.servingState,
        redirectMap: targetEntry.redirectMap,
        files: targetEntry.record.files,
      })

      const nextEntries = entries.map((e) => ({
        ...e,
        trustLevel: e.record.releaseId === targetId ? input.trustLevel : e.trustLevel,
        record: {
          ...e.record,
          status: e.record.releaseId === targetId ? ('LIVE' as const) : e.record.status === 'LIVE' ? ('SUPERSEDED' as const) : e.record.status,
        },
      }))
      retainedByTenant.set(tid, nextEntries)

      await deps.audit?.record({
        tenantId: tid,
        actor: SYSTEM_ACTOR,
        action: 'site.release_rolled_back',
        targetType: 'site_release',
        targetId: targetId,
      })

      return { activeReleaseId: targetId }
    },

    listRetainedReleases(tenantId) {
      const tid = assertSafeIdentifier(tenantId, 'tenantId')
      return (retainedByTenant.get(tid) ?? []).map((e) => e.record)
    },

    computeDraftVsLiveDiff(input) {
      const tid = assertSafeIdentifier(input.tenantId, 'tenantId')
      const currentLive = getActiveEntry(tid)
      const liveReleaseId = currentLive?.record.releaseId ?? null
      const liveSpecVersion = currentLive?.record.specVersion ?? null

      const effectiveLivePages: readonly { readonly route: string; readonly contentFingerprint: string }[] =
        input.livePages ??
        (currentLive
          ? deriveHtmlRoutesFromFiles(currentLive.record.files).flatMap((route) => {
              const fileKey = route === '/' ? 'index.html' : `${route.slice(1)}/index.html`
              const rawContent = currentLive.record.files[fileKey]?.content ?? ''
              if (rawContent.includes('data-buyer-page="') || rawContent.includes('data-buyer-inquiry-flow="') || rawContent.includes('data-report-entry="')) {
                return []
              }
              return [
                {
                  route,
                  contentFingerprint: createHash('sha256').update(rawContent, 'utf8').digest('hex'),
                },
              ]
            })
          : [])

      const liveByRoute = new Map<string, string>()
      for (const page of effectiveLivePages) {
        liveByRoute.set(normalizeRoutePath(page.route), page.contentFingerprint)
      }

      const draftByRoute = new Map<string, string>()
      for (const page of input.draftPages) {
        draftByRoute.set(normalizeRoutePath(page.route), page.contentFingerprint)
      }

      const addedRoutes: string[] = []
      const modifiedRoutes: string[] = []
      const removedRoutes: string[] = []

      for (const [route, draftFp] of draftByRoute.entries()) {
        const liveFp = liveByRoute.get(route)
        if (liveFp === undefined) {
          addedRoutes.push(route)
        } else if (liveFp !== draftFp) {
          modifiedRoutes.push(route)
        }
      }

      for (const route of liveByRoute.keys()) {
        if (!draftByRoute.has(route)) {
          removedRoutes.push(route)
        }
      }

      const hasUnpublishedChanges = addedRoutes.length > 0 || modifiedRoutes.length > 0 || removedRoutes.length > 0

      return {
        hasUnpublishedChanges,
        liveReleaseId,
        liveSpecVersion,
        draftSpecVersion: input.draftSpecVersion,
        addedRoutes,
        modifiedRoutes,
        removedRoutes,
      }
    },

    planSiteNavigationTree(input) {
      const nodes: PlannedNavNode[] = [{ pageType: 'HOME', route: '/', labelEn: 'Home', labelZh: '首页' }]

      if (input.productCount >= 10) {
        nodes.push({ pageType: 'CATEGORY', route: '/categories/:slug', labelEn: 'Categories', labelZh: '产品分类' })
      }
      if (input.productCount > 0) {
        nodes.push({ pageType: 'PRODUCT', route: '/products/:slug', labelEn: 'Products', labelZh: '产品中心' })
      }

      nodes.push({ pageType: 'ABOUT', route: '/about', labelEn: 'About Us', labelZh: '关于我们' })

      if (input.companyType === 'MANUFACTURER' || input.companyType === 'COMBINED') {
        nodes.push({ pageType: 'FACTORY', route: '/factory', labelEn: 'Factory & QC', labelZh: '工厂与品控' })
      }
      if (input.hasOemCapability) {
        nodes.push({ pageType: 'OEM', route: '/oem', labelEn: 'OEM / ODM', labelZh: '定制代工' })
      }
      if (input.hasEngineeringDownloads) {
        nodes.push({ pageType: 'DOWNLOADS', route: '/downloads', labelEn: 'Downloads', labelZh: '资料下载' })
      }
      if (input.hasTechnicalArticles) {
        nodes.push({ pageType: 'ARTICLE_LIST', route: '/articles', labelEn: 'Technical Guides', labelZh: '技术指南' })
        nodes.push({ pageType: 'ARTICLE', route: '/articles/:slug', labelEn: 'Article Detail', labelZh: '文章详情' })
      }

      nodes.push(
        { pageType: 'FAQ', route: '/faq', labelEn: 'FAQ', labelZh: '常见问题' },
        { pageType: 'CONTACT', route: '/contact', labelEn: 'Contact', labelZh: '联系我们' },
        { pageType: 'PRIVACY', route: '/privacy', labelEn: 'Privacy Policy', labelZh: '隐私政策' },
        { pageType: 'TERMS', route: '/terms', labelEn: 'Terms of Use', labelZh: '使用条款' },
        { pageType: 'NOT_FOUND', route: '/404', labelEn: 'Page Not Found', labelZh: '页面未找到' },
      )

      return nodes
    },

    selectIndustryPageBlocks(input) {
      const today = currentTodayIso()
      const usableFacts = filterConfirmedUsableFacts(input.confirmedFacts, today)
      const certFacts = usableFacts.filter((f) => f.subjectType === 'CERTIFICATE')
      const statFacts = usableFacts.filter((f) => f.subjectType === 'FACTORY' || f.subjectType === 'PRODUCT' || f.subjectType === 'COMPANY')

      const requestedTypes = input.pack.pagePresets?.[input.pageType] ??
        DEFAULT_PAGE_PRESETS[input.pageType] ?? ['Hero', 'RichText', 'CtaBanner', 'InquiryForm']

      const blocks: ComponentData[] = []
      let idx = 0
      for (const blockType of requestedTypes) {
        const def = deps.blockRegistry.get(blockType)
        if (!def) continue
        const reqs = def.requires ?? []
        if (reqs.includes('customer_logo_consent') || reqs.includes('testimonial_evidence')) {
          continue
        }
        if (blockType === 'CertificateWall' && certFacts.length === 0) {
          continue
        }

        idx += 1
        const blockId = `${input.pageType.toLowerCase()}-${blockType.toLowerCase()}-${idx}`
        const overrides: Record<string, unknown> = {}

        if (blockType === 'Hero') {
          overrides.headline = sanitizePlainText(`${humanizeAttributeKey(input.pack.code)} Export Solutions`, 90)
          overrides.subheadline = 'Verified specifications and direct export support.'
        } else if (blockType === 'FactoryStats' && statFacts.length > 0) {
          overrides.title = 'Verified Capabilities'
          overrides.items = statFacts.slice(0, 6).map((f) => ({
            label: sanitizePlainText(humanizeAttributeKey(f.attributeKey), 60),
            value: factRef(f.id),
          }))
        } else if (blockType === 'CertificateWall' && certFacts.length > 0) {
          overrides.title = 'Quality Certifications'
          overrides.source = {
            kind: 'selected',
            certificates: certFacts.slice(0, 24).map((f) => factRef(f.id)),
          }
        } else if (blockType === 'SpecTable' && statFacts.length > 0) {
          overrides.title = 'Key Specifications'
          overrides.source = {
            kind: 'rows',
            rows: statFacts.slice(0, 12).map((f) => ({
              label: sanitizePlainText(humanizeAttributeKey(f.attributeKey), 80),
              value: factRef(f.id),
            })),
          }
        }

        blocks.push(instantiateBlock(deps.blockRegistry, blockType, blockId, overrides))
      }

      return blocks
    },

    pruneBlocksMissingConfirmedFacts(input) {
      const factStates = new Map<string, FactState>()
      for (const [id, fact] of input.confirmedFacts.entries()) {
        factStates.set(id.toLowerCase(), {
          status: fact.status,
          valid_until: fact.validUntil,
        })
      }

      const hiddenBlockIds: string[] = []

      const pruneList = (blocks: readonly ComponentData[]): ComponentData[] => {
        const kept: ComponentData[] = []
        for (const rawBlock of blocks) {
          const cloned = structuredClone(rawBlock)
          const def = deps.blockRegistry.get(cloned.type)
          const props = cloned.props as Record<string, unknown>

          for (const slotName of def?.slots ?? []) {
            if (Array.isArray(props[slotName])) {
              props[slotName] = pruneList(props[slotName] as ComponentData[])
            }
          }

          const problems = checkFactRefs(cloned, factStates, input.today)
          if (problems.length > 0) {
            hiddenBlockIds.push(cloned.props.id)
          } else {
            kept.push(cloned)
          }
        }
        return kept
      }

      const clonedRoot = structuredClone(input.pageData.root)
      const prunedContent = pruneList(input.pageData.content)

      return {
        prunedPageData: {
          root: clonedRoot,
          content: prunedContent,
          ...(input.pageData.zones ? { zones: structuredClone(input.pageData.zones) } : {}),
        },
        hiddenBlockIds,
      }
    },

    assignMerchantAssetsToSlots(input) {
      const publishableAssets = input.availableAssets.filter((a) => a.publishable && a.width > 0 && a.height > 0)
      const usedAssetIds = new Set<string>()
      const assignments: Record<string, { readonly assetId: string | null; readonly placeholderNeeded: boolean }> = {}

      const originPenalty = (origin: 'MERCHANT' | 'LICENSED_STOCK' | 'AI'): number => {
        if (origin === 'MERCHANT') return 0
        if (origin === 'LICENSED_STOCK') return 0.15
        return 0.3
      }

      // 优先分配要求真实实拍图的槽位，确保真实商户实拍图不会被普通装饰槽位抢占
      const orderedSlots = [...input.slots].sort((a, b) => Number(b.requiresRealMerchantPhoto) - Number(a.requiresRealMerchantPhoto))

      for (const slot of orderedSlots) {
        const candidates = publishableAssets.filter((asset) => {
          if (slot.requiresRealMerchantPhoto && asset.origin !== 'MERCHANT') {
            return false
          }
          return true
        })

        if (candidates.length === 0) {
          assignments[slot.slotId] = {
            assetId: null,
            placeholderNeeded: true,
          }
          continue
        }

        const unusedCandidates = candidates.filter((a) => !usedAssetIds.has(a.assetId))
        const pool = unusedCandidates.length > 0 ? unusedCandidates : candidates

        const best = [...pool].sort((left, right) => {
          const leftRatioDiff = Math.abs(left.width / left.height - slot.preferredAspectRatio)
          const rightRatioDiff = Math.abs(right.width / right.height - slot.preferredAspectRatio)
          const leftScore = leftRatioDiff + originPenalty(left.origin)
          const rightScore = rightRatioDiff + originPenalty(right.origin)
          return leftScore - rightScore
        })[0]

        if (!best) {
          assignments[slot.slotId] = {
            assetId: null,
            placeholderNeeded: true,
          }
        } else {
          usedAssetIds.add(best.assetId)
          assignments[slot.slotId] = {
            assetId: best.assetId,
            placeholderNeeded: false,
          }
        }
      }

      // 按原始槽位顺序组织输出键顺序
      const orderedOutput: Record<string, { readonly assetId: string | null; readonly placeholderNeeded: boolean }> = {}
      for (const slot of input.slots) {
        orderedOutput[slot.slotId] = assignments[slot.slotId] ?? { assetId: null, placeholderNeeded: true }
      }
      return orderedOutput
    },

    draftFaqAndSelectionGuide(input) {
      const today = currentTodayIso()
      const usableFacts = filterConfirmedUsableFacts(input.confirmedFacts, today)
      const isZh = input.locale.toLowerCase().startsWith('zh')

      const matchFactsForText = (queryText: string): FactRecord[] => {
        const qLower = queryText.toLowerCase()
        const qTokens = (qLower.match(/[a-z0-9]{2,}/g) ?? []).filter((t) => !STOPWORDS.has(t))
        const scored = usableFacts
          .map((fact) => {
            const keyTokens = fact.attributeKey.toLowerCase().split(/[_-]+/)
            const formatted = formatFactValue(fact.value, input.locale).toLowerCase()
            let score = 0
            for (const qt of qTokens) {
              if (keyTokens.some((kt) => kt === qt || (qt.length >= 3 && kt.includes(qt)) || (kt.length >= 3 && qt.includes(kt)))) {
                score += 3
              }
              if (formatted.includes(qt)) {
                score += 2
              }
              if ((qt === 'minimum' || qt === 'order' || qt === 'quantity' || qt === 'trial') && fact.attributeKey.toLowerCase().includes('moq')) {
                score += 4
              }
              if ((qt === 'ingress' || qt === 'protection' || qt === 'waterproof') && fact.attributeKey.toLowerCase().includes('ip')) {
                score += 4
              }
              if ((qt === 'certification' || qt === 'certified' || qt === 'quality') && fact.subjectType === 'CERTIFICATE') {
                score += 3
              }
            }
            return { fact, score }
          })
          .filter((entry) => entry.score > 0)
          .sort((a, b) => b.score - a.score)

        if (scored.length > 0) {
          return scored.slice(0, 2).map((s) => s.fact)
        }
        return usableFacts.slice(0, 1)
      }

      const composeAnswer = (matchedFacts: readonly FactRecord[]): { answer: string; sourceFactIds: string[] } => {
        if (matchedFacts.length === 0) {
          return {
            answer: isZh ? '请联系工程团队获取经确认的产品技术参数。' : 'Please contact our sales engineering team for confirmed project specifications.',
            sourceFactIds: [],
          }
        }
        const summary = matchedFacts.map((f) => `${humanizeAttributeKey(f.attributeKey)}: ${formatFactValue(f.value, input.locale)}`).join('; ')
        return {
          answer: isZh ? `经核实的指标如下：${summary}。` : `Confirmed specification: ${summary}.`,
          sourceFactIds: matchedFacts.map((f) => f.id),
        }
      }

      const faqItems: { readonly question: string; readonly answer: string; readonly sourceFactIds: readonly string[] }[] = []

      for (const seed of input.pack.faqSeeds ?? []) {
        const question = isZh ? seed.questionZh : seed.questionEn
        const matched = matchFactsForText(`${seed.questionEn} ${seed.answerGuideEn ?? ''}`)
        const { answer, sourceFactIds } = composeAnswer(matched)
        faqItems.push({ question, answer, sourceFactIds })
      }

      for (const buyerQuestion of input.historicalBuyerQuestions) {
        const trimmed = buyerQuestion.trim()
        if (!trimmed) continue
        const matched = matchFactsForText(trimmed)
        const { answer, sourceFactIds } = composeAnswer(matched)
        faqItems.push({ question: trimmed, answer, sourceFactIds })
      }

      if (faqItems.length === 0 && usableFacts.length > 0) {
        const { answer, sourceFactIds } = composeAnswer(usableFacts.slice(0, 2))
        faqItems.push({
          question: isZh ? '核心产品规格与认证情况如何？' : 'What are your confirmed product specifications and certifications?',
          answer,
          sourceFactIds,
        })
      }

      const productSpecs = usableFacts.filter((f) => f.subjectType === 'PRODUCT' || f.subjectType === 'VARIANT')
      const factorySpecs = usableFacts.filter((f) => f.subjectType === 'FACTORY' || f.subjectType === 'COMPANY')
      const certSpecs = usableFacts.filter((f) => f.subjectType === 'CERTIFICATE')

      const formatBulletLine = (list: readonly FactRecord[], fallback: string): string =>
        list.length > 0 ? list.map((f) => `${humanizeAttributeKey(f.attributeKey)}: ${formatFactValue(f.value, input.locale)}`).join('; ') : fallback

      const industryName = humanizeAttributeKey(input.pack.code)
      const technicalArticleTitle = isZh ? `${industryName} 采购选型与核实参数指南` : `${industryName} Buyer Selection & Verified Specification Guide`

      const technicalArticleSections: { readonly heading: string; readonly body: string }[] = [
        {
          heading: isZh ? '核心性能指标对比' : 'Core Performance Parameters',
          body: formatBulletLine(
            productSpecs,
            isZh ? '依据已确认的产品参数评估工况匹配度。' : 'Evaluate operating conditions based on confirmed product specifications.',
          ),
        },
        {
          heading: isZh ? '产能交付与起订要求' : 'Order Fulfilment & MOQ Terms',
          body: formatBulletLine(
            factorySpecs,
            isZh ? '支持按确认的交付周期安排试单与批量生产。' : 'Trial and volume orders are scheduled against confirmed factory capacity.',
          ),
        },
        {
          heading: isZh ? '质量体系与合规认证' : 'Compliance & Quality Certifications',
          body: formatBulletLine(
            certSpecs,
            isZh ? '出口批次严格遵循目标市场有效认证标准。' : 'Shipments comply with active, verified quality management certifications.',
          ),
        },
      ]

      return {
        faqItems,
        technicalArticleTitle,
        technicalArticleSections,
      }
    },

    regenerateSingleBlockOnly(input) {
      const today = currentTodayIso()
      const usableFacts = filterConfirmedUsableFacts(input.confirmedFacts, today)
      const factSummary = usableFacts.map((f) => `${humanizeAttributeKey(f.attributeKey)}: ${formatFactValue(f.value, 'en')}`).join('; ')
      const cleanInstruction = sanitizePlainText(input.instruction, 240)
      const synthesizedParagraph = sanitizePlainText(
        factSummary ? `${cleanInstruction} Verified data: ${factSummary}.` : cleanInstruction || 'Updated verified export specification section.',
        1000,
      )

      let found = false

      const updateBlock = (block: ComponentData): ComponentData => {
        if (block.props.id === input.targetBlockId) {
          found = true
          const next = structuredClone(block)
          const props = next.props as Record<string, unknown>

          switch (next.type) {
            case 'RichText': {
              props.content = {
                blocks: [
                  {
                    type: 'p',
                    children: [{ text: synthesizedParagraph }],
                  },
                ],
              }
              return next
            }
            case 'Hero': {
              props.headline = sanitizePlainText(cleanInstruction || 'Verified Industrial Export Solutions', 90)
              props.subheadline = sanitizePlainText(factSummary || synthesizedParagraph, 220)
              return next
            }
            case 'CtaBanner': {
              props.headline = sanitizePlainText(cleanInstruction || 'Request Confirmed Engineering Specs', 90)
              props.text = sanitizePlainText(factSummary || synthesizedParagraph, 200)
              return next
            }
            case 'Faq': {
              props.items = [
                {
                  question: sanitizePlainText(cleanInstruction || 'What specifications are confirmed?', 200),
                  answer: {
                    blocks: [{ type: 'p', children: [{ text: synthesizedParagraph }] }],
                  },
                },
              ]
              return next
            }
            default: {
              if (typeof props.title === 'string') {
                props.title = sanitizePlainText(cleanInstruction || 'Updated Section', 80)
              } else if (typeof props.headline === 'string') {
                props.headline = sanitizePlainText(cleanInstruction || 'Updated Headline', 90)
              } else if (typeof props.text === 'string') {
                props.text = sanitizePlainText(synthesizedParagraph, 80)
              }
              return next
            }
          }
        }

        const def = deps.blockRegistry.get(block.type)
        const slots = def?.slots ?? []
        if (slots.length === 0) {
          return structuredClone(block)
        }

        const cloned = structuredClone(block)
        const props = cloned.props as Record<string, unknown>
        for (const slotKey of slots) {
          if (Array.isArray(props[slotKey])) {
            props[slotKey] = (props[slotKey] as ComponentData[]).map((child) => updateBlock(child))
          }
        }
        return cloned
      }

      const nextContent = input.pageData.content.map((block) => updateBlock(block))
      if (!found) {
        throw new AppError('not_found', `Target block ${input.targetBlockId} not found in pageData`)
      }

      return {
        root: structuredClone(input.pageData.root),
        content: nextContent,
        ...(input.pageData.zones ? { zones: structuredClone(input.pageData.zones) } : {}),
      }
    },

    registerTenantSiteCorpusAndCheckSimilarity(input) {
      const tid = assertSafeIdentifier(input.tenantId, 'tenantId')
      const threshold = input.threshold ?? 0.75
      const candidateVector = extractCorpusTokens(input.pages)

      let maxCosineSimilarity = 0
      let mostSimilarTenantId: string | null = null

      for (const [otherTenantId, otherVector] of corpusVectorsByTenant.entries()) {
        if (otherTenantId === tid) continue
        const sim = computeCosineSimilarity(candidateVector, otherVector)
        if (sim > maxCosineSimilarity) {
          maxCosineSimilarity = sim
          mostSimilarTenantId = otherTenantId
        }
      }

      const isUniqueEnough = maxCosineSimilarity < threshold
      corpusVectorsByTenant.set(tid, candidateVector)

      return {
        maxCosineSimilarity,
        mostSimilarTenantId,
        passesUniquenessGate: isUniqueEnough,
      }
    },
  }
}
