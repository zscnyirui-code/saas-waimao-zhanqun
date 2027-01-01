// @vitest-environment happy-dom
// From the review of the lists inside an entry: the message of a refused save uses the words of the settings. The tests are in
// w2-entries-blocks.ts.
import { expect, it, vi } from 'vitest'
import { inLists, wordsOfTheMessage } from './w2-entries-blocks.ts'
import { withServer } from './w2-entries-hands.ts'

const { save, publish } = vi.hoisted(() => ({ save: vi.fn(), publish: vi.fn() }))
// two of the thirty starter photos: each picture of each entry draws them all again after every key
vi.mock('@platform/renderer/example-content', async (original) => {
  const real = await original<typeof import('@platform/renderer/example-content')>()
  return { ...real, STARTER_CC0_MEDIA: real.STARTER_CC0_MEDIA.slice(0, 2) }
})
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: save, previewAction: vi.fn(), publishAction: vi.fn() }))
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: publish }))
vi.mock('@/app/editor/preview-actions', () => ({ draftStateAction: async () => 'other', previewSiteAction: vi.fn() }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => null }))
vi.mock('@/app/editor/canvas-site-action', () => ({ canvasSiteAction: async () => null }))
vi.mock('@/app/editor/photo-actions', () => ({ editorPhotosAction: async () => [] }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => ({ ok: true, combinations: [] }) }))
vi.mock('@/app/editor/lifecycle-actions', () => ({
  acquireLockAction: async () => ({ ok: true, acquired: true, holderUserId: 'u', holderName: 'Me', expiresAt: '2099-01-01T00:00:00Z' }),
  releaseLockAction: async () => ({ ok: true }),
  renewLockAction: async () => ({ ok: true }),
  lockStatusAction: async () => ({ ok: true, status: { locked: false } }),
  listPagesAction: async () => ({ ok: true, pages: [] }),
  versionHistoryAction: async () => ({ ok: true, versions: [] }),
}))

withServer(save, publish)

it('finds the texts inside the lists, and the lists inside their entries', () => {
  const all = inLists.flatMap(([type, , places]) => places.map((place) => `${type}.${place}`))
  for (const name of [
    'ComparisonTable.columns.*',
    'ComparisonTable.rows.*.values.*',
    'Purchase.options.*.values.*',
    'Catalog.filterGroups.*.options.*',
    'GlobalTrade.configOptions.*.choices.*',
    'Showcase.tabs.*.bullets.*',
    'Pricing.plan.tiers.*.features.*',
    'Breadcrumb.items.*.link.href',
  ])
    expect(all).toContain(name)
})

wordsOfTheMessage('en')
