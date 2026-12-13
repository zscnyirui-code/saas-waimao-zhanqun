// @vitest-environment happy-dom
// C3-08：同一个已保存版本面板既服务首页，又服务通过 pageId 打开的自定义页。
// 挂载真实 EditorPage、AppShell 和 SavedVersions；用合成会话与只读夹具隔离画布和网络。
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
const site = 'c3080041-7000-4000-8000-000000000000'
const home = { id: 'c3080041-7000-4000-8000-000000000001', route: '/', pageType: 'HOME', draftVersion: 21 }
const custom = { id: 'c3080041-7000-4000-8000-000000000002', route: '/about', pageType: 'CUSTOM', draftVersion: 7 }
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

async function open(selected: typeof home, withRows: boolean) {
  const { id, route, draftVersion } = selected
  const page = { root: { props: { title: 'Fixture' } }, content: [] }
  const document = { schemaVersion: 1, locales: { 'zh-CN': page, en: page } }
  if (route === '/') query.mockResolvedValueOnce({ rows: [{ id: site }] })
  query.mockResolvedValueOnce({ rows: [{ id, site_id: site, route, draft_version: draftVersion, draft_data: document }] })
  const element = await EditorPage(route === '/' ? undefined : { searchParams: Promise.resolve({ pageId: id }) })
  expect(element.type).toBe(AppShell)
  expect(element.props.current).toBe('/editor')
  const children = await AppShell(element.props)
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })))
  const title = locale === 'en' ? 'Saved versions' : '已保存版本'
  const section = host.querySelector('main section[aria-label="' + title + '"]')
  const toggle = section?.querySelector<HTMLButtonElement>('button[aria-expanded=false]')
  if (!section || !toggle) throw Error('Missing collapsed saved history')
  expect(network).not.toHaveBeenCalled()
  const versions = withRows ? [{ version: draftVersion, authorType: 'USER', createdAt: timestamp }] : []
  network.mockResolvedValueOnce(Response.json({ currentDraftVersion: draftVersion, versions, nextBefore: null }))
  await act(async () => toggle.click())
  expect(network).toHaveBeenCalledTimes(1)
  const [path, options] = network.mock.calls[0] ?? []
  expect(path).toBe('/api/merchant/pages/' + id + '/saved-versions')
  expect(options?.method ?? 'GET').toBe('GET')
  expect(options?.cache).toBe('no-store')
  expect(options?.body ?? null).toBeNull()
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  expect(section.querySelector('[role=alert]')).toBeNull()
  expect(section.querySelectorAll('time')).toHaveLength(versions.length)
  if (withRows) expect(section.querySelector('time')?.dateTime).toBe(timestamp)
  return Array.from(section.querySelectorAll('p'), (paragraph) => paragraph.textContent).join(' ')
}
for (const lang of ['zh-CN', 'en'] as const) {
  for (const selected of [home, custom]) {
    it.each([true, false])(lang + ' ' + selected.route + ' 已保存版本只说明所选页面，包含所有语言并按设备时区显示（有记录：%s）', async (withRows) => {
      locale = lang
      const text = await open(selected, withRows)
      expect(text).toMatch(lang === 'en' ? /all languages|all language versions|regardless of language/i : /不限语言|所有语[言种]|全部语[言种]|不分语[言种]/)
      expect(text).toMatch(lang === 'en' ? /device.{0,12}time ?zone/i : /设备.{0,5}时区/)
      const homeLabel = lang === 'en' ? /\bhome ?page\b/i : /首页|主页/
      const currentLabel =
        lang === 'en'
          ? /\b(?:this|selected|current|active|open|chosen) page\b|\bpage you(?:’re|'re| are) editing\b/i
          : /(?:当前|本|该|所选|此|这一|这个)(?:编辑的|的)?页/
      if (selected.route !== '/') expect(text).not.toMatch(homeLabel)
      if (selected.route !== '/' || !homeLabel.test(text)) expect(text).toMatch(currentLabel)
    })
  }
}
