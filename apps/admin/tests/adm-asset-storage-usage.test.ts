// @vitest-environment happy-dom
// B5-09：经素材库进入已记录的逻辑字节数视图。用真实 AppShell、登录守卫和原生组件；
// 仅替换本地会话存储、语言和网络，采用 #457 已验收的合成用量。没有真实文件、对象或商户。
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import AssetsPage from '@/app/assets/page'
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

const endpoint = '/api/merchant/assets/storage-usage'
const session = { tenantId: 'fixture-team', userId: 'fixture-member' }
const large = { assetBytes: '9223372036854775811', renditionBytes: '9223372036854775813', totalBytes: '18446744073709551624' }
const normal = { assetBytes: '202', renditionBytes: '31', totalBytes: '233' }
const zero = { assetBytes: '0', renditionBytes: '0', totalBytes: '0' }
const labels = {
  en: { title: /Storage usage/i, unit: /logical bytes/i, rows: [/assets/i, /renditions/i, /total/i], refresh: /Refresh/i, retry: /Retry/i },
  'zh-CN': { title: /存储用量/, unit: /逻辑字节/, rows: [/素材/, /派生文件/, /合计/], refresh: /刷新/, retry: /重试/ },
}
const failure = (status: number, error: string) => Response.json({ error, detail: 'private-error-detail' }, { status })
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
    expect(url.href).toBe(new URL(endpoint, location.href).href)
    expect((init?.method ?? req?.method ?? 'GET').toUpperCase()).toBe('GET')
    expect(init?.body ?? req?.body ?? null).toBeNull()
    expect(init?.credentials ?? req?.credentials).not.toBe('omit')
    expect(init?.cache ?? req?.cache).toBe('no-store')
  }
  expect(localStorage.length).toBe(0)
  expect(sessionStorage.length).toBe(0)
})
async function render(path: '/assets' | '/assets/usage' = '/assets/usage') {
  const entry = '../src/app/assets/usage/page.tsx'
  const page: ReactElement<Parameters<typeof AppShell>[0]> =
    path === '/assets' ? await AssetsPage({ searchParams: Promise.resolve({}) }) : await (await import(entry)).default()
  expect(page.type).toBe(AppShell)
  expect(page.props.current).toBe(path)
  const children = await AppShell(page.props)
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })))
  const main = host.querySelector('main#main')
  if (!main) throw Error('Missing main landmark')
  return main
}
function focus(el: HTMLElement) {
  expect(el.tabIndex).toBeGreaterThanOrEqual(0)
  el.focus()
  expect(document.activeElement).toBe(el)
}
function button(main: Element, name: RegExp) {
  const control = Array.from(main.querySelectorAll<HTMLButtonElement>('button[data-slot=button]')).find((el) => name.test(el.textContent ?? ''))
  if (!control) throw Error('Missing usage action ' + name)
  expect(control.disabled).toBe(false)
  focus(control)
  return control
}
async function click(main: Element, name: RegExp) {
  const control = button(main, name)
  await act(async () => control.click())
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
function onlyUsage(main: Element) {
  expect(main.innerHTML).not.toMatch(/fixture-team|fixture-member|private-error-detail|object-key-canary|bucket-canary/)
  expect(main.querySelector('form,input,textarea,select,[download],img,video,audio,iframe,object')).toBeNull()
  for (const link of main.querySelectorAll('a')) expect(['/assets', '/login']).toContain(link.getAttribute('href'))
  for (const action of main.querySelectorAll('button')) expect(action.textContent).toMatch(/刷新|重试|加载|读取|Refresh|Retry|Loading/i)
}
function rows(main: Element, usage: typeof large) {
  onlyUsage(main)
  expect(main.textContent).toMatch(labels[locale].unit)
  const data = Array.from(main.querySelectorAll('[data-slot=data-row]'), (node) => node.textContent ?? '')
  expect(data).toHaveLength(3)
  const expected = [usage.assetBytes, usage.renditionBytes, usage.totalBytes]
  for (const [i, label] of labels[locale].rows.entries()) {
    const row = data.find((value) => label.test(value))
    expect(row?.match(/[0-9]+/g)).toEqual([expected[i]])
  }
}
function noRows(main: Element) {
  onlyUsage(main)
  expect(main.querySelector('[data-slot=data-row]')).toBeNull()
  for (const value of Object.values(large)) expect(main.textContent).not.toContain(value)
  expect(main.textContent).not.toMatch(/\b0\s*bytes?\b|0\s*字节/i)
}
it.each(['/assets', '/assets/usage'] as const)('%s：未登录仍由原守卫重定向，不查询用量', async (path) => {
  readSession.mockResolvedValueOnce(null)
  await expect(render(path)).rejects.toMatchObject({ digest: expect.stringContaining(';/login;') })
  expect(network).not.toHaveBeenCalled()
})
it.each([
  ['zh-CN', 320],
  ['en', 1440],
] as const)('%s，宽 %i：入口与返回均可聚焦；仅进入详情后读取，保留精确三行，刷新能显示真实零值', async (lang, width) => {
  locale = lang
  const viewport = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  viewport.happyDOM.setViewport({ width, height: 820 })
  const list = await render('/assets')
  expect(list.querySelector('[role=tablist]')).not.toBeNull()
  const entry = list.querySelector<HTMLAnchorElement>('a[href="/assets/usage"]')
  if (!entry) throw Error('Missing usage link')
  expect(entry.textContent).toMatch(labels[lang].title)
  focus(entry)
  expect(network).not.toHaveBeenCalled()
  const finish = pending()
  const main = await render()
  expect(main.querySelector('h1')?.textContent).toMatch(labels[lang].title)
  const back = main.querySelector<HTMLAnchorElement>('a[href="/assets"]')
  if (!back) throw Error('Missing assets link')
  focus(back)
  noRows(main)
  expect(main.querySelector('[role=status]')?.textContent).toMatch(/加载|读取|loading/i)
  expect(network).toHaveBeenCalledTimes(1)
  await finish(Response.json(large))
  rows(main, large)
  const refresh = pending()
  await click(main, labels[lang].refresh)
  noRows(main)
  await refresh(Response.json(zero))
  rows(main, zero)
  expect(network).toHaveBeenCalledTimes(2)
})
it.each([
  [401, 'unauthenticated', /登录/],
  [403, 'forbidden', /无权|权限/],
  [503, 'external_unavailable', /暂时|不可用/],
] as const)('刷新收到 %i：移除历史字节和内部消息，只有未登录可转登录', async (status, code, message) => {
  network.mockResolvedValueOnce(Response.json(large)).mockResolvedValueOnce(failure(status, code))
  const main = await render()
  rows(main, large)
  await click(main, labels['zh-CN'].refresh)
  noRows(main)
  expect(main.querySelector('[role=alert]')?.textContent).toMatch(message)
  expect(Boolean(main.querySelector('a[href="/login"]'))).toBe(status === 401)
  expect(network).toHaveBeenCalledTimes(2)
  if (status === 503) {
    network.mockResolvedValueOnce(Response.json(normal))
    await click(main, labels['zh-CN'].retry)
    rows(main, normal)
    expect(network).toHaveBeenCalledTimes(3)
  }
})
it.each([
  ['网络中断', null],
  ['数字不能代替十进制串', { ...normal, assetBytes: 202 }],
  ['缺失合计不能自行补齐', { assetBytes: normal.assetBytes, renditionBytes: normal.renditionBytes }],
  ['负数量', { ...normal, renditionBytes: '-1' }],
  ['指数格式', { ...normal, totalBytes: '2.33e2' }],
  ['前置零', { ...normal, assetBytes: '0202' }],
  ['额外对象字段', { ...normal, storageKey: 'object-key-canary' }],
] as const)('%s：不回显、不推算、明确重试才再取', async (_, body) => {
  locale = 'en'
  if (body === null) network.mockRejectedValueOnce(new Error('bucket-canary'))
  else network.mockResolvedValueOnce(Response.json(body))
  const main = await render()
  noRows(main)
  expect(main.querySelector('[role=alert]')?.textContent).toMatch(/unavailable|couldn.t load|unable to load/i)
  expect(network).toHaveBeenCalledTimes(1)
  network.mockResolvedValueOnce(Response.json(normal))
  await click(main, labels.en.retry)
  rows(main, normal)
  expect(network).toHaveBeenCalledTimes(2)
})
it('同一路由重新解析视图：新结果只属于当前视图，旧刷新晚到不会覆盖', async () => {
  network.mockResolvedValueOnce(Response.json(large))
  const main = await render()
  rows(main, large)
  const finishOld = pending()
  await click(main, labels['zh-CN'].refresh)
  const finishNew = pending()
  readSession.mockResolvedValueOnce({ ...session, tenantId: 'fixture-team-b' })
  const next = await render()
  noRows(next)
  expect(network).toHaveBeenCalledTimes(3)
  await finishNew(Response.json(normal))
  await finishOld(Response.json(large))
  rows(next, normal)
  expect(network).toHaveBeenCalledTimes(3)
})
it('更换成员后立即清屏，不能把旧授权的结果保留给新视图', async () => {
  network.mockResolvedValueOnce(Response.json(large))
  const main = await render()
  rows(main, large)
  const finish = pending()
  readSession.mockResolvedValueOnce({ ...session, userId: 'fixture-member-b' })
  const next = await render()
  noRows(next)
  await finish(failure(403, 'forbidden'))
  noRows(next)
  expect(next.querySelector('[role=alert]')?.textContent).toMatch(/无权|权限/)
  expect(network).toHaveBeenCalledTimes(2)
})
