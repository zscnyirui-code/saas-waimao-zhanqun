// @vitest-environment happy-dom
// Taking back a form that was added and stored keeps the page saving; a save that is refused leaves a line that says why.
// Real EditorClient and real Puck; the save answers by the server's own rule.
import { MESSAGES } from '@platform/i18n'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { PageData } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EditorClient } from '@/app/editor/editor-client'
import { EditorFrame, EditorTools } from '@/app/editor/editor-frame'
import { ToastProvider } from '@/components/ui/toast-viewport'
import { assertRequiredBlocksKept, requiredBlockIdsOf } from '@/editor/puck-data'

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

const form = (id: string) => ({ type: 'InquiryForm', props: { ...structuredClone(FULL_BLOCK_REGISTRY.get('InquiryForm')?.defaults as object), id } })
const PAGE = { root: { props: { title: 'Home' } }, content: [form('own')] } as unknown as PageData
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
const zone = 'root:default-zone'
const act$ = (action: object) => act(async () => store().dispatch(action))
const ids = () => (store().state as unknown as { data: { content: { props: { id: string } }[] } }).data.content.map((item) => item.props.id)
const saved = () => (save.mock.calls.at(-1)?.[3] as { content: { props: { id: string } }[] }).content.map((item) => item.props.id)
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
              requiredBlockIds: requiredBlockIdsOf(PAGE),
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

beforeEach(() => {
  let stored = PAGE
  let version = 7
  // the server's own rule on what a page keeps
  save.mockReset().mockImplementation(async (_page: string, _locale: string, _base: number, next: PageData) => {
    try {
      assertRequiredBlocksKept(stored, next, requiredBlockIdsOf(stored))
    } catch (e) {
      return { ok: false, issues: [String(e)] }
    }
    stored = structuredClone(next)
    version += 1
    return { ok: true, draftVersion: version }
  })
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

it('stores the page again after a stored form is taken back, and never lets the last one go', async () => {
  await open()
  await act$({ type: 'insert', componentType: 'InquiryForm', destinationIndex: 1, destinationZone: zone, id: 'added' })
  await settle()
  await press('Save draft')
  await settle()
  expect(saved()).toEqual(['own', 'added'])
  await act$({ type: 'remove', index: 1, zone })
  await settle()
  await press('Publish')
  await settle()
  expect(saved()).toEqual(['own'])
  expect(publish).toHaveBeenCalledTimes(1)
  expect(line()?.getAttribute('data-publish-line')).toBe('live')

  const saves = save.mock.calls.length
  await act$({ type: 'remove', index: 0, zone })
  await settle()
  expect(ids()).toEqual(['own'])
  expect(host.textContent).toContain('Blocked: required inquiry block cannot be removed or hidden')
  expect(save).toHaveBeenCalledTimes(saves)
})

it.each([
  [{ ok: false, issues: ['The picture was deleted.'] }, 'Your changes could not be saved: The picture was deleted.'],
  [{ ok: false, conflict: true, currentVersion: 9 }, 'Someone else saved this page. Open it again to see their version.'],
])('keeps saying why nothing was published when the save is refused', async (answer, why) => {
  save.mockResolvedValue(answer)
  await open()
  await act$({ type: 'insert', componentType: 'Spacer', destinationIndex: 0, destinationZone: zone, id: 'gap' })
  await press('Publish')
  await settle()
  expect(publish).not.toHaveBeenCalled()
  expect(toasts().join()).toContain('Your site was not published.')
  expect(line()?.getAttribute('data-publish-line')).toBe('failed')
  expect(line()?.textContent).toContain(why)
  expect(line()?.textContent).not.toContain('See what happened')
  await act(async () => (line()?.querySelector('[aria-label="Hide this message"]') as HTMLButtonElement).click())
  expect(line()).toBeNull()
})
