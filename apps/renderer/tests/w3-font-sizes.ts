// How large the text of a page is drawn: a small reader of stylesheets for the tests of the demo fonts. It follows what a
// browser does with `font-size`, `font` and custom properties (cascade, specificity, inheritance, media and container
// widths, calc/min/max/clamp/pow), so a test can ask for the size in pixels and say nothing about how it was written. A
// construct it does not know is an error, never a guess. No test in here.
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

/** The part of an element that is read; the DOM itself is happy-dom's */
export interface El {
  readonly tagName: string
  readonly textContent: string | null
  readonly parentElement: El | null
  matches(selector: string): boolean
  getAttribute(name: string): string | null
  closest(selector: string): El | null
  querySelector(selector: string): El | null
  querySelectorAll(selector: string): Iterable<El>
}

/** happy-dom is what vitest's own browser environment uses, and it is installed beside it */
export async function parsePage(html: string): Promise<El> {
  const at = createRequire(createRequire(import.meta.url).resolve('vitest/package.json')).resolve('happy-dom')
  const { Window } = (await import(/* @vite-ignore */ pathToFileURL(at).href)) as {
    Window: new (options: object) => { DOMParser: new () => { parseFromString(html: string, type: string): { documentElement: El } } }
  }
  const window = new Window({ settings: { disableJavaScriptEvaluation: true, disableCSSFileLoading: true, disableJavaScriptFileLoading: true } })
  const inert = html.replace(/<script\b[\s\S]*?<\/script>|<style\b[\s\S]*?<\/style>|<link\b[^>]*>/g, '')
  return new window.DOMParser().parseFromString(inert, 'text/html').documentElement
}

interface Rule {
  readonly selector: string
  readonly weight: number
  readonly when: readonly string[]
  readonly declarations: readonly (readonly [name: string, value: string, important: boolean])[]
}

/** Splits at a character that stands outside brackets and quotes */
function split(text: string, at: string): string[] {
  const parts: string[] = []
  let depth = 0
  let quote = ''
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string
    if (quote) {
      if (c === quote) quote = ''
    } else if (c === '"' || c === "'") quote = c
    else if (c === '(' || c === '[') depth++
    else if (c === ')' || c === ']') depth--
    else if (c === at && depth === 0) {
      parts.push(text.slice(start, i))
      start = i + 1
    }
  }
  return [...parts, text.slice(start)].map((part) => part.trim()).filter(Boolean)
}

/** ids, classes and elements of a selector, as one number */
export function specificity(selector: string): number {
  let sum = 0
  let rest = selector
  for (;;) {
    const found = /:(where|is|not|has|nth-child|nth-of-type|nth-last-child)\(/.exec(rest)
    if (!found) break
    let depth = 1
    let end = found.index + found[0].length
    while (depth > 0 && end < rest.length) {
      if (rest[end] === '(') depth++
      if (rest[end] === ')') depth--
      end++
    }
    const inside = rest.slice(found.index + found[0].length, end - 1)
    if (found[1]?.startsWith('nth')) sum += 1_000
    else if (found[1] !== 'where') sum += Math.max(...split(inside, ',').map(specificity))
    rest = `${rest.slice(0, found.index)}${rest.slice(end)}`
  }
  const count = (pattern: RegExp) => {
    let n = 0
    rest = rest.replace(pattern, () => {
      n++
      return ' '
    })
    return n
  }
  const elements = count(/::[\w-]+(\([^)]*\))?/g)
  const classes = count(/\[[^\]]*\]/g)
  const ids = count(/#[\w-]+/g)
  return sum + ids * 1_000_000 + (classes + count(/\.[\w-]+/g) + count(/:[\w-]+(\([^)]*\))?/g)) * 1_000 + elements + count(/[a-zA-Z][\w-]*/g)
}

/** The rules of a stylesheet that say something about the size of text, in order */
export function readRules(css: string): Rule[] {
  const rules: Rule[] = []
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const walk = (from: number, to: number, when: readonly string[]): void => {
    let at = from
    while (at < to) {
      const open = text.indexOf('{', at)
      const semi = text.indexOf(';', at)
      if (semi >= 0 && semi < open && text.slice(at, semi).trim().startsWith('@')) {
        at = semi + 1
        continue
      }
      if (open < 0 || open >= to) return
      const head = text.slice(at, open).trim()
      let depth = 1
      let end = open + 1
      while (depth > 0) {
        if (end >= text.length) throw new Error(`no end to the rule ${head}`)
        if (text[end] === '{') depth++
        if (text[end] === '}') depth--
        end++
      }
      const body = text.slice(open + 1, end - 1)
      if (/^@(media|container|supports)\b/.test(head)) walk(open + 1, end - 1, [...when, head])
      else if (/^@(font-face|keyframes|view-transition|property)\b/.test(head)) void 0
      else if (head.startsWith('@')) throw new Error(`unknown rule ${head}`)
      else if (body.includes('{')) throw new Error(`nested rules are not read: ${head}`)
      else {
        const declarations = split(body, ';').flatMap((line) => {
          const colon = line.indexOf(':')
          const name = line.slice(0, colon).trim()
          const important = /!\s*important$/.test(line)
          const value = line
            .slice(colon + 1)
            .replace(/!\s*important$/, '')
            .trim()
          return name === 'font-size' || name === 'font' || name.startsWith('--') ? [[name, value, important] as const] : []
        })
        if (declarations.length > 0) for (const selector of split(head, ',')) rules.push({ selector, weight: specificity(selector), when, declarations })
      }
      at = end
    }
  }
  walk(0, text.length, [])
  return rules
}

/** `width` stands for the window and for every container in it: the blocks of these tests fill the page */
function holds(condition: string, width: number): boolean {
  const [, kind, query = ''] = /^@(\w+)\s*([\s\S]*)$/.exec(condition) ?? []
  if (kind === 'supports') return true
  const px = (size: string) => Number.parseFloat(size) * (size.endsWith('em') ? 16 : 1)
  return split(query, ',').some((one) =>
    one.split(/\s+and\s+/).every((raw) => {
      const part = raw.trim()
      const limit = /^\((min|max)-(?:width|inline-size):\s*([\d.]+(?:px|r?em))\)$/.exec(part)
      if (limit) return limit[1] === 'min' ? width >= px(limit[2] as string) : width <= px(limit[2] as string)
      const range = /^\((?:width|inline-size)\s*(<=|>=|<|>)\s*([\d.]+(?:px|r?em))\)$/.exec(part)
      if (range) {
        const edge = px(range[2] as string)
        return { '<=': width <= edge, '>=': width >= edge, '<': width < edge, '>': width > edge }[range[1] as string] as boolean
      }
      if (part === 'screen' || part === 'all') return true
      if (part === 'print' || part === '(scripting: none)') return false
      if (/^\(prefers-reduced-motion:\s*no-preference\)$/.test(part)) return true
      if (/^\(prefers-reduced-motion:\s*reduce\)$/.test(part)) return false
      throw new Error(`unknown condition ${condition}`)
    }),
  )
}

/** A length or a formula in pixels. `em` is the size of the text around it, which is also what a percentage is of. */
export function pixels(value: string, em: number, width: number): number {
  const tokens = value.match(/[\d.]+(?:px|rem|em|vw|vi|cqi|cqw|%)?|[a-z]+\(|[()+*/,-]/g) ?? []
  if (tokens.join('').length !== value.replace(/\s/g, '').length) throw new Error(`cannot read the size ${value}`)
  let at = 0
  const unit: Record<string, number> = { '': 1, px: 1, rem: 16, em, '%': em / 100, vw: width / 100, vi: width / 100, cqi: width / 100, cqw: width / 100 }
  const list = (): number[] => {
    const all = [sum()]
    while (tokens[at] === ',') {
      at++
      all.push(sum())
    }
    if (tokens[at++] !== ')') throw new Error(`cannot read the size ${value}`)
    return all
  }
  const one = (): number => {
    const token = tokens[at++] ?? ''
    if (token === '-') return -one()
    if (token === '(' || token === 'calc(') return list()[0] as number
    const fn = { 'min(': Math.min, 'max(': Math.max, 'pow(': Math.pow, 'clamp(': (low: number, v: number, high: number) => Math.max(low, Math.min(v, high)) }[
      token
    ] as ((...numbers: number[]) => number) | undefined
    if (fn) return fn(...list())
    const [, number, name = ''] = /^([\d.]+)([a-z%]*)$/.exec(token) ?? []
    if (number === undefined) throw new Error(`cannot read ${token} in the size ${value}`)
    return Number(number) * (unit[name] as number)
  }
  const product = (): number => {
    let result = one()
    while (tokens[at] === '*' || tokens[at] === '/') result = tokens[at++] === '*' ? result * one() : result / one()
    return result
  }
  const sum = (): number => {
    let result = product()
    while (tokens[at] === '+' || tokens[at] === '-') result = tokens[at++] === '+' ? result + product() : result - product()
    return result
  }
  const result = sum()
  if (at !== tokens.length || !Number.isFinite(result)) throw new Error(`cannot read the size ${value}`)
  return result
}

/** What a browser gives a tag that no rule speaks about */
const OWN_SIZE: Record<string, string> = { h1: '2em', h2: '1.5em', h3: '1.17em', h4: '1em', h5: '0.83em', h6: '0.67em', small: '0.8333em' }

/** Says how large the text of an element is, in pixels, in a window of this width */
export function sizeReader(css: string, width: number): (el: El) => number {
  const rules = readRules(css).filter((rule) => rule.when.every((condition) => holds(condition, width)))
  const known = new Map<El, { readonly size: number; readonly vars: Readonly<Record<string, string>> }>()

  const filled = (value: string, vars: Readonly<Record<string, string>>): string => {
    let text = value
    for (let round = 0; text.includes('var('); round++) {
      if (round > 50) throw new Error(`no end to ${value}`)
      const start = text.lastIndexOf('var(')
      let depth = 1
      let end = start + 4
      while (depth > 0) {
        if (end >= text.length) throw new Error(`no end to ${value}`)
        if (text[end] === '(') depth++
        if (text[end] === ')') depth--
        end++
      }
      const inside = text.slice(start + 4, end - 1)
      const comma = inside.indexOf(',')
      const name = (comma < 0 ? inside : inside.slice(0, comma)).trim()
      const found = vars[name] ?? (comma < 0 ? undefined : inside.slice(comma + 1).trim())
      if (found === undefined) throw new Error(`${name} has no value`)
      text = `${text.slice(0, start)}${found}${text.slice(end)}`
    }
    return text
  }

  const look = (el: El): { readonly size: number; readonly vars: Readonly<Record<string, string>> } => {
    const before = known.get(el)
    if (before) return before
    const parent = el.parentElement ? look(el.parentElement) : { size: 16, vars: {} }
    const won = new Map<string, { value: string; rank: number }>()
    const take = (name: string, value: string, important: boolean, weight: number) => {
      const key = name === 'font' ? 'font-size' : name
      const shorthand = /(?:^|\s)((?:[\d.]+(?:px|rem|em|%))|(?:calc|clamp|min|max|var)\(.*\))(?:\s*\/|\s)/.exec(value)?.[1]
      const size = name === 'font' ? (value === 'inherit' ? 'inherit' : shorthand) : value
      if (size === undefined) throw new Error(`cannot read font: ${value}`)
      const rank = weight + (important ? 1e12 : 0)
      if (rank >= (won.get(key)?.rank ?? -1)) won.set(key, { value: size, rank })
    }
    for (const rule of rules) {
      if (/::/.test(rule.selector) || !el.matches(rule.selector)) continue
      for (const [name, value, important] of rule.declarations) take(name, value, important, rule.weight)
    }
    for (const line of split(el.getAttribute('style') ?? '', ';')) {
      const [name = '', ...value] = line.split(':')
      if (/^(font|font-size|--.*)$/.test(name.trim()))
        take(
          name.trim(),
          value
            .join(':')
            .replace(/!\s*important$/, '')
            .trim(),
          /!\s*important$/.test(line),
          1e10,
        )
    }
    const own = Object.fromEntries([...won].filter(([name]) => name.startsWith('--')).map(([name, { value }]) => [name, value]))
    const vars: Record<string, string> = { ...parent.vars, ...own }
    // a value is worked out where it is written, with the values of that place
    for (const name of Object.keys(own))
      if (/size|scale|font|h[1-6]/.test(name)) vars[name] = filled(own[name] as string, { ...vars, [name]: parent.vars[name] ?? '0' })
    const value = won.get('font-size')?.value
    const given = value === undefined || value === 'revert' ? OWN_SIZE[el.tagName.toLowerCase()] : value
    const size = given === undefined || given === 'inherit' ? parent.size : pixels(filled(given, vars), parent.size, width)
    const result = { size, vars }
    known.set(el, result)
    return result
  }
  return (el) => look(el).size
}
