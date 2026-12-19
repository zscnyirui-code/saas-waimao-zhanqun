// @vitest-environment happy-dom
// ADM-HOME-SUMMARY-COUNTS（J2-03 测试先行与一次性锁定）：
// 1. 独占路径 apps/admin/src/app/dashboard-summary/** 完备性、纯同构模型零 'use client'、Tokens v2 零硬编码色值/零任意字号/零 100vw；
// 2. 中英双语 messages.{zh-CN,en}.json 键结构 100% 递归对称、英文零中文残留、全量源码与文案零内部规格或画框代号泄露；
// 3. 硬性规则 1：{ unrepliedInquiries: 3, postsToConfirm: null } 时分别精确渲染 3 与“待接入”，绝不将 null 或 undefined 伪造为 0；
// 4. 五类实时待办计数随不同响应动态更新（非写死常量），真实 0 与未接入 null 严格区分；
// 5. 五类待办卡片点击直接跳转到对应带筛选查询参数的列表路由，且全部交互控件与卡片链接具备 min-h-11（>=44px）；
// 6. 四张近 7 天经营统计卡（询盘总量、询盘转化率、发出报价数、独立访客数）动态渲染与 null 诚实显示“待接入”；
// 7. 加载态无障碍骨架屏（aria-busy="true"、motion-reduce:animate-none）及加载期间零假 0；
// 8. 汇总接口 500 错误渲染 role="alert" 出错提示卡与防连点互斥锁重试恢复，绝不泄露原始堆栈/SQL/UUID；
// 9. 降级聚合与单卡故障隔离：汇总部分报错或降级分项 500 时，仅故障卡渲染 role="alert" + 单卡防连点重试，其余已就绪卡片照常显示不崩溃；
// 10. 36 位 UUID 全量脱敏、1440/390 双视口零横向溢出以及 RSC page.tsx / loading.tsx / error.tsx 路由边界契约。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
const ROUTE_DIR = resolve(HERE, '../src/app/dashboard-summary')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const TENANT_UUID = '11111111-2222-4333-8444-555555555511'
const USER_UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee22'
const SNAPSHOT_UUID = '99999999-8888-4777-8666-555555555544'

type HomeSummaryLocale = 'zh-CN' | 'en'
type TodoCategoryKey = 'unrepliedInquiries' | 'factsToConfirm' | 'postsToConfirm' | 'qaFailures' | 'expiring'
type SevenDayStatKey = 'inquiriesTotal' | 'conversionRate' | 'quotesSent' | 'uniqueVisitors'
type SummaryRefPrefix = 'WS' | 'USR' | 'SUM' | 'REF'
type SummaryOverallStatus = 'ready' | 'degraded' | 'failed' | 'unauthenticated' | 'forbidden'

interface HomeWorkspaceScope {
  readonly workspaceShortRef: string
  readonly operatorShortRef: string
  readonly scopeKey: string
}

interface TodoCategoryDescriptor {
  readonly key: TodoCategoryKey
  readonly href: string
  readonly icon: 'inquiries' | 'facts' | 'marketing' | 'alertTriangle' | 'clock'
  readonly fallbackEndpoint: string
}

interface SevenDayStatDescriptor {
  readonly key: SevenDayStatKey
  readonly icon: 'inquiries' | 'analytics' | 'quotes' | 'site'
  readonly format: 'integer' | 'percent'
  readonly fallbackEndpoint: string
}

type TodoMetricCell =
  | { readonly key: TodoCategoryKey; readonly href: string; readonly status: 'ready'; readonly count: number; readonly errorRef: null }
  | { readonly key: TodoCategoryKey; readonly href: string; readonly status: 'unconnected'; readonly count: null; readonly errorRef: null }
  | { readonly key: TodoCategoryKey; readonly href: string; readonly status: 'error'; readonly count: null; readonly errorRef: string | null }

type SevenDayStatCell =
  | { readonly key: SevenDayStatKey; readonly format: 'integer' | 'percent'; readonly status: 'ready'; readonly value: number; readonly errorRef: null }
  | { readonly key: SevenDayStatKey; readonly format: 'integer' | 'percent'; readonly status: 'unconnected'; readonly value: null; readonly errorRef: null }
  | {
      readonly key: SevenDayStatKey
      readonly format: 'integer' | 'percent'
      readonly status: 'error'
      readonly value: null
      readonly errorRef: string | null
    }

interface HomeSummarySnapshot {
  readonly overallStatus: SummaryOverallStatus
  readonly source: 'summary' | 'fallback'
  readonly todos: Readonly<Record<TodoCategoryKey, TodoMetricCell>>
  readonly stats: Readonly<Record<SevenDayStatKey, SevenDayStatCell>>
  readonly updatedAtIso: string | null
  readonly snapshotShortRef: string | null
  readonly summaryErrorRef: string | null
}

interface HomeSummaryModelModule {
  readonly HOME_SUMMARY_ENDPOINT: '/api/merchant/home/summary'
  readonly HOME_TODO_KEYS: readonly TodoCategoryKey[]
  readonly HOME_STAT_KEYS: readonly SevenDayStatKey[]
  readonly HOME_TODO_DESCRIPTORS: readonly TodoCategoryDescriptor[]
  readonly HOME_STAT_DESCRIPTORS: readonly SevenDayStatDescriptor[]
  readonly containsRawUuid: (value: string) => boolean
  readonly toShortSummaryRef: (rawId: string, prefix?: SummaryRefPrefix) => string
  readonly redactRawUuids: (value: string, prefix?: SummaryRefPrefix) => string
  readonly buildHomeWorkspaceScope: (input: { readonly rawTenantId: string; readonly rawUserId: string }) => HomeWorkspaceScope
  readonly formatMetricDisplay: (cell: TodoMetricCell | SevenDayStatCell, locale: HomeSummaryLocale, unconnectedLabel: string) => string
  readonly createInitialUnconnectedSnapshot: () => HomeSummarySnapshot
  readonly resolveSummaryFromHttp: (httpStatus: number, payload: unknown) => HomeSummarySnapshot
  readonly resolveFallbackTodoFromHttp: (descriptor: TodoCategoryDescriptor, httpStatus: number, payload: unknown) => TodoMetricCell
  readonly resolveFallbackStatFromHttp: (descriptor: SevenDayStatDescriptor, httpStatus: number, payload: unknown) => SevenDayStatCell
}

interface HomeSummaryWorkbenchProps {
  readonly locale: HomeSummaryLocale
  readonly workspaceScope: HomeWorkspaceScope
  readonly initialSnapshot?: HomeSummarySnapshot | null
  readonly autoFetch?: boolean
}

interface HomeSummaryWorkbenchModule {
  readonly HomeSummaryWorkbench: ComponentType<HomeSummaryWorkbenchProps>
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

async function loadRouteModule<T>(fileName: string): Promise<T> {
  const abs = join(ROUTE_DIR, fileName)
  return (await import(/* @vite-ignore */ abs)) as T
}

function collectFiles(dir: string): string[] {
  const out: string[] = []
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectFiles(abs))
    else if (entry.isFile()) out.push(abs)
  }
  return out
}

function flattenStrings(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') out[key] = v
    else if (Array.isArray(v)) {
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

async function flushAsyncWork(cycles = 4): Promise<void> {
  for (let i = 0; i < cycles; i++) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

const FORBIDDEN_INTERNAL_CODE_RE =
  /\b(?:UI-DK-\d+|UI-MO-\d+|UI-DX-\d+|D01b?|M01|L09|L12|A3-\d+|B2-\d+|C9-\d+|I1|I3|R1|R2|R3)\b|不展示写死假数|本地预览模拟|就绪（模拟）|本地接管演练|本地草稿演练|绝不展示虚构成功率|原型演示/

describe('ADM-HOME-SUMMARY-COUNTS · 商户经营概览实时待办计数、七天统计诚实未接入态与单卡容错重试专页', () => {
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
    vi.unstubAllGlobals()
  })

  async function mountWithIntl(locale: HomeSummaryLocale, node: ReactNode): Promise<void> {
    const providerProps = { locale, messages: MESSAGES[locale], timeZone: 'UTC', children: node }
    await act(async () => root.render(h(NextIntlClientProvider, providerProps)))
  }

  it('1. 独占目录文件齐全、领域模型纯同构零 use client、Tokens v2 零硬编码色值/任意字号/100vw', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'home-summary-model.ts',
      'home-summary-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const rel of requiredFiles) {
      expect(existsSync(join(ROUTE_DIR, rel)), `缺少 ${rel}`).toBe(true)
    }

    const modelSrc = readFileSync(join(ROUTE_DIR, 'home-summary-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const workbenchSrc = readFileSync(join(ROUTE_DIR, 'home-summary-workbench.tsx'), 'utf8').trimStart()
    expect(workbenchSrc).toMatch(/^['"]use client['"]/)

    const errorSrc = readFileSync(join(ROUTE_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const allFiles = collectFiles(ROUTE_DIR)
    expect(allFiles.length).toBeGreaterThanOrEqual(7)
    for (const abs of allFiles) {
      const content = readFileSync(abs, 'utf8')
      expect(content, `${abs} 禁止硬编码十六进制色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(content, `${abs} 禁止硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(content, `${abs} 禁止任意字号类`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
      expect(content, `${abs} 禁止 100vw/w-screen 横向溢出隐患`).not.toMatch(/\b(?:100vw|w-screen)\b/)
    }
  })

  it('2. messages.{zh-CN,en}.json 键结构 100% 递归对称、英文零中文残留且全部文案零内部规格代号泄露', () => {
    const zhPath = join(ROUTE_DIR, 'messages.zh-CN.json')
    const enPath = join(ROUTE_DIR, 'messages.en.json')
    expect(existsSync(zhPath)).toBe(true)
    expect(existsSync(enPath)).toBe(true)

    const zhFlat = flattenStrings(JSON.parse(readFileSync(zhPath, 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(enPath, 'utf8')))

    expect(Object.keys(zhFlat).length).toBeGreaterThanOrEqual(25)
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en 空字符串: ${key}`).not.toBe('')
      expect(val, `en 残留中文: ${key}`).not.toMatch(/[\u4e00-\u9fff]/)
    }
    for (const [key, val] of Object.entries(zhFlat)) {
      expect(val.trim(), `zh-CN 空字符串: ${key}`).not.toBe('')
    }

    for (const [key, val] of Object.entries({ ...zhFlat, ...enFlat })) {
      expect(val, `JSON 文案泄露内部编号或调试字样: ${key}`).not.toMatch(FORBIDDEN_INTERNAL_CODE_RE)
    }

    for (const abs of collectFiles(ROUTE_DIR)) {
      if (abs.endsWith('.tsx') || abs.endsWith('.ts')) {
        const src = readFileSync(abs, 'utf8')
        expect(src, `${abs} 源码不得包含内部规格或画框代号`).not.toMatch(FORBIDDEN_INTERNAL_CODE_RE)
      }
    }
  })

  it('3. 硬性规则 1：接口返回 { unrepliedInquiries: 3, postsToConfirm: null } 时精确显示 3 与“待接入”，严禁将 null 或 undefined 渲染为 0', async () => {
    const model = await loadRouteModule<HomeSummaryModelModule>('home-summary-model.ts')
    const { HomeSummaryWorkbench } = await loadRouteModule<HomeSummaryWorkbenchModule>('home-summary-workbench.tsx')

    const fetchMock = vi.fn(async () =>
      jsonResponse(200, {
        unrepliedInquiries: 3,
        postsToConfirm: null,
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const scope = model.buildHomeWorkspaceScope({ rawTenantId: TENANT_UUID, rawUserId: USER_UUID })
    await mountWithIntl('zh-CN', h(HomeSummaryWorkbench, { locale: 'zh-CN', workspaceScope: scope, autoFetch: true }))
    await flushAsyncWork()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const unrepliedBadge = host.querySelector<HTMLElement>('[data-todo-count="unrepliedInquiries"]')
    expect(unrepliedBadge?.getAttribute('data-metric-status')).toBe('ready')
    expect(unrepliedBadge?.textContent?.trim()).toBe('3')

    for (const unconnectedKey of ['postsToConfirm', 'factsToConfirm', 'qaFailures', 'expiring'] as const) {
      const badge = host.querySelector<HTMLElement>(`[data-todo-count="${unconnectedKey}"]`)
      const card = host.querySelector<HTMLElement>(`[data-todo-card="${unconnectedKey}"]`)
      expect(badge?.getAttribute('data-metric-status')).toBe('unconnected')
      expect(badge?.textContent?.trim()).toBe('待接入')
      expect(badge?.textContent?.trim()).not.toBe('0')
      expect(card?.textContent ?? '').toContain('待接入')
      expect(card?.textContent ?? '').not.toContain('0')
    }

    await mountWithIntl('en', h(HomeSummaryWorkbench, { locale: 'en', workspaceScope: scope, autoFetch: true }))
    await flushAsyncWork()
    const enPostsBadge = host.querySelector<HTMLElement>('[data-todo-count="postsToConfirm"]')
    expect(enPostsBadge?.getAttribute('data-metric-status')).toBe('unconnected')
    expect(enPostsBadge?.textContent?.trim()).toBe('Not connected')
    expect(enPostsBadge?.textContent?.trim()).not.toBe('0')
  })

  it('4. 五类实时待办计数随不同 mock 响应动态变化而非写死常量，且显式真实数值 0 与 null 严格区分', async () => {
    const model = await loadRouteModule<HomeSummaryModelModule>('home-summary-model.ts')
    const { HomeSummaryWorkbench } = await loadRouteModule<HomeSummaryWorkbenchModule>('home-summary-workbench.tsx')

    let wave = 1
    const fetchMock = vi.fn(async () => {
      if (wave === 1) {
        return jsonResponse(200, {
          todos: {
            unrepliedInquiries: 7,
            factsToConfirm: 12,
            postsToConfirm: 0,
            qaFailures: 4,
            expiring: 9,
          },
        })
      }
      return jsonResponse(200, {
        todos: {
          unrepliedInquiries: 23,
          factsToConfirm: null,
          postsToConfirm: 6,
          qaFailures: 0,
          expiring: 15,
        },
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    const scope = model.buildHomeWorkspaceScope({ rawTenantId: TENANT_UUID, rawUserId: USER_UUID })
    await mountWithIntl('zh-CN', h(HomeSummaryWorkbench, { locale: 'zh-CN', workspaceScope: scope, autoFetch: true }))
    await flushAsyncWork()

    expect(host.querySelector('[data-todo-count="unrepliedInquiries"]')?.textContent?.trim()).toBe('7')
    expect(host.querySelector('[data-todo-count="factsToConfirm"]')?.textContent?.trim()).toBe('12')
    expect(host.querySelector('[data-todo-count="postsToConfirm"]')?.textContent?.trim()).toBe('0')
    expect(host.querySelector('[data-todo-count="qaFailures"]')?.textContent?.trim()).toBe('4')
    expect(host.querySelector('[data-todo-count="expiring"]')?.textContent?.trim()).toBe('9')

    wave = 2
    const refreshBtn = host.querySelector<HTMLButtonElement>('button[data-action="refresh-summary"]')
    expect(refreshBtn).not.toBeNull()
    await act(async () => {
      refreshBtn?.click()
    })
    await flushAsyncWork()

    expect(host.querySelector('[data-todo-count="unrepliedInquiries"]')?.textContent?.trim()).toBe('23')
    expect(host.querySelector('[data-todo-count="factsToConfirm"]')?.textContent?.trim()).toBe('待接入')
    expect(host.querySelector('[data-todo-count="postsToConfirm"]')?.textContent?.trim()).toBe('6')
    expect(host.querySelector('[data-todo-count="qaFailures"]')?.textContent?.trim()).toBe('0')
    expect(host.querySelector('[data-todo-count="expiring"]')?.textContent?.trim()).toBe('15')
  })

  it('5. 五类待办卡片点击精确跳转带筛选参数的列表路由，且全部交互链接与按钮满足 min-h-11（>=44px）', async () => {
    const model = await loadRouteModule<HomeSummaryModelModule>('home-summary-model.ts')
    const { HomeSummaryWorkbench } = await loadRouteModule<HomeSummaryWorkbenchModule>('home-summary-workbench.tsx')

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(200, {
          unrepliedInquiries: 2,
          factsToConfirm: 5,
          postsToConfirm: null,
          qaFailures: 1,
          expiring: 3,
        }),
      ),
    )

    const scope = model.buildHomeWorkspaceScope({ rawTenantId: TENANT_UUID, rawUserId: USER_UUID })
    await mountWithIntl('zh-CN', h(HomeSummaryWorkbench, { locale: 'zh-CN', workspaceScope: scope, autoFetch: true }))
    await flushAsyncWork()

    const expectedRoutes: Readonly<Record<TodoCategoryKey, string>> = {
      unrepliedInquiries: '/inquiries?status=unreplied',
      factsToConfirm: '/facts?status=candidate',
      postsToConfirm: '/marketing?status=pending',
      qaFailures: '/site/releases?status=qa_failed',
      expiring: '/settings?filter=expiring',
    }

    for (const [key, expectedHref] of Object.entries(expectedRoutes) as [TodoCategoryKey, string][]) {
      const link = host.querySelector<HTMLAnchorElement>(`a[data-todo-link="${key}"]`)
      expect(link, `缺少 ${key} 跳转链接`).not.toBeNull()
      expect(link?.getAttribute('href')).toBe(expectedHref)
      expect(link?.className).toContain('min-h-11')
    }

    const interactiveControls = host.querySelectorAll<HTMLElement>('a, button')
    expect(interactiveControls.length).toBeGreaterThanOrEqual(6)
    for (const el of interactiveControls) {
      expect(el.className, `交互元素缺少 min-h-11: ${el.outerHTML}`).toContain('min-h-11')
    }
  })

  it('6. 四张近 7 天经营统计卡（询盘总量、询盘转化率、发出报价数、独立访客数）动态数值与 null 诚实显示“待接入”', async () => {
    const model = await loadRouteModule<HomeSummaryModelModule>('home-summary-model.ts')
    const { HomeSummaryWorkbench } = await loadRouteModule<HomeSummaryWorkbenchModule>('home-summary-workbench.tsx')

    let allNullMode = false
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        if (allNullMode) {
          return jsonResponse(200, {
            stats: {
              inquiriesTotal: null,
              conversionRate: null,
              quotesSent: null,
              uniqueVisitors: null,
            },
          })
        }
        return jsonResponse(200, {
          stats: {
            inquiriesTotal: 38,
            conversionRate: 18.5,
            quotesSent: 11,
            uniqueVisitors: null,
          },
        })
      }),
    )

    const scope = model.buildHomeWorkspaceScope({ rawTenantId: TENANT_UUID, rawUserId: USER_UUID })
    await mountWithIntl('zh-CN', h(HomeSummaryWorkbench, { locale: 'zh-CN', workspaceScope: scope, autoFetch: true }))
    await flushAsyncWork()

    expect(host.querySelector('[data-stat-value="inquiriesTotal"]')?.textContent?.trim()).toBe('38')
    expect(host.querySelector('[data-stat-value="conversionRate"]')?.textContent?.trim()).toBe('18.5%')
    expect(host.querySelector('[data-stat-value="quotesSent"]')?.textContent?.trim()).toBe('11')

    const visitorsValue = host.querySelector<HTMLElement>('[data-stat-value="uniqueVisitors"]')
    const visitorsCard = host.querySelector<HTMLElement>('[data-stat-card="uniqueVisitors"]')
    expect(visitorsValue?.getAttribute('data-metric-status')).toBe('unconnected')
    expect(visitorsValue?.textContent?.trim()).toBe('待接入')
    expect(visitorsCard?.textContent ?? '').not.toContain('0')

    allNullMode = true
    const refreshBtn = host.querySelector<HTMLButtonElement>('button[data-action="refresh-summary"]')
    await act(async () => {
      refreshBtn?.click()
    })
    await flushAsyncWork()

    for (const statKey of ['inquiriesTotal', 'conversionRate', 'quotesSent', 'uniqueVisitors'] as const) {
      const valEl = host.querySelector<HTMLElement>(`[data-stat-value="${statKey}"]`)
      const cardEl = host.querySelector<HTMLElement>(`[data-stat-card="${statKey}"]`)
      expect(valEl?.getAttribute('data-metric-status')).toBe('unconnected')
      expect(valEl?.textContent?.trim()).toBe('待接入')
      expect(cardEl?.textContent ?? '').not.toContain('0')
    }
  })

  it('7. 初始加载态展示无障碍骨架屏（aria-busy="true"、motion-reduce:animate-none），响应前不伪造任何 0 值', async () => {
    const model = await loadRouteModule<HomeSummaryModelModule>('home-summary-model.ts')
    const { HomeSummaryWorkbench } = await loadRouteModule<HomeSummaryWorkbenchModule>('home-summary-workbench.tsx')

    let resolveFetch: ((res: Response) => void) | undefined
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            resolveFetch = resolve
          }),
      ),
    )

    const scope = model.buildHomeWorkspaceScope({ rawTenantId: TENANT_UUID, rawUserId: USER_UUID })
    await mountWithIntl('zh-CN', h(HomeSummaryWorkbench, { locale: 'zh-CN', workspaceScope: scope, autoFetch: true }))

    const loadingRegion = host.querySelector<HTMLElement>('[data-summary-state="loading"]')
    expect(loadingRegion).not.toBeNull()
    expect(loadingRegion?.getAttribute('aria-busy')).toBe('true')
    expect(host.innerHTML).toContain('motion-reduce:animate-none')
    expect(host.querySelector('[data-todo-count="unrepliedInquiries"]')).toBeNull()

    await act(async () => {
      resolveFetch?.(jsonResponse(200, { unrepliedInquiries: 4, stats: { inquiriesTotal: 19 } }))
    })
    await flushAsyncWork()

    expect(host.querySelector('[data-summary-state="loading"]')).toBeNull()
    expect(host.querySelector('[data-todo-count="unrepliedInquiries"]')?.textContent?.trim()).toBe('4')
    expect(host.querySelector('[data-stat-value="inquiriesTotal"]')?.textContent?.trim()).toBe('19')
  })

  it('8. 汇总接口返回 500 时渲染 role="alert" 出错卡与一键重试按钮，具备防连点互斥锁且不泄露底层敏感报错', async () => {
    const model = await loadRouteModule<HomeSummaryModelModule>('home-summary-model.ts')
    const { HomeSummaryWorkbench } = await loadRouteModule<HomeSummaryWorkbenchModule>('home-summary-workbench.tsx')

    let attempt = 0
    let resolveRetry: ((res: Response) => void) | undefined
    const fetchMock = vi.fn(() => {
      attempt += 1
      if (attempt === 1) {
        return Promise.resolve(
          jsonResponse(500, {
            error: 'FATAL postgres://merchant_rw:fake-db-secret@10.0.0.12:5432/prod SELECT * FROM inquiries',
            tenantId: TENANT_UUID,
          }),
        )
      }
      return new Promise<Response>((resolve) => {
        resolveRetry = resolve
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    const scope = model.buildHomeWorkspaceScope({ rawTenantId: TENANT_UUID, rawUserId: USER_UUID })
    await mountWithIntl('zh-CN', h(HomeSummaryWorkbench, { locale: 'zh-CN', workspaceScope: scope, autoFetch: true }))
    await flushAsyncWork()

    const alertBox = host.querySelector<HTMLElement>('[role="alert"][data-summary-alert="failed"]')
    expect(alertBox).not.toBeNull()
    const fullText = host.textContent ?? ''
    expect(fullText).not.toContain('postgres://')
    expect(fullText).not.toContain('fake-db-secret')
    expect(fullText).not.toContain('SELECT * FROM inquiries')
    expect(fullText).not.toMatch(RAW_UUID_RE)

    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-retry-target="summary"]')
    expect(retryBtn).not.toBeNull()
    expect(retryBtn?.className).toContain('min-h-11')

    // 同步快速连点 3 次，防连点互斥锁必须保证仅发出 1 次重试请求
    await act(async () => {
      retryBtn?.click()
      retryBtn?.click()
      retryBtn?.click()
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(retryBtn?.disabled).toBe(true)

    await act(async () => {
      resolveRetry?.(
        jsonResponse(200, {
          unrepliedInquiries: 6,
          postsToConfirm: null,
          stats: { inquiriesTotal: 29, conversionRate: 21.4, quotesSent: 8, uniqueVisitors: null },
        }),
      )
    })
    await flushAsyncWork()

    expect(host.querySelector('[data-summary-alert="failed"]')).toBeNull()
    expect(host.querySelector('[data-todo-count="unrepliedInquiries"]')?.textContent?.trim()).toBe('6')
    expect(host.querySelector('[data-todo-count="postsToConfirm"]')?.textContent?.trim()).toBe('待接入')
    expect(host.querySelector('[data-stat-value="inquiriesTotal"]')?.textContent?.trim()).toBe('29')
    expect(host.querySelector('[data-stat-value="conversionRate"]')?.textContent?.trim()).toBe('21.4%')
  })

  it('9. 单卡故障隔离（汇总分项报错与 404 降级分项 500）：故障卡独立渲染 role="alert" 并支持防连点单卡重试，其余正常分项照常显示', async () => {
    const model = await loadRouteModule<HomeSummaryModelModule>('home-summary-model.ts')
    const { HomeSummaryWorkbench } = await loadRouteModule<HomeSummaryWorkbenchModule>('home-summary-workbench.tsx')
    const scope = model.buildHomeWorkspaceScope({ rawTenantId: TENANT_UUID, rawUserId: USER_UUID })

    // 场景 A：汇总接口 200 返回部分分项 500 错误，其余正常分项与未接入分项照常渲染
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(200, {
          unrepliedInquiries: 8,
          factsToConfirm: 4,
          postsToConfirm: null,
          qaFailures: { status: 500, error: 'qa_upstream_500' },
          expiring: 2,
          stats: {
            inquiriesTotal: 42,
            conversionRate: 15,
            quotesSent: { status: 500, error: 'quotes_agg_500' },
            uniqueVisitors: null,
          },
        }),
      ),
    )

    await mountWithIntl('zh-CN', h(HomeSummaryWorkbench, { locale: 'zh-CN', workspaceScope: scope, autoFetch: true }))
    await flushAsyncWork()

    expect(host.querySelector('[data-todo-count="unrepliedInquiries"]')?.textContent?.trim()).toBe('8')
    expect(host.querySelector('[data-todo-count="factsToConfirm"]')?.textContent?.trim()).toBe('4')
    expect(host.querySelector('[data-todo-count="postsToConfirm"]')?.textContent?.trim()).toBe('待接入')
    expect(host.querySelector('[data-todo-count="expiring"]')?.textContent?.trim()).toBe('2')
    expect(host.querySelector('[data-stat-value="inquiriesTotal"]')?.textContent?.trim()).toBe('42')
    expect(host.querySelector('[data-stat-value="conversionRate"]')?.textContent?.trim()).toBe('15%')
    expect(host.querySelector('[data-stat-value="uniqueVisitors"]')?.textContent?.trim()).toBe('待接入')

    expect(host.querySelector('[role="alert"][data-card-alert="qaFailures"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"][data-card-alert="quotesSent"]')).not.toBeNull()

    // 场景 B：汇总接口 404 自动降级到各分项聚合接口，仅 factsToConfirm 分项返回 500，单卡防连点重试仅重拉该故障分项
    let factsCalls = 0
    let resolveFactsRetry: ((res: Response) => void) | undefined
    const fallbackFetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/merchant/home/summary')) {
        return Promise.resolve(jsonResponse(404, { error: 'not_found' }))
      }
      if (url.includes('/api/merchant/inquiries?status=unreplied')) {
        return Promise.resolve(jsonResponse(200, { count: 9 }))
      }
      if (url.includes('/api/merchant/facts?status=candidate')) {
        factsCalls += 1
        if (factsCalls === 1) {
          return Promise.resolve(jsonResponse(500, { error: 'facts_db_timeout' }))
        }
        return new Promise<Response>((resolve) => {
          resolveFactsRetry = resolve
        })
      }
      if (url.includes('/api/merchant/inquiries?window=7d')) {
        return Promise.resolve(jsonResponse(200, { count: 31 }))
      }
      if (url.includes('/api/merchant/quotes?window=7d')) {
        return Promise.resolve(jsonResponse(200, { total: 14 }))
      }
      return Promise.resolve(jsonResponse(501, { error: 'not_implemented' }))
    })
    vi.stubGlobal('fetch', fallbackFetchMock)

    await mountWithIntl(
      'zh-CN',
      h(HomeSummaryWorkbench, {
        key: 'fallback-mode',
        locale: 'zh-CN',
        workspaceScope: scope,
        autoFetch: true,
      }),
    )
    await flushAsyncWork(6)

    expect(host.querySelector('[data-todo-count="unrepliedInquiries"]')?.textContent?.trim()).toBe('9')
    expect(host.querySelector('[data-todo-count="postsToConfirm"]')?.textContent?.trim()).toBe('待接入')
    expect(host.querySelector('[data-stat-value="inquiriesTotal"]')?.textContent?.trim()).toBe('31')
    expect(host.querySelector('[data-stat-value="quotesSent"]')?.textContent?.trim()).toBe('14')
    expect(host.querySelector('[data-stat-value="uniqueVisitors"]')?.textContent?.trim()).toBe('待接入')

    const factsAlert = host.querySelector<HTMLElement>('[role="alert"][data-card-alert="factsToConfirm"]')
    expect(factsAlert).not.toBeNull()
    const factsRetryBtn = host.querySelector<HTMLButtonElement>('button[data-retry-target="factsToConfirm"]')
    expect(factsRetryBtn).not.toBeNull()
    expect(factsRetryBtn?.className).toContain('min-h-11')

    const callsBeforeRetry = fallbackFetchMock.mock.calls.length
    await act(async () => {
      factsRetryBtn?.click()
      factsRetryBtn?.click()
    })
    expect(fallbackFetchMock.mock.calls.length).toBe(callsBeforeRetry + 1)
    expect(factsCalls).toBe(2)

    await act(async () => {
      resolveFactsRetry?.(jsonResponse(200, { count: 5 }))
    })
    await flushAsyncWork()

    expect(host.querySelector('[data-card-alert="factsToConfirm"]')).toBeNull()
    expect(host.querySelector('[data-todo-count="factsToConfirm"]')?.textContent?.trim()).toBe('5')
    expect(host.querySelector('[data-todo-count="unrepliedInquiries"]')?.textContent?.trim()).toBe('9')
  })

  it('10. 36 位 UUID 全量脱敏守卫：模型纯函数与工作台 DOM 绝不泄露原始租户、用户或快照 UUID', async () => {
    const model = await loadRouteModule<HomeSummaryModelModule>('home-summary-model.ts')
    const { HomeSummaryWorkbench } = await loadRouteModule<HomeSummaryWorkbenchModule>('home-summary-workbench.tsx')

    expect(model.containsRawUuid(TENANT_UUID)).toBe(true)
    const shortWs = model.toShortSummaryRef(TENANT_UUID, 'WS')
    expect(shortWs).toMatch(/^WS-[A-Z0-9]{6,12}$/)
    expect(model.containsRawUuid(shortWs)).toBe(false)

    const redacted = model.redactRawUuids(`tenant=${TENANT_UUID} snapshot=${SNAPSHOT_UUID}`, 'REF')
    expect(model.containsRawUuid(redacted)).toBe(false)

    const scope = model.buildHomeWorkspaceScope({ rawTenantId: TENANT_UUID, rawUserId: USER_UUID })
    expect(model.containsRawUuid(JSON.stringify(scope))).toBe(false)

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(200, {
          tenantId: TENANT_UUID,
          snapshotId: SNAPSHOT_UUID,
          updatedAt: '2026-12-17T08:30:00.000Z',
          unrepliedInquiries: 4,
          postsToConfirm: null,
          stats: { inquiriesTotal: 16, conversionRate: null, quotesSent: 3, uniqueVisitors: null },
        }),
      ),
    )

    await mountWithIntl('zh-CN', h(HomeSummaryWorkbench, { locale: 'zh-CN', workspaceScope: scope, autoFetch: true }))
    await flushAsyncWork()

    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
  })

  it('11. 1440px 与 390px 双视口响应式防溢出布局及英文界面零中文字符残留', async () => {
    const model = await loadRouteModule<HomeSummaryModelModule>('home-summary-model.ts')
    const { HomeSummaryWorkbench } = await loadRouteModule<HomeSummaryWorkbenchModule>('home-summary-workbench.tsx')

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(200, {
          unrepliedInquiries: 11,
          factsToConfirm: 2,
          postsToConfirm: null,
          qaFailures: 0,
          expiring: 1,
          stats: { inquiriesTotal: 54, conversionRate: 22.5, quotesSent: 17, uniqueVisitors: null },
        }),
      ),
    )

    const scope = model.buildHomeWorkspaceScope({ rawTenantId: TENANT_UUID, rawUserId: USER_UUID })

    for (const width of [1440, 390] as const) {
      vi.stubGlobal('innerWidth', width)
      await mountWithIntl(
        'en',
        h(HomeSummaryWorkbench, {
          key: `vp-${width}`,
          locale: 'en',
          workspaceScope: scope,
          autoFetch: true,
        }),
      )
      await flushAsyncWork()

      const rootContainer = host.querySelector<HTMLElement>('[data-workbench="home-summary"]')
      expect(rootContainer).not.toBeNull()
      expect(rootContainer?.className).toContain('min-w-0')
      expect(rootContainer?.className).toContain('overflow-x-clip')
      expect(host.innerHTML).not.toMatch(/\bw-\[(?:4\d\d|[5-9]\d\d|\d{4,})px\]/)
      expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    }
  })

  it('12. RSC page.tsx（含 requireSession / LocalDemoNotice 守卫）与 loading.tsx / error.tsx 路由边界完整合规', async () => {
    const pageMod = await loadRouteModule<{ default: () => Promise<ReactElement> }>('page.tsx')
    const loadingMod = await loadRouteModule<{ default: ComponentType }>('loading.tsx')
    const errorMod = await loadRouteModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')

    // 12a. 未开通本地演示会话 -> 温和展示 LocalDemoNotice，无 role="alert"
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const demoTree = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    await mountWithIntl('zh-CN', demoTree)
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(host.querySelector('a[href="/onboarding"]')).not.toBeNull()
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    // 12b. 正常租户会话 -> 渲染 AppShell + HomeSummaryWorkbench，零原始 UUID 泄露
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(200, { unrepliedInquiries: 3, postsToConfirm: null })),
    )
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(false)
    const normalTree = await pageMod.default()
    await mountWithIntl('zh-CN', normalTree)
    await flushAsyncWork()
    expect(host.querySelector('[data-workbench="home-summary"]')).not.toBeNull()
    expect(host.querySelector('[data-todo-count="unrepliedInquiries"]')?.textContent?.trim()).toBe('3')
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    // 12c. loading.tsx 渲染 aria-busy="true"、motion-reduce:animate-none 且不重复渲染 <main>
    await mountWithIntl('zh-CN', h(loadingMod.default))
    const loadingEl = host.querySelector<HTMLElement>('[data-route-state="loading"]')
    expect(loadingEl).not.toBeNull()
    expect(loadingEl?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')

    // 12d. error.tsx 渲染 role="alert"、>=44px 重试按钮调用 reset()、返回首页链接且不泄露底层敏感堆栈
    const reset = vi.fn()
    const leakyErr = Object.assign(new Error('FATAL postgres://secret:pw@internal/db'), {
      digest: 'SUM_ERR_2026',
      stack: 'Error: secret\n    at /internal/secret.ts:10:2',
    })
    await mountWithIntl('zh-CN', h(errorMod.default, { error: leakyErr, reset }))
    expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
    expect(host.querySelector('main')).toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toContain('postgres://')
    expect(host.textContent ?? '').not.toContain('/internal/secret.ts')

    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn).not.toBeNull()
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => {
      retryBtn?.click()
    })
    expect(reset).toHaveBeenCalledTimes(1)

    const homeLink = host.querySelector<HTMLAnchorElement>('a[data-route-action="home"]')
    expect(homeLink?.getAttribute('href')).toBe('/')
    expect(homeLink?.className).toContain('min-h-11')
  })
})
