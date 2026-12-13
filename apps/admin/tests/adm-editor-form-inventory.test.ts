// @vitest-environment happy-dom
// C3-12 / D1-12：真实 EditorPage、AppShell、当前页面/站点解析，隔离画布和数据源。
// 仅在手动打开后读取 #197 的已存字段定义，不读任何实际内容或访客填写值。
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import EditorPage from '@/app/editor/page'
import { AppShell } from '@/components/app-shell'

const { readSession, getDb, listSitePages } = vi.hoisted(() => ({ readSession: vi.fn(), getDb: vi.fn(), listSitePages: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('@/server/editor-lifecycle', () => ({ listSitePages }))
vi.mock('@/app/editor/editor-client', () => ({ EditorClient: () => null }))
vi.mock('@/app/editor/create-home', () => ({ CreateHome: () => null }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }))
vi.mock('@/server/auth', () => ({ readSession, SESSION_COOKIE: 'admin_session' }))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
let locale: EnabledAdminLocale = 'zh-CN'
vi.mock('next-intl/server', () => ({
  getLocale: async () => locale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) => createTranslator({ locale, messages: MESSAGES[locale], namespace }),
}))

const member = { tenantId: 'fixture-tenant', userId: 'fixture-writer' }
const site = 'c3120041-7000-4000-8000-000000000000'
const home = { id: 'c3080041-7000-4000-8000-000000000001', route: '/', pageType: 'HOME', draftVersion: 21 }
const custom = { id: 'c3080041-7000-4000-8000-000000000083', route: '/about', pageType: 'CUSTOM', draftVersion: 7 }
const timestamp = '2026-01-01T01:30:00.000Z'
const query = vi.fn()
const network = vi.fn<typeof fetch>()
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.resetAllMocks()
  locale = 'zh-CN'
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', network.mockRejectedValue(new Error('Unexpected request')))
  readSession.mockResolvedValue(member)
  getDb.mockResolvedValue({ asTenant: (_ctx: unknown, run: (tx: { query: typeof query }) => Promise<unknown>) => run({ query }) })
  query.mockRejectedValue(new Error('Unexpected query'))
  listSitePages.mockResolvedValue([home, custom].map(({ id, ...rest }) => ({ ...rest, pageId: id, locales: ['zh-CN', 'en'], updatedAt: timestamp })))
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  for (const [sql] of query.mock.calls) expect(sql).toMatch(/^\s*select\b/i)
})

const page = { root: { props: { title: 'Fixture' } }, content: [] }
async function render(selected = custom, mode: 'ready' | 'missing' | 'no-language' | 'offline' = 'ready') {
  const { id, route, draftVersion } = selected
  if (mode === 'offline') getDb.mockRejectedValueOnce(Error('offline'))
  else {
    if (route === '/') query.mockResolvedValueOnce({ rows: [{ id: site }] })
    const draft = { schemaVersion: 1, locales: mode === 'no-language' ? { 'zh-TW': page } : { 'zh-CN': page, en: page } }
    query.mockResolvedValueOnce({ rows: mode === 'missing' ? [] : [{ id, site_id: site, route, draft_version: draftVersion, draft_data: draft }] })
  }
  const element = await EditorPage(route === '/' ? undefined : { searchParams: Promise.resolve({ pageId: id }) })
  expect(element.type).toBe(AppShell)
  expect(element.props.current).toBe('/editor')
  const children = await AppShell(element.props)
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })))
}

const name = () => (locale === 'en' ? /inquiry form/i : /询[价盘]表单/)
const more = /继续|下一批|更多|continue|next batch|more/i
const retry = /重试|重新读取|retry|try again|reload/i
const main = () => host.querySelector('main') as HTMLElement
const text = () => main().textContent ?? ''
function find(pattern: RegExp) {
  return Array.from(main().querySelectorAll('button')).find((b) => pattern.test(b.textContent ?? ''))
}
function toggle(expanded: boolean) {
  const b = find(name())
  if (!b) throw Error('Missing inquiry form field inventory control on the loaded page')
  expect(b.getAttribute('aria-expanded')).toBe(String(expanded))
  expect(b.tabIndex).toBeGreaterThanOrEqual(0)
  expect(b.disabled).toBe(false)
  return b
}
async function click(button: HTMLButtonElement | undefined) {
  if (!button) throw Error('Missing inventory action')
  await act(async () => button.click())
}
function checkRead(count: number, after?: string) {
  expect(network).toHaveBeenCalledTimes(count)
  const [path, init] = network.mock.calls[count - 1] ?? []
  const req = path instanceof Request ? path : undefined
  const address = new URL(req?.url ?? String(path), window.location.href)
  expect(address.origin).toBe(window.location.origin)
  expect(address.pathname).toBe('/api/merchant/sites/' + site + '/inquiry-form-fields')
  expect(Array.from(address.searchParams.entries()).sort()).toEqual(
    after
      ? [
          ['after', after],
          ['locale', locale],
        ]
      : [['locale', locale]],
  )
  expect(init?.method ?? req?.method ?? 'GET').toBe('GET')
  expect(init?.cache ?? req?.cache).toBe('no-store')
  expect(init?.body ?? req?.body ?? null).toBeNull()
}
function clean() {
  for (const value of [member.userId, member.tenantId, site, home.id, custom.id, 'fixture-block', 'fixture-hidden', cursor])
    expect(main().innerHTML).not.toContain(value)
  expect(main().querySelector('form,input,select,textarea,[download]')).toBeNull()
  expect(text()).not.toMatch(/已发布|已上线|currently published|live on the site/i)
}
const form = (...extraFields: string[]) => ({ blockId: 'fixture-block-' + extraFields.length, extraFields })
const checked = (pageId: string, draftVersion: number, ...forms: ReturnType<typeof form>[]) => ({ pageId, draftVersion, scanState: 'CHECKED', forms })
const data = (...pages: unknown[]) => ({ pages, nextCursor: null })
const here = checked(custom.id, 319, form('phone', 'quantity'))
const others = Array.from({ length: 20 }, (_, i) => checked('c3080041-7000-4000-8000-' + String(i + 1).padStart(12, '0'), 844, form('company')))
const cursor = others[19]?.pageId as string
function respond(body: unknown, status = 200) {
  network.mockResolvedValueOnce(Response.json(body, { status }))
}
function delayed() {
  let resolve!: (r: Response) => void
  network.mockReturnValueOnce(
    new Promise<Response>((done) => {
      resolve = done
    }),
  )
  return async (body: unknown) => {
    await act(async () => resolve(Response.json(body)))
  }
}
async function start(selected = custom) {
  await render(selected)
  expect(network).not.toHaveBeenCalled()
  await click(toggle(false))
  toggle(true)
  checkRead(1)
  clean()
}
it('登录守卫先于查询和面板', async () => {
  readSession.mockResolvedValueOnce(null)
  await expect(EditorPage()).rejects.toThrow()
  expect(getDb).not.toHaveBeenCalled()
  expect(network).not.toHaveBeenCalled()
})
it.each(['missing', 'no-language', 'offline'] as const)('%s：无已加载的本语种页不显示入口或发请求', async (mode) => {
  await render(custom, mode)
  expect(find(name())).toBeUndefined()
  expect(network).not.toHaveBeenCalled()
})

for (const lang of ['zh-CN', 'en'] as const) {
  const en = lang === 'en'
  const noForms = en ? /no inquiry forms?|no forms? (?:found|detected)/i : /没有询[盘价]表单|未(?:找到|发现|检测到)询[盘价]表单|无询[盘价]表单/
  const noExtras = en ? /no (?:extra|additional|optional) fields/i : /无(?:额外|可选|附加)字段|没有(?:额外|可选|附加)字段|未选.*字段/
  const noMatch = en ? /not found|no match|not returned|not listed/i : /未找到|未匹配|未返回|不在.*结果/
  const order = en ? /attachment.*country.*company.*quantity.*phone/i : /附件.*国家.*公司.*数量.*电话/
  const loading = en ? /loading|checking/i : /加载中|正在(?:检查|读取|查询|加载)/
  it(lang + '：默认首页与控件母语一致，读取时的草稿版本、表单与可选字段顺序来自服务端', async () => {
    locale = lang
    respond(data(checked(home.id, 647, form('attachment', 'country', 'company', 'quantity', 'phone'), form()), here))
    await start(home)
    expect(text()).toMatch(en ? /draft.{0,40}647/i : /草稿.{0,40}647/)
    expect(text()).toMatch(order)
    expect(text()).toMatch(noExtras)
    expect(text().search(order)).toBeLessThan(text().search(noExtras))
    expect(text()).not.toContain('319')
    expect(find(more)).toBeUndefined()
    await click(toggle(true))
    toggle(false)
    expect(text()).not.toMatch(order)
    expect(text()).not.toContain('647')
    expect(network).toHaveBeenCalledTimes(1)
  })
  it(lang + '：自定义页在第二批，第一批不可误作无表单，手动续查只用真实游标', async () => {
    locale = lang
    respond({ pages: others, nextCursor: cursor })
    await start()
    expect(text()).not.toContain('844')
    expect(text()).not.toMatch(en ? /company/i : /公司/)
    expect(text()).not.toMatch(noForms)
    expect(text()).not.toMatch(noMatch)
    respond(data(here))
    await click(find(more))
    checkRead(2, cursor)
    expect(text()).toMatch(en ? /phone.*quantity/i : /电话.*数量/)
    expect(text()).toContain('319')
    expect(find(more)).toBeUndefined()
    clean()
  })
  it(lang + '：满批但无游标且不含当前页，不补造下一批或无表单结论', async () => {
    locale = lang
    respond(data(...others))
    await start()
    expect(text()).toMatch(noMatch)
    expect(text()).not.toMatch(noForms)
    expect(text()).not.toContain('844')
    expect(find(more)).toBeUndefined()
  })
  it.each([
    ['NO_DRAFT', en ? /no .*draft|does not have .*draft|draft.*missing/i : /没有.*草稿|暂无.*草稿|无.*草稿|草稿.*缺失/],
    ['INVALID_DRAFT', en ? /invalid|malformed/i : /无效|格式.*异常|不合法/],
    ['OVER_BUDGET', en ? /limit|too large|budget/i : /超出|超过|超限|过大/],
    ['CHECKED', noForms],
  ] as const)(lang + '：区分 %s 与有表单但未选可选字段', async (scanState, expected) => {
    locale = lang
    respond(data({ ...here, scanState, forms: [] }))
    await start()
    expect(text()).toMatch(expected)
    expect(text()).not.toMatch(noExtras)
    if (scanState !== 'CHECKED') expect(text()).not.toMatch(noForms)
  })
  it(lang + '：同页旧请求关闭后晚返回不得覆盖重开结果', async () => {
    locale = lang
    const late = delayed()
    await start()
    expect(text()).toMatch(loading)
    await click(toggle(true))
    respond(data(here))
    await click(toggle(false))
    checkRead(2)
    await late(data(checked(custom.id, 578, form('attachment'))))
    expect(text()).toContain('319')
    expect(text()).not.toContain('578')
    clean()
  })
  it.each([401, 403] as const)(lang + '：%s 失权说明，不泄露响应详情', async (status) => {
    locale = lang
    respond({ error: status === 401 ? 'unauthenticated' : 'forbidden', detail: 'fixture-hidden' }, status)
    await start()
    expect(text()).toMatch(status === 401 ? (en ? /sign in|log in/i : /登录/) : en ? /permission|access denied/i : /权限|无权/)
    expect(text()).not.toMatch(noForms)
  })
}
it.each(['page', 'language', 'session'] as const)('%s 视图重建不沿用在途响应，也不在新上下文自动读取', async (change) => {
  const late = delayed()
  await start()
  if (change === 'language') locale = 'en'
  if (change === 'session') readSession.mockResolvedValue({ ...member, userId: 'fixture-writer-b' })
  const selected = change === 'page' ? home : custom
  await render(selected)
  toggle(false)
  expect(network).toHaveBeenCalledTimes(1)
  respond(data(checked(selected.id, 659, form('quantity'))))
  await click(toggle(false))
  checkRead(2)
  await late(data(here))
  expect(text()).toContain('659')
  expect(text()).not.toContain('319')
  clean()
  locale = 'zh-CN'
  readSession.mockResolvedValue(member)
  await render(custom)
  toggle(false)
  expect(text()).not.toContain('659')
  expect(network).toHaveBeenCalledTimes(2)
})
it.each([
  [503, { error: 'external_unavailable', detail: 'fixture-hidden' }],
  [200, data(checked(custom.id, 319, form('fixture-hidden')))],
  [200, data(...others, here)],
] as const)('%i 异常不能假报或部分展示，仅主动重试', async (status, body) => {
  respond(body, status)
  await start()
  expect(text()).not.toContain('319')
  expect(main().querySelector('[role="alert"]')).not.toBeNull()
  respond(data(here))
  await click(find(retry))
  checkRead(2)
  expect(text()).toContain('319')
  clean()
})
