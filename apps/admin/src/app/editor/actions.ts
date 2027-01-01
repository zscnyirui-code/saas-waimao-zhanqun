'use server'
import { AppError, isSiteLocale, type SiteLocale, toAppError } from '@platform/core'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { isEnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { ALL_BUILTIN_THEMES, getBuiltinThemeById } from '@platform/renderer/builtin-themes'
import { compileSinglePageForLocale, prepareCompilePlan } from '@platform/renderer/compiler'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { type ContrastProblem, coreRegistry, type PageData, type PageType, type ThemeOverrides, themeOverridesSchema } from '@platform/sitespec'
import type { Data } from '@puckeditor/core'
import { getLocale } from 'next-intl/server'
import { z } from 'zod'
// 编辑器的服务端动作：预览与发布复用同一静态编译器；publishAction 保持只读预检，publishReleaseAction 直连受控落库与原子静态落盘。
import { formatExactMicros } from '@/app/wallet/exact-amount'
import { reviewAiProposal, validateInstruction } from '@/editor/ai-edit'
import { inlineAssets } from '@/editor/inline-assets'
import { type FactBinding, fromPuckData, toPuckData } from '@/editor/puck-data'
import { applyThemeEdit, followPaper, themePreview } from '@/editor/theme-edit'
import { walkAll } from '@/editor/tree'
import type { CostConfirmation, ModelCharge, Shortfall } from '@/server/ai-credits'
import { type AiFallbackReason, proposeEditorAiEdit } from '@/server/ai-proposer'
import { getDb } from '@/server/db'
import { getEditLockStatus } from '@/server/editor-lifecycle'
import { preflightEditorPublish } from '@/server/editor-publish'
import { draftState, fontsInside, selfContained, selfContainedWithPhotos, storedPageVersion } from '@/server/editor-saved-preview'
import { savedInquiryForm, withoutHiddenFields } from '@/server/inquiry-form-compile'
import {
  assembleMerchantSiteSpecFromDb,
  loadConfirmedFactsForSiteSpec,
  normalizePageDataForCompile,
  withoutHiddenFigures,
} from '@/server/merchant-site-compile'
import { createHomeDraft, loadHomeDraft, loadPageDraft, type SaveDraftResult, saveDraft } from '@/server/pages'
import { requireSession } from '@/server/session'
import { loadSiteTheme, saveThemeOverrides } from '@/server/site-theme'
import { DEMO_HOME_ID, demoHomePage, type EditorLocale, requiredBlockIdsOf } from './demo-page'
import { executeEditorAtomicPublish, type PublishReleaseResult } from './static-root-publish'

/** version: the stored version of the page that is drawn; older: a newer one has been stored since */
export type PreviewResult = { ok: true; html: string; version?: number; older?: boolean } | { ok: false; message: string }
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

/**
 * 预览：库里有真实商户站点时按商户自身站点规格（含已确认事实、页面、产品与导航）组装编译，仅在无库或未开通站点时回退演示站点。
 * With `versionInput` the page is drawn from that stored version and `data` only stands in where that version has no words
 * in this language yet. Without it, as on the practice page, `data` is what is drawn.
 */
export async function previewAction(
  data: unknown,
  localeInput: unknown,
  overridesInput?: unknown,
  pageIdInput?: unknown,
  versionInput?: unknown,
): Promise<PreviewResult> {
  const session = await requireSession()
  const locale = asLocale(localeInput)
  try {
    const parsed = fromPuckData(data, FULL_BLOCK_REGISTRY, await uiLocaleOf())
    if (!parsed.ok) return { ok: false, message: parsed.issues.join('; ') }

    let hasExplicitOverrides = false
    let explicitOverrides: ThemeOverrides | undefined
    if (overridesInput !== undefined && overridesInput !== null) {
      const o = themeOverridesSchema.safeParse(overridesInput)
      if (!o.success) return { ok: false, message: o.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') }
      hasExplicitOverrides = true
      explicitOverrides = Object.keys(o.data).length > 0 ? o.data : undefined
    }

    let merchantDb: Awaited<ReturnType<typeof getDb>> | null = null
    let merchantSiteContext: {
      readonly siteId: string
      readonly targetPage?: {
        readonly pageId: string
        readonly pageType: PageType
        readonly route: string
      }
      readonly homePageId?: string
      readonly homeRoute?: string
    } | null = null

    try {
      const db = await getDb()
      const explicitPageId = pageIdInput !== undefined && pageIdInput !== null && pageIdInput !== '' ? z.guid().safeParse(pageIdInput) : null
      const found = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
        const siteRes = await tx.query<{ id: string }>(
          `SELECT s.id
             FROM site s
             JOIN tenant t ON t.id = s.tenant_id
            WHERE s.tenant_id = $1::uuid
            ORDER BY s.created_at ASC
            LIMIT 1`,
          [session.tenantId],
        )
        const siteId = siteRes.rows[0]?.id
        if (!siteId) return null

        if (explicitPageId) {
          if (!explicitPageId.success) return { missingExplicitPage: true as const }
          const pgRes = await tx.query<{ id: string; site_id: string; route: string; page_type: string }>(
            `SELECT id, site_id, route, page_type FROM page WHERE id = $1::uuid AND tenant_id = $2::uuid`,
            [explicitPageId.data, session.tenantId],
          )
          const row = pgRes.rows[0]
          if (!row) return { missingExplicitPage: true as const }
          return {
            siteId: row.site_id,
            targetPage: { pageId: row.id, pageType: row.page_type as PageType, route: row.route },
          }
        }

        const homeRes = await tx.query<{ id: string; route: string }>(
          `SELECT id, route FROM page WHERE tenant_id = $1::uuid AND site_id = $2::uuid AND page_type = 'HOME' LIMIT 1`,
          [session.tenantId, siteId],
        )
        const homeRow = homeRes.rows[0]
        return {
          siteId,
          homePageId: homeRow?.id,
          homeRoute: homeRow?.route ?? '/',
        }
      })

      if (found && 'missingExplicitPage' in found) {
        return { ok: false, message: 'page not found' }
      }
      if (found) {
        merchantDb = db
        merchantSiteContext = found
      }
    } catch {
      // 无真实数据库或局部测试桩时回退到离线演示站点
      merchantDb = null
      merchantSiteContext = null
    }

    if (merchantDb && merchantSiteContext) {
      const version = z.number().int().positive().safeParse(versionInput).data
      const stored =
        version && merchantSiteContext.targetPage ? await storedPageVersion(merchantDb, session, merchantSiteContext.targetPage.pageId, version, locale) : null
      const older =
        stored && merchantSiteContext.targetPage
          ? (await draftState(merchantDb, session, merchantSiteContext.targetPage.pageId, version as number)) === 'other'
          : false
      const document = stored ?? parsed.page
      const { targetPage: opened } = merchantSiteContext
      const assembled = await assembleMerchantSiteSpecFromDb({
        db: merchantDb,
        session,
        siteId: merchantSiteContext.siteId,
        activeLocale: locale,
        filesOnRequest: true,
        ...(opened && opened.pageType !== 'HOME'
          ? { activePage: { pageId: opened.pageId, pageType: opened.pageType, route: opened.route, document } }
          : {
              activeHomePage: document,
              activeHomePageId: opened?.pageId ?? merchantSiteContext.homePageId,
              activeHomeRoute: opened?.route ?? merchantSiteContext.homeRoute,
            }),
      })

      const nextThemeSetting = hasExplicitOverrides
        ? { id: assembled.siteSpec.settings.theme.id, ...(explicitOverrides ? { overrides: explicitOverrides } : {}) }
        : assembled.siteSpec.settings.theme
      const rawSite = {
        ...assembled.siteSpec,
        settings: {
          ...assembled.siteSpec.settings,
          theme: nextThemeSetting,
        },
      }
      const site = assembled.hiddenFactIds?.size ? withoutHiddenFigures(rawSite, assembled.hiddenFactIds) : rawSite
      const repos = createPgDatabaseRepositories(merchantDb)
      const referencedFacts = await loadConfirmedFactsForSiteSpec({ repos, session, siteSpec: site })
      const confirmedFacts = new Map([...(assembled.certificateFacts ?? []), ...referencedFacts])
      const compileInput = {
        tenantId: session.tenantId,
        releaseId: 'preview-draft',
        baseUrl: `https://${assembled.tenantSlug}.preview.invalid`,
        trustLevel: assembled.trustLevel,
        servingState: assembled.servingState,
        today: new Date().toISOString().slice(0, 10),
        site,
        theme: getBuiltinThemeById(site.settings.theme.id) ?? assembled.theme,
        confirmedFacts,
        assets: assembled.assets,
        omitMissingImages: true,
        buyerPages: assembled.buyerPages,
        ...(assembled.inquiryForm ? { inquiryForm: assembled.inquiryForm } : {}),
        ...(assembled.enableStorefrontChat !== undefined ? { enableStorefrontChat: assembled.enableStorefrontChat } : {}),
      }
      const plan = prepareCompilePlan(compileInput, FULL_BLOCK_REGISTRY)
      const targetPage = merchantSiteContext.targetPage
        ? site.pages.find((p) => p.id === merchantSiteContext.targetPage?.pageId)
        : site.pages.find((p) => p.type === 'HOME')
      if (!targetPage) return { ok: false, message: 'page not found' }
      const out = compileSinglePageForLocale(compileInput, plan, plan.validatedSettings, locale, targetPage)
      if (!out) return { ok: false, message: 'page not compiled' }
      const files: Record<string, { content: string }> = { [plan.hashedCssPath]: { content: plan.cssContent } }
      for (const [path, content] of plan.scripts) files[path] = { content }
      files[plan.hashedMotionJsPath] = { content: plan.motionJsContent }
      if (plan.chatAssets) {
        files[plan.chatAssets.cssPath] = { content: plan.chatAssets.cssContent }
        files[plan.chatAssets.jsPath] = { content: plan.chatAssets.jsContent }
      }
      const carried = { ...files, ...plan.fonts?.binaryFiles, ...assembled.binaryFiles }
      const html = await selfContainedWithPhotos(session, out.html, carried, assembled.filesOnRequest)
      return { ok: true, html, ...(stored ? { version, older } : {}) }
    }

    const [dbTheme, siteLocales] = await Promise.all([resolveTenantTheme(session), resolveTenantSiteLocales(session, locale)])
    const siteSettings = siteLocales?.settings
    const overrides: ThemeOverrides | undefined = hasExplicitOverrides
      ? explicitOverrides
      : Object.keys(dbTheme.overrides).length > 0
        ? dbTheme.overrides
        : undefined
    const input = buildDemoCompileInput()
    const inquiryForm = savedInquiryForm(siteSettings)
    const normalizedPreviewPage = normalizePageDataForCompile(withoutHiddenFields(parsed.page, siteSettings))
    const pages = input.site.pages.map((p) => {
      if (p.id !== DEMO_HOME_ID) return p
      const doc = p.document as { schemaVersion: number; locales: Record<string, PageData> }
      const nextLocales: Record<string, PageData> = { ...doc.locales, [locale]: normalizedPreviewPage }
      if (siteLocales && !nextLocales[siteLocales.defaultLocale]) {
        nextLocales[siteLocales.defaultLocale] = normalizedPreviewPage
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
    const fonts = plan.fonts?.binaryFiles ?? {}
    const files: Record<string, { content: string }> = { [plan.hashedCssPath]: { content: fontsInside(plan.cssContent, (path) => fonts[path]) } }
    for (const [path, content] of plan.scripts) files[path] = { content }
    files[plan.hashedMotionJsPath] = { content: plan.motionJsContent }
    if (plan.chatAssets) {
      files[plan.chatAssets.cssPath] = { content: plan.chatAssets.cssContent }
      files[plan.chatAssets.jsPath] = { content: plan.chatAssets.jsContent }
    }
    const carried = { ...files, ...fonts }
    return { ok: true, html: selfContained(inlineAssets(out.html, files), (path) => carried[path]) }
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

/**
 * 保存草稿：租户与用户只取会话；必需区块取自库里旧页面里的询盘入口。
 * `forPreview`: stored because Preview was pressed, so the version is cleared again after a while.
 */
export async function saveDraftAction(
  pageId: unknown,
  localeInput: unknown,
  baseVersion: unknown,
  data: unknown,
  forPreview?: unknown,
): Promise<SaveActionResult> {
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
      forPreview: forPreview === true,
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
    const overrides = saved.overrides ?? parsed.data
    const view = themeViewOf(themeId, overrides)
    if (!view) return { ok: false, issues: ['theme not found'] }
    return { ok: true, updatedAt: saved.updatedAt, overrides, ...view }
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
  const base = getBuiltinThemeById(resolved.themeId) ?? ALL_BUILTIN_THEMES[0]
  const overrides = base ? followPaper(base.tokens, cur.data, merged.overrides) : merged.overrides
  const view = themeViewOf(resolved.themeId, overrides)
  if (!view) return { ok: false, issues: ['theme not found'] }
  return {
    ok: true,
    overrides,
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
      charge?: ModelCharge | null
      shortfall?: Shortfall
      modelCallId?: string | null
      data: Data
      summary: string
      changed: { id: string; type: string; label: string }[]
      removed: { id: string; label: string }[]
      rootChanged: boolean
    }
  | { ok: false; issues: string[]; confirm?: CostConfirmation }

/** AI 一句话修改：提示注入防护、ai-gateway 结构化输出与计量（无凭据或故障优雅降级沙盒）、程序审查全部在服务端完成 */
export async function aiProposeAction(
  data: unknown,
  instructionInput: unknown,
  localeInput: unknown,
  pageIdInput?: unknown,
  confirmedInput?: unknown,
  statedInput?: unknown,
): Promise<AiProposeResult> {
  const session = await requireSession()
  const locale = asLocale(localeInput)
  const instruction = validateInstruction(instructionInput)
  if (!instruction.ok) return instruction
  try {
    const parsed = fromPuckData(data, FULL_BLOCK_REGISTRY, await uiLocaleOf())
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
      // The baseline is the page being edited: the one the editor names, otherwise the home page.
      const named = pageIdInput === undefined || pageIdInput === null || pageIdInput === '' ? null : pageIdInput
      let target: { pageId: string; page: PageData | null; factBindings: FactBinding[]; canEdit: boolean } | null = null
      if (named === null) {
        const r = await loadHomeDraft(db, session, locale)
        if (r.status !== 'no_site') {
          if (r.status !== 'ok' || !r.page) return { ok: false, issues: ['page not found'] }
          target = { pageId: r.pageId, page: r.page, factBindings: r.factBindings, canEdit: r.canEdit !== false }
        }
      } else {
        const id = z.guid().safeParse(named)
        const found = id.success ? await loadPageDraft(db, session, id.data, locale) : null
        if (!id.success || !found?.page) return { ok: false, issues: ['page not found'] }
        target = { pageId: id.data, ...found }
      }
      if (target?.page) {
        baseline = target.page
        bindings = target.factBindings
        // Another editor's lock refuses before any hold or model call. A role that cannot edit is refused by the hold itself.
        if (target.canEdit) {
          const lock = await getEditLockStatus(db, session, target.pageId)
          if (lock.locked && !lock.heldByMe) {
            const message =
              (await uiLocaleOf()) === 'en'
                ? `Currently being edited by ${lock.holderName}. No model was called and nothing was charged.`
                : `当前页面正在由 ${lock.holderName} 编辑。未调用模型，也未扣费。`
            return { ok: false, issues: [message] }
          }
        }
      }
    }
    // The program's review, known before the charge is written so that a refused answer is marked as blocked
    const judge = (proposal: Parameters<typeof reviewAiProposal>[1]) => {
      const reviewed = reviewAiProposal(parsed.page, proposal, FULL_BLOCK_REGISTRY, {
        requiredBlockIds: requiredBlockIdsOf(baseline),
        factBindings: bindings,
      })
      if (!reviewed.ok) return reviewed
      // C2-06: the assistant writes text, so it may not add a block that needs the merchant's own proof or material
      const had = new Set<unknown>()
      walkAll(parsed.page.content as unknown[], (b) => had.add(b.props.id))
      const unproven: string[] = []
      walkAll(reviewed.preview.content as unknown[], (b) => {
        if (!had.has(b.props.id) && !coreRegistry.has(b.type)) unproven.push(b.type)
      })
      return unproven.length > 0 ? { ok: false as const, issues: unproven.map((type) => `block type ${type} cannot be added by AI`) } : reviewed
    }
    const proposed = await proposeEditorAiEdit({
      db,
      session,
      page: parsed.page,
      instruction: instruction.instruction,
      locale,
      uiLocale: await uiLocaleOf(),
      bill: true,
      isBlocked: (proposal) => !judge(proposal).ok,
      ...(typeof confirmedInput === 'string' && /^\d{1,18}$/.test(confirmedInput) ? { confirmedMicros: confirmedInput } : {}),
      ...(typeof statedInput === 'string' && /^\d{1,18}$/.test(statedInput) ? { statedMicros: statedInput } : {}),
    })
    if (!proposed.ok) return proposed

    const reviewed = judge(proposed.proposal)
    if (!reviewed.ok) {
      // A5-11: the model ran, so the merchant is told what this refused answer cost
      const ui = await uiLocaleOf()
      const charged = proposed.charge
        ? MESSAGES[ui].editor.aiBlockedCharged.replace('{amount}', formatExactMicros(String(proposed.charge.amountMicros), ui, proposed.charge.currency))
        : null
      return { ok: false, issues: charged ? [charged, ...reviewed.issues] : reviewed.issues }
    }
    const changed: { id: string; type: string; label: string }[] = []
    walkAll(reviewed.preview.content as unknown[], (b) => {
      const id = b.props.id
      if (typeof id === 'string' && reviewed.changedBlockIds.includes(id))
        changed.push({ id, type: b.type, label: FULL_BLOCK_REGISTRY.get(b.type)?.label[locale] ?? b.type })
    })
    const removed: { id: string; label: string }[] = []
    walkAll(parsed.page.content as unknown[], (b) => {
      const id = b.props.id
      if (typeof id === 'string' && reviewed.removedBlockIds.includes(id)) removed.push({ id, label: FULL_BLOCK_REGISTRY.get(b.type)?.label[locale] ?? b.type })
    })
    if (proposed.mode === 'gateway') {
      return {
        ok: true,
        mode: 'gateway',
        sandbox: false,
        endpointKey: proposed.endpointKey,
        costMicrosUsd: proposed.costMicrosUsd,
        charge: proposed.charge,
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
      charge: proposed.charge,
      ...(proposed.shortfall ? { shortfall: proposed.shortfall } : {}),
      data: toPuckData(reviewed.preview),
      summary: reviewed.summary,
      changed,
      removed,
      rootChanged: reviewed.rootChanged,
    }
  } catch (e) {
    return { ok: false, issues: [toAppError(e).message] }
  }
}
