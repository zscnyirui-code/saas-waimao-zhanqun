// @vitest-environment happy-dom
// C3-10：真实 EditorClient + LifecyclePanel + SimpleMode；仅离线读取合成的站点清单，不执行页面操作。
// 不连接账户、数据库、真实页面或发布服务。
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EditorClient } from '@/app/editor/editor-client'
import type { listPagesAction } from '@/app/editor/lifecycle-actions'
import type { SitePageSummary } from '@/server/editor-lifecycle'

const { actions, lifecycle } = vi.hoisted(() => ({
  actions: { saveDraftAction: vi.fn(), previewAction: vi.fn(), publishAction: vi.fn() },
  lifecycle: {
    acquireLockAction: vi.fn(),
    renewLockAction: vi.fn(),
    releaseLockAction: vi.fn(),
    lockStatusAction: vi.fn(),
    listPagesAction: vi.fn<typeof listPagesAction>(),
    versionHistoryAction: vi.fn(),
    versionDiffAction: vi.fn(),
    restoreVersionAction: vi.fn(),
    createPageAction: vi.fn(),
    duplicatePageAction: vi.fn(),
    renamePageRouteAction: vi.fn(),
    deletePageAction: vi.fn(),
  },
}))
vi.mock('@/app/editor/actions', () => actions)
vi.mock('@/app/editor/lifecycle-actions', () => lifecycle)
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/locale-coverage', () => ({ LocaleCoverage: () => null }))
vi.mock('@puckeditor/core', () => ({ Puck: () => null }))

type Result = Awaited<ReturnType<typeof listPagesAction>>
const page: PageData = {
  root: { props: { title: 'Sample' } },
  content: [
    {
      type: 'InquiryForm',
      props: { id: 'form', title: 'Canvas sample', extraFields: [], submitLabel: 'Send', consentText: 'Reply only.', successMessage: 'Thanks.' },
    },
  ],
}
const home: SitePageSummary = {
  pageId: 'c3100005-0000-4000-8000-000000000001',
  route: '/',
  pageType: 'HOME',
  status: 'DRAFT',
  draftVersion: 5,
  locales: ['zh-CN', 'en'],
  updatedAt: '2026-01-01T00:00:00.000Z',
}
const about: SitePageSummary = { ...home, pageId: 'c3100005-0000-4000-8000-000000000002', route: '/about', pageType: 'ABOUT' }
const extra: SitePageSummary = { ...home, pageId: 'c3100005-0000-4000-8000-000000000003', route: '/solutions', pageType: 'CUSTOM' }
const known = [home, about]
const success = (pages: SitePageSummary[] = known): Result => ({ ok: true, pages })
const failure: Result = { ok: false, message: 'private-pages-canary' }
const offline = () => new Error('offline-canary')
const read = lifecycle.listPagesAction
const navigate = vi.fn()
const network = vi.fn<typeof fetch>()
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  const viewport = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  viewport.happyDOM.setViewport({ width: 390, height: 844 })
  vi.resetAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', network.mockRejectedValue(new Error('Unexpected request')))
  lifecycle.acquireLockAction.mockResolvedValue({
    ok: true,
    acquired: true,
    holderUserId: 'fixture-member',
    holderName: 'Sample',
    expiresAt: '2030-01-01T00:00:00.000Z',
  })
  lifecycle.releaseLockAction.mockResolvedValue({ ok: true, released: true })
  lifecycle.versionHistoryAction.mockResolvedValue({ ok: true, versions: [], currentDraftVersion: 5, nextBefore: null })
  read.mockResolvedValue(success())
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  for (const fn of [
    ...Object.values(actions),
    lifecycle.createPageAction,
    lifecycle.duplicatePageAction,
    lifecycle.deletePageAction,
    lifecycle.renamePageRouteAction,
    lifecycle.restoreVersionAction,
    lifecycle.versionDiffAction,
    navigate,
    network,
  ])
    expect(fn).not.toHaveBeenCalled()
})

async function mount(locale: EnabledAdminLocale, active: SitePageSummary | null = about, initialPages?: SitePageSummary[]) {
  const children = h(EditorClient, {
    initialPage: page,
    locale,
    requiredBlockIds: ['form'],
    persisted: active ? { pageId: active.pageId, draftVersion: 5 } : undefined,
    currentRoute: active?.route ?? '/',
    initialPages,
    onNavigatePage: navigate,
  })
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })))
  expect(host.querySelector('button[aria-controls="edit-form"]')).toBeTruthy()
}
function details() {
  const section = Array.from(host.querySelectorAll('details')).find((d) => /站点页面|Site pages/i.test(d.querySelector('summary')?.textContent ?? ''))
  if (!section) throw new Error('Missing site pages')
  return section
}
function title() {
  return details().querySelector('summary')?.textContent ?? ''
}
function options() {
  return Array.from(host.querySelectorAll<HTMLOptionElement>('select[data-page-switcher] option'), (o) => o.value)
}
async function reopen() {
  const count = read.mock.calls.length
  if (details().open)
    await act(async () => {
      details().open = false
    })
  expect(read).toHaveBeenCalledTimes(count)
  await act(async () => {
    details().open = true
  })
  expect(read).toHaveBeenCalledTimes(count + 1)
  expect(read).toHaveBeenLastCalledWith()
}
function delay() {
  let resolve!: (res: Result) => void
  let reject!: (e: Error) => void
  read.mockReturnValueOnce(
    new Promise<Result>((ok, fail) => {
      resolve = ok
      reject = fail
    }),
  )
  return async (res: Result | Error) =>
    act(async () => {
      if (res instanceof Error) reject(res)
      else resolve(res)
    })
}

function routeOnly(active: SitePageSummary) {
  expect.soft(options()).toEqual([])
  const toolbar = host.querySelector('[role="toolbar"]')?.textContent ?? ''
  expect.soft(toolbar).toContain(active.route)
  expect.soft(toolbar).not.toMatch(/\b(?:HOME|CUSTOM)\b|首页/i)
  expect.soft(details().querySelectorAll('li')).toHaveLength(0)
  expect.soft(details().textContent).not.toMatch(/\b(?:HOME|CUSTOM)\b/)
  for (const item of details().querySelectorAll('button'))
    expect.soft(item.textContent).not.toMatch(/^(?:Duplicate|Rename|Delete|Open|改路由|切换|复制|删除)(?:$|[ (（])/)
}
function failed(lang: EnabledAdminLocale) {
  const en = lang === 'en'
  const reason = en ? /unable|could(n.t| not)|failed|unavailable|cannot/i : /失败|无法|不可用/
  expect.soft(title()).toMatch(reason)
  expect.soft(host.textContent).not.toMatch(/private-pages-canary|offline-canary/)
  if (details().open) {
    const feedback = details().textContent ?? ''
    expect.soft(feedback).toMatch(en ? /re-?open|open .*again|expand .*again|retry|try again/i : /重新展开|再次展开|重新打开|再次打开|收起后再展开|重试/)
  }
}
function rows(pages: SitePageSummary[]) {
  const entries = Array.from(details().querySelectorAll('li'), (item) => item.textContent)
  expect(entries).toHaveLength(pages.length)
  for (const [i, p] of pages.entries()) {
    expect(entries[i]).toContain(p.route)
    expect(entries[i]).toContain(p.pageType)
  }
}
function ready(pages: SitePageSummary[] = known) {
  expect(title()).toMatch(new RegExp('[(（]' + pages.length + '[)）]'))
  rows(pages)
  expect(options()).toEqual(pages.map((p) => p.pageId))
  expect(details().textContent).not.toMatch(/读取失败|无法读取|加载中|正在读取|unavailable|unable|loading|failed|canary/i)
}

for (const lang of ['zh-CN', 'en'] as const) {
  it(lang + ' · 没有预加载时待读取，只显示真实当前路由，不猜数量和类型', async () => {
    const finish = delay()
    await mount(lang)
    expect(read.mock.calls).toEqual([[]])
    routeOnly(about)
    expect.soft(title()).not.toMatch(/\d/)
    expect.soft(title()).toMatch(lang === 'en' ? /loading|reading|refreshing/i : /正在读取|读取中|加载|刷新中/)
    await finish(success())
    ready()
  })
  it.each([home, about])(lang + ' · $route 初次失败和重开异常都不伪造行或操作，下一次明确展开恢复', async (active) => {
    read.mockResolvedValueOnce(failure).mockRejectedValueOnce(offline())
    await mount(lang, active)
    expect(read).toHaveBeenCalledTimes(1)
    expect.soft(title()).not.toMatch(/\d/)
    routeOnly(active)
    failed(lang)
    await reopen()
    expect.soft(title()).not.toMatch(/\d/)
    routeOnly(active)
    failed(lang)
    const edit = host.querySelector<HTMLButtonElement>('button[aria-controls="edit-form"]')
    await act(async () => edit?.click())
    const field = host.querySelector<HTMLInputElement | HTMLTextAreaElement>('#f-form-title')
    expect(field?.value).toBe('Canvas sample')
    await reopen()
    ready()
    expect(host.querySelector<HTMLInputElement | HTMLTextAreaElement>('#f-form-title')?.value).toBe('Canvas sample')
    expect(read).toHaveBeenCalledTimes(3)
    expect(lifecycle.versionHistoryAction).toHaveBeenCalledTimes(1)
  })
  it(lang + ' · 已有真实预载，刷新失败标识保留清单但不是刷新成功；重开读到新条目', async () => {
    const finish = delay()
    await mount(lang, about, known)
    expect(read).toHaveBeenCalledTimes(1)
    rows(known)
    expect(options()).toEqual([home.pageId, about.pageId])
    await finish(offline())
    failed(lang)
    rows(known)
    read.mockResolvedValueOnce(success([...known, extra]))
    await reopen()
    ready([...known, extra])
  })
  it(lang + ' · 已经读到过数据，重开刷新失败应区分上次列表与本次结果', async () => {
    await mount(lang)
    ready()
    read.mockResolvedValueOnce(failure)
    await reopen()
    failed(lang)
    rows(known)
    await reopen()
    ready()
  })
  it(lang + ' · 真实预载空数组，等刷新期间不能补成一条记录', async () => {
    const finish = delay()
    await mount(lang, about, [])
    routeOnly(about)
    expect.soft(title()).not.toMatch(/[(（]1[)）]/)
    await finish(success())
    ready()
  })
  it(lang + ' · 成功返回空数组才可以报零，不把非首页叫成首页', async () => {
    read.mockResolvedValueOnce(success([]))
    await mount(lang)
    ready([])
    routeOnly(about)
  })
  it(lang + ' · 成功按原顺序和类型显示，保留真实当前项、展开和新建入口', async () => {
    await mount(lang)
    ready()
    await reopen()
    ready()
    expect(host.querySelector<HTMLSelectElement>('select[data-page-switcher]')?.value).toBe(about.pageId)
    expect(details().querySelector('button[type=submit]')?.textContent).toBe(lang === 'en' ? 'Create page' : '新建页面')
    expect(read).toHaveBeenCalledTimes(2)
  })
  it(lang + ' · 非入库演示不加载站点清单', async () => {
    await mount(lang, null)
    expect(host.querySelector('[role="toolbar"]')?.textContent).toContain(lang === 'en' ? 'Home · /' : '首页 · /')
    expect(host.textContent).not.toMatch(/站点页面|Site pages/)
    expect(read).not.toHaveBeenCalled()
    expect(lifecycle.acquireLockAction).not.toHaveBeenCalled()
  })
}
it('重开先得到新列表，旧的挂载调用晚到不能覆盖', async () => {
  const old = delay()
  await mount('en')
  await reopen()
  ready()
  await old(success([...known, extra]))
  ready()
  expect(read).toHaveBeenCalledTimes(2)
})
it('较早的异常不覆盖较新的成功', async () => {
  const old = delay()
  await mount('zh-CN')
  await reopen()
  await old(offline())
  ready()
  expect(read).toHaveBeenCalledTimes(2)
})
it('新请求已明确失败，旧请求随后成功也不能把未知变成可操作列表', async () => {
  const old = delay()
  await mount('en')
  read.mockResolvedValueOnce(failure)
  await reopen()
  await old(success())
  failed('en')
  expect.soft(title()).not.toMatch(/\d/)
  routeOnly(about)
})
it('换页按旧节奏重新读取，之前页面的在途结果失效', async () => {
  const old = delay()
  await mount('zh-CN')
  await mount('zh-CN', home)
  expect(read).toHaveBeenCalledTimes(2)
  ready()
  await old(success([...known, extra]))
  ready()
})
it('同页换语言不额外拉取；新语种已显式重读后不接受前一次旧包', async () => {
  const old = delay()
  await mount('zh-CN')
  await mount('en')
  expect(read).toHaveBeenCalledTimes(1)
  await reopen()
  ready()
  await old(success([...known, extra]))
  ready()
  expect(read).toHaveBeenCalledTimes(2)
})
it('当前语种服务端刚预载的清单，不受同页上个语种尚未完成的请求污染', async () => {
  const old = delay()
  await mount('zh-CN')
  await mount('en', about, known)
  await old(success([...known, extra]))
  expect(read).toHaveBeenCalledTimes(1)
  ready()
})
