// @vitest-environment happy-dom
// A list or a link inside an entry of a list, used by a merchant in the real easy editor: changed, added to, cut back, moved,
// undone; at its limits; missing, odd or already damaged. Every inner list and link of the registry is covered, read from the
// schemas. The save is the real check of a save (`fromPuckData`) without a database; w2-entries-real-flow.test.ts has the database.
// For the implementer: an inner list is role="group" (or a fieldset) with a plain name; its lines, add and remove are those of the
// existing list editor. The name of a field is the one the message of a refused save uses (`propLabel`).
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fromPuckData } from '@/editor/puck-data'
import { sectionName } from '@/editor/section-catalog'
import { click, closeEditor, loadParts, openEditor, select, settle, store } from './c3-pr2299-window.ts'
import {
  at,
  branches,
  choose,
  exampleWith,
  FACT,
  FACT_WORDS,
  INNER_LINKS,
  INNER_LISTS,
  innerList,
  LANGS,
  leave,
  lineBox,
  linkKinds,
  moveLine,
  nameOf,
  offered,
  type Path,
  pageOf,
  put,
  readable,
  refused,
  setting,
  stored,
  tryEveryControl,
  typeNumber,
  UUID,
} from './w2-entries-kit.ts'
import { ADDRESS, cursor, defOf, type Field, fieldsIn, fieldWith, insert, type Lang, type Props, panel, paste, propsOf, seen } from './w2-limits-kit.ts'

const { save } = vi.hoisted(() => ({ save: vi.fn() }))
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

const LINES = ['Line A', 'Line B', 'Line C']
const SAVE = { en: 'Save draft', 'zh-CN': '保存草稿' } as const
type Def = (typeof INNER_LISTS)[number]['def']

const open = async (def: Def, props: Props, lang: Lang = 'en', width = 1440) => {
  await openEditor({ page: pageOf(def, props), locale: lang, width, props: { uiLocale: lang, factValues: { [FACT]: FACT_WORDS } } })
  if (width > 1000) await select(0)
}
const write = async (field: Field, text: string) => {
  await cursor(field, 'all')
  await insert(field, text)
}
const press = (name: string) => click([...document.querySelectorAll('button')].find((one) => one.textContent?.trim() === name))
/** The stored block is the old one with this one place changed, and can be saved */
const only = (def: Def, before: Props, place: Path, now: unknown) => {
  const { id: _id, ...after } = stored()
  expect(at(after, place)).toEqual(now)
  expect(JSON.parse(JSON.stringify(after))).toEqual(JSON.parse(JSON.stringify(put(before, place, now))))
  expect(refused(def, after)).toEqual([])
}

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

// ---------------------------------------------------------------- lists

const lists = INNER_LISTS.map((field) => [`${field.def.type}.${field.list}.*.${field.key}`, field] as const)
/** A block whose first entry holds these lines, with a second entry beside it */
function withLines({ def, list, key }: (typeof INNER_LISTS)[number], lines: unknown) {
  const { props, entry } = exampleWith(def, list, key)
  const place = [...entry, key]
  const second = [...entry.slice(0, -1), 1, key]
  const made = put(put(props, second, ['Other 1', 'Other 2']), place, lines)
  return { props: made, place, top: String(entry[0]) }
}

it('finds the inner lists and links that were hit', () => {
  const names = lists.map(([name]) => name)
  for (const name of [
    'ComparisonTable.rows.*.values',
    'Purchase.options.*.values',
    'Catalog.filterGroups.*.options',
    'GlobalTrade.configOptions.*.choices',
    'Showcase.tabs.*.bullets',
  ])
    expect(names).toContain(name)
  const blocks = links.map(([name]) => name.split('.')[0])
  for (const type of ['Breadcrumb', 'DownloadList', 'ArticleList', 'CaseStudies', 'Catalog', 'OverlayPanel', 'UtilityMessage']) expect(blocks).toContain(type)
})

describe.each(lists)('%s', (_name, field) => {
  const { def, schema, key } = field
  const limits = branches(schema).find((one) => one.items) as {
    minItems?: number
    maxItems: number
    items: { maxLength?: number; anyOf?: { maxLength?: number }[] }
  }
  const min = limits.minItems ?? 0
  const limit = (limits.items.maxLength ?? limits.items.anyOf?.find((one) => one.maxLength)?.maxLength) as number

  it('a line is changed, added, removed and moved, and nothing else changes', async () => {
    const { props, place, top } = withLines(field, LINES)
    await open(def, props)
    const list = () => innerList(top, LINES.slice(0, 1))
    await write(await lineBox(await innerList(top, LINES), 1), 'Words typed')
    only(def, props, place, ['Line A', 'Words typed', 'Line C'])
    expect((await lineBox(await list(), 1)).value).toBe('Words typed')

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

  it('undo and redo of a line', async () => {
    const { props, place, top } = withLines(field, LINES)
    await open(def, props)
    await settle(300)
    await write(await lineBox(await innerList(top, LINES), 0), 'Later words')
    await settle(400)
    await leave()
    await act(async () => store().history.back())
    await settle()
    await select(0)
    only(def, props, place, LINES)
    await innerList(top, LINES)
    await act(async () => store().history.forward())
    await settle()
    await select(0)
    only(def, props, place, ['Later words', 'Line B', 'Line C'])
    await innerList(top, ['Later words', 'Line B'])
  })

  it.each([
    ['a text', 'Old words'],
    ['nothing', undefined],
    ['null', null],
    ['odd lines', ['Old words', 7, null]],
    ['an object', { a: 'Old words' }],
  ] as const)('%s in place of the list: shown, left alone, and put right by the merchant', async (_what, odd) => {
    const { props, place, top } = withLines(field, odd)
    await open(def, props)
    const before = JSON.stringify(stored())
    const said = await readable(top)
    if (JSON.stringify(odd)?.includes('Old words')) expect(said).toContain('Old words')
    await settle()
    await select(null)
    await select(0)
    await settle(400)
    expect(JSON.stringify(stored())).toBe(before)
    expect(save).not.toHaveBeenCalled()

    const name = nameOf(await innerList(top, ['Other 1']))
    const list = () => [...setting(top).querySelectorAll<HTMLElement>('[role="group"], fieldset')].find((one) => nameOf(one) === name) as HTMLElement
    expect(list().compareDocumentPosition(await innerList(top, ['Other 1'])) & Node.DOCUMENT_POSITION_FOLLOWING, 'its own list, above the other').toBeTruthy()
    // one line that is right, the others go
    if (list().querySelectorAll('[data-dnd-container] > div').length === 0) await click(offered(list(), 'add').at(-1))
    await write(await lineBox(list(), 0), 'Right again')
    for (let n = 0; n < 2; n++) {
      const spare = offered(list(), 'remove')[1]
      if (spare) await click(spare)
    }
    only(def, props, place, ['Right again'])
    await press('Save draft')
    await settle(200)
    expect(await save.mock.results.at(-1)?.value).toMatchObject({ ok: true })
  })

  it.each(LANGS)('a line that is too long stops the save: the message names the section and the field, and leads there (%s)', async (lang) => {
    const long = 'v'.repeat(limit + 3)
    const { props, top } = withLines(field, ['Line A', long])
    await open(def, props, lang)
    const name = nameOf(await innerList(top, ['Line A']))
    await select(null)
    await press(SAVE[lang])
    await settle(200)
    const told = document.querySelector('[data-save-problem]')
    expect(told?.textContent).toContain(sectionName(def.type, lang))
    expect(told?.textContent).toContain(name)
    expect(told?.textContent).not.toMatch(new RegExp(`\\b${key}\\b`))
    if (lang === 'zh-CN') expect(name).toMatch(/\p{Script=Han}/u)
    await click(told?.querySelector('button'))
    await settle(1_200)
    expect((document.activeElement as Field).value).toBe(long)
    await write(document.activeElement as Field, 'Short')
    await press(SAVE[lang])
    await settle(200)
    expect(document.querySelector('[data-save-problem]')).toBeNull()
    expect(JSON.stringify(save.mock.lastCall?.[3])).toContain('"Short"')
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

it.each([
  ['ComparisonTable', 'rows', { feature: 'Power', values: ['Plain words', { $fact: FACT }] }, ['Plain words', FACT_WORDS]],
  ['CaseStudies', 'items', { title: 'Hall', summary: 'New lamps', results: [{ label: 'Saved', value: { $fact: FACT } }] }, ['Saved', FACT_WORDS]],
] as const)('%s: an inner list with a confirmed fact is shown with its words, and the fact stays', async (type, key, entry, shown) => {
  const def = defOf(type)
  await open(def, { ...(def.defaults as Props), [key]: [structuredClone(entry), structuredClone(entry)] })
  const before = JSON.stringify(stored())
  const said = await readable(key)
  for (const one of shown) expect(said).toContain(one)
  expect(JSON.stringify(stored())).toBe(before)
  expect((await tryEveryControl(def, key)).faults).toEqual([])
  for (const box of fieldsIn(setting(key))) {
    if (!box.isConnected) continue
    await write(box, 'zz')
    expect(JSON.stringify(stored()).split(FACT)).toHaveLength(3)
  }
})

// ---------------------------------------------------------------- links

const links = INNER_LINKS.filter((field) => !field.list.startsWith('plan')).map((field) => [`${field.def.type}.${field.list}.*.${field.key}`, field] as const)
const HREF = `${ADDRESS}first`
function withLink({ def, list, key }: (typeof INNER_LINKS)[number], link: unknown) {
  const { props, entry } = exampleWith(def, list, key)
  const place = [...entry, key]
  return { props: put(put(props, [...entry.slice(0, -1), 1, key], { kind: 'url', href: `${ADDRESS}second` }), place, link), place, top: String(entry[0]) }
}

describe.each(links)('%s', (_name, field) => {
  const { def, required } = field
  const kinds = (top: string) => linkKinds(top)[0]

  it('every kind of target can be chosen and edited, and nothing else changes', async () => {
    const { props, place, top } = withLink(field, { kind: 'url', href: HREF })
    await open(def, props)
    expect(linkKinds(top)).toHaveLength(2)
    expect(kinds(top)?.value).toBe('url')
    expect(nameOf(kinds(top) as Element)).not.toBe('')
    await write(fieldWith(HREF, setting(top)), `${ADDRESS}typed`)
    only(def, props, place, { kind: 'url', href: `${ADDRESS}typed` })
    await click([...setting(top).querySelectorAll('input[type="checkbox"]')].find((one) => /new tab/i.test(nameOf(one))))
    only(def, props, place, { kind: 'url', href: `${ADDRESS}typed`, newTab: true })
    for (const [kind, id] of [
      ['page', 'pageId'],
      ['product', 'productId'],
      ['category', 'categoryId'],
    ] as const) {
      await choose(kinds(top), kind)
      const start = (at(stored(), place) as Record<string, string>)[id] as string
      only(def, props, place, { kind, [id]: start })
      await write(fieldsIn(kinds(top)?.closest('label')?.parentElement as HTMLElement).find((box) => box.value === start) as Field, UUID)
      only(def, props, place, { kind, [id]: UUID })
    }
    await choose(kinds(top), 'inquiry')
    only(def, props, place, { kind: 'inquiry' })
    await choose(kinds(top), 'url')
    expect(refused(def, stored())).toEqual([])
  })

  it(required ? 'cannot be taken away, as the schema asks for it' : 'can be taken away, and set again', async () => {
    const { props, place, top } = withLink(field, { kind: 'inquiry' })
    await open(def, props)
    const none = [...(kinds(top)?.options ?? [])].filter((option) => option.value === '')
    expect(none).toHaveLength(required ? 0 : 1)
    if (required) return
    await choose(kinds(top), '')
    only(def, props, place, undefined)
    expect(kinds(top)?.value).toBe('')
    await choose(kinds(top), 'inquiry')
    only(def, props, place, { kind: 'inquiry' })
  })

  it('undo and redo of a link', async () => {
    const { props, place, top } = withLink(field, { kind: 'url', href: HREF })
    await open(def, props)
    await settle(300)
    await choose(kinds(top), 'inquiry')
    await settle(400)
    await leave()
    await act(async () => store().history.back())
    await settle()
    await select(0)
    only(def, props, place, { kind: 'url', href: HREF })
    expect(kinds(top)?.value).toBe('url')
    await act(async () => store().history.forward())
    await settle()
    await select(0)
    only(def, props, place, { kind: 'inquiry' })
  })

  it.each([
    ['a text', 'Old words'],
    ['nothing', undefined],
    ['null', null],
    ['an unknown kind', { kind: 'old-kind', ref: 'x' }],
    ['a list', ['Old words']],
  ] as const)('%s in place of the link: shown, left alone, and put right by the merchant', async (_what, odd) => {
    const { props, place, top } = withLink(field, odd)
    await open(def, props)
    const before = JSON.stringify(stored())
    const said = await readable(top)
    for (const old of ['Old words', 'old-kind']) if (JSON.stringify(odd)?.includes(old)) expect(said).toContain(old)
    await settle(400)
    expect(JSON.stringify(stored())).toBe(before)
    expect(save).not.toHaveBeenCalled()
    await choose(kinds(top), 'page')
    await choose(kinds(top), 'inquiry')
    only(def, props, place, { kind: 'inquiry' })
    await press('Save draft')
    await settle(200)
    expect(await save.mock.results.at(-1)?.value).toMatchObject({ ok: true })
  })

  it.each(LANGS)('an address that is too long stops the save, and the message leads there (%s)', async (lang) => {
    const long = ADDRESS.padEnd(2001, 'v')
    const { props } = withLink(field, { kind: 'url', href: long })
    await open(def, props, lang)
    await select(null)
    await press(SAVE[lang])
    await settle(200)
    const told = document.querySelector('[data-save-problem]')
    expect(told?.textContent).toContain(sectionName(def.type, lang))
    expect(told?.textContent).toMatch(lang === 'en' ? /\bLink\b/i : /链接/)
    expect(told?.textContent).not.toMatch(/\bhref\b/)
    await click(told?.querySelector('button'))
    await settle(1_200)
    expect((document.activeElement as Field).value).toBe(long)
    expect(panel().contains(document.activeElement)).toBe(true)
  })
})

// ---------------------------------------------------------------- numbers, yes/no and formatted text

it.each([
  ['OemProcess', 'steps', 'stepNumber', 7],
  ['Catalog', 'reviews', 'rating', 4],
] as const)('%s: the number of an entry is shown and stays a number', async (type, key, name, number) => {
  const def = defOf(type)
  const { props, entry } = exampleWith(def, key, name)
  const made = put(props, [...entry, name], number)
  await open(def, made)
  expect(await readable(key)).toMatch(new RegExp(`(^|\\D)${number}(\\D|$)`, 'm'))
  const box = [...setting(key).querySelectorAll<HTMLInputElement>('input[type="number"]')].find((one) => one.value === String(number))
  if (box) {
    await typeNumber(box, '3')
    only(def, made, [...entry, name], 3)
    // emptied on the way to another number: never a text, and never lost for good
    await typeNumber(box, '')
    expect(typeof at(stored(), [...entry, name])).not.toBe('string')
  } else expect(fieldsIn(setting(key)).filter((one) => one.value === '')).toEqual([])
})

it.each(['3', null, undefined, 'many'] as const)('an odd number (%s) is left alone until the merchant acts', async (odd) => {
  const def = defOf('OemProcess')
  const { props, entry } = exampleWith(def, 'steps', 'stepNumber')
  await open(def, put(props, [...entry, 'stepNumber'], odd))
  const before = JSON.stringify(stored())
  const said = await readable('steps')
  if (odd) expect(said).toContain(odd)
  await settle(400)
  expect(JSON.stringify(stored())).toBe(before)
})

describe.each([
  ['Faq', 'answer'],
  ['Accordion', 'body'],
  ['Tabs', 'content'],
] as const)('%s', (type, name) => {
  const def = defOf(type)
  const rich = (last: object) => ({
    blocks: [
      { type: 'p', children: [{ text: 'Ask for ' }, { text: 'the list', bold: true }, { text: ' here', link: { kind: 'inquiry' } }] },
      { type: 'ul', items: [[{ text: 'Point one' }], [last]] },
    ],
  })
  it.each([
    ['formatting', { text: 'Point two', italic: true }, ['"bold":true', '"italic":true', '"kind":"inquiry"', 'Point one']],
    ['a confirmed fact', { $fact: FACT }, [FACT, '"bold":true', 'Point one']],
  ] as const)('a text with %s in an entry is not flattened by typing one letter', async (_what, last, kept) => {
    const { props, entry } = exampleWith(def, 'items', name)
    const made = put(props, [...entry, name], rich(last))
    expect(refused(def, made)).toEqual([])
    await open(def, made)
    const said = await readable('items')
    for (const one of ['Ask for', 'the list', 'Point one']) expect(said).toContain(one)
    if ('$fact' in last) expect(said).toContain(FACT_WORDS)
    const count = fieldsIn(setting('items')).length
    for (let n = 0; n < count; n++) {
      const box = fieldsIn(setting('items'))[n]
      if (!box) break
      await cursor(box, 'end')
      await insert(box, 'z')
      for (const one of kept) expect(JSON.stringify(at(stored(), [...entry, name]))).toContain(one)
    }
  })
})

// ---------------------------------------------------------------- phones

it.each(LANGS)('the editor for phones leaves inner lists and links as they are, good or damaged (%s)', async (lang) => {
  const all = [...INNER_LISTS, ...INNER_LINKS].filter((field) => !field.list.startsWith('plan'))
  const good = all.map((field) => exampleWith(field.def, field.list, field.key).props)
  const content = all.map((field, n) => ({ type: field.def.type, props: { ...structuredClone(good[n]), id: `s${n}` } }))
  const first = { type: 'Heading', props: { ...structuredClone(defOf('Heading').defaults as object), text: 'Lamps', id: 'top' } }
  await openEditor({ page: { root: { props: { title: 'Home' } }, content: [first, ...content] }, locale: lang, width: 390, props: { uiLocale: lang } })
  for (const { props } of [first, ...content]) await click(document.querySelector(`[aria-controls="edit-${props.id}"]`))
  await click(document.querySelector('[aria-controls="edit-top"]'))
  await write(document.querySelector('#f-top-text') as Field, 'Lamps for streets')
  await press(SAVE[lang])
  await settle(200)
  expect(await save.mock.results.at(-1)?.value).toMatchObject({ ok: true })
  const sent = save.mock.lastCall?.[3].content
  expect(propsOf('top', sent).text).toBe('Lamps for streets')
  for (const [n, props] of good.entries()) expect(propsOf(`s${n}`, sent)).toEqual({ ...JSON.parse(JSON.stringify(props)), id: `s${n}` })
})

it('the editor for phones opens a damaged page and does not change the damaged values', async () => {
  const [, list] = lists[0] as (typeof lists)[number]
  const [, link] = links[0] as (typeof links)[number]
  const content = [withLines(list, 'Old words'), withLink(link, 'Old words')].map(({ props }, n) => ({
    type: [list, link][n]?.def.type,
    props: { ...props, id: `s${n}` },
  }))
  await openEditor({ page: { root: { props: { title: 'Home' } }, content }, width: 390 })
  for (const { props } of content) {
    await click(document.querySelector(`[aria-controls="edit-${props.id}"]`))
    expect(document.querySelector(`#edit-${props.id}`)).not.toBeNull()
  }
  await settle(2_300)
  expect(save).not.toHaveBeenCalled()
})
