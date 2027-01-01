'use client'
// How the whole site moves: one theme, on or off, one speed. Each click saves and plays on the page being edited. There is
// nothing to set per section here.
import { type MotionPresetId, motionPresetForBlock } from '@platform/renderer/motion-layer'
import { playSectionMotion } from '@platform/renderer/motion-play'
import { SITE_MOTION_SPEEDS, SITE_MOTION_THEMES, type SiteMotion } from '@platform/sitespec'
import { useCallback, useEffect, useRef, useState } from 'react'
import { loadMotionAction, saveMotionAction } from '@/app/editor/motion-actions'
import { Button } from '@/components/ui/button'
import { SegmentedControl, SegmentedControlItem } from '@/components/ui/segmented-control'
import { Switch } from '@/components/ui/switch'
import type { SiteRevision } from '@/server/site-saved-combinations'
import type { EditorLocale } from './fields.tsx'
import en from './motion-panel/en.json'
import zhCN from './motion-panel/zh-CN.json'

type Copy = typeof en
type Note = 'saving' | 'saved' | keyof Copy['errors']

/** Long enough to see every section come in; a scrolling line would go on for a minute. */
const CANVAS_PLAY_MS = 6000

/** Plays every section of the page being edited, inside the canvas frame. */
function playPage(motion: SiteMotion): () => void {
  const page = document.querySelector<HTMLIFrameElement>('iframe#preview-frame')?.contentDocument ?? document
  const stops = [...page.querySelectorAll<HTMLElement>('[data-editor-canvas] [data-block-type]')].flatMap((section) => {
    const { blockType = '', variant } = section.dataset
    // what a section was told to do (section-motion.tsx), and a section that stands still takes what is inside it along
    if (section.closest('[data-motion-choice="none"]')) return []
    const preset = section.closest<HTMLElement>('[data-puck-component]')?.dataset.motionChoice as MotionPresetId | undefined
    // what holds other sections moves with them
    return preset || motionPresetForBlock(blockType, variant) ? [playSectionMotion(section, { type: blockType, look: variant, motion, preset })] : []
  })
  const stop = () => {
    clearTimeout(timer)
    for (const end of stops) end()
  }
  const timer = setTimeout(stop, CANVAS_PLAY_MS)
  return stop
}

/** A small page that moves as the theme does while it is pointed at or has the focus */
function ThemeCard({
  motion,
  name,
  text,
  chosen,
  disabled,
  onChoose,
}: {
  motion: SiteMotion
  name: string
  text: string
  chosen: boolean
  disabled: boolean
  onChoose: () => void
}) {
  const sample = useRef<HTMLSpanElement>(null)
  const stop = useRef<() => void>(() => {})
  const play = () => {
    stop.current()
    if (sample.current) stop.current = playSectionMotion(sample.current, { type: 'ProductGrid', motion, repeat: true })
  }
  const rest = () => stop.current()
  useEffect(() => () => stop.current(), [])
  return (
    <button
      type="button"
      data-motion-theme={motion.theme}
      aria-pressed={chosen}
      disabled={disabled}
      className={`ui-interactive flex min-h-11 w-full items-center gap-3 rounded-[var(--radius-card)] border-2 bg-surface p-3 text-start hover:bg-surface-hover disabled:opacity-60 ${chosen ? 'border-brand' : 'border-line'}`}
      onPointerEnter={play}
      onPointerLeave={rest}
      onFocus={play}
      onBlur={rest}
      onClick={onChoose}
    >
      <span ref={sample} aria-hidden="true" className="block w-24 shrink-0 overflow-hidden rounded-[var(--radius-control)] bg-surface-muted p-2">
        <span className="block-motion-sample block">
          <span className="card-grid flex gap-1.5">
            {[0, 1, 2].map((n) => (
              <span key={n} className="card block flex-1 space-y-1 rounded-sm bg-surface p-1 shadow-[var(--shadow-card)]">
                <span className="card-img block h-5 rounded-sm bg-brand" />
                <span className="block h-1 rounded-full bg-line-strong" />
              </span>
            ))}
          </span>
        </span>
      </span>
      <span className="min-w-0">
        <span className="block text-sm font-semibold text-ink">{name}</span>
        <span className="block text-sm text-ink-muted">{text}</span>
      </span>
    </button>
  )
}

export interface MotionPanelProps {
  uiLocale: EditorLocale
  canEdit: boolean
  siteId: string | null
  /** The site's stamp before and after a save here: the style panel then knows that nothing else changed */
  onSiteChange?: (revision: SiteRevision) => void
}

export function MotionPanel({ uiLocale, canEdit, siteId, onSiteChange }: MotionPanelProps) {
  const copy: Copy = uiLocale === 'en' ? en : zhCN
  const [status, setStatus] = useState<'loading' | 'failed' | 'none' | 'ready'>('loading')
  const [allowed, setAllowed] = useState(false)
  const [motion, setMotion] = useState<SiteMotion | null>(null)
  const [note, setNote] = useState<Note | null>(null)
  const [less, setLess] = useState(false)
  const saved = useRef<SiteMotion | null>(null)
  const stop = useRef<() => void>(() => {})
  const queue = useRef<Promise<void>>(Promise.resolve())
  const clicks = useRef(0)

  const load = useCallback(async (): Promise<void> => {
    if (!siteId) return setStatus('none')
    setStatus('loading')
    const result = await loadMotionAction(siteId).catch(() => ({ ok: false as const }))
    if (!result.ok) return setStatus('failed')
    if (!result.state) return setStatus('none')
    saved.current = result.state.motion
    setMotion(result.state.motion)
    setAllowed(result.state.canEdit)
    setStatus('ready')
  }, [siteId])

  useEffect(() => {
    void load()
    setLess(window.matchMedia('(prefers-reduced-motion: reduce)').matches)
    return () => stop.current()
  }, [load])

  const play = (next: SiteMotion): void => {
    stop.current()
    stop.current = playPage(next)
  }

  const choose = (next: SiteMotion): void => {
    if (!siteId) return
    setMotion(next)
    play(next)
    setNote('saving')
    const click = ++clicks.current
    // one save at a time, and of several quick clicks only the last
    queue.current = queue.current.then(async () => {
      if (click !== clicks.current) return
      const result = await saveMotionAction(siteId, next).catch(() => ({ ok: false as const, reason: 'failed' as const }))
      if (result.ok) {
        saved.current = next
        if (result.revision) onSiteChange?.(result.revision)
      }
      if (click !== clicks.current) return
      setNote(result.ok ? 'saved' : result.reason)
      if (!result.ok) setMotion(saved.current)
    })
  }

  const locked = !canEdit || !allowed
  return (
    <section aria-label={copy.title} data-motion-panel="" className="space-y-4 p-4">
      <div>
        <h2 data-panel-title="" className="text-base font-semibold text-ink">
          {copy.title}
        </h2>
        <p className="mt-1 text-sm text-ink-muted">{copy.intro}</p>
      </div>
      {status === 'loading' ? (
        <p role="status" className="text-sm text-ink-muted">
          {copy.loading}
        </p>
      ) : null}
      {status === 'failed' ? (
        <div className="space-y-3">
          <p role="alert" className="text-sm text-danger">
            {copy.loadFailed}
          </p>
          <Button type="button" variant="outline" onClick={() => void load()}>
            {copy.retry}
          </Button>
        </div>
      ) : null}
      {status === 'none' ? <p className="text-sm text-ink-muted">{copy.noSite}</p> : null}
      {status === 'ready' && motion ? (
        <>
          {locked ? <p className="text-sm text-ink-muted">{copy.readOnly}</p> : null}
          <Switch label={copy.on} checked={motion.enabled} disabled={locked} onCheckedChange={(enabled) => choose({ ...motion, enabled })} />
          {motion.enabled ? (
            <>
              <div className="space-y-2">
                {SITE_MOTION_THEMES.map((theme) => (
                  <ThemeCard
                    key={theme}
                    motion={{ ...motion, theme }}
                    name={copy.themes[theme].name}
                    text={copy.themes[theme].text}
                    chosen={motion.theme === theme}
                    disabled={locked}
                    onChoose={() => choose({ ...motion, theme })}
                  />
                ))}
              </div>
              <div className="space-y-2">
                <p className="text-sm font-medium text-ink">{copy.speed}</p>
                <SegmentedControl
                  aria-label={copy.speed}
                  className="flex"
                  value={motion.speed}
                  disabled={locked}
                  onValueChange={(speed) => choose({ ...motion, speed: speed as SiteMotion['speed'] })}
                >
                  {SITE_MOTION_SPEEDS.map((speed) => (
                    <SegmentedControlItem key={speed} value={speed} data-motion-speed={speed} className="flex-1">
                      {copy.speeds[speed]}
                    </SegmentedControlItem>
                  ))}
                </SegmentedControl>
              </div>
              {less ? (
                <p className="text-sm text-ink-muted">{copy.less}</p>
              ) : (
                <Button type="button" variant="outline" data-motion-play="" onClick={() => play(motion)}>
                  {copy.play}
                </Button>
              )}
            </>
          ) : (
            <p className="text-sm text-ink-muted">{copy.off}</p>
          )}
        </>
      ) : null}
      {note === 'saving' || note === 'saved' ? (
        <p role="status" className={`text-sm ${note === 'saved' ? 'font-medium text-ok' : 'text-ink-muted'}`}>
          {copy[note]}
        </p>
      ) : null}
      {note && note !== 'saving' && note !== 'saved' ? (
        <p role="alert" className="text-sm text-danger">
          {copy.errors[note]}
        </p>
      ) : null}
    </section>
  )
}
