// @vitest-environment happy-dom
// From the review of the lists inside an entry: equal entries do not mix up what waits when one of them is changed or added, or when
// both wait. Deleting and moving are in w2-entries-review-equal-moved.test.ts, undo is in w2-entries-review-equal-undone.test.ts.
import { describe, expect, it, vi } from 'vitest'
import { settle } from './c3-pr2299-window.ts'
import {
  AUTOSAVE,
  entriesAt,
  entryButton,
  equalNumbers,
  messages,
  numberBoxes,
  numbers,
  open,
  pressOn,
  SAVED,
  status,
  withServer,
  write,
} from './w2-entries-hands.ts'
import { exampleWith, setting, typeNumber } from './w2-entries-kit.ts'
import { defOf, type Field, fieldsIn } from './w2-limits-kit.ts'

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
  const { SAME, text, begin, box, wait, words, waiting, free, held } = equalNumbers(one, publish)

  it.each([
    ['the first', 0, 0],
    ['the second', 1, 1],
    ['the first, with the second changed', 0, 1],
    ['the second, with the first changed', 1, 0],
  ] as const)('a number waits in %s: another field is changed and the number stays there', async (_what, mine, changed) => {
    await begin()
    await wait(mine)
    waiting(mine)
    await write(words(changed), 'Changed')
    await settle()
    expect(entriesAt(list).map((entry) => entry[text])).toEqual(changed === 0 ? ['Changed', SAME] : [SAME, 'Changed'])
    expect(entriesAt(list).map((entry) => entry[key])).toEqual([1, 1])
    waiting(mine)
    await settle(AUTOSAVE)
    waiting(mine)
    await held()
    // put right, it is the number of that entry and of no other
    await typeNumber(box(mine), '4')
    await settle()
    expect(entriesAt(list).map((entry) => entry[key])).toEqual(mine === 0 ? [4, 1] : [1, 4])
    await free()
  })

  it('both wait: each keeps its own when one is changed or deleted', async () => {
    await begin()
    await wait(0)
    await wait(1)
    await write(words(0), 'Changed')
    await settle()
    waiting(0, 1)
    await pressOn(() => entryButton(list, 'remove', 0))
    await settle()
    expect(entriesAt(list).map((entry) => entry[text])).toEqual([SAME])
    waiting(0)
    await held()
  })

  it('an entry that is added does not take the number of an equal one', async () => {
    await begin()
    await wait(1)
    await pressOn(() => entryButton(list, 'add'))
    await settle()
    expect(entriesAt(list)).toHaveLength(3)
    waiting(1)
  })
})

it('two reviews added one after the other: a number that waits in the first stays there when its author is changed', async () => {
  const def = defOf('Catalog')
  await open(def, { ...exampleWith(def, 'reviews', 'rating').props, reviews: [] })
  for (let n = 0; n < 2; n++) await pressOn(() => entryButton('reviews', 'add'))
  const [first, second] = entriesAt('reviews')
  expect(first).toEqual(second)
  await typeNumber(numberBoxes('reviews')[0] as HTMLInputElement, '7')
  // the author is the first text of a review
  await write(fieldsIn(setting('reviews')).find((box) => box.value === first?.authorName) as Field, 'Ann')
  await settle()
  expect(entriesAt('reviews')).toEqual([{ ...first, authorName: 'Ann' }, second])
  expect(numberBoxes('reviews').map((box) => box.value)).toEqual(['7', String(second?.rating)])
  expect(messages(setting('reviews'))).toHaveLength(1)
  expect(status()?.textContent).not.toBe(SAVED.en)
})
