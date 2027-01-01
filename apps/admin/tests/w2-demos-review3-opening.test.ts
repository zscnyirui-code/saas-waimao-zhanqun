// The merchant's own opening stays on top when a shop takes a demo, on all twenty. Eight demos open inside a Grid, where a
// Hero of the merchant's finds no Hero to take the place of: it must take the place of that whole opening section. Otherwise
// the page opens with the sample's words, the compiled page gives them its only <h1>, and the merchant's stand at the foot.
// Built by the function the panel's picture and the save share, then compiled by the compiler shops publish with.
import type { PageData, Theme } from '@platform/sitespec'
import { beforeAll, describe, expect, it } from 'vitest'
import { DEMO_HEADLINES } from '../../renderer/src/builtin-demos.ts'
import { compileStaticSiteRelease } from '../../renderer/src/compiler.ts'
import { FULL_BLOCK_REGISTRY } from '../../renderer/src/extended-blocks.ts'
import { STARTER_CC0_MEDIA } from '../../renderer/src/starter-cc0-media.ts'
import { type BuiltinDemo, buildPage, DEMO_IDS, demoCompileInput, flat, loadDemos, type Section } from '../../renderer/tests/w2-demos-rules.ts'
import { buildTemplateLocalePageData } from '../src/server/site-template-switch.ts'

const LOCALES = ['en', 'zh-CN', 'zh-TW'] as const
type Locale = (typeof LOCALES)[number]
const AT: Record<Locale, 0 | 1 | 2> = { en: 0, 'zh-CN': 1, 'zh-TW': 2 }
/** Their home page opens inside a grid */
const IN_A_GRID = [1, 5, 6, 7, 11, 14, 17, 19].map((n) => `demo${n}`)
const FORMS = ['InquiryForm', 'ContactForm', 'Consult', 'InquiryCart']
const HOME = { kind: 'home', route: '/', pageType: 'HOME', titleEn: 'Home', titleZh: '首页', requiresInquiryForm: true } as const

const MINE: Record<Locale, { headline: string; line: string; heading: string; question: string }> = {
  en: { headline: 'Lamps by Aunt Mei', line: 'Hand made in Penang', heading: 'Since my grandfather', question: 'May I visit the shop?' },
  'zh-CN': { headline: '梅姨的灯', line: '槟城手工制作', heading: '从祖父开始', question: '可以来店里看看吗？' },
  'zh-TW': { headline: '梅姨的燈', line: '檳城手工製作', heading: '從祖父開始', question: '可以來店裡看看嗎？' },
}

let demos: readonly BuiltinDemo[]
let themes: readonly Theme[]
beforeAll(async () => {
  ;({ demos, themes } = await loadDemos())
})

const demoOf = (id: string) => demos.find((d) => d.id === id) as BuiltinDemo
const section = (type: string, id: string, props: Record<string, unknown> = {}): Section =>
  ({
    type,
    props: { ...structuredClone(FULL_BLOCK_REGISTRY.get(type)?.defaults ?? {}), ...props, id, _v: FULL_BLOCK_REGISTRY.get(type)?.version ?? 1 },
  }) as unknown as Section

const myHero = (locale: Locale, more: Record<string, unknown> = {}) =>
  section('Hero', 'company-hero', { headline: MINE[locale].headline, subheadline: MINE[locale].line, media: { kind: 'none' }, align: 'start', ...more })
/** A question beside a picture, side by side: what merchants use a grid for */
const myGrid = (locale: Locale) =>
  section('Grid', 'my-grid', {
    items: [
      section('Faq', 'my-faq', {
        title: MINE[locale].question,
        items: [{ question: MINE[locale].question, answer: { blocks: [{ type: 'p', children: [{ text: MINE[locale].line }] }] } }],
      }),
      section('Image', 'my-image', { image: { assetId: STARTER_CC0_MEDIA[11]?.assetId, alt: MINE[locale].heading } }),
    ],
  })
const myHeading = (locale: Locale) => section('Heading', 'my-heading', { text: MINE[locale].heading, level: 'h2' })

const take = (id: string, locale: Locale, content: readonly Section[] | undefined): PageData =>
  buildTemplateLocalePageData({
    industry: demoOf(id).industry,
    demo: demoOf(id),
    pageMeta: HOME,
    templateBlocks: [],
    existingPage: content && { root: { props: { title: 'Mine' } }, content: [...content] },
    locale,
    rearrangeBlocks: true,
    seeded: new Set(['Maple Works']),
  })

const heroesIn = (content: readonly Section[]) => flat(content).filter((b) => b.type === 'Hero')
const headlineOf = (hero: Section | undefined) => (hero?.props as { headline?: unknown } | undefined)?.headline
const sampleHeadline = (id: string, locale: Locale) => DEMO_HEADLINES[id]?.[AT[locale]] as string
/** Where the demo's own opening stands among its sections: first, or right after an announcement */
const openingAt = (id: string) => buildPage(demoOf(id), 'home', 'en').content.findIndex((b) => heroesIn([b]).length > 0)

/** What the merchant wrote: everything but the look, which is the design's to choose */
function written(block: Section): unknown {
  const { _variant, look: _look, ...own } = block.props as Record<string, unknown>
  for (const slot of FULL_BLOCK_REGISTRY.get(block.type)?.slots ?? []) if (Array.isArray(own[slot])) own[slot] = (own[slot] as Section[]).map(written)
  return { type: block.type, ...own }
}
/** Each of the merchant's sections is on the page once, with every word and setting, at the top level as before */
function expectKept(before: readonly Section[], after: readonly Section[], where: string) {
  for (const mine of before) {
    const now = after.filter((b) => b.props.id === mine.props.id)
    expect(now.map(written), `${where}: ${mine.type} ${mine.props.id}`).toEqual([written(mine)])
  }
}

/** The headings of the published home page in each language; a visible <h1> is what search engines and readers take for the title */
function published(id: string, homes: Readonly<Record<Locale, PageData>>): Record<Locale, { h1: string[]; main: string }> {
  const demo = demoOf(id)
  const input = demoCompileInput(demo, themes.find((t) => t.id === demo.themeId) as Theme)
  const pages = input.site.pages.map((page) => {
    if (page.route !== '/') return page
    const document = page.document as { schemaVersion: number; locales: Record<string, PageData> }
    return { ...page, document: { ...document, locales: { ...document.locales, ...homes } } }
  })
  const { files } = compileStaticSiteRelease({ ...input, site: { ...input.site, pages } } as typeof input, FULL_BLOCK_REGISTRY)
  const read = (locale: Locale) => {
    const html = String(files[locale === 'en' ? 'index.html' : `${locale}/index.html`]?.content ?? '')
    return {
      h1: [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/g)].map((m) =>
        String(m[1])
          .replace(/<[^>]*>/g, '')
          .trim(),
      ),
      main: /<main[^>]*>([\s\S]*)<\/main>/.exec(html)?.[1] ?? '',
    }
  }
  return Object.fromEntries(LOCALES.map((l) => [l, read(l)])) as Record<Locale, { h1: string[]; main: string }>
}
const inEach = <T>(make: (locale: Locale) => T) => Object.fromEntries(LOCALES.map((l) => [l, make(l)])) as Record<Locale, T>

it('the eight demos named here are the ones that open inside a grid, and every demo has one opening (guard)', () => {
  for (const id of DEMO_IDS) expect(heroesIn(buildPage(demoOf(id), 'home', 'en').content), id).toHaveLength(1)
  expect(DEMO_IDS.filter((id) => buildPage(demoOf(id), 'home', 'en').content[openingAt(id)]?.type === 'Grid')).toEqual(IN_A_GRID)
})

describe.each(DEMO_IDS)('%s over a page with an opening of the merchant’s', (id) => {
  const mine = (locale: Locale) => [myHero(locale), myHeading(locale)]

  it('puts it where the demo’s opening stood, and leaves that one out', () => {
    for (const locale of LOCALES) {
      const { content } = take(id, locale, mine(locale))
      expect(heroesIn(content).map(headlineOf), `${locale} openings`).toEqual([MINE[locale].headline])
      expect(content[openingAt(id)]?.props.id, `${locale} opening`).toBe('company-hero')
      expect(
        content.slice(0, openingAt(id)).every((b) => b.type === 'Announcement'),
        locale,
      ).toBe(true)
      expectKept(mine(locale), content, locale)
      // the sections after the opening are still the demo's, and buyers can write
      expect(content.length, locale).toBeGreaterThanOrEqual(buildPage(demoOf(id), 'home', locale).content.length)
      expect(
        flat(content).some((b) => FORMS.includes(b.type)),
        `${locale} form`,
      ).toBe(true)
    }
  })

  it('publishes one h1, the merchant’s, in every language', () => {
    const pages = published(
      id,
      inEach((l) => take(id, l, mine(l))),
    )
    for (const locale of LOCALES) {
      expect(pages[locale].h1, locale).toEqual([MINE[locale].headline])
      expect(pages[locale].main, `${locale}: the sample's opening`).not.toContain(sampleHeadline(id, locale))
      expect(pages[locale].main, locale).toContain(MINE[locale].heading)
    }
  })

  it('leaves the page as it is when it is taken a second time', () => {
    for (const locale of LOCALES) {
      const once = take(id, locale, mine(locale))
      const twice = take(id, locale, once.content)
      expect(heroesIn(twice.content).map(headlineOf), locale).toEqual([MINE[locale].headline])
      expect(twice.content[openingAt(id)]?.props.id, locale).toBe('company-hero')
      expect(twice.content.map((b) => b.type).sort(), locale).toEqual(once.content.map((b) => b.type).sort())
    }
  })

  it('keeps a grid of the merchant’s as what it is: never the opening, nothing of it lost', () => {
    for (const locale of LOCALES) {
      const withHero = [myHero(locale), myGrid(locale), myHeading(locale)]
      const one = take(id, locale, withHero).content
      expect(one[openingAt(id)]?.props.id, `${locale} with an opening`).toBe('company-hero')
      expect(heroesIn(one).map(headlineOf), locale).toEqual([MINE[locale].headline])
      expectKept(withHero, one, locale)

      // no opening of their own: the demo's whole opening section stays, and the grid of questions stands below it
      const without = [myGrid(locale), myHeading(locale)]
      const other = take(id, locale, without).content
      expect(heroesIn(other).map(headlineOf), `${locale} without an opening`).toEqual([sampleHeadline(id, locale)])
      expect(heroesIn([other[openingAt(id)] as Section]), `${locale} without an opening`).toHaveLength(1)
      expect(
        other.findIndex((b) => b.props.id === 'my-grid'),
        locale,
      ).toBeGreaterThan(openingAt(id))
      expectKept(without, other, locale)
    }
  })

  it('opens with the sample while the merchant’s own opening is hidden, which stays hidden', () => {
    for (const locale of LOCALES) {
      const hidden = [myHero(locale, { hidden: true }), myHeading(locale)]
      const { content } = take(id, locale, hidden)
      expect(heroesIn([content[openingAt(id)] as Section]).map(headlineOf), locale).toEqual([sampleHeadline(id, locale)])
      expectKept(hidden, content, locale)
    }
  })

  it('keeps on top the words a merchant wrote into the opening of an earlier demo', () => {
    // demo1 opens in a grid, demo3 without one
    for (const earlier of ['demo1', 'demo3']) {
      const homes = inEach((locale) => {
        const { content } = structuredClone(take(earlier, locale, undefined))
        const [hero] = heroesIn(content)
        Object.assign(hero?.props ?? {}, { headline: MINE[locale].headline })
        return take(id, locale, content)
      })
      const pages = published(id, homes)
      for (const locale of LOCALES) {
        const where = `${locale} after ${earlier}`
        expect(heroesIn(homes[locale].content).map(headlineOf), where).toEqual([MINE[locale].headline])
        expect(heroesIn([homes[locale].content[openingAt(id)] as Section]).map(headlineOf), where).toEqual([MINE[locale].headline])
        expect(pages[locale].h1, where).toEqual([MINE[locale].headline])
      }
    }
  })
})
