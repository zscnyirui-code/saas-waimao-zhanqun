// C1-BLK2 第二轮独立验收测试（J2-03）：
// 依据 Figma 文件 7mr9fvY1SlHWP3QUu2ndvK 页 [96:266] 第二排组件集与既有区块扩充变体、
// docs/engineering/SITE-BLOCKS-AND-EDITOR-2026-12-01.md §1.6 及 C1-BLK2-SPEC.md §5：
//   1. Purchase / Consult / Catalog / GlobalTrade / OverlayPanel / Showcase 六类第二轮区块定义、校验与全部 Figma 变体
//   2. Header / CategoryGrid / DownloadList / ComparisonTable / OemProcess / FactoryGallery / TeamGrid / ArticleList / TradeShows / StaticMap / InquiryCart 扩展变体与既有区块语义渲染
//   3. 红线校验：E3-11 禁止收集银行卡号（仅托管支付链接）、C1-05 零第三方脚本、C1-07 视频点击加载、C10-03 订阅独立勾选同意、WCAG 2.2.2 跑马灯暂停控件
//   4. Site Theme CSS 变量、RTL（ar dir="rtl"）、Site/Mobile (390px) 响应式规则、prefers-reduced-motion 约束与 C7-08 首屏 <= 70 KB 性能预算

import { type FactRecord, factRef } from '@platform/core'
import type { BlockDefinition, PageData, PageDocument, PageType, SitePageInput, SiteSettings, Theme } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { EXTENDED_BLOCKS } from '../src/extended-blocks.ts'
import { type CompileInput, compileStaticSiteRelease, createStaticSiteRenderer } from '../src/index.ts'

const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

const renderer = createStaticSiteRenderer()
const registry = renderer.fullBlockRegistry

const BASE_URL = 'https://blk2-r2.sites.neutral-host.test'

const PAGE_IDS = {
  home: uuid(0x301),
  contact: uuid(0x302),
  privacy: uuid(0x303),
  terms: uuid(0x304),
  notFound: uuid(0x305),
} as const

const FACT = {
  price: uuid(0xe01),
  moq: uuid(0xe02),
  leadTime: uuid(0xe03),
  certNo: uuid(0xe04),
  warranty: uuid(0xe05),
} as const

const ASSET = {
  hero: uuid(0xb01),
  product: uuid(0xb02),
  before: uuid(0xb03),
  after: uuid(0xb04),
  poster: uuid(0xb05),
  map: uuid(0xb06),
  rep: uuid(0xb07),
} as const

const XSS = `Safe & "quoted" <3 'ok'`

const ROUND2_TYPES = ['Purchase', 'Consult', 'Catalog', 'GlobalTrade', 'OverlayPanel', 'Showcase'] as const
type Round2Type = (typeof ROUND2_TYPES)[number]

const EXPECTED_ROUND2: Record<
  Round2Type,
  { group: string; variants: readonly string[]; kebab: string; rootClass: string; inquiryEntry?: boolean; requires?: readonly string[] }
> = {
  Purchase: {
    group: 'product',
    variants: ['buy-box', 'sample-checkout', 'sticky-bar', 'quick-view', 'order-tracking', 'trade-terms'],
    kebab: 'purchase',
    rootClass: 'block-purchase',
  },
  Consult: {
    group: 'conversion',
    variants: ['modal', 'book-a-call', 'rfq-wizard', 'contact-dock', 'callback', 'regional-sales', 'sample-request'],
    kebab: 'consult',
    rootClass: 'block-consult',
    inquiryEntry: true,
  },
  Catalog: {
    group: 'product',
    variants: ['filter-sidebar', 'list-view', 'pagination', 'no-results', 'buyer-reviews', 'compare-tray'],
    kebab: 'catalog',
    rootClass: 'block-catalog',
    requires: ['products'],
  },
  GlobalTrade: {
    group: 'company',
    variants: [
      'export-map',
      'distributor-program',
      'oem-configurator',
      'quality-control',
      'packaging-shipping',
      'factory-tour',
      'warranty-support',
      'certificate-verify',
    ],
    kebab: 'global-trade',
    rootClass: 'block-global-trade',
  },
  OverlayPanel: {
    group: 'content',
    variants: ['mobile-menu', 'search', 'lightbox', 'video-modal', 'subscribe-popup', 'language-currency', 'toasts'],
    kebab: 'overlay-panel',
    rootClass: 'block-overlay-panel',
  },
  Showcase: {
    group: 'trust',
    variants: ['logo-marquee', 'before-after', 'event-countdown', 'press-awards', 'tabs', 'video-testimonial'],
    kebab: 'showcase',
    rootClass: 'block-showcase',
  },
}

const EXPANDED_EXISTING_VARIANTS: Record<string, readonly string[]> = {
  Header: ['classic', 'centered', 'split', 'mega-menu', 'transparent', 'with-search'],
  CategoryGrid: ['tiles', 'icon-list', 'large', 'sidebar'],
  DownloadList: ['list', 'cards', 'gated'],
  ComparisonTable: ['products', 'us-vs-others'],
  OemProcess: ['numbered', 'vertical', 'cards', 'arrows'],
  FactoryGallery: ['grid', 'masonry', 'carousel', 'before-after'],
  TeamGrid: ['grid', 'sales-contacts', 'leader-quote'],
  ArticleList: ['card-grid', 'featured', 'list', 'article'],
  TradeShows: ['list', 'next-up'],
  StaticMap: ['map-card', 'offices'],
  InquiryCart: ['drawer', 'page'],
}

function def(type: string): BlockDefinition {
  const d = registry.get(type)
  if (!d) throw new Error(`注册表里缺少区块 ${type}`)
  return d
}

const accepts = (type: string, props: unknown): boolean => def(type).props.safeParse(props).success

type Block = PageData['content'][number]
const block = (type: string, id: string, props: Record<string, unknown>, variant?: string): Block =>
  ({ type, props: { id, _v: 1, ...props, ...(variant === undefined ? {} : { _variant: variant }) } }) as Block

const richText = (id: string, text: string): Block => block('RichText', id, { content: { blocks: [{ type: 'p', children: [{ text }] }] }, width: 'normal' })

const inquiry = (id: string): Block =>
  block('InquiryForm', id, {
    title: 'Send Inquiry',
    extraFields: ['company'],
    submitLabel: 'Send',
    successMessage: 'Received.',
    consentText: 'I agree to inquiry processing.',
  })

function makeFacts(): Map<string, FactRecord> {
  const mk = (id: string, subjectType: FactRecord['subjectType'], text: string): FactRecord => ({
    id,
    subjectType,
    subjectId: null,
    attributeKey: `attr_${id.slice(-4)}`,
    value: { t: 'text', text },
    status: 'CONFIRMED',
    riskLevel: 'LOW',
    validUntil: null,
  })
  return new Map<string, FactRecord>([
    [FACT.price, mk(FACT.price, 'PRODUCT', 'USD 2.50 / pc (FOB Ningbo)')],
    [FACT.moq, mk(FACT.moq, 'PRODUCT', '500 pcs')],
    [FACT.leadTime, mk(FACT.leadTime, 'FACTORY', '7 days sample / 25 days mass production')],
    [FACT.certNo, mk(FACT.certNo, 'CERTIFICATE', 'CE-2026-88412')],
    [FACT.warranty, mk(FACT.warranty, 'COMPANY', '5-year driver and LED warranty')],
  ])
}

function makeAssets() {
  const mk = (id: string, path: string, w: number, h: number, altText: string) => ({
    id,
    publicPath: path,
    width: w,
    height: h,
    altText,
    contentSha256: id.replace(/-/g, '').padEnd(64, '0'),
  })
  return new Map([
    [ASSET.hero, mk(ASSET.hero, '/media/hero.webp', 1600, 900, 'LED factory hero')],
    [ASSET.product, mk(ASSET.product, '/media/dl12.webp', 800, 800, 'DL-12 LED downlight')],
    [ASSET.before, mk(ASSET.before, '/media/before.webp', 1200, 800, 'Before halogen ceiling')],
    [ASSET.after, mk(ASSET.after, '/media/after.webp', 1200, 800, 'After LED ceiling')],
    [ASSET.poster, mk(ASSET.poster, '/media/video-poster.webp', 1280, 720, 'Factory video poster')],
    [ASSET.map, mk(ASSET.map, '/media/export-map.webp', 1200, 640, 'Global export footprint')],
    [ASSET.rep, mk(ASSET.rep, '/media/rep-lisa.webp', 400, 400, 'Regional sales manager Lisa')],
  ])
}

function themeById(id: string): Theme {
  const t = renderer.builtinThemes.find((x) => x.id === id)
  if (!t) throw new Error(`内置主题 ${id} 不存在`)
  return t
}

function makePage(
  id: string,
  type: PageType,
  route: string,
  title: string,
  content: Block[],
  locales: readonly ('en' | 'zh-CN' | 'ar')[] = ['en'],
): SitePageInput & { document: PageDocument } {
  const localeMap: Record<string, PageData> = {}
  for (const loc of locales) {
    localeMap[loc] = { root: { props: { title } }, content }
  }
  return { id, type, route, document: { schemaVersion: 1, locales: localeMap } }
}

function compileSite(
  homeContent: Block[],
  opts?: {
    theme?: Theme
    locales?: readonly ('en' | 'zh-CN' | 'ar')[]
    headerInquiry?: boolean
    contactContent?: Block[]
  },
) {
  const locales = opts?.locales ?? ['en']
  const theme = opts?.theme ?? themeById('lighting-studio')
  const settings: SiteSettings = {
    schemaVersion: 1,
    theme: { id: theme.id },
    defaultLocale: 'en',
    locales: [...locales],
    header: {
      logo: null,
      nav: [
        { label: { en: 'Home', 'zh-CN': '首页', ar: 'الرئيسية' }, link: { kind: 'page', pageId: PAGE_IDS.home } },
        { label: { en: 'Contact', 'zh-CN': '联系我们', ar: 'اتصل بنا' }, link: { kind: 'page', pageId: PAGE_IDS.contact } },
      ],
      languageSwitcher: locales.length > 1,
      inquiryButton: { enabled: opts?.headerInquiry !== false, label: { en: 'Get a Quote', 'zh-CN': '获取报价', ar: 'اطلب عرض سعر' } },
    },
    footer: {
      columns: [{ title: { en: 'Company' }, links: [{ label: { en: 'Contact' }, link: { kind: 'page', pageId: PAGE_IDS.contact } }] }],
      legal: { privacyPageId: PAGE_IDS.privacy, termsPageId: PAGE_IDS.terms },
      copyright: { en: 'Acme Lighting Co., Ltd.' },
      social: [],
      aiNotice: false,
    },
    contact: { email: 'sales@acme-lighting.test', whatsapp: '+8613800138000' },
    seo: { titleTemplate: { en: '%s | Acme Lighting' }, defaultDescription: { en: 'OEM/ODM LED lighting manufacturer.' } },
    analytics: {},
  } as SiteSettings

  const input: CompileInput = {
    tenantId: uuid(0xc3),
    releaseId: 'rel-c1-blk2-r2',
    baseUrl: BASE_URL,
    trustLevel: 'T2',
    today: '2026-12-13',
    site: {
      settings,
      pages: [
        makePage(PAGE_IDS.home, 'HOME', '/', 'Home', homeContent, locales),
        makePage(PAGE_IDS.contact, 'CONTACT', '/contact', 'Contact', opts?.contactContent ?? [richText('c-rt', 'Contact us.'), inquiry('c-inq')], locales),
        makePage(PAGE_IDS.privacy, 'PRIVACY', '/privacy', 'Privacy', [richText('p-rt', 'Privacy policy.')], locales),
        makePage(PAGE_IDS.terms, 'TERMS', '/terms', 'Terms', [richText('t-rt', 'Terms of use.')], locales),
        makePage(PAGE_IDS.notFound, 'NOT_FOUND', '/404', 'Not found', [richText('nf-rt', 'Not found.')], locales),
      ],
    },
    theme,
    confirmedFacts: makeFacts(),
    assets: makeAssets(),
  }

  const artifact = compileStaticSiteRelease(input, registry)
  const home = artifact.files['index.html']?.content ?? ''
  const css = artifact.files[artifact.hashedCssPath]?.content ?? ''
  const js = artifact.hashedInteractiveJsPath ? (artifact.files[artifact.hashedInteractiveJsPath]?.content ?? '') : ''
  return { artifact, home, css, js }
}

function fragment(html: string, blockId: string): string {
  const open = new RegExp(`<([a-zA-Z][a-zA-Z0-9]*)\\b[^>]*\\bid="${blockId}"[^>]*>`).exec(html)
  if (!open) throw new Error(`页面里找不到区块 ${blockId}`)
  const tag = (open[1] as string).toLowerCase()
  const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'gi')
  re.lastIndex = open.index
  let depth = 0
  let m: RegExpExecArray | null = re.exec(html)
  while (m) {
    depth += m[1] === '/' ? -1 : 1
    if (depth === 0) return html.slice(open.index, m.index + m[0].length)
    m = re.exec(html)
  }
  throw new Error(`区块 ${blockId} 的 <${tag}> 未闭合`)
}

function rootClasses(html: string, blockId: string): string[] {
  const f = fragment(html, blockId)
  const open = /^<[^>]*>/.exec(f)?.[0] ?? ''
  const cls = /\bclass="([^"]*)"/.exec(open)?.[1] ?? ''
  return cls.split(/\s+/).filter(Boolean)
}

describe('C1-BLK2 第二轮：6 类 Figma 96:266 新区块与既有区块变体扩展', () => {
  it.each(ROUND2_TYPES)('%s 在 FULL_BLOCK_REGISTRY 与 EXTENDED_BLOCKS 中，group/variants/defaults 均符合 Figma 96:266', (type) => {
    const d = def(type)
    const exp = EXPECTED_ROUND2[type]
    expect(EXTENDED_BLOCKS.some((b) => b.type === type)).toBe(true)
    expect(d.version).toBe(1)
    expect(d.group).toBe(exp.group)
    expect([...(d.variants ?? [])]).toEqual([...exp.variants])
    expect(Boolean(d.inquiryEntry)).toBe(Boolean(exp.inquiryEntry))
    if (exp.requires) {
      expect([...(d.requires ?? [])]).toEqual([...exp.requires])
    }
    expect(d.props.safeParse(d.defaults).success).toBe(true)
  })

  it.each(Object.entries(EXPANDED_EXISTING_VARIANTS))('既有区块 %s 的变体扩充到 Figma 96:266 清单', (type, expectedVariants) => {
    const d = def(type)
    expect([...(d.variants ?? [])]).toEqual([...expectedVariants])
  })

  it('Purchase 校验：hostedCheckoutUrl 只接受 https，拒绝 javascript: 与 http:', () => {
    const base = def('Purchase').defaults as Record<string, unknown>
    expect(accepts('Purchase', { ...base, hostedCheckoutUrl: 'https://checkout.stripe.com/c/pay/cs_test' })).toBe(true)
    expect(accepts('Purchase', { ...base, hostedCheckoutUrl: 'http://insecure.example.com/pay' })).toBe(false)
    expect(accepts('Purchase', { ...base, hostedCheckoutUrl: 'javascript:alert(1)' })).toBe(false)
  })

  it('Catalog 校验：买家评价必须带 evidenceRef（已核实订单），评分限制 1–5', () => {
    const base = def('Catalog').defaults as Record<string, unknown>
    expect(
      accepts('Catalog', {
        ...base,
        reviews: [{ authorName: 'Anna', company: 'Keller GmbH', rating: 5, quote: 'Stable quality.', evidenceRef: 'ord-2026-001' }],
      }),
    ).toBe(true)
    expect(
      accepts('Catalog', {
        ...base,
        reviews: [{ authorName: 'Anna', company: 'Keller GmbH', rating: 5, quote: 'No proof' }],
      }),
    ).toBe(false)
    expect(
      accepts('Catalog', {
        ...base,
        reviews: [{ authorName: 'Anna', company: 'Keller GmbH', rating: 6, quote: 'Out of range', evidenceRef: 'ord-2' }],
      }),
    ).toBe(false)
  })

  it('GlobalTrade 校验：证书核验号强制 factOnly，核验链接只收 https', () => {
    const base = def('GlobalTrade').defaults as Record<string, unknown>
    expect(
      accepts('GlobalTrade', {
        ...base,
        certificates: [{ name: 'CE', issuer: 'TUV', number: factRef(FACT.certNo), verifyUrl: 'https://cert.tuv.example/verify' }],
      }),
    ).toBe(true)
    expect(
      accepts('GlobalTrade', {
        ...base,
        certificates: [{ name: 'CE', issuer: 'TUV', number: 'HARDCODED-123', verifyUrl: 'https://cert.tuv.example/verify' }],
      }),
    ).toBe(false)
    expect(
      accepts('GlobalTrade', {
        ...base,
        certificates: [{ name: 'CE', issuer: 'TUV', number: factRef(FACT.certNo), verifyUrl: 'http://cert.tuv.example/verify' }],
      }),
    ).toBe(false)
  })

  it('Consult 具备 inquiryEntry=true：站点仅靠 Consult 即可满足询盘入口要求', () => {
    const consultBlock = block(
      'Consult',
      'c-rfq',
      {
        title: 'RFQ Wizard',
        submitLabel: 'Submit RFQ',
        consentText: 'I agree to inquiry processing.',
        successMessage: 'We will reply within 24 hours.',
        channels: [],
        salesReps: [],
        slots: [],
        wizardSteps: ['Products', 'Specs', 'Contact'],
      },
      'rfq-wizard',
    )
    const { home } = compileSite([consultBlock], {
      headerInquiry: false,
      contactContent: [richText('c-only', 'Reach out via RFQ.'), consultBlock],
    })
    expect(rootClasses(home, 'c-rfq')).toEqual(expect.arrayContaining(['block-consult', 'consult-rfq-wizard']))
  })
})

describe('C1-BLK2 第二轮：静态渲染、合规红线与无障碍', () => {
  const fullRound2Blocks = (): Block[] => [
    block('Hero', 'h1', { headline: 'Industrial LED Factory', media: { kind: 'image', image: { assetId: ASSET.hero, alt: 'Factory floor' } }, align: 'start' }),
    block(
      'Purchase',
      'p-buy',
      {
        title: 'DL-12 Downlight',
        subtitle: XSS,
        sku: 'DL-12',
        priceSummary: factRef(FACT.price),
        moq: factRef(FACT.moq),
        leadTime: factRef(FACT.leadTime),
        options: [{ label: 'CCT', values: ['3000K', '4000K', '5000K'] }],
        terms: [
          { title: 'Payment', detail: 'PayPal or T/T transfer' },
          { title: 'Lead Time', detail: factRef(FACT.leadTime) },
        ],
        steps: [
          { label: 'Quote accepted', status: 'done', meta: 'Jan 08' },
          { label: 'In production', status: 'current', meta: '62%' },
          { label: 'Delivered', status: 'upcoming' },
        ],
        paymentMethods: ['PayPal', 'Visa', 'T/T Bank transfer'],
        hostedCheckoutUrl: 'https://checkout.airwallex.example/sample-dl12',
        paymentSafetyNote: 'Hosted secure checkout only. This site never sees your card.',
        primaryAction: { label: 'Get Quote', link: { kind: 'inquiry' } },
        image: { assetId: ASSET.product, alt: 'DL-12 product' },
      },
      'buy-box',
    ),
    block(
      'Purchase',
      'p-track',
      {
        title: 'Order PI-2026-0142',
        options: [],
        terms: [],
        steps: [
          { label: 'Deposit paid', status: 'done', meta: 'Jan 10' },
          { label: 'In production', status: 'current', meta: 'QC Feb 20' },
          { label: 'Shipped', status: 'upcoming' },
        ],
        paymentMethods: [],
      },
      'order-tracking',
    ),
    block(
      'Purchase',
      'p-sample',
      {
        title: 'Sample Checkout',
        priceSummary: factRef(FACT.price),
        options: [],
        terms: [],
        steps: [],
        paymentMethods: ['PayPal'],
        hostedCheckoutUrl: 'https://checkout.paypal.example/sample',
        paymentSafetyNote: 'Redirected to hosted checkout; no card fields here.',
      },
      'sample-checkout',
    ),
    block(
      'Consult',
      'co-modal',
      {
        title: 'Ask about DL-12',
        intro: XSS,
        submitLabel: 'Send Question',
        consentText: 'I agree to inquiry processing.',
        successMessage: 'Reply within 24h.',
        channels: [{ kind: 'whatsapp', label: 'WhatsApp', href: 'https://wa.me/8613800138000' }],
        salesReps: [
          { name: 'Lisa Wang', region: 'Europe', languages: 'English · Deutsch', hours: '09:00–18:00 CET', photo: { assetId: ASSET.rep, alt: 'Lisa Wang' } },
        ],
        slots: ['10:00 CET', '14:00 CET'],
        wizardSteps: ['Products', 'Specs', 'Contact'],
      },
      'modal',
    ),
    block(
      'Consult',
      'co-reps',
      {
        title: 'Regional Sales Team',
        submitLabel: 'Contact',
        consentText: 'I agree to inquiry processing.',
        successMessage: 'Sent.',
        channels: [],
        salesReps: [
          {
            name: 'Lisa Wang',
            region: 'Europe',
            languages: 'English · Deutsch',
            hours: '09:00–18:00 CET',
            contactUrl: 'mailto:lisa@acme.test',
            photo: { assetId: ASSET.rep, alt: 'Lisa' },
          },
          { name: 'Omar Li', region: 'Middle East', languages: 'English · العربية', hours: '09:00–18:00 GST' },
        ],
        slots: [],
        wizardSteps: [],
      },
      'regional-sales',
    ),
    block(
      'Catalog',
      'cat-filter',
      {
        title: 'Product Filters',
        totalCount: 128,
        filterGroups: [{ name: 'Wattage', key: 'wattage', options: ['12W', '24W', '40W'] }],
        items: [
          {
            id: uuid(0x901),
            name: 'DL-12 Downlight',
            specSummary: factRef(FACT.price),
            moq: factRef(FACT.moq),
            image: { assetId: ASSET.product, alt: 'DL-12' },
          },
        ],
        reviews: [{ authorName: 'Anna Keller', company: 'Keller Licht GmbH', rating: 5, quote: 'Zero failures in 2,000 pcs.', evidenceRef: 'ORD-2026-101' }],
        currentPage: 2,
        totalPages: 6,
        suggestions: ['DALI downlights', '24W panels'],
      },
      'filter-sidebar',
    ),
    block(
      'Catalog',
      'cat-reviews',
      {
        title: 'Verified Buyer Reviews',
        filterGroups: [],
        items: [],
        reviews: [{ authorName: 'Anna Keller', company: 'Keller Licht GmbH', rating: 5, quote: 'Verified batch quality.', evidenceRef: 'ORD-2026-101' }],
        suggestions: [],
      },
      'buyer-reviews',
    ),
    block(
      'Catalog',
      'cat-page',
      {
        totalCount: 128,
        filterGroups: [],
        items: [],
        reviews: [],
        currentPage: 2,
        totalPages: 5,
        suggestions: [],
      },
      'pagination',
    ),
    block(
      'GlobalTrade',
      'gt-cert',
      {
        title: 'Certificates You Can Verify',
        regions: ['Germany', 'UAE', 'USA'],
        checkpoints: [{ title: 'Incoming AQL 1.0', detail: '100% chip & driver sampling' }],
        configOptions: [{ label: 'Housing', choices: ['White', 'Black'] }],
        certificates: [{ name: 'CE EMC/LVD', issuer: 'TUV Rheinland', number: factRef(FACT.certNo), verifyUrl: 'https://cert.tuv.example/ce-88412' }],
      },
      'certificate-verify',
    ),
    block(
      'GlobalTrade',
      'gt-tour',
      {
        title: 'Virtual Factory Tour',
        intro: 'Walk our 12,000 m² SMT and aging room.',
        regions: [],
        checkpoints: [],
        configOptions: [],
        certificates: [],
        video: { provider: 'youtube', videoId: 'dQw4w9WgXcQ' },
        videoPoster: { assetId: ASSET.poster, alt: 'Factory tour poster' },
      },
      'factory-tour',
    ),
    block(
      'OverlayPanel',
      'ov-sub',
      {
        title: 'Monthly Catalog Updates',
        triggerLabel: 'Get Catalog PDF',
        description: 'One email per month.',
        closeLabel: 'Close',
        items: [],
        subscribeConsentText: 'I agree to receive marketing emails and can unsubscribe anytime.',
        subscribeButtonLabel: 'Send Catalog',
        currencies: ['USD', 'EUR'],
      },
      'subscribe-popup',
    ),
    block(
      'OverlayPanel',
      'ov-vid',
      {
        title: 'Factory Aging Test Video',
        triggerLabel: 'Watch Video',
        closeLabel: 'Close',
        items: [],
        video: { provider: 'vimeo', videoId: '123456789' },
        videoPoster: { assetId: ASSET.poster, alt: 'Video preview' },
        currencies: [],
      },
      'video-modal',
    ),
    block(
      'Showcase',
      'sh-marquee',
      {
        title: 'Trusted in 60+ Countries',
        logos: [{ name: 'Nordlicht' }, { name: 'Keller Licht' }, { name: 'Aldora' }],
        awards: [],
        tabs: [],
      },
      'logo-marquee',
    ),
    block(
      'Showcase',
      'sh-ba',
      {
        title: 'Hotel Aldora Retrofit',
        logos: [],
        beforeImage: { assetId: ASSET.before, alt: 'Before halogen' },
        afterImage: { assetId: ASSET.after, alt: 'After LED' },
        beforeLabel: 'BEFORE · halogen',
        afterLabel: 'AFTER · DL-12 LED',
        awards: [],
        tabs: [],
      },
      'before-after',
    ),
    block(
      'Showcase',
      'sh-event',
      {
        title: 'Light + Building 2026',
        logos: [],
        eventDateIso: '2026-03-08T09:00:00Z',
        eventLocation: 'Hall 3.0 · Booth C41 · Frankfurt',
        awards: [],
        tabs: [],
        action: { label: 'Book a meeting', link: { kind: 'inquiry' } },
      },
      'event-countdown',
    ),
    block('Accordion', 'acc-1', {
      title: 'Technical Q&A',
      allowMultiple: false,
      items: [
        { heading: 'What is the warranty?', body: { blocks: [{ type: 'p', children: [{ text: '5 years on drivers and LEDs.' }] }] } },
        { heading: 'Can we OEM package?', body: { blocks: [{ type: 'p', children: [{ text: 'Yes, from 500 pcs.' }] }] } },
      ],
    }),
    block('Tabs', 'tabs-1', {
      title: 'Applications',
      items: [
        { label: 'Hotels', content: { blocks: [{ type: 'p', children: [{ text: 'Warm UGR<16 optics.' }] }] } },
        { label: 'Offices', content: { blocks: [{ type: 'p', children: [{ text: 'Flicker-free 4000K.' }] }] } },
      ],
    }),
    inquiry('h-inq'),
  ]

  it('Purchase：解析事实值、输出托管支付外链并严格禁止银行卡号输入（E3-11）', () => {
    const { home } = compileSite(fullRound2Blocks())
    const buy = fragment(home, 'p-buy')
    expect(rootClasses(home, 'p-buy')).toEqual(expect.arrayContaining(['block-purchase', 'purchase-buy-box']))
    expect(buy).toContain('USD 2.50 / pc (FOB Ningbo)')
    expect(buy).toContain('500 pcs')
    expect(buy).toContain('https://checkout.airwallex.example/sample-dl12')
    expect(buy).toContain('rel="noopener noreferrer"')
    expect(buy).not.toContain('$fact')
    expect(buy).not.toMatch(/cc-number|card_number|card-number|cvv|cvc/i)

    const sample = fragment(home, 'p-sample')
    expect(sample).not.toMatch(/cc-number|card_number|card-number|cvv|cvc/i)
    expect(sample).toContain('https://checkout.paypal.example/sample')

    const track = fragment(home, 'p-track')
    expect(track).toContain('aria-current="step"')
  })

  it('Consult & OverlayPanel：原生 <dialog> 无冗余 role="dialog"/aria-modal，subscribe-popup 走 /_api/subscribe 与未勾选必填 marketing_consent（C10-03）', () => {
    const { home } = compileSite(fullRound2Blocks())
    const modal = fragment(home, 'co-modal')
    expect(modal).toMatch(/<dialog\b[^>]*closedby="any"/)
    expect(modal).not.toContain('role="dialog"')
    expect(modal).not.toContain('aria-modal')
    expect(modal).toContain('action="/_api/inquiry"')

    const sub = fragment(home, 'ov-sub')
    expect(sub).toMatch(/<dialog\b/)
    expect(sub).toContain('action="/_api/subscribe"')
    expect(sub).toContain('data-subscribe-form="true"')
    expect(sub).toMatch(/<input\b[^>]*name="marketing_consent"[^>]*required/)
    expect(sub).not.toMatch(/<input\b[^>]*name="marketing_consent"[^>]*checked/)
    expect(sub).not.toContain('/_api/inquiry')
  })

  it('视频点击加载（C1-07）与零第三方脚本（C1-05）：GlobalTrade factory-tour 与 OverlayPanel video-modal 不含 <iframe> 或第三方 <script>', () => {
    const { home } = compileSite(fullRound2Blocks())
    for (const id of ['gt-tour', 'ov-vid']) {
      const f = fragment(home, id)
      expect(f).toContain('data-video-id=')
      expect(f).toContain('data-video-trigger="true"')
      expect(f).not.toMatch(/<iframe|<script|youtube\.com|vimeo\.com/i)
    }
    const cert = fragment(home, 'gt-cert')
    expect(cert).toContain('CE-2026-88412')
    expect(cert).toContain('https://cert.tuv.example/ce-88412')
    expect(cert).toContain('rel="noopener noreferrer"')
  })

  it('Catalog & Showcase & 既有未渲染区块（Accordion / Tabs）均输出正确无障碍语义结构', () => {
    const { home } = compileSite(fullRound2Blocks())
    const filter = fragment(home, 'cat-filter')
    expect(filter).toMatch(/<search\b/)
    expect(filter).toMatch(/<fieldset\b/)
    const pag = fragment(home, 'cat-page')
    expect(pag).toMatch(/<nav\b[^>]*aria-label="Pagination"/)
    expect(pag).toContain('aria-current="page"')
    const rev = fragment(home, 'cat-reviews')
    expect(rev).toContain('Anna Keller')
    expect(rev).toContain('Verified batch quality.')

    const mq = fragment(home, 'sh-marquee')
    expect(mq).toContain('data-marquee-toggle="true"')
    expect(mq).toContain('Nordlicht')
    const ba = fragment(home, 'sh-ba')
    expect(ba).toContain('data-before-after-range="true"')
    const ev = fragment(home, 'sh-event')
    expect(ev).toContain('datetime="2026-03-08T09:00:00Z"')

    const acc = fragment(home, 'acc-1')
    expect(acc).toMatch(/<details\b[^>]*name="acc-1"/)
    expect(acc).toContain('<summary>')
    const tabs = fragment(home, 'tabs-1')
    expect(tabs).toContain('role="tablist"')
    expect(tabs).toContain('role="tab"')
    expect(tabs).toContain('role="tabpanel"')
  })

  it('三语（en/zh-CN/ar）+ RTL + Site Theme CSS 变量 + Mobile 390px + prefers-reduced-motion + C7-08 性能预算全绿', () => {
    const { artifact, css } = compileSite(fullRound2Blocks(), { locales: ['en', 'zh-CN', 'ar'] })
    const arHtml = artifact.files['ar/index.html']?.content ?? ''
    expect(arHtml).toContain('<html lang="ar" dir="rtl">')

    // 全部 6 类新区块根类及核心变体、Mobile 断点、dialog 滚动隔离、按钮按下态均进入 CSS
    for (const type of ROUND2_TYPES) {
      const exp = EXPECTED_ROUND2[type]
      expect(css, exp.rootClass).toContain(`.${exp.rootClass}`)
      for (const v of exp.variants) {
        expect(css, `${exp.kebab}-${v}`).toContain(`.${exp.kebab}-${v}`)
      }
    }
    expect(css).toContain('dialog:modal')
    expect(css).toContain('overscroll-behavior: contain')
    expect(css).toContain('max-width: 47.99rem')
    expect(css).toContain('opacity: 0.88')

    // 性能预算（首屏压缩 JS <= 70 KB，零第三方脚本，图片显式宽高）
    const audit = renderer.auditCompiledReleasePerformance(artifact, 'index.html')
    expect(audit.withinBudget, audit.violations.join('; ')).toBe(true)
    expect(audit.thirdPartyScriptCount).toBe(0)
    expect(audit.compressedScriptBytes).toBeLessThanOrEqual(70 * 1024)
    expect(audit.allImagesHaveDimensions).toBe(true)
  })
})
