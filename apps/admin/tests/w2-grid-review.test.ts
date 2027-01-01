// @vitest-environment happy-dom
// The size handle of a grid item on the canvas, review findings: what the browser sends after a drag must not take the
// selection away (2), the words never tell an old size (4), a second finger does not end or change a drag (5), Escape
// works wherever the focus is (6), and the canvas's own selectors are read by this DOM (7). Real Puck, real sections; 5 and
// 6 also for the edge between Columns, which shares the code. happy-dom has no layout, so boxes are given here.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { type Data, Puck, type PuckAction } from '@puckeditor/core'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEditorOverrides } from '@/editor/editor-overrides'
import { EditorWindowProvider, type EditorWindowState } from '@/editor/editor-window-context'
import { GRID_ITEM_CSS } from '@/editor/grid-resize'
import { buildPuckConfig } from '@/editor/puck-config'
import { SectionToolbar } from '@/editor/section-toolbar'

type Block = { type: string; props: Record<string, unknown> }
const block = (type: string, id: string, extra: Record<string, unknown> = {}): Block => ({
  type,
  props: { ...(structuredClone(FULL_BLOCK_REGISTRY.get(type)?.defaults) as Record<string, unknown>), id, _v: 1, ...extra },
})
const text = (id: string, extra: Record<string, unknown> = {}) => block('Heading', id, { text: `Words of ${id}`, ...extra })
const grid = (...items: Block[]) => block('Grid', 'g', { columns: 3, items })

let host: HTMLDivElement
let root: Root
let now: Data
const settle = (ms = 40) => act(() => new Promise((done) => setTimeout(done, ms)))
interface Store {
  dispatch: (action: PuckAction) => void
  history: { histories: unknown[]; back: () => void }
}
const store = () =>
  (window as unknown as { __PUCK_INTERNAL_DO_NOT_USE: { appStore: { getState: () => Store } } }).__PUCK_INTERNAL_DO_NOT_USE.appStore.getState()
/** Puck writes its undo steps a moment after the change */
const steps = async () => {
  await settle(350)
  return store().history.histories.length
}
const undo = async () => {
  await settle(350)
  await act(async () => store().history.back())
  await settle()
}

async function open(...content: Block[]) {
  now = { root: { props: { title: 'Home' } }, content } as unknown as Data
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
}
const select = async (index: number, zone = 'g:items') => {
  await act(async () => store().dispatch({ type: 'setUi', ui: { itemSelector: { index, zone } } } as PuckAction))
  await settle()
}
const items = () => (now.content as Block[])[0]?.props.items as Block[]
const size = (id: string) => {
  const place = items().find((b) => b.props.id === id)?.props._place as { cols?: number; rows?: number } | undefined
  return `${place?.cols ?? 1}x${place?.rows ?? 1}`
}
const item = (id: string) => {
  const found = host.querySelector<HTMLElement>(`[data-puck-component="${id}"]`)
  if (!found) throw new Error(`${id} is not on the canvas`)
  return found
}
const handle = () => {
  const [found, more] = host.querySelectorAll<HTMLElement>('[data-grid-handle]')
  if (!found || more) throw new Error('not exactly one handle')
  return found
}
const outline = () => host.querySelector('[data-grid-outline]')?.getAttribute('data-grid-outline') ?? null
const sizes = () => [...host.querySelectorAll('[role="status"]')].map((el) => el.textContent?.trim() ?? '').filter((words) => /\d wide/.test(words))
/** The section whose bar is open, and the item that has the handle */
const selected = () => [
  ...[...host.querySelectorAll<HTMLElement>('[data-section-toolbar]')].map((el) => el.dataset.sectionToolbar),
  ...[...host.querySelectorAll('[data-grid-handle]')].map((el) => el.closest<HTMLElement>('[data-puck-component]')?.dataset.puckComponent),
]
const press = async (element: Element | null | undefined) => {
  if (!element) throw new Error('nothing to press')
  await act(async () => (element as HTMLElement).click())
  await settle()
}
const keyOn = async (target: EventTarget | null, name: string) => {
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, composed: true })
  await act(async () => void target?.dispatchEvent(event))
  await settle()
  return event
}
/** An item of 200 x 100 px in a grid with gaps of 16 px */
function layOut(id: string) {
  const zone = item(id).closest<HTMLElement>('.grid-items')
  if (!zone) throw new Error('not in a grid')
  item(id).getBoundingClientRect = () => new DOMRect(0, 0, 200, 100)
  zone.style.columnGap = '16px'
  zone.style.rowGap = '16px'
}
type At = readonly [x: number, y: number]
const send = (target: () => HTMLElement, type: string, [clientX, clientY]: At, pointerId = 1) =>
  act(async () => {
    target().dispatchEvent(
      new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId, isPrimary: pointerId === 1, clientX, clientY, button: 0 }),
    )
  })
const FROM: At = [200, 100]
const WIDER: At = [416, 100]
/** What a browser sends when the button is let go over a handle that has captured the pointer */
const letGo = async (at: At) => {
  for (const type of ['pointerup', 'lostpointercapture', 'click']) await send(handle, type, at)
  await settle()
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  for (const name of ['setPointerCapture', 'releasePointerCapture'] as const) window.Element.prototype[name] ??= () => {}
  window.Element.prototype.hasPointerCapture ??= () => false
  document.elementsFromPoint = () => []
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  // Puck starts a 500 ms timer on mount and never clears it
  await settle(600)
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

describe('2: the item stays selected after its handle was used', () => {
  async function start() {
    await open(grid(text('a'), text('b')))
    await select(0)
    layOut('a')
    expect(selected()).toEqual(['a', 'a'])
    const onGrid = vi.fn()
    item('g').addEventListener('click', onGrid)
    return onGrid
  }

  it('after a drag: with its handle, its bar and the new size said', async () => {
    const onGrid = await start()
    await send(handle, 'pointerdown', FROM)
    await send(handle, 'pointermove', WIDER)
    await letGo(WIDER)
    expect(size('a')).toBe('2x1')
    expect(selected()).toEqual(['a', 'a'])
    expect(onGrid.mock.calls.length, 'clicks that reached the grid').toBe(0)
    expect(sizes()).toEqual(['Now 2 wide, 1 high.'])
  })

  it('after Escape and letting go: nothing changed, still selected', async () => {
    const onGrid = await start()
    await send(handle, 'pointerdown', FROM)
    await send(handle, 'pointermove', WIDER)
    expect(outline()).toBe('2x1')
    await keyOn(document.activeElement, 'Escape')
    expect(outline()).toBeNull()
    await letGo(WIDER)
    expect(size('a')).toBe('1x1')
    expect(selected()).toEqual(['a', 'a'])
    expect(onGrid.mock.calls.length, 'clicks that reached the grid').toBe(0)
  })

  it('after a press without a move', async () => {
    const onGrid = await start()
    await send(handle, 'pointerdown', FROM)
    await letGo(FROM)
    expect(size('a')).toBe('1x1')
    expect(selected()).toEqual(['a', 'a'])
    expect(onGrid.mock.calls.length, 'clicks that reached the grid').toBe(0)
  })

  it('and the next click on another item still selects that one', async () => {
    await start()
    await send(handle, 'pointerdown', FROM)
    await send(handle, 'pointermove', WIDER)
    // a finger that is called off sends no click
    await send(handle, 'pointercancel', WIDER)
    await press(item('b'))
    expect(selected()).toEqual(['b', 'b'])
  })
})

describe('4: the words never tell an old size', () => {
  it.each([
    ['the arrow key', async () => void (await keyOn(handle(), 'ArrowRight'))],
    [
      'the "Size" tool',
      async () => {
        await press(host.querySelector('[data-section-tool="size"]'))
        await press(host.querySelector('[data-section-panel="size"] [data-size-option="2x1"]'))
      },
    ],
  ])('set with %s, undone, another item selected and this one again', async (_how, widen) => {
    await open(grid(text('a'), text('b')))
    await select(0)
    await widen()
    expect(size('a')).toBe('2x1')
    expect(sizes()).toEqual(['Now 2 wide, 1 high.'])
    // nothing said, or what is true now
    const honest = (when: string) => {
      expect(size('a'), when).toBe('1x1')
      for (const words of sizes()) expect(words, when).toBe('Now 1 wide, 1 high.')
    }
    await undo()
    honest('after undo')
    await select(1)
    honest('with the other item selected')
    await select(0)
    honest('selected again')
    expect(handle().getAttribute('aria-label')).toContain('1 wide, 1 high')
  })
})

describe('5: a second pointer', () => {
  it('neither changes nor ends the drag of a grid item', async () => {
    await open(grid(text('a'), text('b')))
    await select(0)
    layOut('a')
    const before = await steps()
    await send(handle, 'pointerdown', FROM)
    await send(handle, 'pointermove', WIDER)
    await send(handle, 'pointermove', [632, 332], 2)
    expect(outline()).toBe('2x1')
    await send(handle, 'pointerup', [632, 332], 2)
    await settle()
    expect(outline(), 'the drag goes on').toBe('2x1')
    expect(size('a')).toBe('1x1')
    expect(await steps()).toBe(before)
    await send(handle, 'pointermove', [416, 216])
    expect(outline()).toBe('2x2')
    await send(handle, 'pointerup', [416, 216])
    await settle()
    expect(size('a')).toBe('2x2')
    expect(await steps()).toBe(before + 1)
  })
})

describe('6: Escape while the focus is somewhere else', () => {
  it('calls the drag of a grid item off', async () => {
    await open(grid(text('a'), text('b')))
    await select(0)
    layOut('a')
    const before = await steps()
    await send(handle, 'pointerdown', FROM)
    await send(handle, 'pointermove', WIDER)
    await act(async () => handle().blur())
    expect(document.activeElement).not.toBe(handle())
    await keyOn(document.body, 'Escape')
    expect(outline()).toBeNull()
    await letGo(WIDER)
    expect(size('a')).toBe('1x1')
    expect(await steps()).toBe(before)
    expect(selected()).toEqual(['a', 'a'])
  })

  it('is left to everyone else once the drag is over', async () => {
    await open(grid(text('a'), text('b')))
    await select(0)
    layOut('a')
    await send(handle, 'pointerdown', FROM)
    await send(handle, 'pointermove', WIDER)
    await letGo(WIDER)
    const others = vi.fn()
    window.addEventListener('keydown', others)
    const event = await keyOn(document.body, 'Escape')
    window.removeEventListener('keydown', others)
    expect(others).toHaveBeenCalledTimes(1)
    expect(event.defaultPrevented).toBe(false)
    expect(size('a')).toBe('2x1')
  })
})

describe('5 and 6: the edge between two columns', () => {
  const edge = () => {
    const found = host.querySelector<HTMLElement>('[role="separator"]')
    if (!found) throw new Error('no edge between the columns')
    return found
  }
  const row = () => edge().parentElement as HTMLElement
  const ratio = () => (now.content as Block[])[0]?.props.ratio
  async function start() {
    await open(block('Columns', 'cols', { ratio: '1:1', first: [text('left')], second: [text('right')], third: [] }))
    Object.defineProperty(row(), 'clientWidth', { value: 1016, configurable: true })
    row().style.columnGap = '16px'
    await send(edge, 'pointerdown', [508, 0])
    await send(edge, 'pointermove', [358, 0])
    expect(row().dataset.ratio).toBe('35:65')
  }

  it('a second pointer neither changes nor ends the drag', async () => {
    await start()
    await send(edge, 'pointermove', [708, 0], 2)
    expect(row().dataset.ratio).toBe('35:65')
    await send(edge, 'pointerup', [708, 0], 2)
    await settle()
    expect(ratio()).toBe('1:1')
    await send(edge, 'pointermove', [408, 0])
    expect(row().dataset.ratio).toBe('40:60')
    await send(edge, 'pointerup', [408, 0])
    await settle()
    expect(ratio()).toBe('40:60')
  })

  it('Escape calls it off without the focus', async () => {
    await start()
    await act(async () => edge().blur())
    await keyOn(document.body, 'Escape')
    expect(row().dataset.ratio).toBe('1:1')
    await send(edge, 'pointerup', [358, 0])
    await settle()
    expect(ratio()).toBe('1:1')
  })
})

describe('7: the selectors of sized items on the canvas', () => {
  it('are all taken by this DOM, and find the grid of a sized item', async () => {
    const selectors = [
      ...GRID_ITEM_CSS.replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/@media[^{]*\{/g, '')
        .matchAll(/([^{}]+)\{([^{}]*)\}/g),
    ].map(([, selector = '', body = '']) => ({ selector: selector.trim(), body }))
    expect(selectors.length).toBeGreaterThan(12)
    const refused = selectors.filter(({ selector }) => {
      try {
        document.querySelector(selector)
        return false
      } catch {
        return true
      }
    })
    expect(refused).toEqual([])
    await open(grid(text('a', { _place: { cols: 2 } }), text('b')))
    const rows = selectors.filter(({ body }) => body.includes('grid-auto-rows'))
    expect(rows).toHaveLength(1)
    expect([...document.querySelectorAll(rows[0]?.selector ?? '')]).toEqual([item('a').closest('.grid-items')])
  })
})
