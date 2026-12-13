// @vitest-environment happy-dom
// D01 / M01：数据库 SELECT 1 只能说明技术连接，不能说明商户没有网站、自动化或询盘。
// 实际 HomePage、守卫、AppShell 与双语资源；会话和连通性探针均为本地合成，不读业务表。
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import HomePage from '@/app/page'
import { AppShell } from '@/components/app-shell'
import { Icon } from '@/components/icons'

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

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb }))

const query = vi.fn()
const asAuth = vi.fn((_context: object, work: (tx: { query: typeof query }) => Promise<unknown>) => work({ query }))
const asTenant = vi.fn()
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  locale = 'zh-CN'
  readSession.mockReset().mockResolvedValue({ tenantId: 'fixture-team', userId: 'fixture-member' })
  query.mockReset().mockResolvedValue({ rows: [{ '?column?': 1 }] })
  asAuth.mockClear()
  asTenant.mockReset().mockRejectedValue(new Error('Unexpected business query'))
  getDb.mockReset().mockResolvedValue({ roles: ['app_auth'], asAuth, asTenant })
  network.mockReset().mockRejectedValue(new Error('Unexpected network request'))
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', network)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  expect(asTenant).not.toHaveBeenCalled()
  expect(network).not.toHaveBeenCalled()
})

async function render(lang: EnabledAdminLocale, available: boolean, width: number) {
  locale = lang
  const viewport = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  viewport.happyDOM.setViewport({ width, height: 820 })
  if (!available) {
    query.mockRejectedValueOnce(new Error('fixture-database-unavailable'))
    const report = console.error
    vi.spyOn(console, 'error').mockImplementation((...args) => {
      if (args[0] !== '[home] database check failed:') report(...args)
    })
  }
  const page = await HomePage()
  expect(page.type).toBe(AppShell)
  expect(page.props.current).toBe('/')
  const messages = MESSAGES[lang]
  expect(page.props.title).toBe(messages.home.title)
  const children = await AppShell(page.props)
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages, timeZone: 'UTC', children })))
  const main = host.querySelector('main#main')
  if (!main) throw Error('Missing main landmark')
  expect(main.innerHTML).not.toMatch(/fixture-member|fixture-team|fixture-database-unavailable/)
  expect(getDb).toHaveBeenCalledTimes(1)
  expect(asAuth).toHaveBeenCalledTimes(1)
  expect(query.mock.calls).toEqual([['SELECT 1']])
  return main
}

function card(main: Element, heading: string) {
  const title = Array.from(main.querySelectorAll('h2')).find((el) => el.textContent === heading)
  const section = title?.closest('section')
  if (!title?.id || !section) throw Error('Missing card ' + heading)
  expect(section.getAttribute('aria-labelledby')?.split(/\s+/)).toContain(title.id)
  return section
}
// 不把统计卡的读屏文本、隐藏副本或另一张卡的提示当作本卡可见信息。
function visibleText(region: Element) {
  const copy = region.cloneNode(true) as Element
  for (const el of copy.querySelectorAll('[hidden],[aria-hidden=true],.sr-only,.hidden')) el.remove()
  return copy.textContent ?? ''
}

it('无有效会话仍跳转登录，不连接数据库', async () => {
  readSession.mockResolvedValueOnce(null)
  await expect(render('zh-CN', true, 390)).rejects.toMatchObject({ digest: expect.stringContaining(';/login;') })
  expect(getDb).not.toHaveBeenCalled()
  expect(asAuth).not.toHaveBeenCalled()
  expect(query).not.toHaveBeenCalled()
})

const cases = [
  ['zh-CN', true, 320],
  ['en', true, 1440],
  ['zh-CN', false, 1440],
  ['en', false, 390],
] as const
for (const [heading, negative] of [
  ['automationTitle', 'automationOff'],
  ['siteTitle', 'siteNotPublished'],
  ['recentInquiries', 'recentEmpty'],
] as const) {
  it.each(cases)(heading + ' / %s，连接 %s，宽 %i：独立显示待接入，不把未知当作空', async (lang, available, width) => {
    const main = await render(lang, available, width)
    const { home, common } = MESSAGES[lang]
    const section = card(main, home[heading])
    expect.soft(section.textContent).not.toContain(home[negative])
    const text = visibleText(section)
    expect([common.notConnected, home.statPending].some((s) => text.includes(s))).toBe(true)
  })
}

it.each(cases)('最新询盘 / %s，连接 %s，宽 %i：没有核查业务数据，不呈现成功勾或成功配色', async (lang, available, width) => {
  const main = await render(lang, available, width)
  const recent = card(main, MESSAGES[lang].home.recentInquiries)
  const sample = document.createElement('div')
  sample.innerHTML = renderToStaticMarkup(h(Icon, { name: 'check' }))
  const check = sample.querySelector('path')?.getAttribute('d')
  expect(check).toBeTruthy()
  expect.soft(Array.from(recent.querySelectorAll('svg path'), (p) => p.getAttribute('d'))).not.toContain(check)
  expect(visibleText(recent)).not.toMatch(/[✓✔✅]/u)
  expect(recent.querySelector('.text-ok,.bg-ok-soft')).toBeNull()
})

it.each(cases)('%s，连接 %s，宽 %i：原登录首页保留收件箱、待办顺序、统计占位及数据库真实自检', async (lang, available, width) => {
  const main = await render(lang, available, width)
  const { home, status, common, nav } = MESSAGES[lang]
  const inbox = card(main, home.recentInquiries).querySelector('a[href="/inquiries"]')
  expect(inbox?.textContent?.trim()).toBe(home.openInbox)
  const todo = card(main, home.todoTitle)
  const links = Array.from(todo.querySelectorAll('li a'))
  expect(links.map((el) => el.getAttribute('href'))).toEqual(['/inquiries', '/facts', '/marketing/posts', '/site/releases', '/settings'])
  expect(links.map((el) => el.textContent?.trim())).toEqual(
    [home.unrepliedInquiries, home.factsToConfirm, home.postsToConfirm, home.qaFailures, home.expiring].map((text) => text + home.countPending),
  )
  expect(todo.textContent).toContain(home.todoEmptyHint)
  const stats = Array.from(main.querySelectorAll('ul')).find((ul) => ul.getAttribute('aria-label') === nav.analytics)
  const items = Array.from(stats?.querySelectorAll('li') ?? [])
  expect(items).toHaveLength(4)
  for (const [i, name] of [home.statInquiries, home.statConversion, home.statQuoted, home.statVisitors].entries()) {
    const text = items[i]?.textContent
    expect(text).toContain(name)
    expect(text).toContain(common.notConnected)
    expect(text).toContain(home.statPending)
  }
  const badge = main.querySelector('details summary [data-testid="db-status"]')
  expect(badge?.closest('details')?.open).toBe(false)
  expect(badge?.textContent).toBe(status.database + ' · ' + (available ? status.ok : status.down))
  expect(badge?.classList.contains(available ? 'text-ok' : 'text-danger')).toBe(true)
  expect(main.querySelector('[data-testid="db-roles"]')?.textContent).toBe(available ? 'app_auth' : common.none)
})
