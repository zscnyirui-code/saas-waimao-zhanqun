// The merchant's own opening stays on top when a shop leaves a demo for one of the ten templates. Eight demos open inside a
// Grid: a template looks for a Hero, finds none, puts its own sample first and lets the merchant's grid sink to the foot, so
// the page has two <h1>. Built by the function the panel's picture and the save share, then compiled as shops publish.
// A switch from template to template is pinned byte for byte: it must not change.
import { createHash } from 'node:crypto'
import type { PageData, Theme } from '@platform/sitespec'
import { beforeAll, describe, expect, it } from 'vitest'
import { type BuiltinSiteTemplate, FULL_BUILTIN_SITE_TEMPLATES } from '../../renderer/src/builtin-site-templates.ts'
import { compileStaticSiteRelease } from '../../renderer/src/compiler.ts'
import { FULL_BLOCK_REGISTRY } from '../../renderer/src/extended-blocks.ts'
import { type BuiltinDemo, demoCompileInput, flat, loadDemos, type Section } from '../../renderer/tests/w2-demos-rules.ts'
import { buildTemplateLocalePageData } from '../src/server/site-template-switch.ts'

const LOCALES = ['en', 'zh-CN'] as const
type Locale = (typeof LOCALES)[number]
/** Their home page opens inside a grid */
const IN_A_GRID = [1, 5, 6, 7, 11, 14, 17, 19].map((n) => `demo${n}`)
/** Its opening is a Hero by itself: this one works today */
const PLAIN = 'demo3'
const HOME = { kind: 'home', route: '/', pageType: 'HOME', titleEn: 'Home', titleZh: '首页', requiresInquiryForm: true } as const
const MINE: Record<Locale, { headline: string; line: string; heading: string }> = {
  en: { headline: 'Lamps by Aunt Mei', line: 'Hand made in Penang', heading: 'Since my grandfather' },
  'zh-CN': { headline: '梅姨的灯', line: '槟城手工制作', heading: '从祖父开始' },
}

let demos: readonly BuiltinDemo[]
let themes: readonly Theme[]
beforeAll(async () => {
  ;({ demos, themes } = await loadDemos())
})
const demoOf = (id: string) => demos.find((d) => d.id === id) as BuiltinDemo

const build = (source: { industry: string; demo?: BuiltinDemo; template?: BuiltinSiteTemplate }, locale: Locale, content?: readonly Section[]): PageData =>
  buildTemplateLocalePageData({
    industry: source.industry,
    ...(source.demo ? { demo: source.demo } : {}),
    pageMeta: HOME,
    templateBlocks: source.template?.pages.find((p) => p.kind === 'home')?.blocks ?? [],
    existingPage: content && { root: { props: { title: 'Mine' } }, content: structuredClone([...content]) },
    locale,
    rearrangeBlocks: true,
    seeded: new Set(['Maple Works']),
  })
const takeDemo = (id: string, locale: Locale) => structuredClone(build({ industry: demoOf(id).industry, demo: demoOf(id) }, locale).content)
const takeTemplate = (template: BuiltinSiteTemplate, locale: Locale, content?: readonly Section[]) =>
  build({ industry: template.industry, template }, locale, content).content

const section = (type: string, id: string, props: Record<string, unknown> = {}): Section =>
  ({
    type,
    props: { ...structuredClone(FULL_BLOCK_REGISTRY.get(type)?.defaults ?? {}), ...props, id, _v: FULL_BLOCK_REGISTRY.get(type)?.version ?? 1 },
  }) as unknown as Section
const myHeading = (locale: Locale) => section('Heading', 'my-heading', { text: MINE[locale].heading, level: 'h2' })
const myHero = (locale: Locale, more: Record<string, unknown> = {}) =>
  section('Hero', 'company-hero', { headline: MINE[locale].headline, subheadline: MINE[locale].line, media: { kind: 'none' }, align: 'start', ...more })

const heroesIn = (content: readonly Section[]) => flat(content).filter((b) => b.type === 'Hero')
const headlinesIn = (content: readonly Section[]) => heroesIn(content).map((b) => (b.props as { headline?: unknown }).headline)
/** Where the template's own opening stands: first, or right after an announcement */
const openingAt = (template: BuiltinSiteTemplate) => takeTemplate(template, 'en').findIndex((b) => b.type === 'Hero')

/** The demo's page after the merchant wrote a headline into its opening and added a heading at the end */
function edited(id: string, locale: Locale, more: Record<string, unknown> = {}): { content: Section[]; opening: Section } {
  const content = [...takeDemo(id, locale), myHeading(locale)]
  const opening = content.find((b) => heroesIn([b]).length > 0) as Section
  Object.assign(heroesIn([opening])[0]?.props ?? {}, { headline: MINE[locale].headline })
  Object.assign(opening.props, more)
  return { content, opening }
}
/** A section without its own look, which is the design's to choose; what stands inside it counts whole */
const written = (block: Section | undefined) => {
  const { _variant, look: _look, ...own } = (block?.props ?? {}) as Record<string, unknown>
  return { type: block?.type, ...own }
}
function expectUniqueIds(content: readonly Section[], where: string) {
  const ids = flat(content).map((b) => b.props.id)
  expect(
    ids.filter((id, n) => ids.indexOf(id) !== n),
    `${where}: ids used twice`,
  ).toEqual([])
}
function expectOnTop(content: readonly Section[], opening: Section, template: BuiltinSiteTemplate, locale: Locale, where: string) {
  const at = openingAt(template)
  expect(headlinesIn(content), `${where}: openings`).toEqual([MINE[locale].headline])
  expect(written(content[at]), `${where}: the merchant's opening, whole`).toEqual(written(opening))
  expect(
    content.slice(0, at).map((b) => b.type),
    where,
  ).toEqual(
    takeTemplate(template, locale)
      .slice(0, at)
      .map((b) => b.type),
  )
  expect(content.filter((b) => b.props.id === 'my-heading').map(written), `${where}: the heading`).toEqual([written(myHeading(locale))])
  expectUniqueIds(content, where)
}

/** The <h1> texts of the published home page in both languages */
function publishedH1(id: string, home: (locale: Locale) => Section[]): Record<Locale, string[]> {
  const demo = demoOf(id)
  const input = demoCompileInput(demo, themes.find((t) => t.id === demo.themeId) as Theme)
  const homes = Object.fromEntries(LOCALES.map((l) => [l, { root: { props: { title: 'Mine' } }, content: home(l) }]))
  const pages = input.site.pages.map((page) => {
    if (page.route !== '/') return page
    const document = page.document as { schemaVersion: number; locales: Record<string, PageData> }
    return { ...page, document: { ...document, locales: { ...document.locales, ...homes } } }
  })
  const { files } = compileStaticSiteRelease({ ...input, site: { ...input.site, pages } } as typeof input, FULL_BLOCK_REGISTRY)
  const read = (locale: Locale) =>
    [...String(files[locale === 'en' ? 'index.html' : `${locale}/index.html`]?.content ?? '').matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/g)].map((m) =>
      String(m[1])
        .replace(/<[^>]*>/g, '')
        .trim(),
    )
  return { en: read('en'), 'zh-CN': read('zh-CN') }
}

it('ten templates, each with one plain opening at the top; eight demos open in a grid and the guard does not (guard)', () => {
  expect(FULL_BUILTIN_SITE_TEMPLATES).toHaveLength(10)
  for (const template of FULL_BUILTIN_SITE_TEMPLATES) {
    const content = takeTemplate(template, 'en')
    expect(heroesIn(content), template.id).toHaveLength(1)
    expect(
      content.slice(0, openingAt(template)).every((b) => b.type === 'Announcement'),
      template.id,
    ).toBe(true)
  }
  for (const id of IN_A_GRID) expect(edited(id, 'en').opening.type, id).toBe('Grid')
  expect(edited(PLAIN, 'en').opening.type).toBe('Hero')
})

describe.each([...IN_A_GRID, PLAIN])('%s, then a template', (id) => {
  it('the opening the merchant edited stands first and whole, under each of the ten', () => {
    for (const template of FULL_BUILTIN_SITE_TEMPLATES)
      for (const locale of LOCALES) {
        const { content, opening } = edited(id, locale)
        expectOnTop(takeTemplate(template, locale, content), opening, template, locale, `${template.id} ${locale}`)
      }
  })

  it('it stays there through a second template and the first one again', () => {
    const [first, second] = [FULL_BUILTIN_SITE_TEMPLATES[0], FULL_BUILTIN_SITE_TEMPLATES[4]] as [BuiltinSiteTemplate, BuiltinSiteTemplate]
    for (const locale of LOCALES) {
      const { content, opening } = edited(id, locale)
      let now: readonly Section[] = content
      for (const [n, template] of [first, second, first, first].entries()) {
        now = takeTemplate(template, locale, now)
        expectOnTop(now, opening, template, locale, `switch ${n + 1} ${template.id} ${locale}`)
      }
    }
  })

  it.each([0, 3, 7])('publishes one h1, the merchant’s, in both languages (template %i of the ten)', (n) => {
    const template = FULL_BUILTIN_SITE_TEMPLATES[n] as BuiltinSiteTemplate
    const h1 = publishedH1(id, (locale) => takeTemplate(template, locale, edited(id, locale).content))
    expect(h1).toEqual({ en: [MINE.en.headline], 'zh-CN': [MINE['zh-CN'].headline] })
  })

  it('an opening nobody edited makes way for the template’s', () => {
    for (const template of FULL_BUILTIN_SITE_TEMPLATES)
      for (const locale of LOCALES) {
        const where = `${template.id} ${locale}`
        const content = takeTemplate(template, locale, [...takeDemo(id, locale), myHeading(locale)])
        const fresh = takeTemplate(template, locale)
        expect(headlinesIn(content), where).toEqual(headlinesIn(fresh))
        expect(content[openingAt(template)], where).toEqual(fresh[openingAt(template)])
        // a demo and a template of the same trade may share a headline: one opening is the template's, none is left of the demo's
        expect(heroesIn(content), where).toHaveLength(1)
        expectUniqueIds(content, where)
      }
  })
})

it.each(IN_A_GRID)('%s: an opening the merchant edited and hid stays hidden, and the template’s opens the page', (id) => {
  for (const template of FULL_BUILTIN_SITE_TEMPLATES)
    for (const locale of LOCALES) {
      const where = `${template.id} ${locale}`
      const { content, opening } = edited(id, locale, { hidden: true })
      const after = takeTemplate(template, locale, content)
      const [now, fresh] = [after, takeTemplate(template, locale)].map((page) => page[openingAt(template)] as Section) as [Section, Section]
      // its id may get a number: the hidden opening can hold the one it would have had
      expect({ ...now.props, id: '' }, where).toEqual({ ...fresh.props, id: '' })
      expectUniqueIds(after, where)
      expect(after.filter((b) => b.props.id === opening.props.id).map(written), where).toEqual([written(opening)])
    }
})

// What a merchant may have on a page that never was a demo's. The digests were taken from the code before the fix; each covers
// every pair of the ten templates in both languages. A digest that moves means shops without a demo get another page than today.
const NO_DEMO: Record<string, { page: (from: BuiltinSiteTemplate, locale: Locale) => Section[] | undefined; digest: string }> = {
  'an untouched template': { page: (from, l) => takeTemplate(from, l), digest: '5d3ebcb06dad2094a081af9f72aee8a8badbfcc482d72f1db0d750a38ec455e4' },
  'a template whose headline was edited': {
    page: (from, l) =>
      structuredClone(takeTemplate(from, l)).map((b) => (b.type === 'Hero' ? { ...b, props: { ...b.props, headline: MINE[l].headline } } : b)) as Section[],
    digest: '326c55417fc0ef2c17b9eb3d700436a73579f5e5e2e99d51b624eec57e703fd4',
  },
  'the merchant’s own opening below a heading': {
    page: (_from, l) => [myHeading(l), myHero(l)],
    digest: 'c3a3d951dd143db3dc475e6fb08924a44c03059e72987804490b554a6d10f31b',
  },
  'a hidden opening before one that shows': {
    page: (_from, l) => [myHero(l, { hidden: true }), section('Hero', 'second-hero', { headline: MINE[l].line, media: { kind: 'none' } }), myHeading(l)],
    digest: 'e4ceb83d35105b3cea83efc9ddb105f974c45c2754fe4d3bc70c4c65a2d5528d',
  },
  'a grid without an opening': {
    page: (from, l) => [section('Grid', 'my-grid', { items: [section('Heading', 'in-grid', { text: MINE[l].line })] }), ...takeTemplate(from, l)],
    digest: '234d321926066e9032c557fde9d38677f4d54d7d0c04ad1088124d6e573a2ce5',
  },
  'a grid of the merchant’s own making that holds an opening': {
    page: (_from, l) => [section('Grid', 'my-grid', { items: [myHero(l)] }), myHeading(l)],
    digest: 'b83a3571b328283b6ea7b483118fb9ad72f442edc0aca2768cfcf7845bbfb617',
  },
}
describe('from template to template, no demo in between: byte for byte what it is today', () => {
  it.each(Object.keys(NO_DEMO))('%s', (name) => {
    const hash = createHash('sha256')
    for (const from of FULL_BUILTIN_SITE_TEMPLATES)
      for (const to of FULL_BUILTIN_SITE_TEMPLATES)
        for (const locale of LOCALES) hash.update(JSON.stringify(build({ industry: to.industry, template: to }, locale, NO_DEMO[name]?.page(from, locale))))
    expect(hash.digest('hex')).toBe(NO_DEMO[name]?.digest)
  })
})
