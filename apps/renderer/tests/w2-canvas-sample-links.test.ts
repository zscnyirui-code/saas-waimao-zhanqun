// Wave 2, lane "canvas": a link whose product or category was never chosen. The editor stores its sample id for it, which no
// product and no category has, so on the site it leads to where an inquiry link leads, in the language of the page.
// Checked on the files a real compile writes, which is what Preview and Publish both show.
import type { SiteLocale } from '@platform/core'
import type { Link } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { type BlockRenderContext, renderBlock, resolveLinkHref } from '../src/block-html.ts'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { type CompileInput, createStaticSiteRenderer } from '../src/index.ts'

// written out here on purpose: it is stored in the drafts of merchants, so it may never become another one
const SAMPLE = '00000000-0000-4000-8000-00000000a101'
const REAL = '00000000-0000-4000-8000-00000000a102'
const NOT_ON_SALE = '00000000-0000-4000-8000-00000000a103'
const LIST = '00000000-0000-4000-8000-00000000a104'
const PICTURE = { assetId: SAMPLE, alt: 'A lamp' }
const product = (productId: string): Link => ({ kind: 'product', productId })
const category = (categoryId: string): Link => ({ kind: 'category', categoryId })
const INQUIRY: Link = { kind: 'inquiry' }

const SAMPLES: readonly (readonly [string, Link])[] = [
  ['the sample product', product(SAMPLE)],
  ['the sample category', category(SAMPLE)],
  ['the sample product in capitals', product(SAMPLE.toUpperCase())],
  ['the sample category in capitals', category(SAMPLE.toUpperCase())],
]

type Block = { readonly type: string; readonly props: Record<string, unknown> }
const renderer = createStaticSiteRenderer()
const registry = renderer.fullBlockRegistry
const block = (type: string, id: string, props: Record<string, unknown> = {}): Block => ({
  type,
  props: { ...(registry.get(type)?.defaults ?? {}), ...props, id, _v: 1 },
})

/** One block for every place of the renderer that turns a stored link into an address, with one link each */
const PLACES: readonly (readonly [string, (link: Link) => Block])[] = [
  ['a button', (link) => block('Button', 'place', { action: { label: 'Go', link }, style: 'primary', align: 'start' })],
  [
    'the button of a hero',
    (link) => block('Hero', 'place', { headline: 'Lamps', media: { kind: 'none' }, align: 'start', primaryAction: { label: 'Go', link } }),
  ],
  ['the button of a banner', (link) => block('CtaBanner', 'place', { headline: 'Lamps', action: { label: 'Go', link } })],
  [
    'words of an article',
    (link) => block('RichText', 'place', { width: 'normal', content: { blocks: [{ type: 'p', children: [{ text: 'See ' }, { text: 'this', link }] }] } }),
  ],
  ['a picture', (link) => block('Image', 'place', { image: PICTURE, link })],
  ['a case', (link) => block('CaseStudies', 'place', { items: [{ title: 'Harbour', summary: 'Lit', results: [], link }] })],
  ['a step of the breadcrumb', (link) => block('Breadcrumb', 'place', { homeLabel: 'Home', items: [{ label: 'Go', link }, { label: 'Here' }] })],
  ['an announcement', (link) => block('Announcement', 'place', { text: 'New lamps', tone: 'info', linkLabel: 'Go', link })],
  ['a download', (link) => block('DownloadList', 'place', { title: 'Files', items: [{ title: 'Sheet', fileType: 'PDF', link }] })],
  ['an entry of a catalogue list', (link) => block('Catalog', 'place', { _variant: 'list-view', title: 'Range', items: [{ id: REAL, name: 'HB-150', link }] })],
  ['an article of a list', (link) => block('ArticleList', 'place', { title: 'News', items: [{ title: 'Go', link }] })],
  ['an entry of the phone menu', (link) => block('OverlayPanel', 'place', { _variant: 'mobile-menu', items: [{ label: 'Go', link }] })],
]

const words = (text: string) => ({ en: text, 'zh-CN': text })
interface Site {
  home?: readonly Block[]
  /** the contact page has an inquiry form; without one the built-in page /inquiry takes the inquiries */
  form?: boolean
  menu?: Link
  footer?: Link
  pages?: CompileInput['site']['pages']
  more?: Partial<CompileInput>
}
function publish({ home = [], form = false, menu, footer, pages = [], more = {} }: Site) {
  const demo = buildDemoCompileInput()
  const text = block('RichText', 'text', { width: 'normal', content: { blocks: [{ type: 'p', children: [{ text: 'Write to us.' }] }] } })
  const contact = form ? block('InquiryForm', 'form', { title: 'Ask', submitLabel: 'Send', consentText: 'I agree.', successMessage: 'Received.' }) : text
  const document = (content: readonly Block[]) => ({
    schemaVersion: 1,
    locales: Object.fromEntries(['en', 'zh-CN'].map((locale) => [locale, { root: { props: { title: 'Page' } }, content: structuredClone(content) }])),
  })
  const { header, footer: foot } = demo.site.settings
  return renderer.compileStaticSiteRelease({
    ...demo,
    trustLevel: 'T1',
    ...more,
    site: {
      settings: {
        ...demo.site.settings,
        header: {
          ...header,
          nav: menu ? [...header.nav, { label: words('Menu entry'), link: menu, children: [{ label: words('Second level'), link: menu }] }] : header.nav,
        },
        footer: { ...foot, columns: footer ? [{ title: words('Range'), links: [{ label: words('Footer entry'), link: footer }] }] : [] },
      },
      pages: [
        ...demo.site.pages.map((page) =>
          page.type === 'HOME' ? { ...page, document: document([...home, text]) } : page.type === 'CONTACT' ? { ...page, document: document([contact]) } : page,
        ),
        ...pages,
      ] as CompileInput['site']['pages'],
    },
  }).files
}
type Files = ReturnType<typeof publish>

const LANGUAGES: readonly (readonly [SiteLocale, string])[] = [
  ['en', ''],
  ['zh-CN', '/zh-CN'],
]
const html = (files: Files, path: string): string => {
  const file = files[`${path.replace(/^\/|\/$/g, '')}/index.html`.replace(/^\//, '')]
  if (!file) throw new Error(`no published page at ${path}`)
  return file.content
}
const hrefs = (part: string) => [...part.matchAll(/<a\b[^>]*?\bhref="([^"]*)"/g)].map((found) => found[1])
/** Where a buyer without JavaScript ends: `#inquiry` on a page without a form is a line that links on to the form */
const endOf = (page: string, href = '') => (href === '#inquiry' ? (page.match(/<p id="inquiry"[^>]*><a href="([^"]*)"/)?.[1] ?? href) : href)
const main = (page: string) => page.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? ''
/** Where the links with these words end, on a whole page */
const endsOf = (page: string, name: string, part = page) =>
  [...part.matchAll(/<a\b[^>]*?\bhref="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)]
    .filter((found) => found[2]?.replace(/<[^>]+>/g, '').trim() === name)
    .map((found) => endOf(page, found[1]))
/** Every page of the release on which some link still holds the sample id */
const pagesLinkingToSample = (files: Files) =>
  Object.entries(files)
    .filter(([path, file]) => path.endsWith('.html') && /\bhref="[^"]*\/(?:products|categories)\/[^"]*a101/i.test(file.content))
    .map(([path]) => path)

describe('a link to the sample product or category in a section', () => {
  it.each(PLACES.flatMap(([place, make]) => SAMPLES.map(([name, link]) => [place, name, make, link] as const)))(
    '%s with %s leads to the inquiry page, in each language',
    (_place, _name, make, link) => {
      const files = publish({ home: [make(link)] })
      for (const [, prefix] of LANGUAGES) {
        const page = html(files, `${prefix}/`)
        expect(hrefs(main(page)).map((href) => endOf(page, href))).toContain(`${prefix}/inquiry`)
      }
      expect(pagesLinkingToSample(files)).toEqual([])
    },
  )

  it.each(SAMPLES)('%s leads to the form of the contact page where the site has one, as an inquiry link does', (_name, link) => {
    const files = publish({ form: true, home: [block('Button', 'place', { action: { label: 'Go', link }, style: 'primary', align: 'start' })] })
    for (const [, prefix] of LANGUAGES) expect(endsOf(html(files, `${prefix}/`), 'Go')).toEqual([`${prefix}/contact#inquiry`])
  })

  it.each(SAMPLES)('%s leads to the form of its own page where that has one', (_name, link) => {
    const button = block('Button', 'place', { action: { label: 'Go', link }, style: 'primary', align: 'start' })
    const form = block('InquiryForm', 'own-form', { title: 'Ask', submitLabel: 'Send', consentText: 'I agree.', successMessage: 'Received.' })
    const files = publish({ home: [button, form] })
    for (const [, prefix] of LANGUAGES) expect(endsOf(html(files, `${prefix}/`), 'Go')).toEqual(['#inquiry'])
  })
})

describe('a link to the sample product or category in the menu and the footer', () => {
  it.each(SAMPLES)('%s leads to the inquiry page from every page of the site, in each language', (_name, link) => {
    const files = publish({ menu: link, footer: link })
    for (const [, prefix] of LANGUAGES)
      for (const path of ['/', '/contact', '/privacy']) {
        const page = html(files, prefix + path)
        expect(endsOf(page, 'Menu entry'), `menu on ${prefix}${path}`).toEqual([`${prefix}/inquiry`])
        expect(endsOf(page, 'Footer entry'), `footer on ${prefix}${path}`).toEqual([`${prefix}/inquiry`])
      }
    expect(pagesLinkingToSample(files)).toEqual([])
  })

  it.each(SAMPLES)('%s in the second level of the menu too, where a section shows it', (_name, link) => {
    const files = publish({ menu: link, home: [block('Header', 'place', { _variant: 'mega-menu' })] })
    for (const [, prefix] of LANGUAGES) expect(endsOf(html(files, `${prefix}/`), 'Second level')).toEqual([`${prefix}/inquiry`])
  })

  it.each(SAMPLES)('%s in the menu of the pages made from the product records, which have a header of their own', (_name, link) => {
    const buyerPages: CompileInput['buyerPages'] = {
      siteNavigation: true,
      brandName: 'Northlight',
      catalog: {
        categories: [{ id: 'c1', name: 'Downlights', count: 1 }],
        products: [
          { id: 'p1', sku: 'DL-12', name: 'Downlight', categoryPath: ['Downlights'], certifications: [], moqLabel: 'MOQ 5', detailHref: '/products/dl-12' },
        ],
      },
    }
    const files = publish({ menu: link, more: { buyerPages } })
    for (const [, prefix] of LANGUAGES) {
      const found = endsOf(html(files, `${prefix}/products`), 'Menu entry')
      expect(found.length).toBeGreaterThan(0)
      expect(new Set(found)).toEqual(new Set([`${prefix}/inquiry`]))
    }
    expect(pagesLinkingToSample(files)).toEqual([])
  })

  it.each(SAMPLES)('%s on a site whose address has a path goes where its inquiry links go', (_name, link) => {
    const site = (one: Link) =>
      publish({
        menu: one,
        footer: one,
        home: [block('Button', 'place', { action: { label: 'Go', link: one }, style: 'primary', align: 'start' })],
        more: { baseUrl: 'https://shop.example/lamps/' },
      })
    const [files, twin] = [site(link), site(INQUIRY)]
    for (const [, prefix] of LANGUAGES) {
      for (const name of ['Go', 'Menu entry', 'Footer entry']) {
        const found = endsOf(html(files, `${prefix}/`), name)
        expect(found, name).toEqual(endsOf(html(twin, `${prefix}/`), name))
        expect(found[0], name).toMatch(new RegExp(`${prefix}/inquiry$`))
      }
    }
  })
})

describe('on the canvas of the editor and in the pictures of the library', () => {
  const ctx = (more: Partial<BlockRenderContext>): BlockRenderContext =>
    ({
      locale: 'zh-CN',
      settings: { defaultLocale: 'en', contact: {}, header: { inquiryButton: { enabled: false, label: {} }, nav: [] } },
      pagesById: new Map(),
      hasPageInquiryForm: false,
      siteInquiryHref: () => null,
      theme: buildDemoCompileInput().theme,
      assets: new Map(),
      ...more,
    }) as BlockRenderContext

  it.each(SAMPLES)('%s is drawn with the address of an inquiry link', (_name, link) => {
    expect(resolveLinkHref(link, ctx({}))).toEqual({ href: '/zh-CN/inquiry', external: false })
    expect(resolveLinkHref(link, ctx({ siteInquiryHref: () => '/zh-CN/contact#inquiry' }))).toEqual({ href: '/zh-CN/contact#inquiry', external: false })
    expect(resolveLinkHref(link, ctx({ keepInquiryAnchor: true }))).toEqual({ href: '#inquiry', external: false })
    const banner = block('CtaBanner', 'place', { headline: 'Lamps', action: { label: 'Go', link } })
    expect(endsOf(renderBlock(banner as never, ctx({})), 'Go')).toEqual(['/zh-CN/inquiry'])
  })
})

describe('what stays as it is', () => {
  // where a chosen product or category leads in every case: w2-product-links.test.ts
  it.each([
    ['a product on sale', product(REAL), '/products/hb-150'],
    ['a product that is not on sale', product(NOT_ON_SALE), '/products'],
    ['a real category', category(REAL), '/products'],
  ])('%s does not ask for an inquiry in a section, the menu and the footer', (_name, link, route) => {
    const demo = buildDemoCompileInput()
    const own = (id: string, at: string) => ({ ...demo.site.pages.find((page) => page.type === 'PRIVACY'), id, type: 'CUSTOM', route: at })
    const pages = [own(REAL, '/products/hb-150'), own(LIST, '/products')] as unknown as CompileInput['site']['pages']
    const files = publish({
      menu: link,
      footer: link,
      pages,
      home: [block('Button', 'place', { action: { label: 'Go', link }, style: 'primary', align: 'start' })],
    })
    for (const [, prefix] of LANGUAGES)
      for (const name of ['Go', 'Menu entry', 'Footer entry']) expect(endsOf(html(files, `${prefix}/`), name), name).toEqual([prefix + route])
  })

  it('a sample picture is still published, also inside a link that now asks for an inquiry', () => {
    const pictures = (link?: Link) =>
      main(html(publish({ home: [block('Image', 'place', { image: PICTURE, ...(link ? { link } : {}) })] }), '/')).match(/<img\b[^>]*>/g) ?? []
    expect(pictures()).toHaveLength(1)
    expect(pictures()[0]).toContain(SAMPLE)
    expect(pictures(product(SAMPLE))).toEqual(pictures())
  })

  it.each([
    ['a section', { home: [block('Button', 'place', { action: { label: 'Go', link: { kind: 'page', pageId: SAMPLE } }, style: 'primary', align: 'start' })] }],
    ['the menu', { menu: { kind: 'page', pageId: SAMPLE } as Link }],
    ['the footer', { footer: { kind: 'page', pageId: SAMPLE } as Link }],
  ])('the sample page in %s is refused as a page that does not exist', (_name, site) => {
    expect(() => publish(site)).toThrow(`page ${SAMPLE} does not exist`)
  })
})
