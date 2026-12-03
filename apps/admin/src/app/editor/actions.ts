'use server'
// 编辑器的服务端动作：预览用发布用的同一个渲染器编译当前数据；发布第一刀只校验、不入库。
import { toAppError } from '@platform/core'
import { isEnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { getLocale } from 'next-intl/server'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { prepareCompilePlan, compileSinglePageForLocale } from '@platform/renderer/compiler'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { getDb } from '@/server/db'
import { createHomeDraft, loadHomeDraft, missingFactIssues, saveDraft, type SaveDraftResult } from '@/server/pages'
import { requireSession } from '@/server/session'
import { assertFactBindingsUnchanged, assertRequiredBlocksKept, type FactBinding, fromPuckData } from '@/editor/puck-data'
import { DEMO_HOME_ID, demoHomePage, type EditorLocale, requiredBlockIdsOf } from './demo-page'

export type PreviewResult = { ok: true; html: string } | { ok: false; message: string }
export type PublishResult = { ok: true } | { ok: false; issues: string[] }

async function uiLocaleOf(): Promise<'zh-CN' | 'en'> {
  try {
    const l = await getLocale()
    return isEnabledAdminLocale(l) ? l : 'zh-CN'
  } catch {
    return 'zh-CN'
  }
}

const asLocale = (v: unknown): EditorLocale => (v === 'en' ? 'en' : 'zh-CN')

/** 渲染器输出引用了外部样式与脚本文件；iframe 的 srcdoc 加载不了，这里内联进去 */
function inlineAssets(html: string, files: Readonly<Record<string, { content: string }>>): string {
  return html
    .replace(/<link\b[^>]*rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g, (m, href: string) => {
      const f = files[href.replace(/^\//, '')]
      return f ? `<style>${f.content}</style>` : m
    })
    .replace(/<script\b[^>]*src="([^"]+)"[^>]*><\/script>/g, (m, src: string) => {
      const f = files[src.replace(/^\//, '')]
      return f ? `<script>${f.content.replace(/<\/script/gi, '<\\/script')}</script>` : m
    })
}

export async function previewAction(data: unknown, localeInput: unknown): Promise<PreviewResult> {
  await requireSession()
  const locale = asLocale(localeInput)
  try {
    const parsed = fromPuckData(data, coreRegistry)
    if (!parsed.ok) return { ok: false, message: parsed.issues.join('; ') }
    const input = buildDemoCompileInput()
    const pages = input.site.pages.map((p) => {
      if (p.id !== DEMO_HOME_ID) return p
      const doc = p.document as { schemaVersion: number; locales: Record<string, PageData> }
      return { ...p, document: { ...doc, locales: { ...doc.locales, [locale]: parsed.page } } }
    })
    const site = { settings: input.site.settings, pages }
    const next = { ...input, site }
    const plan = prepareCompilePlan(next, FULL_BLOCK_REGISTRY)
    const page = pages.find((p) => p.id === DEMO_HOME_ID)
    if (!page) return { ok: false, message: 'demo home page missing' }
    const out = compileSinglePageForLocale(next, plan, plan.validatedSettings, locale, page)
    if (!out) return { ok: false, message: 'page not compiled' }
    const files: Record<string, { content: string }> = { [plan.hashedCssPath]: { content: plan.cssContent } }
    if (plan.hashedInteractiveJsPath && plan.jsContent !== null) files[plan.hashedInteractiveJsPath] = { content: plan.jsContent }
    return { ok: true, html: inlineAssets(out.html, files) }
  } catch (e) {
    return { ok: false, message: toAppError(e).message }
  }
}

/** 发布校验的依据由服务端决定：库里有首页且该语言有数据就用库里的旧数据、绑定与事实；只有无站点、数据库不可用时才按演示页 */
export async function publishAction(data: unknown, localeInput: unknown): Promise<PublishResult> {
  const session = await requireSession()
  const locale = asLocale(localeInput)
  try {
    const parsed = fromPuckData(data, coreRegistry)
    if (!parsed.ok) return { ok: false, issues: parsed.issues }
    let before = demoHomePage(locale)
    let bindings: FactBinding[] = []
    const issues: string[] = []
    let db: Awaited<ReturnType<typeof getDb>> | null = null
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
    return issues.length > 0 ? { ok: false, issues } : { ok: true }
  } catch (e) {
    return { ok: false, issues: [toAppError(e).message] }
  }
}

export type SaveActionResult = SaveDraftResult | { ok: false; issues: string[] }

/** 保存草稿：租户与用户只取会话；必需区块取自库里旧页面里的询盘入口 */
export async function saveDraftAction(pageId: unknown, localeInput: unknown, baseVersion: unknown, data: unknown): Promise<SaveActionResult> {
  const session = await requireSession()
  const locale = asLocale(localeInput)
  if (typeof pageId !== 'string' || typeof baseVersion !== 'number' || !Number.isInteger(baseVersion)) return { ok: false, issues: ['invalid input'] }
  try {
    const db = await getDb()
    const cur = await loadHomeDraft(db, session, locale)
    if (cur.status !== 'ok' || cur.pageId !== pageId) return { ok: false, issues: ['page not found'] }
    return await saveDraft(db, session, { pageId, locale, baseVersion, data, requiredBlockIds: cur.page ? requiredBlockIdsOf(cur.page) : [], uiLocale: await uiLocaleOf() })
  } catch (e) {
    return { ok: false, issues: [toAppError(e).message] }
  }
}

export type CreateActionResult = { ok: true } | { ok: false; message: string }

export async function createHomeAction(siteId: unknown, localeInput: unknown): Promise<CreateActionResult> {
  const session = await requireSession()
  const locale = asLocale(localeInput)
  if (typeof siteId !== 'string') return { ok: false, message: 'invalid input' }
  try {
    const db = await getDb()
    const cur = await loadHomeDraft(db, session, locale)
    if (cur.status !== 'no_page' || cur.siteId !== siteId) return { ok: false, message: 'site not available' }
    await createHomeDraft(db, session, siteId, locale, demoHomePage(locale))
    return { ok: true }
  } catch (e) {
    if ((e as { code?: string } | null)?.code === '23505') return { ok: false, message: MESSAGES[await uiLocaleOf()].editor.homeExists }
    return { ok: false, message: toAppError(e).message }
  }
}
