// Items of a Grid that take more than one column or row (`_place`), on the published page. What a browser makes of the
// rules (sizes, order, overflow) is measured in Chromium; here: which items are marked, with what, and on which widths.
import type { PageData, SitePageInput, SiteSettings } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { type CompileInput, compileStaticSiteRelease, createStaticSiteRenderer } from '../src/index.ts'
import { buildEditorCss } from '../src/storefront-css.ts'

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
    releaseId: 'rel-place',
    baseUrl: 'https://place.example.test',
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
  const html = built.files['index.html']?.content ?? ''
  return { html, css, main: /<main[^>]*>([\s\S]*)<\/main>/.exec(html)?.[1] ?? '' }
}
const tagOf = (html: string, id: string) => new RegExp(`<[a-z]+[^>]*\\bid="${id}"[^>]*>`).exec(html)?.[0] ?? ''
const placeOf = (html: string, id: string) => {
  const tag = tagOf(html, id)
  if (!tag) throw new Error(`#${id} is not on the page`)
  return / data-place="([^"]*)"/.exec(tag)?.[1] ?? null
}
const text = (id: string, extra: Record<string, unknown> = {}) => block('Heading', id, { text: `Words of ${id}`, ...extra })
const grid = (columns: 2 | 3 | 4, items: Block[], extra: Record<string, unknown> = {}) => block('Grid', 'grid', { columns, items, ...extra })

/** Every style rule with the @media conditions around it */
function rulesOf(css: string): { media: string; selector: string; body: string }[] {
  const out: { media: string; selector: string; body: string }[] = []
  const walk = (source: string, media: string) => {
    let from = 0
    for (let open = source.indexOf('{', from); open >= 0; open = source.indexOf('{', from)) {
      let depth = 1
      let end = open + 1
      for (; depth > 0 && end < source.length; end++) depth += source[end] === '{' ? 1 : source[end] === '}' ? -1 : 0
      const head = source.slice(from, open).trim()
      const body = source.slice(open + 1, end - 1)
      if (head.startsWith('@media') || head.startsWith('@supports')) walk(body, `${media} ${head}`.trim())
      else out.push({ media, selector: head, body })
      from = end
    }
  }
  walk(css.replace(/\/\*[\s\S]*?\*\//g, ''), '')
  return out
}
const FROM_TABLET = /^@media \(min-width:\s*48rem\)$/

describe('G1: the room an item takes', () => {
  it.each([
    [2, { cols: 2 }, '2x1'],
    [3, { cols: 2, rows: 2 }, '2x2'],
    [3, { rows: 3 }, '1x3'],
    [4, { cols: 4, rows: 1 }, '4x1'],
    // wider than the grid: cut to its columns, the rows stay
    [2, { cols: 3 }, '2x1'],
    [2, { cols: 4, rows: 2 }, '2x2'],
    [3, { cols: 4 }, '3x1'],
  ] as const)('in a grid of %i columns %j is drawn as %s', (columns, _place, drawn) => {
    const { main } = build([grid(columns, [text('a', { _place }), text('b')])])
    expect(placeOf(main, 'a')).toBe(drawn)
    expect(placeOf(main, 'b')).toBeNull()
  })

  it("takes the columns of the nearest grid, and only for the grid's own items", () => {
    const inner = block('Grid', 'inner', { columns: 2, items: [text('deep', { _place: { cols: 4 } })], _place: { cols: 3 } })
    const section = block('Section', 'box', { children: [text('boxed', { _place: { cols: 2 } })], _place: { rows: 2 } })
    const { main } = build([grid(4, [inner, section])])
    expect(placeOf(main, 'inner')).toBe('3x1')
    expect(placeOf(main, 'deep')).toBe('2x1')
    expect(placeOf(main, 'box')).toBe('1x2')
    expect(placeOf(main, 'boxed')).toBeNull()
  })

  it('spans only from a tablet up; a phone has no rule for it at all', () => {
    const { css } = build([grid(3, [text('a', { _place: { cols: 2, rows: 2 } })])])
    const placed = rulesOf(css).filter((rule) => rule.selector.includes('data-place') && !rule.selector.includes('data-place-on'))
    for (const axis of ['column', 'row']) {
      const spans = placed.filter((rule) => new RegExp(`grid-(?:${axis}|area)[^;]*:[^;]*(?:span|var\\()`).test(rule.body))
      expect(spans.length, `no rule lets an item span a ${axis}`).toBeGreaterThan(0)
      for (const rule of spans) expect(rule.media, rule.selector).toMatch(FROM_TABLET)
    }
  })

  it('never fills holes by taking items out of page order', () => {
    const { main, css } = build([grid(3, [text('a', { _place: { cols: 2 } }), text('b', { _place: { cols: 2 } }), text('c')])])
    expect(css).toContain('data-place')
    for (const rule of rulesOf(css)) {
      expect(rule.body, rule.selector).not.toMatch(/\bdense\b/)
      if (rule.selector.includes('data-place') && !rule.selector.includes('data-place-on')) expect(rule.body).not.toMatch(/(?:^|[;\s])order\s*:/)
    }
    expect(['a', 'b', 'c'].map((id) => main.indexOf(`id="${id}"`))).toEqual([...['a', 'b', 'c'].map((id) => main.indexOf(`id="${id}"`))].sort((x, y) => x - y))
    expect(main).not.toMatch(/tabindex="[1-9]/)
  })

  it('also gives the room to the section that publishing puts around the first form', () => {
    const { main, css } = build([grid(3, [block('ContactForm', 'form', { _place: { cols: 2, rows: 2 } }), text('b')])])
    expect(main).toMatch(/<div class="grid-items"[^>]*><section id="inquiry" class="inquiry-anchor">/)
    const around = rulesOf(css).filter(
      (rule) => /\.inquiry-anchor|:has\(/.test(rule.selector) && rule.selector.includes('data-place') && !rule.selector.includes('data-place-on'),
    )
    for (const axis of ['column', 'row'])
      expect(
        around.some((rule) => new RegExp(`grid-(?:${axis}|area)\\b`).test(rule.body)),
        `the section around a form spans no ${axis}`,
      ).toBe(true)
  })

  it('stands beside a style and a place per device on the same item', () => {
    const { main } = build([
      grid(3, [text('a'), text('b', { _place: { cols: 2 }, _style: { color: '#0a5c36' }, _devices: { phone: { move: -1 }, tablet: { hide: true } } })]),
    ])
    const tag = tagOf(main, 'b')
    for (const part of ['data-place="2x1"', 'color:#0a5c36', '--place-phone:1', 'data-hide-on="tablet"']) expect(tag).toContain(part)
    expect(tag.match(/ style="/g)).toHaveLength(1)
  })

  it('marks the root element of every block type that shows something', () => {
    const types = registry.types()
    expect(types).toHaveLength(67)
    const wrong: string[] = []
    let shown = 0
    for (const type of types) {
      const { main } = build([grid(3, [block(type, 'item', { _place: { cols: 2, rows: 2 } })])])
      const inside = /<div class="grid-items"[^>]*>([\s\S]*)<\/div><\/section>/.exec(main)?.[1]?.trim()
      if (!inside) continue
      shown++
      // the page's first form gets its anchor from a section around it (compiler.ts); the mark is then on the form inside
      if (!/^(?:<section id="inquiry" class="inquiry-anchor">)?<[a-z][^>]* data-place="2x2"/.test(inside)) wrong.push(`${type}: ${inside.slice(0, 80)}`)
    }
    expect(shown).toBeGreaterThan(30)
    expect(wrong).toEqual([])
  }, 120_000)
})

// written down from the page as it was before items could take more room
const FROZEN = `<section id="grid" class="block-grid cols-4" data-gap="lg"><h2>Parts &amp; more</h2><div class="grid-items"><div id="a" class="block-spacer spacer-md"></div>
<div id="b" class="block-divider"><hr></div></div></section>`

describe('G2: a grid without it', () => {
  it('has the markup it had', () => {
    const { main } = build([grid(4, [block('Spacer', 'a'), block('Divider', 'b')], { title: 'Parts & more', gap: 'lg' })])
    expect(main).toContain(FROZEN)
  })

  it('has the rules it had', () => {
    const { css } = build([grid(3, [text('a')])])
    for (const rule of [
      '.block-grid { --grid-cols: 3; --grid-gap: 1rem; }',
      '.block-grid.cols-2 { --grid-cols: 2; }',
      '.block-grid.cols-4 { --grid-cols: 4; }',
      '.grid-items { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--grid-gap); }',
      '@media (min-width: 48rem) { .grid-items { grid-template-columns: repeat(var(--grid-cols), minmax(0, 1fr)); } }',
    ])
      expect(css.split('\n')).toContain(rule)
    // whatever is new for grids asks for an item with room of its own
    const known = /^(?:\.block-grid(?:\.cols-[24]|\[data-gap="(?:sm|lg)"\])?|\.block-grid, \.block-spacer|\.grid-items)$/
    const others = rulesOf(css).filter((rule) => /\.(?:grid-items|block-grid)\b/.test(rule.selector) && !known.test(rule.selector))
    for (const rule of others) if (!/block-(?:columns|atom|section)/.test(rule.selector)) expect(rule.selector).toContain('data-place')
  })

  it.each([[{}], [{ cols: 1 }], [{ cols: 1, rows: 1 }]])('is the same page with %j on an item, which is one cell', (_place) => {
    expect(build([grid(3, [text('a', { _place }), text('b')])]).html).toBe(build([grid(3, [text('a'), text('b')])]).html)
  })

  it.each([
    ['on the page', (item: Block) => item],
    ['in a section', (item: Block) => block('Section', 's', { children: [item] })],
    ['in a column', (item: Block) => block('Columns', 'cols', { first: [item] })],
    ['in a section inside a grid', (item: Block) => grid(3, [block('Section', 's', { children: [item] })])],
  ])('an item %s keeps its setting and draws as if it had none', (_where, around) => {
    expect(build([around(text('a', { _place: { cols: 2, rows: 2 } }))]).html).toBe(build([around(text('a'))]).html)
  })
})

it('G5: the canvas and the published page lay items out by the same rules', () => {
  const pick = (css: string) =>
    rulesOf(css)
      .filter((rule) => rule.selector.includes('data-place') && !rule.selector.includes('data-place-on'))
      .map((rule) => `${rule.media}|${rule.selector}|${rule.body.trim()}`)
  const live = pick(build([grid(3, [text('a', { _place: { cols: 2 } })])]).css)
  expect(live.length).toBeGreaterThan(0)
  expect(pick(buildEditorCss(theme, undefined, '.page'))).toEqual(live)
})
