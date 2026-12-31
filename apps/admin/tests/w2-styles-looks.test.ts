// @vitest-environment happy-dom
// The editor offers every look that a section has, the present one first, and each keeps what the merchant wrote. A rule
// that makes a look what it is touches no section on which nobody chose a look. (c3-section-choices.test.ts holds the rest:
// it is locked, and it also says that Faq has no looks.)
import { createHash } from 'node:crypto'
import { ALL_BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { buildEditorCss } from '@platform/renderer/storefront-css'
import { describe, expect, it } from 'vitest'
import { defaultBaseTheme } from '@/editor/block-preview'
import { sampleProps } from '@/editor/section-catalog'
import { looksOf } from '@/editor/section-choices'
import { thumbnailBlock, thumbnailHtml } from '@/editor/section-thumbnail'
import { variantDisplayMeta } from '@/editor/variant-picker'
import baseline from '../../renderer/tests/w2-styles-baseline.json'
import { content, LOOKS, lookKey, resolved } from '../../renderer/tests/w2-styles-fixture'

const props = (type: string, locale: 'en' | 'zh-CN' = 'en') => {
  const def = FULL_BLOCK_REGISTRY.get(type)
  if (!def) throw new Error(type)
  return { ...sampleProps(def, locale), id: 'x' }
}
const ids = (type: string, own: Record<string, unknown>, theme = defaultBaseTheme()) => looksOf(type, own, 'en', { theme })?.options.map((o) => o.id) ?? []
const DECLARED = FULL_BLOCK_REGISTRY.list().filter((def) => (def.variants?.length ?? 0) > 1)

describe('the looks on offer', () => {
  it.each(DECLARED.map((def) => [def.type, def.variants ?? []] as const))('%s: every declared look, as it is added from the library', (type, looks) => {
    expect([...ids(type, props(type))].sort()).toEqual([...looks].sort())
  })

  it.each(Object.entries(LOOKS))('%s: all its looks, the present one first and in use', (type, looks) => {
    for (const locale of ['en', 'zh-CN'] as const) {
      const offered = looksOf(type, props(type, locale), locale)
      expect(
        offered?.options.map((o) => o.id),
        locale,
      ).toEqual(looks)
      expect(offered?.current, locale).toBe(looks[0])
    }
  })

  it.each(Object.entries(LOOKS))('%s: the same looks in each of the 14 themes', (type, looks) => {
    expect(ALL_BUILTIN_THEMES).toHaveLength(14)
    for (const theme of ALL_BUILTIN_THEMES) expect(ids(type, props(type), theme), theme.id).toEqual(looks)
  })

  it.each(Object.entries(LOOKS))('%s: no look hides words that the merchant wrote', (type, looks) => {
    for (const locale of ['en', 'zh-CN'] as const) {
      const offered = looksOf(type, { ...resolved(content(type, locale)), id: 'x' }, locale)
      expect(
        offered?.options.map((o) => [o.id, o.hidesText]),
        locale,
      ).toEqual(looks.map((look) => [look, false]))
    }
  })

  it.each(Object.entries(LOOKS))('%s: choosing a look sets that one setting, which the page may hold, and can be taken back', (type, looks) => {
    const own = { ...content(type, 'en'), id: 'x' }
    const def = FULL_BLOCK_REGISTRY.get(type)
    const key = lookKey(type)
    const offered = looksOf(type, own, 'en')?.options ?? []
    expect(offered).toHaveLength(looks.length)
    for (const option of offered) {
      const next = option.apply(own)
      expect(next).toEqual({ ...own, [key]: option.id })
      const { id: _id, _variant, ...stored } = next
      expect(def?.props.safeParse(stored).success, option.id).toBe(true)
      expect(looksOf(type, next, 'en')?.current).toBe(option.id)
      expect(offered[0]?.apply(next)).toEqual({ ...own, [key]: looks[0] })
    }
  })

  it.each(Object.entries(LOOKS))('%s: each look has a name in English and in Chinese, no slug', (type, looks) => {
    for (const locale of ['en', 'zh-CN'] as const) {
      const names = looks.map((look) => variantDisplayMeta(type, look, locale).label)
      expect(new Set(names).size, locale).toBe(looks.length)
      for (const [n, name] of names.entries()) {
        if (locale === 'zh-CN') expect(name).toMatch(/\p{Script=Han}/u)
        else expect(name, `${looks[n]}`).toMatch(/^[A-Z]/)
      }
    }
  })
})

describe('a section on which nobody chose a look', () => {
  // existing sites showed each step's number twice ("1. 1."): the one accepted change to a section without a chosen look
  const accepted = (selector: string, body: string) => selector === '.block-oem li' && /^\s*list-style:\s*none;?\s*$/.test(body)
  /** Selectors of the rules that were not there before, those inside @media too */
  const added = (sheet: string) => {
    const before = new Set([...baseline.rules, ...baseline.chat])
    const css = sheet
      .split('\n')
      .filter((rule) => !before.has(createHash('sha256').update(rule).digest('hex').slice(0, 16)))
      .join('\n')
      .replace(/\/\*[\s\S]*?\*\//g, '')
    return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter((m) => !accepted((m[1] as string).trim(), m[2] as string))
      .map((m) => (m[1] as string).trim())
      .filter((selector) => selector.startsWith('.') || selector.startsWith(':') || selector.startsWith('['))
  }

  const SHEET = buildEditorCss(defaultBaseTheme(), undefined, '.page')
  /** The new rules that reach a section without a chosen look */
  function reaching(sheet: string): string[] {
    const rules = added(sheet)
    expect(rules.length, 'rules for the looks').toBeGreaterThan(0)
    const touched: string[] = []
    for (const type of Object.keys(LOOKS)) {
      const block = thumbnailBlock(type, 'en', { content: { ...resolved(content(type, 'en')), id: 'x' } })
      document.body.innerHTML = `<div class="page site-main">${block ? thumbnailHtml([block], 'en') : ''}</div>`
      const drawn = [...document.querySelectorAll('.page > *, .page > * *')]
      expect(drawn.length, type).toBeGreaterThan(0)
      for (const selector of rules) {
        const plain = selector.replace(/::[\w-]+(\([^)]*\))?/g, '')
        if (drawn.some((element) => element.matches(plain))) touched.push(`${type}: ${selector}`)
      }
    }
    return touched
  }

  it('there are rules for the looks, and none of them applies to it', () => {
    expect(reaching(SHEET)).toEqual([])
  })

  it.each([
    ['.block-oem li { list-style: none; color: red; }', '.block-oem li'],
    ['.block-oem li { list-style: square; }', '.block-oem li'],
    ['.block-oem li { padding: 0; }', '.block-oem li'],
    ['.block-oem li, .block-oem p { list-style: none; }', '.block-oem li, .block-oem p'],
    ['.block-oem ol { list-style: none; }', '.block-oem ol'],
    ['@media (min-width: 48rem) { .block-oem li { margin: 0; } }', '.block-oem li'],
  ])('only the double number of a step may go: %s is noticed', (rule, selector) => {
    expect(reaching(`${SHEET}\n${rule}`)).toContain(`OemProcess: ${selector}`)
  })
})
