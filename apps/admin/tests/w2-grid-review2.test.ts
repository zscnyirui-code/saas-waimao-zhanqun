// @vitest-environment happy-dom
// The bar of a grid item stays inside the canvas when Puck moves the element it hangs in after the bar was placed: Puck
// writes `left: 0px` or `top: 12px` there in an effect of its own. Real Puck, real sections; happy-dom has no layout, so
// the boxes are worked out here from the styles Puck and the bar have written.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { type Data, Puck, type PuckAction } from '@puckeditor/core'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEditorOverrides } from '@/editor/editor-overrides'
import { EditorWindowProvider, type EditorWindowState } from '@/editor/editor-window-context'
import { buildPuckConfig } from '@/editor/puck-config'
import { SectionToolbar } from '@/editor/section-toolbar'

type Block = { type: string; props: Record<string, unknown> }
const block = (type: string, id: string, extra: Record<string, unknown> = {}): Block => ({
  type,
  props: { ...(structuredClone(FULL_BLOCK_REGISTRY.get(type)?.defaults) as Record<string, unknown>), id, _v: 1, ...extra },
})

let host: HTMLDivElement
let root: Root
const settle = (ms = 40) => act(() => new Promise((done) => setTimeout(done, ms)))
const store = () =>
  (
    window as unknown as { __PUCK_INTERNAL_DO_NOT_USE: { appStore: { getState: () => { dispatch: (action: PuckAction) => void } } } }
  ).__PUCK_INTERNAL_DO_NOT_USE.appStore.getState()
const select = async (index: number | null) => {
  const itemSelector = index === null ? null : { index, zone: 'g:items' }
  await act(async () => store().dispatch({ type: 'setUi', ui: { itemSelector } } as PuckAction))
  await settle(150)
}
const bar = () => {
  const found = host.ownerDocument.querySelector<HTMLElement>('[data-section-toolbar]')
  if (!found) throw new Error('no bar')
  return found
}
/** Puck's own element around the bar, the one it moves */
const actions = () => {
  const found = bar().parentElement?.parentElement
  if (found?.style.right !== '0px' || !found.closest('[data-puck-overlay]')) throw new Error("Puck's actions element is not where it was")
  return found
}

// A narrow item at the left edge of a canvas of 1024 px, its size handle in its corner, and a bar much wider than the item
const ITEM = { left: 0, right: 300, top: 100 }
const HANDLE = new DOMRect(256, 156, 44, 44)
const BAR = { width: 900, height: 44 }
const px = (value: string | undefined) => Number.parseFloat(value || '0')
function barBox(element: HTMLElement): DOMRect {
  const around = element.parentElement?.parentElement?.style
  const [x, y] = element.style.translate.split(' ')
  const left = around?.left ? ITEM.left + px(around.left) : ITEM.right - px(around?.right) - BAR.width
  // Puck puts the bar above its line; its zoom, and with it this first `top`, is no number without a layout
  const top = around?.top ? px(around.top) : -44
  return new DOMRect(left + px(x), ITEM.top + 52 + top + px(y), BAR.width, BAR.height)
}
const canvasHolds = (box: DOMRect) => {
  expect(box.left).toBeGreaterThanOrEqual(0)
  expect(box.right).toBeLessThanOrEqual(window.innerWidth)
}
const overHandle = (box: DOMRect) => box.right > HANDLE.left && box.left < HANDLE.right && box.bottom > HANDLE.top && box.top < HANDLE.bottom

/** What is written on the bar and on everything around it up to Puck's overlay */
function writes() {
  const seen: MutationRecord[] = []
  const observer = new MutationObserver((records) => void seen.push(...records))
  const overlay = bar().closest('[data-puck-overlay]')
  for (let element: Element | null = bar(); element; element = element === overlay ? null : element.parentElement) {
    observer.observe(element, { attributes: true, attributeFilter: ['style'] })
  }
  const count = () => seen.push(...observer.takeRecords())
  const reset = () => {
    observer.takeRecords()
    seen.length = 0
  }
  return { count, reset, stop: () => observer.disconnect() }
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  document.elementsFromPoint = () => []
  const proto = window.HTMLElement.prototype
  const box = window.Element.prototype.getBoundingClientRect
  vi.spyOn(window.Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.matches('[data-section-toolbar]')) return barBox(this as HTMLElement)
    if (this.matches('[data-grid-handle]')) return HANDLE
    return box.call(this)
  })
  const width = Object.getOwnPropertyDescriptor(proto, 'offsetWidth')?.get
  vi.spyOn(proto, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.matches('[data-section-toolbar]') ? BAR.width : width?.call(this)
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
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
  const items = ['a', 'b'].map((id) => block('Heading', id, { text: `Words of ${id}` }))
  const puck = h(Puck, {
    config: buildPuckConfig(FULL_BLOCK_REGISTRY, { locale: 'en', contentLocale: 'en', requiredBlockIds: [] }),
    data: { root: { props: { title: 'Home' } }, content: [block('Grid', 'g', { columns: 3, items })] } as unknown as Data,
    overrides: { ...createEditorOverrides({ locale: 'en', requiredBlockIds: [], registry: FULL_BLOCK_REGISTRY }), actionBar: SectionToolbar },
    iframe: { enabled: false },
    dnd: { enableDragHandle: true },
  } as never)
  await act(async () => root.render(h(EditorWindowProvider, { value: state } as never, puck)))
  await settle(100)
})
afterEach(async () => {
  // Puck starts a 500 ms timer on mount and never clears it
  await settle(600)
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** What Puck writes on its element, and where that alone would leave the bar */
const PUCK_WRITES: [string, Partial<Record<'left' | 'right' | 'top', string>>, (box: DOMRect) => boolean][] = [
  ['left: 0px', { left: '0px' }, (box) => box.right > 1024],
  ['another right', { right: '-400px' }, (box) => box.right > 1024 || box.left > 4],
  ['top: 12px, over the size handle', { top: '12px' }, overHandle],
]

describe('Puck moves its own element after the bar was placed', () => {
  it.each(PUCK_WRITES)('%s: the bar is placed again, and then nothing more is written', async (_name, style, off) => {
    await select(0)
    canvasHolds(bar().getBoundingClientRect())
    expect(overHandle(bar().getBoundingClientRect())).toBe(false)
    const [seen, around] = [writes(), actions()]
    await act(async () => {
      Object.assign(around.style, style)
      expect(off(bar().getBoundingClientRect()), 'the write moves the bar away').toBe(true)
    })
    await settle(200)
    const box = bar().getBoundingClientRect()
    canvasHolds(box)
    expect(overHandle(box)).toBe(false)
    // Puck's own value stays
    expect(around.style).toMatchObject(style)
    // a round of placing writes a handful of styles, and its own write may ask for one more; a loop writes thousands here
    expect(seen.count(), 'writes to place the bar again').toBeLessThanOrEqual(40)
    seen.reset()
    await settle(300)
    expect(seen.count(), 'writes once the bar has its place').toBe(0)
    seen.stop()
  })

  it('a second write is answered too', async () => {
    await select(0)
    for (const left of ['0px', '500px', '0px']) {
      await act(async () => void (actions().style.left = left))
      await settle(100)
      canvasHolds(bar().getBoundingClientRect())
    }
  })
})

describe('the bar goes away', () => {
  it("its observers of Puck's elements are disconnected, and a late write is not answered", async () => {
    const observe = vi.spyOn(MutationObserver.prototype, 'observe')
    const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect')
    await select(0)
    const [gone, around] = [bar(), actions()]
    const overlay = around.closest('[data-puck-overlay]') as Element
    const watching = observe.mock.contexts.filter((_, n) => {
      const [target, options] = observe.mock.calls[n] ?? []
      return target === around || (options?.subtree && target !== gone && overlay.contains(target as Node))
    })
    expect(watching.length, "observers of Puck's actions element").toBeGreaterThan(0)
    await select(null)
    expect(gone.isConnected).toBe(false)
    for (const observer of watching) expect(disconnect.mock.contexts).toContain(observer)
    const before = gone.getAttribute('style')
    around.style.left = '500px'
    await settle(100)
    expect(gone.getAttribute('style')).toBe(before)
  })
})
