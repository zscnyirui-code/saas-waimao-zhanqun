// 编辑器预检与正式发布服务端逻辑（P0-1 / ADM-EDITOR-PUBLISH-RELEASE / C6-MERCHANT-PUBLISH-PG）：
// 预检（preflightEditorPublish）只做结构、必需区块、事实绑定与已确认事实校验，不落库、不切版；
// 正式发布（runPublishRelease）汇总数据库已保存草稿与已确认上架商品（ACTIVE + product_copy + 已确认事实），
// 经 @platform/db-repositories 的 publishSiteReleaseInDb（1012/1013 c6_member_publish_release）执行数据库质检与状态机：
//   - 质检阻断时在库内保留 FAILED 版本与质检报告，不动当前线上指针与买家站点内容；
//   - 质检通过推进 LIVE 后，使用同一 releaseId 编译静态站点（含商品目录、商品详情与搜索索引）并切换边缘路由。
import { randomUUID } from 'node:crypto'
import { toAppError } from '@platform/core'
import type { Db } from '@platform/db'
import { createPgDatabaseRepositories, type PgSiteReleaseSummary } from '@platform/db-repositories'
import { isEnabledAdminLocale } from '@platform/i18n'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { getLocale } from 'next-intl/server'
import { demoHomePage, type EditorLocale, requiredBlockIdsOf } from '@/app/editor/demo-page'
import { assertFactBindingsUnchanged, assertRequiredBlocksKept, type FactBinding, fromPuckData } from '@/editor/puck-data'
import { getDb } from '@/server/db'
import {
  assembleMerchantSiteSpecFromDb,
  compileAndCutoverStorefrontRelease,
  configureStorefrontPublishTarget,
  getConfiguredStorefrontPublishTarget,
  type StorefrontPublishTarget,
} from '@/server/merchant-site-compile'
import { loadHomeDraft, missingFactIssues } from '@/server/pages'
import { readReleaseQaReport } from '@/server/release-qa-report'
import { type AdminSession, requireSession } from '@/server/session'

export { configureStorefrontPublishTarget, getConfiguredStorefrontPublishTarget, type StorefrontPublishTarget }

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
      route?: string
    }
  | { ok: false; issues: string[] }

const asLocale = (v: unknown): EditorLocale => (v === 'en' ? 'en' : 'zh-CN')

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
  return { ok: true, page: parsed.page, db, siteId, pageId, route }
}

export async function preflightEditorPublish(session: AdminSession, data: unknown, locale: EditorLocale): Promise<PreflightOutcome> {
  return runPreflightCheck(session, data, locale, { checkFactsInMemory: true })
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
  options?: { readonly storefrontTarget?: StorefrontPublishTarget | null },
): Promise<PublishReleaseResult> {
  const session = await requireSession()
  const locale = asLocale(localeInput)
  const ui = await uiLocaleOf()
  let dbRef: Db | null = null

  try {
    // 正式发布先做结构、必需区块与绑定防篡改检查；事实确认与到期阻断交由数据库受控发布函数统一质检并落库保留报告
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

    const db = preflight.db
    dbRef = db

    const assembled = await assembleMerchantSiteSpecFromDb({
      db,
      session,
      siteId: preflight.siteId,
      activeLocale: locale,
      activeHomePage: preflight.page,
      activeHomePageId: preflight.pageId,
      activeHomeRoute: preflight.route,
    })

    const storagePrefix = `releases/${session.tenantId}/editor-${randomUUID()}/`
    const specJson: Record<string, unknown> = {
      schemaVersion: '1.0',
      locale,
      pageId: preflight.pageId ?? null,
      route: preflight.route ?? '/',
      pages: assembled.authoredSpecPages,
      ...(assembled.generatedCatalogPages.length > 0 ? { catalogPages: assembled.generatedCatalogPages } : {}),
    }

    const storefrontTarget = options?.storefrontTarget !== undefined ? options.storefrontTarget : getConfiguredStorefrontPublishTarget()
    const checkedAtIso = (storefrontTarget?.now ? storefrontTarget.now() : new Date()).toISOString()

    const repos = createPgDatabaseRepositories(db)
    const summary = await repos.publishSiteReleaseInDb({
      tenantId: session.tenantId,
      userId: session.userId,
      defaultLocale: assembled.defaultLocale,
      locales: assembled.locales,
      specJson,
      factCheckJson: { ok: true, checkedAt: checkedAtIso, locale },
      storagePrefix,
    })

    if (storefrontTarget) {
      await compileAndCutoverStorefrontRelease({
        target: storefrontTarget,
        repos,
        session,
        releaseId: summary.releaseId,
        assembled,
      })
    }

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
