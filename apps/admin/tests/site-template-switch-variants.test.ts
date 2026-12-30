// Template switch must keep each template block's figmaStyle as the block's _variant
// (compiler resolveVariant reads props._variant first), for newly created blocks and
// for merchant blocks reused in the rearranged draft. A new block holds the section
// library's sample in full, which publishes as it is.
import type { BlockDefinition, PageData, PageType } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { sampleProps } from '@/editor/section-catalog'
import { starterProductList } from '@/server/onboarding-generate'
import { FULL_BUILTIN_SITE_TEMPLATES } from '../../renderer/src/builtin-site-templates.ts'
import { FULL_BLOCK_REGISTRY } from '../../renderer/src/extended-blocks.ts'
import { buildTemplateLocalePageData, resolveTemplateBlockVariant } from '../src/server/site-template-switch.ts'

type Kind = 'home' | 'products' | 'product' | 'factory' | 'certifications' | 'oem' | 'resources' | 'contact'
const PAGE_META: Record<Kind, { kind: Kind; route: string; pageType: PageType; titleEn: string; titleZh: string; requiresInquiryForm: boolean }> = {
  home: { kind: 'home', route: '/', pageType: 'HOME', titleEn: 'Home', titleZh: '首页', requiresInquiryForm: true },
  products: { kind: 'products', route: '/products', pageType: 'CUSTOM', titleEn: 'Product Catalog', titleZh: '产品目录', requiresInquiryForm: false },
  product: { kind: 'product', route: '/products/flagship', pageType: 'CUSTOM', titleEn: 'Product Detail', titleZh: '产品详情', requiresInquiryForm: true },
  factory: { kind: 'factory', route: '/factory', pageType: 'FACTORY', titleEn: 'Company Profile', titleZh: '企业介绍', requiresInquiryForm: false },
  certifications: {
    kind: 'certifications',
    route: '/certifications',
    pageType: 'CUSTOM',
    titleEn: 'Quality & Certifications',
    titleZh: '质量认证',
    requiresInquiryForm: false,
  },
  oem: { kind: 'oem', route: '/oem', pageType: 'OEM', titleEn: 'Case Showcase & OEM', titleZh: '案例展示与定制', requiresInquiryForm: false },
  resources: { kind: 'resources', route: '/resources', pageType: 'FAQ', titleEn: 'FAQ & Resources', titleZh: '常见问答', requiresInquiryForm: false },
  contact: { kind: 'contact', route: '/contact', pageType: 'CONTACT', titleEn: 'Contact & Inquiry', titleZh: '联系询盘', requiresInquiryForm: true },
}

const buildPage = (templateId: string, kind: Kind, existingPage?: PageData) => {
  const template = FULL_BUILTIN_SITE_TEMPLATES.find((t) => t.id === templateId)
  if (!template) throw new Error(`missing template ${templateId}`)
  const tplPage = template.pages.find((p) => p.kind === kind)
  return buildTemplateLocalePageData({
    industry: template.industry,
    pageMeta: PAGE_META[kind],
    templateBlocks: tplPage?.blocks ?? [],
    existingPage,
    locale: 'en',
    rearrangeBlocks: true,
  })
}

const propsOf = (page: PageData, type: string) => page.content.filter((b) => b.type === type).map((b) => b.props as Record<string, unknown>)

describe('resolveTemplateBlockVariant', () => {
  it('slugifies figmaStyle where the registry declares that variant', () => {
    expect(resolveTemplateBlockVariant('GlobalTrade', 'Export Map')).toBe('export-map')
    expect(resolveTemplateBlockVariant('GlobalTrade', 'Packaging & Shipping')).toBe('packaging-shipping')
    expect(resolveTemplateBlockVariant('CategoryGrid', 'Icon List')).toBe('icon-list')
    expect(resolveTemplateBlockVariant('Consult', 'Book a Call')).toBe('book-a-call')
  })

  it('maps documented layout aliases', () => {
    expect(resolveTemplateBlockVariant('Hero', 'Stats')).toBe('split')
    expect(resolveTemplateBlockVariant('Hero', 'Centered')).toBe('full-bleed')
    expect(resolveTemplateBlockVariant('ProductGrid', 'Featured')).toBe('side-by-side')
    expect(resolveTemplateBlockVariant('ProductGrid', 'Spec Cards')).toBe('image-top')
    expect(resolveTemplateBlockVariant('Announcement', 'Notice')).toBe('bar')
  })

  it('leaves styles with no registry variant unmapped', () => {
    expect(resolveTemplateBlockVariant('Faq', 'Accordion')).toBeUndefined()
    expect(resolveTemplateBlockVariant('FactoryStats', 'Stats Band')).toBeUndefined()
    expect(resolveTemplateBlockVariant('Hero', 'No Such Style')).toBeUndefined()
    expect(resolveTemplateBlockVariant('Hero', undefined)).toBeUndefined()
  })
})

describe('template switch materialization T01..T10', () => {
  it('covers exactly the ten builtin templates', () => {
    expect(FULL_BUILTIN_SITE_TEMPLATES.map((t) => t.id)).toEqual(['T01', 'T02', 'T03', 'T04', 'T05', 'T06', 'T07', 'T08', 'T09', 'T10'])
  })

  it.each(FULL_BUILTIN_SITE_TEMPLATES.map((t) => t.id))('%s yields variant-bearing, non-empty pages with full defaults', (templateId) => {
    let variantBlocks = 0
    for (const kind of Object.keys(PAGE_META) as Kind[]) {
      const page = buildPage(templateId, kind)
      expect(page.content.length, `${templateId}/${kind} sections`).toBeGreaterThan(0)
      const pageVariants = page.content.filter((b) => typeof (b.props as Record<string, unknown>)._variant === 'string')
      expect(pageVariants.length, `${templateId}/${kind} variant-bearing blocks`).toBeGreaterThan(0)
      variantBlocks += pageVariants.length
      for (const block of page.content) {
        const props = block.props as Record<string, unknown>
        const def = FULL_BLOCK_REGISTRY.get(block.type)
        expect(def, `${templateId}/${kind} ${block.type}`).toBeDefined()
        if (props._variant !== undefined) {
          expect(def?.variants ?? [], `${templateId}/${kind} ${block.type} _variant`).toContain(props._variant)
        }
        // it holds the library's sample for the section, word for word; the template sets its look, its name and its tone
        const { _variant: _look, ...sample } = sampleProps(def as BlockDefinition, 'en')
        expect(props, `${templateId}/${kind} ${block.type}`).toMatchObject({
          ...sample,
          ...(block.type === 'PageHeader' ? { title: PAGE_META[kind].titleEn } : {}),
          ...(block.type === 'Hero' ? { headline: expect.stringMatching(/\S/) } : {}),
          ...(block.type === 'Announcement' ? { tone: expect.stringMatching(/\S/) } : {}),
        })
      }
    }
    expect(variantBlocks, `${templateId} total variant-bearing blocks`).toBeGreaterThanOrEqual(40)
  })

  it('keeps the named styles of a template instead of the first declared variant', () => {
    const t03Home = buildPage('T03', 'home')
    expect(propsOf(t03Home, 'Hero')[0]?._variant).toBe('split') // Hero/Stats
    expect(propsOf(t03Home, 'Showcase').map((p) => p._variant)).toContain('logo-marquee')
    expect(propsOf(t03Home, 'CategoryGrid')[0]?._variant).toBe('large')
    expect(propsOf(t03Home, 'ProductGrid')[0]?._variant).toBe('side-by-side') // Products/Featured
    expect(propsOf(t03Home, 'GlobalTrade')[0]?._variant).toBe('export-map')
    expect(propsOf(t03Home, 'Announcement')[0]).toMatchObject({ _variant: 'bar', tone: 'notice' })

    const t01Home = buildPage('T01', 'home')
    expect(propsOf(t01Home, 'Hero')[0]?._variant).toBe('full-bleed')
    expect(propsOf(t01Home, 'ProductGrid')[0]?._variant).toBe('image-top') // Products/Grid
    expect(propsOf(t01Home, 'CategoryGrid')[0]?._variant).toBe('tiles')
  })

  it('leaves the product list a merchant already had as it was: it does not become an example', () => {
    const own = { source: { kind: 'all' }, columns: 3, limit: 9 }
    const existing = {
      root: { props: { title: 'Home' } },
      content: [{ type: 'ProductGrid', props: { ...structuredClone(FULL_BLOCK_REGISTRY.get('ProductGrid')?.defaults), ...own, id: 'my-products', _v: 1 } }],
    } as unknown as PageData
    const before = existing.content[0]?.props as Record<string, unknown>
    for (const { id } of FULL_BUILTIN_SITE_TEMPLATES) {
      const { _variant, ...grid } = propsOf(buildPage(id, 'home', existing), 'ProductGrid').find((p) => p.id === 'my-products') as Record<string, unknown>
      expect(grid, id).toEqual(before)
      expect(grid, id).not.toHaveProperty('examples')
    }
  })

  it("puts the template's own product list in place of the one the shop's set-up left, unless the merchant touched it", () => {
    for (const locale of ['en', 'zh-CN', 'zh-TW'] as const) {
      const list = starterProductList(locale)
      const home = (props: Record<string, unknown>) =>
        ({ root: { props: { title: 'Home' } }, content: [{ type: 'ProductGrid', props: { ...list.props, ...props } }] }) as unknown as PageData
      for (const { id } of FULL_BUILTIN_SITE_TEMPLATES) {
        // a template chosen before this may have given it a look
        for (const props of [{}, { _variant: 'overlay' }]) {
          const grids = propsOf(buildPage(id, 'home', home(props)), 'ProductGrid')
          expect(
            grids.map((g) => g.id),
            id,
          ).not.toContain('home-products')
          // it lists the same products, and examples while there are none
          const { id: _id, _v, title: _title, ...same } = list.props
          expect(grids[0], id).toMatchObject({ ...same, examples: true })
        }
        for (const props of [{ title: 'My lamps' }, { limit: 6 }, { hidden: true }]) {
          const own = propsOf(buildPage(id, 'home', home(props)), 'ProductGrid').find((g) => g.id === 'home-products')
          expect(own, id).toMatchObject(props)
          expect(own, id).not.toHaveProperty('examples')
        }
      }
    }
  })

  it('restyles a reused merchant block without touching its content or the source page', () => {
    const existing: PageData = {
      root: { props: { title: 'Home' } },
      content: [
        {
          type: 'Hero',
          props: { id: 'merchant-hero', _v: 1, _variant: 'boxed', headline: 'Merchant headline', media: { kind: 'none' }, align: 'start' },
        } as PageData['content'][number],
      ],
    }
    const page = buildPage('T03', 'home', existing)
    const hero = propsOf(page, 'Hero')[0]
    expect(hero).toMatchObject({ id: 'merchant-hero', headline: 'Merchant headline', _variant: 'split' })
    expect((existing.content[0]?.props as Record<string, unknown>)._variant).toBe('boxed')
  })
})
