// @vitest-environment happy-dom
// C3-08：挂载真实 /editor 服务端入口、登录守卫与 AppShell；隔离会话存储、草稿来源和网络。
// Puck 工作区与新建表单不是历史面板的一部分；原 #202 的权限/数据投影另见 c3-page-saved-version-history.test.ts。
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import EditorPage from '@/app/editor/page'
import { AppShell } from '@/components/app-shell'

const { readSession, loadHomeDraft } = vi.hoisted(() => ({ readSession: vi.fn(), loadHomeDraft: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }))
vi.mock('@/server/auth', () => ({ readSession, SESSION_COOKIE: 'admin_session' }))
vi.mock('@/server/db', () => ({ getDb: async () => ({}) }))
vi.mock('@/server/pages', () => ({ loadHomeDraft }))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
vi.mock('@/app/editor/editor-client', () => ({ EditorClient: () => null }))
vi.mock('@/app/editor/create-home', () => ({ CreateHome: () => null }))
let locale: EnabledAdminLocale = 'zh-CN'
vi.mock('next-intl/server', () => ({
  getLocale: async () => locale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) => createTranslator({ locale, messages: MESSAGES[locale], namespace }),
}))

const merchant = { tenantId: 'fixture-tenant', userId: 'fixture-member' }
const first = 'c3000003-0000-4000-8000-000000000001'
const second = 'c3000003-0000-4000-8000-000000000002'
const siteId = 'c3000002-0000-4000-8000-000000000001'
const home = (pageId = first) => ({
  status: 'ok',
  pageId,
  siteId,
  route: '/',
  draftVersion: 31,
  page: { root: { props: { title: 'Fixture' } }, content: [] },
  factBindings: [],
  factValues: {},
})
const item = (version: number) => ({
  version,
  authorType: ['USER', 'AI', 'SYSTEM'][version % 3],
  createdAt: new Date(Date.UTC(2026, 0, 1, 12, 0) - version * 1000).toISOString(),
})
const range = (last: number, count: number) => Array.from({ length: count }, (_, i) => item(last - i))
const history = (versions: unknown[], nextBefore: unknown = null, currentDraftVersion = 54) => Response.json({ currentDraftVersion, versions, nextBefore })
const head = () => history(range(53, 50), 4)
const failure = (status: number, error: string) => Response.json({ error, detail: 'private-context-canary' }, { status })
const fetcher = vi.fn<typeof fetch>()
const more = /查看更早版本|view older versions/i
const openName = /已保存版本|saved versions/i
let root: Root
let container: HTMLDivElement

beforeEach(() => {
  readSession.mockReset().mockResolvedValue(merchant)
  loadHomeDraft.mockReset().mockResolvedValue(home())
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
  vi.unstubAllGlobals()
})
async function render(lang: EnabledAdminLocale = 'zh-CN') {
  locale = lang
  const element: ReactElement<Parameters<typeof AppShell>[0]> = await EditorPage()
  expect(element.type).toBe(AppShell)
  expect(element.props.current).toBe('/editor')
  const children = await AppShell(element.props)
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })))
  const main = container.querySelector('main#main')
  if (!main) throw new Error('Missing editor main')
  return main
}
function reads(...paths: string[]) {
  expect(fetcher).toHaveBeenCalledTimes(paths.length)
  fetcher.mock.calls.forEach(([input, init], i) => {
    const req = input instanceof Request ? input : null
    const url = new URL(req?.url ?? String(input), location.href)
    expect(url.href).toBe(new URL('/api/merchant/pages/' + paths[i], location.href).href)
    expect((init?.method ?? req?.method ?? 'GET').toUpperCase()).toBe('GET')
    expect(init?.body ?? req?.body ?? null).toBeNull()
    expect(init?.credentials ?? req?.credentials).not.toBe('omit')
    expect(init?.cache ?? req?.cache).toBe('no-store')
  })
}
const base = first + '/saved-versions'
function button(main: Element, pattern: RegExp) {
  const trigger = Array.from(main.querySelectorAll('button')).find((el) => pattern.test(el.textContent ?? ''))
  if (!trigger) throw new Error('Missing button: ' + pattern)
  expect(trigger.disabled).toBe(false)
  expect(trigger.tabIndex).toBeGreaterThanOrEqual(0)
  return trigger
}
async function click(main: Element, pattern: RegExp) {
  const trigger = button(main, pattern)
  trigger.focus()
  expect(document.activeElement).toBe(trigger)
  await act(async () => trigger.click())
}
async function open(lang: EnabledAdminLocale = 'zh-CN') {
  const main = await render(lang)
  reads()
  const pattern = lang === 'en' ? /saved versions/i : /已保存版本/
  expect(button(main, pattern).getAttribute('aria-expanded')).toBe('false')
  await click(main, pattern)
  expect(button(main, pattern).getAttribute('aria-expanded')).toBe('true')
  reads(base)
  return main
}
function safe(main: Element) {
  for (const value of [first, second, siteId, merchant.userId, merchant.tenantId, 'private-context-canary', 'private-author', 'private-draft'])
    expect(main.innerHTML).not.toContain(value)
  expect(main.querySelector('form,input,select,textarea,[download]')).toBeNull()
  for (const action of main.querySelectorAll('button,a,[role=button]'))
    expect(action.textContent).not.toMatch(/恢复|比较|对比|发布|还原|restore|compare|publish|revert/i)
}
function rows(main: Element) {
  return Array.from(main.querySelectorAll('ol li'))
}
function delayed() {
  let finish!: (response: Response) => void
  fetcher.mockReturnValueOnce(
    new Promise<Response>((resolve) => {
      finish = resolve
    }),
  )
  return async (response: Response) => act(async () => finish(response))
}

it('真实守卫先确认登录，未登录不加载草稿或历史', async () => {
  readSession.mockResolvedValue(null)
  await expect(render()).rejects.toMatchObject({ digest: expect.stringContaining(';/login;') })
  expect(loadHomeDraft).not.toHaveBeenCalled()
  reads()
})
it.each(['no_site', 'no_page', 'no_locale', 'offline'])('%s：不出现演示版本入口，不请求历史', async (mode) => {
  if (mode === 'offline') loadHomeDraft.mockRejectedValueOnce(new Error('offline'))
  else loadHomeDraft.mockResolvedValueOnce(mode === 'no_locale' ? { ...home(), page: null } : { status: mode, siteId })
  const main = await render()
  expect(main.textContent).not.toMatch(openName)
  reads()
})
it.each([
  ['zh-CN', /草稿.{0,10}54/, ['用户', 'AI', '系统']],
  ['en', /draft.{0,40}54/i, ['User', 'AI', 'System']],
] as const)('%s：只在用户展开后读取，草稿号和历史行分开，直接使用返回游标', async (lang, draft, authors) => {
  fetcher.mockResolvedValueOnce(head()).mockResolvedValueOnce(history(range(3, 3)))
  const main = await open(lang)
  expect(loadHomeDraft).toHaveBeenCalledWith(expect.anything(), merchant, lang)
  expect(main.textContent).toMatch(draft)
  const list = rows(main)
  expect(list).toHaveLength(50)
  for (const [i, row] of list.entries()) {
    const record = item(53 - i)
    expect(row.textContent).toContain(String(record.version))
    expect(row.textContent).toContain(authors[record.version % 3])
    const time = row.querySelector('time')
    expect(time?.getAttribute('datetime')).toBe(record.createdAt)
    expect(time?.textContent).toMatch(/\d/)
  }
  safe(main)
  await click(main, more)
  reads(base, base + '?before=4')
  expect(rows(main).map((el) => el.querySelector('time')?.getAttribute('datetime'))).toEqual(range(3, 3).map((v) => v.createdAt))
  expect(main.textContent).not.toMatch(more)
  safe(main)
})
it('恰好 50 条但游标为空，不凭数量猜有下页', async () => {
  fetcher.mockResolvedValueOnce(history(range(50, 50)))
  const main = await open()
  expect(rows(main)).toHaveLength(50)
  expect(main.textContent).not.toMatch(more)
  reads(base)
})
it('等待与无保存版本不同；查询时草稿号为零，不伪造已发布版本', async () => {
  const finish = delayed()
  const main = await open('en')
  expect(main.textContent).toMatch(/loading/i)
  expect(main.textContent).not.toMatch(/no saved versions/i)
  await finish(history([], null, 0))
  expect(main.textContent).toMatch(/no saved versions/i)
  expect(main.textContent).toMatch(/draft.{0,40}0/i)
  expect(rows(main)).toHaveLength(0)
  expect(main.textContent).not.toMatch(more)
  safe(main)
})
it.each([
  [401, 'unauthenticated', /登录/],
  [403, 'forbidden', /无权|权限/],
  [404, 'not_found', /不存在|未找到/],
] as const)('%i：续页失去访问权限或页面消失，清除历史，不伪装成空列表', async (status, code, message) => {
  fetcher.mockResolvedValueOnce(head()).mockResolvedValueOnce(failure(status, code))
  const main = await open()
  expect(rows(main)).toHaveLength(50)
  await click(main, more)
  reads(base, base + '?before=4')
  expect(main.textContent).toMatch(message)
  expect(rows(main)).toHaveLength(0)
  expect(main.textContent).not.toMatch(/没有已保存|暂无.*版本|查看更早版本/)
  expect(Boolean(main.querySelector('a[href="/login"]'))).toBe(status === 401)
  safe(main)
})
it('暂时故障不展示内部错误，键盘可达的重试只重发一次读取', async () => {
  fetcher.mockResolvedValueOnce(failure(503, 'external_unavailable')).mockResolvedValueOnce(history([item(1)]))
  const main = await open('en')
  safe(main)
  await click(main, /retry|try again/i)
  reads(base, base)
  expect(rows(main)).toHaveLength(1)
})
it.each([0, -1, 2147483648, '4'])('非法游标 %s 不会发起下一页请求', async (cursor) => {
  fetcher.mockResolvedValueOnce(history(range(53, 50), cursor))
  const main = await open()
  expect(main.textContent).not.toMatch(more)
  reads(base)
  safe(main)
})
it('页面变化后不可使用旧响应覆盖新页面；折叠后清空', async () => {
  const finish = delayed()
  fetcher.mockResolvedValueOnce(history([item(2)]))
  await open()
  loadHomeDraft.mockResolvedValueOnce(home(second))
  const main = await render()
  reads(base)
  expect(button(main, openName).getAttribute('aria-expanded')).toBe('false')
  await click(main, openName)
  reads(base, second + '/saved-versions')
  await finish(head())
  expect(rows(main).map((row) => row.querySelector('time')?.getAttribute('datetime'))).toEqual([item(2).createdAt])
  await click(main, openName)
  expect(rows(main)).toHaveLength(0)
  expect(button(main, openName).getAttribute('aria-expanded')).toBe('false')
  reads(base, second + '/saved-versions')
})
it('同页更换会话成员后不沿用旧历史、游标或展开状态', async () => {
  fetcher.mockResolvedValueOnce(head())
  const main = await open()
  expect(rows(main)).toHaveLength(50)
  readSession.mockResolvedValueOnce({ ...merchant, userId: 'another-member' })
  const updated = await render()
  expect(rows(updated)).toHaveLength(0)
  expect(updated.textContent).not.toMatch(more)
  expect(button(updated, openName).getAttribute('aria-expanded')).toBe('false')
  reads(base)
})
it('未知作者类型或意外内容不能成为真实历史记录', async () => {
  fetcher.mockResolvedValueOnce(history([{ ...item(1), authorType: 'private-author', data: 'private-draft' }]))
  const main = await open()
  expect(rows(main)).toHaveLength(0)
  safe(main)
  button(main, /重试|重新加载/)
})
