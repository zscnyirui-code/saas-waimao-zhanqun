// @vitest-environment happy-dom
// A3-01 / L09 · #315 目录只作参考，不能代选、绑定行业或推进开通。
// 挂载真实页面、守卫和原六步向导，仅以合成会话和内存响应观察只读边界。
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import en from '@/app/onboarding/messages/en.json'
import zh from '@/app/onboarding/messages/zh-CN.json'
import OnboardingPage from '@/app/onboarding/page'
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
const endpoint = '/api/merchant/industry-packs'
const session = { tenantId: 'fixture-team', userId: 'fixture-member' }
const failure = (status: number, code: string) => Response.json({ code, detail: 'private-error-detail' }, { status })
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
    expect(url.origin + url.pathname).toBe(new URL(endpoint, location.href).href)
    const query = url.searchParams
    expect(query.getAll('after').length).toBeLessThanOrEqual(1)
    expect(query.getAll('limit')).toEqual(query.has('limit') ? ['20'] : [])
    for (const key of query.keys()) expect(['after', 'limit']).toContain(key)
    expect(url.hash).toBe('')
    expect((init?.method ?? req?.method ?? 'GET').toUpperCase()).toBe('GET')
    expect(init?.body ?? req?.body ?? null).toBeNull()
    expect(init?.credentials ?? req?.credentials).not.toBe('omit')
    expect(init?.cache ?? req?.cache).toBe('no-store')
  }
  expect(localStorage.length).toBe(0)
  expect(sessionStorage.length).toBe(0)
})
async function render(lang: EnabledAdminLocale = 'zh-CN') {
  locale = lang
  const viewport = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  viewport.happyDOM.setViewport({ width: lang === 'zh-CN' ? 320 : 1440, height: 820 })
  const element: ReactElement<Parameters<typeof AppShell>[0]> = await OnboardingPage()
  expect(element.type).toBe(AppShell)
  expect(element.props.current).toBe('/onboarding')
  const children = await AppShell(element.props)
  await act(async () =>
    root.render(h(StrictMode, null, h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'Pacific/Honolulu', children }))),
  )
  const main = host.querySelector('main#main')
  if (!main) throw Error('Missing main')
  return main
}
function focus(el: HTMLElement) {
  expect(el.tabIndex).toBeGreaterThanOrEqual(0)
  el.focus()
  expect(document.activeElement).toBe(el)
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

function requests(...wanted: (string | null)[]) {
  expect(network.mock.calls.map(([input]) => new URL(input instanceof Request ? input.url : String(input), location.href).searchParams.get('after'))).toEqual(
    wanted,
  )
}

const pack = (n: number) => ({ code: 'fixture_' + String(n).padStart(2, '0'), names: { en: 'Fixture pack ' + (90 - n), 'zh-CN': '合成目录名 ' + (90 - n) } })
const page = (packs: ReturnType<typeof pack>[], nextCursor: string | null = null) => Response.json({ packs, nextCursor })
const first = Array.from({ length: 20 }, (_, i) => pack(i + 1))
const cursor = 'fixture_20'
const last = [pack(21), pack(22)]
const copy = {
  'zh-CN': {
    wizard: zh,
    toggle: /行业(?:包)?目录|行业(?:包)?列表|可用行业|已发布行业/,
    loading: /加载|读取|查询/,
    empty: /没有.*行业|暂无.*行业|尚无.*行业|目录为空|本页为空|没有.*记录/,
    next: /下一页|下一批|加载更多|继续查看/,
    retry: /重试|重新读取|重新加载|刷新/,
    deny: /无权|权限/,
    invalid: /游标|分页|位置|失效|翻页/,
    login: /登录/,
    failed: /暂时|不可用|无法|失败|异常/,
  },
  en: {
    wizard: en,
    toggle: /industr(?:y|ies).*(?:directory|list|catalog)|(?:available|published|view|show|hide|browse).*industr(?:y|ies)/i,
    loading: /loading|reading|retrieving/i,
    empty: /no (?:.* )?(?:industries|packs|entries|results|records)|empty directory|is empty/i,
    next: /next page|next batch|load more|^next$/i,
    retry: /retry|try again|reload|refresh/i,
    deny: /permission|not allowed|access denied|no access/i,
    invalid: /cursor|page (position|token|expired)|invalid page|pagination|expired|position/i,
    login: /log in|sign in|session expired/i,
    failed: /temporar|unavailable|failed|unable|cannot|could not|couldn.t/i,
  },
}
function industry() {
  const step = host.querySelector('[data-onboarding-step=industry]')
  if (!step) throw Error('Missing original L09')
  return step
}
function button(root: Element, label: RegExp | string) {
  const b = Array.from(root.querySelectorAll('button')).find((el) =>
    typeof label === 'string' ? el.textContent?.trim() === label : label.test(el.textContent?.trim() ?? ''),
  )
  if (!b) throw Error('Missing button: ' + label)
  expect(b.type).toBe('button')
  expect(b.disabled).toBe(false)
  return b
}
function toggle() {
  return button(industry(), copy[locale].toggle)
}
function region() {
  const b = toggle()
  expect(b.getAttribute('aria-expanded')).toBe('true')
  const panel = document.getElementById(b.getAttribute('aria-controls') ?? '')
  if (!panel || panel.hidden || !industry().contains(panel)) throw Error('Missing expanded industry directory')
  expect(panel.querySelector('input,form,textarea,select,button[aria-pressed],[role=option],[role=radio],[contenteditable=true]')).toBeNull()
  expect(panel.innerHTML).not.toMatch(/fixture-team|fixture-member|private-error-detail|unexpected request/i)
  for (const link of panel.querySelectorAll('a')) expect(link.getAttribute('href')).toBe('/login')
  return panel
}
function clear() {
  expect(host.textContent).not.toMatch(/Fixture pack|合成目录名|fixture_[0-9]+|private-error-detail/)
}
function closed() {
  expect(toggle().getAttribute('aria-expanded')).toBe('false')
  clear()
}
function choice() {
  const labels = copy[locale].wizard.l09.industries
  const first = button(industry(), labels.lighting)
  const second = button(industry(), labels.appliances)
  return [first, second].map((el) => el.getAttribute('aria-pressed'))
}
async function click(control: HTMLButtonElement, twice = false) {
  focus(control)
  await act(async () => {
    control.click()
    if (twice) control.click()
  })
}
async function keyActivate(key: 'Enter' | ' ') {
  const b = toggle()
  focus(b)
  const send = (type: string) => b.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true }))
  // happy-dom 不执行浏览器点击默认行为，仅在按键未取消时补一次。
  await act(async () => {
    const down = send('keydown')
    if (down && key === 'Enter') b.click()
    const up = send('keyup')
    if (down && up && key === ' ') b.click()
  })
}
function results(packs: ReturnType<typeof pack>[]) {
  const panel = region()
  const other = locale === 'en' ? 'zh-CN' : 'en'
  const nodes = Array.from(panel.querySelectorAll('li,tbody tr'))
  expect(nodes).toHaveLength(packs.length)
  packs.forEach(({ names }, i) => {
    const row = nodes[i]
    expect(row?.textContent).toContain(names[locale])
    expect(row?.textContent).not.toContain(names[other])
    expect(row?.querySelector('a,button,em,input,[tabindex]')).toBeNull()
  })
}
async function open(response: Response) {
  closed()
  network.mockResolvedValueOnce(response)
  await click(toggle())
  return region()
}
it('未登录沿用原有守卫，无请求', async () => {
  readSession.mockResolvedValueOnce(null)
  await expect(render()).rejects.toMatchObject({ digest: expect.stringContaining(';/login;') })
  requests()
})
for (const lang of ['zh-CN', 'en'] as const) {
  const t = copy[lang]
  it(lang + '：原两项选择、原下一步和上一步均不预读目录或另起会话', async () => {
    const main = await render(lang)
    expect(choice()).toEqual(['true', 'false'])
    await click(button(industry(), t.wizard.l09.industries.appliances))
    await click(button(main, t.wizard.actions.next))
    expect(main.querySelector('[data-onboarding-step=upload]')).not.toBeNull()
    await click(button(main, t.wizard.actions.prev))
    expect(choice()).toEqual(['false', 'true'])
    requests()
  })
  it(lang + '：明确展开才读，加载时不改原选项，按当前语言和服务顺序展示惰性文本', async () => {
    await render(lang)
    await click(button(industry(), t.wizard.l09.industries.appliances))
    closed()
    const settle = pending()
    focus(toggle())
    requests()
    await keyActivate('Enter')
    requests(null)
    expect(region().textContent).toMatch(t.loading)
    expect(choice()).toEqual(['false', 'true'])
    const literal = {
      code: 'fixture_01',
      names: { en: 'Fixture pack <em>Test</em> https://fixture.example.test', 'zh-CN': '合成目录名 <em>甲</em> https://fixture.example.test' },
    }
    await settle(page([literal, pack(2)]))
    results([literal, pack(2)])
    await keyActivate(' ')
    closed()
    expect(choice()).toEqual(['false', 'true'])
    requests(null)
  })
  it(lang + '：按原游标主动翻页，连击不叠加读，空游标才终止，不修改选择或推进', async () => {
    await render(lang)
    const area = await open(page(first, cursor))
    results(first)
    network.mockResolvedValueOnce(page(last))
    await click(button(area, t.next), true)
    requests(null, cursor)
    results(last)
    expect(region().textContent).not.toContain(first[0]?.names[lang])
    expect(region().textContent).not.toMatch(t.next)
    expect(choice()).toEqual(['true', 'false'])
  })
  it(lang + '：恰好二十条但没有续页，重开重新查看，空目录不替换原行业项', async () => {
    await render(lang)
    await open(page(first))
    results(first)
    expect(region().textContent).not.toMatch(t.next)
    await click(toggle())
    const empty = await open(page([]))
    clear()
    expect(empty.textContent).toMatch(t.empty)
    expect(choice()).toEqual(['true', 'false'])
    requests(null, null)
  })
  it.each([400, 401, 403])(lang + '：续页 %i 清旧页，分别提示游标、登录、权限，无自动重试', async (status) => {
    await render(lang)
    const [code, message] =
      status === 400 ? (['invalid_input', t.invalid] as const) : status === 401 ? (['unauthenticated', t.login] as const) : (['forbidden', t.deny] as const)
    const panel = await open(page(first, cursor))
    results(first)
    network.mockResolvedValueOnce(failure(status, code))
    await click(button(panel, t.next))
    clear()
    const current = region()
    expect(current.textContent).toMatch(message)
    expect(Boolean(current.querySelector('a[href="/login"]'))).toBe(status === 401)
    expect(choice()).toEqual(['true', 'false'])
    requests(null, cursor)
  })
  it(lang + '：服务失败不假报空，用户明确重试、关闭后旧响应不得覆盖新结果', async () => {
    await render(lang)
    const error = await open(failure(503, 'external_unavailable'))
    expect(error.textContent).toMatch(t.failed)
    expect(error.textContent).not.toMatch(t.empty)
    clear()
    requests(null)
    const late = pending()
    await click(button(error, t.retry))
    await click(toggle())
    await open(page(last))
    await late(page(first, cursor))
    results(last)
    requests(null, null, null)
  })
  it(lang + '：L09 离步清理，回来不自动重读，原选择仍在', async () => {
    const main = await render(lang)
    await click(button(industry(), t.wizard.l09.industries.appliances))
    const late = pending()
    await click(toggle())
    await click(button(main, t.wizard.actions.next))
    expect(main.querySelector('[data-onboarding-step=upload]')).not.toBeNull()
    await click(button(main, t.wizard.actions.prev))
    await late(page(first, cursor))
    closed()
    expect(choice()).toEqual(['false', 'true'])
    requests(null)
  })
  it(lang + '：同语言新视图与切语种均不借用旧结果；原回包不能替换重新打开后的目录', async () => {
    await render(lang)
    await open(page(first, cursor))
    results(first)
    await render(lang)
    closed()
    const late = pending()
    await click(toggle())
    await render(lang === 'en' ? 'zh-CN' : 'en')
    closed()
    await open(page(last))
    await late(page(first, cursor))
    results(last)
    requests(null, null, null)
  })
}
