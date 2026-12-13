// @vitest-environment happy-dom
// D4-02：经真实 M10 /customers、会话守卫与 AppShell 查看本人最早到期的跟进。
// 只隔离 Next 请求上下文、合成身份及 #577 HTTP 返回。不连接真实数据，不改期或发送消息。
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import CustomersPage from '@/app/customers/page'
import { AppShell } from '@/components/app-shell'

const { readSession } = vi.hoisted(() => ({ readSession: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }))
vi.mock('@/server/auth', () => ({ readSession, SESSION_COOKIE: 'admin_session' }))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
let locale: EnabledAdminLocale = 'zh-CN'
vi.mock('next-intl/server', () => ({
  getLocale: async () => locale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) => createTranslator({ locale, messages: MESSAGES[locale], namespace }),
}))

const network = vi.fn<typeof fetch>()
const endpoint = '/api/crm/deals/due-followups'
const session = { tenantId: 'fixture-team', userId: 'fixture-member' }
const prior = '2032-02-28',
  leap = '2032-02-29',
  later = '2032-03-01'
const row = (n: number, expectedNextFollowUpOn = leap) => ({ id: 'd4020000-0000-4000-8000-' + String(n).padStart(12, '0'), expectedNextFollowUpOn })
const mine = [row(98, prior), row(11), row(27)]
const page = (items: typeof mine = mine) => Response.json({ items })
const labels = {
  en: { title: /due follow[- ]ups/i, day: /through date|cutoff date/i, run: /^Search$/i, empty: /no .*follow[- ]ups/i },
  'zh-CN': { title: /到期跟进/, day: /截止日期/, run: /^查询$/, empty: /暂无.*跟进|没有.*跟进/ },
}
const failure = (status: number, code: string) => Response.json({ code, detail: 'private-error-detail' }, { status })
let root: Root
let host: HTMLDivElement
beforeEach(() => {
  locale = 'zh-CN'
  readSession.mockReset().mockResolvedValue(session)
  network.mockReset().mockRejectedValue(new Error('Unexpected request'))
  vi.stubGlobal('fetch', network)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  for (const [input, init] of network.mock.calls) {
    const req = input instanceof Request ? input : null
    const url = new URL(req?.url ?? String(input), location.href)
    expect(url.origin + url.pathname).toBe(new URL(endpoint, location.href).href)
    expect(url.search).toMatch(/^\?throughOn=\d{4}-\d{2}-\d{2}$/)
    expect(url.hash).toBe('')
    expect((init?.method ?? req?.method ?? 'GET').toUpperCase()).toBe('GET')
    expect(init?.body ?? req?.body ?? null).toBeNull()
    expect(init?.credentials ?? req?.credentials).not.toBe('omit')
    expect(init?.cache ?? req?.cache).toBe('no-store')
  }
  expect(localStorage.length).toBe(0)
  expect(sessionStorage.length).toBe(0)
})
async function render(path: '/customers' | '/customers/follow-ups' = '/customers/follow-ups', lang: EnabledAdminLocale = 'zh-CN') {
  locale = lang
  const entry = '../src/app/customers/follow-ups/page.tsx'
  const element: ReactElement<Parameters<typeof AppShell>[0]> =
    path === '/customers' ? await CustomersPage({ searchParams: Promise.resolve({}) }) : await (await import(entry)).default()
  expect(element.type).toBe(AppShell)
  expect(element.props.current).toBe(path)
  const children = await AppShell(element.props)
  await act(async () =>
    root.render(h(StrictMode, null, h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'Pacific/Honolulu', children }))),
  )
  const main = host.querySelector('main#main')
  if (!main) throw Error('Missing main')
  return main
}
function focus(el: HTMLElement) {
  expect(el.tabIndex).toBeGreaterThanOrEqual(0)
  el.focus()
  expect(document.activeElement).toBe(el)
}
function pending() {
  let finish!: (r: Response) => void
  network.mockReturnValueOnce(
    new Promise<Response>((resolve) => {
      finish = resolve
    }),
  )
  return async (response: Response) => act(async () => finish(response))
}
function dates(...wanted: string[]) {
  expect(
    network.mock.calls.map(([input]) => new URL(input instanceof Request ? input.url : String(input), location.href).searchParams.get('throughOn')),
  ).toEqual(wanted)
}
function field(main: Element) {
  const el = main.querySelector<HTMLInputElement>('input[type=date],input[type=text],input:not([type])')
  if (!el) throw Error('Missing calendar date input')
  return el
}
async function change(main: Element, value: string) {
  const input = field(main)
  focus(input)
  expect(input.disabled).toBe(false)
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!set) throw Error('Missing date input setter')
  await act(async () => {
    set.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
}
function action(main: Element, name = labels[locale].run) {
  const el = Array.from(main.querySelectorAll('button')).find((button) => name.test(button.textContent?.trim() ?? ''))
  if (!el) throw Error('Missing read button ' + name)
  return el
}
async function query(main: Element, double = false, name = labels[locale].run) {
  const button = action(main, name)
  focus(button)
  expect(button.disabled).toBe(false)
  await act(async () => {
    button.click()
    if (double) button.click()
  })
}
function safe(main: Element) {
  expect(main.innerHTML).not.toMatch(/private-error-detail|fixture-member|fixture-team|hidden-contact|fixture-amount/i)
  expect(main.querySelector('textarea,select,[download],img,iframe,object')).toBeNull()
  for (const a of main.querySelectorAll('a')) expect(['/customers', '/login']).toContain(a.getAttribute('href'))
  for (const b of main.querySelectorAll('button')) expect(b.textContent).not.toMatch(/改期|通知|下一页|加载更多|reschedule|notify|next page|load more/i)
}
function entries(main: Element) {
  return Array.from(main.querySelectorAll('li,tbody tr')).filter((el) => el.querySelector('time'))
}
function cleared(main: Element) {
  safe(main)
  expect(entries(main)).toHaveLength(0)
  expect(main.textContent).not.toMatch(/d4020000-0000-4000-8000-/)
}
function results(main: Element, items = mine) {
  safe(main)
  const rows = entries(main)
  expect(rows).toHaveLength(items.length)
  for (const [idx, item] of items.entries()) {
    const current = rows[idx]
    expect(current?.textContent).toContain(item.id)
    const day = current?.querySelector('time')
    expect(day?.getAttribute('datetime')).toBe(item.expectedNextFollowUpOn)
    expect(day?.textContent).toContain(item.expectedNextFollowUpOn)
  }
}
function feedback(main: Element) {
  return Array.from(main.querySelectorAll('[role=alert],[role=status],[aria-live]'), (el) => el.textContent).join(' ')
}

it.each(['/customers', '/customers/follow-ups'] as const)('%s：未登录沿用原守卫，不取任何数据', async (path) => {
  readSession.mockResolvedValueOnce(null)
  await expect(render(path)).rejects.toMatchObject({ digest: expect.stringContaining(';/login;') })
  dates()
})
it.each([
  ['zh-CN', 320],
  ['en', 1440],
] as const)('%s 宽 %i：保留 M10 和导入，新增唯一跟进入口；明确选闰日并查询才发一次，显示原序及原日', async (lang, width) => {
  const viewport = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  viewport.happyDOM.setViewport({ width, height: 800 })
  const t = labels[lang]
  const list = await render('/customers', lang)
  expect(list.querySelector('[role=tablist]')).not.toBeNull()
  expect(list.querySelectorAll('a[href="/customers/import"]')).toHaveLength(1)
  const links = list.querySelectorAll<HTMLAnchorElement>('a[href="/customers/follow-ups"]')
  expect(links).toHaveLength(1)
  const link = links[0]
  if (!link) throw Error('Missing due follow-ups entry')
  expect(link.textContent).toMatch(t.title)
  focus(link)
  dates()
  const main = await render('/customers/follow-ups', lang)
  expect(main.querySelector('h1')?.textContent).toMatch(t.title)
  const back = main.querySelector<HTMLAnchorElement>('a[href="/customers"]')
  if (!back) throw Error('Missing customers link')
  focus(back)
  const input = field(main)
  expect(input.value).toBe('')
  const label = Array.from(main.querySelectorAll('label')).find((el) => (input.id && el.htmlFor === input.id) || el.contains(input))
  expect(label?.textContent).toMatch(t.day)
  cleared(main)
  expect(main.textContent).not.toMatch(t.empty)
  await change(main, leap)
  expect(field(main).value).toBe(leap)
  dates()
  const finish = pending()
  await query(main, true)
  dates(leap)
  expect(feedback(main)).toMatch(/加载|读取|查询中|loading|searching/i)
  await finish(page())
  results(main)
  expect(main.textContent).toContain('50')
  await change(main, later)
  cleared(main)
  dates(leap)
  network.mockResolvedValueOnce(page([]))
  await query(main)
  expect(feedback(main)).toMatch(t.empty)
  cleared(main)
  dates(leap, later)
})
it('空值、年零、非闰日、非法月日、非标准日期及时间戳不发送，首末年保持原值', async () => {
  const main = await render()
  for (const raw of ['', '0000-01-01', '2031-02-29', '2100-02-29', '2026-04-31', '2032-13-01', '2032-2-9', '2032-02-29T00:00:00Z']) {
    await change(main, raw)
    await act(async () => action(main).click())
    dates()
  }
  for (const day of ['0001-01-01', '9999-12-31']) {
    const one = [row(18, day)]
    await change(main, day)
    network.mockResolvedValueOnce(page(one))
    await query(main)
    results(main, one)
  }
  dates('0001-01-01', '9999-12-31')
})
it('整批 50 项：先到期的大 ID 在前，日期相同保持服务顺序，没有自造分页、金额、通知或总数', async () => {
  const main = await render()
  await change(main, leap)
  const full = [row(95, prior), row(96, prior), ...Array.from({ length: 48 }, (_, i) => row(i + 1))]
  network.mockResolvedValueOnce(page(full))
  await query(main)
  results(main, full)
  expect(main.textContent).not.toMatch(/共计?\s*50\s*(笔|条)|total\s*:?\s*50/i)
  dates(leap)
})
it.each([
  [401, 'unauthenticated', /登录/],
  [403, 'forbidden', /权限|无权/],
  [400, 'invalid_input', /日期|请求|无效/],
  [503, 'external_unavailable', /暂时|不可用|失败/],
] as const)('原日重查 %i：先清空原数据，401 才显示登录，不自动重放', async (status, code, message) => {
  network.mockResolvedValueOnce(page())
  const main = await render()
  await change(main, leap)
  await query(main)
  results(main)
  const finish = pending()
  await query(main)
  cleared(main)
  await finish(failure(status, code))
  cleared(main)
  expect(feedback(main)).toMatch(message)
  expect(Boolean(main.querySelector('a[href="/login"]'))).toBe(status === 401)
  dates(leap, leap)
  if (status === 503) {
    network.mockResolvedValueOnce(page([row(27)]))
    await query(main, false, /重试/)
    results(main, [row(27)])
    dates(leap, leap, leap)
  }
})
it.each([
  ['网络异常', null],
  ['缺失列表', { other: mine }],
  ['非法 ID', { items: [row(1), { id: 'hidden-contact', expectedNextFollowUpOn: leap }] }],
  ['真实日期缺失', { items: [{ ...row(42), expectedNextFollowUpOn: null }] }],
  ['非法闰日', { items: [row(1, '2031-02-29')] }],
  ['晚于截止日', { items: [row(1, later)] }],
  ['超过 50 项', { items: Array.from({ length: 51 }, (_, i) => row(i + 1)) }],
] as const)('%s：不得部分回显或冒充空结果，显式重试才重读', async (_, body) => {
  const main = await render('/customers/follow-ups', 'en')
  if (body === null) network.mockRejectedValueOnce(new Error('private-error-detail'))
  else network.mockResolvedValueOnce(Response.json(body))
  await change(main, leap)
  await query(main)
  cleared(main)
  expect(feedback(main)).not.toMatch(labels.en.empty)
  expect(feedback(main)).toMatch(/unavailable|unable|couldn.t|failed|invalid|try again/i)
  dates(leap)
  network.mockResolvedValueOnce(page())
  await query(main, false, /Retry/i)
  results(main)
  dates(leap, leap)
})
it('已提交后改日不自动查询，旧结果晚到不能覆盖新日的列表', async () => {
  const main = await render()
  const old = pending()
  await change(main, leap)
  await query(main)
  await change(main, later)
  cleared(main)
  dates(leap)
  const recent = [row(73, later)]
  network.mockResolvedValueOnce(page(recent))
  await query(main)
  results(main, recent)
  await old(page())
  results(main, recent)
  dates(leap, later)
})
it.each(['成员', '企业', '语言'])('同一根重新加载其他%s，清空原视图，未点查询不发送，也不显示旧请求的响应', async (kind) => {
  network.mockResolvedValueOnce(page())
  const main = await render()
  await change(main, leap)
  await query(main)
  results(main)
  const switchScope = () => {
    if (kind === '成员') readSession.mockResolvedValue({ ...session, userId: 'fixture-member-b' })
    if (kind === '企业') readSession.mockResolvedValue({ ...session, tenantId: 'fixture-team-b' })
    return render('/customers/follow-ups', kind === '语言' ? 'en' : 'zh-CN')
  }
  const next = await switchScope()
  cleared(next)
  expect(field(next).value).toBe('')
  dates(leap)
  const old = pending()
  await change(next, leap)
  await query(next)
  readSession.mockResolvedValue(session)
  const back = await render()
  cleared(back)
  expect(field(back).value).toBe('')
  await old(page())
  cleared(back)
  dates(leap, leap)
})
