// A block's own color, font and font size on the published page: on the block's root element, with the font files it
// needs. A site that uses none of it is built exactly as before.
import type { PageData, SitePageInput, SiteSettings } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { applyBlockStyle, blockStyleVars } from '../src/block-style.ts'
import { scaleFontSizes } from '../src/font-scale.ts'
import { type CompileInput, compileStaticSiteRelease, createStaticSiteRenderer } from '../src/index.ts'
import { siteFonts } from '../src/site-fonts.ts'

const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`
const IDS = { home: uuid(1), contact: uuid(2), privacy: uuid(3), terms: uuid(4), missing: uuid(5) }
const renderer = createStaticSiteRenderer()
const registry = renderer.fullBlockRegistry
const theme = renderer.builtinThemes.find((t) => t.id === 'lighting-studio')
if (!theme) throw new Error('missing theme')

type Block = PageData['content'][number]
const block = (type: string, id: string, extra: Record<string, unknown> = {}): Block => {
  const def = registry.get(type)
  return { type, props: { ...(structuredClone(def?.defaults) as Record<string, unknown>), ...extra, id, _v: def?.version } } as Block
}
const page = (id: string, type: SitePageInput['type'], route: string, content: Block[]): SitePageInput => ({
  id,
  type,
  route,
  document: { schemaVersion: 1, locales: { en: { root: { props: { title: type } }, content } } },
})
const build = (home: Block[], fonts?: { heading?: string; body?: string }) => {
  const input = {
    tenantId: uuid(10),
    releaseId: 'rel-style',
    baseUrl: 'https://style.example.test',
    trustLevel: 'T2',
    today: '2026-12-30',
    theme,
    confirmedFacts: new Map(),
    assets: new Map(),
    site: {
      settings: {
        schemaVersion: 1,
        theme: { id: theme.id, ...(fonts ? { overrides: { font: fonts } } : {}) },
        defaultLocale: 'en',
        locales: ['en'],
        header: { logo: null, nav: [], languageSwitcher: false, inquiryButton: { enabled: true, label: { en: 'Get a quote' } } },
        footer: { columns: [], legal: { privacyPageId: IDS.privacy, termsPageId: IDS.terms }, copyright: { en: 'Example' }, social: [], aiNotice: false },
        contact: { email: 'sales@example.test' },
        seo: { titleTemplate: { en: '%s | Example' }, defaultDescription: { en: 'Lighting.' } },
        analytics: {},
      } as unknown as SiteSettings,
      pages: [
        page(IDS.home, 'HOME', '/', home),
        page(IDS.contact, 'CONTACT', '/contact', [block('InquiryForm', 'c-inq')]),
        page(IDS.privacy, 'PRIVACY', '/privacy', [block('RichText', 'p-rt')]),
        page(IDS.terms, 'TERMS', '/terms', [block('RichText', 't-rt')]),
        page(IDS.missing, 'NOT_FOUND', '/404', [block('RichText', 'n-rt')]),
      ],
    },
  } as unknown as CompileInput
  const built = compileStaticSiteRelease(input, registry)
  const css = Object.entries(built.files).find(([name]) => /^assets\/site\.\w+\.css$/.test(name))?.[1].content ?? ''
  return { ...built, html: built.files['index.html']?.content ?? '', css }
}
const tagOf = (html: string, id: string) => new RegExp(`<[a-z]+[^>]*\\bid="${id}"[^>]*>`).exec(html)?.[0] ?? ''

describe('a block with a style of its own', () => {
  it('carries color, font and size on its root element, and the block beside it does not', () => {
    const { html, css } = build([
      block('Hero', 'h-1', { headline: 'Lamps', _style: { color: '#ffee00', font: 'noto-serif', fontSize: 24 } }),
      block('Hero', 'h-2', { headline: 'Plain' }),
    ])
    const tag = tagOf(html, 'h-1')
    for (const part of ['color:#ffee00', '--color-text-muted:#ffee00', "font-family:'Noto Serif'", "--font-heading:'Noto Serif'", 'font-size:24px'])
      expect(tag).toContain(part)
    expect(tag).toContain(`--block-font-scale:${24 / theme.tokens.font.baseSize}`)
    // a secondary button has a light background of its own, so its text stays the theme's
    expect(tag).not.toContain('--color-text:')
    expect(tagOf(html, 'h-2')).not.toContain('style=')
    expect(css).toContain('calc(0.92rem * var(--block-font-scale, 1))')
  })

  it('works on a block inside a container', () => {
    const { html } = build([block('Section', 's-1', { children: [block('CtaBanner', 'cta-1', { _style: { fontSize: 20 } })] })])
    expect(tagOf(html, 'cta-1')).toContain('font-size:20px')
    expect(tagOf(html, 's-1')).not.toContain('style=')
  })

  it('brings the files of its font, without fetching them early on every page', () => {
    const { files, binaryFiles, css, html } = build([block('Hero', 'h-1', { headline: 'Lamps', _style: { font: 'manrope' } })])
    expect(css).toContain("font-family:'Manrope'")
    expect(Object.keys(binaryFiles ?? {}).some((name) => /^assets\/fonts\/manrope-/.test(name))).toBe(true)
    expect(Object.keys(files)).toContain('assets/fonts/LICENSE-manrope.txt')
    expect(html).not.toContain('rel="preload" as="font"')
    expect(build([block('Hero', 'h-1', { headline: 'Lamps' })], { body: 'inter' }).html).toContain('rel="preload" as="font"')
  })

  it('changes nothing on a site where no block has one, an empty style included', () => {
    const plain = build([block('Hero', 'h-1', { headline: 'Lamps' })])
    expect(plain.css).not.toContain('--block-font-scale')
    expect(plain.css).not.toContain('@font-face')
    expect(build([block('Hero', 'h-1', { headline: 'Lamps', _style: {} })]).html).toBe(plain.html)
  })

  it('reaches every block type the build shows with its starting content', () => {
    // a block that still holds only example content is left out of the page altogether, style or not
    const main = (home: Block[]) => /<main[^>]*>([\s\S]*)<\/main>/.exec(build(home).html)?.[1] ?? ''
    const shown = registry.types().filter((type) => main([block(type, 'b-1')]).trim() !== '')
    expect(shown.length).toBeGreaterThan(30)
    expect(shown.filter((type) => !main([block(type, 'b-1', { _style: { color: '#123456' } })]).includes('style="color:#123456'))).toEqual([])
  }, 60_000)
})

describe('the parts', () => {
  it('keeps a style the root element already had, and leaves other HTML alone', () => {
    expect(applyBlockStyle('<div class="a" style="top:0">x</div>', { fontSize: 32 }, 16)).toBe(
      '<div class="a" style="top:0;font-size:32px;--block-font-scale:2">x</div>',
    )
    expect(applyBlockStyle('<div>x</div>', undefined, 16)).toBe('<div>x</div>')
    expect(applyBlockStyle('', { fontSize: 32 }, 16)).toBe('')
  })
  it('ignores a style that is not valid', () => {
    expect(blockStyleVars({ color: '"><script>' }, 16)).toEqual({})
  })
  it('scales sizes given in rem and leaves the others', () => {
    expect(scaleFontSizes('a { font-size: 0.9rem; } b { font-size: 1.2em; margin: 1rem; } h1 { font-size: clamp(1.5rem, 4cqi, 2.5rem); }')).toBe(
      'a { font-size: calc(0.9rem * var(--block-font-scale, 1)); } b { font-size: 1.2em; margin: 1rem; } h1 { font-size: calc(clamp(1.5rem, 4cqi, 2.5rem) * var(--block-font-scale, 1)); }',
    )
  })
  it('serves a font only blocks use, once, and preloads only the site fonts', () => {
    const fonts = siteFonts({ body: 'inter', blocks: ['inter', 'manrope'] }, ['en'])
    expect(fonts?.preload('en').every((href) => href.includes('/inter-'))).toBe(true)
    expect(Object.keys(fonts?.files ?? {}).sort()).toEqual(['assets/fonts/LICENSE-inter.txt', 'assets/fonts/LICENSE-manrope.txt'])
    expect(siteFonts({ blocks: ['system'] }, ['en'])).toBeNull()
  })
})
