// @vitest-environment happy-dom
// What the review of the lists inside an entry found: a cell of a table keeps its column, an added entry gets a name of its own,
// a number is not called unsaved once it is stored, what is half typed stays with its entry, steps count on, and the way to a
// text that is too long works with another price plan open. Its message uses the words of the settings, and nothing says "saved" while
// a number is not. Which fields are meant comes from the schemas and the page buyers get.
import { renderBlock } from '@platform/renderer/block-html'
import { ALL_BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import windowEn from '@/app/editor/window-messages/en.json'
import windowZh from '@/app/editor/window-messages/zh-CN.json'
import { fromPuckData } from '@/editor/puck-data'
import { sectionName } from '@/editor/section-catalog'
import { click, closeEditor, dispatch, editorWindow, loadParts, openEditor, ROOT_ZONE, select, settle, until } from './c3-pr2299-window.ts'
import { type Def, HISTORY, lists, only, open, press, SAVE, undo, withLines, write } from './w2-entries-hands.ts'
import {
  at,
  branches,
  entryFields,
  exampleWith,
  filled,
  groupsAround,
  INNER_LISTS,
  innerList,
  LANGS,
  leave,
  lineBox,
  nameOf,
  offered,
  openRow,
  type Path,
  pageOf,
  put,
  refused,
  restore,
  setting,
  stored,
  typeNumber,
  WITH_ENTRIES,
} from './w2-entries-kit.ts'
import { defOf, type Field, fieldsIn, type Json, jsonOf, type Lang, limitAt, type Props, textsOf } from './w2-limits-kit.ts'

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

beforeAll(loadParts, 60_000)
beforeEach(() => {
  let version = 7
  publish.mockReset().mockResolvedValue({ ok: true, version: 3, releaseId: 'r', status: 'LIVE', storagePrefix: null, hostname: 'lamps.example.com' })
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

// ---------------------------------------------------------------- the message of a refused save speaks as the settings do

const TOLD = { en: windowEn.tooLongOne, 'zh-CN': windowZh.tooLongOne } as const
/** The name of the field in the message, without the sentence around it */
const fieldTold = (lang: Lang): string => {
  const said = document.querySelector('[data-save-problem] p')?.textContent ?? ''
  const pattern = TOLD[lang]
    .replace(/[.*+?^$()|[\]\\]/g, '\\$&')
    .replace('{field}', '(?<field>.+)')
    .replace('{section}', '.+')
  return new RegExp(pattern).exec(said)?.groups?.field ?? ''
}
/** Names in a path with no number between them, and the same parts of the message */
const keyRuns = (place: string) => place.split(/\.\*(?:\.|$)/).filter((part) => part !== '')
const wordRuns = (told: string) => told.split(/\s*\d+\s*/).filter((part) => part !== '')
/** Keys of the code that the message shows. A word such as `rows` may stand in a name ("Table rows") but not for one. */
const keysShown = (place: string, told: string): string[] => {
  const runs = keyRuns(place)
  return wordRuns(told.replaceAll('Table rows', 'Table')).flatMap((words, n) => {
    const keys = (runs[n] ?? '').split('.')
    return keys.filter((key, at) => {
      if (/[A-Z]/.test(key)) return new RegExp(`\\b${key}\\b`).test(words)
      if (keys.length === 1) return words.trim() === key
      return words.split(/\s+/).some((word) => word === key) && (at === 0 ? words.startsWith(key) : at === keys.length - 1 ? words.endsWith(key) : true)
    })
  })
}

/** Every text with a limit that stands in a list, at any depth, by block */
const inLists = FULL_BLOCK_REGISTRY.list().flatMap((def) => {
  const places = textsOf(def).filter((place) => place.split('.').includes('*') && limitAt(jsonOf(def.props), place.split('.')) !== undefined)
  return places.length > 0 ? [[def.type, def, places] as const] : []
})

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

describe.each(LANGS)('the message of a refused save, %s', (lang) => {
  it.each(inLists)('%s: names a text in a list with the words of the settings, and shows no key', { timeout: 120_000 }, async (_type, def, places) => {
    const faults: string[] = []
    const keys = new Set(places.flatMap((place) => place.split('.')))
    let opened = false
    for (const place of places) {
      const path: Path = place.split('.').map((key) => (key === '*' ? 0 : key))
      const good = filled(def).find((props) => typeof at(props, path) === 'string')
      if (!good) throw new Error(`no example of ${def.type}.${place}`)
      const long = 'v'.repeat((limitAt(jsonOf(def.props), place.split('.')) as number) + 3)
      const props = put(good, path, long)
      if (opened) await restore({ ...props, id: 's0' })
      else await open(def, props, lang)
      opened = true
      await press(SAVE[lang])
      await settle(50)
      const told = fieldTold(lang)
      const fault = (what: string) => faults.push(`${place} is called “${told}”: ${what}`)
      if (told === '') {
        fault('the message names no field')
        continue
      }
      if (lang === 'zh-CN') for (const words of wordRuns(told)) if (!/\p{Script=Han}|URL|Logo/u.test(words)) fault(`${words} is not Chinese`)

      // what the settings call the box, and the lists and links around it
      const box = () => fieldsIn(setting(String(path[0]))).find((one) => one.value === long)
      for (let tries = 0; tries < 2 && !box(); tries++) {
        const rows = setting(String(path[0])).querySelectorAll('[data-dnd-container] > div')
        if (rows[tries]) await openRow(rows[tries] as Element)
      }
      const shown = box()
      const line = place.endsWith('*')
      const names = (shown ? [...(line ? [] : [nameOf(shown)]), ...groupsAround(shown).map(nameOf)] : [])
        .map((name) => name.replace(/\s*\(.*\)$/, ''))
        .filter((name) => name !== '' && !keys.has(name))
      for (const name of names) if (!told.toLowerCase().includes(name.toLowerCase())) fault(`the settings say ${name}`)
      // a name of the settings may hold a word that is also a key
      const others = names.reduce((rest, name) => rest.replaceAll(name, '-'), told)
      for (const key of keysShown(place, others)) fault(`shows the key ${key}`)
    }
    expect(faults).toEqual([])
  })
})

// ---------------------------------------------------------------- nothing says "saved" while a number is not

/** The autosave waits two seconds */
const AUTOSAVE = 2_300
const status = () => document.querySelector('[data-autosave-status]')
const SAVED = { en: windowEn.saved, 'zh-CN': windowZh.saved } as const
const warnsOnLeaving = () => {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}
const publishNow = async () => {
  await leave()
  await click(editorWindow().querySelector('[data-prominent-cta="publish"]'))
  await settle(400)
}
/** What the bar and the messages say, not the settings */
const announced = () => [...document.querySelectorAll('[data-publish-line], [data-sonner-toast]')].map((one) => one.textContent ?? '').join('\n')

describe.each(numbers)('%s: a number that is not stored', (_name, def, list, key, schema) => {
  const TOO_MUCH = String((schema.maximum ?? 99) + 5)
  const first = { type: 'Heading', props: { ...structuredClone(defOf('Heading').defaults as object), text: 'Lamps', id: 'top' } }
  const onLeave = vi.fn()
  const begin = async (lang: Lang = 'en', numbersThere = [2, 3]) => {
    onLeave.mockReset()
    const { props, entry } = exampleWith(def, list, key)
    const one = at(props, entry) as Entry
    const made = { ...props, [list]: numbersThere.map((number) => ({ ...structuredClone(one), [key]: number })) }
    const page = pageOf(def, made)
    await openEditor({ page: { ...page, content: [first, ...page.content] }, locale: lang, props: { uiLocale: lang, onLeaveEditor: onLeave } })
    await select(1)
    expect(status()?.textContent).toBe(SAVED[lang])
  }
  const typed = async (text: string, n = 0) => {
    await typeNumber(numberBoxes(list)[n] as HTMLInputElement, text)
    await settle()
  }
  const now = () => ((at(stored(1), [list]) ?? []) as Entry[]).map((entry) => entry[key])
  const waits = (lang: Lang = 'en') => {
    expect(status()?.textContent).not.toBe(SAVED[lang])
    expect(status()?.getAttribute('data-autosave-status')).toBe('problem')
  }
  const normal = (lang: Lang = 'en') => {
    expect(status()?.textContent).toBe(SAVED[lang])
    expect(status()?.getAttribute('data-autosave-status')).toBe('saved')
    expect(warnsOnLeaving()).toBe(false)
  }

  it.each(LANGS.flatMap((lang) => [TOO_MUCH, '0', ''].map((text) => [text, lang] as const)))(
    '"%s": the header does not say that the draft is saved (%s)',
    async (text, lang) => {
      await begin(lang)
      await typed(text)
      expect(now()).toEqual([2, 3])
      expect(messages(setting(list))).toHaveLength(1)
      waits(lang)
      // the number that was there: nothing is left to save
      await typed('2')
      normal(lang)
    },
  )

  it('stays so after a save, by hand or by itself', async () => {
    await begin()
    await typed(TOO_MUCH)
    await leave()
    await press(SAVE.en)
    await settle(200)
    waits()
    await dispatch({
      type: 'replace',
      destinationIndex: 0,
      destinationZone: ROOT_ZONE,
      data: { ...first, props: { ...first.props, text: 'Lamps for streets' } },
    })
    await settle(AUTOSAVE)
    expect(JSON.stringify(save.mock.lastCall?.[3])).toContain('Lamps for streets')
    expect(numberBoxes(list)[0]?.value).toBe(TOO_MUCH)
    waits()
  })

  it('stops Publish with the name of its section, and leaving asks first', async () => {
    await begin()
    await typed(TOO_MUCH)
    expect(warnsOnLeaving()).toBe(true)
    await publishNow()
    expect(publish).not.toHaveBeenCalled()
    expect(announced()).toContain(sectionName(def.type, 'en'))
    await click(editorWindow().querySelector('[data-editor-close]'))
    await settle()
    expect(onLeave).not.toHaveBeenCalled()
    expect(document.querySelector('[role="alertdialog"], [role="dialog"]')).not.toBeNull()
  })

  it.each([
    ['a valid number', async () => typed('4'), [4, 3]],
    ['its entry was deleted', async () => pressOn(() => entryButton(list, 'remove')), [3]],
  ] as const)('after %s the page is saved, published and left as ever', async (_what, putRight, after) => {
    await begin()
    await typed(TOO_MUCH)
    waits()
    await putRight()
    await settle(AUTOSAVE)
    expect(now()).toEqual(after)
    expect(messages(setting(list))).toEqual([])
    normal()
    await publishNow()
    await until(() => document.querySelector('[data-publish-line="live"]') !== null, 'publishing')
    expect(publish).toHaveBeenCalledTimes(1)
    const sent = publish.mock.calls[0]?.[0].content[1].props[list] as Entry[]
    expect(sent.map((entry) => entry[key])).toEqual(after)
    await click(editorWindow().querySelector('[data-editor-close]'))
    await until(() => onLeave.mock.calls.length > 0, 'leaving')
  })

  it('two of them: the header waits until both are put right', async () => {
    await begin()
    await typed(TOO_MUCH, 0)
    await typed(TOO_MUCH, 1)
    await typed('2', 0)
    waits()
    await typed('3', 1)
    normal()
  })

  it('nothing waits for a section that was deleted', async () => {
    await begin()
    await typed(TOO_MUCH)
    waits()
    await leave()
    await dispatch({ type: 'remove', index: 1, zone: ROOT_ZONE })
    await settle(AUTOSAVE)
    normal()
  })

  it.each([
    [
      'its section was closed and opened again',
      async () => {
        await select(0)
        const closed = status()?.getAttribute('data-autosave-status')
        await select(1)
        return closed
      },
    ],
    [
      'its entry was moved',
      async () => {
        await pressOn(() => entryButton(list, 'move-down'))
        await settle(AUTOSAVE)
        return status()?.getAttribute('data-autosave-status')
      },
    ],
  ])('the header and the boxes agree after %s', async (_what, act) => {
    await begin()
    await typed(TOO_MUCH)
    waits()
    await leave()
    const said = await act()
    const shown = numberBoxes(list).map((box) => box.value)
    const open = shown.some((text, n) => text !== String(now()[n]))
    expect(said).toBe(open ? 'problem' : 'saved')
    expect(messages(setting(list))).toHaveLength(open ? 1 : 0)
    if (open) waits()
    else normal()
  })
})

// ---------------------------------------------------------------- equal entries do not mix up what waits

describe.each(numbers)('%s: what waits with equal entries', (_name, def, list, key, schema) => {
  const WRONG = String(Math.max(7, (schema.maximum ?? 0) + 2))
  const SAME = 'Same words'
  const example = exampleWith(def, list, key)
  const text = Object.entries(at(example.props, example.entry) as Entry).find(([name, value]) => typeof value === 'string' && name !== key)?.[0] as string
  const begin = async (count = 2) => {
    const entry = { ...(at(example.props, example.entry) as Entry), [text]: SAME, [key]: 1 }
    await open(def, { ...example.props, [list]: Array.from({ length: count }, () => structuredClone(entry)) })
  }
  const box = (n: number) => numberBoxes(list)[n] as HTMLInputElement
  const wait = async (n: number) => {
    await typeNumber(box(n), WRONG)
    await settle()
  }
  /** The text boxes of that field, one for each entry */
  const words = (n: number) => fieldsIn(partOf(n)).find((one) => [SAME, 'Changed'].includes(one.value)) as Field
  /** The entry of a number: the largest part of the settings with no other number in it */
  const partOf = (n: number): HTMLElement => {
    let part: HTMLElement = box(n)
    const top = setting(list)
    while (part.parentElement && part.parentElement !== top && part.parentElement.querySelectorAll('input[type="number"]').length === 1)
      part = part.parentElement
    return part
  }
  /** Which boxes wait: each shows what was typed with a message, every other one the number of its entry without one */
  const waiting = (...which: number[]) => {
    const stands = entriesAt(list)
    expect(numberBoxes(list).map((one) => one.value)).toEqual(stands.map((entry, n) => (which.includes(n) ? WRONG : String(entry[key]))))
    for (const n of stands.keys()) expect(messages(partOf(n)), `entry ${n + 1}`).toHaveLength(which.includes(n) ? 1 : 0)
    if (which.length > 0) {
      expect(status()?.textContent).not.toBe(SAVED.en)
      expect(warnsOnLeaving()).toBe(true)
    }
  }
  const free = async () => {
    waiting()
    await settle(AUTOSAVE)
    expect(status()?.textContent).toBe(SAVED.en)
    expect(warnsOnLeaving()).toBe(false)
    await publishNow()
    await until(() => publish.mock.calls.length > 0, 'publishing')
  }
  const held = async () => {
    await publishNow()
    expect(publish).not.toHaveBeenCalled()
  }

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
