// Filling a grid: one more tile from under the grid, a standing line about making a tile bigger, and where a section
// added from the library goes while a tile is selected.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { createUsePuck, registerOverlayPortal, useGetPuck } from '@puckeditor/core'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { MAX_NESTING_DEPTH, MAX_TOTAL_BLOCKS, measurePageTree } from './dnd-guards.ts'
import { useEditorWindow } from './editor-window-context.tsx'
import type { EditorLocale } from './fields.tsx'
import { keepFingerSize } from './finger-size.ts'

const WORDS = {
  en: {
    add: 'Add a tile',
    hint: 'Click a tile, then drag its corner to make it bigger.',
    full: `This page is full: it holds at most ${MAX_TOTAL_BLOCKS} parts. Delete some first.`,
  },
  'zh-CN': { add: '添加一格', hint: '点一格，再拖它右下角的小方块，就能变大。', full: `页面已满：最多 ${MAX_TOTAL_BLOCKS} 个部分。请先删除一些。` },
} as const

type GetPuck = ReturnType<typeof useGetPuck>

/** What a fresh section of this type holds, as Puck starts it */
const startsOf = (config: ReturnType<GetPuck>['config'], type: string) => ({
  content: [{ type, props: config.components[type]?.defaultProps ?? {} }],
})

/** How deep the grid lies; a section of the page itself is at 1 */
const depthOf = (data: ReturnType<GetPuck>['appState']['data'], id: string): number => measurePageTree(data).depthByBlockId.get(id) ?? MAX_NESTING_DEPTH

/** A page holds only so many levels, and an area with parts of its own needs one more than it takes itself */
function fitsInGrid(getPuck: GetPuck, gridId: string, type: string): boolean {
  const { appState, config } = getPuck()
  const depth = depthOf(appState.data, gridId)
  if (FULL_BLOCK_REGISTRY.get(type)?.slots?.length && depth >= MAX_NESTING_DEPTH - 1) return false
  return depth + measurePageTree(startsOf(config, type)).maxDepth <= MAX_NESTING_DEPTH
}

/** Right after the selected tile, inside its grid; null when no tile is selected or the section cannot stand there */
export function afterSelectedTile(getPuck: GetPuck, type: string): { zone: string; index: number } | null {
  const { selectedItem, getSelectorForId, getItemById } = getPuck()
  const at = selectedItem ? getSelectorForId(selectedItem.props.id) : undefined
  const [gridId, slot] = (at?.zone ?? '').split(':') as [string, string | undefined]
  if (!at?.zone || slot !== 'items' || getItemById(gridId)?.type !== 'Grid' || !fitsInGrid(getPuck, gridId, type)) return null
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

/** Under a grid on the canvas while it, or one of its tiles, is selected. A tile is most often a picture. */
function GridMore({ gridId, locale }: { gridId: string; locale: EditorLocale }): ReactNode {
  const w = WORDS[locale]
  const editor = useEditorWindow()
  const getPuck = useGetPuck()
  const bar = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)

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
    insertSection(getPuck, 'Image', zone, at?.zone === zone ? at.index + 1 : items.length)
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
  const here = usePuck((s) => {
    const id = s.selectedItem ? String(s.selectedItem.props.id) : ''
    const grid = s.selectedItem?.type === 'Grid' ? id : (s.getSelectorForId(id)?.zone ?? '').split(':')[0]
    // a grid at the deepest level can hold nothing
    return grid === blockId && s.getItemById(blockId)?.type === 'Grid' && depthOf(s.appState.data, blockId) < MAX_NESTING_DEPTH
  })
  const editable = usePuck((s) => s.getPermissions().edit !== false)
  const editor = useEditorWindow()
  return here && editable && editor?.canEdit ? <GridMore gridId={blockId} locale={locale} /> : null
}

// The canvas wears the shop's colours, which may be dark: these are the editor's own, readable on any of them
export const GRID_MORE_CSS = `
.ec-grid-more { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 8px 12px; padding: 8px; font: 400 14px/1.4 system-ui, sans-serif; }
.ec-grid-more > button { min-block-size: 44px; min-inline-size: 44px; padding: 0 16px; border: 1px solid #4338ca; border-radius: 999px; background: #fff; color: #4338ca; font: inherit; font-weight: 500; cursor: pointer; pointer-events: auto; }
.ec-grid-more > button::before { content: "+ " / ""; }
.ec-grid-more > button:focus-visible { outline: 3px solid #4338ca; outline-offset: 2px; box-shadow: 0 0 0 5px #fff; }
.ec-grid-more > p { margin: 0; padding: 6px 12px; border-radius: 8px; background: #fff; color: #1f2937; }
`.trim()
