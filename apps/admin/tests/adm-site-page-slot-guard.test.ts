// @vitest-environment happy-dom
// C3-10 · #855 的静态槽位不是已查询的页面；#712 保留 /editor 无 pageId 时默认读首页。
// 只检查 /site 和 /site/pages 的真实渲染与链接语义，不访问编辑器、用户站点或数据库。
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SiteOverviewPage from '@/app/site/page'
import SitePagesOverviewPage from '@/app/site/pages/page'
import { AppShell } from '@/components/app-shell'

const { guard, db } = vi.hoisted(() => ({ guard: vi.fn(), db: vi.fn() }))
vi.mock('@/server/session', () => ({ requireSession: guard }))
vi.mock('@/server/db', () => ({ getDb: db }))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
let locale: EnabledAdminLocale = 'zh-CN'
vi.mock('next-intl/server', () => ({
  getLocale: async () => locale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) => createTranslator({ locale, messages: MESSAGES[locale], namespace }),
}))
const paths = ['/', '/products', '/factory', '/quality', '/about', '/contact']
const network = vi.fn()
let root: Root
let host: HTMLDivElement
beforeEach(() => {
  guard.mockReset().mockResolvedValue({ tenantId: 'fixture-tenant', userId: 'fixture-actor' })
  db.mockReset().mockRejectedValue(new Error('Unexpected database access'))
  vi.stubGlobal('fetch', network.mockReset())
  vi.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(network)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  expect(network).not.toHaveBeenCalled()
  expect(db).not.toHaveBeenCalled()
})

async function render(path: '/site' | '/site/pages' = '/site/pages') {
  const page = path === '/site' ? await SiteOverviewPage() : await SitePagesOverviewPage()
  expect(guard).toHaveBeenCalledTimes(1)
  expect(page.type).toBe(AppShell)
  expect(page.props.current).toBe(path)
  const children = await AppShell(page.props)
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })))
  const main = host.querySelector('main#main')
  if (!main) throw Error('Missing site content')
  expect(main.innerHTML).not.toMatch(/fixture-(?:actor|tenant)/)
  if (locale === 'en') expect(main.textContent).not.toMatch(/[一-鿿]/)
  return main
}

function slots(main: Element) {
  const rows = Array.from(main.querySelectorAll('table tbody tr'))
  expect(rows).toHaveLength(paths.length)
  expect(
    rows.map((row) =>
      Array.from(row.querySelectorAll('td,th'))
        .map((c) => c.textContent?.trim())
        .find((value) => value?.startsWith('/')),
    ),
  ).toEqual(paths)
  return rows
}

describe.each(['zh-CN', 'en'] as const)('ADM-SITE-PAGE-SLOT-GUARD · %s', (language) => {
  beforeEach(() => {
    locale = language
  })
  const en = language === 'en'
  const reference = en ? /reference|suggested|sample|examples?|illustrative|placeholder/i : /参考|示例|建议路径|占位/
  it('保留六个参考名称和路径，不拿槽位替代真实页面或让行内动作跳到默认首页', async () => {
    const main = await render()
    for (const row of slots(main)) {
      expect(row.querySelector('th,td')?.textContent?.trim()).toBeTruthy()
      expect.soft(row.querySelector('a[href],button:enabled,[role=link],[role=button][tabindex="0"]') === null).toBe(true)
    }
    expect(main.innerHTML).not.toMatch(/pageId=|data-page-id=/i)
  })
  it('没有数据来源时，各行不标成草稿、未发布、已发布或已就绪', async () => {
    const main = await render()
    for (const row of slots(main))
      expect
        .soft(Array.from(row.querySelectorAll('td,th'), (cell) => cell.textContent?.trim()).join(' '))
        .not.toMatch(/待编辑|未发布|已发布|已就绪|草稿中|\b(?:draft|not published|unpublished|published|ready)\b/i)
  })
  it('不把三种固定语种标成每一页的真实配置', async () => {
    const main = await render()
    for (const row of slots(main)) expect.soft(row.textContent).not.toMatch(/EN\s*·\s*(?:简中|zh-CN)\s*·\s*(?:繁中|zh-TW)/i)
  })
  it('明确为参考清单，真实页面和语言或发布信息未读取，提示进编辑器选择页面', async () => {
    const main = await render()
    const text = Array.from(main.querySelectorAll('p,caption,th,td,li'), (cell) => cell.textContent?.trim()).join(' ')
    expect.soft(text).toMatch(reference)
    expect
      .soft(text)
      .toMatch(
        en
          ? /not (?:yet )?(?:loaded|read|retrieved|fetched|checked|verified|available|connected)|unknown|unavailable|does not (?:load|read|show|fetch)|not a live/i
          : /未(?:读取|加载|获取|查询|核实|核对|接入)|尚未接入|不(?:读取|代表|显示)|未知|暂无数据/,
      )
    expect
      .soft(text)
      .toMatch(
        en
          ? /(?:choose|select|pick).{0,60}(?:page|editor)|editor.{0,60}(?:choose|select|pick)/i
          : /编辑器.{0,32}(?:选择|选取|切换)|(?:选择|选取|切换).{0,32}(?:真实页面|实际页面|编辑器)/,
      )
  })
  it('保留唯一的通用编辑器、SEO 和事实入口，均能用键盘到达', async () => {
    const main = await render()
    for (const path of ['/facts', '/seo', '/editor']) {
      const links = main.querySelectorAll<HTMLAnchorElement>('a[href="' + path + '"]')
      expect(links.length).toBe(1)
      const link = links[0]
      if (!link) throw Error('Missing link ' + path)
      expect(link.textContent?.trim()).toBeTruthy()
      expect(link.tabIndex).toBeGreaterThanOrEqual(0)
      link.focus()
      expect(document.activeElement === link).toBe(true)
    }
  })
  it('站点总览入口也说明为参考，不承诺读取了本站各页草稿状态', async () => {
    const main = await render('/site')
    const card = main.querySelector('a[href="/site/pages"]')?.closest('article')
    expect(card?.textContent).toMatch(reference)
    expect(card?.textContent).not.toMatch(/查看.{0,50}与草稿状态|review.{0,50}draft readiness/i)
  })
  it('站点总览其他原有目的地保持不变', async () => {
    const main = await render('/site')
    for (const href of ['/editor', '/seo', '/onboarding', '/site/pages', '/site/theme', '/site/domains', '/site/releases']) {
      expect(main.querySelectorAll('a[href="' + href + '"]')).toHaveLength(1)
    }
  })
  it.each(['/site', '/site/pages'] as const)('%s 会话守卫未通过就不展示站点外壳', async (path) => {
    const stop = new Error('Session required')
    guard.mockRejectedValueOnce(stop)
    await expect(render(path)).rejects.toBe(stop)
    expect(host.childElementCount).toBe(0)
  })
})
