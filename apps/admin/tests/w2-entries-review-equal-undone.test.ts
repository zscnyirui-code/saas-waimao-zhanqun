// @vitest-environment happy-dom
// From the review of the lists inside an entry: an undo or a redo takes no number that waits away without a word.
import { describe, expect, it, vi } from 'vitest'
import { sectionName } from '@/editor/section-catalog'
import { settle } from './c3-pr2299-window.ts'
import { AUTOSAVE, announced, entriesAt, equalNumbers, HISTORY, numbers, undo, withServer, write } from './w2-entries-hands.ts'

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
  const [, def, list] = one
  const { WRONG, SAME, text, begin, box, wait, words, waiting, free, held } = equalNumbers(one, publish)

  describe.each([
    ['equal entries', 2],
    ['one entry', 1],
  ] as const)('%s, another field undone', (_what, count) => {
    /** The number still waits, seen and said, or the merchant is told that it is gone */
    const notSilent = async (toldBefore: string) => {
      const told = announced()
      if (box(0).value === WRONG) {
        waiting(0)
        await settle(AUTOSAVE)
        waiting(0)
        await held()
      } else {
        expect(told, 'the number is gone without a word').not.toBe(toldBefore)
        expect(told).toContain(sectionName(def.type, 'en'))
        await free()
      }
    }

    it('the field was changed before the number was typed', async () => {
      await begin(count)
      await settle(HISTORY)
      await write(words(0), 'Changed')
      await settle(HISTORY)
      await wait(0)
      const before = announced()
      await undo('back')
      expect(entriesAt(list)[0]?.[text]).toBe(SAME)
      await notSilent(before)
    })

    it('the field was changed after the number was typed', async () => {
      await begin(count)
      await settle(HISTORY)
      await wait(0)
      await write(words(0), 'Changed')
      const before = announced()
      await undo('back')
      expect(entriesAt(list)[0]?.[text]).toBe(SAME)
      await notSilent(before)
    })

    it('the change was undone, and comes back by redo', async () => {
      await begin(count)
      await settle(HISTORY)
      await write(words(0), 'Changed')
      await undo('back')
      await wait(0)
      const before = announced()
      await undo('forward')
      expect(entriesAt(list)[0]?.[text]).toBe('Changed')
      await notSilent(before)
    })
  })
})
