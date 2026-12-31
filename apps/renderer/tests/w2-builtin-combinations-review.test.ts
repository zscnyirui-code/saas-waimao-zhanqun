// Findings of the review of the ready-made combinations, on the page buyers get: what a combination puts on a page lines up
// with the rest of it. A section brings a container of its own; a lone button does not always, and then starts at the edge
// of the screen while everything above it starts at the edge of the text.
import { pageDocumentSchema } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { BUILTIN_COMBINATIONS } from '../src/builtin-combinations.ts'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { FULL_BLOCK_REGISTRY } from '../src/extended-blocks.ts'
import { createStaticSiteRenderer } from '../src/index.ts'

type Props = Record<string, unknown>
interface Part {
  type: string
  variant?: string | undefined
  props?: Props | undefined
}
interface Element {
  tag: string
  classes: string[]
  /** no container is around this element, and it is none itself */
  loose: boolean
}

const isPart = (value: unknown): value is Part => typeof (value as Part | null)?.type === 'string' && typeof (value as Part).props === 'object'

/** A section as a page stores it, those inside it too, with the block's own content where the combination names none */
function stored({ type, variant, props }: Part, id: string): { type: string; props: Props & { id: string; _v: number } } {
  const def = FULL_BLOCK_REGISTRY.get(type)
  if (!def) throw new Error(`no such section: ${type}`)
  const own = { ...structuredClone(def.defaults as Props), ...props, ...(variant ? { _variant: variant } : {}) }
  const inner = Object.entries(own).map(([key, value]) => [
    key,
    Array.isArray(value) ? value.map((item, n) => (isPart(item) ? stored(item, `${id}-${key}-${n}`) : item)) : value,
  ])
  return { type, props: { ...Object.fromEntries(inner), id, _v: def.version } }
}

/** The English home page with only these sections on it, as published */
function published(parts: readonly Part[]): string {
  const input = buildDemoCompileInput()
  const pages = input.site.pages.map((page) => {
    if (page.type !== 'HOME') return page
    const document = pageDocumentSchema.parse(page.document)
    if (!document.locales.en) throw new Error('the demo site has no English home page')
    document.locales.en.content = parts.map((part, n) => stored(part, `part-${n}`)) as typeof document.locales.en.content
    return { ...page, document }
  })
  const settings = { ...input.site.settings, contact: { ...input.site.settings.contact, whatsapp: '+12025550128' } }
  const html = createStaticSiteRenderer().compileStaticSiteRelease({ ...input, site: { settings, pages } }).files['index.html']?.content
  return String(html)
}

/** These set the width of the page's text themselves (storefront-css.ts), as `.container` does */
const OWN_WIDTH = ['container', 'block-columns', 'block-grid', 'block-spacer']
const VOID = new Set(['img', 'input', 'br', 'hr', 'source', 'meta', 'link', 'track', 'wbr', 'col', 'area', 'embed'])

/** Every element inside <main>, in order */
function elementsOf(html: string): Element[] {
  const main = /<main\b[^>]*>([\s\S]*)<\/main>/.exec(html)?.[1]
  if (main === undefined) throw new Error('the page has no <main>')
  const open: Element[] = []
  const found: Element[] = []
  for (const [, closing, name, attributes = '', selfClosing] of main.matchAll(/<(\/?)([a-z][a-z0-9-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/gi)) {
    const tag = String(name).toLowerCase()
    if (closing) {
      expect(open.pop()?.tag, 'the markup is well formed').toBe(tag)
      continue
    }
    const classes = (/\bclass="([^"]*)"/.exec(attributes)?.[1] ?? '').split(/\s+/).filter(Boolean)
    const loose = !classes.some((value) => OWN_WIDTH.includes(value)) && (open.at(-1)?.loose ?? true)
    const element = { tag, classes, loose }
    found.push(element)
    if (!selfClosing && !VOID.has(tag)) open.push(element)
  }
  expect(open, 'the markup is well formed').toEqual([])
  return found
}
/** What a buyer reads or presses that starts at the edge of the screen. Pictures may: they are drawn behind the text. */
const looseIn = (html: string): string[] =>
  elementsOf(html)
    .filter(({ tag, loose }) => loose && /^(a|button|h[1-6]|p|ul|ol|dl|table|form|input|textarea|hr|svg)$/.test(tag))
    .map(({ tag, classes }) => [tag, ...classes].join('.'))

describe('the measure', () => {
  it.each(['WhatsAppButton', 'Divider', 'Button'])('takes a %s inside an area for one in line', (type) => {
    const html = published([{ type: 'Section', props: { children: [{ type, props: {} }] } }])
    expect(elementsOf(html).length).toBeGreaterThan(2)
    expect(looseIn(html)).toEqual([])
  })

  it('tells what is inside a container from what is not', () => {
    const page = '<main><div class="block-whatsapp"><a class="btn">x</a></div><section><div class="container"><a>y</a><hr></div></section><hr></main>'
    expect(looseIn(page)).toEqual(['a.btn', 'hr'])
  })
})

describe('a combination on the published page', () => {
  it.each(BUILTIN_COMBINATIONS.map(({ id, blocks }) => [id, blocks] as const))('lines up with the page: %s', (_id, blocks) => {
    // A section with nothing to show without the library's samples is left out of the page; the admin's test of the same
    // name draws every section with them.
    expect(looseIn(published(blocks))).toEqual([])
  })

  type Named = Pick<(typeof BUILTIN_COMBINATIONS)[number], 'id' | 'name' | 'blocks'>
  const speaksOfIt = ({ name }: Named) => Object.values(name).some((words) => /whats\s*app/i.test(words))
  /** The names that promise WhatsApp where a buyer finds no link to it, in line with the page */
  const broken = (combinations: readonly Named[]) =>
    combinations.filter(speaksOfIt).filter(({ blocks }) => {
      const html = published(blocks)
      return !html.includes('href="https://wa.me/12025550128') || looseIn(html).length > 0
    })

  it('shows a WhatsApp link where its name speaks of WhatsApp, in any language', () => {
    expect(BUILTIN_COMBINATIONS).toHaveLength(24)
    expect(broken(BUILTIN_COMBINATIONS).map(({ id }) => id)).toEqual([])
    // and the check does find one that breaks its word, in one language only too
    const name = { en: 'A form', 'zh-CN': '表单和 WhatsApp', 'zh-TW': '表單' }
    const area = { type: 'Section', props: { children: [{ type: 'WhatsAppButton', props: {} }] } }
    const made = [
      { id: 'without', name, blocks: [{ type: 'InquiryForm' }] },
      { id: 'loose', name, blocks: [{ type: 'WhatsAppButton' }] },
      { id: 'kept', name, blocks: [area] },
      { id: 'not-promised', name: { ...name, 'zh-CN': '表单' }, blocks: [{ type: 'InquiryForm' }] },
    ]
    expect(broken(made).map(({ id }) => id)).toEqual(['without', 'loose'])
  })
})
