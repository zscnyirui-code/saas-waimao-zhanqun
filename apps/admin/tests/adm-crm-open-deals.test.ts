// @vitest-environment happy-dom
// D4-02 · 客户页和商机页的真实 AppShell 与会话守卫；仅提供合成会话和 #490 的离线响应。
// 金额是 0550 的非负 bigint 最小货币单位。这里不读取客户信息、推断阶段、汇总或执行任何更改。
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
const endpoint = '/api/crm/deals/edit-baselines'
const session = { tenantId: 'fixture-team', userId: 'fixture-member' }
const id = (n: number) => 'd4900000-0000-4000-8000-' + String(n).padStart(12, '0')
const blank = (n: number) => ({ id: id(n), expectedNextFollowUpOn: null, expected: null })
const examples = [
  { id: id(101), expectedNextFollowUpOn: '2032-02-29', expected: { amountMinor: '9007199254740993', currency: 'USD' } },
  { id: id(102), expectedNextFollowUpOn: null, expected: { amountMinor: '0', currency: 'JPY' } },
  { id: id(103), expectedNextFollowUpOn: '2026-12-03', expected: { amountMinor: '9223372036854775807', currency: 'EUR' } },
  { id: id(104), expectedNextFollowUpOn: '2027-01-01', expected: null },
  blank(105),
]
const batch = Array.from({ length: 50 }, (_, i) => blank(201 + i))
const cursor = id(250)
const response = (items: unknown, nextCursor: string | null = null) => Response.json({ items, nextCursor })
const copy = {
  'zh-CN': {
    title: /未关闭商机|未结商机|未结束商机|进行中商机|开放商机/,
    own: /本人|我负责|我的|你负责|你的/,
    unit: /最小货币单位|货币最小单位|最小币种单位|币种最小单位/,
    empty: /暂无.*商机|没有.*商机|无未关闭商机|没有.*记录|本页为空/,
    unknown: /未设置|未填写|未提供|暂无|未指定|未安排|未登记|未记录|—/,
    loading: /正在|加载|读取中/,
    failure: /暂时|不可用|无法|失败|异常/,
    cursor: /游标|分页|翻页|位置|失效/,
    login: /登录/,
    deny: /权限|无权/,
    go: /^(查看|读取|加载|查询|显示)/,
    next: /下一页|下一批|继续查看/,
    refresh: /刷新|重新读取|重新加载|重试|返回首页/,
  },
  en: {
    title: /open deals|active deals|open opportunities/i,
    own: /\b(my|your|yours|you|me)\b/i,
    unit: /minor (currency )?units?|smallest (currency )?units?/i,
    empty: /no (?:.* )?(deals|records|results|opportunities)|no more|nothing|page is empty/i,
    unknown: /not (set|available|specified|provided|recorded|scheduled)|none|—/i,
    loading: /loading|reading|retrieving/i,
    failure: /temporar|unavailable|failed|unable|cannot|could not|couldn.t/i,
    cursor: /cursor|page (position|token|expired)|invalid page|pagination|expired|position/i,
    login: /log in|sign in|session expired/i,
    deny: /permission|not authorized|access denied|no access|not allowed/i,
    go: /^(view|show|load|read|check|search|see)\b/i,
    next: /next (page|batch)|^next$/i,
    refresh: /refresh|reload|try again|retry|first page/i,
  },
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
    const query = url.searchParams
    expect(query.getAll('after').length).toBeLessThanOrEqual(1)
    expect(query.getAll('limit')).toEqual(query.has('limit') ? ['50'] : [])
    for (const key of query.keys()) expect(['after', 'limit']).toContain(key)
    expect(url.hash).toBe('')
    expect((init?.method ?? req?.method ?? 'GET').toUpperCase()).toBe('GET')
    expect(init?.body ?? req?.body ?? null).toBeNull()
    expect(init?.credentials ?? req?.credentials).not.toBe('omit')
    expect(init?.cache ?? req?.cache).toBe('no-store')
  }
  expect(localStorage.length).toBe(0)
  expect(sessionStorage.length).toBe(0)
})
async function render(path: '/customers' | '/customers/open-deals' = '/customers/open-deals', lang: EnabledAdminLocale = 'zh-CN') {
  locale = lang
  const viewport = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  viewport.happyDOM.setViewport({ width: lang === 'zh-CN' ? 320 : 1440, height: 820 })
  const entry = '../src/app/customers/open-deals/page.tsx'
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

function requests(...wanted: (string | null)[]) {
  expect(network.mock.calls.map(([input]) => new URL(input instanceof Request ? input.url : String(input), location.href).searchParams.get('after'))).toEqual(
    wanted,
  )
}
function button(main: Element, name: RegExp) {
  return Array.from(main.querySelectorAll('button')).find((b) => name.test(b.textContent?.trim() ?? ''))
}
async function click(main: Element, name: RegExp, twice = false) {
  const b = button(main, name)
  if (!b) throw Error('Missing action ' + name)
  expect(b.type).toBe('button')
  expect(b.disabled).toBe(false)
  focus(b)
  await act(async () => {
    b.click()
    if (twice) b.click()
  })
}
// happy-dom 无默认键盘激活，只在控件未阻止按键时补发一次 click。
async function activate(main: Element, key: 'Enter' | ' ') {
  const b = button(main, copy[locale].go)
  if (!b) throw Error('Missing view action')
  expect(b.type).toBe('button')
  focus(b)
  expect(network).not.toHaveBeenCalled()
  await act(async () => {
    const dispatch = (type: string) => b.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true }))
    const down = dispatch('keydown')
    if (down && key === 'Enter') b.click()
    const up = dispatch('keyup')
    if (down && up && key === ' ') b.click()
  })
}
function safe(main: Element) {
  expect(main.innerHTML).not.toMatch(/fixture-team|fixture-member|private-error-detail|unexpected request|\[object Object\]/i)
  expect(main.querySelector('form,input,select,textarea,[contenteditable=true],[download]')).toBeNull()
  for (const a of main.querySelectorAll('a')) expect(['/customers', '/login']).toContain(a.getAttribute('href'))
  for (const b of main.querySelectorAll('button'))
    expect(b.textContent).not.toMatch(/保存|收款|发送|通知|改期|删除|\b(save|send|notify|reschedule|delete|pay)\b/i)
}
function cleared(main: Element) {
  safe(main)
  expect(main.textContent).not.toMatch(/d4900000-|9007199254740993|9223372036854775807|2032-02-29/)
}
function rows(main: Element, items: typeof examples) {
  safe(main)
  const entries = Array.from(main.querySelectorAll('li,tbody tr')).filter((el) => el.textContent?.includes('d4900000-'))
  expect(entries).toHaveLength(items.length)
  for (const [index, item] of items.entries()) {
    const line = entries[index]
    if (!line) throw Error('Missing deal')
    const text = line.textContent ?? ''
    expect(text).toContain(item.id)
    const day = line.querySelector('time')
    if (item.expectedNextFollowUpOn === null) {
      expect(day).toBeNull()
      expect(text).toMatch(copy[locale].unknown)
    } else {
      expect(day?.dateTime).toBe(item.expectedNextFollowUpOn)
      expect(day?.textContent).toContain(item.expectedNextFollowUpOn)
    }
    const rest = text.replace(item.id, '').replace(item.expectedNextFollowUpOn ?? '', '')
    if (item.expected) {
      expect(rest).toContain(item.expected.currency)
      expect(rest).toMatch(new RegExp('(?:^|[^0-9.,])' + item.expected.amountMinor + '(?![0-9.,])'))
    } else {
      expect(rest).toMatch(copy[locale].unknown)
      expect(rest).not.toMatch(/\d|USD|EUR|JPY/)
    }
  }
}
function feedback(main: Element) {
  return Array.from(main.querySelectorAll('[role=alert],[role=status],[aria-live]'), (el) => el.textContent ?? '').join(' ')
}
it.each(['/customers', '/customers/open-deals'] as const)('%s：未登录由原守卫拦截，零读请求', async (path) => {
  readSession.mockResolvedValueOnce(null)
  await expect(render(path)).rejects.toMatchObject({ digest: expect.stringContaining(';/login;') })
  requests()
})
for (const lang of ['zh-CN', 'en'] as const) {
  const t = copy[lang]
  const show = () => render('/customers/open-deals', lang)
  it(lang + '：原 M10 和客户桌面导入、到期跟进入口保留，不预取商机', async () => {
    const main = await render('/customers', lang)
    expect(main.querySelector('[role=tablist]')).not.toBeNull()
    expect(main.querySelectorAll('a[href="/customers/import"]')).toHaveLength(1)
    expect(main.querySelectorAll('a[href="/customers/follow-ups"]')).toHaveLength(1)
    requests()
  })
  it(lang + '：客户目录有独立键盘可达入口，聚焦不发查询', async () => {
    const main = await render('/customers', lang)
    const links = main.querySelectorAll<HTMLAnchorElement>('a[href="/customers/open-deals"]')
    expect(links).toHaveLength(1)
    const link = links[0]
    if (!link) throw Error('Missing open deals link')
    expect(link.textContent).toMatch(t.title)
    focus(link)
    requests()
  })
  it(lang + '：只有明确激活才读；保持服务器顺序、原日、最小单位整数与币种，区分零和空值', async () => {
    const main = await show()
    expect(main.querySelector('h1')?.textContent).toMatch(t.title)
    const back = main.querySelector<HTMLAnchorElement>('a[href="/customers"]')
    if (!back) throw Error('Missing customers link')
    focus(back)
    cleared(main)
    expect(feedback(main)).not.toMatch(t.empty)
    const finish = pending()
    await activate(main, lang === 'en' ? ' ' : 'Enter')
    requests(null)
    cleared(main)
    expect(feedback(main)).toMatch(t.loading)
    await finish(response(examples))
    rows(main, examples)
    expect(main.textContent).toMatch(t.own)
    expect(main.textContent).toMatch(t.unit)
    expect(button(main, t.next)).toBeUndefined()
    requests(null)
  })
  it(lang + '：显式续页用原 after，换页不拼接，主动刷新回首页，连击不重复取数', async () => {
    const main = await show()
    network.mockResolvedValueOnce(response(batch, cursor))
    await click(main, t.go, true)
    requests(null)
    rows(main, batch)
    const settle = pending()
    await click(main, t.next, true)
    cleared(main)
    requests(null, cursor)
    await settle(response([blank(251)]))
    rows(main, [blank(251)])
    expect(button(main, t.next)).toBeUndefined()
    network.mockResolvedValueOnce(response([]))
    await click(main, t.refresh)
    cleared(main)
    expect(feedback(main)).toMatch(t.empty)
    requests(null, cursor, null)
  })
  it(lang + '：恰有 50 条但 nextCursor 为 null 时没有额外分页', async () => {
    const main = await show()
    network.mockResolvedValueOnce(response(batch))
    await click(main, t.go)
    rows(main, batch)
    expect(button(main, t.next)).toBeUndefined()
    requests(null)
  })
  it.each([400, 401, 403, 503])(lang + '：续页 %i 撤下旧数据，区分游标失效、登录、无权和故障，不自动复发', async (status) => {
    const main = await show()
    const [code, label] =
      status === 400
        ? (['invalid_input', t.cursor] as const)
        : status === 401
          ? (['unauthenticated', t.login] as const)
          : status === 403
            ? (['forbidden', t.deny] as const)
            : (['external_unavailable', t.failure] as const)
    network.mockResolvedValueOnce(response(batch, cursor)).mockResolvedValueOnce(failure(status, code))
    await click(main, t.go)
    rows(main, batch)
    await click(main, t.next)
    cleared(main)
    expect(feedback(main)).toMatch(label)
    expect(feedback(main)).not.toMatch(t.empty)
    expect(Boolean(main.querySelector('a[href="/login"]'))).toBe(status === 401)
    expect(button(main, t.next)).toBeUndefined()
    requests(null, cursor)
  })
  it(lang + '：网络失败不是空列表，显式重新读取才能恢复', async () => {
    const main = await show()
    network.mockRejectedValueOnce(new Error('private-error-detail'))
    await click(main, t.go)
    cleared(main)
    expect(feedback(main)).toMatch(t.failure)
    expect(feedback(main)).not.toMatch(t.empty)
    requests(null)
    network.mockResolvedValueOnce(response(examples))
    await click(main, t.refresh)
    rows(main, examples)
    requests(null, null)
  })
  it.each([
    ['非十进制原串', { amountMinor: 90, currency: 'USD' }],
    ['金额无币种', { amountMinor: '1' }],
  ] as const)(lang + '：异常回包%s不能显示估算金额或空列表', async (_, expected) => {
    const main = await show()
    network.mockResolvedValueOnce(response([{ ...blank(106), expected }]))
    await click(main, t.go)
    cleared(main)
    expect(feedback(main)).toMatch(t.failure)
    expect(feedback(main)).not.toMatch(t.empty)
    requests(null)
  })
  it(lang + '：重建会话视图清空原页，语言切换后旧请求不得替换新结果', async () => {
    const main = await show()
    network.mockResolvedValueOnce(response(examples))
    await click(main, t.go)
    rows(main, examples)
    const another = await show()
    cleared(another)
    requests(null)
    const late = pending()
    await click(another, t.go)
    const changed = await render('/customers/open-deals', lang === 'en' ? 'zh-CN' : 'en')
    cleared(changed)
    requests(null, null)
    network.mockResolvedValueOnce(response([blank(118)]))
    await click(changed, copy[locale].go)
    await late(response(examples))
    rows(changed, [blank(118)])
    expect(changed.textContent).not.toContain(id(101))
    requests(null, null, null)
  })
}
