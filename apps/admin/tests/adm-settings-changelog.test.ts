// @vitest-environment happy-dom
// A7-06：经真实 /settings、requireSession、AppShell 与可折叠面板读取 #118。
// 隔离本地身份、Next 上下文和请求；只使用合成更新原文，绝不解析 HTML、加载资源或修改数据。
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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

const endpoint = '/api/changelog'
const session = { tenantId: 'fixture-team', userId: 'fixture-member' }
const stamp = '2024-02-29T00:30:17.000Z'
const raw = '  **Release**\n# Two\n[guide](https://docs.example.test/read)\n![media](https://docs.example.test/image)\n<b>literal only</b>\n  '
const item = { slug: 'alpha', title: 'Zeta <em>示例</em>', bodyMd: raw, publishedAt: stamp }
const releases = [
  item,
  { slug: 'bravo', title: 'Beta two', bodyMd: '', publishedAt: stamp },
  { slug: 'prior', title: 'Alpha one', bodyMd: 'Original body', publishedAt: '2023-12-31T23:59:00.000Z' },
]
const pageData = (lang: EnabledAdminLocale, items: typeof releases = releases) => Response.json({ locale: lang, items })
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
async function render(lang: EnabledAdminLocale = 'zh-CN') {
  locale = lang
  const file = join(dirname(fileURLToPath(import.meta.url)), '../src/app/settings/page.tsx')
  const path = existsSync(file) ? '../src/app/settings/page.tsx' : '../src/app/[...section]/page.tsx'
  const page: ReactElement<Parameters<typeof AppShell>[0]> = await (await import(path)).default({ params: Promise.resolve({ section: ['settings'] }) })
  expect(page.type).toBe(AppShell)
  expect(page.props.current).toBe('/settings')
  expect(page.props.title).toBe(MESSAGES[lang].nav.settings)
  const children = await AppShell(page.props)
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'Pacific/Honolulu', children })))
  const main = host.querySelector('main#main')
  if (!main) throw Error('Missing main landmark')
  expect(main.querySelector('h1')?.textContent).toBe(MESSAGES[lang].nav.settings)
  return main
}
function focus(el: HTMLElement) {
  expect(el.tabIndex).toBeGreaterThanOrEqual(0)
  el.focus()
  expect(document.activeElement).toBe(el)
}
function button(main: Element, name: RegExp) {
  const control = Array.from(main.querySelectorAll<HTMLButtonElement>('button[data-slot=button]')).find((el) => name.test(el.textContent ?? ''))
  if (!control) throw Error('Missing changelog action ' + name)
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

const triggers = (main: Element) => Array.from(main.querySelectorAll<HTMLButtonElement>('button[data-slot=accordion-trigger]'))
function safe(main: Element) {
  expect(main.innerHTML).not.toMatch(/fixture-team|fixture-member|private-error-detail|driver-error-canary/)
  expect(main.querySelector('form,input,textarea,select,[download],img,video,audio,iframe,object,script,embed,link')).toBeNull()
  for (const link of main.querySelectorAll('a')) expect(link.getAttribute('href')).toBe('/login')
}
function cleared(main: Element) {
  safe(main)
  expect(triggers(main)).toHaveLength(0)
  expect(main.textContent).not.toContain(item.title)
  expect(main.textContent).not.toContain(raw)
}
const labels = {
  en: { help: /Help (and|&) support/i, log: /Changelog/i, refresh: /Refresh/i, empty: /No updates/i, loading: /Loading/i },
  'zh-CN': { help: /帮助与支持/, log: /更新日志/, refresh: /刷新/, empty: /暂无更新/, loading: /加载|读取/ },
}
it('没有会话沿用登录跳转，不请求更新内容', async () => {
  readSession.mockResolvedValueOnce(null)
  await expect(render()).rejects.toMatchObject({ digest: expect.stringContaining(';/login;') })
  expect(network).not.toHaveBeenCalled()
})
it.each([
  ['zh-CN', 320],
  ['en', 1440],
] as const)('%s 宽 %i：显示当前语言及原顺序，UTC 日期不跟随本机时区，键盘可聚焦折叠原文', async (lang, width) => {
  const viewport = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  viewport.happyDOM.setViewport({ width, height: 820 })
  const finish = pending()
  const main = await render(lang)
  const t = labels[lang]
  expect(main.textContent).toMatch(t.help)
  expect(main.textContent).toMatch(t.log)
  expect(main.textContent).not.toContain(MESSAGES[lang].common.notConnected)
  expect(main.querySelector('[role=status]')?.textContent).toMatch(t.loading)
  cleared(main)
  expect(network).toHaveBeenCalledTimes(1)
  await finish(pageData(lang))
  const rows = triggers(main)
  expect(rows).toHaveLength(releases.length)
  for (const [index, entry] of releases.entries()) {
    const el = rows[index]
    if (!el) throw Error('Missing entry')
    expect(el.textContent).toContain(entry.title)
    expect(el.getAttribute('aria-expanded')).toBe('false')
    const time = el.querySelector('time')
    expect(time?.getAttribute('datetime')).toBe(entry.publishedAt)
    expect(time?.textContent).toContain('UTC')
    expect(time?.textContent).toContain(entry.publishedAt.slice(0, 4))
    if (index === 0) expect(time?.textContent).toMatch(/00:30|12:30.*AM/i)
    focus(el)
    await act(async () => el.click())
    expect(el.getAttribute('aria-expanded')).toBe('true')
    const body = document.getElementById(el.getAttribute('aria-controls') ?? '')
    expect(body?.textContent).toBe(entry.bodyMd)
    expect(body?.querySelector('a,b,em,img,strong,h1,iframe,object')).toBeNull()
    expect(el.querySelector('em')).toBeNull()
    safe(main)
    await act(async () => el.click())
    expect(el.getAttribute('aria-expanded')).toBe('false')
  }
  expect(network).toHaveBeenCalledTimes(1)
  const reload = pending()
  await click(main, t.refresh)
  cleared(main)
  expect(main.querySelector('[role=status]')?.textContent).toMatch(t.loading)
  await reload(pageData(lang, []))
  cleared(main)
  expect(main.querySelector('[role=status]')?.textContent).toMatch(t.empty)
  expect(network).toHaveBeenCalledTimes(2)
})
const full = Array.from({ length: 50 }, (_, n) => ({ ...item, slug: 'entry-' + String(n).padStart(2, '0'), title: 'Title ' + (50 - n) }))
it('完整 50 条同日记录保持服务顺序，不杜撰下一页', async () => {
  network.mockResolvedValueOnce(pageData('en', full))
  const main = await render('en')
  const list = triggers(main)
  expect(list).toHaveLength(50)
  for (const [index, entry] of full.entries()) expect(list[index]?.textContent).toContain(entry.title)
  safe(main)
  expect(main.textContent).not.toMatch(/load more|next page/i)
  expect(network).toHaveBeenCalledTimes(1)
})
it.each([
  [401, 'unauthenticated', /登录/],
  [403, 'forbidden', /无权|权限/],
  [503, 'unavailable', /暂时|不可用/],
] as const)('刷新 %i 立即撤下旧文，只有未登录才提供登录链接', async (status, code, message) => {
  network.mockResolvedValueOnce(pageData('zh-CN')).mockResolvedValueOnce(failure(status, code))
  const main = await render()
  expect(triggers(main)).toHaveLength(3)
  await click(main, /刷新/)
  cleared(main)
  expect(main.querySelector('[role=alert]')?.textContent).toMatch(message)
  expect(Boolean(main.querySelector('a[href="/login"]'))).toBe(status === 401)
  expect(network).toHaveBeenCalledTimes(2)
  if (status === 503) {
    network.mockResolvedValueOnce(pageData('zh-CN', [item]))
    await click(main, /重试/)
    expect(triggers(main)).toHaveLength(1)
    expect(network).toHaveBeenCalledTimes(3)
  }
})
it.each([
  ['网络中断', null],
  ['后台已切换语言', { locale: 'zh-CN', items: releases }],
  ['非启用语言', { locale: 'vi', items: releases }],
  ['缺少列表', { locale: 'en' }],
  ['缺少正文', { locale: 'en', items: [item, { ...releases[1], bodyMd: null }] }],
  ['不存在的日期', { locale: 'en', items: [{ ...item, publishedAt: '2023-02-29T05:30:00.000Z' }] }],
  ['超过服务约定的最大条数', { locale: 'en', items: [...full, item] }],
] as const)('%s：不得截取、回退到另一语言或伪装为空，明确重试才再查询', async (_, body) => {
  if (body === null) network.mockRejectedValueOnce(new Error('driver-error-canary'))
  else network.mockResolvedValueOnce(Response.json(body))
  const main = await render('en')
  cleared(main)
  expect(main.querySelector('[role=alert]')?.textContent).toMatch(/unavailable|couldn.t load|unable to load/i)
  expect(main.textContent).not.toMatch(labels.en.empty)
  expect(network).toHaveBeenCalledTimes(1)
  network.mockResolvedValueOnce(pageData('en', [item]))
  await click(main, /Retry/i)
  expect(triggers(main)).toHaveLength(1)
  expect(network).toHaveBeenCalledTimes(2)
})
it.each(['会话', '语言'])('同一 React 根更换%s，过期请求晚到不覆盖新视图', async (kind) => {
  network.mockResolvedValueOnce(pageData('zh-CN', [item]))
  const main = await render()
  expect(triggers(main)[0]?.textContent).toContain(item.title)
  const previous = pending()
  await click(main, /刷新/)
  const current = pending()
  if (kind === '会话') readSession.mockResolvedValueOnce({ ...session, tenantId: 'fixture-team-b' })
  const nextLang = kind === '会话' ? 'zh-CN' : 'en'
  const next = await render(nextLang)
  cleared(next)
  expect(network).toHaveBeenCalledTimes(3)
  const recent = { ...item, title: 'Current release only', bodyMd: 'New body' }
  await current(pageData(nextLang, [recent]))
  await previous(pageData('zh-CN'))
  safe(next)
  expect(triggers(next)).toHaveLength(1)
  expect(triggers(next)[0]?.textContent).toContain(recent.title)
  expect(next.textContent).not.toContain(item.title)
  expect(network).toHaveBeenCalledTimes(3)
})
it('同语言切换成员后立即清空已展开的原文，新视图无权也不保留', async () => {
  network.mockResolvedValueOnce(pageData('zh-CN', [item]))
  const main = await render()
  const trigger = triggers(main)[0]
  if (!trigger) throw Error('Missing release')
  await act(async () => trigger.click())
  expect(main.textContent).toContain(raw)
  const finish = pending()
  readSession.mockResolvedValueOnce({ ...session, userId: 'fixture-member-b' })
  const next = await render()
  cleared(next)
  await finish(failure(403, 'forbidden'))
  cleared(next)
  expect(next.querySelector('[role=alert]')?.textContent).toMatch(/无权|权限/)
  expect(network).toHaveBeenCalledTimes(2)
})
