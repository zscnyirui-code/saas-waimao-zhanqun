// Plays a section's animation once, or again and again, where the site's own stylesheet and motion script do not run: over a
// picture in the library and on the editor canvas. It uses the browser's own animations on the storefront's markup, with the
// movements and paces of motion-layer.ts, and leaves the markup as it found it. Browser code: no node modules here.
import { DEFAULT_SITE_MOTION, type SiteMotion } from '@platform/sitespec'
import { MOTION_KEYFRAMES, MOTION_PARTS, MARQUEE_REFERENCE_PX, motionPresetForBlock, motionValues } from './motion-layer.ts'

export interface PlayMotionOptions {
  /** The section's type in the registry, and which of its looks */
  readonly type: string
  readonly look?: string | undefined
  readonly motion?: SiteMotion | undefined
  /** Starts again after a pause until stopped */
  readonly repeat?: boolean
}

const PAUSE = 1200
const ROOT = '[class^="block-"], [class*=" block-"]'
const nothing = (): void => {}

/** Counts the figures up as the published page does; returns the way back to the exact text. */
function countUp(root: Element, duration: number): () => void {
  const view = root.ownerDocument.defaultView
  const figures = [...root.querySelectorAll('dd')].flatMap((dd) => {
    const raw = dd.textContent ?? ''
    const m = /^([^0-9-]*)([0-9][0-9,.]*)(.*)$/s.exec(raw)
    const target = Number(m?.[2]?.replace(/,/g, ''))
    if (!m || !Number.isFinite(target) || target <= 0) return []
    const decimals = m[2]?.split('.')[1]?.length ?? 0
    return [{ dd, raw, put: (share: number) => `${m[1]}${(target * share).toFixed(decimals)}${m[3]}` }]
  })
  if (!view || figures.length === 0) return nothing
  const start = view.performance.now()
  let frame = 0
  const step = (now: number): void => {
    const p = Math.min(1, Math.max(0, now - start) / duration)
    for (const { dd, raw, put } of figures) dd.textContent = p < 1 ? put(1 - (1 - p) ** 3) : raw
    if (p < 1) frame = view.requestAnimationFrame(step)
  }
  frame = view.requestAnimationFrame(step)
  return () => {
    view.cancelAnimationFrame(frame)
    for (const { dd, raw } of figures) dd.textContent = raw
  }
}

/** `host` holds the drawn section. Returns what stops it; calling that twice is fine. */
export function playSectionMotion(host: Element, { type, look, motion = DEFAULT_SITE_MOTION, repeat = false }: PlayMotionOptions): () => void {
  const view = host.ownerDocument.defaultView
  const root = host.matches(ROOT) ? host : host.querySelector<HTMLElement>(ROOT)
  if (!view || !root || typeof root.animate !== 'function' || !motion.enabled) return nothing
  if (view.matchMedia('(prefers-reduced-motion: reduce)').matches) return nothing

  const v = motionValues(motion)
  const running = new Set<Animation>()
  const undo: (() => void)[] = []
  let timer = 0
  const animate = (el: Element, frames: Keyframe[], timing: KeyframeAnimationOptions): void => {
    const animation = el.animate(frames, timing)
    running.add(animation)
    animation.onfinish = () => running.delete(animation)
  }
  const style = (el: HTMLElement, values: Partial<Record<'overflow' | 'whiteSpace' | 'position' | 'display' | 'inset', string>>): void => {
    const before = el.getAttribute('style')
    Object.assign(el.style, values)
    undo.push(() => (before === null ? el.removeAttribute('style') : el.setAttribute('style', before)))
  }
  // the canvas and the library do not carry the site's variables, so the numbers go in themselves
  const enter: Keyframe[] = MOTION_KEYFRAMES['motion-fade-up'].map((frame) => ({
    ...frame,
    transform: frame.transform.replace(/var\(--motion-reveal-distance\)/, `${v.distance}px`).replace(/var\(--motion-reveal-scale, 1\)/, String(v.scale)),
  }))
  const comeIn = (el: Element, turn = 0) => animate(el, enter, { duration: v.reveal, delay: turn * v.step, easing: v.enter, fill: 'backwards' })

  const parts = [...root.querySelectorAll(MOTION_PARTS)]
  // the section as a whole keeps its size, as on the published page
  const rootComesIn = () =>
    animate(
      root,
      [
        { opacity: '0', transform: `translateY(${v.distance}px)` },
        { opacity: '1', transform: 'none' },
      ],
      {
        duration: v.reveal,
        easing: v.enter,
        fill: 'backwards',
      },
    )
  const partsComeIn = () => {
    if (parts.length === 0) rootComesIn()
    parts.forEach((part, i) => {
      comeIn(part, i % 5)
    })
  }

  /** One round; how long it takes in milliseconds. */
  const round = (): number => {
    switch (motionPresetForBlock(type, look)) {
      case 'marquee': {
        const line = root.querySelector<HTMLElement>('.marquee-track') ?? root.querySelector<HTMLElement>('.announcement-inner') ?? root
        const width = line.scrollWidth || MARQUEE_REFERENCE_PX
        const duration = ((v.marquee * 1000) / MARQUEE_REFERENCE_PX) * width * 2
        if (line.parentElement instanceof view.HTMLElement) style(line.parentElement, { overflow: 'hidden' })
        animate(
          line,
          [
            { transform: 'none', offset: 0 },
            { transform: 'translateX(-100%)', offset: 0.5 },
            { transform: 'translateX(100%)', offset: 0.5 },
            { transform: 'none', offset: 1 },
          ],
          { duration },
        )
        return duration
      }
      case 'count-up':
        partsComeIn()
        undo.push(countUp(root, v.count))
        return Math.max(v.count, v.reveal)
      case 'reveal-mask': {
        const slides = [...root.querySelectorAll<HTMLElement>('.carousel-slide')]
        const [first, second] = slides
        if (!first || !second) {
          animate(
            root,
            MOTION_KEYFRAMES['motion-reveal-mask'].map((frame) => ({ ...frame })),
            { duration: v.reveal, easing: 'ease-in-out' },
          )
          return v.reveal
        }
        if (first.parentElement) style(first.parentElement, { position: 'relative', overflow: 'hidden' })
        style(second, { display: 'block', position: 'absolute', inset: '0 0 auto 0' })
        const across = (el: Element, from: string, to: string) =>
          animate(el, [{ transform: from }, { transform: to }], { duration: v.slide, easing: v.ease, fill: 'both' })
        across(first, 'none', 'translateX(-100%)')
        across(second, 'translateX(100%)', 'none')
        return v.slide + PAUSE
      }
      case 'hover-lift': {
        partsComeIn()
        const card = root.querySelector('.card')
        const picture = card?.querySelector('.card-img, .case-img')
        const inset = (1 - 1 / v.zoom) * 50
        const there = { duration: v.state, delay: v.reveal, easing: v.ease, direction: 'alternate', iterations: 2 } as const
        if (card) animate(card, [{ transform: 'none' }, { transform: `translateY(${-v.lift}px)` }], there)
        if (picture)
          animate(
            picture,
            [
              { transform: 'none', clipPath: 'inset(0)' },
              { transform: `scale(${v.zoom})`, clipPath: `inset(${inset}%)` },
            ],
            there,
          )
        return v.reveal + v.state * 2
      }
      case 'stagger':
      case 'parallax':
        partsComeIn()
        return v.reveal + v.step * 4
      default:
        rootComesIn()
        return v.reveal
    }
  }

  const clear = (): void => {
    view.clearTimeout(timer)
    for (const animation of running) animation.cancel()
    running.clear()
    for (const back of undo.splice(0).reverse()) back()
  }
  const run = (): void => {
    const length = round()
    timer = view.setTimeout(
      () => {
        clear()
        if (repeat) run()
      },
      length + (repeat ? PAUSE : 0),
    )
  }
  run()
  return clear
}
