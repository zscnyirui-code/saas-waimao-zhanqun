// C1-TPL-T03-T10-THEMES 内置行业站点模板 T03–T10：对齐 Figma 文件 7mr9fvY1SlHWP3QUu2ndvK 页 112:254「10 模板网站 · 组件拼装」。
// 每个模板 = 一个行业 + 一套内置主题（builtin-themes.ts）+ 8 页区块组合（首页/产品列表/详情/工厂/OEM/认证/FAQ 资料/联系）。
// 数据来源：Figma REST API 读取每页顶层 Site/* 组件实例及其 style 变体，按画布纵向位置排序。
// 归一说明：T04/T06/T08/T10 联系页设计稿把 3 个 Consult 实例追加在页脚之后，代码按“页脚必须最后”把 Footer 移到末尾。
// 只引用渲染器已有区块类型（FULL_BLOCK_REGISTRY）；设计稿里尚无代码的组件（Chat 站内 AI 客服，按 D5 走 R2）记为 null，不发明新区块。

import type { Theme } from '@platform/sitespec'
import { T01_LIGHTING_TEMPLATE } from './builtin-template-t01.ts'
import { T02_APPLIANCE_TEMPLATE } from './builtin-template-t02.ts'
import { getBuiltinThemeById } from './builtin-themes.ts'

export * from './builtin-template-t01.ts'
export * from './builtin-template-t02.ts'

export type LegacySiteTemplateId = 'T03' | 'T04' | 'T05' | 'T06' | 'T07' | 'T08' | 'T09' | 'T10'
export type SiteTemplateId = 'T01' | 'T02' | LegacySiteTemplateId
export type SitePageKind = 'home' | 'products' | 'product' | 'factory' | 'oem' | 'certifications' | 'resources' | 'contact'
/** Figma 主题变量集 VariableCollectionId:96:254 的 6 个模式 */
export type FigmaSiteThemeMode = 'Studio' | 'Fresh' | 'Midnight' | 'Warm' | 'Ruby' | 'Forest'

export const SITE_PAGE_KINDS: readonly SitePageKind[] = Object.freeze([
  'home',
  'products',
  'product',
  'factory',
  'oem',
  'certifications',
  'resources',
  'contact',
])

export interface TemplateBlockRef {
  /** Figma 组件集名（去掉 Site/ 前缀），如 Global Trade */
  readonly figma: string
  /** Figma 组件 style 变体，如 Export Map */
  readonly figmaStyle: string
  /** 映射到的渲染器区块类型；null = 设计稿有、代码尚无对应区块 */
  readonly blockType: string | null
}

export interface SitePageTemplate {
  readonly kind: SitePageKind
  readonly figmaNodeId: string
  readonly blocks: readonly TemplateBlockRef[]
}

export interface BuiltinSiteTemplate {
  readonly id: SiteTemplateId
  /** 行业键（themeSchema.industry 同一写法） */
  readonly industry: string
  readonly name: Readonly<{ 'zh-CN': string; en: string }>
  readonly figmaThemeMode: FigmaSiteThemeMode
  /** Figma 模板标题文字节点 */
  readonly figmaLabelNodeId: string
  readonly themeId: string
  readonly pages: readonly SitePageTemplate[]
}

/** Figma 组件集 → 渲染器区块类型（少数组件按 style 细分，键写成 “组件/样式”，优先于组件级映射） */
export const FIGMA_BLOCK_TYPE_MAP: Readonly<Record<string, string | null>> = Object.freeze({
  Announcement: 'Announcement',
  Header: 'Header',
  Footer: 'Footer',
  Hero: 'Hero',
  'Page Header': 'PageHeader',
  Showcase: 'Showcase',
  Categories: 'CategoryGrid',
  Products: 'ProductGrid',
  Features: 'FeatureStrip',
  Video: 'Video',
  Blog: 'ArticleList',
  'Global Trade': 'GlobalTrade',
  Subscribe: 'Subscribe',
  Catalog: 'Catalog',
  Compare: 'ComparisonTable',
  Downloads: 'DownloadList',
  Purchase: 'Purchase',
  Specs: 'SpecTable',
  FAQ: 'Faq',
  Stats: 'FactoryStats',
  Gallery: 'FactoryGallery',
  Process: 'OemProcess',
  Team: 'TeamGrid',
  Cases: 'CaseStudies',
  Pricing: 'Pricing',
  Consult: 'Consult',
  Events: 'TradeShows',
  Location: 'StaticMap',
  Chat: null,
  Inquiry: 'InquiryForm',
  'Inquiry · model request': 'InquiryForm',
  'Inquiry/CTA Banner': 'CtaBanner',
  'Inquiry/Bar': 'InquiryBar',
  'Inquiry/WhatsApp': 'WhatsAppButton',
  'Inquiry/Contact Cards': 'ContactForm',
  Trust: 'CertificateWall',
  'Trust/Logos': 'CustomerLogos',
  'Trust/Testimonials': 'Testimonials',
  'Trust/Quote': 'Testimonials',
  'Trust/Stats Band': 'FactoryStats',
  'Trust/Timeline': 'CompanyTimeline',
  Social: 'SocialFeed',
  'Social/Follow Bar': 'SocialFollow',
  'Social/Share Bar': 'ShareBar',
  Content: 'RichText',
  'Content/Image Text': 'AboutStory',
  'Content/Zigzag': 'AboutStory',
})

/** Figma 首页 Header/Hero/Products/Footer 样式 → themeSchema.layout 已有枚举（schema 只有 3 种，多出的样式按骨架最接近者归并） */
export interface FigmaLayoutMap {
  readonly header: Readonly<Record<string, Theme['layout']['header'] | undefined>> & {
    readonly Classic: 'classic'
    readonly 'With Search': 'classic'
    readonly Centered: 'centered'
    readonly Split: 'split'
  }
  readonly hero: Readonly<Record<string, Theme['layout']['hero'] | undefined>> & {
    readonly 'Full-bleed': 'full-bleed'
    readonly Centered: 'full-bleed'
    readonly Split: 'split'
    readonly Stats: 'split'
    readonly Form: 'split'
    readonly Boxed: 'boxed'
  }
  readonly productCard: Readonly<Record<string, Theme['layout']['productCard'] | undefined>> & {
    readonly Grid: 'image-top'
    readonly 'Spec Cards': 'image-top'
    readonly Featured: 'side-by-side'
    readonly Overlay: 'overlay'
  }
  readonly footer: Readonly<Record<string, Theme['layout']['footer'] | undefined>> & {
    readonly Columns: 'columns'
    readonly Compact: 'compact'
    readonly Centered: 'centered'
  }
}

export const FIGMA_LAYOUT_MAP: FigmaLayoutMap = Object.freeze({
  header: Object.freeze({ Classic: 'classic', 'With Search': 'classic', Centered: 'centered', Split: 'split' }),
  hero: Object.freeze({ 'Full-bleed': 'full-bleed', Centered: 'full-bleed', Split: 'split', Stats: 'split', Form: 'split', Boxed: 'boxed' }),
  productCard: Object.freeze({ Grid: 'image-top', 'Spec Cards': 'image-top', Featured: 'side-by-side', Overlay: 'overlay' }),
  footer: Object.freeze({ Columns: 'columns', Compact: 'compact', Centered: 'centered' }),
} as const satisfies Record<keyof Theme['layout'], Record<string, string>>)

export const FIGMA_CHAT_ENABLED_BLOCK_TYPE_MAP: Readonly<Record<string, string | null>> = Object.freeze({
  ...FIGMA_BLOCK_TYPE_MAP,
  Chat: 'ChatLauncher',
})

export function resolveFigmaBlockType(figma: string, figmaStyle: string): string | null {
  const styled = FIGMA_BLOCK_TYPE_MAP[`${figma}/${figmaStyle}`]
  if (styled !== undefined) return styled
  const base = FIGMA_BLOCK_TYPE_MAP[figma]
  if (base === undefined) throw new Error(`unmapped Figma block: ${figma}/${figmaStyle}`)
  return base
}

/** 启用站内 AI 客服时的 Figma 组件映射：将 Chat 映射到 ChatLauncher，其余与 FIGMA_BLOCK_TYPE_MAP 一致。 */
export function resolveFigmaBlockTypeWithChat(figma: string, figmaStyle: string): string | null {
  const styled = FIGMA_CHAT_ENABLED_BLOCK_TYPE_MAP[`${figma}/${figmaStyle}`]
  if (styled !== undefined) return styled
  const base = FIGMA_CHAT_ENABLED_BLOCK_TYPE_MAP[figma]
  if (base === undefined) throw new Error(`unmapped Figma block: ${figma}/${figmaStyle}`)
  return base
}

type RawBlock = readonly [figma: string, figmaStyle: string]

function page(kind: SitePageKind, figmaNodeId: string, blocks: readonly RawBlock[]): SitePageTemplate {
  return Object.freeze({
    kind,
    figmaNodeId,
    blocks: Object.freeze(blocks.map(([figma, figmaStyle]) => Object.freeze({ figma, figmaStyle, blockType: resolveFigmaBlockType(figma, figmaStyle) }))),
  })
}

const PAGES: Readonly<Record<LegacySiteTemplateId, readonly SitePageTemplate[]>> = {
  T03: [
    page('home', '113:1918', [
      ['Announcement', 'Notice'],
      ['Header', 'With Search'],
      ['Hero', 'Stats'],
      ['Showcase', 'Logo Marquee'],
      ['Trust', 'Stats Band'],
      ['Categories', 'Large'],
      ['Products', 'Featured'],
      ['Features', 'Steps'],
      ['Video', 'Feature'],
      ['Showcase', 'Event Countdown'],
      ['Trust', 'Quote'],
      ['Blog', 'Featured'],
      ['Global Trade', 'Export Map'],
      ['Inquiry', 'CTA Banner'],
      ['Subscribe', 'Inline'],
      ['Footer', 'Centered'],
    ]),
    page('products', '113:2140', [
      ['Header', 'With Search'],
      ['Page Header', 'Simple'],
      ['Categories', 'Icon List'],
      ['Catalog', 'Filter Sidebar'],
      ['Catalog', 'Pagination'],
      ['Compare', 'Us vs Others'],
      ['Downloads', 'Gated'],
      ['Inquiry', 'Bar'],
      ['Footer', 'Centered'],
    ]),
    page('product', '113:2307', [
      ['Header', 'With Search'],
      ['Purchase', 'Buy Box'],
      ['Specs', 'Table'],
      ['Purchase', 'Trade Terms'],
      ['Video', 'Gallery'],
      ['Downloads', 'List'],
      ['Products', 'Spec Cards'],
      ['Social', 'Share Bar'],
      ['Catalog', 'Buyer Reviews'],
      ['FAQ', 'Accordion'],
      ['Inquiry', 'Split Form'],
      ['Footer', 'Centered'],
    ]),
    page('factory', '113:2673', [
      ['Header', 'With Search'],
      ['Page Header', 'Image'],
      ['Content', 'Zigzag'],
      ['Stats', 'Cards Dark'],
      ['Gallery', 'Grid'],
      ['Global Trade', 'Factory Tour'],
      ['Process', 'Cards'],
      ['Global Trade', 'Quality Control'],
      ['Team', 'Leader Quote'],
      ['Trust', 'Timeline'],
      ['Cases', 'Regions'],
      ['Inquiry', 'CTA Banner'],
      ['Footer', 'Centered'],
    ]),
    page('oem', '113:2860', [
      ['Header', 'With Search'],
      ['Page Header', 'Facts'],
      ['Pricing', 'Service Tiers'],
      ['Global Trade', 'OEM Configurator'],
      ['Process', 'Numbered'],
      ['Compare', 'Us vs Others'],
      ['Gallery', 'Before After'],
      ['Pricing', 'Sample Offer'],
      ['Global Trade', 'Packaging & Shipping'],
      ['FAQ', 'Two Column'],
      ['Consult', 'Sample Request'],
      ['Inquiry', 'RFQ Steps'],
      ['Footer', 'Centered'],
    ]),
    page('certifications', '113:3095', [
      ['Header', 'With Search'],
      ['Page Header', 'Simple'],
      ['Trust', 'Certificates'],
      ['Global Trade', 'Certificate Verify'],
      ['Stats', 'Row'],
      ['Process', 'Cards'],
      ['Downloads', 'List'],
      ['Content', 'Callout'],
      ['Global Trade', 'Warranty & Support'],
      ['Inquiry', 'Contact Cards'],
      ['Footer', 'Centered'],
    ]),
    page('resources', '113:3315', [
      ['Header', 'With Search'],
      ['Page Header', 'Simple'],
      ['FAQ', 'Categories'],
      ['Downloads', 'Cards'],
      ['Blog', 'List'],
      ['Events', 'Next Up'],
      ['Subscribe', 'Card'],
      ['Global Trade', 'Distributor Program'],
      ['Footer', 'Centered'],
    ]),
    page('contact', '113:3501', [
      ['Header', 'With Search'],
      ['Page Header', 'Simple'],
      ['Inquiry', 'Contact Cards'],
      ['Inquiry · model request', 'Split Form'],
      ['Consult', 'Book a Call'],
      ['Consult', 'Regional Sales'],
      ['Location', 'Map Card'],
      ['Team', 'Sales Contacts'],
      ['Social', 'Follow Bar'],
      ['Chat', 'Launchers'],
      ['Consult', 'Callback'],
      ['Footer', 'Centered'],
    ]),
  ],
  T04: [
    page('home', '113:3682', [
      ['Announcement', 'Promo'],
      ['Header', 'With Search'],
      ['Hero', 'Form'],
      ['Showcase', 'Logo Marquee'],
      ['Trust', 'Logos'],
      ['Categories', 'Sidebar'],
      ['Products', 'Grid'],
      ['Features', 'Cards'],
      ['Video', 'Split'],
      ['Showcase', 'Event Countdown'],
      ['Trust', 'Certificates'],
      ['Blog', 'Card Grid'],
      ['Global Trade', 'Export Map'],
      ['Inquiry', 'Split Form'],
      ['Subscribe', 'Band'],
      ['Footer', 'Columns'],
    ]),
    page('products', '113:3996', [
      ['Header', 'With Search'],
      ['Page Header', 'Image'],
      ['Categories', 'Sidebar'],
      ['Catalog', 'Filter Sidebar'],
      ['Catalog', 'Pagination'],
      ['Compare', 'Us vs Others'],
      ['Downloads', 'Gated'],
      ['Inquiry', 'Bar'],
      ['Footer', 'Columns'],
    ]),
    page('product', '113:4168', [
      ['Header', 'With Search'],
      ['Purchase', 'Buy Box'],
      ['Specs', 'Tabs'],
      ['Purchase', 'Trade Terms'],
      ['Video', 'Split'],
      ['Downloads', 'Cards'],
      ['Products', 'Grid'],
      ['FAQ', 'Accordion'],
      ['Social', 'Share Bar'],
      ['Catalog', 'Buyer Reviews'],
      ['Inquiry', 'RFQ Steps'],
      ['Footer', 'Columns'],
    ]),
    page('factory', '113:4464', [
      ['Header', 'With Search'],
      ['Page Header', 'Facts'],
      ['Content', 'Image Text'],
      ['Stats', 'Row'],
      ['Gallery', 'Masonry'],
      ['Global Trade', 'Factory Tour'],
      ['Process', 'Cards'],
      ['Global Trade', 'Quality Control'],
      ['Team', 'Grid'],
      ['Trust', 'Timeline'],
      ['Cases', 'Split'],
      ['Inquiry', 'CTA Banner'],
      ['Footer', 'Columns'],
    ]),
    page('oem', '113:4671', [
      ['Header', 'With Search'],
      ['Page Header', 'Facts'],
      ['Pricing', 'Service Tiers'],
      ['Global Trade', 'OEM Configurator'],
      ['Process', 'Vertical'],
      ['Compare', 'Us vs Others'],
      ['Gallery', 'Before After'],
      ['Pricing', 'Price Ladder'],
      ['Global Trade', 'Packaging & Shipping'],
      ['FAQ', 'Two Column'],
      ['Consult', 'Sample Request'],
      ['Inquiry', 'RFQ Steps'],
      ['Footer', 'Columns'],
    ]),
    page('certifications', '113:4932', [
      ['Header', 'With Search'],
      ['Page Header', 'Simple'],
      ['Trust', 'Certificates'],
      ['Global Trade', 'Certificate Verify'],
      ['Stats', 'Row'],
      ['Process', 'Cards'],
      ['Downloads', 'List'],
      ['Content', 'Callout'],
      ['Global Trade', 'Warranty & Support'],
      ['Inquiry', 'Contact Cards'],
      ['Footer', 'Columns'],
    ]),
    page('resources', '113:5148', [
      ['Header', 'With Search'],
      ['Page Header', 'Simple'],
      ['FAQ', 'Accordion'],
      ['Downloads', 'Cards'],
      ['Blog', 'List'],
      ['Events', 'List'],
      ['Subscribe', 'Card'],
      ['Global Trade', 'Distributor Program'],
      ['Footer', 'Columns'],
    ]),
    page('contact', '113:5339', [
      ['Header', 'With Search'],
      ['Page Header', 'Image'],
      ['Inquiry', 'Split Form'],
      ['Location', 'Offices'],
      ['Team', 'Sales Contacts'],
      ['Social', 'Feed'],
      ['Chat', 'Launchers'],
      ['Consult', 'Callback'],
      ['Consult', 'Book a Call'],
      ['Consult', 'Regional Sales'],
      ['Footer', 'Columns'],
    ]),
  ],
  T05: [
    page('home', '114:5322', [
      ['Announcement', 'Trade Show'],
      ['Header', 'Classic'],
      ['Hero', 'Split'],
      ['Showcase', 'Logo Marquee'],
      ['Trust', 'Stats Band'],
      ['Categories', 'Tiles'],
      ['Products', 'Spec Cards'],
      ['Features', 'Split'],
      ['Video', 'Shorts'],
      ['Showcase', 'Event Countdown'],
      ['Trust', 'Testimonials'],
      ['Blog', 'Featured'],
      ['Global Trade', 'Export Map'],
      ['Inquiry', 'WhatsApp'],
      ['Subscribe', 'Inline'],
      ['Footer', 'Compact'],
    ]),
    page('products', '114:5614', [
      ['Header', 'Classic'],
      ['Page Header', 'Simple'],
      ['Categories', 'Icon List'],
      ['Catalog', 'Filter Sidebar'],
      ['Catalog', 'Pagination'],
      ['Compare', 'Us vs Others'],
      ['Downloads', 'Gated'],
      ['Inquiry', 'Bar'],
      ['Footer', 'Compact'],
    ]),
    page('product', '114:5784', [
      ['Header', 'Classic'],
      ['Purchase', 'Buy Box'],
      ['Specs', 'Table'],
      ['Purchase', 'Trade Terms'],
      ['Video', 'Gallery'],
      ['Downloads', 'List'],
      ['Products', 'Spec Cards'],
      ['Social', 'Share Bar'],
      ['Catalog', 'Buyer Reviews'],
      ['FAQ', 'Accordion'],
      ['Inquiry', 'Split Form'],
      ['Footer', 'Compact'],
    ]),
    page('factory', '114:6130', [
      ['Header', 'Classic'],
      ['Page Header', 'Image'],
      ['Content', 'Zigzag'],
      ['Stats', 'With Image'],
      ['Gallery', 'Carousel'],
      ['Global Trade', 'Factory Tour'],
      ['Process', 'Cards'],
      ['Global Trade', 'Quality Control'],
      ['Team', 'Leader Quote'],
      ['Trust', 'Timeline'],
      ['Cases', 'Grid'],
      ['Inquiry', 'CTA Banner'],
      ['Footer', 'Compact'],
    ]),
    page('oem', '114:6303', [
      ['Header', 'Classic'],
      ['Page Header', 'Facts'],
      ['Pricing', 'Service Tiers'],
      ['Global Trade', 'OEM Configurator'],
      ['Process', 'Arrows'],
      ['Compare', 'Us vs Others'],
      ['Gallery', 'Before After'],
      ['Pricing', 'Sample Offer'],
      ['Global Trade', 'Packaging & Shipping'],
      ['FAQ', 'Two Column'],
      ['Consult', 'Sample Request'],
      ['Inquiry', 'RFQ Steps'],
      ['Footer', 'Compact'],
    ]),
    page('certifications', '114:6498', [
      ['Header', 'Classic'],
      ['Page Header', 'Simple'],
      ['Trust', 'Certificates'],
      ['Global Trade', 'Certificate Verify'],
      ['Stats', 'Row'],
      ['Process', 'Cards'],
      ['Downloads', 'List'],
      ['Content', 'Callout'],
      ['Global Trade', 'Warranty & Support'],
      ['Inquiry', 'Contact Cards'],
      ['Footer', 'Compact'],
    ]),
    page('resources', '114:6691', [
      ['Header', 'Classic'],
      ['Page Header', 'Simple'],
      ['FAQ', 'Categories'],
      ['Downloads', 'Cards'],
      ['Blog', 'List'],
      ['Events', 'Next Up'],
      ['Subscribe', 'Card'],
      ['Global Trade', 'Distributor Program'],
      ['Footer', 'Compact'],
    ]),
    page('contact', '114:6850', [
      ['Header', 'Classic'],
      ['Page Header', 'Simple'],
      ['Inquiry', 'Contact Cards'],
      ['Inquiry · model request', 'Split Form'],
      ['Consult', 'Book a Call'],
      ['Consult', 'Regional Sales'],
      ['Location', 'Map Card'],
      ['Team', 'Sales Contacts'],
      ['Social', 'Follow Bar'],
      ['Chat', 'Launchers'],
      ['Consult', 'Callback'],
      ['Footer', 'Compact'],
    ]),
  ],
  T06: [
    page('home', '114:7004', [
      ['Announcement', 'Notice'],
      ['Header', 'Centered'],
      ['Hero', 'Full-bleed'],
      ['Showcase', 'Logo Marquee'],
      ['Trust', 'Logos'],
      ['Categories', 'Icon List'],
      ['Products', 'Overlay'],
      ['Features', 'Steps'],
      ['Video', 'Feature'],
      ['Showcase', 'Event Countdown'],
      ['Trust', 'Quote'],
      ['Blog', 'Card Grid'],
      ['Global Trade', 'Export Map'],
      ['Inquiry', 'CTA Banner'],
      ['Subscribe', 'Band'],
      ['Footer', 'Centered'],
    ]),
    page('products', '114:7208', [
      ['Header', 'Centered'],
      ['Page Header', 'Image'],
      ['Categories', 'Sidebar'],
      ['Catalog', 'Filter Sidebar'],
      ['Catalog', 'Pagination'],
      ['Compare', 'Us vs Others'],
      ['Downloads', 'Gated'],
      ['Inquiry', 'Bar'],
      ['Footer', 'Centered'],
    ]),
    page('product', '114:7338', [
      ['Header', 'Centered'],
      ['Purchase', 'Buy Box'],
      ['Specs', 'Tabs'],
      ['Purchase', 'Trade Terms'],
      ['Video', 'Split'],
      ['Downloads', 'Cards'],
      ['Products', 'Grid'],
      ['FAQ', 'Accordion'],
      ['Social', 'Share Bar'],
      ['Catalog', 'Buyer Reviews'],
      ['Inquiry', 'RFQ Steps'],
      ['Footer', 'Centered'],
    ]),
    page('factory', '114:7600', [
      ['Header', 'Centered'],
      ['Page Header', 'Facts'],
      ['Content', 'Image Text'],
      ['Stats', 'Cards Dark'],
      ['Gallery', 'Grid'],
      ['Global Trade', 'Factory Tour'],
      ['Process', 'Cards'],
      ['Global Trade', 'Quality Control'],
      ['Team', 'Grid'],
      ['Trust', 'Timeline'],
      ['Cases', 'Regions'],
      ['Inquiry', 'CTA Banner'],
      ['Footer', 'Centered'],
    ]),
    page('oem', '114:7784', [
      ['Header', 'Centered'],
      ['Page Header', 'Facts'],
      ['Pricing', 'Service Tiers'],
      ['Global Trade', 'OEM Configurator'],
      ['Process', 'Numbered'],
      ['Compare', 'Us vs Others'],
      ['Gallery', 'Before After'],
      ['Pricing', 'Price Ladder'],
      ['Global Trade', 'Packaging & Shipping'],
      ['FAQ', 'Two Column'],
      ['Consult', 'Sample Request'],
      ['Inquiry', 'RFQ Steps'],
      ['Footer', 'Centered'],
    ]),
    page('certifications', '114:8006', [
      ['Header', 'Centered'],
      ['Page Header', 'Simple'],
      ['Trust', 'Certificates'],
      ['Global Trade', 'Certificate Verify'],
      ['Stats', 'Row'],
      ['Process', 'Cards'],
      ['Downloads', 'List'],
      ['Content', 'Callout'],
      ['Global Trade', 'Warranty & Support'],
      ['Inquiry', 'Contact Cards'],
      ['Footer', 'Centered'],
    ]),
    page('resources', '114:8202', [
      ['Header', 'Centered'],
      ['Page Header', 'Simple'],
      ['FAQ', 'Accordion'],
      ['Downloads', 'Cards'],
      ['Blog', 'List'],
      ['Events', 'List'],
      ['Subscribe', 'Card'],
      ['Global Trade', 'Distributor Program'],
      ['Footer', 'Centered'],
    ]),
    page('contact', '114:8373', [
      ['Header', 'Centered'],
      ['Page Header', 'Image'],
      ['Inquiry', 'Split Form'],
      ['Location', 'Offices'],
      ['Team', 'Sales Contacts'],
      ['Social', 'Feed'],
      ['Chat', 'Launchers'],
      ['Consult', 'Callback'],
      ['Consult', 'Book a Call'],
      ['Consult', 'Regional Sales'],
      ['Footer', 'Centered'],
    ]),
  ],
  T07: [
    page('home', '114:8594', [
      ['Announcement', 'Promo'],
      ['Header', 'Split'],
      ['Hero', 'Centered'],
      ['Showcase', 'Logo Marquee'],
      ['Trust', 'Stats Band'],
      ['Categories', 'Large'],
      ['Products', 'Featured'],
      ['Features', 'Cards'],
      ['Video', 'Split'],
      ['Showcase', 'Event Countdown'],
      ['Trust', 'Certificates'],
      ['Blog', 'Featured'],
      ['Global Trade', 'Export Map'],
      ['Inquiry', 'Split Form'],
      ['Subscribe', 'Inline'],
      ['Footer', 'Columns'],
    ]),
    page('products', '114:8874', [
      ['Header', 'Split'],
      ['Page Header', 'Simple'],
      ['Categories', 'Icon List'],
      ['Catalog', 'Filter Sidebar'],
      ['Catalog', 'Pagination'],
      ['Compare', 'Us vs Others'],
      ['Downloads', 'Gated'],
      ['Inquiry', 'Bar'],
      ['Footer', 'Columns'],
    ]),
    page('product', '114:9056', [
      ['Header', 'Split'],
      ['Purchase', 'Buy Box'],
      ['Specs', 'Table'],
      ['Purchase', 'Trade Terms'],
      ['Video', 'Gallery'],
      ['Downloads', 'List'],
      ['Products', 'Spec Cards'],
      ['Social', 'Share Bar'],
      ['Catalog', 'Buyer Reviews'],
      ['FAQ', 'Accordion'],
      ['Inquiry', 'Split Form'],
      ['Footer', 'Columns'],
    ]),
    page('factory', '114:9429', [
      ['Header', 'Split'],
      ['Page Header', 'Image'],
      ['Content', 'Zigzag'],
      ['Stats', 'Row'],
      ['Gallery', 'Masonry'],
      ['Global Trade', 'Factory Tour'],
      ['Process', 'Cards'],
      ['Global Trade', 'Quality Control'],
      ['Team', 'Leader Quote'],
      ['Trust', 'Timeline'],
      ['Cases', 'Split'],
      ['Inquiry', 'CTA Banner'],
      ['Footer', 'Columns'],
    ]),
    page('oem', '114:9612', [
      ['Header', 'Split'],
      ['Page Header', 'Facts'],
      ['Pricing', 'Service Tiers'],
      ['Global Trade', 'OEM Configurator'],
      ['Process', 'Vertical'],
      ['Compare', 'Us vs Others'],
      ['Gallery', 'Before After'],
      ['Pricing', 'Sample Offer'],
      ['Global Trade', 'Packaging & Shipping'],
      ['FAQ', 'Two Column'],
      ['Consult', 'Sample Request'],
      ['Inquiry', 'RFQ Steps'],
      ['Footer', 'Columns'],
    ]),
    page('certifications', '114:9859', [
      ['Header', 'Split'],
      ['Page Header', 'Simple'],
      ['Trust', 'Certificates'],
      ['Global Trade', 'Certificate Verify'],
      ['Stats', 'Row'],
      ['Process', 'Cards'],
      ['Downloads', 'List'],
      ['Content', 'Callout'],
      ['Global Trade', 'Warranty & Support'],
      ['Inquiry', 'Contact Cards'],
      ['Footer', 'Columns'],
    ]),
    page('resources', '114:10072', [
      ['Header', 'Split'],
      ['Page Header', 'Simple'],
      ['FAQ', 'Categories'],
      ['Downloads', 'Cards'],
      ['Blog', 'List'],
      ['Events', 'Next Up'],
      ['Subscribe', 'Card'],
      ['Global Trade', 'Distributor Program'],
      ['Footer', 'Columns'],
    ]),
    page('contact', '114:10251', [
      ['Header', 'Split'],
      ['Page Header', 'Simple'],
      ['Inquiry', 'Contact Cards'],
      ['Inquiry · model request', 'Split Form'],
      ['Consult', 'Book a Call'],
      ['Consult', 'Regional Sales'],
      ['Location', 'Map Card'],
      ['Team', 'Sales Contacts'],
      ['Social', 'Follow Bar'],
      ['Chat', 'Launchers'],
      ['Consult', 'Callback'],
      ['Footer', 'Columns'],
    ]),
  ],
  T08: [
    page('home', '115:255', [
      ['Announcement', 'Trade Show'],
      ['Header', 'With Search'],
      ['Hero', 'Boxed'],
      ['Showcase', 'Logo Marquee'],
      ['Trust', 'Logos'],
      ['Categories', 'Sidebar'],
      ['Products', 'Grid'],
      ['Features', 'Split'],
      ['Video', 'Shorts'],
      ['Showcase', 'Event Countdown'],
      ['Trust', 'Testimonials'],
      ['Blog', 'Card Grid'],
      ['Global Trade', 'Export Map'],
      ['Inquiry', 'WhatsApp'],
      ['Subscribe', 'Band'],
      ['Footer', 'Compact'],
    ]),
    page('products', '115:541', [
      ['Header', 'With Search'],
      ['Page Header', 'Image'],
      ['Categories', 'Sidebar'],
      ['Catalog', 'Filter Sidebar'],
      ['Catalog', 'Pagination'],
      ['Compare', 'Us vs Others'],
      ['Downloads', 'Gated'],
      ['Inquiry', 'Bar'],
      ['Footer', 'Compact'],
    ]),
    page('product', '115:723', [
      ['Header', 'With Search'],
      ['Purchase', 'Buy Box'],
      ['Specs', 'Tabs'],
      ['Purchase', 'Trade Terms'],
      ['Video', 'Split'],
      ['Downloads', 'Cards'],
      ['Products', 'Grid'],
      ['FAQ', 'Accordion'],
      ['Social', 'Share Bar'],
      ['Catalog', 'Buyer Reviews'],
      ['Inquiry', 'RFQ Steps'],
      ['Footer', 'Compact'],
    ]),
    page('factory', '115:1014', [
      ['Header', 'With Search'],
      ['Page Header', 'Facts'],
      ['Content', 'Image Text'],
      ['Stats', 'With Image'],
      ['Gallery', 'Carousel'],
      ['Global Trade', 'Factory Tour'],
      ['Process', 'Cards'],
      ['Global Trade', 'Quality Control'],
      ['Team', 'Grid'],
      ['Trust', 'Timeline'],
      ['Cases', 'Grid'],
      ['Inquiry', 'CTA Banner'],
      ['Footer', 'Compact'],
    ]),
    page('oem', '115:1233', [
      ['Header', 'With Search'],
      ['Page Header', 'Facts'],
      ['Pricing', 'Service Tiers'],
      ['Global Trade', 'OEM Configurator'],
      ['Process', 'Arrows'],
      ['Compare', 'Us vs Others'],
      ['Gallery', 'Before After'],
      ['Pricing', 'Price Ladder'],
      ['Global Trade', 'Packaging & Shipping'],
      ['FAQ', 'Two Column'],
      ['Consult', 'Sample Request'],
      ['Inquiry', 'RFQ Steps'],
      ['Footer', 'Compact'],
    ]),
    page('certifications', '115:1464', [
      ['Header', 'With Search'],
      ['Page Header', 'Simple'],
      ['Trust', 'Certificates'],
      ['Global Trade', 'Certificate Verify'],
      ['Stats', 'Row'],
      ['Process', 'Cards'],
      ['Downloads', 'List'],
      ['Content', 'Callout'],
      ['Global Trade', 'Warranty & Support'],
      ['Inquiry', 'Contact Cards'],
      ['Footer', 'Compact'],
    ]),
    page('resources', '115:1682', [
      ['Header', 'With Search'],
      ['Page Header', 'Simple'],
      ['FAQ', 'Accordion'],
      ['Downloads', 'Cards'],
      ['Blog', 'List'],
      ['Events', 'List'],
      ['Subscribe', 'Card'],
      ['Global Trade', 'Distributor Program'],
      ['Footer', 'Compact'],
    ]),
    page('contact', '115:1875', [
      ['Header', 'With Search'],
      ['Page Header', 'Image'],
      ['Inquiry', 'Split Form'],
      ['Location', 'Offices'],
      ['Team', 'Sales Contacts'],
      ['Social', 'Feed'],
      ['Chat', 'Launchers'],
      ['Consult', 'Callback'],
      ['Consult', 'Book a Call'],
      ['Consult', 'Regional Sales'],
      ['Footer', 'Compact'],
    ]),
  ],
  T09: [
    page('home', '115:2118', [
      ['Announcement', 'Notice'],
      ['Header', 'With Search'],
      ['Hero', 'Stats'],
      ['Showcase', 'Logo Marquee'],
      ['Trust', 'Stats Band'],
      ['Categories', 'Tiles'],
      ['Products', 'Spec Cards'],
      ['Features', 'Steps'],
      ['Video', 'Feature'],
      ['Showcase', 'Event Countdown'],
      ['Trust', 'Quote'],
      ['Blog', 'Featured'],
      ['Global Trade', 'Export Map'],
      ['Inquiry', 'CTA Banner'],
      ['Subscribe', 'Inline'],
      ['Footer', 'Centered'],
    ]),
    page('products', '115:2362', [
      ['Header', 'With Search'],
      ['Page Header', 'Simple'],
      ['Categories', 'Icon List'],
      ['Catalog', 'Filter Sidebar'],
      ['Catalog', 'Pagination'],
      ['Compare', 'Us vs Others'],
      ['Downloads', 'Gated'],
      ['Inquiry', 'Bar'],
      ['Footer', 'Centered'],
    ]),
    page('product', '115:2507', [
      ['Header', 'With Search'],
      ['Purchase', 'Buy Box'],
      ['Specs', 'Table'],
      ['Purchase', 'Trade Terms'],
      ['Video', 'Gallery'],
      ['Downloads', 'List'],
      ['Products', 'Spec Cards'],
      ['Social', 'Share Bar'],
      ['Catalog', 'Buyer Reviews'],
      ['FAQ', 'Accordion'],
      ['Inquiry', 'Split Form'],
      ['Footer', 'Centered'],
    ]),
    page('factory', '115:2851', [
      ['Header', 'With Search'],
      ['Page Header', 'Image'],
      ['Content', 'Zigzag'],
      ['Stats', 'Cards Dark'],
      ['Gallery', 'Grid'],
      ['Global Trade', 'Factory Tour'],
      ['Process', 'Cards'],
      ['Global Trade', 'Quality Control'],
      ['Team', 'Leader Quote'],
      ['Trust', 'Timeline'],
      ['Cases', 'Regions'],
      ['Inquiry', 'CTA Banner'],
      ['Footer', 'Centered'],
    ]),
    page('oem', '115:3016', [
      ['Header', 'With Search'],
      ['Page Header', 'Facts'],
      ['Pricing', 'Service Tiers'],
      ['Global Trade', 'OEM Configurator'],
      ['Process', 'Numbered'],
      ['Compare', 'Us vs Others'],
      ['Gallery', 'Before After'],
      ['Pricing', 'Sample Offer'],
      ['Global Trade', 'Packaging & Shipping'],
      ['FAQ', 'Two Column'],
      ['Consult', 'Sample Request'],
      ['Inquiry', 'RFQ Steps'],
      ['Footer', 'Centered'],
    ]),
    page('certifications', '115:3229', [
      ['Header', 'With Search'],
      ['Page Header', 'Simple'],
      ['Trust', 'Certificates'],
      ['Global Trade', 'Certificate Verify'],
      ['Stats', 'Row'],
      ['Process', 'Cards'],
      ['Downloads', 'List'],
      ['Content', 'Callout'],
      ['Global Trade', 'Warranty & Support'],
      ['Inquiry', 'Contact Cards'],
      ['Footer', 'Centered'],
    ]),
    page('resources', '115:3427', [
      ['Header', 'With Search'],
      ['Page Header', 'Simple'],
      ['FAQ', 'Categories'],
      ['Downloads', 'Cards'],
      ['Blog', 'List'],
      ['Events', 'Next Up'],
      ['Subscribe', 'Card'],
      ['Global Trade', 'Distributor Program'],
      ['Footer', 'Centered'],
    ]),
    page('contact', '115:3591', [
      ['Header', 'With Search'],
      ['Page Header', 'Simple'],
      ['Inquiry', 'Contact Cards'],
      ['Inquiry · model request', 'Split Form'],
      ['Consult', 'Book a Call'],
      ['Consult', 'Regional Sales'],
      ['Location', 'Map Card'],
      ['Team', 'Sales Contacts'],
      ['Social', 'Follow Bar'],
      ['Chat', 'Launchers'],
      ['Consult', 'Callback'],
      ['Footer', 'Centered'],
    ]),
  ],
  T10: [
    page('home', '115:3750', [
      ['Announcement', 'Promo'],
      ['Header', 'Classic'],
      ['Hero', 'Form'],
      ['Showcase', 'Logo Marquee'],
      ['Trust', 'Logos'],
      ['Categories', 'Icon List'],
      ['Products', 'Overlay'],
      ['Features', 'Cards'],
      ['Video', 'Split'],
      ['Showcase', 'Event Countdown'],
      ['Trust', 'Certificates'],
      ['Blog', 'Card Grid'],
      ['Global Trade', 'Export Map'],
      ['Inquiry', 'Split Form'],
      ['Subscribe', 'Band'],
      ['Footer', 'Columns'],
    ]),
    page('products', '115:4061', [
      ['Header', 'Classic'],
      ['Page Header', 'Image'],
      ['Categories', 'Sidebar'],
      ['Catalog', 'Filter Sidebar'],
      ['Catalog', 'Pagination'],
      ['Compare', 'Us vs Others'],
      ['Downloads', 'Gated'],
      ['Inquiry', 'Bar'],
      ['Footer', 'Columns'],
    ]),
    page('product', '115:4230', [
      ['Header', 'Classic'],
      ['Purchase', 'Buy Box'],
      ['Specs', 'Tabs'],
      ['Purchase', 'Trade Terms'],
      ['Video', 'Split'],
      ['Downloads', 'Cards'],
      ['Products', 'Grid'],
      ['FAQ', 'Accordion'],
      ['Social', 'Share Bar'],
      ['Catalog', 'Buyer Reviews'],
      ['Inquiry', 'RFQ Steps'],
      ['Footer', 'Columns'],
    ]),
    page('factory', '115:4523', [
      ['Header', 'Classic'],
      ['Page Header', 'Facts'],
      ['Content', 'Image Text'],
      ['Stats', 'Row'],
      ['Gallery', 'Masonry'],
      ['Global Trade', 'Factory Tour'],
      ['Process', 'Cards'],
      ['Global Trade', 'Quality Control'],
      ['Team', 'Grid'],
      ['Trust', 'Timeline'],
      ['Cases', 'Split'],
      ['Inquiry', 'CTA Banner'],
      ['Footer', 'Columns'],
    ]),
    page('oem', '115:4727', [
      ['Header', 'Classic'],
      ['Page Header', 'Facts'],
      ['Pricing', 'Service Tiers'],
      ['Global Trade', 'OEM Configurator'],
      ['Process', 'Vertical'],
      ['Compare', 'Us vs Others'],
      ['Gallery', 'Before After'],
      ['Pricing', 'Price Ladder'],
      ['Global Trade', 'Packaging & Shipping'],
      ['FAQ', 'Two Column'],
      ['Consult', 'Sample Request'],
      ['Inquiry', 'RFQ Steps'],
      ['Footer', 'Columns'],
    ]),
    page('certifications', '115:4985', [
      ['Header', 'Classic'],
      ['Page Header', 'Simple'],
      ['Trust', 'Certificates'],
      ['Global Trade', 'Certificate Verify'],
      ['Stats', 'Row'],
      ['Process', 'Cards'],
      ['Downloads', 'List'],
      ['Content', 'Callout'],
      ['Global Trade', 'Warranty & Support'],
      ['Inquiry', 'Contact Cards'],
      ['Footer', 'Columns'],
    ]),
    page('resources', '115:5198', [
      ['Header', 'Classic'],
      ['Page Header', 'Simple'],
      ['FAQ', 'Accordion'],
      ['Downloads', 'Cards'],
      ['Blog', 'List'],
      ['Events', 'List'],
      ['Subscribe', 'Card'],
      ['Global Trade', 'Distributor Program'],
      ['Footer', 'Columns'],
    ]),
    page('contact', '115:5386', [
      ['Header', 'Classic'],
      ['Page Header', 'Image'],
      ['Inquiry', 'Split Form'],
      ['Location', 'Offices'],
      ['Team', 'Sales Contacts'],
      ['Social', 'Feed'],
      ['Chat', 'Launchers'],
      ['Consult', 'Callback'],
      ['Consult', 'Book a Call'],
      ['Consult', 'Regional Sales'],
      ['Footer', 'Columns'],
    ]),
  ],
}

const META: readonly (Omit<BuiltinSiteTemplate, 'id' | 'pages'> & { readonly id: LegacySiteTemplateId })[] = [
  {
    id: 'T03',
    industry: 'machinery',
    name: { 'zh-CN': '工业机械', en: 'Machinery' },
    figmaThemeMode: 'Midnight',
    figmaLabelNodeId: '113:1917',
    themeId: 'machinery-midnight',
  },
  {
    id: 'T04',
    industry: 'furniture',
    name: { 'zh-CN': '家具家居', en: 'Furniture' },
    figmaThemeMode: 'Warm',
    figmaLabelNodeId: '113:3681',
    themeId: 'furniture-warm',
  },
  {
    id: 'T05',
    industry: 'textiles',
    name: { 'zh-CN': '纺织服装', en: 'Textiles' },
    figmaThemeMode: 'Ruby',
    figmaLabelNodeId: '114:5321',
    themeId: 'textiles-ruby',
  },
  {
    id: 'T06',
    industry: 'auto_parts',
    name: { 'zh-CN': '汽车配件', en: 'Auto Parts' },
    figmaThemeMode: 'Studio',
    figmaLabelNodeId: '114:7003',
    themeId: 'auto-parts-studio',
  },
  {
    id: 'T07',
    industry: 'packaging',
    name: { 'zh-CN': '包装材料', en: 'Packaging' },
    figmaThemeMode: 'Forest',
    figmaLabelNodeId: '114:8593',
    themeId: 'packaging-forest',
  },
  {
    id: 'T08',
    industry: 'electronics',
    name: { 'zh-CN': '消费电子', en: 'Electronics' },
    figmaThemeMode: 'Midnight',
    figmaLabelNodeId: '115:254',
    themeId: 'electronics-midnight',
  },
  {
    id: 'T09',
    industry: 'building_materials',
    name: { 'zh-CN': '建材五金', en: 'Building Materials' },
    figmaThemeMode: 'Warm',
    figmaLabelNodeId: '115:2117',
    themeId: 'building-warm',
  },
  {
    id: 'T10',
    industry: 'beauty_personal_care',
    name: { 'zh-CN': '美妆个护', en: 'Beauty & Personal Care' },
    figmaThemeMode: 'Ruby',
    figmaLabelNodeId: '115:3749',
    themeId: 'beauty-ruby',
  },
]

export const BUILTIN_SITE_TEMPLATES: readonly BuiltinSiteTemplate[] = Object.freeze(
  META.map((m) => Object.freeze({ ...m, name: Object.freeze({ ...m.name }), pages: Object.freeze([...PAGES[m.id]]) })),
)

export function getSiteTemplate(id: string): BuiltinSiteTemplate | undefined {
  return BUILTIN_SITE_TEMPLATES.find((t) => t.id === id)
}

export function getSiteTemplatesForIndustry(industry: string): readonly BuiltinSiteTemplate[] {
  return BUILTIN_SITE_TEMPLATES.filter((t) => t.industry === industry)
}

/**
 * 向后兼容集合：
 * - BUILTIN_SITE_TEMPLATES 保持既有 8 套（T03..T10），兼容 buyer-rtl-theme-qa / c1-tpl-t03-t10-themes 锁测；
 * - ALL_BUILTIN_SITE_TEMPLATES 保持 9 套（T01 + T03..T10），兼容 tpl-t01-lighting-8p 锁测；
 * - FULL_BUILTIN_SITE_TEMPLATES 包含完整 10 套（T01 + T02 + T03..T10），供统一查找函数检索。
 */
export const ALL_BUILTIN_SITE_TEMPLATES: readonly BuiltinSiteTemplate[] = Object.freeze([T01_LIGHTING_TEMPLATE, ...BUILTIN_SITE_TEMPLATES])

export const FULL_BUILTIN_SITE_TEMPLATES: readonly BuiltinSiteTemplate[] = Object.freeze([
  T01_LIGHTING_TEMPLATE,
  T02_APPLIANCE_TEMPLATE,
  ...BUILTIN_SITE_TEMPLATES,
])

export function findBuiltinSiteTemplate(id: string): BuiltinSiteTemplate | undefined {
  return FULL_BUILTIN_SITE_TEMPLATES.find((t) => t.id === id)
}

export function getBuiltinSiteTemplate(id: string): BuiltinSiteTemplate | undefined {
  return FULL_BUILTIN_SITE_TEMPLATES.find((t) => t.id === id)
}

export function resolveBuiltinSiteTemplate(id: string): BuiltinSiteTemplate | undefined {
  return FULL_BUILTIN_SITE_TEMPLATES.find((t) => t.id === id)
}

export function findBuiltinSiteTemplatesForIndustry(industry: string): readonly BuiltinSiteTemplate[] {
  return FULL_BUILTIN_SITE_TEMPLATES.filter((t) => t.industry === industry)
}

/** 模板对应的内置主题；主题缺失属于数据错误，直接抛出 */
export function getSiteTemplateTheme(template: BuiltinSiteTemplate): Theme {
  const theme = getBuiltinThemeById(template.themeId)
  if (!theme) throw new Error(`site template ${template.id} references missing theme ${template.themeId}`)
  return theme
}
