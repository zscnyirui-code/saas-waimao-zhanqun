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
    // without this Puck takes the press as the start of moving the whole block
    const release = registerOverlayPortal(edge, { disableDrag: true })
    let cancel: (() => void) | undefined

    const start = (down: PointerEvent): void => {
      const row = edge.parentElement
      const view = edge.ownerDocument.defaultView
      if (down.button !== 0 || !row || !view || cancel) return
      down.preventDefault()
      edge.focus()
      const from = now.current.ratio
      const style = view.getComputedStyle(row)
      const px = (length: string): number => Number.parseFloat(length) || 0
      const width = row.clientWidth - px(style.paddingLeft) - px(style.paddingRight) - (columnShares(from).length - 1) * px(style.columnGap)
      const direction = style.direction === 'rtl' ? -1 : 1
      let next = from

      const move = (e: PointerEvent): void => {
        if (e.pointerId !== down.pointerId || width <= 0) return
        next = moveColumnEdge(from, index, ((e.clientX - down.clientX) * direction * 100) / width)
        edge.dataset.dragging = ''
        now.current.onPreview(next)
      }
      const stop = (keep: boolean): void => {
        cancel = undefined
        for (const [type, listener] of listeners) edge.removeEventListener(type, listener as EventListener)
        delete edge.dataset.dragging
        now.current.onPreview(null)
        if (keep) now.current.commit(next)
      }
      const listeners = [
        ['pointermove', move],
        ['pointerup', () => stop(true)],
        ['pointercancel', () => stop(false)],
        ['lostpointercapture', () => stop(false)],
      ] as const
      for (const [type, listener] of listeners) edge.addEventListener(type, listener as EventListener)
      cancel = () => stop(false)
      edge.setPointerCapture(down.pointerId)
    }

    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && cancel) {
        e.stopPropagation()
        cancel()
        return
      }
      const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key]
      if (step === undefined || cancel) return
      e.preventDefault()
      e.stopPropagation()
      const rtl = edge.parentElement && edge.ownerDocument.defaultView?.getComputedStyle(edge.parentElement).direction === 'rtl'
      now.current.commit(moveColumnEdge(now.current.ratio, index, rtl ? -step : step))
    }

    // capture, because the overlay portal stops the press on this element before its bubble listeners
    edge.addEventListener('pointerdown', start, { capture: true })
    edge.addEventListener('keydown', key)
    return () => {
      cancel?.()
      edge.removeEventListener('pointerdown', start, { capture: true })
      edge.removeEventListener('keydown', key)
      release?.()
    }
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
  look,
  editable,
  locale,
  children,
}: {
  blockId: string
  ratio: string
  stackOrder: string
  /** The class of the chosen look */
  look?: string
  editable: boolean
  locale: EditorLocale
  children: ReactNode
}): ReactNode {
  const [preview, setPreview] = useState<string | null>(null)
  const shown = preview ?? ratio
  return (
    <div
      className={look ? `block-columns ${look}` : 'block-columns'}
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
