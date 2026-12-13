// @vitest-environment happy-dom
// B3-02 / #164、#240：只在 #518 查看态按需读 ports；#657 的政策摘要绝不作为港口读取回执。
// 真实页面和守卫，合成双语会话与回包；不调用真实公司接口、不上传、不保存。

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
const ports = ['  Fixture Z\n  Line 2  ', 'ميناء A 21', '  Fixture Z\n  Line 2  ', '<em>港</em> [fixture](https://port.example.test/ref)']
const stored = {
  ports,
  incoterms: ['DDP'],
  payment_methods: ['fixture-method'],
  sample_policy: 'fixture-sample',
  warranty: 'fixture-warranty',
  after_sales: 'fixture-service',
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
    ports: /^常用港口$/,
    policies: /^其他贸易条款$/,
    loading: /加载|读取/,
    absent: /未设置|未登记|未填写|未记录/,
    empty: /列表为空|空列表|暂无港口|没有港口|未列出港口|未列出常用港口/,
    invalid: /格式|非文本|不是文本|异常|无效/,
    profile: /未找到企业档案|暂无企业档案|没有企业档案/,
    login: /登录/,
    forbidden: /权限|无权/,
    error: /无法|不可用|失败|异常|暂时/,
    retry: /^重试$|^重新读取$/,
  },
  en: {
    ports: /^(common|frequently used|usual|regular) ports$/i,
    policies: /^other trade terms$/i,
    loading: /loading|reading/i,
    absent: /not set|not recorded|not provided|not configured/i,
    empty: /empty|no (common )?ports|no entries/i,
    invalid: /format|invalid|non-text|not text|unexpected/i,
    profile: /no company profile|company profile (was )?not found/i,
    login: /sign in|log in/i,
    forbidden: /permission|access denied/i,
    error: /temporarily|unavailable|unable|failed|cannot|unexpected/i,
    retry: /^retry$|^reload$|^try again$/i,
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
  const screen = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  screen.happyDOM.setViewport({ width: lang === 'zh-CN' ? 320 : 1440, height: 820 })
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
  expect(main.innerHTML).not.toMatch(/fixture-(team|member|method|detail|nested)|\[object Object\]/)
  expect(main.querySelector('img,object,iframe,video,script,embed,[download]')).toBeNull()
  for (const a of main.querySelectorAll('a')) expect(['/facts', '/login']).toContain(a.getAttribute('href'))
}
function clear(main: Element) {
  safe(main)
  expect(main.textContent).not.toMatch(/Fixture Z|port\.example\.test|ميناء|previous-port/)
}
function notOffered(main: Element) {
  clear(main)
  expect(Array.from(main.querySelectorAll('button')).some((b) => labels[locale].ports.test(b.textContent?.trim() ?? ''))).toBe(false)
}
function panel(main: Element) {
  const button = control(main, labels[locale].ports)
  expect(button.getAttribute('aria-expanded')).toBe('true')
  const target = document.getElementById(button.getAttribute('aria-controls') ?? '')
  if (!target || !main.contains(target) || target.hidden) throw Error('Missing expanded port list')
  return target
}
function closed(main: Element) {
  clear(main)
  expect(control(main, labels[locale].ports).getAttribute('aria-expanded')).toBe('false')
}
function contents(main: Element, values: string[]) {
  safe(main)
  const area = panel(main)
  expect(area.querySelector('em,a,button,form,input,textarea,select,[contenteditable=true]')).toBeNull()
  expect(area.textContent).not.toMatch(/DDP|fixture-(sample|warranty|service)/)
  const items = Array.from(area.querySelectorAll('li'))
  expect(items.map((row) => row.querySelector('bdi[dir=auto]')?.textContent)).toEqual(values)
  for (const row of items) expect(row.querySelector('bdi')?.closest('[translate=no]')).not.toBeNull()
}
async function open(main: Element, terms: unknown) {
  closed(main)
  network.mockResolvedValueOnce(result(terms))
  await click(main, labels[locale].ports)
  return panel(main)
}
// happy-dom 不派发原生键盘默认 click，仅在按键未被取消时补一次。
async function activate(main: Element, key: 'Enter' | ' ') {
  const button = control(main, labels[locale].ports)
  expect(button.type).toBe('button')
  expect(button.disabled).toBe(false)
  expect(button.tabIndex).toBeGreaterThanOrEqual(0)
  button.focus()
  expect(document.activeElement).toBe(button)
  const send = (type: string) => button.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true }))
  await act(async () => {
    const down = send('keydown')
    if (down && key === 'Enter') button.click()
    const up = send('keyup')
    if (down && up && key === ' ') button.click()
  })
}
it('未登录时由原页面拒绝，不发请求', async () => {
  readSession.mockResolvedValueOnce(null)
  await expect(render()).rejects.toMatchObject({ digest: expect.stringContaining(';/login;') })
  calls()
})
it.each([401, 403, 404, 503])('原术语 %i 无查看态，不出现港口入口也不请求', async (status) => {
  notOffered(await render('en', initialFailure(status)))
  calls(initial)
})
for (const lang of ['zh-CN', 'en'] as const) {
  const t = labels[lang]
  it(lang + '：原查看态只读原术语，查看其他条款不展示或预读港口', async () => {
    const main = await render(lang)
    calls(initial)
    network.mockResolvedValueOnce(result(stored))
    await click(main, t.policies)
    expect(Array.from(main.querySelectorAll('dd'), (el) => el.textContent)).toEqual([stored.sample_policy, stored.warranty, stored.after_sales])
    clear(main)
    calls(initial, endpoint)
  })
  it(lang + '：原生键盘显式开合，真实加载后按原序显示，保留重复、空白、方向和惰性文本', async () => {
    const main = await render(lang)
    closed(main)
    calls(initial)
    const settle = pending()
    await activate(main, 'Enter')
    expect(panel(main).textContent).toMatch(t.loading)
    clear(main)
    calls(initial, endpoint)
    await settle(result(stored))
    contents(main, ports)
    expect(main.textContent).not.toMatch(/DDP|fixture-(sample|warranty|service)/)
    expect(Array.from(main.querySelectorAll('ol > li'), (n) => n.textContent?.trim()).slice(0, 2)).toEqual(['CIF', 'FOB'])
    await activate(main, ' ')
    closed(main)
    calls(initial, endpoint)
  })
  it(lang + '：另开港口重新读取，不借用其他条款快照，不错投相邻字段', async () => {
    const main = await render(lang)
    network.mockResolvedValueOnce(result({ ...stored, ports: ['previous-port'] }))
    await click(main, t.policies)
    await click(main, t.policies)
    await open(main, stored)
    contents(main, ports)
    expect(main.textContent).not.toMatch(/previous-port|fixture-(sample|warranty|service)/)
    calls(initial, endpoint, endpoint)
  })
  it(lang + '：无档案、未登记、显式空列表和历史非文本列表均明确区分，不自动补值', async () => {
    const main = await render(lang)
    const messages = new Set<string>()
    for (const [terms, label] of [
      [null, t.profile],
      [{ payment_methods: stored.payment_methods }, t.absent],
      [{ ports: [] }, t.empty],
      [{ ports: ['entry', null, { text: 'fixture-nested' }] }, t.invalid],
    ] as const) {
      const area = await open(main, terms)
      clear(main)
      expect(area.textContent).toMatch(label)
      messages.add(area.textContent ?? '')
      await click(main, t.ports)
    }
    expect(messages.size).toBe(4)
    calls(initial, endpoint, endpoint, endpoint, endpoint)
  })
  it.each([401, 403])(lang + '：折叠后再查为 %i 时清屏，不接收已关闭的旧成功回包', async (status) => {
    const main = await render(lang)
    const late = pending()
    await click(main, t.ports)
    await click(main, t.ports)
    network.mockResolvedValueOnce(failure(status))
    await click(main, t.ports)
    await late(result(stored))
    clear(main)
    expect(panel(main).textContent).toMatch(status === 401 ? t.login : t.forbidden)
    expect(Boolean(main.querySelector('a[href="/login"]'))).toBe(status === 401)
    calls(initial, endpoint, endpoint)
  })
  it(lang + '：服务不可用不是未登记，显式重试才读取新列表', async () => {
    const main = await render(lang)
    network.mockResolvedValueOnce(failure(503))
    await click(main, t.ports)
    clear(main)
    const area = panel(main)
    expect(area.textContent).toMatch(t.error)
    expect(area.textContent).not.toMatch(t.absent)
    calls(initial, endpoint)
    network.mockResolvedValueOnce(result(stored))
    await click(area, t.retry)
    contents(main, ports)
    calls(initial, endpoint, endpoint)
  })
  it(lang + '：进入调整时丢弃结果，取消不重读；离开查看态的晚包不得恢复', async () => {
    const main = await render(lang)
    await open(main, stored)
    contents(main, ports)
    await click(main, /^调整$|^Edit$/)
    notOffered(main)
    expect(main.querySelectorAll('input[type=checkbox]')).toHaveLength(11)
    await click(main, /^取消$|^Cancel$/)
    closed(main)
    const late = pending()
    await click(main, t.ports)
    await click(main, /^调整$|^Edit$/)
    await click(main, /^取消$|^Cancel$/)
    await late(result(stored))
    closed(main)
    calls(initial, endpoint, endpoint)
  })
  it(lang + '：原查看态刷新失权后不保留先前港口', async () => {
    const main = await render(lang)
    await open(main, stored)
    contents(main, ports)
    network.mockResolvedValueOnce(initialFailure(403))
    await click(main, /^刷新$|^Refresh$/)
    notOffered(main)
    expect(main.textContent).toMatch(t.forbidden)
    calls(initial, endpoint, initial)
  })
  it(lang + '：同语种切换合成会话、切换语言都丢弃原快照及晚包', async () => {
    const main = await render(lang)
    await open(main, stored)
    contents(main, ports)
    readSession.mockResolvedValue({ tenantId: 'second-team', userId: 'second-member' })
    const other = await render(lang)
    closed(other)
    const late = pending()
    await click(other, t.ports)
    const current = await render(lang === 'en' ? 'zh-CN' : 'en')
    await open(current, { ports: ['new-only'] })
    await late(result(stored))
    clear(current)
    contents(current, ['new-only'])
    calls(initial, endpoint, initial, endpoint, initial, endpoint)
  })
}
