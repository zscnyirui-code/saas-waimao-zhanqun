// @vitest-environment happy-dom
/// <reference lib="dom" />
// A section with a background of its own and much room around its words. Scrolled to from above or below the window, it
// comes in as soon as its edge does: the band must not stand there and then be taken away. One that was in the window when
// the page opened, with only its room showing, waits for its words.
import { DEFAULT_SITE_MOTION } from '@platform/sitespec'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildDeferredMotionJs } from '../src/motion-layer.ts'

const WINDOW = 800
const ROOM = 100
const STEP = 10

/** The page is one section: room, a line of words, room. `top` is where it starts on the page. */
function visibleWhenPlayed(preset: string, top: number): number {
  document.body.innerHTML = `<main><section id="a" data-motion-preset="${preset}" data-motion-chosen><p>Words</p></section></main>`
  let scrolled = 0
  let playedAt: number | null = null
  const box = (el: Element) => new DOMRect(0, (el.matches('p') ? top + ROOM : top) - scrolled, 360, el.matches('p') ? 30 : ROOM * 2 + 30)
  vi.stubGlobal('innerHeight', WINDOW)
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }))
  const observers: { tell: IntersectionObserverCallback; watched: Map<Element, boolean | null> }[] = []
  vi.stubGlobal('IntersectionObserver', function observer(tell: IntersectionObserverCallback) {
    const watched = new Map<Element, boolean | null>()
    observers.push({ tell, watched })
    return { observe: (el: Element) => watched.set(el, null), unobserve: (el: Element) => watched.delete(el), disconnect: () => watched.clear() }
  })
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return box(this)
  })
  Element.prototype.animate = () => {
    playedAt ??= scrolled
    return { cancel() {} } as unknown as Animation
  }
  const draw = () => {
    for (const { tell, watched } of observers) {
      const entries = [...watched].flatMap(([target, before]) => {
        const now = box(target).top < WINDOW * 0.95 && box(target).bottom > 0
        if (now === before) return []
        watched.set(target, now)
        return [{ target, isIntersecting: now, boundingClientRect: box(target) } as unknown as IntersectionObserverEntry]
      })
      if (entries.length) tell(entries, {} as IntersectionObserver)
    }
  }
  new Function(buildDeferredMotionJs(DEFAULT_SITE_MOTION))()
  draw()
  while (playedAt === null && scrolled < top) {
    scrolled += STEP
    draw()
  }
  if (playedAt === null) throw new Error('it never played')
  return Math.min(WINDOW, WINDOW - (top - playedAt))
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(Element.prototype, 'animate')
  document.body.innerHTML = ''
})

describe('a section with a background of its own', () => {
  it.each(['fade-up', 'reveal-mask', 'page-transition'])('%s: below the window, it comes in at its edge', (preset) => {
    expect(visibleWhenPlayed(preset, WINDOW + 20)).toBeLessThanOrEqual(WINDOW * 0.05 + STEP)
  })

  it.each(['fade-up', 'reveal-mask', 'page-transition'])('%s: its room in the window at first, it waits for its words', (preset) => {
    expect(visibleWhenPlayed(preset, WINDOW - 30)).toBeGreaterThan(ROOM)
  })
})
