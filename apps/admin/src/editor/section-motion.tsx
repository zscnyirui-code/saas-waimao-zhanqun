'use client'
// The motion of one section: the choices behind the "Motion" button of its bar, and what plays on the canvas. A choice plays
// at once, a section that arrives on the page plays once, and nothing plays while someone types or drags. The players are
// the renderer's own (motion-play.ts), so the canvas moves as the published page does.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { type ChosenMotion, motionPresetForBlock, offeredMotions, resolveBlockMotion } from '@platform/renderer/motion-layer'
import { playSectionMotion } from '@platform/renderer/motion-play'
import { DEFAULT_SITE_MOTION, type SiteMotion } from '@platform/sitespec'
import { createUsePuck, useGetPuck } from '@puckeditor/core'
import { type CSSProperties, type ReactElement, useEffect, useRef, useState } from 'react'
import { loadMotionAction } from '@/app/editor/motion-actions'
import { Button } from '@/components/ui/button'
import { useEditorWindow } from './editor-window-context.tsx'
import type { EditorLocale } from './fields.tsx'
import en from './motion-panel/en.json'
import zhCN from './motion-panel/zh-CN.json'
import { sectionName } from './section-catalog.ts'
import type { Choice } from './section-choices.ts'
import type { ThumbnailSite } from './section-thumbnail.tsx'
import { type AnyBlock, isBlockLike } from './tree.ts'

/** Made when first drawn, so that loading this file asks nothing of Puck */
let usePuckStore: ReturnType<typeof createUsePuck> | null = null
const puckStore = (): ReturnType<typeof createUsePuck> => {
  usePuckStore ??= createUsePuck()
  return usePuckStore
}
/** Long enough for a new section to be drawn */
const DRAWN_MS = 60
const TYPING = 'input:not([type="button"], [type="checkbox"], [type="radio"], [type="range"]), textarea, [contenteditable]:not([contenteditable="false"])'

async function siteMotion(siteId: string | null | undefined): Promise<SiteMotion> {
  if (!siteId) return DEFAULT_SITE_MOTION
  const result = await loadMotionAction(siteId).catch(() => null)
  return (result?.ok && result.state?.motion) || DEFAULT_SITE_MOTION
}

const lookOf = (type: string, props: Record<string, unknown>, site: ThumbnailSite | undefined): string | undefined =>
  (props._variant as string | undefined) || site?.theme?.blockVariants?.[type] || FULL_BLOCK_REGISTRY.get(type)?.variants?.[0]

/** Every section of the page in reading order, also those inside another */
function sectionsOf(list: readonly unknown[], shownOnly = false): AnyBlock[] {
  return list.flatMap((item) => {
    if (!isBlockLike(item) || (shownOnly && item.props.hidden === true)) return []
    const inside = Object.values(item.props).flatMap((value) => (Array.isArray(value) ? sectionsOf(value, shownOnly) : []))
    return [item, ...inside]
  })
}

// ---------------------------------------------------------------- what plays on the canvas

let playing: (() => void)[] = []

function stopCanvas(): void {
  for (const stop of playing) stop()
  playing = []
}

const onCanvas = (doc: Document, id: string): HTMLElement | null => doc.querySelector(`[data-editor-canvas] [data-puck-component="${CSS.escape(id)}"]`)

/** Plays these sections of the canvas, in place of whatever played. */
function playSections(doc: Document, sections: readonly AnyBlock[], motion: SiteMotion, site: ThumbnailSite | undefined): void {
  stopCanvas()
  if (doc.activeElement?.matches(TYPING)) return
  playing = sections.flatMap(({ type, props }) => {
    const element = onCanvas(doc, String(props.id))
    if (!element) return []
    const look = lookOf(type, props, site)
    const { preset, chosen } = resolveBlockMotion(type, look, props, {})
    if (preset === 'none') return []
    return [playSectionMotion(element, { type, look, motion, preset: chosen ? (preset ?? undefined) : undefined })]
  })
}

/**
 * Stands beside the page on the canvas. A section that is new to this page (added, or copied) plays once; what was there
 * when the page was opened, or comes back by undo, does not. It also writes on each section what it was told to do, for the
 * "play again" of the whole page, and stops everything while someone drags or types.
 */
export function SectionArrivals(): ReactElement {
  const editor = useEditorWindow()
  const usePuck = puckStore()
  const data = usePuck((s) => s.appState.data)
  const dragging = usePuck((s) => s.appState.ui.isDragging === true)
  const site = usePuck((s) => (s.config.root?.metadata as { site?: ThumbnailSite } | undefined)?.site)
  const here = useRef<HTMLSpanElement>(null)
  const seen = useRef<Set<string> | null>(null)
  const waiting = useRef<string[]>([])
  /** An arrival that was about to play, and how many drags have begun */
  const about = useRef(false)
  const drags = useRef(0)
  const canEdit = editor?.canEdit === true
  const siteId = editor?.siteId

  useEffect(() => {
    const sections = sectionsOf(data.content)
    const ids = sections.map((section) => String(section.props.id))
    if (seen.current) {
      const fresh = ids.filter((id) => !seen.current?.has(id))
      if (fresh.length > 0) waiting.current = fresh
    }
    seen.current = new Set([...(seen.current ?? []), ...ids])
    const doc = here.current?.ownerDocument
    if (!doc) return
    const timer = setTimeout(() => {
      for (const { type, props } of sections) {
        const element = onCanvas(doc, String(props.id))
        if (!element) continue
        const wanted = props._motion as ChosenMotion | undefined
        const { preset, chosen } = resolveBlockMotion(type, lookOf(type, props, site), props, {})
        if (wanted && preset && (chosen || preset === 'none')) element.dataset.motionChoice = preset
        else delete element.dataset.motionChoice
      }
    }, DRAWN_MS)
    return () => clearTimeout(timer)
  }, [data, site])

  useEffect(() => {
    if (dragging) {
      drags.current += 1
      // what a drag interrupted is not made up for after the drop; what arrives by the drag itself waits for it
      if (about.current) waiting.current = []
      about.current = false
      stopCanvas()
      return
    }
    const doc = here.current?.ownerDocument
    const fresh = waiting.current
    if (!doc || !canEdit || fresh.length === 0) return
    about.current = true
    const timer = setTimeout(async () => {
      waiting.current = []
      const before = drags.current
      const motion = await siteMotion(siteId)
      if (drags.current !== before) return
      about.current = false
      const arrived = sectionsOf(data.content).filter((section) => fresh.includes(String(section.props.id)))
      // what arrives inside another new section moves with it
      const outer = arrived.filter((section) => !arrived.some((other) => other !== section && sectionsOf(Object.values(other.props).flat()).includes(section)))
      playSections(doc, outer, motion, site)
    }, DRAWN_MS)
    return () => clearTimeout(timer)
  }, [data, dragging, canEdit, siteId, site])

  useEffect(() => {
    const doc = here.current?.ownerDocument
    if (!doc) return
    const typing = (event: FocusEvent): void => {
      if ((event.target as Element | null)?.matches?.(TYPING)) stopCanvas()
    }
    doc.addEventListener('focusin', typing)
    return () => {
      doc.removeEventListener('focusin', typing)
      stopCanvas()
    }
  }, [])

  return <span ref={here} hidden data-section-arrivals="" />
}

// ---------------------------------------------------------------- the choices

/** A plain drawing with a piece for every motion to move: cards, pictures, a figure */
const SAMPLE_PICTURE =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 16'%3E%3Crect width='24' height='16' fill='%2364748b'/%3E%3Cpath d='M0 16l8-9 5 5 4-4 7 8z' fill='%23cbd5e1'/%3E%3C/svg%3E"

const ROW: CSSProperties = { display: 'flex', flexWrap: 'nowrap', gap: 4, margin: 0, padding: 0 }
const CARD: CSSProperties = {
  ...{ display: 'block', flex: '1 1 0', minWidth: 0, margin: 0, padding: 2, border: 0, borderRadius: 2, overflow: 'hidden' },
  ...{ background: 'var(--color-surface)', color: 'var(--color-ink)', boxShadow: 'var(--shadow-card)' },
}
const PICTURE: CSSProperties = { display: 'block', width: '100%', height: 20, margin: 0, objectFit: 'cover', aspectRatio: 'auto' }

type Option = 'site' | ChosenMotion

function Picture({
  option,
  type,
  look,
  motion,
  name,
  pressed,
  onPress,
}: {
  option: Option
  type: string
  look: string | undefined
  motion: SiteMotion
  name: string
  pressed: boolean
  onPress: () => void
}): ReactElement {
  const sample = useRef<HTMLSpanElement>(null)
  const stop = useRef<() => void>(() => {})
  const play = (): void => {
    stop.current()
    if (option === 'none' || !sample.current) return
    stop.current = playSectionMotion(sample.current, { type, look, motion, repeat: true, preset: option === 'site' ? undefined : option })
  }
  const rest = (): void => stop.current()
  useEffect(() => () => stop.current(), [])
  return (
    <button
      type="button"
      data-motion-option={option}
      aria-label={name}
      aria-pressed={pressed}
      onClick={onPress}
      onPointerEnter={play}
      onPointerLeave={rest}
      onFocus={play}
      onBlur={rest}
      className="flex min-h-11 min-w-0 cursor-pointer flex-col items-stretch gap-1 rounded-[var(--radius-control)] border-2 border-line bg-surface p-2 text-center text-sm text-ink-muted hover:border-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand aria-pressed:border-brand aria-pressed:bg-brand-soft aria-pressed:font-medium aria-pressed:text-brand"
    >
      {/* the class names the players look for, with the look in the elements themselves: on the canvas the website's
          stylesheet has its own rules for them */}
      <span ref={sample} aria-hidden="true" className="block h-12 overflow-hidden rounded-[var(--radius-control)] bg-surface-muted p-1.5">
        <span className="block-motion-sample block">
          <span className="card-grid marquee-track" style={ROW}>
            {['12', '24', '36'].map((figure) => (
              <span key={figure} className="card" style={CARD}>
                <span style={{ display: 'block', overflow: 'hidden' }}>
                  {/* biome-ignore lint/performance/noImgElement: a drawing held in the address itself, nothing to load */}
                  <img alt="" src={SAMPLE_PICTURE} className="card-img" style={PICTURE} />
                </span>
                <span data-figure="" style={{ display: 'block', fontSize: 10, lineHeight: 1.2 }}>
                  {figure}
                </span>
              </span>
            ))}
          </span>
        </span>
      </span>
      <span>{name}</span>
    </button>
  )
}

export function SectionMotion({
  id,
  type,
  props,
  uiLocale,
  onChoose,
}: {
  id: string
  type: string
  props: Record<string, unknown>
  uiLocale: EditorLocale
  onChoose: (choice: Choice) => void
}): ReactElement {
  const copy = (uiLocale === 'en' ? en : zhCN).section
  const editor = useEditorWindow()
  const getPuck = useGetPuck()
  const usePuck = puckStore()
  const content = usePuck((s) => s.appState.data.content)
  const site = usePuck((s) => (s.config.root?.metadata as { site?: ThumbnailSite } | undefined)?.site)
  const box = useRef<HTMLDivElement>(null)
  const siteId = editor?.siteId
  const loading = useRef<Promise<SiteMotion> | null>(null)
  const [motion, setMotion] = useState(DEFAULT_SITE_MOTION)
  const [less, setLess] = useState(false)

  useEffect(() => {
    loading.current = siteMotion(siteId)
    void loading.current.then(setMotion)
    setLess(window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  }, [siteId])

  const look = lookOf(type, props, site)
  const offered = offeredMotions(type, look, props)
  const stored = props._motion as ChosenMotion | undefined
  const current: Option = stored === 'none' || (stored && offered.includes(stored)) ? stored : 'site'
  // what buyers do not see carries nothing, also what stands inside a hidden section
  const carrier = offered.includes('page-transition') ? sectionsOf(content, true).find((section) => section.props._motion === 'page-transition') : undefined

  // a line that scrolls and a picture that drifts do not wait to be scrolled to
  const moves = current === 'site' ? motionPresetForBlock(type, look) : current
  const bar = type === 'Purchase' && look === 'sticky-bar'
  const arrives = !bar && moves !== null && moves !== 'marquee' && moves !== 'parallax'

  const play = (): void => {
    const doc = box.current?.ownerDocument
    if (!doc) return
    stopCanvas()
    setTimeout(async () => {
      const now = getPuck().getItemById(id) as AnyBlock | undefined
      const at = await (loading.current ?? siteMotion(siteId))
      // a drag may have begun in the wait: nothing moves under it
      if (now && !getPuck().appState.ui.isDragging) playSections(doc, [now], at, site)
    }, DRAWN_MS / 2)
  }

  const choose = (option: Option): void => {
    onChoose({
      id: option,
      apply: (now) => {
        const { _motion: _before, ...rest } = now
        return option === 'site' ? rest : { ...rest, _motion: option }
      },
    })
    play()
  }

  return (
    <div ref={box} className="flex flex-col gap-3">
      <p className="font-medium">{copy.title}</p>
      <div className="grid grid-cols-3 gap-2">
        {(['site', 'none', ...offered] as const).map((option) => (
          <Picture
            key={option}
            option={option}
            type={type}
            look={look}
            motion={motion}
            name={copy.options[option]}
            pressed={option === current}
            onPress={() => choose(option)}
          />
        ))}
      </div>
      {current === 'page-transition' ? (
        <p data-motion-carries="" className="text-ink-muted">
          {copy.carries}
        </p>
      ) : null}
      {carrier && String(carrier.props.id) !== id ? (
        <p data-motion-taken="" className="text-ink-muted">
          {copy.taken.replace('{name}', sectionName(carrier.type, uiLocale))}
        </p>
      ) : null}
      {motion.enabled && current !== 'none' && arrives ? (
        <p data-motion-when="" className="text-ink-muted">
          {copy.when}
        </p>
      ) : null}
      {!motion.enabled ? (
        <p data-motion-off="" className="text-ink-muted">
          {copy.off}
        </p>
      ) : less ? (
        <p data-motion-less="" className="text-ink-muted">
          {copy.less}
        </p>
      ) : current !== 'none' ? (
        <Button type="button" variant="outline" className="min-h-11" data-motion-again="" onClick={play}>
          {copy.again}
        </Button>
      ) : null}
    </div>
  )
}
