// @vitest-environment happy-dom
/// <reference lib="dom" />
// The whole site moves by one choice: every section has built-in motion, three themes, on or off, and a speed.
// Compiled pages and the emitted motion script, in a DOM without layout: sizes and element.animate are supplied here.
import { DEFAULT_SITE_MOTION, SITE_MOTION_SPEEDS, SITE_MOTION_THEMES, type SiteMotion, siteSettingsSchema } from '@platform/sitespec'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getBuiltinThemeById } from '../src/builtin-themes.ts'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { ALL_BLOCKS } from '../src/extended-blocks.ts'
import { createStaticSiteRenderer } from '../src/index.ts'
import { buildDeferredMotionJs, MOTION_NO_PREF_CSS, motionPresetForBlock, motionValues } from '../src/motion-layer.ts'
import { playSectionMotion } from '../src/motion-play.ts'
import { buildCanvasCss, buildThemeCss } from '../src/storefront-css.ts'

const NO_PREFERENCE = '@media (prefers-reduced-motion: no-preference)'
const demo = buildDemoCompileInput()
const theme = getBuiltinThemeById(demo.site.settings.theme.id) ?? demo.theme
const settingsWith = (motion?: SiteMotion) => siteSettingsSchema.parse({ ...demo.site.settings, ...(motion ? { motion } : {}) })
const cssOf = (motion?: SiteMotion) => buildThemeCss(theme, settingsWith(motion))
const variable = (css: string, name: string) => [...css.matchAll(new RegExp(`--motion-${name}: ([^;]+);`, 'g'))].at(-1)?.[1]
const compile = (motion?: SiteMotion) =>
  createStaticSiteRenderer().compileStaticSiteRelease({ ...demo, site: { ...demo.site, settings: settingsWith(motion) } })

const reduced = (on: boolean) =>
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce') === on, media: query, addEventListener() {}, removeEventListener() {} }))

type Played = { el: Element; frames: Keyframe[]; timing: KeyframeAnimationOptions; cancelled: boolean; onfinish: (() => void) | null; cancel(): void }
let played: Played[] = []
const runScript = () => new Function(buildDeferredMotionJs())()

beforeEach(() => {
  vi.useFakeTimers()
  reduced(false)
  played = []
  Element.prototype.animate = function (this: Element, frames, timing) {
    const one: Played = {
      ...{ el: this, frames: frames as Keyframe[], timing: timing as KeyframeAnimationOptions, cancelled: false, onfinish: null },
      cancel() {
        one.cancelled = true
      },
    }
    played.push(one)
    return one as unknown as Animation
  }
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  Reflect.deleteProperty(Element.prototype, 'animate')
  document.body.innerHTML = ''
})

describe('every section has built-in motion', () => {
  it('leaves out only what holds other sections, what shows nothing, and what has to stand still', () => {
    const still = ALL_BLOCKS.map((def) => def.type).filter((type) => !motionPresetForBlock(type))
    expect(still.sort()).toEqual(['Columns', 'CookieNotice', 'Divider', 'Grid', 'Header', 'Section', 'Spacer', 'UtilityMessage'])
    // UtilityMessage brings its own entrance in the stylesheet
    expect(cssOf()).toContain('.block-utility .container { animation: reveal-up')
  })

  it('does not hold cards after their entrance, so they still rise under the pointer', () => {
    const entrances = MOTION_NO_PREF_CSS.filter((rule) => rule.includes('.card-grid') && rule.includes('motion-fade-up'))
    expect(entrances).toHaveLength(2)
    for (const rule of entrances) expect(rule).toMatch(/backwards/)
  })

  it('finishes an entrance once the section is fully on screen, also at the very end of a page', () => {
    const ranges = MOTION_NO_PREF_CSS.join('\n').match(/animation-timeline: view\(\); animation-range: [^;]+/g) ?? []
    expect(ranges).toHaveLength(2)
    for (const range of ranges) expect(range).toMatch(/entry min\(100%/)
  })
})

describe('themes, speed and the switch', () => {
  it('a site that never chose is set exactly as Quiet at normal speed, with nothing added', () => {
    expect(cssOf(DEFAULT_SITE_MOTION)).toBe(cssOf())
    expect(variable(cssOf(), 'duration-reveal')).toBe('600ms')
  })

  it('each theme and each speed gives a stylesheet of its own', () => {
    const all = SITE_MOTION_THEMES.flatMap((name) => SITE_MOTION_SPEEDS.map((speed) => cssOf({ theme: name, enabled: true, speed })))
    expect(new Set(all).size).toBe(9)
  })

  it.each(SITE_MOTION_THEMES)('%s: slower takes longer, faster takes less, and the distance stays', (name) => {
    const at = (speed: SiteMotion['speed']) => cssOf({ theme: name, enabled: true, speed })
    for (const pace of ['duration-reveal', 'duration-slide', 'duration-count', 'duration-marquee', 'reveal-travel']) {
      const [slow, normal, fast] = SITE_MOTION_SPEEDS.map((speed) => Number.parseFloat(variable(at(speed), pace) ?? '')) as [number, number, number]
      expect(slow, pace).toBeGreaterThan(normal)
      expect(normal, pace).toBeGreaterThan(fast)
    }
    expect(variable(at('slow'), 'reveal-distance')).toBe(variable(at('fast'), 'reveal-distance'))
    // a carousel picture can always be looked at
    expect(motionValues({ theme: name, enabled: true, speed: 'fast' }).dwell).toBeGreaterThanOrEqual(3000)
  })

  it('switched off, the page has no moving rule, loads no motion script, and shows no pause button for a line that stands still', () => {
    const off = compile({ ...DEFAULT_SITE_MOTION, enabled: false })
    const css = off.files[off.hashedCssPath]?.content ?? ''
    expect(css).not.toContain(NO_PREFERENCE)
    expect(css).toContain('.marquee-controls { display: none; }')
    expect(off.files['index.html']?.content).not.toContain('site-motion-layer')
    const on = compile()
    expect(on.files[on.hashedCssPath]?.content).toContain(NO_PREFERENCE)
    expect(on.files['index.html']?.content).toContain('site-motion-layer')
  })

  it('refuses a choice it does not know', () => {
    for (const motion of [{ theme: 'wild', enabled: true, speed: 'normal' }, { theme: 'quiet', enabled: true, speed: 3 }, { theme: 'quiet' }])
      expect(siteSettingsSchema.safeParse({ ...demo.site.settings, motion }).success).toBe(false)
  })

  it('the editor canvas stays still by itself', () => {
    expect(buildCanvasCss(theme, undefined, '.page')).not.toContain(NO_PREFERENCE)
  })
})

describe('the motion script on a published page', () => {
  const CAROUSEL = `<div class="hero-carousel" data-carousel="true"><div class="carousel-track"><div class="carousel-slide is-active">1</div>
    <div class="carousel-slide">2</div></div><div class="carousel-controls"><button class="carousel-prev"></button><button class="carousel-next"></button></div></div>`
  /** what the site's own script does on a click */
  const siteScript = () => {
    const slides = [...document.querySelectorAll('.carousel-slide')]
    const turn = () => {
      for (const slide of slides) slide.classList.toggle('is-active')
    }
    for (const button of document.querySelectorAll('.carousel-prev, .carousel-next')) button.addEventListener('click', turn)
    return slides as [Element, Element]
  }

  it('slides the next picture in and the one before out, the other way round for the one before', () => {
    document.body.innerHTML = CAROUSEL
    const [first, second] = siteScript()
    runScript()
    document.querySelector<HTMLButtonElement>('.carousel-next')?.click()
    expect(played.map((p) => [p.el, p.frames[0]?.transform, p.frames[1]?.transform])).toEqual([
      [second, 'translateX(100%)', 'none'],
      [first, 'none', 'translateX(-100%)'],
    ])
    expect(first.getAttribute('data-leaving')).toBe('true')
    played[1]?.onfinish?.()
    expect(first.hasAttribute('data-leaving')).toBe(false)
    document.querySelector<HTMLButtonElement>('.carousel-prev')?.click()
    expect(played[2]).toMatchObject({ el: first, frames: [{ transform: 'translateX(-100%)' }, { transform: 'none' }] })
  })

  it('turns the pictures at the pace of the site', () => {
    document.body.innerHTML = CAROUSEL
    const [first] = siteScript()
    vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: (name: string) => (name === '--motion-duration-dwell' ? ' 7000ms' : '') }))
    runScript()
    vi.advanceTimersByTime(6900)
    expect(first.classList.contains('is-active')).toBe(true)
    vi.advanceTimersByTime(200)
    expect(first.classList.contains('is-active')).toBe(false)
  })

  const ANNOUNCEMENT = `<aside class="block-announcement announcement-bar" data-motion-preset="marquee"><div class="container announcement-inner"><p>Free samples in May</p><a class="announcement-link" href="/samples">See them</a></div></aside>`

  it('scrolls an announcement without a gap, says it once to a screen reader, and can be paused', () => {
    document.body.innerHTML = ANNOUNCEMENT
    vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockReturnValue(300)
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000)
    runScript()
    const copies = [...document.querySelectorAll('.announcement-text')]
    // each half is at least as wide as the bar: 4 x 300 px
    expect(copies).toHaveLength(8)
    expect(copies.map((c) => c.textContent)).toEqual(copies.map(() => 'Free samples in MaySee them'))
    expect(copies.filter((c) => c.getAttribute('aria-hidden') !== 'true')).toHaveLength(1)
    // every copy leads where the first one does, and the keyboard stops once
    const links = [...document.querySelectorAll('.announcement-link')]
    expect(links.map((l) => l.getAttribute('href'))).toEqual(links.map(() => '/samples'))
    expect(links.filter((l) => l.getAttribute('tabindex') !== '-1' && !l.closest('[inert]'))).toHaveLength(1)
    expect(document.querySelector('[inert]')).toBeNull()
    // 1,200 px at the reference pace of 30 seconds for 1,800 px
    expect(document.querySelector<HTMLElement>('.marquee-track')?.style.animationDuration).toBe('20000ms')
    const toggle = document.querySelector<HTMLButtonElement>('[data-marquee-toggle]')
    toggle?.click()
    expect(document.querySelector('[data-marquee-root]')?.getAttribute('data-marquee-paused')).toBe('true')
    expect(toggle?.textContent).toBe('Play')
  })

  it('fills the line again when the page gets wider', () => {
    document.body.innerHTML = ANNOUNCEMENT
    vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockReturnValue(400)
    const view = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(300)
    let resized = () => {}
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          resized = cb
        }
        observe() {}
      },
    )
    runScript()
    const texts = () => document.querySelectorAll('.announcement-text').length
    expect(texts()).toBe(2)
    view.mockReturnValue(750)
    resized()
    expect(texts()).toBe(4)
  })

  it('after Pause and Play the line runs although the button still has the focus, and right-to-left lines run the other way', () => {
    const css = cssOf()
    const paused = css.split('\n').filter((rule) => rule.includes('animation-play-state: paused'))
    expect(paused.length).toBeGreaterThan(0)
    for (const rule of paused)
      for (const selector of rule.split('{')[0]?.split(/,(?![^(]*\))/) ?? [])
        expect(selector).toMatch(/\[data-marquee-root\]|\.marquee-viewport|\[data-marquee-paused/)
    expect(css).toMatch(
      /\[dir="rtl"\] :is\(\.block-announcement, \.showcase-logo-marquee\) \[data-marquee-root\] \.marquee-track \{ animation-name: motion-marquee-loop-rtl; \}/,
    )
  })

  it('leaves an announcement as it is for someone who asked for less motion', () => {
    document.body.innerHTML = ANNOUNCEMENT
    reduced(true)
    runScript()
    expect(document.querySelector('.announcement-inner')?.innerHTML).toBe('<p>Free samples in May</p><a class="announcement-link" href="/samples">See them</a>')
  })

  it('where the browser has no scroll-driven animation, a section comes in when it is reached, and one already on screen stays', () => {
    let tell: (entries: { isIntersecting: boolean; target: Element }[]) => void = () => {}
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(cb: typeof tell, options?: object) {
          if (!options) tell = cb
        }
        observe() {}
        unobserve() {}
      },
    )
    vi.stubGlobal('CSS', { supports: () => false })
    document.body.innerHTML = '<section id="a" data-motion-preset="fade-up"></section><section id="b" data-motion-preset="hover-lift"></section>'
    const [a, b] = document.querySelectorAll('section') as unknown as [Element, Element]
    runScript()
    tell([
      { isIntersecting: true, target: a },
      { isIntersecting: false, target: b },
    ])
    tell([{ isIntersecting: true, target: b }])
    expect([a.hasAttribute('data-in-view'), b.getAttribute('data-in-view')]).toEqual([false, 'true'])
  })
})

describe('playing a section in the editor', () => {
  const draw = (html: string) => {
    document.body.innerHTML = `<div id="host"><div class="ec-html site-main">${html}</div></div>`
    return document.getElementById('host') as HTMLElement
  }
  const GRID = `<section class="block-productgrid container"><h2>Lamps</h2><div class="card-grid"><article class="card"><img class="card-img" alt=""><h3>A</h3></article><article class="card"><h3>B</h3></article></div></section>`

  it.each([
    ['ProductGrid', undefined, GRID],
    [
      'FactoryStats',
      undefined,
      '<section class="block-factory-stats"><dl class="stats-grid"><div class="stat-card"><dt>Area</dt><dd>12,500 m2</dd></div></dl></section>',
    ],
    [
      'Hero',
      'split',
      '<section class="block-hero"><div class="carousel-track" style="color: red"><div class="carousel-slide is-active">1</div><div class="carousel-slide">2</div></div></section>',
    ],
    ['Announcement', 'bar', '<aside class="block-announcement"><div class="container announcement-inner"><p>Sale</p></div></aside>'],
    ['RichText', undefined, '<section class="block-richtext"><p>Words</p></section>'],
  ])('%s moves, starts again, and leaves the markup as it was', (type, look, html) => {
    const host = draw(html)
    const before = host.innerHTML
    const stop = playSectionMotion(host, { type, look, repeat: true })
    const first = played.length
    expect(first).toBeGreaterThan(0)
    vi.advanceTimersByTime(200_000)
    expect(played.length).toBeGreaterThan(first)
    stop()
    stop()
    expect(host.innerHTML).toBe(before)
    const total = played.length
    vi.advanceTimersByTime(200_000)
    expect(played).toHaveLength(total)
  })

  it('plays with the theme and speed it is given', () => {
    const enter = (motion: SiteMotion) => {
      played = []
      playSectionMotion(draw(GRID), { type: 'ProductGrid', motion })()
      return [played[0]?.frames[0]?.transform, played[0]?.timing.duration]
    }
    expect(enter({ theme: 'quiet', enabled: true, speed: 'normal' })).toEqual(['translateY(16px) scale(1)', 600])
    expect(enter({ theme: 'lively', enabled: true, speed: 'slow' })).toEqual(['translateY(36px) scale(0.94)', 780])
  })

  it('does nothing when animation is off or the device asks for less motion', () => {
    const host = draw(GRID)
    playSectionMotion(host, { type: 'ProductGrid', motion: { ...DEFAULT_SITE_MOTION, enabled: false } })()
    reduced(true)
    playSectionMotion(host, { type: 'ProductGrid' })()
    expect(played).toHaveLength(0)
  })
})
