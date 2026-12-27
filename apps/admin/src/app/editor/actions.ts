'use server'
// 编辑器的服务端动作：预览与发布复用同一静态编译器；publishAction 保持只读预检，publishReleaseAction 直连受控落库与原子静态落盘。
import { AppError, isSiteLocale, type SiteLocale, toAppError } from '@platform/core'
import { isEnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { ALL_BUILTIN_THEMES, getBuiltinThemeById } from '@platform/renderer/builtin-themes'
import { compileSinglePageForLocale, prepareCompilePlan } from '@platform/renderer/compiler'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { type ContrastProblem, coreRegistry, type PageData, type ThemeOverrides, themeOverridesSchema } from '@platform/sitespec'
import type { Data } from '@puckeditor/core'
import { getLocale } from 'next-intl/server'
import { z } from 'zod'
import { reviewAiProposal, validateInstruction } from '@/editor/ai-edit'
import { unsupported } from '@/editor/ai-values'
import { inlineAssets } from '@/editor/inline-assets'
import { fromPuckData, toPuckData } from '@/editor/puck-data'
import { applyThemeEdit, themePreview } from '@/editor/theme-edit'
import { walkAll } from '@/editor/tree'
import { type AiFallbackReason, proposeEditorAiEdit } from '@/server/ai-proposer'
import { getDb } from '@/server/db'
import { preflightEditorPublish } from '@/server/editor-publish'
import { savedInquiryForm, withoutHiddenFields } from '@/server/inquiry-form-compile'
import { bindingsOf, createHomeDraft, displayFactValue, loadHomeDraft, type SaveDraftResult, saveDraft } from '@/server/pages'
import { requireSession } from '@/server/session'
import { loadSiteTheme, saveThemeOverrides } from '@/server/site-theme'
import { DEMO_HOME_ID, demoHomePage, type EditorLocale, requiredBlockIdsOf } from './demo-page'
import { executeEditorAtomicPublish, type PublishReleaseResult } from './static-root-publish'

export type PreviewResult = { ok: true; html: string } | { ok: false; message: string }
export type ThemeColors = { primary: string; accent: string; background: string; surface: string; text: string; textMuted: string; onPrimary: string }
export type ThemeEditActionResult =
  | { ok: true; overrides: ThemeOverrides; colors: ThemeColors; fonts: { heading: string; body: string }; contrast: ContrastProblem[] }
  | { ok: false; issues: string[] }
export type LoadThemeActionResult =
  | {
      ok: true
      persisted: boolean
      siteId?: string
      themeId: string
      updatedAt?: string
      canEdit: boolean
      overrides: ThemeOverrides
      colors: ThemeColors
      fonts: { heading: string; body: string }
      contrast: ContrastProblem[]
    }
  | { ok: false; issues: string[] }
export type SaveThemeActionResult =
  | { ok: true; updatedAt: string; overrides: ThemeOverrides; colors: ThemeColors; fonts: { heading: string; body: string }; contrast: ContrastProblem[] }
  | { ok: false; conflict: true; currentUpdatedAt: string }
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

function themeViewOf(
  themeId: string,
  overrides: ThemeOverrides,
): {
  colors: ThemeColors
  fonts: { heading: string; body: string }
  contrast: ContrastProblem[]
} | null {
  const base = getBuiltinThemeById(themeId) ?? ALL_BUILTIN_THEMES[0]
  if (!base) return null
  const { tokens, contrast } = themePreview(base.tokens, overrides)
  const c = tokens.color
  return {
    colors: {
      primary: c.primary,
      accent: c.accent,
      background: c.background,
      surface: c.surface,
      text: c.text,
      textMuted: c.textMuted,
      onPrimary: c.onPrimary,
    },
    fonts: { heading: tokens.font.heading, body: tokens.font.body },
    contrast,
  }
}

async function resolveTenantTheme(session: { tenantId: string; userId: string }): Promise<{
  persisted: boolean
  siteId?: string
  themeId: string
  overrides: ThemeOverrides
  updatedAt?: string
  canEdit: boolean
}> {
  const fallbackThemeId = buildDemoCompileInput().site.settings.theme.id
  try {
    const db = await getDb()
    const loaded = await loadSiteTheme(db, session, undefined, await uiLocaleOf())
    if (loaded.ok) {
      return {
        persisted: true,
        siteId: loaded.siteId,
        themeId: loaded.themeId,
        overrides: loaded.overrides,
        updatedAt: loaded.updatedAt,
        canEdit: loaded.canEdit,
      }
    }
  } catch {
    // 无库或未配置站点时回退到演示主题
  }
  return { persisted: false, themeId: fallbackThemeId, overrides: {}, canEdit: false }
}

async function resolveTenantSiteLocales(
  session: { tenantId: string; userId: string },
  activeLocale: EditorLocale,
): Promise<{ defaultLocale: SiteLocale; locales: SiteLocale[]; settings: unknown } | null> {
  try {
    const db = await getDb()
    const row = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const res = await tx.query<{ default_locale: unknown; locales: unknown; settings: unknown }>(
        `SELECT default_locale, locales, settings FROM site WHERE tenant_id = $1 ORDER BY created_at LIMIT 1`,
        [session.tenantId],
      )
      return res.rows[0] ?? null
    })
    if (!row) return null
    const defaultLocale: SiteLocale = isSiteLocale(row.default_locale) ? row.default_locale : activeLocale
    const localeSet = new Set<SiteLocale>([defaultLocale, activeLocale])
    if (Array.isArray(row.locales)) {
      for (const rawLoc of row.locales) {
        if (isSiteLocale(rawLoc)) localeSet.add(rawLoc)
      }
    }
    return { defaultLocale, locales: [...localeSet], settings: row.settings }
  } catch {
    // 无库或未配置主站时回退到演示双语设置
    return null
  }
}

/** 预览：优先使用库里站点主题（theme.id 与已保存覆盖项）及主站语言配置；若传入当前未保存的 overridesInput 则先校验再套用 */
export async function previewAction(data: unknown, localeInput: unknown, overridesInput?: unknown): Promise<PreviewResult> {
  const session = await requireSession()
  const locale = asLocale(localeInput)
  try {
    const parsed = fromPuckData(data, coreRegistry)
    if (!parsed.ok) return { ok: false, message: parsed.issues.join('; ') }
    const [dbTheme, siteLocales] = await Promise.all([resolveTenantTheme(session), resolveTenantSiteLocales(session, locale)])
    const siteSettings = siteLocales?.settings
    let overrides: ThemeOverrides | undefined = Object.keys(dbTheme.overrides).length > 0 ? dbTheme.overrides : undefined
    if (overridesInput !== undefined && overridesInput !== null) {
      const o = themeOverridesSchema.safeParse(overridesInput)
      if (!o.success) return { ok: false, message: o.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') }
      overrides = Object.keys(o.data).length > 0 ? o.data : undefined
    }
    const input = buildDemoCompileInput()
    const inquiryForm = savedInquiryForm(siteSettings)
    const pages = input.site.pages.map((p) => {
      if (p.id !== DEMO_HOME_ID) return p
      const doc = p.document as { schemaVersion: number; locales: Record<string, PageData> }
      const nextLocales: Record<string, PageData> = { ...doc.locales, [locale]: withoutHiddenFields(parsed.page, siteSettings) }
      if (siteLocales && !nextLocales[siteLocales.defaultLocale]) {
        nextLocales[siteLocales.defaultLocale] = withoutHiddenFields(parsed.page, siteSettings)
      }
      return { ...p, document: { ...doc, locales: nextLocales } }
    })
    const baseTheme = { id: dbTheme.themeId, ...(overrides ? { overrides } : {}) }
    const settings = {
      ...input.site.settings,
      ...(siteLocales ? { defaultLocale: siteLocales.defaultLocale, locales: siteLocales.locales } : {}),
      theme: baseTheme,
    }
    const site = { settings, pages }
    // 编译器从顶层 theme 取基础色板与布局，再叠加站点设置中的覆盖项。
    const next = { ...input, site, theme: getBuiltinThemeById(settings.theme.id) ?? input.theme, ...(inquiryForm ? { inquiryForm } : {}) }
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

export type { PublishReleaseResult }

/** 发布校验（预检）的依据由服务端决定：库里有首页且该语言有数据就用库里的旧数据、绑定与事实；不写发布版本表 */
export async function publishAction(data: unknown, localeInput: unknown): Promise<PublishResult> {
  const session = await requireSession()
  const locale = asLocale(localeInput)
  try {
    const res = await preflightEditorPublish(session, data, locale)
    return res.ok ? { ok: true } : { ok: false, issues: res.issues }
  } catch (e) {
    return { ok: false, issues: [toAppError(e).message] }
  }
}

/** 正式发布：执行与 publishAction 相同的完整预检，校验通过且 DB 有站点时调用 publishSiteReleaseInDb 落库并切换版本 */
export async function publishReleaseAction(data: unknown, localeInput: unknown, ...rest: [targetInput?: unknown]): Promise<PublishReleaseResult> {
  if (rest.length > 0) {
    return executeEditorAtomicPublish(data, localeInput, { hasExplicitTarget: true, target: rest[0] })
  }
  return executeEditorAtomicPublish(data, localeInput)
}

export type SaveActionResult = SaveDraftResult | { ok: false; issues: string[] }

/** 保存草稿：租户与用户只取会话；必需区块取自库里旧页面里的询盘入口 */
export async function saveDraftAction(pageId: unknown, localeInput: unknown, baseVersion: unknown, data: unknown): Promise<SaveActionResult> {
  const session = await requireSession()
  if (!isSiteLocale(localeInput) || typeof pageId !== 'string' || typeof baseVersion !== 'number' || !Number.isInteger(baseVersion)) {
    return { ok: false, issues: ['invalid input'] }
  }
  try {
    const db = await getDb()
    const cur = await loadHomeDraft(db, session, localeInput)
    if (cur.status === 'no_site') return { ok: false, issues: ['page not found'] }
    const target =
      cur.status === 'ok' && cur.pageId === pageId
        ? { requiredBlockIds: cur.page ? requiredBlockIdsOf(cur.page) : [] }
        : { customSiteId: cur.siteId, requiredBlockIdsOf }
    if ('customSiteId' in target && !z.guid().safeParse(pageId).success) return { ok: false, issues: ['page not found'] }
    return await saveDraft(db, session, {
      pageId,
      locale: localeInput,
      baseVersion,
      data,
      ...target,
      uiLocale: await uiLocaleOf(),
    })
  } catch (e) {
    return { ok: false, issues: [toAppError(e).message] }
  }
}

export type CreateActionResult = { ok: true } | { ok: false; message: string }

export async function createHomeAction(siteId: unknown, localeInput: unknown): Promise<CreateActionResult> {
  const session = await requireSession()
  if (typeof siteId !== 'string' || (localeInput !== 'en' && localeInput !== 'zh-CN')) return { ok: false, message: 'invalid input' }
  const locale = localeInput
  try {
    const db = await getDb()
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

/** 载入站点主题与已入库覆盖项（用于编辑器打开/刷新恢复与并发冲突重读） */
export async function loadThemeAction(): Promise<LoadThemeActionResult> {
  const session = await requireSession()
  const resolved = await resolveTenantTheme(session)
  const view = themeViewOf(resolved.themeId, resolved.overrides)
  if (!view) return { ok: false, issues: ['theme not found'] }
  return {
    ok: true,
    persisted: resolved.persisted,
    siteId: resolved.siteId,
    themeId: resolved.themeId,
    updatedAt: resolved.updatedAt,
    canEdit: resolved.canEdit,
    overrides: resolved.overrides,
    ...view,
  }
}

/** 保存整站样式覆盖项到库（site.settings.theme.overrides），带乐观并发与对比度检查 */
export async function saveThemeAction(siteId: unknown, overridesInput: unknown, baseUpdatedAt: unknown): Promise<SaveThemeActionResult> {
  const session = await requireSession()
  const parsed = themeOverridesSchema.safeParse(overridesInput ?? {})
  if (!parsed.success) return { ok: false, issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) }
  try {
    const db = await getDb()
    const uiLocale = await uiLocaleOf()
    const saved = await saveThemeOverrides(db, session, { siteId, overrides: parsed.data, baseUpdatedAt, uiLocale })
    if (!saved.ok) return saved
    const loaded = await loadSiteTheme(db, session, siteId, uiLocale)
    const themeId = loaded.ok ? loaded.themeId : buildDemoCompileInput().site.settings.theme.id
    const view = themeViewOf(themeId, parsed.data)
    if (!view) return { ok: false, issues: ['theme not found'] }
    return { ok: true, updatedAt: saved.updatedAt, overrides: parsed.data, ...view }
  } catch (e) {
    return { ok: false, issues: [toAppError(e).message] }
  }
}

/** 整站样式：合并一次编辑（edit 里某项传 null 表示恢复默认），基于站点当前主题计算生效色值、字体和对比度 */
export async function themeEditAction(current: unknown, edit: unknown): Promise<ThemeEditActionResult> {
  const session = await requireSession()
  const cur = themeOverridesSchema.safeParse(current ?? {})
  if (!cur.success) return { ok: false, issues: cur.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) }
  const merged = applyThemeEdit(cur.data, edit ?? {})
  if (!merged.ok) return merged
  const resolved = await resolveTenantTheme(session)
  const view = themeViewOf(resolved.themeId, merged.overrides)
  if (!view) return { ok: false, issues: ['theme not found'] }
  return {
    ok: true,
    overrides: merged.overrides,
    ...view,
  }
}

export type AiProposeResult =
  | {
      ok: true
      mode: 'gateway' | 'sandbox'
      sandbox: boolean
      fallbackReason?: AiFallbackReason
      endpointKey?: string
      chargeCapped?: boolean
      costMicrosUsd?: number
      costCurrency?: string
      modelCallId?: string | null
      data: Data
      summary: string
      changed: { id: string; type: string; label: string }[]
      removed: { id: string; label: string }[]
      rootChanged: boolean
    }
  // 拒绝前已经调过模型并扣费时，带上这几项
  | ({ ok: false; issues: string[] } & Partial<AiCharge>)

// costMicrosUsd 是钱包实际记账的金额，币种见 costCurrency（没有记账信息时是调用方的美元估算）
type AiCharge = { mode: 'gateway'; sandbox: boolean; endpointKey: string; costMicrosUsd: number; costCurrency?: string }

// 再要一次最多是两个模型各 45 秒，第一轮超过这个时间就放不进代理的 120 秒
const ASK_AGAIN_WITHIN_MS = 25_000

/** 提议里本工作区拿不出依据的数字和证书（原文写法） */
async function unconfirmedValues(
  db: Awaited<ReturnType<typeof getDb>> | null,
  session: { tenantId: string; userId: string },
  before: PageData,
  after: PageData,
): Promise<string[]> {
  // 没有要查依据的内容，或没有账本可查，就不查库
  const open = unsupported(before, after, [], [])
  if (!db || open.length === 0) return open
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const facts = await tx.query<{ value: unknown; unit: string | null }>(
      `SELECT value, unit FROM fact WHERE tenant_id = $1 AND status = 'CONFIRMED' AND (valid_until IS NULL OR valid_until > (now() AT TIME ZONE 'UTC')::date)`,
      [session.tenantId],
    )
    // 本工作区的型号和产品名里的数字是名称的一部分
    const names = await tx.query<{ name: string }>(
      `SELECT DISTINCT name FROM (
         SELECT unnest(ARRAY[model_no, sku, name_zh]) AS name FROM product WHERE tenant_id = $1
         UNION ALL SELECT unnest(ARRAY[model_no, sku]) FROM product_variant WHERE tenant_id = $1
         UNION ALL SELECT title FROM product_copy WHERE tenant_id = $1) n WHERE name ~ '[0-9]'`,
      [session.tenantId],
    )
    return unsupported(
      before,
      after,
      facts.rows.map((f) => ({ ...f, display: displayFactValue(f.value) })),
      names.rows.map((n) => n.name),
    )
  })
}

/** AI 一句话修改：提示注入防护、ai-gateway 结构化输出与计量（无凭据或故障优雅降级沙盒）、程序审查全部在服务端完成 */
export async function aiProposeAction(data: unknown, instructionInput: unknown, localeInput: unknown): Promise<AiProposeResult> {
  const session = await requireSession()
  const locale = asLocale(localeInput)
  const instruction = validateInstruction(instructionInput)
  if (!instruction.ok) return instruction
  // 本次请求里已扣费的调用合计
  let charged: AiCharge | undefined
  try {
    const parsed = fromPuckData(data, coreRegistry)
    if (!parsed.ok) return { ok: false, issues: parsed.issues }
    let db: Awaited<ReturnType<typeof getDb>> | null = null
    try {
      db = await getDb()
    } catch {
      db = null
    }
    const uiLocale = await uiLocaleOf()
    const ask = async () => {
      const r = await proposeEditorAiEdit({ db, session, page: parsed.page, instruction: instruction.instruction, locale, uiLocale, bill: true })
      if (!r.ok) return r
      const cost = r.charged?.amountMicros ?? (r.mode === 'gateway' ? r.costMicrosUsd : undefined)
      if (cost !== undefined)
        charged = {
          mode: 'gateway',
          sandbox: false,
          endpointKey: r.charged?.endpointKey ?? (r.mode === 'gateway' ? r.endpointKey : ''),
          costMicrosUsd: (charged?.costMicrosUsd ?? 0) + cost,
          costCurrency: r.charged?.currency || charged?.costCurrency,
        }
      return r
    }
    // 守住打开着的这一页自己的询盘入口和事实绑定；保存时 saveDraft 仍按库里的旧稿再查一遍
    const review = (proposal: Parameters<typeof reviewAiProposal>[1]) =>
      reviewAiProposal(parsed.page, proposal, coreRegistry, {
        requiredBlockIds: requiredBlockIdsOf(parsed.page),
        factBindings: bindingsOf(parsed.page),
      })
    const started = Date.now()
    let proposed = await ask()
    if (!proposed.ok) return proposed
    let reviewed = review(proposed.proposal)
    // C4-08：模型的提案没过校验时自动再要一次（照常查余额、照常扣费）；第二次没调到模型就报第一次的原因
    if (!reviewed.ok && proposed.mode === 'gateway' && Date.now() - started < ASK_AGAIN_WITHIN_MS) {
      const again = await ask()
      if (!again.ok || again.mode !== 'gateway') return { ...reviewed, ...charged }
      proposed = again
      reviewed = review(again.proposal)
    }
    if (!reviewed.ok) return { ...reviewed, ...charged }
    const unconfirmed = await unconfirmedValues(db, session, parsed.page, reviewed.preview)
    if (unconfirmed.length > 0)
      return { ok: false, issues: [MESSAGES[uiLocale].editor.aiUnconfirmedValue.replace('{values}', unconfirmed.join(', '))], ...charged }
    const changed: { id: string; type: string; label: string }[] = []
    walkAll(reviewed.preview.content as unknown[], (b) => {
      const id = b.props.id
      if (typeof id === 'string' && reviewed.changedBlockIds.includes(id))
        changed.push({ id, type: b.type, label: coreRegistry.get(b.type)?.label[locale] ?? b.type })
    })
    const removed: { id: string; label: string }[] = []
    walkAll(parsed.page.content as unknown[], (b) => {
      const id = b.props.id
      if (typeof id === 'string' && reviewed.removedBlockIds.includes(id)) removed.push({ id, label: coreRegistry.get(b.type)?.label[locale] ?? b.type })
    })
    if (proposed.mode === 'gateway') {
      return {
        ok: true,
        mode: 'gateway',
        sandbox: false,
        endpointKey: proposed.endpointKey,
        costMicrosUsd: charged?.costMicrosUsd,
        costCurrency: charged?.costCurrency,
        modelCallId: proposed.modelCallId,
        chargeCapped: proposed.chargeCapped,
        data: toPuckData(reviewed.preview),
        summary: reviewed.summary,
        changed,
        removed,
        rootChanged: reviewed.rootChanged,
      }
    }
    return {
      ok: true,
      mode: 'sandbox',
      sandbox: true,
      fallbackReason: proposed.fallbackReason,
      // 模型答了但没法用时已经扣费
      ...(charged && { endpointKey: charged.endpointKey, costMicrosUsd: charged.costMicrosUsd, costCurrency: charged.costCurrency }),
      data: toPuckData(reviewed.preview),
      summary: reviewed.summary,
      changed,
      removed,
      rootChanged: reviewed.rootChanged,
    }
  } catch (e) {
    return { ok: false, issues: [toAppError(e).message], ...charged }
  }
}
