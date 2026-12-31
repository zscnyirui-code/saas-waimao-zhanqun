// @vitest-environment happy-dom
// What a merchant does right after a drop that was refused. Puck writes its steps down after a pause, and the refused drop is
// taken out of them later still: nothing done in between may be lost, come back, or need a second press. The clock is the
// test's own, so each action lands at an exact moment.
import { BUILTIN_COMBINATIONS } from '@platform/renderer/builtin-combinations'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { type Config, type Data, Puck } from '@puckeditor/core'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => null }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => ({ ok: true, combinations: [] }) }))

import { MAX_TOTAL_BLOCKS } from '@/editor/dnd-guards'
import { EditorWindowProvider } from '@/editor/editor-window-context'
import { buildPuckConfig } from '@/editor/puck-config'
import { readyStandIns } from '@/editor/ready-combinations'
import { SectionLibrary } from '@/editor/section-library'
import { type Block, content, ROOT_ZONE, store } from './c3-pr2299-window'

const block = (type: string, id: string, props: object = {}): Block => ({
  type,
  props: { ...structuredClone(FULL_BLOCK_REGISTRY.get(type)?.defaults as object), ...props, id },
})
/** Room for one more part: the stand-in of a dragged card, or a section of the merchant's, but no combination */
const PAGE = {
  root: { props: { title: 'As opened' } },
  content: [block('Section', 'full', { children: Array.from({ length: MAX_TOTAL_BLOCKS - 2 }, (_, n) => block('Icon', `i${n}`)) })],
}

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

async function dropRefused(n = 0) {
  const { id } = BUILTIN_COMBINATIONS[n] as (typeof BUILTIN_COMBINATIONS)[number]
  const item = document.querySelector(`[data-ready-combination="${id}"]`)
  const dragged = item?.closest('[data-testid^="drawer-item:"]') ?? item?.querySelector('[data-testid^="drawer-item:"]')
  const componentType = (dragged?.getAttribute('data-testid') ?? '').slice('drawer-item:'.length)
  expect(componentType, id).not.toBe('')
  const told = notify.mock.calls.length
  await now(() => {
    store().dispatch({ type: 'insert', componentType, destinationIndex: 1, destinationZone: ROOT_ZONE, id: `dropped-${id}`, recordHistory: true })
    store().dispatch({ type: 'setUi', ui: { itemSelector: { index: 1, zone: ROOT_ZONE } } })
  })
  expect(notify.mock.calls.slice(told)).toEqual([[expect.stringContaining(`at most ${MAX_TOTAL_BLOCKS}`), 'danger']])
}

beforeEach(async () => {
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
  notify.mockClear()
  failed.mockClear()
  vi.spyOn(console, 'error').mockImplementation(failed)
  changes = []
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
  const puck = h(Puck, { config, data: structuredClone(PAGE) as Data, onChange, iframe: { enabled: false } }, h(SectionLibrary, place))
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root?.render(h(EditorWindowProvider, { value } as never, puck)))
  await pass(1_000)
  await now(() => document.querySelector<HTMLElement>('[data-section-category="ready"]')?.click())
  await pass(1_000)
  // the merchant's own last step
  await type('Mine')
  await pass(1_000)
  expect(store().history.histories).toHaveLength(2)
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/** Before Puck writes the drop down, between that and the clean-up, on their edges, and after both */
const MOMENTS = [0, 100, 200, 249, 251, 300, 399, 401, 600]

describe.each(MOMENTS)('%i ms after a refused drop', (ms) => {
  it('typing stays on the page, and is one step', async () => {
    await dropRefused()
    await pass(ms)
    await type('Typed after')
    await pass(2_000)
    expect(title()).toBe('Typed after')
    // what is handed on to be saved
    expect((changes.at(-1) as unknown as typeof PAGE).root.props.title).toBe('Typed after')
    await undo()
    expect(title()).toBe('Mine')
    await undo()
    expect(title()).toBe('As opened')
    await redo()
    await redo()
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
  })

  it('one undo takes back the last real step, and redo brings it again', async () => {
    await dropRefused()
    await pass(ms)
    await undo()
    expect(title()).toBe('As opened')
    await pass(2_000)
    expect(title()).toBe('As opened')
    await redo()
    expect(title()).toBe('Mine')
    expect(types()).toEqual(['Section'])
  })

  it('a second refused drop leaves no step either', async () => {
    await dropRefused()
    await pass(ms)
    await dropRefused(1)
    await pass(2_000)
    expect(types()).toEqual(['Section'])
    expect(title()).toBe('Mine')
    expect(store().history.histories).toHaveLength(2)
    await undo()
    expect(title()).toBe('As opened')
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

describe('steps around a refused drop', () => {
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

  it('what had been undone can still be done again', async () => {
    await undo()
    await pass(1_000)
    expect(title()).toBe('As opened')
    await dropRefused()
    await pass(2_000)
    expect(title()).toBe('As opened')
    await redo()
    expect(title()).toBe('Mine')
  })
})
