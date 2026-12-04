'use server'
// 编辑器的服务端动作：预览用发布用的同一个渲染器编译当前数据；发布第一刀只校验、不入库。
import { AppError, toAppError } from '@platform/core'
import { isEnabledAdminLocale, MESSAGES } from '@platform/i18n'
import type { Data } from '@puckeditor/core'
import { getLocale } from 'next-intl/server'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { prepareCompilePlan, compileSinglePageForLocale } from '@platform/renderer/compiler'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import { type ContrastProblem, coreRegistry, type PageData, type ThemeOverrides, themeOverridesSchema } from '@platform/sitespec'
import { getDb } from '@/server/db'
import { getModelGateway } from '@/server/model-gateway'
import { assertMemberCan } from '@/server/permissions'
import { effectivePreviewTheme, type LoadSiteThemeResult, loadSiteTheme, type SaveThemeResult, saveThemeOverrides } from '@/server/site-theme'
import { createHomeDraft, loadHomeDraft, missingFactIssues, saveDraft, type SaveDraftResult } from '@/server/pages'
import { requireSession } from '@/server/session'
import { reviewAiProposal, validateInstruction } from '@/editor/ai-edit'
import { resolveAiProposer, sanitizeModelText } from '@/editor/ai-gateway-proposer'
import { applyThemeEdit, themePreview } from '@/editor/theme-edit'
import { assertFactBindingsUnchanged, assertRequiredBlocksKept, type FactBinding, fromPuckData, toPuckData } from '@/editor/puck-data'
import { walkAll } from '@/editor/tree'
import { DEMO_HOME_ID, demoHomePage, type EditorLocale, requiredBlockIdsOf } from './demo-page'

export type PreviewResult = { ok: true; html: string } | { ok: false; message: string }
export type ThemeColors = { primary: string; accent: string; background: string; surface: string; text: string; textMuted: string; onPrimary: string }
export type ThemeEditActionResult =
  | { ok: true; overrides: ThemeOverrides; colors: ThemeColors; fonts: { heading: string; body: string }; contrast: ContrastProblem[] }
  | { ok: false; issues: string[] }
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

/** 库里的站点主题；没连库或读取失败时为 no_site（预览照样能用示例主题） */
async function storedTheme(session: { tenantId: string; userId: string }): Promise<LoadSiteThemeResult> {
  try {
    return await loadSiteTheme(await getDb(), session)
  } catch {
    return { status: 'no_site' }
  }
}

/** 预览与样式面板用的主题：会话里未保存的覆盖项优先，否则用库里的；主题 id 取库里的，内置主题里没有时用示例站的 */
async function previewTheme(session: { tenantId: string; userId: string }, sessionOverrides: ThemeOverrides | undefined): Promise<{ themeId: string; overrides: ThemeOverrides }> {
  const fallback = buildDemoCompileInput().site.settings.theme.id
  const eff = effectivePreviewTheme(await storedTheme(session), sessionOverrides, fallback)
  return BUILTIN_THEMES.some((t) => t.id === eff.themeId) ? eff : { ...eff, themeId: fallback }
}

/** 预览：overrides 是当前会话里尚未保存的整站样式覆盖项；不传时用库里已保存的。服务端重新校验后才套到主题上 */
export async function previewAction(data: unknown, localeInput: unknown, overridesInput?: unknown): Promise<PreviewResult> {
  const session = await requireSession()
  const locale = asLocale(localeInput)
  try {
    const parsed = fromPuckData(data, coreRegistry)
    if (!parsed.ok) return { ok: false, message: parsed.issues.join('; ') }
    let overrides: ThemeOverrides | undefined
    if (overridesInput !== undefined && overridesInput !== null) {
      const o = themeOverridesSchema.safeParse(overridesInput)
      if (!o.success) return { ok: false, message: o.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') }
      overrides = o.data
    }
    const input = buildDemoCompileInput()
    const pages = input.site.pages.map((p) => {
      if (p.id !== DEMO_HOME_ID) return p
      const doc = p.document as { schemaVersion: number; locales: Record<string, PageData> }
      return { ...p, document: { ...doc, locales: { ...doc.locales, [locale]: parsed.page } } }
    })
    const theme = await previewTheme(session, overrides)
    const settings = { ...input.site.settings, theme: { ...input.site.settings.theme, id: theme.themeId, overrides: theme.overrides } }
    const site = { settings, pages }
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
      // 模型调用按次扣租户钱包：只有能编辑页面的角色才能发起
      await assertMemberCan(db, session, 'page.edit')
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

export type LoadThemeActionResult = { ok: true; siteId: string | null; overrides: ThemeOverrides; updatedAt: string | null } | { ok: false; issues: string[] }

/** 读库里已保存的整站样式覆盖项（刷新后恢复面板状态） */
export async function loadThemeAction(): Promise<LoadThemeActionResult> {
  const session = await requireSession()
  const r = await storedTheme(session)
  return r.status === 'ok' ? { ok: true, siteId: r.siteId, overrides: r.overrides, updatedAt: r.updatedAt } : { ok: true, siteId: null, overrides: {}, updatedAt: null }
}

/** 保存整站样式覆盖项：租户只取会话；校验、对比度与并发都在 saveThemeOverrides 里 */
export async function saveThemeAction(siteId: unknown, overrides: unknown, baseUpdatedAt: unknown): Promise<SaveThemeResult> {
  const session = await requireSession()
  if (typeof siteId !== 'string' || typeof baseUpdatedAt !== 'string') return { ok: false, issues: ['invalid input'] }
  try {
    const db = await getDb()
    await assertMemberCan(db, session, 'page.edit')
    return await saveThemeOverrides(db, session, { siteId, overrides, baseUpdatedAt, uiLocale: await uiLocaleOf() })
  } catch (e) {
    return { ok: false, issues: [toAppError(e).message] }
  }
}

/** 保存草稿：租户与用户只取会话；必需区块取自库里旧页面里的询盘入口 */
export async function saveDraftAction(pageId: unknown, localeInput: unknown, baseVersion: unknown, data: unknown): Promise<SaveActionResult> {
  const session = await requireSession()
  const locale = asLocale(localeInput)
  if (typeof pageId !== 'string' || typeof baseVersion !== 'number' || !Number.isInteger(baseVersion)) return { ok: false, issues: ['invalid input'] }
  try {
    const db = await getDb()
    await assertMemberCan(db, session, 'page.edit')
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
    await assertMemberCan(db, session, 'page.edit')
    const cur = await loadHomeDraft(db, session, locale)
    if (cur.status !== 'no_page' || cur.siteId !== siteId) return { ok: false, message: 'site not available' }
    await createHomeDraft(db, session, siteId, locale, demoHomePage(locale), await uiLocaleOf())
    return { ok: true }
  } catch (e) {
    const code = (e as { code?: string } | null)?.code
    if (code === '23505' || (e instanceof AppError && code === 'conflict')) return { ok: false, message: MESSAGES[await uiLocaleOf()].editor.homeExists }
    return { ok: false, message: toAppError(e).message }
  }
}

/** 整站样式：合并一次编辑（edit 里某项传 null 表示恢复默认），回传合并后的覆盖项、生效的颜色与字体和对比度问题；覆盖项不入库 */
export async function themeEditAction(current: unknown, edit: unknown): Promise<ThemeEditActionResult> {
  const session = await requireSession()
  const cur = themeOverridesSchema.safeParse(current ?? {})
  if (!cur.success) return { ok: false, issues: cur.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) }
  const merged = applyThemeEdit(cur.data, edit ?? {})
  if (!merged.ok) return merged
  const { themeId } = await previewTheme(session, merged.overrides)
  const base = BUILTIN_THEMES.find((t) => t.id === themeId) ?? BUILTIN_THEMES[0]
  if (!base) return { ok: false, issues: ['theme not found'] }
  const { tokens, contrast } = themePreview(base.tokens, merged.overrides)
  const c = tokens.color
  return {
    ok: true,
    overrides: merged.overrides,
    colors: { primary: c.primary, accent: c.accent, background: c.background, surface: c.surface, text: c.text, textMuted: c.textMuted, onPrimary: c.onPrimary },
    fonts: { heading: tokens.font.heading, body: tokens.font.body },
    contrast,
  }
}

export type AiProposeResult =
  | { ok: true; sandbox: boolean; notice?: string; data: Data; summary: string; changed: { id: string; type: string; label: string }[]; removed: { id: string; label: string }[]; rootChanged: boolean }
  | { ok: false; issues: string[] }

/** AI 一句话修改：提议与审查都在服务端；必需区块与事实绑定取自库里的页面（无库时用演示页），不信任前端。本机档位用沙盒提议器 */
export async function aiProposeAction(data: unknown, instructionInput: unknown, localeInput: unknown): Promise<AiProposeResult> {
  const session = await requireSession()
  const locale = asLocale(localeInput)
  const instruction = validateInstruction(instructionInput)
  if (!instruction.ok) return instruction
  try {
    const parsed = fromPuckData(data, coreRegistry)
    if (!parsed.ok) return { ok: false, issues: parsed.issues }
    let baseline = demoHomePage(locale)
    let bindings: FactBinding[] = []
    let db: Awaited<ReturnType<typeof getDb>> | null = null
    try {
      db = await getDb()
    } catch {
      db = null
    }
    if (db) {
      // 模型调用按次扣租户钱包：只有能编辑页面的角色才能发起
      await assertMemberCan(db, session, 'page.edit')
      const r = await loadHomeDraft(db, session, locale)
      if (r.status !== 'no_site') {
        if (r.status !== 'ok' || !r.page) return { ok: false, issues: ['page not found'] }
        baseline = r.page
        bindings = r.factBindings
      }
    }
    // 模型网关运行时（端点、资格、钱包闸门、虚拟密钥）尚未在 admin 装配（FU-C3-PUCK-D-GW），没有网关时退回沙盒并明确提示
    const gateway = getModelGateway(session)
    if (gateway && !db) return { ok: false, issues: ['database not connected'] }
    const resolved = resolveAiProposer(gateway, await uiLocaleOf())
    const proposal = await resolved.proposer.propose({ page: parsed.page, instruction: instruction.instruction, locale })
    const reviewed = reviewAiProposal(parsed.page, proposal, coreRegistry, { requiredBlockIds: requiredBlockIdsOf(baseline), factBindings: bindings })
    // 审查报错里可能夹着模型给的路径或键：真实模型的提议只回显清理并截断后的文字
    if (!reviewed.ok) return resolved.mode === 'model' ? { ok: false, issues: reviewed.issues.map(sanitizeModelText) } : reviewed
    const changed: { id: string; type: string; label: string }[] = []
    walkAll(reviewed.preview.content as unknown[], (b) => {
      const id = b.props.id
      if (typeof id === 'string' && reviewed.changedBlockIds.includes(id)) changed.push({ id, type: b.type, label: coreRegistry.get(b.type)?.label[locale] ?? b.type })
    })
    const removed: { id: string; label: string }[] = []
    walkAll(parsed.page.content as unknown[], (b) => {
      const id = b.props.id
      if (typeof id === 'string' && reviewed.removedBlockIds.includes(id)) removed.push({ id, label: coreRegistry.get(b.type)?.label[locale] ?? b.type })
    })
    return { ok: true, sandbox: resolved.mode === 'sandbox', ...(resolved.mode === 'sandbox' ? { notice: resolved.notice } : {}), data: toPuckData(reviewed.preview), summary: reviewed.summary, changed, removed, rootChanged: reviewed.rootChanged }
  } catch (e) {
    return { ok: false, issues: [toAppError(e).message] }
  }
}
