// @vitest-environment happy-dom
// A2-05 / B6-15：同一 React 根连续接收 /products 的同语言服务端视图；测试不换 key、不手工卸载。
// 真实守卫、AppShell 与 PackPreview；会话结果及 #198 HTTP 仅用本地合成样本。

import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, Children, createElement as h, isValidElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import ProductsPage from '@/app/products/page'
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

const first = { tenantId: 'fixture-team-a', userId: 'fixture-member-a' }
const nextTeam = { ...first, tenantId: 'fixture-team-b' }
const nextMember = { ...first, userId: 'fixture-member-b' }

const endpoint = '/api/merchant/industry-pack/upgrade-preview'
const privateView = /fixture-(?:team|member)-[ab]|fixture-detail/
const old = 'previous_catalog',
  current = 'current_catalog'
function pack(packCode: string) {
  return Response.json({
    pinned: { packCode, version: '1.0', status: 'PUBLISHED', publishedAt: '2026-03-01T00:00:00.000Z' },
    candidates: [
      {
        version: packCode === old ? '2.31' : '2.76',
        publishedAt: '2026-04-01T00:00:00.000Z',
        addedCategoryCount: packCode === old ? '919191' : '776655',
        removedCategoryCount: '1',
      },
    ],
    hasMore: false,
  })
}
const denied = (status: number) =>
  Response.json({ error: status === 401 ? 'unauthenticated' : status === 403 ? 'forbidden' : 'external_unavailable', detail: 'fixture-detail' }, { status })
const network = vi.fn<typeof fetch>()
let root: Root
let host: HTMLDivElement
beforeEach(() => {
  locale = 'zh-CN'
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

async function server(session: typeof first | null, lang: EnabledAdminLocale = 'zh-CN') {
  locale = lang
  readSession.mockResolvedValueOnce(session)
  const page = await ProductsPage()
  expect(page.type).toBe(AppShell)
  expect(page.props.current).toBe('/products')
  Children.forEach(page.props.children, (child) => {
    if (isValidElement(child)) expect(JSON.stringify([child.key, child.props])).not.toMatch(privateView)
  })
  return AppShell(page.props)
}
async function render(children: Awaited<ReturnType<typeof server>>, timeZone = 'UTC') {
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone, children })))
  const main = host.querySelector('main#main')
  if (!main) throw Error('Missing product view')
  expect(main.innerHTML).not.toMatch(privateView)
  return main
}
function reads(count: number) {
  expect(
    network.mock.calls.map(([input, init]) => {
      const req = input instanceof Request ? input : null
      expect((init?.method ?? req?.method ?? 'GET').toUpperCase()).toBe('GET')
      expect(init?.body ?? req?.body ?? null).toBeNull()
      expect(init?.cache ?? req?.cache).toBe('no-store')
      expect(init?.credentials ?? req?.credentials).not.toBe('omit')
      return new URL(req?.url ?? String(input), location.href).href
    }),
  ).toEqual(Array.from({ length: count }, () => new URL(endpoint, location.href).href))
}

function pending() {
  let finish!: (response: Response) => void
  network.mockReturnValueOnce(
    new Promise<Response>((resolve) => {
      finish = resolve
    }),
  )
  return async (response: Response) => act(async () => finish(response))
}
function displayed(main: Element, code: string) {
  expect(main.textContent).toContain(code)
  expect(main.querySelector('ol li')?.textContent).toContain(code === old ? '2.31' : '2.76')
  expect(main.querySelector('ol li')?.textContent).toContain(code === old ? '919191' : '776655')
  expect(main.querySelector('[role=alert],a[href="/login"]')).toBeNull()
}
function clear(main: Element) {
  expect(main.innerHTML).not.toMatch(privateView)
  expect(main.textContent).not.toContain(old)
  expect(main.textContent).not.toContain('919191')
  expect(main.querySelector('ol li,time,dl')).toBeNull()
}
function signal() {
  const [input, init] = network.mock.calls[0] ?? []
  return init?.signal ?? (input instanceof Request ? input.signal : null)
}

it('无会话保留原登录跳转，不预读行业包', async () => {
  await expect(server(null)).rejects.toMatchObject({ digest: expect.stringContaining(';/login;') })
  reads(0)
})
it.each(['zh-CN', 'en'] as const)('%s：同一服务端视图只更新本地显示上下文，不再查询、不重置预览', async (lang) => {
  const done = pending()
  const view = await server(first, lang)
  await render(view)
  const main = await render(view, 'Asia/Tokyo')
  expect(signal()?.aborted).toBe(false)
  reads(1)
  await done(pack(old))
  displayed(main, old)
  displayed(await render(view, 'Europe/Berlin'), old)
  reads(1)
  expect(readSession).toHaveBeenCalledTimes(1)
})
it.each([
  ['zh-CN', nextTeam],
  ['en', nextMember],
] as const)('%s：同语言重新解析会话后旧锁定、候选、统计立即撤下，此次只取一次新快照', async (lang, session) => {
  network.mockResolvedValueOnce(pack(old))
  displayed(await render(await server(first, lang)), old)
  const done = pending()
  const main = await render(await server(session, lang))
  clear(main)
  expect(main.textContent).toContain(MESSAGES[lang].common.loading)
  reads(2)
  await done(pack(current))
  displayed(main, current)
  expect(main.textContent).not.toContain(old)
  reads(2)
})
it.each([401, 403, 503])('上个视图的 %i 与登录或重试提示不能挡住新视图自己的读取', async (status) => {
  network.mockResolvedValueOnce(denied(status)).mockResolvedValueOnce(pack(current))
  const before = await render(await server(first))
  expect(before.querySelector('[role=alert]')).not.toBeNull()
  expect(Boolean(before.querySelector('a[href="/login"]'))).toBe(status === 401)
  const main = await render(await server(nextMember))
  displayed(main, current)
  reads(2)
})
it.each([401, 403])('重新读取时当前视图返回 %i，不保留先前可见的同语言预览', async (status) => {
  network.mockResolvedValueOnce(pack(old)).mockResolvedValueOnce(denied(status))
  displayed(await render(await server(first, 'en')), old)
  const main = await render(await server(nextTeam, 'en'))
  clear(main)
  expect(main.querySelector('[role=alert]')?.textContent).toMatch(status === 401 ? /sign in/i : /permission/i)
  expect(Boolean(main.querySelector('a[href="/login"]'))).toBe(status === 401)
  reads(2)
})
it.each(['旧成功', '旧拒绝'])('成员变化后%s晚到不能覆盖当前结果，旧读取及时取消', async (kind) => {
  const done = pending()
  await render(await server(first))
  const previous = signal()
  expect(previous?.aborted).toBe(false)
  network.mockResolvedValueOnce(pack(current))
  const main = await render(await server(nextMember))
  expect.soft(previous?.aborted).toBe(true)
  await done(kind === '旧成功' ? pack(old) : denied(403))
  displayed(main, current)
  expect(main.textContent).not.toContain(old)
  reads(2)
})
