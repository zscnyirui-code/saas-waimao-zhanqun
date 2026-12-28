// After a template switch: settings never count as the merchant's own words, the editor mark equals what publishing does,
// no dead filter buttons, no headingless product page, and every published page with content is reachable.
import type { PageData } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { compileStaticSiteRelease } from '../src/compiler.ts'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { FULL_BLOCK_REGISTRY } from '../src/extended-blocks.ts'
import { exampleMarks, withoutUnfilledExamples } from '../src/unfilled-examples.ts'

const block = (type: string, id: string, extra: Record<string, unknown> = {}) => ({
  type,
  props: { ...structuredClone(FULL_BLOCK_REGISTRY.get(type)?.defaults as Record<string, unknown>), id, _v: 1, ...extra },
})
const page = (content: unknown[], title = 'Factory') => ({ root: { props: { title } }, content }) as unknown as PageData
const ids = (data: PageData) => withoutUnfilledExamples(data, 'en').content.map((b) => b.props.id)

describe('only words and media count', () => {
  it.each([
    ['Announcement', { tone: 'promo', _variant: 'centered' }],
    ['Announcement', { link: { kind: 'inquiry' } }],
    ['RichText', { width: 'narrow' }],
    ['ComparisonTable', { highlightRecommended: true, showUnitRow: false }],
    ['ArticleList', { columns: 2, limit: 3, showDate: false }],
  ])('%s with changed settings only is still an example', (type, extra) => {
    expect(ids(page([block(type, 'a', extra)]))).toEqual([])
  })

  it('publishes the block once its text is the merchant’s', () => {
    expect(ids(page([block('Announcement', 'a', { text: 'Closed 1 to 7 October' })]))).toEqual(['a'])
  })

  it.each(['Announcement', 'Showcase', 'Video', 'GlobalTrade'])('%s as the canvas holds it (empty optional fields) is marked', (type) => {
    const empty = { link: undefined, linkLabel: '', video: null, poster: undefined, image: { assetId: '', alt: '' }, intro: '', action: undefined }
    expect(exampleMarks(page([block(type, 'a', empty)]), 'en')).toMatchObject([{ id: 'a', left: true }])
  })
})

describe('containers', () => {
  it('leaves out a columns block that had only examples, and says so', () => {
    const columns = block('Columns', 'c', { first: [block('TeamGrid', 't')], second: [block('Video', 'v')] })
    expect(ids(page([columns]))).toEqual([])
    expect(exampleMarks(page([columns]), 'en').find((m) => m.id === 'c')).toMatchObject({ left: true })
  })
  it('keeps a container with something of the merchant’s', () => {
    const columns = block('Columns', 'c', { first: [block('Announcement', 'a', { text: 'Open on Saturdays' })] })
    expect(ids(page([columns]))).toEqual(['c'])
  })
})

const catalog = (extra: Record<string, unknown>) => block('Catalog', 'cat', { _variant: 'filter-sidebar', ...extra })
const own = [{ id: '00000000-0000-4000-8000-000000000090', name: 'HighBay 150', specSummary: '150W' }]
const compile = (pages: { id: string; route: string; type: string; data: PageData }[], locale: 'en' | 'zh-CN' = 'en') => {
  const demo = buildDemoCompileInput()
  const home = demo.site.pages.filter((p) => !pages.some((added) => added.route === p.route))
  const added = pages.map((p) => ({ id: p.id, route: p.route, type: p.type, document: { schemaVersion: 1, locales: { [locale]: p.data } } }))
  return compileStaticSiteRelease(
    {
      ...demo,
      trustLevel: 'T1' as const,
      buyerPages: { siteNavigation: true },
      site: {
        ...demo.site,
        settings: { ...demo.site.settings, defaultLocale: locale, locales: [locale] },
        pages: [...home, ...added],
      },
    } as unknown as typeof demo,
    FULL_BLOCK_REGISTRY,
  ).files
}
const uuid = (n: number) => `00000000-0000-4000-8000-0000000000${n}`
const main = (html: string | undefined) => /<main[^>]*>([\s\S]*)<\/main>/.exec(html ?? '')?.[1] ?? ''

describe('the product list', () => {
  const build = (props: Record<string, unknown>, locale: 'en' | 'zh-CN' = 'en') =>
    main(compile([{ id: uuid(11), route: '/products', type: 'CUSTOM', data: page([catalog(props)], 'Products') }], locale)['products/index.html']?.content)

  it('has no filter panel and no dead address without filters', () => {
    const html = build({ items: own, totalCount: 2 })
    expect(html).toContain('HighBay 150')
    expect(html).toContain('2 products')
    expect(html).not.toContain('filter-actions')
    expect(html).not.toMatch(/(href|action)="[^"]*\/search/)
  })

  it('filters on its own address, in the page’s language', () => {
    const html = build({ items: own, totalCount: 2, filterGroups: [{ key: 'power', name: '功率', options: ['150W'] }] }, 'zh-CN')
    expect(html).not.toMatch(/(href|action)="[^"]*\/search/)
    expect(html).toContain('href="?"')
    expect(html).toContain('2 款产品')
    expect(html).toContain('>筛选</button>')
    // Reset is still English: a locked test finds the link by that word
    expect(html).toContain('>Reset</a>')
    expect(html).toContain('data-catalog-filter')
  })
})

describe('the flagship product page of a template', () => {
  const flagship = (content: unknown[]) => compile([{ id: uuid(12), route: '/products/flagship', type: 'CUSTOM', data: page(content, 'Product Detail') }])
  const starterForm = block('InquiryForm', 'f', { title: 'Request a Quote', submitLabel: 'Send Inquiry' })

  it('is neither built nor listed while the merchant has put nothing on it', () => {
    const files = flagship([block('Purchase', 'p'), starterForm])
    expect(files['products/flagship/index.html']).toBeUndefined()
    expect(files['sitemap.xml']?.content).not.toContain('/products/flagship')
  })

  it('is built with a heading once filled', () => {
    const files = flagship([block('Purchase', 'p', { title: 'HighBay 150 sample order' }), starterForm])
    expect(main(files['products/flagship/index.html']?.content)).toMatch(/<h1[\s>]/)
    expect(files['sitemap.xml']?.content).toContain('/products/flagship')
  })
})

describe('pages the merchant has at the template addresses', () => {
  const routes = ['/factory', '/certifications', '/oem', '/resources']
  const pages = routes.map((route, i) => ({
    id: uuid(20 + i),
    route,
    type: 'CUSTOM',
    data: page([block('PageHeader', `h${i}`, { title: `Title ${i}` })], `Title ${i}`),
  }))

  it('are reachable from the home page without changing the merchant’s menu', () => {
    const html = compile(pages)['index.html']?.content ?? ''
    for (const route of routes) expect(html).toContain(`href="${route}"`)
  })
})
