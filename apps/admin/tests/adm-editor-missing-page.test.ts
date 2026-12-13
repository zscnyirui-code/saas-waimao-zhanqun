// @vitest-environment happy-dom
// E1 / C3-10：真实 EditorPage + AppShell、按页读取和 loadHomeDraft；用合成会话、
// 内存查询应答与只观察入参的画布/建首页替身。无需真实草稿、客户端动作或网络。

import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import EditorPage from '@/app/editor/page'
import { AppShell } from '@/components/app-shell'

const { readSession, getDb, listSitePages, canvas, createHome } = vi.hoisted(() => ({
  readSession: vi.fn(),
  getDb: vi.fn(),
  listSitePages: vi.fn(),
  canvas: vi.fn((_props: unknown) => null),
  createHome: vi.fn((_props: unknown) => null),
}))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('@/server/editor-lifecycle', () => ({ listSitePages }))
vi.mock('@/app/editor/editor-client', () => ({ EditorClient: canvas }))
vi.mock('@/app/editor/create-home', () => ({ CreateHome: createHome }))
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

const member = { tenantId: 'c3100000-1000-4000-8000-000000000001', userId: 'c3100000-2000-4000-8000-000000000002' }
const requested = 'c3100000-3000-4000-8000-000000000003'
const homeId = 'c3100000-4000-4000-8000-000000000004'
const siteId = 'c3100000-5000-4000-8000-000000000005'
const page = (title: string) => ({
  root: { props: { title } },
  content: [
    {
      type: 'InquiryForm',
      props: { id: 'form', title: 'Example', extraFields: [], submitLabel: 'Send', consentText: 'Reply only.', successMessage: 'Thanks.' },
    },
  ],
})
const target = {
  id: requested,
  site_id: siteId,
  route: '/about',
  draft_version: 7,
  draft_data: { schemaVersion: 1, locales: { en: page('About example'), 'zh-CN': page('示例介绍') } },
}
const home = {
  ...target,
  id: homeId,
  route: '/',
  draft_version: 21,
  draft_data: { schemaVersion: 1, locales: { en: page('Fixture home'), 'zh-CN': page('合成首页') } },
}
const query = vi.fn<(sql: string, args: readonly unknown[]) => Promise<{ rows: unknown[] }>>()
const asTenant = vi.fn((_ctx: unknown, run: (tx: { query: typeof query }) => Promise<unknown>) => run({ query }))
const db = { asTenant }
const historyLabel = /已保存版本|saved versions/i
const notFound = /页面不存在|未找到页面|页面不可用|无法打开.*页面|page (?:not found|(?:is )?unavailable)/i

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.resetAllMocks()
  locale = 'zh-CN'
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', network.mockRejectedValue(new Error('Unexpected fetch')))
  readSession.mockResolvedValue(member)
  getDb.mockResolvedValue(db)
  query.mockRejectedValue(new Error('unexpected-query-canary'))
  listSitePages.mockResolvedValue([])
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  expect(network).not.toHaveBeenCalled()
  for (const [sql] of query.mock.calls) expect(sql.trim()).toMatch(/^select\b/i)
})
function availableHome() {
  query.mockResolvedValueOnce({ rows: [{ id: siteId }] }).mockResolvedValueOnce({ rows: [home] })
}
function scopedLookup(id = requested) {
  expect(asTenant.mock.calls[0]?.[0]).toMatchObject({ ...member, actor: 'MEMBER', readOnly: true })
  const call = query.mock.calls[0]
  expect(call?.[0]).toMatch(/\bfrom\s+page\b/i)
  expect(call?.[1]).toEqual([id, member.tenantId])
}
async function render(pageId?: string | string[], lang: EnabledAdminLocale = 'zh-CN') {
  locale = lang
  const element = await EditorPage(pageId === undefined ? undefined : { searchParams: Promise.resolve({ pageId }) })
  expect(element.type).toBe(AppShell)
  expect(element.props.current).toBe('/editor')
  const children = await AppShell(element.props)
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })))
  const main = host.querySelector('main#main')
  if (!main) throw Error('Missing editor main')
  expect(main.querySelector('h1')?.textContent).toBe(MESSAGES[locale].editor.title)
  return main
}
function unavailable(main: Element) {
  const t = MESSAGES[locale].editor
  expect(main.textContent).toMatch(
    locale === 'en' ? /page (?:not found|(?:is )?unavailable)|cannot open (?:the |this )?page/i : /页面不存在|未找到页面|页面不可用|无法打开.*页面/,
  )
  for (const text of [
    member.userId,
    member.tenantId,
    requested,
    homeId,
    siteId,
    t.dbMode,
    t.notConnected,
    t.noLocalePage,
    'Fixture home',
    '合成首页',
    'unexpected-query-canary',
  ])
    expect(main.innerHTML.toLowerCase()).not.toContain(text.toLowerCase())
  expect(main.textContent).not.toMatch(/其他租户|已删除|他人|tenant|was deleted|another user|belongs to/i)
  expect(main.textContent).not.toMatch(historyLabel)
  expect(main.querySelector('button,form,textarea,select,[contenteditable=true],[role=toolbar]')).toBeNull()
  expect(canvas).not.toHaveBeenCalled()
  expect(createHome).not.toHaveBeenCalled()
  expect(listSitePages).not.toHaveBeenCalled()
  expect(asTenant).toHaveBeenCalledTimes(1)
  expect(query).toHaveBeenCalledTimes(1)
}

it('仍由原登录守卫先处理，未登录时不打开数据库或挂载画布', async () => {
  readSession.mockResolvedValueOnce(null)
  await expect(render(requested)).rejects.toMatchObject({ digest: expect.stringContaining(';/login;') })
  expect(getDb).not.toHaveBeenCalled()
  expect(query).not.toHaveBeenCalled()
  expect(canvas).not.toHaveBeenCalled()
})
it.each(['zh-CN', 'en'] as const)('%s：指定页正常查无结果，不能把已有首页草稿和版本历史挂到该地址', async (lang) => {
  query.mockResolvedValueOnce({ rows: [] })
  availableHome()
  const main = await render(requested, lang)
  scopedLookup()
  expect.soft(query.mock.calls.map(([, args]) => args)).toEqual([[requested, member.tenantId]])
  expect.soft(canvas.mock.calls.map(([props]) => (props as { persisted?: unknown }).persisted)).toEqual([])
  expect.soft(listSitePages).not.toHaveBeenCalled()
  expect.soft(main.textContent).not.toMatch(historyLabel)
  unavailable(main)
})
it.each(['zh-CN', 'en'] as const)('%s：已接受的带空白大写 UUID 缺失，同一不可用提示，不走建首页分支', async (lang) => {
  query
    .mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce({ rows: [{ id: siteId }] })
    .mockResolvedValueOnce({ rows: [] })
  const main = await render('  ' + requested.toUpperCase() + '  ', lang)
  scopedLookup(requested.toUpperCase())
  expect.soft(createHome).not.toHaveBeenCalled()
  unavailable(main)
})
it('指定页未找到不等同无站点，不启用本地演示', async () => {
  query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] })
  const main = await render(requested)
  scopedLookup()
  expect.soft(canvas.mock.calls.length).toBe(0)
  unavailable(main)
})
it.each(['zh-CN', 'en'] as const)('%s：指定页确实存在，仍预载列表并保持对应页、草稿、路由和历史入口', async (lang) => {
  query.mockResolvedValueOnce({ rows: [target] })
  const main = await render(requested, lang)
  scopedLookup()
  expect(query).toHaveBeenCalledTimes(1)
  expect(listSitePages).toHaveBeenCalledWith(db, member)
  expect(canvas.mock.calls[0]?.[0]).toMatchObject({
    persisted: { pageId: requested, draftVersion: 7 },
    initialPage: target.draft_data.locales[lang],
    locale: lang,
    currentRoute: '/about',
    requiredBlockIds: ['form'],
  })
  expect(main.textContent).toMatch(historyLabel)
  expect(main.textContent).not.toMatch(notFound)
})
it.each([
  ['无参数', undefined],
  ['非 UUID', 'not-a-page'],
  ['空白', '   '],
  ['数组', [requested, homeId]],
] as [string, string | string[] | undefined][])('%s 沿用已有默认首页流程', async (_, input) => {
  availableHome()
  const main = await render(input)
  expect(query.mock.calls.map(([, args]) => args)).toEqual([[member.tenantId], [member.tenantId, siteId]])
  expect(canvas.mock.calls[0]?.[0]).toMatchObject({
    persisted: { pageId: homeId, draftVersion: 21 },
    initialPage: home.draft_data.locales['zh-CN'],
    currentRoute: '/',
  })
  expect(main.textContent).toMatch(historyLabel)
  expect(main.textContent).not.toMatch(notFound)
})
it('无参时站点尚未有首页，仍提供原有建首页入口', async () => {
  query.mockResolvedValueOnce({ rows: [{ id: siteId }] }).mockResolvedValueOnce({ rows: [] })
  const main = await render()
  expect(createHome.mock.calls[0]?.[0]).toMatchObject({ siteId, locale: 'zh-CN' })
  expect(canvas).not.toHaveBeenCalled()
  expect(main.textContent).not.toMatch(notFound)
})
it.each(['zh-CN', 'en'] as const)('%s：已有指定页但尚无当前语言内容，不误报查不到或退回首页', async (lang) => {
  const other = lang === 'en' ? 'zh-CN' : 'en'
  query.mockResolvedValueOnce({ rows: [{ ...target, draft_data: { schemaVersion: 1, locales: { [other]: target.draft_data.locales[other] } } }] })
  const main = await render(requested, lang)
  scopedLookup()
  expect(query).toHaveBeenCalledTimes(1)
  expect(main.textContent).toContain(MESSAGES[lang].editor.noLocalePage)
  expect(main.textContent).not.toMatch(notFound)
  expect(main.textContent).not.toMatch(historyLabel)
  expect(canvas).not.toHaveBeenCalled()
  expect(createHome).not.toHaveBeenCalled()
  expect(listSitePages).not.toHaveBeenCalled()
})
it.each(['连接失败', '读取异常'])('%s 仍进入明确未连接的原演示模式，绝不误报页面缺失或提交持久化 ID', async (mode) => {
  if (mode === '连接失败') getDb.mockRejectedValueOnce(new Error('offline-canary'))
  else query.mockRejectedValueOnce(new Error('offline-canary'))
  const main = await render(requested)
  if (mode === '读取异常') scopedLookup()
  expect(main.textContent).toContain(MESSAGES[locale].editor.notConnected)
  expect(main.textContent).not.toMatch(/offline-canary/)
  expect(main.textContent).not.toMatch(notFound)
  expect(main.textContent).not.toMatch(historyLabel)
  expect(canvas.mock.calls[0]?.[0]).toMatchObject({ currentRoute: '/' })
  expect(canvas.mock.calls[0]?.[0]).not.toHaveProperty('persisted')
  expect(createHome).not.toHaveBeenCalled()
  expect(listSitePages).not.toHaveBeenCalled()
})
