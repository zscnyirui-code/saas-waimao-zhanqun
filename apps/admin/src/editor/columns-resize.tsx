// Column widths by hand: a handle between two columns on the canvas, and the same value as a preset list in the panel.
// The width lives in the block's own `ratio` (1:2, or 35:65 after a drag), which the published page reads too.
import { columnShares, columnTracks } from '@platform/sitespec'
import { AutoField, type Field, registerOverlayPortal, useGetPuck } from '@puckeditor/core'
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react'
import type { EditorLocale } from './fields.tsx'

/** No column can be dragged below this share of the row, in percent */
export const MIN_COLUMN_SHARE = 10

export const COLUMN_PRESETS: readonly string[] = ['1:1', '1:2', '2:1', '1:1:1']

/** Whole percentages that add up to 100 */
function toPercent(shares: readonly number[]): number[] {
  const total = shares.reduce((sum, share) => sum + share, 0)
  let upTo = 0
  let given = 0
  return shares.map((share) => {
    upTo += share
    const percent = Math.round((upTo / total) * 100) - given
    given += percent
    return percent
  })
}

/** Moves the line after column `index` by `by` percent of the row: one neighbour gets what the other gives up */
export function moveColumnEdge(ratio: unknown, index: number, by: number): string {
  const shares = toPercent(columnShares(ratio))
  const left = shares[index]
  const right = shares[index + 1]
  if (left === undefined || right === undefined) return shares.join(':')
  const next = Math.min(left + right - MIN_COLUMN_SHARE, Math.max(MIN_COLUMN_SHARE, Math.round(left + by)))
  return shares
    .with(index, next)
    .with(index + 1, left + right - next)
    .join(':')
}

const WORDS: Record<EditorLocale, { edge: (n: number) => string; custom: (ratio: string) => string }> = {
  en: { edge: (n) => `Width of columns ${n} and ${n + 1}. Drag, or use the arrow keys.`, custom: (ratio) => `Custom (${ratio})` },
  'zh-CN': { edge: (n) => `第 ${n} 栏与第 ${n + 1} 栏的宽度。可拖动，也可用方向键调整。`, custom: (ratio) => `自定义（${ratio}）` },
}

// Part of the canvas stylesheet. An edge is placed in the grid area of the column before it, so it follows the tracks, and
// stands in the middle of the 1rem gap after that column. A phone stacks the columns, so there is no width to drag.
export const COLUMN_EDGE_CSS = `
.ec-column-edge { position: absolute; inset-block: 0; inset-inline-end: calc(-0.5rem - 12px); z-index: 3; inline-size: 24px; cursor: col-resize; touch-action: none; -webkit-user-select: none; user-select: none; }
.ec-column-edge::before { content: ""; position: absolute; inset-block: 0; inset-inline-start: 10px; inline-size: 4px; border-radius: 2px; background: var(--color-brand); opacity: 0.35; }
.ec-column-edge:hover::before, .ec-column-edge:focus-visible::before, .ec-column-edge[data-dragging]::before { opacity: 1; }
@container (max-width: 640px) { .ec-column-edge { display: none; } }
`

/** One drag of a handle: `move` while the pointer is down, `end` once; `keep` is false when it was called off */
export interface HandleDrag {
  move: (event: PointerEvent) => void
  end: (keep: boolean) => void
}

/**
 * The pointer and keyboard work of a handle on the canvas, for the columns here and the items of a grid
 * (grid-resize.tsx). `press` starts a drag, or returns null when there is nothing to drag; `key` gets the keys pressed
 * while no drag runs. Escape, a lost or cancelled pointer call a drag off. Returns the cleanup.
 */
export function bindResizeHandle(
  handle: HTMLElement,
  { press, key }: { press: (down: PointerEvent) => HandleDrag | null; key: (event: KeyboardEvent) => void },
): () => void {
  // without this Puck takes the press as the start of moving the whole block
  const release = registerOverlayPortal(handle, { disableDrag: true })
  let cancel: (() => void) | undefined

  const start = (down: PointerEvent): void => {
    if (down.button !== 0 || cancel) return
    const drag = press(down)
    if (!drag) return
    down.preventDefault()
    handle.focus()

    // Escape reaches the drag wherever the focus is: in the canvas, or in the window around its frame
    const view = handle.ownerDocument.defaultView
    const documents = [handle.ownerDocument, view?.frameElement?.ownerDocument].filter((doc) => doc !== undefined)
    const onEscape = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      stop(false)
    }
    // the drag is the pointer's that began it: another finger or mouse neither moves nor ends it
    const own = (then: (e: PointerEvent) => void) => (e: PointerEvent) => {
      if (e.pointerId === down.pointerId) then(e)
    }
    const stop = (keep: boolean): void => {
      cancel = undefined
      for (const [type, listener] of listeners) handle.removeEventListener(type, listener as EventListener)
      for (const doc of documents) doc.removeEventListener('keydown', onEscape, { capture: true })
      delete handle.dataset.dragging
      drag.end(keep)
    }
    const listeners = [
      [
        'pointermove',
        own((e) => {
          handle.dataset.dragging = ''
          drag.move(e)
        }),
      ],
      ['pointerup', own(() => stop(true))],
      ['pointercancel', own(() => stop(false))],
      ['lostpointercapture', own(() => stop(false))],
    ] as const
    for (const [type, listener] of listeners) handle.addEventListener(type, listener as EventListener)
    for (const doc of documents) doc.addEventListener('keydown', onEscape, { capture: true })
    cancel = () => stop(false)
    handle.setPointerCapture(down.pointerId)
  }

  const keys = (e: KeyboardEvent): void => {
    if (!cancel) key(e)
  }
  // the browser's click after a drag, a press or a called-off drag would select what holds the handle instead
  const click = (e: MouseEvent): void => e.stopPropagation()

  // capture, because the overlay portal stops the press on this element before its bubble listeners
  handle.addEventListener('pointerdown', start, { capture: true })
  handle.addEventListener('keydown', keys)
  handle.addEventListener('click', click)
  return () => {
    cancel?.()
    handle.removeEventListener('pointerdown', start, { capture: true })
    handle.removeEventListener('keydown', keys)
    handle.removeEventListener('click', click)
    release?.()
  }
}

function ColumnEdge({
  blockId,
  ratio,
  index,
  locale,
  onPreview,
}: {
  blockId: string
  ratio: string
  index: number
  locale: EditorLocale
  onPreview: (ratio: string | null) => void
}): ReactNode {
  const getPuck = useGetPuck()
  const ref = useRef<HTMLDivElement>(null)
  const canEdit = getPuck().getPermissions().edit !== false

  const commit = (next: string): void => {
    const { dispatch, getItemById, getSelectorForId } = getPuck()
    const item = getItemById(blockId)
    const at = getSelectorForId(blockId)
    if (!item || !at || item.props.ratio === next) return
    dispatch({ type: 'replace', destinationIndex: at.index, destinationZone: at.zone, data: { ...item, props: { ...item.props, ratio: next } } })
  }

  // the listeners below are added once; they read the block as it is now
  const now = useRef({ ratio, commit, onPreview })
  now.current = { ratio, commit, onPreview }

  useEffect(() => {
    const edge = ref.current
    if (!edge || !canEdit) return
    return bindResizeHandle(edge, {
      press: (down) => {
        const row = edge.parentElement
        const view = edge.ownerDocument.defaultView
        if (!row || !view) return null
        const from = now.current.ratio
        const style = view.getComputedStyle(row)
        const px = (length: string): number => Number.parseFloat(length) || 0
        const width = row.clientWidth - px(style.paddingLeft) - px(style.paddingRight) - (columnShares(from).length - 1) * px(style.columnGap)
        const direction = style.direction === 'rtl' ? -1 : 1
        let next = from
        return {
          move: (e) => {
            if (width <= 0) return
            next = moveColumnEdge(from, index, ((e.clientX - down.clientX) * direction * 100) / width)
            now.current.onPreview(next)
          },
          end: (keep) => {
            now.current.onPreview(null)
            if (keep) now.current.commit(next)
          },
        }
      },
      key: (e) => {
        const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key]
        if (step === undefined) return
        e.preventDefault()
        e.stopPropagation()
        const rtl = edge.parentElement && edge.ownerDocument.defaultView?.getComputedStyle(edge.parentElement).direction === 'rtl'
        now.current.commit(moveColumnEdge(now.current.ratio, index, rtl ? -step : step))
      },
    })
  }, [index, canEdit])

  if (!canEdit) return null
  const percent = toPercent(columnShares(ratio))
  const share = percent[index] ?? 0
  const both = share + (percent[index + 1] ?? 0)
  return (
    // biome-ignore lint/a11y/useSemanticElements: a focusable splitter with a value, which an <hr> cannot show
    <div
      ref={ref}
      className="ec-column-edge"
      role="separator"
      aria-orientation="vertical"
      aria-label={WORDS[locale].edge(index + 1)}
      aria-valuemin={MIN_COLUMN_SHARE}
      aria-valuemax={both - MIN_COLUMN_SHARE}
      aria-valuenow={share}
      aria-valuetext={`${share}% / ${both - share}%`}
      tabIndex={0}
      style={{ gridColumn: `${index + 1} / ${index + 2}` }}
    />
  )
}

/** The row of columns on the canvas. The handles need Puck around them, so a plain render of the block has none. */
export function ColumnsRow({
  blockId,
  ratio,
  stackOrder,
  editable,
  locale,
  children,
}: {
  blockId: string
  ratio: string
  stackOrder: string
  editable: boolean
  locale: EditorLocale
  children: ReactNode
}): ReactNode {
  const [preview, setPreview] = useState<string | null>(null)
  const shown = preview ?? ratio
  return (
    <div
      className="block-columns"
      data-ratio={shown}
      data-stack-order={stackOrder}
      style={{ position: 'relative', '--columns': columnTracks(shown) } as CSSProperties}
    >
      {children}
      {editable
        ? columnShares(ratio)
            .slice(1)
            // biome-ignore lint/suspicious/noArrayIndexKey: an edge is its position in the row
            .map((_, index) => <ColumnEdge key={index} blockId={blockId} ratio={shown} index={index} locale={locale} onPreview={setPreview} />)
        : null}
    </div>
  )
}

/** The panel's list of presets, plus the dragged widths while they are none of them */
export function makeColumnsRatioField(locale: EditorLocale): Field {
  return {
    type: 'custom',
    render: ({ field, value, onChange, readOnly, id }) => (
      <AutoField
        id={id}
        field={{
          type: 'select',
          label: field.label,
          options: [
            ...COLUMN_PRESETS.map((preset) => ({ label: preset, value: preset })),
            ...(typeof value === 'string' && !COLUMN_PRESETS.includes(value) ? [{ label: WORDS[locale].custom(value), value }] : []),
          ],
        }}
        value={value}
        onChange={onChange}
        readOnly={readOnly}
      />
    ),
  }
}
