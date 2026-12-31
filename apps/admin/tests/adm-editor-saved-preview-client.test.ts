// @vitest-environment happy-dom
// Wave 1 PR-08 (Superseding #2294): Connected EditorClient save-version-first preview, stale concurrent-edit Refresh bar,
// page/locale switch notice, save-failure refusal, and Desktop / Tablet / Phone preview viewport switcher.
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import type { PageData, ThemeOverrides } from '@platform/sitespec'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { previewAction, themeEditAction } from '@/app/editor/actions'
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

const siteId = 'c3080000-0000-4000-8000-000000000099'
const first = 'c3080000-0000-4000-8000-000000000001'
const second = 'c3080000-0000-4000-8000-000000000002'

function page(title: string): PageData {
  return {
    root: { props: { title: 'Connected page' } },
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
  if (!base) throw new Error('Missing fixture theme')
  const { tokens, contrast } = themePreview(base.tokens, overrides)
  return { ok: true as const, overrides, colors: tokens.color, fonts: tokens.font, contrast, themeId: base.id }
}

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(window as unknown as { happyDOM: { setViewport: (size: { width: number; height: number }) => void } }).happyDOM.setViewport({
    width: 390,
    height: 844,
  })
  vi.resetAllMocks()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  actions.loadThemeAction.mockResolvedValue({ ...theme({}), persisted: true, canEdit: true })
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
})

async function renderConnected(locale: EnabledAdminLocale, pageId = first) {
  const messages = MESSAGES[locale]
  const t = createTranslator({ locale, messages, namespace: 'editor' })
  const children = h(EditorClient, {
    locale,
    initialPage: page('Original'),
    requiredBlockIds: ['inquiry'],
    persisted: { siteId, pageId, draftVersion: 5 },
    currentRoute: pageId === first ? '/' : '/about',
  })
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages, timeZone: 'UTC', children })))
  return t
}

function button(label: string) {
  const el = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)
  if (!el) throw new Error(`Missing button: ${label}`)
  return el
}

async function click(label: string) {
  const el = button(label)
  await act(async () => el.click())
}

async function typeField(input: Element | null, value: string) {
  if (!(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)) throw new Error('Missing field')
  const proto = input instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype
  const set = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  if (!set) throw new Error('Missing setter')
  await act(async () => {
    set.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('PR-08: Connected EditorClient saved-version preview & device switcher', () => {
  it.each(['en', 'zh-CN'] as const)(
    '%s: saves dirty draft as forPreview=true before opening preview, shows version badge + Desktop/Tablet/Phone switcher, and refreshes on concurrent edit',
    async (locale) => {
      const t = await renderConnected(locale)
      const copy = previewCopy(locale === 'zh-CN')

      await click(t('editText'))
      await typeField(host.querySelector('#f-inquiry-title'), 'Revised Headline')
      actions.saveDraftAction.mockResolvedValueOnce({ ok: true, draftVersion: 6 })
      actions.previewAction.mockResolvedValueOnce({ ok: true, html: '<head></head><body><p>Saved v6</p></body>', version: 6 })

      await click(t('preview'))
      expect(actions.saveDraftAction.mock.calls).toEqual([[first, locale, 5, page('Revised Headline'), true]])
      expect(actions.previewAction.mock.calls).toEqual([[page('Revised Headline'), locale, {}, first, 6]])

      const dlg = host.querySelector('dialog') as HTMLDialogElement
      expect(dlg.open).toBe(true)
      expect(dlg.querySelector('[data-preview-version]')?.getAttribute('data-preview-version')).toBe('6')
      expect(dlg.querySelector('[data-preview-version]')?.textContent).toBe(copy.version.replace('{version}', '6'))

      // Verify Desktop / Tablet / Phone preview viewport switcher
      const iframe = () => dlg.querySelector('iframe') as HTMLIFrameElement
      expect(iframe().style.width).toBe('100%')
      await act(async () => (dlg.querySelector('[data-preview-device="tablet"]') as HTMLButtonElement).click())
      expect(iframe().style.width).toBe('820px')
      await act(async () => (dlg.querySelector('[data-preview-device="phone"]') as HTMLButtonElement).click())
      expect(iframe().style.width).toBe('390px')

      // Edit while preview is open -> shows stale notice + Refresh button, then refreshes to v7
      await typeField(host.querySelector('#f-inquiry-title'), 'Edited During Preview')
      expect(dlg.querySelector('[data-preview-stale]')?.textContent).toContain(copy.changed.replace('{version}', '6'))

      actions.saveDraftAction.mockResolvedValueOnce({ ok: true, draftVersion: 7 })
      actions.previewAction.mockResolvedValueOnce({ ok: true, html: '<head></head><body><p>Saved v7</p></body>', version: 7 })
      await click(copy.refresh)
      expect(actions.saveDraftAction).toHaveBeenCalledTimes(2)
      expect(dlg.querySelector('[data-preview-version]')?.getAttribute('data-preview-version')).toBe('7')
      expect(dlg.querySelector('[data-preview-stale]')).toBeNull()
    },
  )

  it('refuses preview with plain explanation when save fails before preview', async () => {
    const t = await renderConnected('en')
    await click(t('editText'))
    await typeField(host.querySelector('#f-inquiry-title'), 'Unsaved')
    actions.saveDraftAction.mockResolvedValueOnce({ ok: false, issues: ['Database offline'] })

    await click(t('preview'))
    expect(actions.previewAction).not.toHaveBeenCalled()
    const dlg = host.querySelector('dialog') as HTMLDialogElement
    expect(dlg.open).toBe(true)
    expect(dlg.querySelector('[role="alert"]')?.textContent).toBe(previewCopy(false).notSaved.replace('{reason}', 'Database offline'))
  })
})
