// @vitest-environment happy-dom
// What the review of the lists inside an entry found: a cell of a table keeps its column, an added entry gets a name of its own,
// a number is not called unsaved once it is stored, what is half typed stays with its entry, steps count on, and the way to a
// text that is too long works with another price plan open. Which fields are meant comes from the schemas and the page buyers get.
import { renderBlock } from '@platform/renderer/block-html'
import { ALL_BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fromPuckData } from '@/editor/puck-data'
import { click, closeEditor, loadParts, settle, until } from './c3-pr2299-window.ts'
import { type Def, lists, only, open, press, SAVE, withLines, write } from './w2-entries-hands.ts'
import {
  at,
  branches,
  entryFields,
  exampleWith,
  INNER_LISTS,
  innerList,
  LANGS,
  leave,
  lineBox,
  nameOf,
  offered,
  openRow,
  put,
  refused,
  setting,
  stored,
  typeNumber,
  WITH_ENTRIES,
} from './w2-entries-kit.ts'
import { defOf, type Field, type Json, type Props } from './w2-limits-kit.ts'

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

type Entry = Record<string, unknown>
const entriesAt = (key: string) => (at(stored(), key.split('.')) ?? []) as Entry[]
/** The buttons of the entries themselves: those of the first entry stand first, and the one that adds an entry stands last */
const entryButton = (key: string, kind: 'remove' | 'move-down' | 'add', n = 0) => {
  const all = [...setting(key).querySelectorAll(`[data-list-action="${kind}"]`)]
  return kind === 'add' ? all.at(-1) : all[n]
}
/** Presses a button with the mouse: the field that was written in is left first */
const pressOn = async (button: () => Element | undefined | Promise<Element | undefined>) => {
  await leave()
  await click(await button())
}
/** What a part of the settings tells the merchant about a value */
const messages = (within: Element) =>
  [...within.querySelectorAll('[role="status"], [role="alert"]')].map((one) => (one.textContent ?? '').trim()).filter((words) => words !== '')

const CONTEXT = {
  settings: { defaultLocale: 'en', contact: {}, header: { inquiryButton: { enabled: true, label: {} } } },
  locale: 'en',
  pagesById: new Map(),
  assets: new Map(),
  pictureUrl: (id: string) => `/${id}`,
  publicProductsById: new Map(),
  productSpecRows: () => [],
  certificateNames: () => [],
  siteInquiryHref: () => null,
  attachmentCopy: {},
  basketAddLabel: '',
  chatCopy: { dialogTitle: '', welcomeMessage: '', launcherLabel: '' },
  theme: ALL_BUILTIN_THEMES[0],
  canonicalUrl: '',
  hasPageInquiryForm: false,
  keepInquiryAnchor: true,
  inquiryAnchorAssigned: false,
  lcpAssigned: false,
}
/** The block as buyers get it, once per variant */
const drawn = (def: Def, props: Props): Document[] =>
  [undefined, ...(def.variants ?? [])].map((variant) => {
    const block = { type: def.type, props: { ...props, id: 'block', ...(variant ? { _variant: variant } : {}) } }
    return new DOMParser().parseFromString(renderBlock(block as never, { ...CONTEXT } as never), 'text/html')
  })

// ---------------------------------------------------------------- cells that belong to a column

const CELLS = ['A1', 'B1', 'C1']
/** A list whose texts stand in the cells of a table: the place of a text says what it is about */
const positional = INNER_LISTS.filter((field) => {
  const { props } = withLines(field, CELLS)
  return drawn(field.def, props).some((page) => [...page.querySelectorAll('td')].some((cell) => cell.textContent === 'B1'))
})

it('the values of a comparison are the only inner list whose places are columns', () => {
  expect(positional.map((field) => `${field.def.type}.${field.list}.*.${field.key}`)).toEqual(['ComparisonTable.rows.*.values'])
})

describe.each(positional.map((field) => [field.def.type, field] as const))('%s: a cell keeps its column', (_type, field) => {
  const { def } = field
  const open3 = async (cells: string[], lang: (typeof LANGS)[number] = 'en') => {
    const made = withLines(field, cells)
    const props = put(made.props, ['columns'], ['A', 'B', 'C'])
    await open(def, props, lang)
    return { ...made, props }
  }
  const row = (place: (string | number)[]) => at(stored(), place) as string[]

  it.each(LANGS.flatMap((lang) => [0, 1, 2].map((n) => [n + 1, lang] as const)))(
    'cell %i cleared (%s): the others stay, and it can be filled again',
    async (nr, lang) => {
      const n = nr - 1
      const { props, place, top } = await open3(CELLS, lang)
      const rest = [0, 1, 2].filter((one) => one !== n)
      const [other] = rest as [number]
      // the list is found by a cell that stays
      const list = () => innerList(top, [CELLS[other] as string])
      await write(await lineBox(await list(), n), '')
      const cleared = row(place)
      expect(cleared).toHaveLength(3)
      for (const one of rest) expect(cleared[one]).toBe(CELLS[one])
      expect(refused(def, stored())).toEqual([])
      // either the cell is stored as an empty one, or the merchant is told that it is not
      if (cleared[n]?.trim() !== '') {
        expect(cleared[n]).toBe(CELLS[n])
        expect(messages(await list())).not.toEqual([])
      }
      expect((await lineBox(await list(), n)).value.trim()).toBe('')

      // another cell written meanwhile does not take the empty place
      const last = rest[1] as number
      await write(await lineBox(await list(), last), 'Typed')
      const between = row(place)
      expect(between).toHaveLength(3)
      expect(between[other]).toBe(CELLS[other])
      expect([CELLS[last], 'Typed']).toContain(between[last])
      if (between[last] !== 'Typed') expect(messages(await list())).not.toEqual([])
      expect(refused(def, stored())).toEqual([])

      await write(await lineBox(await list(), n), 'Again')
      const full = [...CELLS]
      full[last] = 'Typed'
      full[n] = 'Again'
      only(def, props, place, full)
      expect(messages(await list())).toEqual([])
    },
  )

  it('an empty cell that is stored stays where it is when another is edited', async () => {
    const { props, place, top } = await open3(['A2', ' ', 'C2'])
    await write(await lineBox(await innerList(top, ['A2', 'C2']), 0), 'A3')
    only(def, props, place, ['A3', ' ', 'C2'])
    await write(await lineBox(await innerList(top, ['A3', 'C2']), 2), 'C3')
    only(def, props, place, ['A3', ' ', 'C3'])
  })

  it('only the delete button takes a place away, and an empty one goes the same way', async () => {
    const { props, place, top } = await open3(CELLS)
    await pressOn(async () => offered(await innerList(top, CELLS), 'remove')[1])
    only(def, props, place, ['A1', 'C1'])
    await closeEditor()
    const empty = await open3(['A2', ' ', 'C2'])
    await pressOn(async () => offered(await innerList(top, ['A2', 'C2']), 'remove')[1])
    only(def, empty.props, place, ['A2', 'C2'])
  })

  it('each text stays under its column on the page', async () => {
    const { place, top } = await open3(CELLS)
    await write(await lineBox(await innerList(top, ['A1', 'C1']), 1), '')
    const [page] = drawn(def, stored())
    const line = page?.querySelectorAll('tbody tr')[place[1] as number]
    expect(line?.querySelectorAll('td')[2]?.textContent).toBe('C1')
  })
})

// ---------------------------------------------------------------- an entry that is added has a name of its own

const MARK = 'zz-mark'
/** Texts a browser or the basket tells entries apart by: an id of the entry, or what lands in an id, a name or the value of a choice */
const identities = WITH_ENTRIES.flatMap((def) =>
  entryFields(def)
    .filter(({ list, key, schema, required }) => {
      const text = branches(schema).find((one: Json) => one.type === 'string' && !one.enum && one.const === undefined)
      if (!text || !required || list.includes('*') || list.includes('.')) return false
      if (text.format === 'uuid') return key === 'id'
      if (text.pattern && !new RegExp(text.pattern).test(MARK)) return false
      const { props, entry } = exampleWith(def, list, key)
      return drawn(def, put(props, [...entry, key], MARK)).some((page) =>
        [...page.querySelectorAll('[id], [name], input[value]')].some((one) => ['id', 'name', 'value'].some((name) => one.getAttribute(name)?.includes(MARK))),
      )
    })
    .map(({ list, key }) => [`${def.type}.${list}.*.${key}`, def, list, key] as const),
)

it('finds the fields that tell entries apart', () => {
  expect(identities.map(([name]) => name).sort()).toEqual(['Catalog.filterGroups.*.key', 'Catalog.items.*.id', 'VariantSelector.options.*.code'])
})

describe.each(identities)('%s', (_name, def, list, key) => {
  const own = () => entriesAt(list).map((entry) => entry[key])
  const start = () => {
    // one entry in every such list of the block, so that nothing is there twice to begin with
    const same = identities.filter(([, one]) => one === def)
    return same.reduce<Props>((props, [, , name]) => put(props, [name], [at(props, [name, 0])]), exampleWith(def, list, key).props)
  }
  const allDifferent = () => {
    expect(new Set(own()).size, JSON.stringify(own())).toBe(own().length)
    expect(refused(def, stored())).toEqual([])
  }

  it('each added entry gets one that is not in the list yet, also after one was deleted', async () => {
    await open(def, start())
    for (let n = 0; n < 3; n++) await pressOn(() => entryButton(list, 'add'))
    expect(entriesAt(list)).toHaveLength(4)
    allDifferent()
    // the first that was added, then the one at the top
    for (const n of [1, 0]) {
      const before = own()
      await pressOn(() => entryButton(list, 'remove', n))
      expect(own()).toEqual(before.filter((_, at) => at !== n))
      await pressOn(() => entryButton(list, 'add'))
      expect(entriesAt(list)).toHaveLength(4)
      allDifferent()
    }
  })

  it('the page has no id twice, and no two entries share a name or a value', async () => {
    await open(def, start())
    for (let n = 0; n < 2; n++) await pressOn(() => entryButton(list, 'add'))
    // every list of choices holds one, so that each entry is drawn with its fields
    const entries = entriesAt(list).map((entry) =>
      Object.fromEntries(Object.entries(entry).map(([name, value]) => [name, Array.isArray(value) ? ['One', 'Two'] : value])),
    )
    for (const page of drawn(def, put(stored(), [list], entries))) {
      const ids = [...page.querySelectorAll('[id]')].map((one) => one.id)
      expect(ids.filter((id, n) => ids.indexOf(id) !== n)).toEqual([])
      const groups = [...page.querySelectorAll('fieldset')].map((group) => [...new Set([...group.querySelectorAll('input')].map((box) => box.name))].join())
      expect(groups.filter((name, n) => groups.indexOf(name) !== n)).toEqual([])
      const choices = [...page.querySelectorAll('input[type="radio"], input[type="checkbox"]')].map(
        (box) => `${(box as HTMLInputElement).name}=${box.getAttribute('value')}`,
      )
      expect(choices.filter((one, n) => choices.indexOf(one) !== n)).toEqual([])
    }
  })
})

// ---------------------------------------------------------------- numbers

const numbers = WITH_ENTRIES.flatMap((def) =>
  entryFields(def)
    .filter(({ list, schema }) => !list.includes('.') && branches(schema).some((one) => one.type === 'integer' || one.type === 'number'))
    .map(({ list, key, schema }) => [`${def.type}.${list}.*.${key}`, def, list, key, schema as Json & { maximum?: number }] as const),
)
const numberBoxes = (key: string) => [...setting(key).querySelectorAll<HTMLInputElement>('input[type="number"]')]

describe.each(numbers)('%s', (_name, def, list, key, schema) => {
  const two = (first: number, second: number) => {
    const { props, entry } = exampleWith(def, list, key)
    const one = at(props, entry) as Entry
    const text = Object.keys(one).find((name) => typeof one[name] === 'string' && name !== key) as string
    return {
      text,
      props: {
        ...props,
        [list]: [
          { ...structuredClone(one), [text]: 'First', [key]: first },
          { ...structuredClone(one), [text]: 'Second', [key]: second },
        ],
      },
    }
  }

  it.each(LANGS)('a number in another spelling is stored, and nothing says that it is not (%s)', async (lang) => {
    const { props } = two(2, 2)
    await open(def, props, lang)
    const faults: string[] = []
    for (const words of ['05', '3.0', '+4', '1e0', ...((schema.maximum ?? 0) >= 10 ? ['1e1'] : [])]) {
      await typeNumber(numberBoxes(list)[0] as HTMLInputElement, '2')
      await typeNumber(numberBoxes(list)[0] as HTMLInputElement, words)
      const now = at(stored(), [list, 0, key])
      if (now !== Number(words)) faults.push(`${words}: ${String(now)} is stored`)
      if (messages(setting(list)).length > 0) faults.push(`${words}: ${now} is stored, and it says ${messages(setting(list)).join()}`)
      expect(refused(def, stored())).toEqual([])
    }
    expect(faults).toEqual([])
  })

  it('what is no number for this field is not stored, and the field says so until it is put right', async () => {
    const { props } = two(2, 2)
    await open(def, props)
    for (const words of ['', '0', '1.5', String((schema.maximum ?? 99) + 1)]) {
      await typeNumber(numberBoxes(list)[0] as HTMLInputElement, words)
      only(def, props, [list, 0, key], 2)
      expect(messages(setting(list)), words).toHaveLength(1)
      await typeNumber(numberBoxes(list)[0] as HTMLInputElement, '2')
      expect(messages(setting(list)), words).toEqual([])
    }
  })

  describe.each([
    ['the same number', 3, 3],
    ['another number', 3, 4],
  ] as const)('the next entry has %s', (_what, first, second) => {
    it('emptied and deleted: the next entry shows its own, without a message', async () => {
      const { props, text } = two(first, second)
      await open(def, props)
      await typeNumber(numberBoxes(list)[0] as HTMLInputElement, '')
      expect(messages(setting(list))).toHaveLength(1)
      await pressOn(() => entryButton(list, 'remove'))
      expect(entriesAt(list).map((entry) => [entry[text], entry[key]])).toEqual([['Second', second]])
      expect(numberBoxes(list).map((box) => box.value)).toEqual([String(second)])
      expect(messages(setting(list))).toEqual([])
    })

    it('emptied and moved: the entry in its place shows its own, and a message stands only by a number that is not stored', async () => {
      const { props, text } = two(first, second)
      await open(def, props)
      await typeNumber(numberBoxes(list)[0] as HTMLInputElement, '')
      await pressOn(() => entryButton(list, 'move-down'))
      expect(entriesAt(list).map((entry) => [entry[text], entry[key]])).toEqual([
        ['Second', second],
        ['First', first],
      ])
      const [above, below] = numberBoxes(list).map((box) => box.value)
      expect(above).toBe(String(second))
      expect(['', String(first)]).toContain(below)
      expect(messages(setting(list))).toHaveLength(below === '' ? 1 : 0)
    })
  })
})

// ---------------------------------------------------------------- the last line of a list, cleared

const needOne = lists.filter(([, { schema }]) => branches(schema).some((one) => (one.minItems ?? 0) > 0))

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

// ---------------------------------------------------------------- steps count on

describe('OemProcess', () => {
  const def = defOf('OemProcess')
  const most = (entryFields(def).find(({ key }) => key === 'stepNumber')?.schema as { maximum: number }).maximum
  const steps = (...all: number[]) => ({
    ...(def.defaults as Props),
    steps: all.map((stepNumber) => ({ stepNumber, title: `Step ${stepNumber}`, description: 'Words' })),
  })
  const now = () => entriesAt('steps').map((entry) => entry.stepNumber)

  it.each([
    ['the first is deleted', async () => pressOn(() => entryButton('steps', 'remove', 0)), [2, 3, 4]],
    ['the middle one is deleted', async () => pressOn(() => entryButton('steps', 'remove', 1)), [1, 3, 4]],
    ['the last is deleted', async () => pressOn(() => entryButton('steps', 'remove', 2)), [1, 2, 3]],
    ['one is moved', async () => pressOn(() => entryButton('steps', 'move-down', 0)), [2, 1, 3, 4]],
    ['the last is moved', async () => pressOn(() => entryButton('steps', 'move-down', 1)), [1, 3, 2, 4]],
  ] as const)('a new step gets the highest number and one more after %s', async (_what, act, after) => {
    await open(def, steps(1, 2, 3))
    await act()
    await pressOn(() => entryButton('steps', 'add'))
    expect(now()).toEqual(after)
    expect(refused(def, stored())).toEqual([])
  })

  it('never more than the field takes', async () => {
    await open(def, steps(1, most - 1))
    for (const _ of [1, 2]) await pressOn(() => entryButton('steps', 'add'))
    expect(now()).toEqual([1, most - 1, most, most])
    expect(refused(def, stored())).toEqual([])
  })
})

it('a new review does not count on from the ratings of the others', async () => {
  const def = defOf('Catalog')
  const { props, entry } = exampleWith(def, 'reviews', 'rating')
  const review = at(props, entry) as Entry
  await open(def, { ...props, reviews: [4, 2].map((rating) => ({ ...structuredClone(review), rating })) })
  await pressOn(() => entryButton('reviews', 'add'))
  expect(entriesAt('reviews')).toHaveLength(3)
  expect(entriesAt('reviews')[2]?.rating).not.toBe(5)
})

// ---------------------------------------------------------------- the way to a text in another price plan

describe('Pricing: the button of the message reaches the text with another plan open', () => {
  const def = defOf('Pricing')
  const LONG = { name: 'n'.repeat(45), line: 'v'.repeat(90) }
  const plans = () =>
    [...setting('plan').querySelectorAll('[data-dnd-container] > div')].filter((row) => !row.parentElement?.closest('[data-dnd-container] > div'))

  it.each([
    ['a line of the second plan, the first open', 0, 1, 'line', false],
    ['a line of the third plan, the first open with one of its lines', 0, 2, 'line', true],
    ['a line of the third plan, the second open', 1, 2, 'line', false],
    ['a line of the first plan, the second open', 1, 0, 'line', false],
    ['the name of the second plan, the first open', 0, 1, 'name', false],
  ] as const)('%s', async (_what, opened, target, what, alsoLine) => {
    const tiers = ['One', 'Two', 'Three'].map((name) => ({ name, features: ['a', 'b', 'c'].map((line) => `${name} ${line}`) }))
    const plan = put({ kind: 'tiers', tiers }, ['tiers', target, ...(what === 'name' ? ['name'] : ['features', 1])], LONG[what])
    await open(def, { ...(def.defaults as Props), plan })
    await openRow(plans()[opened] as Element)
    await settle()
    if (alsoLine) await openRow(plans()[opened]?.querySelector('[data-dnd-container] > div') as Element)
    await press(SAVE.en)
    await settle(200)
    const told = document.querySelector('[data-save-problem]')
    expect(told).not.toBeNull()
    await click(told?.querySelector('button'))
    await until(() => (document.activeElement as Field).value === LONG[what], 'the way to the text', 2_000)
    await write(document.activeElement as Field, 'Short')
    expect(at(stored(), ['plan', 'tiers', target, ...(what === 'name' ? ['name'] : ['features', 1])])).toBe('Short')
    await press(SAVE.en)
    await settle(200)
    expect(document.querySelector('[data-save-problem]')).toBeNull()
  })
})
