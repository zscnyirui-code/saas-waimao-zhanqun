// @vitest-environment happy-dom
// SEO-PAGE-META-PERSIST 独立验收锁测（J2-03 TDD 先红后锁）：
// 1. 独占路径 apps/admin/src/app/seo/meta-persist/** 完备性、纯领域模型零 'use client'、Tokens v2 零硬编码色值/零 100vw、双语 100% 递归对称与零内部代号泄露；
// 2. 从服务端动态加载站点页面清单（含首页、分类页、内容页与高棚灯/工矿灯产品模板页，零写死固定槽位），按 页面 × 三语（en / zh-CN / zh-TW）持久化 PATCH /api/merchant/pages/[pageId]/meta 及站点级 titleTemplate PATCH /api/merchant/sites/[siteId]/settings/seo，刷新重拉后保存值完整保留；
// 3. 404 / 501 / 503 未接入诚实降级，绝不伪造页面数据；
// 4. 保存成功显式提示“已写入页面草稿，重新发布站点后对外生效”，且编译预览 <title> 组装函数与界面预览输出同保存值及 titleTemplate 严格一致；
// 5. title / description 超过字符上限时立即展示内联错误并阻断保存（0 写请求）；
// 6. 搜索摘要未核实声明守卫（seo-claim-guard.ts）：未在 confirmedFacts 核实的认证标志（CE / UL / ISO 9001 / RoHS / FDA / TÜV 等）与量化承诺数字（年产能、成立年限、保修年限等）0 写请求硬拦截、内联高亮并引导赴 /facts 事实核对台确认；已确认事实正常放行保存；
// 7. 500 / 网络异常完整保留草稿并支持一键重试、防重连点单飞锁、403 / viewer 只读角色门禁；
// 8. 36 位 UUID 全量脱敏、交互控件 min-h-11（>=44px）、1440 / 390 双视口防横向溢出结构与 page.tsx / loading.tsx / error.tsx 路由边界。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppShell } from '@/components/app-shell'

const { requireSessionMock, isUnprovisionedLocalDemoSessionMock } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  isUnprovisionedLocalDemoSessionMock: vi.fn(),
}))

vi.mock('@/server/session', () => ({
  requireSession: requireSessionMock,
}))
vi.mock('@/server/demo-workspace-guard', () => ({
  isUnprovisionedLocalDemoSession: isUnprovisionedLocalDemoSessionMock,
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
const ROUTE_DIR = resolve(HERE, '../src/app/seo/meta-persist')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const TENANT_UUID = '11111111-2222-4333-8444-555555555511'
const USER_UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee22'
const SITE_UUID = '99999999-8888-4777-8666-555555555599'
const PAGE_HOME_UUID = '22222222-3333-4444-8555-666666666601'
const PAGE_CAT_UUID = '22222222-3333-4444-8555-666666666602'
const PAGE_HIGHBAY_UUID = '22222222-3333-4444-8555-666666666603'
const PAGE_MINING_UUID = '22222222-3333-4444-8555-666666666604'
const PAGE_CONTENT_UUID = '22222222-3333-4444-8555-666666666605'
const REVISION_UUID = '77777777-6666-4555-8444-333333333377'

type MetaPersistLocale = 'en' | 'zh-CN' | 'zh-TW'
type MetaPersistActorRole = 'owner' | 'admin' | 'editor' | 'viewer'
type MetaPersistPageKind = 'home' | 'category' | 'content' | 'product_template' | 'custom'
type MetaPersistLoadStatus = 'ready' | 'unconnected' | 'forbidden' | 'load_error'
type ClaimViolationKind = 'certification' | 'quantitative'

interface UnverifiedSeoClaimHit {
  readonly token: string
  readonly kind: ClaimViolationKind
  readonly matchedText: string
}

interface SeoClaimGuardResult {
  readonly allowed: boolean
  readonly hits: readonly UnverifiedSeoClaimHit[]
  readonly unverifiedTokens: readonly string[]
}

interface SeoClaimGuardModule {
  readonly FACTS_WORKBENCH_ROUTE: '/facts'
  readonly normalizeFactComparisonKey: (value: string) => string
  readonly isClaimConfirmedByFacts: (candidate: string, confirmedFacts: readonly string[]) => boolean
  readonly scanSeoSnippetClaims: (input: {
    readonly title: string
    readonly description: string
    readonly confirmedFacts: readonly string[]
  }) => SeoClaimGuardResult
}

interface LocalizedMetaDraft {
  readonly title: string
  readonly description: string
}

interface MerchantSeoPageItem {
  readonly pageId: string
  readonly displayRef: string
  readonly slugPath: string
  readonly pageName: string
  readonly pageKind: MetaPersistPageKind
  readonly isProductTemplate: boolean
  readonly noindex: boolean
  readonly locales: Readonly<Record<MetaPersistLocale, LocalizedMetaDraft>>
}

interface MerchantSiteSeoConfig {
  readonly siteId: string
  readonly siteDisplayRef: string
  readonly siteDomain: string
  readonly siteNames: Readonly<Record<MetaPersistLocale, string>>
  readonly titleTemplates: Readonly<Record<MetaPersistLocale, string>>
}

interface MetaPersistWorkspaceSummary {
  readonly workspaceRef: string
  readonly operatorRef: string
  readonly scopeKey: string
  readonly actorRole: MetaPersistActorRole
}

interface MetaPersistInventorySnapshot {
  readonly status: MetaPersistLoadStatus
  readonly httpStatus: number
  readonly actorRole: MetaPersistActorRole
  readonly site: MerchantSiteSeoConfig
  readonly pages: readonly MerchantSeoPageItem[]
  readonly confirmedFacts: readonly string[]
}

interface MetaPersistModelModule {
  readonly META_PERSIST_LOCALES: readonly MetaPersistLocale[]
  readonly SEO_TITLE_MAX_CHARS: number
  readonly SEO_DESCRIPTION_MAX_CHARS: number
  readonly SEO_TITLE_TEMPLATE_MAX_CHARS: number
  readonly META_PERSIST_ENDPOINTS: {
    readonly inventory: string
    readonly pageMeta: (pageId: string) => string
    readonly siteSeoSettings: (siteId: string) => string
  }
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuid: (value: string, prefix?: string) => string
  readonly canEditSeoMeta: (role: MetaPersistActorRole) => boolean
  readonly buildMetaPersistWorkspaceSummary: (input: {
    readonly rawTenantId?: string
    readonly rawUserId?: string
    readonly actorRole?: MetaPersistActorRole
  }) => MetaPersistWorkspaceSummary
  readonly compilePublishedHtmlTitle: (input: { readonly pageTitle: string; readonly siteName: string; readonly titleTemplate: string }) => string
  readonly compilePublishedTitleTag: (input: { readonly pageTitle: string; readonly siteName: string; readonly titleTemplate: string }) => string
  readonly resolveInventorySnapshotFromHttp: (httpStatus: number, payload: unknown, fallbackRole?: MetaPersistActorRole) => MetaPersistInventorySnapshot
}

interface MetaPersistWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly workspaceSummary: MetaPersistWorkspaceSummary
  readonly initialSnapshot?: MetaPersistInventorySnapshot | null
  readonly autoFetch?: boolean
}

interface MetaPersistWorkbenchModule {
  readonly MetaPersistWorkbench: ComponentType<MetaPersistWorkbenchProps>
}

interface MetaPersistPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

async function importRouteModule<T>(relFile: string): Promise<T> {
  const abs = resolve(ROUTE_DIR, relFile)
  return (await import(/* @vite-ignore */ abs)) as T
}

function flattenStrings(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') {
      out[key] = v
    } else if (Array.isArray(v)) {
      v.forEach((item, idx) => {
        if (typeof item === 'string') out[`${key}[${idx}]`] = item
        else Object.assign(out, flattenStrings(item, `${key}[${idx}]`))
      })
    } else if (v && typeof v === 'object') {
      Object.assign(out, flattenStrings(v, key))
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

function setNativeInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function buildMockServerState(overrides?: {
  readonly actorRole?: MetaPersistActorRole
  readonly confirmedFacts?: readonly string[]
  readonly englishLabels?: boolean
}) {
  const enOnly = Boolean(overrides?.englishLabels)
  const state = {
    actorRole: overrides?.actorRole ?? ('editor' as MetaPersistActorRole),
    confirmedFacts: [
      ...(overrides?.confirmedFacts ?? (enOnly ? ['CE', 'ISO 9001', '5-year warranty'] : ['CE', 'ISO 9001', '5-year warranty', '年产能20万套'])),
    ],
    site: {
      siteId: SITE_UUID,
      siteDomain: 'brightbay-lighting.example',
      siteNames: {
        en: 'BrightBay Industrial',
        'zh-CN': '明湾工业照明',
        'zh-TW': '明灣工業照明',
      },
      titleTemplates: {
        en: '{{pageTitle}} | {{siteName}}',
        'zh-CN': '{{pageTitle}} - {{siteName}}',
        'zh-TW': '{{pageTitle}} - {{siteName}}',
      },
    },
    pages: [
      {
        pageId: PAGE_HOME_UUID,
        slugPath: '/',
        pageName: enOnly ? 'Official Home' : '官方首页',
        pageKind: 'home',
        isProductTemplate: false,
        noindex: false,
        locales: {
          en: {
            title: 'Industrial LED Luminaires Manufacturer',
            description: 'Direct B2B factory supplying CE and ISO 9001 industrial luminaires for global projects.',
          },
          'zh-CN': {
            title: '工业 LED 照明源头制造商',
            description: '提供经核实的 CE 与 ISO 9001 工业照明设备规格与工程定制询盘服务。',
          },
          'zh-TW': {
            title: '工業 LED 照明源頭製造商',
            description: '提供經核實的 CE 與 ISO 9001 工業照明設備規格與工程定製詢盤服務。',
          },
        },
      },
      {
        pageId: PAGE_CAT_UUID,
        slugPath: '/products/high-bay-series',
        pageName: enOnly ? 'High Bay Lighting Category' : '工矿照明分类页',
        pageKind: 'category',
        isProductTemplate: false,
        noindex: false,
        locales: {
          en: {
            title: 'High Bay Lighting Series',
            description: 'Warehouse and workshop LED high bay fixtures with verified optical distributions.',
          },
          'zh-CN': { title: '工矿照明系列目录', description: '' },
          'zh-TW': { title: '', description: '' },
        },
      },
      {
        pageId: PAGE_HIGHBAY_UUID,
        slugPath: '/products/led-high-bay-200w',
        pageName: enOnly ? '200W Linear High Bay Product Template' : '200W 高棚灯产品模板页',
        pageKind: 'product_template',
        isProductTemplate: true,
        noindex: false,
        locales: {
          en: {
            title: '200W Linear LED High Bay Light',
            description: 'Heavy-duty aisle luminaire with CE compliance and 5-year warranty for logistics hubs.',
          },
          'zh-CN': {
            title: '200W 线性高棚灯产品页',
            description: '适用于物流仓储高货架照明，具备已核实 CE 合规记录。',
          },
          'zh-TW': { title: '', description: '' },
        },
      },
      {
        pageId: PAGE_MINING_UUID,
        slugPath: '/products/ufo-mining-lamp-150w',
        pageName: enOnly ? '150W UFO High Bay Product Template' : '150W 工矿灯产品模板页',
        pageKind: 'product_template',
        isProductTemplate: true,
        noindex: false,
        locales: {
          en: { title: '150W UFO Industrial High Bay', description: '' },
          'zh-CN': { title: '150W UFO 工矿灯产品页', description: '' },
          'zh-TW': { title: '', description: '' },
        },
      },
      {
        pageId: PAGE_CONTENT_UUID,
        slugPath: '/factory-quality',
        pageName: enOnly ? 'Factory Quality Assurance' : '工厂品控内容页',
        pageKind: 'content',
        isProductTemplate: false,
        noindex: false,
        locales: {
          en: {
            title: 'Factory Quality & Testing Process',
            description: 'Documented luminaire aging tests and ISO 9001 quality management workflows.',
          },
          'zh-CN': { title: '工厂品控与老化检测流程', description: '记录灯具老化测试与 ISO 9001 质量体系流程。' },
          'zh-TW': { title: '工廠品控與老化檢測流程', description: '' },
        },
      },
    ],
  }

  return state
}

describe('SEO-PAGE-META-PERSIST · 逐页多语标题描述持久化、站点标题模板与未核实声明守卫验收锁测', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset()
    isUnprovisionedLocalDemoSessionMock.mockReset()
    requireSessionMock.mockResolvedValue({ tenantId: TENANT_UUID, userId: USER_UUID })
    isUnprovisionedLocalDemoSessionMock.mockResolvedValue(false)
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
    await act(async () => {
      root.render(
        h(
          NextIntlClientProvider,
          {
            locale,
            messages: MESSAGES[locale],
            timeZone: 'UTC',
          },
          node,
        ),
      )
    })
  }

  it('1. 独占目录文件完备、纯模型零 use client、Tokens v2 零硬编码色值、双语 100% 递归对称与零内部代号泄露', () => {
    const expectedFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'meta-persist-model.ts',
      'seo-claim-guard.ts',
      'meta-persist-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of expectedFiles) {
      expect(existsSync(join(ROUTE_DIR, file)), `缺少必需文件 ${file}`).toBe(true)
    }

    for (const pureFile of ['meta-persist-model.ts', 'seo-claim-guard.ts']) {
      const content = readFileSync(join(ROUTE_DIR, pureFile), 'utf8')
      expect(content, `${pureFile} 不得声明 use client`).not.toMatch(/['"]use client['"]/)
    }

    const errorSrc = readFileSync(join(ROUTE_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const allFiles = readdirSync(ROUTE_DIR)
    for (const file of allFiles) {
      const src = readFileSync(join(ROUTE_DIR, file), 'utf8')
      expect(src, `${file} 严禁硬编码十六进制色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(src, `${file} 严禁硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(src, `${file} 严禁使用 100vw`).not.toMatch(/\b100vw\b/)
      expect(src, `${file} 严禁任意像素字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
    }

    const zhJson = JSON.parse(readFileSync(join(ROUTE_DIR, 'messages.zh-CN.json'), 'utf8')) as unknown
    const enJson = JSON.parse(readFileSync(join(ROUTE_DIR, 'messages.en.json'), 'utf8')) as unknown
    const zhFlat = flattenStrings(zhJson)
    const enFlat = flattenStrings(enJson)

    expect(Object.keys(zhFlat).length).toBeGreaterThan(30)
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    const forbiddenInternalCodeRe =
      /\b(?:UI-SEO-01|UI-DK-00|S02|C9-01|C9-02|C9-03|C9-04|C9-05|A3-15|A3-06|A3-04|B2-07|B2-05|B2-06|L09|L12|O11|I1|R3|CT)\b|seo-guard|不展示写死假数|本地预览模拟|就绪（模拟）|本地接管演练|本地草稿演练|绝不展示虚构成功率/i

    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en:${key} 不能为空`).not.toBe('')
      expect(val, `en:${key} 不得残留中文字符`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(val, `en:${key} 不得泄露内部编号`).not.toMatch(forbiddenInternalCodeRe)
    }
    for (const [key, val] of Object.entries(zhFlat)) {
      expect(val.trim(), `zh-CN:${key} 不能为空`).not.toBe('')
      expect(val, `zh-CN:${key} 不得泄露内部编号`).not.toMatch(forbiddenInternalCodeRe)
    }
  })

  it('2. 从服务端加载含高棚灯/工矿灯产品模板页的动态清单，按页×三语持久化 PATCH .../meta 与站点 titleTemplate，刷新重拉后保存值仍在', async () => {
    const model = await importRouteModule<MetaPersistModelModule>('meta-persist-model.ts')
    const { MetaPersistWorkbench } = await importRouteModule<MetaPersistWorkbenchModule>('meta-persist-workbench.tsx')

    const server = buildMockServerState()
    const writeLog: Array<{ method: string; url: string; body: Record<string, unknown> }> = []

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const method = (init?.method ?? 'GET').toUpperCase()

      if (method === 'GET' && url === '/api/merchant/pages/meta') {
        return jsonResponse(200, server)
      }

      const pageMatch = /^\/api\/merchant\/pages\/([^/]+)\/meta$/.exec(url)
      if (method === 'PATCH' && pageMatch) {
        const pageId = decodeURIComponent(pageMatch[1] ?? '')
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          locale: MetaPersistLocale
          title: string
          description: string
          noindex: boolean
        }
        writeLog.push({ method, url, body })
        const page = server.pages.find((item) => item.pageId === pageId)
        if (!page) return jsonResponse(404, { error: 'not_found' })
        page.noindex = body.noindex
        page.locales[body.locale] = {
          title: body.title,
          description: body.description,
        }
        return jsonResponse(200, { ok: true, revisionId: REVISION_UUID, page })
      }

      const siteMatch = /^\/api\/merchant\/sites\/([^/]+)\/settings\/seo$/.exec(url)
      if (method === 'PATCH' && siteMatch) {
        const siteId = decodeURIComponent(siteMatch[1] ?? '')
        expect(siteId).toBe(SITE_UUID)
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          locale: MetaPersistLocale
          titleTemplate: string
        }
        writeLog.push({ method, url, body })
        server.site.titleTemplates[body.locale] = body.titleTemplate
        return jsonResponse(200, { ok: true, revisionId: REVISION_UUID, titleTemplates: server.site.titleTemplates })
      }

      return jsonResponse(404, { error: 'unhandled' })
    })
    vi.stubGlobal('fetch', fetchMock)

    const summary = model.buildMetaPersistWorkspaceSummary({
      rawTenantId: TENANT_UUID,
      rawUserId: USER_UUID,
      actorRole: 'editor',
    })

    await mountWithIntl('zh-CN', h(MetaPersistWorkbench, { locale: 'zh-CN', workspaceSummary: summary, autoFetch: true }))

    expect(host.textContent).toContain('200W 高棚灯产品模板页')
    expect(host.textContent).toContain('150W 工矿灯产品模板页')
    const miningSelector = host.querySelector<HTMLButtonElement>('button[data-meta-page-route="/products/ufo-mining-lamp-150w"]')
    expect(miningSelector).not.toBeNull()

    await act(async () => miningSelector?.click())

    const localePayloads: ReadonlyArray<{
      locale: MetaPersistLocale
      title: string
      description: string
      noindex: boolean
    }> = [
      {
        locale: 'en',
        title: '150W UFO Industrial High Bay Fixture',
        description: 'Die-cast aluminum high bay luminaire with CE and ISO 9001 quality inspection for warehouses.',
        noindex: false,
      },
      {
        locale: 'zh-CN',
        title: '150W 压铸铝 UFO 工矿灯工厂直供',
        description: '适用于大型车间与仓储照明，具备已核实 CE 与 ISO 9001 质量检测及年产能20万套交付能力。',
        noindex: false,
      },
      {
        locale: 'zh-TW',
        title: '150W 壓鑄鋁 UFO 工礦燈工程款',
        description: '適用於廠房與倉儲高挑空照明，提供經核實 CE 與 ISO 9001 出廠檢驗文件。',
        noindex: true,
      },
    ]

    for (const item of localePayloads) {
      const locBtn = host.querySelector<HTMLButtonElement>(`button[data-meta-locale="${item.locale}"]`)
      expect(locBtn, `缺少语种切换按钮 ${item.locale}`).not.toBeNull()
      await act(async () => locBtn?.click())

      const titleInput = host.querySelector<HTMLInputElement>('input[data-meta-field="page-title"]')
      const descInput = host.querySelector<HTMLTextAreaElement>('textarea[data-meta-field="page-description"]')
      const noindexSwitch = host.querySelector<HTMLButtonElement>('button[data-meta-field="page-noindex"]')
      expect(titleInput).not.toBeNull()
      expect(descInput).not.toBeNull()
      expect(noindexSwitch).not.toBeNull()

      await act(async () => {
        if (titleInput) setNativeInputValue(titleInput, item.title)
        if (descInput) setNativeInputValue(descInput, item.description)
      })
      const currentlyChecked = noindexSwitch?.getAttribute('aria-checked') === 'true'
      if (currentlyChecked !== item.noindex) {
        await act(async () => noindexSwitch?.click())
      }

      const saveBtn = host.querySelector<HTMLButtonElement>('button[data-meta-action="save-page-meta"]')
      expect(saveBtn).not.toBeNull()
      await act(async () => saveBtn?.click())
    }

    await act(async () => host.querySelector<HTMLButtonElement>('button[data-meta-locale="en"]')?.click())
    const tplInput = host.querySelector<HTMLInputElement>('input[data-meta-field="site-title-template"]')
    expect(tplInput).not.toBeNull()
    await act(async () => {
      if (tplInput) setNativeInputValue(tplInput, '{{pageTitle}} — {{siteName}} Direct')
    })
    const saveSiteBtn = host.querySelector<HTMLButtonElement>('button[data-meta-action="save-site-template"]')
    expect(saveSiteBtn).not.toBeNull()
    await act(async () => saveSiteBtn?.click())

    expect(writeLog).toHaveLength(4)
    expect(writeLog[0]?.url).toBe(`/api/merchant/pages/${encodeURIComponent(PAGE_MINING_UUID)}/meta`)
    expect(writeLog[3]?.url).toBe(`/api/merchant/sites/${encodeURIComponent(SITE_UUID)}/settings/seo`)

    const refreshBtn = host.querySelector<HTMLButtonElement>('button[data-meta-action="refresh-inventory"]')
    expect(refreshBtn).not.toBeNull()
    await act(async () => refreshBtn?.click())

    await act(async () => root.unmount())
    root = createRoot(host)
    await mountWithIntl('zh-CN', h(MetaPersistWorkbench, { locale: 'zh-CN', workspaceSummary: summary, autoFetch: true }))

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-meta-page-route="/products/ufo-mining-lamp-150w"]')?.click()
    })

    for (const item of localePayloads) {
      await act(async () => {
        host.querySelector<HTMLButtonElement>(`button[data-meta-locale="${item.locale}"]`)?.click()
      })
      const titleInput = host.querySelector<HTMLInputElement>('input[data-meta-field="page-title"]')
      const descInput = host.querySelector<HTMLTextAreaElement>('textarea[data-meta-field="page-description"]')
      const noindexSwitch = host.querySelector<HTMLButtonElement>('button[data-meta-field="page-noindex"]')
      expect(titleInput?.value).toBe(item.title)
      expect(descInput?.value).toBe(item.description)
      expect(noindexSwitch?.getAttribute('aria-checked')).toBe('true')
    }

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-meta-locale="en"]')?.click()
    })
    expect(host.querySelector<HTMLInputElement>('input[data-meta-field="site-title-template"]')?.value).toBe('{{pageTitle}} — {{siteName}} Direct')
  })

  it('3. 服务端返回 404 / 501 / 503 时诚实降级展示未接入提示，绝不伪造任何页面槽位', async () => {
    const model = await importRouteModule<MetaPersistModelModule>('meta-persist-model.ts')
    const { MetaPersistWorkbench } = await importRouteModule<MetaPersistWorkbenchModule>('meta-persist-workbench.tsx')

    for (const status of [404, 501, 503]) {
      const snap = model.resolveInventorySnapshotFromHttp(status, { error: 'not_implemented' })
      expect(snap.status).toBe('unconnected')
      expect(snap.pages).toHaveLength(0)
    }

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(501, { error: 'not_implemented' })),
    )

    const summary = model.buildMetaPersistWorkspaceSummary({ rawTenantId: TENANT_UUID, rawUserId: USER_UUID })
    await mountWithIntl('zh-CN', h(MetaPersistWorkbench, { locale: 'zh-CN', workspaceSummary: summary, autoFetch: true }))

    expect(host.querySelector('[data-meta-state="unconnected"]')).not.toBeNull()
    expect(host.querySelectorAll('button[data-meta-page-route]')).toHaveLength(0)
    expect(host.querySelector('input[data-meta-field="page-title"]')).toBeNull()
  })

  it('4. 保存成功后显式提示“已写入页面草稿，重新发布站点后对外生效”，且产物 <title> 组装与保存值及 titleTemplate 一致', async () => {
    const model = await importRouteModule<MetaPersistModelModule>('meta-persist-model.ts')
    const { MetaPersistWorkbench } = await importRouteModule<MetaPersistWorkbenchModule>('meta-persist-workbench.tsx')

    expect(
      model.compilePublishedHtmlTitle({
        pageTitle: '200W Linear LED High Bay Light',
        siteName: 'BrightBay Industrial',
        titleTemplate: '{{pageTitle}} | {{siteName}}',
      }),
    ).toBe('200W Linear LED High Bay Light | BrightBay Industrial')

    expect(
      model.compilePublishedTitleTag({
        pageTitle: '150W UFO High Bay & Flood',
        siteName: 'BrightBay Industrial',
        titleTemplate: '%s — {{siteName}} Official',
      }),
    ).toBe('<title>150W UFO High Bay &amp; Flood — BrightBay Industrial Official</title>')

    const server = buildMockServerState()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString()
        const method = (init?.method ?? 'GET').toUpperCase()
        if (method === 'GET') return jsonResponse(200, server)
        if (method === 'PATCH' && url.includes('/pages/')) {
          const body = JSON.parse(String(init?.body ?? '{}')) as {
            locale: MetaPersistLocale
            title: string
            description: string
            noindex: boolean
          }
          const firstPage = server.pages[0]
          if (firstPage) {
            firstPage.locales[body.locale] = { title: body.title, description: body.description }
          }
          return jsonResponse(200, { ok: true, revisionId: REVISION_UUID })
        }
        if (method === 'PATCH' && url.includes('/settings/seo')) {
          const body = JSON.parse(String(init?.body ?? '{}')) as { locale: MetaPersistLocale; titleTemplate: string }
          server.site.titleTemplates[body.locale] = body.titleTemplate
          return jsonResponse(200, { ok: true, revisionId: REVISION_UUID })
        }
        return jsonResponse(404, {})
      }),
    )

    const summary = model.buildMetaPersistWorkspaceSummary({ rawTenantId: TENANT_UUID, rawUserId: USER_UUID })
    await mountWithIntl('zh-CN', h(MetaPersistWorkbench, { locale: 'zh-CN', workspaceSummary: summary, autoFetch: true }))

    const tplInput = host.querySelector<HTMLInputElement>('input[data-meta-field="site-title-template"]')
    const titleInput = host.querySelector<HTMLInputElement>('input[data-meta-field="page-title"]')
    expect(tplInput).not.toBeNull()
    expect(titleInput).not.toBeNull()

    await act(async () => {
      if (tplInput) setNativeInputValue(tplInput, '{{pageTitle}} · {{siteName}} Direct')
    })
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-meta-action="save-site-template"]')?.click())

    await act(async () => {
      if (titleInput) setNativeInputValue(titleInput, 'Industrial Warehouse LED Luminaire')
    })
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-meta-action="save-page-meta"]')?.click())

    const receipt = host.querySelector('[data-meta-receipt="page-saved"]')
    expect(receipt).not.toBeNull()
    expect(receipt?.textContent).toContain('已写入页面草稿，重新发布站点后对外生效')

    const expectedComposed = model.compilePublishedHtmlTitle({
      pageTitle: 'Industrial Warehouse LED Luminaire',
      siteName: 'BrightBay Industrial',
      titleTemplate: '{{pageTitle}} · {{siteName}} Direct',
    })
    const expectedTag = model.compilePublishedTitleTag({
      pageTitle: 'Industrial Warehouse LED Luminaire',
      siteName: 'BrightBay Industrial',
      titleTemplate: '{{pageTitle}} · {{siteName}} Direct',
    })

    expect(host.querySelector('[data-meta-preview="composed-title"]')?.textContent).toBe(expectedComposed)
    expect(host.querySelector('[data-meta-preview="title-tag"]')?.textContent).toBe(expectedTag)
  })

  it('5. title（>60）或 description（>160）超过字符上限时立即展示内联错误并阻断保存（0 写请求）', async () => {
    const model = await importRouteModule<MetaPersistModelModule>('meta-persist-model.ts')
    const { MetaPersistWorkbench } = await importRouteModule<MetaPersistWorkbenchModule>('meta-persist-workbench.tsx')

    const server = buildMockServerState()
    const patchSpy = vi.fn()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        if ((init?.method ?? 'GET').toUpperCase() === 'PATCH') {
          patchSpy()
          return jsonResponse(200, { ok: true })
        }
        return jsonResponse(200, server)
      }),
    )

    const summary = model.buildMetaPersistWorkspaceSummary({ rawTenantId: TENANT_UUID, rawUserId: USER_UUID })
    await mountWithIntl('zh-CN', h(MetaPersistWorkbench, { locale: 'zh-CN', workspaceSummary: summary, autoFetch: true }))

    const titleInput = host.querySelector<HTMLInputElement>('input[data-meta-field="page-title"]')
    const descInput = host.querySelector<HTMLTextAreaElement>('textarea[data-meta-field="page-description"]')
    expect(titleInput).not.toBeNull()
    expect(descInput).not.toBeNull()

    await act(async () => {
      if (titleInput) setNativeInputValue(titleInput, 'A'.repeat(65))
    })
    expect(titleInput?.getAttribute('aria-invalid')).toBe('true')
    expect(host.querySelector('[data-meta-error="page-title"]')).not.toBeNull()

    await act(async () => host.querySelector<HTMLButtonElement>('button[data-meta-action="save-page-meta"]')?.click())
    expect(patchSpy).not.toHaveBeenCalled()

    await act(async () => {
      if (titleInput) setNativeInputValue(titleInput, 'Valid Industrial LED High Bay Title')
      if (descInput) setNativeInputValue(descInput, 'D'.repeat(170))
    })
    expect(titleInput?.getAttribute('aria-invalid')).toBe('false')
    expect(descInput?.getAttribute('aria-invalid')).toBe('true')
    expect(host.querySelector('[data-meta-error="page-description"]')).not.toBeNull()

    await act(async () => host.querySelector<HTMLButtonElement>('button[data-meta-action="save-page-meta"]')?.click())
    expect(patchSpy).not.toHaveBeenCalled()
  })

  it('6. 未在 confirmedFacts 核实的认证标志（UL / TÜV / RoHS / FDA）0 请求硬拦截并引导赴 /facts，已确认认证正常放行', async () => {
    const guard = await importRouteModule<SeoClaimGuardModule>('seo-claim-guard.ts')
    const model = await importRouteModule<MetaPersistModelModule>('meta-persist-model.ts')
    const { MetaPersistWorkbench } = await importRouteModule<MetaPersistWorkbenchModule>('meta-persist-workbench.tsx')

    const unitScan = guard.scanSeoSnippetClaims({
      title: 'UL & TÜV Industrial LED High Bay',
      description: 'Compliant with CE, ISO 9001, RoHS, and FDA standards.',
      confirmedFacts: ['CE', 'ISO 9001'],
    })
    expect(unitScan.allowed).toBe(false)
    expect(unitScan.unverifiedTokens).toEqual(expect.arrayContaining(['UL', 'TÜV', 'RoHS', 'FDA']))
    expect(unitScan.unverifiedTokens).not.toContain('CE')
    expect(unitScan.unverifiedTokens).not.toContain('ISO 9001')

    const server = buildMockServerState({ confirmedFacts: ['CE', 'ISO 9001'] })
    const patchCalls: unknown[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        if ((init?.method ?? 'GET').toUpperCase() === 'PATCH') {
          patchCalls.push(JSON.parse(String(init?.body ?? '{}')))
          return jsonResponse(200, { ok: true, revisionId: REVISION_UUID })
        }
        return jsonResponse(200, server)
      }),
    )

    const summary = model.buildMetaPersistWorkspaceSummary({ rawTenantId: TENANT_UUID, rawUserId: USER_UUID })
    await mountWithIntl('zh-CN', h(MetaPersistWorkbench, { locale: 'zh-CN', workspaceSummary: summary, autoFetch: true }))

    const titleInput = host.querySelector<HTMLInputElement>('input[data-meta-field="page-title"]')
    const descInput = host.querySelector<HTMLTextAreaElement>('textarea[data-meta-field="page-description"]')

    await act(async () => {
      if (titleInput) setNativeInputValue(titleInput, 'UL Listed High Bay LED Light')
      if (descInput) setNativeInputValue(descInput, 'Certified with TÜV, RoHS, and CE for industrial plants.')
    })

    await act(async () => host.querySelector<HTMLButtonElement>('button[data-meta-action="save-page-meta"]')?.click())

    expect(patchCalls).toHaveLength(0)
    const claimBanner = host.querySelector('[data-meta-error="unverified-claims"]')
    expect(claimBanner).not.toBeNull()
    expect(claimBanner?.textContent).toContain('UL')
    expect(claimBanner?.textContent).toContain('TÜV')
    expect(claimBanner?.textContent).toContain('RoHS')
    const factsLink = claimBanner?.querySelector<HTMLAnchorElement>('a[href="/facts"]')
    expect(factsLink).not.toBeNull()

    await act(async () => {
      if (titleInput) setNativeInputValue(titleInput, 'CE Industrial High Bay LED Light')
      if (descInput) setNativeInputValue(descInput, 'Manufactured under verified ISO 9001 and CE factory standards.')
    })
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-meta-action="save-page-meta"]')?.click())

    expect(patchCalls).toHaveLength(1)
    expect(host.querySelector('[data-meta-error="unverified-claims"]')).toBeNull()
    expect(host.querySelector('[data-meta-receipt="page-saved"]')).not.toBeNull()
  })

  it('7. 未在 confirmedFacts 核实的量化承诺数字（年产能、成立年限、保修年限）0 请求硬拦截，已确认量化事实正常放行', async () => {
    const guard = await importRouteModule<SeoClaimGuardModule>('seo-claim-guard.ts')
    const model = await importRouteModule<MetaPersistModelModule>('meta-persist-model.ts')
    const { MetaPersistWorkbench } = await importRouteModule<MetaPersistWorkbenchModule>('meta-persist-workbench.tsx')

    const quantScan = guard.scanSeoSnippetClaims({
      title: '成立于2008年工矿灯源头厂家',
      description: '提供10-year warranty与年产能100万套稳定交付。',
      confirmedFacts: ['5-year warranty', '年产能20万套'],
    })
    expect(quantScan.allowed).toBe(false)
    expect(quantScan.hits.every((item) => item.kind === 'quantitative')).toBe(true)
    expect(quantScan.hits.length).toBeGreaterThanOrEqual(3)

    const server = buildMockServerState({ confirmedFacts: ['CE', '5-year warranty', '年产能20万套'] })
    const patchCalls: unknown[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        if ((init?.method ?? 'GET').toUpperCase() === 'PATCH') {
          patchCalls.push(JSON.parse(String(init?.body ?? '{}')))
          return jsonResponse(200, { ok: true, revisionId: REVISION_UUID })
        }
        return jsonResponse(200, server)
      }),
    )

    const summary = model.buildMetaPersistWorkspaceSummary({ rawTenantId: TENANT_UUID, rawUserId: USER_UUID })
    await mountWithIntl('zh-CN', h(MetaPersistWorkbench, { locale: 'zh-CN', workspaceSummary: summary, autoFetch: true }))

    const titleInput = host.querySelector<HTMLInputElement>('input[data-meta-field="page-title"]')
    const descInput = host.querySelector<HTMLTextAreaElement>('textarea[data-meta-field="page-description"]')

    await act(async () => {
      if (titleInput) setNativeInputValue(titleInput, 'Industrial High Bay Light Since 2008')
      if (descInput) {
        setNativeInputValue(descInput, 'Backed by 10-year warranty and annual capacity 800,000 pcs for global distributors.')
      }
    })
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-meta-action="save-page-meta"]')?.click())

    expect(patchCalls).toHaveLength(0)
    const claimBanner = host.querySelector('[data-meta-error="unverified-claims"]')
    expect(claimBanner).not.toBeNull()
    expect(claimBanner?.textContent).toContain('Since 2008')
    expect(claimBanner?.textContent).toContain('10-year warranty')

    await act(async () => {
      if (titleInput) setNativeInputValue(titleInput, 'CE Industrial High Bay Luminaire')
      if (descInput) setNativeInputValue(descInput, 'Verified CE high bay fixture backed by 5-year warranty.')
    })
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-meta-action="save-page-meta"]')?.click())

    expect(patchCalls).toHaveLength(1)
    expect(host.querySelector('[data-meta-receipt="page-saved"]')).not.toBeNull()
  })

  it('8. 保存失败（500 / 网络异常）完整保留输入草稿并支持一键重试，且并发快速连点仅发送 1 次请求', async () => {
    const model = await importRouteModule<MetaPersistModelModule>('meta-persist-model.ts')
    const { MetaPersistWorkbench } = await importRouteModule<MetaPersistWorkbenchModule>('meta-persist-workbench.tsx')

    const server = buildMockServerState()
    let attempt = 0
    let resolvePendingPatch: ((res: Response) => void) | null = null

    vi.stubGlobal(
      'fetch',
      vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
        if ((init?.method ?? 'GET').toUpperCase() !== 'PATCH') {
          return Promise.resolve(jsonResponse(200, server))
        }
        attempt += 1
        if (attempt === 1) {
          return Promise.resolve(jsonResponse(500, { error: 'db_write_timeout' }))
        }
        if (attempt === 2) {
          return Promise.reject(new Error('network_offline'))
        }
        return new Promise<Response>((resolveResp) => {
          resolvePendingPatch = resolveResp
        })
      }),
    )

    const summary = model.buildMetaPersistWorkspaceSummary({ rawTenantId: TENANT_UUID, rawUserId: USER_UUID })
    await mountWithIntl('zh-CN', h(MetaPersistWorkbench, { locale: 'zh-CN', workspaceSummary: summary, autoFetch: true }))

    const titleInput = host.querySelector<HTMLInputElement>('input[data-meta-field="page-title"]')
    const descInput = host.querySelector<HTMLTextAreaElement>('textarea[data-meta-field="page-description"]')
    const noindexSwitch = host.querySelector<HTMLButtonElement>('button[data-meta-field="page-noindex"]')

    const draftTitle = 'Heavy Duty Warehouse LED High Bay'
    const draftDesc = 'Engineered under CE and ISO 9001 quality standards for industrial ceilings.'

    await act(async () => {
      if (titleInput) setNativeInputValue(titleInput, draftTitle)
      if (descInput) setNativeInputValue(descInput, draftDesc)
      noindexSwitch?.click()
    })

    await act(async () => host.querySelector<HTMLButtonElement>('button[data-meta-action="save-page-meta"]')?.click())
    expect(attempt).toBe(1)
    expect(host.querySelector('[data-meta-receipt="page-error"]')).not.toBeNull()
    expect(titleInput?.value).toBe(draftTitle)
    expect(descInput?.value).toBe(draftDesc)
    expect(noindexSwitch?.getAttribute('aria-checked')).toBe('true')

    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-meta-action="retry-page-save"]')
    expect(retryBtn).not.toBeNull()
    await act(async () => retryBtn?.click())
    expect(attempt).toBe(2)
    expect(titleInput?.value).toBe(draftTitle)
    expect(descInput?.value).toBe(draftDesc)

    const saveBtn = host.querySelector<HTMLButtonElement>('button[data-meta-action="save-page-meta"]')
    await act(async () => {
      saveBtn?.click()
      saveBtn?.click()
    })
    expect(attempt).toBe(3)

    await act(async () => {
      resolvePendingPatch?.(jsonResponse(200, { ok: true, revisionId: REVISION_UUID }))
    })
    expect(host.querySelector('[data-meta-receipt="page-saved"]')).not.toBeNull()
  })

  it('9. 403 / viewer 只读角色门禁：禁用编辑与保存并展示权限说明，确保 0 次写请求', async () => {
    const model = await importRouteModule<MetaPersistModelModule>('meta-persist-model.ts')
    const { MetaPersistWorkbench } = await importRouteModule<MetaPersistWorkbenchModule>('meta-persist-workbench.tsx')

    expect(model.canEditSeoMeta('viewer')).toBe(false)
    expect(model.canEditSeoMeta('editor')).toBe(true)

    const server = buildMockServerState({ actorRole: 'viewer' })
    const patchSpy = vi.fn()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        if ((init?.method ?? 'GET').toUpperCase() === 'PATCH') {
          patchSpy()
          return jsonResponse(403, { error: 'forbidden' })
        }
        return jsonResponse(200, server)
      }),
    )

    const summary = model.buildMetaPersistWorkspaceSummary({
      rawTenantId: TENANT_UUID,
      rawUserId: USER_UUID,
      actorRole: 'viewer',
    })
    await mountWithIntl('zh-CN', h(MetaPersistWorkbench, { locale: 'zh-CN', workspaceSummary: summary, autoFetch: true }))

    expect(host.querySelector('[data-meta-state="readonly-notice"]')).not.toBeNull()
    const savePageBtn = host.querySelector<HTMLButtonElement>('button[data-meta-action="save-page-meta"]')
    const saveSiteBtn = host.querySelector<HTMLButtonElement>('button[data-meta-action="save-site-template"]')
    expect(savePageBtn?.disabled).toBe(true)
    expect(saveSiteBtn?.disabled).toBe(true)

    await act(async () => {
      savePageBtn?.click()
      saveSiteBtn?.click()
    })
    expect(patchSpy).not.toHaveBeenCalled()
  })

  it('10. 36 位原始 UUID 全量脱敏、全部交互控件 min-h-11、1440/390 双视口防溢出与 page/loading/error 路由边界及英文零中文残留', async () => {
    const pageMod = await importRouteModule<MetaPersistPageModule>('page.tsx')
    const loadingMod = await importRouteModule<{ default: ComponentType }>('loading.tsx')
    const errorMod = await importRouteModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')

    const server = buildMockServerState({ englishLabels: true })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(200, server)),
    )

    activeLocale = 'en'
    const pageElement = await pageMod.default()
    await mountWithIntl('en', pageElement)

    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    const workbenchEl = host.querySelector<HTMLElement>('[data-meta-workbench="root"]')
    expect(workbenchEl).not.toBeNull()
    expect(workbenchEl?.className).toContain('min-w-0')
    expect(workbenchEl?.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    const buttons = Array.from(workbenchEl?.querySelectorAll<HTMLButtonElement>('button') ?? [])
    expect(buttons.length).toBeGreaterThan(6)
    for (const btn of buttons) {
      expect(btn.className, `按钮缺少 min-h-11: ${btn.textContent}`).toContain('min-h-11')
    }
    const inputs = Array.from(workbenchEl?.querySelectorAll<HTMLInputElement>('input') ?? [])
    expect(inputs.length).toBeGreaterThan(2)
    for (const inp of inputs) {
      expect(inp.className, `输入框缺少 min-h-11: ${inp.name}`).toContain('min-h-11')
    }

    await mountWithIntl('en', h(loadingMod.default))
    const loadingRegion = host.querySelector('[data-route-state="loading"]')
    expect(loadingRegion).not.toBeNull()
    expect(loadingRegion?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')

    const resetFn = vi.fn()
    const leakyErr = Object.assign(new Error('FATAL postgres://admin:secret@10.0.0.8/prod SELECT * FROM pages'), {
      digest: 'SEO_ERR_2026',
      stack: 'Error: internal\n  at /srv/secret/meta.ts:19:3',
    })
    await mountWithIntl('en', h(errorMod.default, { error: leakyErr, reset: resetFn }))
    expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.textContent).not.toContain('postgres://')
    expect(host.textContent).not.toContain('/srv/secret')
    const retryRouteBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryRouteBtn?.className).toContain('min-h-11')
    await act(async () => retryRouteBtn?.click())
    expect(resetFn).toHaveBeenCalledTimes(1)
  })
})
