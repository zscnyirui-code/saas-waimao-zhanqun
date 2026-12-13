// @vitest-environment happy-dom
// C3-06：仅自动保存：先有一份在途，又有一份待保存时，第一份的回执不代表队列已空。
// 挂载实际 EditorClient + SimpleMode，通过标题输入框改合成草稿；仅拦截动作、网络及无关面板。
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SaveActionResult, saveDraftAction } from '@/app/editor/actions'
import { EditorClient } from '@/app/editor/editor-client'
import { type AutosaveSaveResult, type AutosaveState, createAutosaveController } from '@/editor/autosave'

const { save, preview, publish } = vi.hoisted(() => ({ save: vi.fn<typeof saveDraftAction>(), preview: vi.fn(), publish: vi.fn() }))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: save, previewAction: preview, publishAction: publish }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@puckeditor/core', () => ({ Puck: () => null }))

const lifecycle = vi.hoisted(() => ({
  acquireLockAction: vi.fn(),
  releaseLockAction: vi.fn(),
  renewLockAction: vi.fn(),
  lockStatusAction: vi.fn(),
  versionHistoryAction: vi.fn(),
  listPagesAction: vi.fn(),
  restoreVersionAction: vi.fn(),
  versionDiffAction: vi.fn(),
  createPageAction: vi.fn(),
  duplicatePageAction: vi.fn(),
  deletePageAction: vi.fn(),
  renamePageRouteAction: vi.fn(),
}))
vi.mock('@/app/editor/lifecycle-actions', () => lifecycle)
vi.mock('@/app/editor/locale-coverage', () => ({ LocaleCoverage: () => null }))

const pageId = 'aabbccdd-1010-4020-8030-abcdef012345'
const A = 'A · First heading'
const B = 'B · Later heading'
function page(title: string): PageData {
  return {
    root: { props: { title: 'Synthetic page' } },
    content: [
      {
        type: 'InquiryForm',
        props: {
          id: 'inquiry',
          title,
          extraFields: ['phone'],
          submitLabel: 'Request a quote',
          consentText: 'Reply to this request.',
          successMessage: 'Thank you.',
        },
      },
    ],
  }
}
let host: HTMLDivElement
let root: Root
const network = vi.fn<typeof fetch>()
beforeEach(() => {
  const display = window as unknown as { happyDOM: { setViewport: (size: { width: number; height: number }) => void } }
  display.happyDOM.setViewport({ width: 390, height: 844 })
  vi.useFakeTimers()
  vi.clearAllMocks()
  lifecycle.acquireLockAction.mockResolvedValue({
    ok: true,
    acquired: true,
    holderUserId: 'fixture',
    holderName: 'Fixture',
    expiresAt: '2030-01-01T00:00:00.000Z',
  })
  lifecycle.releaseLockAction.mockResolvedValue({ ok: true, released: true })
  lifecycle.versionHistoryAction.mockResolvedValue({ ok: true, currentDraftVersion: 17, versions: [], nextBefore: null })
  lifecycle.listPagesAction.mockResolvedValue({ ok: true, pages: [] })
  save.mockReset()
  preview.mockReset()
  publish.mockReset()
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
  vi.useRealTimers()
  vi.unstubAllGlobals()
  expect(network).not.toHaveBeenCalled()
  expect(preview).not.toHaveBeenCalled()
  for (const op of [
    publish,
    lifecycle.restoreVersionAction,
    lifecycle.createPageAction,
    lifecycle.deletePageAction,
    lifecycle.duplicatePageAction,
    lifecycle.renamePageRouteAction,
  ])
    expect(op).not.toHaveBeenCalled()
})

function control(label: string) {
  const button = Array.from(host.querySelectorAll('button')).find((el) => el.textContent?.trim() === label)
  if (!button) throw Error('Missing button: ' + label)
  return button
}
async function click(label: string) {
  const button = control(label)
  expect(button.disabled).toBe(false)
  button.focus()
  expect(document.activeElement).toBe(button)
  await act(async () => button.click())
}
function titleInput() {
  const field = host.querySelector('#f-inquiry-title')
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) throw Error('Missing editable form title')
  return field
}
async function edit(title: string) {
  const field = titleInput()
  const proto = field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype
  const set = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  if (!set) throw Error('Missing native setter')
  expect(field.disabled || field.readOnly).toBe(false)
  await act(async () => {
    set.call(field, title)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(titleInput().value).toBe(title)
}
async function start(locale: EnabledAdminLocale) {
  const messages = MESSAGES[locale]
  const t = createTranslator({ locale, messages, namespace: 'editor' })
  const children = h(EditorClient, { locale, initialPage: page('Original'), requiredBlockIds: ['inquiry'], persisted: { pageId, draftVersion: 17 } })
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages, timeZone: 'UTC', children })))
  expect(host.textContent).toContain(t('mobileMode'))
  await click(t('editText'))
  expect(titleInput().value).toBe('Original')
  await edit(A)
  expect(save).not.toHaveBeenCalled()
}
function pending() {
  let resolve!: (value: SaveActionResult) => void
  let reject!: (error: Error) => void
  save.mockReturnValueOnce(
    new Promise<SaveActionResult>((ok, fail) => {
      resolve = ok
      reject = fail
    }),
  )
  return async (result: SaveActionResult | Error) =>
    act(async () => {
      if (result instanceof Error) reject(result)
      else resolve(result)
    })
}

async function elapse(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}
function status() {
  const node = host.querySelector('[data-autosave-status]')
  if (!node) throw Error('Missing editor autosave feedback')
  return { kind: node.getAttribute('data-autosave-status'), role: node.getAttribute('role'), label: node.textContent }
}
function saved(locale: EnabledAdminLocale) {
  expect(status()).toMatchObject({ kind: 'saved', role: 'status', label: expect.stringContaining(locale === 'en' ? 'Auto-saved' : '已自动保存') })
}

it('控制器：回执推进 A 的版本，排队中的最新稿没有哪怕一次提前的 saved 通知；仍按原计时只补存最新稿', async () => {
  const changes: AutosaveState[] = []
  let accept!: (result: AutosaveSaveResult) => void
  const first = new Promise<AutosaveSaveResult>((resolve) => {
    accept = resolve
  })
  const store = vi
    .fn<(text: string, base: number) => Promise<AutosaveSaveResult>>()
    .mockReturnValueOnce(first)
    .mockResolvedValueOnce({ ok: true, draftVersion: 19 })
  const c = createAutosaveController({ initialVersion: 17, save: store, onStateChange: (s) => changes.push(s) })
  try {
    c.schedule(A)
    await vi.advanceTimersByTimeAsync(2000)
    expect(store.mock.calls).toEqual([[A, 17]])
    c.schedule('intermediate')
    c.schedule(B)
    await vi.advanceTimersByTimeAsync(2300)
    expect(store.mock.calls).toEqual([[A, 17]])
    accept({ ok: true, draftVersion: 18 })
    await vi.advanceTimersByTimeAsync(0)
    expect(c.getVersion()).toBe(18)
    expect.soft(c.getState()).toEqual({ kind: 'dirty', version: 18 })
    await vi.advanceTimersByTimeAsync(1999)
    expect(store.mock.calls).toEqual([[A, 17]])
    expect.soft(changes.filter((s) => s.kind === 'saved')).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(store.mock.calls).toEqual([
      [A, 17],
      [B, 18],
    ])
    expect(c.getState()).toMatchObject({ kind: 'saved', version: 19 })
    expect(c.getVersion()).toBe(19)
    await vi.advanceTimersByTimeAsync(4000)
    expect(store).toHaveBeenCalledTimes(2)
    expect(changes.filter((s) => s.kind === 'saved').map((s) => s.version)).toEqual([19])
  } finally {
    c.dispose()
  }
})

it.each(['zh-CN', 'en'] as const)('%s：A 自动保存未返回时编辑 B。旧回执不让顶栏误报成功，B 等待两秒再用新版本提交一次', async (locale) => {
  await start(locale)
  const acceptA = pending(),
    acceptB = pending()
  await elapse(1999)
  expect(save).not.toHaveBeenCalled()
  await elapse(1)
  expect(save.mock.calls).toEqual([[pageId, locale, 17, page(A)]])
  expect(status().kind).toBe('saving')
  await edit(B)
  await elapse(735)
  expect(save).toHaveBeenCalledTimes(1)
  await acceptA({ ok: true, draftVersion: 18 })
  expect(titleInput().value).toBe(B)
  expect.soft(status()).toMatchObject({ kind: 'dirty', role: 'status', label: expect.stringContaining(locale === 'en' ? 'Unsaved edits' : '有未保存修改') })
  expect.soft(host.textContent).not.toMatch(/已自动保存|Auto-saved/i)
  await elapse(1999)
  expect(save).toHaveBeenCalledTimes(1)
  expect.soft(status().kind).toBe('dirty')
  await elapse(1)
  expect(save.mock.calls).toEqual([
    [pageId, locale, 17, page(A)],
    [pageId, locale, 18, page(B)],
  ])
  expect(status().kind).toBe('saving')
  await acceptB({ ok: true, draftVersion: 19 })
  saved(locale)
  await elapse(4000)
  expect(save).toHaveBeenCalledTimes(2)
  expect(titleInput().value).toBe(B)
})
it.each(['zh-CN', 'en'] as const)('%s：没有后续修改时仍然在第一份成功后显示已自动保存，不多存', async (locale) => {
  await start(locale)
  const acceptA = pending()
  await elapse(2000)
  expect(status().kind).toBe('saving')
  await acceptA({ ok: true, draftVersion: 18 })
  saved(locale)
  await elapse(4500)
  expect(save.mock.calls).toEqual([[pageId, locale, 17, page(A)]])
})
it.each(['业务拒绝', '请求异常'])('%s：原错误及重试语义不变，待稿保留，主动重试只送最新的 B 而不推进失败版本', async (mode) => {
  await start('zh-CN')
  const finish = pending()
  await elapse(2000)
  await edit(B)
  await finish(mode === '业务拒绝' ? { ok: false, issues: ['fixture-denied'] } : new Error('fixture-offline'))
  await elapse(4500)
  expect(status()).toMatchObject({ kind: 'error', role: 'alert', label: expect.stringContaining('自动保存失败') })
  expect(save).toHaveBeenCalledTimes(1)
  expect(titleInput().value).toBe(B)
  save.mockResolvedValueOnce({ ok: true, draftVersion: 18 })
  await click('立即重试保存')
  saved('zh-CN')
  await elapse(2001)
  expect(save.mock.calls).toEqual([
    [pageId, 'zh-CN', 17, page(A)],
    [pageId, 'zh-CN', 17, page(B)],
  ])
})
it('版本冲突仍需停写，等待和重连都不能替用户覆盖服务器版本', async () => {
  await start('en')
  const finish = pending()
  await elapse(2000)
  await edit(B)
  await finish({ ok: false, conflict: true, currentVersion: 26 })
  await act(async () => {
    window.dispatchEvent(new Event('online'))
  })
  await elapse(4500)
  expect(status()).toMatchObject({ kind: 'conflict', role: 'alert', label: expect.stringContaining('26') })
  expect(titleInput().value).toBe(B)
  expect(save.mock.calls).toEqual([[pageId, 'en', 17, page(A)]])
})
