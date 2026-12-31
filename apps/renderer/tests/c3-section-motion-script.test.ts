// @vitest-environment happy-dom
/// <reference lib="dom" />
// What a site on which a section chose its motion ships, and what the motion script does with that section: it plays once,
// when it comes into view, and nothing is hidden before. A site that chose nothing ships what it did before.
import { DEFAULT_SITE_MOTION, type PageData, type SiteMotion } from '@platform/sitespec'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { createStaticSiteRenderer } from '../src/index.ts'
import { buildDeferredMotionJs, MOTION_CHOSEN_CSS } from '../src/motion-layer.ts'

type Block = PageData['content'][number]
const text = (id: string, motion?: string): Block =>
  ({
    type: 'RichText',
    props: { id, _v: 1, width: 'normal', content: { blocks: [{ type: 'p', children: [{ text: id }] }] }, ...(motion ? { _motion: motion } : {}) },
  }) as Block

/** A site of one kind of section only: nothing on it needs a script */
function bare(content: Block[], motion?: SiteMotion) {
  const demo = buildDemoCompileInput()
  const pages = demo.site.pages.map((page) => {
    const document = structuredClone(page.document) as { locales: Record<string, PageData> }
    for (const locale of Object.values(document.locales)) locale.content = page.type === 'HOME' ? content : [text('plain')]
    return { ...page, document }
  }) as typeof demo.site.pages
  const settings = {
    ...demo.site.settings,
    locales: ['en' as const],
    header: { ...demo.site.settings.header, languageSwitcher: false },
    analytics: {},
    ...(motion ? { motion } : {}),
  }
  const release = createStaticSiteRenderer().compileStaticSiteRelease({ ...demo, site: { ...demo.site, settings, pages } })
  const file = (name: string) => String(release.files[name]?.content ?? '')
  return { release, home: file('index.html'), contact: file('contact/index.html') }
}
const scripts = (html: string) => [...html.matchAll(/<script src="\/(assets\/[^"]+)"/g)].map((m) => m[1])

describe('what a page ships', () => {
  it('a chosen motion brings the loader to its page, and only to that page', () => {
    const plain = bare([text('a')])
    expect(scripts(plain.home)).toEqual([])
    const chosen = bare([text('a', 'reveal-mask')])
    expect(scripts(chosen.home)).toHaveLength(1)
    expect(chosen.home).toContain('data-motion-preset="reveal-mask" data-motion-chosen')
    expect(String(chosen.release.files[scripts(chosen.home)[0] as string]?.content)).toContain('site-motion-layer')
    expect(scripts(chosen.contact)).toEqual([])
  })

  it('a section that stands still, a choice that cannot work, and a site with animation off bring none', () => {
    for (const page of [bare([text('a', 'none')]), bare([text('a', 'marquee')]), bare([text('a', 'fade-up')], { ...DEFAULT_SITE_MOTION, enabled: false })]) {
      expect(scripts(page.home)).toEqual([])
      expect(page.home).not.toContain('data-motion-chosen')
    }
  })

  it('a site that chose nothing has the motion script of before', () => {
    const { release } = bare([text('a')])
    expect(release.files[release.hashedMotionJsPath ?? '']?.content).toBe(buildDeferredMotionJs())
    expect(release.files[release.hashedCssPath]?.content).not.toContain('data-motion-chosen')
  })
})

describe('the motion script and a section that chose', () => {
  type Played = { el: Element; frames: Keyframe[]; timing: KeyframeAnimationOptions }
  let played: Played[] = []
  let arrive: (el: Element) => void = () => {}
  /** The first call, which a browser makes by itself: the section is still below the window */
  let below: (el: Element) => void = () => {}
  beforeEach(() => {
    played = []
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener() {} }))
    const watched = new Map<Element, IntersectionObserverCallback>()
    vi.stubGlobal('IntersectionObserver', function observer(tell: IntersectionObserverCallback) {
      return { observe: (el: Element) => watched.set(el, tell), unobserve: (el: Element) => watched.delete(el) }
    })
    below = (el) => {
      if (!watched.has(el)) throw new Error('the section is not watched')
      watched.get(el)?.(
        [{ isIntersecting: false, target: el, boundingClientRect: new DOMRect(0, 3000, 360, 300) } as unknown as IntersectionObserverEntry],
        {} as IntersectionObserver,
      )
    }
    arrive = (el) => watched.get(el)?.([{ isIntersecting: true, target: el } as IntersectionObserverEntry], {} as IntersectionObserver)
    Element.prototype.animate = function (this: Element, frames, timing) {
      played.push({ el: this, frames: frames as Keyframe[], timing: timing as KeyframeAnimationOptions })
      return { cancel() {} } as unknown as Animation
    }
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    Reflect.deleteProperty(Element.prototype, 'animate')
    document.body.innerHTML = ''
  })
  const run = () => new Function(buildDeferredMotionJs(DEFAULT_SITE_MOTION))()

  it('plays when it comes into view, once, and leaves it alone before', () => {
    document.body.innerHTML = '<section id="a" class="block-faq" data-motion-preset="fade-up" data-motion-chosen><p>So.</p></section>'
    const section = document.getElementById('a') as Element
    run()
    below(section)
    expect(played).toEqual([])
    expect(section.getAttribute('style')).toBeNull()
    arrive(section)
    arrive(section)
    expect(played.map((p) => p.el)).toEqual([section])
    expect(played[0]?.timing.fill).toBe('backwards')
  })

  it('brings the parts in one after another', () => {
    document.body.innerHTML =
      '<section id="a" class="block-logos" data-motion-preset="stagger" data-motion-chosen><h2>T</h2><ul class="partner-logos-grid"><li>1</li><li>2</li></ul></section>'
    run()
    below(document.getElementById('a') as Element)
    expect(played).toEqual([])
    arrive(document.getElementById('a') as Element)
    expect(played.map((p) => p.timing.delay)).toEqual([0, 120, 240])
  })

  it('makes a row into a line with a pause button where it is told to scroll', () => {
    document.body.innerHTML =
      '<section id="a" class="block-logos" data-motion-preset="marquee" data-motion-chosen><ul class="partner-logos-grid"><li>1</li><li>2</li></ul></section>'
    run()
    expect(document.querySelector('.motion-line > .marquee-track.partner-logos-grid')).not.toBeNull()
    expect(document.querySelectorAll('[data-marquee-toggle]')).toHaveLength(1)
  })

  it('leaves an announcement that was told to stand still, or to move otherwise, as it is', () => {
    for (const preset of ['none', 'fade-up']) {
      document.body.innerHTML = `<aside class="block-announcement" data-motion-preset="${preset}"><div class="announcement-inner"><p>Hi</p></div></aside>`
      run()
      expect(document.querySelector('.marquee-track'), preset).toBeNull()
    }
  })

  it('has no rule that hides anything while it waits', () => {
    expect(MOTION_CHOSEN_CSS.join('\n')).not.toMatch(/opacity: 0[;} ]|visibility: hidden|clip-path/)
  })
})
