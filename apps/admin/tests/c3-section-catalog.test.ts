// The library's catalog: plain names, and sample content that publishes as inserted without saying anything untrue of a shop.

import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { exampleMarks, SAMPLE_QUESTIONS, statedDownloadsFaq, withoutUnfilledExamples } from '@platform/renderer/unfilled-examples'
import type { PageData } from '@platform/sitespec'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/server/db', () => ({ getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ requireSession: vi.fn() }))

import type { EditorMediaAsset } from '@/editor/factual-photo-guard'
import { buildPuckConfig } from '@/editor/puck-config'
import {
  NEEDS_NOTE,
  SECTION_CATEGORIES,
  SECTION_TYPES,
  type SectionPicture,
  sampleProps,
  sectionCategory,
  sectionName,
  sectionNeeds,
  startingPictures,
} from '@/editor/section-catalog'
import { TRADITIONAL } from '@/editor/section-catalog-tw'
import { thumbnailHtml } from '@/editor/section-thumbnail'

type Props = Record<string, unknown>
const LOCALES = ['en', 'zh-CN', 'zh-TW'] as const
type Locale = (typeof LOCALES)[number]
const PICTURES: SectionPicture[] = [1, 2, 3].map((n) => ({ assetId: `0000000${n}-0000-4000-8000-000000000000`, alt: '' }))
const defs = FULL_BLOCK_REGISTRY.list()
const sample = (type: string, locale: Locale = 'en', pictures: SectionPicture[] = []) => {
  const def = FULL_BLOCK_REGISTRY.get(type)
  if (!def) throw new Error(type)
  return sampleProps(def, locale, pictures)
}
/** Adds ids the way Puck does when a section lands on the page */
function placed(type: string, props: Props, id = type): { type: string; props: Props } {
  const isBlock = (v: unknown): v is { type: string; props: Props } => Boolean((v as { props?: unknown } | null)?.props)
  const inside = Object.fromEntries(
    Object.entries(props).map(([key, value]) => [
      key,
      Array.isArray(value) ? value.map((v, n) => (isBlock(v) ? placed(v.type, v.props, `${id}-${key}-${n}`) : v)) : value,
    ]),
  )
  return { type, props: { ...inside, id } }
}
const page = (...content: unknown[]) => ({ root: { props: { title: 'Home' } }, content }) as unknown as PageData
// how a section looks or behaves: nobody reads these
const SETTINGS =
  /^(kind|type|icon|_variant|level|assetId|ratio|stackOrder|size|style|align|background|width|padding|spacing|gap|aspect|layout|layoutStyle|scope|tone|position|status|network|networks|extraFields|fileType)$/
// ids, addresses and keys
const NOT_WORDS = /^(?:https:\/\/example\.com\/[a-z-]+|example|color|color-[abc]|00000000-0000-4000-8000-[0-9a-f]{12})$/
const texts = (value: unknown): string[] => {
  if (typeof value === 'string') return NOT_WORDS.test(value) ? [] : [value]
  if (value === null || typeof value !== 'object') return []
  return Object.entries(value).flatMap(([key, item]) => (SETTINGS.test(key) ? [] : texts(item)))
}

describe('names', () => {
  it('lists every section once, in a named category', () => {
    expect([...SECTION_TYPES].sort()).toEqual([...FULL_BLOCK_REGISTRY.types()].sort())
    const categories = SECTION_CATEGORIES.map(([id]) => id)
    for (const type of SECTION_TYPES) expect(categories).toContain(sectionCategory(type))
    for (const id of categories) expect(SECTION_TYPES.some((type) => sectionCategory(type) === id)).toBe(true)
  })

  it('uses no word a beginner would have to look up, and no name twice', () => {
    const jargon = /component|container|variant|block|slot|hero|\bcta\b|\bfaq\b|\boem\b|widget|组件|容器|变体|区块|插槽|原子/i
    for (const locale of ['en', 'zh-CN'] as const) {
      const names = SECTION_TYPES.map((type) => sectionName(type, locale))
      expect(new Set(names).size).toBe(names.length)
      const categories = SECTION_CATEGORIES.map(([, en, zh]) => (locale === 'en' ? en : zh))
      const notes = Object.values(NEEDS_NOTE).map((note) => note[locale])
      for (const words of [...names, ...categories, ...notes]) expect(words).not.toMatch(jargon)
    }
  })
})

/** Sections about what only the merchant has: their samples say what goes there, and must read as nothing but examples */
const ABOUT_THE_MERCHANT = [
  'ArticleList',
  'CaseStudies',
  'Catalog',
  'CertificateWall',
  'CompanyTimeline',
  'CustomerLogos',
  'DownloadList',
  'FactoryGallery',
  'FactoryStats',
  'SocialFeed',
  'SocialFollow',
  'SpecTable',
  'TeamGrid',
  'Testimonials',
  'TradeShows',
  'VariantSelector',
  'Video',
]

describe('sample content', () => {
  const all = LOCALES.flatMap((locale) => [[], PICTURES].flatMap((pictures) => defs.map((def) => [def.type, locale, pictures] as const)))

  it.each(all)('%s in %s is content the section accepts', (type, locale, pictures) => {
    const visit = (block: { type: string; props: Props }): void => {
      const { id: _id, _variant, ...props } = block.props
      const def = FULL_BLOCK_REGISTRY.get(block.type)
      const parsed = def?.props.safeParse(props)
      expect(parsed?.error?.issues ?? []).toEqual([])
      if (_variant) expect(def?.variants).toContain(_variant)
      for (const slot of def?.slots ?? []) for (const child of block.props[slot] as { type: string; props: Props }[]) visit(child)
    }
    visit(placed(type, sample(type, locale, [...pictures])))
  })

  it('says which sections come with examples to replace', () => {
    expect(SECTION_TYPES.filter((type) => sectionNeeds(type) === 'own').sort()).toEqual(ABOUT_THE_MERCHANT)
  })

  it.each(all)('%s in %s publishes exactly as inserted', (type, locale, pictures) => {
    const data = page(placed(type, sample(type, locale, [...pictures])))
    expect(withoutUnfilledExamples(data, locale).content).toEqual(data.content)
    expect(exampleMarks(data, locale)).toEqual([])
  })

  it('states no figure, certificate, customer, price or promise', () => {
    const claim =
      /\d|%|certif|\biso\b|\bce\b|warrant|guarant|quality control|on-time|within|hours|days|free|best|leading|largest|years|since|trusted|award|factory|manufactur|证书|认证|质保|保修|保证|免费|领先|最好|最大|多年|工厂|厂家|小时|天内|品质|准时|證書|認證|保固|保證|免費|領先|工廠|廠商|小時|天內|品質|準時/i
    // these name what goes there, and are true of nobody
    const names = new Set(['Our certificates', '我们的证书', '我們的證書', 'Our factory', '我们的工厂', '我們的工廠', 'Name of the award'])
    for (const [type, locale, pictures] of all) {
      for (const text of texts(sample(type, locale, [...pictures]))) if (!names.has(text)) expect(text, type).not.toMatch(claim)
    }
  })

  it('leads to no real page of anybody, and marks nothing as checked', () => {
    for (const [type, locale, pictures] of all) {
      const text = JSON.stringify(sample(type, locale, [...pictures]))
      for (const [, host] of text.matchAll(/https?:\/\/([^/"]+)/g)) expect(`${type}: ${host}`).toBe(`${type}: example.com`)
      for (const [, ref] of text.matchAll(/"(?:evidenceRef|consentRef)":"([^"]+)"/g)) expect(`${type}: ${ref}`).toBe(`${type}: example`)
      expect(text, type).not.toContain('$fact')
    }
  })

  it('fills every look of a section, so that another look never leaves it empty', () => {
    for (const locale of ['en', 'zh-CN'] as const) {
      for (const def of defs) {
        for (const look of def.variants ?? []) {
          const html = thumbnailHtml([placed(def.type, { ...sample(def.type, locale), _variant: look })], locale)
          const inside = html.replace(/<h[12][\s\S]*?<\/h[12]>/, '')
          const words = inside
            .replace(/<button[\s\S]*?<\/button>/g, '')
            .replace(/<[^>]+>/g, '')
            .trim()
          expect(words.length > 0 || /<(?:img|input|button)/.test(inside), `${def.type} ${look}`).toBe(true)
          expect(inside, `${def.type} ${look}`).not.toMatch(/<(?:ul|ol|dl)[^>]*><\/(?:ul|ol|dl)>|class="[^"]*(?:grid|list)[^"]*"><\/div>/)
        }
      }
    }
  })

  it('is in the language of the page', () => {
    for (const type of SECTION_TYPES) {
      for (const text of texts(sample(type, 'zh-CN'))) {
        expect(`${type}: ${text}`).toMatch(/[\u4e00-\u9fff]/)
      }
    }
  })

  it('has a wording of its own in Traditional Chinese for every sample', () => {
    // characters that only Simplified Chinese writes this way, from the samples themselves
    const simplified = new Set(
      [...Object.entries(TRADITIONAL)].flatMap(([cn, tw]) => [...cn].filter((c) => !Object.values(TRADITIONAL).join('').includes(c) && !tw.includes(c))),
    )
    expect(simplified.size).toBeGreaterThan(80)
    for (const type of SECTION_TYPES) {
      const [cn, tw] = [texts(sample(type, 'zh-CN')), texts(sample(type, 'zh-TW'))]
      expect(tw).toHaveLength(cn.length)
      for (const text of tw)
        expect(
          [...text].filter((c) => simplified.has(c)),
          `${type}: ${text}`,
        ).toEqual([])
    }
  })
})

describe('pictures a section may start with', () => {
  const asset = (over: Partial<EditorMediaAsset>): EditorMediaAsset => ({
    assetId: '11111111-1111-4111-8111-111111111111',
    origin: 'UPLOADED',
    publicReady: true,
    skuCode: 'SL-1',
    ...over,
  })
  it('are photos of the shop’s own products that buyers may already see', () => {
    expect(startingPictures([asset({ alt: 'Street light' })])).toEqual([{ assetId: '11111111-1111-4111-8111-111111111111', alt: 'Street light' }])
    for (const not of [
      { publicReady: false },
      { publicReady: undefined },
      { skuCode: undefined },
      { origin: 'AI_GENERATED' },
      { origin: 'LICENSED_STOCK' },
    ] as const) {
      expect(startingPictures([asset(not as Partial<EditorMediaAsset>)])).toEqual([])
    }
    expect(startingPictures(undefined)).toEqual([])
  })
  it('make the first picture a carousel when there are two', () => {
    expect((sample('Hero', 'en', PICTURES).media as Props).kind).toBe('carousel')
    expect((sample('Hero', 'en', PICTURES.slice(0, 1)).media as Props).kind).toBe('image')
    // and the example drawings stand in for a shop without any
    for (const type of ['Hero', 'PageHeader', 'Image', 'ProductGallery'])
      expect(texts(sample(type)).filter((text) => text === 'Example picture')).not.toEqual([])
    expect(JSON.stringify(sample('ProductGallery', 'en', PICTURES))).not.toContain('Example picture')
  })
})

describe('the editor’s config', () => {
  it('starts new sections from the samples only when asked to', () => {
    const plain = buildPuckConfig(FULL_BLOCK_REGISTRY, { locale: 'en', contentLocale: 'en' })
    const beginner = buildPuckConfig(FULL_BLOCK_REGISTRY, { locale: 'en', contentLocale: 'zh-CN', sampleContent: true })
    for (const def of defs) {
      expect(plain.components[def.type]?.defaultProps).toEqual(def.defaults)
      expect(beginner.components[def.type]?.defaultProps).toEqual(sampleProps(def, 'zh-CN'))
    }
  })

  it('leaves an old example that nobody touched off the site, as before', () => {
    const old = defs
      .filter((def) => ['Announcement', 'AboutStory', 'FeatureStrip', 'Faq', 'OemProcess'].includes(def.type))
      .map((def) => placed(def.type, structuredClone(def.defaults) as Props))
    expect(old).toHaveLength(5)
    expect(withoutUnfilledExamples(page(...old), 'en').content).toEqual([])
  })
})

it.each(LOCALES)('%s: the questions in fold-out text make no downloads page either', (locale) => {
  const { list, foldOut } = SAMPLE_QUESTIONS[locale]
  expect(statedDownloadsFaq({ faqs: [...list, ...foldOut], downloads: [] })).toBeUndefined()
  const answered = { question: list[0].question, answer: 'Write to sales.' }
  expect(statedDownloadsFaq({ faqs: [...list, answered], downloads: [] })?.faqs).toEqual([answered])
})
