// 编辑器预检与正式发布服务端逻辑（P0-1 / ADM-EDITOR-PUBLISH-RELEASE / C6-MERCHANT-PUBLISH-PG / ADM-EDITOR-PUBLISH-PAGE-REVISION-GUARD / LAUNCH-P0-PUBLISH-ATOMIC-EDGE）：
// 预检（preflightEditorPublish）只做结构、必需区块、事实绑定与已确认事实校验，不落库、不切版；
// 发布准备边界（prepareGuardedEditorPublish）：在创建任何数据库发布候选之前，于当前可信成员会话与 site.publish 权限内
// 只读核对授权站点、页面、启用语种与预期已保存草稿版本（以及画布与该已存草稿版本的一致性）；
// 不可确认、页面不受支持、草稿并发更新/版本过期或异站时立即拒绝，绝不退回发布首页或当前最新版，也不产生任何数据库发布状态；
// 正式发布（runPublishRelease）在校验有效发布目标后，预分配候选 releaseId 与严格对齐的 storagePrefix（releases/<tenantId>/<releaseId>/），
// 经 @platform/db-repositories 的 publishSiteReleaseInDb（1012/1013 c6_member_publish_release）执行数据库质检并在同一数据库事务提交前（beforeCommitLive）
// 完成静态站点编译、对象上传与边缘路由切换：
//   - 缺有效发布目标时失败关闭（不写库、不谎报成功）；
//   - 质检阻断时在库内保留 FAILED 版本与质检报告，不动当前线上指针与买家站点内容；
//   - 静态产物上传中断时整体回滚数据库发布事务，保持既有 V1 数据库指针、边缘路由与买家正文一致不变。
import { randomUUID } from 'node:crypto'
import { toAppError } from '@platform/core'
import type { Db } from '@platform/db'
import { createPgDatabaseRepositories, type PgSiteReleaseSummary } from '@platform/db-repositories'
import { readMemberTenantState } from '@platform/db-repositories/member-tenant-state'
import { isEnabledAdminLocale } from '@platform/i18n'
import { coreRegistry, isValidRoute, PAGE_TYPES, type PageData, type PageType } from '@platform/sitespec'
import { getLocale } from 'next-intl/server'
import { demoHomePage, type EditorLocale, requiredBlockIdsOf } from '@/app/editor/demo-page'
import { assertFactBindingsUnchanged, assertRequiredBlocksKept, type FactBinding, fromPuckData } from '@/editor/puck-data'
import { deepEqual } from '@/editor/tree'
import { getDb } from '@/server/db'
import {
  assembleMerchantSiteSpecFromDb,
  compileAndCutoverStorefrontRelease,
  configureStorefrontPublishTarget,
  type DefaultStorefrontPublishBundle,
  getConfiguredStorefrontPublishTarget,
  getDefaultStorefrontPublishBundle,
  loadConfirmedFactsForSiteSpec,
  resetDefaultStorefrontPublishBundle,
  resolveEffectiveStorefrontPublishTarget,
  type StorefrontPublishTarget,
} from '@/server/merchant-site-compile'
import { bindingsOf, loadHomeDraft, missingFactIssues } from '@/server/pages'
import { readReleaseQaReport } from '@/server/release-qa-report'
import { type AdminSession, requireSession } from '@/server/session'

export {
  configureStorefrontPublishTarget,
  type DefaultStorefrontPublishBundle,
  getConfiguredStorefrontPublishTarget,
  getDefaultStorefrontPublishBundle,
  resetDefaultStorefrontPublishBundle,
  resolveEffectiveStorefrontPublishTarget,
  type StorefrontPublishTarget,
}

export interface EditorPublishTargetInput {
  readonly siteId?: string | null
  readonly pageId?: string | null
  readonly expectedDraftVersion?: number | null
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
    }
  | {
      ok: false
      code: 'validation_failed'
      issues: string[]
      releaseId?: string
      qaReportId?: string
    }
  | { ok: false; code: 'no_site'; message: string }
  | { ok: false; code: 'conflict'; message: string }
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

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const UNSUPPORTED_EDITOR_PUBLISH_PAGE_TYPES = new Set<string>(['CATEGORY', 'PRODUCT', 'ARTICLE'])

const asLocale = (v: unknown): EditorLocale => (v === 'en' ? 'en' : 'zh-CN')
const parseEditorLocale = (v: unknown): EditorLocale | null => (v === 'en' || v === 'zh-CN' ? v : null)

function isSupportedEditorPublishPage(rawPageType: string, route: string): rawPageType is PageType {
  if (!(PAGE_TYPES as readonly string[]).includes(rawPageType)) return false
  if (UNSUPPORTED_EDITOR_PUBLISH_PAGE_TYPES.has(rawPageType)) return false
  if (route.includes(':slug')) return false
  return isValidRoute(route, rawPageType as PageType)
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
  const parsed = fromPuckData(data, coreRegistry)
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
  readonly locale: EditorLocale
  readonly targetInput: unknown
  readonly ui: 'zh-CN' | 'en'
}): Promise<GuardedPreparationOutcome> {
  const { session, data, locale, targetInput, ui } = params

  const parsed = fromPuckData(data, coreRegistry)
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

      const savedLocaleRaw = pageRow.draft_data?.locales?.[locale]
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

      const savedParsed = fromPuckData(savedLocaleRaw, coreRegistry)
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

export async function runPublishRelease(
  data: unknown,
  localeInput: unknown,
  options?: {
    readonly target?: unknown
    readonly hasExplicitTarget?: boolean
    readonly storefrontTarget?: StorefrontPublishTarget | null
  },
): Promise<PublishReleaseResult> {
  const session = await requireSession()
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
    }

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

    const assembled = await assembleMerchantSiteSpecFromDb({
      db,
      session,
      siteId,
      activeLocale: locale,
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

    // 预分配候选 releaseId，使数据库 site_release.id、回执 storagePrefix、存储对象路径与边缘 KV 指针严格对齐同一目录
    const candidateReleaseId = randomUUID()
    const storagePrefix = `releases/${session.tenantId}/${candidateReleaseId}/`
    const specJson: Record<string, unknown> = {
      schemaVersion: '1.0',
      locale,
      pageId: activePageId ?? null,
      route: activeRoute ?? '/',
      ...(activeDraftVersion !== undefined ? { draftVersion: activeDraftVersion } : {}),
      pages: assembled.authoredSpecPages,
      ...(assembled.generatedCatalogPages.length > 0 ? { catalogPages: assembled.generatedCatalogPages } : {}),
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
      locales: assembled.locales,
      specJson,
      factCheckJson: { ok: true, checkedAt: checkedAtIso, locale },
      storagePrefix,
      beforeCommitLive: async (liveCandidate) => {
        await compileAndCutoverStorefrontRelease({
          target: storefrontTarget,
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

    return {
      ok: true,
      siteId: summary.siteId,
      specVersionId: summary.specVersionId,
      releaseId: summary.releaseId,
      qaReportId: releaseMeta.qa_report_id,
      version: releaseMeta.version,
      status: summary.status,
      storagePrefix: summary.storagePrefix,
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
      const failedQaReportId = typeof details?.qaReportId === 'string' ? details.qaReportId : undefined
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
      return { ok: false, code: 'conflict', message: appErr.message }
    }
    if (appErr.code === 'forbidden') {
      return { ok: false, code: 'forbidden', message: appErr.message }
    }
    return { ok: false, code: 'failed', message: appErr.message }
  }
}

export { asLocale }
