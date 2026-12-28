// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableJavaScriptFileLoading":true,"disableCSSFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}
/// <reference lib="dom" />
// Batch 30: changing language on a mailed quote or payment link must keep the buyer on the same quote.
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { createStaticSiteRenderer } from '../src/index.ts'

const TOKEN = 'b30-language-switch-token-0123456789'
const demo = buildDemoCompileInput()
const release = createStaticSiteRenderer().compileStaticSiteRelease({
  ...demo,
  buyerPages: { ...demo.buyerPages, quoteCheckoutEntry: { enabled: true } },
  site: { ...demo.site, settings: { ...demo.site.settings, locales: [...new Set([...demo.site.settings.locales, 'ar' as const])] } },
})

function pillsAfterScript(file: string, search: string) {
  const html = release.files[file]?.content
  if (typeof html !== 'string') throw new Error(`Missing compiled page ${file}`)
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const win = {
    addEventListener: () => {},
    location: { pathname: `/${file.replace(/\/index\.html$/, '')}`, search },
    fetch: () => new Promise(() => {}),
    document: doc,
    URLSearchParams,
    FormData,
    setTimeout,
    clearTimeout,
  }
  for (const [, src] of html.matchAll(/<script[^>]*\ssrc="\/([^"]+)"/g)) {
    const code = release.files[src ?? '']?.content
    if (typeof code === 'string' && code.includes('data-live-quote-entry')) runInNewContext(code, { ...win, window: win }, { timeout: 1000 })
  }
  return [...doc.querySelectorAll('a.bt-lang-pill')].map((a) => a.getAttribute('href') ?? '')
}

describe('language switcher on the buyer quote pages', () => {
  it.each([
    ['quote/index.html', ['/quote', '/ar/quote']],
    ['ar/quote/index.html', ['/quote', '/ar/quote']],
    ['quote/checkout/index.html', ['/quote/checkout', '/ar/quote/checkout']],
    ['ar/quote/checkout/index.html', ['/quote/checkout', '/ar/quote/checkout']],
  ])('%s keeps the token in every language link, only in the browser', (file, targets) => {
    const hrefs = pillsAfterScript(file, `?token=${TOKEN}`)
    for (const target of targets) expect(hrefs).toContain(`${target}?token=${TOKEN}`)
    expect(release.files[file]?.content).not.toContain(TOKEN)
  })

  it('leaves the language links alone when there is no token', () => {
    expect(pillsAfterScript('quote/index.html', '')).toContain('/ar/quote')
  })
})

describe('links in text and values on right-to-left pages', () => {
  const page = demo.site.pages.find((p) => p.route === '/')
  if (!page) throw new Error('demo site has no home page')
  const locales = (page.document as { locales: Record<string, { root: unknown; content: unknown[] }> }).locales
  const home = locales.en
  if (!home) throw new Error('demo home page has no English version')
  const document = {
    ...(page.document as object),
    locales: {
      ar: {
        ...home,
        content: [{ type: 'ProductGrid', props: { id: 'cards', _v: 1, title: 'P', source: { kind: 'all' }, limit: 12, columns: 3, showInquiryButton: false } }],
      },
      en: home,
    },
  }
  const built = createStaticSiteRenderer().compileStaticSiteRelease({
    ...demo,
    buyerPages: {
      ...demo.buyerPages,
      catalog: {
        categories: [],
        products: [
          {
            id: 'p1',
            sku: 'S',
            name: 'Lamp',
            slug: 'p1',
            categoryPath: [],
            certifications: [],
            powerLabel: '20 W',
            moqLabel: 'MOQ 100 pcs',
            detailHref: '/',
            hasVerifiedPricing: false,
          },
        ],
      },
    } as never,
    site: {
      ...demo.site,
      settings: { ...demo.site.settings, locales: ['en', 'ar'] },
      pages: demo.site.pages.map((p) => (p === page ? { ...p, document } : p)),
    },
  })
  const css = Object.entries(built.files).find(([path]) => path.endsWith('.css'))?.[1].content as string

  it('give text links the colour of the text around them, not the browser blue', () => {
    expect(css).toMatch(/\.site-main :is\([^)]*h2[^)]*\) a:not\(\[class\]\) \{ color: inherit;/)
  })

  it('isolate each value of an Arabic product card and say MOQ in Arabic', () => {
    expect(built.files['ar/index.html']?.content).toContain('<p class="card-summary"><bdi>20 W</bdi> · الحد الأدنى للطلب <bdi>100 pcs</bdi></p>')
  })
})
