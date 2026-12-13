// @vitest-environment happy-dom
// E4-04：原 /quotes 同语言、同一 React 根节点，连续接收两个服务端视图。
// 仅使用合成视图和固定队列响应，不切换客户端 key、不手动卸载、不访问账户或服务。
import { MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import QuotesPage from '@/app/quotes/page'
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

const endpoint = '/api/merchant/disputes/evidence-queue'
const previous = 'e4000004-0000-4000-8000-000000000001'
const current = 'e4000004-0000-4000-8000-000000000002'
const queue = (id: string) => Response.json({ items: [{ id, status: 'OPEN', evidenceDueAt: null, checklist: [] }], hasMore: false })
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

async function render(view: typeof first) {
  readSession.mockResolvedValueOnce(view)
  const page = await QuotesPage()
  expect(page.type).toBe(AppShell)
  expect(page.props.current).toBe('/quotes')
  const children = await AppShell(page.props)
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages, timeZone: 'UTC', children })))
  const main = host.querySelector('main#main')
  if (!main) throw Error('Missing merchant view')
  expect(main.innerHTML).not.toMatch(/fixture-(?:team|member)-[ab]/)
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
function waitForBatch() {
  let finish!: (response: Response) => void
  network.mockReturnValueOnce(
    new Promise<Response>((resolve) => {
      finish = resolve
    }),
  )
  return async (response: Response) => act(async () => finish(response))
}

it('同语言重新解析企业视图后，等待新响应时旧列表立即消失，并按新视图重读一次', async () => {
  network.mockResolvedValueOnce(queue(previous))
  const finish = waitForBatch()
  const a = await render(first)
  expect(a.querySelector('article')?.textContent).toContain(previous)
  reads(1)
  const b = await render(nextTeam)
  expect(b.textContent).not.toContain(previous)
  expect(b.querySelector('article')).toBeNull()
  expect(b.querySelector('[role=status]')?.textContent).toContain(messages.common.loading)
  reads(2)
  await finish(queue(current))
  expect(b.querySelector('article')?.textContent).toContain(current)
  expect(b.textContent).not.toContain(previous)
  reads(2)
})
it('同语言新成员视图不接纳上一次视图的迟到结果', async () => {
  const finish = waitForBatch()
  network.mockResolvedValueOnce(queue(current))
  await render(first)
  reads(1)
  const b = await render(nextMember)
  await finish(queue(previous))
  expect(b.textContent).not.toContain(previous)
  expect(b.querySelector('article')?.textContent).toContain(current)
  expect(b.querySelectorAll('article')).toHaveLength(1)
  reads(2)
})
