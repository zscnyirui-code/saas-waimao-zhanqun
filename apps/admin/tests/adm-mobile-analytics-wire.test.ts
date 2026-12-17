// @vitest-environment happy-dom
// ADM-MOBILE-ANALYTICS-WIRE（UI-MB-05a / P1）独立锁定验收测试（J2-03 TDD 先红后锁再绿）：
// 1. /mobile/analytics/funnel 会话守卫（未登录重定向 /login 零 fetch）、AppShell 挂载、URL ?period=&channel= 初始化、loading.tsx 与 error.tsx；
// 2. 并发读取 GET /api/analytics/{pageviews,traffic-sources,top-products}（严禁携带查询参数、cache: 'no-store'、卸载自动 abort），支持 7d/30d/90d 时间窗与来源筛选；
// 3. 严格区分三态：真实零值 0 -> 显示 "0"；null/undefined/未记录 -> 显示 "未知" / "Unknown"（绝不伪造 "0" 或 "0%"）；500/503 -> A08 单模块故障隔离 + 一键重试（绝不伪造 "0"，重试仅请求失败模块）；
// 4. A09 筛选无记录空态：渠道或时间窗筛选无匹配记录时渲染专属 A09「筛选无记录 + 一键重置筛选」空态，点击重置恢复默认筛选与数据；
// 5. Top 10 热门产品与流量来源排行、首次响应时长卡、36 位 UUID 全量脱敏、390x844 防横向溢出、Tokens v2 零硬编码色值、全控件 min-h-11（>=44px）、zh-CN/en 100% 递归对称。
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
const funnelDir = join(here, '../src/app/mobile/analytics/funnel')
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
  const challenge = await startEmailLogin('mobile-analytics-funnel@example.test')
  const signed = await completeEmailLogin(challenge.challengeId, challenge.devCode ?? '')
  if (!signed) throw new Error('Failed to create local test session')
  session = signed.token
})

beforeEach(() => {
  const view = window as unknown as { happyDOM?: { setViewport(size: { width: number; height: number }): void } }
  view.happyDOM?.setViewport({ width: 390, height: 844 })
  jar.set(SESSION_COOKIE, session)
  jar.set('locale', 'zh-CN')
  window.history.replaceState(null, '', '/mobile/analytics/funnel')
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

function setSelectValue(el: HTMLSelectElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
  if (!setter) throw new Error('Missing native HTMLSelectElement value setter')
  setter.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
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

describe('ADM-MOBILE-ANALYTICS-WIRE · 1. 路由级会话守卫、AppShell 壳层、加载骨架与错误边界', () => {
  it('未登录访问 /mobile/analytics/funnel 由真实会话守卫重定向至 /login，不触发任何 fetch', async () => {
    jar.delete(SESSION_COOKIE)
    const { default: MobileAnalyticsFunnelPage } = await import('@/app/mobile/analytics/funnel/page')
    await expect(MobileAnalyticsFunnelPage({ searchParams: Promise.resolve({}) })).rejects.toMatchObject({
      digest: expect.stringContaining(';/login;'),
    })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('已登录访问 /mobile/analytics/funnel 挂载 AppShell、支持 ?period=7d&channel=ORGANIC_SEARCH 初始化与移动导航深链（min-h-11）', async () => {
    fetcher.mockImplementation(async (input, init) => {
      const req = input instanceof Request ? input : null
      const url = new URL(req?.url ?? String(input), location.href)
      expect(init?.cache ?? req?.cache).toBe('no-store')
      expect(url.search).toBe('')
      if (url.pathname === '/api/analytics/pageviews') {
        return Response.json({ items: [{ day: '2026-12-15', pageviews: '240' }] })
      }
      if (url.pathname === '/api/analytics/traffic-sources') {
        return Response.json({ sources: [{ channel: 'ORGANIC_SEARCH', views: '150' }] })
      }
      if (url.pathname === '/api/analytics/top-products') {
        return Response.json({ products: [{ productId: SAMPLE_PRODUCT_UUIDS[0], views: '80' }] })
      }
      throw new Error(`Unexpected path: ${url.pathname}`)
    })

    const { default: MobileAnalyticsFunnelPage } = await import('@/app/mobile/analytics/funnel/page')
    const element = (await MobileAnalyticsFunnelPage({
      searchParams: Promise.resolve({ period: '7d', channel: 'ORGANIC_SEARCH' }),
    })) as ReactElement<Parameters<typeof AppShell>[0]>
    expect(element.type).toBe(AppShell)
    expect(element.props.current).toBe('/mobile/analytics/funnel')

    const shellChildren = await AppShell(element.props)
    await renderWithIntl(shellChildren, 'zh-CN')

    const main = get('main#main')
    expect(main.querySelectorAll('h1').length).toBe(1)
    expect(get('[data-funnel-period="7d"]', main).getAttribute('aria-pressed')).toBe('true')
    expect(get<HTMLSelectElement>('select[data-funnel-channel-select]', main).value).toBe('ORGANIC_SEARCH')

    for (const href of ['/mobile/analytics', '/inquiries', '/mobile/products', '/mobile/quotes']) {
      const link = get<HTMLAnchorElement>(`a[href="${href}"]`, main)
      expect(link.className).toContain('min-h-11')
    }
  })

  it('loading.tsx 与 error.tsx 遵循无障碍语义、不重复渲染 <main>、不泄漏内部堆栈并支持 reset 重试', async () => {
    const { default: MobileAnalyticsFunnelLoading } = await import('@/app/mobile/analytics/funnel/loading')
    const loadingNode = await MobileAnalyticsFunnelLoading()
    await renderWithIntl(loadingNode, 'zh-CN')
    const loadingSection = get('[data-route-state="loading"]')
    expect(loadingSection.getAttribute('aria-busy')).toBe('true')
    expect(container.querySelector('progress')).toBeTruthy()
    expect(container.innerHTML).toContain('motion-reduce:animate-none')
    expect(container.querySelector('main')).toBeNull()

    const { default: MobileAnalyticsFunnelError } = await import('@/app/mobile/analytics/funnel/error')
    const reset = vi.fn()
    const leakyError = Object.assign(new Error('postgres://secret-user:secret-pass@db.internal/mobile_analytics'), {
      digest: 'MB_FUNNEL_ERR_05',
      stack: 'Error: secret-stack-canary\n    at /srv/internal/funnel.ts:24:9',
    })
    await renderWithIntl(h(MobileAnalyticsFunnelError, { error: leakyError, reset }), 'en')

    expect(get('[data-route-state="error"]')).toBeTruthy()
    expect(container.querySelector('main')).toBeNull()
    const alert = get('[role="alert"]')
    expect(alert.textContent).not.toContain('postgres://')
    expect(alert.textContent).not.toContain('secret-stack-canary')
    expect(alert.textContent).toContain('MB_FUNNEL_ERR_05')
    expect(container.textContent).not.toMatch(CJK_OR_FULLWIDTH_RE)

    const retryBtn = get<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => retryBtn.click())
    expect(reset).toHaveBeenCalledTimes(1)

    const backLink = get<HTMLAnchorElement>('a[href="/mobile/analytics"]')
    expect(backLink.className).toContain('min-h-11')
  })
})

describe('ADM-MOBILE-ANALYTICS-WIRE · 2. 三接口并发读取、7d/30d/90d 时间窗切片、来源筛选与卸载 abort', () => {
  it('并发请求 pageviews / traffic-sources / top-products（零查询参数、no-store），7d/30d/90d 保留 64 位精度，离开页面自动 abort', async () => {
    const { normalizeChannelFilter, normalizeFunnelPeriod, summarizeFunnelPageviews } = await import('@/app/mobile/analytics/funnel/mobile-funnel-model')
    expect(normalizeFunnelPeriod('7d')).toBe('7d')
    expect(normalizeFunnelPeriod('30d')).toBe('30d')
    expect(normalizeFunnelPeriod('90d')).toBe('90d')
    expect(normalizeFunnelPeriod('invalid')).toBe('30d')
    expect(normalizeChannelFilter('DIRECT')).toBe('DIRECT')
    expect(normalizeChannelFilter('SOCIAL')).toBe('SOCIAL')
    expect(normalizeChannelFilter('UNKNOWN')).toBe('ALL')

    const sampleItems = [
      { day: '2026-12-15', pageviews: '9007199254740993' },
      { day: '2026-12-13', pageviews: '0' },
      { day: '2026-12-01', pageviews: '25' },
      { day: '2026-10-20', pageviews: '100' },
    ]

    const s7 = summarizeFunnelPageviews(sampleItems, '7d', '2026-12-16')
    expect(s7.observedDays).toBe(2)
    expect(s7.unrecordedDays).toBe(5)
    expect(s7.observedSum).toBe('9007199254740993')

    const s30 = summarizeFunnelPageviews(sampleItems, '30d', '2026-12-16')
    expect(s30.observedDays).toBe(3)
    expect(s30.unrecordedDays).toBe(27)
    expect(s30.observedSum).toBe('9007199254741018')

    const s90 = summarizeFunnelPageviews(sampleItems, '90d', '2026-12-16')
    expect(s90.observedDays).toBe(4)
    expect(s90.unrecordedDays).toBe(86)
    expect(s90.observedSum).toBe('9007199254741118')

    let resolvePv!: (res: Response) => void
    let resolveTs!: (res: Response) => void
    let resolveTp!: (res: Response) => void

    fetcher.mockImplementation((input, init) => {
      const req = input instanceof Request ? input : null
      const url = new URL(req?.url ?? String(input), location.href)
      expect(init?.cache ?? req?.cache).toBe('no-store')
      expect(url.search).toBe('')
      if (url.pathname === '/api/analytics/pageviews') {
        return new Promise<Response>((resolve) => {
          resolvePv = resolve
        })
      }
      if (url.pathname === '/api/analytics/traffic-sources') {
        return new Promise<Response>((resolve) => {
          resolveTs = resolve
        })
      }
      if (url.pathname === '/api/analytics/top-products') {
        return new Promise<Response>((resolve) => {
          resolveTp = resolve
        })
      }
      return Promise.reject(new Error(`Unexpected URL: ${url.href}`))
    })

    const { MobileFunnelWorkbench } = await import('@/app/mobile/analytics/funnel/mobile-funnel-workbench')
    await renderWithIntl(
      h(MobileFunnelWorkbench, {
        locale: 'zh-CN',
        initialPeriod: '30d',
        referenceUtcDay: '2026-12-16',
      }),
      'zh-CN',
    )

    // 3 个模块并发处于加载骨架态
    expect(fetcher).toHaveBeenCalledTimes(3)
    expect(get('[data-funnel-module="pageviews"]').querySelector('[aria-busy="true"]')).toBeTruthy()
    expect(get('[data-funnel-module="traffic-sources"]').querySelector('[aria-busy="true"]')).toBeTruthy()
    expect(get('[data-funnel-module="top-products"]').querySelector('[aria-busy="true"]')).toBeTruthy()

    await act(async () => {
      resolvePv(Response.json({ items: sampleItems }))
      resolveTs(
        Response.json({
          sources: [
            { channel: 'ORGANIC_SEARCH', views: '300' },
            { channel: 'DIRECT', views: '120' },
          ],
        }),
      )
      resolveTp(Response.json({ products: [{ productId: SAMPLE_PRODUCT_UUIDS[0], views: '88' }] }))
    })

    expect(get('[data-funnel-value="stage-pageviews"]').textContent?.trim()).toBe('9007199254741018')
    expect(get('[data-funnel-value="observed-sum"]').textContent?.trim()).toBe('9007199254741018')
    expect(get('[data-funnel-value="observed-days"]').textContent?.trim()).toBe('3')
    expect(get('[data-funnel-value="unrecorded-days"]').textContent?.trim()).toBe('27')

    // 切换 90d 与 7d：客户端即时切片并同步 URL，绝不向禁止查询参数的接口重发带参请求
    const callsBefore = fetcher.mock.calls.length
    await act(async () => get<HTMLButtonElement>('[data-funnel-period="90d"]').click())
    expect(fetcher.mock.calls.length).toBe(callsBefore)
    expect(location.search).toContain('period=90d')
    expect(get('[data-funnel-value="observed-sum"]').textContent?.trim()).toBe('9007199254741118')
    expect(get('[data-funnel-value="observed-days"]').textContent?.trim()).toBe('4')
    expect(get('[data-funnel-value="unrecorded-days"]').textContent?.trim()).toBe('86')

    await act(async () => get<HTMLButtonElement>('[data-funnel-period="7d"]').click())
    expect(fetcher.mock.calls.length).toBe(callsBefore)
    expect(location.search).toContain('period=7d')
    expect(get('[data-funnel-value="observed-sum"]').textContent?.trim()).toBe('9007199254740993')
    expect(get('[data-funnel-value="observed-days"]').textContent?.trim()).toBe('2')
    expect(get('[data-funnel-value="unrecorded-days"]').textContent?.trim()).toBe('5')

    // 验证卸载时 3 条在途请求全部 abort
    const signals: AbortSignal[] = []
    fetcher.mockImplementation((_input, init) => {
      if (init?.signal) signals.push(init.signal)
      return new Promise<Response>(() => {})
    })
    await renderWithIntl(h(MobileFunnelWorkbench, { locale: 'zh-CN', key: 'abort-check' }), 'zh-CN')
    expect(signals.length).toBe(3)
    expect(signals.every((s) => !s.aborted)).toBe(true)
    await act(async () => root.render(null))
    expect(signals.every((s) => s.aborted)).toBe(true)
  })
})

describe('ADM-MOBILE-ANALYTICS-WIRE · 3. 严格区分 0（真实零值）、null/undefined（未知）与 500/503（A08 单模块故障隔离 + 重试）', () => {
  it('态 A（真实零值 0）：当观测指标真实为 0 时精确显示 "0"，不误标为未知或失败', async () => {
    fetcher.mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href)
      if (url.pathname === '/api/analytics/pageviews') {
        return Response.json({
          items: [{ day: '2026-12-15', pageviews: '0' }],
          inquiryConversions: 0,
          firstResponseMinutes: 0,
          formDropOffCount: 0,
        })
      }
      if (url.pathname === '/api/analytics/traffic-sources') {
        return Response.json({
          sources: [{ channel: 'DIRECT', views: '0' }],
        })
      }
      if (url.pathname === '/api/analytics/top-products') {
        return Response.json({
          products: [{ productId: SAMPLE_PRODUCT_UUIDS[0], views: '0' }],
        })
      }
      throw new Error(`Unexpected path: ${url.pathname}`)
    })

    const { MobileFunnelWorkbench } = await import('@/app/mobile/analytics/funnel/mobile-funnel-workbench')
    await renderWithIntl(
      h(MobileFunnelWorkbench, {
        locale: 'zh-CN',
        initialPeriod: '30d',
        referenceUtcDay: '2026-12-16',
      }),
      'zh-CN',
    )

    expect(get('[data-funnel-value="stage-pageviews"]').textContent?.trim()).toBe('0')
    expect(get('[data-funnel-value="stage-product-views"]').textContent?.trim()).toBe('0')
    expect(get('[data-funnel-value="stage-inquiries"]').textContent?.trim()).toBe('0')
    expect(get('[data-funnel-value="first-response"]').textContent?.trim()).toBe('0')
    expect(get('[data-funnel-value="form-dropoff"]').textContent?.trim()).toBe('0')
    expect(get('[data-funnel-value="observed-sum"]').textContent?.trim()).toBe('0')

    const tsViews = get('table[data-funnel-table="traffic-sources"] tbody tr [data-col="views"]')
    expect(tsViews.textContent?.trim()).toBe('0')

    const tpViews = get('table[data-funnel-table="top-products"] tbody tr [data-col="views"]')
    expect(tpViews.textContent?.trim()).toBe('0')

    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(container.textContent).not.toContain('未知')
  })

  it.each([
    ['zh-CN', '未知'],
    ['en', 'Unknown'],
  ] as const)('态 B（null / undefined 未接入与空观测）：%s 模式下统一显示 "%s"，绝不伪造 "0" 或 "0%%"', async (locale, expectedUnknown) => {
    fetcher.mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href)
      if (url.pathname === '/api/analytics/pageviews') {
        // pageviews 字段为 null，且 inquiryConversions / firstResponseMinutes / formDropOffCount 均未接入（undefined）
        return Response.json({
          items: [{ day: '2026-12-15', pageviews: null }],
        })
      }
      if (url.pathname === '/api/analytics/traffic-sources') {
        return Response.json({
          sources: [{ channel: 'ORGANIC_SEARCH', views: null }],
        })
      }
      if (url.pathname === '/api/analytics/top-products') {
        return Response.json({
          products: [{ productId: SAMPLE_PRODUCT_UUIDS[0], views: null }],
        })
      }
      throw new Error(`Unexpected path: ${url.pathname}`)
    })

    const { MobileFunnelWorkbench } = await import('@/app/mobile/analytics/funnel/mobile-funnel-workbench')
    await renderWithIntl(
      h(MobileFunnelWorkbench, {
        key: `null-check-${locale}`,
        locale,
        initialPeriod: '30d',
        referenceUtcDay: '2026-12-16',
      }),
      locale,
    )

    expect(get('[data-funnel-value="stage-pageviews"]').textContent?.trim()).toBe(expectedUnknown)
    expect(get('[data-funnel-value="stage-product-views"]').textContent?.trim()).toBe(expectedUnknown)
    expect(get('[data-funnel-value="stage-inquiries"]').textContent?.trim()).toBe(expectedUnknown)
    expect(get('[data-funnel-value="first-response"]').textContent?.trim()).toBe(expectedUnknown)
    expect(get('[data-funnel-value="form-dropoff"]').textContent?.trim()).toBe(expectedUnknown)
    expect(get('[data-funnel-value="observed-sum"]').textContent?.trim()).toBe(expectedUnknown)

    const tsViews = get('table[data-funnel-table="traffic-sources"] tbody tr [data-col="views"]')
    expect(tsViews.textContent?.trim()).toBe(expectedUnknown)

    const tpViews = get('table[data-funnel-table="top-products"] tbody tr [data-col="views"]')
    expect(tpViews.textContent?.trim()).toBe(expectedUnknown)

    expect(container.textContent).not.toContain('0%')
    if (locale === 'en') {
      expect(container.textContent).not.toMatch(CJK_OR_FULLWIDTH_RE)
    }

    // 同时验证无任何历史观测记录（items: [], sources: [], products: []）时，漏斗与指标同样显示未知而非伪造 0
    fetcher.mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href)
      if (url.pathname === '/api/analytics/pageviews') return Response.json({ items: [] })
      if (url.pathname === '/api/analytics/traffic-sources') return Response.json({ sources: [] })
      if (url.pathname === '/api/analytics/top-products') return Response.json({ products: [] })
      throw new Error(`Unexpected path: ${url.pathname}`)
    })

    await renderWithIntl(
      h(MobileFunnelWorkbench, {
        key: `empty-unrecorded-${locale}`,
        locale,
        initialPeriod: '30d',
        referenceUtcDay: '2026-12-16',
      }),
      locale,
    )

    expect(get('[data-funnel-value="stage-pageviews"]').textContent?.trim()).toBe(expectedUnknown)
    expect(get('[data-funnel-value="stage-product-views"]').textContent?.trim()).toBe(expectedUnknown)
    expect(get('[data-funnel-value="stage-inquiries"]').textContent?.trim()).toBe(expectedUnknown)
    expect(get('[data-funnel-value="first-response"]').textContent?.trim()).toBe(expectedUnknown)
    expect(get('[data-funnel-value="observed-sum"]').textContent?.trim()).toBe(expectedUnknown)
  })

  it('态 C（500 / 503 取数失败 A08）：单模块故障隔离展示失败提示 + 一键重试，绝不伪造 "0"，单卡重试仅请求失败接口并原地恢复', async () => {
    let pvCalls = 0
    let tsCalls = 0
    let tpCalls = 0
    let pvMode: 'ok' | '500' | '401' = 'ok'
    let tsMode: '500' | 'ok' = '500'
    let tpMode: '503' | 'ok' = '503'

    fetcher.mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href)
      expect(url.search).toBe('')
      if (url.pathname === '/api/analytics/pageviews') {
        pvCalls += 1
        if (pvMode === '500') {
          return Response.json({ code: 'internal_error', detail: 'secret-pv-sql-canary' }, { status: 500 })
        }
        if (pvMode === '401') {
          return Response.json({ code: 'unauthenticated' }, { status: 401 })
        }
        return Response.json({ items: [{ day: '2026-12-15', pageviews: '512' }] })
      }
      if (url.pathname === '/api/analytics/traffic-sources') {
        tsCalls += 1
        if (tsMode === '500') {
          return Response.json({ code: 'internal_error', detail: 'secret-ts-pool-canary' }, { status: 500 })
        }
        return Response.json({ sources: [{ channel: 'DIRECT', views: '310' }] })
      }
      if (url.pathname === '/api/analytics/top-products') {
        tpCalls += 1
        if (tpMode === '503') {
          return Response.json({ code: 'external_unavailable', detail: 'secret-tp-timeout-canary' }, { status: 503 })
        }
        return Response.json({ products: [{ productId: SAMPLE_PRODUCT_UUIDS[0], views: '145' }] })
      }
      throw new Error(`Unexpected path: ${url.pathname}`)
    })

    const { MobileFunnelWorkbench } = await import('@/app/mobile/analytics/funnel/mobile-funnel-workbench')
    await renderWithIntl(
      h(MobileFunnelWorkbench, {
        locale: 'zh-CN',
        initialPeriod: '30d',
        referenceUtcDay: '2026-12-16',
      }),
      'zh-CN',
    )

    const pvModule = get('[data-funnel-module="pageviews"]')
    const tsModule = get('[data-funnel-module="traffic-sources"]')
    const tpModule = get('[data-funnel-module="top-products"]')

    // pageviews 正常显示 512，不被 500/503 的另外两个模块拖垮
    expect(get('[data-funnel-value="stage-pageviews"]').textContent?.trim()).toBe('512')
    expect(get('[data-funnel-value="observed-sum"]', pvModule).textContent?.trim()).toBe('512')
    expect(pvModule.querySelector('[role="alert"]')).toBeNull()

    // traffic-sources (500) 与 top-products (503) 各自显示 A08 告警与重试，不泄漏内部 detail，绝不渲染假 0 列表或 "0" 值
    expect(tsModule.getAttribute('data-module-state')).toBe('failed')
    expect(get('[role="alert"]', tsModule)).toBeTruthy()
    expect(tsModule.querySelector('table')).toBeNull()
    expect(get('[data-funnel-value="traffic-sources-status"]', tsModule).textContent?.trim()).not.toBe('0')

    expect(tpModule.getAttribute('data-module-state')).toBe('failed')
    expect(get('[role="alert"]', tpModule)).toBeTruthy()
    expect(tpModule.querySelector('table')).toBeNull()
    expect(get('[data-funnel-value="top-products-status"]', tpModule).textContent?.trim()).not.toBe('0')

    const failedStage2Text = get('[data-funnel-value="stage-product-views"]').textContent?.trim()
    expect(failedStage2Text).not.toBe('0')
    expect(failedStage2Text).not.toBe('未知')

    expect(container.innerHTML).not.toContain('secret-ts-pool-canary')
    expect(container.innerHTML).not.toContain('secret-tp-timeout-canary')

    // 点击 traffic-sources 单模块重试：仅重发 traffic-sources（pvCalls=1, tpCalls=1, tsCalls=2）
    tsMode = 'ok'
    const tsRetryBtn = get<HTMLButtonElement>('button[data-funnel-retry="traffic-sources"]', tsModule)
    expect(tsRetryBtn.className).toContain('min-h-11')
    await act(async () => tsRetryBtn.click())
    expect(pvCalls).toBe(1)
    expect(tpCalls).toBe(1)
    expect(tsCalls).toBe(2)
    expect(tsModule.querySelector('[role="alert"]')).toBeNull()
    expect(get('table[data-funnel-table="traffic-sources"]', tsModule).textContent).toContain('310')

    // 点击 top-products 单模块重试：仅重发 top-products（pvCalls=1, tsCalls=2, tpCalls=2），漏斗阶段 2 同步恢复为 145
    tpMode = 'ok'
    const tpRetryBtn = get<HTMLButtonElement>('button[data-funnel-retry="top-products"]', tpModule)
    expect(tpRetryBtn.className).toContain('min-h-11')
    await act(async () => tpRetryBtn.click())
    expect(pvCalls).toBe(1)
    expect(tsCalls).toBe(2)
    expect(tpCalls).toBe(2)
    expect(tpModule.querySelector('[role="alert"]')).toBeNull()
    expect(get('[data-funnel-value="stage-product-views"]').textContent?.trim()).toBe('145')

    // 反向隔离验证：pageviews 返回 500 时仅 pageviews 模块进入 A08 失败态且支持独立重试恢复
    pvMode = '500'
    await renderWithIntl(
      h(MobileFunnelWorkbench, {
        key: 'pv-500-isolation',
        locale: 'zh-CN',
        initialPeriod: '30d',
        referenceUtcDay: '2026-12-16',
      }),
      'zh-CN',
    )
    const pvModule500 = get('[data-funnel-module="pageviews"]')
    expect(pvModule500.getAttribute('data-module-state')).toBe('failed')
    expect(get('[role="alert"]', pvModule500)).toBeTruthy()
    expect(get('[data-funnel-value="stage-pageviews"]').textContent?.trim()).not.toBe('0')
    expect(get('[data-funnel-value="observed-sum"]', pvModule500).textContent?.trim()).not.toBe('0')
    expect(container.innerHTML).not.toContain('secret-pv-sql-canary')

    const tsCallsBeforePvRetry = tsCalls
    const tpCallsBeforePvRetry = tpCalls
    pvMode = 'ok'
    const pvRetryBtn = get<HTMLButtonElement>('button[data-funnel-retry="pageviews"]', pvModule500)
    expect(pvRetryBtn.className).toContain('min-h-11')
    await act(async () => pvRetryBtn.click())
    expect(tsCalls).toBe(tsCallsBeforePvRetry)
    expect(tpCalls).toBe(tpCallsBeforePvRetry)
    expect(get('[data-funnel-value="stage-pageviews"]').textContent?.trim()).toBe('512')

    // 401 会话过期提供 min-h-11 的 /login 重新登录入口
    pvMode = '401'
    await renderWithIntl(
      h(MobileFunnelWorkbench, {
        key: 'pv-401-check',
        locale: 'en',
        initialPeriod: '30d',
        referenceUtcDay: '2026-12-16',
      }),
      'en',
    )
    const loginLink = get<HTMLAnchorElement>('[data-funnel-module="pageviews"] a[href="/login"]')
    expect(loginLink.className).toContain('min-h-11')
  })
})

describe('ADM-MOBILE-ANALYTICS-WIRE · 4. A09「筛选无记录 + 一键重置筛选」专属空态', () => {
  it('渠道或时间窗筛选无匹配记录时渲染 A09 空态与一键重置按钮，点击重置立即恢复默认筛选与列表数据', async () => {
    fetcher.mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href)
      if (url.pathname === '/api/analytics/pageviews') {
        // 仅在 30d 窗口（2026-11-25）有记录，7d 窗口内无记录
        return Response.json({ items: [{ day: '2026-11-25', pageviews: '160' }] })
      }
      if (url.pathname === '/api/analytics/traffic-sources') {
        return Response.json({
          sources: [
            { channel: 'DIRECT', views: '100' },
            { channel: 'ORGANIC_SEARCH', views: '60' },
          ],
        })
      }
      if (url.pathname === '/api/analytics/top-products') {
        return Response.json({
          products: [{ productId: SAMPLE_PRODUCT_UUIDS[0], views: '45' }],
        })
      }
      throw new Error(`Unexpected path: ${url.pathname}`)
    })

    const { MobileFunnelWorkbench } = await import('@/app/mobile/analytics/funnel/mobile-funnel-workbench')
    await renderWithIntl(
      h(MobileFunnelWorkbench, {
        locale: 'zh-CN',
        initialPeriod: '30d',
        initialChannel: 'ALL',
        referenceUtcDay: '2026-12-16',
      }),
      'zh-CN',
    )

    // 默认 30d + ALL 有数据，不渲染 A09 空态
    expect(container.querySelector('[data-funnel-a09]')).toBeNull()
    expect(get('table[data-funnel-table="traffic-sources"]').querySelectorAll('tbody tr').length).toBe(2)

    // 1) 选择无记录的 PAID 渠道 -> 触发 A09 筛选无记录态 + 一键重置按钮
    const channelSelect = get<HTMLSelectElement>('select[data-funnel-channel-select]')
    await act(async () => {
      setSelectValue(channelSelect, 'PAID')
    })
    expect(location.search).toContain('channel=PAID')

    const a09ByChannel = get('[data-funnel-a09]')
    expect(a09ByChannel.getAttribute('data-funnel-state')).toBe('filtered-empty')
    expect(a09ByChannel.getAttribute('role')).toBe('status')
    const resetBtn1 = get<HTMLButtonElement>('button[data-funnel-action="reset-filters"]', a09ByChannel)
    expect(resetBtn1.className).toContain('min-h-11')

    await act(async () => resetBtn1.click())
    expect(channelSelect.value).toBe('ALL')
    expect(container.querySelector('[data-funnel-a09]')).toBeNull()
    expect(get('table[data-funnel-table="traffic-sources"]').querySelectorAll('tbody tr').length).toBe(2)

    // 2) 切换到无记录的 7d 时间窗口 -> 触发 A09 筛选无记录态，点击重置恢复 30d 与 160 浏览量
    await act(async () => get<HTMLButtonElement>('[data-funnel-period="7d"]').click())
    expect(location.search).toContain('period=7d')

    const a09ByPeriod = get('[data-funnel-a09]')
    expect(a09ByPeriod.getAttribute('data-funnel-state')).toBe('filtered-empty')
    const resetBtn2 = get<HTMLButtonElement>('button[data-funnel-action="reset-filters"]', a09ByPeriod)
    expect(resetBtn2.className).toContain('min-h-11')

    await act(async () => resetBtn2.click())
    expect(get('[data-funnel-period="30d"]').getAttribute('aria-pressed')).toBe('true')
    expect(container.querySelector('[data-funnel-a09]')).toBeNull()
    expect(get('[data-funnel-value="observed-sum"]').textContent?.trim()).toBe('160')
  })
})

describe('ADM-MOBILE-ANALYTICS-WIRE · 5. Top 10 排行、36 位 UUID 脱敏、390x844 防溢出、Tokens v2 与双语 100% 递归对称', () => {
  it('Top 10 商品排行零 36 位 UUID 泄漏、390x844 防溢出、RSC 模型无 use client、零硬编码色值、全控件 min-h-11 且双语 100% 对称', async () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'mobile-funnel-model.ts',
      'mobile-funnel-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(funnelDir, file)), `Missing funnel file: ${file}`).toBe(true)
    }

    const modelSrc = readFileSync(join(funnelDir, 'mobile-funnel-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const codeFiles = readdirSync(funnelDir)
      .filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
      .map((f) => join(funnelDir, f))

    const combinedCode = codeFiles.map((abs) => readFileSync(abs, 'utf8')).join('\n')
    expect(combinedCode).toContain('min-w-0')
    expect(combinedCode).toContain('[overflow-wrap:anywhere]')

    for (const abs of codeFiles) {
      const code = stripComments(readFileSync(abs, 'utf8'))
      expect(code, `${abs} must not contain hardcoded hex colors`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(code, `${abs} must not contain rgb/hsl color literals`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(code, `${abs} must not contain arbitrary pixel font sizes`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
    }

    const zh = flattenStrings(JSON.parse(readFileSync(join(funnelDir, 'messages.zh-CN.json'), 'utf8')))
    const en = flattenStrings(JSON.parse(readFileSync(join(funnelDir, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())

    const internalCodeRe = /\b(?:UI-MB-05|UI-MB-05a|M13|RM21|XM\/A00|A00|A07|A08|A09|B-007|B-008|G1-05|G1-06)\b/
    for (const [k, v] of Object.entries(zh)) {
      expect(v.trim(), `zh:${k}`).not.toBe('')
      expect(v, `zh:${k} internal code leak`).not.toMatch(internalCodeRe)
    }
    for (const [k, v] of Object.entries(en)) {
      expect(v.trim(), `en:${k}`).not.toBe('')
      expect(v, `en:${k} CJK/fullwidth leak`).not.toMatch(CJK_OR_FULLWIDTH_RE)
      expect(v, `en:${k} internal code leak`).not.toMatch(internalCodeRe)
    }

    const top10Payload = SAMPLE_PRODUCT_UUIDS.map((productId, idx) => ({
      productId,
      views: String((10 - idx) * 15),
    }))

    fetcher.mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href)
      if (url.pathname === '/api/analytics/pageviews') {
        return Response.json({
          items: [
            { day: '2026-12-15', pageviews: '620' },
            { day: '2026-12-14', pageviews: '380' },
          ],
        })
      }
      if (url.pathname === '/api/analytics/traffic-sources') {
        return Response.json({
          sources: [
            { channel: 'ORGANIC_SEARCH', views: '540' },
            { channel: 'DIRECT', views: '260' },
            { channel: 'REFERRAL', views: '200' },
          ],
        })
      }
      if (url.pathname === '/api/analytics/top-products') {
        return Response.json({ products: top10Payload })
      }
      throw new Error(`Unexpected path: ${url.pathname}`)
    })

    const { MobileFunnelWorkbench } = await import('@/app/mobile/analytics/funnel/mobile-funnel-workbench')
    await renderWithIntl(
      h(MobileFunnelWorkbench, {
        locale: 'en',
        initialPeriod: '30d',
        referenceUtcDay: '2026-12-16',
      }),
      'en',
    )

    const tpTable = get<HTMLTableElement>('table[data-funnel-table="top-products"]')
    const tpRows = Array.from(tpTable.querySelectorAll('tbody tr'))
    expect(tpRows.length).toBe(10)
    expect(tpRows[0]?.querySelector('[data-col="rank"]')?.textContent?.trim()).toBe('#1')
    expect(tpRows[9]?.querySelector('[data-col="rank"]')?.textContent?.trim()).toBe('#10')
    expect(tpRows[0]?.querySelector('[data-col="views"]')?.textContent?.trim()).toBe('150')
    expect(tpRows[9]?.querySelector('[data-col="views"]')?.textContent?.trim()).toBe('15')
    expect(tpTable.querySelectorAll('[data-col="share"] [data-slot="progress"]').length).toBe(10)
    expect(tpRows[0]?.querySelector('th[scope="row"]')?.textContent).toContain('3B4C5D')

    // 整个 DOM 的 textContent 与 innerHTML 零 36 位 UUID 泄漏、英文模式零中文残留
    expect(container.textContent).not.toMatch(RAW_UUID_RE)
    expect(container.innerHTML).not.toMatch(RAW_UUID_RE)
    expect(container.textContent).not.toMatch(CJK_OR_FULLWIDTH_RE)

    // 全部交互控件均满足 min-h-11（>=44px）触控目标
    const controls = Array.from(container.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href]'))
    expect(controls.length).toBeGreaterThan(8)
    for (const ctrl of controls) {
      expect(ctrl.className, `Interactive control <${ctrl.tagName.toLowerCase()}> must include min-h-11`).toContain('min-h-11')
    }
  })
})
