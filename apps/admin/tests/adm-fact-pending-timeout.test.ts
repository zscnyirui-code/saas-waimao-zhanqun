// @vitest-environment happy-dom
// #359 / #493 · 挂载真实 /facts，所有会话、只读批次、延迟与时间流逝均为本地合成。
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import FactsPage from '@/app/facts/page'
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
const endpoint = '/api/company/pending-sync-pages'
const session = { tenantId: 'fixture-team', userId: 'fixture-member' }
const failure = (status: number, code: string) => Response.json({ code, detail: 'private-error-detail' }, { status })
let root: Root
let host: HTMLDivElement
beforeEach(() => {
  locale = 'zh-CN'
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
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
  vi.useRealTimers()
  vi.unstubAllGlobals()

  expect(localStorage.length).toBe(0)
  expect(sessionStorage.length).toBe(0)
})
async function render(lang: EnabledAdminLocale = 'zh-CN') {
  locale = lang
  const viewport = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  viewport.happyDOM.setViewport({ width: lang === 'zh-CN' ? 320 : 1440, height: 820 })
  const element: ReactElement<Parameters<typeof AppShell>[0]> = await FactsPage()
  expect(element.type).toBe(AppShell)
  expect(element.props.current).toBe('/facts')
  const children = await AppShell(element.props)
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })))
  const main = host.querySelector('main#main')
  if (!main) throw Error('Missing main')
  return main
}

const id = (i: number) => '50000000-0000-4000-8000-' + String(i).padStart(12, '0')
const row = (n: number) => ({ pageId: id(n), siteId: id(99), route: '/fixture/' + n, draftVersion: n })
const cursor = id(50)
const later = endpoint + '?after=' + cursor
const payload = (indexes: number[], nextCursor: string | null = null) => ({ pages: indexes.map(row), nextCursor })
const batch = (indexes: number[], nextCursor: string | null = null) => Response.json(payload(indexes, nextCursor))
function reads(...paths: string[]) {
  expect(
    network.mock.calls.map(([input, init]) => {
      const req = input instanceof Request ? input : null
      expect((init?.method ?? req?.method ?? 'GET').toUpperCase()).toBe('GET')
      expect(init?.body ?? req?.body ?? null).toBeNull()
      expect(init?.cache ?? req?.cache).toBe('no-store')
      expect(init?.mode ?? req?.mode).toBe('same-origin')
      return new URL(req?.url ?? String(input), location.href).href
    }),
  ).toEqual(paths.map((p) => new URL(p, location.href).href))
}
function signal(index: number) {
  const call = network.mock.calls[index]
  if (!call) throw Error('Missing synthetic request')
  const [input, init] = call
  const next = init?.signal ?? (input instanceof Request ? input.signal : null)
  if (!next) throw Error('Expected abortable read')
  return next
}
function hold<T>() {
  let finish!: (v: T) => void
  const promise = new Promise<T>((resolve) => {
    finish = resolve
  })
  return { promise, send: async (value: T) => act(async () => finish(value)) }
}
function slow() {
  const d = hold<Response>()
  network.mockReturnValueOnce(d.promise)
  return d.send
}
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}
function panel() {
  const el = host.querySelector('section[aria-labelledby=pending-sync-title]')
  if (!el) throw Error('Missing #359 read-only panel')
  expect(el.innerHTML).not.toMatch(/50000000-0000|fixture-team|fixture-member|private-error-detail/)
  return el
}
function rows(...indexes: number[]) {
  expect(Array.from(panel().querySelectorAll('li bdi'), (entry) => entry.textContent)).toEqual(indexes.map((i) => row(i).route))
}
function action(label: string) {
  const button = Array.from(panel().querySelectorAll('button')).find((el) => el.textContent?.trim() === label)
  if (!button) throw Error('Missing action ' + label)
  expect(button.disabled).toBe(false)
  expect(button.getAttribute('aria-disabled')).not.toBe('true')
  return button
}
async function invoke(label: string, twice = false) {
  const button = action(label)
  button.focus()
  await act(async () => {
    button.click()
    if (twice) button.click()
  })
}
for (const lang of ['zh-CN', 'en'] as const) {
  const zh = lang === 'zh-CN'
  const next = zh ? '继续检查' : 'Check more'
  const retry = zh ? '重新加载' : 'Reload'
  const empty = zh ? '暂无待同步的页面' : 'No pages pending sync'
  const done = zh ? '已检查全部草稿' : 'All drafts checked'
  const loading = zh ? '加载中' : 'Loading'
  const failed = zh ? '未能加载草稿清单' : 'Couldn’t load the drafts'
  function waiting() {
    expect(panel().querySelector('[role=status]')?.textContent).toContain(loading)
    expect(panel().querySelector('[role=alert]')).toBeNull()
  }
  function timedOut(index: number) {
    expect(panel().querySelector('[role=status]')?.textContent).not.toContain(loading)
    expect(panel().querySelector('[role=alert]')?.textContent ?? '').toContain(failed)
    expect(panel().textContent).not.toContain(empty)
    expect(panel().textContent).not.toContain(done)
    expect(signal(index).aborted).toBe(true)
    action(retry)
  }
  it(lang + ' · first read hangs, late success cannot replace a manual retry', async () => {
    const first = slow()
    await render(lang)
    await advance(29_999)
    waiting()
    expect(signal(0).aborted).toBe(false)
    await advance(1)
    timedOut(0)
    await advance(60_000)
    reads(endpoint)
    const second = slow()
    await invoke(retry, true)
    reads(endpoint, endpoint)
    await first(batch([1], cursor))
    waiting()
    rows()
    await second(batch([51]))
    await advance(60_000)
    rows(51)
    expect(panel().textContent).toContain(done)
    expect(panel().querySelector('[role=alert]')).toBeNull()
    reads(endpoint, endpoint)
  })
  it(lang + ' · response headers do not restart the 30-second deadline; late parsed values stay out', async () => {
    const deliver = slow()
    await render(lang)
    await advance(26_000)
    const data = hold<ReturnType<typeof payload>>()
    const response = batch([])
    const json = vi.spyOn(response, 'json').mockImplementation(() => data.promise)
    await deliver(response)
    expect(json).toHaveBeenCalledTimes(1)
    await advance(3_999)
    waiting()
    await advance(1)
    timedOut(0)
    network.mockResolvedValueOnce(batch([]))
    await invoke(retry)
    expect(panel().textContent).toContain(empty)
    await data.send(payload([7], cursor))
    rows()
    expect(panel().textContent).toContain(empty)
    reads(endpoint, endpoint)
  })
  it.each([[1], []].map((first) => ({ first, n: first.length })))(
    lang + ' · hung continuation after $n match(es) keeps the scan cursor and rows, never infers completion',
    async ({ first }) => {
      network.mockResolvedValueOnce(batch(first, cursor))
      const expired = slow()
      await render(lang)
      await advance(23_000)
      await invoke(next)
      await advance(29_999)
      waiting()
      rows(...first)
      await advance(1)
      rows(...first)
      timedOut(1)
      await advance(60_000)
      reads(endpoint, later)
      network.mockResolvedValueOnce(batch([51]))
      await invoke(retry, true)
      reads(endpoint, later, later)
      rows(...first, 51)
      expect(panel().textContent).toContain(done)
      await expired(failure(401, 'unauthenticated'))
      rows(...first, 51)
      expect(panel().querySelector('[role=alert]')).toBeNull()
      reads(endpoint, later, later)
    },
  )
  it.each([401, 403])(lang + ' · a current %i on retry clears previously accepted rows and cannot be reversed by a dead reply', async (status) => {
    network.mockResolvedValueOnce(batch([5], cursor))
    const finish = slow()
    await render(lang)
    await invoke(next)
    await advance(30_000)
    timedOut(1)
    rows(5)
    network.mockResolvedValueOnce(failure(status, status === 401 ? 'unauthenticated' : 'forbidden'))
    await invoke(retry)
    await finish(batch([66]))
    await advance(60_000)
    rows()
    expect(panel().querySelector('[role=alert]')?.textContent).toMatch(status === 401 ? /登录|sign in/i : /权限|permission/i)
    expect(panel().querySelector('button')).toBeNull()
    reads(endpoint, later, later)
  })
  it(lang + ' · changing server context expires the old view but not the next request', async () => {
    const first = slow()
    await render(lang)
    await advance(16_000)
    readSession.mockResolvedValue({ ...session, tenantId: 'fixture-team-b' })
    const second = slow()
    await render(lang)
    expect(signal(0).aborted).toBe(true)
    await advance(15_000)
    await first(batch([1]))
    waiting()
    expect(signal(1).aborted).toBe(false)
    await second(batch([7]))
    await advance(60_000)
    rows(7)
    expect(panel().querySelector('[role=alert]')).toBeNull()
    reads(endpoint, endpoint)
  })
  it(lang + ' · completed reads and immediate errors are not subsequently turned into timeouts', async () => {
    network.mockResolvedValueOnce(failure(503, 'external_unavailable'))
    await render(lang)
    expect(panel().querySelector('[role=alert]')?.textContent).toContain(failed)
    // A successful response on the browser clock just before expiry must win.
    network.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          window.setTimeout(() => resolve(batch([])), 29_999)
        }),
    )
    await invoke(retry)
    await advance(29_998)
    waiting()
    await advance(1)
    expect(panel().textContent).toContain(empty)
    await advance(30_001)
    expect(panel().textContent).toContain(empty)
    expect(panel().querySelector('[role=alert]')).toBeNull()
    reads(endpoint, endpoint)
  })
}
