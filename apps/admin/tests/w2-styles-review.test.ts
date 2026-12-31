// @vitest-environment happy-dom
// The looks away from the plain page: on a coloured section, in a narrow column, under the hand of the AI, in the texts that
// are checked for claims. The colours are worked out by a small cascade over the published markup; the widths are measured in
// Chromium (w2/styles/layout.mjs --part=nested).
import { createHash } from 'node:crypto'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { buildEditorCss } from '@platform/renderer/storefront-css'
import type { PageData } from '@platform/sitespec'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { reviewAiProposal } from '@/editor/ai-edit'
import { extractPageDataVisibleText } from '@/server/marketing-evidence'
import baseline from '../../renderer/tests/w2-styles-baseline.json'
import {
  attributes,
  CASES,
  content,
  draw,
  LOOKS,
  type Locale,
  lookKey,
  publish,
  resolved,
  THEME,
  textOf,
  withLook,
  wordsOf,
} from '../../renderer/tests/w2-styles-fixture'

type Props = Record<string, unknown>

// ---------------------------------------------------------------- the stylesheet, taken apart

interface Rule {
  selector: string
  declarations: [name: string, value: string][]
  /** The @media and @container around it */
  around: string[]
}
/** At the commas that stand in no bracket */
function parts(text: string): string[] {
  const out = ['']
  let deep = 0
  for (const c of text) {
    if (c === '(' || c === '[') deep++
    if (c === ')' || c === ']') deep--
    if (c === ',' && deep === 0) out.push('')
    else out[out.length - 1] += c
  }
  return out.map((part) => part.trim())
}
function parse(css: string, around: string[] = []): Rule[] {
  const out: Rule[] = []
  let rest = css.replace(/\/\*[\s\S]*?\*\//g, '')
  for (let open = rest.indexOf('{'); open >= 0; open = rest.indexOf('{')) {
    let end = open + 1
    for (let deep = 1; deep > 0 && end < rest.length; end++) deep += rest[end] === '{' ? 1 : rest[end] === '}' ? -1 : 0
    const [head, body] = [rest.slice(0, open).trim(), rest.slice(open + 1, end - 1)]
    rest = rest.slice(end)
    if (/^@(media|container|supports|layer)/.test(head)) out.push(...parse(body, [...around, head]))
    else if (!head.startsWith('@')) {
      const declarations = body
        .split(/;(?![^(]*\))/)
        .map((line) => /^\s*([\w-]+)\s*:\s*([\s\S]+?)\s*$/.exec(line))
        .filter((m) => m !== null)
        .map((m) => [m[1], m[2]] as [string, string])
      for (const selector of parts(head)) out.push({ selector, declarations, around })
    }
  }
  return out
}

const SHEET = buildEditorCss(THEME, undefined, '.page')
/** The classes that only another look than the first puts on the page */
const LOOK_CLASSES = new Set(
  CASES.flatMap(([type, look]) => {
    const names = (html: string) => attributes(html, 'class').flatMap((value) => value.split(' '))
    const plain = new Set(names(draw(type, content(type, 'en'))))
    return names(draw(type, withLook(type, content(type, 'en'), look))).filter((name) => !plain.has(name))
  }),
)
/** The rules that came with the looks of the sections (the site's own header and footer are always as wide as the window) */
const LOOK_RULES = (() => {
  const before = new Set([...baseline.rules, ...baseline.chat])
  const added = SHEET.split('\n').filter((rule) => !before.has(createHash('sha256').update(rule).digest('hex').slice(0, 16)))
  return parse(added.join('\n')).filter((rule) => [...rule.selector.matchAll(/\.([\w-]+)/g)].some((m) => LOOK_CLASSES.has(m[1] as string)))
})()
const said = (rule: Rule, declaration: string) => `${rule.around.join(' ')} ${rule.selector} { ${declaration} }`.trim()
const broken = (test: (name: string, value: string, rule: Rule) => boolean): string[] =>
  LOOK_RULES.flatMap((rule) => rule.declarations.filter(([name, value]) => test(name, value, rule)).map(([name, value]) => said(rule, `${name}: ${value}`)))

it('the rules of the looks are found', () => {
  expect(LOOK_CLASSES.size).toBeGreaterThanOrEqual(CASES.length)
  expect(LOOK_RULES.length).toBeGreaterThan(CASES.length)
})

// ---------------------------------------------------------------- colours

describe('a look on a coloured section', () => {
  /** [ids, classes, elements] of a selector */
  function weight(selector: string): [number, number, number] {
    let [a, b, c] = [0, 0, 0]
    let rest = selector.replace(/:where\((?:[^()]|\([^()]*\))*\)/g, '')
    for (
      let m = /:(?:is|not|has)\(((?:[^()]|\((?:[^()]|\([^()]*\))*\))*)\)/.exec(rest);
      m;
      m = /:(?:is|not|has)\(((?:[^()]|\((?:[^()]|\([^()]*\))*\))*)\)/.exec(rest)
    ) {
      const [x, y, z] = parts(m[1] as string)
        .map(weight)
        .sort((p, q) => q[0] - p[0] || q[1] - p[1] || q[2] - p[2])[0] as [number, number, number]
      a += x
      b += y
      c += z
      rest = rest.replace(m[0], '')
    }
    a += rest.match(/#[\w-]+/g)?.length ?? 0
    b += rest.match(/\.[\w-]+|\[[^\]]*\]|(?<!:):(?!:)[\w-]+/g)?.length ?? 0
    c += rest.match(/(?:^|[\s>+~])[a-z][\w-]*|::[\w-]+/g)?.length ?? 0
    return [a, b, c]
  }
  const WANTED = new Set(['color', 'background', 'background-color'])
  const RULES = parse(SHEET)
    .filter(
      (rule) =>
        !rule.selector.includes('::') &&
        !/:(hover|focus|active|focus-visible|focus-within)\b/.test(rule.selector) &&
        !rule.around.some((at) => /print|scripting|max-width/.test(at)),
    )
    .map((rule) => ({
      ...rule,
      declarations: rule.declarations.filter(([name]) => WANTED.has(name) || name.startsWith('--color')),
      weight: weight(rule.selector),
    }))
    .filter((rule) => rule.declarations.length > 0)

  type Paint = [r: number, g: number, b: number, a: number]
  /** The computed values of an element that its colours hang on */
  const styles = new WeakMap<Element, Record<string, string>>()
  function styleOf(element: Element): Record<string, string> {
    const known = styles.get(element)
    if (known) return known
    const parent = element.parentElement ? styleOf(element.parentElement) : { color: '#000000' }
    const own: Record<string, string> = Object.fromEntries(Object.entries(parent).filter(([name]) => name !== 'background'))
    const hits = RULES.map((rule, at) => ({ rule, at })).filter(({ rule }) => element.matches(rule.selector))
    hits.sort((p, q) => p.rule.weight[0] - q.rule.weight[0] || p.rule.weight[1] - q.rule.weight[1] || p.rule.weight[2] - q.rule.weight[2] || p.at - q.at)
    const set: Record<string, string> = {}
    for (const { rule } of hits)
      for (const [name, value] of rule.declarations) set[name === 'background-color' ? 'background' : name] = value.replace(/\s*!important/, '')
    // `color` first: currentColor in the other values is the element's own
    for (const [name, value] of Object.entries(set)) if (name.startsWith('--')) own[name] = value
    if (set.color && set.color !== 'inherit') own.color = set.color
    // a colour is inherited as it was computed, not as it was written
    own.color = `rgba(${paint(own.color as string, own, parent.color as string).join(',')})`
    for (const name of Object.keys(set)) if (name.startsWith('--color')) own[name] = `rgba(${paint(set[name] as string, own, own.color).join(',')})`
    if (set.background) own.background = set.background
    styles.set(element, own)
    return own
  }
  function paint(value: string, vars: Record<string, string>, current: string): Paint {
    const v = value.trim()
    const variable = /^var\((--[\w-]+)(?:\s*,\s*(.+))?\)$/.exec(v)
    if (variable) return paint(vars[variable[1] as string] ?? variable[2] ?? 'transparent', vars, current)
    if (/^currentcolor$/i.test(v)) return paint(current, vars, '#000000')
    if (v === 'inherit') return paint(current, vars, '#000000')
    if (v === 'none' || v === 'transparent') return [0, 0, 0, 0]
    const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v)?.[1]
    if (hex) {
      const long = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex
      return [0, 2, 4].map((i) => Number.parseInt(long.slice(i, i + 2), 16)).concat(1) as Paint
    }
    const rgb = /^rgba?\(([^)]+)\)$/
      .exec(v)?.[1]
      ?.split(/[\s,/]+/)
      .map(Number)
    if (rgb) return [rgb[0] ?? 0, rgb[1] ?? 0, rgb[2] ?? 0, rgb[3] ?? 1]
    const mix = /^color-mix\(in srgb,\s*(.+?)\s+(\d+)%\s*,\s*(.+?)\s*\)$/.exec(v)
    if (mix) {
      const [one, two, share] = [paint(mix[1] as string, vars, current), paint(mix[3] as string, vars, current), Number(mix[2]) / 100]
      const alpha = one[3] * share + two[3] * (1 - share)
      return [...[0, 1, 2].map((i) => ((one[i] as number) * one[3] * share + (two[i] as number) * two[3] * (1 - share)) / (alpha || 1)), alpha] as Paint
    }
    throw new Error(`a colour this test cannot read: ${v}`)
  }
  const over = (top: Paint, under: Paint): Paint => [...[0, 1, 2].map((i) => (top[i] as number) * top[3] + (under[i] as number) * (1 - top[3])), 1] as Paint
  const light = (p: Paint) => {
    const [r, g, b] = p.slice(0, 3).map((n) => (n / 255 <= 0.04045 ? n / 255 / 12.92 : ((n / 255 + 0.055) / 1.055) ** 2.4)) as [number, number, number]
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  function faint(type: string, look: string | undefined, background: string): string[] {
    const props = { ...resolved(look ? withLook(type, content(type, 'en'), look) : content(type, 'en')), id: 'inner' }
    const html = draw('Section', { background, padding: 'normal', width: 'container', children: [{ type, props }] })
    document.body.innerHTML = `<div class="page"><main class="site-main">${html}</main></div>`
    const drawn = [...document.querySelectorAll('.block-section *')]
    expect(drawn.length, `${type} ${look}`).toBeGreaterThan(2)
    return drawn.flatMap((element) => {
      const words = [...element.childNodes]
        .filter((node) => node.nodeType === 3)
        .map((node) => node.textContent?.trim())
        .join(' ')
        .trim()
      if (!words) return []
      const grounds: Paint[] = []
      for (let at: Element | null = element; at; at = at.parentElement) {
        const own = styleOf(at)
        if (own.background) grounds.push(paint(own.background, own, own.color as string))
        if (grounds.at(-1)?.[3] === 1) break
      }
      const ground = grounds.reverse().reduce((under, layer) => over(layer, under), [255, 255, 255, 1] as Paint)
      const own = styleOf(element)
      const [low, high] = [light(over(paint(own.color as string, own, '#000000'), ground)), light(ground)].sort((p, q) => p - q) as [number, number]
      const ratio = (high + 0.05) / (low + 0.05)
      return ratio < 4.5 ? [`${words.slice(0, 40)}: ${ratio.toFixed(2)}`] : []
    })
  }

  it('the cascade of this test is right about what the stylesheet had before', () => {
    // plain words take the colour of the section, a card keeps its own
    for (const background of ['default', 'surface', 'primary']) {
      expect(faint('CtaBanner', undefined, background), background).toEqual([])
      expect(faint('Testimonials', undefined, background), background).toEqual([])
    }
  })

  it('the plain bar of the Header section can be read on every background', () => {
    for (const background of ['default', 'surface', 'primary']) expect(faint('Header', undefined, background), background).toEqual([])
  })

  // the looks of the Header section are looked at in every theme in w2-styles-review2.test.ts
  it.each(CASES.filter(([type]) => type !== 'Header'))('%s %s can be read on every background', (type, look) => {
    for (const background of ['default', 'surface', 'primary']) {
      // the stripes of a plain table have this fault already: it is not laid to the new look
      const known = faint(type, undefined, background)
      expect(
        faint(type, look, background).filter((words) => !known.includes(words)),
        background,
      ).toEqual([])
    }
  })
})

// ---------------------------------------------------------------- layout rules

describe('the rules of the looks', () => {
  it('do not ask how wide the window is before they put things side by side: a section can stand in a narrow column', () => {
    const COLUMNS =
      /^(grid-template(-columns|-areas)?|grid-auto-flow|grid-column.*|columns|column-count|column-width|flex|flex-basis|flex-direction|flex-flow|(max-|min-)?(inline-size|width)|float)$/
    const window = (at: string) => at.startsWith('@media') && /width|inline-size|orientation|aspect-ratio/.test(at)
    // the floating chat card belongs to the window, not to the place it was put
    const found = broken(
      (name, value, rule) =>
        rule.around.some(window) &&
        !rule.selector.includes('chat-launcher-floating') &&
        (COLUMNS.test(name) || (name === 'display' && /grid|flex/.test(value))),
    )
    expect(found).toEqual([])
  })

  it('hide nothing, except the buttons of the carousel where no script can answer them', () => {
    const NOTHING = /^-?0(\.0+)?(px|rem|em|%|vh|dvh|vw)?$/
    const found = broken((name, value, rule) => {
      if (/scripting/.test(rule.around.join()) && /carousel-(controls|prev|next)\b[^\s]*$/.test(rule.selector) && name === 'display') return false
      return (
        (name === 'display' && value === 'none') ||
        (name === 'visibility' && value !== 'visible') ||
        (name === 'content-visibility' && value !== 'visible') ||
        (name === 'opacity' && Number.parseFloat(value) < 1) ||
        name === 'clip' ||
        (name === 'clip-path' && value !== 'none') ||
        (/^(max-)?(height|width|block-size|inline-size)$|^font-size$|^zoom$/.test(name) && NOTHING.test(value)) ||
        (name === 'color' && value === 'transparent') ||
        (name === 'transform' && /scale[XY]?\(\s*0|translate[^)]*-?\d{3,}/.test(value)) ||
        (/^(text-indent|left|right|top|bottom|inset.*|margin.*)$/.test(name) && /-\d{3,}|-\d+(vw|vh|%)/.test(value))
      )
    })
    expect(found).toEqual([])
  })

  it('never turn the order round that a keyboard and a screen reader follow', () => {
    expect(
      broken(
        (name, value) =>
          name === 'order' || /-reverse\b/.test(value) || (name === 'direction' && value === 'rtl') || (name === 'grid-auto-flow' && value.includes('dense')),
      ),
    ).toEqual([])
  })
})

describe('the floating chat card', () => {
  const rules = () => LOOK_RULES.filter((rule) => rule.selector.includes('chat-launcher-floating'))
  const wide = (rule: Rule) => rule.around.some((at) => /^@media[^{]*(min-width|width\s*>=?)/.test(at))
  it('stands in the page on a phone and floats on wider screens only', () => {
    const floats = rules().filter((rule) => rule.declarations.some(([name, value]) => name === 'position' && /fixed|sticky/.test(value)))
    expect(floats.length).toBeGreaterThan(0)
    expect(floats.filter((rule) => !wide(rule)).map((rule) => rule.selector)).toEqual([])
  })
  it('has the page keep room for it at its end', () => {
    // on something that holds the whole page: a page that has the card
    const room = LOOK_RULES.concat(parse(SHEET).filter((rule) => rule.selector.includes('chat-launcher-floating'))).filter(
      (rule) =>
        /:has\([^)]*chat-launcher-floating/.test(rule.selector) &&
        rule.declarations.some(([name, value]) => /^(padding|margin)-(block-end|bottom)$/.test(name) && Number.parseFloat(value.replace(/^calc\(/, '')) > 0),
    )
    expect(room.map((rule) => rule.selector)).not.toEqual([])
  })
})

// ---------------------------------------------------------------- the AI leaves looks alone, and the checks do not read them

const OWN_LOOKS = Object.keys(LOOKS).filter((type) => lookKey(type) === 'look')
const pageWith = (type: string, props: Props) =>
  ({
    root: { props: { title: 'Home' } },
    content: [
      { type, props: { ...props, id: 'b1', _v: FULL_BLOCK_REGISTRY.get(type)?.version } },
      { type: 'TextRow', props: { id: 't1', _v: 1, text: 'Hello', align: 'start', icon: 'none' } },
    ],
  }) as unknown as PageData
const review = (page: PageData, ops: unknown[]) =>
  reviewAiProposal(page, { ops, summary: 'x' } as Parameters<typeof reviewAiProposal>[1], FULL_BLOCK_REGISTRY, {
    lockedBlockIds: [],
    requiredBlockIds: [],
    factBindings: [],
  } as unknown as Parameters<typeof reviewAiProposal>[3])

describe('an edit by AI', () => {
  it('there are eleven blocks whose look is a setting of their own', () => {
    expect(OWN_LOOKS).toHaveLength(11)
  })
  it.each(OWN_LOOKS)('%s: cannot change, add or drop the look, also not with the whole block', (type) => {
    const [, second = '', third = ''] = LOOKS[type] ?? []
    const other = third || (LOOKS[type]?.[0] as string)
    const plain = content(type, 'en')
    const chosen = { ...plain, look: second }
    const whole = (props: Props) => ({ ...props, id: 'b1', _v: FULL_BLOCK_REGISTRY.get(type)?.version })
    const at = '/content/0/props'
    const tries: [string, PageData, unknown[]][] = [
      ['change', pageWith(type, chosen), [{ op: 'replace', path: `${at}/look`, value: other }]],
      ['add', pageWith(type, plain), [{ op: 'add', path: `${at}/look`, value: second }]],
      ['drop', pageWith(type, chosen), [{ op: 'remove', path: `${at}/look` }]],
      ['change with all settings', pageWith(type, chosen), [{ op: 'replace', path: at, value: whole({ ...plain, look: other }) }]],
      ['add with all settings', pageWith(type, plain), [{ op: 'replace', path: at, value: whole(chosen) }]],
      ['drop with all settings', pageWith(type, chosen), [{ op: 'replace', path: at, value: whole(plain) }]],
    ]
    for (const [name, page, ops] of tries) {
      const before = structuredClone(page)
      const result = review(page, ops)
      expect(result.ok, name).toBe(false)
      expect(result.ok ? '' : result.issues.join(), name).toMatch(/\blook\b.*not editable by AI/)
      expect(page).toEqual(before)
    }
    for (const op of [
      { op: 'replace', path: '/content/0', value: { type, props: whole({ ...plain, look: other }) } },
      { op: 'replace', path: '/content', value: pageWith(type, plain).content },
    ])
      expect(review(pageWith(type, chosen), [op]).ok, op.path).toBe(false)
    expect(
      review(pageWith(type, chosen), [
        { op: 'remove', path: '/content/0' },
        { op: 'add', path: '/content/0', value: { type, props: whole(plain) } },
      ]).ok,
      'taken out and put back',
    ).toBe(false)
  })
  it.each(OWN_LOOKS)('%s: another change goes through and keeps the look', (type) => {
    const look = LOOKS[type]?.[1]
    const result = review(pageWith(type, { ...content(type, 'en'), look }), [{ op: 'replace', path: '/content/1/props/text', value: 'Good morning' }])
    expect(result.ok ? (result.preview.content[0]?.props as Props).look : result.issues).toBe(look)
  })
})

describe('the text of a page that is checked for claims', () => {
  it.each(OWN_LOOKS)('%s: the name of a look is not part of it', (type) => {
    const plain = extractPageDataVisibleText(pageWith(type, content(type, 'en')))
    expect(plain).toContain('Hello')
    for (const look of LOOKS[type] ?? []) expect(extractPageDataVisibleText(pageWith(type, { ...content(type, 'en'), look })), look).toBe(plain)
  })
})

// ---------------------------------------------------------------- the carousel's buttons

describe('the gallery that moves', () => {
  afterEach(() => vi.unstubAllGlobals())
  const WIDTH = 300
  /** The published page with its script, where scrolling has been asked for but has not got anywhere yet, as a smooth one has not */
  function open(dir: 'ltr' | 'rtl') {
    const site = publish([{ type: 'FactoryGallery', props: withLook('FactoryGallery', content('FactoryGallery', 'en'), 'carousel') }])
    document.documentElement.dir = dir
    document.body.innerHTML = /<main[\s\S]*<\/main>/.exec(site.html('en'))?.[0] ?? ''
    const track = document.querySelector('.carousel-track') as HTMLElement
    const slides = [...track.querySelectorAll<HTMLElement>('.carousel-slide')]
    expect(slides).toHaveLength(4)
    track.style.direction = dir
    const sign = dir === 'rtl' ? -1 : 1
    let now = 0
    let asked: number | null = null
    const box = (left: number) => ({ left, right: left + WIDTH, top: 0, bottom: 200, width: WIDTH, height: 200, x: left, y: 0 }) as DOMRect
    const go = (left: number) => {
      const most = (slides.length - 1) * WIDTH
      asked = sign * Math.min(most, Math.max(0, sign * left))
    }
    Object.defineProperties(track, {
      scrollLeft: { get: () => now, set: go, configurable: true },
      clientWidth: { value: WIDTH, configurable: true },
      scrollWidth: { value: WIDTH * slides.length, configurable: true },
    })
    track.getBoundingClientRect = () => box(0)
    const left = (to: unknown, x?: unknown) => (typeof to === 'object' ? ((to as ScrollToOptions).left ?? 0) : Number(to ?? x))
    track.scrollTo = ((to: unknown) => go(left(to))) as typeof track.scrollTo
    track.scroll = track.scrollTo
    track.scrollBy = ((to: unknown) => go(now + left(to))) as typeof track.scrollBy
    for (const [n, slide] of slides.entries()) {
      Object.defineProperties(slide, { offsetLeft: { value: sign * n * WIDTH, configurable: true }, offsetWidth: { value: WIDTH, configurable: true } })
      slide.getBoundingClientRect = () => box(sign * n * WIDTH - now)
      slide.scrollIntoView = () => go(sign * n * WIDTH)
    }
    const arrive = (at?: number) => {
      if (at !== undefined) asked = sign * at * WIDTH
      if (asked !== null) now = asked
      asked = null
      track.dispatchEvent(new Event('scroll'))
      track.dispatchEvent(new Event('scrollend'))
    }
    const script = Object.entries(site.files).find(([path]) => /^assets\/site\..*\.js$/.test(path))?.[1].content ?? ''
    expect(script).toContain('carousel-next')
    new Function(script)()
    const press = (name: 'prev' | 'next') => (document.querySelector(`.carousel-${name}`) as HTMLElement).click()
    return { press, arrive, swipe: arrive, shown: () => Math.round((sign * now) / WIDTH) }
  }

  it.each(['ltr', 'rtl'] as const)('two quick clicks move two pictures, and a swipe and the buttons agree (%s)', (dir) => {
    vi.useFakeTimers()
    try {
      const { press, arrive, swipe, shown } = open(dir)
      press('next')
      press('next')
      arrive()
      vi.advanceTimersByTime(2000)
      expect(shown(), 'two clicks on the way').toBe(2)
      press('prev')
      press('prev')
      arrive()
      vi.advanceTimersByTime(2000)
      expect(shown(), 'two clicks back').toBe(0)
      press('next')
      arrive()
      vi.advanceTimersByTime(2000)
      expect(shown(), 'one click').toBe(1)
      swipe(3)
      vi.advanceTimersByTime(2000)
      press('prev')
      arrive()
      expect(shown(), 'after a swipe to the last one').toBe(2)
    } finally {
      vi.useRealTimers()
    }
  })
})

// ---------------------------------------------------------------- words of ours on the merchant's page

describe('the sentence under the files of the look gated', () => {
  const RULES: Record<string, { inquiry: RegExp; question: RegExp; promise: RegExp }> = {
    en: { inquiry: /inquir/i, question: /\?/, promise: /\b(we|us|our|i)\b|\b(will|shall|guarantee|promise|free|within)\b|['’]ll\b/i },
    'zh-CN': { inquiry: /询盘|询价/, question: /？/, promise: /我们|会|将|保证|承诺|免费|发给您|寄给您|为您|小时/ },
    'zh-TW': { inquiry: /詢盤|詢價/, question: /？/, promise: /我們|會|將|保證|承諾|免費|寄給您|發給您|為您|小時/ },
    ar: {
      inquiry: /استفسار/,
      question: /؟/,
      promise: /(?<![\u0600-\u06ff])(سن[\u0600-\u06ff]+|سوف|نحن|نضمن|نرسل|وسن[\u0600-\u06ff]+|إليك|لك)(?![\u0600-\u06ff])|مجان/,
    },
  }
  it.each(Object.entries(RULES))('asks and points to the inquiry, and promises nothing for the merchant (%s)', (locale, { inquiry, question, promise }) => {
    const props = content('DownloadList', locale as Locale)
    let words = textOf(draw('DownloadList', withLook('DownloadList', props, 'gated'), locale as Locale))
    for (const word of wordsOf(props)) words = words.replaceAll(word, ' ')
    expect(words).toMatch(inquiry)
    expect(words).toMatch(question)
    expect(words).not.toMatch(promise)
  })
  it('is another sentence in each language', () => {
    const own = Object.keys(RULES).map((locale) =>
      textOf(draw('DownloadList', { ...withLook('DownloadList', content('DownloadList', 'en'), 'gated') }, locale as Locale)),
    )
    expect(new Set(own).size).toBe(4)
  })
})
