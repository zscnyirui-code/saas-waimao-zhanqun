// @vitest-environment happy-dom
// The easy editor fills its own window: a bar with five things in it, tools on the left, settings only for a selected section.
// Real EditorClient and real Puck; the Server Actions are replaced.
import { MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { EditorClient } from '@/app/editor/editor-client'
import { EditorFrame, EditorTools } from '@/app/editor/editor-frame'
import { ToastProvider } from '@/components/ui/toast-viewport'

const { save, publish } = vi.hoisted(() => ({ save: vi.fn(), publish: vi.fn() }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => ({ ok: true, combinations: [] }) }))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: save, previewAction: vi.fn(), publishAction: vi.fn() }))
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: publish }))
vi.mock('@/app/editor/lifecycle-actions', () => ({
  acquireLockAction: async () => ({ ok: true, acquired: true, holderUserId: 'u', holderName: 'Me', expiresAt: '2099-01-01T00:00:00Z' }),
  releaseLockAction: async () => ({ ok: true }),
  renewLockAction: async () => ({ ok: true }),
  lockStatusAction: async () => ({ ok: true, status: { locked: false } }),
  listPagesAction: async () => ({ ok: true, pages: [] }),
  versionHistoryAction: async () => ({ ok: true, versions: [] }),
}))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))

const PAGE = {
  root: { props: { title: 'Home' } },
  content: [
    { type: 'Hero', props: { id: 'hero', headline: 'Lamps', align: 'start', media: { kind: 'none' } } },
    { type: 'Hero', props: { id: 'second', headline: 'More lamps', align: 'start', media: { kind: 'none' } } },
  ],
} as unknown as PageData
const LIVE = { ok: true, version: 3, releaseId: 'r3', status: 'LIVE', storagePrefix: 'releases/t/r3/', hostname: 'shop.example.test' }

let host: HTMLDivElement
let root: Root
const settle = (ms = 60) => act(async () => new Promise((done) => setTimeout(done, ms)))
const button = (name: string) => {
  const found = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === name)
  if (!found) throw new Error(`no button: ${name}`)
  return found
}
const press = (name: string) => act(async () => button(name).click())
const store = () =>
  (
    window as unknown as {
      __PUCK_INTERNAL_DO_NOT_USE: { appStore: { getState: () => { dispatch: (action: unknown) => void; state: { ui: Record<string, unknown> } } } }
    }
  ).__PUCK_INTERNAL_DO_NOT_USE.appStore.getState()
const change = (headline: string) =>
  act(async () =>
    store().dispatch({
      type: 'replace',
      destinationIndex: 0,
      destinationZone: 'root:default-zone',
      data: { type: 'Hero', props: { id: 'hero', headline, align: 'start', media: { kind: 'none' } } },
    }),
  )
const line = () => host.querySelector('[data-publish-line]')
const toasts = () => [...document.querySelectorAll('[data-sonner-toast]')].map((toast) => toast.textContent ?? '')

async function open(view: 'easy' | 'advanced' = 'easy', width = 1440) {
  ;(window as unknown as { happyDOM: { setViewport: (size: object) => void } }).happyDOM.setViewport({ width, height: 900 })
  root = createRoot(host)
  await act(async () =>
    root.render(
      h(
        NextIntlClientProvider,
        { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' } as never,
        h(
          ToastProvider,
          { locale: 'en' } as never,
          h(
            EditorFrame,
            { initialView: view, hasCanvas: true, closeLabel: 'Close' } as never,
            h(EditorTools, null as never, 'Saved versions'),
            h(EditorClient, {
              initialPage: PAGE,
              locale: 'en',
              requiredBlockIds: [],
              persisted: { siteId: '11111111-1111-4111-8111-111111111111', pageId: '22222222-2222-4222-8222-222222222222', draftVersion: 7 },
              initialPages: [
                { pageId: '22222222-2222-4222-8222-222222222222', route: '/', pageType: 'HOME' },
                { pageId: '33333333-3333-4333-8333-333333333333', route: '/about', pageType: 'CUSTOM' },
              ] as never,
            }),
          ),
        ),
      ),
    ),
  )
  await settle()
}

// the window is a file of its own, loaded when the easy editor opens
beforeAll(async () => {
  await import('@/app/editor/editor-window')
})
beforeEach(() => {
  save.mockReset().mockResolvedValue({ ok: true, draftVersion: 8 })
  publish.mockReset().mockResolvedValue(LIVE)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  window.history.replaceState(null, '', '/')
})

it('fills the window with a short bar, and keeps the other tools for the advanced editor', async () => {
  await open()
  expect(host.querySelector('[data-editor-window]')).not.toBeNull()
  expect((host.querySelector('[data-editor-tools]') as HTMLElement).hidden).toBe(true)
  const bar = host.querySelector('header[role="toolbar"]') as HTMLElement
  expect([...bar.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Close', 'Computer', 'Phone', 'Advanced', 'Save draft', 'Preview', 'Publish'])
  expect(host.querySelector('[data-editor-window]')?.textContent).not.toMatch(/\b(component|container|variant)s?\b/i)

  await press('Advanced')
  await settle()
  expect(host.querySelector('[data-editor-window]')).toBeNull()
  expect((host.querySelector('[data-editor-tools]') as HTMLElement).hidden).toBe(false)
  expect(window.location.search).toBe('?view=advanced')
  await press('Easy editor')
  await settle()
  expect(host.querySelector('[data-editor-window]')).not.toBeNull()
  expect(window.location.search).toBe('')
})

it('shows the list with buttons on a phone, with every tool in reach', async () => {
  await open('easy', 390)
  expect(host.querySelector('[data-editor-window]')).toBeNull()
  expect((host.querySelector('[data-editor-tools]') as HTMLElement).hidden).toBe(false)
  expect(host.textContent).toContain(MESSAGES.en.editor.mobileMode)
})

it('shows the settings of a section only while it is selected, and the page as on a phone', async () => {
  await open()
  const ui = () => store().state.ui as { rightSideBarVisible: boolean; leftSideBarVisible: boolean; viewports: { current: { width: number } } }
  expect(ui().rightSideBarVisible).toBe(false)
  await act(async () => store().dispatch({ type: 'setUi', ui: { itemSelector: { index: 0, zone: 'root:default-zone' } } }))
  expect(ui()).toMatchObject({ rightSideBarVisible: true, leftSideBarVisible: false })
  await press('Pages')
  expect(ui()).toMatchObject({ rightSideBarVisible: false, leftSideBarVisible: true })
  await act(async () => store().dispatch({ type: 'setUi', ui: { itemSelector: null } }))
  expect(ui().rightSideBarVisible).toBe(false)
  expect(ui().viewports.current.width).toBe(1280)
  await press('Phone')
  expect(ui().viewports.current.width).toBe(390)
})

it('saves what is on the page before it publishes, and says that the site is live', async () => {
  await open()
  await change('Bright lamps')
  await press('Publish')
  await settle()
  expect(save).toHaveBeenCalledTimes(1)
  expect(publish).toHaveBeenCalledTimes(1)
  expect(JSON.stringify(publish.mock.calls[0]?.[0])).toContain('Bright lamps')
  expect(publish.mock.calls[0]?.[2]).toMatchObject({ expectedDraftVersion: 8 })
  expect(line()?.getAttribute('data-publish-line')).toBe('live')
  expect(line()?.querySelector('a')?.getAttribute('href')).toBe('https://shop.example.test')
  expect(toasts().join()).toContain('Your site is live.')
  expect(host.querySelector('dialog[open]')).toBeNull()
})

it('publishes nothing when the page could not be saved, and says so', async () => {
  save.mockResolvedValue({ ok: false, issues: ['no connection'] })
  await open()
  await change('Bright lamps')
  await press('Publish')
  await settle()
  expect(publish).not.toHaveBeenCalled()
  expect(toasts().join()).toContain('Your site was not published.')
  expect(host.querySelector('header [role="alert"]')?.textContent).toBe('Not saved yet. Press Save draft.')
})

it('says why a publish was refused, and keeps saying that nothing went live', async () => {
  publish.mockResolvedValue({ ok: false, code: 'validation_failed', issues: ['The headline is empty'] })
  await open()
  await press('Publish')
  await settle()
  expect(host.querySelector('dialog[open] [data-publish-status="validation_failed"]')?.textContent).toContain('The headline is empty')
  expect(line()?.getAttribute('data-publish-line')).toBe('failed')
  expect(toasts().join()).toContain('Your site was not published.')
})
