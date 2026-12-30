// @vitest-environment happy-dom
// C3-09：挂载真实 EditorClient、SimpleMode 和 ThemePanel。只给合成页面及离线动作，
// 验收显式预览与当前输入的对应关系，不加载真实站点，也不检查或改动预览文档内部。
// The owner's rule of Dec 30, 2026: Preview saves first and shows that saved version; a change made meanwhile is said
// plainly beside it, and a preview left behind by a change of page or language is said too. Nothing is dropped silently.
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import type { PageData, ThemeOverrides } from '@platform/sitespec'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PreviewResult, previewAction, themeEditAction } from '@/app/editor/actions'
import { EditorClient } from '@/app/editor/editor-client'
import { previewCopy } from '@/app/editor/preview-frame'
import { applyThemeEdit, themePreview } from '@/editor/theme-edit'

const { actions, lifecycle } = vi.hoisted(() => ({
  actions: {
    previewAction: vi.fn<typeof previewAction>(),
    saveDraftAction: vi.fn(),
    publishAction: vi.fn(),
    loadThemeAction: vi.fn(),
    themeEditAction: vi.fn<typeof themeEditAction>(),
    saveThemeAction: vi.fn(),
  },
  lifecycle: { acquireLockAction: vi.fn(), releaseLockAction: vi.fn(), listPagesAction: vi.fn(), versionHistoryAction: vi.fn() },
}))
vi.mock('@/app/editor/actions', () => actions)
vi.mock('@/app/editor/preview-actions', () => ({ previewLinkAction: vi.fn() }))
vi.mock('@/app/editor/lifecycle-actions', () => lifecycle)
vi.mock('@/app/editor/lifecycle-panel', () => ({ LifecyclePanel: () => null }))
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@/app/editor/locale-coverage', () => ({ LocaleCoverage: () => null }))
vi.mock('@puckeditor/core', () => ({ Puck: () => null }))

const first = 'c3090000-0000-4000-8000-000000000001'
const second = 'c3090000-0000-4000-8000-000000000002'
const color = '#145339'
const preview = actions.previewAction
const network = vi.fn<typeof fetch>()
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
function theme(overrides: ThemeOverrides) {
  const base = BUILTIN_THEMES[0]
  if (!base) throw Error('Missing fixture theme')
  const { tokens, contrast } = themePreview(base.tokens, overrides)
  return { ok: true as const, overrides, colors: tokens.color, fonts: tokens.font, contrast, themeId: base.id }
}
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  const display = window as unknown as { happyDOM: { setViewport: (size: { width: number; height: number }) => void } }
  display.happyDOM.setViewport({ width: 390, height: 844 })
  vi.resetAllMocks()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', network.mockRejectedValue(new Error('Unexpected request')))
  actions.loadThemeAction.mockResolvedValue({ ...theme({}), persisted: false, canEdit: true })
  actions.themeEditAction.mockImplementation(async (current, patch) => {
    const updated = applyThemeEdit(current as ThemeOverrides, patch)
    return updated.ok ? theme(updated.overrides) : updated
  })
  lifecycle.acquireLockAction.mockResolvedValue({
    ok: true,
    acquired: true,
    holderUserId: 'fixture-editor',
    holderName: 'Sample',
    expiresAt: '2030-01-01T00:00:00.000Z',
  })
  lifecycle.releaseLockAction.mockResolvedValue({ ok: true, released: true })
  lifecycle.listPagesAction.mockResolvedValue({
    ok: true,
    pages: [first, second].map((pageId, i) => ({
      pageId,
      route: i ? '/about' : '/',
      pageType: i ? 'CUSTOM' : 'HOME',
      status: 'DRAFT',
      draftVersion: 5,
      locales: ['zh-CN', 'en'],
      updatedAt: '2026-01-01T00:00:00.000Z',
    })),
  })
  lifecycle.versionHistoryAction.mockResolvedValue({ ok: true, versions: [], currentDraftVersion: 5, nextBefore: null })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  for (const action of [network, actions.publishAction, actions.saveThemeAction]) expect(action).not.toHaveBeenCalled()
})
async function render(locale: EnabledAdminLocale, pageId = first) {
  const messages = MESSAGES[locale]
  const t = createTranslator({ locale, messages, namespace: 'editor' })
  const children = h(EditorClient, {
    locale,
    initialPage: page('Original'),
    requiredBlockIds: ['inquiry'],
    persisted: { pageId, draftVersion: 5 },
    currentRoute: pageId === first ? '/' : '/about',
  })
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages, timeZone: 'UTC', children })))
  expect(host.textContent).toContain(t('mobileMode'))
  return t
}
function button(label: string) {
  const el = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)
  if (!el) throw Error('Missing button: ' + label)
  return el
}
async function click(label: string) {
  const el = button(label)
  expect(el.disabled).toBe(false)
  await act(async () => el.click())
}
function dialog() {
  const d = host.querySelector('dialog')
  if (!d) throw Error('Missing editor dialog')
  return d
}
async function type(input: Element | null, value: string) {
  if (!(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)) throw Error('Missing field')
  expect(input.disabled || input.readOnly).toBe(false)
  const proto = input instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype
  const set = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  if (!set) throw Error('Missing setter')
  await act(async () => {
    set.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(input.value).toBe(value)
}
async function applyColor() {
  const input = host.querySelector('#theme-color-primary')?.parentElement?.querySelector('input[type=text]')
  const panel = input?.closest('details')
  if (!panel) throw Error('Missing theme panel')
  panel.open = true
  await type(input ?? null, color)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200)
  })
  expect(actions.themeEditAction).toHaveBeenCalledTimes(1)
  expect(host.querySelector<HTMLInputElement>('#theme-color-primary')?.value).toBe(color)
}
type Outcome = 'success' | 'error' | 'rejected'
function pending() {
  let resolve!: (r: PreviewResult) => void
  let reject!: (e: Error) => void
  preview.mockReturnValueOnce(
    new Promise<PreviewResult>((ok, fail) => {
      resolve = ok
      reject = fail
    }),
  )
  return async (outcome: Outcome) =>
    act(async () => {
      if (outcome === 'rejected') reject(new Error('Synthetic delayed rejection'))
      else if (outcome === 'error') resolve({ ok: false, message: 'Synthetic preview failure' })
      else resolve({ ok: true, html: '<p>Offline preview</p>' })
    })
}
type Words = Awaited<ReturnType<typeof render>>
async function begin(t: Words) {
  const finish = pending()
  await click(t('preview'))
  expect(dialog().open).toBe(false)
  expect(host.textContent).toContain(t('previewBusy'))
  for (const action of ['preview', 'saveDraft', 'publish'] as const) expect(button(t(action)).disabled).toBe(true)
  return finish
}
function idle(t: Words) {
  expect(host.textContent).not.toContain(t('previewBusy'))
  for (const action of ['preview', 'saveDraft', 'publish'] as const) expect(button(t(action)).disabled).toBe(false)
}
const outcomes = ['success', 'error', 'rejected'] as const
for (const locale of ['zh-CN', 'en'] as const) {
  for (const change of ['text', 'page', 'locale', 'theme'] as const) {
    it.each(outcomes)(locale + ' / ' + change + '：预览期间切换输入，%s 不静默丢弃：说明原因，下一次先保存再显示所存版本', async (outcome) => {
      const initial = await render(locale)
      const copy = previewCopy(locale === 'zh-CN')
      expect(preview).not.toHaveBeenCalled()
      if (change === 'text') await click(initial('editText'))
      const finish = await begin(initial)
      expect(preview.mock.calls).toEqual([[page('Original'), locale, {}, first, 5]])
      const nextLocale = change === 'locale' ? (locale === 'en' ? 'zh-CN' : 'en') : locale
      const nextPage = change === 'page' ? second : first
      let current = initial
      if (change === 'page' || change === 'locale') current = await render(nextLocale, nextPage)
      else if (change === 'text') await type(host.querySelector('#f-inquiry-title'), 'Revised')
      else await applyColor()
      expect(preview).toHaveBeenCalledTimes(1)
      await finish(outcome)
      idle(current)
      const failure = outcome === 'error' ? 'Synthetic preview failure' : 'Synthetic delayed rejection'
      const left = () => host.querySelector('[data-preview-left]')?.textContent
      const stale = () => dialog().querySelector('[data-preview-stale]')?.textContent ?? ''
      if (change === 'page' || change === 'locale') {
        // it belongs to a page or language that is no longer open: not shown, and said
        expect(dialog().open).toBe(false)
        expect(left()).toBe(previewCopy(nextLocale === 'zh-CN').left)
        expect(host.textContent).not.toContain('Synthetic')
      } else {
        expect(dialog().open).toBe(true)
        expect(left()).toBeUndefined()
        if (outcome === 'success') {
          expect(dialog().querySelector('[data-preview-version]')?.textContent).toBe(copy.version.replace('{version}', '5'))
          expect(stale()).toContain(copy.changed.replace('{version}', '5'))
        } else expect(dialog().querySelector('[role="alert"]')?.textContent).toContain(failure)
      }
      expect(preview).toHaveBeenCalledTimes(1)
      // nothing was changed before the first preview, so it stored no version of its own
      expect(actions.saveDraftAction).not.toHaveBeenCalled()

      actions.saveDraftAction.mockResolvedValueOnce({ ok: true, draftVersion: 6 })
      preview.mockResolvedValueOnce({ ok: true, html: '<p>Current</p>' })
      await click(stale() ? copy.refresh : current('preview'))
      if (change === 'text') expect(actions.saveDraftAction.mock.calls).toEqual([[first, locale, 5, page('Revised'), true]])
      else expect(actions.saveDraftAction).not.toHaveBeenCalled()
      expect(preview.mock.calls[1]).toEqual([
        page(change === 'text' ? 'Revised' : 'Original'),
        nextLocale,
        change === 'theme' ? { color: { primary: color } } : {},
        nextPage,
        change === 'text' ? 6 : 5,
      ])
      expect(preview).toHaveBeenCalledTimes(2)
      expect(dialog().open).toBe(true)
      expect(dialog().querySelector('iframe')?.getAttribute('srcdoc')).toContain('<p>Current</p>')
      expect(dialog().querySelector('[data-preview-version]')?.getAttribute('data-preview-version')).toBe(change === 'text' ? '6' : '5')
      expect(dialog().querySelector('[data-preview-stale]')).toBeNull()
      expect(dialog().querySelector('[role="alert"]')).toBeNull()
      expect(left()).toBeUndefined()
    })
  }
  it.each(outcomes)(locale + '：同上下文重绘不影响当前预览 %s，保留保存提示', async (outcome) => {
    const t = await render(locale)
    actions.saveDraftAction.mockResolvedValueOnce({ ok: false, issues: ['Separate save notice'] })
    await click(t('saveDraft'))
    expect(host.textContent).toContain('Separate save notice')
    const finish = await begin(t)
    await render(locale)
    await finish(outcome)
    idle(t)
    expect(dialog().open).toBe(true)
    expect(dialog().querySelector('h2')?.textContent).toBe(t('previewTitle'))
    const message = dialog().querySelector('[role="alert"]')
    if (outcome === 'success') expect(message).toBeNull()
    else expect(message?.textContent).toContain(outcome === 'error' ? 'Synthetic preview failure' : 'Synthetic delayed rejection')
    await click(t('closeEdit'))
    expect(dialog().open).toBe(false)
    expect(host.textContent).toContain('Separate save notice')
    expect(preview).toHaveBeenCalledTimes(1)
    expect(actions.saveDraftAction).toHaveBeenCalledTimes(1)
  })
  it(locale + '：保存不成功时不显示旧内容，说明原因', async () => {
    const t = await render(locale)
    await click(t('editText'))
    await type(host.querySelector('#f-inquiry-title'), 'Revised')
    actions.saveDraftAction.mockResolvedValueOnce({ ok: false, issues: ['Synthetic refusal'] })
    await click(t('preview'))
    expect(preview).not.toHaveBeenCalled()
    expect(dialog().open).toBe(true)
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe(previewCopy(locale === 'zh-CN').notSaved.replace('{reason}', 'Synthetic refusal'))
    expect(dialog().querySelector('iframe')).toBeNull()
    idle(t)
  })
}
