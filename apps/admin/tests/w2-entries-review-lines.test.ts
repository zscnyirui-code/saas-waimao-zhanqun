// @vitest-environment happy-dom
// From the review of the lists inside an entry: the only line of a list, cleared, waits with its own entry and no other.
import { describe, expect, it, vi } from 'vitest'
import { settle } from './c3-pr2299-window.ts'
import { type Entry, entriesAt, entryButton, messages, needOne, open, pressOn, withLines, withServer, write } from './w2-entries-hands.ts'
import { at, innerList, leave, lineBox, nameOf, put, refused, setting, stored } from './w2-entries-kit.ts'
import { type Field, fieldsIn } from './w2-limits-kit.ts'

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

// ---------------------------------------------------------------- the last line of a list, cleared

it('finds the inner lists that need a line', () => {
  for (const name of ['ComparisonTable.rows.*.values', 'Purchase.options.*.values']) expect(needOne.map(([one]) => one)).toContain(name)
})

describe.each(needOne)('%s: the only line cleared', (_name, field) => {
  const { def, key } = field
  const start = async (second: string) => {
    const made = withLines(field, ['Own words'])
    const other = [...made.place.slice(0, -2), 1, key]
    const props = put(made.props, other, [second])
    await open(def, props)
    const name = nameOf(await innerList(made.top, ['Own words']))
    const groups = () => [...setting(made.top).querySelectorAll<HTMLElement>('[role="group"], fieldset')].filter((one) => nameOf(one) === name)
    const before = entriesAt(field.list)
    await write(await lineBox(groups()[0] as HTMLElement, 0), '')
    expect(refused(def, stored())).toEqual([])
    return { top: made.top, groups, before }
  }

  it.each(['Own words', 'Other words'])('and its entry deleted: the next one shows its own line (%s), without a message', async (second) => {
    const { top, groups, before } = await start(second)
    await pressOn(() => entryButton(top, 'remove'))
    expect(entriesAt(field.list)).toEqual(before.slice(1))
    expect(groups()).toHaveLength(1)
    expect((await lineBox(groups()[0] as HTMLElement, 0)).value).toBe(second)
    expect(messages(setting(top))).toEqual([])
  })

  it.each(['Own words', 'Other words'])('and its entry moved: the one in its place shows its own line (%s), without a message', async (second) => {
    const { top, groups } = await start(second)
    const [first, next] = entriesAt(field.list)
    await pressOn(() => entryButton(top, 'move-down'))
    expect(entriesAt(field.list)).toEqual([next, first])
    expect((await lineBox(groups()[0] as HTMLElement, 0)).value).toBe(second)
    expect(messages(groups()[0] as HTMLElement)).toEqual([])
    const below = (await lineBox(groups()[1] as HTMLElement, 0)).value
    const kept = (first?.[key] as string[])[0] as string
    expect(messages(setting(top))).toHaveLength(below.trim() === kept.trim() ? 0 : 1)
  })
})

// The same for lists of texts: a cleared line waits where the list needs one, and a cleared cell of a table is stored
describe.each(needOne)('%s: two equal entries, the only line of one cleared', (_name, field) => {
  const { def, key } = field
  const begin = async () => {
    const made = withLines(field, ['Own words'])
    const first = at(made.props, [made.top, 0]) as Entry
    const text = Object.keys(first).find((name) => typeof first[name] === 'string') as string
    const entry = { ...first, [text]: 'Same words' }
    await open(def, put(made.props, [made.top], [structuredClone(entry), structuredClone(entry)]))
    const name = nameOf(await innerList(made.top, ['Own words']))
    const groups = () => [...setting(made.top).querySelectorAll<HTMLElement>('[role="group"], fieldset')].filter((one) => nameOf(one) === name)
    const clear = async (n: number) => write(await lineBox(groups()[n] as HTMLElement, 0), '')
    return { top: made.top, groups, clear }
  }
  /** One entry shows its cleared line, with a message unless it is stored as a blank; the other shows its own line */
  const clearedAt = async (groups: () => HTMLElement[], n: number | null) => {
    const stands = entriesAt(field.list)
    expect(groups()).toHaveLength(stands.length)
    for (const one of stands.keys()) {
      const list = groups()[one] as HTMLElement
      const shown = (await lineBox(list, 0)).value.trim()
      const kept = String((stands[one]?.[key] as string[])[0]).trim()
      expect(shown, `entry ${one + 1}`).toBe(one === n ? '' : 'Own words')
      expect(messages(list), `entry ${one + 1}`).toHaveLength(shown === kept ? 0 : 1)
    }
    expect(refused(def, stored())).toEqual([])
  }

  it.each([0, 1])('and another field of entry %i changed: the line stays cleared there, the other entry shows its own', async (n) => {
    const { top, groups, clear } = await begin()
    await clear(n)
    await clearedAt(groups, n)
    await leave()
    await write(fieldsIn(setting(top)).filter((box) => box.value === 'Same words')[n] as Field, 'Changed')
    await leave()
    await clearedAt(groups, n)
  })

  it.each([0, 1])('and entry %i deleted with it: the other shows its own line, without a message', async (n) => {
    const { top, groups, clear } = await begin()
    await clear(n)
    await pressOn(() => entryButton(top, 'remove', n))
    await settle()
    await clearedAt(groups, null)
  })

  it.each([0, 1])('and the other entry deleted: it stays cleared in entry %i', async (n) => {
    const { top, groups, clear } = await begin()
    await clear(n)
    await pressOn(() => entryButton(top, 'remove', 1 - n))
    await settle()
    await clearedAt(groups, 0)
  })

  it('and moved: the cleared line goes with its entry', async () => {
    const { top, groups, clear } = await begin()
    await clear(0)
    await pressOn(() => entryButton(top, 'move-down'))
    await settle()
    await clearedAt(groups, 1)
  })
})
