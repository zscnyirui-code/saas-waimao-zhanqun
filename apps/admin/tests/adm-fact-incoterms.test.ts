// @vitest-environment happy-dom
// B3-02：/facts 的实际会话守卫和外壳，进入独立术语页后方读取。仅合成视图，所有网络在进程内截断。
// 用 #204 的真实解析器校验提交内容；成员权限、事务和审计另见 b3-company-incoterms-edit.test.ts。
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import FactsPage from '@/app/facts/page'
import { AppShell } from '@/components/app-shell'
import { parseIncotermsEdit } from '@/server/company-incoterms'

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

const endpoint = '/api/merchant/company/trade-terms/incoterms'
const pending = '/api/company/pending-sync-pages'
const network = vi.fn<typeof fetch>(),
  terms = vi.fn<typeof fetch>()
const first = '06af'.repeat(16),
  second = 'bde9'.repeat(16),
  third = '130c'.repeat(16)
const all = ['CIF', 'FCA', 'FOB', 'CFR', 'EXW', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP', 'FAS']
const ok = (incoterms: string[], revision = first) => Response.json({ incoterms, revision })
const fail = (status: number, error: string) => Response.json({ error, detail: 'private-detail' }, { status })
const edit = /^调整$|^Edit$/i,
  save = /^保存$|^Save$/i,
  cancel = /^取消$|^Cancel$/i,
  reload = /^重新读取$|^Reload$/i
const member = { tenantId: 'fixture-team', userId: 'fixture-member' }
let root: Root
let host: HTMLDivElement

function url(input: Parameters<typeof fetch>[0]) {
  return new URL(input instanceof Request ? input.url : String(input), location.href)
}
beforeEach(() => {
  locale = 'zh-CN'
  readSession.mockReset().mockResolvedValue(member)
  terms.mockReset().mockRejectedValue(new Error('Unexpected request'))
  network.mockReset().mockImplementation(async (input, init) => {
    if (url(input).pathname === pending) return Response.json({ pages: [], nextCursor: null })
    return terms(input, init)
  })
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
  expect(localStorage.length).toBe(0)
  expect(sessionStorage.length).toBe(0)
  for (const [input, init] of network.mock.calls) {
    const address = url(input)
    expect([pending, endpoint].map((path) => new URL(path, location.href).href)).toContain(address.href)
    const req = input instanceof Request ? input : null
    expect(init?.credentials ?? req?.credentials).not.toBe('omit')
    const method = (init?.method ?? req?.method ?? 'GET').toUpperCase()
    if (method === 'GET') {
      expect(init?.body ?? req?.body ?? null).toBeNull()
      expect(init?.cache ?? req?.cache).toBe('no-store')
    } else {
      expect(address.pathname).toBe(endpoint)
      expect(method).toBe('PUT')
      expect(new Headers(init?.headers ?? req?.headers).get('content-type')).toMatch(/^application\/json(?:;|$)/i)
    }
  }
})
async function render(path: '/facts' | '/facts/incoterms' = '/facts/incoterms') {
  const entry = '../src/app/facts/incoterms/page.tsx'
  const page: ReactElement<Parameters<typeof AppShell>[0]> = path === '/facts' ? await FactsPage() : await (await import(entry)).default()
  expect(page.type).toBe(AppShell)
  expect(page.props.current).toBe(path)
  const children = await AppShell(page.props)
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })))
  const main = host.querySelector('main#main')
  if (!main) throw Error('Missing main landmark')
  return main
}
function requests(...methods: string[]) {
  expect(terms.mock.calls.map(([input, init]) => (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase())).toEqual(methods)
}
async function submitted(index: number, expectedRevision: string, incoterms: string[]) {
  const call = terms.mock.calls[index]
  if (!call) throw Error('Missing save')
  const [input, init] = call
  const data = init?.body ?? (input instanceof Request ? await input.clone().text() : null)
  if (typeof data !== 'string') throw Error('Expected JSON text')
  expect(new TextEncoder().encode(data).length).toBeLessThanOrEqual(2048)
  expect(parseIncotermsEdit(JSON.parse(data))).toStrictEqual({ expectedRevision, incoterms })
}
function staged() {
  let finish!: (r: Response) => void
  terms.mockReturnValueOnce(
    new Promise<Response>((resolve) => {
      finish = resolve
    }),
  )
  return async (r: Response) => act(async () => finish(r))
}
function focus(el: HTMLElement) {
  expect(el.tabIndex).toBeGreaterThanOrEqual(0)
  el.focus()
  expect(document.activeElement).toBe(el)
}
function find(main: Element, name: RegExp) {
  return Array.from(main.querySelectorAll('button')).find((b) => name.test(b.textContent?.trim() ?? ''))
}
async function click(main: Element, name: RegExp, twice = false) {
  const action = find(main, name)
  if (!action) throw Error('Missing button ' + name)
  expect(action.disabled).toBe(false)
  focus(action)
  await act(async () => {
    action.click()
    if (twice) action.click()
  })
}
function checkboxes(main: Element) {
  return Array.from(main.querySelectorAll<HTMLInputElement>('fieldset input[type=checkbox]')).map((input) => {
    const label = input.closest('label') ?? Array.from(main.querySelectorAll('label')).find((el) => el.htmlFor === input.id)
    return { input, code: label?.textContent?.trim() }
  })
}
async function toggle(main: Element, code: string) {
  const option = checkboxes(main).find((item) => item.code === code)
  if (!option) throw Error('Missing ' + code)
  focus(option.input)
  await act(async () => option.input.click())
}
function safe(main: Element) {
  expect(main.innerHTML).not.toMatch(/private-detail|fixture-team|fixture-member|[a-f0-9]{64}|fixture-port/i)
  for (const link of main.querySelectorAll('a')) expect(['/facts', '/login']).toContain(link.getAttribute('href'))
}
function displayed(main: Element, want: string[]) {
  safe(main)
  expect(Array.from(main.querySelectorAll('ol > li'), (el) => el.textContent?.trim())).toEqual(want)
}
function notEditing(main: Element) {
  safe(main)
  expect(main.querySelector('input,textarea,select,[contenteditable=true]')).toBeNull()
  expect(find(main, save)).toBeUndefined()
}
function unavailable(main: Element) {
  notEditing(main)
  displayed(main, [])
  expect(find(main, edit)).toBeUndefined()
  expect(main.querySelector('[role=alert]')).not.toBeNull()
}
async function dirty() {
  terms.mockResolvedValueOnce(ok(['DAP']))
  const main = await render()
  await click(main, edit)
  await toggle(main, 'FAS')
  requests('GET')
  return main
}

it.each(['/facts', '/facts/incoterms'] as const)('%s：未登录不访问任何列表或术语', async (path) => {
  readSession.mockResolvedValueOnce(null)
  await expect(render(path)).rejects.toMatchObject({ digest: expect.stringContaining(';/login;') })
  expect(network).not.toHaveBeenCalled()
})
it.each([
  ['zh-CN', 320, /常用贸易术语/, /编辑权限/, /已保存/],
  ['en', 1440, /trade terms/i, /permission to edit/i, /saved/i],
] as const)('%s，宽 %i：入口仅保留原待同步读取；默认只读，明确调整并保存排序变化才写入一次', async (lang, width, title, permission, success) => {
  locale = lang
  const viewport = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  viewport.happyDOM.setViewport({ width, height: 820 })
  const facts = await render('/facts')
  expect(network).toHaveBeenCalledTimes(1)
  requests()
  const link = facts.querySelector<HTMLAnchorElement>('a[href="/facts/incoterms"]')
  if (!link) throw Error('Missing trade terms link')
  expect(link.textContent).toMatch(title)
  focus(link)
  const ready = staged()
  const main = await render()
  const back = main.querySelector<HTMLAnchorElement>('a[href="/facts"]')
  if (!back) throw Error('Missing facts link')
  focus(back)
  expect(main.querySelector('h1')?.textContent).toMatch(title)
  notEditing(main)
  await ready(ok(['CIF', 'FCA']))
  displayed(main, ['CIF', 'FCA'])
  notEditing(main)
  requests('GET')
  await click(main, edit)
  expect(main.textContent).toMatch(permission)
  const options = checkboxes(main)
  expect(options.map((x) => x.code).sort()).toEqual([...all].sort())
  expect(
    options
      .filter((x) => x.input.checked)
      .map((x) => x.code)
      .sort(),
  ).toEqual(['CIF', 'FCA'])
  expect(find(main, save)?.disabled).toBe(true)
  await toggle(main, 'CIF')
  await toggle(main, 'CIF')
  displayed(main, ['FCA', 'CIF'])
  requests('GET')
  const finish = staged()
  await click(main, save, true)
  requests('GET', 'PUT')
  await submitted(1, first, ['FCA', 'CIF'])
  await finish(ok(['FCA', 'CIF'], second))
  expect(main.textContent).toMatch(success)
  displayed(main, ['FCA', 'CIF'])
  notEditing(main)
  requests('GET', 'PUT')
})
it('按选择次序保存全部 11 项，下次按服务端新版本有意清空；取消与撤销不触发写入', async () => {
  terms.mockResolvedValueOnce(ok([]))
  const main = await render()
  notEditing(main)
  expect(main.textContent).toMatch(/尚未设置|暂无/)
  await click(main, edit)
  await toggle(main, 'CIP')
  await click(main, cancel)
  notEditing(main)
  displayed(main, [])
  await click(main, edit)
  for (const code of all) await toggle(main, code)
  displayed(main, all)
  requests('GET')
  terms.mockResolvedValueOnce(ok(all, second))
  await click(main, save)
  await submitted(1, first, all)
  await click(main, edit)
  await toggle(main, 'FAS')
  await toggle(main, 'FAS')
  expect(find(main, save)?.disabled).toBe(true)
  for (const code of all) await toggle(main, code)
  expect(main.textContent).toMatch(/清空|清除/)
  requests('GET', 'PUT')
  terms.mockResolvedValueOnce(ok([], third))
  await click(main, save)
  await submitted(2, second, [])
  displayed(main, [])
  notEditing(main)
  requests('GET', 'PUT', 'PUT')
})
it.each([
  [401, 'unauthenticated', /登录/],
  [403, 'forbidden', /权限|无权/],
  [404, 'not_found', /档案/],
] as const)('%i：读取或明确保存时拒绝，清空旧值，无探测和自动重试', async (status, code, message) => {
  const main = await dirty()
  terms.mockResolvedValueOnce(fail(status, code))
  await click(main, save)
  unavailable(main)
  expect(main.querySelector('[role=alert]')?.textContent).toMatch(message)
  expect(Boolean(main.querySelector('a[href="/login"]'))).toBe(status === 401)
  requests('GET', 'PUT')
  readSession.mockResolvedValueOnce({ ...member, userId: 'fixture-member-b' })
  terms.mockResolvedValueOnce(fail(status, code))
  const next = await render()
  unavailable(next)
  expect(next.querySelector('[role=alert]')?.textContent).toMatch(message)
  requests('GET', 'PUT', 'GET')
})
it.each([
  ['重复码', { incoterms: ['CPT', 'CPT'], revision: first }],
  ['非清单码', { incoterms: ['XYZ'], revision: first }],
  ['错误版本', { incoterms: ['CIP'], revision: first.toUpperCase() }],
  ['短版本', { incoterms: [], revision: 'abc' }],
  ['额外业务字段', { incoterms: ['CIP'], revision: first, ports: ['fixture-port'] }],
  ['服务不可用', null],
] as const)('读取%s：不伪装为空列表，不提供基线，明确重读才恢复', async (_, body) => {
  terms.mockResolvedValueOnce(body ? Response.json(body) : fail(503, 'external_unavailable'))
  const main = await render()
  unavailable(main)
  expect(main.textContent).not.toMatch(/尚未设置/)
  requests('GET')
  terms.mockResolvedValueOnce(ok(['DPU'], second))
  await click(main, reload)
  displayed(main, ['DPU'])
  requests('GET', 'GET')
})
it.each(['conflict', 'network', 'unavailable', 'unexpected result'] as const)(
  '保存 %s：冲突与结果不明不同，不覆盖、不重发；重读后只能使用新基线',
  async (kind) => {
    locale = 'en'
    const main = await dirty()
    if (kind === 'conflict') terms.mockResolvedValueOnce(fail(409, 'conflict'))
    else if (kind === 'network') terms.mockRejectedValueOnce(new Error('private-detail'))
    else if (kind === 'unavailable') terms.mockResolvedValueOnce(fail(503, 'external_unavailable'))
    else terms.mockResolvedValueOnce(ok(['EXW'], second))
    await click(main, save)
    requests('GET', 'PUT')
    await submitted(1, first, ['DAP', 'FAS'])
    unavailable(main)
    expect(main.querySelector('[role=alert]')?.textContent).toMatch(kind === 'conflict' ? /changed|conflict/i : /unknown|cannot confirm|could not confirm/i)
    terms.mockResolvedValueOnce(ok(['DDP'], second))
    await click(main, reload)
    requests('GET', 'PUT', 'GET')
    displayed(main, ['DDP'])
    await click(main, edit)
    await toggle(main, 'FCA')
    terms.mockResolvedValueOnce(ok(['DDP', 'FCA'], third))
    await click(main, save)
    requests('GET', 'PUT', 'GET', 'PUT')
    await submitted(3, second, ['DDP', 'FCA'])
  },
)
it.each(['GET', 'PUT'] as const)('同一路由重新解析视图，先前 %s 晚到不回填上次的术语或版本', async (method) => {
  const previous = method === 'PUT' ? await dirty() : null
  const finish = staged()
  if (previous) await click(previous, save)
  else await render()
  readSession.mockResolvedValueOnce({ ...member, tenantId: 'fixture-team-b' })
  terms.mockResolvedValueOnce(ok(['EXW'], third))
  const next = await render()
  await finish(ok(['DAP', 'FAS'], second))
  displayed(next, ['EXW'])
  notEditing(next)
  if (previous) requests('GET', 'PUT', 'GET')
  else requests('GET', 'GET')
})
it('只读刷新是独立 GET，不用旧版本编辑；切换视图也不得保留未保存的本地勾选', async () => {
  terms.mockResolvedValueOnce(ok(['FOB']))
  const main = await render()
  const ready = staged()
  await click(main, /^刷新$/)
  notEditing(main)
  requests('GET', 'GET')
  await ready(ok(['FAS'], second))
  displayed(main, ['FAS'])
  await click(main, edit)
  await toggle(main, 'DPU')
  readSession.mockResolvedValueOnce({ ...member, userId: 'fixture-member-c' })
  terms.mockResolvedValueOnce(ok(['CFR'], third))
  const next = await render()
  notEditing(next)
  displayed(next, ['CFR'])
  requests('GET', 'GET', 'GET')
})
