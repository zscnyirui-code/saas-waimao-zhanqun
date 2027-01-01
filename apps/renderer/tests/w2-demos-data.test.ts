// demo1 to demo20 as data: complete, twenty different designs, only the library's own words, readable, and findable by their
// theme everywhere a theme is looked up. What the rules of difference mean is in w2-demos-rules.ts.
import { checkContrast, layoutDistance, themeSchema, validatePageData } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { FULL_BUILTIN_SITE_TEMPLATES, SITE_PAGE_KINDS } from '../src/builtin-site-templates.ts'
import { ALL_BUILTIN_THEMES, BUILTIN_THEMES, getBuiltinThemeById, TEMPLATE_THEMES } from '../src/builtin-themes.ts'
import { FULL_BLOCK_REGISTRY } from '../src/extended-blocks.ts'
import { motionPresetForBlock } from '../src/motion-layer.ts'
import { STARTER_CC0_MEDIA } from '../src/starter-cc0-media.ts'
import { withoutUnfilledExamples } from '../src/unfilled-examples.ts'
import {
  type BuiltinDemo,
  buildPage,
  DEMO_IDS,
  DEMO_LOCALES,
  type DemoBlock,
  drawnLook,
  flat,
  type Home,
  lightness,
  loadDemos,
  looksOf,
  pageOf,
  type Rule,
  tooAlike,
} from './w2-demos-rules.ts'

const TRADES = FULL_BUILTIN_SITE_TEMPLATES.map((t) => t.industry)
/** Blocks that ask the visitor to write to the shop */
const FORMS = ['InquiryForm', 'ContactForm', 'Consult', 'InquiryCart']
/** Blocks whose looks the styles lane made real. Header and Footer are the theme's layout on a demo, see below. */
const REAL_LOOKS = [
  ...['DownloadList', 'ComparisonTable', 'FactoryGallery', 'TradeShows', 'InquiryCart', 'ArticleList', 'TeamGrid', 'StaticMap', 'OemProcess', 'ChatLauncher'],
  ...['FeatureStrip', 'CtaBanner', 'FactoryStats', 'CertificateWall', 'Testimonials', 'CustomerLogos', 'CompanyTimeline', 'AboutStory', 'InquiryForm'],
  ...['Image', 'SpecTable'],
]

const load = async () => {
  const { demos, themes, getBuiltinDemo } = await loadDemos()
  const themeOf = (demo: BuiltinDemo) => {
    const theme = themes.find((t) => t.id === demo.themeId)
    if (!theme) throw new Error(`${demo.id} has no theme`)
    return theme
  }
  const homes: Home[] = demos.map((demo) => ({ id: demo.id, theme: themeOf(demo), content: buildPage(demo, 'home', 'en').content }))
  const everything = demos.flatMap((demo) => {
    const theme = themeOf(demo)
    return demo.pages.flatMap(({ kind }) => flat(buildPage(demo, kind, 'en').content).map((block) => ({ demo, theme, kind, block })))
  })
  return { demos, themes, getBuiltinDemo, themeOf, homes, everything }
}
const every = (blocks: readonly DemoBlock[]): DemoBlock[] => blocks.flatMap((b) => [b, ...every(Object.values(b.children ?? {}).flat())])
const distinct = (values: Iterable<string>) => new Set(values).size

describe('twenty complete demos', () => {
  it('are demo1 to demo20, two for each of the ten trades', async () => {
    const { demos, getBuiltinDemo } = await load()
    expect(demos.map((d) => d.id)).toEqual(DEMO_IDS)
    for (const trade of TRADES) expect(demos.filter((d) => d.industry === trade).length, trade).toBe(2)
    expect(getBuiltinDemo('demo7')).toBe(demos[6])
    for (const id of ['demo0', 'demo21', 'T01', '', 'Demo1', 'constructor']) expect(getBuiltinDemo(id), id).toBeUndefined()
  })

  it('have names that say the character of the design, in both languages', async () => {
    const { demos, themeOf } = await load()
    for (const lang of ['en', 'zh-CN'] as const) expect(distinct(demos.map((d) => d.name[lang]))).toBe(20)
    const templates = new Set(FULL_BUILTIN_SITE_TEMPLATES.flatMap((t) => [t.name.en, t.name['zh-CN']]))
    for (const demo of demos) {
      expect(demo.name.en, demo.id).toMatch(/^[A-Z][A-Za-z &'-]{3,39}$/)
      expect(demo.name['zh-CN'], demo.id).toMatch(/^[\p{Script=Han}·]{2,12}$/u)
      expect(`${demo.name.en} ${demo.name['zh-CN']}`, demo.id).not.toMatch(/demo|sample|template|示例|模板/i)
      expect(templates.has(demo.name.en) || templates.has(demo.name['zh-CN']), demo.id).toBe(false)
      expect(themeOf(demo).name).toEqual(demo.name)
    }
  })

  it('each bring a whole theme of their own', async () => {
    const { demos, themes, themeOf } = await load()
    expect(themes.map((t) => t.id)).toEqual(DEMO_IDS)
    for (const demo of demos) {
      const theme = themeOf(demo)
      expect(demo.themeId).toBe(demo.id)
      expect(themeSchema.safeParse(theme).error?.issues ?? [], demo.id).toEqual([])
      expect(theme.industry).toBe(demo.industry)
      expect(Object.keys(theme.blockVariants), demo.id).toEqual(expect.arrayContaining(['Hero', 'ProductGrid']))
      for (const [type, look] of Object.entries(theme.blockVariants)) expect(FULL_BLOCK_REGISTRY.get(type)?.variants, `${demo.id} ${type}`).toContain(look)
      const sibling = demos.find((d) => d.industry === demo.industry && d.id !== demo.id) as BuiltinDemo
      expect(layoutDistance(theme, themeOf(sibling)), `${demo.id} / ${sibling.id}`).toBeGreaterThanOrEqual(2)
    }
  })

  it('have all eight pages, the home page and at least three others made for this demo alone', async () => {
    const { demos } = await load()
    for (const demo of demos) {
      expect(demo.pages.map((p) => p.kind).sort(), demo.id).toEqual([...SITE_PAGE_KINDS].sort())
      const own = SITE_PAGE_KINDS.filter((kind) => {
        const mine = JSON.stringify(pageOf(demo, kind).blocks)
        return demos.every((other) => other === demo || JSON.stringify(pageOf(other, kind).blocks) !== mine)
      })
      expect(own, demo.id).toContain('home')
      expect(own.length, `${demo.id}: ${own}`).toBeGreaterThanOrEqual(4)
    }
  })

  it('are valid pages in every language, with blocks and looks that exist', async () => {
    const { demos } = await load()
    for (const demo of demos) {
      for (const { kind } of demo.pages) {
        for (const locale of DEMO_LOCALES) {
          const page = buildPage(demo, kind, locale)
          expect(validatePageData(page, FULL_BLOCK_REGISTRY).issues, `${demo.id} ${kind} ${locale}`).toEqual([])
          expect(page.content.length, `${demo.id} ${kind}`).toBeGreaterThanOrEqual(kind === 'home' ? 6 : 2)
          for (const { type } of page.content) expect(['Header', 'Footer'], `${demo.id} ${kind}`).not.toContain(type)
        }
      }
    }
  })
})

describe('no two demos look alike', () => {
  it.each<Rule>(['order', 'colours', 'firstScreen', 'sections'])('in none of the 190 pairs: %s', async (rule) => {
    const { homes } = await load()
    expect(homes).toHaveLength(20)
    expect(tooAlike(homes, rule)).toEqual([])
  })

  it('use at least eight pairs of fonts', async () => {
    const { themes } = await load()
    expect(distinct(themes.map(({ tokens: { font } }) => `${font.heading}/${font.body}`))).toBeGreaterThanOrEqual(8)
  })

  it('go from light to dark, dense to airy, square to round', async () => {
    const { themes } = await load()
    const count = (is: (theme: (typeof themes)[number]) => boolean) => themes.filter(is).length
    expect(count((t) => lightness(t.tokens.color.background) > 0.9)).toBeGreaterThanOrEqual(2)
    expect(count((t) => lightness(t.tokens.color.background) < 0.35)).toBeGreaterThanOrEqual(2)
    expect(count((t) => t.tokens.spacing.section === 'compact')).toBeGreaterThanOrEqual(2)
    expect(count((t) => t.tokens.spacing.section === 'spacious')).toBeGreaterThanOrEqual(2)
    expect(count((t) => t.tokens.radius.lg <= 2)).toBeGreaterThanOrEqual(2)
    expect(count((t) => t.tokens.radius.lg >= 20)).toBeGreaterThanOrEqual(2)
  })

  it('use at least fifty kinds of sections', async () => {
    const { everything } = await load()
    expect(distinct(everything.map(({ block }) => block.type))).toBeGreaterThanOrEqual(50)
  })

  it('at least five lay out a bento grid: three or more items, of which some take more room and some do not', async () => {
    const { everything } = await load()
    const bento = everything.filter(({ block }) => {
      if (block.type !== 'Grid') return false
      const { items, columns } = block.props as unknown as { items: { props: { _place?: { cols?: number; rows?: number } } }[]; columns?: number }
      const large = items.filter(({ props: { _place: p } }) => (p?.cols ?? 1) > 1 || (p?.rows ?? 1) > 1)
      expect(Math.max(...items.map((item) => item.props._place?.cols ?? 1)), 'an item wider than its grid').toBeLessThanOrEqual(Number(columns))
      return items.length >= 3 && large.length > 0 && large.length < items.length
    })
    expect(distinct(bento.map(({ demo }) => demo.id))).toBeGreaterThanOrEqual(5)
  })

  it('at least ten choose the motion of a section, other than the one it has anyway', async () => {
    const { everything } = await load()
    const chosen = everything.filter(({ block, theme }) => {
      const motion = (block.props as Record<string, unknown>)._motion
      return motion !== undefined && motion !== 'none' && motion !== motionPresetForBlock(block.type, drawnLook(block, theme))
    })
    expect(distinct(chosen.map(({ demo }) => demo.id))).toBeGreaterThanOrEqual(10)
    expect(distinct(chosen.map(({ block }) => String((block.props as Record<string, unknown>)._motion)))).toBeGreaterThanOrEqual(4)
  })

  it('ask for page-transition at most once on a page', async () => {
    const { demos } = await load()
    for (const demo of demos) {
      for (const page of demo.pages) {
        const moving = every(page.blocks).filter((b) => b.props?._motion === 'page-transition')
        expect(moving.length, `${demo.id} ${page.kind}`).toBeLessThanOrEqual(1)
      }
    }
  })

  it('show every look the styles lane made real, and every header and footer', async () => {
    const { everything, themes } = await load()
    // the choice of the eleven blocks that had one look only comes with that lane
    expect(looksOf(FULL_BLOCK_REGISTRY.get('FeatureStrip') as never).looks, 'the styles lane is not merged in').toHaveLength(3)
    const used = new Set(everything.map(({ block, theme }) => `${block.type}:${drawnLook(block, theme)}`))
    const missing = REAL_LOOKS.flatMap((type) => looksOf(FULL_BLOCK_REGISTRY.get(type) as never).looks.map((look) => `${type}:${look}`)).filter(
      (l) => !used.has(l),
    )
    expect(missing).toEqual([])
    expect(new Set(themes.map((t) => t.layout.header))).toEqual(new Set(['classic', 'centered', 'split']))
    expect(new Set(themes.map((t) => t.layout.footer))).toEqual(new Set(['columns', 'compact', 'centered']))
  })
})

describe('what the demos say', () => {
  it('is only what the library says: the data holds settings, never words', async () => {
    const { demos } = await load()
    const strings = (value: unknown): string[] =>
      typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : []
    for (const demo of demos) {
      for (const block of demo.pages.flatMap((p) => every(p.blocks))) {
        expect(
          Object.keys(block).filter((key) => !['type', 'look', 'props', 'pictures', 'children'].includes(key)),
          demo.id,
        ).toEqual([])
        for (const text of strings(block.props)) expect(text, `${demo.id} ${block.type}`).toMatch(/^[a-z0-9][a-z0-9:_-]{0,39}$/i)
        for (const key of Object.keys(block.props ?? {})) {
          expect(['id', '_v', '_variant', 'look', 'examples', 'hidden'], `${demo.id} ${block.type}`).not.toContain(key)
          expect(FULL_BLOCK_REGISTRY.get(block.type)?.slots ?? [], `${demo.id} ${block.type}: children go under children`).not.toContain(key)
        }
      }
    }
  })

  it('shows pictures of its own trade, and other ones than the second demo of that trade', async () => {
    const { demos } = await load()
    const tradeOf = new Map<string, string>(STARTER_CC0_MEDIA.map((item) => [item.assetId, item.industry]))
    const pictures = (demo: BuiltinDemo, kind?: string) =>
      demo.pages.filter((p) => !kind || p.kind === kind).flatMap((p) => every(p.blocks).flatMap((b) => b.pictures ?? []))
    for (const demo of demos) {
      expect(pictures(demo, 'home').length, `${demo.id} home`).toBeGreaterThan(0)
      for (const id of pictures(demo)) expect(tradeOf.get(id), `${demo.id} ${id}`).toBe(demo.industry)
    }
    // twenty home pages, twenty first pictures: the trade makes the difference between trades, the choice within one
    expect(distinct(demos.map((demo) => pictures(demo, 'home')[0] as string))).toBe(20)
  })

  it('goes on the page as it is: publishing leaves no section out', async () => {
    const { demos } = await load()
    for (const demo of demos) {
      for (const { kind } of demo.pages) {
        for (const locale of DEMO_LOCALES) {
          const page = buildPage(demo, kind, locale)
          const ids = (p: typeof page) => flat(p.content).map((b) => b.props.id)
          expect(ids(withoutUnfilledExamples(page, locale)), `${demo.id} ${kind} ${locale}`).toEqual(ids(page))
        }
      }
    }
  })

  it('asks through one form a page at most, and always on the home, product and contact page', async () => {
    const { demos, everything } = await load()
    for (const demo of demos) {
      for (const { kind } of demo.pages) {
        const forms = everything.filter((e) => e.demo === demo && e.kind === kind && FORMS.includes(e.block.type)).length
        expect(forms, `${demo.id} ${kind}`).toBeLessThanOrEqual(1)
        if (['home', 'product', 'contact'].includes(kind)) expect(forms, `${demo.id} ${kind}`).toBe(1)
      }
    }
  })
})

describe('a demo theme', () => {
  it('is readable everywhere', async () => {
    const { themes } = await load()
    expect(themes).toHaveLength(20)
    expect(themes.flatMap((t) => checkContrast(t.tokens).map((p) => `${t.id} ${p.pair} ${p.ratio}`))).toEqual([])
  })

  it('is found by its id like any other, and unknown ids still are not', async () => {
    const { themes } = await load()
    for (const theme of themes) expect(getBuiltinThemeById(theme.id)).toBe(theme)
    for (const id of ['demo0', 'demo21', 'demo', 'DEMO1', '']) expect(getBuiltinThemeById(id), id).toBeUndefined()
    expect(getBuiltinThemeById('lighting-studio')).toBe(ALL_BUILTIN_THEMES[0])
  })

  it('is not one of the fourteen or of the ten templates, whose lists stay as they are', async () => {
    const { themes } = await load()
    expect([ALL_BUILTIN_THEMES.length, BUILTIN_THEMES.length, TEMPLATE_THEMES.length, FULL_BUILTIN_SITE_TEMPLATES.length]).toEqual([14, 6, 8, 10])
    const taken = new Set([...ALL_BUILTIN_THEMES.map((t) => t.id), ...FULL_BUILTIN_SITE_TEMPLATES.map((t) => t.id as string)])
    expect(themes.filter((t) => taken.has(t.id))).toEqual([])
  })
})
