// @vitest-environment happy-dom
// Second review of the section looks: what is on the section of the primary colour can be seen in every theme, a card that is
// hidden on a device takes no room there, and a step is numbered once. The colours and marks are worked out by a small cascade
// over the drawn markup. What only a browser can measure (the cookie notice and the chat card, where the boxes of the steps
// stand) is in w2/styles/layout.mjs, --part=review2.
import { ALL_BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import { buildEditorCss } from '@platform/renderer/storefront-css'
import type { Theme } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { content, draw, LOOKS, publish, resolved, siteHeader, THEME, themeWithLayout, withLook } from '../../renderer/tests/w2-styles-fixture'

type Props = Record<string, unknown>
type Weight = [ids: number, classes: number, elements: number]
interface Rule {
  selector: string
  /** `::before`, `::after`, `::marker`, or nothing for the element itself */
  pseudo: string
  declarations: [name: string, value: string, important: boolean][]
  around: string[]
  weight: Weight
}

// ---------------------------------------------------------------- the stylesheet, taken apart

/** At the separators that stand in no bracket */
function parts(text: string, at: RegExp): string[] {
  const out = ['']
  let deep = 0
  for (const c of text) {
    if (c === '(' || c === '[') deep++
    if (c === ')' || c === ']') deep--
    if (deep === 0 && at.test(c)) out.push('')
    else out[out.length - 1] += c
  }
  return out.map((part) => part.trim()).filter(Boolean)
}
const NESTED = /:(?:is|not|has)\(((?:[^()]|\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))*)\)/
function weigh(selector: string): Weight {
  const sum: Weight = [0, 0, 0]
  let rest = selector.replace(/:where\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/g, '')
  for (let m = NESTED.exec(rest); m; m = NESTED.exec(rest)) {
    const [most] = parts(m[1] as string, /,/)
      .map(weigh)
      .sort((p, q) => heavier(q, p))
    for (const i of [0, 1, 2] as const) sum[i] += most?.[i] ?? 0
    rest = rest.replace(m[0], '')
  }
  sum[0] += rest.match(/#[\w-]+/g)?.length ?? 0
  sum[1] += rest.match(/\.[\w-]+|\[[^\]]*\]|(?<!:):(?!:)[\w-]+/g)?.length ?? 0
  sum[2] += rest.match(/(?:^|[\s>+~])[a-z][\w-]*|::[\w-]+/g)?.length ?? 0
  return sum
}
const heavier = (p: Weight, q: Weight) => p[0] - q[0] || p[1] - q[1] || p[2] - q[2]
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
      const declarations = parts(body, /;/).flatMap((line) => {
        const m = /^([\w-]+)\s*:\s*([\s\S]+)$/.exec(line)
        const value = (m?.[2] ?? '').trim()
        return m ? [[m[1], value.replace(/\s*!important$/, ''), value.endsWith('!important')] as [string, string, boolean]] : []
      })
      for (const whole of parts(head, /,/)) {
        const pseudo = /::?(before|after|marker)$/.exec(whole)
        const selector = pseudo ? whole.slice(0, pseudo.index) || '*' : whole
        out.push({ selector, pseudo: pseudo ? `::${pseudo[1]}` : '', declarations, around, weight: weigh(whole) })
      }
    }
  }
  return out
}

/** How the page is shown: the width of the window, and whether a block has a wide place (for @container) */
interface View {
  width: number
  roomy: boolean
}
const DESK: View = { width: 1440, roomy: true }
const px = (value: string) => Number.parseFloat(value) * (/r?em$/.test(value) ? 16 : 1)
function holds(at: string, { width, roomy }: View): boolean {
  if (/^@(supports|layer)/.test(at)) return true
  if (at.startsWith('@container')) return /max-|<|not/.test(at) ? !roomy : roomy
  if (/print|scripting|prefers-|hover|pointer|forced-colors/.test(at)) return false
  const [min, max] = [/(?:min-width:|width\s*>=)\s*([\d.]+\w+)/.exec(at)?.[1], /(?:max-width:|width\s*<=?)\s*([\d.]+\w+)/.exec(at)?.[1]]
  return (!min || width >= px(min)) && (!max || width <= px(max))
}

type Paint = [r: number, g: number, b: number, a: number]
let marked = 0
/** What a stylesheet makes of the elements in the document, as far as these tests ask */
function sheet(css: string, view: View = DESK) {
  const rules = parse(css).filter(
    (rule) => !/:(hover|focus|active|focus-visible|focus-within|disabled)\b/.test(rule.selector) && rule.around.every((at) => holds(at, view)),
  )
  const matches = (element: Element, selector: string) => {
    try {
      return element.matches(selector.includes(':has(') ? plain(selector) : selector)
    } catch {
      return false // `::selection` and the like
    }
  }
  /** happy-dom reads no lists of ancestors inside :has(:not(…)): from the inside out, what matches gets a mark instead */
  const made = new WeakMap<Element, Map<string, string>>()
  function plain(selector: string): string {
    const inner = /:(is|where|not|has)\(((?:[^():]|:(?!is\b|where\b|not\b|has\b)[\w-]+(?:\([^()]*\))?)*)\)/
    const drawn = document.body.firstElementChild as Element // another one, other marks
    const marks = made.get(drawn) ?? new Map<string, string>()
    made.set(drawn, marks)
    let rest = selector
    for (let m = inner.exec(rest); m; m = inner.exec(rest)) {
      const [whole, kind, list] = m as unknown as [string, string, string]
      let mark = marks.get(whole)
      if (!mark) {
        mark = `data-mark-${++marked}`
        marks.set(whole, mark)
        const every = [...document.querySelectorAll('*')]
        for (const one of parts(list, /,/)) {
          const child = kind === 'has' && one.startsWith('>')
          for (const hit of every.filter((element) => element.matches(one.replace(/^>\s*/, '')))) {
            if (kind !== 'has') hit.setAttribute(mark, '')
            else for (let up = hit.parentElement; up; up = child ? null : up.parentElement) up.setAttribute(mark, '')
          }
        }
        if (kind === 'not') for (const element of every) element.toggleAttribute(mark)
      }
      rest = rest.replace(whole, `[${mark}]`)
    }
    return rest
  }
  /** The declarations that win, in the order they were made */
  const won = (element: Element, pseudo = ''): Map<string, string> => {
    const hits = rules
      .map((rule, at) => ({ rule, at }))
      .filter(({ rule }) => rule.pseudo === pseudo && matches(element, rule.selector))
      .sort((p, q) => heavier(p.rule.weight, q.rule.weight) || p.at - q.at)
    const all = hits.flatMap(({ rule }) => rule.declarations)
    const out = new Map<string, string>()
    for (const [name, value] of [...all.filter((d) => !d[2]), ...all.filter((d) => d[2])]) {
      out.delete(name)
      out.set(name, value)
    }
    return out
  }
  const known = new WeakMap<Element, Record<string, string>>()
  function colours(parent: Record<string, string>, set: Map<string, string>): Record<string, string> {
    const own = { ...parent }
    for (const [name, value] of set) if (name.startsWith('--')) own[name] = value
    const color = set.get('color')
    if (color && color !== 'inherit') own.color = color
    // a colour is inherited as it was computed, not as it was written
    own.color = `rgba(${paint(own.color as string, own, parent.color as string).join(',')})`
    for (const name of set.keys()) if (name.startsWith('--color')) own[name] = `rgba(${paint(own[name] as string, own, own.color).join(',')})`
    return own
  }
  const styleOf = (element: Element): Record<string, string> => {
    let own = known.get(element)
    if (!own) {
      own = colours(element.parentElement ? styleOf(element.parentElement) : { color: '#000000' }, won(element))
      known.set(element, own)
    }
    return own
  }
  const fill = (set: Map<string, string>): string | undefined => [...set].filter(([name]) => name === 'background' || name === 'background-color').at(-1)?.[1]
  /** What is behind the words, or behind the box itself */
  function ground(element: Element, itself = true): Paint {
    const layers: Paint[] = []
    for (let at: Element | null = itself ? element : element.parentElement; at; at = at.parentElement) {
      const value = fill(won(at))
      if (value) layers.push(paint(value, styleOf(at), styleOf(at).color as string))
      if (layers.at(-1)?.[3] === 1) break
    }
    return layers.reverse().reduce((under, layer) => over(layer, under), [255, 255, 255, 1] as Paint)
  }
  /** The colours a box is drawn with: its borders and its fill */
  function drawn(element: Element, pseudo = ''): { borders: Paint[]; fill: Paint | undefined } {
    const set = won(element, pseudo)
    const own = pseudo ? colours(styleOf(element), set) : styleOf(element)
    const sides = new Map<string, string>()
    for (const [name, value] of set) {
      if (!name.startsWith('border') || /radius|width|style|image|spacing|collapse/.test(name)) continue
      if (name === 'border-color') for (const side of sides.keys()) sides.set(side, value)
      else if (name.endsWith('-color')) sides.set(name.slice(0, -6), value)
      else if (/^(0|none)\b/.test(value)) sides.delete(name)
      else {
        const colour = parts(value, /\s/).filter((word) => !/^([\d.]+\w*|thin|medium|thick|solid|dashed|dotted|double)$/.test(word))
        if (name === 'border') sides.clear()
        sides.set(name, colour.join(' ') || 'currentColor')
      }
    }
    const see = (value: string) => paint(value, own, own.color as string)
    const back = fill(set)
    return { borders: [...sides.values()].map(see).filter((p) => p[3] > 0), fill: back ? see(back) : undefined }
  }
  return { won, styleOf, ground, drawn }
}
function paint(value: string, vars: Record<string, string>, current: string): Paint {
  const v = value.trim()
  const variable = /^var\((--[\w-]+)(?:\s*,\s*(.+))?\)$/.exec(v)
  if (variable) return paint(vars[variable[1] as string] ?? variable[2] ?? 'transparent', vars, current)
  if (/^(currentcolor|inherit)$/i.test(v)) return paint(current, vars, '#000000')
  if (v === 'none' || v === 'transparent') return [0, 0, 0, 0]
  if (v === 'white' || v === 'black') return v === 'white' ? [255, 255, 255, 1] : [0, 0, 0, 1]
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
  const mix = /^color-mix\(in srgb,\s*(.+?)\s+([\d.]+)%\s*,\s*(.+?)\s*\)$/.exec(v)
  if (mix) {
    const [one, two, share] = [paint(mix[1] as string, vars, current), paint(mix[3] as string, vars, current), Number(mix[2]) / 100]
    const alpha = one[3] * share + two[3] * (1 - share)
    return [...[0, 1, 2].map((i) => ((one[i] as number) * one[3] * share + (two[i] as number) * two[3] * (1 - share)) / (alpha || 1)), alpha] as Paint
  }
  throw new Error(`a colour this test cannot read: ${v}`)
}
const over = (top: Paint, under: Paint): Paint => [...[0, 1, 2].map((i) => (top[i] as number) * top[3] + (under[i] as number) * (1 - top[3])), 1] as Paint
function ratio(ink: Paint, ground: Paint): number {
  const light = (p: Paint) => {
    const [r, g, b] = p.slice(0, 3).map((n) => (n / 255 <= 0.04045 ? n / 255 / 12.92 : ((n / 255 + 0.055) / 1.055) ** 2.4)) as [number, number, number]
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const [low, high] = [light(over(ink, ground)), light(ground)].sort((p, q) => p - q) as [number, number]
  return (high + 0.05) / (low + 0.05)
}

// ---------------------------------------------------------------- what is drawn

const THEMES = ALL_BUILTIN_THEMES as readonly Theme[]
const styled = new Map<string, ReturnType<typeof sheet>>()
const themed = (theme: Theme) => {
  const css = styled.get(theme.id) ?? sheet(buildEditorCss(theme, undefined, '.page'))
  styled.set(theme.id, css)
  return css
}
const looked = (type: string, look: string) => (LOOKS[type]?.[0] === look ? content(type, 'en') : withLook(type, content(type, 'en'), look))
const put = (html: string) => {
  document.body.innerHTML = `<div class="page"><main class="site-main">${html}</main></div>`
}
/** In a section of the primary colour: right in it, or in a column of it */
function onPrimary(type: string, props: Props, place: 'section' | 'column'): void {
  const child = { type, props: { ...resolved(props), id: 'inner' } }
  const columns = { type: 'Columns', props: { id: 'cols', ratio: '1:1', stackOrder: 'first', first: [child], second: [], third: [] } }
  put(draw('Section', { background: 'primary', padding: 'normal', width: 'container', children: [place === 'section' ? child : columns] }))
}
const words = (element: Element) =>
  [...element.childNodes]
    .filter((node) => node.nodeType === 3)
    .map((node) => node.textContent?.trim())
    .join(' ')
    .trim()
/** Every piece of text with its contrast */
const texts = (theme: Theme): [text: string, ratio: number][] => {
  const css = themed(theme)
  return [...document.querySelectorAll('.block-section *')]
    .filter((element) => words(element))
    .map((element) => [words(element), ratio(paint(css.styleOf(element).color as string, {}, '#000000'), css.ground(element))])
}

it('there are fourteen themes, and the cascade of this test tells what can be read from what cannot', () => {
  expect(THEMES).toHaveLength(14)
  put('<p class="t">a</p><p class="u">b</p><i class="v"></i>')
  const css = sheet(
    '.page { --color-x: #777; background: #fff; } .t { color: var(--color-x); } p.t { color: #fff; } .t { color: #000; } .u { color: color-mix(in srgb, #000 0%, #fff); } .v::after { border: 1px solid; border-color: #f00; border-block-end: 0; } @media (min-width: 90rem) { .u { background: #000; } } @media (min-width: 91rem) { .u { background: #fff; } }',
  )
  const [t, u, v] = ['.t', '.u', '.v'].map((name) => document.querySelector(name) as Element) as [Element, Element, Element]
  expect(css.styleOf(t).color).toBe('rgba(255,255,255,1)')
  expect(ratio(paint(css.styleOf(t).color as string, {}, ''), css.ground(t))).toBe(1)
  expect(ratio(paint(css.styleOf(u).color as string, {}, ''), css.ground(u))).toBe(21)
  expect(css.drawn(v, '::after').borders).toEqual([[255, 0, 0, 1]])
  put('<div class="off"><b class="x"></b></div><b class="x off"></b>')
  const page = document.querySelector('.page') as Element
  const room = (rule: string) => sheet(`${rule} { margin: 1px; }`).won(page).size
  expect([room('.page:has(.x)'), room('.page:has(> .x)'), room('.page:not(:has(.x))')]).toEqual([1, 0, 0])
  expect([room('.page:has(.x:not(.off, .off *))'), room('.page:has(.x:not(.off))'), room('.page:not(:has(.x:not(.off, .off *)))')]).toEqual([0, 1, 1])
})

// ---------------------------------------------------------------- 1. words on the primary colour

describe('on a section of the primary colour, in every theme', () => {
  const NAME = 'Northlight Lighting'
  describe.each(LOOKS.Header as readonly string[])('Header %s', (look) => {
    it.each(['section', 'column'] as const)('the name and the links can be read in a %s', (place) => {
      onPrimary('Header', looked('Header', look), place)
      const found = THEMES.flatMap((theme) => {
        const all = texts(theme)
        expect(all.map(([text]) => text)).toContain(NAME)
        return all.filter(([, n]) => n < 4.5).map(([text, n]) => `${theme.id}: ${text}: ${n.toFixed(2)}`)
      })
      expect(found).toEqual([])
    })
  })
  it('the menu of Header mega-menu is among the words looked at', () => {
    onPrimary('Header', looked('Header', 'mega-menu'), 'section')
    expect(texts(THEME).map(([text]) => text)).toEqual(expect.arrayContaining(['Products', 'Track lights', 'Contact']))
  })
  it.each([
    ['launchers', 'section'],
    ['launchers', 'column'],
    ['floating', 'section'],
    ['floating', 'column'],
  ] as const)('the title, the text and the button of ChatLauncher %s can be read in a %s', (look, place) => {
    onPrimary('ChatLauncher', looked('ChatLauncher', look), place)
    expect(document.querySelectorAll('.chat-launcher-floating')).toHaveLength(look === 'floating' ? 1 : 0)
    const found = THEMES.flatMap((theme) => {
      const all = texts(theme)
      expect(all.length).toBeGreaterThanOrEqual(3)
      return all.filter(([, n]) => n < 4.5).map(([text, n]) => `${theme.id}: ${text.slice(0, 30)}: ${n.toFixed(2)}`)
    })
    expect(found).toEqual([])
  })

  // -------------------------------------------------------------- 3. the arrows between the steps
  it.each([
    ['side by side', true],
    ['below each other', false],
  ])('the arrows between steps %s stand out from the section', (_, roomy) => {
    onPrimary('OemProcess', looked('OemProcess', 'arrows'), 'section')
    const steps = [...document.querySelectorAll('.block-oem li')]
    expect(steps.length).toBeGreaterThan(2)
    const found = THEMES.flatMap((theme) => {
      const css = sheet(buildEditorCss(theme, undefined, '.page'), { width: 1440, roomy })
      return steps.slice(0, -1).flatMap((step, n) => {
        // an arrow is drawn beside a box, on the ground of the section
        const ground = css.ground(step.closest('.block-oem') as Element)
        const inks = (['::before', '::after'] as const).flatMap((pseudo) => {
          const box = css.drawn(step, pseudo)
          if (css.won(step, pseudo).get('content') === undefined) return []
          return [...box.borders, ...(box.fill && box.fill[3] > 0 ? [box.fill] : [])]
        })
        if (inks.length === 0) return [`${theme.id}: step ${n + 1} has no arrow`]
        return inks.filter((ink) => ratio(ink, ground) < 3).map((ink) => `${theme.id}: step ${n + 1}: ${ratio(ink, ground).toFixed(2)}`)
      })
    })
    expect(found).toEqual([])
  })
})

// ---------------------------------------------------------------- 7. the button of a full-bleed Hero without a picture

describe('Hero full-bleed with text only', () => {
  const action = { label: 'Ask for a price', link: { kind: 'url', href: 'https://example.com/' } }
  const text = {
    eyebrow: 'Since 1998',
    headline: 'Lamps for shops',
    subheadline: 'Made to order',
    media: { kind: 'none' },
    align: 'start',
    primaryAction: action,
  }
  it.each(THEMES.map((theme) => [theme.id, theme] as const))('the primary button is seen on its ground: %s', (_, theme) => {
    put(draw('Hero', { ...text, _variant: 'full-bleed' }))
    const button = document.querySelector('.hero-full-bleed .btn-primary') as Element
    expect(button?.textContent).toContain('Ask for a price')
    const css = themed(theme)
    const { borders, fill } = css.drawn(button)
    const ground = css.ground(button, false)
    expect(Math.max(1, ...[...borders, ...(fill ? [fill] : [])].map((ink) => ratio(ink, ground)))).toBeGreaterThanOrEqual(3)
    // and its label on the button
    expect(ratio(paint(css.styleOf(button).color as string, {}, ''), css.ground(button))).toBeGreaterThanOrEqual(4.5)
  })
})

// ---------------------------------------------------------------- 2. no room for a card that is not there

describe('the room at the end of the page for the floating chat card', () => {
  const WIDTH = { tablet: 900, desktop: 1440 } as const
  /** The space below a box that these declarations leave, and what gives the box a height */
  function below(set: Map<string, string>): string[] {
    const end: Record<string, string> = {}
    for (const [name, value] of set) {
      const m = /^(padding|margin)(-block|-block-end|-bottom)?$/.exec(name)
      if (m) {
        const sides = parts(value, /\s/)
        const side = (m[2] === '-block' ? sides[1] : m[2] ? sides[0] : sides[2]) ?? sides[0] ?? '0'
        end[m[1] as string] = /^[\d.]+(px|rem)?$/.test(side) ? `${px(side)}px` : value
      } else if (/^(min-)?(height|block-size)$|^content$/.test(name)) end[name] = value
    }
    return Object.entries(end)
      .filter(([, value]) => value !== '0px')
      .map(([name, value]) => `${name}: ${value}`)
      .sort()
  }
  const card = (props: Props) => ({ type: 'ChatLauncher', props: { ...looked('ChatLauncher', 'floating'), ...props } })
  /** What makes the end of a published page longer */
  function room(blocks: { type: string; props: Props }[], width: number): string[] {
    const site = publish(blocks)
    const html = site.html('en')
    document.body.innerHTML = (/<body[^>]*>([\s\S]*)<\/body>/.exec(html)?.[1] ?? '').replace(/<script[\s\S]*?<\/script>/g, '')
    expect(document.querySelector('.site-footer')).not.toBeNull()
    const css = sheet(site.css, { width, roomy: true })
    return ['html', 'body', '.site-main', '.site-footer', '.site-footer > :last-child'].flatMap((name) => {
      const element = document.querySelector(name)
      if (!element) return []
      return ['', '::before', '::after'].flatMap((pseudo) => below(css.won(element, pseudo)).map((piece) => `${name}${pseudo} ${piece}`))
    })
  }
  const hide = (...on: string[]) => Object.fromEntries(on.map((device) => [device, { hide: true }]))
  const none = (width: number) => room([{ type: 'TextRow', props: { text: 'Hello', align: 'start', icon: 'none' } }], width)

  it.each(['tablet', 'desktop'] as const)('is there on a %s that shows the card', (device) => {
    expect(room([card({})], WIDTH[device])).not.toEqual(none(WIDTH[device]))
    const others = ['phone', 'tablet', 'desktop'].filter((name) => name !== device)
    expect(room([card({ _devices: hide(...others) })], WIDTH[device])).toEqual(room([card({})], WIDTH[device]))
  })
  it.each(['tablet', 'desktop'] as const)('is not there on a %s where the card is hidden', (device) => {
    const html = publish([card({ _devices: hide(device) })]).html('en')
    expect(html).toMatch(new RegExp(`<section[^>]*chat-launcher-floating[^>]*data-hide-on="${device}"`))
    expect(room([card({ _devices: hide(device) })], WIDTH[device])).toEqual(none(WIDTH[device]))
  })
  it.each(['tablet', 'desktop'] as const)('is not there on a %s where the section that holds the card is hidden', (device) => {
    const section = {
      type: 'Section',
      props: {
        background: 'default',
        width: 'container',
        padding: 'normal',
        _devices: hide(device),
        children: [{ type: 'ChatLauncher', props: { ...card({}).props, id: 'kid' } }],
      },
    }
    expect(room([section], WIDTH[device])).toEqual(none(WIDTH[device]))
  })
  it('stays for a second card that is shown', () => {
    expect(room([card({ _devices: hide('desktop') }), card({})], WIDTH.desktop)).toEqual(room([card({})], WIDTH.desktop))
  })
})

// ---------------------------------------------------------------- 6. a step is numbered once

describe('the number of a step of OemProcess', () => {
  const PLACES: [name: string, css: () => string, root: string][] = [
    ['the live page', () => publish([]).css, 'site'],
    ['the canvas', () => buildEditorCss(THEME, undefined, '.ec-page'), 'ec-page'],
    ['a thumbnail', () => buildEditorCss(THEME, undefined, '.st-page'), 'st-page'],
  ]
  const NONE = /^(none|""|'')$/
  /** What a browser draws in front of a list item by itself, or by the stylesheet */
  function marks(css: ReturnType<typeof sheet>, item: Element): string[] {
    const listed = (element: Element) => {
      const set = [...css.won(element)].filter(([name]) => name === 'list-style' || name === 'list-style-type').at(-1)?.[1]
      return set === undefined || set === 'inherit' ? undefined : parts(set, /\s/).some((word) => NONE.test(word)) ? 'none' : set
    }
    const display = css.won(item).get('display') ?? 'list-item'
    const type = listed(item) ?? listed(item.parentElement as Element) ?? 'decimal'
    const marker = css.won(item, '::marker').get('content')
    const out = display.includes('list-item') && type !== 'none' && !(marker && NONE.test(marker)) ? [`marker ${marker ?? type}`] : []
    for (const element of [item, item.querySelector('strong') as Element])
      for (const pseudo of ['::before', '::after']) {
        const text = css.won(element, pseudo).get('content')
        if (text && /counter|\d/.test(text)) out.push(`${pseudo} ${text}`)
      }
    return out
  }
  describe.each(PLACES)('on %s', (_, css, root) => {
    it.each(LOOKS.OemProcess as readonly string[])('is seen once in the look %s', (look) => {
      document.body.innerHTML = `<div class="${root}"><main class="site-main">${draw('OemProcess', looked('OemProcess', look))}</main></div>`
      const items = [...document.querySelectorAll('.block-oem li')]
      expect(items.length).toBeGreaterThan(2)
      const styles = sheet(css())
      items.forEach((item, n) => {
        // the words say it: a buyer who copies or hears the list has the number, too
        expect(item.querySelector('strong')?.textContent).toMatch(new RegExp(`^${n + 1}\\. \\S`))
        expect(marks(styles, item), `step ${n + 1}`).toEqual([])
      })
    })
  })
  it('a mark in front of a plain list is noticed', () => {
    document.body.innerHTML = '<ol><li><strong>1. A</strong></li></ol>'
    const item = document.querySelector('li') as Element
    expect(marks(sheet(''), item)).toEqual(['marker decimal'])
    expect(marks(sheet('ol { list-style: none; }'), item)).toEqual([])
    expect(marks(sheet('li { list-style: none; } li::before { content: counter(step); }'), item)).toEqual(['::before counter(step)'])
  })
})

// ---------------------------------------------------------------- the site's own header

describe('the header of the site', () => {
  type Spot = { row: string | undefined; column: number | undefined }
  /** Where the grid of the header puts name, menu and buttons, as far as the stylesheet says so */
  function spots(layout: 'classic' | 'centered' | 'split', width: number) {
    const site = publish([], themeWithLayout({ header: layout }))
    document.body.innerHTML = siteHeader(site.html('en'))
    const css = sheet(site.css, { width, roomy: true })
    const bar = css.won(document.querySelector('.header-inner') as Element)
    const areas = [...(bar.get('grid-template-areas') ?? '').matchAll(/["']([^"']+)["']/g)].map((m) => (m[1] as string).trim().split(/\s+/))
    const spot = (name: string): Spot => {
      const set = css.won(document.querySelector(name) as Element)
      expect(set.has('order'), `${name}: placed by the grid, not by order`).toBe(false)
      const area = set.get('grid-area')
      const row = areas.findIndex((line) => line.includes(area ?? ''))
      if (area && row >= 0) return { row: `${row + 1}`, column: (areas[row] as string[]).indexOf(area) + 1 }
      const lines = area?.split('/').map((line) => line.trim())
      const column = Number.parseInt(set.get('grid-column') ?? set.get('grid-column-start') ?? lines?.[1] ?? '', 10)
      return { row: set.get('grid-row') ?? set.get('grid-row-start') ?? lines?.[0], column: Number.isNaN(column) ? undefined : column }
    }
    return { grid: bar.get('display') === 'grid', name: spot('.brand-link'), menu: spot('.site-header nav') }
  }

  it.each(['classic', 'centered', 'split'] as const)('%s is written name, menu, buttons', (layout) => {
    for (const locale of ['en', 'zh-CN', 'ar'] as const) {
      const html = siteHeader(publish([], themeWithLayout({ header: layout })).html(locale))
      const at = ['class="brand-link"', '<nav ', 'class="btn btn-primary"'].map((part) => html.indexOf(part))
      expect(Math.min(...at), locale).toBeGreaterThan(0)
      expect(at, locale).toEqual([...at].sort((p, q) => p - q))
    }
  })
  it('split shows the menu before the name on a wide window: the one place where the eye goes another way than the page', () => {
    const { grid, name, menu } = spots('split', 1440)
    expect(grid).toBe(true)
    expect(menu.column).toBeLessThan(name.column ?? 0)
    // the grid would put the menu, written later, on a line below
    expect(menu.row).toBeDefined()
    expect(menu.row).toBe(name.row)
  })
  it.each([
    ['split', 390],
    ['classic', 1440],
    ['centered', 1440],
  ] as const)('%s at %i px keeps the order of the page', (layout, width) => {
    const { name, menu } = spots(layout, width)
    expect([name.column, menu.column]).toEqual([undefined, undefined])
  })
})
