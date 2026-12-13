// @vitest-environment happy-dom
// ADM-QUOTE-DISPUTE-EVIDENCE · E4-04。真实会话、页面、AppShell 和客户端，只隔离 Next 上下文与 HTTP。
// #203 的 refund.create/read、OPEN 排序及租户隔离由 e4-dispute-evidence-queue.test.ts 走真实数据库验收。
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

const endpoint = '/api/merchant/disputes/evidence-queue'
const fetcher = vi.fn<typeof fetch>()
const data = (items: unknown, hasMore = false) => Response.json({ items, hasMore })
const fail = (status: number, code: string) => Response.json({ error: code, detail: 'private-context-canary' }, { status })
let session: string
let root: Root
let container: HTMLDivElement

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  const challenge = await startEmailLogin('quote-disputes@example.test')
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
  // 实体页面落地前走原有的 /quotes 通配入口，避免只测独立组件。
  const file = join(dirname(fileURLToPath(import.meta.url)), '../src/app/quotes/page.tsx')
  const path = existsSync(file) ? '../src/app/quotes/page.tsx' : '../src/app/[...section]/page.tsx'
  const { default: page } = await import(path)
  const element: ReactElement<Parameters<typeof AppShell>[0]> = await page({ params: Promise.resolve({ section: ['quotes'] }) })
  expect(element.type).toBe(AppShell)
  expect(element.props.current).toBe('/quotes')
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

const evidence = [
  { item: 'OTHER', status: 'READY' },
  { item: 'COMMUNICATION', status: 'MISSING' },
  { item: 'OTHER', status: 'MISSING' },
  { item: 'PROFORMA_INVOICE', status: 'READY' },
  { item: 'DELIVERY_PROOF', status: 'MISSING' },
  { item: 'OTHER', status: 'READY' },
]
const dispute = (n: number, evidenceDueAt: string | null, checklist = evidence) => ({
  id: 'e4000007-0000-4000-8000-' + String(n).padStart(12, '0'),
  status: 'OPEN',
  evidenceDueAt,
  checklist,
})
const first = dispute(23, '2020-01-01T08:09:10.123Z')
const last = dispute(1, null)
const twenty = [first, ...Array.from({ length: 18 }, (_, i) => dispute(i + 5, '2099-01-02T03:04:05.789Z')), last]
const section = (main: Element) => main.querySelector('[data-dispute-evidence-section]') ?? main
const entries = (main: Element) => Array.from(section(main).querySelectorAll('article'))
function button(main: Element, name: RegExp) {
  const control = Array.from(main.querySelectorAll('button')).find((el) => name.test(el.textContent ?? ''))
  if (!control) throw new Error('Missing control: ' + name)
  expect(control.disabled).toBe(false)
  expect(control.tabIndex).toBeGreaterThanOrEqual(0)
  return control
}
function readOnly(main: Element) {
  const scope = section(main)
  expect(scope.innerHTML).not.toMatch(/private-context-canary|internal-note|private\.example\.test|hidden-reason|private-reference/)
  expect(scope.querySelector('form,input,textarea,select,[download],[contenteditable=true],iframe,embed,object')).toBeNull()
  for (const link of scope.querySelectorAll('a')) expect(link.getAttribute('href')).toBe('/login')
  for (const control of scope.querySelectorAll('button,[role="button"]')) {
    expect(control.textContent).toMatch(/刷新|重新加载|重试|refresh|reload|retry|try again/i)
  }
}

const empty = /暂无待举证|没有待举证|no open disputes/i
const more = /还有更多|more (?:disputes|are available)/i
const reload = /重试|重新加载|retry|try again|reload/i

describe('ADM-QUOTE-DISPUTE-EVIDENCE · 只读争议举证队列', () => {
  it('未登录时由真实会话守卫送回登录页，不发起请求', async () => {
    jar.delete(SESSION_COOKIE)
    await expect(mount()).rejects.toMatchObject({ digest: expect.stringContaining(';/login;') })
    expect(fetcher).not.toHaveBeenCalled()
  })
  it.each([
    [
      'zh-CN',
      /待举证/,
      /未提供截止时间|无截止时间/,
      [/其他.*已准备/, /沟通记录.*待补充/, /其他.*待补充/, /形式发票.*已准备/, /物流签收.*待补充/, /其他.*已准备/],
    ],
    [
      'en',
      /open/i,
      /no deadline|deadline not provided/i,
      [/other.*ready/i, /communication.*missing/i, /other.*missing/i, /pro forma invoice.*ready/i, /delivery proof.*missing/i, /other.*ready/i],
    ],
  ] as const)('%s：严格保留开放案件、过去和空截止时间、重复证据及其顺序', async (locale, open, absent, expected) => {
    fetcher.mockResolvedValueOnce(data([first, last]))
    const main = await mount(locale)
    reads()
    readOnly(main)
    expect(main.textContent).not.toMatch(empty)
    expect(main.textContent).not.toMatch(more)
    const articles = entries(main)
    expect(articles).toHaveLength(2)
    const [a, b] = articles
    if (!a || !b) throw new Error('两笔争议均应保留')
    expect(a.textContent).toContain(first.id)
    expect(b.textContent).toContain(last.id)
    expect(a.textContent).toMatch(open)
    const time = a.querySelector('time')
    expect(time?.getAttribute('datetime')).toBe(first.evidenceDueAt)
    expect(time?.textContent).toMatch(/\d/)
    expect(b.querySelector('time')).toBeNull()
    expect(b.textContent).toMatch(absent)
    const labels = Array.from(a.querySelectorAll('li'), (li) => li.textContent?.replace(/\s+/g, ' '))
    expect(labels).toHaveLength(expected.length)
    expected.forEach((pattern, i) => expect(labels[i]).toMatch(pattern))
  })
  it('合法空清单与二十项清单各自保留，不按默认三项补齐', async () => {
    const full = Array.from({ length: 20 }, () => ({ item: 'OTHER', status: 'READY' }))
    fetcher.mockResolvedValueOnce(data([dispute(1, null, []), dispute(2, null, full)]))
    const main = await mount()
    reads()
    readOnly(main)
    const cards = entries(main)
    expect(cards).toHaveLength(2)
    expect(cards[0]?.querySelectorAll('li')).toHaveLength(0)
    expect(cards[1]?.querySelectorAll('li')).toHaveLength(20)
  })
  it.each([true, false])('按服务端顺序展示 20 笔；仅 hasMore=%s 决定更多提示，不造翻页', async (hasMore) => {
    fetcher.mockResolvedValueOnce(data(twenty, hasMore))
    const main = await mount()
    reads()
    readOnly(main)
    const cards = entries(main)
    expect(cards).toHaveLength(20)
    twenty.forEach((row, i) => expect(cards[i]?.textContent).toContain(row.id))
    expect(more.test(main.textContent ?? '')).toBe(hasMore)
    if (hasMore) expect(main.textContent).toContain('20')
  })
  it('加载时不报空；空响应保持空，不伪造标准三件套或示范争议', async () => {
    let finish!: (response: Response) => void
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
    expect(entries(main)).toHaveLength(0)
    expect(main.textContent).not.toMatch(more)
    readOnly(main)
    reads()
  })
  it.each([
    [401, 'unauthenticated', /登录/],
    [403, 'forbidden', /权限|无权/],
  ] as const)('%i：刷新时立即清除旧争议，身份或权限失效不冒充空结果', async (status, code, message) => {
    let finish!: (response: Response) => void
    fetcher.mockResolvedValueOnce(data([first])).mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        finish = resolve
      }),
    )
    const main = await mount()
    reads()
    expect(main.textContent).toContain(first.id)
    const trigger = button(main, /刷新/)
    trigger.focus()
    expect(document.activeElement).toBe(trigger)
    await act(async () => trigger.click())
    reads(2)
    expect(main.innerHTML).not.toContain(first.id)
    await act(async () => finish(fail(status, code)))
    expect(main.textContent).toMatch(message)
    expect(main.textContent).not.toMatch(empty)
    expect(main.innerHTML).not.toContain(first.id)
    expect(entries(main)).toHaveLength(0)
    expect(Boolean(main.querySelector('a[href="/login"]'))).toBe(status === 401)
    readOnly(main)
    reads(2)
  })
  it('503 仅在用户重试后重新读取同一队列，不显示服务端详情', async () => {
    fetcher.mockResolvedValueOnce(fail(503, 'external_unavailable')).mockResolvedValueOnce(data([last]))
    const main = await mount('en')
    reads()
    readOnly(main)
    expect(main.textContent).not.toMatch(empty)
    await act(async () => button(main, /try again|retry|reload/i).click())
    reads(2)
    expect(main.textContent).toContain(last.id)
    readOnly(main)
  })
  it('断网提示重试；不泄露底层异常', async () => {
    fetcher.mockRejectedValueOnce(new Error('private-context-canary'))
    const main = await mount()
    reads()
    readOnly(main)
    expect(main.textContent).not.toMatch(empty)
    button(main, reload)
  })
  it.each([
    ['非 OPEN', { items: [{ ...first, status: 'WON' }], hasMore: false }],
    ['未知清单项', { items: [{ ...first, checklist: [{ item: 'internal-note', status: 'READY' }] }], hasMore: false }],
    ['未知材料状态', { items: [{ ...first, checklist: [{ item: 'OTHER', status: 'DONE' }] }], hasMore: false }],
    ['错误日期', { items: [{ ...first, evidenceDueAt: 'not-a-date' }], hasMore: false }],
    ['错误响应', { error: 'private-context-canary' }],
    ['错误标志', { items: [first], hasMore: 'false' }],
    ['清单超过上限', { items: [{ ...first, checklist: Array.from({ length: 21 }, () => ({ item: 'OTHER', status: 'READY' })) }], hasMore: false }],
    ['超过上限', { items: [...twenty, dispute(33, null)], hasMore: true }],
  ])('%s：不展示假数据、部分队列或错误状态，允许重试', async (_, payload) => {
    fetcher.mockResolvedValueOnce(Response.json(payload))
    const main = await mount()
    reads()
    readOnly(main)
    expect(entries(main)).toHaveLength(0)
    expect(main.textContent).not.toMatch(empty)
    expect(main.textContent).not.toMatch(more)
    button(main, reload)
  })
  it('不输出支付机构、内部引用、证据备注或下载入口', async () => {
    fetcher.mockResolvedValueOnce(
      data([
        {
          ...first,
          provider_dispute_id: 'private-reference',
          reason_code: 'hidden-reason',
          checklist: [{ item: 'OTHER', status: 'READY', ref: 'https://private.example.test', note: 'internal-note' }],
        },
      ]),
    )
    const main = await mount()
    reads()
    readOnly(main)
    expect(main.textContent).not.toMatch(empty)
    if (entries(main).length) expect(main.textContent).toContain(first.id)
    else button(main, reload)
  })
  it('离开页面取消在途查询，避免重复请求', async () => {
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
})
