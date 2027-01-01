// Wave 2, lane "links": a stored link to a product or a category opens a page that is in the release, in the language of
// the buyer. Checked on the files a real compile writes: every internal address of every page has to name one of them.
import type { SiteLocale } from '@platform/core'
import type { Link } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { type CompileInput, compileIncrementalSiteRelease, createStaticSiteRenderer } from '../src/index.ts'

const LAMP = '00000000-0000-4000-8000-00000000b101'
const PANEL = '00000000-0000-4000-8000-00000000b102'
const GONE = '00000000-0000-4000-8000-00000000b103'
const CATEGORY = '00000000-0000-4000-8000-00000000b201'
const LIST_PAGE = '00000000-0000-4000-8000-00000000b301'
const OTHER_PAGE = '00000000-0000-4000-8000-00000000b302'
const product = (productId: string): Link => ({ kind: 'product', productId })
const category: Link = { kind: 'category', categoryId: CATEGORY }

type Block = { readonly type: string; readonly props: Record<string, unknown> }
type Page = CompileInput['site']['pages'][number]
const renderer = createStaticSiteRenderer()
const registry = renderer.fullBlockRegistry
const block = (type: string, id: string, props: Record<string, unknown> = {}): Block => ({
  type,
  props: { ...(registry.get(type)?.defaults ?? {}), ...props, id, _v: 1 },
})
const go = (link: Link) => ({ label: 'Go', link })
const words = (text: string) => ({ en: text, 'zh-CN': text })
const rich = (...children: object[]) => ({ blocks: children.map((child) => ({ type: 'p', children: [{ text: 'See ' }, child] })) })

const PLACES: readonly (readonly [string, (link: Link) => Block])[] = [
  ['a button', (link) => block('Button', 'place', { action: go(link), style: 'primary', align: 'start' })],
  ['a hero', (link) => block('Hero', 'place', { headline: 'Lamps', media: { kind: 'none' }, align: 'start', primaryAction: go(link) })],
  ['a banner', (link) => block('CtaBanner', 'place', { headline: 'Lamps', action: go(link) })],
  ['words of an article', (link) => block('RichText', 'place', { width: 'normal', content: rich({ text: 'this', link }) })],
  ['a list in an article', (link) => block('RichText', 'place', { width: 'normal', content: { blocks: [{ type: 'ul', items: [[{ text: 'this', link }]] }] } })],
  ['a picture', (link) => block('Image', 'place', { image: { assetId: GONE, alt: 'A lamp' }, link })],
  ['a case', (link) => block('CaseStudies', 'place', { items: [{ title: 'Harbour', summary: 'Lit', results: [], link }] })],
  ['a step of the breadcrumb', (link) => block('Breadcrumb', 'place', { homeLabel: 'Home', items: [go(link), { label: 'Here' }] })],
  ['the announcement bar', (link) => block('Announcement', 'place', { text: 'New lamps', tone: 'info', linkLabel: 'Go', link })],
  ['a download', (link) => block('DownloadList', 'place', { title: 'Files', items: [{ title: 'Sheet', fileType: 'PDF', link }] })],
  [
    'a card of a catalogue list',
    (link) => block('Catalog', 'place', { _variant: 'list-view', title: 'Range', items: [{ id: OTHER_PAGE, name: 'Card', link }] }),
  ],
  ['a card of an article list', (link) => block('ArticleList', 'place', { title: 'News', items: [{ title: 'Go', link }] })],
  ['an entry of the phone menu', (link) => block('OverlayPanel', 'place', { _variant: 'mobile-menu', items: [go(link)] })],
  [
    'a button inside an area',
    (link) => block('Section', 'around', { children: [block('Button', 'place', { action: go(link), style: 'primary', align: 'start' })] }),
  ],
]

const text = block('RichText', 'text', { width: 'normal', content: rich({ text: 'us.' }) })
const form = block('InquiryForm', 'form', { title: 'Ask', submitLabel: 'Send', consentText: 'I agree.', successMessage: 'Received.' })
const documentOf = (content: readonly Block[], title = 'Page', locales: readonly string[] = ['en', 'zh-CN']) => ({
  schemaVersion: 1,
  locales: Object.fromEntries(locales.map((locale) => [locale, { root: { props: { title } }, content: structuredClone(content) }])),
})
const page = (id: string, route: string, title: string, content: readonly Block[] = [text]): Page =>
  ({ id, type: 'CUSTOM', route, document: documentOf(content, title) }) as unknown as Page

interface Product {
  readonly id: string
  readonly slug: string
  /** the page of the product, when its id is another one */
  readonly pageId?: string
}
interface Shop {
  home?: readonly Block[]
  products?: readonly Product[]
  /** the list at /products: a page of the site, one made from the product records, or none */
  list?: 'page' | 'records' | 'none'
  contact?: { readonly route: string } | null
  menu?: Link
  footer?: Link
  pages?: readonly Page[]
  more?: Partial<CompileInput>
}
const LAMPS: readonly Product[] = [
  { id: LAMP, slug: 'street-lamp-60w' },
  { id: PANEL, slug: 'panel-40w' },
]

/** A release as the shop writes it: one page for every product at its readable name */
function shop({ home = [], products = LAMPS, list = 'page', contact = null, menu, footer, pages = [], more = {} }: Shop = {}): CompileInput {
  const demo = buildDemoCompileInput()
  const { header, footer: foot } = demo.site.settings
  const buyerPages: CompileInput['buyerPages'] = {
    siteNavigation: true,
    brandName: 'Northlight',
    catalog: {
      categories: [{ id: CATEGORY, name: 'Lamps', count: products.length }],
      products: products.map(({ id, slug }) => ({
        id,
        sku: slug,
        name: slug,
        categoryPath: ['Lamps'],
        certifications: [],
        moqLabel: '',
        detailHref: `/products/${slug}`,
      })),
    },
  }
  return {
    ...demo,
    trustLevel: 'T1',
    ...(list === 'records' ? { buyerPages } : {}),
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
        ...demo.site.pages.map((one) => {
          if (one.type === 'HOME') return { ...one, document: documentOf([...home, text]) }
          if (one.type === 'CONTACT') return { ...one, route: contact?.route ?? one.route, document: documentOf([contact ? form : text]) }
          return one
        }),
        ...products.map(({ id, slug, pageId = id }) => page(pageId, `/products/${slug}`, slug)),
        ...(list === 'page' ? [page(LIST_PAGE, '/products', 'Products')] : []),
        ...pages,
      ] as CompileInput['site']['pages'],
    },
  }
}
const publish = (site: Shop) => renderer.compileStaticSiteRelease(shop(site)).files
type Files = ReturnType<typeof publish>

const LANGUAGES: readonly (readonly [SiteLocale, string])[] = [
  ['en', ''],
  ['zh-CN', '/zh-CN'],
]
const fileOf = (route: string) => `${route.replace(/^\/+|\/+$/g, '')}/index.html`.replace(/^\//, '')
const html = (files: Files, route: string): string => {
  const file = files[fileOf(route)]
  if (!file) throw new Error(`no published page at ${route}`)
  return file.content
}
const main = (source: string) => source.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? ''
const hrefs = (source: string) => [...source.matchAll(/<a\b[^>]*?\bhref="([^"]*)"/g)].map((found) => found[1] ?? '')
/** Where a buyer without JavaScript ends: `#inquiry` on a page without a form is a line that links on to the form */
const endOf = (source: string, href: string) => (href === '#inquiry' ? (source.match(/<p id="inquiry"[^>]*><a href="([^"]*)"/)?.[1] ?? href) : href)
const endsOf = (source: string, name: string) =>
  [...source.matchAll(/<a\b[^>]*?\bhref="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)]
    .filter((found) => found[2]?.replace(/<[^>]+>/g, '').trim() === name)
    .map((found) => endOf(source, found[1] ?? ''))

/** Every link of the release that a buyer would follow to a 404 or into another language: "file -> address" */
function wrongLinks(files: Files): string[] {
  const own = 'https://demo.sites.platform.local'
  return Object.entries(files).flatMap(([path, file]) => {
    if (!path.endsWith('.html')) return []
    const chinese = path.startsWith('zh-CN/')
    // the language switch is the one place that leads to the other language
    const inLanguage = new Set(hrefs(file.content.replace(/<div class="(?:lang-switcher|bt-lang-switch)"[\s\S]*?<\/div>/g, '')))
    // (the error page itself has no address in either language, so the switch on it is not looked at)
    return [...new Set(path.endsWith('404.html') ? inLanguage : hrefs(file.content))].flatMap((stored) => {
      const href = stored.startsWith(own) ? stored.slice(own.length) || '/' : stored
      if (!href.startsWith('/') || href.startsWith('/_api/')) return []
      const route = href.split(/[?#]/)[0] ?? ''
      const found = Boolean(files[fileOf(route)] ?? files[route.slice(1)])
      const sameLanguage = /^\/zh-CN(?:\/|$)/.test(route) === chinese
      return found && (sameLanguage || !inLanguage.has(stored)) ? [] : [`${path} -> ${stored}`]
    })
  })
}

it('the check itself: a shop without such links has no wrong link, and a wrong one is found', () => {
  for (const list of ['page', 'records', 'none'] as const) expect(wrongLinks(publish({ list })), list).toEqual([])
  const files = publish({})
  const adding = (path: string, href: string): Files => ({
    ...files,
    [path]: { ...files[path], content: `${files[path]?.content}<a href="${href}">More</a>` } as Files[string],
  })
  expect(wrongLinks(adding('index.html', '/products/not-there'))).toEqual(['index.html -> /products/not-there'])
  expect(wrongLinks(adding('zh-CN/index.html', '/terms'))).toEqual(['zh-CN/index.html -> /terms'])
})

describe('a link in a section', () => {
  it.each(PLACES)('%s opens the page of the product at its readable name, in each language', (_place, make) => {
    const files = publish({ home: [make(product(LAMP))] })
    for (const [, prefix] of LANGUAGES) expect(hrefs(main(html(files, `${prefix}/`)))).toContain(`${prefix}/products/street-lamp-60w`)
    expect(wrongLinks(files)).toEqual([])
  })

  it.each(PLACES)('%s to a product that is gone, or to a category, stays and opens the product list', (_place, make) => {
    for (const link of [product(GONE), category]) {
      const files = publish({ home: [make(link)] })
      for (const [, prefix] of LANGUAGES) expect(hrefs(main(html(files, `${prefix}/`))), link.kind).toContain(`${prefix}/products`)
      expect(wrongLinks(files), link.kind).toEqual([])
    }
  })

  it.each(PLACES)('%s to a product that is gone opens the inquiry page of a shop without a product list', (_place, make) => {
    const files = publish({ home: [make(product(GONE))], products: [], list: 'none' })
    for (const [, prefix] of LANGUAGES) {
      const source = html(files, `${prefix}/`)
      expect(hrefs(main(source)).map((href) => endOf(source, href))).toContain(`${prefix}/inquiry`)
    }
    expect(wrongLinks(files)).toEqual([])
  })
})

describe('a link in the menu and the footer', () => {
  const everywhere = (files: Files, address: (prefix: string) => string, routes: readonly string[]) => {
    for (const [, prefix] of LANGUAGES)
      for (const route of routes)
        for (const name of ['Menu entry', 'Footer entry']) {
          const found = endsOf(html(files, prefix + route), name)
          expect(found.length, `${name} on ${prefix}${route}`).toBeGreaterThan(0)
          expect(new Set(found), `${name} on ${prefix}${route}`).toEqual(new Set([address(prefix)]))
        }
    expect(wrongLinks(files)).toEqual([])
  }
  const ROUTES = ['/', '/contact', '/products/panel-40w']

  it('opens the page of the product from every page', () => {
    everywhere(publish({ menu: product(LAMP), footer: product(LAMP) }), (prefix) => `${prefix}/products/street-lamp-60w`, ROUTES)
  })

  it.each([
    ['a product that is gone', product(GONE)],
    ['a category', category],
  ])('to %s opens the product list from every page', (_name, link) => {
    everywhere(publish({ menu: link, footer: link }), (prefix) => `${prefix}/products`, ROUTES)
  })

  it('to a product that is gone opens the inquiry page of a shop without a product list', () => {
    everywhere(publish({ menu: product(GONE), footer: product(GONE), products: [], list: 'none' }), (prefix) => `${prefix}/inquiry`, ['/', '/contact'])
  })

  it('in the second level of the menu too', () => {
    for (const [link, route] of [
      [product(LAMP), '/products/street-lamp-60w'],
      [product(GONE), '/products'],
      [category, '/products'],
    ] as const) {
      const files = publish({ menu: link, home: [block('Header', 'place', { _variant: 'mega-menu' })] })
      for (const [, prefix] of LANGUAGES) expect(endsOf(html(files, `${prefix}/`), 'Second level')).toEqual([prefix + route])
      expect(wrongLinks(files)).toEqual([])
    }
  })

  it('on the pages made from the product records, which have a header of their own', () => {
    for (const [link, route] of [
      [product(LAMP), '/products/street-lamp-60w'],
      [product(GONE), '/products'],
      [category, '/products'],
    ] as const) {
      const files = publish({ menu: link, list: 'records' })
      for (const [, prefix] of LANGUAGES) expect(new Set(endsOf(html(files, `${prefix}/products`), 'Menu entry')), link.kind).toEqual(new Set([prefix + route]))
      expect(wrongLinks(files)).toEqual([])
    }
  })
})

describe('which page is the page of a product', () => {
  const button = (link: Link) => block('Button', 'place', { action: go(link), style: 'primary', align: 'start' })

  it.each(['page', 'records'] as const)('the list may be a page of the site or one made from the records: %s', (list) => {
    const files = publish({ list, home: [button(product(GONE)), block('CtaBanner', 'two', { headline: 'Lamps', action: { label: 'Range', link: category } })] })
    for (const [, prefix] of LANGUAGES) {
      expect(endsOf(html(files, `${prefix}/`), 'Go')).toEqual([`${prefix}/products`])
      expect(endsOf(html(files, `${prefix}/`), 'Range')).toEqual([`${prefix}/products`])
    }
    expect(wrongLinks(files)).toEqual([])
  })

  it('the page has another id than the product', () => {
    const files = publish({ list: 'records', products: [{ id: LAMP, slug: 'street-lamp-60w', pageId: OTHER_PAGE }], home: [button(product(LAMP))] })
    for (const [, prefix] of LANGUAGES) expect(endsOf(html(files, `${prefix}/`), 'Go')).toEqual([`${prefix}/products/street-lamp-60w`])
    expect(wrongLinks(files)).toEqual([])
  })

  it('a page published at the id of the product is still found', () => {
    const files = publish({ products: [{ id: LAMP, slug: LAMP, pageId: OTHER_PAGE }], home: [button(product(LAMP))] })
    for (const [, prefix] of LANGUAGES) expect(endsOf(html(files, `${prefix}/`), 'Go')).toEqual([`${prefix}/products/${LAMP}`])
  })

  it('a product on sale whose page is not in the release opens the list', () => {
    const buyerPages = shop({ list: 'records' }).buyerPages
    const files = publish({ products: [], list: 'none', more: { buyerPages }, home: [button(product(LAMP))] })
    for (const [, prefix] of LANGUAGES) expect(endsOf(html(files, `${prefix}/`), 'Go')).toEqual([`${prefix}/products`])
  })

  it('the inquiry page it falls back to is the contact page where that has the form, at its own address', () => {
    const files = publish({ products: [], list: 'none', contact: { route: '/talk-to-us' }, home: [button(product(GONE))], menu: product(GONE) })
    for (const [, prefix] of LANGUAGES) expect(endsOf(html(files, `${prefix}/`), 'Go')).toEqual([`${prefix}/talk-to-us#inquiry`])
    expect(wrongLinks(files)).toEqual([])
  })

  it('a product without a page of its own in one language is never a 404 there', () => {
    const only = { ...page(LAMP, '/products/street-lamp-60w', 'Lamp'), document: documentOf([text], 'Lamp', ['en']) } as unknown as Page
    const files = publish({ products: [], pages: [only], home: [button(product(LAMP))], menu: product(LAMP) })
    for (const [, prefix] of LANGUAGES) expect(endsOf(html(files, `${prefix}/`), 'Go')).toEqual([`${prefix}/products/street-lamp-60w`])
    expect(wrongLinks(files)).toEqual([])
  })
})

describe('the next release', () => {
  const button = (id: string, name: string, link: Link) => block('CtaBanner', id, { headline: 'Lamps', action: { label: name, link } })
  const LINKS = [button('one', 'To the lamp', product(LAMP)), button('two', 'To the range', category)]
  const before: Shop = { home: LINKS }
  const renamed = [{ id: LAMP, slug: 'harbour-lamp' }, LAMPS[1] as Product]
  const without = LAMPS.slice(1)
  /** Both builds of the second release; they have to be the same, file by file */
  function next(first: Shop, second: Shop): { files: Files; reused: readonly string[] } {
    const [previous, input] = [shop(first), shop(second)]
    const full = renderer.compileStaticSiteRelease(input)
    const step = compileIncrementalSiteRelease(renderer.compileStaticSiteRelease(previous), previous, input, registry)
    expect(Object.keys(step.artifact.files).sort()).toEqual(Object.keys(full.files).sort())
    const different = Object.keys(full.files).filter((path) => step.artifact.files[path]?.content !== full.files[path]?.content)
    expect(different).toEqual([])
    expect(wrongLinks(full.files)).toEqual([])
    return { files: full.files, reused: step.reusedPageIds }
  }
  const lampLink = (files: Files) => LANGUAGES.map(([, prefix]) => endsOf(html(files, `${prefix}/`), 'To the lamp'))
  const at = (route: string) => LANGUAGES.map(([, prefix]) => [prefix + route])

  it('a renamed product: links on a page that did not change lead to the new address', () => {
    const { files, reused } = next(before, { ...before, products: renamed })
    expect(lampLink(files)).toEqual(at('/products/harbour-lamp'))
    expect(files['products/street-lamp-60w/index.html']).toBeUndefined()
    // only what links to it is built again
    expect(reused).toContain(PANEL)
  })

  it('a renamed product in the menu and the footer', () => {
    const site: Shop = { menu: product(LAMP), footer: product(LAMP) }
    const { files } = next(site, { ...site, products: renamed })
    for (const [, prefix] of LANGUAGES)
      for (const name of ['Menu entry', 'Footer entry'])
        expect(new Set(endsOf(html(files, `${prefix}/contact`), name)), name).toEqual(new Set([`${prefix}/products/harbour-lamp`]))
  })

  it('a renamed product whose page has another id', () => {
    const own = (slug: string): Shop => ({ ...before, list: 'records', products: [{ id: LAMP, slug, pageId: OTHER_PAGE }] })
    expect(lampLink(next(own('street-lamp-60w'), own('harbour-lamp')).files)).toEqual(at('/products/harbour-lamp'))
  })

  it('a product that leaves the release, and one that comes back', () => {
    expect(lampLink(next(before, { ...before, products: without }).files)).toEqual(at('/products'))
    expect(lampLink(next({ ...before, products: without }, before).files)).toEqual(at('/products/street-lamp-60w'))
  })

  it('a product that leaves and enters while the menu links to it', () => {
    const site: Shop = { menu: product(LAMP) }
    next(site, { ...site, products: without })
    next({ ...site, products: without }, site)
  })

  it.each(['page', 'records'] as const)('the product list itself goes and comes: %s', (list) => {
    const home = [button('one', 'To the lamp', product(LAMP))]
    const [open, closed]: Shop[] = [
      { home, list, products: without },
      { home, list: 'none', products: [] },
    ] as const
    const gone = next(open, closed).files
    for (const [, prefix] of LANGUAGES) expect(endsOf(html(gone, `${prefix}/`), 'To the lamp')).toEqual([`${prefix}/inquiry`])
    expect(lampLink(next(closed, open).files)).toEqual(at('/products'))
  })

  it('the contact page moves while a link to a product that is gone falls back to it', () => {
    const site = (route: string): Shop => ({
      home: [button('one', 'To the lamp', product(GONE))],
      list: 'none',
      products: [],
      contact: { route },
    })
    expect(lampLink(next(site('/contact'), site('/talk-to-us')).files)).toEqual(at('/talk-to-us#inquiry'))
  })
})

describe('what stays as it is', () => {
  const trail = (link: Link) => publish({ home: [block('Breadcrumb', 'place', { homeLabel: 'Home', items: [go(link), { label: 'Here' }] })] })

  it('the list a broken step of the breadcrumb falls back to is not told to search engines', () => {
    const files = trail(product(GONE))
    for (const [, prefix] of LANGUAGES) {
      const source = main(html(files, `${prefix}/`))
      expect(hrefs(source)).toContain(`${prefix}/products`)
      expect(source).not.toContain('BreadcrumbList')
    }
    expect(main(html(trail({ kind: 'page', pageId: LIST_PAGE }), '/'))).toContain('BreadcrumbList')
  })

  it('a shop without such links keeps its pages when a product is renamed', () => {
    const input = [shop(), shop({ products: [{ id: LAMP, slug: 'harbour-lamp' }, LAMPS[1] as Product] })] as const
    const step = compileIncrementalSiteRelease(renderer.compileStaticSiteRelease(input[0]), input[0], input[1], registry)
    expect(step.mode).toBe('INCREMENTAL')
    expect(step.recompiledPageIds).toEqual([LAMP])
  })
})
