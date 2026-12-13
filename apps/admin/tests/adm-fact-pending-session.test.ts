// @vitest-environment happy-dom
// B3-01 / A2-05：同一 /facts 路由刷新服务端页面时，使用同一个 React root，
// 不在测试中为页面换 key 或卸载面板。只提供合成视图和 #222 响应，不触及真实账户或网络。
import { MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import FactsPage from '@/app/facts/page'
import { AppShell } from '@/components/app-shell'

const { readSession } = vi.hoisted(() => ({ readSession: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))
vi.mock('@/server/auth', () => ({ readSession, SESSION_COOKIE: 'admin_session' }))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
const locale = 'en',
  messages = MESSAGES[locale]
vi.mock('next-intl/server', () => ({
  getLocale: async () => locale,
  getTranslations: async (namespace?: keyof typeof messages) => createTranslator({ locale, messages, namespace }),
}))

const first = { tenantId: 'fixture-team-a', userId: 'fixture-member-a' }
const nextTeam = { ...first, tenantId: 'fixture-team-b' }
const nextMember = { ...first, userId: 'fixture-member-b' }
const id = (n: number) => '70000000-0000-4000-8000-' + String(n).padStart(12, '0')
const row = (n: number, route: string) => ({ siteId: id(100 + n), pageId: id(n), route, draftVersion: n })
const previous = row(1, '/catalog/previous'),
  late = row(51, '/catalog/late'),
  current = row(73, '/catalog/current')
const batch = (pages: (typeof previous)[], nextCursor: string | null = null) => Response.json({ pages, nextCursor })
const endpoint = '/api/company/pending-sync-pages'
const network = vi.fn<typeof fetch>()
let root: Root
let host: HTMLDivElement
beforeEach(() => {
  readSession.mockReset()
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
})

async function render(view: typeof first | null) {
  readSession.mockResolvedValueOnce(view)
  const page = await FactsPage()
  expect(page.type).toBe(AppShell)
  expect(page.props.current).toBe('/facts')
  const children = await AppShell(page.props)
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages, timeZone: 'UTC', children })))
  const main = host.querySelector('main#main')
  if (!main) throw Error('Missing merchant view')
  expect(main.innerHTML).not.toMatch(/fixture-(?:team|member)-[ab]/)
  return main
}
function reads(...urls: string[]) {
  expect(
    network.mock.calls.map(([input, init]) => {
      const req = input instanceof Request ? input : null
      expect((init?.method ?? req?.method ?? 'GET').toUpperCase()).toBe('GET')
      expect(init?.body ?? req?.body ?? null).toBeNull()
      expect(init?.cache ?? req?.cache).toBe('no-store')
      return new URL(req?.url ?? String(input), location.href).href
    }),
  ).toEqual(urls.map((path) => new URL(path, location.href).href))
}
function waitForBatch() {
  let finish!: (response: Response) => void
  network.mockReturnValueOnce(
    new Promise<Response>((resolve) => {
      finish = resolve
    }),
  )
  return async (response: Response) => act(async () => finish(response))
}
async function more(main: Element) {
  const button = Array.from(main.querySelectorAll('button')).find((el) => /check more/i.test(el.textContent ?? ''))
  if (!button) throw Error('Missing #359 continuation')
  await act(async () => button.click())
}
function visible(main: Element) {
  return Array.from(main.querySelectorAll('li bdi'), (el) => el.textContent)
}

it('未登录仍由原守卫转去登录，两个面板均不发请求', async () => {
  await expect(render(null)).rejects.toMatchObject({ digest: expect.stringContaining(';/login;') })
  reads()
})
it('同一成员更换企业视图：等待新首批时旧草稿已清空，只能用新游标继续', async () => {
  network.mockResolvedValueOnce(batch([previous], id(50)))
  const finish = waitForBatch()
  const a = await render(first)
  expect(visible(a)).toEqual([previous.route])
  reads(endpoint)
  const b = await render(nextTeam)
  expect(visible(b)).toEqual([])
  expect(b.textContent).toMatch(/loading/i)
  expect(b.textContent).not.toMatch(/check more|no pages pending sync/i)
  reads(endpoint, endpoint)
  await finish(batch([], id(70)))
  expect(b.textContent).not.toMatch(/no pages pending sync/i)
  network.mockResolvedValueOnce(batch([current]))
  await more(b)
  reads(endpoint, endpoint, endpoint + '?after=' + id(70))
  expect(visible(b)).toEqual([current.route])
})
it('同一企业更换成员视图：旧续页晚到不写入新视图，也不触发额外读取', async () => {
  network.mockResolvedValueOnce(batch([previous], id(50)))
  const finish = waitForBatch()
  network.mockResolvedValueOnce(batch([current]))
  const a = await render(first)
  await more(a)
  const continuation = endpoint + '?after=' + id(50)
  reads(endpoint, continuation)
  const b = await render(nextMember)
  await finish(batch([late]))
  expect(visible(b)).toEqual([current.route])
  expect(b.textContent).not.toContain(previous.route)
  expect(b.textContent).not.toContain(late.route)
  reads(endpoint, continuation, endpoint)
})
it('原首批仍未完成时重新解析视图，旧请求的晚到错误不能清空新结果', async () => {
  const finish = waitForBatch()
  network.mockResolvedValueOnce(batch([current]))
  await render(first)
  reads(endpoint)
  const b = await render(nextTeam)
  await finish(Response.json({ code: 'forbidden' }, { status: 403 }))
  expect(visible(b)).toEqual([current.route])
  expect(b.querySelector('[role=alert]')).toBeNull()
  reads(endpoint, endpoint)
})
it('已返回的权限提示只属于上一次视图，不阻止新成员重新读取首页', async () => {
  network.mockResolvedValueOnce(Response.json({ code: 'forbidden' }, { status: 403 })).mockResolvedValueOnce(batch([]))
  const a = await render(first)
  expect(a.querySelector('[role=alert]')?.textContent).toMatch(/permission/i)
  const b = await render(nextMember)
  expect(b.querySelector('[role=alert]')).toBeNull()
  expect(b.textContent).toMatch(/no pages pending sync/i)
  reads(endpoint, endpoint)
})
