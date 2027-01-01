// @vitest-environment happy-dom
// Which motions a section offers, for every kind of section in every look, with the content it is added with. A motion that
// would show nothing is not offered; a stored one that cannot work gives way to the motion the kind has by itself; and what
// is offered plays in the editor, each motion in its own way. The same markup as the storefront's, drawn by its own code.
import { type BlockRenderContext, renderBlockList } from '@platform/renderer/block-html'
import { BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import { examplePictureSrc } from '@platform/renderer/example-content'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import * as motionLayer from '@platform/renderer/motion-layer'
import { type PlayMotionOptions, playSectionMotion } from '@platform/renderer/motion-play'
import { BLOCK_MOTIONS, type SiteMotion } from '@platform/sitespec'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { demoProducts, sampleProps } from '@/editor/section-catalog'

type Preset = motionLayer.MotionPresetId
type Props = Record<string, unknown>
const { offeredMotions } = motionLayer as unknown as { offeredMotions: (type: string, look: string | undefined, props: Props) => readonly Preset[] }
/** `preset`: the motion the section has on the page; without it, the one its kind has by itself */
const play = playSectionMotion as unknown as (host: Element, options: PlayMotionOptions & { preset?: Preset | 'none' | undefined }) => () => void

const PRESETS = BLOCK_MOTIONS.filter((motion): motion is Preset => motion !== 'none')
const LOOKS = FULL_BLOCK_REGISTRY.list().flatMap((def) => (def.variants ?? [undefined]).map((look) => [def.type, look] as const))
const QUIET: SiteMotion = { theme: 'quiet', enabled: true, speed: 'normal' }

const context = (): BlockRenderContext =>
  ({
    settings: { defaultLocale: 'en', contact: {}, header: { inquiryButton: { enabled: true, label: {} } } },
    locale: 'en',
    pagesById: new Map(),
    assets: new Map(),
    pictureUrl: (id: string) => examplePictureSrc(id) ?? '/picture.png',
    publicProductsById: new Map(demoProducts('en').map((product) => [product.id, product])),
    productSpecRows: () => [],
    certificateNames: () => ['A', 'B', 'C'],
    siteInquiryHref: () => '#',
    attachmentCopy: {},
    basketAddLabel: '',
    chatCopy: { dialogTitle: '', welcomeMessage: '', launcherLabel: 'Chat' },
    theme: BUILTIN_THEMES[0],
    canonicalUrl: '',
    hasPageInquiryForm: false,
    inquiryAnchorAssigned: false,
    lcpAssigned: false,
  }) as unknown as BlockRenderContext
/** A numbers section is added with words in place of the figures: here it has some */
const FIGURES = {
  examples: undefined,
  items: [
    { label: 'Floor area', value: '12,500 m2' },
    { label: 'Lines', value: '18' },
    { label: 'Countries', value: '42' },
  ],
}
const content = (type: string, look?: string): Props => {
  const def = FULL_BLOCK_REGISTRY.get(type)
  if (!def) throw new Error(`no ${type}`)
  return { ...sampleProps(def, 'en'), ...(type === 'FactoryStats' ? FIGURES : {}), ...(look ? { _variant: look } : {}) }
}
const draw = (type: string, props: Props, motion?: string): string =>
  renderBlockList([{ type, props: { ...props, id: 'x', _v: 1, ...(motion ? { _motion: motion } : {}) } }] as never, context())
const root = (html: string): Element => {
  const box = document.createElement('div')
  box.innerHTML = html
  return box.firstElementChild as Element
}
const presetOn = (html: string): string | null => root(html).getAttribute('data-motion-preset')
const without = (html: string): string => html.replace(/ data-motion-preset="[^"]*"/, '')

type Move = { el: Element; frames: Keyframe[]; timing: KeyframeAnimationOptions }
let moves: Move[] = []
let counted = 0
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('no-preference'), media: query, addEventListener() {}, removeEventListener() {} }))
  const next = window.requestAnimationFrame.bind(window)
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    counted += 1
    return next(callback)
  })
  Element.prototype.animate = function (this: Element, frames, timing) {
    moves.push({ el: this, frames: frames as Keyframe[], timing: timing as KeyframeAnimationOptions })
    return { cancel() {}, onfinish: null } as unknown as Animation
  }
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(Element.prototype, 'animate')
  document.body.replaceChildren()
})

/** Plays one motion on a drawn section and says what moved; the markup is checked to be as before afterwards */
function played(type: string, look: string | undefined, preset: Preset | 'none' | undefined, motion = QUIET) {
  document.body.innerHTML = `<div id="host">${draw(type, content(type, look))}</div>`
  const host = document.getElementById('host') as HTMLElement
  const before = host.innerHTML
  moves = []
  counted = 0
  const stop = play(host, { type, look, motion, preset })
  const seen = { moves, counts: counted > 0 }
  for (const { el } of moves) expect(host.contains(el)).toBe(true)
  stop()
  expect(host.innerHTML, `${type} ${preset}: the markup afterwards`).toBe(before)
  return seen
}

describe('every section in every look', () => {
  it('there are 67 kinds of section and eight motions', () => {
    expect(new Set(LOOKS.map(([type]) => type)).size).toBe(67)
    expect(PRESETS).toHaveLength(8)
  })

  it.each(LOOKS)('%s %s offers only what shows on it, and its own motion among them', (type, look) => {
    const props = content(type, look)
    const offered = offeredMotions(type, look, props)
    expect(offered).toEqual(PRESETS.filter((preset) => offered.includes(preset)))
    const own = motionLayer.motionPresetForBlock(type, look)
    // a bar that is always in the window never arrives: what plays on arrival is not offered there, its own included
    if (own) expect(offered.includes(own)).toBe(!(type === 'Purchase' && look === 'sticky-bar'))
    const section = root(draw(type, props))
    for (const hidden of section.querySelectorAll('dialog, [popover], [hidden], script, style, template')) hidden.remove()
    for (const preset of offered) {
      if (preset === own) continue
      if (preset === 'count-up') expect(section.textContent, 'figures to count').toMatch(/[1-9]/)
      if (preset === 'parallax') expect(section.querySelector('img, video, [style*="background-image"]'), 'a picture').not.toBeNull()
      if (preset === 'marquee' || preset === 'stagger') {
        const rows = [section, ...section.querySelectorAll('*')].filter(
          (el) => new Set([...el.children].map((child) => child.nodeName)).size < el.children.length,
        )
        expect(rows.length, 'a row of alike items').toBeGreaterThan(0)
      }
    }
  })

  it.each(LOOKS)('%s %s has the motion it is given on the page, and its own instead of one that cannot work', (type, look) => {
    const props = content(type, look)
    const plain = draw(type, props)
    const own = motionLayer.motionPresetForBlock(type, look)
    const offered = offeredMotions(type, look, props)
    expect(presetOn(plain)).toBe(own)
    for (const preset of PRESETS) {
      const html = draw(type, props, preset)
      expect(presetOn(html), preset).toBe(offered.includes(preset) ? preset : own)
      expect(without(html), preset).toBe(without(plain))
    }
    if (own) expect(presetOn(draw(type, props, 'none'))).toBe('none')
  })

  it.each(LOOKS)('%s %s plays each motion it offers in a way of its own, and none for none', (type, look) => {
    const ways = offeredMotions(type, look, content(type, look)).map((preset) => {
      const { moves: made, counts } = played(type, look, preset)
      const moving = made.filter(({ frames }) => JSON.stringify(frames[0]) !== JSON.stringify(frames.at(-1)) || frames.length > 2)
      expect(moving.length, `${preset} moves nothing`).toBeGreaterThan(0)
      return JSON.stringify([counts, made.map(({ el, frames, timing }) => [el.className, frames, timing.duration, timing.delay])])
    })
    expect(new Set(ways).size, 'two motions look the same').toBe(ways.length)
    expect(played(type, look, 'none')).toEqual({ moves: [], counts: false })
  })
})

describe('what is offered', () => {
  it.each([
    ['Spacer', undefined, PRESETS],
    ['RichText', undefined, ['count-up', 'marquee', 'parallax']],
    ['Heading', undefined, ['stagger', 'count-up', 'marquee', 'parallax', 'hover-lift']],
    ['InquiryForm', undefined, ['count-up', 'marquee', 'parallax']],
    ['Faq', undefined, ['count-up', 'marquee', 'parallax']],
    ['FeatureStrip', undefined, ['parallax']],
  ] as const)('%s does not offer what cannot show on it', (type, look, never) => {
    const offered = offeredMotions(type, look, content(type, look))
    for (const preset of never) expect(offered, preset).not.toContain(preset)
  })

  it.each([
    ['CustomerLogos', undefined, ['fade-up', 'stagger', 'marquee', 'reveal-mask']],
    ['ProductGrid', 'image-top', ['fade-up', 'stagger', 'reveal-mask', 'hover-lift']],
    ['FactoryStats', undefined, ['fade-up', 'stagger', 'count-up', 'reveal-mask']],
    ['Hero', 'full-bleed', ['fade-up', 'parallax', 'reveal-mask']],
    ['RichText', undefined, ['fade-up', 'reveal-mask', 'page-transition']],
  ] as const)('%s offers what a merchant would look for', (type, look, wanted) => {
    expect(offeredMotions(type, look, content(type, look))).toEqual(expect.arrayContaining([...wanted]))
  })

  it('a picture that is taken out takes the motion of a picture with it', () => {
    const hero = content('Hero', 'split')
    expect(offeredMotions('Hero', 'split', hero)).toContain('parallax')
    const bare = { ...hero, media: { kind: 'none' } }
    expect(offeredMotions('Hero', 'split', bare)).not.toContain('parallax')
    expect(presetOn(draw('Hero', bare, 'parallax'))).toBe('reveal-mask')
  })
})

describe('figures', () => {
  it('without a figure to count there is nothing to count, and a confirmed one counts before its value is known', () => {
    const bare = content('FactoryStats')
    const words = { ...bare, items: [{ label: 'What this number is', value: 'Your number' }] }
    expect(offeredMotions('FactoryStats', undefined, words)).not.toContain('count-up')
    const fact = { ...bare, items: [{ label: 'Years', value: { $fact: '00000000-0000-4000-8000-00000000f001' } }] }
    expect(offeredMotions('FactoryStats', undefined, fact)).toContain('count-up')
  })

  it('counting starts below the figure, and stopping puts the exact text back', () => {
    document.body.innerHTML = `<div id="host">${draw('FactoryStats', FIGURES)}</div>`
    const texts = () => [...document.querySelectorAll('dd')].map((dd) => dd.textContent)
    expect(texts()).toEqual(['12,500 m2', '18', '42'])
    const stop = play(document.getElementById('host') as HTMLElement, { type: 'FactoryStats', motion: QUIET, preset: 'count-up' })
    vi.advanceTimersByTime(200)
    const [area, lines] = texts()
    expect(Number.parseInt((area ?? '').replace(/,/g, ''), 10)).toBeLessThan(12_500)
    expect(Number(lines)).toBeLessThan(18)
    stop()
    expect(texts()).toEqual(['12,500 m2', '18', '42'])
  })
})

describe('far enough to be noticed, in each of the three themes', () => {
  const px = (value: unknown): number =>
    Math.max(0, ...[...String(value ?? '').matchAll(/translate(?:Y|3d)?\([^)]*?(-?[\d.]+)px/g)].map((m) => Math.abs(Number(m[1]))))
  const THEMES = ['quiet', 'lively', 'premium'] as const

  it.each(THEMES)('%s: a picture with parallax is moved itself, as far as the theme says', (theme) => {
    const { parallax } = motionLayer.motionValues({ ...QUIET, theme })
    const pictures = played('Hero', 'split', 'parallax', { ...QUIET, theme }).moves.filter(({ el }) => el.matches('img, picture, .hero-media'))
    expect(pictures.length).toBeGreaterThan(0)
    const [first] = pictures
    const way = px(first?.frames[0]?.transform) + px(first?.frames.at(-1)?.transform)
    expect(way).toBeGreaterThanOrEqual(parallax * 0.75)
  })

  it.each(THEMES)('%s: a card rises, and the parts come in one after another', (theme) => {
    const { lift, step } = motionLayer.motionValues({ ...QUIET, theme })
    const risen = played('ProductGrid', 'image-top', 'hover-lift', { ...QUIET, theme }).moves.filter(
      ({ el, frames }) => el.matches('.card') && px(frames.at(-1)?.transform) >= lift,
    )
    expect(risen.length).toBeGreaterThan(0)
    const turns = played('CustomerLogos', undefined, 'stagger', { ...QUIET, theme }).moves.map(({ timing }) => Number(timing.delay ?? 0))
    // happy-dom finds too few of the parts (it reads a :is() inside a :is() wrongly); the browser script counts them all
    expect(Math.max(...turns) - Math.min(...turns)).toBeGreaterThanOrEqual(step)
  })

  it.each(THEMES)('%s: what comes in starts unseen, and ends in full view in its place', (theme) => {
    for (const preset of ['fade-up', 'reveal-mask', 'stagger'] as const) {
      const { moves: made } = played('CustomerLogos', undefined, preset, { ...QUIET, theme })
      expect(made.length).toBeGreaterThan(0)
      for (const { frames } of made) {
        const [from, to] = [frames[0], frames.at(-1)]
        expect(Number(from?.opacity ?? 1) <= 0.1 || /100%/.test(String(from?.clipPath)), `${preset} starts in view`).toBe(true)
        expect(Number(to?.opacity ?? 1), preset).toBe(1)
        expect(['none', undefined], preset).toContain(to?.transform)
        expect(String(to?.clipPath ?? 'inset(0)'), preset).toMatch(/^none$|^inset\(0(?:px|%)?(?: 0(?:px|%)?)*\)$/)
      }
    }
  })
})
