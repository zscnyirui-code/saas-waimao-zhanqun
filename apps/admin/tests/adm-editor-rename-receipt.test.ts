// @vitest-environment happy-dom
// C3-10：真实 EditorClient + LifecyclePanel；仅用合成改路由回执，观察表单及反馈；不创建真实 301。
// 不连接账户、数据库、真实页面或发布服务。
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EditorClient } from '@/app/editor/editor-client'
import type { renamePageRouteAction } from '@/app/editor/lifecycle-actions'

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
    createPageAction: vi.fn(),
    duplicatePageAction: vi.fn(),
    renamePageRouteAction: vi.fn<typeof renamePageRouteAction>(),
    deletePageAction: vi.fn(),
  },
}))
vi.mock('@/app/editor/actions', () => actions)
vi.mock('@/app/editor/lifecycle-actions', () => lifecycle)
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/locale-coverage', () => ({ LocaleCoverage: () => null }))
vi.mock('@puckeditor/core', () => ({ Puck: () => null }))

const page: PageData = {
  root: { props: { title: 'Sample' } },
  content: [
    {
      type: 'InquiryForm',
      props: { id: 'form', title: 'Example', extraFields: [], submitLabel: 'Send', consentText: 'Reply only.', successMessage: 'Thanks.' },
    },
  ],
}
const summary = (route: string, i: number) => ({
  pageId: 'c3100005-0000-4000-8000-00000000000' + i,
  route,
  pageType: i === 0 ? ('HOME' as const) : ('CUSTOM' as const),
  status: 'DRAFT',
  draftVersion: 7,
  locales: ['zh-CN', 'en'],
  updatedAt: '2026-01-01T00:00:00.000Z',
})
const current = summary('/fixture-old', 1)
const home = summary('/', 0)
const other = summary('/fixture-other', 2)
const entries = [home, current, other]
const raw = '  /fixture-new  '
const later = ' /fixture-later  '
const rename = lifecycle.renamePageRouteAction
const navigate = vi.fn()
const network = vi.fn<typeof fetch>()
type Result = Awaited<ReturnType<typeof renamePageRouteAction>>
const receipt = { ok: true as const, route: raw.trim(), redirectsCreated: ['/en/fixture-old', '/zh-CN/fixture-old'] }
const changed = entries.map((item) => (item === current ? { ...item, route: receipt.route } : item))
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
  lifecycle.versionHistoryAction.mockResolvedValue({ ok: true, versions: [], currentDraftVersion: 7, nextBefore: null })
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
    lifecycle.createPageAction,
    lifecycle.duplicatePageAction,
    lifecycle.deletePageAction,
    lifecycle.restoreVersionAction,
    lifecycle.versionDiffAction,
    network,
    navigate,
  ])
    expect(action).not.toHaveBeenCalled()
})
async function mount(locale: EnabledAdminLocale, item = current, editable = true) {
  lifecycle.acquireLockAction.mockResolvedValue({
    ok: true,
    acquired: editable,
    holderUserId: 'fixture-member',
    holderName: 'Sample',
    expiresAt: '2030-01-01T00:00:00.000Z',
  })
  const children = h(EditorClient, {
    initialPage: page,
    locale,
    requiredBlockIds: ['form'],
    persisted: { pageId: item.pageId, draftVersion: item.draftVersion },
    currentRoute: item.route,
    initialPages: entries,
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
  return menu
}
function button(label: RegExp) {
  return Array.from(host.querySelectorAll<HTMLButtonElement>('details li button[type=button]')).find((el) => label.test(el.textContent?.trim() ?? ''))
}
const trigger = /^(?:改路由|修改路由|Rename|Change route)/i
function field() {
  return host.querySelector<HTMLInputElement>('details li form input[type=text]')
}
async function fill(value: string) {
  const input = field()
  if (!input) throw Error('Expected current route form')
  expect(input.readOnly || input.disabled).toBe(false)
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!set) throw Error('Missing setter')
  await act(async () => {
    set.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(field()?.value).toBe(value)
}
async function open(locale: EnabledAdminLocale, value = raw, item = current) {
  await mount(locale, item)
  const edit = button(trigger)
  if (!edit) throw Error('Missing rename control')
  expect(edit.disabled).toBe(false)
  await act(async () => edit.click())
  expect(field()?.value).toBe(item.route)
  await fill(value)
  const form = field()?.form
  const submit = form?.querySelector<HTMLButtonElement>('button[type=submit]')
  if (!submit || !form) throw Error('Missing rename submit')
  return { form, submit }
}
function requests(locale: EnabledAdminLocale, route = raw.trim()) {
  expect(rename.mock.calls).toEqual([[current.pageId, route, 7, locale]])
}
function notices(role: 'status' | 'alert') {
  return Array.from(host.querySelectorAll('[role=' + role + ']'), (el) => el.textContent).join(' ')
}
function pending() {
  let finish!: (value: Result) => void
  rename.mockReturnValue(
    new Promise<Result>((resolve) => {
      finish = resolve
    }),
  )
  return async (value: Result) => act(async () => finish(value))
}

for (const locale of ['zh-CN', 'en'] as const) {
  it.each(['issues', 'conflict', 'rejected'] as const)(locale + ' %s：按原契约提交，未确认时保留原始输入且不自动重放', async (mode) => {
    const { submit } = await open(locale)
    if (mode === 'issues') rename.mockResolvedValueOnce({ ok: false, issues: ['Fixture unavailable'] })
    if (mode === 'conflict') rename.mockResolvedValueOnce({ ok: false, conflict: true, currentVersion: 12 })
    if (mode === 'rejected') rename.mockRejectedValueOnce(new Error('offline-internal-fixture'))
    await act(async () => submit.click())
    requests(locale)
    expect.soft(field()?.value).toBe(raw)
    const alert = notices('alert')
    expect(alert.trim()).toBeTruthy()
    if (mode === 'conflict') expect(alert).toContain('12')
    if (mode === 'rejected') {
      expect(alert).not.toContain('offline-internal-fixture')
      expect(alert).toMatch(locale === 'en' ? /check|verify|confirm|unknown/i : /核对|核实|确认|检查/)
    }
    expect(notices('status')).not.toMatch(/301/)
  })
  it(locale + ' 一次等待中的提交只发一次，同表单的重复提交不能清空输入或重复发送', async () => {
    const { form, submit } = await open(locale)
    const settle = pending()
    await act(async () => {
      submit.click()
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect.soft(field()?.value).toBe(raw)
    expect.soft(rename).toHaveBeenCalledTimes(1)
    expect(notices('status')).not.toContain('301')
    await settle({ ok: false, issues: ['Fixture unavailable'] })
    requests(locale)
    expect(field()?.value).toBe(raw)
  })
  it(locale + ' 确认且输入未变才关闭；按回执列出实际原路径并刷新站点清单', async () => {
    const { submit } = await open(locale)
    lifecycle.listPagesAction.mockClear().mockResolvedValue({ ok: true, pages: changed })
    rename.mockResolvedValueOnce(receipt)
    await act(async () => submit.click())
    requests(locale)
    expect(field()).toBeNull()
    const status = notices('status')
    for (const text of [receipt.route, '301', ...receipt.redirectsCreated]) expect(status).toContain(text)
    expect(lifecycle.listPagesAction).toHaveBeenCalled()
    expect(host.querySelector('details li')?.parentElement?.textContent).toContain(receipt.route)
  })
  it(locale + ' 确认同一路由而回执无重定向，仍是成功但不能宣称写入 301', async () => {
    const { submit } = await open(locale, ' ' + current.route + ' ')
    rename.mockResolvedValueOnce({ ok: true, route: current.route, redirectsCreated: [] })
    await act(async () => submit.click())
    requests(locale, current.route)
    expect(field()).toBeNull()
    expect(notices('alert').trim()).toBe('')
    const status = notices('status')
    expect(status).toContain(current.route)
    if (status.includes('301')) expect(status).toMatch(locale === 'en' ? /\b(?:no|none|zero|without|not)\b|\b0\b/i : /未|无需|没有|无新增|未新增|0\s*条/)
  })
  it(locale + ' 在途修改同一项后，旧成功回执不能抹掉后续输入', async () => {
    const { submit } = await open(locale)
    const settle = pending()
    await act(async () => submit.click())
    requests(locale)
    expect.soft(field()?.value).toBe(raw)
    if (field()) await fill(later)
    lifecycle.listPagesAction.mockResolvedValue({ ok: true, pages: changed })
    await settle(receipt)
    requests(locale)
    expect(field()?.value).toBe(later)
  })
  it(locale + ' 切换当前页后，先前回执不冒充新页操作，不能抹掉新输入', async () => {
    const { submit } = await open(locale)
    const settle = pending()
    await act(async () => submit.click())
    await open(locale, later, other)
    await settle(receipt)
    expect(notices('status')).not.toContain(receipt.route)
    expect(field()?.value).toBe(later)
    requests(locale)
  })
  it(locale + ' 空白不可提交，手动取消仍可退出', async () => {
    const { submit } = await open(locale, '   ')
    expect(submit.disabled).toBe(true)
    const cancel = button(/^(?:Cancel|取消)$/)
    if (!cancel) throw Error('Missing cancel')
    await act(async () => cancel.click())
    expect(field()).toBeNull()
    expect(rename).not.toHaveBeenCalled()
  })
  it(locale + ' 已有只读锁不允许改路由', async () => {
    await mount(locale, current, false)
    expect(button(trigger)?.disabled ?? true).toBe(true)
    expect(field()).toBeNull()
    expect(rename).not.toHaveBeenCalled()
  })
  it(locale + ' 首页或非当前页面无改路由入口', async () => {
    await mount(locale, home)
    expect(button(trigger)).toBeUndefined()
    expect(rename).not.toHaveBeenCalled()
  })
}
