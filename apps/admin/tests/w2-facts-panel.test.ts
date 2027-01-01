// @vitest-environment happy-dom
// A list whose entries hold confirmed facts, in the settings beside the page: the other texts are typed over, the entry moves and
// goes as a whole, and the fact is shown, cannot be changed and says that it is one. Real editor, real Puck; the server is replaced.
// For the implementer: a field that holds a fact anywhere inside (a formatted answer, the values of a row, the results of a case)
// has no text box, and says "fact" (事实), as the mark of the fact ledger does today beside a field that is a fact.
// What a click on the page itself does is not tested here: the locked tests/adm-editor-click-edit-places.test.ts still says that
// the words beside a fact are locked there.
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { assertFactBindingsUnchanged } from '@/editor/puck-data'
import { bindingsOf } from '@/server/pages'
import { click, closeEditor, loadParts, openEditor, select } from './c3-pr2299-window.ts'
import { changes, nameOf, openRow, pageOf, restore, setting, stored } from './w2-entries-kit.ts'
import { type Entry, entry, F1, F2, FACT_LISTS, type FactList, factFieldsOf, holdsFact, wordFields } from './w2-facts-kit.ts'
import { cursor, type Field, fieldsIn, insert, type Lang, type Props } from './w2-limits-kit.ts'

// two of the thirty starter photos: each picture of each entry draws them all again after every key
vi.mock('@platform/renderer/example-content', async (original) => {
  const real = await original<typeof import('@platform/renderer/example-content')>()
  return { ...real, STARTER_CC0_MEDIA: real.STARTER_CC0_MEDIA.slice(0, 2) }
})
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: vi.fn(), previewAction: vi.fn(), publishAction: vi.fn() }))
vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => null }))
vi.mock('@/app/editor/canvas-site-action', () => ({ canvasSiteAction: async () => null }))
vi.mock('@/app/editor/photo-actions', () => ({ editorPhotosAction: async () => [] }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => ({ ok: true, combinations: [] }) }))

beforeAll(loadParts, 60_000)
beforeEach(() => vi.stubGlobal('fetch', async () => new Response(null, { status: 404 })))
afterEach(async () => {
  await closeEditor()
  vi.unstubAllGlobals()
})

const VALUES = { [F1]: 'Lit for 50 years', [F2]: 'Made since 1987' }
const SAYS = { en: /\bfacts?\b/gi, 'zh-CN': /事实/g } as const
const entriesOf = (list: FactList) => [entry(list, 'Amber', F1), entry(list, 'Birch', F2), ...(list.plainToo ? [entry(list, 'Cedar')] : [])]
async function open(lists: FactList[], view: 'easy' | 'advanced' = 'easy', lang: Lang = 'en') {
  const blocks = lists.map((list, n) => ({
    type: list.def.type,
    props: { ...structuredClone(list.def.defaults as Props), [list.key]: entriesOf(list), id: `s${n}` },
  }))
  await openEditor({
    page: { root: { props: { title: 'Home' } }, content: blocks },
    view,
    locale: lang,
    props: { persisted: undefined, uiLocale: lang, factValues: VALUES },
  })
}
async function unfold(key: string) {
  for (const row of setting(key).querySelectorAll('[data-dnd-container] > div')) await openRow(row)
}
/** The button of the first entry; the buttons of a list inside an entry come after it */
const ofFirst = (key: string, action: 'move-up' | 'move-down' | 'remove', number = 1) =>
  [...setting(key).querySelectorAll<HTMLButtonElement>(`[data-list-action="${action}"]`)].find((one) => nameOf(one).includes(`#${number}`))
const items = (list: FactList, n: number) => stored(n)[list.key] as Entry[]

/** Types into every box that shows words of the first entry, each on the block as it was */
async function typeIntoFirst(list: FactList, n: number): Promise<{ reached: Set<string>; faults: string[] }> {
  const before = stored(n)
  const was = entriesOf(list)[0] as Entry
  const locked = factFieldsOf(was)
  const reached = new Set<string>()
  const faults: string[] = []
  const boxes = () => fieldsIn(setting(list.key)).filter((box) => box.value.includes('Amber') && !box.disabled && !box.readOnly)
  const count = boxes().length
  for (let box = 0; box < count; box++) {
    const field = boxes()[box] as Field
    await cursor(field, 'all')
    await insert(field, 'Gold')
    for (const path of changes(before, stored(n))) {
      const [key, place, name] = path
      if (key !== list.key || String(place) !== '0' || name === undefined) faults.push(`${list.name}: also changed ${path.join('.')}`)
      else if (locked.includes(String(name))) faults.push(`${list.name}: the field ${name} with the fact was typed over`)
      else reached.add(String(name))
    }
    await restore(before, n)
    await unfold(list.key)
  }
  // an empty box may stand for a value that the editor cannot show: one letter in it must not write over a fact either
  const empty = () => fieldsIn(setting(list.key)).filter((box) => box.value === '' && !box.disabled && !box.readOnly)
  for (let box = empty().length - 1; box >= 0; box--) {
    await insert(empty()[box] as Field, 'z')
    for (const [, place, name] of changes(before, stored(n)))
      if (holdsFact((before[list.key] as Entry[])[Number(place)]?.[String(name)]))
        faults.push(`${list.name}: an empty text box wrote over ${name} with the fact`)
    await restore(before, n)
    await unfold(list.key)
  }
  return { reached, faults }
}
/** What the settings of a list do not show of its two facts */
function unsaid(list: FactList, lang: Lang): string[] {
  const within = setting(list.key)
  const said = [within.textContent ?? '', ...fieldsIn(within).map((box) => box.value)].join('\n')
  const out = Object.values(VALUES).flatMap((words) => (said.includes(words) ? [] : [`${list.name}: does not show ${words}`]))
  // once for each entry that has one
  if ((within.textContent?.match(SAYS[lang]) ?? []).length < 2) out.push(`${list.name}: does not say that it is a fact`)
  for (const box of fieldsIn(within))
    if (!box.disabled && !box.readOnly && Object.values(VALUES).some((words) => box.value.includes(words))) out.push(`${list.name}: a text box holds the fact`)
  return out
}

const cases = FACT_LISTS.map((list, n) => [list.name, list, n] as const)
describe.each([0, 1])('the easy editor, half %s of the lists', (half) => {
  const mine = cases.filter(([, , n]) => n % 2 === half).map(([, list]) => list)

  it('the other texts of an entry with a fact can be typed over, the field with the fact cannot', { timeout: 60_000 }, async () => {
    await open(mine)
    const faults: string[] = []
    for (const [n, list] of mine.entries()) {
      await select(n)
      await unfold(list.key)
      const { reached, faults: found } = await typeIntoFirst(list, n)
      faults.push(...found)
      const one = entriesOf(list)[0] as Entry
      for (const field of wordFields(one, 'Amber')) if (!reached.has(field)) faults.push(`${list.name}: no text box for ${field}`)
    }
    expect([...new Set(faults)]).toEqual([])
  })

  it('the fact is shown with its words, and says that it is one', { timeout: 60_000 }, async () => {
    await open(mine)
    const faults: string[] = []
    for (const [n, list] of mine.entries()) {
      await select(n)
      await unfold(list.key)
      faults.push(...unsaid(list, 'en'))
    }
    expect(faults).toEqual([])
  })

  it('such an entry goes up, down and away with its fact, and the page can be saved each time', { timeout: 60_000 }, async () => {
    await open(mine)
    const faults: string[] = []
    for (const [n, list] of mine.entries()) {
      await select(n)
      const before = stored(n)
      const [a, b, ...rest] = entriesOf(list) as [Entry, Entry, ...Entry[]]
      const was = pageOf(list.def, before)
      for (const [action, number, wanted] of [
        ['move-down', 1, [b, a, ...rest]],
        ['move-up', 2, [b, a, ...rest]],
        ['remove', 1, [b, ...rest]],
      ] as const) {
        const button = ofFirst(list.key, action, number)
        if (!button || button.disabled) {
          faults.push(`${list.name}: ${action} cannot be pressed`)
          continue
        }
        await click(button)
        expect(items(list, n), `${list.name} ${action}`).toEqual(wanted)
        try {
          const page = was as unknown as Parameters<typeof assertFactBindingsUnchanged>[0]
          assertFactBindingsUnchanged(page, pageOf(list.def, stored(n)) as never, bindingsOf(page))
        } catch (error) {
          faults.push(`${list.name}: ${action} cannot be saved: ${(error as Error).message}`)
        }
        await restore(before, n)
      }
    }
    expect(faults).toEqual([])
  })
})

it.each([
  ['the easy editor in Chinese', 'easy', 'zh-CN'],
  ['the advanced editor in English', 'advanced', 'en'],
  ['the advanced editor in Chinese', 'advanced', 'zh-CN'],
] as const)('%s: the same for a short text, a formatted answer, values and results', { timeout: 60_000 }, async (_name, view, lang) => {
  const mine = FACT_LISTS.filter(({ name }) => ['FeatureStrip.items', 'Faq.items', 'ComparisonTable.rows', 'CaseStudies.items'].includes(name))
  expect(mine).toHaveLength(4)
  await open(mine, view, lang)
  const faults: string[] = []
  for (const [n, list] of mine.entries()) {
    await select(n)
    await unfold(list.key)
    faults.push(...unsaid(list, lang), ...(await typeIntoFirst(list, n)).faults)
    await act(async () => ofFirst(list.key, 'remove')?.click())
    expect(items(list, n)).toEqual(entriesOf(list).slice(1))
  }
  expect([...new Set(faults)]).toEqual([])
})
