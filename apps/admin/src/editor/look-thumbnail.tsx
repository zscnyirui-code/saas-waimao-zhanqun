'use client'
// A small true picture of a page: the canvas's own drawing of its sections, in its theme, scaled down. The drawing sits in
// a shadow root, because every picture brings a whole site stylesheet and several of them stand side by side.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { applyOverrides, type PageData, type Theme, type ThemeOverrides } from '@platform/sitespec'
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CanvasRootRender, renderBlockPreview } from './block-preview.tsx'
import { DemoFonts } from './demo-fonts.tsx'
import type { EditorLocale } from './fields.tsx'

const PICTURE_CSS = `
.shot { position: absolute; top: 0; left: 0; transform-origin: 0 0; }
.ec-badge-row, .ec-slot-label, .ec-block:has(.ec-empty) { display: none !important; }
.ec-slot-box { border: 0 !important; padding: 0 !important; background: none !important; }
* { animation: none !important; transition: none !important; }
`

type Blocks = readonly PageData['content'][number][]
type Drawing = { theme: Theme; locale: EditorLocale; factValues: Readonly<Record<string, string>> }

function drawSections(blocks: Blocks, how: Drawing, depth = 1): ReactNode[] {
  return blocks.flatMap((block, index) => {
    const def = FULL_BLOCK_REGISTRY.get(block.type)
    const props = { ...(block.props as Record<string, unknown>) }
    if (!def || props.hidden === true) return []
    // on the canvas Puck hands a container its places as functions; here they draw what is stored
    for (const slot of def.slots ?? []) {
      const inside = Array.isArray(props[slot]) ? (props[slot] as unknown as Blocks) : []
      props[slot] = ({ className }: { className?: string } = {}) => <div className={className}>{drawSections(inside, how, depth + 1)}</div>
    }
    return (
      // biome-ignore lint/suspicious/noArrayIndexKey: a picture is never reordered
      <div key={index}>
        {renderBlockPreview({
          def,
          props,
          locale: how.locale,
          factValues: how.factValues,
          required: false,
          depth,
          containerTypes: [],
          defaultTheme: how.theme,
        })}
      </div>
    )
  })
}

export interface LookThumbnailProps {
  readonly sections: Blocks
  readonly theme: Theme
  readonly overrides?: ThemeOverrides
  readonly locale: EditorLocale
  readonly factValues?: Readonly<Record<string, string>>
  /** width the page is laid out at. The storefront's own breakpoints follow the real window, so keep this a computer's width. */
  readonly screen?: number
  /** height of the picture for each unit of width; `tall` shows the whole page */
  readonly ratio?: number | 'tall'
}

/** Decoration only: whatever holds the picture carries its name. */
export function LookThumbnail({ sections, theme, overrides, locale, factValues = {}, screen = 1280, ratio = 0.75 }: LookThumbnailProps) {
  const [root, setRoot] = useState<ShadowRoot | null>(null)
  const [near, setNear] = useState(false)
  const [width, setWidth] = useState(0)
  const [pageHeight, setPageHeight] = useState(0)
  const host = useRef<HTMLSpanElement | null>(null)
  const shot = useRef<HTMLDivElement | null>(null)

  const attach = useCallback((node: HTMLSpanElement | null) => {
    host.current = node
    if (node) setRoot(node.shadowRoot ?? node.attachShadow({ mode: 'open' }))
  }, [])

  // drawn once it comes near the screen: a panel holds up to fourteen of these
  useEffect(() => {
    const node = host.current
    if (!node || typeof IntersectionObserver === 'undefined') {
      setNear(true)
      return
    }
    const seen = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return
        setNear(true)
        seen.disconnect()
      },
      { rootMargin: '300px' },
    )
    seen.observe(node)
    return () => seen.disconnect()
  }, [])

  useEffect(() => {
    if (!near || !root || typeof ResizeObserver === 'undefined') return
    const measure = () => {
      setWidth(host.current?.clientWidth ?? 0)
      setPageHeight(shot.current?.scrollHeight ?? 0)
    }
    const sizes = new ResizeObserver(measure)
    if (host.current) sizes.observe(host.current)
    if (shot.current) sizes.observe(shot.current)
    measure()
    return () => sizes.disconnect()
  }, [near, root])

  const scale = (width || 160) / screen
  const height = ratio === 'tall' ? Math.max(pageHeight * scale, 160) : undefined
  const picture = (
    <span
      ref={attach}
      aria-hidden="true"
      inert
      data-look-thumbnail={theme.id}
      className="relative block w-full overflow-hidden"
      style={{ background: applyOverrides(theme.tokens, overrides).color.background, ...(height ? { height } : { aspectRatio: `1 / ${ratio}` }) }}
    >
      {root && near
        ? createPortal(
            <>
              <style>{PICTURE_CSS}</style>
              <div ref={shot} className="shot" style={{ width: screen, transform: `scale(${scale})` }}>
                <CanvasRootRender baseTheme={theme} themeOverrides={overrides}>
                  {drawSections(sections, { theme, locale, factValues })}
                </CanvasRootRender>
              </div>
            </>,
            root,
          )
        : null}
    </span>
  )
  // outside the shadow root, where the fonts count
  return (
    <>
      {picture}
      {near ? <DemoFonts theme={theme} overrides={overrides} /> : null}
    </>
  )
}
