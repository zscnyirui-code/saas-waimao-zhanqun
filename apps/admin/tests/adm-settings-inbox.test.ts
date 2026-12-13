// @vitest-environment happy-dom
// A6-01：设置页、登录守卫与原日志同根。只用 #120 的合成回包；无真实消息、对象或写操作。

import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import SettingsPage from '@/app/settings/page'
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

const session = { tenantId: 'fixture-team', userId: 'fixture-member' }
const log = '/api/changelog'

const endpoint = '/api/notifications'
const labels = {
  'zh-CN': {
    toggle: /^站内消息$/,
    newInquiry: /新询盘/,
    published: /网站已发布/,
    other: /通知/,
    read: /已读/,
    unread: /未读/,
    empty: /暂无(站内)?消息|没有(站内)?消息/,
    loading: /加载|读取/,
    retry: /^重试$/,
    unavailable: /暂时|失败|不可用|无法/,
    login: /登录/,
    denied: /权限|无权/,
  },
  en: {
    toggle: /^Inbox$/i,
    newInquiry: /new inquiry/i,
    published: /site published/i,
    other: /notification/i,
    read: /Read/,
    unread: /unread/i,
    empty: /no (in-app )?(messages|notifications)|inbox is empty/i,
    loading: /loading|reading/i,
    retry: /^(retry|try again)$/i,
    unavailable: /temporarily|unavailable|unable|failed|cannot/i,
    login: /sign in|log in/i,
    denied: /permission|access denied/i,
  },
}
const failure = (status: number) =>
  Response.json(
    { code: status === 401 ? 'unauthenticated' : status === 403 ? 'forbidden' : 'external_unavailable', detail: 'private-error-detail' },
    { status },
  )
const pageOf = (...items: unknown[]) => Response.json({ items })
const id = (n: number) => 'a6010001-0000-4000-8000-' + String(n).padStart(12, '0')
const message = { id: id(9), eventType: 'inquiry.received', createdAt: '2025-01-01T00:17:36.874Z', readAt: null }
const published = { id: id(2), eventType: 'site.published', createdAt: message.createdAt, readAt: '2025-01-03T13:29:10.210Z' }
const legacy = { id: id(13), eventType: 'legacy.opaque_event', createdAt: '2024-12-31T23:59:59.000Z', readAt: null }
const summary = { ...legacy, id: id(12), eventType: null, readAt: published.readAt }
const full = Array.from({ length: 50 }, (_, index) => ({
  ...([published, legacy, message, summary][index % 4] ?? message),
  id: id(100 - index),
  createdAt: new Date(Date.parse(message.createdAt) - Math.floor(index / 2) * 60_000).toISOString(),
}))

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
    expect([log, endpoint].map((path) => new URL(path, location.href).href)).toContain(url.href)
    expect((init?.method ?? req?.method ?? 'GET').toUpperCase()).toBe('GET')
    expect(init?.body ?? req?.body ?? null).toBeNull()
    expect(init?.credentials ?? req?.credentials).not.toBe('omit')
    expect(init?.cache ?? req?.cache).toBe('no-store')
  }
  expect(localStorage.length).toBe(0)
  expect(sessionStorage.length).toBe(0)
})
async function render(lang: EnabledAdminLocale = 'zh-CN', initialLog = Response.json({ locale: lang, items: [] })) {
  locale = lang
  network.mockResolvedValueOnce(initialLog)
  const page = await SettingsPage()
  expect(page.type).toBe(AppShell)
  expect(page.props.current).toBe('/settings')
  const children = await AppShell(page.props)
  await act(async () =>
    root.render(h(StrictMode, null, h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'Pacific/Honolulu', children }))),
  )
  const main = host.querySelector('main#main')
  if (!main) throw Error('Missing main')
  return main
}
function calls(...expected: string[]) {
  expect(
    network.mock.calls.map(([input]) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href)
      return url.pathname + url.search
    }),
  ).toEqual(expected)
}
function control(main: Element, label: RegExp) {
  const el = Array.from(main.querySelectorAll('button')).find((b) => label.test(b.textContent?.trim() ?? ''))
  if (!el) throw Error('Missing button ' + label)
  return el
}
async function click(main: Element, label: RegExp, twice = false) {
  const el = control(main, label)
  expect(el.disabled).toBe(false)
  expect(el.tabIndex).toBeGreaterThanOrEqual(0)
  el.focus()
  expect(document.activeElement).toBe(el)
  await act(async () => {
    el.click()
    if (twice) el.click()
  })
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

function closed(main: Element) {
  const toggle = control(main, labels[locale].toggle)
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  cleared(main)
}
function opened(main: Element) {
  const toggle = control(main, labels[locale].toggle)
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  const panel = document.getElementById(toggle.getAttribute('aria-controls') ?? '')
  if (!panel || !main.contains(panel) || panel.hidden) throw Error('No visible controlled inbox region')
  return panel
}
function safe(main: Element) {
  expect(main.innerHTML).not.toMatch(
    /a6010001-|fixture-(?:team|member)|legacy\.opaque_event|inquiry\.received|site\.published|private-error-detail|private-body|private-total/i,
  )
  expect(main.querySelector('form,input,select,textarea,img,iframe,object,video,audio,embed,[download]')).toBeNull()
  for (const link of main.querySelectorAll('a')) expect(link.getAttribute('href')).toBe('/login')
  expect(main.textContent).not.toMatch(/标为已读|全部已读|标记已读|更多消息|加载更多|下一页|未读总数|mark (all )?as read|next page|load more|total unread/i)
}
function cleared(main: Element) {
  safe(main)
  expect(main.querySelector('time')).toBeNull()
  expect(main.textContent).not.toMatch(/新询盘|网站已发布|new inquiry|site published|00:17|23:59/i)
}
function feedback(panel: Element) {
  return Array.from(panel.querySelectorAll('[role=status],[role=alert],[aria-live]'), (el) => el.textContent).join(' ')
}
function verify(main: Element, items: ReadonlyArray<{ createdAt: string; eventType: string | null; readAt: string | null }>) {
  safe(main)
  const panel = opened(main)
  const rows = Array.from(panel.querySelectorAll('li'))
  expect(rows).toHaveLength(items.length)
  const t = labels[locale]
  items.forEach((item, index) => {
    const row = rows[index]
    if (!row) throw Error('Missing notification row')
    const title = item.eventType === 'inquiry.received' ? t.newInquiry : item.eventType === 'site.published' ? t.published : t.other
    expect(row.textContent).toMatch(title)
    expect(row.textContent).toMatch(item.readAt === null ? t.unread : t.read)
    if (item.readAt !== null) expect(row.textContent).not.toMatch(t.unread)
    const stamp = row.querySelector('time')
    expect(stamp?.getAttribute('datetime')).toBe(item.createdAt)
    expect(stamp?.textContent).toContain('UTC')
    expect(stamp?.textContent).toContain(item.createdAt.slice(0, 4))
    expect(stamp?.textContent).toContain(item.createdAt.slice(11, 16))
    expect(row.querySelector('button,a,[role=button]')).toBeNull()
  })
}
async function show(data: Response, lang: EnabledAdminLocale = 'zh-CN') {
  const main = await render(lang)
  closed(main)
  calls(log)
  network.mockResolvedValueOnce(data)
  await click(main, labels[lang].toggle)
  calls(log, endpoint)
  return main
}

it('未登录仍由设置页原守卫处理，站内消息与更新日志均不请求', async () => {
  readSession.mockResolvedValueOnce(null)
  await expect(render()).rejects.toMatchObject({ digest: expect.stringContaining(';/login;') })
  calls()
})
it.each([
  ['zh-CN', 320],
  ['en', 1440],
] as const)('%s 宽 %i：明确展开才取一次，只展示安全名称、原时间与真实已读状态，折叠撤下，再开重新读', async (lang, width) => {
  const viewport = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  viewport.happyDOM.setViewport({ width, height: 800 })
  const main = await render(lang)
  const t = labels[lang]
  closed(main)
  calls(log)
  const finish = pending()
  await click(main, t.toggle)
  calls(log, endpoint)
  expect(feedback(opened(main))).toMatch(t.loading)
  cleared(main)
  const entries = [message, published, legacy, summary]
  await finish(pageOf(...entries))
  verify(main, entries)
  await click(main, t.toggle)
  closed(main)
  calls(log, endpoint)
  network.mockResolvedValueOnce(pageOf({ ...message, readAt: published.readAt }))
  await click(main, t.toggle)
  verify(main, [{ ...message, readAt: published.readAt }])
  calls(log, endpoint, endpoint)
})
it.each(['zh-CN', 'en'] as const)('%s：50 条含同刻不同事件保持原顺序，不推总数、翻页或自动标已读', async (lang) => {
  const main = await show(pageOf(...full), lang)
  verify(main, full)
  expect(opened(main).textContent).not.toMatch(/(?:未读|unread)\s*[:：]?\s*\d+\s*(条|messages)|\d+\s*(?:条未读|unread messages)/i)
  calls(log, endpoint)
})
it.each(['zh-CN', 'en'] as const)('%s：只有确实返回空列表才显示空态', async (lang) => {
  const main = await show(pageOf(), lang)
  cleared(main)
  expect(feedback(opened(main))).toMatch(labels[lang].empty)
  expect(opened(main).querySelector('[role=alert]')).toBeNull()
})
it.each([
  ['zh-CN', 401],
  ['zh-CN', 403],
  ['en', 401],
  ['en', 403],
] as const)('%s 失权 %i：旧消息和迟到的上一次结果均不保留，不自动重发', async (lang, status) => {
  const main = await show(pageOf(message), lang)
  verify(main, [message])
  const t = labels[lang]
  await click(main, t.toggle)
  const finish = pending()
  await click(main, t.toggle)
  await click(main, t.toggle)
  network.mockResolvedValueOnce(failure(status))
  await click(main, t.toggle)
  await finish(pageOf(published))
  cleared(main)
  expect(feedback(main)).toMatch(status === 401 ? t.login : t.denied)
  expect(Boolean(main.querySelector('a[href="/login"]'))).toBe(status === 401)
  calls(log, endpoint, endpoint, endpoint)
})
it.each(['zh-CN', 'en'] as const)('%s：临时故障非空态，只有显式重试才再次读', async (lang) => {
  const main = await show(failure(503), lang)
  const t = labels[lang]
  cleared(main)
  expect(feedback(opened(main))).toMatch(t.unavailable)
  expect(opened(main).textContent).not.toMatch(t.empty)
  const finish = pending()
  await click(opened(main), t.retry, true)
  calls(log, endpoint, endpoint)
  await finish(pageOf(published))
  verify(main, [published])
  calls(log, endpoint, endpoint)
})
it.each([
  ['请求中断', null],
  ['缺少集合', {}],
  ['记录无有效 ID', { items: [{ ...message, id: 'unknown' }] }],
  ['事件非文本', { items: [{ ...message, eventType: 123 }] }],
  ['无创建时刻', { items: [{ ...message, createdAt: null }] }],
  ['错误创建日期', { items: [{ ...message, createdAt: '2025-02-29T12:00:00.000Z' }] }],
  ['已读时间异常', { items: [message, { ...published, readAt: 'later' }] }],
  ['重复标识', { items: [message, { ...message, eventType: null }] }],
  ['超过上限', { items: [...full, message] }],
] as const)('%s：不可显示半份数据或虚构空态', async (_, data) => {
  const main = await render()
  if (data === null) network.mockRejectedValueOnce(new Error('private-error-detail'))
  else network.mockResolvedValueOnce(Response.json(data))
  await click(main, labels[locale].toggle)
  cleared(main)
  expect(feedback(opened(main))).toMatch(labels[locale].unavailable)
  expect(opened(main).textContent).not.toMatch(labels[locale].empty)
  calls(log, endpoint)
})
it('无关扩展字段不会带入正文、总数、链接、动作或后续读取', async () => {
  const main = await show(
    Response.json({ items: [{ ...message, payload: { body: 'private-body', url: 'https://private-body.example.test' } }], total: 'private-total' }),
  )
  safe(main)
  const panel = opened(main)
  if (panel.querySelector('li')) verify(main, [message])
  else expect(feedback(panel)).toMatch(labels[locale].unavailable)
  calls(log, endpoint)
})
it.each(['成员', '企业', '语言'])('同根切换%s：清空已读视图并保持关闭，迟到结果无效', async (change) => {
  const main = await show(pageOf(message))
  verify(main, [message])
  if (change === '成员') readSession.mockResolvedValue({ ...session, userId: 'fixture-member-2' })
  if (change === '企业') readSession.mockResolvedValue({ ...session, tenantId: 'fixture-team-2' })
  const next = await render(change === '语言' ? 'en' : 'zh-CN')
  closed(next)
  calls(log, endpoint, log)
  const finish = pending()
  await click(next, labels[locale].toggle)
  readSession.mockResolvedValue(session)
  const back = await render()
  await finish(pageOf(published))
  closed(back)
  calls(log, endpoint, log, endpoint, log)
})
it.each([401, 403])('同页日志手动重试确认 %i，已显示的本人消息撤下', async (status) => {
  const main = await render('zh-CN', failure(503))
  network.mockResolvedValueOnce(pageOf(message))
  await click(main, labels[locale].toggle)
  verify(main, [message])
  network.mockResolvedValueOnce(failure(status))
  await click(main, /^重试$/)
  expect(feedback(main)).toMatch(status === 401 ? /登录/ : /权限|无权/)
  cleared(main)
  calls(log, endpoint, log)
})
it.each([401, 403])('同页日志刷新确认 %i，未完成的本人消息即使晚到也不显示', async (status) => {
  const main = await render()
  const finish = pending()
  await click(main, labels[locale].toggle)
  network.mockResolvedValueOnce(failure(status))
  await click(main, /^刷新$/)
  await finish(pageOf(published))
  expect(feedback(main)).toMatch(status === 401 ? /登录/ : /权限|无权/)
  cleared(main)
  calls(log, endpoint, log)
})
it('读取时收起，迟到结果在折叠后无效；再次展开只认新结果', async () => {
  const main = await render()
  const finish = pending()
  await click(main, labels[locale].toggle)
  await click(main, labels[locale].toggle)
  await finish(pageOf(message))
  closed(main)
  network.mockResolvedValueOnce(pageOf(published))
  await click(main, labels[locale].toggle)
  verify(main, [published])
  calls(log, endpoint, endpoint)
})
