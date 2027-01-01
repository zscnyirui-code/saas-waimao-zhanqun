// @vitest-environment happy-dom
/// <reference lib="dom" />
// What the review of the motion of one section asked for: what a buyer has seen is not hidden again, a line keeps running
// inside a section that stands still, a picture is not blown up, asking for less motion works while the page is open, and
// a long section is there soon. The script and the stylesheet are the published ones; the browser's own part (observers,
// animations, sizes) is played here. Rows, layout shift and what is painted when are measured in a real browser.
import { type BlockMotion, DEFAULT_SITE_MOTION, type PageData, SITE_MOTION_SPEEDS, SITE_MOTION_THEMES, type SiteMotion } from '@platform/sitespec'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { createStaticSiteRenderer } from '../src/index.ts'
import { buildDeferredMotionJs } from '../src/motion-layer.ts'
import { playSectionMotion } from '../src/motion-play.ts'

type Block = PageData['content'][number]
const block = (type: string, id: string, props: Record<string, unknown>, motion?: BlockMotion): Block =>
  ({ type, props: { id, _v: 1, ...props, ...(motion ? { _motion: motion } : {}) } }) as Block
const text = (id: string, motion?: BlockMotion) =>
  block('RichText', id, { content: { blocks: [{ type: 'p', children: [{ text: `Words of ${id}` }] }] }, width: 'normal' }, motion)
const LOGO = { assetId: '00000000-0000-4000-8000-0000000e0006', alt: 'Example picture' }
const logos = (id: string, motion?: BlockMotion) =>
  block('CustomerLogos', id, { examples: true, items: ['A', 'B', 'C', 'D'].map((partnerName) => ({ partnerName, logo: LOGO, consentRef: 'example' })) }, motion)
const holder = (id: string, children: Block[], motion?: BlockMotion) =>
  block('Section', id, { children, background: 'surface', width: 'container', padding: 'normal' }, motion)

/** The published home page with only these sections: its main part and its stylesheet */
function publish(content: Block[]): { main: string; css: string } {
  const demo = buildDemoCompileInput()
  const pages = demo.site.pages.map((page) => {
    if (page.type !== 'HOME') return page
    const document = structuredClone(page.document) as { locales: { en: PageData } }
    document.locales.en.content = content
    return { ...page, document }
  }) as typeof demo.site.pages
  const { files, hashedCssPath } = createStaticSiteRenderer().compileStaticSiteRelease({ ...demo, site: { ...demo.site, pages } })
  const main = /<main[\s\S]*<\/main>/.exec(String(files['index.html']?.content))?.[0]
  if (!main) throw new Error('no page')
  return { main, css: String(files[hashedCssPath]?.content) }
}
const byId = (id: string): HTMLElement => {
  const element = document.getElementById(id)
  if (!element) throw new Error(`no section ${id}`)
  return element
}
const show = ({ main, css }: { main: string; css: string }) => {
  document.head.innerHTML = `<style>${css}</style>`
  document.body.innerHTML = main
}

// ---------------------------------------------------------------- the browser's part

interface Move {
  el: Element
  frames: Keyframe[]
  timing: KeyframeAnimationOptions
  /** Finished or cancelled: the element is as the page has it */
  over: boolean
}
let moves: Move[] = []
let observers: { tell: IntersectionObserverCallback; watched: Set<Element> }[] = []
let less = false
let lessChanged = new Set<(event: MediaQueryListEvent) => void>()
let inWindow = new Set<string>()
/** The height of every picture and of what is around it */
let pictureHeight = 220

const boxOf = (el: Element): DOMRect => {
  const section = el.closest('[data-motion-preset]')
  const picture = el.matches('img, picture, .frame')
  // the middle of the window for a picture's frame is not the end of its way, so the tests of pictures scroll it themselves
  const top = picture ? pictureTop : section && inWindow.has(section.id) ? 100 : 3000
  return new DOMRect(0, top, 360, picture ? pictureHeight : 300)
}
let pictureTop = 0
const entry = (target: Element, isIntersecting: boolean) =>
  ({ target, isIntersecting, intersectionRatio: isIntersecting ? 1 : 0, boundingClientRect: boxOf(target), time: 0 }) as unknown as IntersectionObserverEntry
/** The first call of an observer: a browser makes it by itself, for everything that is watched */
const firstCall = (...ids: string[]) => {
  inWindow = new Set(ids)
  for (const { tell, watched } of observers)
    if (watched.size > 0)
      tell(
        [...watched].map((el) => entry(el, ids.includes(el.id))),
        {} as IntersectionObserver,
      )
}
const enter = (id: string) => {
  inWindow.add(id)
  for (const { tell, watched } of observers) if (watched.has(byId(id))) tell([entry(byId(id), true)], {} as IntersectionObserver)
}
const askForLess = (on: boolean) => {
  less = on
  for (const hear of [...lessChanged]) hear({ matches: on, media: '(prefers-reduced-motion: reduce)' } as MediaQueryListEvent)
}
const runScript = (motion: SiteMotion = DEFAULT_SITE_MOTION) => new Function(buildDeferredMotionJs(motion))()
const on = (id: string) => moves.filter(({ el }) => byId(id).contains(el))

beforeEach(() => {
  vi.useFakeTimers()
  moves = []
  observers = []
  less = false
  lessChanged = new Set()
  inWindow = new Set()
  pictureHeight = 220
  pictureTop = 0
  vi.stubGlobal('matchMedia', (media: string) => {
    const now = () => (media.includes('no-preference') ? !less : media.includes('reduce') ? less : false)
    return {
      ...{ media },
      get matches() {
        return now()
      },
      set onchange(hear: (event: MediaQueryListEvent) => void) {
        lessChanged.add(hear)
      },
      addEventListener: (_type: string, hear: (event: MediaQueryListEvent) => void) => lessChanged.add(hear),
      removeEventListener: (_type: string, hear: (event: MediaQueryListEvent) => void) => lessChanged.delete(hear),
      addListener: (hear: (event: MediaQueryListEvent) => void) => lessChanged.add(hear),
      removeListener: (hear: (event: MediaQueryListEvent) => void) => lessChanged.delete(hear),
    }
  })
  vi.stubGlobal('IntersectionObserver', function observer(tell: IntersectionObserverCallback) {
    const watched = new Set<Element>()
    observers.push({ tell, watched })
    return { observe: (el: Element) => watched.add(el), unobserve: (el: Element) => watched.delete(el), disconnect: () => watched.clear() }
  })
  Element.prototype.animate = function (this: Element, frames, timing) {
    const move: Move = { el: this, frames: frames as Keyframe[], timing: timing as KeyframeAnimationOptions, over: false }
    const end = () => {
      move.over = true
    }
    moves.push(move)
    return { cancel: end, finish: end, onfinish: null, finished: new Promise(() => {}), playState: 'running' } as unknown as Animation
  }
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return boxOf(this)
  })
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return boxOf(this).height
  })
  // a line of 300 px in a window of 900: it has to be repeated to fill it
  vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockReturnValue(300)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(900)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(Element.prototype, 'animate')
  document.head.innerHTML = ''
  document.body.innerHTML = ''
})

/** The rules of a stylesheet that make an element come in by the clock, where the device did not ask for less motion */
function entranceRules(css: string, element: Element): string[] {
  const start = '@media (prefers-reduced-motion: no-preference)'
  const found: string[] = []
  for (let from = css.indexOf(start); from >= 0; from = css.indexOf(start, from + 1)) {
    const open = css.indexOf('{', from)
    let depth = 0
    let end = open
    for (; end < css.length; end += 1) {
      if (css[end] === '{') depth += 1
      if (css[end] === '}') depth -= 1
      if (depth === 0) break
    }
    for (const [rule, selector = '', body = ''] of css.slice(open + 1, end).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      // a movement that follows the scrolling is no entrance by the clock
      if (selector.includes('@') || !/animation(-name)?:\s*[\w-]*(fade|reveal|motion-)/.test(body) || body.includes('animation-timeline')) continue
      if (selector.trim() && element.matches(selector.trim())) found.push(rule.trim())
    }
  }
  return found
}

describe('what has been seen is not hidden again', () => {
  it('the first section of the page comes in by the stylesheet, with the first paint, and the ones below do not', () => {
    const page = publish([text('a', 'fade-up'), text('b', 'fade-up'), text('c', 'fade-up')])
    show(page)
    expect(entranceRules(page.css, byId('a')), 'the first section waits for the script').not.toEqual([])
    expect(entranceRules(page.css, byId('b')), 'a section below plays before anyone is there').toEqual([])
    expect(entranceRules(page.css, byId('c'))).toEqual([])
  })

  it('a section that shows nothing is not the first one', () => {
    const page = publish([block('CustomerLogos', 'gone', { items: [] }, 'fade-up'), text('a', 'fade-up'), text('b', 'fade-up')])
    show(page)
    expect(document.getElementById('gone')).toBeNull()
    expect(entranceRules(page.css, byId('a'))).not.toEqual([])
    expect(entranceRules(page.css, byId('b'))).toEqual([])
  })

  it('the script never plays the first section, also when the page was opened further down', () => {
    show(publish([text('a', 'fade-up'), text('b', 'fade-up'), text('c', 'fade-up')]))
    runScript()
    firstCall('b')
    enter('a')
    enter('c')
    expect(on('a')).toEqual([])
    expect(on('c').length).toBeGreaterThan(0)
  })

  it.each(['fade-up', 'stagger', 'reveal-mask', 'page-transition'] as const)('%s: the script leaves what is in view when it starts', (preset) => {
    show(publish([text('top'), logos('seen', preset), logos('below', preset === 'page-transition' ? 'fade-up' : preset)]))
    runScript()
    firstCall('top', 'seen')
    expect(on('seen'), 'it was painted already').toEqual([])
    // away and back again
    enter('seen')
    expect(on('seen')).toEqual([])
    expect(moves).toEqual([])
    enter('below')
    const once = on('below').length
    expect(once).toBeGreaterThan(0)
    enter('below')
    expect(on('below')).toHaveLength(once)
  })

  it('a figure that has been read does not start again from zero, and one further down counts', () => {
    const stats = (id: string) =>
      `<section id="${id}" class="block-stats" data-motion-preset="count-up" data-motion-chosen><dl class="stats-grid"><div><dt>Area</dt><dd>12,500 m2</dd></div></dl></section>`
    document.body.innerHTML = `<main><section id="top" class="block-richtext"></section>${stats('seen')}${stats('below')}</main>`
    const figure = (id: string) => byId(id).querySelector('dd')?.textContent
    runScript()
    firstCall('seen')
    vi.advanceTimersByTime(200)
    expect(figure('seen')).toBe('12,500 m2')
    expect(on('seen')).toEqual([])
    enter('below')
    vi.advanceTimersByTime(200)
    expect(Number.parseInt(figure('below')?.replace(/,/g, '') ?? '', 10)).toBeLessThan(12_500)
    vi.advanceTimersByTime(3000)
    expect(figure('below')).toBe('12,500 m2')
  })
})

describe('a line of items', () => {
  // happy-dom reads one of the selectors for `animation` wrongly, so whether the line runs is asked in a real browser
  const line = (id: string) => {
    const track = byId(id).querySelector<HTMLElement>('.marquee-track')
    const button = byId(id).querySelector<HTMLElement>('[data-marquee-toggle]')
    if (!track || !button) throw new Error(`no line in ${id}`)
    const shown = (el: HTMLElement): boolean => getComputedStyle(el).display !== 'none' && (!el.parentElement || el.id === id || shown(el.parentElement))
    return { display: getComputedStyle(track).display, wrap: getComputedStyle(track).flexWrap, button: shown(button) }
  }

  it('is one row, also where the row was drawn as a grid by itself', () => {
    show(publish([text('top'), logos('a', 'marquee')]))
    expect(byId('a').querySelector('ul')?.getAttribute('style'), 'the case that is tested').toContain('display:grid')
    runScript()
    expect(line('a')).toEqual({ display: 'flex', wrap: 'nowrap', button: true })
  })

  it('keeps its row and its pause button inside a section that stands still', () => {
    show(publish([text('top'), holder('box', [logos('a', 'marquee'), text('words')], 'none'), holder('free', [logos('b', 'marquee')])]))
    expect(byId('box').getAttribute('data-motion-preset')).toBe('none')
    runScript()
    expect(line('a')).toMatchObject({ wrap: 'nowrap', button: true })
    expect(line('a')).toEqual(line('b'))
  })
})

// ---------------------------------------------------------------- pictures

const HEIGHTS = [90, 130, 220, 560] as const
const PACES = SITE_MOTION_THEMES.flatMap((theme) => SITE_MOTION_SPEEDS.map((speed) => [theme, speed] as const))
/** A length in pixels, from `12px` or from a share of the height */
const pixels = (value: string | undefined): number =>
  value?.endsWith('%') ? (Number.parseFloat(value) / 100) * pictureHeight : Number.parseFloat(value ?? '0') || 0
/** Not blown up, not far, no edge in view, and still something to notice */
function expectGentle(way: readonly { by: number; scale: number }[], what: string) {
  const furthest = Math.max(...way.map(({ by }) => Math.abs(by)))
  for (const { by, scale } of way) {
    expect(scale, `${what}: zoom`).toBeLessThanOrEqual(1.2001)
    expect((pictureHeight * (scale - 1)) / 2 + 0.1, `${what}: an edge shows`).toBeGreaterThanOrEqual(Math.abs(by))
  }
  expect(furthest, `${what}: travel`).toBeLessThanOrEqual(pictureHeight * 0.1 + 0.1)
  expect(furthest, `${what}: nothing to notice`).toBeGreaterThanOrEqual(pictureHeight * 0.05)
}

describe('a picture that drifts', () => {
  it.each(PACES)('%s, %s: is never drawn larger than 1.2 on the page', (theme, speed) => {
    for (pictureHeight of HEIGHTS) {
      document.body.innerHTML =
        '<section id="top"></section><section id="a" class="block-hero" data-motion-preset="parallax" data-motion-chosen><div class="frame"><img alt="" src="data:,"></div></section>'
      const picture = byId('a').querySelector('img') as HTMLImageElement
      const at = (top: number) => {
        pictureTop = top
        window.dispatchEvent(new Event('scroll'))
        vi.advanceTimersByTime(50)
        return { by: pixels(picture.style.translate.split(' ')[1]), scale: Number(picture.style.scale || 1) }
      }
      runScript({ theme, enabled: true, speed })
      const way = [at(window.innerHeight - 1), at((window.innerHeight - pictureHeight) / 2), at(1 - pictureHeight)]
      expectGentle(way, `${pictureHeight} px high`)
    }
  })

  it.each(PACES)('%s, %s: nor in the editor', (theme, speed) => {
    for (pictureHeight of HEIGHTS) {
      moves = []
      document.body.innerHTML = '<div id="host"><section class="block-hero"><div class="frame"><img alt="" src="data:,"></div></section></div>'
      const stop = playSectionMotion(byId('host'), { type: 'Hero', look: 'split', motion: { theme, enabled: true, speed }, preset: 'parallax' })
      const frames = moves.filter(({ el }) => el.matches('img')).flatMap((move) => move.frames)
      const way = frames.map((frame) => ({
        by: pixels(/translateY\(([^)]+)\)/.exec(String(frame.transform))?.[1] ?? String(frame.translate ?? '').split(' ')[1]),
        scale: Number(/scale\(([\d.]+)\)/.exec(String(frame.transform))?.[1] ?? frame.scale ?? 1),
      }))
      expect(way.length).toBeGreaterThanOrEqual(2)
      expectGentle(way, `${pictureHeight} px high`)
      stop()
    }
  })
})

describe('less motion asked for while the page is open', () => {
  const open = () => {
    document.body.innerHTML = `<main><section id="top"></section>
      <section id="picture" class="block-hero" data-motion-preset="parallax" data-motion-chosen><div class="frame"><img alt="" src="data:,"></div></section>
      <section id="line" class="block-logos" data-motion-preset="marquee" data-motion-chosen><ul class="partner-logos-grid"><li>1</li><li>2</li><li>3</li></ul></section>
      <section id="words" class="block-faq" data-motion-preset="fade-up" data-motion-chosen><p>So.</p></section>
      <section id="figures" class="block-stats" data-motion-preset="count-up" data-motion-chosen><dl class="stats-grid"><div><dt>Area</dt><dd>12,500 m2</dd></div></dl></section>
      <section id="later" class="block-faq" data-motion-preset="fade-up" data-motion-chosen><p>Later.</p></section></main>`
    runScript()
    firstCall('top')
    enter('words')
    enter('figures')
    window.dispatchEvent(new Event('scroll'))
    vi.advanceTimersByTime(200)
  }
  const picture = () => byId('picture').querySelector('img') as HTMLImageElement
  const buttons = () => [...byId('line').querySelectorAll<HTMLElement>('[data-marquee-toggle]')].filter((button) => !button.closest('[hidden]'))
  const copies = () => byId('line').querySelectorAll('[data-copy]').length

  it('everything ends complete: movements, figures, pictures, and the line with its copies and button', () => {
    open()
    expect(moves.length).toBeGreaterThan(0)
    expect([picture().style.scale !== '', copies() > 0, buttons().length, byId('figures').querySelector('dd')?.textContent !== '12,500 m2']).toEqual([
      true,
      true,
      1,
      true,
    ])
    askForLess(true)
    vi.advanceTimersByTime(50)
    expect(moves.filter((move) => !move.over).map(({ el }) => el.outerHTML.slice(0, 60))).toEqual([])
    expect([picture().style.translate, picture().style.scale]).toEqual(['', ''])
    expect(byId('figures').querySelector('dd')?.textContent).toBe('12,500 m2')
    expect([copies(), buttons().length]).toEqual([0, 0])
    expect([...byId('line').querySelectorAll('li')].map((item) => item.textContent)).toEqual(['1', '2', '3'])
  })

  it('stays so: scrolling moves no picture, and a section that comes into view does not play', () => {
    open()
    askForLess(true)
    moves = []
    window.dispatchEvent(new Event('scroll'))
    window.dispatchEvent(new Event('resize'))
    enter('later')
    vi.advanceTimersByTime(3000)
    expect(moves).toEqual([])
    expect([picture().style.translate, picture().style.scale]).toEqual(['', ''])
    expect(byId('figures').querySelector('dd')?.textContent).toBe('12,500 m2')
  })

  it('taking it back hides nothing that is there', () => {
    open()
    askForLess(true)
    enter('later')
    askForLess(false)
    for (const id of ['words', 'figures', 'later']) enter(id)
    vi.advanceTimersByTime(200)
    expect(moves.filter((move) => !move.over).map(({ el }) => el.id)).toEqual([])
    expect(byId('figures').querySelector('dd')?.textContent).toBe('12,500 m2')
    for (const element of document.querySelectorAll<HTMLElement>('main *')) expect(element.style.opacity).toBe('')
  })
})

describe('a section of twelve cards', () => {
  const CARDS = `<h2>Goods</h2><div class="card-grid">${Array.from({ length: 12 }, (_, i) => `<div class="card">${i}</div>`).join('')}</div>`
  const drawn = (preset: string) =>
    `<section id="a" class="block-catalog" data-motion-preset="${preset}" data-motion-chosen>${CARDS}<dl class="stats-grid"></dl></section>`
  const end = ({ timing }: Move) => Number(timing.delay ?? 0) + Number(timing.duration) * Number(timing.iterations ?? 1)
  const ENTRANCES = ['fade-up', 'stagger', 'count-up', 'reveal-mask', 'page-transition', 'hover-lift'] as const
  const cases = SITE_MOTION_SPEEDS.flatMap((speed) => ENTRANCES.map((preset) => [preset, speed] as const))

  /** What hides something until it has come in, and the short bob of the cards after it, which hides nothing */
  function expectSoon(made: readonly Move[], preset: string, theme: string) {
    const entrance = made.filter(({ timing }) => Number(timing.iterations ?? 1) === 1)
    expect(entrance.length).toBeGreaterThan(0)
    expect(Math.max(...entrance.map(end)), `${theme}: all of it is there`).toBeLessThanOrEqual(1600)
    expect(Math.max(...entrance.map(({ timing }) => Number(timing.delay ?? 0))), `${theme}: the last one starts`).toBeLessThanOrEqual(850)
    expect(Math.max(...made.map(end)), `${theme}: and nothing moves any more`).toBeLessThanOrEqual(2100)
    if (preset !== 'stagger' && preset !== 'hover-lift') return
    const turns = entrance.filter(({ el }) => el.matches('.card')).map(({ timing }) => Number(timing.delay ?? 0))
    expect(turns).toHaveLength(12)
    expect(turns).toEqual([...turns].sort((a, b) => a - b))
    expect(new Set(turns).size, `${theme}: still one after another`).toBeGreaterThanOrEqual(6)
  }

  it.each(cases)('%s, %s: is there soon on the page, in each theme', (preset, speed) => {
    for (const theme of SITE_MOTION_THEMES) {
      ;[moves, observers] = [[], []]
      document.body.innerHTML = `<main><section id="top"></section>${drawn(preset)}</main>`
      runScript({ theme, enabled: true, speed })
      firstCall('top')
      enter('a')
      expectSoon(on('a'), preset, theme)
    }
  })

  it.each(cases)('%s, %s: and in the editor', (preset, speed) => {
    for (const theme of SITE_MOTION_THEMES) {
      moves = []
      document.body.innerHTML = `<div id="host">${drawn(preset)}</div>`
      const stop = playSectionMotion(byId('host'), { type: 'ProductGrid', look: 'image-top', motion: { theme, enabled: true, speed }, preset })
      expectSoon(moves, preset, theme)
      stop()
    }
  })
})
