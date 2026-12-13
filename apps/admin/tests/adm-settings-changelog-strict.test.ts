// @vitest-environment happy-dom
// A7-06：React 严格模式会重放挂载副作用。按真正发出的请求计数，不把已发再取消算作去重。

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

const endpoint = '/api/changelog'
const session = { tenantId: 'fixture-team', userId: 'fixture-member' }
let root: Root
let host: HTMLDivElement
const reads: Array<{ signal: AbortSignal | null; finish: (r: Response) => void }> = []
beforeEach(() => {
  locale = 'zh-CN'
  reads.length = 0
  readSession.mockReset().mockResolvedValue(session)
  network.mockReset().mockImplementation(
    (input, init) =>
      new Promise<Response>((finish) => {
        const req = input instanceof Request ? input : null
        reads.push({ signal: init?.signal ?? req?.signal ?? null, finish })
      }),
  )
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
    expect(new URL(req?.url ?? String(input), location.href).href).toBe(new URL(endpoint, location.href).href)
    expect((init?.method ?? req?.method ?? 'GET').toUpperCase()).toBe('GET')
    expect(init?.body ?? req?.body ?? null).toBeNull()
    expect(init?.cache ?? req?.cache).toBe('no-store')
  }
})
async function render(lang: EnabledAdminLocale) {
  locale = lang
  const page = await SettingsPage()
  expect(page.type).toBe(AppShell)
  expect(page.props.current).toBe('/settings')
  const children = await AppShell(page.props)
  await act(async () => root.render(h(StrictMode, null, h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children }))))
}
function current(count: number) {
  expect(network).toHaveBeenCalledTimes(count)
  const req = reads[count - 1]
  if (!req?.signal) throw Error('Missing cancellable read')
  expect(req.signal.aborted).toBe(false)
  return req
}
async function complete(req: (typeof reads)[number], lang: EnabledAdminLocale, title: string) {
  await act(async () =>
    req.finish(Response.json({ locale: lang, items: [{ slug: 'sample', title, bodyMd: 'Fixture', publishedAt: '2024-04-22T15:08:14.000Z' }] })),
  )
}
it('真实设置页严格模式首读一次；显式刷新、切换同语言成员及语言各一次，旧请求已取消且晚到无效', async () => {
  await render('zh-CN')
  await complete(current(1), 'zh-CN', '首项内容')
  const main = () => host.querySelector('main#main')?.textContent
  expect(main()).toContain('首项内容')
  const refresh = Array.from(host.querySelectorAll('main button')).find((el) => el.textContent === '刷新')
  if (!(refresh instanceof HTMLButtonElement)) throw Error('Missing refresh')
  await act(async () => refresh.click())
  const oldMember = current(2)
  expect(main()).not.toContain('首项内容')
  readSession.mockResolvedValue({ ...session, userId: 'fixture-member-2' })
  await render('zh-CN')
  expect(oldMember.signal?.aborted).toBe(true)
  const oldLanguage = current(3)
  await render('en')
  expect(oldLanguage.signal?.aborted).toBe(true)
  await complete(current(4), 'en', 'Current view')
  await complete(oldLanguage, 'zh-CN', '旧语言')
  await complete(oldMember, 'zh-CN', '旧成员')
  expect(main()).toContain('Current view')
  expect(main()).not.toMatch(/旧成员|旧语言|首项内容/)
  expect(network).toHaveBeenCalledTimes(4)
})
