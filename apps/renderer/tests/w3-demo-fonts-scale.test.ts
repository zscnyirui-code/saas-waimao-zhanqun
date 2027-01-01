// A demo looks like itself on a live page: the site serves the fonts its theme is set in, and its headings follow the
// theme's own scale. Only the twenty demo themes do this; every other site stays byte for byte what it was.
import { createHash } from 'node:crypto'
import type { PageData, Theme, ThemeOverrides } from '@platform/sitespec'
import { beforeAll, describe, expect, it } from 'vitest'
import { DEVICE_CSS } from '../src/block-devices.ts'
import { DEMO_THEMES } from '../src/builtin-demo-themes.ts'
import { buildT01LightingCompileInput } from '../src/builtin-template-t01.ts'
import { ALL_BUILTIN_THEMES } from '../src/builtin-themes.ts'
import { type CompileInput, compileStaticSiteRelease } from '../src/compiler.ts'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { FULL_BLOCK_REGISTRY } from '../src/extended-blocks.ts'
import { compileIncrementalSiteRelease } from '../src/incremental.ts'
import { auditCompiledReleasePerformance, MAX_COMPRESSED_SCRIPT_BYTES, MAX_DEFERRED_MOTION_BYTES } from '../src/perf-audit.ts'
import { buildEditorCss } from '../src/storefront-css.ts'
import type { CompiledReleaseArtifact } from '../src/types.ts'
import { type BuiltinDemo, buildBlocks, DEMO_IDS, DEMO_LOCALES, demoCompileInput, loadDemos, looksOf } from './w2-demos-rules.ts'
import { CASES, content, LOCALES, publish, withLook } from './w2-styles-fixture.ts'
import baseline from './w3-demo-fonts-scale-baseline.json' with { type: 'json' }
import { type El, parsePage, pixels, readRules, sizeReader, specificity } from './w3-font-sizes.ts'

// ---------------------------------------------------------------- the sites

/** What each demo is set in, written down here so that a demo that loses its font fails */
const FONTS: Readonly<Record<string, readonly string[]>> = {
  demo1: ['noto-serif', 'source-sans'],
  demo2: ['ibm-plex-sans'],
  demo3: ['noto-serif'],
  demo4: ['inter', 'noto-serif'],
  demo5: ['ibm-plex-sans'],
  demo6: ['manrope', 'noto-serif'],
  demo7: ['manrope'],
  demo8: ['inter'],
  demo9: ['source-sans'],
  demo10: ['noto-sans', 'noto-serif'],
  demo11: ['inter', 'manrope'],
  demo12: ['ibm-plex-sans', 'noto-sans'],
  demo13: ['manrope'],
  demo14: ['noto-serif', 'source-sans'],
  demo15: ['inter'],
  demo16: ['manrope', 'noto-serif'],
  demo17: ['noto-sans', 'source-sans'],
  demo18: ['ibm-plex-sans', 'noto-sans'],
  demo19: ['manrope', 'noto-sans'],
  demo20: ['inter', 'manrope'],
}
const NAMES: Readonly<Record<string, string>> = {
  inter: 'Inter',
  'noto-sans': 'Noto Sans',
  'noto-serif': 'Noto Serif',
  'source-sans': 'Source Sans 3',
  'ibm-plex-sans': 'IBM Plex Sans',
  manrope: 'Manrope',
}
/** The families that have Arabic letters, and what their files are called */
const ARABIC: Readonly<Record<string, string>> = { 'noto-sans': 'noto-sans-arabic-', 'ibm-plex-sans': 'ibm-plex-sans-arabic-' }

let demos: readonly BuiltinDemo[] = []
beforeAll(async () => {
  demos = (await loadDemos()).demos
})
const themeOf = (id: string): Theme => {
  const theme = DEMO_THEMES.find((t) => t.id === id)
  if (!theme) throw new Error(`no theme ${id}`)
  return theme
}
type Options = { readonly overrides?: ThemeOverrides; readonly locales?: readonly string[]; readonly theme?: Theme; readonly first?: PageData['content'] }
/** The demo as a shop publishes it, with what the merchant chose on top */
function siteOf(id: string, { overrides, locales, theme = themeOf(id), first = [] }: Options = {}): CompileInput {
  const demo = demos.find((d) => d.id === id)
  if (!demo) throw new Error(`no demo ${id}`)
  const input = structuredClone(demoCompileInput(demo, theme)) as CompileInput
  const settings = input.site.settings as unknown as { theme: { overrides?: ThemeOverrides }; locales: readonly string[] }
  if (overrides) settings.theme.overrides = overrides
  if (locales) settings.locales = locales
  for (const page of input.site.pages) {
    const document = page.document as { locales: Record<string, PageData> }
    if (locales) document.locales = Object.fromEntries(Object.entries(document.locales).filter(([locale]) => locales.includes(locale)))
    if (page.type !== 'HOME') continue
    for (const [locale, data] of Object.entries(document.locales)) document.locales[locale] = { ...data, content: [...first, ...data.content] }
  }
  return input
}
/** A section for which the merchant chose a font of its own */
const ownFontBlock = {
  type: 'Hero',
  props: { ...structuredClone(FULL_BLOCK_REGISTRY.get('Hero')?.defaults), headline: 'Lamps', id: 'own', _v: 1, _style: { font: 'inter' } },
}
/** The same site after the merchant changed the title of its English home page */
const retitled = (input: CompileInput, title = 'A new title'): CompileInput => {
  const next = structuredClone(input)
  const home = next.site.pages.find((page) => page.type === 'HOME')?.document as { locales: Record<string, PageData> }
  const data = home.locales.en as PageData
  home.locales.en = { ...data, root: { props: { ...data.root.props, title } } } as PageData
  return next
}
const compile = (input: CompileInput) => compileStaticSiteRelease(input, FULL_BLOCK_REGISTRY)
const sheetOf = (site: CompiledReleaseArtifact) => String(site.files[site.hashedCssPath]?.content ?? '')
const pagesOf = (site: CompiledReleaseArtifact) => Object.entries(site.files).filter(([name]) => name.endsWith('.html'))
const fontFiles = (site: CompiledReleaseArtifact) => Object.keys(site.binaryFiles ?? {}).filter((name) => name.endsWith('.woff2'))
const familiesIn = (css: string) =>
  [...new Set([...css.matchAll(/@font-face\s*\{[^}]*font-family:\s*["']?([^"';]+)/g)].map(([, name]) => name as string))].sort()
const namesOf = (families: readonly string[]) => families.map((family) => NAMES[family] as string).sort()
const preloads = (html: string) =>
  (html.match(/<link\b[^>]*>/g) ?? [])
    .filter((tag) => /rel="preload"/.test(tag) && /as="font"/.test(tag))
    .map((tag) => /href="\/([^"]+)"/.exec(tag)?.[1] ?? tag)

/**
 * Everything a browser needs to draw these families, from this site and from nowhere else. A page may ask for at most two of
 * them early. Once the merchant chose a font it does (b47-site-fonts). A demo as it comes may not: w2-demos-compiled (locked)
 * follows every address of its pages and knows no font files, so how many it asks for is not said here.
 */
function expectServed(site: CompiledReleaseArtifact, families: readonly string[], where: string, chosen = false): void {
  const css = sheetOf(site)
  expect(familiesIn(css), where).toEqual(namesOf(families))
  const named = new Set<string>()
  for (const [face] of css.matchAll(/@font-face\s*\{[^}]*\}/g)) {
    expect(face, where).toMatch(/font-display:\s*swap/)
    const addresses = [...face.matchAll(/url\(\s*["']?([^"')]+)/g)].map(([, address]) => address as string)
    expect(addresses.length, `${where}: ${face}`).toBeGreaterThan(0)
    for (const address of addresses) {
      expect(address, `${where}: a font of somebody else`).not.toMatch(/^(?:[a-z]+:|\/\/)/i)
      const name = new URL(address, `https://site.test/${site.hashedCssPath}`).pathname.slice(1)
      const file = site.binaryFiles?.[name]
      expect(file?.contentType, `${where}: ${name} is not in the release`).toBe('font/woff2')
      const bytes = Buffer.from(file?.content ?? [])
      expect(bytes.subarray(0, 4).toString('latin1'), name).toBe('wOF2')
      expect(bytes.readUInt32BE(8), `${name} is cut`).toBe(bytes.length)
      named.add(name)
    }
  }
  expect(fontFiles(site).sort(), `${where}: files nobody asks for`).toEqual([...named].sort())
  const licences = Object.keys(site.files).filter((name) => /LICENSE/.test(name))
  expect(licences.sort(), where).toEqual(families.map((family) => `assets/fonts/LICENSE-${family}.txt`).sort())
  for (const name of licences) expect(String(site.files[name]?.content), name).toMatch(/SIL OPEN FONT LICENSE/i)

  for (const [name, { content: html }] of pagesOf(site)) {
    const early = preloads(html)
    expect(early.length, `${where} ${name}: fonts fetched early`).toBeLessThanOrEqual(Math.min(2, families.length))
    if (chosen) expect(early.length, `${where} ${name}: fonts fetched early`).toBe(Math.min(2, families.length))
    for (const file of early) expect(named.has(file), `${where} ${name}: ${file}`).toBe(true)
    expect(html, `${where} ${name}`).not.toMatch(/fonts\.(?:googleapis|gstatic|bunny)|use\.typekit/)
    // the styles of the page have the fonts, whether it is set in the site's stylesheet or in one of its own
    const sheets = [...html.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*href="\/([^"]+)"/g)].map(([, sheet]) =>
      String(site.files[sheet as string]?.content ?? ''),
    )
    expect(familiesIn(sheets.join('\n')), `${where} ${name}`).toEqual(namesOf(families))
  }
}

// ---------------------------------------------------------------- A: the fonts

describe('the fonts of a demo on its published site', () => {
  it('are written down for all twenty', () => {
    expect(Object.keys(FONTS)).toEqual(DEMO_IDS)
    for (const { id, tokens } of DEMO_THEMES) {
      expect([...new Set([tokens.font.heading, tokens.font.body])].filter((font) => font !== 'system').sort(), id).toEqual(FONTS[id])
    }
  })

  it.each(DEMO_IDS)(
    '%s: every family is served by the site, in the one site stylesheet',
    (id) => {
      const site = compile(siteOf(id))
      expect(Object.keys(site.files).filter((name) => /^assets\/site\.\w+\.css$/.test(name))).toEqual([site.hashedCssPath])
      expectServed(site, FONTS[id] as string[], id)
    },
    60_000,
  )

  it.each(DEMO_IDS)(
    '%s: Arabic pages get Arabic letters where the family has them, Chinese pages keep the system fonts',
    (id) => {
      const site = compile(siteOf(id))
      const families = FONTS[id] as string[]
      const arabic = fontFiles(site).filter((name) => /-arabic-/.test(name))
      for (const family of families)
        expect(
          arabic.some((name) => name.includes(`/${ARABIC[family]}`)),
          `${id} ${family}`,
        ).toBe(family in ARABIC)
      expect(fontFiles(site).filter((name) => /chinese|japanese|korean|-(?:sc|tc|jp|kr)-|cyrillic|vietnamese/.test(name))).toEqual([])

      // what a page asks for early is in the letters of its own language
      const { heading } = themeOf(id).tokens.font
      const chosen = compile(siteOf(id, { overrides: { font: { heading } } }))
      const [ar, zh] = ['ar', 'zh-CN'].map((locale) => preloads(String(chosen.files[`${locale}/index.html`]?.content))) as [string[], string[]]
      expect(
        ar.filter((name) => /-arabic-/.test(name)),
        id,
      ).toHaveLength(families.filter((family) => family in ARABIC).length)
      expect(zh, id).toHaveLength(families.length)
      expect(
        zh.every((name) => /-latin-wght/.test(name)),
        id,
      ).toBe(true)

      // a shop without Arabic pages carries no Arabic files
      expect(fontFiles(compile(siteOf(id, { locales: ['en', 'zh-CN'] }))).filter((name) => /-arabic-/.test(name))).toEqual([])
    },
    60_000,
  )

  it.each([
    ['another heading', 'demo1', { font: { heading: 'inter' } }, ['inter', 'source-sans']],
    ['another text font', 'demo10', { font: { body: 'manrope' } }, ['manrope', 'noto-serif']],
    ['both fonts', 'demo18', { font: { heading: 'noto-serif', body: 'inter' } }, ['inter', 'noto-serif']],
    ['one font for both', 'demo4', { font: { heading: 'inter' } }, ['inter']],
    ['the system font for the text', 'demo6', { font: { body: 'system' } }, ['noto-serif']],
    ['a font where the demo had the system one', 'demo5', { font: { body: 'noto-sans' } }, ['ibm-plex-sans', 'noto-sans']],
    ['only a colour', 'demo12', { color: { primary: '#ffffff' } }, ['ibm-plex-sans', 'noto-sans']],
  ] as const)(
    'the merchant chose %s (%s): that is what is served, and nothing that is not used',
    (_, id, overrides, families) => {
      expectServed(compile(siteOf(id, { overrides })), families, id, 'font' in overrides)
    },
    60_000,
  )

  it('is no file at all once the merchant chose the system font for everything', () => {
    const site = compile(siteOf('demo1', { overrides: { font: { heading: 'system', body: 'system' } } }))
    expect(fontFiles(site)).toEqual([])
    expect(Object.values(site.files).some(({ content: text }) => /@font-face|assets\/fonts/.test(String(text)))).toBe(false)
  })

  it('stays when a block has a font of its own, and that one is not fetched early', () => {
    const input = siteOf('demo3', { first: [ownFontBlock] as unknown as PageData['content'] })
    const site = compile(input)
    expect(familiesIn(sheetOf(site))).toEqual(['Inter', 'Noto Serif'])
    for (const [name, { content: html }] of pagesOf(site)) {
      expect(preloads(html).length, name).toBeLessThanOrEqual(1)
      for (const early of preloads(html)) expect(early, name).toContain('/noto-serif-')
    }
  })
})

describe('an incremental build of a demo', () => {
  const same = (next: CompiledReleaseArtifact, whole: CompiledReleaseArtifact) => {
    expect(Object.keys(next.files).sort()).toEqual(Object.keys(whole.files).sort())
    expect(next.files).toEqual(whole.files)
    expect(Object.keys(next.binaryFiles ?? {}).sort()).toEqual(Object.keys(whole.binaryFiles ?? {}).sort())
  }

  it('has the same fonts after a page changed', () => {
    const input = siteOf('demo17')
    const next = retitled(input)
    const { artifact, reusedPageIds } = compileIncrementalSiteRelease(compile(input), input, next, FULL_BLOCK_REGISTRY)
    expect(reusedPageIds.length).toBeGreaterThan(0)
    expectServed(artifact, FONTS.demo17 as string[], 'demo17')
    same(artifact, compile(next))
  }, 60_000)

  it.each([
    ['from a plain style to a demo', 'lighting-studio', 'demo1', ['noto-serif', 'source-sans']],
    ['from one demo to another', 'demo1', 'demo11', ['inter', 'manrope']],
    ['from a demo back to a plain style', 'demo1', 'lighting-studio', []],
  ] as const)(
    'follows the shop %s on every page',
    (_, from, to, families) => {
      const theme = (id: string) => [...DEMO_THEMES, ...ALL_BUILTIN_THEMES].find((t) => t.id === id) as Theme
      const [before, after] = [siteOf('demo1', { theme: theme(from) }), siteOf('demo1', { theme: theme(to) })]
      const { artifact } = compileIncrementalSiteRelease(compile(before), before, after, FULL_BLOCK_REGISTRY)
      expect(familiesIn(sheetOf(artifact))).toEqual(namesOf(families))
      for (const [name, { content: html }] of pagesOf(artifact)) expect(preloads(html).length, name).toBeLessThanOrEqual(families.length)
      same(artifact, compile(after))
    },
    60_000,
  )
})

// ---------------------------------------------------------------- B: the sizes of the headings

describe('the reader of sizes', () => {
  it('works sizes out as a browser does', async () => {
    expect(pixels('calc(clamp(1rem, 2vw + 10px, 40px) * 1.5)', 10, 1000)).toBe(45)
    expect(pixels('max(1.5em, calc(12px * pow(2, 2)))', 20, 1000)).toBe(48)
    expect(() => pixels('1.5furlongs', 16, 1000)).toThrow()
    expect([':where(.a .b) h1', '.a :is(h1, .b)', '#x .a:not(.b) h1'].map(specificity)).toEqual([1, 2_000, 1_002_001])
    expect(readRules('@font-face{font-size:1px} @keyframes a { from { font-size: 1px } } a, b { color: red; font-size: 2px }')).toHaveLength(2)
    const page = await parsePage('<body><h1>A</h1><div class="c" style="font-size:20px"><h1>B</h1><h2>C</h2><small>D</small></div></body>')
    const css =
      ':root { --big: calc(var(--base) * 2); --base: 10px } h1 { font-size: var(--big) } @media (max-width: 30rem) { .c h1 { font-size: 11px } } .c { --big: 1em }'
    const sizes = (width: number) => [...page.querySelectorAll('h1, h2, small')].map((el) => Math.round(sizeReader(css, width)(el) * 10) / 10)
    expect(sizes(1000)).toEqual([20, 20, 30, 16.7])
    expect(sizes(400)).toEqual([20, 11, 30, 16.7])
  })
})

const WIDE = 1440
const PHONE = 390
const HEADINGS = 'h1, h2, h3, h4, h5, h6'
const LEVELS = ['h1', 'h2', 'h3'] as const
const probe = (level: string, style?: object) => ({
  type: 'Heading',
  props: { text: `Plain ${level}`, level, align: 'start', id: `probe-${level}${style ? '-own' : ''}`, _v: 1, ...(style ? { _style: style } : {}) },
})
/** The home page of a demo with a plain heading of each level on it */
async function drawn(id: string, options: Options = {}) {
  const site = compile(
    siteOf(id, { locales: ['en'], ...options, first: [probe('h2'), probe('h3'), ...(options.first ?? [])] as unknown as PageData['content'] }),
  )
  const page = await parsePage(String(site.files['index.html']?.content))
  const css = sheetOf(site)
  const at = (width: number) => {
    const read = sizeReader(css, width)
    const size = (selector: string) => {
      const el = page.querySelector(selector)
      if (!el) throw new Error(`${id}: no ${selector}`)
      return read(el)
    }
    return { body: size('body'), h1: size('h1'), h2: size('#probe-h2 h2, h2#probe-h2'), h3: size('#probe-h3 h3, h3#probe-h3'), size, read }
  }
  return { site, page, css, at }
}

/** How wide a word of a heading is at most, in parts of its size. Measured in Chromium over every heading of the demos, in the
 *  font and weight of each: 0.66 a letter in short words ("Welcome"), 0.53 in words of ten letters and more ("categories") */
const wordWidth = (word: string) => [...word].length * ([...word].length < 10 ? 0.67 : 0.55)
/** The window of a phone without the 16 px on both sides that every section keeps free */
const ROOM = PHONE - 32

/** Says where a browser may break a word of an element: `overflow-wrap` after cascade and inheritance. The reader of rules keeps
 *  custom properties, so the property is handed to it under such a name. */
function breakReader(css: string): (el: El) => string {
  const name = '--overflow-wrap'
  const rules = readRules(css.replace(/(?<![\w-])(?:overflow-wrap|word-wrap)(?=\s*:)/g, name)).flatMap(({ selector, weight, declarations }) =>
    declarations.flatMap(([key, value, important]) => (key === name ? [{ selector, value, rank: weight + (important ? 1e12 : 0) }] : [])),
  )
  const read = (el: El): string => {
    let [won, rank] = ['inherit', -1]
    for (const rule of rules) if (rule.rank >= rank && el.matches(rule.selector)) [won, rank] = [rule.value, rule.rank]
    if (won !== 'inherit' && won !== 'unset') return won
    return el.parentElement ? read(el.parentElement) : 'normal'
  }
  return read
}

describe('a long word in a heading of a demo', () => {
  it('is followed through rules and inheritance', async () => {
    const page = await parsePage('<body><h1>A</h1><div class="c"><h2>B</h2><h3>C</h3></div></body>')
    const read = breakReader(
      '.c h3 { word-wrap: normal } .c { overflow-wrap: anywhere } h1, h3 { color: red; overflow-wrap: break-word } h2 { overflow-wrap: unset }',
    )
    expect([...page.querySelectorAll(HEADINGS)].map(read)).toEqual(['break-word', 'anywhere', 'normal'])
  })

  // `break-word` breaks a word too, but still counts its whole length when a card in a row is given its width: the page of a
  // phone then scrolls sideways. Every page allows `anywhere` already, and so must every heading, whatever its size.
  it.each(DEMO_IDS)('%s: may be broken anywhere, in every look of the chat launcher too, on the page and in the editor', async (id) => {
    const looks = ['launchers', 'floating', 'inline-card']
    const launchers = buildBlocks(
      looks.map((look) => ({ type: 'ChatLauncher', look, props: { title: 'Beleuchtungslösungen' } })),
      'en',
      'chat',
    )
    const { site, page } = await drawn(id, { first: launchers as unknown as PageData['content'] })
    const sheets = Object.entries(site.files).filter(([name]) => name.endsWith('.css'))
    for (const [where, css] of [
      ['page', sheets.map(([, { content: text }]) => text).join('\n')],
      ['editor', buildEditorCss(themeOf(id), undefined, 'body')],
    ] as const) {
      const read = breakReader(css)
      for (const [n, look] of looks.entries()) {
        const title = page.querySelector(`[id="chat-${n + 1}"] h2`)
        expect(title?.textContent, look).toBe('Beleuchtungslösungen')
        expect(read(title as El), `${id} ${where}: ChatLauncher ${look}`).toBe('anywhere')
      }
      const weaker = [...page.querySelectorAll(HEADINGS)].filter((heading) => read(heading) !== 'anywhere')
      expect(
        weaker.map((heading) => `${heading.tagName} ${heading.textContent}`),
        `${id} ${where}`,
      ).toEqual([])
    }
  })
})

describe('the headings of a demo', () => {
  it.each(DEMO_IDS)(
    '%s: each level is larger than the next by the scale of the theme',
    async (id) => {
      const { baseSize, scale } = themeOf(id).tokens.font
      const { body, h1, h2, h3 } = (await drawn(id)).at(WIDE)
      expect(body).toBe(baseSize)
      // the rule the buyer pages follow already (c1-theme-heading-font-scale)
      expect(Math.abs(h1 / h2 / scale - 1), `${id}: h1 ${h1} px, h2 ${h2} px, scale ${scale}`).toBeLessThan(0.02)
      expect(Math.abs(h2 / h3 / scale - 1), `${id}: h2 ${h2} px, h3 ${h3} px, scale ${scale}`).toBeLessThan(0.02)
      expect(h3).toBeGreaterThanOrEqual(body)
    },
    60_000,
  )

  it('differ to the eye between two demos with the same text size and another scale', async () => {
    const sizes = new Map<string, number>()
    for (const id of DEMO_IDS) {
      const { body, h1 } = (await drawn(id)).at(WIDE)
      sizes.set(id, h1 / body)
    }
    let compared = 0
    for (const a of DEMO_THEMES) {
      for (const b of DEMO_THEMES) {
        const [x, y] = [a.tokens.font, b.tokens.font]
        const [mine, other] = [sizes.get(a.id) as number, sizes.get(b.id) as number]
        if (x.scale === y.scale) expect(Math.abs(mine - other), `${a.id} / ${b.id}`).toBeLessThan(0.02)
        if (x.scale - y.scale < 0.05) continue
        compared++
        expect(mine / other, `${a.id} (${x.scale}) / ${b.id} (${y.scale})`).toBeGreaterThan(1.08)
      }
    }
    expect(compared).toBeGreaterThan(50)
  }, 120_000)

  it.each(DEMO_IDS)(
    '%s: fit a phone, in order, and never grow there',
    async (id) => {
      const site = compile(siteOf(id))
      const css = sheetOf(site)
      const { at } = await drawn(id)
      const [wide, phone] = [at(WIDE), at(PHONE)]
      expect(phone.body).toBe(wide.body)
      expect(phone.h1).toBeGreaterThan(phone.h2)
      expect(phone.h2).toBeGreaterThan(phone.h3)
      expect(phone.h3).toBeGreaterThanOrEqual(phone.body)
      for (const level of LEVELS) expect(phone[level], level).toBeLessThanOrEqual(wide[level])
      // a long word of a trade, which has room in the largest headline of today (36 px), still has it
      expect(wordWidth('Electromechanical') * phone.h1, `${id}: a headline of ${phone.h1} px`).toBeLessThanOrEqual(ROOM)
      // the longest word of every heading of every page has room in one line
      const read = sizeReader(css, PHONE)
      for (const [name, { content: html }] of pagesOf(site).filter(([file]) => !/^(?:zh-CN|zh-TW)\//.test(file))) {
        if (!html.includes(`href="/${site.hashedCssPath}"`)) continue
        const main = (await parsePage(html)).querySelector('main')
        for (const heading of main?.querySelectorAll(HEADINGS) ?? []) {
          const longest = Math.max(...(heading.textContent ?? '').split(/[\s\u200b-]+/).map(wordWidth))
          expect(longest * read(heading), `${id} ${name}: "${heading.textContent}" at ${read(heading)} px`).toBeLessThanOrEqual(ROOM)
        }
      }
    },
    60_000,
  )

  it.each(DEMO_IDS)(
    '%s: none is smaller than the text, on any page, in any language, on any device',
    async (id) => {
      const { baseSize } = themeOf(id).tokens.font
      const site = compile(siteOf(id))
      const css = sheetOf(site)
      let seen = 0
      for (const [name, { content: html }] of pagesOf(site)) {
        if (!html.includes(`href="/${site.hashedCssPath}"`)) continue
        const page = await parsePage(html)
        for (const width of [PHONE, 800, WIDE]) {
          const read = sizeReader(css, width)
          for (const heading of page.querySelectorAll('main :is(h1, h2, h3, h4, h5, h6)')) {
            seen++
            expect(read(heading), `${id} ${name} at ${width}: ${heading.tagName} "${heading.textContent?.slice(0, 40)}"`).toBeGreaterThanOrEqual(
              baseSize - 0.01,
            )
          }
        }
      }
      expect(seen).toBeGreaterThan(100)
    },
    120_000,
  )

  it.each(['demo2', 'demo7', 'demo14'])(
    '%s: the text size of a block still sets its headings, on a phone too',
    async (id) => {
      const { baseSize } = themeOf(id).tokens.font
      const section = (type: string, _style?: object) => ({
        type,
        props: { ...content(type, 'en'), id: `own-${type}-${_style ? 'sized' : 'plain'}`, _v: 1, ...(_style ? { _style } : {}) },
      })
      for (const size of [32, 14]) {
        const style = { fontSize: size }
        const blocks = ['CtaBanner', 'FeatureStrip'].flatMap((type) => [section(type), section(type, style)])
        const { page, at } = await drawn(id, { first: [probe('h2', style), probe('h3', style), ...blocks] as unknown as PageData['content'] })
        for (const width of [PHONE, WIDE]) {
          const { size: sizeOf } = at(width)
          // a heading that stands alone is the block: it has the size the merchant chose
          for (const level of ['h2', 'h3']) expect(sizeOf(`#probe-${level}-own`), `${id} ${level} at ${width}`).toBe(size)
          // in a section every heading grows or shrinks with the text around it
          for (const [inside, type] of [
            ['h2', 'CtaBanner'],
            ['h3', 'FeatureStrip'],
          ]) {
            expect(page.querySelector(`#own-${type}-sized ${inside}`), `${type} ${inside}`).not.toBeNull()
            const [own, before] = [sizeOf(`#own-${type}-sized ${inside}`), sizeOf(`#own-${type}-plain ${inside}`)]
            expect(sizeOf(`#own-${type}-sized`)).toBe(size)
            expect(own / before, `${id} ${type} ${inside} at ${width}: ${own} px beside ${before} px`).toBeCloseTo(size / baseSize, 2)
            expect(own).toBeGreaterThanOrEqual(size)
          }
        }
      }
    },
    60_000,
  )

  it('leave the settings per device as they are', async () => {
    const hidden = { ...probe('h2'), props: { ...probe('h2').props, id: 'hidden', _devices: { phone: { hide: true }, desktop: { move: 1 } } } }
    const { css, page } = await drawn('demo7', { first: [hidden] as unknown as PageData['content'] })
    expect(css).toContain(DEVICE_CSS)
    expect(page.querySelector('#hidden')?.getAttribute('data-hide-on')).toBe('phone')
    expect(page.querySelector('#hidden')?.getAttribute('data-place-on')).toBe('desktop')
  })

  it.each(DEMO_IDS)(
    '%s: every look of every section keeps its headings readable, and a headline it makes large stays large',
    async (id) => {
      const theme = themeOf(id)
      const sections = FULL_BLOCK_REGISTRY.list().flatMap((def) => {
        const { looks } = looksOf(def)
        return (looks.length > 0 ? looks : [undefined]).map((look) => ({ type: def.type, ...(look ? { look } : {}) }))
      })
      const site = compile(siteOf(id, { locales: ['en'], first: buildBlocks(sections, 'en', 'every') as unknown as PageData['content'] }))
      const page = await parsePage(String(site.files['index.html']?.content))
      for (const width of [PHONE, WIDE]) {
        const read = sizeReader(sheetOf(site), width)
        const seen = new Set<string>()
        sections.forEach(({ type, look }, n) => {
          for (const heading of page.querySelector(`[id="every-${n + 1}"]`)?.querySelectorAll(HEADINGS) ?? []) {
            // what lies in the header or footer of the site, or in a card that floats, has small text of its own
            const small = ['Header', 'Footer', 'ChatLauncher'].includes(type)
            const least = small && heading.parentElement ? read(heading.parentElement) : theme.tokens.font.baseSize
            seen.add(`${type} ${look}`)
            expect(read(heading), `${type} ${look} at ${width}: ${heading.tagName} "${heading.textContent?.slice(0, 40)}"`).toBeGreaterThanOrEqual(least - 0.01)
          }
        })
        expect(seen.size).toBeGreaterThan(80)
      }
      // these looks set one card above the others
      const plain = (await drawn(id)).at(WIDE).h3
      const read = sizeReader(sheetOf(site), WIDE)
      for (const [type, look] of [
        ['TradeShows', 'next-up'],
        ['ArticleList', 'featured'],
        ['TeamGrid', 'leader-quote'],
      ]) {
        const n = sections.findIndex((one) => one.type === type && one.look === look)
        const first = page.querySelector(`[id="every-${n + 1}"] h3`)
        if (!first) throw new Error(`${type} ${look} has no card`)
        expect(read(first), `${id} ${type} ${look}`).toBeGreaterThanOrEqual(plain - 0.5)
      }
    },
    120_000,
  )
})

// ---------------------------------------------------------------- C: everybody else

/**
 * The fingerprints in w3-demo-fonts-scale-baseline.json were taken on main f904ecbcd: for each theme the sample shop and a page
 * with every look of every section in three languages, whole. `names` covers the list of files, `css`, `html` and `rest` what is
 * in them. Somebody who changes the stylesheet or the markup of all sites on purpose has to take them again, and say so.
 */
type Print = { names: string; css: string; html: string; rest: string }
function printOf(sites: readonly Pick<CompiledReleaseArtifact, 'files' | 'binaryFiles'>[]): Print {
  const hash = (parts: readonly string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24)
  const all = sites.flatMap((site, n) =>
    Object.entries({ ...site.files, ...site.binaryFiles })
      .map(
        ([name, file]) =>
          [`${n}/${name}`, file.contentType, typeof file.content === 'string' ? file.content : Buffer.from(file.content).toString('base64')] as const,
      )
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  )
  const kind = (end: RegExp) => hash(all.filter(([name]) => end.test(name)).flat())
  return { names: hash(all.map(([name]) => name)), css: kind(/\.css$/), html: kind(/\.html$/), rest: kind(/(?<!\.css|\.html)$/) }
}
const everyLook = (theme: Theme) =>
  publish(
    CASES.map(([type, look]) => ({ type, props: withLook(type, content(type, 'en'), look) })),
    theme,
  )
const shopIn = (theme: Theme, overrides?: ThemeOverrides) => {
  const input = buildDemoCompileInput()
  const settings = { ...input.site.settings, theme: { id: theme.id, ...(overrides ? { overrides } : {}) } }
  return compile({ ...input, theme, site: { ...input.site, settings } })
}
/** A theme of the merchant's own that says exactly what a demo says, under a name of its own */
const ownTheme = (): Theme => ({ ...structuredClone(themeOf('demo7')), id: 'my-own-theme' })

const KEPT: Readonly<Record<string, () => Print>> = {
  ...Object.fromEntries(ALL_BUILTIN_THEMES.map((theme) => [theme.id, () => printOf([shopIn(theme), everyLook(theme)])])),
  'my-own-theme': () => printOf([shopIn(ownTheme()), everyLook(ownTheme())]),
  'a colour of the merchant': () => printOf([shopIn(ALL_BUILTIN_THEMES[0] as Theme, { color: { primary: '#123456' } })]),
  'an industry template': () => printOf([compile(buildT01LightingCompileInput())]),
}

/**
 * A section with its own font, in every style: these pages get no early fetch. Taken on the same main. The second print is of
 * the two releases that follow when only the home page changed, with the other pages kept.
 */
const withOwnFont = (theme: Theme) => siteOf('demo2', { theme, first: [ownFontBlock] as unknown as PageData['content'] })
const afterwards = (theme: Theme) => {
  const sites = [withOwnFont(theme)]
  const releases = [compile(sites[0] as CompileInput)]
  for (const title of ['A new title', 'Another title']) {
    const [before, last] = [sites.at(-1) as CompileInput, releases.at(-1) as CompiledReleaseArtifact]
    const next = retitled(before, title)
    const { artifact, reusedPageIds } = compileIncrementalSiteRelease(last, before, next, FULL_BLOCK_REGISTRY)
    expect(reusedPageIds.length).toBeGreaterThan(0)
    sites.push(next)
    releases.push(artifact)
  }
  return releases.slice(1)
}
const KEPT_WITH_FONT: Readonly<Record<string, () => Print>> = Object.fromEntries(
  [...ALL_BUILTIN_THEMES, ownTheme()].flatMap((theme) => [
    [`${theme.id}, a block with its own font`, () => printOf([compile(withOwnFont(theme))])],
    [`${theme.id}, a block with its own font, built on the last release`, () => printOf(afterwards(theme))],
  ]),
)

describe('a shop without a demo', () => {
  it('is checked in all fourteen styles and in one of the merchant', () => {
    expect(ALL_BUILTIN_THEMES).toHaveLength(14)
    expect(Object.keys(KEPT_WITH_FONT)).toHaveLength(2 * 15)
    expect(Object.keys(baseline)).toEqual([...Object.keys(KEPT), ...Object.keys(KEPT_WITH_FONT)])
    expect(LOCALES).toHaveLength(3)
    // the prints tell styles apart, so none of them is of an empty page (two trades share one dark style)
    const styles = (kept: object) => new Set(Object.keys(kept).map((name) => (baseline as Record<string, Print>)[name]?.css)).size
    expect(styles(KEPT)).toBe(Object.keys(KEPT).length - 1)
    expect(styles(KEPT_WITH_FONT)).toBe(Object.keys(KEPT_WITH_FONT).length - 2)
  })

  it.each(Object.keys({ ...KEPT, ...KEPT_WITH_FONT }))(
    '%s: stylesheet, pages and list of files are byte for byte what they were',
    (name) => {
      expect(({ ...KEPT, ...KEPT_WITH_FONT }[name] as () => Print)()).toEqual((baseline as Record<string, Print>)[name])
    },
    60_000,
  )

  it.each([...ALL_BUILTIN_THEMES, ownTheme()].map((theme) => [theme.id, theme] as const))('%s: no font and no heading size was added', async (_, theme) => {
    const site = shopIn(theme)
    expect(fontFiles(site)).toEqual([])
    expect(Object.values(site.files).some(({ content: text }) => /@font-face|assets\/fonts/.test(String(text)))).toBe(false)
    const page = await parsePage('<body><main class="site-main"><h1>A</h1><h2>B</h2><h3>C</h3></main></body>')
    const sizes = [...page.querySelectorAll(HEADINGS)].map(sizeReader(sheetOf(site), WIDE))
    for (const [n, times] of [2, 1.5, 1.17].entries()) expect(sizes[n]).toBeCloseTo(theme.tokens.font.baseSize * times, 6)
  })
})

// ---------------------------------------------------------------- D: the budgets

describe('the budgets of a page', () => {
  it.each(DEMO_IDS)(
    '%s keeps them on every page',
    (id) => {
      const site = compile(siteOf(id))
      let pages = 0
      for (const [name, { content: html }] of pagesOf(site)) {
        expect(preloads(html).length, `${id} ${name}`).toBeLessThanOrEqual(2)
        if (!html.includes(`href="/${site.hashedCssPath}"`)) continue
        pages++
        const audit = auditCompiledReleasePerformance(site, name)
        // a page that opens without a picture has none to fetch first: that was so before, and is about pictures only
        const found = audit.violations.filter((line) => !line.startsWith('Missing LCP hero <img>'))
        expect(found, `${id} ${name}`).toEqual([])
        expect(audit.thirdPartyScriptCount, `${id} ${name}`).toBe(0)
        expect(audit.compressedScriptBytes, `${id} ${name}`).toBeLessThanOrEqual(MAX_COMPRESSED_SCRIPT_BYTES)
        expect(audit.deferredMotionScriptBytes, `${id} ${name}`).toBeLessThanOrEqual(MAX_DEFERRED_MOTION_BYTES)
      }
      expect(pages).toBeGreaterThanOrEqual(8 * DEMO_LOCALES.length)
    },
    60_000,
  )
})
