// C1-04: the theme defines the ratio between successive heading sizes, not a particular H4 anchor.
import { expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { createStaticSiteRenderer } from '../src/index.ts'

function compile(baseSize: number, scale: number) {
  const input = buildDemoCompileInput()
  const theme = { ...input.theme, tokens: { ...input.theme.tokens, font: { ...input.theme.tokens.font, baseSize, scale } } }
  const artifact = createStaticSiteRenderer().compileStaticSiteRelease({ ...input, theme })
  const css = artifact.files[artifact.hashedCssPath]?.content
  if (!css || !artifact.files['index.html']?.content.includes(artifact.hashedCssPath)) throw new Error('missing public release stylesheet')
  return css
}

// Inspect declarations in the actual emitted stylesheet, including grouped selectors and :root tokens.
function declaration(css: string, selector: string, property: string) {
  let value: string | undefined
  for (const [, selectors, block] of css.matchAll(/([^{}]+)\{([^{}]+)\}/g)) {
    if (!selectors?.split(',').some((s) => s.trim() === selector)) continue
    for (const d of (block ?? '').split(';')) {
      const colon = d.indexOf(':')
      if (d.slice(0, colon).trim() === property) value = d.slice(colon + 1).trim()
    }
  }
  return value
}

// Resolve the storefront's simple numeric token expressions. Accept either compiled lengths or CSS token products.
function pixels(css: string, raw: string, parent: number, depth = 0): number {
  if (depth > 24) throw new Error('cyclic CSS expression')
  const term = (s: string) => pixels(css, s.trim(), parent, depth + 1)
  const v = raw.match(/^var\((--[\w-]+)\)$/)
  if (v?.[1]) return term(declaration(css, ':root', v[1]) ?? '')
  if (raw.startsWith('calc(') && raw.endsWith(')')) return term(raw.slice(5, -1))
  let nesting = 0
  for (let i = raw.length - 1; i >= 0; i--) {
    if (raw[i] === ')') nesting++
    else if (raw[i] === '(') nesting--
    else if (nesting === 0 && (raw[i] === '*' || raw[i] === '/')) {
      const a = term(raw.slice(0, i))
      const b = term(raw.slice(i + 1))
      return raw[i] === '*' ? a * b : a / b
    }
  }
  if (raw.startsWith('(') && raw.endsWith(')')) return term(raw.slice(1, -1))
  const n = /^([\d.]+)(px|em|rem|%)?$/.exec(raw)
  if (!n) throw new Error(`unexpected length: ${raw}`)
  return Number(n[1]) * (n[2] === 'em' ? parent : n[2] === 'rem' ? 16 : n[2] === '%' ? parent / 100 : 1)
}

it.each([
  { base: 16, scale: 1.2 },
  { base: 16, scale: 1.5 },
  { base: 18, scale: 1.2 },
])('uses theme scale $scale between successive public headings at body size $base', ({ base, scale }) => {
  const css = compile(base, scale)
  const body = pixels(css, declaration(css, 'body', 'font-size') ?? '16px', 16)
  expect(body).toBe(base)
  // Unstyled headings use browser defaults; H4 inherits a one-em size in a normal paragraph context.
  const sizes = ['h1', 'h2', 'h3', 'h4'].map((h, i) => pixels(css, declaration(css, h, 'font-size') ?? (['2em', '1.5em', '1.17em', '1em'][i] as string), body))
  for (let i = 0; i < 3; i++) expect((sizes[i] as number) / (sizes[i + 1] as number)).toBeCloseTo(scale, 2)
})

it('changing only the heading scale leaves body and consent copy sizing unchanged', () => {
  const small = compile(16, 1.2)
  const large = compile(16, 1.5)
  for (const selector of ['body', '.consent-text']) {
    const size = (css: string) => pixels(css, declaration(css, selector, 'font-size') ?? '', 16)
    expect(size(large)).toBe(size(small))
  }
})
