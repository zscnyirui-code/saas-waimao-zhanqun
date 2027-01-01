// 编辑器预检与正式发布服务端逻辑（P0-1 / ADM-EDITOR-PUBLISH-RELEASE / C6-MERCHANT-PUBLISH-PG / ADM-EDITOR-PUBLISH-PAGE-REVISION-GUARD / LAUNCH-P0-PUBLISH-ATOMIC-EDGE / C6-EDITOR-LOCALE-SNAPSHOT / LEGAL-RESIGN-GATE-ENFORCE）：
// 预检（preflightEditorPublish）只做结构、必需区块、事实绑定与已确认事实校验，不落库、不切版；
// 发布准备边界（prepareGuardedEditorPublish）：在创建任何数据库发布候选之前，于当前可信成员会话与 site.publish 权限内
// 只读核对授权站点、页面、启用语种、预期已保存草稿版本（以及画布与该已存草稿版本的一致性）与必签协议最新生效版本接受记录；
// 不可确认、页面不受支持、草稿并发更新/版本过期、未接受最新必签协议或异站时立即拒绝，绝不退回发布首页或当前最新版，也不产生任何数据库发布状态；
// 换语发布快照继承边界（C6-EDITOR-LOCALE-SNAPSHOT）：组装新版发布候选时，首页仅纳入本次经校验发布的语种与上一版唯一 LIVE 已批准
// 且当前站点（site.locales）仍启用的其他有效首页语言快照，绝不夹带任何尚未批准发布的草稿或已停用语种，历史旧版快照不可变；
// 正式发布（runPublishRelease）在校验有效发布目标后，预分配候选 releaseId 与严格对齐的 storagePrefix（releases/<tenantId>/<releaseId>/），
// 经 @platform/db-repositories 的 publishSiteReleaseInDb（1012/1013 c6_member_publish_release）执行数据库质检并在同一数据库事务提交前（beforeCommitLive）
// 完成静态站点编译、对象上传与边缘路由切换：
//   - 缺有效发布目标时失败关闭（不写库、不谎报成功）；
//   - 质检阻断时在库内保留 FAILED 版本与质检报告，不动当前线上指针与买家站点内容；
//   - 静态产物上传中断时整体回滚数据库发布事务，保持既有 V1 数据库指针、边缘路由与买家正文一致不变。
import { randomUUID } from 'node:crypto'
import { isSiteLocale, OPEN_SITE_LOCALES, type SiteLocale, toAppError } from '@platform/core'
import type { Db } from '@platform/db'
import { createPgDatabaseRepositories, type PgSiteReleaseSummary } from '@platform/db-repositories'
import { readMemberTenantState } from '@platform/db-repositories/member-tenant-state'
import { isEnabledAdminLocale } from '@platform/i18n'
import { PAGE_TEMPLATE_VERSION } from '@platform/renderer'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { isValidRoute, normalizeStoredPage, PAGE_TYPES, type PageData, type PageType, SITESPEC_SCHEMA_VERSION } from '@platform/sitespec'
import { getLocale } from 'next-intl/server'
import { demoHomePage, type EditorLocale, requiredBlockIdsOf } from '@/app/editor/demo-page'
import { assertFactBindingsUnchanged, assertRequiredBlocksKept, type FactBinding, fromPuckData } from '@/editor/puck-data'
import { deepEqual } from '@/editor/tree'
import { loadLiveSiteContent } from '@/server/brand-publish'
import { buildOnLiveRelease } from '@/server/campaign-release'
import { type PublishNotice, publishNotices, releaseCertificationFindings } from '@/server/certification-claims'
import { getDb } from '@/server/db'
import { exampleBlockNotices } from '@/server/example-notices'
import { checkPublishPermissionAndLegalGate, evaluateTenantLegalPublishGateInTx, type PendingLegalDocItem } from '@/server/legal-resign-gate'
import {
  type AssembledMerchantSitePayload,
  type AuthoredSpecPageEntry,
  assembleMerchantSiteSpecFromDb,
  compileAndCutoverStorefrontRelease,
  configureStorefrontPublishTarget,
  type DefaultStorefrontPublishBundle,
  getConfiguredStorefrontPublishTarget,
  getDefaultStorefrontPublishBundle,
  heldArticle,
  isWithdrawnWhilePublishing,
  type LiveSiteContent,
  loadConfirmedFactsForSiteSpec,
  normalizePageDataForCompile,
  omittedPicturesOf,
  resetDefaultStorefrontPublishBundle,
  resolveEffectiveStorefrontPublishTarget,
  type StorefrontPublishTarget,
  withdrawnText,
} from '@/server/merchant-site-compile'
import { bindingsOf, loadHomeDraft, missingFactIssues } from '@/server/pages'
import { readReleaseQaReport } from '@/server/release-qa-report'
import { type AdminSession, requireSession } from '@/server/session'
import { isTranslatableLocale, untranslatedPages } from '@/server/site-translation'

export {
  configureStorefrontPublishTarget,
  type DefaultStorefrontPublishBundle,
  getConfiguredStorefrontPublishTarget,
  getDefaultStorefrontPublishBundle,
  type PendingLegalDocItem,
  resetDefaultStorefrontPublishBundle,
  resolveEffectiveStorefrontPublishTarget,
  type StorefrontPublishTarget,
}

export interface EditorPublishTargetInput {
  readonly siteId?: string | null
  readonly pageId?: string | null
  readonly expectedDraftVersion?: number | null
}

export interface PublishActionOptions {
  readonly target?: unknown
  readonly hasExplicitTarget?: boolean
  readonly storefrontTarget?: StorefrontPublishTarget | null
  /** Publish the target page only: every other page and the site settings stay as they are live, whatever the drafts hold */
  readonly onlyTargetPage?: boolean
  /** The session the caller already resolved for this action; read here when absent. */
  readonly session?: AdminSession
  /** Content Hub article page explicitly approved for this publish transaction (verified facts + under monthly cap). */
  readonly publishingArticlePageId?: string
}

export type PublishReleaseResult =
  | {
      ok: true
      siteId: string
      specVersionId: string
      releaseId: string
      qaReportId?: string | null
      version: number
      status: PgSiteReleaseSummary['status']
      storagePrefix: string | null
      /** articles this release leaves out, and why */
      notices?: PublishNotice[]
    }
  | {
      ok: false
      code: 'validation_failed'
      issues: string[]
      /** For each issue, the screen where it is fixed */
      fixes?: string[]
      /** Set when the refusal is for pages without a translation */
      untranslated?: readonly { locale: SiteLocale; route: string }[]
      releaseId?: string
      qaReportId?: string
    }
  | {
      ok: false
      code: 'legal_reconsent_required'
      message: string
      issues: string[]
      pendingDocs: readonly PendingLegalDocItem[]
      reconsentUrl: string
    }
  | { ok: false; code: 'no_site'; message: string }
  | { ok: false; code: 'live_site_required'; message: string }
  | { ok: false; code: 'conflict'; message: string; reason?: 'withdrawn_while_publishing' }
  | { ok: false; code: 'forbidden'; message: string }
  | { ok: false; code: 'failed'; message: string }

type PreflightOutcome =
  | {
      ok: true
      page: PageData
      db: Db | null
      siteId?: string
      pageId?: string
      pageType?: PageType
      route?: string
      draftVersion?: number
    }
  | { ok: false; issues: string[] }

type GuardedPreparationOutcome =
  | {
      readonly ok: true
      readonly db: Db
      readonly siteId: string
      readonly pageId: string
      readonly pageType: PageType
      readonly route: string
      readonly draftVersion: number
      readonly page: PageData
    }
  | {
      readonly ok: false
      readonly result: Exclude<PublishReleaseResult, { ok: true }>
    }

interface ApprovedLiveHomeEntry {
  readonly id: string | null
  readonly document: PageData
}

interface LiveHomeLocaleContext {
  readonly siteFound: boolean
  readonly isActiveLocaleEnabled: boolean
  readonly enabledLocales: readonly SiteLocale[]
  readonly persistedHomeId: string | null
  readonly approvedLiveHomeByLocale: ReadonlyMap<SiteLocale, ApprovedLiveHomeEntry>
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const UNSUPPORTED_EDITOR_PUBLISH_PAGE_TYPES = new Set<string>(['CATEGORY', 'PRODUCT', 'ARTICLE'])

const asLocale = (v: unknown): EditorLocale => (v === 'en' ? 'en' : 'zh-CN')
// 编辑器只出 en / zh-CN；第二语言（C5-07）从“网站语言”页发布
const parseEditorLocale = (v: unknown): SiteLocale | null => (isTranslatableLocale(v) ? v : null)

function isSupportedEditorPublishPage(rawPageType: string, route: string): rawPageType is PageType {
  if (!(PAGE_TYPES as readonly string[]).includes(rawPageType)) return false
  if (UNSUPPORTED_EDITOR_PUBLISH_PAGE_TYPES.has(rawPageType)) return false
  if (route.includes(':slug')) return false
  return isValidRoute(route, rawPageType as PageType)
}

function parseApprovedHomePagesFromSpec(specJson: unknown): Map<SiteLocale, ApprovedLiveHomeEntry> {
  const out = new Map<SiteLocale, ApprovedLiveHomeEntry>()
  if (!specJson || typeof specJson !== 'object' || Array.isArray(specJson)) return out
  const rawPages = (specJson as { pages?: unknown }).pages
  if (!Array.isArray(rawPages)) return out

  for (const item of rawPages) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const entry = item as {
      id?: unknown
      route?: unknown
      type?: unknown
      locale?: unknown
      document?: unknown
    }
    const entryId = typeof entry.id === 'string' ? entry.id : null

    // 1) AuthoredSpecPageEntry 形态：{ id, route: '/', locale, document: PageData }
    if (entry.route === '/' && isSiteLocale(entry.locale)) {
      if (out.has(entry.locale)) continue
      const parsed = fromPuckData(normalizeStoredPage(entry.document), FULL_BLOCK_REGISTRY)
      if (parsed.ok) {
        out.set(entry.locale, { id: entryId, document: parsed.page })
      }
      continue
    }

    // 2) SitePageInput 形态：{ id, type: 'HOME', route: '/', document: { locales: Record<SiteLocale, PageData> } }
    if (
      (entry.type === 'HOME' || entry.route === '/') &&
      entry.locale === undefined &&
      entry.document &&
      typeof entry.document === 'object' &&
      !Array.isArray(entry.document)
    ) {
      const localesMap = (entry.document as { locales?: unknown }).locales
      if (!localesMap || typeof localesMap !== 'object' || Array.isArray(localesMap)) continue
      for (const [loc, rawDoc] of Object.entries(localesMap as Record<string, unknown>)) {
        if (!isSiteLocale(loc) || out.has(loc)) continue
        const parsed = fromPuckData(normalizeStoredPage(rawDoc), FULL_BLOCK_REGISTRY)
        if (parsed.ok) {
          out.set(loc, { id: entryId, document: parsed.page })
        }
      }
    }
  }
  return out
}

const fallbackAllowed = (l: SiteLocale) => (OPEN_SITE_LOCALES as readonly string[]).includes(l)

function translationRefusal(untranslated: { locale: SiteLocale; route: string }[], ui: 'en' | 'zh-CN') {
  if (untranslated.length === 0) return null
  const list = untranslated.map((u) => `${u.route} (${u.locale})`).join(', ')
  return {
    ok: false as const,
    code: 'validation_failed' as const,
    untranslated,
    issues: [
      ui === 'en'
        ? `Not published: these pages have no translation yet: ${list}. Fill them in under Site → Languages, or remove that language there.`
        : `未发布：这些页面还没有译文：${list}。请到“网站 → 网站语言”补齐，或在那里去掉这门语言。`,
    ],
  }
}

/**
 * The same rule for a publish of the whole site as it stands: a second language that is already live needs every page
 * translated. One that never went live is left out until its pages are all there.
 */
export async function checkSiteTranslations(db: Db, session: AdminSession, siteId: string, defaultLocale: SiteLocale) {
  const live = await readLiveHomeLocaleContext({ db, session, siteId, activeLocale: defaultLocale })
  const publishLocales: SiteLocale[] = [defaultLocale]
  const untranslated: { locale: SiteLocale; route: string }[] = []
  const leftOut: LeftOutLanguage[] = []
  const held = await readBlockedUnpublishedArticles(db, session, undefined)
  for (const locale of live.enabledLocales.filter((l) => l !== defaultLocale)) {
    // Nowhere in the console can this language be translated: holding the publish for it would never end
    if (!isTranslatableLocale(locale)) {
      leftOut.push({ locale, routes: [] })
      continue
    }
    const missing = fallbackAllowed(locale) ? [] : (await untranslatedPages(db, session, [locale])).filter((u) => !held.routes.has(u.route))
    if (missing.length === 0) publishLocales.push(locale)
    else if (live.approvedLiveHomeByLocale.has(locale)) untranslated.push(...missing)
    else leftOut.push({ locale, routes: missing.map((u) => u.route) })
  }
  return { publishLocales, untranslated, leftOut }
}

/** A language a publish goes out without: no routes means the console cannot produce it yet. */
export type LeftOutLanguage = { readonly locale: SiteLocale; readonly routes: readonly string[] }

/** Said before and after the publish that turns a site in a language nobody can produce into an English one. */
export function englishInsteadNotice(locale: string, ui: 'en' | 'zh-CN', done: boolean): PublishNotice {
  const name = new Intl.DisplayNames([ui], { type: 'language' }).of(locale) ?? locale
  const text =
    ui === 'en'
      ? `The site cannot be produced in ${name} yet, so it ${done ? 'was' : 'will be'} published in English and marked as English.`
      : `网站暂时还不能生成${name}，${done ? '本次已' : '将'}按英语发布，并标记为英语网站。`
  return { text }
}

export function leftOutLanguageNotices(leftOut: readonly LeftOutLanguage[], ui: 'en' | 'zh-CN'): PublishNotice[] {
  const names = new Intl.DisplayNames([ui], { type: 'language' })
  return leftOut.map(({ locale, routes }) => {
    const name = names.of(locale) ?? locale
    if (routes.length === 0) {
      // nothing to link to: no screen can produce this language yet
      const text =
        ui === 'en'
          ? `${name} was left out: the site cannot be produced in this language yet. It can be produced in ${OPEN_SITE_LOCALES.map((l) => names.of(l) ?? l).join(', ')}.`
          : `${name}本次未发布：网站暂时还不能生成这门语言。目前可以生成：${OPEN_SITE_LOCALES.map((l) => names.of(l) ?? l).join('、')}。`
      return { text }
    }
    const text =
      ui === 'en'
        ? `${name} was left out: these pages have no translation yet: ${routes.join(', ')}. Translate them under Site → Languages, then publish again.`
        : `${name}本次未发布：这些页面还没有译文：${routes.join('、')}。请到“网站 → 网站语言”补齐后再发布。`
    return { text, href: '/site/languages' }
  })
}

async function readLiveHomeLocaleContext(params: {
  readonly db: Db
  readonly session: AdminSession
  readonly siteId: string
  readonly activeLocale: SiteLocale
}): Promise<LiveHomeLocaleContext> {
  const { db, session, siteId, activeLocale } = params
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx): Promise<LiveHomeLocaleContext> => {
    const siteRes = await tx.query<{
      id: string
      locales: string[] | null
      current_release_id: string | null
      home_page_id: string | null
    }>(
      `SELECT s.id,
              s.locales,
              s.current_release_id,
              (SELECT p.id
                 FROM page p
                WHERE p.tenant_id = s.tenant_id AND p.site_id = s.id AND p.page_type = 'HOME'
                ORDER BY p.created_at ASC, p.id ASC
                LIMIT 1) AS home_page_id
         FROM site s
        WHERE s.id = $1::uuid AND s.tenant_id = $2::uuid`,
      [siteId, session.tenantId],
    )
    const siteRow = siteRes.rows[0]
    if (!siteRow) {
      return {
        siteFound: false,
        isActiveLocaleEnabled: true,
        enabledLocales: [activeLocale],
        persistedHomeId: null,
        approvedLiveHomeByLocale: new Map(),
      }
    }

    const rawLocales = Array.isArray(siteRow.locales) ? siteRow.locales : []
    const isActiveLocaleEnabled = rawLocales.includes(activeLocale)
    const enabledLocales: SiteLocale[] = []
    const seenLocales = new Set<SiteLocale>()
    for (const rawLoc of rawLocales) {
      if (isSiteLocale(rawLoc) && !seenLocales.has(rawLoc)) {
        seenLocales.add(rawLoc)
        enabledLocales.push(rawLoc)
      }
    }

    const liveRes = await tx.query<{
      release_id: string
      spec_version_id: string | null
      spec_json: unknown
    }>(
      `SELECT r.id AS release_id,
              r.spec_version_id,
              v.spec AS spec_json
         FROM site_release r
         LEFT JOIN site_spec_version v
           ON v.tenant_id = r.tenant_id
          AND v.site_id = r.site_id
          AND v.id = r.spec_version_id
          AND v.status = 'APPROVED'
        WHERE r.tenant_id = $1::uuid
          AND r.site_id = $2::uuid
          AND r.status = 'LIVE'
          AND ($3::uuid IS NULL OR r.id = $3::uuid)
        LIMIT 1`,
      [session.tenantId, siteId, siteRow.current_release_id],
    )
    const liveRow = liveRes.rows[0]
    let approvedLiveHomeByLocale = new Map<SiteLocale, ApprovedLiveHomeEntry>()

    if (liveRow?.spec_json) {
      approvedLiveHomeByLocale = parseApprovedHomePagesFromSpec(liveRow.spec_json)
    } else if (liveRow && !liveRow.spec_version_id) {
      const rpRes = await tx.query<{ page_id: string; locales: Record<string, unknown> | null }>(
        `SELECT rp.page_id,
                (pv.data -> 'locales') AS locales
           FROM release_page rp
           JOIN page_version pv
             ON pv.tenant_id = rp.tenant_id
            AND pv.page_id = rp.page_id
            AND pv.id = rp.page_version_id
          WHERE rp.tenant_id = $1::uuid
            AND rp.release_id = $2::uuid
            AND rp.page_type = 'HOME'
          LIMIT 1`,
        [session.tenantId, liveRow.release_id],
      )
      const rpRow = rpRes.rows[0]
      if (rpRow?.locales && typeof rpRow.locales === 'object' && !Array.isArray(rpRow.locales)) {
        for (const [loc, rawDoc] of Object.entries(rpRow.locales)) {
          if (!isSiteLocale(loc) || approvedLiveHomeByLocale.has(loc)) continue
          const parsed = fromPuckData(normalizeStoredPage(rawDoc), FULL_BLOCK_REGISTRY)
          if (parsed.ok) {
            approvedLiveHomeByLocale.set(loc, { id: rpRow.page_id, document: parsed.page })
          }
        }
      }
    }

    return {
      siteFound: true,
      isActiveLocaleEnabled,
      enabledLocales,
      persistedHomeId: siteRow.home_page_id,
      approvedLiveHomeByLocale,
    }
  })
}

function reconcileAssembledHomeLocales(params: {
  readonly assembled: AssembledMerchantSitePayload
  readonly activeLocale: SiteLocale
  readonly activePageId: string | undefined
  readonly activePageType: PageType
  readonly activeRoute: string | undefined
  readonly activeDocument: PageData
  readonly liveHomeCtx: LiveHomeLocaleContext
}): AssembledMerchantSitePayload {
  const { assembled, activeLocale, activePageId, activePageType, activeRoute, activeDocument, liveHomeCtx } = params
  const enabledSet = new Set<SiteLocale>(liveHomeCtx.enabledLocales)
  const nonHomeAuthoredEntries = assembled.authoredSpecPages.filter((entry) => entry.route !== '/' && enabledSet.has(entry.locale))

  if (activePageType === 'HOME') {
    const homeIdForSpec = activePageId ?? liveHomeCtx.persistedHomeId ?? null
    const homeRoute = activeRoute && isValidRoute(activeRoute, 'HOME') ? activeRoute : '/'
    const reconciledHomeEntries: AuthoredSpecPageEntry[] = [
      {
        id: homeIdForSpec,
        route: homeRoute,
        locale: activeLocale,
        document: activeDocument,
      },
    ]
    const normalizedActiveDoc = normalizePageDataForCompile(activeDocument)
    const compileHomeLocales: Partial<Record<SiteLocale, PageData>> = {
      [activeLocale]: normalizedActiveDoc,
    }

    for (const enabledLoc of liveHomeCtx.enabledLocales) {
      if (enabledLoc === activeLocale) continue
      const prevApproved = liveHomeCtx.approvedLiveHomeByLocale.get(enabledLoc)
      if (!prevApproved) continue
      reconciledHomeEntries.push({
        id: homeIdForSpec ?? prevApproved.id,
        route: homeRoute,
        locale: enabledLoc,
        document: prevApproved.document,
      })
      compileHomeLocales[enabledLoc] = normalizePageDataForCompile(prevApproved.document)
    }

    if (!compileHomeLocales[assembled.defaultLocale]) {
      compileHomeLocales[assembled.defaultLocale] = normalizedActiveDoc
    }

    const nextSitePages = assembled.siteSpec.pages.map((p) =>
      p.type === 'HOME'
        ? {
            ...p,
            document: {
              schemaVersion: SITESPEC_SCHEMA_VERSION,
              locales: compileHomeLocales,
            },
          }
        : p,
    )

    return {
      ...assembled,
      authoredSpecPages: [...reconciledHomeEntries, ...nonHomeAuthoredEntries],
      siteSpec: {
        ...assembled.siteSpec,
        pages: nextSitePages,
      },
    }
  }

  // 发布非首页（如 CUSTOM /about）时：若已存在 LIVE 版本且包含仍启用的已批准首页语种，则首页同样沿用上一版 LIVE 快照而不夹带未发首页草稿
  const carriedHomeEntries: AuthoredSpecPageEntry[] = []
  const compileHomeLocales: Partial<Record<SiteLocale, PageData>> = {}
  for (const enabledLoc of liveHomeCtx.enabledLocales) {
    const prevApproved = liveHomeCtx.approvedLiveHomeByLocale.get(enabledLoc)
    if (!prevApproved) continue
    carriedHomeEntries.push({
      id: liveHomeCtx.persistedHomeId ?? prevApproved.id,
      route: '/',
      locale: enabledLoc,
      document: prevApproved.document,
    })
    compileHomeLocales[enabledLoc] = normalizePageDataForCompile(prevApproved.document)
  }

  if (carriedHomeEntries.length > 0) {
    if (!compileHomeLocales[assembled.defaultLocale]) {
      const firstApproved = Object.values(compileHomeLocales).find((d): d is PageData => d !== undefined)
      if (firstApproved) {
        compileHomeLocales[assembled.defaultLocale] = firstApproved
      }
    }
    const nextSitePages = assembled.siteSpec.pages.map((p) =>
      p.type === 'HOME'
        ? {
            ...p,
            document: {
              schemaVersion: SITESPEC_SCHEMA_VERSION,
              locales: compileHomeLocales,
            },
          }
        : p,
    )
    return {
      ...assembled,
      authoredSpecPages: [...carriedHomeEntries, ...nonHomeAuthoredEntries],
      siteSpec: {
        ...assembled.siteSpec,
        pages: nextSitePages,
      },
    }
  }

  return {
    ...assembled,
    authoredSpecPages: assembled.authoredSpecPages.filter((entry) => enabledSet.has(entry.locale)),
  }
}

async function uiLocaleOf(): Promise<'zh-CN' | 'en'> {
  try {
    const l = await getLocale()
    return isEnabledAdminLocale(l) ? l : 'zh-CN'
  } catch {
    return 'zh-CN'
  }
}

async function runPreflightCheck(
  session: AdminSession,
  data: unknown,
  locale: EditorLocale,
  opts: { readonly checkFactsInMemory: boolean },
): Promise<PreflightOutcome> {
  const parsed = fromPuckData(data, FULL_BLOCK_REGISTRY, await uiLocaleOf())
  if (!parsed.ok) return { ok: false, issues: parsed.issues }

  let before = demoHomePage(locale)
  let bindings: FactBinding[] = []
  let siteId: string | undefined
  let pageId: string | undefined
  let route: string | undefined
  const issues: string[] = []

  let db: Db | null = null
  try {
    db = await getDb()
  } catch {
    db = null
  }

  if (db) {
    const r = await loadHomeDraft(db, session, locale)
    if (r.status !== 'no_site') {
      if (r.status !== 'ok' || !r.page) return { ok: false, issues: ['page not found'] }
      before = r.page
      bindings = r.factBindings
      siteId = r.siteId
      pageId = r.pageId
      route = r.route
      if (opts.checkFactsInMemory) {
        const ui = await uiLocaleOf()
        issues.push(
          ...(await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, (tx) =>
            missingFactIssues(tx, session.tenantId, parsed.page, ui),
          )),
        )
      }
    }
  }

  try {
    assertRequiredBlocksKept(before, parsed.page, requiredBlockIdsOf(before))
  } catch (e) {
    issues.push(toAppError(e).message)
  }

  try {
    // 演示页没有事实绑定；有绑定时由页面事实账本给出，这里同样兜底
    assertFactBindingsUnchanged(before, parsed.page, bindings)
  } catch (e) {
    issues.push(toAppError(e).message)
  }

  if (issues.length > 0) return { ok: false, issues }
  return { ok: true, page: parsed.page, db, siteId, pageId, pageType: 'HOME', route }
}

export async function preflightEditorPublish(session: AdminSession, data: unknown, locale: EditorLocale): Promise<PreflightOutcome> {
  return runPreflightCheck(session, data, locale, { checkFactsInMemory: true })
}

async function prepareGuardedEditorPublish(params: {
  readonly session: AdminSession
  readonly data: unknown
  readonly locale: SiteLocale
  readonly targetInput: unknown
  readonly ui: 'zh-CN' | 'en'
  readonly asOf?: Date
  readonly publishingArticlePageId?: string
}): Promise<GuardedPreparationOutcome> {
  const { session, data, locale, targetInput, ui, asOf, publishingArticlePageId } = params

  const parsed = fromPuckData(data, FULL_BLOCK_REGISTRY, ui)
  if (!parsed.ok) {
    return { ok: false, result: { ok: false, code: 'validation_failed', issues: parsed.issues } }
  }

  let db: Db | null = null
  try {
    db = await getDb()
  } catch {
    db = null
  }

  if (!db) {
    return {
      ok: false,
      result: {
        ok: false,
        code: 'no_site',
        message: ui === 'en' ? 'No site found or database unavailable; cannot publish a release.' : '当前为离线演示或尚未初始化站点，无法发布到线上。',
      },
    }
  }

  const rawTarget =
    targetInput !== null && typeof targetInput === 'object' && !Array.isArray(targetInput)
      ? (targetInput as { siteId?: unknown; pageId?: unknown; expectedDraftVersion?: unknown })
      : null
  const isExplicitOfflineTarget = rawTarget !== null && rawTarget.siteId === null && rawTarget.pageId === null && rawTarget.expectedDraftVersion === null

  return db.asTenant(
    { tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true },
    async (tx): Promise<GuardedPreparationOutcome> => {
      await readMemberTenantState(tx)
      const canRes = await tx.query<{ allowed: boolean }>(`SELECT app_member_can($1::uuid, 'site.publish', 'write') AS allowed`, [session.tenantId])
      if (canRes.rows[0]?.allowed !== true) {
        return {
          ok: false,
          result: {
            ok: false,
            code: 'forbidden',
            message: ui === 'en' ? 'Current member does not have site.publish permission.' : '当前成员没有发布站点的权限（site.publish）。',
          },
        }
      }

      if (isExplicitOfflineTarget) {
        const anySite = await tx.query<{ id: string }>(`SELECT id FROM site WHERE tenant_id = $1::uuid LIMIT 1`, [session.tenantId])
        if (!anySite.rows[0]) {
          return {
            ok: false,
            result: {
              ok: false,
              code: 'no_site',
              message: ui === 'en' ? 'No site initialized for this workspace.' : '当前工作区尚未初始化站点，无法发布。',
            },
          }
        }
        return {
          ok: false,
          result: {
            ok: false,
            code: 'validation_failed',
            issues: [
              ui === 'en'
                ? 'Canvas is not bound to a saved page draft; reload the saved page before publishing.'
                : '当前画布未绑定已保存页面草稿，请重新加载已保存页面后再发布。',
            ],
          },
        }
      }

      const siteId = typeof rawTarget?.siteId === 'string' ? rawTarget.siteId.trim() : ''
      const pageId = typeof rawTarget?.pageId === 'string' ? rawTarget.pageId.trim() : ''
      const expectedDraftVersion = rawTarget?.expectedDraftVersion

      if (
        !rawTarget ||
        !UUID_RE.test(siteId) ||
        !UUID_RE.test(pageId) ||
        typeof expectedDraftVersion !== 'number' ||
        !Number.isSafeInteger(expectedDraftVersion) ||
        expectedDraftVersion < 1
      ) {
        return {
          ok: false,
          result: {
            ok: false,
            code: 'validation_failed',
            issues: [
              ui === 'en'
                ? 'Cannot confirm target site, page, or expected saved draft revision for publishing.'
                : '无法确认待发布的授权站点、页面或预期已保存草稿版本。',
            ],
          },
        }
      }

      const siteRes = await tx.query<{ id: string; default_locale: string; locales: string[] }>(
        `SELECT id, default_locale, locales FROM site WHERE id = $1::uuid AND tenant_id = $2::uuid`,
        [siteId, session.tenantId],
      )
      const siteRow = siteRes.rows[0]
      if (!siteRow || siteRow.id !== siteId) {
        return {
          ok: false,
          result: {
            ok: false,
            code: 'validation_failed',
            issues: [ui === 'en' ? 'Target site does not exist or does not belong to the authorized workspace.' : '目标站点不存在或不属于当前授权工作区。'],
          },
        }
      }

      if (!(siteRow.locales ?? []).includes(locale)) {
        return {
          ok: false,
          result: {
            ok: false,
            code: 'validation_failed',
            issues: [ui === 'en' ? `Locale ${locale} is not enabled on the target site.` : `目标站点未启用语种 ${locale}。`],
          },
        }
      }

      const pageRes = await tx.query<{
        id: string
        site_id: string
        route: string
        page_type: string
        status: string
        draft_version: number
        draft_data: { schemaVersion?: number; locales?: Record<string, PageData> } | null
      }>(
        `SELECT id, site_id, route, page_type, status, draft_version, draft_data
       FROM page
       WHERE id = $1::uuid AND site_id = $2::uuid AND tenant_id = $3::uuid`,
        [pageId, siteId, session.tenantId],
      )
      const pageRow = pageRes.rows[0]
      if (!pageRow || pageRow.id !== pageId || pageRow.site_id !== siteId) {
        return {
          ok: false,
          result: {
            ok: false,
            code: 'validation_failed',
            issues: [ui === 'en' ? 'Target page was not found under the authorized site.' : '目标页面不存在或不属于当前授权站点。'],
          },
        }
      }

      if (!isSupportedEditorPublishPage(pageRow.page_type, pageRow.route)) {
        return {
          ok: false,
          result: {
            ok: false,
            code: 'validation_failed',
            issues: [
              ui === 'en'
                ? `Page ${pageRow.route} (${pageRow.page_type}) is not supported for direct editor publishing.`
                : `当前页面 ${pageRow.route}（${pageRow.page_type}）不支持从编辑器直接准备发布。`,
            ],
          },
        }
      }

      const heldArticleRes = await tx.query<{ id: string }>(
        `SELECT cha.id::text AS id
           FROM content_hub_article cha
          WHERE cha.tenant_id = $1::uuid
            AND cha.site_page_id = $2::uuid
            AND ${heldArticle('cha')}
          LIMIT 1`,
        [session.tenantId, pageRow.id],
      )
      if (heldArticleRes.rows.length > 0 && publishingArticlePageId !== pageRow.id) {
        return {
          ok: false,
          result: {
            ok: false,
            code: 'validation_failed',
            issues: [
              ui === 'en'
                ? `Article page ${pageRow.route} is still a Content Hub draft and must be confirmed and published from Content Hub.`
                : `文章页面 ${pageRow.route} 仍处于内容中心草稿状态，需在内容中心确认后再发布。`,
            ],
          },
        }
      }

      if (pageRow.draft_version !== expectedDraftVersion) {
        return {
          ok: false,
          result: {
            ok: false,
            code: 'conflict',
            message:
              ui === 'en'
                ? `Saved draft revision mismatch: expected v${expectedDraftVersion}, current saved revision is v${pageRow.draft_version}. Reload or save before publishing.`
                : `已保存草稿版本不匹配：预期 v${expectedDraftVersion}，库内当前为 v${pageRow.draft_version}，请刷新或重新保存后再发布。`,
          },
        }
      }

      const savedLocaleRaw = normalizeStoredPage(pageRow.draft_data?.locales?.[locale])
      if (!savedLocaleRaw) {
        return {
          ok: false,
          result: {
            ok: false,
            code: 'validation_failed',
            issues: [ui === 'en' ? `Target page has no saved draft for locale ${locale}.` : `当前页面在语种 ${locale} 下尚无已保存草稿。`],
          },
        }
      }

      const savedParsed = fromPuckData(savedLocaleRaw, FULL_BLOCK_REGISTRY)
      if (!savedParsed.ok) {
        return {
          ok: false,
          result: {
            ok: false,
            code: 'validation_failed',
            issues: savedParsed.issues,
          },
        }
      }

      const structuralIssues: string[] = []
      try {
        assertRequiredBlocksKept(savedParsed.page, parsed.page, requiredBlockIdsOf(savedParsed.page))
      } catch (e) {
        structuralIssues.push(toAppError(e).message)
      }
      try {
        assertFactBindingsUnchanged(savedParsed.page, parsed.page, bindingsOf(savedParsed.page))
      } catch (e) {
        structuralIssues.push(toAppError(e).message)
      }
      if (structuralIssues.length > 0) {
        return {
          ok: false,
          result: {
            ok: false,
            code: 'validation_failed',
            issues: structuralIssues,
          },
        }
      }

      if (!deepEqual(parsed.page, savedParsed.page)) {
        return {
          ok: false,
          result: {
            ok: false,
            code: 'conflict',
            message:
              ui === 'en'
                ? `Canvas content has unsaved edits and does not match saved draft revision v${expectedDraftVersion}. Save your draft before publishing.`
                : `当前画布包含未保存改动，与已保存草稿版本 v${expectedDraftVersion} 不一致，请先保存草稿后再发布。`,
          },
        }
      }

      const legalGate = await evaluateTenantLegalPublishGateInTx(tx, {
        tenantId: session.tenantId,
        uiLocale: ui,
        returnPath: '/editor',
        asOf,
      })
      if (!legalGate.allowed) {
        return {
          ok: false,
          result: {
            ok: false,
            code: 'legal_reconsent_required',
            message: legalGate.message,
            issues: legalGate.issues,
            pendingDocs: legalGate.pendingDocs,
            reconsentUrl: legalGate.reconsentUrl,
          },
        }
      }

      return {
        ok: true,
        db,
        siteId: siteRow.id,
        pageId: pageRow.id,
        pageType: pageRow.page_type,
        route: pageRow.route,
        draftVersion: pageRow.draft_version,
        page: savedParsed.page,
      }
    },
  )
}

function isPgConflictError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const e = err as { code?: unknown; cause?: unknown }
  if (e.code === '23505' || e.code === '40001') return true
  if (e.cause && typeof e.cause === 'object') {
    const c = (e.cause as { code?: unknown }).code
    if (c === '23505' || c === '40001') return true
  }
  return false
}

async function readBlockedUnpublishedArticles(
  db: Db,
  session: AdminSession,
  publishingArticlePageId: string | undefined,
): Promise<{ readonly pageIds: ReadonlySet<string>; readonly routes: ReadonlySet<string> }> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ page_id: string | null; blocked_route: string | null }>(
      `SELECT cha.site_page_id::text AS page_id,
              CASE
                WHEN NOT EXISTS (
                  SELECT 1
                    FROM content_hub_article pub
                   WHERE pub.tenant_id = cha.tenant_id
                     AND pub.slug = cha.slug
                     AND pub.status = 'PUBLISHED'
                )
                AND ($2::uuid IS NULL OR NOT EXISTS (
                  SELECT 1
                    FROM page p
                   WHERE p.tenant_id = cha.tenant_id
                     AND p.id = $2::uuid
                     AND p.route = '/resources/' || cha.slug
                ))
                THEN '/resources/' || cha.slug
                ELSE NULL
              END AS blocked_route
         FROM content_hub_article cha
        WHERE cha.tenant_id = $1::uuid
          AND ${heldArticle('cha')}
          AND ($2::uuid IS NULL OR cha.site_page_id IS DISTINCT FROM $2::uuid)`,
      [session.tenantId, publishingArticlePageId ?? null],
    )
    return {
      pageIds: new Set(res.rows.flatMap((r) => (r.page_id ? [r.page_id] : []))),
      routes: new Set(res.rows.flatMap((r) => (r.blocked_route ? [r.blocked_route] : []))),
    }
  })
}

function withoutBlockedArticleReleaseFiles(
  target: StorefrontPublishTarget,
  blockedRoutes: ReadonlySet<string>,
  locales: readonly string[],
): StorefrontPublishTarget {
  if (blockedRoutes.size === 0) return target
  const blockedSlugs = new Set<string>()
  for (const route of blockedRoutes) {
    const slug = route.replace(/^\/+|\/+$/g, '')
    if (!slug) continue
    blockedSlugs.add(slug)
    for (const loc of locales) {
      blockedSlugs.add(`${loc}/${slug}`)
    }
  }
  if (blockedSlugs.size === 0) return target

  const decodeText = (content: string | Uint8Array): string => (typeof content === 'string' ? content : new TextDecoder().decode(content))
  const isBlockedUrl = (url: string): boolean => blockedSlugs.has(url.replace(/^https?:\/\/[^/]+/, '').replace(/^\/+|\/+$/g, ''))

  return {
    ...target,
    siteEngine: {
      ...target.siteEngine,
      async publishStaticRelease(release) {
        const files = { ...release.files }
        for (const s of blockedSlugs) {
          delete files[`${s}/index.html`]
        }
        const sitemap = files['sitemap.xml']
        if (sitemap) {
          const xml = decodeText(sitemap.content)
          const blocks = xml.match(/ *<url>[\s\S]*?<\/url>\n?/g) ?? []
          const locOf = (block: string) => /<loc>([^<]+)<\/loc>/.exec(block)?.[1] ?? ''
          const kept = blocks.filter((block) => !isBlockedUrl(locOf(block)))
          const [head = ''] = xml.split(/ *<url>|<\/urlset>/, 1)
          const entries = kept.map((block) => `${block.trimEnd()}\n`).join('')
          files['sitemap.xml'] = { ...sitemap, content: `${head}${entries}</urlset>` }
        }
        for (const [filePath, indexFile] of Object.entries(files)) {
          if (!/^search-index\..+\.json$/.test(filePath)) continue
          try {
            const docs = JSON.parse(decodeText(indexFile.content)) as { route?: string }[]
            if (Array.isArray(docs)) {
              files[filePath] = {
                ...indexFile,
                content: JSON.stringify(docs.filter((d) => !isBlockedUrl(d.route ?? '-'))),
              }
            }
          } catch {
            // keep malformed index untouched
          }
        }
        return target.siteEngine.publishStaticRelease({ ...release, files })
      },
    },
  }
}

export async function runPublishRelease(data: unknown, localeInput: unknown, options?: PublishActionOptions): Promise<PublishReleaseResult> {
  const session = options?.session ?? (await requireSession())
  const ui = await uiLocaleOf()
  const parsedLocale = parseEditorLocale(localeInput)
  if (!parsedLocale) {
    return {
      ok: false,
      code: 'validation_failed',
      issues: [ui === 'en' ? 'Unsupported or unconfirmable editor locale.' : '编辑器语种不可确认或不受支持。'],
    }
  }
  const locale = parsedLocale
  const useTargetGuard = options?.hasExplicitTarget === true || options?.target !== undefined
  const gateAsOf = options?.storefrontTarget?.now ? options.storefrontTarget.now() : undefined
  const publishingArticlePageId =
    typeof options?.publishingArticlePageId === 'string' && UUID_RE.test(options.publishingArticlePageId.trim())
      ? options.publishingArticlePageId.trim()
      : undefined
  let dbRef: Db | null = null

  try {
    let db: Db
    let siteId: string
    let activePageId: string | undefined
    let activePageType: PageType = 'HOME'
    let activeRoute: string | undefined
    let activeDocument: PageData
    let activeDraftVersion: number | undefined

    if (useTargetGuard) {
      const prepared = await prepareGuardedEditorPublish({
        session,
        data,
        locale,
        targetInput: options?.target,
        ui,
        asOf: gateAsOf,
        ...(publishingArticlePageId ? { publishingArticlePageId } : {}),
      })
      if (!prepared.ok) {
        return prepared.result
      }
      db = prepared.db
      siteId = prepared.siteId
      activePageId = prepared.pageId
      activePageType = prepared.pageType
      activeRoute = prepared.route
      activeDocument = prepared.page
      activeDraftVersion = prepared.draftVersion
    } else {
      // 兼容不传显式目标上下文的既有双参调用路径
      if (locale !== 'en' && locale !== 'zh-CN') {
        return {
          ok: false,
          code: 'validation_failed',
          issues: [ui === 'en' ? 'Unsupported or unconfirmable editor locale.' : '编辑器语种不可确认或不受支持。'],
        }
      }
      const preflight = await runPreflightCheck(session, data, locale, { checkFactsInMemory: false })
      if (!preflight.ok) {
        return { ok: false, code: 'validation_failed', issues: preflight.issues }
      }

      if (!preflight.db || !preflight.siteId) {
        return {
          ok: false,
          code: 'no_site',
          message: ui === 'en' ? 'No site found or database unavailable; cannot publish a release.' : '当前为离线演示或尚未初始化站点，无法发布到线上。',
        }
      }

      db = preflight.db
      siteId = preflight.siteId
      activePageId = preflight.pageId
      activePageType = preflight.pageType ?? 'HOME'
      activeRoute = preflight.route
      activeDocument = preflight.page

      const permAndLegal = await checkPublishPermissionAndLegalGate(db, session, {
        uiLocale: ui,
        returnPath: '/editor',
        asOf: gateAsOf,
      })
      if (permAndLegal.kind === 'forbidden') {
        return {
          ok: false,
          code: 'forbidden',
          message: ui === 'en' ? 'Current member does not have site.publish permission.' : '当前成员没有发布站点的权限（site.publish）。',
        }
      }
      if (permAndLegal.kind === 'legal_blocked') {
        return {
          ok: false,
          code: 'legal_reconsent_required',
          message: permAndLegal.gate.message,
          issues: permAndLegal.gate.issues,
          pendingDocs: permAndLegal.gate.pendingDocs,
          reconsentUrl: permAndLegal.gate.reconsentUrl,
        }
      }
    }

    const liveHomeCtx = await readLiveHomeLocaleContext({
      db,
      session,
      siteId,
      activeLocale: locale,
    })
    if (liveHomeCtx.siteFound && !liveHomeCtx.isActiveLocaleEnabled) {
      return {
        ok: false,
        code: 'validation_failed',
        issues: [ui === 'en' ? `Locale ${locale} is not enabled on the target site.` : `目标站点未启用语种 ${locale}。`],
      }
    }

    const blockedArticles = await readBlockedUnpublishedArticles(db, session, publishingArticlePageId)
    const rawLive = options?.onlyTargetPage ? await loadLiveSiteContent(db, session, siteId) : null
    const evictedLiveRoutes = new Set<string>(blockedArticles.routes)
    let live: LiveSiteContent | null = null
    if (rawLive) {
      const filteredLivePages = new Map<string, LiveSiteContent['pages'] extends ReadonlyMap<string, infer V> ? V : never>()
      for (const [id, page] of rawLive.pages.entries()) {
        if (blockedArticles.pageIds.has(id) || blockedArticles.routes.has(page.route)) {
          evictedLiveRoutes.add(page.route)
          continue
        }
        filteredLivePages.set(id, page)
      }
      live = { ...rawLive, pages: filteredLivePages }
    }
    const siteFirst: PublishReleaseResult = {
      ok: false,
      code: 'live_site_required',
      message:
        ui === 'en'
          ? 'Publish the site first: publishing this page alone would put unpublished changes live with it.'
          : '请先发布一次网站：现在单独发布这个页面，会把还没发布的改动一起带上线。',
    }
    if (options?.onlyTargetPage && !live) return siteFirst

    const storefrontTarget = resolveEffectiveStorefrontPublishTarget(options?.storefrontTarget)
    if (!storefrontTarget) {
      return {
        ok: false,
        code: 'failed',
        message:
          ui === 'en'
            ? 'Storefront static publish target is not configured; refusing to mark release live without artifact upload.'
            : '未配置有效的站点静态产物发布目标，拒绝在未上传静态产物的情况下标记版本上线。',
      }
    }

    dbRef = db

    // C5-07：简繁中文与英文照旧按站点启用的语言生成（C5-09 的缺译回退）。其余语言（阿拉伯语）只有本次发布的、
    // 或已经在线上的才生成，并且缺任何一页译文就不发，免得买家看到半阿半英的网站。
    const defaultRes = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query<{ default_locale: SiteLocale }>('SELECT default_locale FROM site WHERE id = $1::uuid AND tenant_id = $2::uuid', [siteId, session.tenantId]),
    )
    const defaultLocale = defaultRes.rows[0]?.default_locale ?? locale
    const publishLocales = [
      ...new Set([
        defaultLocale,
        locale,
        // a landing page goes live in the languages it is written in; the other languages of the site stay as they are
        ...(live
          ? live.locales.filter(isTranslatableLocale).filter((l) => fallbackAllowed(l) || (activePageId && live.pages.get(activePageId)?.locales[l]))
          : liveHomeCtx.enabledLocales.filter((l) => fallbackAllowed(l) || (isTranslatableLocale(l) && liveHomeCtx.approvedLiveHomeByLocale.has(l)))),
      ]),
    ]
    const refusal = translationRefusal(
      // a held article draft is not part of this publish, so its missing translation holds nothing up
      (await untranslatedPages(db, session, live ? [] : publishLocales.filter((l) => l !== defaultLocale && !fallbackAllowed(l)))).filter(
        (u) => !blockedArticles.routes.has(u.route),
      ),
      ui,
    )
    if (refusal) return refusal

    const rawAssembled = await assembleMerchantSiteSpecFromDb({
      db,
      session,
      siteId,
      activeLocale: locale,
      publishLocales,
      storefrontTarget,
      ...(live ? { live } : {}),
      ...(publishingArticlePageId ? { publishingArticlePageId } : {}),
      carriedDocs: [...liveHomeCtx.approvedLiveHomeByLocale.values()].map((entry) => entry.document),
      ...(activePageId
        ? {
            activePage: {
              pageId: activePageId,
              pageType: activePageType,
              route: activeRoute ?? '/',
              document: activeDocument,
            },
          }
        : {
            activeHomePage: activeDocument,
            activeHomePageId: activePageId,
            activeHomeRoute: activeRoute,
          }),
    })

    const onLiveTarget = live ? withoutBlockedArticleReleaseFiles(storefrontTarget, evictedLiveRoutes, live.locales) : storefrontTarget
    const onLive = live
      ? await buildOnLiveRelease({ db, session, siteId, route: activeRoute ?? '/', assembled: rawAssembled, target: onLiveTarget, locales: live.locales })
      : null
    if (live && !onLive) return siteFirst
    const assembled = onLive
      ? onLive.assembled
      : reconcileAssembledHomeLocales({
          assembled: rawAssembled,
          activeLocale: locale,
          activePageId,
          activePageType,
          activeRoute,
          activeDocument,
          liveHomeCtx,
        })

    // C6-02: a certification in merchant text needs a checked certificate
    const claims = await releaseCertificationFindings(db, session, assembled, ui, live ? { route: activeRoute ?? '/' } : undefined)
    const blockers = claims.filter((c) => c.severity === 'BLOCKER')
    if (blockers.length > 0) return { ok: false, code: 'validation_failed', issues: blockers.map((c) => c.message), fixes: blockers.map((c) => c.fixUrl) }

    // 预分配候选 releaseId，使数据库 site_release.id、回执 storagePrefix、存储对象路径与边缘 KV 指针严格对齐同一目录
    const candidateReleaseId = randomUUID()
    const storagePrefix = `releases/${session.tenantId}/${candidateReleaseId}/`
    const specJson: Record<string, unknown> = {
      schemaVersion: '1.0',
      locale,
      pageId: activePageId ?? null,
      route: activeRoute ?? '/',
      ...(activeDraftVersion !== undefined ? { draftVersion: activeDraftVersion } : {}),
      pageTemplates: PAGE_TEMPLATE_VERSION,
      theme: assembled.visualSnapshot.theme,
      brand: assembled.visualSnapshot.brand,
      pages: assembled.authoredSpecPages,
      ...(assembled.releaseSite ? { site: assembled.releaseSite } : {}),
      ...(assembled.generatedCatalogPages.length > 0 ? { catalogPages: assembled.generatedCatalogPages } : {}),
      withheldFactIds: [...(assembled.internalFactIds ?? [])],
    }

    const checkedAtIso = (storefrontTarget.now ? storefrontTarget.now() : new Date()).toISOString()
    const repos = createPgDatabaseRepositories(db)

    // 在进入发布写事务前预先只读加载已确认事实，避免在 PGlite 单连接事务钩子中产生嵌套连接等待；
    // 质检阻断仍由数据库受控函数 c6_member_publish_release 判定并落盘保留 FAILED 报告，仅质检通过时才触发 beforeCommitLive 编译上传。
    const confirmedFacts = await loadConfirmedFactsForSiteSpec({
      repos,
      session,
      siteSpec: assembled.siteSpec,
    })

    const summary = await repos.publishSiteReleaseInDb({
      releaseId: candidateReleaseId,
      tenantId: session.tenantId,
      userId: session.userId,
      defaultLocale: assembled.defaultLocale,
      locales: live ? live.locales : assembled.locales,
      specJson,
      factCheckJson: { ok: true, checkedAt: checkedAtIso, locale },
      storagePrefix,
      beforeCommitLive: async (liveCandidate, tx) => {
        await compileAndCutoverStorefrontRelease({
          approvalTx: tx,
          target: onLive?.target ?? storefrontTarget,
          repos,
          session,
          releaseId: liveCandidate.releaseId,
          assembled,
          confirmedFacts,
        })
      },
    })

    const releaseMeta = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const res = await tx.query<{ version: number; qa_report_id: string | null }>(
        `SELECT v.version, r.qa_report_id
         FROM site_release r
         JOIN site_spec_version v ON v.tenant_id = r.tenant_id AND v.id = r.spec_version_id
         WHERE r.id = $1::uuid AND r.tenant_id = $2::uuid`,
        [summary.releaseId, session.tenantId],
      )
      return res.rows[0] ?? { version: 1, qa_report_id: null }
    })

    // a page published on top of the live site leaves its languages as they are
    const languages = live ? [] : (await checkSiteTranslations(db, session, siteId, defaultLocale)).leftOut.filter((l) => !publishLocales.includes(l.locale))
    const notices = publishNotices(
      claims,
      assembled.omittedArticles ?? [],
      ui,
      [...leftOutLanguageNotices(languages, ui), ...exampleBlockNotices(assembled.authoredSpecPages, ui)],
      omittedPicturesOf(assembled, onLive ? { route: activeRoute ?? '/' } : undefined),
    )

    return {
      ok: true,
      siteId: summary.siteId,
      specVersionId: summary.specVersionId,
      releaseId: summary.releaseId,
      qaReportId: releaseMeta.qa_report_id,
      version: releaseMeta.version,
      status: summary.status,
      storagePrefix: summary.storagePrefix,
      ...(notices.length ? { notices } : {}),
    }
  } catch (e) {
    if (isPgConflictError(e)) {
      return {
        ok: false,
        code: 'conflict',
        message: ui === 'en' ? 'Another release is in progress. Please try again.' : '存在并发发布冲突，请稍后重试。',
      }
    }
    const appErr = toAppError(e)
    if (appErr.code === 'validation_failed') {
      const details = appErr.details && typeof appErr.details === 'object' ? (appErr.details as { releaseId?: unknown; qaReportId?: unknown }) : null
      const failedReleaseId = typeof details?.releaseId === 'string' ? details.releaseId : undefined
      const failedQaReportId = typeof details?.qaReportId === 'string' ? details?.qaReportId : undefined
      let issues = [appErr.message]
      if (dbRef && failedReleaseId) {
        try {
          const qa = await readReleaseQaReport(dbRef, session, failedReleaseId)
          const findingMessages = (qa.report?.findings ?? []).map((f) => f.message).filter((m) => m.length > 0)
          if (findingMessages.length > 0) {
            issues = findingMessages
          }
        } catch {
          // 保持底层错误消息兜底
        }
      }
      return {
        ok: false,
        code: 'validation_failed',
        issues,
        ...(failedReleaseId ? { releaseId: failedReleaseId } : {}),
        ...(failedQaReportId ? { qaReportId: failedQaReportId } : {}),
      }
    }
    if (appErr.code === 'conflict') {
      return isWithdrawnWhilePublishing(appErr)
        ? { ok: false, code: 'conflict', message: withdrawnText(ui), reason: 'withdrawn_while_publishing' }
        : { ok: false, code: 'conflict', message: appErr.message }
    }
    if (appErr.code === 'forbidden') {
      return { ok: false, code: 'forbidden', message: appErr.message }
    }
    return { ok: false, code: 'failed', message: appErr.message }
  }
}

export { asLocale }
