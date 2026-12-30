// The looks of the 21 blocks of extended-blocks.ts that had only one. Today's drawing comes first and stays as it is.
import { applyOverrides } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { applyLook, LOOKS_BY_TYPE, lookClass } from '../src/block-looks.ts'
import { ALL_BUILTIN_THEMES } from '../src/builtin-themes.ts'
import { EXTENDED_BLOCKS, FULL_BLOCK_REGISTRY } from '../src/extended-blocks.ts'
import { LOOKS_EXTENDED_CSS } from '../src/looks-extended.ts'
import { buildCanvasCss } from '../src/storefront-css.ts'

const TYPES = [
  'AboutStory',
  'Accordion',
  'AiDisclosureBadge',
  'ArticleBody',
  'Breadcrumb',
  'CompanyTimeline',
  'ContactForm',
  'CookieNotice',
  'CustomerLogos',
  'DataTable',
  'Divider',
  'Grid',
  'LegalDocument',
  'ProductGallery',
  'RelatedProducts',
  'ShareBar',
  'Tabs',
  'Testimonials',
  'UtilityMessage',
  'VariantSelector',
  'WhatsAppButton',
]
/** The selectors of a list; commas inside :is() do not part them */
const selectorsOf = (list: string): string[] => {
  let depth = 0
  const parts = ['']
  for (const c of list) {
    if (c === '(') depth++
    if (c === ')') depth--
    if (c === ',' && depth === 0) parts.push('')
    else parts[parts.length - 1] += c
  }
  return parts.map((part) => part.trim()).filter(Boolean)
}
const mine = EXTENDED_BLOCKS.filter((def) => LOOKS_BY_TYPE.has(def.type))
const css = LOOKS_EXTENDED_CSS.join('\n')

describe('the looks as a setting', () => {
  it('are there for all 21 blocks, two or more beyond the drawing of today', () => {
    expect(mine.map((def) => def.type).sort()).toEqual(TYPES)
    for (const type of TYPES) expect(LOOKS_BY_TYPE.get(type)?.length, type).toBeGreaterThanOrEqual(3)
  })

  it('are optional: a stored block without one stays valid, and only the looks of the block are taken', () => {
    for (const def of mine) {
      const own = def.defaults as Record<string, unknown>
      const plain = def.props.safeParse(own)
      expect(plain.success, def.type).toBe(true)
      expect(plain.data, def.type).not.toHaveProperty('look')
      for (const look of LOOKS_BY_TYPE.get(def.type) ?? []) expect(def.props.safeParse({ ...own, look }).success, `${def.type} ${look}`).toBe(true)
      expect(def.props.safeParse({ ...own, look: 'x"><script>' }).success, def.type).toBe(false)
    }
  })

  it('leave a block without a look, or in its first one, as it is, to the letter', () => {
    for (const [type, [first, ...others]] of LOOKS_BY_TYPE) {
      const html = `<section id="a" class="block-x" data-a="1"><p class="b">x</p></section>`
      for (const look of [undefined, first, '', 'nothing', 3, null]) expect(applyLook(html, type, look), type).toBe(html)
      for (const look of others) {
        expect(applyLook(html, type, look)).toBe(html.replace('block-x', `block-x ${lookClass(type, look)}`))
        expect(applyLook('', type, look)).toBe('')
      }
    }
    expect(lookClass('Hero', 'split')).toBe('')
  })
})

describe('the stylesheet of the looks', () => {
  it('has rules for every look, and for nothing that is not one', () => {
    const named = new Set([...css.matchAll(/\.([a-z]+-look-[a-z]+)/g)].map((m) => m[1]))
    const all = mine.flatMap((def) => (LOOKS_BY_TYPE.get(def.type) ?? []).slice(1).map((look) => lookClass(def.type, look)))
    expect([...named].sort()).toEqual([...all].sort())
  })

  it('touches no section without a look: every selector names one, apart from the color of the marks', () => {
    const [marks, ...rules] = LOOKS_EXTENDED_CSS
    expect(marks).toBe('.block-section.bg-primary { --look-mark: var(--color-on-primary); }')
    for (const rule of rules) {
      const selectors = rule
        .replace(/@media[^{]+\{([\s\S]*)\}$/, '$1')
        .replace(/\{[^}]*\}/g, '\n')
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean)
      for (const list of selectors) {
        for (const part of selectorsOf(list)) expect(part, rule).toContain('-look-')
      }
    }
  })

  it('works from right to left and stands still', () => {
    expect(css).not.toMatch(/(?:margin|padding|border)-(?:left|right)|[^-](?:left|right):|text-align:\s*(?:left|right)/)
    expect(css).not.toMatch(/transform|animation|transition|@keyframes/)
    // four values on one line would put the side of the writing on the wrong side
    for (const [, value] of css.matchAll(/(?:margin|padding): ([^;}]+)/g)) {
      const parts = (value as string)
        .replace(/\([^)]*\)/g, '()')
        .replace('!important', '')
        .trim()
        .split(/\s+/)
      expect(parts.length === 4 && parts[1] !== parts[3], value).toBe(false)
    }
  })

  it('keeps every column narrow enough for a phone', () => {
    for (const [, least] of css.matchAll(/minmax\(([^,]+(?:\([^)]*\))?),/g)) expect(least).toMatch(/^(?:0|min\(100%)/)
    // more than two columns side by side only from a tablet up
    const phone = LOOKS_EXTENDED_CSS.filter((rule) => !rule.startsWith('@media')).join('\n')
    for (const [, columns] of phone.matchAll(/grid-template-columns: repeat\((\d+)/g)) expect(Number(columns)).toBeLessThanOrEqual(2)
  })

  it('is in the stylesheet of the site and of the canvas', () => {
    const canvas = buildCanvasCss(ALL_BUILTIN_THEMES[0] as never, undefined, '.ec-page')
    for (const rule of LOOKS_EXTENDED_CSS) expect(canvas).toContain(rule)
  })
})

describe('contrast', () => {
  const light = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    }) as [number, number, number]
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const ratio = (a: string, b: string) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05)

  it('holds for every pair of colors the looks put on each other, in all 14 themes', () => {
    expect(ALL_BUILTIN_THEMES).toHaveLength(14)
    for (const theme of ALL_BUILTIN_THEMES) {
      const c = applyOverrides(theme.tokens, undefined).color
      expect(ratio(c.onPrimary, c.primary), `${theme.id} words on the brand color`).toBeGreaterThanOrEqual(4.5)
      expect(ratio(c.text, c.surface), `${theme.id} words on a card`).toBeGreaterThanOrEqual(4.5)
      expect(ratio(c.textMuted, c.background), `${theme.id} quiet words on the page`).toBeGreaterThanOrEqual(4.5)
      expect(ratio(c.primary, c.background), `${theme.id} marks on the page`).toBeGreaterThanOrEqual(3)
      expect(ratio(c.primary, c.surface), `${theme.id} marks on a card`).toBeGreaterThanOrEqual(3)
    }
  })

  it('gives words a color of their own wherever a look changes what they stand on', () => {
    for (const rule of LOOKS_EXTENDED_CSS) {
      if (rule.includes('background: var(--color-primary)') && !rule.includes('hr {')) expect(rule).toContain('color: var(--color-on-primary)')
    }
  })
})

it('counts 67 blocks and 107 named looks, as before', () => {
  expect(FULL_BLOCK_REGISTRY.list()).toHaveLength(67)
  expect(FULL_BLOCK_REGISTRY.list().flatMap((def) => def.variants ?? [])).toHaveLength(107)
})
