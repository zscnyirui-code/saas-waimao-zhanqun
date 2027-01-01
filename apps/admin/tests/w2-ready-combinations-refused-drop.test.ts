// @vitest-environment happy-dom
// A ready-made combination the page has no room for. Its card says so and cannot be dragged, so no drop has to be refused.
// Only a page that fills up while a card is carried can still get the stand-in of such a card; the second half puts one there
// by hand and looks at what the merchant does right after it. The clock is the test's own, so each action lands at an exact
// moment.
import { BUILTIN_COMBINATIONS } from '@platform/renderer/builtin-combinations'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { type Config, type Data, Puck } from '@puckeditor/core'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => null }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => ({ ok: true, combinations: [] }) }))

import { MAX_TOTAL_BLOCKS, measurePageTree } from '@/editor/dnd-guards'
import { EditorWindowProvider } from '@/editor/editor-window-context'
import { buildPuckConfig } from '@/editor/puck-config'
import { readyStandIns } from '@/editor/ready-combinations'
import { SectionLibrary } from '@/editor/section-library'
import { type Block, content, ROOT_ZONE, store } from './c3-pr2299-window'

const block = (type: string, id: string, props: object = {}): Block => ({
  type,
  props: { ...structuredClone(FULL_BLOCK_REGISTRY.get(type)?.defaults as object), ...props, id },
})
/** A page of one area full of icons, this many parts short of the limit; `more` stands below it */
const pageOf = (room: number, ...more: Block[]) => ({
  root: { props: { title: 'As opened' } },
  content: [
    block('Section', 'full', { children: Array.from({ length: MAX_TOTAL_BLOCKS - room - 1 - more.length }, (_, n) => block('Icon', `i${n}`)) }),
    ...more,
  ],
})
const PAGE = pageOf(1)
const FULL = `at most ${MAX_TOTAL_BLOCKS}`

let root: Root | null = null
let changes: Data[] = []
const notify = vi.fn()
const failed = vi.fn()

/** Lets this much time pass */
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
/** One press of a key or button of the editor */
const now = (does: () => void) => act(async () => does())
const title = () => (store().state.data as unknown as { root: { props: { title: string } } }).root.props.title
const type = (text: string) => now(() => store().dispatch({ type: 'replaceRoot', root: { props: { title: text } }, recordHistory: true }))
const undo = () => now(() => store().history.back())
const redo = () => now(() => store().history.forward())
const addSpacer = () =>
  now(() => store().dispatch({ type: 'insert', componentType: 'Spacer', destinationIndex: 1, destinationZone: ROOT_ZONE, id: 'mine', recordHistory: true }))
const types = () => content().map((part) => part.type)

const card = (id: string) => document.querySelector<HTMLElement>(`[data-ready-combination="${id}"]`)
const button = (id: string) => card(id)?.querySelector<HTMLElement>('[role="button"]') as HTMLElement
/** What Puck drags: its own element around the card */
function handle(id: string): HTMLElement {
  const found = card(id)?.closest('[data-testid^="drawer-item:"]') ?? card(id)?.querySelector('[data-testid^="drawer-item:"]')
  if (!found) throw new Error(`${id} is no item of Puck's list`)
  return found as HTMLElement
}
const dragging = () => document.querySelector('[data-dnd-dragging]') !== null
/** Presses on the card and moves away, as a hand does, lets go again, and tells whether Puck took it for a drag */
async function pull(id: string): Promise<boolean> {
  const send = (target: EventTarget, name: string, x: number) =>
    now(() => {
      const at = { clientX: x, clientY: 100, pointerId: 1, isPrimary: true, button: 0, buttons: name === 'pointerup' ? 0 : 1 }
      target.dispatchEvent(new PointerEvent(name, { bubbles: true, cancelable: true, ...at }))
    })
  await send(button(id), 'pointerdown', 100)
  await pass(300)
  for (const x of [120, 160, 220]) await send(document.body, 'pointermove', x)
  await pass(300)
  const started = dragging()
  await send(document.body, 'pointerup', 220)
  await pass(1_000)
  expect(dragging(), 'the drag is over').toBe(false)
  return started
}

/** Puts the stand-in of a card on the page the way Puck does when a card lands, though this one could not be dragged */
async function dropRefused(n = 0) {
  const { id } = BUILTIN_COMBINATIONS[n] as (typeof BUILTIN_COMBINATIONS)[number]
  const componentType = (handle(id).getAttribute('data-testid') ?? '').slice('drawer-item:'.length)
  expect(componentType, id).not.toBe('')
  const told = notify.mock.calls.length
  await now(() => {
    store().dispatch({ type: 'insert', componentType, destinationIndex: 1, destinationZone: ROOT_ZONE, id: `dropped-${id}`, recordHistory: true })
    store().dispatch({ type: 'setUi', ui: { itemSelector: { index: 1, zone: ROOT_ZONE } } })
  })
  expect(notify.mock.calls.slice(told)).toEqual([[expect.stringContaining(FULL), 'danger']])
}
/** Undoes to an earlier real step. ALLOWED LEFTOVER: a stand-in put on a full page leaves at most one step that changes nothing. */
async function undoTo(text: string, leftovers = 1) {
  for (let extra = leftovers; ; extra -= 1) {
    const before = JSON.stringify(store().state.data)
    await undo()
    if (title() === text) return
    expect(extra, `an undo that does not reach "${text}"`).toBeGreaterThan(0)
    // the extra step is one that changes nothing, never a page the merchant did not make
    expect(JSON.stringify(store().state.data)).toBe(before)
  }
}
/** Neither on the page, nor in a step, nor in what is handed on to be saved */
const noStandIn = () => {
  const steps = store().history.histories as { state?: { data?: unknown } }[]
  expect(JSON.stringify([changes.at(-1), store().state.data, steps.map(({ state }) => state?.data)])).not.toContain('"type":"ready:')
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  // happy-dom has no animations, and dnd-kit asks for them when a drag starts
  Object.assign(document, { getAnimations: () => [] })
  Object.assign(Element.prototype, {
    animate: () => ({ finished: Promise.resolve(), cancel() {}, finish() {}, addEventListener() {}, removeEventListener() {} }),
  })
  notify.mockClear()
  failed.mockClear()
  vi.spyOn(console, 'error').mockImplementation(failed)
  changes = []
})
/** The library beside this page, on its part with the ready-made combinations */
async function open(page: object = PAGE) {
  const place = { uiLocale: 'en', contentLocale: 'en', canEdit: true, siteId: null, pageId: null, requiredBlockIds: [] } as const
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
  const known = buildPuckConfig(FULL_BLOCK_REGISTRY, { locale: 'en', contentLocale: 'en', requiredBlockIds: [], sampleContent: true })
  const config: Config = { ...known, components: { ...known.components, ...readyStandIns('en') } }
  const onChange = (data: Data) => void changes.push(data)
  // the page itself is not drawn: only what it holds matters here
  const puck = h(Puck, { config, data: structuredClone(page) as unknown as Data, onChange, iframe: { enabled: false } }, h(SectionLibrary, place))
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root?.render(h(EditorWindowProvider, { value } as never, puck)))
  await pass(1_000)
  await now(() => document.querySelector<HTMLElement>('[data-section-category="ready"]')?.click())
  await pass(1_000)
}
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const small = BUILTIN_COMBINATIONS.reduce((a, b) => (b.blocks.length < a.blocks.length ? b : a))
const partsOf = async (id: string) => {
  await open(pageOf(200))
  const before = measurePageTree(store().state.data).totalBlocks
  await now(() => button(id).click())
  await pass(1_000)
  const parts = measurePageTree(store().state.data).totalBlocks - before
  await act(async () => root?.unmount())
  document.body.replaceChildren()
  return parts
}

describe('a card with no room on the page', () => {
  it.each([
    ['full', 0],
    ['one part short of full', 1],
  ])('cannot be dragged, by hand or by key, and says why: a page that is %s', async (_name, room) => {
    await open(pageOf(room))
    const before = JSON.stringify(store().state.data)
    for (const { id } of BUILTIN_COMBINATIONS) {
      expect(handle(id).getAttribute('aria-disabled'), id).toBe('true')
      expect(await pull(id), id).toBe(false)
      for (const key of ['Enter', ' ']) {
        await now(() => handle(id).dispatchEvent(new KeyboardEvent('keydown', { key, code: key === ' ' ? 'Space' : key, bubbles: true, cancelable: true })))
        await pass(300)
        expect(dragging(), `${id} ${key}`).toBe(false)
      }
      // said on the card and to a screen reader, before anything is tried
      expect(card(id)?.textContent, id).toContain(FULL)
      expect(button(id).getAttribute('aria-label'), id).toContain(FULL)
    }
    expect(JSON.stringify(store().state.data)).toBe(before)
    expect(store().history.histories).toHaveLength(1)
  })

  it('says the same when it is clicked, and keeps the focus', async () => {
    await open(pageOf(1))
    button(small.id).focus()
    notify.mockClear()
    await now(() => button(small.id).click())
    await pass(1_000)
    expect(notify.mock.calls).toEqual([[expect.stringContaining(FULL), 'danger']])
    expect(types()).toEqual(['Section'])
    expect(document.activeElement).toBe(button(small.id))
  })

  it('can be dragged when it just fits, not when it is one part too large, and again once a section is removed', async () => {
    const parts = await partsOf(small.id)
    expect(parts).toBeGreaterThanOrEqual(2)
    // exactly enough room
    await open(pageOf(parts, block('Spacer', 'spare')))
    expect(card(small.id)?.textContent).not.toContain(FULL)
    expect(await pull(small.id)).toBe(true)
    // the page grows by one part
    const element = button(small.id)
    element.focus()
    await addSpacer()
    await pass(1_000)
    expect(card(small.id)?.textContent).toContain(FULL)
    expect(await pull(small.id)).toBe(false)
    // the card is the same one all along, so a keyboard keeps its place
    expect(button(small.id)).toBe(element)
    // and shrinks again
    await now(() => store().dispatch({ type: 'remove', index: 1, zone: ROOT_ZONE, recordHistory: true }))
    await pass(1_000)
    expect(card(small.id)?.textContent).not.toContain(FULL)
    expect(handle(small.id).getAttribute('aria-disabled')).not.toBe('true')
    expect(await pull(small.id)).toBe(true)
    expect(failed).not.toHaveBeenCalled()
  })

  it('counts only what would be added: without its form, a combination can fit where it would not whole', async () => {
    const pair = BUILTIN_COMBINATIONS.find(({ blocks }) => blocks.length === 2 && blocks.some(({ type: kind }) => /^(Inquiry|Contact)Form$/.test(kind)))
    if (!pair) throw new Error('no combination of a section and a form')
    await open(pageOf(1, block('InquiryForm', 'form')))
    expect(card(pair.id)?.textContent).not.toContain(FULL)
    expect(await pull(pair.id)).toBe(true)
    await now(() => button(pair.id).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
    await pass(1_000)
    expect(measurePageTree(store().state.data).totalBlocks).toBe(MAX_TOTAL_BLOCKS)
  })
})

/** Until Puck writes a step down (250 ms), after that, and around the moment a clean-up of the steps once ran */
const MOMENTS = [0, 100, 200, 249, 251, 300, 399, 401, 600]
const withMine = async () => {
  await open()
  // the merchant's own last step
  await type('Mine')
  await pass(1_000)
  expect(store().history.histories).toHaveLength(2)
}

// ALLOWED LEFTOVER, here and below: one undo step that changes nothing for each such drop, and no redo of what was undone
// before it, as after any insert. Not allowed: a lost edit, a page nobody made, a stand-in on the page, in a step or in what
// is saved.
describe.each(MOMENTS)('%i ms after a stand-in was put on a page with no room', (ms) => {
  beforeEach(withMine)

  it('the page is as it was, the merchant is told, and the focus stays', async () => {
    const before = JSON.stringify(store().state.data)
    const focused = button(small.id)
    focused.focus()
    failed.mockClear()
    await dropRefused()
    await pass(ms)
    expect(JSON.stringify(store().state.data)).toBe(before)
    await pass(2_000)
    expect(JSON.stringify(store().state.data)).toBe(before)
    noStandIn()
    expect(document.activeElement).toBe(focused)
    expect(focused.isConnected).toBe(true)
    expect(failed).not.toHaveBeenCalled()
    await undoTo('As opened')
  })

  it('typing stays on the page, and is one step', async () => {
    await dropRefused()
    await pass(ms)
    await type('Typed after')
    await pass(2_000)
    expect(title()).toBe('Typed after')
    // what is handed on to be saved
    expect((changes.at(-1) as unknown as typeof PAGE).root.props.title).toBe('Typed after')
    noStandIn()
    await undo()
    expect(title()).toBe('Mine')
    await redo()
    expect(title()).toBe('Typed after')
    await undo()
    await undoTo('As opened')
    for (let n = 0; n < 3; n += 1) await redo()
    expect(title()).toBe('Typed after')
  })

  it('a section that is added stays, and is one step', async () => {
    await dropRefused()
    await pass(ms)
    await addSpacer()
    await pass(2_000)
    expect(types()).toEqual(['Section', 'Spacer'])
    await undo()
    expect(types()).toEqual(['Section'])
    expect(title()).toBe('Mine')
    await redo()
    expect(types()).toEqual(['Section', 'Spacer'])
    noStandIn()
    await undo()
    await undoTo('As opened')
  })

  it('undo reaches the step before, and the page stays there', async () => {
    await dropRefused()
    await pass(ms)
    await undoTo('As opened')
    await pass(2_000)
    expect(title()).toBe('As opened')
    expect(types()).toEqual(['Section'])
    noStandIn()
  })

  it('a second one changes nothing either', async () => {
    await dropRefused()
    await pass(ms)
    await dropRefused(1)
    await pass(2_000)
    expect(types()).toEqual(['Section'])
    expect(title()).toBe('Mine')
    noStandIn()
    await undoTo('As opened', 2)
  })

  it('the editor can be closed: nothing is changed or fails afterwards', async () => {
    await dropRefused()
    await pass(ms)
    await act(async () => root?.unmount())
    const before = changes.length
    failed.mockClear()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(changes.slice(before)).toEqual([])
    expect(failed).not.toHaveBeenCalled()
    expect(JSON.stringify(changes.at(-1))).not.toContain('"type":"ready:')
    expect((changes.at(-1) as unknown as typeof PAGE).root.props.title).toBe('Mine')
  })
})

describe('steps around it', () => {
  beforeEach(withMine)

  it('typing that Puck has not written down yet is kept, as a step of its own', async () => {
    await type('Typed just before')
    await pass(100)
    await dropRefused()
    await pass(2_000)
    expect(title()).toBe('Typed just before')
    await undo()
    expect(title()).toBe('Mine')
    await redo()
    expect(title()).toBe('Typed just before')
  })

  it('after an undo, the page stays where the undo brought it', async () => {
    await undo()
    await pass(1_000)
    expect(title()).toBe('As opened')
    await dropRefused()
    await pass(2_000)
    expect(title()).toBe('As opened')
    noStandIn()
    // whether "Mine" can be done again is open; nothing else may appear
    await redo()
    expect(['As opened', 'Mine']).toContain(title())
    expect(types()).toEqual(['Section'])
  })
})
