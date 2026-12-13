// @vitest-environment happy-dom
// D43 / B3-02：挂载真实 #518 页面和会话守卫。只在查看态明确展开时读取 #164 的三个政策字段。
// 合成回包，不提交变更；原术语的显式保存另见 adm-fact-incoterms.test.ts。

import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import IncotermsPage from '@/app/facts/incoterms/page'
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

const session = { tenantId: 'fixture-team', userId: 'fixture-member' }

const initial = '/api/merchant/company/trade-terms/incoterms'
const endpoint = '/api/company/trade-terms'
const revision = 'eb12'.repeat(16)
const base = () => Response.json({ incoterms: ['CIF', 'FOB'], revision })
const stored = {
  incoterms: ['DDP'],
  ports: ['fixture-port'],
  payment_methods: ['fixture-method'],
  sample_policy: '  SAMPLE 01\n second line\n  ',
  warranty: '  **Warranty** <em>fixture</em> [copy](https://terms.example.test/ref)  ',
  after_sales: 'تجربة 21\n售后 <a>plain text</a>',
}
const result = (tradeTerms: unknown) => Response.json({ tradeTerms })
const initialFailure = (status: number) =>
  Response.json(
    { error: status === 401 ? 'unauthenticated' : status === 403 ? 'forbidden' : status === 404 ? 'not_found' : 'external_unavailable' },
    { status },
  )
const failure = (status: number) =>
  Response.json({ code: status === 401 ? 'unauthenticated' : status === 403 ? 'forbidden' : 'external_unavailable', detail: 'fixture-detail' }, { status })
const labels = {
  'zh-CN': {
    toggle: /^其他贸易条款$/,
    retry: /^重试$|^重新读取$/,
    sample: /样品政策/,
    warranty: /质保/,
    service: /售后/,
    absent: /未设置|未登记|未记录|未填写/,
    nil: /空值|null/i,
    empty: /空文本|空字符串/,
    invalid: /格式异常|格式不符|格式有误|格式不支持|不是文本|非文本|格式无效/,
    profile: /未找到企业档案|暂无企业档案|没有企业档案/,
    loading: /加载|读取/,
    login: /登录/,
    forbidden: /无权|权限/,
    error: /暂时|无法|不可用|失败|异常/,
  },
  en: {
    toggle: /^Other trade terms$/i,
    retry: /^Retry$|^Reload$|^Try again$/i,
    sample: /sample policy/i,
    warranty: /warranty/i,
    service: /after[- ]sales/i,
    absent: /not set|not recorded|not provided|not configured/i,
    nil: /null/i,
    empty: /empty (text|string)/i,
    invalid: /invalid format|unexpected format|not text|non-text|unsupported format|invalid value/i,
    profile: /no company profile|company profile (was )?not found/i,
    loading: /loading|reading/i,
    login: /sign in|log in/i,
    forbidden: /permission|access denied/i,
    error: /temporarily|unavailable|unable|failed|cannot|unexpected/i,
  },
}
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
    expect([initial, endpoint].map((path) => new URL(path, location.href).href)).toContain(url.href)
    expect((init?.method ?? req?.method ?? 'GET').toUpperCase()).toBe('GET')
    expect(init?.body ?? req?.body ?? null).toBeNull()
    expect(init?.credentials ?? req?.credentials).not.toBe('omit')
    expect(init?.cache ?? req?.cache).toBe('no-store')
  }
  expect(localStorage.length).toBe(0)
  expect(sessionStorage.length).toBe(0)
})
async function render(lang: EnabledAdminLocale = 'zh-CN', record = base()) {
  locale = lang
  network.mockResolvedValueOnce(record)
  const page = await IncotermsPage()
  expect(page.type).toBe(AppShell)
  expect(page.props.current).toBe('/facts/incoterms')
  const children = await AppShell(page.props)
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'Pacific/Honolulu', children })))
  const main = host.querySelector('main#main')
  if (!main) throw Error('Missing main')
  return main
}
function calls(...expected: string[]) {
  expect(
    network.mock.calls.map(([input]) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href)
      return url.pathname + url.search
    }),
  ).toEqual(expected)
}
function control(main: Element, label: RegExp) {
  const el = Array.from(main.querySelectorAll('button')).find((b) => label.test(b.textContent?.trim() ?? ''))
  if (!el) throw Error('Missing button ' + label)
  return el
}
async function click(main: Element, label: RegExp, twice = false) {
  const el = control(main, label)
  expect(el.disabled).toBe(false)
  expect(el.tabIndex).toBeGreaterThanOrEqual(0)
  el.focus()
  expect(document.activeElement).toBe(el)
  await act(async () => {
    el.click()
    if (twice) el.click()
  })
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

function safe(main: Element) {
  expect(main.innerHTML).not.toContain(revision)
  expect(main.innerHTML).not.toMatch(
    /fixture-team|fixture-member|fixture-port|fixture-method|fixture-detail|fixture-nested|fixture-address|private-info|\[object Object\]/i,
  )
  expect(main.querySelector('img,video,iframe,object,embed,script,[download]')).toBeNull()
  for (const a of main.querySelectorAll('a')) expect(['/facts', '/login']).toContain(a.getAttribute('href'))
}
function cleared(main: Element) {
  safe(main)
  expect(main.querySelector('dl dd')).toBeNull()
  for (const value of [stored.sample_policy, stored.warranty, stored.after_sales, 'SAMPLE 01', 'terms.example.test', 'تجربة 21'])
    expect(main.textContent).not.toContain(value)
}
function state(main: Element, open: boolean) {
  const button = control(main, labels[locale].toggle)
  expect(button.getAttribute('aria-expanded')).toBe(String(open))
}
function outsideView(main: Element) {
  cleared(main)
  const buttons = Array.from(main.querySelectorAll('button'), (b) => b.textContent?.trim())
  expect(buttons.some((text) => labels[locale].toggle.test(text ?? ''))).toBe(false)
}
function field(main: Element, name: RegExp) {
  const term = Array.from(main.querySelectorAll('dl dt')).find((dt) => name.test(dt.textContent ?? ''))
  const dd = term?.nextElementSibling
  if (dd?.tagName !== 'DD') throw Error('Missing policy ' + name)
  return dd
}
function literal(main: Element, name: RegExp, text: string) {
  const dd = field(main, name)
  const raw = dd.querySelector('bdi[dir=auto]')
  expect(raw?.textContent).toBe(text)
  expect(raw?.closest('[translate=no]')).not.toBeNull()
  expect(dd.querySelector('em,a,b,button,form,input,strong,textarea,select,img,iframe')).toBeNull()
}
function details(main: Element) {
  safe(main)
  const t = labels[locale]
  expect(main.querySelectorAll('dl dd')).toHaveLength(3)
  expect(main.querySelector('input,textarea,select,form,[contenteditable=true]')).toBeNull()
  expect(Array.from(main.querySelectorAll('ol > li'), (node) => node.textContent?.trim())).toEqual(['CIF', 'FOB'])
  expect(main.textContent).not.toContain('DDP')
  literal(main, t.sample, stored.sample_policy)
  literal(main, t.warranty, stored.warranty)
  literal(main, t.service, stored.after_sales)
}
function feedback(main: Element) {
  return Array.from(main.querySelectorAll('[role=status],[role=alert],[aria-live]'), (el) => el.textContent).join(' ')
}
async function read(main: Element, terms: unknown) {
  state(main, false)
  network.mockResolvedValueOnce(result(terms))
  await click(main, labels[locale].toggle)
  state(main, true)
}
it('原登录守卫先于任一术语请求', async () => {
  readSession.mockResolvedValueOnce(null)
  await expect(render()).rejects.toMatchObject({ digest: expect.stringContaining(';/login;') })
  calls()
})
it.each([401, 403, 404, 503])('主读取 %i 不是查看态，不提供附加条款入口', async (status) => {
  const main = await render('zh-CN', initialFailure(status))
  outsideView(main)
  calls(initial)
})
it.each([
  ['zh-CN', 320],
  ['en', 1440],
] as const)('%s / %i：仅在查看态点击后才读，三项原文换行、方向及字面内容保持，收起清空', async (lang, width) => {
  const viewport = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  viewport.happyDOM.setViewport({ width, height: 800 })
  const main = await render(lang)
  const t = labels[lang]
  expect(main.querySelector('a[href="/facts"]')).not.toBeNull()
  calls(initial)
  state(main, false)
  cleared(main)
  const finish = pending()
  await click(main, t.toggle)
  state(main, true)
  cleared(main)
  expect(feedback(main)).toMatch(t.loading)
  calls(initial, endpoint)
  await finish(result(stored))
  details(main)
  await click(main, t.toggle)
  state(main, false)
  cleared(main)
  calls(initial, endpoint)
})
it.each(['zh-CN', 'en'] as const)('%s：无企业档案不同于存在但三项均未设置，重新展开重新读取', async (lang) => {
  const main = await render(lang)
  const t = labels[lang]
  await read(main, null)
  cleared(main)
  expect(main.textContent).toMatch(t.profile)
  await click(main, t.toggle)
  await read(main, { ports: ['fixture-port'] })
  safe(main)
  expect(main.textContent).not.toMatch(t.profile)
  for (const term of [t.sample, t.warranty, t.service]) expect(field(main, term).textContent).toMatch(t.absent)
  calls(initial, endpoint, endpoint)
})
it.each(['zh-CN', 'en'] as const)('%s：缺键、存量 JSON 空值、空字符串分别明示，不填默认文本', async (lang) => {
  const main = await render(lang)
  const t = labels[lang]
  await read(main, { sample_policy: null, warranty: '' })
  safe(main)
  const values = [field(main, t.sample).textContent, field(main, t.warranty).textContent, field(main, t.service).textContent]
  expect(values[0]).toMatch(t.nil)
  expect(values[1]).toMatch(t.empty)
  expect(values[2]).toMatch(t.absent)
  expect(new Set(values).size).toBe(3)
  calls(initial, endpoint)
})
it.each(['zh-CN', 'en'] as const)('%s：非文本逐项标明，保留其他合法原文；不序列化对象、数组或布尔值', async (lang) => {
  const main = await render(lang)
  const t = labels[lang]
  await read(main, { ...stored, warranty: { note: 'fixture-nested' } })
  safe(main)
  expect(field(main, t.warranty).textContent).toMatch(t.invalid)
  literal(main, t.sample, stored.sample_policy)
  literal(main, t.service, stored.after_sales)
  await click(main, t.toggle)
  await read(main, { sample_policy: ['fixture-nested'], warranty: 7219, after_sales: false })
  safe(main)
  for (const term of [t.sample, t.warranty, t.service]) expect(field(main, term).textContent).toMatch(t.invalid)
  expect(main.textContent).not.toMatch(/7219|false/)
  calls(initial, endpoint, endpoint)
})

it.each(['zh-CN', 'en'] as const)('%s：切入原术语编辑即撤下政策；取消不多读，编辑期间到达的旧请求也不回填', async (lang) => {
  const main = await render(lang)
  const t = labels[lang]
  await read(main, stored)
  details(main)
  await click(main, /^调整$|^Edit$/)
  outsideView(main)
  expect(main.querySelectorAll('input[type=checkbox]')).toHaveLength(11)
  expect(control(main, /^保存$|^Save$/).disabled).toBe(true)
  await click(main, /^取消$|^Cancel$/)
  state(main, false)
  cleared(main)
  const finish = pending()
  await click(main, t.toggle)
  await click(main, /^调整$|^Edit$/)
  outsideView(main)
  await finish(result(stored))
  outsideView(main)
  await click(main, /^取消$|^Cancel$/)
  state(main, false)
  cleared(main)
  calls(initial, endpoint, endpoint)
})
it.each([401, 403])('主术语刷新 %i 同时撤下已显示的其他条款，旧视图不再可查', async (status) => {
  const main = await render()
  await read(main, stored)
  details(main)
  const refresh = pending()
  await click(main, /^刷新$/)
  outsideView(main)
  await refresh(initialFailure(status))
  outsideView(main)
  expect(feedback(main)).toMatch(status === 401 ? /登录/ : /权限/)
  calls(initial, endpoint, initial)
})
it.each([401, 403])('主术语刷新返回 %i 后，其他条款的晚到成功不重新显示', async (status) => {
  const main = await render()
  const finish = pending()
  await click(main, labels[locale].toggle)
  network.mockResolvedValueOnce(initialFailure(status))
  await click(main, /^刷新$/)
  await finish(result(stored))
  outsideView(main)
  calls(initial, endpoint, initial)
})
it.each([
  ['zh-CN', 401],
  ['zh-CN', 403],
  ['en', 401],
  ['en', 403],
] as const)('%s 附加条款本次 %i：清空结果，不自动重读，不接收旧回包', async (lang, status) => {
  const main = await render(lang)
  const t = labels[lang]
  const old = pending()
  await click(main, t.toggle)
  await click(main, t.toggle)
  network.mockResolvedValueOnce(failure(status))
  await click(main, t.toggle)
  await old(result(stored))
  cleared(main)
  expect(feedback(main)).toMatch(status === 401 ? t.login : t.forbidden)
  expect(Boolean(main.querySelector('a[href="/login"]'))).toBe(status === 401)
  calls(initial, endpoint, endpoint)
})
it.each(['zh-CN', 'en'] as const)('%s：503 不伪装为缺项，明确重试才再查；关后重开不采用旧响应', async (lang) => {
  const main = await render(lang)
  const t = labels[lang]
  network.mockResolvedValueOnce(failure(503))
  await click(main, t.toggle)
  cleared(main)
  expect(feedback(main)).toMatch(t.error)
  expect(main.textContent).not.toMatch(t.profile)
  calls(initial, endpoint)
  const finish = pending()
  await click(main, t.retry, true)
  calls(initial, endpoint, endpoint)
  await click(main, t.toggle)
  await read(main, stored)
  details(main)
  await finish(result(null))
  details(main)
  calls(initial, endpoint, endpoint, endpoint)
})
it.each([
  ['网络断开', null],
  ['缺少 tradeTerms', {}],
  ['数组', { tradeTerms: [] }],
  ['字符串', { tradeTerms: 'private-info' }],
  ['额外联系人', { tradeTerms: { ...stored, contacts: { address: 'fixture-address' } } }],
] as const)('%s：请求异常或响应结构无效时不展示臆测值与内部明细', async (_, data) => {
  const main = await render()
  const t = labels[locale]
  if (data === null) network.mockRejectedValueOnce(new Error('fixture-detail'))
  else network.mockResolvedValueOnce(Response.json(data))
  await click(main, t.toggle)
  cleared(main)
  expect(feedback(main)).toMatch(t.error)
  expect(main.textContent).not.toMatch(t.profile)
  calls(initial, endpoint)
})
it.each(['成员', '企业', '语言'])('同根切换%s时旧内容和迟到请求都不保留，重建只读取原术语', async (kind) => {
  const main = await render()
  await read(main, stored)
  details(main)
  if (kind === '成员') readSession.mockResolvedValue({ ...session, userId: 'fixture-member-b' })
  if (kind === '企业') readSession.mockResolvedValue({ ...session, tenantId: 'fixture-team-b' })
  const next = await render(kind === '语言' ? 'en' : 'zh-CN')
  state(next, false)
  cleared(next)
  calls(initial, endpoint, initial)
  const finish = pending()
  await click(next, labels[locale].toggle)
  readSession.mockResolvedValue(session)
  const back = await render()
  await finish(result(stored))
  cleared(back)
  state(back, false)
  calls(initial, endpoint, initial, endpoint, initial)
})
