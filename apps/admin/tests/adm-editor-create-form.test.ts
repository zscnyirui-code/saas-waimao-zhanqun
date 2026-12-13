// @vitest-environment happy-dom
// C3-10：真实 EditorClient + LifecyclePanel；仅以本地合成动作回执和导航回调观察创建表单。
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
  lifecycle.listPagesAction.mockResolvedValue({
    ok: true,
    pages: [
      { pageId: current, route: '/', pageType: 'HOME', status: 'DRAFT', draftVersion: 5, locales: ['zh-CN', 'en'], updatedAt: '2026-01-01T00:00:00.000Z' },
    ],
  })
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

async function mount(locale: EnabledAdminLocale, editable = true) {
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
    persisted: { pageId: current, draftVersion: 5 },
    onNavigatePage: navigate,
  })
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })))
  const menu = Array.from(host.querySelectorAll('details')).find((d) =>
    d.querySelector('summary')?.textContent?.includes(locale === 'en' ? 'Site pages' : '站点页面'),
  )
  if (!menu) throw Error('Missing page list')
  await act(async () => {
    menu.open = true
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
  expect(submit.disabled).toBe(true)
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
  await fill(original)
  expect(values()).toEqual(original)
  expect(submit.disabled).toBe(!editable)
  expect(create).not.toHaveBeenCalled()
  expect(navigate).not.toHaveBeenCalled()
  return { route, title, submit, form, values, fill }
}
function expectRequest(locale: EnabledAdminLocale) {
  expect(create.mock.calls).toEqual([[{ route: '/solutions', title: 'OEM   方案', locale, pageType: 'CUSTOM' }]])
}
type Result = Awaited<ReturnType<typeof createPageAction>>
function pending() {
  let resolve!: (r: Result) => void
  let reject!: (e: Error) => void
  create.mockReturnValue(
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
for (const locale of ['zh-CN', 'en'] as const) {
  it.each(['failure', 'rejected'] as const)(locale + ' 只在提交时修剪，等待中和 %s 后保留原始输入，可再次明确提交', async (mode) => {
    const { submit, values } = await mount(locale)
    const settle = pending()
    await act(async () => submit.click())
    expectRequest(locale)
    expectNoNavigation()
    expect.soft(values()).toEqual(original)
    await settle(mode === 'failure' ? failure : new Error('Offline fixture'))
    expect(values()).toEqual(original)
    expect(submit.disabled).toBe(false)
    expect(host.querySelector('[role=alert]')?.textContent?.trim()).toBeTruthy()
    expectNoNavigation()
    expectRequest(locale)
    create.mockResolvedValueOnce(success)
    await act(async () => submit.click())
    expect(create).toHaveBeenCalledTimes(2)
    expect(navigate.mock.calls).toEqual([[created]])
  })
  it.each(['failure', 'success'] as const)(locale + ' 只改一个字段时，首笔 %s 不清掉后来输入或另一字段', async (mode) => {
    const { submit, values, fill } = await mount(locale)
    const settle = pending()
    await act(async () => submit.click())
    await fill({ title: later.title })
    expectNoNavigation()
    await settle(mode === 'success' ? success : failure)
    expectRequest(locale)
    expect(values()).toEqual({ ...original, title: later.title })
    expect(navigate.mock.calls).toEqual(mode === 'success' ? [[created]] : [])
  })
  it.each(['click', 'Enter'] as const)(locale + ' 等待时重新输入，%s 不重复创建，失败不自动重试', async (trigger) => {
    const { submit, form, title, values, fill } = await mount(locale)
    const settle = pending()
    await act(async () => submit.click())
    await fill(later)
    expect(values()).toEqual(later)
    if (trigger === 'click') await act(async () => submit.click())
    else {
      title.focus()
      await act(async () => {
        // happy-dom 不代发键盘默认表单提交，按正常 Enter 路径补发 submit 事件。
        const accepted = title.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
        if (accepted && !submit.disabled) form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
        title.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }))
      })
    }
    expectNoNavigation()
    await settle(failure)
    expectRequest(locale)
    expect(values()).toEqual(later)
    expect(submit.disabled).toBe(false)
    expectNoNavigation()
  })
  it(locale + ' 同一轮连续提交至多发出一次创建，不等待重绘才设防', async () => {
    const { submit } = await mount(locale)
    const settle = pending()
    await act(async () => {
      submit.click()
      submit.click()
    })
    expectNoNavigation()
    await settle(failure)
    expectRequest(locale)
  })
  it(locale + ' 锁只读时原入口保持禁用', async () => {
    const { submit } = await mount(locale, false)
    await act(async () => submit.click())
    expect(create).not.toHaveBeenCalled()
    expectNoNavigation()
  })
  it(locale + ' 空白路由、空白标题不能提交', async () => {
    const { submit, fill } = await mount(locale)
    await fill({ route: '   ' })
    expect(submit.disabled).toBe(true)
    await fill({ route: original.route, title: '   ' })
    expect(submit.disabled).toBe(true)
    expect(create).not.toHaveBeenCalled()
    expectNoNavigation()
  })
  it(locale + ' 已确认成功只按返回的页面 ID 导航一次，未改过的输入正常清空', async () => {
    const { submit, values } = await mount(locale)
    const settle = pending()
    await act(async () => submit.click())
    expectNoNavigation()
    await settle(success)
    expectRequest(locale)
    expect(navigate.mock.calls).toEqual([[created]])
    expect(values()).toEqual({ route: '', title: '' })
    expect(host.textContent).toContain((locale === 'en' ? 'Created page ' : '已新建页面 ') + success.route)
  })
}
