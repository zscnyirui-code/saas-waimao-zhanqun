// @vitest-environment happy-dom
// B3-07 / D43：在真实档案页，仅编辑者主动请求 #551 时展示已存原文。
// 合成会话和离线返回。版本不是确认状态，不请求确认、其他资料、生成或翻译。
import { SITE_LOCALES } from '@platform/core'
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
const endpoint = '/api/company/story/edit-baseline'
const draft = { pageId: 'a1000001-0000-4000-8000-000000000001', siteId: 'a2000001-0000-4000-8000-000000000001', route: '/sample-draft', draftVersion: 23 }
const revision = 'b3070000-0000-4000-8000-000000000007'
const translated = {
  'zh-TW': '  原文甲\n第二段。  ',
  vi: '  Xưởng mẫu.\n\tDòng tiếp theo.  ',
  ar: 'قصة اختبار 123',
  en: '  Fixture studio.\n\n  <em>Text</em> [text](https://fixture.example.test/story)  ',
  'zh-CN': '样例原文乙',
}
const baseline = (expectedStory: unknown) => Response.json({ expectedStory, expectedRevision: revision })
const failure = (status: number, code: string) => Response.json({ code, detail: 'private-context-canary' }, { status })
const network = vi.fn<typeof fetch>(),
  fetcher = vi.fn<typeof fetch>()
const labels = {
  'zh-CN': {
    story: /公司故事|企业故事/,
    loading: /加载|正在读取/,
    empty: /未设置|未填写|暂无.*故事|尚[未无].*故事|未保存|没有.*故事|故事为空|未记录/,
    missing: /未找到企业档案|暂无企业档案|没有企业档案|企业档案不存在/,
    denied: /权限|无权/,
    signedOut: /登录/,
    failed: /无法|失败|暂时|不可用|异常/,
    retry: /重试|重新读取|重新加载/,
  },
  en: {
    story: /company story|company stories|company narrative/i,
    loading: /loading|reading/i,
    empty: /no (.* )?stor(y|ies)|not (yet )?(set|provided|recorded|saved)|story is empty/i,
    missing: /no company profile|company profile (was )?(not found|does not exist)/i,
    denied: /permission|access denied|not allowed/i,
    signedOut: /sign in|log in|session expired/i,
    failed: /temporarily|unable|cannot|unavailable|failed|could not|unexpected/i,
    retry: /retry|reload|try again/i,
  },
}
let root: Root
let container: HTMLDivElement
function urlOf(input: Parameters<typeof fetch>[0]) {
  return new URL(input instanceof Request ? input.url : String(input), location.href)
}
beforeEach(() => {
  locale = 'zh-CN'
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
    if (url.pathname === endpoint) expect(url.search + url.hash).toBe('')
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
  const display = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  display.happyDOM.setViewport({ width: lang === 'en' ? 1440 : 320, height: 820 })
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

function checks(main: Element, open: boolean) {
  const toggle = button(main, labels[locale].story)
  expect(toggle.getAttribute('aria-expanded')).toBe(String(open))
  expect(toggle.type).toBe('button')
  expect(main.querySelector('a[href="/facts/incoterms"]')).not.toBeNull()
  expect(main.textContent).toContain(draft.route)
  expect(main.innerHTML).not.toMatch(/fixture-tenant|fixture-member|private-context-canary|\[object Object\]/)
  expect(main.innerHTML).not.toContain(revision)
}
function panel(main: Element) {
  checks(main, true)
  const id = button(main, labels[locale].story).getAttribute('aria-controls')
  const area = document.getElementById(id ?? '')
  if (!area || !main.contains(area) || area.hidden) throw Error('Missing expanded story view')
  expect(area.querySelector('form,input,textarea,select,[contenteditable=true],em,iframe,img,video,script,object,[download]')).toBeNull()
  for (const a of area.querySelectorAll('a')) expect(a.getAttribute('href')).toBe('/login')
  for (const b of area.querySelectorAll('button'))
    expect(b.textContent).not.toMatch(/编辑|生成|翻译|确认|发布|保存|edit|generate|translate|confirm|publish|save/i)
  return area
}
function clear(main: Element) {
  for (const text of Object.values(translated)) expect(main.textContent).not.toContain(text.trim())
  expect(main.textContent).not.toMatch(/private-context-canary|fixture\.example\.test|previous-draft|previous-result/)
}
function closed(main: Element) {
  checks(main, false)
  clear(main)
}
function contents(main: Element, expected: Record<string, string>) {
  const area = panel(main)
  for (const [lang, text] of Object.entries(expected)) {
    const exact = Array.from(area.querySelectorAll('[lang]')).find((el) => {
      if (el.getAttribute('lang') !== lang) return false
      return [el, ...el.querySelectorAll('*')].some((node) => node.textContent === text)
    })
    if (!exact) throw Error('Missing original text in ' + lang)
    const literal = [exact, ...exact.querySelectorAll('*')].reverse().find((node) => node.textContent === text)
    expect(literal?.closest('[translate=no]')).not.toBeNull()
    const isolate = literal?.closest('[dir]')
    expect(['auto', lang === 'ar' ? 'rtl' : 'ltr']).toContain(isolate?.getAttribute('dir'))
  }
  expect(area.textContent).not.toMatch(/故事已确认|故事未确认|已发布故事|story (is |has been )?(not )?(confirmed|published)/i)
}
async function activate(main: Element, key: 'Enter' | ' ') {
  const toggle = button(main, labels[locale].story)
  toggle.focus()
  expect(document.activeElement).toBe(toggle)
  const send = (type: string) => toggle.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true }))
  // happy-dom 不合成键盘激活，仅补一次尚未被取消的默认 click。
  await act(async () => {
    const down = send('keydown')
    if (down && key === 'Enter') toggle.click()
    const up = send('keyup')
    if (down && up && key === ' ') toggle.click()
  })
}
async function open(main: Element, value: Response) {
  closed(main)
  fetcher.mockResolvedValueOnce(value)
  await click(main, labels[locale].story)
  return panel(main)
}
it('未登录由原页面守卫拒绝，不触发读取', async () => {
  readSession.mockResolvedValueOnce(null)
  await expect(render()).rejects.toMatchObject({ digest: expect.stringContaining(';/login;') })
  expect(network).not.toHaveBeenCalled()
})
for (const lang of ['zh-CN', 'en'] as const) {
  const t = labels[lang]
  it(lang + '：原同步列表、贸易术语和禁译词入口保留，无额外首读或输入', async () => {
    const main = await render(lang)
    expect(main.textContent).toContain(draft.route)
    expect(main.querySelector('a[href="/facts/incoterms"]')).not.toBeNull()
    button(main, /查看禁译词|view do-not-translate terms/i)
    expect(main.querySelector('form,input,select,textarea')).toBeNull()
    expect(network).toHaveBeenCalledTimes(1)
    expect(fetcher).not.toHaveBeenCalled()
  })
  it(lang + '：明确键盘展开只读一次，保留原语言、段落、空白和惰性文本，收起即撤下', async () => {
    const main = await render(lang)
    closed(main)
    const settle = delayed()
    await activate(main, 'Enter')
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(panel(main).textContent).toMatch(t.loading)
    clear(main)
    await settle(baseline(translated))
    contents(main, translated)
    await activate(main, ' ')
    closed(main)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it(lang + '：存储语种不止开放站点三语；再读单语言时不回退、不补齐其余内容', async () => {
    const main = await render(lang)
    const all = Object.fromEntries(SITE_LOCALES.map((code) => [code, '  Original ' + code + ' chapter.  ']))
    await open(main, baseline(all))
    contents(main, all)
    await click(main, t.story)
    await open(main, baseline({ vi: translated.vi }))
    contents(main, { vi: translated.vi })
    const area = panel(main)
    expect(area.textContent).not.toContain('Original ')
    expect(area.textContent?.split(translated.vi)).toHaveLength(2)
    for (const [code, text] of Object.entries(translated)) if (code !== 'vi') expect(area.textContent).not.toContain(text.trim())
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
  it(lang + '：有档案但故事为空是正常结果，不同于 404 无档案', async () => {
    const main = await render(lang)
    const area = await open(main, baseline({}))
    expect(area.textContent).toMatch(t.empty)
    expect(area.textContent).not.toMatch(t.missing)
    expect(area.querySelector('[role=alert]')).toBeNull()
    await click(main, t.story)
    const missing = await open(main, failure(404, 'not_found'))
    expect(missing.textContent).toMatch(t.missing)
    expect(missing.textContent).not.toMatch(t.empty)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
  it.each([401, 403])(lang + '：%i 区分失效与无权，已收起的迟到结果不能替换本次状态', async (status) => {
    const main = await render(lang)
    const finish = delayed()
    await click(main, t.story)
    await click(main, t.story)
    await open(main, failure(status, status === 401 ? 'unauthenticated' : 'forbidden'))
    await finish(baseline(translated))
    clear(main)
    const area = panel(main)
    expect(area.textContent).toMatch(status === 401 ? t.signedOut : t.denied)
    expect(Boolean(area.querySelector('a[href="/login"]'))).toBe(status === 401)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
  it(lang + '：503 不显示空故事或错误原文，明确重试才能恢复', async () => {
    const main = await render(lang)
    const area = await open(main, failure(503, 'external_unavailable'))
    expect(area.textContent).toMatch(t.failed)
    expect(area.textContent).not.toMatch(t.empty)
    clear(main)
    expect(fetcher).toHaveBeenCalledTimes(1)
    fetcher.mockResolvedValueOnce(baseline(translated))
    await click(area, t.retry)
    contents(main, translated)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
  it.each([
    ['缺少原文对象', undefined],
    ['值非文本', { vi: { text: 'private-context-canary' } }],
  ] as const)(lang + '：异常回包%s不当作空故事、也不输出内部字段', async (_, value) => {
    const main = await render(lang)
    const area = await open(main, baseline(value))
    expect(area.textContent).toMatch(t.failed)
    expect(area.textContent).not.toMatch(t.empty)
    clear(main)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it(lang + '：同语种新会话和语言切换清空内容；只在再次明确打开后读取，不复用旧响应', async () => {
    const main = await render(lang)
    await open(main, baseline(translated))
    contents(main, translated)
    readSession.mockResolvedValue({ tenantId: 'fixture-team-two', userId: 'fixture-member-two' })
    const other = await render(lang)
    closed(other)
    expect(fetcher).toHaveBeenCalledTimes(1)
    const later = delayed()
    await click(other, t.story)
    const current = await render(lang === 'zh-CN' ? 'en' : 'zh-CN')
    closed(current)
    expect(fetcher).toHaveBeenCalledTimes(2)
    await open(current, baseline({ fr: 'Nouveau texte.' }))
    await later(baseline(translated))
    contents(current, { fr: 'Nouveau texte.' })
    clear(current)
    expect(fetcher).toHaveBeenCalledTimes(3)
  })
}
