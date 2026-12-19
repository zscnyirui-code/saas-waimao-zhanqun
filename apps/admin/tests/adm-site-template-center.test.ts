// @vitest-environment happy-dom
// ADM-SITE-TEMPLATE-CENTER（J2-03 测试先行与一次性锁定）：
// 1. 独占路径 apps/admin/src/app/site/templates/** 完备性、纯同构模型零 'use client'、Tokens v2 零硬编码色值、
//    全部可交互控件 min-h-11（>=44px）、zh-CN / en 双语 JSON 100% 递归对称与零内部研发代号泄露；
// 2. 十行业 × 八页完整站套件矩阵（10 行业 × 8 页 = 80 页槽位）、1440 桌面四列网格（lg:grid-cols-4）与 390 移动单列（grid-cols-1 + min-w-0）零横向溢出；
// 3. 行业 × 明暗风格（全部 / 浅色 / 深色）双维即时筛选，筛选计数与内置常量严格一致，0 匹配组合展示清晰空态与一键重置筛选；
// 4. 点击任意模板进入八页详情预览态，8 张缩略预览图均具备非空语义化 alt 文本，顶部动态返回面包屑（如「返回 灯饰照明 · 浅色」/「返回 全部行业 · 不限」）精确恢复筛选条件；
// 5. 当前已启用模板支持切换询盘强调配色（仅更新配色 token 预设，调用 PUT /api/merchant/sites/[siteId]/theme，不弹重排框、不重排区块、不直接发布）；
// 6. 换用其他模板必须先弹出原生 <dialog> 二次确认（showModal()、aria-labelledby，零冗余 role="dialog"/aria-modal），明确警告重排草稿区块但不会直接发布；
//    取消 0 写请求，确认后写入草稿并回执「已写入站点草稿，需发布后对外生效」，绝不调用发布接口；
// 7. 覆盖 403 只读角色禁用换用与配色修改、500 保存失败保留目标选择可重试、防连点同步互斥锁，以及 36 位 UUID 全量脱敏与 RSC page/loading/error 边界。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { ALL_BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { requireSessionMock, isUnprovisionedLocalDemoSessionMock, getDbMock, loadSiteThemeMock } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  isUnprovisionedLocalDemoSessionMock: vi.fn(),
  getDbMock: vi.fn(),
  loadSiteThemeMock: vi.fn(),
}))

vi.mock('@/server/session', () => ({
  requireSession: requireSessionMock,
}))
vi.mock('@/server/demo-workspace-guard', () => ({
  isUnprovisionedLocalDemoSession: isUnprovisionedLocalDemoSessionMock,
}))
vi.mock('@/server/db', () => ({
  getDb: getDbMock,
}))
vi.mock('@/server/site-theme', () => ({
  loadSiteTheme: loadSiteThemeMock,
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
const ROUTE_DIR = resolve(HERE, '../src/app/site/templates')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const TENANT_UUID = '11111111-2222-4333-8444-555555555511'
const USER_UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee22'
const SITE_UUID = '99999999-8888-4777-8666-555555555544'
const LEAK_ERROR_UUID = 'fedcba98-7654-4321-89ab-cdef01234567'

type TemplateIndustryKey =
  | 'lighting'
  | 'small_appliance'
  | 'machinery'
  | 'building_materials'
  | 'auto_parts'
  | 'electronics'
  | 'packaging'
  | 'furniture'
  | 'beauty_personal_care'
  | 'textiles'

type TemplateIndustryFilter = 'all' | TemplateIndustryKey
type TemplateTone = 'light' | 'dark'
type TemplateToneFilter = 'all' | TemplateTone
type TemplatePageKind = 'home' | 'products' | 'product' | 'factory' | 'certifications' | 'oem' | 'resources' | 'contact'
type InquiryAccentPresetKey = 'indigo' | 'ocean' | 'emerald' | 'amber'

interface TemplateSuitePageSpec {
  readonly kind: TemplatePageKind
  readonly route: string
  readonly blockCount: number
  readonly hasInquiryEntry: boolean
}

interface TemplateSuiteSpec {
  readonly suiteId: string
  readonly themeId: string
  readonly industry: TemplateIndustryKey
  readonly tone: TemplateTone
  readonly pages: readonly TemplateSuitePageSpec[]
}

interface IndustrySuiteMatrixRow {
  readonly industry: TemplateIndustryKey
  readonly defaultSuiteId: string
  readonly defaultTone: TemplateTone
  readonly pages: readonly TemplateSuitePageSpec[]
}

interface NormalizedTemplateSiteSnapshot {
  readonly siteId: string | null
  readonly siteShortRef: string | null
  readonly activeThemeId: string
  readonly inquiryAccentPreset: InquiryAccentPresetKey
  readonly updatedAt: string | null
  readonly actorRole: 'owner' | 'admin' | 'member' | 'viewer'
  readonly isReadOnly: boolean
  readonly connected: boolean
}

interface TemplateCenterModelModule {
  readonly TEMPLATE_CENTER_INDUSTRY_KEYS: readonly TemplateIndustryKey[]
  readonly TEMPLATE_CENTER_PAGE_KINDS: readonly TemplatePageKind[]
  readonly INQUIRY_ACCENT_PRESET_KEYS: readonly InquiryAccentPresetKey[]
  readonly TEMPLATE_CENTER_ENDPOINTS: {
    readonly currentSiteTheme: string
    readonly saveSiteTheme: (siteId: string) => string
    readonly editorHref: string
    readonly releasesHref: string
  }
  readonly TEMPLATE_CENTER_SUITES: readonly TemplateSuiteSpec[]
  readonly INDUSTRY_EIGHT_PAGE_MATRIX: readonly IndustrySuiteMatrixRow[]
  readonly filterTemplateSuites: (filters: { readonly industry: TemplateIndustryFilter; readonly tone: TemplateToneFilter }) => readonly TemplateSuiteSpec[]
  readonly countTemplateSuitesByFilter: (filters: { readonly industry: TemplateIndustryFilter; readonly tone: TemplateToneFilter }) => number
  readonly buildTemplatePreviewBreadcrumb: (params: {
    readonly industry: TemplateIndustryFilter
    readonly tone: TemplateToneFilter
    readonly locale: EnabledAdminLocale
  }) => string
  readonly buildPageThumbnailSvgDataUri: (params: {
    readonly tone: TemplateTone
    readonly accentPreset: InquiryAccentPresetKey
    readonly pageKind: TemplatePageKind
  }) => string
  readonly containsRawUuid: (value: string) => boolean
  readonly toShortTemplateRef: (rawId: string, prefix?: 'SITE' | 'THM' | 'REF') => string
  readonly redactRawUuids: (value: string, prefix?: 'SITE' | 'THM' | 'REF') => string
  readonly buildTemplateCenterScopeKey: (tenantId: string, userId: string, locale: string) => string
  readonly normalizeTemplateSiteSnapshot: (payload: unknown) => NormalizedTemplateSiteSnapshot
}

interface TemplateCenterWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialSiteSnapshot?: unknown
  readonly autoFetch?: boolean
}

interface TemplateCenterWorkbenchModule {
  readonly TemplateCenterWorkbench: ComponentType<TemplateCenterWorkbenchProps>
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

async function importRouteModule<T>(relFile: string): Promise<T> {
  const abs = resolve(ROUTE_DIR, relFile)
  return (await import(/* @vite-ignore */ abs)) as T
}

function collectSourceFiles(dir: string): string[] {
  const results: string[] = []
  if (!existsSync(dir)) return results
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) results.push(...collectSourceFiles(abs))
    else if (entry.isFile()) results.push(abs)
  }
  return results
}

function flattenJsonShape(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') {
      out[key] = v
    } else if (Array.isArray(v)) {
      v.forEach((item, idx) => {
        if (typeof item === 'string') out[`${key}[${idx}]`] = item
        else Object.assign(out, flattenJsonShape(item, `${key}[${idx}]`))
      })
    } else if (v && typeof v === 'object') {
      Object.assign(out, flattenJsonShape(v, key))
    }
  }
  return out
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function isBuiltinThemeDark(backgroundHex: string): boolean {
  const hex = backgroundHex.replace(/^#/, '')
  const r = Number.parseInt(hex.slice(0, 2), 16)
  const g = Number.parseInt(hex.slice(2, 4), 16)
  const b = Number.parseInt(hex.slice(4, 6), 16)
  return (r * 299 + g * 587 + b * 114) / 1000 < 128
}

describe('ADM-SITE-TEMPLATE-CENTER · 模板中心十行业筛选、询盘配色切换、八页套件预览与换用确认专页', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset().mockResolvedValue({ tenantId: TENANT_UUID, userId: USER_UUID })
    isUnprovisionedLocalDemoSessionMock.mockReset().mockResolvedValue(false)
    getDbMock.mockReset().mockResolvedValue({})
    loadSiteThemeMock.mockReset().mockResolvedValue({
      ok: true,
      siteId: SITE_UUID,
      themeId: 'lighting-studio',
      overrides: {},
      updatedAt: '2026-12-17T08:00:00.000Z',
      canEdit: true,
    })

    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function mountWithIntl(locale: EnabledAdminLocale, node: ReactNode) {
    const providerProps = { locale, messages: MESSAGES[locale], timeZone: 'UTC', children: node }
    await act(async () => root.render(h(NextIntlClientProvider, providerProps)))
  }

  it('1. 十行业 × 八页套件矩阵常量契约：覆盖完整 10 行业、8 页结构、10×8=80 矩阵槽位且零内部模板代号暴露', async () => {
    const model = await importRouteModule<TemplateCenterModelModule>('template-center-model.ts')

    expect(model.TEMPLATE_CENTER_INDUSTRY_KEYS).toHaveLength(10)
    expect(new Set(model.TEMPLATE_CENTER_INDUSTRY_KEYS).size).toBe(10)
    expect(model.TEMPLATE_CENTER_PAGE_KINDS).toEqual(['home', 'products', 'product', 'factory', 'certifications', 'oem', 'resources', 'contact'])
    expect(model.INQUIRY_ACCENT_PRESET_KEYS).toEqual(['indigo', 'ocean', 'emerald', 'amber'])

    expect(model.INDUSTRY_EIGHT_PAGE_MATRIX).toHaveLength(10)
    const totalMatrixPages = model.INDUSTRY_EIGHT_PAGE_MATRIX.reduce((sum, row) => sum + row.pages.length, 0)
    expect(totalMatrixPages).toBe(80)

    expect(model.TEMPLATE_CENTER_SUITES.length).toBe(ALL_BUILTIN_THEMES.length)
    for (const suite of model.TEMPLATE_CENTER_SUITES) {
      expect(suite.pages).toHaveLength(8)
      expect(suite.pages.map((p) => p.kind)).toEqual(model.TEMPLATE_CENTER_PAGE_KINDS)
      expect(suite.suiteId).not.toMatch(/\bT0[1-9]\b|\bT10\b/)
      for (const page of suite.pages) {
        expect(page.blockCount).toBeGreaterThan(0)
        expect(page.route.startsWith('/')).toBe(true)
      }
    }
  })

  it('2. 行业 × 明暗风格双维即时筛选：筛选结果计数与内置主题常量严格一致', async () => {
    const model = await importRouteModule<TemplateCenterModelModule>('template-center-model.ts')
    const { TemplateCenterWorkbench } = await importRouteModule<TemplateCenterWorkbenchModule>('template-center-workbench.tsx')

    await mountWithIntl(
      'zh-CN',
      h(TemplateCenterWorkbench, {
        locale: 'zh-CN',
        initialSiteSnapshot: { siteId: SITE_UUID, themeId: 'lighting-studio', canEdit: true },
        autoFetch: false,
      }),
    )

    const expectedAll = ALL_BUILTIN_THEMES.length
    expect(host.querySelectorAll('article[data-template-card]')).toHaveLength(expectedAll)
    expect(host.querySelector('[data-template-match-count]')?.getAttribute('data-count')).toBe(String(expectedAll))

    // 筛选：灯饰照明 + 浅色
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-filter-industry="lighting"]')?.click())
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-filter-tone="light"]')?.click())

    const expectedLightingLight = ALL_BUILTIN_THEMES.filter((t) => t.industry === 'lighting' && !isBuiltinThemeDark(t.tokens.color.background)).length
    expect(expectedLightingLight).toBeGreaterThan(0)
    expect(model.countTemplateSuitesByFilter({ industry: 'lighting', tone: 'light' })).toBe(expectedLightingLight)
    expect(host.querySelectorAll('article[data-template-card]')).toHaveLength(expectedLightingLight)
    expect(host.querySelector('[data-template-match-count]')?.getAttribute('data-count')).toBe(String(expectedLightingLight))

    // 筛选：灯饰照明 + 深色
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-filter-tone="dark"]')?.click())
    const expectedLightingDark = ALL_BUILTIN_THEMES.filter((t) => t.industry === 'lighting' && isBuiltinThemeDark(t.tokens.color.background)).length
    expect(expectedLightingDark).toBeGreaterThan(0)
    expect(host.querySelectorAll('article[data-template-card]')).toHaveLength(expectedLightingDark)
    expect(host.querySelector('[data-template-match-count]')?.getAttribute('data-count')).toBe(String(expectedLightingDark))

    // 筛选：全部行业 + 深色
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-filter-industry="all"]')?.click())
    const expectedAllDark = ALL_BUILTIN_THEMES.filter((t) => isBuiltinThemeDark(t.tokens.color.background)).length
    expect(host.querySelectorAll('article[data-template-card]')).toHaveLength(expectedAllDark)
    expect(host.querySelector('[data-template-match-count]')?.getAttribute('data-count')).toBe(String(expectedAllDark))
  })

  it('3. 0 匹配组合空态与一键重置筛选：无匹配套件时展示清晰空态并支持一键恢复全部结果', async () => {
    const { TemplateCenterWorkbench } = await importRouteModule<TemplateCenterWorkbenchModule>('template-center-workbench.tsx')

    await mountWithIntl(
      'zh-CN',
      h(TemplateCenterWorkbench, {
        locale: 'zh-CN',
        initialSiteSnapshot: { siteId: SITE_UUID, themeId: 'lighting-studio', canEdit: true },
        autoFetch: false,
      }),
    )

    // 工业机械仅有深色模板，筛选「工业机械 + 浅色」触发 0 结果空态
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-filter-industry="machinery"]')?.click())
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-filter-tone="light"]')?.click())

    expect(host.querySelectorAll('article[data-template-card]')).toHaveLength(0)
    expect(host.querySelector('[data-template-match-count]')?.getAttribute('data-count')).toBe('0')
    expect(host.querySelector('[data-template-empty="true"]')).not.toBeNull()

    const resetBtn = host.querySelector<HTMLButtonElement>('button[data-template-action="reset-filters"]')
    expect(resetBtn).not.toBeNull()
    expect(resetBtn?.className).toContain('min-h-11')

    await act(async () => resetBtn?.click())
    expect(host.querySelector('[data-template-empty="true"]')).toBeNull()
    expect(host.querySelectorAll('article[data-template-card]')).toHaveLength(ALL_BUILTIN_THEMES.length)
    expect(host.querySelector('button[data-filter-industry="all"]')?.getAttribute('aria-pressed')).toBe('true')
    expect(host.querySelector('button[data-filter-tone="all"]')?.getAttribute('aria-pressed')).toBe('true')
  })

  it('4. 完整站套件 10 行业 × 8 页索引视图与 1440 四列 / 390 单列零横向溢出网格布局', async () => {
    const { TemplateCenterWorkbench } = await importRouteModule<TemplateCenterWorkbenchModule>('template-center-workbench.tsx')

    await mountWithIntl(
      'zh-CN',
      h(TemplateCenterWorkbench, {
        locale: 'zh-CN',
        initialSiteSnapshot: { siteId: SITE_UUID, themeId: 'lighting-studio', canEdit: true },
        autoFetch: false,
      }),
    )

    const suiteGrid = host.querySelector<HTMLElement>('[data-template-grid="suites"]')
    expect(suiteGrid).not.toBeNull()
    expect(suiteGrid?.className).toContain('grid-cols-1')
    expect(suiteGrid?.className).toContain('lg:grid-cols-4')
    expect(suiteGrid?.className).toContain('min-w-0')

    const matrixSection = host.querySelector<HTMLElement>('[data-template-section="suite-matrix"]')
    expect(matrixSection).not.toBeNull()
    const industryGroups = matrixSection?.querySelectorAll('[data-matrix-industry]') ?? []
    expect(industryGroups).toHaveLength(10)
    const matrixCells = matrixSection?.querySelectorAll('[data-matrix-cell]') ?? []
    expect(matrixCells).toHaveLength(80)

    for (const group of industryGroups) {
      const innerGrid = group.querySelector('[data-matrix-grid="pages"]')
      expect(innerGrid?.className).toContain('grid-cols-1')
      expect(innerGrid?.className).toContain('lg:grid-cols-4')
      expect(innerGrid?.className).toContain('min-w-0')
    }
  })

  it('5. 模板八页详情预览、全量非空语义化 alt 与动态返回面包屑（精确恢复进入前的行业×明暗筛选）', async () => {
    const { TemplateCenterWorkbench } = await importRouteModule<TemplateCenterWorkbenchModule>('template-center-workbench.tsx')

    await mountWithIntl(
      'zh-CN',
      h(TemplateCenterWorkbench, {
        locale: 'zh-CN',
        initialSiteSnapshot: { siteId: SITE_UUID, themeId: 'lighting-studio', canEdit: true },
        autoFetch: false,
      }),
    )

    // 1) 未筛选直接进入预览：面包屑显示「返回 全部行业 · 不限」
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-template-action="open-preview"][data-template-id="appliance-minimal"]')?.click())

    const defaultBackBtn = host.querySelector<HTMLButtonElement>('button[data-template-action="back-to-results"]')
    expect(defaultBackBtn).not.toBeNull()
    expect(defaultBackBtn?.textContent).toContain('返回 全部行业 · 不限')

    const previewCards = host.querySelectorAll('article[data-preview-page]')
    expect(previewCards).toHaveLength(8)
    const previewGrid = host.querySelector<HTMLElement>('[data-preview-grid="eight-pages"]')
    expect(previewGrid?.className).toContain('grid-cols-1')
    expect(previewGrid?.className).toContain('lg:grid-cols-4')

    const previewImages = host.querySelectorAll<HTMLImageElement>('img[data-preview-thumbnail]')
    expect(previewImages).toHaveLength(8)
    for (const img of previewImages) {
      expect(img.alt.trim().length).toBeGreaterThan(6)
    }

    await act(async () => defaultBackBtn?.click())
    expect(host.querySelector('[data-template-section="preview-detail"]')).toBeNull()

    // 2) 筛选「灯饰照明 + 浅色」后进入预览：面包屑显示「返回 灯饰照明 · 浅色」，返回后精确恢复该筛选条件
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-filter-industry="lighting"]')?.click())
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-filter-tone="light"]')?.click())
    const countBeforePreview = host.querySelectorAll('article[data-template-card]').length

    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[data-template-action="open-preview"][data-template-id="lighting-architectural"]')?.click(),
    )

    const filteredBackBtn = host.querySelector<HTMLButtonElement>('button[data-template-action="back-to-results"]')
    expect(filteredBackBtn?.textContent).toContain('返回 灯饰照明 · 浅色')

    await act(async () => filteredBackBtn?.click())
    expect(host.querySelector('button[data-filter-industry="lighting"]')?.getAttribute('aria-pressed')).toBe('true')
    expect(host.querySelector('button[data-filter-tone="light"]')?.getAttribute('aria-pressed')).toBe('true')
    expect(host.querySelectorAll('article[data-template-card]')).toHaveLength(countBeforePreview)
  })

  it('6. 当前已启用模板切换询盘强调配色：仅更新配色 token 预设，不弹重排确认框、不重排页面区块、不触发发布', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(200, {
        ok: true,
        themeId: 'lighting-studio',
        inquiryAccentPreset: 'ocean',
        updatedAt: '2026-12-17T09:10:00.000Z',
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const { TemplateCenterWorkbench } = await importRouteModule<TemplateCenterWorkbenchModule>('template-center-workbench.tsx')

    await mountWithIntl(
      'zh-CN',
      h(TemplateCenterWorkbench, {
        locale: 'zh-CN',
        initialSiteSnapshot: {
          siteId: SITE_UUID,
          themeId: 'lighting-studio',
          inquiryAccentPreset: 'indigo',
          updatedAt: '2026-12-17T08:00:00.000Z',
          canEdit: true,
        },
        autoFetch: false,
      }),
    )

    const activeCard = host.querySelector<HTMLElement>('article[data-template-card="lighting-studio"]')
    expect(activeCard?.getAttribute('data-template-active')).toBe('true')
    expect(activeCard?.querySelector('[data-template-active-badge="true"]')).not.toBeNull()

    const oceanBtn = activeCard?.querySelector<HTMLButtonElement>('button[data-accent-preset="ocean"]')
    expect(oceanBtn).not.toBeNull()
    expect(oceanBtn?.className).toContain('min-h-11')

    await act(async () => oceanBtn?.click())

    // 不应打开换用重排 <dialog>
    const dialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="template-switch-confirm"]')
    expect(dialog?.open ?? false).toBe(false)

    // 仅调用 1 次站点主题保存接口，不重排区块、不发布
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [reqUrl, reqInit] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(reqUrl).toBe(`/api/merchant/sites/${encodeURIComponent(SITE_UUID)}/theme`)
    expect(reqInit.method).toBe('PUT')
    const parsedBody = JSON.parse(String(reqInit.body)) as Record<string, unknown>
    expect(parsedBody).toMatchObject({
      themeId: 'lighting-studio',
      mode: 'accent_only',
      inquiryAccentPreset: 'ocean',
      applyScope: 'draft_only',
      rearrangeBlocks: false,
      publish: false,
    })
    expect(activeCard?.querySelector('button[data-accent-preset="ocean"]')?.getAttribute('aria-pressed')).toBe('true')
  })

  it('7. 换用其他模板必须先经原生 <dialog> 二次确认：取消 0 写请求，确认仅写站点草稿主题并回执，绝不直接发布', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(200, {
        ok: true,
        themeId: 'machinery-midnight',
        updatedAt: '2026-12-17T10:00:00.000Z',
      }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const showModalSpy = vi.spyOn(HTMLDialogElement.prototype, 'showModal')

    const { TemplateCenterWorkbench } = await importRouteModule<TemplateCenterWorkbenchModule>('template-center-workbench.tsx')

    await mountWithIntl(
      'zh-CN',
      h(TemplateCenterWorkbench, {
        locale: 'zh-CN',
        initialSiteSnapshot: {
          siteId: SITE_UUID,
          themeId: 'lighting-studio',
          inquiryAccentPreset: 'indigo',
          updatedAt: '2026-12-17T08:00:00.000Z',
          canEdit: true,
        },
        autoFetch: false,
      }),
    )

    const requestSwitchBtn = host.querySelector<HTMLButtonElement>('button[data-template-action="request-switch"][data-template-id="machinery-midnight"]')
    expect(requestSwitchBtn).not.toBeNull()
    await act(async () => requestSwitchBtn?.click())

    // 点击「换用此模板」仅弹出原生 <dialog>，此时 0 次写请求
    expect(fetchMock).not.toHaveBeenCalled()
    expect(showModalSpy).toHaveBeenCalledTimes(1)

    const dialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="template-switch-confirm"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.open).toBe(true)
    expect(dialog?.getAttribute('aria-labelledby')).toBeTruthy()
    expect(dialog?.getAttribute('role')).toBeNull()
    expect(dialog?.getAttribute('aria-modal')).toBeNull()
    expect(dialog?.textContent ?? '').toContain('换用模板将重排页面草稿区块，但不会直接对外发布')

    // 点击取消：关闭弹窗且 0 次写请求
    const cancelBtn = dialog?.querySelector<HTMLButtonElement>('button[data-dialog-action="cancel-switch"]')
    await act(async () => cancelBtn?.click())
    expect(dialog?.open).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()

    // 再次打开并确认换用：写入草稿主题，不触发任何发布接口
    await act(async () => requestSwitchBtn?.click())
    expect(dialog?.open).toBe(true)

    const confirmBtn = dialog?.querySelector<HTMLButtonElement>('button[data-dialog-action="confirm-switch"]')
    await act(async () => confirmBtn?.click())

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [reqUrl, reqInit] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(reqUrl).toBe(`/api/merchant/sites/${encodeURIComponent(SITE_UUID)}/theme`)
    expect(reqInit.method).toBe('PUT')
    expect(reqUrl).not.toContain('publish')
    expect(reqUrl).not.toContain('release')

    const parsedBody = JSON.parse(String(reqInit.body)) as Record<string, unknown>
    expect(parsedBody).toMatchObject({
      themeId: 'machinery-midnight',
      mode: 'switch_template',
      applyScope: 'draft_only',
      rearrangeBlocks: true,
      publish: false,
    })

    expect(dialog?.open).toBe(false)
    const receipt = host.querySelector('[data-template-receipt="draft-saved"]')
    expect(receipt).not.toBeNull()
    expect(receipt?.textContent ?? '').toContain('已写入站点草稿，需发布后对外生效')
    expect(host.querySelector('article[data-template-card="machinery-midnight"]')?.getAttribute('data-template-active')).toBe('true')
  })

  it('8. 403 只读角色禁用换用与配色更新：只读快照与服务端 403 均严格阻断越权修改', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const { TemplateCenterWorkbench } = await importRouteModule<TemplateCenterWorkbenchModule>('template-center-workbench.tsx')

    // 场景 A：初始只读角色 viewer / canEdit=false
    await mountWithIntl(
      'zh-CN',
      h(TemplateCenterWorkbench, {
        locale: 'zh-CN',
        initialSiteSnapshot: {
          siteId: SITE_UUID,
          themeId: 'lighting-studio',
          actorRole: 'viewer',
          canEdit: false,
        },
        autoFetch: false,
      }),
    )

    expect(host.querySelector('[data-template-readonly="true"]')).not.toBeNull()
    const switchButtons = host.querySelectorAll<HTMLButtonElement>('button[data-template-action="request-switch"]')
    expect(switchButtons.length).toBeGreaterThan(0)
    for (const btn of switchButtons) {
      expect(btn.disabled).toBe(true)
    }
    const accentButtons = host.querySelectorAll<HTMLButtonElement>('button[data-accent-preset]')
    for (const btn of accentButtons) {
      expect(btn.disabled).toBe(true)
    }
    await act(async () => switchButtons[0]?.click())
    expect(fetchMock).not.toHaveBeenCalled()

    // 场景 B：初始可编辑但 PUT 返回 403 后立即切换为只读锁定态
    fetchMock.mockResolvedValueOnce(jsonResponse(403, { code: 'FORBIDDEN' }))
    await mountWithIntl(
      'zh-CN',
      h(TemplateCenterWorkbench, {
        locale: 'zh-CN',
        initialSiteSnapshot: {
          siteId: SITE_UUID,
          themeId: 'lighting-studio',
          canEdit: true,
        },
        autoFetch: false,
      }),
    )

    await act(async () => host.querySelector<HTMLButtonElement>('button[data-template-action="request-switch"][data-template-id="furniture-warm"]')?.click())
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-dialog-action="confirm-switch"]')?.click())

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-template-readonly="true"]')).not.toBeNull()
    expect(host.querySelector<HTMLButtonElement>('button[data-template-action="request-switch"][data-template-id="furniture-warm"]')?.disabled).toBe(true)
  })

  it('9. 500 失败保留选择可重试 & 防连点同步互斥锁：挂起期间连点仅发 1 次请求，500 后不丢目标模板并可重试成功', async () => {
    let resolvePendingPut: ((res: Response) => void) | null = null
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolvePromise) => {
            resolvePendingPut = resolvePromise
          }),
      )
      .mockResolvedValueOnce(jsonResponse(200, { ok: true, themeId: 'packaging-forest', updatedAt: '2026-12-17T11:00:00.000Z' }))
    vi.stubGlobal('fetch', fetchMock)

    const { TemplateCenterWorkbench } = await importRouteModule<TemplateCenterWorkbenchModule>('template-center-workbench.tsx')

    await mountWithIntl(
      'zh-CN',
      h(TemplateCenterWorkbench, {
        locale: 'zh-CN',
        initialSiteSnapshot: {
          siteId: SITE_UUID,
          themeId: 'lighting-studio',
          canEdit: true,
        },
        autoFetch: false,
      }),
    )

    await act(async () => host.querySelector<HTMLButtonElement>('button[data-template-action="request-switch"][data-template-id="packaging-forest"]')?.click())

    const dialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="template-switch-confirm"]')
    const confirmBtn = dialog?.querySelector<HTMLButtonElement>('button[data-dialog-action="confirm-switch"]')

    // 连续同步快速点击 3 次确认按钮：防连点互斥锁确保仅发出 1 次 PUT 请求
    await act(async () => {
      confirmBtn?.click()
      confirmBtn?.click()
      confirmBtn?.click()
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // 首次请求返回 500（且携带原始 UUID 错误文本）：保留打开与所选模板，错误提示脱敏并支持直接重试
    await act(async () => {
      resolvePendingPut?.(jsonResponse(500, { message: `Save failed on site ${SITE_UUID} ref ${LEAK_ERROR_UUID}` }))
    })

    expect(dialog?.open).toBe(true)
    const errAlert = dialog?.querySelector('[role="alert"][data-switch-error="true"]')
    expect(errAlert).not.toBeNull()
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    // 再次点击确认重试：第 2 次请求返回 200，成功换用并展示草稿回执
    await act(async () => dialog?.querySelector<HTMLButtonElement>('button[data-dialog-action="confirm-switch"]')?.click())
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(dialog?.open).toBe(false)
    expect(host.querySelector('[data-template-receipt="draft-saved"]')).not.toBeNull()
    expect(host.querySelector('article[data-template-card="packaging-forest"]')?.getAttribute('data-template-active')).toBe('true')
  })

  it('10. 36 位 UUID 全量脱敏与 page.tsx / loading.tsx / error.tsx 路由边界完备性', async () => {
    const model = await importRouteModule<TemplateCenterModelModule>('template-center-model.ts')
    const pageMod = await importRouteModule<{ readonly default: () => Promise<ReactElement> }>('page.tsx')
    const loadingMod = await importRouteModule<{ readonly default: ComponentType }>('loading.tsx')
    const errorMod = await importRouteModule<{ readonly default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')

    expect(model.containsRawUuid(SITE_UUID)).toBe(true)
    expect(model.containsRawUuid(model.toShortTemplateRef(SITE_UUID, 'SITE'))).toBe(false)
    expect(model.redactRawUuids(`site ${SITE_UUID} user ${USER_UUID}`, 'SITE')).not.toMatch(RAW_UUID_RE)

    // 1) loading.tsx
    await mountWithIntl('zh-CN', h(loadingMod.default))
    const loadingRegion = host.querySelector('[data-route-state="loading"]')
    expect(loadingRegion).not.toBeNull()
    expect(loadingRegion?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')

    // 2) error.tsx（绝不泄露 SQL、堆栈、凭据或 36 位 UUID）
    const resetSpy = vi.fn()
    const leakyErr = Object.assign(new Error(`FATAL postgres://user:secret@db.internal/site id=${SITE_UUID}`), {
      digest: LEAK_ERROR_UUID,
      stack: 'Error: secret-stack\n    at /srv/internal/site-theme.ts:88:3',
    })
    await mountWithIntl('en', h(errorMod.default, { error: leakyErr, reset: resetSpy }))
    expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.querySelector('main')).toBeNull()
    const errorText = host.textContent ?? ''
    expect(errorText).not.toContain('postgres://')
    expect(errorText).not.toContain('secret-stack')
    expect(errorText).not.toMatch(RAW_UUID_RE)
    expect(errorText).not.toMatch(/[\u4e00-\u9fff]/)

    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => retryBtn?.click())
    expect(resetSpy).toHaveBeenCalledTimes(1)

    // 3) page.tsx（正常已开通租户 & LocalDemoNotice 隔离，全页零 36 位 UUID）
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(501, { code: 'NOT_IMPLEMENTED' })))
    activeLocale = 'zh-CN'
    const renderedPage = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    await mountWithIntl('zh-CN', renderedPage)
    expect(host.querySelector('main#main')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const demoPage = await pageMod.default()
    await mountWithIntl('zh-CN', demoPage)
    expect(host.querySelector('a[href="/onboarding"]')).not.toBeNull()
  })

  it('11. Tokens v2 样式卫生与 min-h-11 触控目标门禁：零硬编码 #hex / rgb() / hsl() / text-[Npx]，全部图片具备 alt', async () => {
    const files = collectSourceFiles(ROUTE_DIR)
    expect(files.length).toBeGreaterThanOrEqual(7)

    const modelSrc = readFileSync(resolve(ROUTE_DIR, 'template-center-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const errorSrc = readFileSync(resolve(ROUTE_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    for (const file of files) {
      const content = readFileSync(file, 'utf8')
      expect(content, `${file} 禁止硬编码十六进制色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(content, `${file} 禁止硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(content, `${file} 禁止任意像素字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
      expect(content, `${file} 禁止 100vw 溢出写法`).not.toContain('100vw')
    }

    const { TemplateCenterWorkbench } = await importRouteModule<TemplateCenterWorkbenchModule>('template-center-workbench.tsx')
    await mountWithIntl(
      'en',
      h(TemplateCenterWorkbench, {
        locale: 'en',
        initialSiteSnapshot: { siteId: SITE_UUID, themeId: 'lighting-studio', canEdit: true },
        autoFetch: false,
      }),
    )

    expect(host.innerHTML).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(host.innerHTML).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)

    const allImages = host.querySelectorAll<HTMLImageElement>('img')
    expect(allImages.length).toBeGreaterThanOrEqual(ALL_BUILTIN_THEMES.length)
    for (const img of allImages) {
      expect(img.alt.trim().length).toBeGreaterThan(4)
    }

    const interactiveButtons = host.querySelectorAll<HTMLButtonElement>('button')
    expect(interactiveButtons.length).toBeGreaterThanOrEqual(20)
    for (const btn of interactiveButtons) {
      expect(btn.className, `按钮 "${btn.textContent?.trim()}" 必须具备 min-h-11`).toContain('min-h-11')
    }
  })

  it('12. 双语文案 messages.{zh-CN,en}.json 100% 递归对称、英文渲染零中文残留且严禁内部规格/画框代号泄露', async () => {
    const zhPath = resolve(ROUTE_DIR, 'messages.zh-CN.json')
    const enPath = resolve(ROUTE_DIR, 'messages.en.json')
    expect(existsSync(zhPath)).toBe(true)
    expect(existsSync(enPath)).toBe(true)

    const zhFlat = flattenJsonShape(JSON.parse(readFileSync(zhPath, 'utf8')))
    const enFlat = flattenJsonShape(JSON.parse(readFileSync(enPath, 'utf8')))

    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThanOrEqual(40)

    const forbiddenCodeRe = /\b(?:UI-DK-10|UI-DK-\d+|D32|T0[1-9]|T10|C1-TPL|A3-\d+|B2-\d+|C9-\d+|L09|L12|O11|I1)\b|·\s*R3\b|[（(]R3[）)]|模拟|写死假数/i

    for (const [key, val] of Object.entries(zhFlat)) {
      expect(val.trim(), `zh-CN 空文案: ${key}`).not.toBe('')
      expect(val, `zh-CN 泄露内部编号: ${key}`).not.toMatch(forbiddenCodeRe)
    }
    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en 空文案: ${key}`).not.toBe('')
      expect(val, `en 残留中文字符: ${key}`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(val, `en 泄露内部编号: ${key}`).not.toMatch(forbiddenCodeRe)
    }

    const { TemplateCenterWorkbench } = await importRouteModule<TemplateCenterWorkbenchModule>('template-center-workbench.tsx')
    await mountWithIntl(
      'en',
      h(TemplateCenterWorkbench, {
        locale: 'en',
        initialSiteSnapshot: { siteId: SITE_UUID, themeId: 'lighting-studio', canEdit: true },
        autoFetch: false,
      }),
    )

    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent ?? '').not.toMatch(forbiddenCodeRe)

    // 英文模式下进入八页预览验证面包屑无中文且无内部编号
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-filter-industry="lighting"]')?.click())
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-filter-tone="light"]')?.click())
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-template-action="open-preview"][data-template-id="lighting-studio"]')?.click())
    const enBackText = host.querySelector<HTMLButtonElement>('button[data-template-action="back-to-results"]')?.textContent ?? ''
    expect(enBackText).toContain('Back to Lighting · Light')
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent ?? '').not.toMatch(forbiddenCodeRe)
  })
})
