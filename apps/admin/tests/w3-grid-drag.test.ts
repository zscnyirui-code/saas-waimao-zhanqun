// @vitest-environment happy-dom
// The handle of a grid item let go where a row or a column visibly ends: the item then ends there too, whatever the
// heights of the rows. The rows of a real grid differ: a picture is tall, a line of text is not. Real Puck; the boxes and
// the rows of the grid are given here, as a browser would report them. Real pixels: e2e/editor-tile-grid.spec.ts.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { type Data, Puck, type PuckAction } from '@puckeditor/core'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEditorOverrides } from '@/editor/editor-overrides'
import { EditorWindowProvider, type EditorWindowState } from '@/editor/editor-window-context'
import { buildPuckConfig } from '@/editor/puck-config'
import { SectionToolbar } from '@/editor/section-toolbar'

type Block = { type: string; props: Record<string, unknown> }
type Size = readonly [cols: number, rows: number]
const text = (id: string, [cols, rows]: Size = [1, 1]): Block => ({
  type: 'Heading',
  props: { id, _v: 1, text: `Words of ${id}`, level: 'h3', align: 'start', ...(cols * rows > 1 ? { _place: { cols, rows } } : {}) },
})

// The clock of the editor runs fast here: every wait below is as long as it says for every timer of Puck and of the editor,
// in the same order, and about a tenth of it for the run. What is no timer (React, promises) takes the time it takes.
const realInterval = globalThis.setInterval
const stopReal = globalThis.clearInterval
let clock: ReturnType<typeof setInterval>
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  clock = realInterval(() => vi.advanceTimersByTime(10), 1)
})
afterAll(() => {
  stopReal(clock)
  vi.useRealTimers()
})

let host: HTMLDivElement
let root: Root
let now: Data
const settle = (ms = 40) => act(() => new Promise((done) => setTimeout(done, ms)))
const dispatch = (action: unknown) =>
  act(async () =>
    (
      window as unknown as { __PUCK_INTERNAL_DO_NOT_USE: { appStore: { getState: () => { dispatch: (action: PuckAction) => void } } } }
    ).__PUCK_INTERNAL_DO_NOT_USE.appStore
      .getState()
      .dispatch(action as PuckAction),
  )

const GAP = 16
const CELL = 200
const COLUMNS = [CELL, CELL, CELL]
const sum = (sizes: readonly number[]) => sizes.reduce((all, size) => all + size, 0) + (sizes.length - 1) * GAP
/** Where the nth row or column begins and ends */
const starts = (sizes: readonly number[], n: number) => (n === 0 ? 0 : sum(sizes.slice(0, n)) + GAP)
const ends = (sizes: readonly number[], n: number) => sum(sizes.slice(0, n + 1))

/**
 * A grid of three columns with rows of these heights. `a` stands in the first cells at `size` (its own height may be less
 * than its row's), the other items fill the rest one by one.
 */
async function open(
  rows: readonly number[],
  { size = [1, 1], own, columns = COLUMNS, rtl = false }: { size?: Size; own?: number; columns?: readonly number[]; rtl?: boolean } = {},
) {
  const cells = rows.flatMap((_, y) => [0, 1, 2].map((x) => ({ x, y }))).filter(({ x, y }) => x >= size[0] || y >= size[1])
  const items = [text('a', size), ...cells.map((_, n) => text(`b${n}`))]
  now = { root: { props: { title: 'Home' } }, content: [{ type: 'Grid', props: { id: 'g', _v: 1, columns: 3, gap: 'md', items } }] } as unknown as Data
  const state = {
    uiLocale: 'en',
    contentLocale: 'en',
    canEdit: true,
    siteId: null,
    pageId: null,
    requiredBlockIds: [],
    tool: null,
    openTool: () => {},
    insertPlace: 'sensible',
    openLibraryAt: () => {},
    device: 'desktop',
    saveNow: async () => true,
    notify: () => {},
  } as EditorWindowState
  const puck = h(Puck, {
    config: buildPuckConfig(FULL_BLOCK_REGISTRY, { locale: 'en', contentLocale: 'en', requiredBlockIds: [] }),
    data: now,
    onChange: (data: Data) => {
      now = data
    },
    overrides: { ...createEditorOverrides({ locale: 'en', requiredBlockIds: [], registry: FULL_BLOCK_REGISTRY }), actionBar: SectionToolbar },
    iframe: { enabled: false },
    dnd: { enableDragHandle: true },
  } as never)
  await act(async () => root.render(h(EditorWindowProvider, { value: state } as never, puck)))
  await settle(100)
  await dispatch({ type: 'setUi', ui: { itemSelector: { index: 0, zone: 'g:items' } } })
  await settle()

  const lay = (id: string, x: number, y: number, width: number, height: number) => {
    const found = host.querySelector<HTMLElement>(`[data-puck-component="${id}"]`)
    if (!found) throw new Error(`${id} is not on the canvas`)
    // a page that is read from the right has its first column there
    found.getBoundingClientRect = () => new DOMRect(rtl ? sum(columns) - x - width : x, y, width, height)
    return found
  }
  const width = ends(columns, size[0] - 1)
  const height = own ?? ends(rows, size[1] - 1)
  const a = lay('a', 0, 0, width, height)
  for (const [n, { x, y }] of cells.entries()) lay(`b${n}`, starts(columns, x), starts(rows, y), columns[x] ?? 0, rows[y] ?? 0)
  const zone = a.closest<HTMLElement>('.grid-items')
  if (!zone) throw new Error('not in a grid')
  zone.getBoundingClientRect = () => new DOMRect(0, 0, sum(columns), sum(rows))
  Object.defineProperty(zone, 'clientWidth', { value: sum(columns), configurable: true })
  Object.defineProperty(zone, 'clientHeight', { value: sum(rows), configurable: true })
  // what a browser computes for the tracks
  const tracks = {
    direction: rtl ? 'rtl' : 'ltr',
    columnGap: `${GAP}px`,
    rowGap: `${GAP}px`,
    gridTemplateColumns: columns.map((w) => `${w}px`).join(' '),
    gridTemplateRows: rows.map((w) => `${w}px`).join(' '),
  }
  const computed = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
    const style = computed(element, pseudo)
    if (element !== zone) return style
    return new Proxy(style, {
      get(target, key) {
        if (key === 'getPropertyValue')
          return (name: string) => tracks[name.replace(/-(\w)/g, (_, c: string) => c.toUpperCase()) as keyof typeof tracks] ?? target.getPropertyValue(name)
        if (key in tracks) return tracks[key as keyof typeof tracks]
        const value = Reflect.get(target, key)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
  })
  return { width: rtl ? sum(columns) - width + 44 : width, height }
}

/** Takes the handle by its middle, 22 px from the item's corner, and lets it go at a point of the grid */
async function drag(from: { width: number; height: number }, x: number, y: number) {
  const handle = host.querySelector<HTMLElement>('[data-grid-handle]')
  if (!handle) throw new Error('no handle on the selected item')
  const [x0, y0] = [from.width - 22, from.height - 22]
  const pointer = (type: string, clientX: number, clientY: number) =>
    act(
      async () =>
        void handle.dispatchEvent(
          new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId: 1, isPrimary: true, clientX, clientY, button: 0 }),
        ),
    )
  await pointer('pointerdown', x0, y0)
  for (let n = 1; n <= 8; n++) await pointer('pointermove', x0 + ((x - x0) * n) / 8, y0 + ((y - y0) * n) / 8)
  await pointer('pointerup', x, y)
  await settle()
}
const size = (): Size => {
  const items = (now.content[0] as unknown as Block).props.items as Block[]
  const { cols = 1, rows = 1 } = (items[0]?.props._place ?? {}) as { cols?: number; rows?: number }
  return [cols, rows]
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  window.Element.prototype.setPointerCapture ??= () => {}
  document.elementsFromPoint = () => []
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  // Puck starts a 500 ms timer on mount and never clears it
  await settle(600)
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

// let go on the line where the row ends, or just before it
const SLACK = [0, 6] as const

describe('7. let go where a row or a column visibly ends', () => {
  it.each([
    ['a tall picture over a line of text', [300, 60]],
    ['a line of text over a tall picture', [60, 300]],
    ['rows of one height', [120, 120]],
  ] as const)('the second row: %s', async (_name, rows) => {
    for (const slack of SLACK) {
      const from = await open(rows)
      await drag(from, CELL - 22, ends(rows, 1) - slack)
      expect.soft(size(), `${slack} px before the end`).toEqual([1, 2])
      vi.restoreAllMocks()
      await act(async () => root.unmount())
      root = createRoot(host)
    }
  })

  it.each([
    ['tall, low, low', [300, 60, 60]],
    ['low, tall, low', [60, 300, 60]],
    ['low, low, tall', [60, 60, 300]],
  ] as const)('the third row: %s', async (_name, rows) => {
    await drag(await open(rows), CELL - 22, ends(rows, 2) - 4)
    expect(size()).toEqual([1, 3])
  })

  it('the second column and the second row at once', async () => {
    const rows = [300, 60]
    await drag(await open(rows), ends(COLUMNS, 1) - 4, ends(rows, 1) - 4)
    expect(size()).toEqual([2, 2])
  })

  it('a low item in a row that a picture makes tall', async () => {
    const rows = [300, 60]
    await drag(await open(rows, { own: 60 }), CELL - 22, ends(rows, 1) - 4)
    expect(size()).toEqual([1, 2])
  })

  it('back again: where the first row ends, a large item is one row high', async () => {
    const rows = [300, 60]
    await drag(await open(rows, { size: [2, 2] }), ends(COLUMNS, 1) - 22, ends(rows, 0) - 4)
    expect(size()).toEqual([2, 1])
  })

  it.each([
    ['second', 1, 2],
    ['third', 2, 3],
  ] as const)('the %s column', async (_name, n, cols) => {
    await drag(await open([300, 60]), ends(COLUMNS, n) - 4, 300 - 22)
    expect(size()).toEqual([cols, 1])
  })
  it.each([
    ['left to right', false],
    ['right to left', true],
  ] as const)('columns that are not of one width, read from %s', async (_name, rtl) => {
    const columns = [120, 200, 360]
    for (const cols of [2, 3] as const) {
      const from = await open([120, 120], { columns, rtl })
      const end = ends(columns, cols - 1) - 4
      await drag(from, rtl ? sum(columns) - end : end, 120 - 22)
      expect.soft(size(), `${cols} columns`).toEqual([cols, 1])
      vi.restoreAllMocks()
      await act(async () => root.unmount())
      root = createRoot(host)
    }
  })
})
