// @vitest-environment happy-dom
// B7-02 / D36：实际 /facts、登录守卫、AppShell 与原待同步草稿面板。只隔离会话、语言及网络。
// GET 仓储与 fact.manage/read 的真实库验证另见 b7-dnt-pair-inventory.test.ts；这里不换术语、不做翻译。
import { OPEN_SITE_LOCALES, SITE_LOCALES } from '@platform/core'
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

const merchant = { tenantId: 'fixture-tenant', userId: 'fixture-member' }

const pending = '/api/company/pending-sync-pages'
const endpoint = '/api/glossary/do-not-translate'
const draft = { pageId: 'a1000001-0000-4000-8000-000000000001', siteId: 'a2000001-0000-4000-8000-000000000001', route: '/sample-draft', draftVersion: 23 }
const id = (n: number) => 'b7000001-0000-4000-8000-' + String(n).padStart(12, '0')
const item = (n: number, sourceTerm = 'Model ' + n) => ({ id: id(n), sourceTerm })
const terms = Array.from({ length: 50 }, (_, i) => item(i + 1))
const cursor = id(50)
const page = (items: ReturnType<typeof item>[], nextCursor: string | null = null) => Response.json({ items, nextCursor })
const failure = (status: number, code: string) => Response.json({ code, detail: 'private-context-canary' }, { status })
const network = vi.fn<typeof fetch>(),
  fetcher = vi.fn<typeof fetch>()
const view = /查看禁译词|view do-not-translate terms/i
const hide = /收起禁译词|hide do-not-translate terms/i
const search = /^查询$|^search$/i
const more = /加载更多|load more/i
const retry = /重试|retry/i
let root: Root
let container: HTMLDivElement
function urlOf(input: Parameters<typeof fetch>[0]) {
  return new URL(input instanceof Request ? input.url : String(input), location.href)
}
beforeEach(() => {
  const viewport = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  viewport.happyDOM.setViewport({ width: 390, height: 844 })
  readSession.mockReset().mockResolvedValue(merchant)
  fetcher.mockReset().mockRejectedValue(new Error('unexpected request'))
  network.mockReset().mockImplementation(async (input, init) => {
    if (urlOf(input).pathname === pending) return Response.json({ pages: [draft], nextCursor: null })
    return fetcher(input, init)
  })
  vi.stubGlobal('fetch', network)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  for (const [input, init] of network.mock.calls) {
    const req = input instanceof Request ? input : null
    const url = urlOf(input)
    expect(url.origin).toBe(location.origin)
    expect([pending, endpoint]).toContain(url.pathname)
    expect((init?.method ?? req?.method ?? 'GET').toUpperCase()).toBe('GET')
    expect(init?.body ?? req?.body ?? null).toBeNull()
    expect(init?.credentials ?? req?.credentials).not.toBe('omit')
    expect(init?.cache ?? req?.cache).toBe('no-store')
  }
  expect(window.localStorage.length).toBe(0)
  expect(window.sessionStorage.length).toBe(0)
})
async function render(lang: EnabledAdminLocale = 'zh-CN') {
  locale = lang
  const element: ReactElement<Parameters<typeof AppShell>[0]> = await FactsPage()
  expect(element.type).toBe(AppShell)
  expect(element.props.current).toBe('/facts')
  const children = await AppShell(element.props)
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })))
  const main = container.querySelector('main#main')
  if (!main) throw new Error('Missing facts main')
  return main
}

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

function delayed() {
  let finish!: (response: Response) => void
  fetcher.mockReturnValueOnce(
    new Promise<Response>((resolve) => {
      finish = resolve
    }),
  )
  return async (response: Response) => act(async () => finish(response))
}

function expectPair(index: number, sourceLocale: string, targetLocale: string, after?: string) {
  const call = fetcher.mock.calls[index]
  if (!call) throw Error('缺少禁译词查询')
  const query = urlOf(call[0]).searchParams
  const expected = new URLSearchParams({ sourceLocale, targetLocale })
  if (after) expected.set('after', after)
  query.sort()
  expected.sort()
  expect([...query]).toEqual([...expected])
}
async function open(lang: EnabledAdminLocale = 'zh-CN') {
  const main = await render(lang)
  expect(main.textContent).toContain(draft.route)
  expect(main.querySelector('form,input,textarea,select')).toBeNull()
  const name = lang === 'en' ? /view do-not-translate terms/i : /查看禁译词/
  const trigger = button(main, name)
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  await click(main, name)
  const closer = button(main, hide)
  expect(closer.getAttribute('aria-expanded')).toBe('true')
  const panel = closer.closest('section')
  if (!panel) throw Error('Missing inventory region')
  expect(panel.textContent).not.toContain(draft.route)
  expect(network).toHaveBeenCalledTimes(1)
  const first = network.mock.calls[0]
  if (!first) throw Error('Missing pending-sync request')
  expect(urlOf(first[0]).href).toBe(new URL(pending, location.href).href)
  expect(fetcher).not.toHaveBeenCalled()
  return { main, panel }
}
function controls(panel: Element) {
  const [source, target] = panel.querySelectorAll('select')
  if (!source || !target) throw Error('Expected source and target')
  return { source, target }
}
async function select(control: HTMLSelectElement, value: string) {
  control.focus()
  expect(document.activeElement).toBe(control)
  await act(async () => {
    control.value = value
    control.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(control.value).toBe(value)
}
async function choose(panel: Element) {
  const { source, target } = controls(panel)
  await select(source, 'de')
  await select(target, 'fr')
  expect(fetcher).not.toHaveBeenCalled()
}
function rows(panel: Element) {
  return Array.from(panel.querySelectorAll('ul > li'), (li) => li.textContent)
}
function safe(panel: Element) {
  expect(panel.innerHTML).not.toMatch(/b7000001-0000|fixture-tenant|fixture-member|private-context-canary/)
  expect(panel.querySelector('form,input,textarea,[contenteditable=true],[download]')).toBeNull()
  for (const el of panel.querySelectorAll('button,a,[role=button]')) {
    expect(el.textContent).toMatch(/收起禁译词|查询|重试|登录|加载更多|hide do-not-translate terms|search|retry|sign in|load more/i)
  }
}
it('真实守卫先于两种查询，未登录只重定向', async () => {
  readSession.mockResolvedValueOnce(null)
  await expect(render()).rejects.toMatchObject({ digest: expect.stringContaining(';/login;') })
  expect(network).not.toHaveBeenCalled()
})
it.each(['zh-CN', 'en'] as const)('%s：默认收起且原待同步页正常；显式选择两种不同语言才可查询', async (lang) => {
  fetcher.mockResolvedValueOnce(page([]))
  const { panel } = await open(lang)
  const { source, target } = controls(panel)
  const labels = Array.from(panel.querySelectorAll('label'))
  for (const [control, name] of [
    [source, lang === 'en' ? /source language/i : /源语言/],
    [target, lang === 'en' ? /target language/i : /目标语言/],
  ] as const) {
    expect(control.value).toBe('')
    expect(labels.some((label) => name.test(label.textContent ?? '') && (label.contains(control) || (control.id && label.htmlFor === control.id)))).toBe(true)
    expect(
      Array.from(control.options, (o) => o.value)
        .filter(Boolean)
        .sort(),
    ).toEqual([...SITE_LOCALES].sort())
  }
  expect(OPEN_SITE_LOCALES).toEqual(['en', 'zh-CN', 'zh-TW'])
  const blocked = async () => {
    const query = Array.from(panel.querySelectorAll('button')).find((b) => search.test(b.textContent ?? ''))
    if (!query) throw Error('Missing search button')
    expect(query.disabled || query.getAttribute('aria-disabled') === 'true').toBe(true)
    await act(async () => query.click())
    expect(fetcher).not.toHaveBeenCalled()
  }
  await blocked()
  await select(source, 'de')
  await blocked()
  await select(target, 'de')
  await blocked()
  expect(panel.textContent).toMatch(lang === 'en' ? /different languages/i : /不同.*语言/)
  await select(target, 'fr')
  expect(fetcher).not.toHaveBeenCalled()
  await click(panel, lang === 'en' ? /^search$/i : /^查询$/)
  expectPair(0, 'de', 'fr')
  expect(panel.textContent).toMatch(lang === 'en' ? /no do-not-translate terms/i : /暂无禁译词/)
  expect(panel.textContent).not.toMatch(more)
  safe(panel)
})
it('存储的原词按原序、原大小写、空白、文字方向展示，拒绝当作富文本或链接', async () => {
  const sample = ['  Part  A  ', 'part  A', '<em>R&D</em>', 'طراز خاص', 'M'.repeat(180)]
  fetcher.mockResolvedValueOnce(page(sample.map((text, i) => item(i + 1, text))))
  const { panel } = await open()
  await choose(panel)
  await click(panel, search)
  expect(rows(panel)).toEqual(sample)
  for (const row of panel.querySelectorAll('ul > li')) {
    expect(row.querySelector('bdi,[dir=auto]')).not.toBeNull()
    expect(row.querySelector('em,a')).toBeNull()
  }
  safe(panel)
})
it('50+1：只在点击后按原游标续查并追加，刷新重新读取首页', async () => {
  fetcher
    .mockResolvedValueOnce(page(terms, cursor))
    .mockResolvedValueOnce(page([item(51)]))
    .mockResolvedValueOnce(page([item(80)]))
  const { panel } = await open('en')
  await choose(panel)
  await click(panel, search)
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(rows(panel)).toEqual(terms.map((row) => row.sourceTerm))
  await click(panel, more)
  expectPair(1, 'de', 'fr', cursor)
  expect(rows(panel)).toEqual([...terms, item(51)].map((row) => row.sourceTerm))
  expect(panel.textContent).not.toMatch(more)
  await click(panel, search)
  expectPair(2, 'de', 'fr')
  expect(rows(panel)).toEqual([item(80).sourceTerm])
  safe(panel)
})
it('整页 50 条但游标为 null 不续页；切换并反向选择后不沿用旧结果', async () => {
  fetcher.mockResolvedValueOnce(page(terms)).mockResolvedValueOnce(page([item(1, 'Retour')]))
  const { panel } = await open()
  await choose(panel)
  await click(panel, search)
  expect(rows(panel)).toHaveLength(50)
  expect(panel.textContent).not.toMatch(more)
  const { source, target } = controls(panel)
  await select(source, 'fr')
  expect(rows(panel)).toHaveLength(0)
  await select(target, 'de')
  expect(fetcher).toHaveBeenCalledTimes(1)
  await click(panel, search)
  expectPair(1, 'fr', 'de')
  expect(rows(panel)).toEqual(['Retour'])
  safe(panel)
})
it.each([
  [401, 'unauthenticated', /登录/],
  [403, 'forbidden', /权限|无权/],
] as const)('%i：续页失权清空已有术语、游标和内部信息；原草稿不被改写', async (status, code, message) => {
  fetcher.mockResolvedValueOnce(page(terms, cursor)).mockResolvedValueOnce(failure(status, code))
  const { main, panel } = await open()
  await choose(panel)
  await click(panel, search)
  expect(rows(panel)).toHaveLength(50)
  await click(panel, more)
  expectPair(1, 'de', 'fr', cursor)
  expect(rows(panel)).toEqual([])
  expect(panel.textContent).toMatch(message)
  expect(panel.textContent).not.toMatch(/暂无禁译词|加载更多/)
  expect(Boolean(panel.querySelector('a[href="/login"]'))).toBe(status === 401)
  expect(main.textContent).toContain(draft.route)
  safe(panel)
})
it('503：仅手动重试原游标，不重复前批，不暴露内部错误', async () => {
  fetcher
    .mockResolvedValueOnce(page(terms, cursor))
    .mockResolvedValueOnce(failure(503, 'external_unavailable'))
    .mockResolvedValueOnce(page([item(51)]))
  const { panel } = await open('en')
  await choose(panel)
  await click(panel, search)
  await click(panel, more)
  expect(fetcher).toHaveBeenCalledTimes(2)
  expect(rows(panel)).toHaveLength(50)
  safe(panel)
  await click(panel, retry)
  expectPair(2, 'de', 'fr', cursor)
  expect(rows(panel)).toEqual([...terms, item(51)].map((row) => row.sourceTerm))
})
it('响应格式异常不显示内部内容，不推断为空，不允许提交非法游标', async () => {
  fetcher.mockResolvedValueOnce(page([item(2, 'private-context-canary')], 'not-a-cursor'))
  const { panel } = await open()
  await choose(panel)
  await click(panel, search)
  expect(rows(panel)).toEqual([])
  expect(panel.textContent).not.toMatch(/暂无禁译词|加载更多/)
  button(panel, retry)
  safe(panel)
})
it('切换目标语言后，旧请求晚到不能替换新的查询结果', async () => {
  const finish = delayed()
  fetcher.mockResolvedValueOnce(page([item(2, 'Current')]))
  const { panel } = await open()
  await choose(panel)
  await click(panel, search)
  await select(controls(panel).target, 'zh-TW')
  expect(fetcher).toHaveBeenCalledTimes(1)
  await click(panel, search)
  expectPair(1, 'de', 'zh-TW')
  await finish(page([item(1, 'Stale')]))
  expect(rows(panel)).toEqual(['Current'])
})
it('收起移除表单和旧请求，重开不能回显术语', async () => {
  const finish = delayed()
  const { main, panel } = await open()
  await choose(panel)
  await click(panel, search)
  await click(main, hide)
  expect(main.querySelector('select')).toBeNull()
  await click(main, view)
  await finish(page([item(2, 'Stale')]))
  expect(main.textContent).not.toContain('Stale')
  expect(fetcher).toHaveBeenCalledTimes(1)
})
it('同页更换会员后不沿用上一会话的结果', async () => {
  fetcher.mockResolvedValueOnce(page([item(3, 'Previous session')]))
  const { panel } = await open()
  await choose(panel)
  await click(panel, search)
  expect(rows(panel)).toEqual(['Previous session'])
  readSession.mockResolvedValueOnce({ ...merchant, userId: 'another-member' })
  const main = await render()
  expect(main.textContent).not.toContain('Previous session')
  expect(button(main, view).getAttribute('aria-expanded')).toBe('false')
  expect(fetcher).toHaveBeenCalledTimes(1)
})
it('离开页面取消尚未完成的读取', async () => {
  const finish = delayed()
  const { panel } = await open()
  await choose(panel)
  await click(panel, search)
  const first = fetcher.mock.calls[0]
  if (!first) throw Error('Missing inventory request')
  const [input, init] = first
  const signal = init?.signal ?? (input instanceof Request ? input.signal : null)
  await act(async () => root.render(null))
  expect(signal?.aborted).toBe(true)
  await finish(page([item(1)]))
  expect(container.textContent).toBe('')
})
