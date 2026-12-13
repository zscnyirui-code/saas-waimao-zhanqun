// @vitest-environment happy-dom
// C3-10：真实 EditorClient + LifecyclePanel，本地注入可控的复制、列表和锁回执。
// 仅观察合成草稿 UI；不开页面、不访问任何后端、不执行复制、保存、删除或导航。
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EditorClient } from '@/app/editor/editor-client'
import type { duplicatePageAction } from '@/app/editor/lifecycle-actions'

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

const duplicate = lifecycle.duplicatePageAction
const navigate = vi.fn()
const network = vi.fn<typeof fetch>()
type Receipt = Awaited<ReturnType<typeof duplicatePageAction>>
const receipt = { ok: true, pageId: summary('/fixture-old-copy', 3).pageId, route: '/fixture-old-copy', draftVersion: 1 } as const satisfies Receipt
const accepted = /已复制|Duplicated page/i
const failure = { ok: false, message: 'route already exists: /fixture-old-copy' } as const satisfies Receipt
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
    lifecycle.renamePageRouteAction,
    lifecycle.deletePageAction,
    lifecycle.restoreVersionAction,
    lifecycle.versionDiffAction,
    network,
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

function copyButton(menu: HTMLDetailsElement, item = current) {
  const row = Array.from(menu.querySelectorAll('li')).find((el) => el.querySelector('span')?.textContent === item.route)
  const button = Array.from(row?.querySelectorAll('button') ?? []).find((el) => /^(?:复制|duplicate)$/i.test(el.textContent?.trim() ?? ''))
  if (!button) throw Error('Missing duplicate control: ' + item.route)
  return button
}
async function editFields(menu: HTMLDetailsElement) {
  const fields = Array.from(menu.querySelectorAll<HTMLInputElement>('form input[type=text]'))
  const draft = [' /fixture-unused ', ' Local  title ']
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!set || fields.length !== draft.length) throw Error('Missing local draft controls')
  for (const [index, input] of fields.entries()) {
    await act(async () => {
      set.call(input, draft[index])
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  const unchanged = () => expect(Array.from(menu.querySelectorAll<HTMLInputElement>('form input[type=text]'), (el) => el.value)).toEqual(draft)
  unchanged()
  return unchanged
}
function waiting() {
  let settle!: (value: unknown) => void
  const response = new Promise<unknown>((resolve) => {
    settle = resolve
  })
  return { response, finish: async (value: unknown) => act(async () => settle(value)) }
}
function noTransition() {
  expect(navigate).not.toHaveBeenCalled()
  expect(lifecycle.releaseLockAction).not.toHaveBeenCalled()
  expect(lifecycle.listPagesAction).not.toHaveBeenCalled()
  expect(host.textContent).not.toMatch(accepted)
}
function notice(role: 'status' | 'alert') {
  return Array.from(host.querySelectorAll('[role=' + role + ']'), (el) => el.textContent)
    .join(' ')
    .trim()
}
for (const locale of ['zh-CN', 'en'] as const) {
  async function ready() {
    const menu = await mount(locale)
    lifecycle.listPagesAction.mockClear()
    expect(duplicate).not.toHaveBeenCalled()
    return menu
  }
  it(locale + '：同一轮连击及等待后再次点击都只提交一次，既有源和路由不变', async () => {
    const menu = await ready()
    const pending = waiting()
    duplicate.mockReturnValue(pending.response)
    const button = copyButton(menu)
    button.focus()
    await act(async () => {
      button.click()
      button.click()
    })
    await act(async () => button.click())
    noTransition()
    expect(duplicate.mock.calls).toEqual([[current.pageId, receipt.route]])
    await pending.finish(failure)
    expect(copyButton(menu).disabled).toBe(false)
  })
  it(locale + '：确认成功后，原清单刷新仍在途也不能二次复制，随后仅导航到真实新编号一次', async () => {
    const menu = await ready()
    const queued = waiting()
    lifecycle.listPagesAction.mockReturnValue(queued.response)
    duplicate.mockResolvedValue(receipt)
    const button = copyButton(menu)
    await act(async () => button.click())
    expect(lifecycle.listPagesAction).toHaveBeenCalledTimes(1)
    expect(navigate).not.toHaveBeenCalled()
    await act(async () => button.click())
    await queued.finish({ ok: true, pages: [...entries, { ...summary(receipt.route, 3), draftVersion: 1 }] })
    expect(duplicate.mock.calls).toEqual([[current.pageId, receipt.route]])
    expect(lifecycle.listPagesAction).toHaveBeenCalledTimes(1)
    expect(navigate.mock.calls).toEqual([[receipt.pageId]])
    expect(lifecycle.releaseLockAction.mock.calls).toEqual([[current.pageId]])
    expect(notice('status')).toContain(receipt.route)
  })
  it.each(['rejected', 'empty', 'incomplete'] as const)(locale + '：%s 不导航、不清邻近草稿或泄露异常，仅提示先核对页面列表', async (mode) => {
    const menu = await ready()
    const unchanged = await editFields(menu)
    const canary = 'isolated-error-detail'
    if (mode === 'rejected') duplicate.mockRejectedValueOnce(Error(canary))
    else duplicate.mockResolvedValueOnce(mode === 'empty' ? {} : { ok: true, route: receipt.route })
    await act(async () => copyButton(menu).click())
    expect(duplicate).toHaveBeenCalledTimes(1)
    noTransition()
    unchanged()
    expect(host.textContent).not.toContain(canary)
    expect(notice('alert')).toMatch(locale === 'en' ? /check|review|verify/i : /核对|检查|查看|确认/)
    expect(notice('alert')).toMatch(locale === 'en' ? /page/i : /页面|列表/)
    expect(copyButton(menu).disabled).toBe(false)
  })
  it(locale + '：当前编辑页改变后，迟到的旧回执不再导航或释放新页的编辑锁', async () => {
    const menu = await ready()
    const pending = waiting()
    duplicate.mockReturnValueOnce(pending.response)
    await act(async () => copyButton(menu).click())
    expect(duplicate).toHaveBeenCalledTimes(1)
    await mount(locale, other)
    lifecycle.listPagesAction.mockClear()
    lifecycle.releaseLockAction.mockClear()
    await pending.finish(receipt)
    noTransition()
  })
  it(locale + '：明确失败不导航，保留输入；再次主动复制才重试，成功按原回执提示和切页', async () => {
    const menu = await ready()
    const unchanged = await editFields(menu)
    duplicate.mockResolvedValueOnce(failure).mockResolvedValueOnce(receipt)
    await act(async () => copyButton(menu).click())
    expect(duplicate.mock.calls).toEqual([[current.pageId, receipt.route]])
    noTransition()
    unchanged()
    expect(notice('alert')).toBeTruthy()
    await act(async () => copyButton(menu).click())
    expect(duplicate.mock.calls).toEqual([
      [current.pageId, receipt.route],
      [current.pageId, receipt.route],
    ])
    expect(lifecycle.listPagesAction).toHaveBeenCalledTimes(1)
    expect(navigate.mock.calls).toEqual([[receipt.pageId]])
    expect(notice('status')).toContain(receipt.route)
  })
  it(locale + '：首页仍使用既有 /home-copy 规则，不是当前自定义页的路由', async () => {
    const menu = await ready()
    duplicate.mockResolvedValueOnce({ ...receipt, route: '/home-copy' })
    await act(async () => copyButton(menu, home).click())
    expect(duplicate.mock.calls).toEqual([[home.pageId, '/home-copy']])
    expect(navigate.mock.calls).toEqual([[receipt.pageId]])
    expect(notice('status')).toContain('/home-copy')
  })
  it(locale + '：其他编辑者持锁时，原生复制按钮保持只读，无动作', async () => {
    const menu = await mount(locale, current, false)
    lifecycle.listPagesAction.mockClear()
    for (const item of entries) {
      const button = copyButton(menu, item)
      expect(button.disabled).toBe(true)
      await act(async () => button.click())
    }
    expect(duplicate).not.toHaveBeenCalled()
    noTransition()
  })
}
