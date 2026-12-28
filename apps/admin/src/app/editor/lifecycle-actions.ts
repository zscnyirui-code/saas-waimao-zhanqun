'use server'
// 编辑器生命周期独立 Server Actions（C3-07 编辑锁 / C3-08 版本历史与回滚 / C3-10 多页管理与 301 重定向）。
// 与现有 actions.ts 零冲突，全部强制 requireSession 并从会话取 tenantId/userId。
import { isSiteLocale, toAppError } from '@platform/core'
import type { PageType } from '@platform/sitespec'
import { getDb } from '@/server/db'
import {
  acquireEditLock,
  createSitePage,
  deleteSitePage,
  describeVersionDiff,
  duplicateSitePage,
  getEditLockStatus,
  listSitePages,
  releaseEditLock,
  renameSitePageRoute,
  renewEditLock,
  restorePageVersion,
  type SitePageSummary,
  type VersionDiffSummary,
} from '@/server/editor-lifecycle'
import { listSavedVersions } from '@/server/page-saved-versions'
import { requireSession } from '@/server/session'

export async function acquireLockAction(pageId: unknown, ttlSeconds = 120) {
  const session = await requireSession()
  if (typeof pageId !== 'string') return { ok: false as const, message: 'invalid pageId' }
  try {
    const db = await getDb()
    const res = await acquireEditLock(db, session, pageId, ttlSeconds)
    return { ok: true as const, ...res }
  } catch (e) {
    return { ok: false as const, message: toAppError(e).message }
  }
}

export async function renewLockAction(pageId: unknown, ttlSeconds = 120) {
  const session = await requireSession()
  if (typeof pageId !== 'string') return { ok: false as const, message: 'invalid pageId' }
  try {
    const db = await getDb()
    const res = await renewEditLock(db, session, pageId, ttlSeconds)
    return { ok: true as const, ...res }
  } catch (e) {
    return { ok: false as const, message: toAppError(e).message }
  }
}

export async function releaseLockAction(pageId: unknown) {
  const session = await requireSession()
  if (typeof pageId !== 'string') return { ok: false as const, message: 'invalid pageId' }
  try {
    const db = await getDb()
    const res = await releaseEditLock(db, session, pageId)
    return { ok: true as const, ...res }
  } catch (e) {
    return { ok: false as const, message: toAppError(e).message }
  }
}

export async function lockStatusAction(pageId: unknown) {
  const session = await requireSession()
  if (typeof pageId !== 'string') return { ok: false as const, message: 'invalid pageId' }
  try {
    const db = await getDb()
    const status = await getEditLockStatus(db, session, pageId)
    return { ok: true as const, status }
  } catch (e) {
    return { ok: false as const, message: toAppError(e).message }
  }
}

export async function versionHistoryAction(pageId: unknown, before: number | null = null) {
  const session = await requireSession()
  if (typeof pageId !== 'string') return { ok: false as const, message: 'invalid pageId' }
  try {
    const db = await getDb()
    const history = await listSavedVersions(db, session, pageId, before)
    return { ok: true as const, ...history }
  } catch (e) {
    return { ok: false as const, message: toAppError(e).message }
  }
}

export async function versionDiffAction(
  pageId: unknown,
  fromVersion: unknown,
  toVersion: unknown,
  localeInput: unknown,
  uiLocale: 'zh-CN' | 'en' = 'zh-CN',
): Promise<{ ok: true; diff: VersionDiffSummary } | { ok: false; message: string }> {
  const session = await requireSession()
  if (typeof pageId !== 'string' || typeof fromVersion !== 'number' || typeof toVersion !== 'number' || !isSiteLocale(localeInput)) {
    return { ok: false, message: 'invalid input' }
  }
  try {
    const db = await getDb()
    const diff = await describeVersionDiff(db, session, pageId, fromVersion, toVersion, localeInput, uiLocale)
    return { ok: true, diff }
  } catch (e) {
    return { ok: false, message: toAppError(e).message }
  }
}

export async function restoreVersionAction(pageId: unknown, targetVersion: unknown, baseVersion: unknown, uiLocale: 'zh-CN' | 'en' = 'zh-CN') {
  const session = await requireSession()
  if (typeof pageId !== 'string' || typeof targetVersion !== 'number' || typeof baseVersion !== 'number') {
    return { ok: false as const, issues: ['invalid input'] }
  }
  try {
    const db = await getDb()
    return await restorePageVersion(db, session, { pageId, targetVersion, baseVersion, uiLocale })
  } catch (e) {
    return { ok: false as const, issues: [toAppError(e).message] }
  }
}

export async function listPagesAction(): Promise<{ ok: true; pages: SitePageSummary[] } | { ok: false; message: string }> {
  const session = await requireSession()
  try {
    const db = await getDb()
    const pages = await listSitePages(db, session)
    return { ok: true, pages }
  } catch (e) {
    return { ok: false, message: toAppError(e).message }
  }
}

const NOT_FOUND_ROUTES: readonly string[] = ['/404', '/not-found']

export async function createPageAction(input: { route: unknown; pageType: unknown; locale: unknown; title: unknown }) {
  const session = await requireSession()
  if (typeof input.route !== 'string' || typeof input.pageType !== 'string' || !isSiteLocale(input.locale) || typeof input.title !== 'string') {
    return { ok: false as const, message: 'invalid input' }
  }
  try {
    const db = await getDb()
    const created = await createSitePage(db, session, {
      route: input.route,
      // a custom page at these addresses would be seen by nobody: it is the site's not-found page
      pageType: input.pageType === 'CUSTOM' && NOT_FOUND_ROUTES.includes(input.route.trim()) ? 'NOT_FOUND' : (input.pageType as PageType),
      locale: input.locale,
      title: input.title,
    })
    return { ok: true as const, ...created }
  } catch (e) {
    return { ok: false as const, message: toAppError(e).message }
  }
}

export async function duplicatePageAction(sourcePageId: unknown, newRoute: unknown, title?: string) {
  const session = await requireSession()
  if (typeof sourcePageId !== 'string' || typeof newRoute !== 'string') return { ok: false as const, message: 'invalid input' }
  try {
    const db = await getDb()
    const res = await duplicateSitePage(db, session, { sourcePageId, newRoute, title })
    return { ok: true as const, ...res }
  } catch (e) {
    return { ok: false as const, message: toAppError(e).message }
  }
}

export async function renamePageRouteAction(pageId: unknown, newRoute: unknown, baseVersion: unknown, uiLocale: 'zh-CN' | 'en' = 'zh-CN') {
  const session = await requireSession()
  if (typeof pageId !== 'string' || typeof newRoute !== 'string' || typeof baseVersion !== 'number') {
    return { ok: false as const, issues: ['invalid input'] }
  }
  try {
    const db = await getDb()
    return await renameSitePageRoute(db, session, { pageId, newRoute, baseVersion, uiLocale })
  } catch (e) {
    return { ok: false as const, issues: [toAppError(e).message] }
  }
}

export async function deletePageAction(pageId: unknown) {
  const session = await requireSession()
  if (typeof pageId !== 'string') return { ok: false as const, message: 'invalid pageId' }
  try {
    const db = await getDb()
    const res = await deleteSitePage(db, session, { pageId })
    return { ok: true as const, ...res }
  } catch (e) {
    return { ok: false as const, message: toAppError(e).message }
  }
}
