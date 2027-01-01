// @vitest-environment happy-dom
// From the review of the lists inside an entry: equal entries do not mix up what waits when one of them is deleted or moved.
import { describe, expect, it, vi } from 'vitest'
import { settle } from './c3-pr2299-window.ts'
import { entriesAt, entryButton, equalNumbers, numbers, pressOn, withServer } from './w2-entries-hands.ts'
import { setting, typeNumber } from './w2-entries-kit.ts'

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

describe.each(numbers)('%s: what waits with equal entries', (...one) => {
  const [, , list, key] = one
  const { begin, box, wait, waiting, free, held } = equalNumbers(one, publish)

  it.each([
    ['the second is deleted with its number', 2, 1, 1, []],
    ['the first is deleted with its number', 2, 0, 0, []],
    ['the second is deleted, the number waits in the first', 2, 0, 1, [0]],
    ['the first is deleted, the number waits in the second', 2, 1, 0, [0]],
    ['the first of three is deleted, the number waits in the last', 3, 2, 0, [1]],
    ['the last of three is deleted, the number waits in the one between', 3, 1, 2, [1]],
    ['the one between is deleted with its number', 3, 1, 1, []],
  ] as const)('%s', async (_what, count, mine, gone, left) => {
    await begin(count)
    await wait(mine)
    await pressOn(() => entryButton(list, 'remove', gone))
    await settle()
    expect(entriesAt(list)).toHaveLength(count - 1)
    waiting(...left)
    if (left.length === 0) await free()
    else await held()
  })

  const arrow = (kind: 'up' | 'down', n: number) => [...setting(list).querySelectorAll(`[data-list-action="move-${kind}"]`)][n]
  it.each([
    ['the first goes down with its number', 2, 0, 'down', 0, 1],
    ['the second goes up with its number', 2, 1, 'up', 1, 0],
    ['the second goes up past the one with the number', 2, 0, 'up', 1, 1],
    ['the last two change places, the number waits in the first', 3, 0, 'down', 1, 0],
  ] as const)('%s', async (_what, count, mine, way, moved, place) => {
    await begin(count)
    await wait(mine)
    await pressOn(() => arrow(way, moved))
    await settle()
    waiting(place)
    await held()
    await typeNumber(box(place), '4')
    await settle()
    expect(entriesAt(list).map((entry) => entry[key])).toEqual(Array.from({ length: count }, (_, n) => (n === place ? 4 : 1)))
  })
})
