// Filling a grid: one more tile from under the grid, a standing line about making a tile bigger, and where a section
// added from the library goes while a tile is selected.
import { useDragDropManager } from '@dnd-kit/react'
import { createUsePuck, registerOverlayPortal, useGetPuck } from '@puckeditor/core'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { MAX_NESTING_DEPTH, MAX_TOTAL_BLOCKS, measurePageTree } from './dnd-guards.ts'
import { useEditorWindow } from './editor-window-context.tsx'
import type { EditorLocale } from './fields.tsx'
import { keepFingerSize } from './finger-size.ts'
import { sectionCategory, sectionName } from './section-catalog.ts'

/** Pictures, text and products are what a tile holds. A form, questions or another grid are sections of the page. */
const TILE_CATEGORIES = new Set(['products', 'categories', 'text'])

const WORDS = {
  en: {
    add: 'Add a tile',
    added: (name: string) => `Added to the grid: ${name}`,
    hint: 'Click a tile, then drag its corner to make it bigger.',
    full: `This page is full: it holds at most ${MAX_TOTAL_BLOCKS} parts. Delete some first.`,
  },
  'zh-CN': {
    add: '添加一格',
    added: (name: string) => `已加入网格：${name}`,
    hint: '点一格，再拖它右下角的小方块，就能变大。',
    full: `页面已满：最多 ${MAX_TOTAL_BLOCKS} 个部分。请先删除一些。`,
  },
} as const

type GetPuck = ReturnType<typeof useGetPuck>

/** What a fresh section of this type holds, as Puck starts it */
const startsOf = (config: ReturnType<GetPuck>['config'], type: string) => ({
  content: [{ type, props: config.components[type]?.defaultProps ?? {} }],
})

/** How deep the grid lies; a section of the page itself is at 1 */
const depthOf = (data: ReturnType<GetPuck>['appState']['data'], id: string): number => measurePageTree(data).depthByBlockId.get(id) ?? MAX_NESTING_DEPTH

/** The words for a section that went into a grid */
export const addedToGrid = (type: string, locale: EditorLocale): string => WORDS[locale].added(sectionName(type, locale))

/** Right after the selected tile, inside its grid; null when no tile is selected or the section is no tile */
export function afterSelectedTile(getPuck: GetPuck, type: string): { zone: string; index: number } | null {
  if (!TILE_CATEGORIES.has(sectionCategory(type))) return null
  const { selectedItem, getSelectorForId, getItemById } = getPuck()
  const at = selectedItem ? getSelectorForId(selectedItem.props.id) : undefined
  const [gridId, slot] = (at?.zone ?? '').split(':') as [string, string | undefined]
  if (!at?.zone || slot !== 'items' || getItemById(gridId)?.type !== 'Grid') return null
  return { zone: at.zone, index: at.index + 1 }
}

/** Adds a section and selects it, as one undo step: the same steps Puck takes when an item is dropped */
export function insertSection(getPuck: GetPuck, type: string, zone: string, index: number): string {
  const { dispatch, resolveDataById } = getPuck()
  const id = `${type}-${crypto.randomUUID()}`
  dispatch({ type: 'insert', componentType: type, destinationIndex: index, destinationZone: zone, id, recordHistory: true })
  dispatch({ type: 'setUi', ui: { itemSelector: { index, zone } } })
  resolveDataById(id, 'insert')
  return id
}

/** The tile "Add a tile" has just made, until it has been brought into view */
let justAdded: { gridId: string; id: string } | null = null

/**
 * "Add a tile" and the list of links make the page longer below a grid that ends it, so a tile picked up there would
 * scroll the page at once and the grid would slide away. The canvas therefore does not scroll by itself until the
 * pointer has left the grid the tile came from.
 */
function useNoScrollOverGrid(gridId: string): void {
  const manager = useDragDropManager()
  const getPuck = useGetPuck()
  const bar = useRef(getPuck)
  bar.current = getPuck
  useEffect(() => {
    if (!manager) return
    // `Scroller` is not exported to us; of the plugins only it answers what can be scrolled
    const scroller = () => manager.plugins.find((plugin) => 'getScrollableElements' in plugin)
    let held = false
    const release = (): void => {
      if (held) scroller()?.enable()
      held = false
    }
    const stops = [
      manager.monitor.addEventListener('beforedragstart', ({ operation }) => {
        const id = String(operation.source?.id ?? '')
        if (bar.current().getSelectorForId(id)?.zone !== `${gridId}:items`) return
        held = true
        scroller()?.disable()
      }),
      manager.monitor.addEventListener('dragmove', ({ operation }) => {
        if (!held) return
        const grid = operation.source?.element?.ownerDocument.querySelector(`[data-puck-component="${CSS.escape(gridId)}"]`)
        const view = grid?.ownerDocument.defaultView
        if (!grid || !view) return
        // the pointer is told in the editor's window; the canvas is a scaled frame in it
        const frame = view.frameElement?.getBoundingClientRect()
        const scale = frame?.width ? frame.width / view.innerWidth : 1
        const x = (operation.position.current.x - (frame?.left ?? 0)) / scale
        const y = (operation.position.current.y - (frame?.top ?? 0)) / scale
        const box = grid.getBoundingClientRect()
        if (x < box.left || x > box.right || y < box.top || y > box.bottom) release()
      }),
      manager.monitor.addEventListener('dragend', release),
    ]
    return () => {
      for (const stop of stops) stop()
      release()
    }
  }, [manager, gridId])
}

/** Under a grid on the canvas while it, or one of its tiles, is selected. A tile is most often a picture. */
function GridMore({ gridId, locale }: { gridId: string; locale: EditorLocale }): ReactNode {
  const w = WORDS[locale]
  const editor = useEditorWindow()
  const getPuck = useGetPuck()
  const bar = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  // A page with one section more is drawn anew, this button with it: what was added is looked after from the new one
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when this button appears
  useEffect(() => {
    const control = button.current
    const view = control?.ownerDocument.defaultView
    if (!control || !view || justAdded?.gridId !== gridId) return
    const { id } = justAdded
    const look = (): void => {
      const tile = control.ownerDocument.querySelector(`[data-puck-component="${CSS.escape(id)}"]`)
      if (!tile) return
      watch.disconnect()
      justAdded = null
      const show = (): void => tile.scrollIntoView?.({ block: 'nearest' })
      view.requestAnimationFrame(() => {
        control.focus({ preventScroll: true })
        show()
      })
      // a picture takes its room only once it is read
      tile.querySelector('img')?.addEventListener('load', show, { once: true })
    }
    const watch = new MutationObserver(look)
    watch.observe(control.ownerDocument.body, { childList: true, subtree: true })
    look()
    return () => watch.disconnect()
  }, [])

  useNoScrollOverGrid(gridId)

  const add = (): void => {
    const { appState, config, selectedItem, getSelectorForId, getItemById, getPermissions } = getPuck()
    if (getPermissions().insert === false) return
    if (measurePageTree(appState.data).totalBlocks + measurePageTree(startsOf(config, 'Image')).totalBlocks > MAX_TOTAL_BLOCKS) {
      editor?.notify(w.full, 'danger')
      return
    }
    const zone = `${gridId}:items`
    const at = selectedItem && selectedItem.props.id !== gridId ? getSelectorForId(selectedItem.props.id) : undefined
    const items = (getItemById(gridId)?.props as { items?: unknown[] } | undefined)?.items ?? []
    const id = insertSection(getPuck, 'Image', zone, at?.zone === zone ? at.index + 1 : items.length)
    justAdded = { gridId, id }
    editor?.notify(addedToGrid('Image', locale), 'success')
  }
  const latest = useRef(add)
  latest.current = add

  useEffect(() => {
    const box = bar.current
    const control = button.current
    if (!box || !control) return
    // without this Puck's outline lies over the button and takes the press
    const release = registerOverlayPortal(control, { disableDrag: true })
    const unscale = keepFingerSize(box, 'zoom')
    // the press must not reach the grid, which would be selected instead; nor Delete the selected section
    const click = (event: Event): void => {
      event.stopPropagation()
      latest.current()
    }
    const keys = (event: KeyboardEvent): void => {
      if (!event.ctrlKey && !event.metaKey) event.stopPropagation()
    }
    control.addEventListener('click', click)
    control.addEventListener('keydown', keys)
    return () => {
      control.removeEventListener('click', click)
      control.removeEventListener('keydown', keys)
      unscale()
      release?.()
    }
  }, [])

  return (
    <div ref={bar} className="ec-grid-more">
      <button ref={button} type="button">
        {w.add}
      </button>
      {editor?.device === 'phone' ? null : <p>{w.hint}</p>}
    </div>
  )
}

/** Nothing unless this is the grid being worked in, by someone who may change the page */
export function GridTools({ blockId, locale }: { blockId: string; locale: EditorLocale }): ReactNode {
  const [usePuck] = useState(() => createUsePuck())
  // Puck lets go of the selection while a section is dragged. What stands under a grid stays as it was until the drop,
  // or the page would move under the pointer
  const last = useRef(false)
  const here = usePuck((s) => {
    if (s.appState.ui.isDragging) return last.current
    const id = s.selectedItem ? String(s.selectedItem.props.id) : ''
    const grid = s.selectedItem?.type === 'Grid' ? id : (s.getSelectorForId(id)?.zone ?? '').split(':')[0]
    // a grid at the deepest level can hold nothing
    return grid === blockId && s.getItemById(blockId)?.type === 'Grid' && depthOf(s.appState.data, blockId) < MAX_NESTING_DEPTH
  })
  last.current = here
  const editable = usePuck((s) => s.getPermissions().edit !== false)
  const editor = useEditorWindow()
  return here && editable && editor?.canEdit ? <GridMore gridId={blockId} locale={locale} /> : null
}

// The canvas wears the shop's colours, which may be dark: these are editor colours no shop theme sets (--color-surface is one it does)
export const GRID_MORE_CSS = `
.ec-grid-more { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 8px 12px; padding: 8px; font: 400 14px/1.4 system-ui, sans-serif; }
.ec-grid-more > button { min-block-size: 44px; min-inline-size: 44px; padding: 0 16px; border: 1px solid var(--color-brand-strong); border-radius: 999px; background: var(--color-on-brand); color: var(--color-brand-strong); font: inherit; font-weight: 500; cursor: pointer; pointer-events: auto; }
.ec-grid-more > button::before { content: "+ " / ""; }
.ec-grid-more > button:focus-visible { outline: 3px solid var(--color-brand-strong); outline-offset: 2px; box-shadow: 0 0 0 5px var(--color-on-brand); }
.ec-grid-more > p { margin: 0; padding: 6px 12px; border-radius: 8px; background: var(--color-on-brand); color: var(--color-ink); }
`.trim()
