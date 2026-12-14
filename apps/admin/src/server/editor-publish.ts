// 编辑器预检与正式发布服务端逻辑（P0-1 / ADM-EDITOR-PUBLISH-RELEASE）：
// 预检（preflightEditorPublish）只做结构、必需区块、事实绑定与已确认事实校验，不落库；
// 正式发布（runPublishRelease）先跑同一套预检，通过且存在站点时调用 @platform/db-repositories 的
// publishSiteReleaseInDb，经 1012 受控状态机（BUILDING → 质检 → READY → LIVE）落库并切换版本。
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
import { loadHomeDraft, missingFactIssues } from '@/server/pages'
import { type AdminSession, requireSession } from '@/server/session'

export type PublishReleaseResult =
  | {
      ok: true
      siteId: string
      specVersionId: string
      releaseId: string
      version: number
      status: PgSiteReleaseSummary['status']
      storagePrefix: string | null
    }
  | { ok: false; code: 'validation_failed'; issues: string[] }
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

export async function preflightEditorPublish(session: AdminSession, data: unknown, locale: EditorLocale): Promise<PreflightOutcome> {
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
      const ui = await uiLocaleOf()
      issues.push(
        ...(await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, (tx) =>
          missingFactIssues(tx, session.tenantId, parsed.page, ui),
        )),
      )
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

export async function runPublishRelease(data: unknown, localeInput: unknown): Promise<PublishReleaseResult> {
  const session = await requireSession()
  const locale = asLocale(localeInput)
  const ui = await uiLocaleOf()

  try {
    const preflight = await preflightEditorPublish(session, data, locale)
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
    const siteMeta = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const res = await tx.query<{ default_locale: string; locales: string[] }>(`SELECT default_locale, locales FROM site WHERE id = $1 AND tenant_id = $2`, [
        preflight.siteId,
        session.tenantId,
      ])
      return res.rows[0] ?? null
    })

    const defaultLocale = siteMeta?.default_locale || locale
    const locales = siteMeta?.locales && siteMeta.locales.length > 0 ? siteMeta.locales : [locale]
    const storagePrefix = `releases/${session.tenantId}/editor-${randomUUID()}/`
    const specJson: Record<string, unknown> = {
      schemaVersion: '1.0',
      locale,
      pageId: preflight.pageId ?? null,
      route: preflight.route ?? '/',
      pages: [
        {
          id: preflight.pageId ?? null,
          route: preflight.route ?? '/',
          locale,
          document: preflight.page,
        },
      ],
    }

    const repos = createPgDatabaseRepositories(db)
    const summary = await repos.publishSiteReleaseInDb({
      tenantId: session.tenantId,
      userId: session.userId,
      defaultLocale,
      locales,
      specJson,
      factCheckJson: { ok: true, checkedAt: new Date().toISOString(), locale },
      storagePrefix,
    })

    const versionRow = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const res = await tx.query<{ version: number }>(`SELECT version FROM site_spec_version WHERE id = $1 AND tenant_id = $2`, [
        summary.specVersionId,
        session.tenantId,
      ])
      return res.rows[0]?.version ?? 1
    })

    return {
      ok: true,
      siteId: summary.siteId,
      specVersionId: summary.specVersionId,
      releaseId: summary.releaseId,
      version: versionRow,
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
      return { ok: false, code: 'validation_failed', issues: [appErr.message] }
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
