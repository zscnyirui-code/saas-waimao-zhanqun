// @vitest-environment happy-dom
// A list or a link inside an entry of a list, used by a merchant in the real easy editor: changed, added to, cut back, moved,
// undone; at its limits; missing, odd or already damaged. Every inner list and link of the registry is covered, read from the
// schemas. The save is the real check of a save (`fromPuckData`) without a database; w2-entries-real-flow.test.ts has the database.
// For the implementer: an inner list is role="group" (or a fieldset) with a plain name; its lines, add and remove are those of the
// existing list editor. The name of a field is the one the message of a refused save uses (`propLabel`).
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fromPuckData } from '@/editor/puck-data'
import { sectionName } from '@/editor/section-catalog'
import { click, closeEditor, content, loadParts, select, settle, until } from './c3-pr2299-window.ts'
import { HISTORY, LINES, lists, only, open, press, SAVE, toldInChinese, undo, withLines, write } from './w2-entries-hands.ts'
import {
  branches,
  FACT,
  FACT_WORDS,
  innerList,
  LANGS,
  lineBox,
  moveLine,
  nameOf,
  offered,
  readable,
  refused,
  setting,
  stored,
  tryEveryControl,
} from './w2-entries-kit.ts'
import { cursor, defOf, type Field, insert, type Props, paste, seen } from './w2-limits-kit.ts'

const { save } = vi.hoisted(() => ({ save: vi.fn() }))
// two of the thirty starter photos: each picture of each entry draws them all again after every key
vi.mock('@platform/renderer/example-content', async (original) => {
  const real = await original<typeof import('@platform/renderer/example-content')>()
  return { ...real, STARTER_CC0_MEDIA: real.STARTER_CC0_MEDIA.slice(0, 2) }
})
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: save, previewAction: vi.fn(), publishAction: vi.fn() }))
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

beforeAll(loadParts, 60_000)
beforeEach(() => {
  let version = 7
  save.mockReset().mockImplementation(async (_page: string, _locale: string, _base: number, data: unknown) => {
    const answer = fromPuckData(JSON.parse(JSON.stringify(data)), FULL_BLOCK_REGISTRY)
    return answer.ok ? { ok: true, draftVersion: ++version } : answer
  })
  vi.stubGlobal('fetch', async () => Response.json({ siteId: 's', themeId: 'lighting-industrial', overrides: {}, updatedAt: 't', canEdit: true }))
})
afterEach(async () => {
  await closeEditor()
  vi.unstubAllGlobals()
})

it('finds the inner lists that were hit', () => {
  const names = lists.map(([name]) => name)
  for (const name of [
    'ComparisonTable.rows.*.values',
    'Purchase.options.*.values',
    'Catalog.filterGroups.*.options',
    'GlobalTrade.configOptions.*.choices',
    'Showcase.tabs.*.bullets',
  ])
    expect(names).toContain(name)
})

// ---------------------------------------------------------------- lists

describe.each(lists)('%s', (_name, field) => {
  const { def, schema, key } = field
  const limits = branches(schema).find((one) => one.items) as {
    minItems?: number
    maxItems: number
    items: { maxLength?: number; anyOf?: { maxLength?: number }[] }
  }
  const min = limits.minItems ?? 0
  const limit = (limits.items.maxLength ?? limits.items.anyOf?.find((one) => one.maxLength)?.maxLength) as number

  it('a line is changed, undone, redone, added, removed and moved, and nothing else changes', async () => {
    const { props, place, top } = withLines(field, LINES)
    await open(def, props)
    await settle(HISTORY)
    const list = () => innerList(top, LINES.slice(0, 1))
    await write(await lineBox(await innerList(top, LINES), 1), 'Words typed')
    only(def, props, place, ['Line A', 'Words typed', 'Line C'])
    expect((await lineBox(await list(), 1)).value).toBe('Words typed')
    await undo('back')
    only(def, props, place, LINES)
    await innerList(top, LINES)
    await undo('forward')
    only(def, props, place, ['Line A', 'Words typed', 'Line C'])
    await innerList(top, ['Words typed', 'Line C'])

    await click(offered(await list(), 'add').at(-1))
    expect(refused(def, stored())).toEqual([])
    await write(await lineBox(await list(), 3), 'New line')
    only(def, props, place, ['Line A', 'Words typed', 'Line C', 'New line'])

    await click(offered(await list(), 'remove')[1])
    only(def, props, place, ['Line A', 'Line C', 'New line'])

    await moveLine(await list(), 0, 1)
    only(def, props, place, ['Line C', 'Line A', 'New line'])
  })

  it(`holds ${min} to ${limits.maxItems} lines`, async () => {
    const many = Array.from({ length: limits.maxItems }, (_, n) => `Nr ${n}`)
    const { props, place, top } = withLines(field, many)
    await open(def, props)
    expect(offered(await innerList(top, many), 'add')).toEqual([])
    expect(offered(await innerList(top, many), 'remove').length).toBe(limits.maxItems)
    await closeEditor()

    const few = withLines(field, ['Only 1'])
    await open(def, few.props)
    const remove = offered(await innerList(top, ['Only 1']), 'remove')
    if (min === 1) expect(remove).toEqual([])
    else {
      await click(remove[0])
      only(def, few.props, place, [])
    }
    expect(offered(await innerList(top, ['Other 1']), 'remove')).toHaveLength(2)
  })

  it('a line takes what the schema takes: the count shows, a paste is cut in words', async () => {
    const { props, place, top } = withLines(field, LINES)
    await open(def, props)
    const box = () => innerList(top, ['Line B']).then((list) => lineBox(list, 0))
    await write(await box(), 'x'.repeat(limit))
    await cursor(await box(), 'end')
    await insert(await box(), 'y')
    only(def, props, [...place, 0], 'x'.repeat(limit))
    expect(seen('[data-text-count]', setting(top))).toContain(`${limit}/${limit}`)
    await cursor(await box(), 'all')
    await paste(await box(), 'z'.repeat(limit + 5))
    only(def, props, [...place, 0], 'z'.repeat(limit))
    expect(seen('[role="status"]', setting(top)).some((said) => said.includes(String(limit)))).toBe(true)
  })

  it('a text, nothing, null, odd lines or an object in place of the list: shown, left alone, and put right by the merchant', { timeout: 60_000 }, async () => {
    const odd = ['Old words', undefined, null, ['Old words', 7, null], { a: 'Old words' }]
    const all = odd.map((lines) => withLines(field, lines).props)
    const { place, top } = withLines(field, [])
    await open(def, all)
    const before = JSON.stringify(content())
    for (const [n, lines] of odd.entries()) {
      await select(n)
      const said = await readable(top)
      if (JSON.stringify(lines)?.includes('Old words')) expect(said).toContain('Old words')
    }
    await settle(300)
    expect(JSON.stringify(content())).toBe(before)
    for (const n of odd.keys()) {
      await select(n)
      const name = nameOf(await innerList(top, ['Other 1']))
      const list = () => [...setting(top).querySelectorAll<HTMLElement>('[role="group"], fieldset')].find((one) => nameOf(one) === name) as HTMLElement
      const other = await innerList(top, ['Other 1'])
      expect(list().compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING, 'its own list, above the other').toBeTruthy()
      // one line that is right, the others go
      if (list().querySelectorAll('[data-dnd-container] > div').length === 0) await click(offered(list(), 'add').at(-1))
      await write(await lineBox(list(), 0), 'Right again')
      for (let left = 2; left > 0; left--) {
        const spare = offered(list(), 'remove')[1]
        if (spare) await click(spare)
      }
      only(def, all[n] as Props, place, ['Right again'], n)
    }
    await press('Save draft')
    await settle(200)
    expect(await save.mock.results.at(-1)?.value).toMatchObject({ ok: true })
  })

  it('a line that is too long stops the save: the message names the section and the field, and leads there', async () => {
    const long = 'v'.repeat(limit + 3)
    const { props, top } = withLines(field, ['Line A', long])
    await open(def, props)
    const name = nameOf(await innerList(top, ['Line A']))
    await select(null)
    await press(SAVE.en)
    await settle(200)
    const told = document.querySelector('[data-save-problem]')
    expect(told?.textContent).toContain(sectionName(def.type, 'en'))
    expect(told?.textContent).toContain(name)
    expect(told?.textContent).not.toMatch(new RegExp(`\\b${key}\\b`))
    await click(told?.querySelector('button'))
    await until(() => (document.activeElement as Field).value === long, 'the way to the text', 1_500)
    await write(document.activeElement as Field, 'Short')
    await press(SAVE.en)
    await settle(200)
    expect(document.querySelector('[data-save-problem]')).toBeNull()
    expect(JSON.stringify(save.mock.lastCall?.[3])).toContain('"Short"')
  })
})

it('zh-CN: a line that is too long is named as the panel names its list', { timeout: 60_000 }, async () => {
  const all = lists.map(([, field]) => [field, withLines(field, ['Line A', 'v'.repeat(200)]).props, withLines(field, LINES).props] as const)
  await toldInChinese(all, async (told, field, n) => {
    await select(n)
    const name = nameOf(await innerList(String(field.list), ['Line A']))
    expect(name).toMatch(/\p{Script=Han}/u)
    expect(told).toContain(name)
  })
})

it('ComparisonTable: a row may have fewer or more values than there are columns, as the schema and the page take it; none is added or cut unasked', async () => {
  const def = defOf('ComparisonTable')
  const row = (values: string[]) => ({ feature: 'Power', values })
  const props = { ...(def.defaults as Props), columns: ['One', 'Two'], rows: [row(['Line A']), row(['a', 'b', 'c'])] }
  expect(refused(def, props)).toEqual([])
  await open(def, props)
  await write(await lineBox(await innerList('rows', ['Line A']), 0), '150 W')
  only(def, props, ['rows', 0, 'values'], ['150 W'])
})

it('ComparisonTable: values with a confirmed fact are shown with its words, and the fact stays', async () => {
  const def = defOf('ComparisonTable')
  const entry = () => ({ feature: 'Power', values: ['Plain words', { $fact: FACT }] })
  await open(def, { ...(def.defaults as Props), rows: [entry(), entry()] })
  const before = JSON.stringify(stored())
  const said = await readable('rows')
  for (const one of ['Plain words', FACT_WORDS]) expect(said).toContain(one)
  expect(JSON.stringify(stored())).toBe(before)
  const walk = await tryEveryControl(def, 'rows')
  expect(walk.faults).toEqual([])
  expect([...walk.reached]).toEqual(['rows.*.feature'])
})

it.each(LANGS)('CaseStudies: the results of a case are a summary to read, with their words and facts, and nothing in it can be changed (%s)', async (lang) => {
  const def = defOf('CaseStudies')
  const results = [
    { label: 'Saved energy', value: { $fact: FACT } },
    { label: 'Lamps hung', value: { $fact: FACT } },
  ]
  const entry = (title: string, more: object[]) => ({ title, summary: 'New lamps', results: more })
  await open(def, { ...(def.defaults as Props), items: [entry('Hall', results), entry('Yard', [])] }, lang)
  const before = JSON.stringify(stored())
  const said = setting('items').textContent ?? ''
  for (const words of ['Saved energy', 'Lamps hung']) expect(said).toContain(words)
  expect(said.split(FACT_WORDS)).toHaveLength(3)
  expect(JSON.stringify(stored())).toBe(before)

  // the words stand in no field, and nothing but the two cases themselves can be added, moved or taken away
  const within = setting('items')
  expect([...within.querySelectorAll<HTMLInputElement>('input, textarea')].filter((box) => /Saved energy|Lamps hung/.test(box.value))).toEqual([])
  expect(offered(within, 'remove')).toHaveLength(2)
  expect(offered(within, 'add')).toHaveLength(1)
  const walk = await tryEveryControl(def, 'items')
  expect(walk.faults).toEqual([])
  expect([...walk.reached].filter((place) => place.includes('results'))).toEqual([])
  expect(walk.reached).toContain('items.*.title')
})
