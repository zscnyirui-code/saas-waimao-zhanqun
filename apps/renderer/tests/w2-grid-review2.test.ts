// Sized items of a Grid on the published page, second review: a block that draws a visible box keeps the room inside it (1),
// and a browser that does not know `:has()` still sizes the items (2). Which blocks draw a box is read from the stylesheet,
// for every look of every block, so a new one needs no line here. Boxes themselves are measured in Chromium, not here.
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { type BlockRenderContext, renderBlockList } from '../src/block-html.ts'
import { ALL_BUILTIN_THEMES } from '../src/builtin-themes.ts'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { FULL_BLOCK_REGISTRY } from '../src/extended-blocks.ts'
import { buildEditorCss, buildThemeCss, CHAT_LAUNCHER_CSS } from '../src/storefront-css.ts'

interface El {
  readonly className: string
  readonly firstElementChild: El | null
  readonly children: Iterable<El>
  readonly childNodes: Iterable<{ readonly nodeType: number; readonly textContent: string | null }>
  matches(sel: string): boolean
  querySelector(sel: string): El | null
}
interface Win {
  readonly document: { write(html: string): void; querySelector(sel: string): El | null; querySelectorAll(sel: string): Iterable<El> }
  getComputedStyle(el: El): { getPropertyValue(name: string): string }
}
const { Window } = createRequire(import.meta.resolve('vitest'))('happy-dom') as { Window: new (opts?: Record<string, unknown>) => Win }

const theme = ALL_BUILTIN_THEMES[0] as (typeof ALL_BUILTIN_THEMES)[number]
const SITE_CSS = [buildThemeCss(theme, buildDemoCompileInput().site.settings), ...CHAT_LAUNCHER_CSS].join('\n')

interface Rule {
  readonly media: string
  readonly selector: string
  readonly body: string
}
function rulesOf(css: string, media = ''): Rule[] {
  const rules: Rule[] = []
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  for (let at = 0; ; ) {
    const from = text.indexOf('{', at)
    if (from < 0) return rules
    let to = from + 1
    for (let depth = 1; depth > 0 && to < text.length; to++) depth += text[to] === '{' ? 1 : text[to] === '}' ? -1 : 0
    const selector = text.slice(at, from).trim()
    const body = text.slice(from + 1, to - 1).trim()
    if (/^@(?:media|supports|layer)/.test(selector)) rules.push(...rulesOf(body, `${media} ${selector}`.trim()))
    else if (!selector.startsWith('@')) rules.push({ media, selector, body })
    at = to
  }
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
/** Room at the sides under one name, whichever way it is written: happy-dom keeps `padding` and `padding-inline` apart */
const sides = (body: string) =>
  body.replace(/(^|;)\s*padding(-inline(?:-start|-end)?)?\s*:\s*([^;]+)/g, (_, start: string, which: string | undefined, value: string) => {
    const [a = '', b = a, , d = b] = value.trim().split(/\s+(?![^(]*\))/)
    if (which === '-inline-start') return `${start} padding-left: ${a}`
    if (which === '-inline-end') return `${start} padding-right: ${a}`
    return which ? `${start} padding-left: ${a}; padding-right: ${b}` : `${start} padding-left: ${d}; padding-right: ${b}`
  })
const written = (rules: readonly Rule[]) =>
  rules
    .map(({ media, selector, body }) => {
      const rule = `${list(selector).flatMap(flat).join(', ')} { ${sides(body)} }`
      return media ? `${media} { ${rule} }` : rule
    })
    .join('\n')

const ctx = (): BlockRenderContext => ({
  settings: {
    defaultLocale: 'en',
    contact: { email: 'a@example.test' },
    header: { inquiryButton: { enabled: true, label: {} } },
  } as BlockRenderContext['settings'],
  locale: 'en',
  pagesById: new Map(),
  assets: new Map(),
  pictureUrl: () => 'data:,',
  publicProductsById: new Map(),
  productSpecRows: () => [],
  certificateNames: () => ['Certificate A', 'Certificate B'],
  siteInquiryHref: () => '#',
  attachmentCopy: {} as BlockRenderContext['attachmentCopy'],
  basketAddLabel: '',
  chatCopy: { dialogTitle: 'Chat', welcomeMessage: 'Ask us.', launcherLabel: 'Start chat' },
  theme,
  canonicalUrl: '',
  hasPageInquiryForm: false,
  keepInquiryAnchor: true,
  inquiryAnchorAssigned: false,
  lcpAssigned: false,
})
type Props = Record<string, unknown>
const image = { assetId: '00000000-0000-4000-8000-0000000a0001', alt: 'A lamp' }
/** What these blocks need before they draw anything */
const CONTENT: Record<string, Props> = {
  ProductGallery: { images: [image] },
  FactoryGallery: { items: [{ image }] },
  CustomerLogos: { items: [{ partnerName: 'Lamps Ltd', logo: image, consentRef: 'c-1' }] },
  Testimonials: { items: [{ quote: 'Good lamps.', authorName: 'A. Buyer', company: 'Lamps Ltd', evidenceRef: 'e-1' }] },
}
const block = (type: string, props: Props = {}) => {
  const def = FULL_BLOCK_REGISTRY.get(type)
  if (!def) throw new Error(`no block ${type}`)
  return { type, props: { ...(structuredClone(def.defaults) as Props), ...CONTENT[type], id: 'it', _v: def.version, ...props } }
}
const WIDE = { _place: { cols: 2 } }
const grid = (...items: ReturnType<typeof block>[]) => renderBlockList([block('Grid', { id: 'g', columns: 3, items })], ctx())

/** Every look a block declares: its variants, and each value of every choice among its settings */
const LOOKS: readonly (readonly [name: string, type: string, props: Props])[] = FULL_BLOCK_REGISTRY.types()
  .filter((type) => type !== 'Grid')
  .flatMap((type) => {
    const def = FULL_BLOCK_REGISTRY.get(type)
    if (!def) return []
    const { properties = {} } = z.toJSONSchema(def.props, { io: 'input', unrepresentable: 'any' })
    const choices = Object.entries(properties).flatMap(([key, one]) =>
      ((one as { enum?: unknown[] }).enum ?? []).map((value) => [`${type} ${key}=${value}`, type, { [key]: value }] as const),
    )
    return [[type, type, {}] as const, ...(def.variants ?? []).map((_variant) => [`${type} ${_variant}`, type, { _variant }] as const), ...choices]
  })

function open(body: string, rules: readonly Rule[]) {
  const win = new Window({
    width: 1024,
    height: 800,
    settings: { disableJavaScriptFileLoading: true, disableCSSFileLoading: true, enableJavaScriptEvaluation: false },
  })
  win.document.write(`<!doctype html><html><head><style>${written(rules)}</style></head><body><main class="site-main">${body}</main></body></html>`)
  return win
}
const px = (value: string) => Number.parseFloat(value || '0') * (value.endsWith('rem') ? 16 : 1)

const room = (win: Win, el: El | null) => (el ? ['padding-left', 'padding-right'].map((name) => px(win.getComputedStyle(el).getPropertyValue(name))) : [])
/** From the edge of a box to what it holds: its own room and the least any of its parts brings, so one part without is enough */
function roomInside(win: Win, box: El | null): number[] {
  if (!box) return []
  const parts = [...box.children].map((part) => room(win, part))
  if ([...box.childNodes].some(({ nodeType, textContent }) => nodeType === 3 && textContent?.trim())) parts.push([0, 0])
  return room(win, box).map((own, side) => own + (parts.length ? Math.min(...parts.map((part) => part[side] ?? 0)) : 0))
}

const BOX = /(?:^|;)\s*(background(?:-color|-image)?|border(?:-left|-right|-inline(?:-start|-end)?)?|box-shadow|outline)\s*:\s*([^;]+)/g
/** The rules of the sheet that draw a box: a ground, a line at the side or around, or a shadow (a line above is none) */
const BOX_RULES = rulesOf(SITE_CSS).flatMap(({ selector, body }) => {
  const drawn = [...body.matchAll(BOX)].filter(([, , value = '']) => !/^(?:none|0|transparent|inherit|unset)\b/.test(value.trim()))
  if (drawn.length === 0) return []
  return list(selector)
    .flatMap(flat)
    .filter((one) => !/::|:(?:hover|focus|active)/.test(one))
})
const drawsBox = (el: El) => BOX_RULES.some((selector) => el.matches(selector))

describe('1: a block that draws a box keeps the room inside it', () => {
  const rules = rulesOf(SITE_CSS)
  /** Each look three times: in a grid without a sized item, beside a sized item, and sized itself */
  const win = open(
    LOOKS.map(([, type, props], n) =>
      [
        ['plain', grid(block(type, props))],
        ['beside', grid(block(type, props), block('Heading', { id: 'h', text: 'Words', ...WIDE }))],
        ['sized', grid(block(type, { ...props, ...WIDE }))],
      ]
        .map(([way, html]) => `<div data-look="${way}-${n}">${html}</div>`)
        .join(''),
    ).join(''),
    rules,
  )
  const item = (way: string, n: number) => win.document.querySelector(`[data-look="${way}-${n}"] .grid-items`)?.firstElementChild ?? null
  const container = (el: El | null) => (el?.matches('.container') ? el : (el?.querySelector(':scope > .container') ?? null))
  const looks = LOOKS.map(([name], n) => {
    const plain = item('plain', n)
    const inner = container(plain)
    return {
      name,
      n,
      root: plain,
      inner,
      own: inner !== null && drawsBox(inner),
      around: plain !== null && plain !== inner && inner !== null && drawsBox(plain),
    }
  })

  it('every look is there to be looked at, and the boxes are found', () => {
    expect(looks.length).toBeGreaterThan(200)
    expect(looks.filter(({ root }) => root === null).map(({ name }) => name)).toEqual([])
    expect(looks.filter(({ own }) => own).map(({ name }) => name)).toContain('Hero boxed')
    expect(looks.filter(({ around }) => around).map(({ name }) => name)).toEqual(
      expect.arrayContaining(['Hero full-bleed', 'Section background=surface', 'Section background=primary', 'Subscribe band']),
    )
  })

  it.each(['beside', 'sized'])('a `.container` that is itself the box has the room it has in any grid, in itself or in its parts (%s)', (way) => {
    const boxes = looks.filter(({ own }) => own)
    const rooms = (which: string) => Object.fromEntries(boxes.map(({ name, n }) => [name, roomInside(win, container(item(which, n)))]))
    const plain = rooms('plain')
    for (const [name, both] of Object.entries(plain)) for (const one of both) expect(one, name).toBeGreaterThanOrEqual(8)
    expect(rooms(way)).toEqual(plain)
  })

  it('words on the edge of a box are found, also when only one part of it, or one side, has no room', () => {
    const panel = (rule: string, html = (drawn: string) => drawn) => {
      const extra = rulesOf(rule)
      const page = open(html(grid(block('FeatureStrip', { look: 'panel', ...WIDE }))), [...rules, ...extra])
      const box = page.document.querySelector('.feature-strip-panel > .container')
      expect(box && drawsBox(box)).toBe(true)
      return roomInside(page, box)
    }
    expect(panel('')).toEqual([24, 24])
    expect(panel('.feature-strip-panel .feature-item { padding: 0; }')).toEqual([0, 0])
    expect(panel('.feature-strip-panel .feature-item:last-child { padding: 0; }')).toEqual([0, 0])
    expect(panel('.feature-strip-panel .feature-item { padding: 1.5rem 0 1.5rem 1.5rem; }')).toEqual([24, 0])
    // words of the box itself, next to parts that do have room
    expect(panel('', (drawn) => drawn.replace(/(<div class="[^"]*grid-strip[^"]*"[^>]*>)/, '$1Words'))).toEqual([0, 0])
  })

  it.each(['beside', 'sized'])('what lies in a root that is the box keeps its distance from the edge (%s)', (way) => {
    const tight = looks.filter(({ around, n }) => {
      const root = item(way, n)
      const [outer, inner] = [room(win, root), room(win, container(root))]
      return around && outer.some((one, side) => one + (inner[side] ?? 0) < 8)
    })
    expect(tight.map(({ name }) => name)).toEqual([])
  })

  it('the room of a block without a box is gone, so the rules above were read', () => {
    for (const name of ['Hero split', 'AboutStory', 'Accordion']) {
      const look = looks.find((one) => one.name === name)
      if (!look) throw new Error(`no look ${name}`)
      expect(room(win, container(item('plain', look.n))), name).toEqual([16, 16])
      for (const way of ['beside', 'sized']) expect(room(win, container(item(way, look.n))), `${name} ${way}`).toEqual([0, 0])
    }
  })
})

describe('2: a browser without `:has()` still sizes the items', () => {
  const SHEETS: [string, string][] = [
    ['the site', SITE_CSS],
    ['the editor', buildEditorCss(theme, undefined, '.canvas')],
  ]
  const SIZES = ['2x1', '3x1', '4x1', '1x2', '1x3', '2x2', '4x3']
  const PAGE = `<div class="block-grid cols-4"><div class="grid-items">${SIZES.map(
    (size) => `<div data-place="${size}" id="own-${size}"></div><section class="inquiry-anchor" id="form-${size}"><div data-place="${size}"></div></section>`,
  ).join('')}</div></div>`
  const spans = (win: Win, id: string) => {
    const found = win.document.querySelector(`#${id}`)
    if (!found) throw new Error(`no ${id}`)
    return ['grid-column', 'grid-row'].map((name) => /span (\d)/.exec(win.getComputedStyle(found).getPropertyValue(name))?.[1] ?? '1').join('x')
  }
  const all = (win: Win, who: string) => SIZES.map((size) => spans(win, `${who}-${size}`))

  it.each(SHEETS)('%s: no list mixes a selector with `:has()` and one without', (_name, css) => {
    // one selector a browser cannot read takes the whole rule with it
    const sizing = rulesOf(css).filter(({ selector, body }) => selector.includes('data-place') && !selector.includes('data-place-on') && body !== '')
    expect(sizing.filter(({ body }) => /grid-(?:column|row)\s*:/.test(body)).length).toBeGreaterThanOrEqual(5)
    const mixed = sizing.filter(({ selector }) => new Set(list(selector).map((one) => one.includes(':has('))).size > 1)
    expect(mixed.map(({ selector }) => selector)).toEqual([])
  })

  it.each(SHEETS)('%s: every size is there for an item and for the section around a form', (_name, css) => {
    const win = open(PAGE, rulesOf(css))
    expect(all(win, 'own')).toEqual(SIZES)
    expect(all(win, 'form')).toEqual(SIZES)
  })

  it.each(SHEETS)('%s: without the rules such a browser drops, an item has its size', (_name, css) => {
    const win = open(
      PAGE,
      rulesOf(css).filter(({ selector }) => !selector.includes(':has(')),
    )
    expect(all(win, 'own')).toEqual(SIZES)
    expect(all(win, 'form')).toEqual(SIZES.map(() => '1x1'))
  })
})
