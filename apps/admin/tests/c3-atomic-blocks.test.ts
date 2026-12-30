// Atomic blocks (heading, button, icon, text row): the merchant drops them into any container in any mix, edits every
// field, and the published page shows exactly that. Written from the target behaviour, not from the implementation.
import { type FactRecord, factRef } from '@platform/core'
import { type CompileInput, compileStaticSiteRelease } from '@platform/renderer/compiler'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { exampleMarks, withoutUnfilledExamples } from '@platform/renderer/unfilled-examples'
import { ICONS, type PageData } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { validateCanvasTransition } from '../src/editor/dnd-guards.ts'
import { buildPuckConfig } from '../src/editor/puck-config.ts'
import { fromPuckData, toPuckData } from '../src/editor/puck-data.ts'

type Props = Record<string, unknown>
type Block = PageData['content'][number]

const ATOMS = ['Heading', 'Button', 'Icon', 'TextRow']
const ALIGN = ['start', 'center', 'end']
const FACT_ID = '11111111-1111-4111-8111-111111111111'
const FACT: FactRecord = {
  id: FACT_ID,
  subjectType: 'COMPANY',
  subjectId: null,
  attributeKey: 'housing_note',
  value: { t: 'text', text: 'Aluminium housing' },
  status: 'CONFIRMED',
  riskLevel: 'LOW',
  validUntil: null,
}

const block = (type: string, id: string, extra: Props = {}) => {
  const def = FULL_BLOCK_REGISTRY.get(type)
  if (!def) throw new Error(`missing block ${type}`)
  return { type, props: { ...structuredClone(def.defaults as Props), ...extra, id } } as unknown as Block
}
const page = (content: Block[]): PageData => ({ root: { props: { title: 'Home' } }, content })
/** One of each, with the merchant's own words */
const mix = (prefix: string): Block[] => [
  block('Heading', `${prefix}-heading`, { text: 'Alpha' }),
  block('TextRow', `${prefix}-text`, { text: 'Bravo' }),
  block('Icon', `${prefix}-icon`),
  block('Button', `${prefix}-button`, { action: { label: 'Delta', link: { kind: 'inquiry' } } }),
]
/** The blocks inside `levels` sections, one in the other */
const nested = (levels: number, children: Block[]): Block[] =>
  levels === 0 ? children : [block('Section', `level-${levels}`, { children: nested(levels - 1, children) })]

/** Publishes the demo site with these blocks as its home page */
function publish(content: Block[], locale: 'en' | 'zh-CN' = 'en') {
  const demo = buildDemoCompileInput()
  const pages = demo.site.pages.map((p) => (p.type === 'HOME' ? { ...p, document: { schemaVersion: 1, locales: { [locale]: page(content) } } } : p))
  const settings = { ...demo.site.settings, defaultLocale: locale, locales: [locale] }
  const input: CompileInput = { ...demo, site: { settings, pages }, confirmedFacts: new Map([[FACT_ID, FACT]]) }
  const release = compileStaticSiteRelease(input, FULL_BLOCK_REGISTRY)
  const text = (path: string) => release.files[path]?.content ?? ''
  const main = /<main[^>]*>([\s\S]*)<\/main>/.exec(text('index.html'))?.[1] ?? ''
  return { main, css: text(release.hashedCssPath), search: text(`search-index.${locale}.json`), pages }
}
const svgs = (html: string) => html.match(/<svg\b[^>]*>[\s\S]*?<\/svg>/g) ?? []
const classes = (html: string) => new Set([...html.matchAll(/\sclass="([^"]*)"/g)].flatMap((m) => (m[1] ?? '').split(/\s+/)))
/** The attributes of the only button link on the page */
function link(html: string): Map<string, string> {
  const found = [...html.matchAll(/<a\b([^>]*)>/g)].map((m) => new Map([...(m[1] ?? '').matchAll(/([\w-]+)="([^"]*)"/g)].map((a) => [a[1] ?? '', a[2] ?? ''])))
  expect(found).toHaveLength(1)
  return found[0] ?? new Map()
}

describe('the four blocks', () => {
  it.each([
    ['Heading', 'Heading', '标题', { text: 'Heading', level: 'h2', align: 'start' }],
    ['Button', 'Button', '按钮', { action: { label: 'Contact us', link: { kind: 'inquiry' } }, style: 'primary', align: 'start' }],
    ['Icon', 'Icon', '图标', { icon: 'badge-check', size: 'md', align: 'start' }],
    ['TextRow', 'Text row', '文本行', { text: 'Text', icon: 'none', align: 'start' }],
  ])('%s is a content leaf with its starting values', (type, en, zh, defaults) => {
    const def = FULL_BLOCK_REGISTRY.get(type)
    expect(def).toMatchObject({ version: 1, group: 'content', label: { en, 'zh-CN': zh } })
    expect(def?.defaults).toEqual(defaults)
    expect(def?.slots ?? []).toEqual([])
    expect(fromPuckData(page([block(type, 'a')]), FULL_BLOCK_REGISTRY).ok).toBe(true)
  })

  const refused: [string, Props][] = [
    ['Heading', { level: 'h1' }],
    ['Heading', { text: '' }],
    ['Heading', { text: 'a'.repeat(121) }],
    ['Heading', { text: 'Our <b>lamps</b>' }],
    ['Heading', { align: 'justify' }],
    ['Button', { style: 'danger' }],
    ['Button', { action: { label: 'Go', link: { kind: 'url', href: 'javascript:alert(1)' } } }],
    ['Button', { action: { label: '<i>Go</i>', link: { kind: 'inquiry' } } }],
    ['Icon', { icon: 'no-such-icon' }],
    ['Icon', { icon: 'none' }],
    ['Icon', { size: 'xl' }],
    ['TextRow', { text: '' }],
    ['TextRow', { text: 'a'.repeat(301) }],
    ['TextRow', { text: '<script>alert(1)</script>' }],
    ['TextRow', { text: { $fact: 'not-a-uuid' } }],
    ['TextRow', { icon: 'no-such-icon' }],
  ]
  it.each(refused)('%s refuses %j', (type, extra) => {
    expect(fromPuckData(page([block(type, 'a', extra)]), FULL_BLOCK_REGISTRY).ok).toBe(false)
  })

  const accepted: [string, Props][] = [
    ['Heading', { text: 'a'.repeat(120), level: 'h4', align: 'end' }],
    ['TextRow', { text: 'a'.repeat(300), icon: 'truck' }],
    ['TextRow', { text: factRef(FACT_ID) }],
  ]
  it.each(accepted)('%s accepts %j', (type, extra) => {
    expect(fromPuckData(page([block(type, 'a', extra)]), FULL_BLOCK_REGISTRY).ok).toBe(true)
  })
})

describe('the published page', () => {
  it.each(['h2', 'h3', 'h4'])('shows a heading as %s, escaped, under its own id', (level) => {
    const { main } = publish([block('Heading', 'my-heading', { text: 'Lamps & drivers <3 W', level })])
    const headings = [...main.matchAll(/<(h[1-6])\b[^>]*>([\s\S]*?)<\/\1>/g)].map((m) => [m[1], m[2]?.trim()])
    expect(headings).toEqual([[level, 'Lamps &amp; drivers &lt;3 W']])
    expect(main.match(/\sid="my-heading"/g)).toHaveLength(1)
  })

  it.each(['primary', 'secondary', 'accent'])('shows a %s button that leads to the inquiry form', (style) => {
    const { main } = publish([block('Button', 'b', { style, action: { label: 'Ask & order', link: { kind: 'inquiry' } } })])
    const a = link(main)
    expect((a.get('class') ?? '').split(/\s+/)).toEqual(expect.arrayContaining(['btn', `btn-${style}`]))
    expect((a.get('class') ?? '').match(/btn-(primary|secondary|accent)/g)).toHaveLength(1)
    expect(a.get('href')).toBe('#inquiry')
    expect(a.has('target')).toBe(false)
    expect(main).toMatch(/<a\b[^>]*>\s*Ask &amp; order\s*<\/a>/)
  })

  it('opens an outside link in a new tab only when asked, and finds a page by its id', () => {
    const to = (target: Props) => link(publish([block('Button', 'b', { action: { label: 'Go', link: target } })]).main)
    const outside = to({ kind: 'url', href: 'https://example.com/catalog', newTab: true })
    expect([outside.get('href'), outside.get('target'), outside.get('rel')]).toEqual(['https://example.com/catalog', '_blank', 'noopener noreferrer'])
    expect(to({ kind: 'url', href: 'https://example.com/catalog' }).has('target')).toBe(false)
    const contact = buildDemoCompileInput().site.pages.find((p) => p.type === 'CONTACT')
    expect(to({ kind: 'page', pageId: contact?.id }).get('href')).toBe('/contact')
  })

  it('draws every icon on offer inline, each its own picture, hidden from screen readers', () => {
    const drawn = svgs(publish(ICONS.map((icon) => block('Icon', `icon-${icon}`, { icon }))).main)
    expect(drawn).toHaveLength(ICONS.length)
    for (const [i, svg] of drawn.entries()) {
      expect(svg, ICONS[i]).toMatch(/^<svg\b[^>]*\saria-hidden="true"/)
      expect(svg, ICONS[i]).toMatch(/<(path|circle|rect|line|polyline|polygon|ellipse)\b/)
      expect(svg.replace(/\sxmlns(:\w+)?="[^"]*"/g, ''), ICONS[i]).not.toMatch(/<(use|image|script|foreignObject)\b|href=|src=|url\(|https?:/i)
    }
    expect(new Set(drawn.map((svg) => svg.replace(/^<svg\b[^>]*>/, ''))).size).toBe(ICONS.length)
  })

  it('shows a text row, with an icon only when one is chosen, and the value of a confirmed fact', () => {
    const plain = publish([block('TextRow', 't', { text: 'Ships in 15 days & insured' })]).main
    expect(plain).toContain('Ships in 15 days &amp; insured')
    expect(svgs(plain)).toEqual([])
    const withIcon = publish([block('TextRow', 't', { text: factRef(FACT_ID), icon: 'truck' })]).main
    expect(withIcon).toContain('Aluminium housing')
    expect(svgs(withIcon)).toHaveLength(1)
  })

  it.each(ATOMS)('%s: centre and end are different looks with a text-align rule in the site styles', (type) => {
    const own = type === 'Heading' || type === 'TextRow' ? { text: 'Our own words' } : {}
    const [start, center, end] = ALIGN.map((align) => publish([block(type, 'a', { ...own, align })]))
    if (!start || !center || !end) throw new Error('three pages expected')
    for (const [side, other, value] of [
      [center, end, 'center'],
      [end, center, 'end'],
    ] as const) {
      const before = new Set([...classes(start.main), ...classes(other.main)])
      const added = [...classes(side.main)].filter((name) => !before.has(name))
      const rules = [...side.css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => added.some((name) => new RegExp(`\\.${name}(?![\\w-])`).test(m[1] ?? '')))
      expect(rules.some((m) => new RegExp(`text-align:\\s*${value}\\b`).test(m[2] ?? ''))).toBe(true)
    }
  })
})

describe('combinations inside a container', () => {
  const containers: [string, (blocks: (slot: string) => Block[]) => Block, number][] = [
    ['Section', (blocks) => block('Section', 'box', { children: blocks('a') }), 1],
    ['Columns', (blocks) => block('Columns', 'box', { ratio: '1:1:1', first: blocks('a'), second: blocks('b'), third: blocks('c') }), 3],
    ['Grid', (blocks) => block('Grid', 'box', { items: blocks('a') }), 1],
  ]
  it.each(containers)('%s shows the four in the order the merchant gave them, with no script and no repeated id', (_name, build, slots) => {
    const order = (html: string) => html.match(/Alpha|Bravo|<svg|Delta/g)
    const once = ['Alpha', 'Bravo', '<svg', 'Delta']
    const asGiven = publish([build(mix)]).main
    expect(order(asGiven)).toEqual(Array.from({ length: slots }, () => once).flat())
    const reversed = publish([build((slot) => mix(slot).reverse())]).main
    expect(order(reversed)).toEqual(Array.from({ length: slots }, () => [...once].reverse()).flat())
    const twice = publish([build((slot) => [...mix(slot), ...mix(`${slot}2`)])]).main
    expect(order(twice)).toHaveLength(slots * 8)
    expect(twice).not.toMatch(/<script\b/i)
    const ids = [...twice.matchAll(/\sid="([^"]*)"/g)].map((m) => m[1])
    expect(ids).toEqual([...new Set(ids)])
  })

  it('puts the words of a nested heading and text row into the site search, not the icon name', () => {
    const { search, pages } = publish([
      block('Section', 's', {
        children: [block('Heading', 'h', { text: 'Ceiling lamps' }), block('TextRow', 't', { text: factRef(FACT_ID), icon: 'truck' })],
      }),
    ])
    const docs = JSON.parse(search) as { id: string; excerpt: string }[]
    const home = pages.find((p) => p.type === 'HOME')
    expect(docs.find((doc) => doc.id === `en:${home?.id}`)?.excerpt).toBe('Ceiling lamps Aluminium housing')
  })

  it('leaves out the example heading and text but keeps the button and icon beside them', () => {
    const untouched: [string, Props][] = [
      ['Heading', {}],
      ['Heading', { level: 'h4', align: 'end' }],
      ['TextRow', {}],
      ['TextRow', { icon: 'truck', align: 'center' }],
    ]
    for (const [type, extra] of untouched) {
      const data = page([block(type, 'a', extra)])
      expect(withoutUnfilledExamples(data, 'en').content, `${type} ${JSON.stringify(extra)}`).toEqual([])
      expect(exampleMarks(data, 'en')).toMatchObject([{ id: 'a', type, left: true }])
    }
    const kept = page([...mix('own'), block('TextRow', 'fact', { text: factRef(FACT_ID) }), block('Button', 'button'), block('Icon', 'icon')])
    expect(withoutUnfilledExamples(kept, 'en').content.map((b) => b.props.id)).toEqual(kept.content.map((b) => b.props.id))
    expect(exampleMarks(kept, 'en')).toEqual([])
    const section = block('Section', 's', { children: ATOMS.map((type) => block(type, `new-${type}`)) })
    const children = withoutUnfilledExamples(page([section]), 'en').content[0]?.props.children as Block[]
    expect(children.map((b) => b.type)).toEqual(['Button', 'Icon'])
  })

  it('says the starting button label in Chinese on a Chinese page, and leaves a rewritten one alone', () => {
    const own = block('Button', 'own', { action: { label: 'Contact sales', link: { kind: 'inquiry' } } })
    const { main } = publish([block('Section', 's', { children: [block('Button', 'new'), own] })], 'zh-CN')
    expect([...main.matchAll(/<a\b[^>]*>([^<]*)<\/a>/g)].map((m) => m[1]?.trim())).toEqual(['联系我们', 'Contact sales'])
  })
})

describe('the editor', () => {
  type Field = { type: string; label?: string; editorKind?: string; options?: { value: unknown }[] }
  const LEVEL = ['h2', 'h3', 'h4']
  const CHOICES: Record<string, Record<string, string[]>> = {
    Heading: { level: LEVEL, align: ALIGN },
    Button: { style: ['primary', 'secondary', 'accent'], align: ALIGN },
    Icon: { icon: [...ICONS], size: ['sm', 'md', 'lg'], align: ALIGN },
    TextRow: { icon: ['none', ...ICONS], align: ALIGN },
  }
  it.each(['en', 'zh-CN'] as const)('offers the four under content in %s, with every field editable and named', (locale) => {
    const config = buildPuckConfig(FULL_BLOCK_REGISTRY, { locale })
    const categories = config.categories as Record<string, { components?: string[] }>
    expect(categories.content?.components).toEqual(expect.arrayContaining(ATOMS))
    for (const type of ATOMS) {
      expect(config.components[type]?.label).toBe(FULL_BLOCK_REGISTRY.get(type)?.label[locale])
      // the settings every block shares (its own style, its behaviour per device) are not this block's fields
      const { _style, _devices, ...fields } = config.components[type]?.fields as unknown as Record<string, Field>
      expect(Object.keys(fields).sort()).toEqual(Object.keys(FULL_BLOCK_REGISTRY.get(type)?.defaults ?? {}).sort())
      for (const [key, field] of Object.entries(fields)) {
        const name = `${type}.${key}`
        const choices = CHOICES[type]?.[key]
        if (choices) {
          expect(field.type, name).toBe('select')
          expect((field.options ?? []).map((o) => String(o.value)).sort(), name).toEqual([...choices].sort())
        } else if (key === 'action') expect(field.editorKind, name).toBe('button')
        else expect(['text', 'textarea'], name).toContain(field.type)
        if (locale === 'zh-CN') expect(field.label, name).toMatch(/[\u4e00-\u9fff]/)
      }
    }
  })

  it('saves and reopens a section that holds all four without changing it', () => {
    const saved = page([block('Section', 's', { children: [...mix('a'), block('TextRow', 'fact', { text: factRef(FACT_ID), icon: 'ship' })] })])
    expect(fromPuckData(toPuckData(saved), FULL_BLOCK_REGISTRY)).toEqual({ ok: true, page: saved })
  })

  it('lets them drop into a section, into columns inside it and at the fourth level, but not a fifth', () => {
    const before = page([block('Section', 's')])
    const drop = (content: Block[]) => validateCanvasTransition(before, page(content), FULL_BLOCK_REGISTRY)
    const columns = block('Columns', 'c', { first: mix('a'), second: mix('b') })
    expect(drop([block('Section', 's', { children: mix('a') })])).toMatchObject({ ok: true, metrics: { maxDepth: 2, totalBlocks: 5 } })
    expect(drop([block('Section', 's', { children: [columns] })])).toMatchObject({ ok: true, metrics: { maxDepth: 3, totalBlocks: 10 } })
    expect(drop(nested(3, mix('a')))).toMatchObject({ ok: true, metrics: { maxDepth: 4, totalBlocks: 7 } })
    expect(drop(nested(4, mix('a')))).toMatchObject({ ok: false, reason: 'max_depth' })
  })
})
