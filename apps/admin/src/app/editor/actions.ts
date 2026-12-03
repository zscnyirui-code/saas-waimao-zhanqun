'use server'
// 编辑器的服务端动作：预览用发布用的同一个渲染器编译当前数据；发布第一刀只校验、不入库。
import { toAppError } from '@platform/core'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { prepareCompilePlan, compileSinglePageForLocale } from '@platform/renderer/compiler'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { requireSession } from '@/server/session'
import { assertFactBindingsUnchanged, assertRequiredBlocksKept, fromPuckData } from '@/editor/puck-data'
import { DEMO_HOME_ID, demoHomePage, type EditorLocale, requiredBlockIdsOf } from './demo-page'

export type PreviewResult = { ok: true; html: string } | { ok: false; message: string }
export type PublishResult = { ok: true } | { ok: false; issues: string[] }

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

export async function publishAction(data: unknown, localeInput: unknown): Promise<PublishResult> {
  await requireSession()
  const locale = asLocale(localeInput)
  try {
    const parsed = fromPuckData(data, coreRegistry)
    if (!parsed.ok) return { ok: false, issues: parsed.issues }
    const before = demoHomePage(locale)
    const issues: string[] = []
    try {
      assertRequiredBlocksKept(before, parsed.page, requiredBlockIdsOf(before))
    } catch (e) {
      issues.push(toAppError(e).message)
    }
    try {
      // 演示页没有事实绑定；有绑定时由页面事实账本给出，这里同样兜底
      assertFactBindingsUnchanged(before, parsed.page, [])
    } catch (e) {
      issues.push(toAppError(e).message)
    }
    return issues.length > 0 ? { ok: false, issues } : { ok: true }
  } catch (e) {
    return { ok: false, issues: [toAppError(e).message] }
  }
}
