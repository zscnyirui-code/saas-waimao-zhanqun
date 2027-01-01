// @vitest-environment happy-dom
// Every field of every entry of every list, in every block: a control that writes a value of the right kind, or words that show
// what is there. Never an empty text box over a list, a link, a number or a yes/no: one letter in it replaced the value, and the
// page could not be saved any more. The fields come from the schemas, so a new block is covered without touching this file.
// Real easy editor, real Puck; the server is replaced.
// For the implementer: no marks are needed. An inner list is role="group" (or a fieldset) with a plain name.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { click, closeEditor, content, loadParts, openEditor, select } from './c3-pr2299-window.ts'
import {
  at,
  branches,
  type EntryField,
  entryFields,
  FACT,
  FACT_WORDS,
  filled,
  LANGS,
  nameOf,
  offered,
  openRow,
  pageOf,
  readable,
  refused,
  setting,
  stored,
  tryEveryControl,
  WITH_ENTRIES,
} from './w2-entries-kit.ts'
import type { Props } from './w2-limits-kit.ts'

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

describe.each(WITH_ENTRIES.map((def) => [def.type, def] as const))('%s', (_type, def) => {
  const fields = entryFields(def)
  const keys = [...new Set(fields.map((field) => field.list.split('.')[0] as string))]

  it('every field of an entry can be changed safely, or is shown in words', { timeout: 120_000 }, async () => {
    const examples = filled(def)
    await openEditor({ page: pageOf(def, ...examples), props: { persisted: undefined, factValues: { [FACT]: FACT_WORDS } } })
    const faults = new Set<string>()
    const reached = new Set<string>()
    const unseen = new Map<string, EntryField>(fields.map((field) => [`${field.list}.*.${field.key}`, field]))
    for (const [n, props] of examples.entries()) {
      await select(n)
      for (const key of keys) {
        const before = JSON.stringify(stored(n))
        const said = await readable(key)
        expect(JSON.stringify(stored(n)), 'looking changes nothing').toBe(before)
        const walk = await tryEveryControl(def, key, n)
        for (const fault of walk.faults) faults.add(fault)
        for (const place of walk.reached) reached.add(place)
        if (OWN_EDITOR.has(key)) continue
        for (const [place, field] of unseen) {
          const values = place.split('.')[0] === key ? valuesAt(props, place) : []
          const missing = values.flatMap(leaves).filter((one) => !said.includes(one))
          if (missing.length > 0 && !(walk.reached.has(place) && branches(field.schema).some((one) => one.type === 'object' && !one.properties?.$fact)))
            faults.add(`${place}: does not show ${missing[0]}`)
          if (values.some((one) => typeof one === 'boolean') && !walk.reached.has(place) && !YES_NO.test(said)) faults.add(`${place}: does not show yes or no`)
        }
      }
      expect(content()).toHaveLength(examples.length)
    }
    expect([...faults].sort()).toEqual([])
    expect(reached.size + [...unseen.keys()].filter((place) => OWN_EDITOR.has(place.split('.')[0] as string)).length).toBeGreaterThan(0)
  })

  it.each(LANGS)('every control of an entry has a name, and no name is a key of the code (%s)', { timeout: 60_000 }, async (lang) => {
    const [props] = filled(def) as [Props]
    await openEditor({ page: pageOf(def, props), locale: lang, props: { persisted: undefined, uiLocale: lang, factValues: { [FACT]: FACT_WORDS } } })
    await select(0)
    const raw = new Set(fields.map((field) => field.key))
    const faults = new Set<string>()
    for (const key of keys.filter((one) => !OWN_EDITOR.has(one))) {
      for (const row of setting(key).querySelectorAll('[data-dnd-container] > div')) await openRow(row)
      const within = setting(key)
      for (const control of within.querySelectorAll('input:not([type="hidden"]), textarea, select, button, [role="group"]')) {
        const name = nameOf(control)
        // Puck's own button to add a line to its list has no words; it is the same at the top level of a block
        if (!name && !/addButton/.test(control.className)) faults.add(`${key}: a ${control.nodeName.toLowerCase()} without a name`)
        if (raw.has(name)) faults.add(`${key}: a control is called ${name}`)
      }
      for (const one of within.querySelectorAll('label, legend, span, div, p')) {
        const said = one.childElementCount === 0 ? (one.textContent ?? '').trim() : ''
        if (raw.has(said)) faults.add(`${key}: shows the key ${said}`)
        if (
          lang === 'zh-CN' &&
          one.matches('label, label > span:first-child, legend') &&
          said &&
          !/\p{Script=Han}/u.test(said) &&
          !/^(Logo|URL|MOQ|SKU)/i.test(said)
        )
          faults.add(`${key}: the label ${said} is not in Chinese`)
      }
    }
    expect([...faults].sort()).toEqual([])
  })

  it('an entry added with the button has nothing in it that the panel cannot put right', { timeout: 60_000 }, async () => {
    const [props] = filled(def) as [Props]
    await openEditor({ page: pageOf(def, props), props: { persisted: undefined } })
    await select(0)
    const faults = new Set<string>()
    for (const key of keys.filter((one) => !OWN_EDITOR.has(one))) {
      const add = offered(setting(key), 'add').at(-1)
      if (!add) continue
      await click(add)
      await select(0)
      const now = stored()
      if ((now[key] as unknown[]).length === (props[key] as unknown[]).length) continue
      // texts, addresses and ids are typed in; a list, a link, a number or a yes/no has to be there, and of the right kind
      for (const field of fields.filter((one) => one.list === key && one.required)) {
        const typed = branches(field.schema).some((one) => one.type === 'string' || one.properties?.$fact)
        if (!typed) for (const issue of refused(def, now)) if (issue.startsWith(`${key}.*.${field.key}`)) faults.add(issue)
      }
      expect((now[key] as unknown[]).slice(0, -1)).toEqual(props[key])
    }
    expect([...faults].sort()).toEqual([])
  })
})

it('covers the lists that were hit', () => {
  const places = WITH_ENTRIES.flatMap((def) => entryFields(def).map((field) => `${def.type}.${field.list}.*.${field.key}`))
  for (const known of ['ComparisonTable.rows.*.values', 'Catalog.items.*.link', 'CaseStudies.items.*.results.*.label', 'OemProcess.steps.*.stepNumber'])
    expect(places).toContain(known)
  expect(WITH_ENTRIES.length).toBeGreaterThan(30)
})
