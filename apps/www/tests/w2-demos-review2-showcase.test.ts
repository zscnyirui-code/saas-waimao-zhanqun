// @vitest-environment happy-dom
// What a visitor of the twenty public demos sees and reads: real photos where the section library has drawings, never the same
// photo in two sections one below the other, an opening sentence of the demo's own, all of it in four languages, and nothing
// that promises or claims anything for a company. The page of each demo says the example names are only there until a merchant
// puts their own in.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { exampleDrawing, exampleWord } from '@platform/renderer/example-content'
import { STARTER_CC0_MEDIA, starterCc0Label } from '@platform/renderer/starter-cc0-media'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { type BuiltinDemo, DEMO_IDS, DEMO_ROUTES, loadDemos } from '../../renderer/tests/w2-demos-rules'

const { notFoundMock, localeState } = vi.hoisted(() => ({
  notFoundMock: vi.fn(() => {
    throw new Error('NEXT_HTTP_ERROR_FALLBACK;404')
  }),
  localeState: { current: 'en' },
}))
vi.mock('next/navigation', () => ({ notFound: notFoundMock }))
vi.mock('next-intl/server', () => ({ getLocale: async () => localeState.current, getTranslations: async () => (key: string) => key }))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

import TemplateDetailRoute from '@/app/templates/[slug]/page'

type Handler = (request: Request, context: { params: Promise<{ slug: string; path?: string[] }> }) => Promise<Response>
const LANGUAGES = ['en', 'zh-CN', 'zh-TW', 'ar'] as const
type Language = (typeof LANGUAGES)[number]
const PHOTO_FILES = join(__dirname, '../../admin/public/starter-media/cc0')
const HAN = /\p{Script=Han}/u
const ARABIC = /\p{Script=Arabic}/u

// ---------------------------------------------------------------- the photos

/** The library's drawings. A person and a logo may stay drawn: no photo shows either. */
const DRAWINGS = new Map(
  ['landscape', 'jar', 'lamp', 'box', 'person', 'logo', 'evening', 'harbor', 'hall'].map((name, n) => [
    exampleDrawing(`00000000-0000-4000-8000-0000000e000${n + 1}`)?.src as string,
    name,
  ]),
)
const MAY_STAY_DRAWN = ['person', 'logo']
/** A toy locomotive and a telephone of 1876 stand for nothing their trades sell today */
const FITS_NOTHING = ['cc0-machinery-logistics', 'cc0-electronics-application']
/** Cranes on a waterfront and shelves of boxes fit a story or the works of any trade */
const FITS_ANY_STORY = ['cc0-lighting-logistics', 'cc0-small-appliance-logistics']
const slugOf = (src: string) => STARTER_CC0_MEDIA.find((item) => src.endsWith(item.publicPath))?.slug
const tradePhotos = (industry: string) =>
  STARTER_CC0_MEDIA.filter((item) => item.industry === industry && !FITS_NOTHING.includes(item.slug)).map((item) => item.slug)

// one look of the catalogue shows its page numbers and no cards
const GOODS = '.block-productgrid, .block-relatedproducts, .block-catalog:not(.catalog-pagination), .block-categorygrid'
const STORIES = '.block-article-list, .block-case-studies, .block-social-feed'
const WORKS = '.block-gallery'

// ---------------------------------------------------------------- the pages

interface Seen {
  readonly element: Element
  readonly name: string
  readonly photos: readonly string[]
  readonly drawn: readonly string[]
  readonly texts: readonly string[]
}
interface Page {
  readonly where: string
  readonly kind: string
  readonly sections: readonly Seen[]
}

function textsOf(node: Node): string[] {
  if (node.nodeType === 3) return node.textContent?.trim() ? [node.textContent.trim()] : []
  if (['SCRIPT', 'STYLE'].includes((node as Element).tagName)) return []
  return [...node.childNodes].flatMap(textsOf)
}

function read(html: string, where: string, kind: string): Page {
  const box = document.createElement('div')
  box.innerHTML = /<main[^>]*>([\s\S]*)<\/main>/.exec(html)?.[1] ?? ''
  const sections = [...box.children].map((element): Seen => {
    const pictures = [...element.querySelectorAll('img')].map((img) => img.getAttribute('src') ?? '')
    return {
      element,
      name: /\bblock-[a-z-]+/.exec(element.className)?.[0] ?? element.tagName,
      photos: pictures.flatMap((src) => slugOf(src) ?? []),
      drawn: pictures.flatMap((src) => DRAWINGS.get(src) ?? []).filter((name) => !MAY_STAY_DRAWN.includes(name)),
      texts: textsOf(element),
    }
  })
  return { where, kind, sections }
}

const kept = new Map<string, Promise<Page[]>>()
/** The eight pages of a demo in one language, as www serves them */
const open = (demo: BuiltinDemo, language: Language): Promise<Page[]> => {
  const key = `${demo.id} ${language}`
  const pages =
    kept.get(key) ??
    (async () => {
      const { GET } = (await import('../src/app/templates/[slug]/site/[[...path]]/route')) as unknown as { GET: Handler }
      return Promise.all(
        demo.pages.map(async ({ kind }) => {
          const path = [...(language === 'en' ? [] : [language]), ...DEMO_ROUTES[kind].split('/').filter(Boolean)]
          const res = await GET(new Request(`https://www.example.test/templates/${demo.id}/site/${path.join('/')}`), {
            params: Promise.resolve({ slug: demo.id, ...(path.length ? { path } : {}) }),
          })
          expect(res.status, `${key} ${kind}`).toBe(200)
          return read(await res.text(), `${key} ${kind}`, kind)
        }),
      )
    })()
  kept.set(key, pages)
  return pages
}
const demoOf = async (id: string) => (await loadDemos()).demos.find((d) => d.id === id) as BuiltinDemo
const allPages = async (demo: BuiltinDemo) => (await Promise.all(LANGUAGES.map((language) => open(demo, language)))).flat()

/** What a demo's home page opens with: its headline, the sentence below it and the words of the button */
async function openingOf(demo: BuiltinDemo, language: Language) {
  const home = (await open(demo, language)).find((page) => page.kind === 'home') as Page
  const first = home.sections.find((section) => section.element.querySelector('h1'))?.element
  const headline = first?.querySelector('h1')
  const sentence = [...(headline?.parentElement?.querySelectorAll('p') ?? [])].map((p) => p.textContent?.trim() ?? '').find((text) => text.length > 0)
  return {
    headline: headline?.textContent?.trim() ?? '',
    sentence: sentence ?? '',
    button: headline?.parentElement?.querySelector('a')?.textContent?.trim() ?? '',
  }
}

// ---------------------------------------------------------------- what the words may not say

const PROMISES: Record<Language, RegExp> = {
  en: /\bwe(?: will|['’]ll| make| made| build| built| produce| manufacture| ship| deliver| guarantee)\b|\b(?:made|built|printed|cut|tailored) (?:to|from) your\b|guarantee|warrant(?:y|ies)/i,
  'zh-CN': /我们(?:会|将|一起|生产|制造|制作|提供|保证|承诺|能)|按您的[^。？]*(?:做|制作|生产|制造)|按图纸?[^。？]*(?:制作|生产|制造)|保证|承诺|质保/,
  'zh-TW': /我們(?:會|將|一起|生產|製造|製作|提供|保證|承諾|能)|按您的[^。？]*(?:做|製作|生產|製造)|按圖[^。？]*(?:製作|生產|製造)|保證|承諾|保固/,
  ar: /نضمن|ضمان|سوف|سنقوم|نصنع|ننتج|(?:تصنيع|تجميعات) حسب/,
}
const CERTIFICATES = /\b(?:ISO|CE|RoHS|UL|FDA|FCC|SGS|BSCI|REACH)\b|\bcertified\b|(?:通过|通過|获得|獲得)[^。]*(?:认证|認證)/i
/** The number of a step or of a page of the catalogue */
const COUNTS = /^\d(?:\.\s.*)?$/

/** Facts only a company can state, by the section they stand in: what has to be there instead of one */
const STAND_INS: readonly (readonly [section: string, en: string, zh: string, zhTw: string])[] = [
  ['.block-factory-stats', exampleWord('number', 'en'), exampleWord('number', 'zh-CN'), exampleWord('number', 'zh-TW')],
  ['.block-spec-table', exampleWord('value', 'en'), exampleWord('value', 'zh-CN'), exampleWord('value', 'zh-TW')],
  ['.block-certificate-wall', exampleWord('certificate', 'en'), exampleWord('certificate', 'zh-CN'), exampleWord('certificate', 'zh-TW')],
  ['.block-testimonials', 'Your customer’s review goes here', '这里放客户对您的评价', ''],
  ['.block-testimonials', 'Customer name', '客户姓名', ''],
  ['.block-customer-logos', 'Customer name', '客户名称', ''],
  ['.block-case-studies', 'Name of the project', '项目名称', ''],
  ['.block-company-timeline', 'What happened', '发生了什么', ''],
  ['.block-team-grid', 'Name of a colleague', '同事姓名', ''],
  ['.block-trade-shows', 'Name of the trade show', '展会名称', ''],
]

describe.each(DEMO_IDS)('%s', (id) => {
  it('shows starter photos that exist, and a drawing only where no fitting photo is left', async () => {
    const demo = await demoOf(id)
    const own = tradePhotos(demo.industry)
    const wrong: string[] = []
    for (const page of await allPages(demo)) {
      page.sections.forEach((section, n) => {
        const around = page.sections.slice(Math.max(0, n - 1), n + 2).flatMap((s) => s.photos)
        const fitting = section.element.matches(`${STORIES}, ${WORKS}`) ? [...own, ...FITS_ANY_STORY] : own
        const left = fitting.filter((slug) => !around.includes(slug))
        if (section.drawn.length > 0 && left.length > 0) wrong.push(`${page.where} ${section.name}: draws ${section.drawn}, has ${left}`)
      })
      // leaving the pictures away is not the answer: goods, stories and the works are each seen somewhere on their page
      for (const [what, group] of Object.entries({ GOODS, STORIES, WORKS })) {
        const those = page.sections.filter((s) => s.element.matches(group) || s.element.querySelector(group))
        if (those.length > 0 && those.every((s) => s.photos.length === 0)) wrong.push(`${page.where}: no photo for ${what}`)
      }
      for (const section of page.sections) {
        const goods = [...(section.element.matches(GOODS) ? [section.element] : []), ...section.element.querySelectorAll(GOODS)]
        for (const img of goods.flatMap((el) => [...el.querySelectorAll('img')])) {
          const slug = slugOf(img.getAttribute('src') ?? '')
          if (slug && ![...own, ...FITS_ANY_STORY].includes(slug)) wrong.push(`${page.where} ${section.name}: sells ${slug}`)
        }
      }
    }
    expect(wrong).toEqual([])
  }, 90_000)

  it('serves the file of every photo, described in the language of the page', async () => {
    const demo = await demoOf(id)
    const wrong: string[] = []
    let photos = 0
    for (const language of LANGUAGES) {
      for (const page of await open(demo, language)) {
        for (const img of page.sections.flatMap((s) => [...s.element.querySelectorAll('img')])) {
          const src = img.getAttribute('src') ?? ''
          if (DRAWINGS.has(src)) continue
          photos += 1
          const item = STARTER_CC0_MEDIA.find((i) => i.slug === slugOf(src))
          if (!item || !src.startsWith(`/templates/${id}/site/`) || !existsSync(join(PHOTO_FILES, item.file))) wrong.push(`${page.where}: ${src}`)
          else if (img.getAttribute('alt') !== starterCc0Label(item, language)) wrong.push(`${page.where}: ${item.slug} is called ${img.getAttribute('alt')}`)
        }
      }
    }
    expect(wrong).toEqual([])
    expect(photos).toBeGreaterThan(8 * LANGUAGES.length)
  }, 90_000)

  it('never shows a photo again in the very next section', async () => {
    const again = (await allPages(await demoOf(id))).flatMap((page) =>
      page.sections.slice(1).flatMap((section, n) => {
        const before = page.sections[n] as Seen
        const twice = [...new Set(section.photos.filter((slug) => before.photos.includes(slug)))]
        return twice.length > 0 ? [`${page.where}: ${before.name} and ${section.name} both show ${twice}`] : []
      }),
    )
    expect(again).toEqual([])
  }, 90_000)

  it('shows the same sections and photos in every language', async () => {
    const demo = await demoOf(id)
    const pictured = async (language: Language) => (await open(demo, language)).map((page) => page.sections.map((s) => [s.name, ...s.photos].join(' ')))
    const english = await pictured('en')
    for (const language of ['zh-CN', 'zh-TW', 'ar'] as const) expect(await pictured(language), `${id} ${language}`).toEqual(english)
  }, 90_000)

  it('says what is on sale in the words of the trade, in every language', async () => {
    const demo = await demoOf(id)
    const plain = [exampleWord('product', 'en'), 'Category name', exampleWord('productText', 'en')]
    const plainChinese = [exampleWord('product', 'zh-CN'), exampleWord('product', 'zh-TW'), '分类名称', '分類名稱', exampleWord('productText', 'zh-CN')]
    for (const language of LANGUAGES) {
      for (const page of await open(demo, language)) {
        for (const section of page.sections) {
          for (const text of section.texts) {
            expect([...plain, ...plainChinese], `${page.where} ${section.name}`).not.toContain(text)
            if (language === 'en') expect(text, page.where).not.toMatch(HAN)
          }
          for (const heading of section.element.querySelectorAll(`:is(${GOODS}) h3`)) {
            expect(heading.textContent, `${page.where} ${section.name}`).toMatch(
              language === 'en' ? /^[^\p{Script=Han}\p{Script=Arabic}]+$/u : language === 'ar' ? ARABIC : HAN,
            )
          }
        }
      }
    }
  }, 90_000)

  it('promises nothing in the name of a company: no "we will", no "made to your", no year, number or certificate', async () => {
    const demo = await demoOf(id)
    const said: string[] = []
    for (const language of LANGUAGES) {
      for (const page of await open(demo, language)) {
        for (const text of new Set(page.sections.flatMap((s) => s.texts))) {
          if (PROMISES[language].test(text) || PROMISES.en.test(text) || CERTIFICATES.test(text) || (/\p{Nd}/u.test(text) && !COUNTS.test(text)))
            said.push(`${page.where}: ${text}`)
        }
      }
    }
    expect(said).toEqual([])
  }, 90_000)

  it('leaves figures, customers, certificates and people as stand-ins', async () => {
    const demo = await demoOf(id)
    const { TRADITIONAL } = await import('@platform/renderer/section-samples-tw')
    const missing: string[] = []
    for (const language of LANGUAGES) {
      for (const page of await open(demo, language)) {
        for (const [selector, en, zh, zhTw] of STAND_INS) {
          for (const section of page.sections.flatMap((s) => [...(s.element.matches(selector) ? [s.element] : []), ...s.element.querySelectorAll(selector)])) {
            const texts = textsOf(section)
            const wanted = { en, 'zh-CN': zh, 'zh-TW': zhTw || TRADITIONAL[zh], ar: en }[language]
            // Arabic may keep the English stand-in or have one of its own
            const there = texts.includes(wanted as string) || (language === 'ar' && texts.length > 1 && texts.slice(1).every((text) => ARABIC.test(text)))
            if (!there) missing.push(`${page.where} ${selector}: no "${wanted}"`)
          }
        }
      }
    }
    expect(missing).toEqual([])
  }, 90_000)
})

describe('the opening of the twenty demos', () => {
  it.each(LANGUAGES)(
    '%s: every demo has a sentence of its own',
    async (language) => {
      const { demos } = await loadDemos()
      const script = { en: /^[^\p{Script=Han}\p{Script=Arabic}]+$/u, 'zh-CN': HAN, 'zh-TW': HAN, ar: ARABIC }[language]
      const sentences = new Map<string, string>()
      for (const demo of demos) {
        const { headline, sentence } = await openingOf(demo, language)
        expect(headline, demo.id).toMatch(script)
        expect(sentence, demo.id).toMatch(script)
        expect(sentence, demo.id).not.toBe(headline)
        expect(sentence, `${demo.id}: the library's words`).not.toMatch(/^(?:Browse our products|浏览我们的产品|瀏覽我們的產品)/)
        expect(sentences.get(sentence), `${demo.id} says "${sentence}" too`).toBeUndefined()
        sentences.set(sentence, demo.id)
      }
      expect(sentences.size).toBe(20)
    },
    240_000,
  )

  it.each(LANGUAGES)(
    '%s: every demo has a headline of its own, without a promise, a number or a certificate',
    async (language) => {
      const { demos } = await loadDemos()
      const said = new Map<string, string>()
      for (const demo of demos) {
        const { headline } = await openingOf(demo, language)
        expect(headline, demo.id).not.toBe('')
        expect(said.get(headline), `${demo.id} is headed "${headline}" too`).toBeUndefined()
        said.set(headline, demo.id)
        expect(headline, demo.id).not.toMatch(PROMISES[language])
        expect(headline, demo.id).not.toMatch(CERTIFICATES)
        expect(headline, demo.id).not.toMatch(/\p{Nd}/u)
      }
      expect(said.size).toBe(20)
    },
    240_000,
  )

  it('a button of its own in English is one in every language', async () => {
    const { demos } = await loadDemos()
    const shared: string[] = []
    const english = await Promise.all(demos.map(async (demo) => (await openingOf(demo, 'en')).button))
    for (const language of ['zh-CN', 'zh-TW', 'ar'] as const) {
      const words = await Promise.all(demos.map(async (demo) => (await openingOf(demo, language)).button))
      words.forEach((word, n) => {
        const own = english.filter((other) => other === english[n]).length === 1
        if (own && (word === '' || words.filter((other) => other === word).length > 1)) shared.push(`${demos[n]?.id} ${language}: ${word}`)
      })
    }
    expect(shared).toEqual([])
  }, 240_000)

  it.each(LANGUAGES)(
    '%s: at least fifteen demos show named goods',
    async (language) => {
      const { demos } = await loadDemos()
      const pages = await Promise.all(demos.map((demo) => open(demo, language)))
      const naming = pages.filter((own) => own.some((page) => page.sections.some((s) => s.element.querySelector(`:is(${GOODS}) h3`))))
      expect(naming.length).toBeGreaterThanOrEqual(15)
    },
    240_000,
  )

  it('Traditional Chinese is not Simplified Chinese again', async () => {
    const { demos } = await loadDemos()
    for (const demo of demos) expect((await openingOf(demo, 'zh-TW')).sentence, demo.id).not.toBe((await openingOf(demo, 'zh-CN')).sentence)
  }, 240_000)
})

describe('the page of a demo on www', () => {
  const RULES = {
    en: [/\bexample|sample/i, /\bnames?\b/i, /\b(?:replaced?|swap(?:ped)?|give way)\b/i, /\byour(?: own)?\b[^.]*\bproducts?\b/i, /\b(?:words?|texts?)\b/i],
    'zh-CN': [/示例/, /名称|名字/, /替换|换成|换为/, /您(?:自己)?的[^。]*产品/, /文字|文案/],
  }
  /** The elements that hold nothing but one line of words */
  const linesOf = (html: string) => {
    const box = document.createElement('div')
    box.innerHTML = html
    return [...(box.querySelector('main')?.querySelectorAll('p, li, span, small, div') ?? [])]
      .filter((el) => el.children.length === 0)
      .map((el) => el.textContent?.trim() ?? '')
  }
  const show = async (slug: string, locale: 'en' | 'zh-CN') => {
    localeState.current = locale
    return linesOf(renderToStaticMarkup(await TemplateDetailRoute({ params: Promise.resolve({ slug }) })))
  }

  it.each(['en', 'zh-CN'] as const)('%s: says in one line that the example names give way to the merchant’s own products and words', async (locale) => {
    for (const id of DEMO_IDS) {
      const found = (await show(id, locale)).filter((line) => RULES[locale].every((rule) => rule.test(line)))
      expect(found, `${id}: one line with ${RULES[locale].join(' ')}`).toHaveLength(1)
      expect(found[0]?.length, `${id}: a line, not a paragraph`).toBeLessThanOrEqual(200)
      if (locale === 'en') expect(found[0]).not.toMatch(HAN)
    }
  })

  it('does not say so on the two template pages, which show no example names', async () => {
    for (const locale of ['en', 'zh-CN'] as const)
      for (const slug of ['lighting', 'appliances'])
        expect((await show(slug, locale)).filter((line) => RULES[locale].every((rule) => rule.test(line)))).toEqual([])
  })
})
