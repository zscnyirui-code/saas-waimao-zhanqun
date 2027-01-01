// What the stylesheet of a page does to one of its elements, for the tests of the lane "large pages". It does not matter how
// the renderer says it: a class, an attribute, the position among the sections or a style attribute all count the same.

export interface Rule {
  selector: string
  /** the @media and other conditions around it, outermost first */
  around: readonly string[]
  /** `!important` is left on the value */
  values: ReadonlyMap<string, string>
}

const declarations = (body: string): Map<string, string> =>
  new Map(
    body.split(';').flatMap((line) => {
      const colon = line.indexOf(':')
      return colon < 0
        ? []
        : [
            [
              line.slice(0, colon).trim().toLowerCase(),
              line
                .slice(colon + 1)
                .trim()
                .toLowerCase(),
            ] as const,
          ]
    }),
  )

/** Every style rule of a stylesheet, in its order. Keyframes and font faces are no style rules. */
export function rulesOf(css: string, around: readonly string[] = []): Rule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const out: Rule[] = []
  for (let from = 0; ; ) {
    const open = text.indexOf('{', from)
    if (open < 0) return out
    let close = open + 1
    for (let depth = 1; depth > 0 && close < text.length; close++) depth += text[close] === '{' ? 1 : text[close] === '}' ? -1 : 0
    const head = text.slice(Math.max(from, text.lastIndexOf(';', open) + 1), open).trim()
    const body = text.slice(open + 1, close - 1)
    if (/^@(media|supports|layer|container)/i.test(head)) out.push(...rulesOf(body, [...around, head]))
    else if (!head.startsWith('@')) out.push({ selector: head, around, values: declarations(body) })
    from = close
  }
}

const medium = (rule: Rule, name: 'screen' | 'print') =>
  rule.around.every((condition) => {
    const media = /^@media\s+(?:only\s+)?(not\s+)?(screen|print)\b/i.exec(condition)
    return !media || (media[2]?.toLowerCase() === name) !== Boolean(media[1])
  })

const hits = (element: Element, selector: string) => element.matches(selector.replace(/::?(before|after|marker|backdrop|placeholder)\b/g, '') || '*')

/** The value the last matching rule gives; an important one goes first, and a style attribute beats the plain ones */
export function styled(element: Element, rules: readonly Rule[], property: RegExp, on: 'screen' | 'print' = 'screen'): string | undefined {
  const found: string[] = []
  const read = (values: ReadonlyMap<string, string>) => {
    for (const [name, value] of values) if (property.test(name)) found.push(value)
  }
  for (const rule of rules)
    if ([...rule.values.keys()].some((name) => property.test(name)) && medium(rule, on) && hits(element, rule.selector)) read(rule.values)
  read(declarations(element.getAttribute('style') ?? ''))
  return (found.findLast((value) => value.includes('!important')) ?? found.at(-1))?.replace(/\s*!important/, '')
}

/** Any way a stylesheet can leave a part undrawn, or give it a stand-in size for that; comments do not count */
export const leftUndrawn = (css: string): string[] =>
  css.replace(/\/\*[\s\S]*?\*\//g, '').match(/(content-visibility|contain-intrinsic-[a-z-]+|overflow-clip-margin)\s*:[^;}]*/gi) ?? []

/** What may leave this element undrawn, itself or something around it up to the root; null when it is always drawn */
export function drawnLater(element: Element, rules: readonly Rule[], on: 'screen' | 'print' = 'screen'): Element | null {
  for (let each: Element | null = element; each; each = each.parentElement) {
    if ((styled(each, rules, /^content-visibility$/, on) ?? 'visible') !== 'visible') return each
  }
  return null
}
