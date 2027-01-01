// @vitest-environment happy-dom
// Pressing Preview when the newest edits cannot be stored: the merchant reads that they are not saved, and never that an older
// version is "your saved draft". And the keyboard in the preview: after a page change or Back it is still in the dialog.
// The real editor and preview frame; the server's answers are given by the test.
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EditorClient } from '@/app/editor/editor-client'
import { previewCopy } from '@/app/editor/preview-frame'

const { actions, lifecycle, linked } = vi.hoisted(() => ({
  actions: {
    previewAction: vi.fn(),
    saveDraftAction: vi.fn(),
    publishAction: vi.fn(),
    loadThemeAction: vi.fn(),
    themeEditAction: vi.fn(),
    saveThemeAction: vi.fn(),
  },
  lifecycle: {
    acquireLockAction: vi.fn(),
    releaseLockAction: vi.fn(),
    renewLockAction: vi.fn(),
    lockStatusAction: vi.fn(),
    listPagesAction: vi.fn(),
    versionHistoryAction: vi.fn(),
  },
  linked: { previewLinkAction: vi.fn(), draftStateAction: vi.fn() },
}))
vi.mock('@/app/editor/actions', () => actions)
vi.mock('@/app/editor/preview-actions', () => linked)
vi.mock('@/app/editor/lifecycle-actions', () => lifecycle)
vi.mock('@/app/editor/lifecycle-panel', () => ({ LifecyclePanel: () => null }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@/app/editor/locale-coverage', () => ({ LocaleCoverage: () => null }))
vi.mock('@puckeditor/core', () => ({ Puck: () => null }))

const siteId = 'c3080000-0000-4000-8000-000000000099'
const pageId = 'c3080000-0000-4000-8000-000000000001'
const HEARTBEAT_MS = 45_000
const STORED = '<html><head></head><body>The page as it is stored</body></html>'
const LANGUAGES = ['en', 'zh-CN'] as const

const page = (title: string): PageData => ({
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
})

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(window as unknown as { happyDOM: { setViewport: (size: object) => void } }).happyDOM.setViewport({ width: 390, height: 844 })
  vi.resetAllMocks()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  lifecycle.acquireLockAction.mockResolvedValue({ ok: true, acquired: true, holderUserId: 'me', holderName: 'Me', expiresAt: '2099-01-01T00:00:00Z' })
  lifecycle.releaseLockAction.mockResolvedValue({ ok: true, released: true })
  lifecycle.renewLockAction.mockResolvedValue({ ok: true, renewed: true })
  lifecycle.listPagesAction.mockResolvedValue({ ok: true, pages: [] })
  lifecycle.versionHistoryAction.mockResolvedValue({ ok: true, versions: [], currentDraftVersion: 5, nextBefore: null })
  linked.draftStateAction.mockResolvedValue('kept')
  // the server draws the stored version it is asked for
  actions.previewAction.mockImplementation(async (...asked: unknown[]) => ({ ok: true, html: STORED, version: asked[4] }))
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

async function openEditor(locale: EnabledAdminLocale) {
  const messages = MESSAGES[locale]
  const children = h(EditorClient, {
    locale,
    initialPage: page('Original'),
    requiredBlockIds: ['inquiry'],
    persisted: { siteId, pageId, draftVersion: 5 },
    currentRoute: '/',
  })
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages, timeZone: 'UTC', children })))
  return createTranslator({ locale, messages, namespace: 'editor' })
}
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const button = (label: string): HTMLButtonElement => {
  const found = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)
  if (!found) throw new Error(`no button: ${label}`)
  return found
}
const press = async (label: string) => {
  expect(button(label).disabled, label).toBe(false)
  await act(async () => button(label).click())
  await wait(0)
}
const title = () => host.querySelector('#f-inquiry-title') as HTMLInputElement
const type = (value: string) =>
  act(async () => {
    const proto = title() instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(title(), value)
    title().dispatchEvent(new Event('input', { bubbles: true }))
  })
const dialog = () => host.querySelector('dialog') as HTMLDialogElement

const someoneElseTakesThePage = () => {
  lifecycle.renewLockAction.mockResolvedValue({ ok: true, renewed: false })
  lifecycle.lockStatusAction.mockResolvedValue({
    ok: true,
    status: { locked: true, heldByMe: false, holderUserId: 'other', holderName: 'Someone else', expiresAt: '2099-01-01T00:00:00Z' },
  })
}

describe('the newest edits cannot be stored', () => {
  /** In the dialog, in the merchant's language: the edits are not saved. Not: this is your draft. */
  function expectSaidNotSaved(locale: EnabledAdminLocale) {
    const zh = locale === 'zh-CN'
    expect(dialog().open).toBe(true)
    const said = dialog().textContent ?? ''
    expect(said).toMatch(zh ? /(修改|改动|编辑)[^。]*(没有|没能|没|未|无法)[^。]{0,4}保存/ : /\b(changes?|edits?)\b[^.]*(\bnot\b|n't\b)[^.]*\bsaved?\b/i)
    expect(said).not.toContain(previewCopy(zh).version.split('{version}')[0])
    expect(said).not.toMatch(zh ? /这是已保存的草稿/ : /this is your saved draft/i)
  }

  it.each(LANGUAGES)('%s: someone else took the page while they were typed', async (locale) => {
    const t = await openEditor(locale)
    await press(t('editText'))
    await wait(HEARTBEAT_MS - 1000)
    await type('Typed just before the page was taken')
    someoneElseTakesThePage()
    await wait(1000)
    expect(host.querySelector('[data-edit-lock-readonly]')).not.toBeNull()
    await press(t('preview'))
    expect(actions.saveDraftAction).not.toHaveBeenCalled()
    expectSaidNotSaved(locale)
  })

  it.each(LANGUAGES)('%s: they could not be saved for some time, and then someone else took the page', async (locale) => {
    const t = await openEditor(locale)
    await press(t('editText'))
    actions.saveDraftAction.mockResolvedValue({ ok: false, issues: ['offline'] })
    await type('Typed while the line was down')
    await wait(3000)
    someoneElseTakesThePage()
    await wait(HEARTBEAT_MS)
    expect(host.querySelector('[data-edit-lock-readonly]')).not.toBeNull()
    await press(t('preview'))
    expectSaidNotSaved(locale)
  })

  it.each(LANGUAGES)('%s: "Save draft" found a newer version of someone else', async (locale) => {
    const t = await openEditor(locale)
    await press(t('editText'))
    actions.saveDraftAction.mockResolvedValue({ ok: false, conflict: true, currentVersion: 6 })
    await type('Typed on an old version')
    await press(t('saveDraft'))
    await press(t('preview'))
    expectSaidNotSaved(locale)
    // and pressing it again does not turn it into a draft
    await press(t('closeEdit'))
    await press(t('preview'))
    expectSaidNotSaved(locale)
  })

  it('someone else has the page, and there are no edits: the stored version is shown without an alarm', async () => {
    const t = await openEditor('en')
    someoneElseTakesThePage()
    await wait(HEARTBEAT_MS)
    await press(t('preview'))
    expect(dialog().querySelector('iframe')?.getAttribute('srcdoc')).toContain('The page as it is stored')
    expect(dialog().textContent).not.toMatch(/not saved|could not be saved/i)
  })
})

describe('the keyboard in the preview', () => {
  const frame = () => dialog().querySelector('iframe') as HTMLIFrameElement
  const back = () => dialog().querySelector('[data-preview-back]') as HTMLButtonElement
  const follow = async (address: string) => {
    linked.previewLinkAction.mockResolvedValueOnce({ ok: true, html: `<html><head></head><body>Page ${address}</body></html>` })
    // the merchant is in the page, where the link is
    frame().focus()
    await act(async () => {
      const event = new MessageEvent('message', { data: { editorPreview: { kind: 'link', href: address } } })
      Object.defineProperty(event, 'source', { value: frame().contentWindow })
      window.dispatchEvent(event)
    })
    await wait(0)
    expect(frame().getAttribute('srcdoc')).toContain(`Page ${address}`)
  }
  const focused = () => {
    const at = document.activeElement
    if (at === null) return 'nothing'
    if (at === back()) return 'Back'
    if (at === frame()) return 'the page'
    return at === dialog().querySelector('#editor-dialog-title') ? 'the title' : at.outerHTML.slice(0, 80)
  }

  it('is on Back after a page change, and on Back or on the page after going back', async () => {
    const t = await openEditor('en')
    await press(t('preview'))
    await follow('/products')
    expect(focused()).toBe('Back')
    await follow('/products/lamp')
    expect(focused()).toBe('Back')
    await act(async () => {
      back().focus()
      back().click()
    })
    await wait(0)
    expect(frame().getAttribute('srcdoc')).toContain('Page /products<')
    expect(focused()).toBe('Back')
    await act(async () => back().click())
    await wait(0)
    expect(back()).toBeNull()
    expect(frame().getAttribute('srcdoc')).toContain('The page as it is stored')
    expect(['the page', 'the title']).toContain(focused())
  })

  it('after going back to the opened page the focus is on the page or the title', async () => {
    const t = await openEditor('en')
    await press(t('preview'))
    await follow('/products')
    await act(async () => {
      back().focus()
      back().click()
    })
    await wait(0)
    expect(back()).toBeNull()
    expect(['the page', 'the title']).toContain(focused())
  })

  it('Close is at least 44 px high', async () => {
    const t = await openEditor('en')
    await press(t('preview'))
    // no layout here: Tailwind's steps are 4 px each
    const heights = [...button(t('closeEdit')).className.matchAll(/(?:^|\s)(?:min-h|h|size)-(\d+)(?=\s|$)/g)].map(([, steps]) => Number(steps) * 4)
    expect(heights).not.toEqual([])
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(44)
  })
})
