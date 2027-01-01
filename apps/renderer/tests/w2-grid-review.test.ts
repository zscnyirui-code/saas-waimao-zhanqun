// Sized items of a Grid on the published page, review findings: an item keeps its own inner layout (1), all items of a grid
// with a sized one start at the edge of their column (3), and the rules can be read by the DOM of the tests (7). Published
// page and stylesheet are read with computed styles; the boxes themselves are measured in Chromium, not here.
import { createRequire } from 'node:module'
import type { PageData } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { type CompileInput, createStaticSiteRenderer } from '../src/index.ts'
import { gridPlaceCss } from '../src/storefront-css.ts'

interface El {
  readonly id: string
  readonly className: string
  matches(sel: string): boolean
  querySelector(sel: string): El | null
}
interface Win {
  readonly document: { write(html: string): void; querySelector(sel: string): El | null; querySelectorAll(sel: string): Iterable<El> }
  getComputedStyle(el: El): { getPropertyValue(name: string): string }
}
const { Window } = createRequire(import.meta.resolve('vitest'))('happy-dom') as { Window: new (opts?: Record<string, unknown>) => Win }

type Block = PageData['content'][number]
const renderer = createStaticSiteRenderer()
const block = (type: string, id: string, extra: Record<string, unknown> = {}): Block => {
  const def = renderer.fullBlockRegistry.get(type)
  if (!def) throw new Error(`no block ${type}`)
  return { type, props: { ...(structuredClone(def.defaults) as Record<string, unknown>), ...extra, id, _v: def.version } } as Block
}
/** Gives the texts a block starts with other words: publishing leaves out a block that still says only those */
const worded = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(worded)
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.entries(value).map(([key, one]) => [
            key,
            typeof one === 'string' && /^(?:title|summary|text|description|address|headline)$/.test(key) ? `Our ${one}` : worded(one),
          ]),
        )
      : value
const own = (type: string, id: string, extra: Record<string, unknown> = {}): Block => {
  const { props, ...rest } = block(type, id, extra)
  return { ...rest, props: worded(props) } as Block
}
const text = (id: string, extra: Record<string, unknown> = {}) => block('Heading', id, { text: `Words of ${id}`, ...extra })
const grid = (id: string, ...items: Block[]) => block('Grid', id, { columns: 3, items })
const WIDE = { _place: { cols: 2 } }
const TALL = { _place: { cols: 2, rows: 2 } }

function publish(...content: Block[]) {
  const demo = buildDemoCompileInput()
  const page = () => ({ root: { props: { title: 'Home' } }, content: structuredClone(content) })
  const pages = demo.site.pages.map((p) =>
    p.type === 'HOME' ? { ...p, document: { schemaVersion: 1, locales: { en: page(), 'zh-CN': page() } } } : p,
  ) as CompileInput['site']['pages']
  const release = renderer.compileStaticSiteRelease({ ...demo, site: { settings: demo.site.settings, pages } })
  return { html: release.files['index.html']?.content ?? '', css: release.files[release.hashedCssPath]?.content ?? '' }
}

/** Splits at the commas that stand outside brackets */
function list(selector: string): string[] {
  const parts = ['']
  let depth = 0
  for (const char of selector) {
    if (char === '(' || char === '[') depth++
    if (char === ')' || char === ']') depth--
    if (char === ',' && depth === 0) parts.push('')
    else parts[parts.length - 1] += char
  }
  return parts.map((part) => part.trim())
}
/** One selector without `:is(a > b, c)`, `:where(…)` and `:has(> a, > b)`: happy-dom matches those with nothing */
function flat(selector: string): string[] {
  for (const match of selector.matchAll(/:(is|where|has)\(/g)) {
    const from = match.index + match[0].length
    let to = from
    for (let depth = 1; depth > 0; to++) depth += selector[to] === '(' ? 1 : selector[to] === ')' ? -1 : 0
    const inside = list(selector.slice(from, to - 1))
    const [before, after] = [selector.slice(0, match.index), selector.slice(to)]
    if (match[1] === 'has') {
      if (inside.length > 1) return inside.flatMap((one) => flat(`${before}:has(${one})${after}`))
    } else if (before === '' && inside.some((one) => /[\s>]/.test(one))) return inside.flatMap((one) => flat(one + after))
  }
  return [selector]
}
/** The same stylesheet, with the rules of sized items written so that happy-dom applies them as a browser does */
const readable = (css: string) =>
  css.replace(/([^{}]*\[data-place(?:[\^$*]?=[^\]]*)?\][^{}]*)\{([^{}]*)\}/g, (_, selector: string, body: string) => {
    const sides = body.replace(/(^|[;\s])padding:\s*0(?:px)?\s*(;|$)/g, '$1padding: 0; padding-inline: 0; padding-block: 0;')
    return `${list(selector).flatMap(flat).join(', ')} {${sides}}`
  })

function open({ html, css }: { html: string; css: string }, width = 1024) {
  const win = new Window({
    width,
    height: 800,
    settings: { disableJavaScriptFileLoading: true, disableCSSFileLoading: true, enableJavaScriptEvaluation: false, handleDisabledFileLoadingAsSuccess: true },
  })
  win.document.write(html.replace('</head>', () => `<style>${readable(css)}</style></head>`))
  const at = (selector: string) => {
    const found = win.document.querySelector(selector)
    if (!found) throw new Error(`${selector} is not on the page`)
    return found
  }
  const style = (selector: string, ...names: string[]) => names.map((name) => win.getComputedStyle(at(selector)).getPropertyValue(name)).join(' | ')
  return { win, at, style }
}
/** Side padding in px, whichever way it is written */
const side = (page: ReturnType<typeof open>, selector: string) => {
  const px = (value: string) => Number.parseFloat(value || '0') * (value.endsWith('rem') ? 16 : 1)
  const both = page.style(selector, 'padding-inline')
  return both ? px(both) : px(page.style(selector, 'padding-left'))
}

describe('1: a sized item keeps its own inner layout', () => {
  // Columns side by side; the line of a Divider over the whole width; a button as wide as its words
  it.each([
    ['Columns', 'grid', { first: [], second: [], third: [] }],
    ['Divider', 'block', {}],
    ['Button', 'block', {}],
    ['WhatsAppButton', 'block', {}],
    ['AiDisclosureBadge', 'block', {}],
  ])('%s is laid out inside as %s, sized or not', (type, display, extra) => {
    for (const [name, place] of [
      ['2x1', WIDE],
      ['2x2', TALL],
    ] as const) {
      const page = open(publish(grid('g', block(type, 'sized', { ...extra, ...place }), block(type, 'plain', extra))))
      expect(page.at('#sized').matches('[data-place]')).toBe(true)
      expect(page.style('#plain', 'display')).toBe(display)
      expect(page.style('#sized', 'display'), name).toBe(display)
    }
  })

  it('Columns keeps its tracks', () => {
    const cols = { ratio: '35:65', first: [], second: [], third: [] }
    const page = open(publish(grid('g', block('Columns', 'sized', { ...cols, ...WIDE }), block('Columns', 'plain', cols))))
    const tracks = page.style('#sized', 'display', 'grid-template-columns')
    expect(tracks).toMatch(/^grid \| .*35fr.*65fr/)
    expect(tracks).toBe(page.style('#plain', 'display', 'grid-template-columns'))
  })

  it('a sized picture still covers its cells, without room of its own at the sides', () => {
    const image = { image: { assetId: '00000000-0000-4000-8000-0000000a0001', alt: 'A lamp' } }
    const page = open(publish(grid('g', block('Image', 'sized', { ...image, ...TALL }), text('b'))))
    expect(page.style('#sized', 'display', 'flex-direction')).toBe('flex | column')
    expect(side(page, '#sized')).toBe(0)
    expect(page.style('#sized', 'grid-column', 'grid-row')).toBe('span 2 | span 2')
  })

  it('a sized form fills the section that publishing puts around it', () => {
    const page = open(publish(grid('g', block('ContactForm', 'form', TALL), text('b'))))
    expect(page.at('.grid-items > .inquiry-anchor > #form').matches('[data-place="2x2"]')).toBe(true)
    expect(page.style('.grid-items > .inquiry-anchor', 'grid-column', 'grid-row', 'display', 'flex-direction')).toBe('span 2 | span 2 | flex | column')
    expect(page.style('#form', 'flex-grow')).toBe('1')
    expect(page.style('#form', 'display')).toBe('block')
  })
})

// Every block whose root tag is the `.container` with its 16 px at the sides. None of these roots draws a box of its own
// (no background, no side border; the cookie notice has a line above it), so none is excluded. ProductGallery and
// FactoryGallery draw nothing without pictures; the Chromium script has them. Heading, Button, Icon and TextRow are
// `.container` too and have no side padding in any grid.
const ROOT_IS_CONTAINER = [
  'AboutStory', 'AiDisclosureBadge', 'ArticleBody', 'Breadcrumb', 'CategoryGrid', 'ChatLauncher', 'ComparisonTable', 'CookieNotice', 'DataTable',
  'DownloadList', 'Image', 'LegalDocument', 'OemProcess', 'ProductGrid', 'RelatedProducts', 'StaticMap', 'Video',
] // biome-ignore format: a list of names
const PADDED = '.grid-items > .container:not(.block-atom)'

describe('3: in a grid with a sized item everything starts at the edge of its column', () => {
  const items = (prefix: string, extra: Record<string, unknown> = {}) => ROOT_IS_CONTAINER.map((type) => own(type, `${prefix}-${type}`, extra))
  const sides = (page: ReturnType<typeof open>, prefix: string) => Object.fromEntries(ROOT_IS_CONTAINER.map((type) => [type, side(page, `#${prefix}-${type}`)]))
  const each = (px: number) => Object.fromEntries(ROOT_IS_CONTAINER.map((type) => [type, px]))

  it('the list is every such block that draws something', () => {
    const all = renderer.fullBlockRegistry.types().filter((type) => type !== 'Grid')
    const { win } = open(
      publish(grid('g', ...all.slice(0, 33).map((type) => own(type, `x-${type}`))), grid('h', ...all.slice(33).map((type) => own(type, `x-${type}`)))),
    )
    expect([...win.document.querySelectorAll(PADDED)].map((el) => el.id.slice(2)).sort()).toEqual(ROOT_IS_CONTAINER)
  })

  it('items without a size of their own', () => {
    expect(sides(open(publish(grid('g', text('a', WIDE), ...items('i')))), 'i')).toEqual(each(0))
  })

  it('items with one', () => {
    expect(sides(open(publish(grid('g', ...items('i', WIDE)))), 'i')).toEqual(each(0))
  })

  it('also when the only sized item is a form in the section around it', () => {
    const page = open(publish(grid('g', block('ContactForm', 'form', WIDE), ...items('i'))))
    expect(page.at('.inquiry-anchor > #form').matches('[data-place]')).toBe(true)
    expect(sides(page, 'i')).toEqual(each(0))
  })

  it('a grid without a sized item keeps its 16 px, also beside or inside a grid that has one', () => {
    const page = open(
      publish(grid('sized', text('a', WIDE), grid('inner', ...items('in')), block('Section', 's', { children: items('sec') })), grid('g', ...items('i'))),
    )
    for (const prefix of ['i', 'in', 'sec']) expect(sides(page, prefix), prefix).toEqual(each(16))
  })

  it('a phone keeps what a grid without a sized item has there', () => {
    const plain = sides(open(publish(grid('g', ...items('i'))), 390), 'i')
    for (const px of Object.values(plain)) expect(px).toBeGreaterThan(8)
    expect(sides(open(publish(grid('g', text('a', WIDE), ...items('i'))), 390), 'i')).toEqual(plain)
    expect(sides(open(publish(grid('g', ...items('i', WIDE))), 390), 'i')).toEqual(plain)
  })

  it('a grid without a sized item has the markup it had', () => {
    const { html } = publish(grid('g', block('Image', 'i'), block('CookieNotice', 'c'), block('Divider', 'd')))
    const tag = (id: string) => new RegExp(`<[a-z]+ id="${id}"[^>]*>`).exec(html)?.[0]
    expect(['g', 'i', 'c', 'd'].map(tag)).toEqual([
      '<section id="g" class="block-grid cols-3" data-gap="md">',
      '<figure id="i" class="block-image container" data-motion-preset="fade-up">',
      '<aside id="c" class="block-cookie-notice container">',
      '<div id="d" class="block-divider">',
    ])
    expect(html).toMatch(/<div class="grid-items"><figure id="i"/)
  })
})

describe('7: happy-dom reads the selectors of sized items', () => {
  // no unsized form here: happy-dom checks only the first step of `:has(> a > b)`
  const PAGE = `<div class="grid-items" id="own"><div data-place="2x1"></div></div>
    <div class="grid-items" id="form"><section class="inquiry-anchor"><div data-place="1x2"></div></section></div>
    <div class="grid-items" id="none"><div></div></div>`
  const open7 = () => {
    const win = new Window()
    win.document.write(`<!doctype html><html><body>${PAGE}</body></html>`)
    return win.document
  }
  const selectors = (css: string) =>
    [...css.replace(/@media[^{]*\{/g, '').matchAll(/([^{}]+)\{[^{}]*\}/g)]
      .map((rule) => (rule[1] ?? '').trim())
      .filter((selector) => selector.includes('data-place') && !selector.includes('data-place-on'))
  const refused = (all: string[]) => {
    const doc = open7()
    return all.filter((selector) => {
      try {
        doc.querySelector(selector)
        return false
      } catch {
        return true
      }
    })
  }
  const { css } = publish(grid('g', text('a', WIDE)))

  it('takes every one of them, in the sheet of the site and from the shared builder', () => {
    const built = selectors(
      gridPlaceCss({ sized: '.grid-items:has(> [data-place])', cell: (mark) => [`.grid-items > ${mark}`], block: ['.grid-items > [data-place]'] }).join('\n'),
    )
    expect(built.length).toBeGreaterThanOrEqual(8)
    expect(refused(built)).toEqual([])
    expect(selectors(css).length).toBeGreaterThanOrEqual(8)
    expect(refused(selectors(css))).toEqual([])
  })

  it('finds the grid with a sized item, its own or in the section around a form, and no other', () => {
    const rows = [...css.matchAll(/([^{}]+)\{[^{}]*grid-auto-rows[^{}]*\}/g)]
      .map((rule) => (rule[1] ?? '').trim())
      .filter((selector) => selector.includes('data-place'))
    expect(rows).toHaveLength(1)
    expect([...open7().querySelectorAll(rows[0] ?? '')].map((el) => el.id)).toEqual(['own', 'form'])
  })
})
