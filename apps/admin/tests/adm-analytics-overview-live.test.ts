// @vitest-environment happy-dom
// ADM-ANALYTICS-OVERVIEW-LIVE（UI-DK-16 / P1）独立验收测试（J2-03 TDD 先红后锁再绿）：
// 1. /analytics/performance 会话守卫（requireSession 未登录重定向 /login 零 fetch）、AppShell 壳层、?period= URL 初始化、loading.tsx 与 error.tsx；
// 2. GET /api/analytics/pageviews 与 GET /api/analytics/top-products（严禁携带查询参数、cache: 'no-store'、离开页面自动 abort）；
// 3. G1-05/06 诚实口径：7d / 14d / 30d 时间窗切片、64 位 BigInt 求和、最新观测日、N 已记录日 / M 无记录日（绝不补 0，保留显式 '0' 记录，空窗口显示 —）；
// 4. Top 10 商品访问排行：#1..#10 排名、精确浏览量、Progress 占比条，彻底剥离原始 36 位 UUID（textContent 与 innerHTML 零 36 位 UUID 泄漏）；
// 5. 单卡故障隔离（401 / 403 / 503 / 非法响应体）：单接口失败绝不拖垮另一面板，单面板重试按钮仅重发失败接口并原地恢复；
// 6. 桌面转化漏斗与跨页导航（/analytics、/analytics/weekly、/inquiries、/products）+ 未接入外部广告/归因渠道诚实 role="note" 说明；
// 7. Tokens v2 零硬编码色值（零 hex/rgb/hsl）、RSC 纯模型无 'use client'、全交互控件 min-h-11、zh-CN/en 100% 键对称且英文零中文残留。
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES, negotiateAdminLocale } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShell } from '@/components/app-shell'
import { completeEmailLogin, endSession, SESSION_COOKIE, startEmailLogin } from '@/server/auth'

const jar = vi.hoisted(() => new Map<string, string>())
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
  headers: async () => new Headers(),
}))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => negotiateAdminLocale(jar.get('locale'), null),
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) => {
    const locale = negotiateAdminLocale(jar.get('locale'), null)
    return createTranslator({ locale, messages: MESSAGES[locale], namespace })
  },
}))

const here = dirname(fileURLToPath(import.meta.url))
const adminAppDir = join(here, '../src/app')
const perfDir = join(adminAppDir, 'analytics/performance')
const fetcher = vi.fn<typeof fetch>()

const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const CJK_OR_FULLWIDTH_RE = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/

const SAMPLE_PRODUCT_UUIDS = [
  'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
  'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e',
  'c3d4e5f6-a7b8-4c9d-8e1f-2a3b4c5d6e7f',
  'd4e5f6a7-b8c9-4d0e-9f2a-3b4c5d6e7f80',
  'e5f6a7b8-c9d0-4e1f-8a3b-4c5d6e7f8091',
  'f6a7b8c9-d0e1-4f2a-9b4c-5d6e7f8091a2',
  '17b8c9d0-e1f2-4a3b-8c5d-6e7f8091a2b3',
  '28c9d0e1-f2a3-4b4c-9d6e-7f8091a2b3c4',
  '39d0e1f2-a3b4-4c5d-8e7f-8091a2b3c4d5',
  '4ae1f2a3-b4c5-4d6e-9f80-91a2b3c4d5e6',
] as const

let session: string
let container: HTMLDivElement
let root: Root

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('DATABASE_URL', '')
  const challenge = await startEmailLogin('analytics-performance@example.test')
  const signed = await completeEmailLogin(challenge.challengeId, challenge.devCode ?? '')
  if (!signed) throw new Error('Failed to create local test session')
  session = signed.token
})

beforeEach(() => {
  jar.set(SESSION_COOKIE, session)
  jar.set('locale', 'zh-CN')
  window.history.replaceState(null, '', '/analytics/performance')
  fetcher.mockReset().mockRejectedValue(new Error('unexpected fetch'))
  vi.stubGlobal('fetch', fetcher)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  jar.clear()
  vi.unstubAllGlobals()
})

afterAll(async () => {
  await endSession(session)
  vi.unstubAllEnvs()
})

async function renderWithIntl(children: ReactNode, locale: EnabledAdminLocale = 'zh-CN') {
  jar.set('locale', locale)
  await act(async () => {
    root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children }))
  })
}

function get<T extends HTMLElement>(selector: string, scope: ParentNode = container): T {
  const el = scope.querySelector<T>(selector)
  if (!el) throw new Error(`Expected element matching ${selector}`)
  return el
}

function flattenStrings(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') out[key] = v
    else if (v && typeof v === 'object') Object.assign(out, flattenStrings(v, key))
  }
  return out
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

describe('ADM-ANALYTICS-OVERVIEW-LIVE · 1. 路由级会话守卫、AppShell 挂载、加载与错误边界', () => {
  it('未登录访问 /analytics/performance 由真实会话守卫重定向至 /login，不触发任何 fetch', async () => {
    jar.delete(SESSION_COOKIE)
    const { default: AnalyticsPerformancePage } = await import('@/app/analytics/performance/page')
    await expect(AnalyticsPerformancePage({ searchParams: Promise.resolve({}) })).rejects.toMatchObject({
      digest: expect.stringContaining(';/login;'),
    })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('已登录访问 /analytics/performance 挂载 AppShell、支持 ?period=14d 初始化与跨页导航入口（min-h-11）', async () => {
    fetcher.mockImplementation(async (input, init) => {
      const req = input instanceof Request ? input : null
      const url = new URL(req?.url ?? String(input), location.href)
      expect(init?.cache ?? req?.cache).toBe('no-store')
      expect(url.search).toBe('')
      if (url.pathname === '/api/analytics/pageviews') return Response.json({ items: [] })
      if (url.pathname === '/api/analytics/top-products') return Response.json({ products: [] })
      throw new Error(`Unexpected path: ${url.pathname}`)
    })

    const { default: AnalyticsPerformancePage } = await import('@/app/analytics/performance/page')
    const element = (await AnalyticsPerformancePage({
      searchParams: Promise.resolve({ period: '14d' }),
    })) as ReactElement<Parameters<typeof AppShell>[0]>
    expect(element.type).toBe(AppShell)
    expect(element.props.current).toBe('/analytics/performance')

    const shellChildren = await AppShell(element.props)
    await renderWithIntl(shellChildren, 'zh-CN')

    const main = get('main#main')
    expect(main.querySelectorAll('h1').length).toBe(1)
    const analyticsLink = get<HTMLAnchorElement>('a[href="/analytics"]', main)
    const weeklyLink = get<HTMLAnchorElement>('a[href="/analytics/weekly"]', main)
    expect(analyticsLink.className).toContain('min-h-11')
    expect(weeklyLink.className).toContain('min-h-11')
    expect(get('[data-perf-period="14d"]', main).getAttribute('aria-pressed')).toBe('true')
  })

  it('loading.tsx 与 error.tsx 遵循无障碍语义、不重复渲染 <main>、不泄漏内部堆栈并支持 reset 重试', async () => {
    const { default: AnalyticsPerformanceLoading } = await import('@/app/analytics/performance/loading')
    const loadingNode = await AnalyticsPerformanceLoading()
    await renderWithIntl(loadingNode, 'zh-CN')
    const loadingSection = get('[data-route-state="loading"]')
    expect(loadingSection.getAttribute('aria-busy')).toBe('true')
    expect(container.querySelector('progress')).toBeTruthy()
    expect(container.innerHTML).toContain('motion-reduce:animate-none')
    expect(container.querySelector('main')).toBeNull()

    const { default: AnalyticsPerformanceError } = await import('@/app/analytics/performance/error')
    const reset = vi.fn()
    const leakyError = Object.assign(new Error('postgres://secret-user:secret-pass@db.internal/analytics'), {
      digest: 'PERF_ERR_2026',
      stack: 'Error: secret-stack-canary\n    at /srv/internal/analytics.ts:19:4',
    })
    await renderWithIntl(h(AnalyticsPerformanceError, { error: leakyError, reset }), 'en')

    expect(get('[data-route-state="error"]')).toBeTruthy()
    expect(container.querySelector('main')).toBeNull()
    const alert = get('[role="alert"]')
    expect(alert.textContent).not.toContain('postgres://')
    expect(alert.textContent).not.toContain('secret-stack-canary')
    expect(alert.textContent).toContain('PERF_ERR_2026')
    expect(container.textContent).not.toMatch(CJK_OR_FULLWIDTH_RE)

    const retryBtn = get<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => retryBtn.click())
    expect(reset).toHaveBeenCalledTimes(1)

    const backLink = get<HTMLAnchorElement>('a[href="/analytics"]')
    expect(backLink.className).toContain('min-h-11')
  })
})

describe('ADM-ANALYTICS-OVERVIEW-LIVE · 2. G1-05/06 每日浏览量真接口、时间窗切片与绝不补零守卫', () => {
  it('纯模型与工作台：7d/14d/30d 准确区分已记录天数与无记录天数，保留 64 位精度与显式 0，绝不向缺失日期补 0', async () => {
    const { normalizePerformancePeriod, summarizePageviewWindow } = await import('@/app/analytics/performance/performance-analytics-model')
    expect(normalizePerformancePeriod('7d')).toBe('7d')
    expect(normalizePerformancePeriod('14d')).toBe('14d')
    expect(normalizePerformancePeriod('30d')).toBe('30d')
    expect(normalizePerformancePeriod('invalid')).toBe('30d')

    const sampleItems = [
      { day: '2026-12-14', pageviews: '9007199254740993' },
      { day: '2026-12-13', pageviews: '0' },
      { day: '2026-12-05', pageviews: '7' },
      { day: '2026-11-20', pageviews: '100' },
    ]
    const s30 = summarizePageviewWindow(sampleItems, '30d', '2026-12-15')
    expect(s30.observedDays).toBe(4)
    expect(s30.unrecordedDays).toBe(26)
    expect(s30.observedSum).toBe('9007199254741100')
    expect(s30.latestObserved).toEqual({ day: '2026-12-14', pageviews: '9007199254740993' })

    const s14 = summarizePageviewWindow(sampleItems, '14d', '2026-12-15')
    expect(s14.observedDays).toBe(3)
    expect(s14.unrecordedDays).toBe(11)
    expect(s14.observedSum).toBe('9007199254741000')

    const s7 = summarizePageviewWindow(sampleItems, '7d', '2026-12-15')
    expect(s7.observedDays).toBe(2)
    expect(s7.unrecordedDays).toBe(5)
    expect(s7.observedSum).toBe('9007199254740993')

    let resolvePageviews!: (res: Response) => void
    let resolveProducts!: (res: Response) => void

    fetcher.mockImplementation((input, init) => {
      const req = input instanceof Request ? input : null
      const url = new URL(req?.url ?? String(input), location.href)
      expect(init?.cache ?? req?.cache).toBe('no-store')
      expect(url.search).toBe('')
      if (url.pathname === '/api/analytics/pageviews') {
        return new Promise<Response>((resolve) => {
          resolvePageviews = resolve
        })
      }
      if (url.pathname === '/api/analytics/top-products') {
        return new Promise<Response>((resolve) => {
          resolveProducts = resolve
        })
      }
      return Promise.reject(new Error(`Unexpected URL: ${url.href}`))
    })

    const { PerformanceAnalyticsWorkbench } = await import('@/app/analytics/performance/performance-analytics-workbench')
    await renderWithIntl(
      h(PerformanceAnalyticsWorkbench, {
        locale: 'zh-CN',
        initialPeriod: '30d',
        referenceUtcDay: '2026-12-15',
      }),
      'zh-CN',
    )

    const pvModule = get('[data-perf-module="pageviews"]')
    const tpModule = get('[data-perf-module="top-products"]')
    expect(pvModule.querySelector('[aria-busy="true"]')).toBeTruthy()
    expect(tpModule.querySelector('[aria-busy="true"]')).toBeTruthy()

    await act(async () => {
      resolvePageviews(Response.json({ items: sampleItems }))
      resolveProducts(Response.json({ products: [] }))
    })

    expect(get('[data-perf-metric="observed-sum"]', pvModule).textContent).toContain('9007199254741100')
    expect(get('[data-perf-metric="observed-days"]', pvModule).textContent).toBe('4')
    expect(get('[data-perf-metric="unrecorded-days"]', pvModule).textContent).toBe('26')
    expect(get('[data-perf-metric="latest-observed"]', pvModule).textContent).toContain('9007199254740993')
    expect(get('[data-perf-latest-day]', pvModule).textContent).toContain('2026-12-14')
    expect(get('[data-perf-coverage-note]', pvModule).getAttribute('role')).toBe('note')

    // 仅渲染真实已记录的 4 个 UTC 日，绝不伪造其余 26 个无记录日期为 0
    expect(pvModule.querySelectorAll('[data-perf-bar]').length).toBe(4)
    const rows30 = Array.from(pvModule.querySelectorAll('table[data-perf-table="pageviews"] tbody tr'), (tr) => [
      tr.querySelector('th[scope="row"]')?.textContent?.trim(),
      tr.querySelector('td')?.textContent?.trim(),
    ])
    expect(rows30).toEqual([
      ['2026-12-14', '9007199254740993'],
      ['2026-12-13', '0'],
      ['2026-12-05', '7'],
      ['2026-11-20', '100'],
    ])

    // 切换 14d 与 7d：更新 URL ?period=，不重新发请求、不带查询参数请求 top-products 或 pageviews
    const callsBefore = fetcher.mock.calls.length
    await act(async () => get<HTMLButtonElement>('[data-perf-period="14d"]', pvModule).click())
    expect(fetcher.mock.calls.length).toBe(callsBefore)
    expect(location.search).toContain('period=14d')
    expect(get('[data-perf-metric="observed-sum"]', pvModule).textContent).toContain('9007199254741000')
    expect(get('[data-perf-metric="observed-days"]', pvModule).textContent).toBe('3')
    expect(get('[data-perf-metric="unrecorded-days"]', pvModule).textContent).toBe('11')
    expect(pvModule.querySelectorAll('table[data-perf-table="pageviews"] tbody tr').length).toBe(3)

    await act(async () => get<HTMLButtonElement>('[data-perf-period="7d"]', pvModule).click())
    expect(fetcher.mock.calls.length).toBe(callsBefore)
    expect(location.search).toContain('period=7d')
    expect(get('[data-perf-metric="observed-sum"]', pvModule).textContent).toContain('9007199254740993')
    expect(get('[data-perf-metric="observed-days"]', pvModule).textContent).toBe('2')
    expect(get('[data-perf-metric="unrecorded-days"]', pvModule).textContent).toBe('5')
    expect(pvModule.querySelectorAll('table[data-perf-table="pageviews"] tbody tr').length).toBe(2)
  })

  it('空时间窗与全量空响应显示 — 与诚实无记录计数，绝不伪造 0 浏览量或 0% 转化率，离开页面自动 abort', async () => {
    fetcher.mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href)
      if (url.pathname === '/api/analytics/pageviews') {
        return Response.json({ items: [{ day: '2026-11-20', pageviews: '42' }] })
      }
      if (url.pathname === '/api/analytics/top-products') {
        return Response.json({ products: [] })
      }
      throw new Error(`Unexpected path: ${url.pathname}`)
    })

    const { PerformanceAnalyticsWorkbench } = await import('@/app/analytics/performance/performance-analytics-workbench')
    await renderWithIntl(
      h(PerformanceAnalyticsWorkbench, {
        locale: 'en',
        initialPeriod: '7d',
        referenceUtcDay: '2026-12-15',
      }),
      'en',
    )

    const pvModule = get('[data-perf-module="pageviews"]')
    expect(get('[data-perf-metric="observed-sum"]', pvModule).textContent).toBe('—')
    expect(get('[data-perf-metric="observed-days"]', pvModule).textContent).toBe('0')
    expect(get('[data-perf-metric="unrecorded-days"]', pvModule).textContent).toBe('7')
    expect(get('[data-perf-metric="latest-observed"]', pvModule).textContent).toBe('—')
    expect(pvModule.querySelector('table[data-perf-table="pageviews"]')).toBeNull()
    expect(pvModule.textContent).not.toContain('0%')

    // 验证卸载时在途请求全部 abort
    const signals: AbortSignal[] = []
    fetcher.mockImplementation((_input, init) => {
      if (init?.signal) signals.push(init.signal)
      return new Promise<Response>(() => {})
    })
    await renderWithIntl(h(PerformanceAnalyticsWorkbench, { locale: 'en', key: 'abort-check' }), 'en')
    expect(signals.length).toBe(2)
    expect(signals.every((s) => !s.aborted)).toBe(true)
    await act(async () => root.render(null))
    expect(signals.every((s) => s.aborted)).toBe(true)
  })
})

describe('ADM-ANALYTICS-OVERVIEW-LIVE · 3. Top 10 商品排行、Progress 占比条与零 36 位 UUID 泄漏', () => {
  it('GET /api/analytics/top-products 零查询参数请求，渲染 #1..#10 排名、占比条，且 DOM textContent/innerHTML 零原始 UUID 泄漏', async () => {
    const top10Payload = SAMPLE_PRODUCT_UUIDS.map((productId, idx) => ({
      productId,
      views: String((10 - idx) * 20),
    }))

    fetcher.mockImplementation(async (input, init) => {
      const req = input instanceof Request ? input : null
      const url = new URL(req?.url ?? String(input), location.href)
      expect(url.search).toBe('')
      expect(init?.cache ?? req?.cache).toBe('no-store')
      if (url.pathname === '/api/analytics/pageviews') {
        return Response.json({ items: [{ day: '2026-12-14', pageviews: '1500' }] })
      }
      if (url.pathname === '/api/analytics/top-products') {
        return Response.json({ products: top10Payload })
      }
      throw new Error(`Unexpected path: ${url.pathname}`)
    })

    const { PerformanceAnalyticsWorkbench } = await import('@/app/analytics/performance/performance-analytics-workbench')
    await renderWithIntl(
      h(PerformanceAnalyticsWorkbench, {
        locale: 'en',
        initialPeriod: '30d',
        referenceUtcDay: '2026-12-15',
      }),
      'en',
    )

    const tpModule = get('[data-perf-module="top-products"]')
    const table = get<HTMLTableElement>('table[data-perf-table="top-products"]', tpModule)
    const rows = Array.from(table.querySelectorAll('tbody tr'))
    expect(rows.length).toBe(10)

    expect(rows[0]?.querySelector('[data-col="rank"]')?.textContent?.trim()).toBe('#1')
    expect(rows[9]?.querySelector('[data-col="rank"]')?.textContent?.trim()).toBe('#10')
    expect(rows[0]?.querySelector('[data-col="views"]')?.textContent?.trim()).toBe('200')
    expect(rows[9]?.querySelector('[data-col="views"]')?.textContent?.trim()).toBe('20')

    // 每一行均挂载 Tokens v2 Progress 占比条
    expect(table.querySelectorAll('[data-col="share"] [data-slot="progress"]').length).toBe(10)

    // 保留可辨识短码（如末 6 位大写十六进制 3B4C5D），但整个渲染 DOM 的 textContent 与 innerHTML 绝不出现任何 36 位 UUID
    expect(rows[0]?.querySelector('th[scope="row"]')?.textContent).toContain('3B4C5D')
    expect(container.textContent).not.toMatch(RAW_UUID_RE)
    expect(container.innerHTML).not.toMatch(RAW_UUID_RE)
  })
})

describe('ADM-ANALYTICS-OVERVIEW-LIVE · 4. 单卡故障隔离（401 / 403 / 503 / 畸形载荷）与独立重试 + 桌面转化漏斗', () => {
  it('top-products 503 失败不拖垮 pageviews，点击单面板重试仅重发 top-products 并恢复；反之 pageviews 403 亦独立隔离与重试', async () => {
    let pvCalls = 0
    let tpCalls = 0
    let pvMode: 'ok' | '403' = 'ok'
    let tpMode: '503' | 'ok' = '503'

    fetcher.mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href)
      expect(url.search).toBe('')
      if (url.pathname === '/api/analytics/pageviews') {
        pvCalls += 1
        if (pvMode === '403') {
          return Response.json({ code: 'forbidden', detail: 'secret-owner-check-canary' }, { status: 403 })
        }
        return Response.json({ items: [{ day: '2026-12-14', pageviews: '320' }] })
      }
      if (url.pathname === '/api/analytics/top-products') {
        tpCalls += 1
        if (tpMode === '503') {
          return Response.json({ code: 'external_unavailable', detail: 'secret-pg-pool-canary' }, { status: 503 })
        }
        return Response.json({ products: [{ productId: SAMPLE_PRODUCT_UUIDS[0], views: '95' }] })
      }
      throw new Error(`Unexpected path: ${url.pathname}`)
    })

    const { PerformanceAnalyticsWorkbench } = await import('@/app/analytics/performance/performance-analytics-workbench')
    await renderWithIntl(
      h(PerformanceAnalyticsWorkbench, {
        locale: 'zh-CN',
        initialPeriod: '30d',
        referenceUtcDay: '2026-12-15',
      }),
      'zh-CN',
    )

    const pvModule = get('[data-perf-module="pageviews"]')
    const tpModule = get('[data-perf-module="top-products"]')

    // top-products 503 报错但绝不泄漏内部 detail，pageviews 依然完整展示 320
    expect(get('[data-perf-metric="observed-sum"]', pvModule).textContent).toContain('320')
    expect(get('[role="alert"]', tpModule)).toBeTruthy()
    expect(container.innerHTML).not.toContain('secret-pg-pool-canary')

    // 点击 top-products 重试：仅重发 top-products（pvCalls 保持 1，tpCalls 变为 2）
    tpMode = 'ok'
    const tpRetry = get<HTMLButtonElement>('button[data-perf-retry="top-products"]', tpModule)
    expect(tpRetry.className).toContain('min-h-11')
    await act(async () => tpRetry.click())
    expect(pvCalls).toBe(1)
    expect(tpCalls).toBe(2)
    expect(tpModule.querySelector('[role="alert"]')).toBeNull()
    expect(get('table[data-perf-table="top-products"]', tpModule).textContent).toContain('95')
    expect(container.innerHTML).not.toMatch(RAW_UUID_RE)

    // 反向场景：pageviews 403 owner-only 失败（不渲染 /login 链接）而 top-products 正常，且支持单面板重试恢复
    pvMode = '403'
    await renderWithIntl(
      h(PerformanceAnalyticsWorkbench, {
        key: 'reverse-isolation',
        locale: 'zh-CN',
        initialPeriod: '30d',
        referenceUtcDay: '2026-12-15',
      }),
      'zh-CN',
    )
    const pvModule2 = get('[data-perf-module="pageviews"]')
    const tpModule2 = get('[data-perf-module="top-products"]')
    expect(get('[role="alert"]', pvModule2)).toBeTruthy()
    expect(pvModule2.querySelector('a[href="/login"]')).toBeNull()
    expect(container.innerHTML).not.toContain('secret-owner-check-canary')
    expect(get('table[data-perf-table="top-products"]', tpModule2).textContent).toContain('95')

    const tpCallsBeforePvRetry = tpCalls
    pvMode = 'ok'
    const pvRetry = get<HTMLButtonElement>('button[data-perf-retry="pageviews"]', pvModule2)
    expect(pvRetry.className).toContain('min-h-11')
    await act(async () => pvRetry.click())
    expect(tpCalls).toBe(tpCallsBeforePvRetry)
    expect(pvModule2.querySelector('[role="alert"]')).toBeNull()
    expect(get('[data-perf-metric="observed-sum"]', pvModule2).textContent).toContain('320')
  })

  it('401 提供 /login 重新登录入口，畸形 JSON 载荷失败关闭，桌面转化漏斗提供诚实 role="note" 与全套跨页深链', async () => {
    fetcher.mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href)
      if (url.pathname === '/api/analytics/pageviews') {
        return Response.json({ code: 'unauthenticated' }, { status: 401 })
      }
      if (url.pathname === '/api/analytics/top-products') {
        // 非法数值而非十进制字符串 -> schema 拒绝并进入可重试失败态
        return Response.json({ products: [{ productId: 'bad', views: 123 }] })
      }
      throw new Error(`Unexpected path: ${url.pathname}`)
    })

    const { PerformanceAnalyticsWorkbench } = await import('@/app/analytics/performance/performance-analytics-workbench')
    await renderWithIntl(h(PerformanceAnalyticsWorkbench, { locale: 'zh-CN', referenceUtcDay: '2026-12-15' }), 'zh-CN')

    const pvModule = get('[data-perf-module="pageviews"]')
    const tpModule = get('[data-perf-module="top-products"]')
    const funnelModule = get('[data-perf-module="conversion-funnel"]')

    const loginLink = get<HTMLAnchorElement>('a[href="/login"]', pvModule)
    expect(loginLink.className).toContain('min-h-11')
    expect(get('button[data-perf-retry="top-products"]', tpModule)).toBeTruthy()

    // 桌面转化漏斗四阶段、诚实 — 占位（零虚构 0%）与未连接外部广告/归因 role="note"
    expect(funnelModule.querySelectorAll('[data-perf-stage]').length).toBe(4)
    expect(get('[data-perf-stage="buyer-inquiries"]', funnelModule).textContent).toContain('—')
    expect(funnelModule.textContent).not.toContain('0%')

    const attributionNote = get('[data-perf-attribution-notice]', funnelModule)
    expect(attributionNote.getAttribute('role')).toBe('note')

    for (const href of ['/analytics', '/analytics/weekly', '/inquiries', '/products']) {
      const link = get<HTMLAnchorElement>(`a[href="${href}"]`, funnelModule)
      expect(link.className).toContain('min-h-11')
    }
  })
})

describe('ADM-ANALYTICS-OVERVIEW-LIVE · 5. Tokens v2、RSC 纯模型、min-h-11 与中英双语 100% 对称守卫', () => {
  it('performance 目录文件齐备、零硬编码色值、模型无 use client、双语键对称且英文渲染零中文残留', async () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'performance-analytics-model.ts',
      'performance-analytics-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(perfDir, file)), `Missing performance file: ${file}`).toBe(true)
    }

    const modelSrc = readFileSync(join(perfDir, 'performance-analytics-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const codeFiles = readdirSync(perfDir)
      .filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
      .map((f) => join(perfDir, f))

    for (const abs of codeFiles) {
      const code = stripComments(readFileSync(abs, 'utf8'))
      expect(code, `${abs} must not contain hardcoded hex colors`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(code, `${abs} must not contain rgb/hsl color literals`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(code, `${abs} must not contain arbitrary pixel font sizes`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
    }

    const zh = flattenStrings(JSON.parse(readFileSync(join(perfDir, 'messages.zh-CN.json'), 'utf8')))
    const en = flattenStrings(JSON.parse(readFileSync(join(perfDir, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())

    const internalCodeRe = /\b(?:B-007|B-008|UI-DK-16|D16|D47|RD21|RD22|RD29|G1-05|G1-06|G4-04|R3)\b/
    for (const [k, v] of Object.entries(zh)) {
      expect(v.trim(), `zh:${k}`).not.toBe('')
      expect(v, `zh:${k} internal code leak`).not.toMatch(internalCodeRe)
    }
    for (const [k, v] of Object.entries(en)) {
      expect(v.trim(), `en:${k}`).not.toBe('')
      expect(v, `en:${k} CJK/fullwidth leak`).not.toMatch(CJK_OR_FULLWIDTH_RE)
      expect(v, `en:${k} internal code leak`).not.toMatch(internalCodeRe)
    }

    // 英文模式完整渲染：零中文字符、零 36 位 UUID、全交互控件 min-h-11
    fetcher.mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href)
      if (url.pathname === '/api/analytics/pageviews') {
        return Response.json({
          items: [
            { day: '2026-12-14', pageviews: '410' },
            { day: '2026-12-12', pageviews: '190' },
          ],
        })
      }
      if (url.pathname === '/api/analytics/top-products') {
        return Response.json({
          products: [
            { productId: SAMPLE_PRODUCT_UUIDS[0], views: '120' },
            { productId: SAMPLE_PRODUCT_UUIDS[1], views: '80' },
          ],
        })
      }
      throw new Error(`Unexpected path: ${url.pathname}`)
    })

    const { PerformanceAnalyticsWorkbench } = await import('@/app/analytics/performance/performance-analytics-workbench')
    await renderWithIntl(
      h(PerformanceAnalyticsWorkbench, {
        locale: 'en',
        initialPeriod: '30d',
        referenceUtcDay: '2026-12-15',
      }),
      'en',
    )

    expect(container.textContent).not.toMatch(CJK_OR_FULLWIDTH_RE)
    expect(container.textContent).not.toMatch(RAW_UUID_RE)
    expect(container.innerHTML).not.toMatch(RAW_UUID_RE)

    const controls = Array.from(container.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href]'))
    expect(controls.length).toBeGreaterThan(6)
    for (const ctrl of controls) {
      expect(ctrl.className, `Interactive control <${ctrl.tagName.toLowerCase()}> must include min-h-11`).toContain('min-h-11')
    }
  })
})
