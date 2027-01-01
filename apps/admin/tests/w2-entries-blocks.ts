// Every field of every entry of every list, in every block: a control that writes a value of the right kind, or words that show
// what is there. Never an empty text box over a list, a link, a number or a yes/no: one letter in it replaced the value, and the
// page could not be saved any more. The fields come from the schemas, so a new block is covered without touching this file.
// Real easy editor, real Puck; the server is replaced.
// For the implementer: no marks are needed. An inner list is role="group" (or a fieldset) with a plain name.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { BlockDefinition } from '@platform/sitespec'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import windowEn from '@/app/editor/window-messages/en.json'
import windowZh from '@/app/editor/window-messages/zh-CN.json'
import { click, closeEditor, content, loadParts, openEditor, select, settle } from './c3-pr2299-window.ts'
import { open, press, SAVE } from './w2-entries-hands.ts'
import {
  at,
  branches,
  type EntryField,
  entryFields,
  examplesFor,
  FACT,
  FACT_WORDS,
  filled,
  groupsAround,
  isLink,
  nameOf,
  offered,
  openRow,
  type Path,
  pageOf,
  put,
  readable,
  refused,
  restore,
  setting,
  shapeOf,
  stored,
  tryEveryControl,
  WITH_ENTRIES,
} from './w2-entries-kit.ts'
import { fieldsIn, jsonOf, type Lang, limitAt, offers, type Props, textsOf } from './w2-limits-kit.ts'

/** Every value an entry holds at a field, over all examples; `items.*.results.*.label` looks into the inner entries too */
const valuesAt = (props: Props, place: string): unknown[] =>
  place
    .split('.')
    .reduce<unknown[]>((all, key) => all.flatMap((one) => (key === '*' ? (Array.isArray(one) ? one : []) : [at(one, [key])])), [props])
    .filter((one) => one !== undefined)
/** The words and numbers in a value that a summary has to show; ids are for machines */
const leaves = (value: unknown): string[] => {
  if (typeof value === 'string') return /^[0-9a-f]{8}-/.test(value) ? [] : [value]
  if (typeof value === 'number') return [String(value)]
  if (value === null || typeof value !== 'object') return []
  if ('$fact' in value) return [FACT_WORDS]
  return Object.entries(value).flatMap(([key, inner]) => (['kind', 'type', 'provider', 'href'].includes(key) ? [] : leaves(inner)))
}
const YES_NO = /\b(yes|no|on|off|open|closed)\b/i
/** Settings with their own editor, which is not the list of entries: what they lock is covered by their own tests */
const OWN_EDITOR = new Set(['source', 'media', 'plan'])

/** The fields of an entry that had an empty text box and get a control or a summary; the others keep the label they have */
const drawnAnew = ({ list, schema }: EntryField) =>
  list.includes('*') || isLink(schema) || branches(schema).some((one) => one.items || ['number', 'integer', 'boolean'].includes(one.type ?? ''))
const LINK_PARTS = ['kind', 'href', 'newTab', 'pageId', 'productId', 'categoryId']

/** Controls of the entries without a name, and labels that are keys of the code, in these settings of the block that is open */
async function labelFaults(def: BlockDefinition, lang: Lang, keys: readonly string[]): Promise<string[]> {
  const faults = new Set<string>()
  const fields = entryFields(def)
  for (const key of keys) {
    if (OWN_EDITOR.has(key)) continue
    const own = fields.filter((field) => field.list.split('.')[0] === key)
    const fresh = own.filter(drawnAnew)
    const raw = new Set([...fresh.map((field) => field.key), ...(fresh.some((field) => isLink(field.schema)) ? LINK_PARTS : [])])
    const kept = new Set(own.filter((field) => !drawnAnew(field)).map((field) => field.key))
    for (const row of setting(key).querySelectorAll('[data-dnd-container] > div')) await openRow(row)
    const within = setting(key)
    for (const control of within.querySelectorAll('input:not([type="hidden"]), textarea, select, button, [role="group"]')) {
      const name = nameOf(control)
      // Puck's own button to add a line to its list has no words; it is the same at the top level of a block
      if (!name && !/addButton/.test(control.className)) faults.add(`${def.type}.${key}: a ${control.nodeName.toLowerCase()} without a name`)
      if (raw.has(name) && !kept.has(name)) faults.add(`${def.type}.${key}: a control is called ${name}`)
    }
    for (const one of within.querySelectorAll('label, legend, span, div, p')) {
      const said = one.childElementCount === 0 ? (one.textContent ?? '').trim() : ''
      if (said === '' || kept.has(said)) continue
      if (raw.has(said)) faults.add(`${def.type}.${key}: shows the key ${said}`)
      else if (lang === 'zh-CN' && one.matches('label, label > span:first-child, legend') && !/\p{Script=Han}|^(Logo|URL)/u.test(said))
        faults.add(`${def.type}.${key}: the label ${said} is not in Chinese`)
    }
  }
  return [...faults].sort()
}

/** What the schema has against a block after "Add item" was pressed in each of its lists */
async function addFaults(def: BlockDefinition, keys: readonly string[], props: Props): Promise<string[]> {
  const faults: string[] = []
  for (const key of keys.filter((one) => !OWN_EDITOR.has(one))) {
    await restore(props)
    const list = props[key] as unknown[]
    const add = offered(setting(key), 'add').find((one) => !one.closest('[data-dnd-container], [role="group"], fieldset'))
    if (!add) continue
    await click(add)
    await settle(20)
    const now = stored()[key] as unknown[]
    expect(now).toEqual([...list, now.at(-1)])
    expect(now).toHaveLength(list.length + 1)
    faults.push(...refused(def, stored()))
  }
  return faults
}

/** The blocks of one of the two test files: every second one, so that each file takes half the time and a new block lands in one */
export function everyField(part: 0 | 1): void {
  beforeAll(loadParts, 60_000)
  beforeEach(() => vi.stubGlobal('fetch', async () => new Response(null, { status: 404 })))
  afterEach(async () => {
    await closeEditor()
    vi.unstubAllGlobals()
  })

  const mine = WITH_ENTRIES.filter((_def, n) => n % 2 === part)
  describe.each(mine.map((def) => [def.type, def] as const))('%s', (_type, def) => {
    const fields = entryFields(def)
    const keys = [...new Set(fields.map((field) => field.list.split('.')[0] as string))]

    it('every field of an entry is changed safely or shown in words, has a label, and an added entry can be saved', { timeout: 120_000 }, async () => {
      const examples = filled(def)
      await openEditor({ page: pageOf(def, examples[0] as Props), props: { persisted: undefined, factValues: { [FACT]: FACT_WORDS } } })
      const faults = new Set<string>()
      const reached = new Set<string>()
      const used = new Set<string>()
      await select(0)
      const unseen = new Map<string, EntryField>(fields.map((field) => [`${field.list}.*.${field.key}`, field]))
      for (const props of examples) {
        // one at a time: the page beside the settings is drawn again after every key
        await restore({ ...props, id: 's0' })
        for (const key of keys.filter((one) => offers(props, one))) {
          // another branch of a union elsewhere in the block: this list is the same and was used already
          const shape = `${key} ${shapeOf(props[key])}`
          if (used.has(shape)) continue
          used.add(shape)
          const before = JSON.stringify(stored())
          const said = await readable(key)
          expect(JSON.stringify(stored()), 'looking changes nothing').toBe(before)
          const walk = await tryEveryControl(def, key)
          for (const fault of walk.faults) faults.add(fault)
          for (const place of walk.reached) reached.add(place)
          if (OWN_EDITOR.has(key)) continue
          for (const [place, field] of unseen) {
            const values = place.split('.')[0] === key ? valuesAt(props, place) : []
            const missing = values.flatMap(leaves).filter((one) => !said.includes(one))
            if (missing.length > 0 && !(walk.reached.has(place) && branches(field.schema).some((one) => one.type === 'object' && !one.properties?.$fact)))
              faults.add(`${place}: does not show ${missing[0]}`)
            if (values.some((one) => typeof one === 'boolean') && !walk.reached.has(place) && !YES_NO.test(said))
              faults.add(`${place}: does not show yes or no`)
          }
        }
        expect(content()).toHaveLength(1)
      }
      expect.soft([...faults].sort(), 'changed safely, or shown').toEqual([])
      for (const one of examplesFor(def, keys)) {
        await restore({ ...one.props, id: 's0' })
        expect.soft(await labelFaults(def, 'en', one.keys), 'labels').toEqual([])
        expect.soft(await addFaults(def, one.keys, stored()), 'an entry added with the button can be saved').toEqual([])
      }
      expect(reached.size + [...unseen.keys()].filter((place) => OWN_EDITOR.has(place.split('.')[0] as string)).length).toBeGreaterThan(0)
    })
  })

  it('zh-CN: what the panel draws for a list, a link, a number or a yes/no inside an entry has a Chinese label', { timeout: 120_000 }, async () => {
    const all = mine.filter((def) => entryFields(def).some(drawnAnew))
    const shown = all.flatMap((def) =>
      examplesFor(def, [...new Set(entryFields(def).map((field) => field.list.split('.')[0] as string))]).map((one) => ({ def, ...one })),
    )
    const content = shown.map(({ def, props }, n) => ({ type: def.type, props: { ...structuredClone(props), id: `s${n}` } }))
    await openEditor({
      page: { root: { props: { title: 'Home' } }, content },
      locale: 'zh-CN',
      props: { persisted: undefined, uiLocale: 'zh-CN', factValues: { [FACT]: FACT_WORDS } },
    })
    const faults: string[] = []
    for (const [n, { def, keys }] of shown.entries()) {
      await select(n)
      faults.push(...(await labelFaults(def, 'zh-CN', keys)))
    }
    expect(faults).toEqual([])
  })

  it('covers the lists that were hit', () => {
    const places = WITH_ENTRIES.flatMap((def) => entryFields(def).map((field) => `${def.type}.${field.list}.*.${field.key}`))
    for (const known of ['ComparisonTable.rows.*.values', 'Catalog.items.*.link', 'CaseStudies.items.*.results.*.label', 'OemProcess.steps.*.stepNumber'])
      expect(places).toContain(known)
    expect(WITH_ENTRIES.length).toBeGreaterThan(30)
  })
}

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
export const inLists = FULL_BLOCK_REGISTRY.list().flatMap((def) => {
  const places = textsOf(def).filter((place) => place.split('.').includes('*') && limitAt(jsonOf(def.props), place.split('.')) !== undefined)
  return places.length > 0 ? [[def.type, def, places] as const] : []
})

/** The tests of one language, each in a file of its own */
export const wordsOfTheMessage = (lang: Lang) =>
  describe(`the message of a refused save, ${lang}`, () => {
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
