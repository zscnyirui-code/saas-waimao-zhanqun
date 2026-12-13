// @vitest-environment happy-dom
// B7-02：真实页面和登录守卫，仅提供合成会话及固定 #275 / #296 响应。
// 只解除本次清单中选中的一项。没有版本承诺、历史译文回退、自动翻译或发布。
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

const unlock = '/facts/dnt-unlock'
const search = /^查询$|^Search$/i,
  more = /^加载更多$|^Load more$/i,
  review = /^核对$|^Review$/i,
  cancel = /^取消$|^Cancel$/i,
  reload = /^重新读取$|^Reload$/i
const confirm = /^解除当前禁译并保存此译法$|^Unlock this term and save this translation$/i
const choice = /^选择$|^Select$/i
const source = '  Model  Z-5  '
const targetText = '  Modèle  Z-5  '
const term = item(51, source)
const request = (target: string) => ({ sourceLocale: 'de', targetLocale: 'fr', sourceTerm: source, locked: false, target })
const encoded = (value: string) => new TextEncoder().encode(value).byteLength
const receipt = (changed: boolean) => Response.json({ changed })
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

    expect(init?.credentials ?? req?.credentials).not.toBe('omit')
    const method = (init?.method ?? req?.method ?? 'GET').toUpperCase()
    if (method === 'GET') {
      expect(init?.body ?? req?.body ?? null).toBeNull()
      expect(init?.cache ?? req?.cache).toBe('no-store')
    } else {
      expect(method).toBe('POST')
      expect(url.href).toBe(new URL(endpoint, location.href).href)
      expect(new Headers(init?.headers ?? req?.headers).get('content-type')).toMatch(/^application\/json(?:;|$)/i)
    }
  }
  expect(localStorage.length).toBe(0)
  expect(sessionStorage.length).toBe(0)
})
async function render(path = unlock) {
  const entry = '../src/app/facts/dnt-unlock/page.tsx'
  const page: ReactElement<Parameters<typeof AppShell>[0]> = path === '/facts' ? await FactsPage() : await (await import(entry)).default()
  expect(page.type).toBe(AppShell)
  expect(page.props.current).toBe(path)
  const children = await AppShell(page.props)
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })))
  const main = container.querySelector('main#main')
  if (!main) throw Error('Missing merchant main')
  return main
}
function methods(...expected: string[]) {
  expect(fetcher.mock.calls.map(([input, init]) => (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase())).toEqual(expected)
}
async function posted(target: string) {
  const call = fetcher.mock.calls.at(-1)
  if (!call) throw Error('Missing POST')
  const [input, init] = call
  const body = init?.body ?? (input instanceof Request ? await input.clone().text() : null)
  if (typeof body !== 'string') throw Error('Expected JSON')
  expect(encoded(body)).toBeLessThanOrEqual(4096)
  expect(JSON.parse(body)).toStrictEqual(request(target))
  return encoded(body)
}
function button(main: Element, name: RegExp) {
  return Array.from(main.querySelectorAll('button')).find((el) => name.test(el.textContent?.trim() ?? ''))
}
function blocked(main: Element, name: RegExp) {
  const el = button(main, name)
  expect(!el || el.disabled || el.getAttribute('aria-disabled') === 'true').toBe(true)
}
async function click(main: Element, name: RegExp, twice = false) {
  const el = button(main, name)
  if (!el) throw Error('Missing ' + name)
  expect(el.disabled).toBe(false)
  expect(el.getAttribute('aria-disabled')).not.toBe('true')
  expect(el.tabIndex).toBeGreaterThanOrEqual(0)
  el.focus()
  expect(document.activeElement).toBe(el)
  await act(async () => {
    el.click()
    if (twice) el.click()
  })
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

async function type(main: Element, value: string) {
  const input = main.querySelector('textarea')
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  if (!input || !set) throw Error('Missing translation input')
  expect(
    Array.from(main.querySelectorAll('label')).some(
      (label) => /指定译法|translation/i.test(label.textContent ?? '') && (label.contains(input) || (!!input.id && label.htmlFor === input.id)),
    ),
  ).toBe(true)
  input.focus()
  expect(document.activeElement).toBe(input)
  await act(async () => {
    set.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
function inspect(main: Element) {
  expect(main.innerHTML).not.toMatch(/fixture-(?:member|tenant)|private-context-canary|b7000001-0000/)
  for (const link of main.querySelectorAll('a')) expect(['/facts', '/login']).toContain(link.getAttribute('href'))
}
function cleared(main: Element) {
  inspect(main)
  expect(main.querySelector('textarea')).toBeNull()
  expect(main.textContent).not.toContain(source)
  expect(main.textContent).not.toContain(targetText)
  blocked(main, confirm)
  blocked(main, choice)
}
async function pick(main: Element) {
  const row = Array.from(main.querySelectorAll('li')).find((li) => li.querySelector('bdi')?.textContent === source)
  if (!row) throw Error('Missing exact source term')
  await click(row, choice)
  expect(main.querySelector('textarea')?.value).toBe('')
  blocked(main, confirm)
}
async function selection() {
  const main = await render()
  await choose(main)
  fetcher.mockResolvedValueOnce(page([term]))
  await click(main, search)
  expectPair(0, 'de', 'fr')
  await pick(main)
  return main
}
async function reviewed(target = targetText) {
  const main = await selection()
  await type(main, target)
  await click(main, review)
  methods('GET')
  return main
}
function messages(main: Element, role: 'status' | 'alert') {
  return Array.from(main.querySelectorAll('[role=' + role + ']'), (el) => el.textContent).join(' ')
}

it.each(['/facts', unlock])('%s 原守卫优先，未登录不读写', async (path) => {
  readSession.mockResolvedValueOnce(null)
  await expect(render(path)).rejects.toMatchObject({ digest: expect.stringContaining(';/login;') })
  expect(network).not.toHaveBeenCalled()
})
it.each([
  ['zh-CN', 320, /解除禁译/, /已解除禁译.*保存/],
  ['en', 1440, /unlock a term/i, /unlocked.*saved/i],
] as const)('%s 宽 %i：只读面板不自动取词，独立页显式查询、按原游标选中后页、复核再单次提交', async (lang, width, title, done) => {
  locale = lang
  const viewport = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  viewport.happyDOM.setViewport({ width, height: 800 })
  const facts = await render('/facts')
  expect(facts.textContent).toContain(draft.route)
  expect(facts.querySelector('form,input,textarea,select')).toBeNull()
  expect(facts.querySelector('a[href="/facts/incoterms"]')).not.toBeNull()
  const link = facts.querySelector<HTMLAnchorElement>('a[href="' + unlock + '"]')
  if (!link) throw Error('Missing independent unlock entry')
  expect(link.textContent).toMatch(title)
  link.focus()
  expect(document.activeElement).toBe(link)
  const main = await render()
  expect(network).toHaveBeenCalledTimes(1)
  expect(main.querySelector('h1')?.textContent).toMatch(title)
  expect(main.querySelector('a[href="/facts"]')).not.toBeNull()
  const { source: from, target: to } = controls(main)
  for (const control of [from, to]) {
    expect(control.value).toBe('')
    expect(
      Array.from(control.options, (option) => option.value)
        .filter(Boolean)
        .sort(),
    ).toEqual([...SITE_LOCALES].sort())
  }
  expect(OPEN_SITE_LOCALES).toEqual(['en', 'zh-CN', 'zh-TW'])
  await select(from, 'de')
  await select(to, 'de')
  blocked(main, search)
  await select(to, 'fr')
  methods()
  fetcher.mockResolvedValueOnce(page(terms, cursor)).mockResolvedValueOnce(page([term]))
  await click(main, search)
  methods('GET')
  expectPair(0, 'de', 'fr')
  await click(main, more)
  expectPair(1, 'de', 'fr', cursor)
  expect(main.querySelectorAll('li bdi')).toHaveLength(51)
  blocked(main, more)
  inspect(main)
  await pick(main)
  await type(main, targetText)
  await click(main, review)
  methods('GET', 'GET')
  for (const [lang, value] of [
    ['de', source],
    ['fr', targetText],
  ] as const) {
    const text = main.querySelector('bdi[lang="' + lang + '"][dir=auto][translate=no]')
    expect(text?.textContent).toBe(value)
  }
  expect(main.textContent).toMatch(/de\s*→\s*fr/)
  expect(main.textContent).toMatch(lang === 'en' ? /permission/i : /权限/)
  const finish = delayed()
  await click(main, confirm, true)
  methods('GET', 'GET', 'POST')
  await posted(targetText)
  expect(messages(main, 'status')).not.toMatch(done)
  await finish(receipt(true))
  cleared(main)
  expect(messages(main, 'status')).toMatch(done)
  methods('GET', 'GET', 'POST')
})

it('按序列化后实际 JSON UTF-8 字节校验，拒绝空白、NUL、孤立代理项与 4097 B；4096 B 保留转义、非 ASCII 和空白', async () => {
  const main = await selection()
  const prefix = '  甲🌐"\t\\'
  const fit = prefix + 'a'.repeat(4096 - encoded(JSON.stringify(request(prefix))))
  for (const bad of [' \t ', 'a\0b', 'a\ud800', fit + 'x']) {
    await type(main, bad)
    blocked(main, review)
    blocked(main, confirm)
  }
  await type(main, fit)
  await click(main, review)
  methods('GET')
  fetcher.mockResolvedValueOnce(receipt(true))
  await click(main, confirm)
  methods('GET', 'POST')
  expect(await posted(fit)).toBe(4096)
})
it('允许明确填写同原词的译法；changed:false 只表示未变更，手动重读不重放', async () => {
  const main = await reviewed(source)
  fetcher.mockResolvedValueOnce(receipt(false))
  await click(main, confirm)
  methods('GET', 'POST')
  await posted(source)
  cleared(main)
  expect(messages(main, 'status')).toMatch(/未变更|未发生变更/)
  expect(messages(main, 'status')).not.toMatch(/已保存|已解除|已恢复/)
  fetcher.mockResolvedValueOnce(page([]))
  await click(main, reload)
  expectPair(2, 'de', 'fr')
  methods('GET', 'POST', 'GET')
  blocked(main, choice)
})
it('取消复核只返回清单；换语言后不可使用旧词或旧译法', async () => {
  const main = await reviewed()
  await click(main, cancel)
  expect(main.querySelector('textarea')).toBeNull()
  expect(main.textContent).not.toContain(targetText)
  await pick(main)
  await type(main, targetText)
  await select(controls(main).target, 'vi')
  cleared(main)
  methods('GET')
  fetcher.mockResolvedValueOnce(page([]))
  await click(main, search)
  expectPair(1, 'de', 'vi')
  methods('GET', 'GET')
  blocked(main, choice)
})
it('旧语言对迟到的查询结果不能被选中', async () => {
  const main = await render()
  await choose(main)
  const finish = delayed()
  await click(main, search)
  await select(controls(main).source, 'en')
  fetcher.mockResolvedValueOnce(page([]))
  await click(main, search)
  await finish(page([term]))
  expectPair(1, 'en', 'fr')
  methods('GET', 'GET')
  cleared(main)
})
it.each([
  ['没有记录', page([])],
  ['缺原词', Response.json({ items: [{ id: term.id }], nextCursor: null })],
  ['非法游标', page([term], 'bad')],
  ['重复记录', page([term, term])],
  ['服务失败', failure(503, 'external_unavailable')],
] as const)('读取%s：不能凭空输入原词或发起保存', async (_, reply) => {
  const main = await render()
  await choose(main)
  fetcher.mockResolvedValueOnce(reply)
  await click(main, search)
  cleared(main)
  methods('GET')
})
it.each([400, 401, 403, 413, 415])('提交 %i：提示拒绝或登录，清空原词与草稿，不自动重发', async (status) => {
  const main = await reviewed()
  fetcher.mockResolvedValueOnce(failure(status, status === 401 ? 'unauthenticated' : status === 403 ? 'forbidden' : 'invalid_input'))
  await click(main, confirm)
  cleared(main)
  expect(messages(main, 'alert')).toMatch(status === 401 ? /登录/ : status === 403 ? /权限|无权/ : /拒绝/)
  expect(!!main.querySelector('a[href="/login"]')).toBe(status === 401)
  methods('GET', 'POST')
})
it.each(['network', '503', 'not boolean', 'missing', 'extra', 'wrong status'] as const)(
  '提交 %s：结果未知，必须主动重读，绝不重放或暗示恢复旧译法',
  async (kind) => {
    locale = 'en'
    const main = await reviewed()
    if (kind === 'network') fetcher.mockRejectedValueOnce(new Error('private-context-canary'))
    else if (kind === '503') fetcher.mockResolvedValueOnce(failure(503, 'external_unavailable'))
    else if (kind === 'wrong status') fetcher.mockResolvedValueOnce(Response.json({ changed: true }, { status: 202 }))
    else
      fetcher.mockResolvedValueOnce(
        Response.json(kind === 'missing' ? {} : kind === 'extra' ? { changed: true, detail: 'private-context-canary' } : { changed: 'false' }),
      )
    await click(main, confirm)
    methods('GET', 'POST')
    cleared(main)
    expect(messages(main, 'alert')).toMatch(/result unknown|unable to confirm/i)
    expect(messages(main, 'status')).not.toMatch(/saved|restored|unlocked/i)
    fetcher.mockResolvedValueOnce(page([term]))
    await click(main, reload)
    methods('GET', 'POST', 'GET')
    await pick(main)
    methods('GET', 'POST', 'GET')
  },
)
it('刷新服务端视图后旧提交结果不覆盖新视图', async () => {
  const main = await reviewed()
  const finish = delayed()
  await click(main, confirm)
  readSession.mockResolvedValueOnce({ ...merchant, tenantId: 'fixture-tenant-b' })
  const next = await render()
  await finish(receipt(true))
  cleared(next)
  expect(messages(next, 'status')).not.toMatch(/已解除|已保存/)
  methods('GET', 'POST')
})
