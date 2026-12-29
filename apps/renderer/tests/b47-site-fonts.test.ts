// C1-04 / C1-05: a font the merchant chose is served by the site itself, only for the scripts its languages use.
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { ALL_BUILTIN_THEMES } from '../src/builtin-themes.ts'
import { compileStaticSiteRelease } from '../src/compiler.ts'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { FULL_BLOCK_REGISTRY } from '../src/extended-blocks.ts'
import { compileIncrementalSiteRelease } from '../src/incremental.ts'
import { siteFonts } from '../src/site-fonts.ts'

const names = (files: Readonly<Record<string, unknown>>) => Object.keys(files).sort()
const binary = (files: Readonly<Record<string, unknown>>) =>
  names(files)
    .filter((n) => n.endsWith('.woff2'))
    .map((n) => n.replace(/^assets\/fonts\//, '').replace(/\.[a-f0-9]{12}\.woff2$/, ''))

describe('the files a chosen font needs', () => {
  it('is nothing without a choice or for the system font', () => {
    expect(siteFonts({}, ['en'])).toBeNull()
    expect(siteFonts({ heading: 'system', body: 'system' }, ['en', 'ar'])).toBeNull()
  })

  it('follows the languages of the site', () => {
    const latin = siteFonts({ heading: 'manrope', body: 'manrope' }, ['en', 'zh-CN'])
    expect(binary(latin?.binaryFiles ?? {})).toEqual(['manrope-latin-ext-wght-normal', 'manrope-latin-wght-normal'])
    const all = siteFonts({ heading: 'noto-sans', body: 'noto-sans' }, ['en', 'ru', 'ar'])
    expect(binary(all?.binaryFiles ?? {})).toEqual([
      'noto-sans-arabic-arabic-wght-normal',
      'noto-sans-cyrillic-ext-wght-normal',
      'noto-sans-cyrillic-wght-normal',
      'noto-sans-latin-ext-wght-normal',
      'noto-sans-latin-wght-normal',
    ])
    // Inter has no Arabic: those pages fall back to the system font
    expect(binary(siteFonts({ body: 'inter' }, ['ar'])?.binaryFiles ?? {})).toEqual(['inter-latin-ext-wght-normal', 'inter-latin-wght-normal'])
    const plex = binary(siteFonts({ heading: 'ibm-plex-sans', body: 'ibm-plex-sans' }, ['ar'])?.binaryFiles ?? {})
    expect(plex.filter((n) => n.includes('arabic-arabic'))).toEqual([400, 600, 700].map((w) => `ibm-plex-sans-arabic-arabic-${w}-normal`))
  })

  // a browser picks by weight first and only then by character: two scripts share a family only under the same weights
  it('declares every script of a family under the same weights', () => {
    const css = siteFonts({ heading: 'ibm-plex-sans' }, ['en', 'ar'])?.css ?? ''
    const weights = (subset: string) =>
      [
        ...new Set([...css.matchAll(new RegExp(`font-weight:([0-9 ]+);src:url\\(fonts/[a-z-]+-${subset}-(?:wght|[0-9]{3})-normal`, 'g'))].map((m) => m[1])),
      ].sort()
    expect(weights('latin')).toEqual(['100 500', '501 600', '601 900'])
    expect(weights('arabic')).toEqual(weights('latin'))
  })

  it('names files after their content, keeps them on the site and ships the licence', () => {
    const fonts = siteFonts({ heading: 'manrope', body: 'noto-serif' }, ['en', 'ru'])
    if (!fonts) throw new Error('no fonts')
    for (const [name, file] of Object.entries(fonts.binaryFiles)) {
      expect(name).toContain(createHash('sha256').update(file.content).digest('hex').slice(0, 12))
    }
    const { css } = fonts
    expect(css).toContain("font-family:'Manrope'")
    expect(css).toContain("font-family:'Noto Serif'")
    expect(css).toContain('font-display:swap')
    expect(css).toContain('unicode-range:U+')
    expect(css).not.toMatch(/https?:|url\(\//)
    expect(names(fonts.files).filter((n) => n.includes('LICENSE'))).toEqual(['assets/fonts/LICENSE-manrope.txt', 'assets/fonts/LICENSE-noto-serif.txt'])
    expect(String(fonts.files['assets/fonts/LICENSE-manrope.txt']?.content)).toContain('SIL OPEN FONT LICENSE')
    // at most two, in the script of the page
    expect(fonts.preload('en')).toHaveLength(2)
    expect(fonts.preload('en').every((p) => p.includes('-latin-wght'))).toBe(true)
    expect(fonts.preload('ru').every((p) => p.includes('-cyrillic-wght'))).toBe(true)
  })
})

describe('a compiled site', () => {
  const compile = (font?: Record<string, string>) => {
    const input = buildDemoCompileInput()
    const settings = input.site.settings as { theme: { overrides?: Record<string, unknown> } }
    if (font) settings.theme.overrides = { font }
    const out = compileStaticSiteRelease(input, FULL_BLOCK_REGISTRY)
    return { ...out.files, ...out.binaryFiles }
  }

  it('is byte for byte what it was when the merchant chose no font', () => {
    const files = compile()
    expect(names(files).filter((n) => n.includes('font'))).toEqual([])
    expect(Object.values(files).some((f) => String(f.content).includes('assets/fonts'))).toBe(false)
  })

  it('puts the chosen fonts into the one site stylesheet and preloads two files on every page', () => {
    const files = compile({ heading: 'manrope', body: 'noto-serif' })
    const sheets = names(files).filter((n) => /^assets\/site\.[a-f0-9]{12}\.css$/.test(n))
    expect(sheets).toHaveLength(1)
    const css = String(files[sheets[0] ?? '']?.content)
    expect(css).toContain("font-family:'Manrope'")
    for (const [, url] of css.matchAll(/url\((fonts\/[^)]+)\)/g)) expect(files[`assets/${url}`]?.contentType).toBe('font/woff2')
    const pages = names(files).filter((n) => n.endsWith('.html'))
    expect(pages.length).toBeGreaterThan(3)
    for (const page of pages) {
      const html = String(files[page]?.content)
      expect(html.match(/<link rel="preload" as="font" type="font\/woff2" href="\/assets\/fonts\/[^"]+" crossorigin>/g)?.length).toBe(2)
    }
  })

  it('carries the font files through an incremental rebuild too', () => {
    const input = buildDemoCompileInput()
    ;(input.site.settings as { theme: { overrides?: unknown } }).theme.overrides = { font: { body: 'inter' } }
    const full = compileStaticSiteRelease(input, FULL_BLOCK_REGISTRY)
    const next = compileIncrementalSiteRelease(full, input, input, FULL_BLOCK_REGISTRY).artifact
    expect(next.files).toEqual(full.files)
    expect(Object.keys(next.binaryFiles ?? {})).toEqual(Object.keys(full.binaryFiles ?? {}))
  })

  it.each(ALL_BUILTIN_THEMES.map((t) => [t.id, t] as const))('%s: once a font is chosen, every family the site uses is served', (_, theme) => {
    const input = buildDemoCompileInput()
    ;(input.site.settings as { theme: { overrides?: unknown } }).theme.overrides = { font: { heading: theme.tokens.font.heading } }
    const out = compileStaticSiteRelease({ ...input, theme }, FULL_BLOCK_REGISTRY)
    const css = out.files[out.hashedCssPath]?.content ?? ''
    for (const family of [theme.tokens.font.heading, theme.tokens.font.body]) {
      const prefix = family === 'source-sans' ? 'source-sans-3' : family
      if (family !== 'system') expect(Object.keys(out.binaryFiles ?? {}).some((n) => n.startsWith(`assets/fonts/${prefix}-latin-`))).toBe(true)
    }
    if ([theme.tokens.font.heading, theme.tokens.font.body].some((f) => f !== 'system')) expect(css).toContain('@font-face')
  })
})
