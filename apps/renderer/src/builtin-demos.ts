// The twenty demo sites, demo1 to demo20, two for each of the ten trades. A demo is data: which sections stand on which of
// the eight pages, in which look, with which starter pictures and settings. It holds no words: every section starts from
// the library's sample (section-samples.ts), and the headline says the trade. Its theme is in builtin-demo-themes.ts under
// the same id. The admin builds a shop's pages out of it, the public site draws it. Browser-safe: no Node modules.
import type { PageData } from '@platform/sitespec'
import { DEMO_THEMES } from './builtin-demo-themes.ts'
import type { SitePageKind } from './builtin-site-templates.ts'
import { examplePicture } from './example-content.ts'
import { FULL_BLOCK_REGISTRY } from './extended-blocks.ts'
import { type SampleLocale, sampleProps } from './section-samples.ts'
import { STARTER_CC0_MEDIA, STARTER_NOT_GOODS, type StarterCc0MediaItem, starterCc0ById, starterCc0Label } from './starter-cc0-media.ts'

export interface DemoBlock {
  readonly type: string
  /** stored in `_variant` where the block declares its looks, else in its setting `look` */
  readonly look?: string
  /** settings only, never words */
  readonly props?: Readonly<Record<string, unknown>>
  /** starter pictures of the demo's own trade */
  readonly pictures?: readonly string[]
  /** slot name to the blocks in it; replaces the sample's */
  readonly children?: Readonly<Record<string, readonly DemoBlock[]>>
}

export interface DemoPage {
  readonly kind: SitePageKind
  readonly blocks: readonly DemoBlock[]
}

export interface BuiltinDemo {
  /** demo1 to demo20, also the id of its theme */
  readonly id: string
  readonly themeId: string
  readonly industry: string
  readonly name: { readonly en: string; readonly 'zh-CN': string }
  readonly pages: readonly DemoPage[]
}

type Words = readonly [en: string, zh: string, zhTw: string]

/** The first words of a home page: they name the trade and claim nothing about the company */
export const TRADE_HEADLINES: Readonly<Record<string, Words>> = {
  lighting: ['Lighting for your projects', '为您的项目选灯具', '為您的專案選燈具'],
  small_appliance: ['Home appliances for your market', '适合您市场的小家电', '適合您市場的小家電'],
  machinery: ['Machines for your production line', '适合您生产线的机械设备', '適合您產線的機械設備'],
  building_materials: ['Building materials for your next project', '为您的下一个工程选建材', '為您的下一個工程選建材'],
  auto_parts: ['Auto parts for your customers', '为您的客户选汽车配件', '為您的客戶選汽車配件'],
  electronics: ['Electronics for your product line', '适合您产品线的电子产品', '適合您產品線的電子產品'],
  packaging: ['Packaging for your products', '为您的产品选包装', '為您的產品選包裝'],
  furniture: ['Furniture for your spaces', '为您的空间选家具', '為您的空間選家具'],
  beauty_personal_care: ['Beauty products for your brand', '适合您品牌的美妆个护', '適合您品牌的美妝個護'],
  textiles: ['Textiles for your collection', '为您的系列选纺织品', '為您的系列選紡織品'],
}

/** The first words of each demo's home page, all different. A shop that takes a demo gets them like the rest of its sample. */
export const DEMO_HEADLINES: Readonly<Record<string, readonly [en: string, zh: string, zhTw: string, ar: string]>> = {
  demo1: ['Lighting for your rooms', '为您的房间选灯具', '為您的房間選燈具', 'إضاءة لغرفك'],
  demo2: ['Machines for your production line', '适合您生产线的机械设备', '適合您產線的機械設備', 'آلات لخط إنتاجك'],
  demo3: ['Furniture for homes, cafés and hotels', '住宅、咖啡馆与酒店家具', '住宅、咖啡館與飯店家具', 'أثاث للمنازل والمقاهي والفنادق'],
  demo4: ['Fabrics and embroidery for your designs', '为您的设计选面料与刺绣', '為您的設計選布料與刺繡', 'أقمشة وتطريز لتصاميمك'],
  demo5: ['Circuit boards for your products', '为您的产品选电路板', '為您的產品選電路板', 'لوحات إلكترونية لمنتجاتك'],
  demo6: ['Skin and bath care for your brand', '适合您品牌的护肤与沐浴产品', '適合您品牌的護膚與沐浴產品', 'عناية بالبشرة والاستحمام لعلامتك'],
  demo7: ['Building materials for your next project', '为您的下一个工程选建材', '為您的下一個工程選建材', 'مواد بناء لمشروعك القادم'],
  demo8: ['Parts for your fleet', '为您的车队选配件', '為您的車隊選配件', 'قطع غيار لأسطولك'],
  demo9: ['Bottles and boxes for your products', '为您的产品选瓶与盒', '為您的產品選瓶與盒', 'قوارير وعلب لمنتجاتك'],
  demo10: ['Appliances for your shelves', '为您的货架选小家电', '為您的貨架選小家電', 'أجهزة منزلية لرفوف متجرك'],
  demo11: ['Lighting for halls, streets and docks', '厂房、道路与码头照明', '廠房、道路與碼頭照明', 'إضاءة للقاعات والشوارع والأرصفة'],
  demo12: ['Parts for the machines you run', '为您在用的设备选部件', '為您在用的設備選部件', 'قطع للآلات التي تشغلها'],
  demo13: ['Furniture for offices and lounges', '办公与休闲空间家具', '辦公與休閒空間家具', 'أثاث للمكاتب والاستراحات'],
  demo14: ['Silk and clothing for your season', '为您的新一季选丝绸与成衣', '為您的新一季選絲綢與成衣', 'حرير وملابس لموسمك'],
  demo15: ['Cabling for your server rooms', '为您的机房选布线', '為您的機房選布線', 'كابلات لغرف الخوادم لديك'],
  demo16: ['Serums and oils for your range', '为您的系列选精华与精油', '為您的系列選精華與精油', 'سيرومات وزيوت لمجموعتك'],
  demo17: ['Tiles for your walls and floors', '为您的墙面和地面选瓷砖', '為您的牆面和地面選磁磚', 'بلاط لجدرانك وأرضياتك'],
  demo18: ['Auto parts for your workshop', '为您的修理厂选配件', '為您的修車廠選配件', 'قطع سيارات لورشتك'],
  demo19: ['Gift packaging for your brand', '为您的品牌选礼盒包装', '為您的品牌選禮盒包裝', 'تغليف هدايا لعلامتك'],
  demo20: ['Coffee and countertop appliances', '咖啡与台面电器', '咖啡與桌面電器', 'أجهزة القهوة والمطبخ'],
}

/** What an inner page is called, in its headline */
const PAGE_NAMES: Readonly<Record<SitePageKind, Words>> = {
  home: ['Home', '首页', '首頁'],
  products: ['Product Catalog', '产品目录', '產品目錄'],
  product: ['Product Detail', '产品详情', '產品詳情'],
  factory: ['Company Profile', '企业介绍', '企業介紹'],
  certifications: ['Quality & Certifications', '质量认证', '品質認證'],
  oem: ['Case Showcase & OEM', '案例展示与定制', '案例展示與客製'],
  resources: ['FAQ & Resources', '常见问答', '常見問答'],
  contact: ['Contact & Inquiry', '联系询盘', '聯絡詢價'],
}

type Section = PageData['content'][number]
type Extra = Omit<DemoBlock, 'type' | 'look'>

/** `Type` or `Type:look` */
function k(name: string, extra: Extra = {}): DemoBlock {
  const [type, look] = name.split(':') as [string, string?]
  return { type, ...(look ? { look } : {}), ...extra }
}
const pics = (...n: number[]): Extra => ({ pictures: n.map((x) => `00000000-0000-4000-8000-000000cc00${String(x).padStart(2, '0')}`) })
const set = (props: Record<string, unknown>, extra: Extra = {}): Extra => ({ ...extra, props })
const move = (motion: string, extra: Extra = {}): Extra => ({ ...extra, props: { ...extra.props, _motion: motion } })
const grid = (columns: 2 | 3 | 4, items: readonly DemoBlock[], props: Record<string, unknown> = {}): DemoBlock => ({
  type: 'Grid',
  // it stands still: revealed on scroll, its pictures at the foot of a first screen would be seen half faded
  props: { columns, _motion: 'none', ...props },
  children: { items },
})
const tile = (name: string, cols = 1, rows = 1, extra: Extra = {}): DemoBlock => k(name, { ...extra, props: { ...extra.props, _place: { cols, rows } } })

// ---- the inner pages that are not a design's signature: a sensible version each, in the demo's own looks

/** The product page: its pictures, its facts, what else there is, and the one form */
const productPage = (gallery: readonly number[], spec: string, middle: DemoBlock[], form = 'InquiryForm') => [
  k('PageHeader:simple'),
  k('ProductGallery', pics(...gallery)),
  k(spec),
  ...middle,
  k(form),
]
const oemPage = (process: string, more: DemoBlock[]) => [k('PageHeader:banded'), k(process), ...more, k('CtaBanner')]
const certificationsPage = (wall: string, more: DemoBlock[]) => [k('PageHeader:simple'), k(wall), ...more]
const resourcesPage = (more: DemoBlock[]) => [k('PageHeader:simple'), k('Faq'), ...more]

interface Pages {
  readonly home: readonly DemoBlock[]
  readonly products: readonly DemoBlock[]
  readonly product: readonly DemoBlock[]
  readonly factory: readonly DemoBlock[]
  readonly oem: readonly DemoBlock[]
  readonly certifications: readonly DemoBlock[]
  readonly resources: readonly DemoBlock[]
  readonly contact: readonly DemoBlock[]
}

const PAGES: readonly Pages[] = [
  // demo1: a gallery wall of light
  {
    home: [
      grid(3, [tile('Hero:boxed', 3, 1, set({ media: { kind: 'none' } })), tile('Image', 2, 2, pics(1)), tile('Image', 1, 2, pics(2))]),
      k('AboutStory:summary-beside', move('reveal-mask')),
      k('ProductGrid:side-by-side', set({ columns: 2, limit: 4 })),
      k('FactoryGallery:masonry'),
      k('Testimonials:lead-quote'),
      k('InquiryForm:intro-beside'),
    ],
    products: [k('PageHeader:simple'), k('CategoryGrid:large'), k('ProductGrid:side-by-side'), k('CtaBanner:boxed')],
    product: productPage([1, 2], 'SpecTable:two-columns', [k('RelatedProducts')]),
    factory: [k('PageHeader:image', pics(1)), k('CompanyTimeline:year-line'), k('FactoryGallery:before-after'), k('TeamGrid:leader-quote')],
    oem: oemPage('OemProcess:vertical', [k('Image', pics(2))]),
    certifications: certificationsPage('CertificateWall:badges', []),
    resources: resourcesPage([k('ArticleList:featured')]),
    contact: [k('PageHeader:banded'), k('StaticMap:offices'), k('InquiryForm:intro-beside')],
  },
  // demo2: the machine shop floor
  {
    home: [
      k('Hero:boxed', pics(8)),
      k('FactoryStats:ribbon', move('stagger')),
      k('CategoryGrid:icon-list'),
      k('SpecTable:two-columns'),
      k('OemProcess:arrows'),
      k('ComparisonTable:us-vs-others'),
      k('InquiryForm:two-columns'),
    ],
    products: [k('PageHeader:banded'), k('Catalog:list-view'), k('CtaBanner:button-beside')],
    product: productPage([8, 7], 'SpecTable:value-tiles', [k('DownloadList')]),
    factory: [k('PageHeader:banded'), k('FactoryStats:ledger'), k('FactoryGallery:grid'), k('CompanyTimeline:milestones')],
    oem: oemPage('OemProcess:numbered', [k('DataTable')]),
    certifications: certificationsPage('CertificateWall:plain-list', [k('DownloadList:list')]),
    resources: resourcesPage([k('ArticleList:list')]),
    contact: [k('PageHeader:simple'), k('Columns', { children: { first: [k('StaticMap:map-card')], second: [k('InquiryForm')] } })],
  },
  // demo3: a warm living room
  {
    home: [
      k('Hero:split', { ...pics(11), props: { align: 'center' } }),
      grid(3, [tile('Image', 2, 2, pics(12)), k('TextRow'), k('Image', pics(10)), k('FeatureStrip:rows', set({ _place: { cols: 3 } }))]),
      k('CustomerLogos:logo-row'),
      k('ProductGrid:image-top', move('reveal-mask')),
      k('CompanyTimeline:year-line'),
      k('Testimonials:quote-list', move('fade-up')),
      k('ContactForm'),
    ],
    products: [k('PageHeader:image', pics(12)), k('CategoryGrid:tiles'), k('ProductGrid:image-top'), k('Faq')],
    product: productPage([12, 10], 'SpecTable', [k('VariantSelector'), k('RelatedProducts')]),
    factory: [k('PageHeader:simple'), k('AboutStory:picture-beside'), k('TeamGrid:leader-quote'), k('Image:caption-beside', pics(11))],
    oem: oemPage('OemProcess:cards', [k('Image', pics(10))]),
    certifications: certificationsPage('CertificateWall:badges', []),
    resources: resourcesPage([k('ArticleBody')]),
    contact: [k('PageHeader:image', pics(11)), k('StaticMap:map-card'), k('InquiryForm')],
  },
  // demo4: the dyer's studio
  {
    home: [
      k('Announcement:split'),
      k('Hero:split', pics(14)),
      k('RichText', move('reveal-mask')),
      k('CategoryGrid:large'),
      k('Showcase:tabs'),
      k('ProductGallery', move('fade-up', pics(13, 14, 15))),
      k('OemProcess:vertical'),
      k('Image:caption-beside', pics(13)),
      k('InquiryForm'),
    ],
    products: [k('PageHeader:banded'), k('CategoryGrid:large'), k('ProductGrid:overlay'), k('DownloadList:cards')],
    product: productPage([14, 13], 'SpecTable:two-columns', [k('VariantSelector')]),
    factory: [k('PageHeader:image', pics(15)), k('RichText'), k('FactoryGallery:masonry'), k('CompanyTimeline')],
    oem: oemPage('OemProcess:arrows', [k('GlobalTrade:packaging-shipping')]),
    certifications: certificationsPage('CertificateWall:plain-list', [k('Accordion')]),
    resources: resourcesPage([k('Tabs')]),
    contact: [k('PageHeader:simple'), k('RichText'), k('InquiryForm'), k('SocialFollow:icons')],
  },
  // demo5: signals on a dark board
  {
    home: [
      k('Announcement:split'),
      grid(3, [tile('Hero:boxed', 2, 1, set({ media: { kind: 'none' }, align: 'center' })), tile('Image', 1, 2, pics(19)), tile('Image', 2, 1, pics(21))], {
        gap: 'sm',
      }),
      k('FeatureStrip:panel'),
      k('SpecTable:value-tiles', move('reveal-mask')),
      k('ProductGrid:side-by-side', set({ columns: 3 })),
      k('DownloadList:gated'),
      k('ArticleList:list'),
      k('ContactForm'),
    ],
    products: [k('PageHeader:simple'), k('Catalog:filter-sidebar'), k('ComparisonTable:products')],
    product: productPage([19, 21], 'SpecTable:value-tiles', [k('DownloadList:gated')]),
    factory: [k('PageHeader:banded'), k('FactoryStats:tiles'), k('Columns', { children: { first: [k('RichText')], second: [k('Image', pics(21))] } })],
    oem: oemPage('OemProcess:numbered', [k('SpecTable')]),
    certifications: certificationsPage('CertificateWall:badges', [k('DownloadList:list')]),
    resources: resourcesPage([k('Accordion'), k('ArticleList:list')]),
    contact: [k('PageHeader:simple'), k('Faq'), k('InquiryForm:two-columns')],
  },
  // demo6: a herb garden
  {
    home: [
      k('Announcement:centered'),
      grid(4, [
        tile('Image', 2, 2, move('parallax', pics(29))),
        tile('Hero:boxed', 2, 1, set({ media: { kind: 'none' } })),
        k('Image', pics(30)),
        k('Image', pics(28)),
      ]),
      k('FactoryStats:tiles'),
      k('Showcase:before-after'),
      k('Subscribe:card'),
      k('Faq'),
      k('Consult:book-a-call'),
    ],
    products: [k('PageHeader:image', pics(30)), k('CategoryGrid:tiles'), k('ProductGrid:image-top'), k('CtaBanner')],
    product: productPage([30, 29], 'SpecTable', [k('Accordion'), k('ShareBar')]),
    factory: [k('PageHeader:banded'), k('AboutStory'), k('TeamGrid:grid'), k('Testimonials:cards')],
    oem: oemPage('OemProcess:cards', [k('FeatureStrip:columns')]),
    certifications: certificationsPage('CertificateWall:badges', [k('Image', pics(28))]),
    resources: resourcesPage([k('ArticleList:card-grid')]),
    contact: [k('PageHeader:simple'), k('SocialFollow:cards'), k('InquiryForm')],
  },
  // demo7: poured concrete
  {
    home: [
      grid(3, [tile('Hero:boxed', 1, 2, set({ media: { kind: 'none' } })), tile('Image', 2, 2, pics(23))]),
      k('FactoryStats:ledger', move('stagger')),
      k('CaseStudies:featured'),
      k('Image:wide', set({ aspect: '16:9' }, pics(24))),
      k('CompanyTimeline:milestones', move('reveal-mask')),
      k('TradeShows:next-up'),
      k('CtaBanner:boxed', move('reveal-mask')),
      k('InquiryForm:intro-beside'),
    ],
    products: [k('PageHeader:banded'), k('CategoryGrid:sidebar'), k('ProductGrid:overlay'), k('ComparisonTable:us-vs-others')],
    product: productPage([23, 24], 'SpecTable:two-columns', [k('CaseStudies:cards')]),
    factory: [k('PageHeader:image', pics(24)), k('FactoryGallery:before-after'), k('FactoryStats:ribbon'), k('TradeShows:list')],
    oem: oemPage('OemProcess:arrows', [k('CaseStudies:alternating')]),
    certifications: certificationsPage('CertificateWall:plain-list', [k('RichText')]),
    resources: resourcesPage([k('DownloadList:cards')]),
    contact: [k('PageHeader:banded'), k('Columns', set({ ratio: '1:2' }, { children: { first: [k('TextRow')], second: [k('InquiryForm')] } }))],
  },
  // demo8: the pit lane
  {
    home: [
      k('Announcement:split'),
      k('Hero:full-bleed', move('parallax', pics(17))),
      k('CategoryGrid:tiles'),
      k('ProductGrid:side-by-side', move('stagger')),
      k('FactoryStats:ribbon'),
      k('Image:wide', set({ aspect: '16:9' }, pics(18))),
      k('Showcase:logo-marquee'),
      k('CaseStudies:alternating'),
      k('InquiryForm:two-columns'),
      k('WhatsAppButton'),
    ],
    products: [k('PageHeader:simple'), k('Catalog:pagination'), k('CtaBanner:button-beside')],
    product: productPage([18, 17], 'SpecTable', [k('VariantSelector'), k('ComparisonTable:products')]),
    factory: [k('PageHeader:banded'), k('CompanyTimeline:milestones'), k('CustomerLogos:logo-tiles'), k('FactoryGallery:carousel')],
    oem: oemPage('OemProcess:vertical', [k('GlobalTrade:distributor-program')]),
    certifications: certificationsPage('CertificateWall:plain-list', [k('GlobalTrade:quality-control')]),
    resources: resourcesPage([k('ArticleList:article')]),
    contact: [k('PageHeader:image', pics(16)), k('TeamGrid:sales-contacts'), k('InquiryForm:two-columns'), k('InquiryBar')],
  },
  // demo9: the paper mill
  {
    home: [
      k('Hero:boxed', set({ media: { kind: 'none' } })),
      k('OemProcess:cards', move('reveal-mask')),
      grid(3, [tile('Image', 2, 2, pics(27)), k('Image', pics(26)), k('Image', pics(25))], { gap: 'sm' }),
      k('Pricing:table'),
      k('CertificateWall:badges'),
      k('CtaBanner'),
      k('InquiryForm'),
    ],
    products: [k('PageHeader:simple'), k('ProductGrid:image-top'), k('Pricing:cards')],
    product: productPage([27, 26], 'SpecTable:two-columns', [k('Purchase:trade-terms')]),
    factory: [k('PageHeader:banded'), k('AboutStory'), k('FactoryStats:ledger'), k('Image:caption-beside', pics(26))],
    oem: oemPage('OemProcess:numbered', [k('Purchase:sample-checkout')]),
    certifications: certificationsPage('CertificateWall:badges', [k('Image', pics(25))]),
    resources: resourcesPage([k('DownloadList:list'), k('Accordion')]),
    contact: [k('PageHeader:banded'), k('FeatureStrip:rows'), k('ContactForm')],
  },
  // demo10: the fifties kitchen
  {
    home: [
      k('Hero:boxed', set({ align: 'center' }, pics(5))),
      k('ProductGrid:image-top', move('stagger', set({ columns: 4, limit: 8 }))),
      k('Purchase:quick-view'),
      k('FeatureStrip', move('marquee')),
      k('Testimonials:cards'),
      k('SocialFeed:grid'),
      k('InquiryForm'),
      k('ShareBar'),
    ],
    products: [k('PageHeader:image', pics(4)), k('CategoryGrid:icon-list'), k('ProductGrid:image-top'), k('RelatedProducts')],
    product: productPage([5, 4], 'SpecTable', [k('VariantSelector'), k('Purchase:buy-box')]),
    factory: [k('PageHeader:image', pics(6)), k('AboutStory:picture-beside'), k('Video'), k('CustomerLogos:plain-list')],
    oem: oemPage('OemProcess:cards', [k('GlobalTrade:oem-configurator')]),
    certifications: certificationsPage('CertificateWall:badges', [k('GlobalTrade:certificate-verify')]),
    resources: resourcesPage([k('ArticleList:card-grid'), k('Subscribe')]),
    contact: [k('PageHeader:simple'), k('InquiryForm'), k('StaticMap:map-card')],
  },
  // demo11: the night shift
  {
    home: [
      grid(3, [tile('Image', 2, 2, pics(2)), tile('Hero:boxed', 1, 2, set({ media: { kind: 'none' } }))]),
      k('Showcase:logo-marquee'),
      k('ProductGrid:overlay', move('reveal-mask')),
      k('GlobalTrade:export-map'),
      k('SpecTable'),
      k('Video'),
      k('CtaBanner:button-beside'),
      k('Consult:rfq-wizard'),
    ],
    products: [k('PageHeader:banded'), k('CategoryGrid:tiles'), k('ProductGrid:overlay'), k('DownloadList:cards')],
    product: productPage([2, 3], 'SpecTable:value-tiles', [k('Video')]),
    factory: [k('PageHeader:image', pics(3)), k('FactoryStats:tiles'), k('FactoryGallery:carousel'), k('TradeShows:next-up')],
    oem: oemPage('OemProcess:arrows', [k('GlobalTrade:factory-tour')]),
    certifications: certificationsPage('CertificateWall:plain-list', [k('GlobalTrade:warranty-support')]),
    resources: resourcesPage([k('Tabs'), k('OverlayPanel:lightbox')]),
    contact: [k('PageHeader:banded'), k('InquiryForm'), k('StaticMap:offices')],
  },
  // demo12: the drawing board
  {
    home: [
      k('Hero:split', pics(7)),
      k('DataTable'),
      k('OemProcess:numbered'),
      k('Columns', set({ ratio: '1:2' }, { children: { first: [k('Heading'), k('TextRow'), k('Button')], second: [k('SpecTable')] } })),
      k('FactoryGallery:before-after'),
      k('DownloadList:cards'),
      k('TeamGrid:sales-contacts'),
      k('InquiryForm:two-columns'),
    ],
    products: [k('PageHeader:simple'), k('ComparisonTable:products'), k('ProductGrid:side-by-side'), k('DownloadList:list')],
    product: productPage([7, 8], 'SpecTable:two-columns', [k('DataTable')]),
    factory: [k('PageHeader:simple'), k('RichText'), k('CompanyTimeline:year-line'), k('FactoryGallery:grid')],
    oem: oemPage('OemProcess:vertical', [k('ComparisonTable:us-vs-others')]),
    certifications: certificationsPage('CertificateWall:badges', [k('DataTable')]),
    resources: resourcesPage([k('DownloadList:gated')]),
    contact: [k('PageHeader:image', pics(8)), k('StaticMap:offices'), k('InquiryForm:stacked')],
  },
  // demo13: the white studio
  {
    home: [
      k('Announcement:centered'),
      k('Hero:split', set({ align: 'center' }, pics(10))),
      grid(4, [tile('Image', 2, 2, pics(11)), tile('Image', 2, 1, pics(12)), k('TextRow'), k('Button')], { gap: 'lg' }),
      k('Testimonials:lead-quote', move('fade-up')),
      k('Image:wide', move('parallax', set({ aspect: '16:9' }, pics(10)))),
      k('ArticleList:article'),
      k('InquiryCart:page'),
    ],
    products: [k('PageHeader:simple'), k('Catalog:pagination'), k('Image:wide', set({ aspect: '16:9' }, pics(11)))],
    product: productPage([10, 12], 'SpecTable', [k('Image:wide', set({ aspect: '16:9' }, pics(11)))]),
    factory: [k('PageHeader:simple'), k('Image:wide', set({ aspect: '16:9' }, pics(10))), k('AboutStory:summary-beside'), k('CustomerLogos:logo-row')],
    oem: oemPage('OemProcess', [k('RichText')]),
    certifications: certificationsPage('CertificateWall:plain-list', []),
    resources: resourcesPage([k('ArticleBody')]),
    contact: [k('PageHeader:simple'), k('RichText'), k('InquiryForm:intro-beside')],
  },
  // demo14: spring silk
  {
    home: [
      k('Announcement:bar'),
      grid(4, [tile('Hero:boxed', 2, 2, set({ media: { kind: 'none' }, align: 'center' })), tile('Image', 1, 2, pics(15)), tile('Image', 1, 2, pics(14))]),
      k('CustomerLogos:logo-tiles', move('marquee')),
      k('ProductGrid:overlay'),
      k('AboutStory:picture-beside'),
      k('FactoryGallery:carousel'),
      k('Subscribe:inline'),
      k('ContactForm'),
    ],
    products: [k('PageHeader:image', pics(14)), k('CategoryGrid:tiles'), k('ProductGrid:overlay'), k('SocialFeed:carousel')],
    product: productPage([15, 14], 'SpecTable:value-tiles', [k('ShareBar')]),
    factory: [k('PageHeader:banded'), k('Image:wide', set({ aspect: '16:9' }, pics(13))), k('CompanyTimeline'), k('TeamGrid:leader-quote')],
    oem: oemPage('OemProcess:cards', [k('Testimonials:lead-quote')]),
    certifications: certificationsPage('CertificateWall:badges', [k('Showcase:press-awards')]),
    resources: resourcesPage([k('ArticleList:featured')]),
    contact: [k('PageHeader:image', pics(13)), k('SocialFollow:icons'), k('InquiryForm')],
  },
  // demo15: the clean room
  {
    home: [
      k('Hero:split', pics(21)),
      k('FeatureStrip:rows'),
      k('CategoryGrid:tiles', move('stagger')),
      k('ComparisonTable:products'),
      k('Accordion'),
      k('ArticleList:featured'),
      k('TeamGrid:grid'),
      k('InquiryCart:drawer'),
    ],
    products: [k('PageHeader:banded'), k('Catalog:list-view'), k('CtaBanner:boxed')],
    product: productPage([21, 19], 'SpecTable:two-columns', [k('Tabs')]),
    factory: [k('PageHeader:simple'), k('AboutStory:summary-beside'), k('FactoryStats:tiles'), k('CustomerLogos:logo-tiles')],
    oem: oemPage('OemProcess:numbered', [k('FeatureStrip:panel')]),
    certifications: certificationsPage('CertificateWall:plain-list', [k('Faq')]),
    resources: resourcesPage([k('ArticleList:card-grid'), k('DownloadList:list')]),
    contact: [k('PageHeader:banded'), k('StaticMap:map-card'), k('InquiryForm:two-columns')],
  },
  // demo16: evening cosmetics
  {
    home: [
      k('Announcement:bar'),
      k('Hero:split', set({ align: 'center' }, pics(28))),
      k('VariantSelector'),
      k('ProductGrid:side-by-side'),
      k('Testimonials:quote-list'),
      k('AboutStory'),
      k('Image', move('parallax', pics(30))),
      k('ChatLauncher:inline-card'),
      k('SocialFollow:cards'),
      k('InquiryForm'),
    ],
    products: [k('PageHeader:simple'), k('CategoryGrid:large'), k('ProductGrid:side-by-side'), k('Showcase:video-testimonial')],
    product: productPage([28, 29], 'SpecTable', [k('VariantSelector'), k('ShareBar')]),
    factory: [k('PageHeader:image', pics(29)), k('AboutStory:picture-beside'), k('CertificateWall:badges'), k('CustomerLogos:logo-row')],
    oem: oemPage('OemProcess:vertical', [k('Image:caption-beside', pics(30))]),
    certifications: certificationsPage('CertificateWall:badges', [k('Testimonials:quote-list')]),
    resources: resourcesPage([k('ArticleList:article')]),
    contact: [k('PageHeader:banded'), k('InquiryForm'), k('SocialFollow:bar')],
  },
  // demo17: fired clay
  {
    home: [
      grid(3, [tile('Hero:boxed', 2, 1, set({ media: { kind: 'none' } })), k('Image', pics(22)), tile('Image', 3, 1, pics(23))]),
      k('CaseStudies:cards', move('stagger')),
      k('StaticMap:offices'),
      k('TradeShows:list'),
      k('CompanyTimeline:year-line'),
      k('CtaBanner'),
      k('InquiryForm:two-columns'),
    ],
    products: [k('PageHeader:banded'), k('CategoryGrid:large'), k('ProductGrid:side-by-side'), k('CtaBanner')],
    product: productPage([22, 23], 'SpecTable', [k('CaseStudies:cards')]),
    factory: [k('PageHeader:image', pics(24)), k('AboutStory:picture-beside'), k('FactoryGallery:masonry'), k('TeamGrid:grid')],
    oem: oemPage('OemProcess:cards', [k('TradeShows:next-up')]),
    certifications: certificationsPage('CertificateWall:badges', [k('CaseStudies:featured')]),
    resources: resourcesPage([k('ArticleList:list'), k('DownloadList:cards')]),
    contact: [k('PageHeader:simple'), k('StaticMap:offices'), k('InquiryForm:two-columns')],
  },
  // demo18: road signs
  {
    home: [
      k('Announcement:split'),
      k('Hero:boxed', set({ media: { kind: 'none' } })),
      k('Catalog:filter-sidebar'),
      k('FeatureStrip:panel', move('marquee')),
      k('Image:wide', set({ aspect: '16:9' }, pics(16))),
      k('DownloadList:cards'),
      k('TeamGrid:leader-quote'),
      k('StaticMap:map-card'),
      k('Consult:contact-dock'),
      k('InquiryBar'),
    ],
    products: [k('PageHeader:simple'), k('CategoryGrid:icon-list'), k('Catalog:list-view')],
    product: productPage([17, 16], 'SpecTable:value-tiles', [k('Purchase:sticky-bar')]),
    factory: [k('PageHeader:banded'), k('FactoryStats:ledger'), k('CustomerLogos:plain-list'), k('Image:wide', set({ aspect: '16:9' }, pics(18)))],
    oem: oemPage('OemProcess:arrows', [k('Purchase:order-tracking')]),
    certifications: certificationsPage('CertificateWall:plain-list', [k('FeatureStrip:rows')]),
    resources: resourcesPage([k('DownloadList:gated'), k('ArticleList:list')]),
    contact: [k('PageHeader:banded'), k('StaticMap:map-card'), k('InquiryForm'), k('WhatsAppButton')],
  },
  // demo19: the sweet shop
  {
    home: [
      k('Announcement:centered'),
      grid(
        3,
        [
          tile('Hero:boxed', 3, 1, set({ media: { kind: 'none' } })),
          tile('Image', 1, 1, pics(26)),
          tile('Image', 1, 1, pics(25)),
          tile('Image', 1, 1, pics(27)),
        ],
        { gap: 'lg' },
      ),
      k('Showcase:event-countdown'),
      k('Pricing:cards', move('stagger')),
      k('CategoryGrid:tiles', move('reveal-mask')),
      k('ChatLauncher:floating'),
      k('InquiryForm:intro-beside'),
      k('SocialFeed:carousel'),
    ],
    products: [k('PageHeader:image', pics(25)), k('ProductGrid:overlay'), k('OverlayPanel:subscribe-popup'), k('CtaBanner:boxed')],
    product: productPage([26, 25], 'SpecTable', [k('Pricing:table')]),
    factory: [k('PageHeader:banded'), k('AboutStory'), k('FactoryGallery:grid'), k('SocialFeed:grid')],
    oem: oemPage('OemProcess:cards', [k('FeatureStrip:columns'), k('Image', pics(27))]),
    certifications: certificationsPage('CertificateWall:badges', [k('Showcase:tabs')]),
    resources: resourcesPage([k('ArticleList:card-grid'), k('Subscribe:band')]),
    contact: [k('PageHeader:image', pics(27)), k('InquiryCart:page')],
  },
  // demo20: the graphite data sheet
  {
    home: [
      k('Hero:split', set({ align: 'center' }, pics(4))),
      k('Columns', set({ ratio: '2:1' }, { children: { first: [k('SpecTable:value-tiles')], second: [k('FeatureStrip:rows')] } })),
      k('RelatedProducts'),
      k('ComparisonTable:us-vs-others'),
      k('Video'),
      k('DataTable'),
      k('CertificateWall:plain-list', move('marquee')),
      k('ChatLauncher:launchers'),
      k('InquiryForm'),
    ],
    products: [k('PageHeader:banded'), k('Catalog:list-view'), k('ComparisonTable:products'), k('RelatedProducts')],
    product: productPage([4, 6], 'SpecTable:value-tiles', [k('DataTable')]),
    factory: [k('PageHeader:image', pics(6)), k('FactoryStats:ribbon'), k('FactoryGallery:before-after'), k('Video')],
    oem: oemPage('OemProcess:numbered', [k('Purchase:trade-terms')]),
    certifications: certificationsPage('CertificateWall:plain-list', [k('DownloadList:gated')]),
    resources: resourcesPage([k('Tabs'), k('DownloadList:list')]),
    contact: [k('PageHeader:simple'), k('InquiryForm:two-columns'), k('Faq')],
  },
]

const KINDS: readonly SitePageKind[] = ['home', 'products', 'product', 'factory', 'oem', 'certifications', 'resources', 'contact']

export const BUILTIN_DEMOS: readonly BuiltinDemo[] = Object.freeze(
  DEMO_THEMES.map((theme, n) =>
    Object.freeze({
      id: theme.id,
      themeId: theme.id,
      industry: theme.industry,
      name: theme.name,
      pages: Object.freeze(KINDS.map((kind) => ({ kind, blocks: (PAGES[n] as Pages)[kind] }))),
    }),
  ),
)

const BY_ID = new Map(BUILTIN_DEMOS.map((demo) => [demo.id, demo]))
export const getBuiltinDemo = (id: string): BuiltinDemo | undefined => BY_ID.get(id)

// ---------------------------------------------------------------- a page out of the data

export interface DemoSectionContext {
  /** the language of the sample words; a language without samples starts from the English ones */
  readonly locale: string
  readonly industry: string
  readonly kind: SitePageKind
  /** the demo's id: its home page opens with its own headline */
  readonly demo: string
  /** the industry of the shop that takes the demo; without it (the public demo sites) the library's drawings stay */
  readonly shop?: string
}

const sampleLocale = (locale: string): SampleLocale => (locale === 'zh-CN' || locale === 'zh-TW' ? locale : 'en')
const word = ([en, zh, zhTw]: Words, locale: string) => (locale === 'zh-TW' ? zhTw : locale.startsWith('zh') ? zh : en)

/** One section of a demo as it stands on a page, with `id`; the blocks inside it get ids below it. */
export function demoSection(block: DemoBlock, context: DemoSectionContext, id: string): Section {
  const def = FULL_BLOCK_REGISTRY.get(block.type)
  if (!def) throw new Error(`unknown block type ${block.type}`)
  const { locale, industry, kind, demo } = context
  const pictures = (block.pictures ?? []).map((assetId) => {
    const item = starterCc0ById(assetId)
    if (!item) throw new Error(`${assetId} is no starter picture`)
    return { assetId, alt: starterCc0Label(item, locale === 'zh-CN' || locale === 'zh-TW' ? locale : 'en') }
  })
  // the demo says the look; the sample's own is for the library
  const { _variant: _declared, look: _setting, ...content } = sampleProps(def, sampleLocale(locale), pictures) as Record<string, unknown>
  if (block.type === 'Hero' || block.type === 'PageHeader') {
    const words = word(kind === 'home' ? (DEMO_HEADLINES[demo] as unknown as Words) : PAGE_NAMES[kind], locale)
    content[block.type === 'Hero' ? 'headline' : 'title'] = words
  }
  // the blocks a sample container brings along get ids, as when it is put on a page
  for (const slot of def.slots ?? []) {
    const own = block.children?.[slot]
    if (own) content[slot] = own.map((child, n) => demoSection(child, context, `${id}-${slot}-${n + 1}`))
    else if (Array.isArray(content[slot])) {
      content[slot] = (content[slot] as Section[]).map((child, n) => ({
        ...child,
        props: { ...child.props, id: `${id}-${slot}-${n + 1}`, _v: FULL_BLOCK_REGISTRY.get(child.type)?.version ?? 1 },
      }))
    }
  }
  const section = {
    type: block.type,
    props: { ...content, ...structuredClone(block.props ?? {}), ...lookProps(block), id, _v: def.version },
  } as unknown as Section
  if (context.shop === undefined) return section
  return withStarterPhotos(section, starterPhotos(context.shop, industry), sampleLocale(locale)) as Section
}

/** The starter photos of the shop's own industry, or of the demo's trade where there are none of the shop's */
function starterPhotos(shop: string, trade: string) {
  // sign-up and the industry packs have their own words for small appliances
  const industry = shop === 'appliance' || shop === 'appliances' ? 'small_appliance' : shop
  const usable = STARTER_CC0_MEDIA.filter((item) => !STARTER_NOT_GOODS.includes(item.slug))
  const own = usable.filter((item) => item.industry === industry)
  return own.length ? own : usable.filter((item) => item.industry === trade)
}

// which of a trade's photos (studio, application, logistics) takes the place of which drawing; people and logos stay drawn
const PHOTO_FOR = new Map(
  (
    [
      ['landscape', 1],
      ['jar', 0],
      ['lamp', 1],
      ['box', 2],
      ['evening', 0],
      ['harbor', 1],
      ['hall', 2],
    ] as const
  ).map(([drawing, n]) => [examplePicture(drawing, 'en').assetId, n]),
)
/** Their example cards are drawn by the renderer, not listed in the section */
const CARD_TYPES: ReadonlySet<string> = new Set(['ProductGrid', 'RelatedProducts', 'Catalog'])

function withStarterPhotos(value: unknown, photos: readonly StarterCc0MediaItem[], locale: SampleLocale): unknown {
  if (Array.isArray(value)) return value.map((item) => withStarterPhotos(item, photos, locale))
  if (!value || typeof value !== 'object') return value
  const picture = (item: StarterCc0MediaItem) => ({ assetId: item.assetId, alt: starterCc0Label(item, locale) })
  const own = value as Record<string, unknown>
  const drawing = typeof own.assetId === 'string' ? PHOTO_FOR.get(own.assetId) : undefined
  if (drawing !== undefined) return picture(photos[drawing % photos.length] as StarterCc0MediaItem)
  const made = Object.fromEntries(Object.entries(own).map(([key, item]) => [key, withStarterPhotos(item, photos, locale)]))
  const props = made.props as Record<string, unknown> | undefined
  if (CARD_TYPES.has(String(made.type)) && props?.examples === true) made.props = { ...props, examplePictures: photos.map(picture) }
  return made
}

/** The setting that draws the look of a demo's block. A look the block does not offer is a mistake in the demo's data. */
export function lookProps(block: DemoBlock): Record<string, string> {
  if (!block.look) return {}
  const def = FULL_BLOCK_REGISTRY.get(block.type)
  if (def?.variants?.includes(block.look)) return { _variant: block.look }
  let field = def?.props.shape.look as { options?: readonly string[]; unwrap?: () => unknown } | undefined
  while (field && !field.options && field.unwrap) field = field.unwrap() as typeof field
  if (field?.options?.includes(block.look)) return { look: block.look }
  throw new Error(`${block.type} has no look ${block.look}`)
}

/** The sections of a demo's page. `idPrefix` starts every id on it. */
export function demoPageSections(demo: BuiltinDemo, kind: SitePageKind, locale: string, idPrefix: string = `${demo.id}-${kind}`): Section[] {
  const blocks = demo.pages.find((page) => page.kind === kind)?.blocks ?? []
  return blocks.map((block, n) => demoSection(block, { locale, industry: demo.industry, kind, demo: demo.id }, `${idPrefix}-${n + 1}`))
}
