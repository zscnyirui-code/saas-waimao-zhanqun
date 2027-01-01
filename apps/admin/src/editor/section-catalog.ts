// The sections a merchant can add: what each is called in plain words, where it is listed, and the content it comes with.
//
// Every section starts with sample content that goes on the page and is published as it is. It says what holds for any
// shop ("tell us what you need"), or it names what goes there ("Your customer's review goes here"). It never passes for a
// fact about this shop: no name, certificate, figure, price or promise. Fields that take only a confirmed fact stay empty
// and `examples` has the block draw fixed words instead (example-content.ts in the renderer).
// A block's own `defaults` stay as they are: they are how the publish recognises an example nobody has touched.
import { exampleProductPicture, exampleWord } from '@platform/renderer/example-content'
import { type SampleLocale, type SectionPicture, sampleProps } from '@platform/renderer/section-samples'
import type { BlockDefinition } from '@platform/sitespec'
import type { EditorMediaAsset } from './factual-photo-guard.ts'

export { isExampleCategory, type SampleLocale, type SectionPicture, sampleProps } from '@platform/renderer/section-samples'

type Props = Record<string, unknown>
/** The editor's own two languages (fields.tsx), said here without it: the renderer's tests read this file and compile no JSX */
type EditorLocale = Exclude<SampleLocale, 'zh-TW'>

export const SECTION_CATEGORIES = [
  ['top', 'Carousel and headline', '轮播与大图'],
  ['products', 'Products', '产品'],
  ['text', 'Text and pictures', '图文'],
  ['categories', 'Categories', '产品分类'],
  ['notice', 'Announcement', '公告'],
  ['contact', 'Support and inquiries', '客服与询盘'],
  ['company', 'About your company', '公司介绍'],
  ['layout', 'Side by side and spacing', '并排与留白'],
  ['more', 'More', '更多'],
] as const satisfies readonly (readonly [string, string, string])[]
export type SectionCategory = (typeof SECTION_CATEGORIES)[number][0]

/** What a section starts with that the merchant will want to replace */
export type SectionNeeds = 'pictures' | 'products' | 'own'

const SECTIONS: Readonly<Record<string, readonly [SectionCategory, en: string, zh: string, needs?: SectionNeeds]>> = {
  Hero: ['top', 'Carousel or big picture', '轮播大图'],
  PageHeader: ['top', 'Page title', '页面标题'],

  ProductGrid: ['products', 'Products', '产品列表', 'products'],
  RelatedProducts: ['products', 'Products you pick', '精选产品', 'products'],
  ProductGallery: ['products', 'Product pictures', '产品图片', 'pictures'],
  Catalog: ['products', 'Product list with filters', '可筛选的产品目录', 'own'],
  SpecTable: ['products', 'Product details table', '产品参数表', 'own'],
  VariantSelector: ['products', 'Colors and sizes', '颜色与规格', 'own'],
  ComparisonTable: ['products', 'Comparison', '对比表'],
  Purchase: ['products', 'Ask for a sample', '索取样品'],
  Pricing: ['products', 'Order options', '订购方式'],
  DownloadList: ['products', 'Files to download', '资料下载', 'own'],

  RichText: ['text', 'Text', '文字'],
  Image: ['text', 'Picture', '图片', 'pictures'],
  Video: ['text', 'Video', '视频', 'own'],
  Heading: ['text', 'Heading', '标题'],
  TextRow: ['text', 'One line of text', '一行文字'],
  Button: ['text', 'Button', '按钮'],
  Icon: ['text', 'Icon', '图标'],
  Accordion: ['text', 'Fold-out text', '折叠文字'],
  Tabs: ['text', 'Text in tabs', '标签页文字'],
  DataTable: ['text', 'Table', '表格'],
  ArticleBody: ['text', 'Article', '文章'],
  ArticleList: ['text', 'List of articles', '文章列表', 'own'],
  SocialFeed: ['text', 'Social media posts', '社媒动态', 'own'],

  CategoryGrid: ['categories', 'Product categories', '产品分类', 'products'],

  Announcement: ['notice', 'Announcement bar', '公告条'],
  OverlayPanel: ['notice', 'Pop-up window', '弹出窗口'],

  InquiryForm: ['contact', 'Inquiry form', '询盘表单'],
  ContactForm: ['contact', 'Contact form', '联系表单'],
  Consult: ['contact', 'Talk to us', '咨询我们'],
  CtaBanner: ['contact', 'Invitation to contact you', '联系邀请'],
  InquiryBar: ['contact', 'Inquiry bar at the bottom', '底部询盘条'],
  WhatsAppButton: ['contact', 'WhatsApp button', 'WhatsApp 按钮'],
  ChatLauncher: ['contact', 'Chat with visitors', '在线客服'],
  InquiryCart: ['contact', 'Inquiry list', '询盘清单'],
  Faq: ['contact', 'Questions and answers', '常见问题'],
  Subscribe: ['contact', 'Newsletter sign-up', '订阅动态'],
  SocialFollow: ['contact', 'Your social media pages', '社媒主页', 'own'],
  ShareBar: ['contact', 'Share buttons', '分享按钮'],

  FeatureStrip: ['company', 'Short highlights', '要点展示'],
  AboutStory: ['company', 'About us', '关于我们'],
  OemProcess: ['company', 'Custom orders, step by step', '定制步骤'],
  GlobalTrade: ['company', 'Export orders', '出口订单'],
  StaticMap: ['company', 'Where to find you', '公司位置'],
  Showcase: ['company', 'Highlights in tabs', '标签页亮点'],
  FactoryStats: ['company', 'Your numbers', '公司数字', 'own'],
  CertificateWall: ['company', 'Certificates', '证书', 'own'],
  FactoryGallery: ['company', 'Factory pictures', '工厂图片', 'own'],
  CompanyTimeline: ['company', 'Company history', '发展历程', 'own'],
  TeamGrid: ['company', 'Your team', '团队', 'own'],
  CustomerLogos: ['company', 'Customer logos', '客户标志', 'own'],
  Testimonials: ['company', 'What customers say', '客户评价', 'own'],
  CaseStudies: ['company', 'Customer stories', '客户案例', 'own'],
  TradeShows: ['company', 'Trade shows', '展会', 'own'],

  Columns: ['layout', 'Side by side', '左右并排'],
  Grid: ['layout', 'Several in a row', '多个并排'],
  Section: ['layout', 'Area with a background', '带底色的区域'],
  Spacer: ['layout', 'Empty space', '留白'],
  Divider: ['layout', 'Line', '分隔线'],

  Header: ['more', 'Extra top bar', '附加顶栏'],
  Footer: ['more', 'Extra bottom bar', '附加底栏'],
  Breadcrumb: ['more', 'Path to this page', '页面路径'],
  UtilityMessage: ['more', 'Short message with a button', '提示与按钮'],
  AiDisclosureBadge: ['more', 'Note about AI content', 'AI 内容说明'],
  LegalDocument: ['more', 'Legal text', '法律文本'],
  CookieNotice: ['more', 'Cookie note', 'Cookie 说明'],
}

/** Every type in the library, in the order it is listed */
export const SECTION_TYPES: readonly string[] = Object.keys(SECTIONS)

export const sectionCategory = (type: string): SectionCategory => SECTIONS[type]?.[0] ?? 'more'
export const sectionNeeds = (type: string): SectionNeeds | undefined => SECTIONS[type]?.[3]

/** The plain name of a section for the editor's own screens */
export function sectionName(type: string, locale: EditorLocale): string {
  const section = SECTIONS[type]
  return section ? section[locale === 'zh-CN' ? 2 : 1] : type
}

export const NEEDS_NOTE: Record<SectionNeeds, Record<EditorLocale, string>> = {
  pictures: { en: 'Comes with example pictures', 'zh-CN': '自带示例图片' },
  products: { en: 'Shows your products once you have some', 'zh-CN': '有产品后显示您的产品' },
  own: { en: 'Comes with examples to replace', 'zh-CN': '自带示例，之后换成您的内容' },
}

const PICTURE_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

/**
 * Photos of the merchant's own products that buyers may already see. Nothing else is put on a page unasked: a scan or a
 * document can be in the library too, and a picture made with AI may not stand for a product.
 */
export function startingPictures(assets: readonly EditorMediaAsset[] | undefined): SectionPicture[] {
  return (assets ?? [])
    .filter(
      (asset) =>
        asset.publicReady === true &&
        Boolean(asset.skuCode) &&
        (asset.origin === 'UPLOADED' || asset.origin === 'MERCHANT_UPLOAD') &&
        PICTURE_ID.test(asset.assetId),
    )
    .slice(0, 6)
    .map((asset) => ({ assetId: asset.assetId, alt: (asset.alt ?? '').slice(0, 200) }))
}

// ---------------------------------------------------------------- thumbnails only

/** Products for the thumbnails of the sections that show the merchant's own */
export const demoProducts = (locale: EditorLocale) =>
  [0, 1, 2, 3].map((n) => ({
    id: `demo-product-${n}`,
    sku: `demo-product-${n}`,
    name: exampleWord('product', locale),
    summary: exampleWord('productText', locale),
    image: exampleProductPicture(n, locale),
    detailHref: '#',
  }))

const isBlank = (value: unknown): boolean =>
  value === undefined ||
  value === null ||
  value === '' ||
  (Array.isArray(value) && value.length === 0) ||
  (typeof value === 'object' && (value as { kind?: unknown }).kind === 'none')

/** The content a thumbnail draws: what the section holds, with the sample for every part that is still empty */
export function filledForThumbnail(def: BlockDefinition, props: Props, locale: EditorLocale): Props {
  const own = { ...props }
  // which products these are is only known on the site: any will do to show the look
  if (def.type === 'ProductGrid') own.source = { kind: 'all' }
  if (def.type === 'RelatedProducts') own.productIds = []
  if (def.type === 'SpecTable' && (own.source as { kind?: unknown } | undefined)?.kind !== 'rows') own.source = undefined
  return { ...own, ...Object.fromEntries(Object.entries(sampleProps(def, locale)).filter(([key]) => isBlank(own[key]))) }
}
