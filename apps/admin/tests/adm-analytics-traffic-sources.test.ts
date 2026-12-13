// @vitest-environment happy-dom
// ADM-ANALYTICS-TRAFFIC-SOURCES · G1-05。真实会话、页面、AppShell 和客户端，只隔离 Next 上下文与 HTTP。
// #314 的 ACTIVE + OWNER 授权、日期范围和租户隔离由 g1-stored-traffic-sources-read.test.ts 走真实数据库验收。
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES, negotiateAdminLocale } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement } from 'react'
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

const endpoint = '/api/analytics/traffic-sources'
const fetcher = vi.fn<typeof fetch>()
const data = (sources: unknown) => Response.json({ sources })
const fail = (status: number, code: string) => Response.json({ code, detail: 'private-context-canary' }, { status })
let session: string
let root: Root
let container: HTMLDivElement

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  const challenge = await startEmailLogin('traffic-source@example.test')
  const signed = await completeEmailLogin(challenge.challengeId, challenge.devCode ?? '')
  if (!signed) throw new Error('未建立本机测试会话')
  session = signed.token
})
beforeEach(() => {
  jar.set(SESSION_COOKIE, session)
  fetcher.mockReset().mockRejectedValue(new Error('unexpected request'))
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

async function mount(locale: EnabledAdminLocale = 'zh-CN') {
  jar.set('locale', locale)
  // 实体页面落地前走原有的 /analytics 通配入口，避免只测独立组件。
  const file = join(dirname(fileURLToPath(import.meta.url)), '../src/app/analytics/page.tsx')
  const path = existsSync(file) ? '../src/app/analytics/page.tsx' : '../src/app/[...section]/page.tsx'
  const { default: page } = await import(path)
  const element: ReactElement<Parameters<typeof AppShell>[0]> = await page({ params: Promise.resolve({ section: ['analytics'] }) })
  expect(element.type).toBe(AppShell)
  expect(element.props.current).toBe('/analytics')
  const children = await AppShell(element.props)
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })))
  const main = container.querySelector('main#main')
  if (!main) throw new Error('Missing merchant main landmark')
  return main
}
function reads(n = 1) {
  expect(fetcher).toHaveBeenCalledTimes(n)
  for (const [input, init] of fetcher.mock.calls) {
    const req = input instanceof Request ? input : null
    const url = new URL(req?.url ?? String(input), location.href)
    expect(url.href).toBe(new URL(endpoint, location.href).href)
    expect((init?.method ?? req?.method ?? 'GET').toUpperCase()).toBe('GET')
    expect(init?.body ?? req?.body ?? null).toBeNull()
    expect(init?.credentials ?? req?.credentials).not.toBe('omit')
    expect(init?.cache ?? req?.cache).toBe('no-store')
  }
}

const empty = /暂无|没有.*记录|no page views|no (?:traffic|data|records)/i
function safe(main: Element) {
  expect(main.innerHTML).not.toMatch(/private-context-canary|hidden\.example\.test|unknown-campaign|visitor-private/)
  expect(main.textContent).not.toMatch(/umami|pdf|unique visitors|conversion rate|访客数|转化率|商户本地时间/i)
  expect(main.querySelector('form,input,textarea,select,[download],[contenteditable=true]')).toBeNull()
}
function rows(main: Element) {
  return Array.from(main.querySelectorAll('tbody tr'), (tr) => {
    const label = tr.querySelector('th[scope="row"]')
    const count = tr.querySelector('td')
    return [label?.textContent?.trim(), count?.textContent?.trim()]
  })
}
function retry(main: Element, name: RegExp = /重试|重新加载/) {
  const b = Array.from(main.querySelectorAll('button')).find((el) => name.test(el.textContent ?? ''))
  if (!b) throw new Error('Expected keyboard-accessible retry button')
  expect(b.disabled).toBe(false)
  expect(b.tabIndex).toBeGreaterThanOrEqual(0)
  return b
}
// 真实接口按浏览量降序、同数按 channel C 排序；选择一组不等于中英文标签序的结果。
const all = [
  { channel: 'REFERRAL', views: '9007199254740993' },
  { channel: 'DIRECT', views: '101' },
  { channel: 'EMAIL', views: '101' },
  { channel: 'ORGANIC_SEARCH', views: '99' },
  { channel: 'OTHER', views: '52' },
  { channel: 'PAID', views: '34' },
  { channel: 'SOCIAL', views: '9' },
]
describe('ADM-ANALYTICS-TRAFFIC-SOURCES · 已记录来源明细', () => {
  it('登录前由真实会话守卫重定向，不查询数据', async () => {
    jar.delete(SESSION_COOKIE)
    await expect(mount()).rejects.toMatchObject({ digest: expect.stringContaining(';/login;') })
    expect(fetcher).not.toHaveBeenCalled()
  })
  it.each([
    [
      'zh-CN',
      /已记录.*来源/,
      /30\s*个?完整\s*UTC\s*[天日]/i,
      /浏览量|浏览次数/,
      ['引荐链接', '直接访问', '电子邮件', '自然搜索', '其他', '付费流量', '社交媒体'],
    ],
    [
      'en',
      /recorded traffic sources/i,
      /30\s+(?:complete|full|completed)\s+UTC\s+days/i,
      /page views/i,
      ['Referrals', 'Direct', 'Email', 'Organic search', 'Other', 'Paid', 'Social media'],
    ],
  ] as const)('%s：仅查询原接口，保留原序和十进制精度，标出完整 UTC 日口径', async (locale, title, period, views, labels) => {
    fetcher.mockResolvedValueOnce(data(all))
    const main = await mount(locale)
    reads()
    expect(main.textContent).toMatch(title)
    expect(main.textContent).toMatch(period)
    expect(main.textContent).toMatch(views)
    expect(rows(main)).toEqual(all.map((item, i) => [labels[i], item.views]))
    expect(main.textContent).not.toMatch(empty)
    safe(main)
  })
  it('缺失的渠道不补零，服务端明确给出的零值不当成空', async () => {
    fetcher.mockResolvedValueOnce(data([{ channel: 'EMAIL', views: '0' }]))
    const main = await mount()
    reads()
    expect(rows(main)).toEqual([['电子邮件', '0']])
    expect(main.textContent).not.toMatch(empty)
    safe(main)
  })
  it('加载中不是空态；空响应不虚构来源、计数或重试', async () => {
    let finish!: (res: Response) => void
    fetcher.mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        finish = resolve
      }),
    )
    const main = await mount('en')
    reads()
    expect(main.textContent).toMatch(/loading/i)
    expect(main.textContent).not.toMatch(empty)
    await act(async () => finish(data([])))
    expect(main.textContent).toMatch(empty)
    expect(main.textContent).not.toMatch(/loading|try again|retry/i)
    expect(rows(main)).toEqual([])
    safe(main)
    reads()
  })
  it('离开页面时取消在途请求，不重发', async () => {
    fetcher.mockReturnValueOnce(new Promise<Response>(() => {}))
    await mount()
    reads()
    const [input, init] = fetcher.mock.calls[0] ?? []
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined)
    expect(signal?.aborted).toBe(false)
    await act(async () => root.render(null))
    expect(signal?.aborted).toBe(true)
    reads()
  })
  it.each([
    [401, 'unauthenticated', /登录/],
    [403, 'forbidden', /权限|无权|所有者|仅限/],
  ] as const)('%i 不冒充无数据或暴露内部详情', async (status, code, message) => {
    fetcher.mockResolvedValueOnce(fail(status, code))
    const main = await mount()
    reads()
    expect(main.textContent).toMatch(message)
    expect(main.textContent).not.toMatch(empty)
    expect(Boolean(main.querySelector('a[href="/login"]'))).toBe(status === 401)
    expect(rows(main)).toEqual([])
    safe(main)
  })
  it('服务暂不可用时等待用户用键盘可达的重试按钮恢复，仅发同一 GET', async () => {
    fetcher.mockResolvedValueOnce(fail(503, 'external_unavailable')).mockResolvedValueOnce(data([{ channel: 'SOCIAL', views: '19' }]))
    const main = await mount('en')
    reads()
    safe(main)
    expect(main.textContent).not.toMatch(empty)
    const trigger = retry(main, /try again|retry|reload/i)
    trigger.focus()
    expect(document.activeElement).toBe(trigger)
    await act(async () => trigger.click())
    reads(2)
    expect(rows(main)).toEqual([['Social media', '19']])
    safe(main)
  })
  it('网络中断不暴露异常或退化为空态', async () => {
    fetcher.mockRejectedValueOnce(new Error('private-context-canary'))
    const main = await mount()
    reads()
    expect(main.textContent).not.toMatch(empty)
    retry(main)
    safe(main)
  })
  it.each([
    ['错误信封', { code: 'private-context-canary' }],
    ['未知来源', { sources: [all[0], { channel: 'hidden.example.test', views: '21' }] }],
    ['重复来源', { sources: [all[0], all[0]] }],
    ['数值而非字符串', { sources: [{ channel: 'EMAIL', views: 12 }] }],
    ['指数记法', { sources: [{ channel: 'DIRECT', views: '1e6' }] }],
    ['负数', { sources: [{ channel: 'DIRECT', views: '-5' }] }],
  ])('%s：不显示部分或猜测的统计，可重新读取', async (_, body) => {
    fetcher.mockResolvedValueOnce(Response.json(body))
    const main = await mount()
    reads()
    expect(main.textContent).not.toMatch(empty)
    expect(rows(main)).toEqual([])
    retry(main)
    safe(main)
  })
  it('不渲染原始来源、推广参数或访客标识', async () => {
    fetcher.mockResolvedValueOnce(
      data([{ channel: 'REFERRAL', views: '23', referrer_host: 'hidden.example.test', utm: { source: 'unknown-campaign' }, visitor_hash: 'visitor-private' }]),
    )
    const main = await mount()
    reads()
    safe(main)
    expect(main.textContent).not.toMatch(empty)
    if (rows(main).length) expect(rows(main)).toEqual([['引荐链接', '23']])
    else retry(main)
  })
})
