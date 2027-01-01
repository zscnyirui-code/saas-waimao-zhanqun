// The room an item of a Grid takes: the handle at its corner on the canvas, and what "Size" in the section bar shares with
// it. The value is the item's own `_place`, which the published page reads too (storefront-css.ts draws it on both).
import { gridPlaceCss } from '@platform/renderer/storefront-css'
import { MAX_PLACE, placeInGrid } from '@platform/sitespec'
import { createUsePuck, useGetPuck } from '@puckeditor/core'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { bindResizeHandle } from './columns-resize.tsx'
import { useEditorWindow } from './editor-window-context.tsx'
import type { EditorLocale } from './fields.tsx'
import { keepFingerSize } from './finger-size.ts'
import { GRID_MORE_CSS, GridTools } from './grid-tiles.tsx'

export interface GridSize {
  cols: number
  rows: number
}

export const GRID_WORDS = {
  en: {
    tool: 'Size',
    toolLong: 'Change the size',
    normal: 'Normal',
    wide: 'Wide',
    tall: 'Tall',
    large: 'Large',
    row: 'Whole row',
    handle: ({ cols, rows }: GridSize) => `Size of this item: ${cols} wide, ${rows} high. Drag, or use the arrow keys.`,
    now: ({ cols, rows }: GridSize) => `Now ${cols} wide, ${rows} high.`,
    phone: 'You see the size in the computer view. On a phone the items stand one below the other.',
  },
  'zh-CN': {
    tool: '大小',
    toolLong: '改大小',
    normal: '普通',
    wide: '加宽',
    tall: '加高',
    large: '大块',
    row: '整行',
    handle: ({ cols, rows }: GridSize) => `这一项的大小：宽 ${cols} 格，高 ${rows} 格。可拖动，也可用方向键调整。`,
    now: ({ cols, rows }: GridSize) => `现在宽 ${cols} 格，高 ${rows} 格。`,
    phone: '在电脑视图里能看到大小。手机上会从上到下排列。',
  },
} as const

export const sizeId = ({ cols, rows }: GridSize): string => `${cols}x${rows}`

/** What is announced after a change: only while the item still has that size, so an undo leaves no old words */
export const sizeWords = (said: GridSize | null, shown: GridSize, locale: EditorLocale): string =>
  said && sizeId(said) === sizeId(shown) ? GRID_WORDS[locale].now(shown) : ''

/** The sizes "Size" offers in a grid of `columns`. In a grid of two, a wide item is a whole row and is there once. */
export function sizeOptions(columns: number, locale: EditorLocale): (GridSize & { id: string; label: string })[] {
  const w = GRID_WORDS[locale]
  const option = (cols: number, rows: number, label: string) => ({ cols, rows, id: sizeId({ cols, rows }), label })
  return [
    option(1, 1, w.normal),
    option(2, 1, columns === 2 ? w.row : w.wide),
    option(1, 2, w.tall),
    option(2, 2, w.large),
    ...(columns > 2 ? [option(columns, 1, w.row)] : []),
  ]
}

/** How many columns the grid has that holds the items of `zone`; 0 when the zone is not a grid's */
export function gridColumnsOf(zone: string | undefined, getItemById: (id: string) => { type: string; props: object } | undefined): number {
  const [parentId, slot] = (zone ?? '').split(':') as [string, string | undefined]
  const parent = slot === 'items' ? getItemById(parentId) : undefined
  if (parent?.type !== 'Grid') return 0
  const columns = (parent.props as { columns?: unknown }).columns
  return typeof columns === 'number' ? columns : 3
}

/**
 * Stores a size on an item of a grid, as one undo step; one cell removes the setting. Nothing happens when the item is
 * already shown at that size. True when it was changed.
 */
export function resizeGridItem(getPuck: ReturnType<typeof useGetPuck>, id: string, size: GridSize): boolean {
  const { dispatch, getItemById, getSelectorForId } = getPuck()
  const item = getItemById(id)
  const at = getSelectorForId(id)
  if (!item || !at) return false
  const columns = gridColumnsOf(at.zone, getItemById)
  const { _place, ...props } = item.props as Record<string, unknown>
  if (!columns || sizeId(placeInGrid(_place, columns)) === sizeId(size)) return false
  const { cols, rows } = size
  const place = { ...(cols > 1 ? { cols } : {}), ...(rows > 1 ? { rows } : {}) }
  const data = { ...item, props: { ...props, id, ...(cols * rows > 1 ? { _place: place } : {}) } }
  dispatch({ type: 'replace', destinationIndex: at.index, destinationZone: at.zone, data })
  return true
}

/** The item's cells inside a grid of `columns`, for a button of "Size" */
export function SizePicture({ cols, rows, columns }: GridSize & { columns: number }): ReactNode {
  const step = 96 / columns
  const cells = Array.from({ length: columns * MAX_PLACE.rows }, (_, n) => ({ x: n % columns, y: Math.floor(n / columns) }))
  return (
    <svg aria-hidden="true" viewBox="0 0 100 68" className="h-14 w-full">
      {cells.map(({ x, y }) => (
        <rect
          key={`${x}-${y}`}
          x={3 + x * step}
          y={3 + y * 22}
          width={step - 2}
          height="18"
          rx="3"
          fill="currentColor"
          opacity={x < cols && y < rows ? 0.7 : 0.15}
        />
      ))}
    </svg>
  )
}

const clamp = (value: number, max: number): number => Math.min(max, Math.max(1, value))

const px = (length: string): number => Number.parseFloat(length) || 0

/** The tracks a browser has laid out, in pixels; empty where it says none */
const tracksOf = (template: string): number[] => {
  const sizes = template.split(' ').map(Number.parseFloat)
  return sizes.every(Number.isFinite) ? sizes : []
}

/**
 * Where an item ends for each size, measured from its own start: the ends that can be seen, which differ from row to row.
 * `offset` is where the item starts in the grid. Past the last track, further ones are taken to be as large as it is.
 */
function endsFrom(tracks: readonly number[], gap: number, offset: number, max: number): number[] {
  let first = 0
  for (let start = 0, n = 0, best = Number.POSITIVE_INFINITY; n < tracks.length; start += (tracks[n] ?? 0) + gap, n++) {
    if (Math.abs(start - offset) < best) [first, best] = [n, Math.abs(start - offset)]
  }
  const ends: number[] = []
  let end = -gap
  for (let n = 0; n < max; n++) {
    end += (tracks[first + n] ?? tracks[tracks.length - 1] ?? 0) + gap
    ends.push(end)
  }
  return ends
}

/** The size whose end is closest to where the handle was let go */
const sizeAt = (ends: readonly number[], at: number): number =>
  ends.reduce((best, end, n) => (Math.abs(end - at) < Math.abs((ends[best] ?? 0) - at) ? n : best), 0) + 1

function GridHandle({
  blockId,
  shown,
  columns,
  locale,
  onPreview,
  onSaid,
}: {
  blockId: string
  shown: GridSize
  columns: number
  locale: EditorLocale
  onPreview: (size: GridSize | null) => void
  onSaid: (size: GridSize) => void
}): ReactNode {
  const getPuck = useGetPuck()
  const ref = useRef<HTMLButtonElement>(null)

  const commit = (size: GridSize): void => {
    if (resizeGridItem(getPuck, blockId, size)) onSaid(size)
  }
  // the listeners below are added once; they read the item as it is now
  const now = useRef({ shown, columns, commit, onPreview })
  now.current = { shown, columns, commit, onPreview }

  useEffect(() => {
    const handle = ref.current
    if (!handle) return
    const unscale = keepFingerSize(handle)
    // Puck's element of the item is the one that stands in the grid
    const item = () => handle.closest<HTMLElement>('[data-puck-component]')
    const styleOfGrid = () => {
      const zone = item()?.closest<HTMLElement>('.grid-items')
      return zone ? handle.ownerDocument.defaultView?.getComputedStyle(zone) : undefined
    }
    const release = bindResizeHandle(handle, {
      press: (down) => {
        const box = item()?.getBoundingClientRect()
        const zone = item()?.closest<HTMLElement>('.grid-items')
        const style = styleOfGrid()
        if (!box || !zone || !style) return null
        const { shown: from, columns } = now.current
        const gapX = px(style.columnGap)
        const gapY = px(style.rowGap)
        const cellX = (box.width - (from.cols - 1) * gapX) / from.cols
        const cellY = (box.height - (from.rows - 1) * gapY) / from.rows
        const rtl = style.direction === 'rtl'
        const around = zone.getBoundingClientRect()
        // read at the press: the grid lays itself out anew while the handle is held
        const across = tracksOf(style.gridTemplateColumns)
        const high = tracksOf(style.gridTemplateRows)
        const endsX = across.length ? endsFrom(across, gapX, rtl ? around.right - box.right : box.left - around.left, columns) : []
        const endsY = high.length ? endsFrom(high, gapY, box.top - around.top, MAX_PLACE.rows) : []
        const direction = rtl ? -1 : 1
        let next = from
        return {
          move: (e) => {
            if (cellX <= 0 || cellY <= 0) return
            next = {
              cols: endsX.length
                ? sizeAt(endsX, rtl ? box.right - e.clientX : e.clientX - box.left)
                : clamp(Math.round((box.width + (e.clientX - down.clientX) * direction + gapX) / (cellX + gapX)), columns),
              rows: endsY.length
                ? sizeAt(endsY, e.clientY - box.top)
                : clamp(Math.round((box.height + e.clientY - down.clientY + gapY) / (cellY + gapY)), MAX_PLACE.rows),
            }
            now.current.onPreview(next)
          },
          end: (keep) => {
            now.current.onPreview(null)
            if (keep) now.current.commit(next)
          },
        }
      },
      key: (e) => {
        const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]
        if (!step) return
        e.preventDefault()
        e.stopPropagation()
        const [across = 0, down = 0] = step
        const { shown, columns } = now.current
        const side = styleOfGrid()?.direction === 'rtl' ? -across : across
        now.current.commit({ cols: clamp(shown.cols + side, columns), rows: clamp(shown.rows + down, MAX_PLACE.rows) })
      },
    })
    return () => {
      release()
      unscale()
    }
  }, [])

  return <button ref={ref} type="button" className="ec-grid-handle" data-grid-handle="" aria-label={GRID_WORDS[locale].handle(shown)} />
}

/**
 * Around every section on the canvas: an item of a grid is drawn at its size, and has the handle while it is selected.
 * Anything else is left as it is.
 */
export function GridItemFrame({ blockId, place, locale, children }: { blockId: string; place: unknown; locale: EditorLocale; children: ReactNode }): ReactNode {
  // made here, not when the module is read: tests replace Puck with what they need of it
  const [usePuck] = useState(() => createUsePuck())
  const columns = usePuck((s) => gridColumnsOf(s.getSelectorForId(blockId)?.zone, s.getItemById))
  const selected = usePuck((s) => s.selectedItem?.props.id === blockId)
  const editable = usePuck((s) => s.getSelectorForId(blockId) !== undefined && s.getPermissions().edit !== false)
  const editor = useEditorWindow()
  const [preview, setPreview] = useState<GridSize | null>(null)
  const [said, setSaid] = useState<GridSize | null>(null)

  // the same shape whether or not anything stands under a grid, so that selecting never draws its items anew
  const framed = (
    <>
      {children}
      <GridTools blockId={blockId} locale={locale} />
    </>
  )
  if (!columns) return framed
  const shown = preview ?? placeInGrid(place, columns)
  const handle = selected && editable && editor?.canEdit !== false && editor?.device !== 'phone'
  return (
    <div data-grid-item="" data-place={shown.cols * shown.rows > 1 ? sizeId(shown) : undefined}>
      {framed}
      {preview ? <div className="ec-grid-outline" data-grid-outline={sizeId(preview)} aria-hidden="true" /> : null}
      {handle ? <GridHandle blockId={blockId} shown={shown} columns={columns} locale={locale} onPreview={setPreview} onSaid={setSaid} /> : null}
      <p role="status" className="sr-only">
        {selected ? sizeWords(said, shown, locale) : ''}
      </p>
    </div>
  )
}

// Puck's own element stands in the grid here, with the block's tag a few elements further in; the rules are the site's
const ITEM = '.grid-items > [data-puck-component] > [data-grid-item]'
const BLOCK = ['.ec-block', '[data-fade-on] > .ec-block'].flatMap((inside) => [`${inside} > .ec-html > *`, `${inside} > :not(.ec-html, .ec-badge-row)`])
const SIZED_GRID = `.grid-items:has(> [data-puck-component] > [data-grid-item][data-place])`

export const GRID_ITEM_CSS = `
${gridPlaceCss({
  sized: SIZED_GRID,
  cell: (mark) => [`.grid-items > [data-puck-component]:has(> [data-grid-item]${mark})`],
  block: BLOCK.map((block) => `[data-grid-item][data-place] > ${block}`),
  wrap: ['.grid-items > [data-puck-component]:has(> [data-grid-item][data-place])'],
  items: BLOCK.map((block) => `${SIZED_GRID} > [data-puck-component] > [data-grid-item] > ${block}`),
}).join('\n')}
/* every item of such a grid fills its row, as it does on the site */
@media (min-width: 48rem) {
  ${SIZED_GRID} > [data-puck-component] { display: flex; flex-direction: column; }
  ${SIZED_GRID} :is(${ITEM}, ${ITEM} > [data-fade-on], ${ITEM} > .ec-block, ${ITEM} > [data-fade-on] > .ec-block, ${ITEM} > .ec-block > .ec-html) { display: flex; flex-direction: column; flex: 1 0 auto; }
  ${SIZED_GRID} :is(${BLOCK.map((block) => `${ITEM} > ${block}`).join(', ')}):not(.block-spacer) { flex: 1 0 auto; }
}
[data-grid-item] { position: relative; }
${GRID_MORE_CSS}
.ec-grid-outline { position: absolute; inset: 0; z-index: 2; border: 2px dashed var(--color-brand); pointer-events: none; }
.ec-grid-handle { position: absolute; inset-block-end: 0; inset-inline-end: 0; z-index: 3; inline-size: 44px; block-size: 44px; margin: 0; padding: 0; border: 0; background: transparent; cursor: nwse-resize; transform-origin: 100% 100%; touch-action: none; -webkit-user-select: none; user-select: none; pointer-events: auto; }
.ec-grid-handle:dir(rtl) { cursor: nesw-resize; transform-origin: 0 100%; }
.ec-grid-handle::after { content: ""; position: absolute; inset-block-end: 4px; inset-inline-end: 4px; inline-size: 20px; block-size: 20px; border: 2px solid var(--color-on-brand); border-radius: 4px; background: var(--color-brand); box-shadow: 0 0 0 1px var(--color-brand); }
.ec-grid-handle:focus-visible { outline: 2px solid var(--color-brand); outline-offset: -2px; }
`.trim()
