// The examples of a section added from the library: drawn until the shop has something of its own, never beside it, never
// for a section that did not ask for them, and never dressed up as a real product, rating or certificate.
import { describe, expect, it } from 'vitest'
import { type BlockRenderContext, renderBlock } from '../src/block-html.ts'
import { getBuiltinThemeById } from '../src/builtin-themes.ts'
import { EXAMPLE_REF, exampleDrawing, examplePicture, examplePictureSrc } from '../src/example-content.ts'

const context = (over: Partial<BlockRenderContext> = {}): BlockRenderContext =>
  ({
    settings: { defaultLocale: 'en', contact: {}, header: { inquiryButton: { enabled: true, label: {} } } },
    locale: 'en',
    pagesById: new Map(),
    assets: new Map(),
    omitMissingImages: true,
    publicProductsById: new Map(),
    productSpecRows: () => [],
    certificateNames: () => [],
    siteInquiryHref: () => '/inquiry',
    attachmentCopy: {},
    basketAddLabel: 'Add',
    chatCopy: { dialogTitle: '', welcomeMessage: '', launcherLabel: '' },
    theme: getBuiltinThemeById('lighting-industrial'),
    canonicalUrl: '',
    hasPageInquiryForm: false,
    inquiryAnchorAssigned: false,
    lcpAssigned: false,
    ...over,
  }) as BlockRenderContext
const draw = (type: string, props: object, over?: Partial<BlockRenderContext>) => renderBlock({ type, props: { id: 'x', ...props } } as never, context(over))

const lamp = { id: 'p1', sku: 'L1', name: 'Lamp One', summary: '', image: null, detailHref: '/products/lamp' }
const stocked = { publicProductsById: new Map([['p1', lamp]]) } as Partial<BlockRenderContext>

describe('examples give way to what the shop has', () => {
  const cases = [
    ['CertificateWall', { source: { kind: 'all' }, showNumber: false }, 'Certificate name', { certificateNames: () => ['CE-778'] }, 'CE-778'],
    ['ProductGrid', { source: { kind: 'all' }, limit: 12, columns: 3, showInquiryButton: true }, 'Your product', stocked, 'Lamp One'],
    ['RelatedProducts', { title: 'Picked', limit: 4, productIds: [] }, 'Your product', null, ''],
    ['FactoryStats', { items: [] }, 'Your number', null, ''],
    ['SpecTable', { source: { kind: 'current_product' }, striped: true }, 'Your value', null, ''],
    ['Catalog', { filterGroups: [], items: [], reviews: [], suggestions: [] }, 'Your product', null, ''],
    [
      'GlobalTrade',
      { _variant: 'certificate-verify', title: 'T', regions: [], checkpoints: [], configOptions: [], certificates: [] },
      'Certificate name',
      null,
      '',
    ],
  ] as const
  it.each(cases)('%s', (type, props, example, own, real) => {
    expect(draw(type, props)).not.toContain(example)
    expect(draw(type, { ...props, examples: true })).toContain(example)
    if (!own) return
    const html = draw(type, { ...props, examples: true }, own)
    expect(html).toContain(real)
    expect(html).not.toContain(example)
  })

  it('and to what the merchant picked', () => {
    expect(draw('RelatedProducts', { title: 'Picked', limit: 4, productIds: ['p1'], examples: true }, stocked)).not.toContain('Your product')
    expect(draw('FactoryStats', { items: [{ label: 'Lines', value: '12' }], examples: true })).not.toContain('Your number')
    expect(draw('SpecTable', { source: { kind: 'rows', rows: [{ label: 'Power', value: '20 W' }] }, striped: true, examples: true })).not.toContain(
      'Your value',
    )
    expect(draw('CertificateWall', { source: { kind: 'selected', certificates: ['CE-778'] }, showNumber: false, examples: true })).not.toContain(
      'Certificate name',
    )
  })
})

it('an example product is no product: no price, address, order button or record', () => {
  const html = draw('ProductGrid', { source: { kind: 'all' }, limit: 12, columns: 4, showInquiryButton: true, examples: true })
  expect(html.match(/<article/g)).toHaveLength(4)
  expect(html).not.toMatch(/<a |<button|data-product|itemprop/)
})

it('an example review has no stars and no order behind it; a real one keeps both', () => {
  const review = { authorName: 'A', company: 'B', rating: 5, quote: 'Q' }
  const reviews = (evidenceRef: string) =>
    draw('Catalog', { _variant: 'buyer-reviews', filterGroups: [], items: [], suggestions: [], reviews: [{ ...review, evidenceRef }] })
  expect(reviews(EXAMPLE_REF)).not.toMatch(/★|Verified order/)
  expect(reviews('mail-17')).toMatch(/★★★★★[\s\S]*Verified order/)
})

it('an example picture is drawn in the page itself, and a missing picture of the shop is still left out', () => {
  const image = examplePicture('box', 'zh-TW')
  expect(image.alt).toBe('示例圖片')
  expect(examplePictureSrc(image.assetId.replaceAll('-', ''))).toBe(examplePictureSrc(image.assetId))
  const html = draw('Hero', { headline: 'H', align: 'start', media: { kind: 'image', image } })
  expect(html).toMatch(/<img src="data:image\/svg\+xml,%3Csvg[^"<>]*" alt="示例圖片" width="800" height="600"/)
  const missing = { assetId: '11111111-1111-4111-8111-111111111111', alt: '' }
  expect(draw('Hero', { headline: 'H', align: 'start', media: { kind: 'image', image: missing } })).not.toContain('<img')
})

it('articles are listed as cards, up to the limit; a list without any stays a heading', () => {
  const list = (items?: object[]) => draw('ArticleList', { title: 'Articles', columns: 3, limit: 2, showDate: true, ...(items ? { items } : {}) })
  expect(list()).toBe('<section id="x" class="block-article-list article-list-card-grid"><div class="container"><h2>Articles</h2></div></section>')
  const html = list([{ title: 'One & two', link: { kind: 'url', href: 'https://example.com/a' } }, { title: 'Three', summary: 'S' }, { title: 'Four' }])
  expect(html).toContain('<h3><a href="https://example.com/a">One &amp; two</a></h3>')
  expect(html).toContain('<h3>Three</h3><p>S</p>')
  expect(html).not.toContain('Four')
})

it('words in place of a date are shown as they are, without a machine-readable date', () => {
  const event = (eventDateIso: string) => draw('Showcase', { _variant: 'event-countdown', logos: [], awards: [], tabs: [], eventDateIso })
  expect(event('Date of your event')).toContain('<p class="event-time">Date of your event</p>')
  expect(event('2027-03-01T09:00:00Z')).toContain('<time class="event-time" datetime="2027-03-01T09:00:00Z"')
})

describe('pictures of a section added from the library', () => {
  const image = examplePicture('logo', 'en')
  const sections = [
    ['CustomerLogos', { items: Array.from({ length: 4 }, () => ({ partnerName: 'P', logo: image, consentRef: 'r' })) }, 'max-width:44rem'],
    ['ProductGallery', { layout: 'thumbnails', images: [image, image, image] }, 'max-width:57rem'],
    ['FactoryGallery', { layout: 'grid', items: [{ image }, { image, caption: 'C' }] }, 'max-width:38rem'],
  ] as const
  it.each(sections)('%s: they stand side by side, and an older section keeps the look it has', (type, props, width) => {
    const html = draw(type, { ...props, examples: true })
    expect(html).toContain('display:grid')
    expect(html).toContain(width)
    expect(draw(type, props)).not.toContain('style=')
    expect(html.replace(/ style="[^"]*"/g, '')).toBe(draw(type, props))
  })
  it('stays away when a gallery has nothing to show', () => {
    const missing = { assetId: '11111111-1111-4111-8111-111111111111', alt: '' }
    expect(draw('ProductGallery', { layout: 'grid', images: [missing], examples: true })).toBe('')
  })
  it('a logo is small in itself, since it is shown in the size of its file', () => {
    expect(exampleDrawing(image.assetId)).toMatchObject({ width: 160, height: 80 })
    expect(draw('CustomerLogos', sections[0][1])).toMatch(/width="160" height="80"/)
  })
})

it('white words can be read on every example picture of a banner', () => {
  const light = (hex: string) => {
    const [r = 0, g = 0, b = 0] = [1, 3, 5]
      .map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255)
      .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  for (const drawing of ['evening', 'harbor', 'hall'] as const) {
    const colors = decodeURIComponent(examplePictureSrc(examplePicture(drawing, 'en').assetId) ?? '').match(/#[0-9a-f]{6}/g) ?? []
    expect(colors.length).toBeGreaterThan(2)
    for (const color of colors) expect(1.05 / (light(color) + 0.05), `${drawing} ${color}`).toBeGreaterThan(4.5)
  }
})

it('a product list added from the library is in Chinese throughout; an older one keeps the words a locked test holds', () => {
  const list = (locale: 'zh-CN' | 'zh-TW', props: object = {}) =>
    draw('Catalog', { filterGroups: [{ name: 'N', key: 'n', options: ['O'] }], items: [], reviews: [], suggestions: [], ...props }, { locale })
  for (const locale of ['zh-CN', 'zh-TW'] as const) {
    expect(list(locale, { examples: true })).toContain('>重置</a>')
    expect(list(locale)).toContain('>Reset</a>')
  }
})
