// A motion chosen for one section (`_motion`), on the compiled page: it wins over what the kind of section does by itself,
// `none` stands still, and everything that switches motion off still wins over it. A page that chose nothing keeps the
// motion it has today. The choices each kind of section offers are in apps/admin/tests/c3-section-motion-offer.test.ts,
// what a buyer really sees is measured in a browser.
import { type BlockMotion, DEFAULT_SITE_MOTION, type PageData, SITE_MOTION_SPEEDS, SITE_MOTION_THEMES, type SiteMotion } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { ALL_BLOCKS } from '../src/extended-blocks.ts'
import { createStaticSiteRenderer, MAX_DEFERRED_MOTION_BYTES } from '../src/index.ts'
import { MOTION_NO_PREF_CSS, motionPresetForBlock, motionValues } from '../src/motion-layer.ts'

type Block = PageData['content'][number]
const NO_PREFERENCE = '@media (prefers-reduced-motion: no-preference)'
const block = (type: string, id: string, props: Record<string, unknown>, motion?: BlockMotion): Block =>
  ({ type, props: { id, _v: 1, ...props, ...(motion ? { _motion: motion } : {}) } }) as Block
const text = (id: string, motion?: BlockMotion) =>
  block('RichText', id, { content: { blocks: [{ type: 'p', children: [{ text: `Words of ${id}` }] }] }, width: 'normal' }, motion)
const faq = (id: string, motion?: BlockMotion) =>
  block('Faq', id, { title: 'Questions', items: [{ question: 'How?', answer: { blocks: [{ type: 'p', children: [{ text: 'So.' }] }] } }] }, motion)
const strip = (id: string, motion?: BlockMotion) =>
  block(
    'FeatureStrip',
    id,
    {
      items: [
        { icon: 'factory', title: 'Own factory' },
        { icon: 'truck', title: 'Sea and air' },
        { icon: 'globe', title: 'Many languages' },
      ],
    },
    motion,
  )

/** The demo shop with these sections above the inquiry form of its home page */
function compile(content: Block[], motion?: SiteMotion) {
  const demo = buildDemoCompileInput()
  const pages = demo.site.pages.map((page) => {
    if (page.type !== 'HOME') return page
    const document = structuredClone(page.document) as { locales: { en: PageData } }
    document.locales.en.content = [...content, ...document.locales.en.content]
    return { ...page, document }
  }) as typeof demo.site.pages
  const settings = { ...demo.site.settings, ...(motion ? { motion } : {}) }
  const renderer = createStaticSiteRenderer()
  const release = renderer.compileStaticSiteRelease({ ...demo, site: { ...demo.site, settings, pages } })
  const file = (path: string | null | undefined) => String((path && release.files[path]?.content) ?? '')
  return { renderer, release, html: file('index.html'), css: file(release.hashedCssPath) }
}
/** The opening tag of a section */
const tag = (html: string, id: string) => new RegExp(`<[a-z][^>]*\\bid="${id}"[^>]*>`).exec(html)?.[0] ?? `no section ${id}`
const presetOf = (html: string, id: string) => /data-motion-preset="([^"]*)"/.exec(tag(html, id))?.[1] ?? null

describe('a page that chose nothing', () => {
  it('has the motion of today for each of the 67 kinds of section', () => {
    const today: Record<string, string> = {}
    for (const def of ALL_BLOCKS) today[motionPresetForBlock(def.type) ?? 'still'] = `${today[motionPresetForBlock(def.type) ?? 'still'] ?? ''} ${def.type}`
    const sorted = Object.fromEntries(Object.entries(today).map(([preset, types]) => [preset, types.trim().split(' ').sort().join(' ')]))
    const { 'fade-up': rest, ...named } = sorted
    expect(named).toEqual({
      still: 'Columns CookieNotice Divider Grid Header Section Spacer UtilityMessage',
      'count-up': 'FactoryStats',
      stagger: 'CertificateWall CustomerLogos FeatureStrip SocialFeed TeamGrid Testimonials TradeShows',
      'hover-lift': 'CaseStudies CategoryGrid Pricing ProductGrid RelatedProducts',
      'reveal-mask': 'Hero PageHeader',
      parallax: 'FactoryGallery ProductGallery',
      marquee: 'Announcement',
    })
    expect(rest?.split(' ')).toHaveLength(41)
    expect(motionPresetForBlock('Showcase', 'logo-marquee')).toBe('marquee')
  })

  it('goes as far and takes as long as today in each theme and at each speed', () => {
    const at = (theme: SiteMotion['theme']) => {
      const { distance, parallax, lift, scale, zoom, reveal, count, step, marquee } = motionValues({ theme, enabled: true, speed: 'normal' })
      return [distance, parallax, lift, scale, zoom, reveal, count, step, marquee]
    }
    expect(at('quiet')).toEqual([16, 40, 6, 1, 1.05, 600, 1200, 60, 30])
    expect(at('lively')).toEqual([36, 56, 10, 0.94, 1.1, 520, 1000, 90, 22])
    expect(at('premium')).toEqual([48, 64, 4, 1, 1.07, 1000, 2000, 120, 42])
  })

  it('keeps the rules it is moved by', () => {
    const css = MOTION_NO_PREF_CSS.join('\n')
    for (const rule of [
      'animation-range: entry 0% entry min(100%, var(--motion-reveal-travel)); }',
      '[data-motion-preset="reveal-mask"] { animation: motion-reveal-mask var(--motion-duration-reveal) ease-in-out both; }',
      '[data-motion-preset="fade-up"] { --motion-reveal-scale: 1; }',
      '@keyframes motion-fade-up { from { opacity: 0; transform: translateY(var(--motion-reveal-distance)) scale(var(--motion-reveal-scale, 1)); } to { opacity: 1; transform: none; } }',
    ])
      expect(css).toContain(rule)
  })

  it('differs from a page that chose only in the opening tag of that section', () => {
    const { html } = compile([text('a'), faq('b')])
    const chosen = compile([text('a', 'reveal-mask'), faq('b')]).html
    const same = (page: string) =>
      page
        .replace(tag(page, 'a'), '<a>')
        .replace(/assets\/[\w.-]+/g, 'assets/file')
        .replace(/sha\d+-[\w+/=]+/g, 'sum')
    expect(tag(html, 'a')).toMatch(/^<section id="a" class="block-richtext width-normal" data-motion-preset="fade-up">$/)
    expect(presetOf(chosen, 'a')).toBe('reveal-mask')
    expect(same(chosen)).toBe(same(html))
  })
})

describe('a section that chose', () => {
  it('moves by its choice, at the top of the page and inside another section', () => {
    const { html } = compile([
      text('a', 'reveal-mask'),
      strip('b', 'fade-up'),
      block('Section', 's', { children: [text('c', 'reveal-mask'), strip('d')], background: 'surface', width: 'container', padding: 'normal' }),
      block('Columns', 'cols', { ratio: '1:1', first: [strip('e', 'fade-up')], second: [text('f', 'none')], third: [], stackOrder: 'first' }),
    ])
    expect(Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f'].map((id) => [id, presetOf(html, id)]))).toEqual({
      ...{ a: 'reveal-mask', b: 'fade-up', c: 'reveal-mask' },
      ...{ d: 'stagger', e: 'fade-up', f: 'none' },
    })
  })

  it('stands still with none, whatever its kind does by itself', () => {
    const { html } = compile([text('a', 'none'), strip('b', 'none'), faq('c')])
    expect([presetOf(html, 'a'), presetOf(html, 'b'), presetOf(html, 'c')]).toEqual(['none', 'none', 'fade-up'])
    expect(html).toContain('Words of a')
  })

  it('falls back to the motion of its kind when the choice cannot work on it', () => {
    // no figures, no row, no picture
    const { html } = compile([text('a', 'count-up'), text('b', 'marquee'), text('c', 'parallax'), strip('d', 'parallax')])
    expect(['a', 'b', 'c', 'd'].map((id) => presetOf(html, id))).toEqual(['fade-up', 'fade-up', 'fade-up', 'stagger'])
  })

  it('never puts the setting itself on the page', () => {
    expect(compile([text('a', 'reveal-mask'), text('b', 'none')]).html).not.toContain('_motion')
  })
})

describe('the change of pages is carried by one section of a page', () => {
  it('the first one wins, also when it stands inside another section, and the others move as their kind does', () => {
    const { html } = compile([
      faq('a'),
      block('Section', 's', { children: [text('b', 'page-transition')], background: 'surface', width: 'container', padding: 'normal' }),
      strip('c', 'page-transition'),
      text('d', 'page-transition'),
    ])
    expect(['b', 'c', 'd'].map((id) => presetOf(html, id))).toEqual(['page-transition', 'stagger', 'fade-up'])
    expect(html.match(/data-motion-preset="page-transition"/g)).toHaveLength(1)
  })

  it('a section that shows nothing does not count', () => {
    const { html } = compile([
      block('CustomerLogos', 'a', { ...ALL_BLOCKS.find((def) => def.type === 'CustomerLogos')?.defaults }, 'page-transition'),
      text('b', 'page-transition'),
    ])
    expect(tag(html, 'a')).toBe('no section a')
    expect(presetOf(html, 'b')).toBe('page-transition')
  })

  it('each page of the site has its own first one', () => {
    const demo = buildDemoCompileInput()
    const pages = demo.site.pages.map((page) => {
      if (page.type !== 'HOME' && page.type !== 'CONTACT') return page
      const document = structuredClone(page.document) as { locales: { en: PageData } }
      document.locales.en.content.unshift(text('t', 'page-transition'))
      return { ...page, document }
    }) as typeof demo.site.pages
    const { files } = createStaticSiteRenderer().compileStaticSiteRelease({ ...demo, site: { ...demo.site, pages } })
    const carrying = Object.entries(files).filter(([path, file]) => path.endsWith('.html') && presetOf(String(file.content), 't') === 'page-transition')
    expect(carrying.length).toBeGreaterThanOrEqual(2)
  })
})

describe('what wins over a choice', () => {
  const chosen = () => [text('a', 'reveal-mask'), strip('b', 'marquee'), strip('c', 'stagger'), text('d', 'page-transition')]

  it('the switch of the site: no moving rule and no motion script', () => {
    const { html, css } = compile(chosen(), { ...DEFAULT_SITE_MOTION, enabled: false })
    expect(css).not.toContain(NO_PREFERENCE)
    expect(css).not.toContain('@view-transition')
    expect(html).not.toContain('site-motion-layer')
    for (const id of ['a', 'b', 'c', 'd']) expect(html).toContain(`id="${id}"`)
  })

  it.each(SITE_MOTION_THEMES.flatMap((theme) => SITE_MOTION_SPEEDS.map((speed) => [theme, speed] as const)))(
    '%s, %s: nothing that moves or hides stands outside of what a device with less motion skips',
    (theme, speed) => {
      const { css } = compile(chosen(), { theme, enabled: true, speed })
      // the rules by themselves, without the blocks that ask for no preference
      let outside = ''
      let at = 0
      for (let next = css.indexOf(NO_PREFERENCE); next >= 0; next = css.indexOf(NO_PREFERENCE, at)) {
        outside += css.slice(at, next)
        let depth = 0
        for (at = css.indexOf('{', next); ; at += 1) {
          if (css[at] === '{') depth += 1
          if (css[at] === '}') depth -= 1
          if (depth === 0) break
        }
        at += 1
      }
      outside += css.slice(at)
      expect(css.length).toBeGreaterThan(outside.length)
      for (const [, selector, body] of outside.matchAll(/([^{}]*data-motion[^{}]*)\{([^{}]*)\}/g)) {
        expect(`${selector}{${body}}`).not.toMatch(
          /opacity:\s*0(?!\.?\d*[1-9])|visibility:\s*hidden|transform:(?!\s*none)|translate:|scale:|animation:(?!\s*none)/,
        )
      }
    },
  )

  it('the two budgets for scripts', () => {
    const { renderer, release } = compile(chosen())
    expect(release.motionScriptGzipBytes).toBeGreaterThan(0)
    expect(release.motionScriptGzipBytes).toBeLessThanOrEqual(MAX_DEFERRED_MOTION_BYTES)
    const audit = renderer.auditCompiledReleasePerformance(release, 'index.html')
    expect(audit.violations).toEqual([])
    expect(audit.withinBudget).toBe(true)
  })
})
