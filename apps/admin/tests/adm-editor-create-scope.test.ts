// @vitest-environment happy-dom
// C3-10 / #788：在同一 React root 切换真实 EditorClient 的页面/语言，观察创建及随后刷新的本地回执。
// 不连接账户、数据库、真实页面或发布服务。
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EditorClient } from '@/app/editor/editor-client'
import type { createPageAction } from '@/app/editor/lifecycle-actions'

const { actions, lifecycle } = vi.hoisted(() => ({
  actions: { saveDraftAction: vi.fn(), previewAction: vi.fn(), publishAction: vi.fn() },
  lifecycle: {
    acquireLockAction: vi.fn(),
    renewLockAction: vi.fn(),
    releaseLockAction: vi.fn(),
    lockStatusAction: vi.fn(),
    listPagesAction: vi.fn(),
    versionHistoryAction: vi.fn(),
    versionDiffAction: vi.fn(),
    restoreVersionAction: vi.fn(),
    createPageAction: vi.fn<typeof createPageAction>(),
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

const current = 'c3100004-0000-4000-8000-000000000001'
const created = 'c3100004-0000-4000-8000-000000000002'
const other = 'c3100004-0000-4000-8000-000000000003'
const entries = [
  { pageId: current, route: '/', pageType: 'HOME', status: 'DRAFT', draftVersion: 5, locales: ['zh-CN', 'en'], updatedAt: '2026-01-01T00:00:00.000Z' },
  {
    pageId: other,
    route: '/fixture-other',
    pageType: 'CUSTOM',
    status: 'DRAFT',
    draftVersion: 5,
    locales: ['zh-CN', 'en'],
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
]
const page: PageData = {
  root: { props: { title: 'Sample' } },
  content: [
    {
      type: 'InquiryForm',
      props: { id: 'form', title: 'Example', extraFields: [], submitLabel: 'Send', consentText: 'Reply only.', successMessage: 'Thanks.' },
    },
  ],
}
const original = { route: '  /solutions  ', title: '  OEM   方案  ' }
const later = { route: '  /news  ', title: '  New title  ' }
const create = lifecycle.createPageAction
const navigate = vi.fn()
const network = vi.fn<typeof fetch>()
const success = { ok: true as const, pageId: created, route: '/solutions', draftVersion: 1 as const }
const failure = { ok: false as const, message: 'Synthetic route conflict' }
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  const viewport = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  viewport.happyDOM.setViewport({ width: 390, height: 844 })
  vi.resetAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', network.mockRejectedValue(new Error('Unexpected request')))
  lifecycle.releaseLockAction.mockResolvedValue({ ok: true, released: true })
  lifecycle.listPagesAction.mockResolvedValue({ ok: true, pages: entries })
  lifecycle.versionHistoryAction.mockResolvedValue({ ok: true, versions: [], currentDraftVersion: 5, nextBefore: null })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  for (const action of [
    ...Object.values(actions),
    lifecycle.duplicatePageAction,
    lifecycle.deletePageAction,
    lifecycle.renamePageRouteAction,
    lifecycle.restoreVersionAction,
    lifecycle.versionDiffAction,
    network,
  ])
    expect(action).not.toHaveBeenCalled()
})

async function mount(locale: EnabledAdminLocale, pageId = current) {
  lifecycle.acquireLockAction.mockResolvedValue({
    ok: true,
    acquired: true,
    holderUserId: 'fixture-member',
    holderName: 'Sample',
    expiresAt: '2030-01-01T00:00:00.000Z',
  })
  const children = h(EditorClient, {
    initialPage: page,
    locale,
    requiredBlockIds: ['form'],
    persisted: { pageId, draftVersion: 5 },
    currentRoute: pageId === current ? '/' : '/fixture-other',
    onNavigatePage: navigate,
  })
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })))
  const menu = Array.from(host.querySelectorAll('details')).find((d) =>
    d.querySelector('summary')?.textContent?.includes(locale === 'en' ? 'Site pages' : '站点页面'),
  )
  if (!menu) throw Error('Missing page list')
  if (!menu.open)
    await act(async () => {
      menu.open = true
      await new Promise((done) => setTimeout(done, 0))
    })
  const submit = Array.from(menu.querySelectorAll('button')).find((b) => b.textContent === (locale === 'en' ? 'Create page' : '新建页面'))
  if (!submit?.form) throw Error('Missing create form')
  const form = submit.form
  function field(label: string) {
    const control = Array.from(form.querySelectorAll('label')).find((el) => el.textContent === label)?.control
    if (!(control instanceof HTMLInputElement)) throw Error('Missing field ' + label)
    return control
  }
  const route = field(locale === 'en' ? 'Route' : '新页面路由')
  const title = field(locale === 'en' ? 'Title' : '页面标题')

  async function fill(values: Partial<typeof original>) {
    await act(async () => {
      for (const [input, value] of [
        [route, values.route],
        [title, values.title],
      ] as const) {
        if (value === undefined) continue
        expect(input.disabled || input.readOnly).toBe(false)
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }
    })
  }
  const values = () => ({ route: route.value, title: title.value })

  return { title, submit, values, fill }
}
function expectRequest(locale: EnabledAdminLocale) {
  expect(create.mock.calls).toEqual([[{ route: '/solutions', title: 'OEM   方案', locale, pageType: 'CUSTOM' }]])
}
type Result = Awaited<ReturnType<typeof createPageAction>>
function pending() {
  let resolve!: (r: Result) => void
  let reject!: (e: Error) => void
  create.mockReturnValueOnce(
    new Promise<Result>((ok, fail) => {
      resolve = ok
      reject = fail
    }),
  )
  return async (r: Result | Error) =>
    act(async () => {
      if (r instanceof Error) reject(r)
      else resolve(r)
    })
}
function expectNoNavigation() {
  expect(navigate).not.toHaveBeenCalled()
  expect(lifecycle.releaseLockAction).not.toHaveBeenCalled()
}

const list = lifecycle.listPagesAction
function afterViewSwitch() {
  // Ignore the genuine prior scope cleanup and the new page's normal list read.
  list.mockClear()
  lifecycle.releaseLockAction.mockClear()
}
function noOldFeedback() {
  expect(host.textContent).not.toMatch(/Synthetic route conflict|无法确认是否已创建页面|Could not confirm creation|已新建页面|Created page/)
  expect(host.textContent).not.toContain('Offline fixture')
  expectNoNavigation()
  expect(list).not.toHaveBeenCalled()
}
async function start(locale: EnabledAdminLocale) {
  const fields = await mount(locale)
  await fields.fill(original)
  expect(fields.submit.disabled).toBe(false)
  const resolve = pending()
  afterViewSwitch()
  await act(async () => {
    fields.submit.click()
    fields.submit.click()
  })
  expectRequest(locale)
  expect(fields.submit.disabled).toBe(true)
  expect(fields.values()).toEqual(original)
  expectNoNavigation()
  return { fields, resolve }
}
async function waitForRefresh(ready: Awaited<ReturnType<typeof start>>) {
  let finish!: () => void
  list.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = () => resolve({ ok: true, pages: [...entries, { ...entries[1], route: success.route, pageId: success.pageId, draftVersion: 1 }] })
    }),
  )
  await ready.resolve(success)
  expect(list).toHaveBeenCalledTimes(1)
  expectNoNavigation()
  return async () => act(async () => finish())
}
for (const locale of ['zh-CN', 'en'] as const) {
  const alternate = locale === 'en' ? 'zh-CN' : 'en'
  async function switchView(kind: 'page' | 'language' | 'return') {
    const target = kind === 'page' ? await mount(locale, other) : await mount(alternate)
    const view = kind === 'return' ? await mount(locale) : target
    await view.fill(later)
    view.title.focus()
    expect(document.activeElement).toBe(view.title)
    afterViewSwitch()
    return () => {
      expect(document.activeElement).toBe(view.title)
      expect(view.values()).toEqual(later)
      expectRequest(locale)
      noOldFeedback()
    }
  }
  it.each(['page', 'language', 'return'] as const)(locale + ' · switch %s before an old success: no navigation, notices, unlock or new read', async (kind) => {
    const ready = await start(locale)
    const unchanged = await switchView(kind)
    await ready.resolve(success)
    unchanged()
  })
  it.each(['page', 'language', 'return'] as const)(
    locale + ' · switch %s during the follow-up refresh: a late list cannot complete old navigation',
    async (kind) => {
      const ready = await start(locale)
      const finish = await waitForRefresh(ready)
      const unchanged = await switchView(kind)
      await finish()
      unchanged()
    },
  )
  it(locale + ' · old success cannot clear the fields visible after switching, even without new typing', async () => {
    const ready = await start(locale)
    const visible = await mount(alternate)
    const before = visible.values()
    afterViewSwitch()
    await ready.resolve(success)
    expect(visible.values()).toEqual(before)
    noOldFeedback()
  })
  it.each(['failure', 'rejected'] as const)(locale + ' · a late %s cannot post a notice to the new view', async (mode) => {
    const ready = await start(locale)
    const unchanged = await switchView(mode === 'failure' ? 'page' : 'language')
    await ready.resolve(mode === 'failure' ? failure : new Error('Offline fixture'))
    unchanged()
  })
  it.each(['creation', 'refresh'] as const)(locale + ' · unmount during %s never triggers follow-up work for the detached editor', async (phase) => {
    const ready = await start(locale)
    const finish = phase === 'refresh' ? await waitForRefresh(ready) : () => ready.resolve(success)
    await act(async () => root.render(null))
    afterViewSwitch()
    await finish()
    noOldFeedback()
    expectRequest(locale)
  })
  it(locale + ' · a normal rerender does not cancel a current request; edited inputs and the one confirmed navigation survive', async () => {
    const ready = await start(locale)
    const same = await mount(locale)
    await same.fill(later)
    await act(async () => same.submit.click())
    expectRequest(locale)
    const finish = await waitForRefresh(ready)
    await finish()
    expect(same.values()).toEqual(later)
    expect(navigate.mock.calls).toEqual([[created]])
    expect(host.textContent).toContain(success.route)
    expectRequest(locale)
  })
  it(locale + ' · a current failure preserves the raw fields; a deliberate retry is still accepted', async () => {
    const ready = await start(locale)
    await ready.resolve(failure)
    expect(ready.fields.values()).toEqual(original)
    expect(ready.fields.submit.disabled).toBe(false)
    expect(host.querySelector('[role=alert]')?.textContent).toBeTruthy()
    expectNoNavigation()
    create.mockResolvedValueOnce(success)
    await act(async () => ready.fields.submit.click())
    expect(create).toHaveBeenCalledTimes(2)
    expect(navigate.mock.calls).toEqual([[created]])
    expect(ready.fields.values()).toEqual({ route: '', title: '' })
  })
}
