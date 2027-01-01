// @vitest-environment happy-dom
/// <reference lib="dom" />
// The second review of the motion of one section. What a buyer could read when the page opened stays put, and everything
// else still plays: empty room of a section in the window is not the section, and where the parts move one by one each part
// is looked at by itself. A bar that is always in the window is not offered a motion that plays on arrival.
//
// The published script and markup run on a page with real places: every piece of text, picture and field has a row of its
// own, what is around them is as large as they are, a section has empty room above and below. Observers are told what a
// browser would tell them for that place, with their own margin and thresholds, so it does not matter what the script
// watches. How it looks is measured in Chromium.
import { type BlockMotion, DEFAULT_SITE_MOTION, type PageData } from '@platform/sitespec'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { createStaticSiteRenderer } from '../src/index.ts'
import { buildDeferredMotionJs, offeredMotions } from '../src/motion-layer.ts'

type Block = PageData['content'][number]

// ---------------------------------------------------------------- the page and its window

const WINDOW = 800
const ROOM = 100
const ROW = 50
/** A card or a figure is higher, so that a section can be in the window in part */
const PART = 200
/** Where everything stands on the page */
const places = new Map<Element, { top: number; bottom: number }>()
let scrolled = 0

const own = (el: Element): boolean => [...el.childNodes].some((node) => node.nodeType === 3 && node.textContent?.trim())
/** The pieces that are drawn: text, pictures, fields; not what is closed or hidden */
function leaves(el: Element): Element[] {
  if (el.matches('script, style, template, dialog, [hidden], [popover], input[type="hidden"], source')) return []
  if (el.matches('details:not([open])')) return [...el.querySelectorAll(':scope > summary')]
  if (own(el) || el.children.length === 0 || el.matches('svg, picture, select')) return [el]
  return [...el.children].flatMap(leaves)
}
/** Puts the sections of the page under each other, from `start` on, with `gap` between them; returns where their content begins */
function layOut(start: number, gap = 1000): Record<string, number> {
  places.clear()
  let at = start
  const begins: Record<string, number> = {}
  for (const section of document.querySelectorAll('main > *')) {
    const top = at
    at += ROOM
    begins[section.id] = at
    for (const leaf of leaves(section)) {
      const height = leaf.matches('[data-part]') ? PART : ROW
      places.set(leaf, { top: at, bottom: at + height })
      at += height
    }
    at += ROOM
    places.set(section, { top, bottom: at })
    at += gap
  }
  return begins
}
function placeOf(el: Element): { top: number; bottom: number } | null {
  for (let up: Element | null = el; up && !up.matches('main'); up = up.parentElement) {
    const known = places.get(up)
    // what stands inside a piece of text is where that text is
    if (known && (up === el || !up.parentElement?.matches('main'))) return known
  }
  const inside = [...el.children].map(placeOf).filter((place) => place !== null)
  return inside.length > 0 ? { top: Math.min(...inside.map(({ top }) => top)), bottom: Math.max(...inside.map(({ bottom }) => bottom)) } : null
}
const boxOf = (el: Element): DOMRect => {
  const place = placeOf(el)
  return place ? new DOMRect(0, place.top - scrolled, 360, place.bottom - place.top) : new DOMRect()
}
const inWindow = (el: Element): boolean => {
  const { top, bottom } = boxOf(el)
  return bottom > top && top < WINDOW && bottom > 0
}

interface Watcher {
  tell: IntersectionObserverCallback
  margin: { top: number; bottom: number }
  thresholds: number[]
  watched: Map<Element, string | null>
}
let watchers: Watcher[] = []
const length = (value: string | undefined): number => (value?.endsWith('%') ? (Number.parseFloat(value) / 100) * WINDOW : Number.parseFloat(value ?? '0') || 0)

/** What a browser does once per picture it draws: tells the observers what has changed, then runs what waits for the picture */
function picture() {
  for (const watcher of watchers) {
    const entries: IntersectionObserverEntry[] = []
    for (const [target, before] of watcher.watched) {
      const box = boxOf(target)
      const [top, bottom] = [-watcher.margin.top, WINDOW + watcher.margin.bottom]
      const isIntersecting = target.isConnected && box.height > 0 && box.top <= bottom && box.bottom >= top
      const shown = isIntersecting ? Math.max(0, Math.min(box.bottom, bottom) - Math.max(box.top, top)) : 0
      const ratio = box.height > 0 ? shown / box.height : 0
      const reached = watcher.thresholds.filter((threshold) => ratio >= threshold).length
      const state = `${isIntersecting} ${isIntersecting ? reached : 0}`
      if (state === before) continue
      watcher.watched.set(target, state)
      // below its first threshold a browser says "not intersecting"
      entries.push({
        ...{ target, isIntersecting: isIntersecting && reached > 0, intersectionRatio: ratio, boundingClientRect: box, time: performance.now() },
        ...{ rootBounds: new DOMRect(0, top, 360, bottom - top), intersectionRect: new DOMRect(0, Math.max(box.top, top), 360, shown) },
      } as unknown as IntersectionObserverEntry)
    }
    if (entries.length > 0) watcher.tell(entries, {} as IntersectionObserver)
  }
  vi.advanceTimersByTime(20)
}
/** Goes there the way a wheel does, 60 px at a time */
function scrollTo(goal: number) {
  while (scrolled !== goal) {
    scrolled += Math.max(-60, Math.min(60, goal - scrolled))
    window.dispatchEvent(new Event('scroll'))
    picture()
  }
  picture()
  vi.advanceTimersByTime(300)
}

interface Move {
  el: Element
  frames: Keyframe[]
  /** Where the window was when it began */
  at: number
}
let moves: Move[] = []
let less = false
let heard: ((event: MediaQueryListEvent) => void)[] = []

const byId = (id: string): HTMLElement => {
  const element = document.getElementById(id)
  if (!element) throw new Error(`no section ${id}`)
  return element
}
const on = (el: Element) => moves.filter((move) => el.contains(move.el))
/** What a movement of an element, or of anything around it, does to it */
const onOrAround = (el: Element) => moves.filter((move) => move.el.contains(el))
const hides = ({ frames }: Move) =>
  frames.some((frame) => Number(frame.opacity ?? 1) < 1 || (frame.clipPath && !/^inset\(0 0 0 0\)$/.test(String(frame.clipPath))))
const comesIn = (el: Element) => onOrAround(el).filter(hides).length
const names = (list: Iterable<Element>) => [...list].map((el) => el.textContent?.trim().slice(0, 20))

/** Opens the page with the window at `at`; the script comes, and the browser draws for a second */
function open(at = 0) {
  scrolled = at
  new Function(buildDeferredMotionJs(DEFAULT_SITE_MOTION))()
  for (let i = 0; i < 50; i += 1) picture()
}
/** To the end of the page and back, twice: everything that waits for its turn has had it */
function wander() {
  const end = Math.max(...[...places.values()].map(({ bottom }) => bottom))
  for (const goal of [end, 0, end, 0]) scrollTo(goal)
  vi.advanceTimersByTime(5000)
}

beforeEach(() => {
  vi.useFakeTimers()
  ;[moves, watchers, heard, less, scrolled] = [[], [], [], false, 0]
  places.clear()
  vi.stubGlobal('innerHeight', WINDOW)
  vi.stubGlobal('matchMedia', (media: string) => ({
    ...{ media, matches: media.includes('no-preference') ? !less : media.includes('reduce') && less },
    addEventListener: (_type: string, hear: (event: MediaQueryListEvent) => void) => heard.push(hear),
    removeEventListener() {},
    addListener: (hear: (event: MediaQueryListEvent) => void) => heard.push(hear),
    removeListener() {},
  }))
  vi.stubGlobal('IntersectionObserver', function observer(tell: IntersectionObserverCallback, options: IntersectionObserverInit = {}) {
    const sides = (options.rootMargin ?? '0px').trim().split(/\s+/)
    const thresholds = [options.threshold ?? 0].flat()
    const watcher: Watcher = { tell, margin: { top: length(sides[0]), bottom: length(sides[2] ?? sides[0]) }, thresholds, watched: new Map() }
    watchers.push(watcher)
    return {
      observe: (el: Element) => {
        if (!watcher.watched.has(el)) watcher.watched.set(el, null)
      },
      unobserve: (el: Element) => watcher.watched.delete(el),
      disconnect: () => watcher.watched.clear(),
      takeRecords: () => [],
    }
  })
  Element.prototype.animate = function (this: Element, frames) {
    moves.push({ el: this, frames: frames as Keyframe[], at: scrolled })
    return { cancel() {}, finish() {}, onfinish: null, finished: new Promise(() => {}), playState: 'running' } as unknown as Animation
  }
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return boxOf(this)
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(Element.prototype, 'animate')
  document.head.innerHTML = ''
  document.body.innerHTML = ''
})

// ---------------------------------------------------------------- what stands on the page

const block = (type: string, id: string, props: Record<string, unknown>, motion?: BlockMotion): Block =>
  ({ type, props: { id, _v: 1, ...props, ...(motion ? { _motion: motion } : {}) } }) as Block
const text = (id: string, motion?: BlockMotion) =>
  block('RichText', id, { content: { blocks: [{ type: 'p', children: [{ text: `Words of ${id}` }] }] }, width: 'normal' }, motion)

/** The published home page with only these sections */
function publish(content: Block[]): string {
  const demo = buildDemoCompileInput()
  const pages = demo.site.pages.map((page) => {
    if (page.type !== 'HOME') return page
    const document = structuredClone(page.document) as { locales: { en: PageData } }
    document.locales.en.content = content
    return { ...page, document }
  }) as typeof demo.site.pages
  const { files } = createStaticSiteRenderer().compileStaticSiteRelease({ ...demo, site: { ...demo.site, pages } })
  return String(files['index.html']?.content)
}
const mainOf = (html: string): string => {
  const main = /<main[\s\S]*<\/main>/.exec(html)?.[0]
  if (!main) throw new Error('no page')
  return main
}

const CONTENT: Readonly<Record<string, string>> = {
  'a heading and words': '<div class="container"><h2>Title</h2><p>Some words.</p></div>',
  'a heading of the first order': '<div class="container"><h1>Title</h1></div>',
  'words without a heading': '<div class="container"><p>Some words.</p></div>',
  'a picture alone': '<div class="container"><figure><img alt="A lamp" src="data:,"></figure></div>',
  'a button alone': '<div class="container"><a class="btn" href="#">Ask us</a></div>',
}
const section = (id: string, preset: string, inner: string, more = '') =>
  `<section id="${id}" class="block-x" data-motion-preset="${preset}" data-motion-chosen${more}>${inner}</section>`
const cards = (n: number) => Array.from({ length: n }, (_, i) => `<div class="card" data-part>Card ${i}</div>`).join('')
const ROWS = (n: number) => `<div class="container"><h2>Goods</h2><div class="card-grid">${cards(n)}</div></div>`
const FIGURES = ['12,500 m2', '18', '42', '99.5%']
const STATS = `<div class="container"><h2>Numbers</h2><dl class="stats-grid">${FIGURES.map((figure) => `<div><dd data-part>${figure}</dd></div>`).join('')}</dl></div>`
const figures = () => [...document.querySelectorAll('dd')].map((dd) => dd.textContent)

const WHOLE = ['fade-up', 'reveal-mask', 'page-transition'] as const
const PARTED = ['stagger', 'hover-lift', 'count-up'] as const

describe('a section that comes in as a whole', () => {
  const cases = WHOLE.flatMap((preset) => Object.keys(CONTENT).map((name) => [preset, name] as const))

  it.each(cases)('%s, %s: only its empty room is in the window at first, so it plays once when it arrives', (preset, name) => {
    document.body.innerHTML = `<main>${section('a', preset, CONTENT[name] ?? '')}</main>`
    const { a = 0 } = layOut(0)
    layOut(WINDOW + 30 - a)
    open()
    expect(inWindow(byId('a')), 'the case that is tested').toBe(true)
    expect(moves, 'nothing of it can be seen yet').toEqual([])
    scrollTo(400)
    expect(names(moves.map(({ el }) => el))).toHaveLength(1)
    expect(moves[0]?.el).toBe(byId('a'))
    wander()
    expect(moves, 'once').toHaveLength(1)
  })

  it.each(cases)('%s, %s: 25 px of it can be read at first, so it stays put', (preset, name) => {
    document.body.innerHTML = `<main>${section('a', preset, CONTENT[name] ?? '')}</main>`
    const { a = 0 } = layOut(0)
    // also in the last 5% of the window
    layOut(WINDOW - 25 - a)
    open()
    wander()
    expect(moves).toEqual([])
  })

  it.each(WHOLE)('%s: its words were in the window and its heading above it: it stays put', (preset) => {
    document.body.innerHTML = `<main>${section('a', preset, CONTENT['a heading and words'] ?? '')}</main>`
    const { a = 0 } = layOut(2000)
    open(a + ROW + 10)
    expect(names([...document.querySelectorAll('h2, p')].filter(inWindow))).toEqual(['Some words.'])
    wander()
    expect(moves).toEqual([])
  })

  it.each(WHOLE)('%s: the page was opened below it, with its lower room in the window: it plays when the buyer goes up', (preset) => {
    document.body.innerHTML = `<main>${section('a', preset, CONTENT['words without a heading'] ?? '')}</main>`
    const { a = 0 } = layOut(2000)
    open(a + ROW + 30)
    expect(inWindow(byId('a'))).toBe(true)
    expect(moves).toEqual([])
    scrollTo(a - 300)
    expect(moves.map(({ el }) => el.id)).toEqual(['a'])
    wander()
    expect(moves).toHaveLength(1)
  })

  it('so does a section as it is published', () => {
    document.body.innerHTML = mainOf(publish([text('top'), text('a', 'fade-up'), text('b', 'reveal-mask')]))
    const { a = 0 } = layOut(0)
    layOut(WINDOW + 40 - a)
    open()
    expect(inWindow(byId('a'))).toBe(true)
    expect(moves).toEqual([])
    wander()
    expect(moves.map(({ el }) => el.id)).toEqual(['a', 'b'])
  })
})

describe('a section whose parts come in one after another', () => {
  it.each(PARTED)('%s: only its empty room is in the window at first: nothing plays then, and every part plays once afterwards', (preset) => {
    document.body.innerHTML = `<main>${section('a', preset, ROWS(6))}</main>`
    const { a = 0 } = layOut(0)
    layOut(WINDOW + 30 - a)
    open()
    expect(moves).toEqual([])
    wander()
    for (const part of byId('a').querySelectorAll('h2, .card')) expect(comesIn(part), part.textContent ?? '').toBe(1)
  })

  it.each(PARTED)('%s: the parts that could be read stay put, and each of the others plays once, when it arrives', (preset) => {
    document.body.innerHTML = `<main>${section('a', preset, ROWS(8))}</main>`
    // the heading and two cards stand in the window, and 50 px of the third
    layOut(WINDOW - 50 - 2 * PART - ROW - ROOM)
    open()
    const parts = [...byId('a').querySelectorAll('h2, .card')]
    const seen = parts.filter(inWindow)
    const rest = parts.filter((part) => !seen.includes(part))
    expect(names(seen)).toEqual(['Goods', 'Card 0', 'Card 1', 'Card 2'])
    expect(moves, 'nobody has moved yet').toEqual([])
    wander()
    for (const part of seen) expect(onOrAround(part), `${part.textContent} was there already`).toEqual([])
    for (const part of rest) {
      expect(comesIn(part), `${part.textContent} comes in`).toBe(1)
      const { top = 0, bottom = 0 } = places.get(part) ?? {}
      const at = onOrAround(part).find(hides)?.at ?? -1
      expect(top < at + WINDOW && bottom > at, `${part.textContent} played while nobody could see it`).toBe(true)
    }
  })

  it('hover-lift: a card that was there does not bob either, and one that comes in does', () => {
    document.body.innerHTML = `<main>${section('a', 'hover-lift', ROWS(5))}</main>`
    layOut(WINDOW - 50 - PART - ROW - ROOM)
    open()
    wander()
    const made = [...byId('a').querySelectorAll('.card')].map((card) => on(card).filter((move) => !hides(move)).length)
    expect(made).toEqual([0, 0, 1, 1, 1])
  })

  it('only the heading could be read: it stays, and every card plays', () => {
    document.body.innerHTML = `<main>${section('a', 'stagger', ROWS(3))}</main>`
    layOut(WINDOW - ROW + 10 - ROOM)
    open()
    wander()
    expect([...byId('a').querySelectorAll('h2, .card')].map(comesIn)).toEqual([0, 1, 1, 1])
  })

  it('the page was opened in the middle of it: what is above the window plays when the buyer goes up', () => {
    document.body.innerHTML = `<main>${section('a', 'stagger', ROWS(9))}</main>`
    const { a = 0 } = layOut(2000)
    open(a + ROW + 2 * PART + 20)
    const seen = [...byId('a').querySelectorAll('h2, .card')].map(inWindow)
    expect(seen).toEqual([false, false, false, true, true, true, true, true, false, false])
    wander()
    expect([...byId('a').querySelectorAll('h2, .card')].map(comesIn)).toEqual(seen.map((was) => (was ? 0 : 1)))
  })

  it('less motion asked for while some parts still wait: they never play, and nothing of them is hidden', () => {
    document.body.innerHTML = `<main>${section('a', 'stagger', ROWS(8))}${section('b', 'count-up', STATS)}</main>`
    layOut(WINDOW - 50 - PART - ROW - ROOM)
    open()
    less = true
    for (const hear of heard) hear({ matches: true, media: '(prefers-reduced-motion: reduce)' } as MediaQueryListEvent)
    wander()
    expect(moves).toEqual([])
    expect(figures()).toEqual(FIGURES)
    for (const element of document.querySelectorAll<HTMLElement>('main *'))
      expect(element.getAttribute('style') ?? '').not.toMatch(/opacity|visibility|clip-path|display/)
  })
})

describe('figures', () => {
  /** Every text a figure has shown */
  const shown: Set<string>[] = []
  const look = () =>
    [...document.querySelectorAll('dd')].forEach((dd, i) => {
      shown[i] ??= new Set()
      shown[i].add(dd.textContent ?? '')
    })
  const follow = (goal: number) => {
    while (scrolled !== goal) {
      scrolled += Math.max(-60, Math.min(60, goal - scrolled))
      picture()
      look()
    }
    for (let i = 0; i < 200; i += 1) {
      picture()
      look()
    }
  }
  beforeEach(() => {
    shown.length = 0
  })

  it('those that could be read never go back to zero, and the others count once, when they arrive', () => {
    document.body.innerHTML = `<main>${section('a', 'count-up', STATS)}</main>`
    // the heading and two figures in the window
    layOut(WINDOW - 20 - 2 * PART + 40 - ROW - ROOM)
    open()
    look()
    expect([...document.querySelectorAll('dd')].map(inWindow)).toEqual([true, true, false, false])
    follow(900)
    expect(figures()).toEqual(FIGURES)
    expect(shown.slice(0, 2).map((texts) => [...texts])).toEqual([['12,500 m2'], ['18']])
    for (const texts of shown.slice(2)) expect(texts.size, 'it did not count').toBeGreaterThan(3)
    for (const texts of shown) texts.clear()
    follow(0)
    follow(900)
    expect(shown.map((texts) => [...texts])).toEqual(FIGURES.map((figure) => [figure]))
  })

  it('a section of which only the empty room or the heading showed counts all of them', () => {
    for (const start of [WINDOW + 30 - ROOM, WINDOW - ROW + 10 - ROOM]) {
      shown.length = 0
      ;[watchers, moves] = [[], []]
      document.body.innerHTML = `<main>${section('a', 'count-up', STATS)}</main>`
      layOut(start)
      open()
      look()
      expect(shown.map((texts) => [...texts])).toEqual(FIGURES.map((figure) => [figure]))
      follow(1200)
      expect(figures()).toEqual(FIGURES)
      for (const texts of shown) expect(texts.size, `it did not count, from ${start}`).toBeGreaterThan(3)
    }
  })
})

describe('as before', () => {
  it.each([...WHOLE, ...PARTED])('%s: the first section of the page is never played by the script, also not the parts below the window', (preset) => {
    document.body.innerHTML = `<main>${section('a', preset, preset === 'count-up' ? STATS : ROWS(6), ' data-motion-first')}</main>`
    layOut(WINDOW - 300)
    open()
    wander()
    expect(moves).toEqual([])
  })

  it.each([...WHOLE, ...PARTED])('%s: a section further down is left alone until it arrives, and plays once', (preset) => {
    document.body.innerHTML = `<main>${section('a', preset, ROWS(4))}</main>`
    layOut(2000)
    open()
    expect(moves).toEqual([])
    expect(byId('a').outerHTML).not.toMatch(/style="[^"]*(opacity|visibility|clip-path|display)/)
    wander()
    for (const part of byId('a').querySelectorAll('h2, .card')) expect(comesIn(part)).toBe(1)
  })

  it('a device that asks for less motion sees none', () => {
    less = true
    document.body.innerHTML = `<main>${section('a', 'fade-up', ROWS(4))}${section('b', 'count-up', STATS)}</main>`
    layOut(WINDOW + 30 - ROOM)
    open()
    wander()
    expect(moves).toEqual([])
    expect(figures()).toEqual(FIGURES)
  })
})

describe('the bar that is always in the window', () => {
  const PRODUCT = { title: 'Order a sample', options: [], terms: [], steps: [], paymentMethods: [] }
  const bar = (motion?: BlockMotion) => block('Purchase', 'bar', { ...PRODUCT, _variant: 'sticky-bar' }, motion)

  it('is offered the change of pages, which carries it over, and nothing that plays on arrival', () => {
    expect(offeredMotions('Purchase', 'sticky-bar', PRODUCT)).toEqual(['page-transition'])
  })

  it('the other looks of the same section keep what they had', () => {
    for (const look of ['buy-box', 'sample-checkout', 'quick-view', 'order-tracking', 'trade-terms'])
      expect(offeredMotions('Purchase', look, PRODUCT), look).toEqual(['fade-up', 'reveal-mask', 'page-transition'])
  })

  it.each(['fade-up', 'reveal-mask'] as const)('%s stored from before: the page is published, as if none was chosen', (motion) => {
    const [before, now] = [publish([text('top'), bar()]), publish([text('top'), bar(motion)])]
    expect(mainOf(before)).toContain('purchase-sticky-bar')
    expect(mainOf(now)).toBe(mainOf(before))
    expect(now).not.toContain('data-motion-chosen')
  })

  it('without a choice it is drawn as ever, and with the change of pages it carries that', () => {
    expect(mainOf(publish([text('top'), bar()]))).toMatch(/purchase-sticky-bar[^>]*data-motion-preset="fade-up"(?![^>]*data-motion-chosen)/)
    expect(mainOf(publish([text('top'), bar('page-transition')]))).toMatch(/purchase-sticky-bar[^>]*data-motion-preset="page-transition" data-motion-chosen/)
  })
})
