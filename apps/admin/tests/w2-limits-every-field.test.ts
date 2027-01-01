// @vitest-environment happy-dom
// Every text a merchant can type takes exactly as many characters as the schema allows: the last one goes in, the next does not.
// The fields are found by typing: what is typed is looked for in the page, and the schema is asked for the limit of that place.
// So a new block or a new text is covered without touching this file. Real easy editor, real Puck; the server is replaced.
import { MESSAGES } from '@platform/i18n'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { type PageData, pageRootSchema } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { SimpleMode } from '@/app/editor/simple-mode'
import { closeEditor, content, loadParts, openEditor, select, store } from './c3-pr2299-window.ts'
import {
  ADDRESS,
  cursor,
  defOf,
  examplesOf,
  type Field,
  fieldsIn,
  fieldWith,
  insert,
  jsonOf,
  limitAt,
  panel,
  paste,
  pathOf,
  seen,
  textsOf,
  unfold,
  valueAt,
} from './w2-limits-kit.ts'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: vi.fn(), previewAction: vi.fn(), publishAction: vi.fn() }))
vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => null }))
vi.mock('@/app/editor/canvas-site-action', () => ({ canvasSiteAction: async () => null }))
vi.mock('@/app/editor/photo-actions', () => ({ editorPhotosAction: async () => [] }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => ({ ok: true, combinations: [] }) }))

/** Fills one field to its limit and one over; what is wrong, in words */
async function wrong(field: Field, limit: number, now: () => unknown): Promise<string | null> {
  const full = (field.type === 'url' ? ADDRESS : '').padEnd(limit, 'x')
  await cursor(field, 'all')
  await insert(field, full)
  if (now() !== full) return `does not take ${limit}`
  await cursor(field, 'end')
  await insert(field, 'y')
  const kept = now()
  return kept === full ? null : `limit ${limit}, kept ${String(kept).length}`
}

beforeEach(() => vi.stubGlobal('fetch', async () => new Response(null, { status: 404 })))
afterEach(async () => {
  await closeEditor()
  vi.unstubAllGlobals()
})

/** Texts that have a limit and no field in the settings */
const noField: string[] = []
const covered = new Set<string>()
/** Known to have none: a value beside a confirmed fact, a list or a link inside an entry of a list, what the chat may quote */
const KNOWN = [/^SpecTable\.source\.rows/, /^Pricing\.plan\.(?!tiers)/, /\*\..+\.\*$/, /\*\.link\.href$/, /\*\.results\./, /publishedFactsSummary/]

beforeAll(loadParts, 60_000)
describe.each(FULL_BLOCK_REGISTRY.list().map((def) => [def.type, def] as const))('%s', (type, def) => {
  it('takes what the schema takes, in the settings', { timeout: 120_000 }, async () => {
    const json = jsonOf(def.props)
    const examples = examplesOf(def)
    await openEditor({
      page: { root: { props: { title: 'Home' } }, content: examples.map((props, n) => ({ type, props: { ...structuredClone(props), id: `s${n}` } })) },
      props: { persisted: undefined },
    })
    const faults: string[] = []
    const reached = new Set<string>()
    for (const [at, props] of examples.entries()) {
      await select(at)
      await unfold()
      for (const words of fieldsIn(panel()).map((field) => field.value)) {
        const path = words === '' ? null : pathOf(props, words)
        const place = path?.join('.').replace(/\.\d+(?=\.|$)/g, '.*')
        const limit = path && limitAt(json, path)
        // formatted text has a test of its own below
        if (!path || !place || typeof limit !== 'number' || place.includes('.blocks.') || reached.has(place)) continue
        reached.add(place)
        covered.add(`${type}.${place}`)
        const fault = await wrong(fieldWith(words), limit, () => valueAt(content()[at]?.props, path))
        if (fault) faults.push(`${place}: ${fault}`)
      }
    }
    noField.push(...textsOf(def).flatMap((place) => (reached.has(place) || limitAt(json, place.split('.')) === undefined ? [] : [`${type}.${place}`])))
    expect(faults).toEqual([])
  })
})

it('has found a field for every other text that has a limit', () => {
  expect(noField.filter((place) => !KNOWN.some((known) => known.test(place)))).toEqual([])
  expect(covered.size).toBeGreaterThan(200)
})

// 4000 is the limit of one piece of a paragraph, not of the answer: the schema takes 200 pieces a paragraph and 400 paragraphs
it.each([
  ['Faq', 'answer'],
  ['Accordion', 'body'],
  ['Tabs', 'content'],
] as const)('%s: formatted text that the schema takes is kept whole, and nothing is said of a cut', async (type, key) => {
  const [props] = examplesOf(defOf(type))
  const long = [1900, 1900, 1018].map((length, n) => 'wvz'.charAt(n).repeat(length))
  const first = { type, props: { ...structuredClone(props), id: 's0' } }
  Object.assign((first.props as unknown as { items: object[] }).items[0] as object, {
    [key]: { blocks: long.slice(0, 2).map((text) => ({ type: 'p', children: [{ text }] })) },
  })
  await openEditor({ page: { root: { props: { title: 'Home' } }, content: [first] }, props: { persisted: undefined } })
  await select(0)
  const field = () => fieldsIn(panel()).find((one) => one.value.startsWith('w')) as Field
  const paragraphs = () => {
    const { id: _id, ...now } = content()[0]?.props ?? {}
    expect(defOf(type).props.safeParse(now).error?.issues ?? []).toEqual([])
    const doc = valueAt(now, ['items', '0', key]) as { blocks: { children: { text: string }[] }[] }
    return doc.blocks.map((one) => one.children.map((piece) => piece.text).join('')).map((text) => `${text.charAt(0)} ${text.length}`)
  }
  await cursor(field(), 'end')
  await paste(field(), `\n\n${long[2]}`)
  expect(paragraphs()).toEqual(['w 1900', 'v 1900', 'z 1018'])
  await cursor(field(), 'end')
  await paste(field(), 'z'.repeat(4001))
  expect(paragraphs()).toEqual(['w 1900', 'v 1900', 'z 5019'])
  expect(seen('[role="status"]').filter((said) => said.includes('cut'))).toEqual([])
})

it('the title and the description of the page take what the page schema takes', async () => {
  await openEditor({ page: { root: { props: { title: 'qz1', description: 'qz2' } }, content: [] }, view: 'advanced', props: { persisted: undefined } })
  const root = () => store().state.data as unknown as { root: { props: Record<string, unknown> } }
  const faults: string[] = []
  for (const [key, words] of [
    ['title', 'qz1'],
    ['description', 'qz2'],
  ] as const) {
    const fault = await wrong(fieldWith(words), limitAt(jsonOf(pageRootSchema), ['props', key]) as number, () => root().root.props[key])
    if (fault) faults.push(`${key}: ${fault}`)
  }
  expect(faults).toEqual([])
})

/** The page as the editor for phones has changed it */
let phonePage: PageData
function Phone() {
  const [now, setNow] = useState(phonePage)
  phonePage = now
  return h(SimpleMode, { page: now, locale: 'en', requiredBlockIds: [], onChange: setNow })
}
it('the editor for phones takes the same', { timeout: 120_000 }, async () => {
  const blocks = FULL_BLOCK_REGISTRY.list().map((def) => ({ type: def.type, props: { ...examplesOf(def)[0], id: def.type } }))
  phonePage = { root: { props: { title: 'Home' } }, content: blocks } as unknown as PageData
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => root.render(h(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' } as never, h(Phone))))
  const faults: string[] = []
  let count = 0
  for (const [at, { type, props }] of blocks.entries()) {
    const open = host.querySelector<HTMLElement>(`[aria-controls="edit-${type}"]`)
    await act(async () => open?.click())
    for (const words of fieldsIn(host).map((field) => field.value)) {
      const path = pathOf(props, words)
      const limit = path && limitAt(jsonOf(defOf(type).props), path)
      if (!path || typeof limit !== 'number') continue
      count++
      const fault = await wrong(fieldWith(words, host), limit, () => valueAt((phonePage.content[at] as { props: unknown }).props, path))
      if (fault) faults.push(`${type}.${path}: ${fault}`)
    }
    await act(async () => open?.click())
  }
  await act(async () => root.unmount())
  expect(count).toBeGreaterThan(100)
  expect(faults).toEqual([])
})
