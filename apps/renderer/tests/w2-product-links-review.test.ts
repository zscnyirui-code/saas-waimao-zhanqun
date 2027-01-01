// Wave 2, lane "links", after the review: a card of a catalogue list that links to a product is no product of its own, and
// a link finds its product however the letters of the id are written. Checked on the files a real compile writes.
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
const OWN_PAGE = '00000000-0000-4000-8000-00000000b302'
const PICK = '00000000-0000-4000-8000-00000000b401'
const SECOND_PICK = '00000000-0000-4000-8000-00000000b402'
const LANGUAGES: readonly (readonly [SiteLocale, string])[] = [
  ['en', ''],
  ['zh-CN', '/zh-CN'],
]

type Block = { readonly type: string; readonly props: Record<string, unknown> }
type Page = CompileInput['site']['pages'][number]
interface Product {
  readonly id: string
  readonly slug: string
}
const LAMPS: readonly Product[] = [
  { id: LAMP, slug: 'street-lamp-60w' },
  { id: PANEL, slug: 'panel-40w' },
]
const renderer = createStaticSiteRenderer()
const registry = renderer.fullBlockRegistry
const block = (type: string, id: string, props: Record<string, unknown> = {}): Block => ({
  type,
  props: { ...(registry.get(type)?.defaults ?? {}), ...props, id, _v: 1 },
})
const product = (productId: string): Link => ({ kind: 'product', productId })
const category = (categoryId: string): Link => ({ kind: 'category', categoryId })
const cards = (id: string, ...items: readonly (readonly [id: string, link: Link, name?: string])[]) =>
  block('Catalog', id, { title: 'Range', items: items.map(([card, link, name = 'Pick of the month']) => ({ id: card, name, link })) })
const grid = (limit = 12) => block('ProductGrid', 'grid', { title: 'All', source: { kind: 'all' }, limit })
const button = (link: Link) => block('Button', 'go', { action: { label: 'Go', link }, style: 'primary', align: 'start' })
const text = block('RichText', 'text', { width: 'normal', content: { blocks: [{ type: 'p', children: [{ text: 'About us.' }] }] } })

const documentOf = (content: readonly Block[], title = 'Page') => ({
  schemaVersion: 1,
  locales: Object.fromEntries(LANGUAGES.map(([locale]) => [locale, { root: { props: { title } }, content: structuredClone(content) }])),
})
const page = (id: string, route: string, content: readonly Block[] = [text]): Page =>
  ({ id, type: 'CUSTOM', route, document: documentOf(content, route) }) as unknown as Page

interface Shop {
  readonly home: readonly Block[]
  /** the products with a page at their readable name */
  readonly products?: readonly Product[]
  /** whether the release is given the product records; without them the shop has pages only */
  readonly records?: boolean
  readonly pages?: readonly Page[]
  readonly menu?: Link
}
function shop({ home, products = LAMPS, records = true, pages = [], menu }: Shop): CompileInput {
  const demo = buildDemoCompileInput()
  const { settings } = demo.site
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
  const label = { en: 'Menu entry', 'zh-CN': 'Menu entry' }
  return {
    ...demo,
    trustLevel: 'T1',
    ...(records ? { buyerPages } : {}),
    site: {
      settings: menu ? { ...settings, header: { ...settings.header, nav: [{ label, link: menu }] } } : settings,
      pages: [
        ...demo.site.pages.map((one) => (one.type === 'HOME' ? { ...one, document: documentOf([...home, text]) } : one)),
        ...products.map(({ id, slug }) => page(id, `/products/${slug}`)),
        ...pages,
      ] as CompileInput['site']['pages'],
    },
  }
}

const publish = (site: Shop) => renderer.compileStaticSiteRelease(shop(site)).files
type Files = ReturnType<typeof publish>
const html = (files: Files, route: string): string => {
  const path = `${route.replace(/^\/+|\/+$/g, '')}/index.html`.replace(/^\//, '')
  const file = files[path]
  if (!file) throw new Error(`no published page at ${route}`)
  return file.content
}
/** The products of the grid on the home page, in order: [id, address] */
const inGrid = (files: Files, prefix: string) => {
  const section = html(files, `${prefix}/`).match(/<section\b[^>]*\bblock-productgrid\b[\s\S]*?<\/section>/)?.[0]
  if (!section) throw new Error('no product grid on the home page')
  return [...section.matchAll(/data-product-id="([^"]+)"[\s\S]*?data-product-detail-link="true" href="([^"]+)"/g)].map((m) => [m[1], m[2]])
}
const named = (source: string, name: string) =>
  [...source.matchAll(/<a\b[^>]*?\bhref="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)]
    .filter((found) => found[2]?.replace(/<[^>]+>/g, '').trim() === name)
    .map((found) => found[1])
const real = (prefix: string) => LAMPS.map(({ id, slug }) => [id, `${prefix}/products/${slug}`])

describe('a card of a catalogue list is no product of its own', () => {
  it.each([
    ['a product on sale', product(LAMP)],
    ['a product on sale, its id in upper case', product(LAMP.toUpperCase())],
    ['a product that is not on sale', product(GONE)],
    ['a category', category(CATEGORY)],
  ])('when it links to %s', (_name, link) => {
    const files = publish({ home: [cards('range', [PICK, link]), grid()] })
    for (const [locale, prefix] of LANGUAGES) {
      expect(html(files, `${prefix}/`), locale).toContain('Pick of the month')
      expect(inGrid(files, prefix), locale).toEqual(real(prefix))
    }
  })

  it('when the product has a page at a readable address and no record', () => {
    const files = publish({ records: false, home: [cards('range', [PICK, product(LAMP)]), grid()] })
    for (const [locale, prefix] of LANGUAGES) expect(inGrid(files, prefix), locale).toEqual([])
  })

  it('and takes no place from the real products of a grid with a limit', () => {
    // a shop without records: its products are the cards of its own list, which comes after the home page
    const list = page(LIST_PAGE, '/products', [cards('list', ...LAMPS.map(({ id, slug }) => [id, { kind: 'page', pageId: id } as Link, slug] as const))])
    const picks = cards('range', [PICK, product(LAMP)], [SECOND_PICK, category(CATEGORY)])
    for (const records of [false, true])
      for (const limit of [1, 2, 3]) {
        const files = publish({ records, home: [picks, grid(limit)], ...(records ? {} : { pages: [list] }) })
        for (const [locale, prefix] of LANGUAGES)
          expect(inGrid(files, prefix), `${locale}, limit ${limit}, records ${records}`).toEqual(real(prefix).slice(0, limit))
      }
  })
})

describe('a card that counts as a product, as before', () => {
  it('links to a product without a record whose page is published at its id', () => {
    const own = page(OWN_PAGE, `/products/${GONE}`)
    for (const records of [false, true]) {
      const files = publish({ records, pages: [own], home: [cards('range', [PICK, product(GONE)]), grid()] })
      for (const [locale, prefix] of LANGUAGES)
        expect(inGrid(files, prefix), `${locale}, records ${records}`).toEqual([...(records ? real(prefix) : []), [PICK, `${prefix}/products/${GONE}`]])
    }
  })

  it('links to a page', () => {
    const files = publish({ pages: [page(OWN_PAGE, '/made-to-order')], home: [cards('range', [PICK, { kind: 'page', pageId: OWN_PAGE }]), grid()] })
    for (const [locale, prefix] of LANGUAGES) expect(inGrid(files, prefix), locale).toEqual([...real(prefix), [PICK, `${prefix}/made-to-order`]])
  })
})

describe('a link with the id of the product in upper case', () => {
  const link = product(LAMP.toUpperCase())
  const expectEverywhere = (files: Files, route: string) => {
    for (const [locale, prefix] of LANGUAGES) {
      const home = html(files, `${prefix}/`)
      expect(named(home, 'Go'), locale).toEqual([prefix + route])
      expect(new Set(named(home, 'Menu entry')), locale).toEqual(new Set([prefix + route]))
    }
  }

  it.each([true, false])('opens the page of the product, with the product records or without: %s', (records) => {
    expectEverywhere(publish({ records, home: [button(link)], menu: link }), '/products/street-lamp-60w')
  })

  it('opens the page published at the id of the product, at the address it has', () => {
    const files = publish({ products: [], records: false, pages: [page(OWN_PAGE, `/products/${LAMP}`)], home: [button(link)], menu: link })
    expectEverywhere(files, `/products/${LAMP}`)
  })

  it.each([
    ['a section', { home: [button(link)] }],
    ['a section and the menu', { home: [button(link)], menu: link }],
  ] as const)('in %s follows a renamed product in an incremental build', (_place, site) => {
    const renamed = [{ id: LAMP, slug: 'harbour-lamp' }, ...LAMPS.slice(1)]
    for (const records of [true, false]) {
      const [previous, next] = [shop({ ...site, records }), shop({ ...site, records, products: renamed })]
      const step = compileIncrementalSiteRelease(renderer.compileStaticSiteRelease(previous), previous, next, registry)
      const full = renderer.compileStaticSiteRelease(next).files
      for (const [locale, prefix] of LANGUAGES)
        expect(named(html(step.artifact.files, `${prefix}/`), 'Go'), `${locale}, records ${records}`).toEqual([`${prefix}/products/harbour-lamp`])
      expect(Object.keys(full).filter((path) => step.artifact.files[path]?.content !== full[path]?.content)).toEqual([])
    }
  })
})
