// Blocks hidden or in another place on one kind of device, on the published page.
import type { PageData, SitePageInput, SiteSettings } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { DEVICE_CSS, placesOn } from '../src/block-devices.ts'
import { type CompileInput, compileStaticSiteRelease, createStaticSiteRenderer } from '../src/index.ts'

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
const build = (home: Block[]) => {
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
        theme: { id: theme.id },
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

const hero = (id: string, devices?: unknown) => block('Hero', id, { headline: id, ...(devices ? { _devices: devices } : {}) })

describe('the published page', () => {
  it('hides a block on the chosen device only, and leaves the others alone', () => {
    const { html, css } = build([hero('a', { phone: { hide: true }, desktop: { hide: true } }), hero('b')])
    expect(tagOf(html, 'a')).toContain('data-hide-on="phone desktop"')
    expect(tagOf(html, 'b')).not.toMatch(/data-hide|data-place|style=/)
    expect(css).toContain('@media (max-width: 47.99rem) { [data-hide-on~="phone"] { display: none !important; }')
  })

  it('gives every block beside a moved one its place on that device', () => {
    const { html } = build([hero('a'), hero('b'), hero('c', { phone: { move: -2 } })])
    expect(tagOf(html, 'c')).toMatch(/data-place-on="phone".* style="--place-phone:1"/)
    expect(tagOf(html, 'a')).toContain('--place-phone:2')
    expect(tagOf(html, 'b')).toContain('--place-phone:3')
    // the page itself keeps its order: what is read out and tabbed through does not change
    expect(html.indexOf('id="a"')).toBeLessThan(html.indexOf('id="c"'))
  })

  it('moves a block among the blocks of its own section, and keeps a text style it has', () => {
    const children = [block('Spacer', 'x'), block('Spacer', 'y', { _style: { fontSize: 20 }, _devices: { tablet: { move: -1 } } })]
    const { html } = build([block('Section', 's', { children }), hero('a')])
    expect(tagOf(html, 'y')).toMatch(/style="font-size:20px;--block-font-scale:[\d.]+;--place-tablet:1"/)
    expect(tagOf(html, 'x')).toContain('--place-tablet:2')
    expect(tagOf(html, 's')).not.toContain('--place')
    expect(tagOf(html, 'a')).not.toContain('--place')
  })

  it('changes nothing on a site where no block has one', () => {
    expect(build([hero('a')]).css).not.toContain('data-hide-on')
    expect(build([hero('a', { phone: { hide: false, move: 0 } })]).html.replace(/site\.\w+\.css/g, '')).toBe(
      build([hero('a')]).html.replace(/site\.\w+\.css/g, ''),
    )
  })

  it('has one root element for every block type, so that all of the block hides and moves', () => {
    const roots = (html: string) => {
      let depth = 0
      let count = 0
      for (const [, close, name = '', selfClosing] of html.matchAll(/<(\/?)([a-z][a-z0-9-]*)(?:"[^"]*"|[^">])*?(\/?)>/g)) {
        if (/^(img|input|br|hr|source|meta|link|path|circle)$/.test(name) || selfClosing) continue
        if (close) depth--
        else if (depth++ === 0) count++
      }
      return count
    }
    const main = (home: Block[]) => /<main[^>]*>([\s\S]*)<\/main>/.exec(build(home).html)?.[1] ?? ''
    const several = registry.types().filter((type) => roots(main([block(type, 'b-1')])) > 1)
    expect(several).toEqual([])
  }, 60_000)
})

describe('the parts', () => {
  const at = (...moves: number[]) =>
    placesOn(
      'phone',
      moves.map((move) => (move ? { phone: { move } } : {})),
    )
  it('work out places in page order and stop at the ends', () => {
    expect(at(0, 0, 0)).toBeNull()
    expect(at(1, 0, 0)).toEqual([2, 1, 3])
    expect(at(0, 0, -9)).toEqual([2, 3, 1])
    expect(at(9, 0, 0)).toEqual([3, 1, 2])
    expect(at(0, -1, 1, 0)).toEqual([2, 1, 4, 3])
  })
  it('cover every width once', () => {
    expect(DEVICE_CSS.match(/@media [^{]+/g)?.map((m) => m.trim())).toEqual([
      '@media (max-width: 47.99rem)',
      '@media (min-width: 48rem) and (max-width: 63.99rem)',
      '@media (min-width: 64rem)',
    ])
  })
})
