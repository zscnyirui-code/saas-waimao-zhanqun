// @vitest-environment happy-dom
// A page a colleague is editing is shown as it is stored: no samples, no note, nothing waiting to be saved.
import { afterEach, beforeAll, expect, it, vi } from 'vitest'

const server = vi.hoisted(() => ({ save: vi.fn() }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => ({ ok: true, combinations: [] }) }))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: server.save, previewAction: vi.fn(), publishAction: vi.fn() }))
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: vi.fn() }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/lifecycle-actions', () => ({
  acquireLockAction: async () => ({ ok: true, acquired: false, holderUserId: 'c', holderName: 'Colleague', expiresAt: '2099-01-01T00:00:00Z' }),
  releaseLockAction: async () => ({ ok: true }),
  renewLockAction: async () => ({ ok: true }),
  lockStatusAction: async () => ({ ok: true, status: { locked: false } }),
  listPagesAction: async () => ({ ok: true, pages: [] }),
  versionHistoryAction: async () => ({ ok: true, versions: [] }),
}))

import { AUTOSAVE_DEBOUNCE_MS } from '@/editor/autosave'
import { closeEditor, content, loadParts, openEditor, settle } from './c3-pr2299-window.ts'
import { blocksOf, pageOf, starter } from './w3-old-starters-kit.ts'

const STORED = pageOf(starter('Faq', 'faq'), starter('Pricing', 'pricing'))

beforeAll(async () => {
  await loadParts()
}, 120_000)
afterEach(async () => {
  await closeEditor()
  vi.unstubAllGlobals()
})

it.each(['easy', 'advanced'] as const)(
  'shows the stored page, says nothing about examples and asks for nothing, %s',
  async (view) => {
    vi.stubGlobal('fetch', async () => Response.json({}, { status: 404 }))
    await openEditor({ page: STORED, view })
    await settle(AUTOSAVE_DEBOUNCE_MS + 500)
    expect(content()).toEqual(blocksOf(STORED))
    expect(document.querySelector('[data-old-starters]')).toBeNull()
    const leave = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(leave)
    expect(leave.defaultPrevented).toBe(false)
    expect(server.save).not.toHaveBeenCalled()
  },
  20_000,
)
