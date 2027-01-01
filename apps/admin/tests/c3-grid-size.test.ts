// @vitest-environment happy-dom
// How much room an item of a Grid takes, set on the canvas: the handle at its corner (drag, arrow keys) and "Size" in the
// bar. Real Puck, real sections; the window around it is replaced by its context. happy-dom has no layout, so the box of
// the item is given here; how the result looks is measured in Chromium.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { type Data, Puck, type PuckAction } from '@puckeditor/core'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildCanvasStylesheet } from '@/editor/block-preview'
import { createEditorOverrides } from '@/editor/editor-overrides'
import { EditorWindowProvider, type EditorWindowState } from '@/editor/editor-window-context'
import { buildPuckConfig } from '@/editor/puck-config'
import { fromPuckData } from '@/editor/puck-data'
import { SectionToolbar } from '@/editor/section-toolbar'

type Block = { type: string; props: Record<string, unknown> }
type Locale = 'en' | 'zh-CN'
const block = (type: string, id: string, extra: Record<string, unknown> = {}): Block => ({
  type,
  props: { ...(structuredClone(FULL_BLOCK_REGISTRY.get(type)?.defaults) as Record<string, unknown>), id, _v: 1, ...extra },
})
const text = (id: string, extra: Record<string, unknown> = {}) => block('Heading', id, { text: `Words of ${id}`, ...extra })
const grid = (columns: 2 | 3 | 4, ...items: Block[]) => block('Grid', 'g', { columns, items })

let host: HTMLDivElement
let root: Root
let now: Data
const settle = (ms = 40) => act(() => new Promise((done) => setTimeout(done, ms)))
interface Store {
  dispatch: (action: PuckAction) => void
  history: { histories: unknown[]; back: () => void; forward: () => void }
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

async function open(content: Block[], opts: { locale?: Locale; canEdit?: boolean; device?: 'desktop' | 'phone' } = {}) {
  const { locale = 'en', canEdit = true, device = 'desktop' } = opts
  now = { root: { props: { title: 'Home' } }, content } as unknown as Data
  const state = {
    uiLocale: locale,
    contentLocale: 'en',
    canEdit,
    siteId: null,
    pageId: null,
    requiredBlockIds: [],
    tool: null,
    openTool: () => {},
    insertPlace: 'sensible',
    openLibraryAt: () => {},
    device,
    saveNow: async () => true,
    notify: () => {},
  } as EditorWindowState
  const puck = h(Puck, {
    config: buildPuckConfig(FULL_BLOCK_REGISTRY, { locale, contentLocale: 'en', requiredBlockIds: [] }),
    data: now,
    onChange: (data: Data) => {
      now = data
    },
    ...(canEdit ? {} : { permissions: { edit: false, drag: false, delete: false, duplicate: false, insert: false } }),
    overrides: { ...createEditorOverrides({ locale, requiredBlockIds: [], registry: FULL_BLOCK_REGISTRY }), actionBar: SectionToolbar },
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

const all = (blocks: readonly unknown[]): Block[] =>
  (blocks as Block[]).flatMap((b) => [b, ...Object.values(b.props).flatMap((v) => (Array.isArray(v) && v.some((x) => x?.props) ? all(v) : []))])
const stored = (id: string) => {
  const found = all(now.content).find((b) => b.props.id === id)
  if (!found) throw new Error(`no ${id} on the page`)
  return found.props
}
/** The stored size as "columns x rows"; what is left out is one */
const size = (id: string) => {
  const place = stored(id)._place as { cols?: number; rows?: number } | undefined
  return place ? `${place.cols ?? 1}x${place.rows ?? 1}` : null
}
const item = (id: string) => {
  const found = host.querySelector<HTMLElement>(`[data-puck-component="${id}"]`)
  if (!found) throw new Error(`${id} is not on the canvas`)
  return found
}
/** The size the canvas draws an item at: on Puck's own element or on what is drawn in it, never one of a nested item */
const drawn = (id: string) => {
  const own = item(id)
  const marked = [own, ...own.querySelectorAll('[data-place]')].find((el) => el.hasAttribute('data-place') && el.closest('[data-puck-component]') === own)
  return marked?.getAttribute('data-place') ?? null
}
const handles = () => [...host.querySelectorAll<HTMLElement>('[data-grid-handle]')]
const handle = () => {
  const [found, more] = handles()
  if (!found || more) throw new Error(`${handles().length} handles instead of one`)
  return found
}
const outline = () => host.querySelector('[data-grid-outline]')?.getAttribute('data-grid-outline') ?? null
const said = () => [...host.querySelectorAll('[role="status"]')].map((el) => el.textContent?.trim()).filter(Boolean)
const bar = () => host.querySelector<HTMLElement>('[data-section-toolbar]')
const tool = (name: string) => bar()?.querySelector<HTMLButtonElement>(`[data-section-tool="${name}"]`) ?? null
const option = (id: string) => bar()?.querySelector<HTMLButtonElement>(`[data-section-panel="size"] [data-size-option="${id}"]`) ?? null
const options = () => [...(bar()?.querySelectorAll<HTMLElement>('[data-section-panel="size"] [data-size-option]') ?? [])]
const pressed = () => options().flatMap((b) => (b.getAttribute('aria-pressed') === 'true' ? [b.dataset.sizeOption] : []))
const press = async (element: Element | null | undefined) => {
  if (!element) throw new Error('nothing to press')
  await act(async () => (element as HTMLElement).click())
  await settle()
}
const key = async (name: string) => {
  await act(async () => void document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })))
  await settle()
}

const CELL = { width: 200, height: 100 }
const GAP = 16
/** Gives an item the box it has in a browser at its present size, and the grid around it its width and gap */
function layOut(id: string, columns: number, cols = 1, rows = 1) {
  const own = item(id)
  const zone = own.closest<HTMLElement>('.grid-items')
  if (!zone) throw new Error('not in a grid')
  const box = (width: number, height: number) => () => new DOMRect(0, 0, width, height)
  own.getBoundingClientRect = box(cols * CELL.width + (cols - 1) * GAP, rows * CELL.height + (rows - 1) * GAP)
  zone.getBoundingClientRect = box(columns * CELL.width + (columns - 1) * GAP, 600)
  Object.defineProperty(zone, 'clientWidth', { value: columns * CELL.width + (columns - 1) * GAP, configurable: true })
  zone.style.columnGap = `${GAP}px`
  zone.style.rowGap = `${GAP}px`
  return zone
}
const pointer = (type: string, clientX = 0, clientY = 0, button = 0) =>
  act(async () => {
    handle().dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId: 1, isPrimary: true, clientX, clientY, button }))
  })

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  window.Element.prototype.setPointerCapture ??= () => {}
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

describe('G3: the handle at the corner of an item', () => {
  it('is there for the selected item of a grid, once, named, and in reach of the keyboard', async () => {
    await open([grid(3, text('a', { _place: { cols: 2 } }), text('b'))])
    expect(handles()).toHaveLength(0)
    await select(0)
    expect(handle().closest('[data-puck-component]')).toBe(item('a'))
    expect(handle().tabIndex).toBe(0)
    expect(handle().getAttribute('aria-label')).toBe('Size of this item: 2 wide, 1 high. Drag, or use the arrow keys.')
    await select(1)
    expect(handle().closest('[data-puck-component]')).toBe(item('b'))
    expect(handle().getAttribute('aria-label')).toContain('1 wide, 1 high')
  })

  it('drag: outlines the new size while moving, stores it on release as one step, and one undo takes it back', async () => {
    await open([grid(3, text('a'), text('b'))])
    await select(0)
    layOut('a', 3)
    const before = await steps()
    const outside = vi.fn()
    for (let el = handle().parentElement; el; el = el.parentElement) el.addEventListener('pointerdown', outside)
    await pointer('pointerdown', 200, 100)
    // Puck must not take the press for the start of moving the item
    expect(outside).not.toHaveBeenCalled()
    await pointer('pointermove', 290, 100)
    expect(outline()).toBe('1x1')
    await pointer('pointermove', 330, 100)
    expect(outline()).toBe('2x1')
    await pointer('pointermove', 420, 215)
    expect(outline()).toBe('2x2')
    expect(drawn('a')).toBe('2x2')
    expect(size('a')).toBeNull()
    expect(await steps()).toBe(before)
    await pointer('pointerup', 420, 215)
    await settle()
    expect(outline()).toBeNull()
    expect(size('a')).toBe('2x2')
    expect(drawn('a')).toBe('2x2')
    expect(size('b')).toBeNull()
    expect(said()).toContain('Now 2 wide, 2 high.')
    expect(await steps()).toBe(before + 1)
    expect(fromPuckData(now, FULL_BLOCK_REGISTRY).ok).toBe(true)
    await undo()
    expect(stored('a')).not.toHaveProperty('_place')
    expect(drawn('a')).toBeNull()
  })

  it('drag: stops at the columns of the grid, at three rows and at one cell', async () => {
    await open([grid(2, text('a'), text('b'))])
    await select(0)
    layOut('a', 2)
    await pointer('pointerdown', 200, 100)
    await pointer('pointermove', 5000, 5000)
    expect(outline()).toBe('2x3')
    await pointer('pointermove', -5000, -5000)
    expect(outline()).toBe('1x1')
    await pointer('pointermove', 5000, 5000)
    await pointer('pointerup', 5000, 5000)
    await settle()
    expect(size('a')).toBe('2x3')
  })

  it('drag: makes a large item small again, and then stores nothing', async () => {
    await open([grid(3, text('a', { _place: { cols: 2, rows: 2 } }), text('b'))])
    await select(0)
    layOut('a', 3, 2, 2)
    await pointer('pointerdown', 416, 216)
    await pointer('pointermove', 200, 100)
    await pointer('pointerup', 200, 100)
    await settle()
    expect(stored('a')).not.toHaveProperty('_place')
    expect(drawn('a')).toBeNull()
  })

  it('drag: goes the other way on a page from right to left', async () => {
    await open([grid(3, text('a'), text('b'))])
    await select(0)
    layOut('a', 3).style.direction = 'rtl'
    await pointer('pointerdown', 416, 100)
    await pointer('pointermove', 632, 100)
    expect(outline()).toBe('1x1')
    await pointer('pointermove', 200, 100)
    expect(outline()).toBe('2x1')
    await pointer('pointerup', 200, 100)
    await settle()
    expect(size('a')).toBe('2x1')
  })

  it('drag: Escape, a lost pointer, a press without a move and the right button change nothing', async () => {
    await open([grid(3, text('a'), text('b'))])
    await select(0)
    layOut('a', 3)
    const before = await steps()
    const unchanged = async () => {
      expect(outline()).toBeNull()
      expect(drawn('a')).toBeNull()
      expect(stored('a')).not.toHaveProperty('_place')
      expect(await steps()).toBe(before)
    }
    await pointer('pointerdown', 200, 100)
    await pointer('pointermove', 420, 100)
    expect(outline()).toBe('2x1')
    await key('Escape')
    await pointer('pointerup', 420, 100)
    await unchanged()

    await pointer('pointerdown', 200, 100)
    await pointer('pointermove', 420, 100)
    await pointer('pointercancel', 420, 100)
    await pointer('pointerup', 420, 100)
    await unchanged()

    await pointer('pointerdown', 200, 100)
    await pointer('pointerup', 200, 100)
    await unchanged()

    await pointer('pointerdown', 200, 100, 2)
    await pointer('pointermove', 420, 100)
    await pointer('pointerup', 420, 100, 2)
    await unchanged()
  })

  it('keyboard: an arrow is one cell and one undo step, keeps the focus and says the new size', async () => {
    await open([grid(3, text('a'), text('b'))])
    await select(0)
    const before = await steps()
    await act(async () => handle().focus())
    await key('ArrowRight')
    expect(size('a')).toBe('2x1')
    expect(said()).toContain('Now 2 wide, 1 high.')
    expect(document.activeElement).toBe(handle())
    expect(await steps()).toBe(before + 1)
    await key('ArrowDown')
    expect(size('a')).toBe('2x2')
    expect(handle().getAttribute('aria-label')).toContain('2 wide, 2 high')
    expect(await steps()).toBe(before + 2)
    await undo()
    expect(size('a')).toBe('2x1')
    await act(async () => handle().focus())
    await key('ArrowLeft')
    expect(stored('a')).not.toHaveProperty('_place')
  })

  it('keyboard: stops at the edges without an undo step, and leaves other keys alone', async () => {
    await open([grid(2, text('a'), text('b'))])
    await select(0)
    await act(async () => handle().focus())
    const before = await steps()
    for (const name of ['ArrowLeft', 'ArrowUp', 'a']) await key(name)
    expect(stored('a')).not.toHaveProperty('_place')
    expect(await steps()).toBe(before)
    for (const name of ['ArrowRight', 'ArrowRight', 'ArrowDown', 'ArrowDown', 'ArrowDown']) {
      await key(name)
      await settle(350)
    }
    expect(size('a')).toBe('2x3')
    expect(await steps()).toBe(before + 3)
  })

  it('keyboard: left and right change places on a page from right to left', async () => {
    await open([grid(3, text('a'), text('b'))])
    await select(0)
    layOut('a', 3).style.direction = 'rtl'
    await act(async () => handle().focus())
    await key('ArrowLeft')
    expect(size('a')).toBe('2x1')
    await key('ArrowRight')
    expect(stored('a')).not.toHaveProperty('_place')
  })

  it('counts from the size that is shown when the stored one is wider than the grid', async () => {
    await open([grid(2, text('a', { _place: { cols: 4 } }), text('b'))])
    expect(drawn('a')).toBe('2x1')
    await select(0)
    expect(handle().getAttribute('aria-label')).toContain('2 wide, 1 high')
    await act(async () => handle().focus())
    await key('ArrowLeft')
    expect(stored('a')).not.toHaveProperty('_place')
  })

  it('is large enough for a finger and shows its focus', () => {
    const css = buildCanvasStylesheet()
    const rule = /\.ec-grid-handle\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
    const px = (names: string) => {
      const [, value, unit] = new RegExp(`(?:^|[;\\s])(?:${names})\\s*:\\s*([\\d.]+)(px|rem)`).exec(rule) ?? []
      return Number(value ?? 0) * (unit === 'rem' ? 16 : 1)
    }
    expect(px('inline-size|width|min-inline-size|min-width')).toBeGreaterThanOrEqual(44)
    expect(px('block-size|height|min-block-size|min-height')).toBeGreaterThanOrEqual(44)
    expect(rule).toMatch(/touch-action:\s*none/)
    expect(css).toMatch(/\.ec-grid-handle:focus-visible[^{]*\{[^}]*outline(?:-\w+)?:/)
    expect(rule).not.toMatch(/outline:\s*(?:none|0)/)
  })
})

describe('G3: "Size" in the bar', () => {
  it.each([
    [2, ['1x1', '2x1', '1x2', '2x2']],
    [3, ['1x1', '2x1', '1x2', '2x2', '3x1']],
    [4, ['1x1', '2x1', '1x2', '2x2', '4x1']],
  ] as const)('a grid of %i columns offers %j, each with a picture', async (columns, wanted) => {
    await open([grid(columns, text('a'), text('b'))])
    await select(0)
    await press(tool('size'))
    expect(options().map((b) => b.dataset.sizeOption)).toEqual(wanted)
    for (const button of options()) {
      expect(button.tagName).toBe('BUTTON')
      expect(button.querySelector('svg[aria-hidden="true"]')).not.toBeNull()
      expect(button.className).toMatch(/(?:^|\s)min-h-1[1-9](?:\s|$)/)
    }
    expect(option(`${columns}x1`)?.textContent).toBe('Whole row')
    expect(pressed()).toEqual(['1x1'])
  })

  it('sets a size with one press and one undo step, and stores nothing for one cell', async () => {
    await open([grid(3, text('a', { _style: { color: '#0a5c36' } }), text('b'))])
    await select(0)
    await press(tool('size'))
    const before = await steps()
    await press(option('2x2'))
    expect(size('a')).toBe('2x2')
    expect(drawn('a')).toBe('2x2')
    expect(stored('a')).toMatchObject({ _style: { color: '#0a5c36' }, text: 'Words of a' })
    expect(pressed()).toEqual(['2x2'])
    expect(said()).toContain('Now 2 wide, 2 high.')
    expect(await steps()).toBe(before + 1)
    // the same size again is no change
    await press(option('2x2'))
    expect(await steps()).toBe(before + 1)
    await press(option('3x1'))
    expect(size('a')).toBe('3x1')
    await steps()
    await press(option('1x1'))
    expect(stored('a')).not.toHaveProperty('_place')
    expect(drawn('a')).toBeNull()
    await undo()
    expect(size('a')).toBe('3x1')
    expect(fromPuckData(now, FULL_BLOCK_REGISTRY).ok).toBe(true)
  })

  it('marks none of them for a size made by hand, and the shown one for a size the grid cuts', async () => {
    await open([grid(2, text('a', { _place: { cols: 2, rows: 3 } }), text('b', { _place: { cols: 4 } }))])
    await select(0)
    await press(tool('size'))
    expect(pressed()).toEqual([])
    await select(1)
    if (options().length === 0) await press(tool('size'))
    expect(pressed()).toEqual(['2x1'])
  })

  it('opens and closes like the other tools', async () => {
    await open([grid(3, text('a'), text('b'))])
    await select(0)
    await press(tool('size'))
    expect(tool('size')?.getAttribute('aria-expanded')).toBe('true')
    await act(async () => tool('size')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(options()).toEqual([])
    expect(tool('size')?.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(tool('size'))
  })
})

describe('G3: who has it', () => {
  const none = () => {
    expect(bar(), 'the section is not selected').not.toBeNull()
    expect(tool('size')).toBeNull()
    expect(handles()).toEqual([])
  }

  it('only an item that stands directly in a grid', async () => {
    const big = { _place: { cols: 2, rows: 2 } }
    const columns = block('Columns', 'cols', { first: [text('in-column', big)], second: [], third: [] })
    await open([
      grid(3, block('Section', 'box', { children: [text('in-box', big)] }), columns),
      block('Section', 'outside', { children: [text('in-section', big)] }),
      text('on-page', big),
    ])
    // the grid itself, then every place that is not directly in one
    for (const [index, zone] of [
      [0, 'root:default-zone'],
      [2, 'root:default-zone'],
      [0, 'outside:children'],
      [0, 'box:children'],
      [0, 'cols:first'],
    ] as const) {
      await select(index, zone)
      none()
    }
    for (const id of ['in-box', 'in-column', 'in-section', 'on-page']) expect(drawn(id), id).toBeNull()
    await select(0)
    expect(tool('size')).not.toBeNull()
    expect(handles()).toHaveLength(1)
  })

  it('nobody who may only look', async () => {
    await open([grid(3, text('a', { _place: { cols: 2 } }), text('b'))], { canEdit: false })
    await select(0)
    expect(drawn('a')).toBe('2x1')
    expect(bar()).toBeNull()
    expect(handles()).toEqual([])
  })

  it.each([
    ['en', 'You see the size in the computer view. On a phone the items stand one below the other.'],
    ['zh-CN', '在电脑视图里能看到大小。手机上会从上到下排列。'],
  ] as const)('no handle in the phone view, and Size says why (%s)', async (locale, why) => {
    await open([grid(3, text('a'), text('b'))], { locale, device: 'phone' })
    await select(0)
    expect(handles()).toEqual([])
    await press(tool('size'))
    expect(bar()?.querySelector('[data-section-panel="size"]')?.textContent).toContain(why)
    await act(async () => root.unmount())
    root = createRoot(host)
    await open([grid(3, text('a'), text('b'))], { locale })
    await select(0)
    await press(tool('size'))
    expect(bar()?.querySelector('[data-section-panel="size"]')?.textContent).not.toContain(why)
  })
})

describe('G3: the words', () => {
  it.each([
    [
      'en',
      'Size',
      'Change the size',
      ['Normal', 'Wide', 'Tall', 'Large', 'Whole row'],
      'Size of this item: 1 wide, 1 high. Drag, or use the arrow keys.',
      'Now 2 wide, 1 high.',
    ],
    [
      'zh-CN',
      '大小',
      '改大小',
      ['普通', '加宽', '加高', '大块', '整行'],
      '这一项的大小：宽 1 格，高 1 格。可拖动，也可用方向键调整。',
      '现在宽 2 格，高 1 格。',
    ],
  ] as const)('%s', async (locale, short, long, names, label, status) => {
    await open([grid(3, text('a'), text('b'))], { locale })
    await select(0)
    expect(tool('size')?.textContent).toBe(short)
    expect(tool('size')?.getAttribute('aria-label')).toBe(long)
    expect(handle().getAttribute('aria-label')).toBe(label)
    await press(tool('size'))
    expect(bar()?.querySelector('[data-section-panel="size"]')?.getAttribute('aria-label')).toBe(long)
    expect(options().map((b) => b.textContent)).toEqual(names)
    await act(async () => handle().focus())
    await key('ArrowRight')
    expect(said()).toContain(status)
  })
})

describe('G4: moving items stays the work of Puck', () => {
  const move = async (sourceIndex: number, sourceZone: string, destinationIndex: number, destinationZone: string) => {
    await act(async () => store().dispatch({ type: 'move', sourceIndex, sourceZone, destinationIndex, destinationZone } as PuckAction))
    await settle()
  }

  it('an item that leaves the grid draws as any other, keeps its size, and has it again when it comes back', async () => {
    await open([grid(3, text('a', { _place: { cols: 2, rows: 2 } }), text('b')), text('c')])
    expect(drawn('a')).toBe('2x2')
    await move(0, 'g:items', 1, 'root:default-zone')
    expect(now.content.map((b) => b.props.id)).toEqual(['g', 'a', 'c'])
    expect(drawn('a')).toBeNull()
    expect(size('a')).toBe('2x2')
    await select(1, 'root:default-zone')
    expect(bar()?.dataset.sectionToolbar).toBe('a')
    expect(tool('size')).toBeNull()
    expect(handles()).toEqual([])
    await move(1, 'root:default-zone', 1, 'g:items')
    expect((stored('g').items as Block[]).map((b) => b.props.id)).toEqual(['b', 'a'])
    expect(drawn('a')).toBe('2x2')
  })

  it('an item takes its size along inside the grid', async () => {
    await open([grid(3, text('a', { _place: { cols: 2 } }), text('b'))])
    await select(0)
    await press(tool('down'))
    expect((stored('g').items as Block[]).map((b) => b.props.id)).toEqual(['b', 'a'])
    expect([drawn('a'), drawn('b')]).toEqual(['2x1', null])
  })

  it('fewer columns in the grid cut what is drawn, not what is stored', async () => {
    await open([grid(4, text('a', { _place: { cols: 4 } }), text('b'))])
    expect(drawn('a')).toBe('4x1')
    await select(0, 'root:default-zone')
    await press(tool('columns'))
    await press([...(bar()?.querySelectorAll('[data-section-panel="columns"] button') ?? [])].find((b) => b.textContent === '2 columns'))
    expect(drawn('a')).toBe('2x1')
    expect(size('a')).toBe('4x1')
  })
})
