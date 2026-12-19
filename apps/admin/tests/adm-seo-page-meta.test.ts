// @vitest-environment happy-dom
// ADM-SEO-PAGE-META 独立验收锁测（J2-03 TDD 先行 · UI-SEO-01 / P1）：
// 1. 独占路径与架构边界：apps/admin/src/app/seo/page-meta/** 齐全（page.tsx、loading.tsx、'use client' error.tsx、无 'use client' 纯 RSC 模型 page-meta-model.ts、serp-preview-panel.tsx、site-seo-template-card.tsx、page-meta-workbench.tsx、messages.zh-CN.json、messages.en.json）；
// 2. Tokens v2、MWG 无障碍卫生与双语完全对称：零硬编码 hex/rgb/hsl 色值、零原始 Tailwind 色板类、零 100vw、零 <ul> 包裹 checkbox/radio、zh-CN/en 键集 100% 递归对称、英文零中文残留、零内部代号泄漏；
// 3. 路由加载与错误边界：loading.tsx 渲染 aria-busy 骨架与 motion-reduce，error.tsx 渲染 role="alert" + min-h-11 重试按钮且零堆栈/UUID 泄漏；
// 4. 纯领域模型与 SERP 摘要计算：36 位 UUID 脱敏、canonicalPath 规范校验、seo-guard 未核实声明拦截、{{pageTitle}} | {{siteName}} 模板合成、<=60/<=160 截断计算与默认描述回退、缺失 Meta 筛选与循环定位；
// 5. 页面会话与本地演示守卫：page.tsx 调用 requireSession() + isUnprovisionedLocalDemoSession() -> LocalDemoNotice，正式态接入 AppShell current="/seo/page-meta"，全 DOM 零 36 位 UUID 泄漏；
// 6. 页面级 SEO Meta 编辑、实时 SERP 预览、超长截断告警与 seo-guard 拦截：包含产品模板页槽位（LED / UFO），实时更新 title/description/canonicalPath/noindex Switch、字数计数、SERP 截断告警，拦截超长或未核实声明并路由焦点；
// 7. PATCH /api/pages/[id]/meta 持久化与 404/501 诚实降级：200 展示“发布后生效”并脱敏回执 UUID；404/501 诚实提示只读/接口未接入降级（绝不伪造已持久化成功）；503 保留输入并支持重试；
// 8. 站点级 titleTemplate 与 defaultDescription 模板管理及 PATCH /api/sites/[id]/settings/seo：实时联动 SERP 预览、校验缺少 {{pageTitle}} 占位符、200 持久化回执、404/501 诚实降级与 500 重试恢复；
// 9. 缺失 Meta 页面筛选、<search> 语义地标与一键定位：仅看缺失 Meta 过滤、关键词搜索过滤、一键定位自动切页并把焦点移入缺失的 title 或 description 输入框；
// 10. 英文全流程对称、min-h-11 触控目标与 390px 移动视口：英文环境零中文字符、全交互控件 >=44px（min-h-11 / min-h-24）、多表单 aria-labelledby 完整。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShell } from '@/components/app-shell'

const { requireSessionMock, demoGuardMock } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  demoGuardMock: vi.fn(),
}))

vi.mock('@/server/session', () => ({
  requireSession: requireSessionMock,
}))
vi.mock('@/server/demo-workspace-guard', () => ({
  isUnprovisionedLocalDemoSession: demoGuardMock,
}))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))

let activeLocale: EnabledAdminLocale = 'zh-CN'
vi.mock('next-intl/server', () => ({
  getLocale: async () => activeLocale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) =>
    createTranslator({ locale: activeLocale, messages: MESSAGES[activeLocale], namespace }),
}))

const HERE = dirname(fileURLToPath(import.meta.url))
const PAGE_META_DIR = resolve(HERE, '../src/app/seo/page-meta')

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const CJK_RE = /[\u4e00-\u9fff]/
const HEX_COLOR_RE = /#[0-9a-fA-F]{3,8}\b/
const RGB_HSL_RE = /\b(?:rgb|rgba|hsl|hsla)\s*\(/i
const RAW_TAILWIND_COLOR_RE =
  /\b(?:bg|text|border|ring|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|[1-9]00|950)\b/

const RAW_TENANT_UUID = '11111111-2222-4333-8444-555555555555'
const RAW_USER_UUID = '22222222-3333-4444-8555-666666666666'
const RAW_SITE_UUID = '33333333-4444-4555-8666-777777777777'
const RAW_PAGE_UUID = '44444444-5555-4666-8777-888888888888'
const RAW_REVISION_UUID = '55555555-6666-4777-8888-999999999999'

type SeoEditLocale = 'en' | 'zh-CN' | 'zh-TW' | 'es'

interface LocalizedPageSeoDraft {
  readonly title: string
  readonly description: string
}

interface PageSeoRecord {
  readonly id: string
  readonly displayRef: string
  readonly slotKey: string
  readonly pageType: string
  readonly isTemplatePage: boolean
  readonly route: string
  readonly canonicalPath: string
  readonly noindex: boolean
  readonly locales: Readonly<Record<SeoEditLocale, LocalizedPageSeoDraft>>
}

interface SiteSeoLocaleTemplate {
  readonly titleTemplate: string
  readonly defaultDescription: string
}

interface SiteSeoSettingsDraft {
  readonly locales: Readonly<Record<SeoEditLocale, SiteSeoLocaleTemplate>>
}

interface PageMetaWorkspaceContext {
  readonly workspaceRef: string
  readonly operatorRef: string
  readonly siteApiId: string
  readonly siteDisplayRef: string
  readonly siteDomain: string
  readonly siteNames: Readonly<Record<SeoEditLocale, string>>
}

interface SerpPreviewSnapshot {
  readonly rawPageTitleLength: number
  readonly rawPageDescriptionLength: number
  readonly composedTitle: string
  readonly composedTitleLength: number
  readonly displayTitle: string
  readonly isTitleTruncated: boolean
  readonly effectiveDescription: string
  readonly usingDefaultDescription: boolean
  readonly effectiveDescriptionLength: number
  readonly displayDescription: string
  readonly isDescriptionTruncated: boolean
  readonly breadcrumbUrl: string
  readonly canonicalUrl: string
  readonly noindex: boolean
}

interface PageMetaValidationResult {
  readonly valid: boolean
  readonly titleErrorCode: 'REQUIRED' | 'TOO_LONG' | null
  readonly descriptionErrorCode: 'TOO_LONG' | null
  readonly canonicalErrorCode: 'INVALID_PATH' | null
  readonly unverifiedClaims: readonly string[]
}

interface SiteSeoValidationResult {
  readonly valid: boolean
  readonly templateErrorCode: 'REQUIRED' | 'TOO_LONG' | 'MISSING_PAGE_TOKEN' | null
  readonly defaultDescErrorCode: 'TOO_LONG' | null
  readonly unverifiedClaims: readonly string[]
}

interface PageMetaModelModule {
  readonly SEO_TITLE_RECOMMENDED_MAX: number
  readonly SEO_DESCRIPTION_RECOMMENDED_MAX: number
  readonly SEO_TEMPLATE_MAX_LENGTH: number
  readonly SEO_LOCALES: readonly SeoEditLocale[]
  readonly DEFAULT_CONFIRMED_FACTS: readonly string[]
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuid: (value: string, fallbackPrefix?: string) => string
  readonly buildDefaultPageMetaWorkspace: (input?: { rawTenantId?: string; rawUserId?: string; rawSiteId?: string }) => PageMetaWorkspaceContext
  readonly createInitialPageInventory: () => readonly PageSeoRecord[]
  readonly createInitialSiteSeoSettings: () => SiteSeoSettingsDraft
  readonly isValidCanonicalPath: (path: string) => boolean
  readonly detectUnverifiedSeoClaims: (text: string, confirmedFacts?: readonly string[]) => readonly string[]
  readonly validatePageMetaDraft: (input: {
    title: string
    description: string
    canonicalPath: string
    confirmedFacts?: readonly string[]
  }) => PageMetaValidationResult
  readonly validateSiteSeoTemplateDraft: (input: {
    titleTemplate: string
    defaultDescription: string
    confirmedFacts?: readonly string[]
  }) => SiteSeoValidationResult
  readonly buildSerpPreview: (input: {
    pageTitle: string
    pageDescription: string
    canonicalPath: string
    noindex: boolean
    editLocale: SeoEditLocale
    siteDomain: string
    siteName: string
    titleTemplate: string
    defaultDescription: string
  }) => SerpPreviewSnapshot
  readonly inspectPageMissingMeta: (page: PageSeoRecord, locale: SeoEditLocale) => { missingTitle: boolean; missingDescription: boolean; isMissingAny: boolean }
  readonly filterPagesByMissingAndQuery: (
    pages: readonly PageSeoRecord[],
    options: { locale: SeoEditLocale; onlyMissing: boolean; query: string; pageLabels: Readonly<Record<string, string>> },
  ) => readonly PageSeoRecord[]
  readonly findNextMissingMetaTarget: (
    pages: readonly PageSeoRecord[],
    currentPageId: string,
    currentLocale: SeoEditLocale,
  ) => { pageId: string; locale: SeoEditLocale; focusField: 'title' | 'description' } | null
}

interface PageMetaWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialWorkspace?: PageMetaWorkspaceContext
  readonly initialPages?: readonly PageSeoRecord[]
  readonly initialSiteSeo?: SiteSeoSettingsDraft
  readonly confirmedFacts?: readonly string[]
}

interface PageMetaWorkbenchModule {
  readonly PageMetaWorkbench: ComponentType<PageMetaWorkbenchProps>
}

interface PageMetaPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

async function loadPageMetaModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(PAGE_META_DIR, fileName))) as T
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function collectKeyPaths(obj: unknown, prefix = ''): string[] {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return [prefix]
  const entries = Object.entries(obj as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))
  const paths: string[] = []
  for (const [k, v] of entries) {
    const next = prefix ? `${prefix}.${k}` : k
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      paths.push(...collectKeyPaths(v, next))
    } else {
      paths.push(next)
    }
  }
  return paths
}

function collectStringLeaves(obj: unknown): string[] {
  if (typeof obj === 'string') return [obj]
  if (!obj || typeof obj !== 'object') return []
  return Object.values(obj as Record<string, unknown>).flatMap((v) => collectStringLeaves(v))
}

describe('ADM-SEO-PAGE-META · 页面级 SEO Meta 与站点标题模板配置专页工作台（UI-SEO-01）', () => {
  const fetchMock = vi.fn<typeof fetch>()
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    activeLocale = 'zh-CN'
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    fetchMock.mockReset()
    fetchMock.mockRejectedValue(new Error('Unexpected unmocked fetch call'))
    vi.stubGlobal('fetch', fetchMock)
    requireSessionMock.mockReset()
    demoGuardMock.mockReset()
    requireSessionMock.mockResolvedValue({
      tenantId: RAW_TENANT_UUID,
      userId: RAW_USER_UUID,
      role: 'OWNER',
    })
    demoGuardMock.mockResolvedValue(false)

    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  function renderWithIntl(locale: EnabledAdminLocale, node: ReactNode) {
    return h(NextIntlClientProvider, { locale, messages: MESSAGES[locale] }, node)
  }

  function setViewport(width: number, height = 900) {
    const view = window as unknown as { happyDOM?: { setViewport(size: { width: number; height: number }): void } }
    view.happyDOM?.setViewport({ width, height })
  }

  function get<T extends HTMLElement = HTMLElement>(selector: string): T {
    const el = host.querySelector<T>(selector)
    if (!el) throw new Error(`Missing element for selector: ${selector}`)
    return el
  }

  async function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
    if (!setter) throw new Error('Missing native value setter')
    await act(async () => {
      setter.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
    })
  }

  async function clickEl(el: HTMLElement) {
    await act(async () => {
      el.click()
    })
  }

  it('1. 独占路径与架构边界：/seo/page-meta 目录文件齐全，纯 RSC 模型无 use client，客户端组件边界清晰', () => {
    expect(existsSync(PAGE_META_DIR)).toBe(true)
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'page-meta-model.ts',
      'serp-preview-panel.tsx',
      'site-seo-template-card.tsx',
      'page-meta-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(PAGE_META_DIR, file)), `Missing required file: ${file}`).toBe(true)
    }

    const modelSrc = stripComments(readFileSync(join(PAGE_META_DIR, 'page-meta-model.ts'), 'utf8'))
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    for (const clientFile of ['error.tsx', 'serp-preview-panel.tsx', 'site-seo-template-card.tsx', 'page-meta-workbench.tsx']) {
      const src = readFileSync(join(PAGE_META_DIR, clientFile), 'utf8').trimStart()
      expect(src.startsWith("'use client'") || src.startsWith('"use client"'), `${clientFile} must start with 'use client'`).toBe(true)
    }
  })

  it('2. Tokens v2、MWG 无障碍卫生与双语完全对称：零硬编码色值、零 100vw、零 ul 包裹复选单选、zh-CN/en 键集 100% 对称且英文零中文残留', () => {
    const files = readdirSync(PAGE_META_DIR).filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
    expect(files.length).toBeGreaterThanOrEqual(7)

    for (const file of files) {
      const code = stripComments(readFileSync(join(PAGE_META_DIR, file), 'utf8'))
      // action="#" 允许用于客户端拦截表单，但严禁任何 #hex 颜色值
      const codeWithoutHashAction = code.replace(/action=["']#["']/g, '')
      expect(codeWithoutHashAction, `${file} contains hardcoded hex color`).not.toMatch(HEX_COLOR_RE)
      expect(code, `${file} contains rgb/hsl color`).not.toMatch(RGB_HSL_RE)
      expect(code, `${file} contains raw Tailwind palette utility`).not.toMatch(RAW_TAILWIND_COLOR_RE)
      expect(code, `${file} contains forbidden 100vw`).not.toMatch(/\b100vw\b/)
      expect(code, `${file} wraps checkbox/radio inside ul`).not.toMatch(/<ul[\s\S]*?type=["'](?:checkbox|radio)["'][\s\S]*?<\/ul>/)
    }

    const zhJson = JSON.parse(readFileSync(join(PAGE_META_DIR, 'messages.zh-CN.json'), 'utf8')) as Record<string, unknown>
    const enJson = JSON.parse(readFileSync(join(PAGE_META_DIR, 'messages.en.json'), 'utf8')) as Record<string, unknown>

    expect(collectKeyPaths(zhJson)).toEqual(collectKeyPaths(enJson))

    const enLeaves = collectStringLeaves(enJson)
    const zhLeaves = collectStringLeaves(zhJson)
    for (const leaf of enLeaves) {
      expect(CJK_RE.test(leaf), `English message contains CJK characters: ${leaf}`).toBe(false)
    }
    for (const leaf of [...enLeaves, ...zhLeaves]) {
      expect(leaf).not.toMatch(/\b(?:UI-SEO-01|ADM-SEO-PAGE-META|B-00\d|C9-0\d)\b/)
      expect(leaf).not.toMatch(UUID_RE)
    }
  })

  it('3. 路由加载与错误边界：loading.tsx 渲染 aria-busy 骨架屏与 motion-reduce，error.tsx 渲染 role="alert" + min-h-11 重试且零堆栈/UUID 泄漏', async () => {
    const loadingMod = await loadPageMetaModule<{ default: ComponentType }>('loading.tsx')
    const errorMod = await loadPageMetaModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')

    await act(async () => {
      root.render(renderWithIntl('zh-CN', h(loadingMod.default)))
    })
    const loadingSection = get('[data-route-state="loading"]')
    expect(loadingSection.getAttribute('aria-busy')).toBe('true')
    expect(host.innerHTML).toContain('motion-reduce:animate-none')

    const resetSpy = vi.fn()
    const sensitiveError = Object.assign(new Error(`DB fatal for tenant ${RAW_TENANT_UUID} at /internal/secret.ts:42`), {
      digest: 'SEO_META_ERR_01',
    })
    await act(async () => {
      root.render(renderWithIntl('zh-CN', h(errorMod.default, { error: sensitiveError, reset: resetSpy })))
    })

    const alertBox = get('[data-route-state="error"] [role="alert"]')
    expect(alertBox).toBeTruthy()
    expect(host.innerHTML).not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toContain('/internal/secret.ts')
    expect(host.textContent).toContain('SEO_META_ERR_01')

    const retryBtn = Array.from(alertBox.querySelectorAll('button')).find((b) => b.className.includes('min-h-11'))
    expect(retryBtn).toBeTruthy()
    if (retryBtn) await clickEl(retryBtn)
    expect(resetSpy).toHaveBeenCalledTimes(1)
  })

  it('4. 纯领域模型与 SERP 摘要计算：36 位 UUID 脱敏、canonicalPath 规范校验、seo-guard 拦截、{{pageTitle}} | {{siteName}} 模板与截断告警、缺失 Meta 定位', async () => {
    const model = await loadPageMetaModule<PageMetaModelModule>('page-meta-model.ts')

    expect(model.SEO_TITLE_RECOMMENDED_MAX).toBe(60)
    expect(model.SEO_DESCRIPTION_RECOMMENDED_MAX).toBe(160)
    expect(model.containsRawUuid(`trace=${RAW_SITE_UUID}`)).toBe(true)
    expect(model.containsRawUuid('SITE-333333')).toBe(false)

    const redacted = model.redactRawUuid(RAW_PAGE_UUID, 'PAGE')
    expect(redacted).not.toMatch(UUID_RE)
    expect(redacted).toContain('PAGE-')

    const ws = model.buildDefaultPageMetaWorkspace({
      rawTenantId: RAW_TENANT_UUID,
      rawUserId: RAW_USER_UUID,
      rawSiteId: RAW_SITE_UUID,
    })
    expect(ws.workspaceRef).not.toMatch(UUID_RE)
    expect(ws.operatorRef).not.toMatch(UUID_RE)
    expect(ws.siteDisplayRef).not.toMatch(UUID_RE)
    expect(ws.siteApiId).toBe(RAW_SITE_UUID)

    expect(model.isValidCanonicalPath('/')).toBe(true)
    expect(model.isValidCanonicalPath('/products/led-high-bay')).toBe(true)
    expect(model.isValidCanonicalPath('/products/:slug')).toBe(true)
    expect(model.isValidCanonicalPath('products/led')).toBe(false)
    expect(model.isValidCanonicalPath('https://evil.example/products')).toBe(false)
    expect(model.isValidCanonicalPath('/products//led')).toBe(false)
    expect(model.isValidCanonicalPath('/_api/pages')).toBe(false)
    expect(model.isValidCanonicalPath('/products?sort=price')).toBe(false)

    // seo-guard：已确认事实（ISO 9001 / CE / IP65）放行，未确认认证（FDA / UL）与绝对化承诺拦截
    expect(model.detectUnverifiedSeoClaims('Verified IP65 & ISO 9001 LED High Bay Luminaires', ['ISO 9001', 'CE', 'IP65'])).toEqual([])
    const flagged = model.detectUnverifiedSeoClaims('FDA & UL Certified #1 Lowest Price Luminaire', ['ISO 9001', 'CE', 'IP65'])
    expect(flagged.length).toBeGreaterThanOrEqual(2)

    const serpNormal = model.buildSerpPreview({
      pageTitle: '150W Industrial LED High Bay',
      pageDescription: '',
      canonicalPath: '/products/led-high-bay',
      noindex: false,
      editLocale: 'en',
      siteDomain: 'acme-lighting.example',
      siteName: 'Acme Industrial',
      titleTemplate: '{{pageTitle}} | {{siteName}}',
      defaultDescription: 'Verified B2B luminaire manufacturer with confirmed factory test reports.',
    })
    expect(serpNormal.composedTitle).toBe('150W Industrial LED High Bay | Acme Industrial')
    expect(serpNormal.isTitleTruncated).toBe(false)
    expect(serpNormal.usingDefaultDescription).toBe(true)
    expect(serpNormal.effectiveDescription).toBe('Verified B2B luminaire manufacturer with confirmed factory test reports.')
    expect(serpNormal.breadcrumbUrl).toContain('acme-lighting.example › en › products › led-high-bay')

    const serpLong = model.buildSerpPreview({
      pageTitle: 'Heavy Duty Waterproof Dustproof Warehouse Gymnasium LED High Bay Fixture',
      pageDescription: 'D'.repeat(175),
      canonicalPath: '/products/ufo-industrial-light',
      noindex: true,
      editLocale: 'en',
      siteDomain: 'acme-lighting.example',
      siteName: 'Acme Industrial',
      titleTemplate: '{{pageTitle}} | {{siteName}}',
      defaultDescription: 'Default summary.',
    })
    expect(serpLong.isTitleTruncated).toBe(true)
    expect(serpLong.displayTitle.endsWith('…')).toBe(true)
    expect(serpLong.displayTitle.length).toBeLessThanOrEqual(60)
    expect(serpLong.isDescriptionTruncated).toBe(true)
    expect(serpLong.displayDescription.endsWith('…')).toBe(true)
    expect(serpLong.displayDescription.length).toBeLessThanOrEqual(160)
    expect(serpLong.noindex).toBe(true)

    const pages = model.createInitialPageInventory()
    expect(pages.some((p) => p.isTemplatePage)).toBe(true)
    const missingEn = pages.filter((p) => model.inspectPageMissingMeta(p, 'en').isMissingAny)
    expect(missingEn.length).toBeGreaterThanOrEqual(2)

    const nextTarget = model.findNextMissingMetaTarget(pages, pages[0]?.id ?? '', 'en')
    expect(nextTarget).not.toBeNull()
    expect(nextTarget?.locale).toBe('en')
  })

  it('5. 页面会话与本地演示守卫：page.tsx 执行 requireSession 与未开通本地演示降级，正式态挂载 AppShell 且全 DOM 零 36 位 UUID 泄漏', async () => {
    const pageMod = await loadPageMetaModule<PageMetaPageModule>('page.tsx')

    // 未开通本地演示态 -> LocalDemoNotice
    demoGuardMock.mockResolvedValueOnce(true)
    const demoTree = await pageMod.default()
    const demoShell = await AppShell(demoTree.props)
    await act(async () => {
      root.render(renderWithIntl('zh-CN', demoShell))
    })
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-local-demo-notice]')).toBeTruthy()
    expect(host.querySelector('[data-seo-form="page-meta-editor"]')).toBeNull()
    expect(host.innerHTML).not.toMatch(UUID_RE)

    // 正式开通态 -> PageMetaWorkbench
    demoGuardMock.mockResolvedValueOnce(false)
    const liveTree = await pageMod.default()
    expect(liveTree.props.current).toBe('/seo/page-meta')
    const liveShell = await AppShell(liveTree.props)
    await act(async () => {
      root.render(renderWithIntl('zh-CN', liveShell))
    })
    expect(host.querySelector('[data-seo-form="page-meta-editor"]')).toBeTruthy()
    expect(host.querySelector('[data-seo-form="site-seo-template"]')).toBeTruthy()
    expect(host.querySelector('[data-seo-preview="serp"]')).toBeTruthy()
    expect(host.innerHTML).not.toMatch(UUID_RE)
  })

  it('6. 页面级 SEO Meta 编辑、实时 SERP 预览、截断告警与 seo-guard 拦截：包含产品模板页，校验 >60/>160、非法 canonicalPath 与未核实声明', async () => {
    setViewport(1440, 900)
    const { PageMetaWorkbench } = await loadPageMetaModule<PageMetaWorkbenchModule>('page-meta-workbench.tsx')

    await act(async () => {
      root.render(renderWithIntl('zh-CN', h(PageMetaWorkbench, { locale: 'zh-CN' })))
    })

    // 包含 LED / UFO 等产品模板页槽位
    expect(host.querySelector('[data-seo-page-item="productLedHighBay"]')).toBeTruthy()
    expect(host.querySelector('[data-seo-page-item="productUfoSeries"]')).toBeTruthy()

    const titleInput = get<HTMLInputElement>('[data-seo-field="title"]')
    const descInput = get<HTMLTextAreaElement>('[data-seo-field="description"]')
    const canonicalInput = get<HTMLInputElement>('[data-seo-field="canonicalPath"]')
    const noindexSwitch = get<HTMLButtonElement>('[data-seo-field="noindex"]')
    const saveBtn = get<HTMLButtonElement>('[data-seo-action="save-page-meta"]')

    // 初始状态下各输入控件 aria-invalid 显式为 "false"（遵循 MWG validate-input-after-interaction）
    expect(titleInput.getAttribute('aria-invalid')).toBe('false')
    expect(descInput.getAttribute('aria-invalid')).toBe('false')
    expect(canonicalInput.getAttribute('aria-invalid')).toBe('false')

    // 切换 noindex 开关后 SERP 预览实时呈现 noindex 标记
    expect(host.querySelector('[data-serp-noindex-badge="true"]')).toBeNull()
    await clickEl(noindexSwitch)
    expect(noindexSwitch.getAttribute('aria-checked')).toBe('true')
    expect(host.querySelector('[data-serp-noindex-badge="true"]')).toBeTruthy()

    // 输入超过 60 字符标题、超过 160 字符描述与非法 canonicalPath：实时 SERP 截断告警触发，提交被阻断并聚焦首个错误字段
    await setInputValue(titleInput, 'T'.repeat(64))
    await setInputValue(descInput, 'D'.repeat(168))
    await setInputValue(canonicalInput, 'http://bad-canonical.example')

    expect(get('[data-seo-counter="title"]').textContent).toContain('64 / 60')
    expect(get('[data-seo-counter="description"]').textContent).toContain('168 / 160')
    expect(host.querySelector('[data-serp-warning="title-truncated"]')).toBeTruthy()
    expect(host.querySelector('[data-serp-warning="description-truncated"]')).toBeTruthy()
    expect(get('[data-serp-title]').textContent?.endsWith('…')).toBe(true)
    expect(get('[data-serp-description]').textContent?.endsWith('…')).toBe(true)

    await clickEl(saveBtn)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(titleInput.getAttribute('aria-invalid')).toBe('true')
    expect(descInput.getAttribute('aria-invalid')).toBe('true')
    expect(canonicalInput.getAttribute('aria-invalid')).toBe('true')
    expect(get('[data-seo-error="title"][role="alert"]')).toBeTruthy()
    expect(get('[data-seo-error="description"][role="alert"]')).toBeTruthy()
    expect(get('[data-seo-error="canonicalPath"][role="alert"]')).toBeTruthy()
    expect(document.activeElement).toBe(titleInput)

    // 修正长度与路径，但写入未核实认证与绝对化承诺 -> seo-guard 拦截不发请求
    await setInputValue(titleInput, 'FDA Certified #1 Industrial Lamp')
    await setInputValue(descInput, '100% guaranteed lowest price with ATEX certificate.')
    await setInputValue(canonicalInput, '/products/verified-lamp')

    expect(titleInput.getAttribute('aria-invalid')).toBe('false')
    expect(canonicalInput.getAttribute('aria-invalid')).toBe('false')

    await clickEl(saveBtn)
    expect(fetchMock).not.toHaveBeenCalled()
    const guardAlert = get('[data-seo-error="claim-guard"][role="alert"]')
    expect(guardAlert.textContent).toContain('FDA')
  })

  it('7. PATCH /api/pages/[id]/meta 对接与诚实降级：200 持久化回执（发布后生效 + UUID 脱敏）、404/501 只读未接入诚实回执、503 失败保留草稿可重试', async () => {
    const model = await loadPageMetaModule<PageMetaModelModule>('page-meta-model.ts')
    const { PageMetaWorkbench } = await loadPageMetaModule<PageMetaWorkbenchModule>('page-meta-workbench.tsx')

    const basePages = model.createInitialPageInventory()
    const uuidFirstPage: PageSeoRecord = {
      ...(basePages[0] as PageSeoRecord),
      id: RAW_PAGE_UUID,
      displayRef: model.redactRawUuid(RAW_PAGE_UUID, 'PAGE'),
    }
    const customPages = [uuidFirstPage, ...basePages.slice(1)]

    await act(async () => {
      root.render(
        renderWithIntl(
          'zh-CN',
          h(PageMetaWorkbench, {
            locale: 'zh-CN',
            initialPages: customPages,
          }),
        ),
      )
    })

    expect(host.innerHTML).not.toMatch(UUID_RE)

    const titleInput = get<HTMLInputElement>('[data-seo-field="title"]')
    const descInput = get<HTMLTextAreaElement>('[data-seo-field="description"]')
    const canonicalInput = get<HTMLInputElement>('[data-seo-field="canonicalPath"]')
    const noindexSwitch = get<HTMLButtonElement>('[data-seo-field="noindex"]')
    const saveBtn = get<HTMLButtonElement>('[data-seo-action="save-page-meta"]')

    await setInputValue(titleInput, 'Industrial High Bay Lighting Supplier')
    await setInputValue(descInput, 'Confirmed IP65 and ISO 9001 factory specifications for export buyers.')
    await setInputValue(canonicalInput, '/')
    await clickEl(noindexSwitch)

    // 7a. 404 未接入 -> 诚实展示只读/未接入降级回执，绝不伪造 persisted
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Not Found' }), { status: 404 }))
    await clickEl(saveBtn)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url1, init1] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url1).toBe(`/api/pages/${encodeURIComponent(RAW_PAGE_UUID)}/meta`)
    expect(init1.method).toBe('PATCH')
    expect(JSON.parse(String(init1.body))).toEqual({
      locale: 'en',
      title: 'Industrial High Bay Lighting Supplier',
      description: 'Confirmed IP65 and ISO 9001 factory specifications for export buyers.',
      canonicalPath: '/',
      noindex: true,
    })
    expect(get('[data-seo-receipt="page-degraded"][role="status"]').textContent).toContain('404')
    expect(host.querySelector('[data-seo-receipt="page-persisted"]')).toBeNull()

    // 7b. 501 Not Implemented -> 同样诚实降级
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Not Implemented' }), { status: 501 }))
    await clickEl(saveBtn)
    expect(get('[data-seo-receipt="page-degraded"][role="status"]').textContent).toContain('501')
    expect(host.querySelector('[data-seo-receipt="page-persisted"]')).toBeNull()

    // 7c. 503 服务异常 -> role="alert" 错误提示，保留表单输入并支持一键重试
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Service Unavailable' }), { status: 503 }))
    await clickEl(saveBtn)
    expect(get('[data-seo-receipt="page-error"][role="alert"]')).toBeTruthy()
    expect(titleInput.value).toBe('Industrial High Bay Lighting Supplier')

    // 7d. 点击重试返回 200（含原始 36 位 revisionId UUID）-> 展示发布后生效回执且完全脱敏 UUID
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true, pageId: RAW_PAGE_UUID, revisionId: RAW_REVISION_UUID }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    )
    await clickEl(get<HTMLButtonElement>('[data-seo-action="retry-page-meta"]'))

    const persisted = get('[data-seo-receipt="page-persisted"][role="status"]')
    expect(persisted.textContent).toContain('发布')
    expect(host.querySelector('[data-seo-receipt="page-degraded"]')).toBeNull()
    expect(host.querySelector('[data-seo-receipt="page-error"]')).toBeNull()
    expect(host.innerHTML).not.toMatch(UUID_RE)
  })

  it('8. 站点级 titleTemplate 与 defaultDescription 模板管理及 PATCH /api/sites/[id]/settings/seo：实时联动 SERP、占位符校验与 404/501 诚实降级', async () => {
    const model = await loadPageMetaModule<PageMetaModelModule>('page-meta-model.ts')
    const { PageMetaWorkbench } = await loadPageMetaModule<PageMetaWorkbenchModule>('page-meta-workbench.tsx')

    const workspace = model.buildDefaultPageMetaWorkspace({
      rawTenantId: RAW_TENANT_UUID,
      rawUserId: RAW_USER_UUID,
      rawSiteId: RAW_SITE_UUID,
    })

    await act(async () => {
      root.render(renderWithIntl('zh-CN', h(PageMetaWorkbench, { locale: 'zh-CN', initialWorkspace: workspace })))
    })

    // 切到缺少 description 的产品模板页，观察站点模板实时合成 SERP 标题与默认描述回退
    await clickEl(get<HTMLButtonElement>('[data-seo-page-item="productLedHighBay"]'))

    const templateInput = get<HTMLInputElement>('[data-seo-field="titleTemplate"]')
    const defaultDescInput = get<HTMLTextAreaElement>('[data-seo-field="defaultDescription"]')
    const saveSiteBtn = get<HTMLButtonElement>('[data-seo-action="save-site-seo"]')

    // 缺少 {{pageTitle}} 占位符时拦截保存
    await setInputValue(templateInput, 'Static Brand Only Title')
    await clickEl(saveSiteBtn)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(templateInput.getAttribute('aria-invalid')).toBe('true')
    expect(get('[data-seo-error="titleTemplate"][role="alert"]')).toBeTruthy()

    // 使用合法的 {{pageTitle}} — {{siteName}} 与新 defaultDescription，SERP 实时联动更新
    await setInputValue(templateInput, '{{pageTitle}} — {{siteName}}')
    await setInputValue(defaultDescInput, 'Factory-verified LED luminaire technical specifications and direct OEM export inquiry.')

    expect(templateInput.getAttribute('aria-invalid')).toBe('false')
    expect(get('[data-serp-title]').textContent).toContain('—')
    expect(get('[data-serp-description]').textContent).toBe('Factory-verified LED luminaire technical specifications and direct OEM export inquiry.')

    // 501 未接入 -> 诚实展示只读/未接入降级回执
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Not Implemented' }), { status: 501 }))
    await clickEl(saveSiteBtn)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [siteUrl, siteInit] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(siteUrl).toBe(`/api/sites/${encodeURIComponent(RAW_SITE_UUID)}/settings/seo`)
    expect(siteInit.method).toBe('PATCH')
    expect(JSON.parse(String(siteInit.body))).toEqual({
      locale: 'en',
      titleTemplate: '{{pageTitle}} — {{siteName}}',
      defaultDescription: 'Factory-verified LED luminaire technical specifications and direct OEM export inquiry.',
    })
    expect(get('[data-seo-receipt="site-degraded"][role="status"]').textContent).toContain('501')
    expect(host.querySelector('[data-seo-receipt="site-persisted"]')).toBeNull()

    // 200 持久化成功（含 36 位 UUID 回包）-> 展示持久化回执且零 UUID 泄漏
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, siteId: RAW_SITE_UUID, revisionId: RAW_REVISION_UUID }), { status: 200 }))
    await clickEl(saveSiteBtn)
    expect(get('[data-seo-receipt="site-persisted"][role="status"]')).toBeTruthy()
    expect(host.querySelector('[data-seo-receipt="site-degraded"]')).toBeNull()
    expect(host.innerHTML).not.toMatch(UUID_RE)
  })

  it('9. 缺失 Meta 页面筛选、<search> 语义地标与一键定位：仅看缺失过滤、关键词检索与一键跳页聚焦缺失输入框', async () => {
    const { PageMetaWorkbench } = await loadPageMetaModule<PageMetaWorkbenchModule>('page-meta-workbench.tsx')

    await act(async () => {
      root.render(renderWithIntl('zh-CN', h(PageMetaWorkbench, { locale: 'zh-CN' })))
    })

    // 搜索与筛选控件包裹在语义化 <search> 元素中（MWG forms）
    const searchRegion = host.querySelector('search')
    expect(searchRegion).toBeTruthy()

    const allItemsCount = host.querySelectorAll('[data-seo-page-item]').length
    expect(allItemsCount).toBeGreaterThanOrEqual(7)

    // 开启“仅看缺失 Meta”筛选
    const missingFilterBtn = get<HTMLButtonElement>('[data-seo-filter="missing"]')
    await clickEl(missingFilterBtn)
    expect(missingFilterBtn.getAttribute('aria-pressed')).toBe('true')

    const missingItems = Array.from(host.querySelectorAll<HTMLButtonElement>('[data-seo-page-item]'))
    expect(missingItems.length).toBeGreaterThanOrEqual(2)
    expect(missingItems.length).toBeLessThan(allItemsCount)
    // 完整填写了 title + description 的 home 页不应出现在缺失筛选结果中
    expect(host.querySelector('[data-seo-page-item="home"]')).toBeNull()

    // 搜索关键词进一步收缩到 ufo 产品模板页
    const searchInput = get<HTMLInputElement>('[data-seo-field="page-search"]')
    await setInputValue(searchInput, 'ufo')
    expect(host.querySelectorAll('[data-seo-page-item]')).toHaveLength(1)
    expect(host.querySelector('[data-seo-page-item="productUfoSeries"]')).toBeTruthy()

    // 清空搜索词并切回全部列表，点击“一键定位缺失 Meta”自动定位到首个缺失页并聚焦对应缺失输入框
    await setInputValue(searchInput, '')
    await clickEl(get<HTMLButtonElement>('[data-seo-filter="all"]'))
    await clickEl(get<HTMLButtonElement>('[data-seo-page-item="home"]'))

    const locateBtn = get<HTMLButtonElement>('[data-seo-action="locate-missing-meta"]')
    await clickEl(locateBtn)

    // productLedHighBay 有英文标题但缺英文描述 -> 自动选中该页并聚焦 description 输入框
    expect(get('[data-seo-page-item="productLedHighBay"]').getAttribute('aria-pressed')).toBe('true')
    expect(document.activeElement).toBe(get('#seo-meta-description'))

    // 再次点击一键定位 -> 跳到下一个缺失页 productUfoSeries（标题为空）并聚焦 title 输入框
    await clickEl(locateBtn)
    expect(get('[data-seo-page-item="productUfoSeries"]').getAttribute('aria-pressed')).toBe('true')
    expect(document.activeElement).toBe(get('#seo-meta-title'))
  })

  it('10. 英文全流程对称、触控目标 min-h-11（>=44px）与 390px 移动视口：零中文残留、多表单 aria-labelledby 完整', async () => {
    activeLocale = 'en'
    setViewport(390, 844)
    const { PageMetaWorkbench } = await loadPageMetaModule<PageMetaWorkbenchModule>('page-meta-workbench.tsx')

    await act(async () => {
      root.render(renderWithIntl('en', h(PageMetaWorkbench, { locale: 'en' })))
    })

    expect(CJK_RE.test(host.textContent ?? '')).toBe(false)
    expect(host.innerHTML).not.toMatch(UUID_RE)

    // 页面存在多个 <form>，每个 <form> 必须具备有效 aria-labelledby（MWG forms）
    const forms = Array.from(host.querySelectorAll('form'))
    expect(forms.length).toBeGreaterThanOrEqual(2)
    for (const formEl of forms) {
      const labelledBy = formEl.getAttribute('aria-labelledby')
      expect(labelledBy, 'Every form must have aria-labelledby').toBeTruthy()
      if (labelledBy) {
        expect(host.querySelector(`#${CSS.escape(labelledBy)}`)).toBeTruthy()
      }
    }

    // 所有按钮、单行输入框与 Switch 包装均具备 min-h-11（>=44px），多行文本域具备 min-h-24（>=96px）
    for (const btn of Array.from(host.querySelectorAll('button'))) {
      if (btn.getAttribute('role') === 'switch') {
        const labelWrapper = btn.closest('label')
        expect(labelWrapper?.className ?? '').toContain('min-h-11')
      } else {
        expect(btn.className, `Button "${btn.textContent}" missing min-h-11`).toContain('min-h-11')
      }
    }
    for (const input of Array.from(host.querySelectorAll('input'))) {
      expect(input.className, `Input #${input.id} missing min-h-11`).toContain('min-h-11')
    }
    for (const textarea of Array.from(host.querySelectorAll('textarea'))) {
      expect(textarea.className.includes('min-h-24') || textarea.className.includes('min-h-11'), `Textarea #${textarea.id} missing >=44px min-height`).toBe(
        true,
      )
    }

    // 英文模式下触发 404 降级回执同样零中文残留
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Not Found' }), { status: 404 }))
    await clickEl(get<HTMLButtonElement>('[data-seo-action="save-page-meta"]'))
    const degraded = get('[data-seo-receipt="page-degraded"][role="status"]')
    expect(degraded.textContent).toContain('404')
    expect(CJK_RE.test(host.textContent ?? '')).toBe(false)
  })
})
