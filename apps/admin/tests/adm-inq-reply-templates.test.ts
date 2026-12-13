// @vitest-environment happy-dom
// D3-07 / D33：在真实询盘页按需展开清单。#293 和 #568 分别覆盖隔离库与同名跨语言往返；
// 本组只替换会话来源与网络，复用同一 React root，不靠测试卸载组件来清除过期数据。
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import InquiriesPage from '@/app/inquiries/page'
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

const endpoint = '/api/replies/templates'
const identity = { tenantId: 'fixture-team-a', userId: 'fixture-member-a' }
const id = (n: number) => 'd3070003-0000-4000-8000-' + String(n).padStart(12, '0')
const purposes = ['FIRST_REPLY', 'QUOTE_FOLLOW_UP', 'SAMPLE_CONFIRMATION', 'PAYMENT_REMINDER', 'OTHER']
const row = (n: number) => ({
  id: id(n),
  name: n <= 2 ? 'Shared title' : 'Template #' + String(n === 3 ? 303 : n).padStart(3, '0'),
  language: n === 2 ? 'zh-TW' : 'en',
  purpose: n === 1 ? 'QUOTE_FOLLOW_UP' : (purposes[(n - 1) % purposes.length] ?? 'OTHER'),
})
const full = Array.from({ length: 50 }, (_, i) => row(i + 1))
const continuation = endpoint + '?after=' + id(50)
const batch = (items: unknown, nextCursor: string | null = null) => Response.json({ items, nextCursor })
const fail = (status: number) => Response.json({ detail: 'private-detail' }, { status })
const more = /加载更多|更多模板|下一页|继续查看|load more|more templates|show more|next page/i
const reload = /重试|重新加载|重新读取|retry|reload|try again/i
const empty = /(?:没有|暂无|尚无|未保存)(?:已保存的?|可用的?|保存的?|任何)?(?:回复)?模板|no (?:saved |available )?(?:reply )?templates/i
const network = vi.fn<typeof fetch>()
let root: Root
let host: HTMLDivElement

beforeEach(() => {
  locale = 'zh-CN'
  readSession.mockReset().mockResolvedValue(identity)
  network.mockReset().mockRejectedValue(new Error('unexpected request'))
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
  expect(localStorage.length + sessionStorage.length).toBe(0)
  for (const [input, init] of network.mock.calls) {
    const req = input instanceof Request ? input : null
    expect((init?.method ?? req?.method ?? 'GET').toUpperCase()).toBe('GET')
    expect(init?.cache ?? req?.cache).toBe('no-store')
    expect(init?.body ?? req?.body ?? null).toBeNull()
    expect(init?.credentials ?? req?.credentials ?? 'same-origin').toBe('same-origin')
    expect(init?.mode ?? req?.mode).toBe('same-origin')
  }
})
async function render() {
  const page = await InquiriesPage({ searchParams: Promise.resolve({}) })
  expect(page.type).toBe(AppShell)
  expect(page.props.current).toBe('/inquiries')
  const children = await AppShell(page.props)
  await act(async () => root.render(h(StrictMode, null, h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children }))))
  const main = host.querySelector('main#main')
  if (!main) throw Error('Missing inquiries view')
  expect(main.querySelector('[role=tablist]')).not.toBeNull()
  expect(main.querySelector('a[href="/inquiries/escalation"]')).not.toBeNull()
  safe(main)
  return main
}
function reads(...paths: string[]) {
  expect(network.mock.calls.map(([input]) => new URL(input instanceof Request ? input.url : String(input), location.href).href)).toEqual(
    paths.map((path) => new URL(path, location.href).href),
  )
}
function deferred() {
  let finish!: (response: Response) => void
  network.mockReturnValueOnce(
    new Promise<Response>((resolve) => {
      finish = resolve
    }),
  )
  return async (response: Response) => act(async () => finish(response))
}
function safe(main: Element) {
  expect(main.innerHTML).not.toMatch(/fixture-(?:team|member)|private-detail|d3070003-|hidden-(?:body|subject|buyer)/i)
  expect(main.querySelector('form,input,select,textarea,[contenteditable=true]')).toBeNull()
  for (const a of main.querySelectorAll('a')) expect(['/inquiries/escalation', '/site', '/login']).toContain(a.getAttribute('href'))
  for (const button of main.querySelectorAll('button'))
    expect(button.textContent).not.toMatch(/发送|套用|起草|使用模板|编辑|send|apply|compose|use template|edit/i)
}
function toggle(main: Element, expanded = false) {
  const button = main.querySelector<HTMLButtonElement>('button[aria-expanded]')
  if (!button) throw Error('Missing reply templates disclosure in /inquiries')
  expect(button.getAttribute('aria-expanded')).toBe(String(expanded))
  if (!expanded) expect(button.getAttribute('aria-label') ?? button.textContent).toMatch(locale === 'en' ? /reply templates/i : /回复模板/)
  return button
}
function action(main: Element, label: RegExp) {
  return Array.from(main.querySelectorAll<HTMLButtonElement>('button:not([aria-expanded])')).find((button) => label.test(button.textContent ?? ''))
}
async function click(button: HTMLButtonElement | undefined, twice = false) {
  if (!button) throw Error('Expected a visible action')
  expect(button.disabled).toBe(false)
  expect(button.tabIndex).toBeGreaterThanOrEqual(0)
  button.focus()
  expect(document.activeElement).toBe(button)
  await act(async () => {
    button.click()
    if (twice) button.click()
  })
}
async function open() {
  const main = await render()
  reads()
  await click(toggle(main))
  toggle(main, true)
  reads(endpoint)
  safe(main)
  return main
}
function cleared(main: Element) {
  safe(main)
  expect(main.textContent).not.toMatch(/Shared title|Template #|zh-TW|late result/)
  expect(action(main, more)).toBeUndefined()
}

it('未登录从原守卫返回登录页，不读清单', async () => {
  readSession.mockResolvedValueOnce(null)
  await expect(render()).rejects.toMatchObject({ digest: expect.stringContaining(';/login;') })
  reads()
})
it('保留 M02 标签与升级入口，初次打开及切换询盘标签时均不预读', async () => {
  const main = await render()
  await click(main.querySelectorAll<HTMLButtonElement>('[role=tab]')[1])
  reads()
})
it.each([
  ['zh-CN', 320, [/首次回复/, /报价跟进/, /样品确认/, /催付|付款提醒/, /其他/]],
  ['en', 1440, [/first reply|initial reply/i, /quot(?:e|ation) follow.?up/i, /sample confirmation/i, /payment reminder/i, /other/i]],
] as const)('%s 宽 %i：明确展开才读，同名不同语言分别保留，五类用途本地化；连点翻页只取一次', async (lang, width, labels) => {
  locale = lang
  const viewport = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  viewport.happyDOM.setViewport({ width, height: 800 })
  const first = deferred()
  const main = await open()
  expect(main.textContent).toMatch(lang === 'en' ? /loading/i : /加载|读取/)
  expect(main.textContent).not.toMatch(empty)
  await first(batch(full, id(50)))
  const names = main.textContent?.match(/Shared title|Template #\d{3}/g)
  expect(names).toEqual(full.map((entry) => entry.name))
  const rows = Array.from(main.querySelectorAll('li,tr,[role=listitem],[role=row]'), (entry) => entry.textContent ?? '').filter((text) =>
    text.includes('Shared title'),
  )
  expect(rows).toHaveLength(2)
  expect(rows[0]).toMatch(/en/)
  expect(rows[1]).toContain('zh-TW')
  for (const label of labels) expect(main.textContent).toMatch(label)
  expect(main.textContent).not.toMatch(/FIRST_REPLY|QUOTE_FOLLOW_UP|SAMPLE_CONFIRMATION|PAYMENT_REMINDER/)
  safe(main)
  reads(endpoint)
  const last = deferred()
  await click(action(main, more), true)
  reads(endpoint, continuation)
  await last(batch([row(51)]))
  expect(main.textContent?.match(/Template #051/g)).toHaveLength(1)
  expect(action(main, more)).toBeUndefined()
  safe(main)
  reads(endpoint, continuation)
})
it('文本按原样显示，不解析 HTML，不展示清单以外的字段', async () => {
  const name = '<em>Follow up</em>'
  network.mockResolvedValueOnce(batch([{ ...row(5), name, body: 'hidden-body', subject: 'hidden-subject', buyer: 'hidden-buyer' }]))
  const main = await open()
  expect(main.textContent).toContain(name)
  expect(main.querySelector('em')).toBeNull()
})
it.each(['zh-CN', 'en'] as const)('%s：有权但无记录，独立空态，不补默认模板或错误', async (lang) => {
  locale = lang
  network.mockResolvedValueOnce(batch([]))
  const main = await open()
  cleared(main)
  expect(main.textContent).toMatch(empty)
  expect(main.querySelector('[role=alert]')).toBeNull()
})
it.each([
  [401, /登录|sign in/i],
  [403, /权限|无权|permission|access/i],
  [400, /加载|读取|重试|load|try again/i],
  [503, /加载|读取|重试|load|try again/i],
] as const)('续页 %i 清除旧清单与游标，不把拒绝或故障显示为空', async (status, warning) => {
  network.mockResolvedValueOnce(batch(full, id(50))).mockResolvedValueOnce(fail(status))
  const main = await open()
  expect(main.textContent).toContain('Shared title')
  await click(action(main, more))
  cleared(main)
  expect(main.textContent).not.toMatch(empty)
  expect(main.querySelector('[role=alert]')?.textContent).toMatch(warning)
  reads(endpoint, continuation)
})
it('网络错误后明确重试一次；不自动轮询', async () => {
  network.mockRejectedValueOnce(new Error('private-detail')).mockResolvedValueOnce(batch([row(57)]))
  const main = await open()
  expect(main.querySelector('[role=alert]')).not.toBeNull()
  await click(action(main, reload), true)
  reads(endpoint, endpoint)
  expect(main.textContent).toContain(row(57).name)
  expect(main.querySelector('[role=alert]')).toBeNull()
})
it.each([
  ['items 非数组', {}, null],
  ['超过 50 条', [...full, row(51)], null],
  ['游标非 UUID', full, id(50) + '&tenantId=fixture-team-b'],
  ['游标不是末项', full, id(49)],
  ['无效行 ID', [{ ...row(4), id: 'not-a-uuid' }], null],
  ['重复 ID', [row(3), row(3)], null],
  ['倒序', [row(4), row(3)], null],
  ['语言不是文本', [{ ...row(5), language: false }], null],
  ['未知用途', [{ ...row(5), purpose: 'UNKNOWN' }], null],
] as const)('%s：不展示不可信批次，不继续翻页', async (_reason, items, cursor) => {
  network.mockResolvedValueOnce(batch(items, cursor))
  const main = await open()
  cleared(main)
  expect(main.querySelector('[role=alert]')).not.toBeNull()
  expect(main.textContent).not.toMatch(empty)
  reads(endpoint)
})
it('收起已读结果后重新展开，空清单不残留上一批', async () => {
  network.mockResolvedValueOnce(batch(full, id(50))).mockResolvedValueOnce(batch([]))
  const main = await open()
  expect(main.textContent).toContain('Shared title')
  await click(toggle(main, true))
  cleared(main)
  await click(toggle(main))
  cleared(main)
  expect(main.textContent).toMatch(empty)
  reads(endpoint, endpoint)
})
it('续页重放末项不能重复显示或形成循环', async () => {
  network.mockResolvedValueOnce(batch(full, id(50))).mockResolvedValueOnce(batch([row(50)]))
  const main = await open()
  await click(action(main, more))
  cleared(main)
  expect(main.querySelector('[role=alert]')).not.toBeNull()
  reads(endpoint, continuation)
})
it('收起丢弃已读列表和续页；重开只读首页，旧请求晚到也不能覆盖', async () => {
  network.mockResolvedValueOnce(batch(full, id(50)))
  const late = deferred()
  network.mockResolvedValueOnce(batch([row(82)]))
  const main = await open()
  await click(action(main, more))
  await click(toggle(main, true))
  cleared(main)
  reads(endpoint, continuation)
  await click(toggle(main))
  await late(batch([{ ...row(51), name: 'late result' }]))
  expect(main.textContent).toContain(row(82).name)
  expect(main.textContent).not.toMatch(/late result|Shared title/)
  reads(endpoint, continuation, endpoint)
})
it.each(['企业', '成员', '语言'])('同一页面更换%s：清除旧记录和游标，迟到的拒绝不影响新清单', async (change) => {
  network.mockResolvedValueOnce(batch(full, id(50)))
  const late = deferred()
  network.mockResolvedValueOnce(batch([row(92)]))
  const first = await open()
  await click(action(first, more))
  if (change === '语言') locale = 'en'
  else readSession.mockResolvedValue(change === '成员' ? { ...identity, userId: 'fixture-member-b' } : { ...identity, tenantId: 'fixture-team-b' })
  const main = await render()
  cleared(main)
  reads(endpoint, continuation)
  await click(toggle(main))
  await late(fail(403))
  expect(main.textContent).toContain(row(92).name)
  expect(main.querySelector('[role=alert]')).toBeNull()
  reads(endpoint, continuation, endpoint)
})
