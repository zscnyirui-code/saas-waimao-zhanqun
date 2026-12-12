import type { PageData, PageDocument } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { compileStaticSiteRelease, createStaticSiteRenderer } from '../src/index.ts'

type Locale = 'en' | 'zh-CN'
const id = 'buyer-article-fixture'
const assetId = '00000000-0000-4000-8000-000000000b83'
const registry = createStaticSiteRenderer().fullBlockRegistry
const wording = {
  en: {
    headline: 'Design & materials',
    author: 'Editorial & team',
    date: 'Spring edition',
    body: 'Visible & useful',
    item: 'Finish samples',
    highlight: 'Field notes',
    link: 'See details',
    alt: 'Sample & finish',
  },
  'zh-CN': {
    headline: '设计与材料',
    author: '编辑小组',
    date: '春季刊',
    body: '正文与说明',
    item: '饰面样品',
    highlight: '编辑备注',
    link: '查看详情',
    alt: '样品饰面',
  },
}

function compile(optional = true) {
  const input = buildDemoCompileInput()
  const privacyId = input.site.settings.footer.legal.privacyPageId
  const pageData = (lang: Locale, prev: PageData): PageData => {
    const t = wording[lang]
    const article = {
      type: 'ArticleBody',
      props: {
        _v: 1,
        id,
        headline: t.headline,
        ...(optional ? { author: t.author, publishedDate: t.date, coverImage: { assetId, alt: t.alt } } : {}),
        content: {
          blocks: [
            { type: 'p', children: [{ text: t.body }, { text: t.highlight, bold: true }, { text: t.link, link: { kind: 'page', pageId: privacyId } }] },
            { type: 'ul', items: [[{ text: t.item, italic: true }]] },
          ],
        },
      },
    }
    return { ...prev, content: [...prev.content, article] }
  }
  const pages = input.site.pages.map((page) => {
    if (page.type !== 'CONTACT') return page
    const d = page.document as PageDocument
    if (!d.locales.en || !d.locales['zh-CN']) throw new Error('expected bilingual demo contact page')
    return { ...page, document: { ...d, locales: { en: pageData('en', d.locales.en), 'zh-CN': pageData('zh-CN', d.locales['zh-CN']) } } }
  })
  const assets = new Map(input.assets)
  assets.set(assetId, {
    id: assetId,
    publicPath: '/media/finish-fixture.webp',
    width: 640,
    height: 432,
    altText: 'Fixture fallback',
    contentSha256: 'e'.repeat(64),
  })
  return compileStaticSiteRelease({ ...input, site: { ...input.site, pages }, assets }, registry).files
}

function esc(s: string): string {
  return s.replaceAll('&', '&amp;')
}

function ownedArticle(html: string): string {
  const matches = [...html.matchAll(/<article\b[^>]*>[\s\S]*?<\/article>/gi)]
    .map((m) => m[0])
    .filter((el) => new RegExp(`^<article\\b[^>]*\\bid="${id}"`).test(el))
  expect(matches).toHaveLength(1)
  const article = matches[0] ?? ''
  expect(article.split('>')[0]).toMatch(/\bclass="[^"]*\bblock-articlebody\b/)
  return article
}

describe('C1 buyer-visible static ArticleBody on ordinary pages', () => {
  const files = compile()
  for (const lang of ['en', 'zh-CN'] as const) {
    const prefix = lang === 'en' ? '' : 'zh-CN/'
    const text = wording[lang]
    const other = wording[lang === 'en' ? 'zh-CN' : 'en']
    it(`${lang} includes only the configured, visible, localized headline and byline/date`, () => {
      const article = ownedArticle(files[`${prefix}contact/index.html`]?.content ?? '')
      expect(article).toMatch(new RegExp(`<h[1-6]\\b[^>]*>\\s*${esc(text.headline)}\\s*</h[1-6]>`))
      expect(article).toContain(esc(text.author))
      expect(article).toContain(text.date)
      expect(article).not.toMatch(/\bdatetime\s*=/i)
      expect(article).not.toContain(other.body)
    })
    it(`${lang} renders rich text and uses the locale's validated internal link`, () => {
      const article = ownedArticle(files[`${prefix}contact/index.html`]?.content ?? '')
      expect(article).toMatch(new RegExp(`<p\\b[^>]*>[\\s\\S]*?${esc(text.body)}[\\s\\S]*?</p>`))
      expect(article).toContain(`<strong>${text.highlight}</strong>`)
      expect(article).toMatch(new RegExp(`<ul\\b[^>]*>[\\s\\S]*?<li\\b[^>]*>[\\s\\S]*?<em>${text.item}</em>[\\s\\S]*?</li>[\\s\\S]*?</ul>`))
      expect(article).toMatch(new RegExp(`<a\\b[^>]*href="/${prefix}privacy/?"[^>]*>${text.link}</a>`))
    })
    it(`${lang} keeps the resolved local cover dimensions and localized alternative`, () => {
      const article = ownedArticle(files[`${prefix}contact/index.html`]?.content ?? '')
      const img = article.match(/<img\b[^>]*>/i)?.[0] ?? ''
      expect(img).toContain('src="/media/finish-fixture.webp"')
      expect(img).toContain('width="640"')
      expect(img).toContain('height="432"')
      expect(img).toContain(`alt="${esc(text.alt)}"`)
    })
  }
  it('does not invent an author, publication date or image when the optional metadata is absent', () => {
    const article = ownedArticle(compile(false)['contact/index.html']?.content ?? '')
    expect(article).toContain(esc(wording.en.body))
    expect(article).not.toContain(esc(wording.en.author))
    expect(article).not.toContain(wording.en.date)
    expect(article).not.toMatch(/<img\b|<time\b|\bdatetime=|unknown author|published on/i)
  })
})
