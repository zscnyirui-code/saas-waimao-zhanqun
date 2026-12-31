// @vitest-environment happy-dom
// Findings of the review of the ready-made combinations, in the real editor: which form counts, where a combination goes,
// what its card says, and what a drop leaves behind. happy-dom has no layout, so a drop is made with the steps Puck itself
// takes when one lands (see w2-ready-combinations-drag.test.ts).
import { BUILTIN_COMBINATIONS } from '@platform/renderer/builtin-combinations'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { type Data, Puck } from '@puckeditor/core'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { save } = vi.hoisted(() => ({ save: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => ({ ok: true, combinations: [] }) }))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: save, previewAction: vi.fn(), publishAction: vi.fn() }))
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: vi.fn() }))
vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => null }))
vi.mock('@/app/editor/canvas-site-action', () => ({ canvasSiteAction: async () => null }))
vi.mock('@/app/editor/photo-actions', () => ({ editorPhotosAction: async () => [] }))
vi.mock('@/app/editor/template-start-action', () => ({ templateChoicesAction: async () => ({ ok: false }) }))
vi.mock('@/app/editor/motion-actions', () => ({ loadMotionAction: async () => ({ ok: true, state: null }), saveMotionAction: vi.fn() }))
vi.mock('@/app/editor/lifecycle-actions', () => ({
  acquireLockAction: async () => ({ ok: true, acquired: true, holderUserId: 'u', holderName: 'Me', expiresAt: '2099-01-01T00:00:00Z' }),
  releaseLockAction: async () => ({ ok: true }),
  renewLockAction: async () => ({ ok: true }),
  lockStatusAction: async () => ({ ok: true, status: { locked: false } }),
  listPagesAction: async () => ({ ok: true, pages: [] }),
  versionHistoryAction: async () => ({ ok: true, versions: [] }),
}))

import { MAX_TOTAL_BLOCKS, measurePageTree } from '@/editor/dnd-guards'
import { EditorWindowProvider } from '@/editor/editor-window-context'
import { buildPuckConfig } from '@/editor/puck-config'
import { NEEDS_NOTE, type SampleLocale, sampleProps, sectionNeeds } from '@/editor/section-catalog'
import { SectionLibrary } from '@/editor/section-library'
import { thumbnailHtml } from '@/editor/section-thumbnail'
import {
  type Block,
  click,
  closeEditor,
  content,
  dispatch,
  editorWindow,
  loadParts,
  openEditor,
  ROOT_ZONE,
  settle,
  store,
  tool,
  until,
} from './c3-pr2299-window'

type Combination = (typeof BUILTIN_COMBINATIONS)[number]
const FORMS = ['InquiryForm', 'ContactForm']
const isForm = ({ type }: { type: string }) => FORMS.includes(type)
const withForm = BUILTIN_COMBINATIONS.filter(({ blocks }) => blocks.some(isForm))
const plain = BUILTIN_COMBINATIONS.filter(({ blocks }) => !blocks.some(isForm))
const typesOf = ({ blocks }: Combination) => blocks.map(({ type }) => type)
const first = <T>(list: readonly T[]): T => {
  const [value] = list
  if (value === undefined) throw new Error('the list is empty')
  return value
}

const block = (type: string, id: string, props: object = {}): Block => ({
  type,
  props: { ...structuredClone(FULL_BLOCK_REGISTRY.get(type)?.defaults as object), ...props, id },
})
const HERO = block('Hero', 'hero', { headline: 'Lamps' })
const PRODUCTS = block('ProductGrid', 'products')
const TEXT = block('RichText', 'text')
const FORM = block('InquiryForm', 'old-form')
const pageOf = (...blocks: Block[]) => ({ root: { props: { title: 'Home' } }, content: structuredClone(blocks) })
/** A page this many parts short of the limit: an area full of icons */
const pageWithRoom = (room: number) =>
  pageOf(block('Section', 'full', { children: Array.from({ length: MAX_TOTAL_BLOCKS - room - 1 }, (_, n) => block('Icon', `i${n}`)) }))

const types = () => content().map(({ type }) => type)
const says = () => document.body.textContent ?? ''
const card = (id: string) => editorWindow().querySelector(`[data-ready-combination="${id}"]`)
/** Anything the page or a step of its history holds that is no section of a site */
const strangers = (value: unknown): string[] =>
  [...JSON.stringify(value).matchAll(/"type":"([^"]+)","props"/g)].map((match) => String(match[1])).filter((type) => !FULL_BLOCK_REGISTRY.get(type))

beforeAll(loadParts, 60_000)
beforeEach(() => {
  save.mockReset().mockResolvedValue({ ok: true, draftVersion: 8 })
  vi.stubGlobal('fetch', async () => Response.json({ siteId: 's', themeId: 'lighting-industrial', overrides: {}, updatedAt: 't', canEdit: true }))
})
let alone: Root | null = null
afterEach(async () => {
  await act(async () => alone?.unmount())
  alone = null
  await closeEditor()
  vi.unstubAllGlobals()
})

async function openReady(page: object, options: { props?: object; locale?: 'en' | 'zh-CN' } = {}) {
  await openEditor({ page, ...options })
  await tool('add')
  await until(() => editorWindow().querySelector('[data-section-category="ready"]') !== null, 'the part with ready-made combinations')
  await click(editorWindow().querySelector('[data-section-category="ready"]'))
  await settle()
}
/** The library alone beside a page, on its part with the ready-made combinations; gives what it tells the merchant */
async function openLibrary(page: object) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const notify = vi.fn()
  const place = { uiLocale: 'en', contentLocale: 'en', canEdit: true, siteId: null, pageId: null, requiredBlockIds: ['old-form'] } as const
  const value = {
    ...place,
    tool: 'add',
    openTool: vi.fn(),
    insertPlace: 'sensible',
    openLibraryAt: vi.fn(),
    device: 'desktop',
    saveNow: async () => true,
    notify,
  }
  const config = buildPuckConfig(FULL_BLOCK_REGISTRY, { locale: 'en', contentLocale: 'en', requiredBlockIds: ['old-form'], sampleContent: true })
  const puck = h(Puck, { config, data: page as Data, iframe: { enabled: false } }, h(SectionLibrary, place))
  alone = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => alone?.render(h(EditorWindowProvider, { value } as never, puck)))
  await settle()
  await click(document.querySelector('[data-section-category="ready"]'))
  await settle()
  return notify
}
/** Another page in the same window, with nothing selected */
async function turnTo(page: object) {
  await dispatch({ type: 'setData', data: structuredClone(page) })
  await dispatch({ type: 'setUi', ui: { itemSelector: null } })
}
const add = async ({ id }: Combination) => {
  await click(card(id)?.querySelector('[role="button"]'))
  await settle()
}
const dragged = (id: string) => {
  const found = card(id)?.closest('[data-testid^="drawer-item:"]') ?? card(id)?.querySelector('[data-testid^="drawer-item:"]')
  if (!found) throw new Error(`${id} is not an item of Puck's list`)
  return found
}
async function drop({ id }: Combination, index: number, zone = ROOT_ZONE) {
  const componentType = (dragged(id).getAttribute('data-testid') ?? '').slice('drawer-item:'.length)
  await act(async () => {
    store().dispatch({ type: 'insert', componentType, destinationIndex: index, destinationZone: zone, id: `dropped-${id}`, recordHistory: true })
    store().dispatch({ type: 'setUi', ui: { itemSelector: { index, zone } } })
  })
  await settle()
}

// ---------------------------------------------------------------- 1. the form that counts

const inSection = (props: object = {}, form = FORM) => block('Section', 'box', { ...props, children: [form] })
const inColumns = (props: object = {}, form = FORM) => block('Columns', 'box', { ...props, first: [TEXT], second: [form] })
const inGrid = (props: object = {}, form = FORM) => block('Grid', 'box', { ...props, items: [form] })
const HIDDEN = { hidden: true }
const on = (device: string) => ({ _devices: { [device]: { hide: true } } })

describe('a form that some buyers cannot see is not the form of the page', () => {
  // The library in a plain Puck: the editor around it has a guard of its own for a required form that is hidden.
  it.each<[string, Block]>([
    ['hidden itself', block('InquiryForm', 'old-form', HIDDEN)],
    ['a hidden contact form', block('ContactForm', 'old-form', HIDDEN)],
    ['in a hidden area', inSection(HIDDEN)],
    ['in hidden columns', inColumns(HIDDEN)],
    ['in a hidden row', inGrid(HIDDEN)],
    ['deep in a hidden area', block('Section', 'outer', { ...HIDDEN, children: [inColumns()] })],
    ['hidden on phones', block('InquiryForm', 'old-form', on('phone'))],
    ['hidden on computers', block('InquiryForm', 'old-form', on('desktop'))],
    ['hidden on tablets', block('InquiryForm', 'old-form', on('tablet'))],
    ['in an area hidden on phones', inSection(on('phone'))],
    ['in columns hidden on computers', inColumns(on('desktop'))],
    ['hidden on phones, in an area everybody sees', inSection({}, block('InquiryForm', 'old-form', on('phone')))],
  ])('%s: the combination brings its own', async (_name, hidden) => {
    const combination = first(withForm)
    const notify = await openLibrary(pageOf(TEXT, hidden))
    await click(document.querySelector(`[data-ready-combination="${combination.id}"] [role="button"]`))
    await settle()
    expect(types().toSorted()).toEqual(['RichText', hidden.type, ...typesOf(combination)].toSorted())
    expect(notify.mock.calls).toEqual([[`Added: ${combination.name.en}`, 'success']])
  })

  it.each<[string, Block]>([
    ['hidden itself', block('ContactForm', 'old-form', HIDDEN)],
    ['hidden on phones', block('ContactForm', 'old-form', on('phone'))],
    ['in a hidden area', inSection(HIDDEN)],
    ['in columns hidden on computers', inColumns(on('desktop'))],
  ])('%s: so does one that is dropped in the editor', async (_name, hidden) => {
    const combination = first(withForm)
    await openReady(pageOf(TEXT, hidden))
    await drop(combination, 1)
    expect(types()).toEqual(['RichText', ...typesOf(combination), hidden.type])
    expect(says()).not.toMatch(/already has an inquiry form/i)
  })

  it.each<[string, Block[]]>([
    ['in an area', [inSection()]],
    ['in columns', [inColumns()]],
    ['in a row', [inGrid()]],
    ['in columns in an area', [block('Section', 'outer', { children: [inColumns()] })]],
    ['only moved on phones', [block('InquiryForm', 'old-form', { _devices: { phone: { move: -1 } } })]],
    ['said not to be hidden', [block('InquiryForm', 'old-form', { hidden: false, _devices: { phone: { hide: false } } })]],
    ['next to a hidden one', [block('ContactForm', 'other', HIDDEN), FORM]],
  ])('one that everybody sees still counts: %s', async (_name, has) => {
    const combination = first(withForm)
    const rest = typesOf(combination).filter((type) => !FORMS.includes(type))
    await openReady(pageOf(TEXT, ...has))
    await drop(combination, 1)
    expect(types()).toEqual(['RichText', ...rest, ...has.map(({ type }) => type)])
    expect(says()).toMatch(/already has an inquiry form/i)
  })
})

// ---------------------------------------------------------------- 2 and 3. what a combination shows

const drawnIn = (combination: Combination, locale: SampleLocale): HTMLElement => {
  const blocks = combination.blocks.map(({ type, variant, props }, n) => {
    const def = FULL_BLOCK_REGISTRY.get(type)
    if (!def) throw new Error(type)
    return { type, props: { ...sampleProps(def, locale), ...props, ...(variant ? { _variant: variant } : {}), id: `${combination.id}-${n}` } }
  })
  const page = document.createElement('main')
  page.innerHTML = thumbnailHtml(blocks, locale as 'en')
  return page
}
const readable = (element: Element | null) => (element?.textContent ?? '').replace(/\s+/g, ' ').trim()

it.each(BUILTIN_COMBINATIONS.map((combination) => [combination.id, combination] as const))('lines up with the page: %s', (_id, combination) => {
  const page = drawnIn(combination, 'en')
  expect(page.children.length).toBeGreaterThan(0)
  const loose = [...page.querySelectorAll('a, button, h1, h2, h3, h4, p, ul, ol, dl, table, form, input, hr, svg')].filter(
    // the last three set the width of the text themselves (storefront-css.ts)
    (element) => !element.closest('.container, .block-columns, .block-grid, .block-spacer'),
  )
  expect(loose.map((element) => element.outerHTML.slice(0, 80))).toEqual([])
})

/** What a name promises, and a word for it that a buyer finds on the page */
const PROMISES: readonly (readonly [string, named: RegExp, shown: RegExp])[] = [
  ['samples', /sample|样品|樣品/i, /sample|样品|樣品/i],
  ['trade terms', /\bterms\b|条款|條款/i, /trade terms|terms of|incoterm|\b(EXW|FOB|CIF|DDP)\b|payment|delivery|shipping|贸易|付款|交货|运输|貿易|交貨|運輸/i],
  ['order sizes', /order size|quantit|数量|數量/i, /quantit|pieces|数量|數量/i],
  ['packing', /packing|包装|包裝/i, /pack|包装|包裝/i],
  ['certificates', /certificate|证书|證書/i, /certificate|证书|證書/i],
  ['history', /history|历程|歷程/i, /history|历程|歷程/i],
  ['a team', /\bteam\b|团队|團隊/i, /team|团队|團隊/i],
  ['an address', /address|地址/i, /address|地址/i],
  ['WhatsApp', /whatsapp/i, /whatsapp/i],
]

describe.each(['en', 'zh-CN', 'zh-TW'] as const)('in %s', (locale) => {
  it.each(BUILTIN_COMBINATIONS.map((combination) => [combination.name[locale], combination] as const))('"%s" shows what it says', (name, combination) => {
    const page = drawnIn(combination, locale)
    for (const [what, named, shown] of PROMISES) if (named.test(name)) expect(readable(page), what).toMatch(shown)
    // and no section is headed by samples where the name speaks of something else
    const headings = [...page.querySelectorAll('h1, h2')].map(readable)
    if (!/sample|样品|樣品/i.test(name)) expect(headings.filter((text) => /sample|样品|樣品/i.test(text))).toEqual([])
  })

  it('no two open with the same heading', () => {
    const opened = new Map<string, string[]>()
    for (const combination of BUILTIN_COMBINATIONS) {
      const heading = readable(drawnIn(combination, locale).querySelector('h1, h2, h3'))
      expect(heading, combination.id).not.toBe('')
      opened.set(heading, [...(opened.get(heading) ?? []), combination.id])
    }
    expect([...opened].filter(([, ids]) => ids.length > 1)).toEqual([])
  })
})

// ---------------------------------------------------------------- 4 and 5. what a drop leaves behind

describe('a drop', () => {
  const ICON = block('Icon', 'icon')
  it.each<[string, Block, string, number]>([
    ['an area', block('Section', 'box', { children: [ICON] }), 'box:children', 1],
    ['the second column', block('Columns', 'box', { first: [ICON], second: [] }), 'box:second', 0],
    ['a row in an area', block('Section', 'outer', { children: [block('Grid', 'box', { items: [ICON] })] }), 'box:items', 0],
  ])('into %s lands right after it, and leaves it as it was', async (_name, container, zone, index) => {
    const combination = first(plain)
    await openReady(pageOf(HERO, container, TEXT))
    const before = structuredClone(content()[1])
    await drop(combination, index, zone)
    expect(types()).toEqual(['Hero', container.type, ...typesOf(combination), 'RichText'])
    expect(content()[1]).toEqual(before)
    expect(strangers(content())).toEqual([])
    // and the last part of it is what is selected, not the container
    expect(store().state.ui.itemSelector).toEqual({ index: 1 + combination.blocks.length, zone: ROOT_ZONE })
  })

  it.each([
    ['full', 0],
    ['one part short of full', 1],
  ])(
    'has no card to start from on a page that is %s',
    async (_name, room) => {
      await openReady(pageWithRoom(room))
      expect(measurePageTree(store().state.data).totalBlocks).toBe(MAX_TOTAL_BLOCKS - room)
      for (const { id } of BUILTIN_COMBINATIONS) {
        expect(dragged(id).getAttribute('aria-disabled'), id).toBe('true')
        expect(readable(card(id)), id).toContain(`at most ${MAX_TOTAL_BLOCKS}`)
      }
    },
    120_000,
  )

  const title = () => (store().state.data as unknown as { root: { props: { title: string } } }).root.props.title
  /** A card's stand-in put on the page as if the page had filled up while the card was carried, after an edit of the merchant's */
  async function forceOnto(room: number) {
    await openReady(pageWithRoom(room))
    expect(measurePageTree(store().state.data).totalBlocks).toBe(MAX_TOTAL_BLOCKS - room)
    // a change of the merchant's own, which has to stay within reach
    await settle(400)
    await dispatch({ type: 'replaceRoot', root: { props: { title: 'Changed by me' } }, recordHistory: true })
    await settle(400)
    const before = structuredClone(content())
    const steps = store().history.histories.length
    const focused = card(first(plain).id)?.querySelector<HTMLElement>('[role="button"]')
    focused?.focus()
    // as if the page had filled up while the card was carried
    await drop(first(plain), 1)
    await settle(400)
    expect(content()).toEqual(before)
    expect(title()).toBe('Changed by me')
    return { before, steps, focused }
  }

  it('that lands all the same one part short of full changes nothing, and the earlier step stays within reach', async () => {
    const { before, steps, focused } = await forceOnto(1)
    expect.soft(says()).toContain(`at most ${MAX_TOTAL_BLOCKS}`)
    expect.soft(says()).not.toContain('Blocked:')
    expect.soft(focused?.isConnected).toBe(true)
    expect.soft(document.activeElement).toBe(focused)
    // ALLOWED LEFTOVER: one step that changes nothing, as the drop could not have been started by hand
    expect(store().history.histories.length - steps).toBeLessThanOrEqual(1)
    const written = store().history.histories as { state?: { data?: unknown } }[]
    expect(strangers(written.map(({ state }) => state?.data))).toEqual([])
    await act(async () => store().history.back())
    if (title() !== 'Home') await act(async () => store().history.back())
    await settle()
    expect(title()).toBe('Home')
    expect(content()).toEqual(before)
    await until(() => save.mock.calls.length > 0, 'saving', 8_000)
    expect(strangers(save.mock.calls)).toEqual([])
  }, 120_000)

  // On a page with exactly 500 parts even the stand-in is one too many. The editor's own guard answers, as it does for any
  // single section: it says so and loads the canvas again. The undo steps and the focus are lost there because of that
  // existing guard, which is not part of the ready-made combinations; nothing a merchant does by hand is known to lead here.
  // The page, the merchant's edits and what is saved have to hold all the same.
  it('that lands all the same on a full page changes nothing, says why, and keeps every edit', async () => {
    const { before } = await forceOnto(0)
    expect(says()).toContain(`maximum block count is ${MAX_TOTAL_BLOCKS}`)
    expect(strangers(content())).toEqual([])
    // the page can still be edited, and is saved with that edit and without the stand-in
    await dispatch({ type: 'replaceRoot', root: { props: { title: 'Changed again' } }, recordHistory: true })
    await until(() => JSON.stringify(save.mock.calls.at(-1) ?? '').includes('Changed again'), 'saving', 8_000)
    expect(title()).toBe('Changed again')
    expect(content()).toEqual(before)
    expect(strangers(save.mock.calls)).toEqual([])
    const saved = JSON.stringify(save.mock.calls.at(-1))
    for (const id of ['full', 'i0', `i${MAX_TOTAL_BLOCKS - 2}`]) expect(saved).toContain(`"id":"${id}"`)
  }, 120_000)

  it('leaves no stand-in in what is saved', async () => {
    await openReady(pageOf(HERO, TEXT))
    await drop(first(plain), 1)
    await until(() => save.mock.calls.length > 0, 'saving', 8_000)
    expect(strangers(save.mock.calls)).toEqual([])
    expect(JSON.stringify(save.mock.calls.at(-1))).toContain(`"type":"${typesOf(first(plain))[0]}"`)
  })
})

describe('a member who may only read', () => {
  it('can neither drag nor add one', async () => {
    await openReady(pageOf(HERO, TEXT))
    for (const { id } of BUILTIN_COMBINATIONS) expect(dragged(id).getAttribute('aria-disabled'), id).not.toBe('true')
    await closeEditor()
    await openReady(pageOf(HERO, TEXT), { props: { canEdit: false } })
    for (const combination of BUILTIN_COMBINATIONS) {
      expect(dragged(combination.id).getAttribute('aria-disabled'), combination.id).toBe('true')
      expect(card(combination.id)?.querySelectorAll('[role="button"], button, [tabindex="0"]'), combination.id).toHaveLength(0)
      await click(card(combination.id)?.querySelector('p'))
    }
    expect(types()).toEqual(['Hero', 'RichText'])
  })
})

// ---------------------------------------------------------------- 6. what a card says

it.each(['en', 'zh-CN'] as const)('a card says what is still an example, as the card of a single section does: %s', async (locale) => {
  await openReady(pageOf(TEXT), { locale, props: { uiLocale: locale } })
  const notes = Object.values(NEEDS_NOTE).map((note) => note[locale])
  let noted = 0
  for (const combination of BUILTIN_COMBINATIONS) {
    const needs = new Set(
      typesOf(combination)
        .map(sectionNeeds)
        .filter((need) => need !== undefined),
    )
    const texts = [readable(card(combination.id)), card(combination.id)?.querySelector('[role="button"]')?.getAttribute('aria-label') ?? '']
    for (const text of texts) {
      if (needs.size === 0)
        expect(
          notes.filter((note) => text.includes(note)),
          combination.id,
        ).toEqual([])
      // examples to replace say more than example pictures do
      for (const need of needs) if (need !== 'pictures' || needs.size === 1) expect(text, combination.id).toContain(NEEDS_NOTE[need][locale])
    }
    if (needs.size > 0) noted += 1
  }
  expect(noted).toBeGreaterThan(0)
})

// ---------------------------------------------------------------- 7. where it goes

describe('without a place chosen', () => {
  const BAR = block('InquiryBar', 'bar')
  it.each<[string, Block[]]>([
    ['a headline and products', [HERO, PRODUCTS]],
    ['a form at the end', [HERO, PRODUCTS, TEXT, FORM]],
    ['a bar at the bottom', [HERO, PRODUCTS, BAR]],
  ])(
    'each goes to one sensible place on a page with %s',
    async (_name, blocks) => {
      await openReady(pageOf(...blocks))
      const last = blocks.findLastIndex(({ type }) => type !== 'InquiryForm' && type !== 'InquiryBar')
      const wrong: string[] = []
      for (const combination of BUILTIN_COMBINATIONS) {
        await turnTo(pageOf(...blocks))
        await add(combination)
        const old = new Set(blocks.map(({ props }) => props.id))
        const at = content().findIndex(({ props }) => !old.has(props.id))
        const added = content().slice(at, at + content().length - blocks.length)
        // whole, in one piece
        expect(
          added.some(({ props }) => old.has(props.id)),
          combination.id,
        ).toBe(false)
        expect(added.length, combination.id).toBeGreaterThan(0)
        // what opens a page stays above its content, everything else follows the content and leads to the form
        const right = combination.group === 'opening' ? at <= 1 : at === last + 1
        if (!right) wrong.push(`${combination.id} at ${at}`)
      }
      expect(wrong).toEqual([])
    },
    120_000,
  )
})
