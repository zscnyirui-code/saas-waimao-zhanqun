// @vitest-environment happy-dom
// ADM-ANALYTICS-WEEKLY-UI（UI-DK-16 / P1）独立验收测试（J2-03 TDD 测试先行锁测）：
// 1. AnalyticsOverviewPanel 包含 /analytics/weekly 深链（min-h-11）、零额外 fetch、零 form/input/select/table；
// 2. /analytics/weekly 页面级会话守卫、AppShell 壳层、loading.tsx 与 error.tsx（安全错误摘要 + reset 重试）；
// 3. GET /api/analytics/pageviews 与 GET /api/analytics/top-products 加载/真实数据（含 64 位整数精度与显式 0）/时间窗切换/空态/401/403/500 单卡故障隔离重试；
// 4. 周报订阅收件人 GET / POST / DELETE 全闭环（UUID 校验、防重复、防连点、服务端回读、外部邮件通道待开通诚实提示）；
// 5. Tokens v2 零硬编码 hex、全交互控件 min-h-11、中英双语键集对称且英文零中文残留、可见文案零内部编号泄漏。
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES, negotiateAdminLocale } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { AnalyticsOverviewPanel } from '@/app/analytics/overview-panel'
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
const fetcher = vi.fn<typeof fetch>()

let session: string
let container: HTMLDivElement
let root: Root

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('DATABASE_URL', '')
  const challenge = await startEmailLogin('weekly-analytics@example.test')
  const signed = await completeEmailLogin(challenge.challengeId, challenge.devCode ?? '')
  if (!signed) throw new Error('Failed to create local test session')
  session = signed.token
})

beforeEach(() => {
  jar.set(SESSION_COOKIE, session)
  jar.set('locale', 'zh-CN')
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

function setInputValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!setter) throw new Error('Missing native HTMLInputElement value setter')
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

const UUID_1 = '11111111-1111-4111-8111-111111111111'
const UUID_2 = '22222222-2222-4222-8222-222222222222'

describe('ADM-ANALYTICS-WEEKLY-UI · 1. Overview 概览入口与既有锁测兼容守卫', () => {
  it('AnalyticsOverviewPanel 提供 /analytics/weekly 深链（min-h-11），零额外 fetch 且零禁用元素与禁用词', async () => {
    for (const locale of ['zh-CN', 'en'] as const) {
      await renderWithIntl(h(AnalyticsOverviewPanel, { locale }), locale)

      expect(fetcher).not.toHaveBeenCalled()
      const cards = container.querySelectorAll('[data-analytics-metric]')
      expect(cards.length).toBe(4)
      for (const card of cards) {
        expect(card.textContent).toContain('—')
      }

      const weeklyLink = get<HTMLAnchorElement>('a[href="/analytics/weekly"]')
      expect(weeklyLink.className).toContain('min-h-11')
      expect(weeklyLink.textContent?.trim().length).toBeGreaterThan(0)

      expect(container.querySelector('form,input,textarea,select,[download],[contenteditable=true],table')).toBeNull()
      expect(container.textContent).not.toMatch(/umami|pdf|unique visitors|conversion rate|访客数|转化率|商户本地时间/i)
      expect(container.textContent).not.toMatch(/暂无|没有.*记录|no page views|no (?:traffic|data|records)|loading|try again|retry/i)
      if (locale === 'en') {
        expect(container.textContent).not.toMatch(/[\u4e00-\u9fff]/)
      }
    }
  })
})

describe('ADM-ANALYTICS-WEEKLY-UI · 2. /analytics/weekly 路由级会话守卫、加载与错误边界', () => {
  it('未登录访问 /analytics/weekly 由真实会话守卫重定向至 /login，不触发任何 fetch', async () => {
    jar.delete(SESSION_COOKIE)
    const { default: WeeklyAnalyticsPage } = await import('@/app/analytics/weekly/page')
    await expect(WeeklyAnalyticsPage({ searchParams: Promise.resolve({}) })).rejects.toMatchObject({
      digest: expect.stringContaining(';/login;'),
    })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('已登录访问 /analytics/weekly 挂载 AppShell、支持 ?period=14d 初始化及返回 /analytics 入口', async () => {
    fetcher.mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href)
      if (url.pathname === '/api/analytics/pageviews') return Response.json({ items: [] })
      if (url.pathname === '/api/analytics/top-products') return Response.json({ products: [] })
      if (url.pathname === '/api/reports/weekly/recipients') return Response.json({ items: [], nextCursor: null })
      throw new Error(`Unexpected path: ${url.pathname}`)
    })

    const { default: WeeklyAnalyticsPage } = await import('@/app/analytics/weekly/page')
    const element = (await WeeklyAnalyticsPage({
      searchParams: Promise.resolve({ period: '14d' }),
    })) as ReactElement<Parameters<typeof AppShell>[0]>
    expect(element.type).toBe(AppShell)
    expect(element.props.current).toBe('/analytics/weekly')

    const shellChildren = await AppShell(element.props)
    await renderWithIntl(shellChildren, 'zh-CN')

    const main = get('main#main')
    const backLink = get<HTMLAnchorElement>('a[href="/analytics"]', main)
    expect(backLink.className).toContain('min-h-11')
    expect(get('[data-weekly-period="14d"]', main).getAttribute('aria-pressed')).toBe('true')
  })

  it('loading.tsx 与 error.tsx 满足无障碍语义、不泄漏内部错误堆栈并支持 reset 重试', async () => {
    const { default: WeeklyAnalyticsLoading } = await import('@/app/analytics/weekly/loading')
    const loadingNode = await WeeklyAnalyticsLoading()
    await renderWithIntl(loadingNode, 'zh-CN')
    expect(container.querySelector('[aria-busy="true"]')).toBeTruthy()
    expect(container.querySelector('progress')).toBeTruthy()

    const { default: WeeklyAnalyticsError } = await import('@/app/analytics/weekly/error')
    const reset = vi.fn()
    const secretError = Object.assign(new Error('secret-db-connection-string-canary'), { digest: 'ERR_WEEKLY_01' })
    await renderWithIntl(h(WeeklyAnalyticsError, { error: secretError, reset }), 'en')

    const alert = get('[role="alert"]')
    expect(alert.textContent).not.toContain('secret-db-connection-string-canary')
    expect(container.textContent).not.toMatch(/[\u4e00-\u9fff]/)

    const retryBtn = Array.from(container.querySelectorAll('button')).find((b) => /reload|retry|try again/i.test(b.textContent ?? ''))
    expect(retryBtn).toBeTruthy()
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => retryBtn?.click())
    expect(reset).toHaveBeenCalledTimes(1)
  })
})

describe('ADM-ANALYTICS-WEEKLY-UI · 3. 浏览量趋势、时间窗切换与热门商品排行真接口闭环', () => {
  it('按真实无参契约请求 cache: no-store，保留 64 位十进制精度与显式 0，提供语义化柱图+数据表对照及时间窗切换', async () => {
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
      if (url.pathname === '/api/reports/weekly/recipients') {
        return Promise.resolve(Response.json({ items: [], nextCursor: null }))
      }
      return Promise.reject(new Error(`Unexpected URL ${url.href}`))
    })

    const { WeeklyAnalyticsWorkbench } = await import('@/app/analytics/weekly/weekly-analytics-workbench')
    await renderWithIntl(
      h(WeeklyAnalyticsWorkbench, {
        locale: 'zh-CN',
        initialPeriod: '30d',
        referenceUtcDay: '2026-12-15',
      }),
      'zh-CN',
    )

    const pvModule = get('[data-weekly-module="pageviews"]')
    const tpModule = get('[data-weekly-module="top-products"]')

    // 加载态：aria-busy 且不误显示空态
    expect(pvModule.querySelector('[aria-busy="true"]')).toBeTruthy()
    expect(tpModule.querySelector('[aria-busy="true"]')).toBeTruthy()

    await act(async () => {
      resolvePageviews(
        Response.json({
          items: [
            { day: '2026-12-14', pageviews: '9007199254740993' },
            { day: '2026-12-13', pageviews: '0' },
            { day: '2026-12-05', pageviews: '7' },
            { day: '2026-11-20', pageviews: '100' },
          ],
        }),
      )
      resolveProducts(
        Response.json({
          products: [
            { productId: 'prod-led-highbay-200w', views: '340' },
            { productId: 'prod-solar-flood-50w', views: '128' },
          ],
        }),
      )
    })

    // 30d 时间窗：全部 4 个已记录 UTC 日（含显式 '0'），64 位精确求和 9007199254740993 + 0 + 7 + 100 = 9007199254741100
    expect(get('[data-weekly-metric="total-pageviews"]', pvModule).textContent).toContain('9007199254741100')
    expect(get('[data-weekly-metric="recorded-days"]', pvModule).textContent).toContain('4')
    expect(get('figure[data-weekly-chart="pageviews"]', pvModule)).toBeTruthy()
    expect(pvModule.querySelectorAll('[data-weekly-bar]').length).toBe(4)

    const pvRows30 = Array.from(pvModule.querySelectorAll('table[data-weekly-table="pageviews"] tbody tr'), (tr) => [
      tr.querySelector('th[scope="row"]')?.textContent?.trim(),
      tr.querySelector('td')?.textContent?.trim(),
    ])
    expect(pvRows30).toEqual([
      ['2026-12-14', '9007199254740993'],
      ['2026-12-13', '0'],
      ['2026-12-05', '7'],
      ['2026-11-20', '100'],
    ])

    // 切换到近 14 天（[2026-12-01, 2026-12-15)）：过滤掉 2026-11-20，汇总变为 9007199254741000，不发非法带参请求
    const callsBeforeSwitch = fetcher.mock.calls.length
    await act(async () => get<HTMLButtonElement>('[data-weekly-period="14d"]', pvModule).click())
    expect(fetcher.mock.calls.length).toBe(callsBeforeSwitch)
    expect(get('[data-weekly-period="14d"]', pvModule).getAttribute('aria-pressed')).toBe('true')
    expect(get('[data-weekly-metric="total-pageviews"]', pvModule).textContent).toContain('9007199254741000')
    expect(pvModule.querySelectorAll('table[data-weekly-table="pageviews"] tbody tr').length).toBe(3)
    expect(location.search).toContain('period=14d')

    // 切换到近 7 天（[2026-12-08, 2026-12-15)）：保留 2026-12-14 与 2026-12-13（显式 0 不丢失）
    await act(async () => get<HTMLButtonElement>('[data-weekly-period="7d"]', pvModule).click())
    expect(pvModule.querySelectorAll('table[data-weekly-table="pageviews"] tbody tr').length).toBe(2)
    expect(get('[data-weekly-metric="total-pageviews"]', pvModule).textContent).toContain('9007199254740993')

    // 零编造转化率或虚假漏斗百分比
    expect(pvModule.textContent).not.toMatch(/0%|转化率:\s*\d|conversion rate:\s*\d/i)

    // 热门商品排行与产品管理深链
    const productsLink = get<HTMLAnchorElement>('a[href="/products"]', tpModule)
    expect(productsLink.className).toContain('min-h-11')
    const tpRows = Array.from(tpModule.querySelectorAll('table[data-weekly-table="top-products"] tbody tr'), (tr) => [
      tr.querySelector('th[scope="row"]')?.textContent?.trim(),
      tr.querySelector('td[data-col="views"]')?.textContent?.trim(),
    ])
    expect(tpRows).toEqual([
      ['prod-led-highbay-200w', '340'],
      ['prod-solar-flood-50w', '128'],
    ])
  })

  it('三模块空数据及所选时间窗无记录时均呈现诚实空态，不伪造 0 或 0%', async () => {
    fetcher.mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href)
      if (url.pathname === '/api/analytics/pageviews') {
        return Response.json({ items: [{ day: '2026-11-20', pageviews: '55' }] })
      }
      if (url.pathname === '/api/analytics/top-products') {
        return Response.json({ products: [] })
      }
      if (url.pathname === '/api/reports/weekly/recipients') {
        return Response.json({ items: [], nextCursor: null })
      }
      throw new Error(`Unexpected path: ${url.pathname}`)
    })

    const { WeeklyAnalyticsWorkbench } = await import('@/app/analytics/weekly/weekly-analytics-workbench')
    await renderWithIntl(
      h(WeeklyAnalyticsWorkbench, {
        locale: 'zh-CN',
        initialPeriod: '7d',
        referenceUtcDay: '2026-12-15',
      }),
      'zh-CN',
    )

    const pvModule = get('[data-weekly-module="pageviews"]')
    const tpModule = get('[data-weekly-module="top-products"]')
    const rcModule = get('[data-weekly-module="weekly-recipients"]')

    expect(pvModule.querySelector('table[data-weekly-table="pageviews"]')).toBeNull()
    expect(get('[data-weekly-metric="total-pageviews"]', pvModule).textContent).toBe('—')
    expect(pvModule.textContent).not.toContain('0%')
    expect(tpModule.querySelector('table[data-weekly-table="top-products"]')).toBeNull()
    expect(tpModule.querySelector('[role="alert"]')).toBeNull()
    expect(rcModule.querySelectorAll('[data-weekly-recipient-row]').length).toBe(0)
  })
})

describe('ADM-ANALYTICS-WEEKLY-UI · 4. 单卡故障隔离（500 / 401 / 403）与独立重试恢复', () => {
  it('pageviews 500 失败不拖垮 top-products 与 recipients；点击单卡重试仅重发失败接口并恢复', async () => {
    let pvAttempt = 0
    let tpAttempt = 0
    let rcAttempt = 0

    fetcher.mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href)
      if (url.pathname === '/api/analytics/pageviews') {
        pvAttempt += 1
        if (pvAttempt === 1) {
          return Response.json({ code: 'external_unavailable', detail: 'private-pg-canary' }, { status: 500 })
        }
        return Response.json({ items: [{ day: '2026-12-14', pageviews: '88' }] })
      }
      if (url.pathname === '/api/analytics/top-products') {
        tpAttempt += 1
        return Response.json({ products: [{ productId: 'prod-valve-dn50', views: '42' }] })
      }
      if (url.pathname === '/api/reports/weekly/recipients') {
        rcAttempt += 1
        return Response.json({ items: [{ userId: UUID_1 }], nextCursor: null })
      }
      throw new Error(`Unexpected path: ${url.pathname}`)
    })

    const { WeeklyAnalyticsWorkbench } = await import('@/app/analytics/weekly/weekly-analytics-workbench')
    await renderWithIntl(
      h(WeeklyAnalyticsWorkbench, {
        locale: 'zh-CN',
        initialPeriod: '30d',
        referenceUtcDay: '2026-12-15',
      }),
      'zh-CN',
    )

    const pvModule = get('[data-weekly-module="pageviews"]')
    const tpModule = get('[data-weekly-module="top-products"]')
    const rcModule = get('[data-weekly-module="weekly-recipients"]')

    // pageviews 报错但绝不泄露内部 detail，其余两张卡正常展示真实数据
    expect(get('[role="alert"]', pvModule)).toBeTruthy()
    expect(container.innerHTML).not.toContain('private-pg-canary')
    expect(tpModule.textContent).toContain('prod-valve-dn50')
    expect(rcModule.textContent).toContain(UUID_1)

    // 点击 pageviews 重试按钮：仅重发 pageviews（pvAttempt: 1 -> 2，tpAttempt/rcAttempt 保持 1）
    const retryBtn = get<HTMLButtonElement>('button[data-weekly-retry="pageviews"]', pvModule)
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => retryBtn.click())

    expect(pvAttempt).toBe(2)
    expect(tpAttempt).toBe(1)
    expect(rcAttempt).toBe(1)
    expect(pvModule.querySelector('[role="alert"]')).toBeNull()
    expect(get('[data-weekly-metric="total-pageviews"]', pvModule).textContent).toContain('88')
  })

  it('top-products 503 独立重试恢复，以及 401 登录引导与 403 权限提示正确区分', async () => {
    let tpAttempt = 0
    fetcher.mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href)
      if (url.pathname === '/api/analytics/pageviews') {
        return Response.json({ code: 'unauthenticated' }, { status: 401 })
      }
      if (url.pathname === '/api/analytics/top-products') {
        tpAttempt += 1
        if (tpAttempt === 1) return Response.json({ code: 'external_unavailable' }, { status: 503 })
        return Response.json({ products: [{ productId: 'prod-pump-09', views: '19' }] })
      }
      if (url.pathname === '/api/reports/weekly/recipients') {
        return Response.json({ code: 'forbidden' }, { status: 403 })
      }
      throw new Error(`Unexpected path: ${url.pathname}`)
    })

    const { WeeklyAnalyticsWorkbench } = await import('@/app/analytics/weekly/weekly-analytics-workbench')
    await renderWithIntl(h(WeeklyAnalyticsWorkbench, { locale: 'zh-CN', referenceUtcDay: '2026-12-15' }), 'zh-CN')

    const pvModule = get('[data-weekly-module="pageviews"]')
    const tpModule = get('[data-weekly-module="top-products"]')
    const rcModule = get('[data-weekly-module="weekly-recipients"]')

    // 401 提供 /login 入口；403 不提供 /login 入口
    const loginLink = get<HTMLAnchorElement>('a[href="/login"]', pvModule)
    expect(loginLink.className).toContain('min-h-11')
    expect(rcModule.querySelector('[role="alert"]')).toBeTruthy()
    expect(rcModule.querySelector('a[href="/login"]')).toBeNull()

    // top-products 503 -> 点击重试恢复
    const tpRetry = get<HTMLButtonElement>('button[data-weekly-retry="top-products"]', tpModule)
    await act(async () => tpRetry.click())
    expect(tpAttempt).toBe(2)
    expect(tpModule.textContent).toContain('prod-pump-09')
  })
})

describe('ADM-ANALYTICS-WEEKLY-UI · 5. 周报订阅收件人 GET / POST / DELETE 全闭环与防重复防连点', () => {
  it('完整闭环：诚实通道提示、UUID 与重复拦截、POST 防连点与回读、404 错误提示、DELETE 移除与回读', async () => {
    let storedRecipients: string[] = [UUID_1]
    let resolveAddPost!: (res: Response) => void
    let postCount = 0
    let deleteCount = 0

    fetcher.mockImplementation((input, init) => {
      const req = input instanceof Request ? input : null
      const url = new URL(req?.url ?? String(input), location.href)
      const method = (init?.method ?? req?.method ?? 'GET').toUpperCase()

      if (url.pathname === '/api/analytics/pageviews') {
        return Promise.resolve(Response.json({ items: [] }))
      }
      if (url.pathname === '/api/analytics/top-products') {
        return Promise.resolve(Response.json({ products: [] }))
      }
      if (url.pathname === '/api/reports/weekly/recipients' && method === 'GET') {
        return Promise.resolve(
          Response.json({
            items: storedRecipients.map((userId) => ({ userId })),
            nextCursor: null,
          }),
        )
      }
      if (url.pathname === '/api/reports/weekly/recipients' && method === 'POST') {
        postCount += 1
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { userId?: string }
        if (parsed.userId === '33333333-3333-4333-8333-333333333333') {
          return Promise.resolve(Response.json({ code: 'not_found' }, { status: 404 }))
        }
        return new Promise<Response>((resolve) => {
          resolveAddPost = (res) => {
            if (parsed.userId && !storedRecipients.includes(parsed.userId)) {
              storedRecipients = [...storedRecipients, parsed.userId]
            }
            resolve(res)
          }
        })
      }
      if (url.pathname.startsWith('/api/reports/weekly/recipients/') && method === 'DELETE') {
        deleteCount += 1
        const targetId = decodeURIComponent(url.pathname.slice('/api/reports/weekly/recipients/'.length))
        storedRecipients = storedRecipients.filter((id) => id !== targetId)
        return Promise.resolve(new Response(null, { status: 204 }))
      }
      return Promise.reject(new Error(`Unexpected ${method} ${url.pathname}`))
    })

    const { WeeklyAnalyticsWorkbench } = await import('@/app/analytics/weekly/weekly-analytics-workbench')
    await renderWithIntl(h(WeeklyAnalyticsWorkbench, { locale: 'zh-CN', referenceUtcDay: '2026-12-15' }), 'zh-CN')

    const rcModule = get('[data-weekly-module="weekly-recipients"]')

    // 1. 外部邮件投递通道未开通诚实提示（且不泄漏 B-007 / B-008 等内部编号）
    const notice = get('[data-weekly-delivery-notice]', rcModule)
    expect(notice.textContent).toContain('收件人名单已持久化保存，外部邮件投递待通道开通后自动生效')
    expect(notice.textContent).not.toMatch(/B-007|B-008|RD29|G4-04/)

    // 初始已加载 UUID_1
    expect(get(`[data-weekly-recipient-row="${UUID_1}"]`, rcModule)).toBeTruthy()

    const form = get<HTMLFormElement>('form[data-weekly-form="add-recipient"]', rcModule)
    const input = get<HTMLInputElement>('input[data-weekly-field="recipient-user-id"]', rcModule)
    const submitBtn = get<HTMLButtonElement>('button[data-weekly-action="add-recipient"]', rcModule)
    expect(input.className).toContain('min-h-11')
    expect(submitBtn.className).toContain('min-h-11')

    // 2. 非法 UUID 拦截：零 POST
    await act(async () => {
      setInputValue(input, 'invalid-member-id')
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(get('[data-weekly-recipient-error]', rcModule).getAttribute('role')).toBe('alert')
    expect(postCount).toBe(0)

    // 3. 重复成员 UUID 拦截（大小写不敏感）：零 POST
    await act(async () => {
      setInputValue(input, UUID_1.toUpperCase())
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(get('[data-weekly-recipient-error]', rcModule).getAttribute('role')).toBe('alert')
    expect(postCount).toBe(0)

    // 4. 合法新成员 UUID 提交 + 连点防重：在途期间再次触发 submit 只发 1 次 POST
    await act(async () => {
      setInputValue(input, UUID_2)
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(postCount).toBe(1)
    expect(submitBtn.disabled).toBe(true)

    await act(async () => {
      resolveAddPost(Response.json({ changed: true }))
    })
    expect(submitBtn.disabled).toBe(false)
    expect(input.value).toBe('')
    expect(get(`[data-weekly-recipient-row="${UUID_2}"]`, rcModule)).toBeTruthy()
    expect(get('[data-weekly-recipient-status]', rcModule).getAttribute('role')).toBe('status')

    // 5. 服务端返回 404（非本租户活跃成员）：保留输入值并显示 role="alert"
    const missingMember = '33333333-3333-4333-8333-333333333333'
    await act(async () => {
      setInputValue(input, missingMember)
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(postCount).toBe(2)
    expect(input.value).toBe(missingMember)
    expect(get('[data-weekly-recipient-error]', rcModule).getAttribute('role')).toBe('alert')

    // 6. DELETE 移除收件人并回读列表
    const removeBtn = get<HTMLButtonElement>(`button[data-weekly-remove="${UUID_1}"]`, rcModule)
    expect(removeBtn.className).toContain('min-h-11')
    await act(async () => removeBtn.click())
    expect(deleteCount).toBe(1)
    expect(rcModule.querySelector(`[data-weekly-recipient-row="${UUID_1}"]`)).toBeNull()
    expect(get(`[data-weekly-recipient-row="${UUID_2}"]`, rcModule)).toBeTruthy()
  })
})

describe('ADM-ANALYTICS-WEEKLY-UI · 6. Tokens v2 零硬编码色值、min-h-11、双语对称与英文零中文泄漏', () => {
  it('weekly 全套文件与双语 JSON 齐备、零硬编码 hex、零内部代号且英文渲染零中文残留', async () => {
    const weeklyDir = join(adminAppDir, 'analytics/weekly')
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'weekly-analytics-workbench.tsx',
      'weekly-analytics-model.ts',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(weeklyDir, file)), `Missing weekly file: ${file}`).toBe(true)
    }

    // 扫描源码零硬编码 hex 色值
    const codeFiles = [
      join(adminAppDir, 'analytics/overview-panel.tsx'),
      ...readdirSync(weeklyDir)
        .filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
        .map((f) => join(weeklyDir, f)),
    ]
    for (const abs of codeFiles) {
      const src = readFileSync(abs, 'utf8')
      expect(src, `${abs} must not contain hardcoded hex colors`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }

    // 校验 overview-messages 与 weekly messages 双语键集严格对称、非空、零内部编号、英文零中文
    const pairs: readonly [string, string, string][] = [
      ['analytics/overview-messages', join(adminAppDir, 'analytics/overview-messages/zh-CN.json'), join(adminAppDir, 'analytics/overview-messages/en.json')],
      ['analytics/weekly/messages', join(weeklyDir, 'messages.zh-CN.json'), join(weeklyDir, 'messages.en.json')],
    ]
    for (const [label, zhPath, enPath] of pairs) {
      const zh = flattenStrings(JSON.parse(readFileSync(zhPath, 'utf8')))
      const en = flattenStrings(JSON.parse(readFileSync(enPath, 'utf8')))
      expect(Object.keys(zh).sort(), `${label} key symmetry`).toEqual(Object.keys(en).sort())
      for (const [k, v] of Object.entries(zh)) {
        expect(v.trim(), `${label} zh:${k}`).not.toBe('')
        expect(v, `${label} zh:${k} internal code leak`).not.toMatch(/\b(?:B-007|B-008|UI-DK-16|RD29|G1-05|G1-06|G4-04)\b/)
      }
      for (const [k, v] of Object.entries(en)) {
        expect(v.trim(), `${label} en:${k}`).not.toBe('')
        expect(v, `${label} en:${k} Chinese leak`).not.toMatch(/[\u4e00-\u9fff]/)
        expect(v, `${label} en:${k} internal code leak`).not.toMatch(/\b(?:B-007|B-008|UI-DK-16|RD29|G1-05|G1-06|G4-04)\b/)
      }
    }

    // 英文模式完整挂载三模块有数据态：零中文残留 + 全交互控件具备 min-h-11
    fetcher.mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href)
      if (url.pathname === '/api/analytics/pageviews') {
        return Response.json({ items: [{ day: '2026-12-14', pageviews: '256' }] })
      }
      if (url.pathname === '/api/analytics/top-products') {
        return Response.json({ products: [{ productId: 'prod-en-01', views: '64' }] })
      }
      if (url.pathname === '/api/reports/weekly/recipients') {
        return Response.json({ items: [{ userId: UUID_1 }], nextCursor: null })
      }
      throw new Error(`Unexpected path: ${url.pathname}`)
    })

    const { WeeklyAnalyticsWorkbench } = await import('@/app/analytics/weekly/weekly-analytics-workbench')
    await renderWithIntl(
      h(WeeklyAnalyticsWorkbench, {
        locale: 'en',
        initialPeriod: '30d',
        referenceUtcDay: '2026-12-15',
      }),
      'en',
    )

    expect(container.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    const controls = Array.from(container.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href]'))
    expect(controls.length).toBeGreaterThan(5)
    for (const ctrl of controls) {
      expect(ctrl.className, `Interactive control <${ctrl.tagName.toLowerCase()}> must include min-h-11`).toContain('min-h-11')
    }
  })
})
