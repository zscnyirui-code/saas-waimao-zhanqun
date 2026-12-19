// UI-BY-07a (TPL-T01-LIGHTING-8P)：买家站 T01 灯饰照明 8 页（Home / Collection / Model / About / Customization / Evidence / FAQ / Contact）
// 三语（en / zh-CN / zh-TW）内置模板与旗舰型号 DL-12 询盘上下文构建器。
// 对齐 Figma 7mr9fvY1SlHWP3QUu2ndvK 页 10（112:255..112:1964）与页 15 BM/T01（312:127607..312:131888），绑定内置主题 lighting-studio。

import type { FactRecord, TrustLevel } from '@platform/core'
import { type Link, type PageData, type PageType, SITESPEC_SCHEMA_VERSION, type SitePageInput, type SiteSettings } from '@platform/sitespec'
import type { BuiltinSiteTemplate, SitePageKind, SitePageTemplate } from './builtin-site-templates.ts'
import { BUILTIN_THEMES, getBuiltinThemeById } from './builtin-themes.ts'
import type { CompileInput } from './compiler.ts'
import type { RenderAssetMeta, SiteSpec } from './types.ts'

export const T01_TEMPLATE_ID = 'T01' as const
export const T01_THEME_ID = 'lighting-studio' as const
export const T01_FLAGSHIP_MODEL = 'DL-12' as const
export const T01_DEFAULT_TENANT_ID = '00000000-0000-4000-8000-000000001100'
export const T01_DEFAULT_RELEASE_ID = 'rel-tpl-t01-lighting-8p'
export const T01_DEFAULT_BASE_URL = 'https://northlight-lighting.example.com'
export const T01_DEFAULT_TODAY = '2026-12-16'

export const T01_BUYER_LOCALES = Object.freeze(['en', 'zh-CN', 'zh-TW'] as const)
export type T01BuyerLocale = (typeof T01_BUYER_LOCALES)[number]

export const T01_PAGE_ROLES = Object.freeze(['Home', 'Collection', 'Model', 'About', 'Customization', 'Evidence', 'FAQ', 'Contact'] as const)
export type T01PageRole = (typeof T01_PAGE_ROLES)[number]

export interface T01PageSpec {
  readonly role: T01PageRole
  readonly kind: SitePageKind
  readonly pageId: string
  readonly pageType: PageType
  readonly route: string
  readonly figmaNodeId: string
  readonly mobileFigmaNodeIds: Readonly<Record<T01BuyerLocale, string>>
  readonly titles: Readonly<Record<T01BuyerLocale, string>>
  readonly headings: Readonly<Record<T01BuyerLocale, string>>
}

export const T01_PAGE_IDS = Object.freeze({
  HOME: '00000000-0000-4000-8000-000000001101',
  COLLECTION: '00000000-0000-4000-8000-000000001102',
  MODEL: '00000000-0000-4000-8000-000000001103',
  ABOUT: '00000000-0000-4000-8000-000000001104',
  CUSTOMIZATION: '00000000-0000-4000-8000-000000001105',
  EVIDENCE: '00000000-0000-4000-8000-000000001106',
  FAQ: '00000000-0000-4000-8000-000000001107',
  CONTACT: '00000000-0000-4000-8000-000000001108',
  PRIVACY: '00000000-0000-4000-8000-000000001109',
  TERMS: '00000000-0000-4000-8000-000000001110',
  NOT_FOUND: '00000000-0000-4000-8000-000000001111',
} as const)

const T01_CATEGORY_IDS = Object.freeze({
  DOWNLIGHTS: '00000000-0000-4000-8000-000000001121',
  TRACK_LINEAR: '00000000-0000-4000-8000-000000001122',
  PANEL_TROFFER: '00000000-0000-4000-8000-000000001123',
} as const)

const T01_ASSET_IDS = Object.freeze({
  BRAND_LOGO: '00000000-0000-4000-8000-000000001131',
  HERO_ARCHITECTURAL: '00000000-0000-4000-8000-000000001132',
  DL12_FRONT: '00000000-0000-4000-8000-000000001133',
  DL12_ANGLE: '00000000-0000-4000-8000-000000001134',
  DL12_INSTALLED: '00000000-0000-4000-8000-000000001135',
  DL12_CUTOUT: '00000000-0000-4000-8000-000000001136',
  FACTORY_SMT: '00000000-0000-4000-8000-000000001137',
  FACTORY_PHOTOMETRY: '00000000-0000-4000-8000-000000001138',
} as const)

const T01_FACT_IDS = Object.freeze({
  DL12_POWER: '00000000-0000-4000-8000-000000001141',
  DL12_FLUX: '00000000-0000-4000-8000-000000001142',
  DL12_EFFICACY: '00000000-0000-4000-8000-000000001143',
  DL12_CRI: '00000000-0000-4000-8000-000000001144',
  DL12_CUTOUT: '00000000-0000-4000-8000-000000001145',
  DL12_IP: '00000000-0000-4000-8000-000000001146',
  FACILITY_AREA: '00000000-0000-4000-8000-000000001147',
  MONTHLY_OUTPUT: '00000000-0000-4000-8000-000000001148',
  ONTIME_RATE: '00000000-0000-4000-8000-000000001149',
  CERT_ENEC: '00000000-0000-4000-8000-000000001150',
  CERT_CE_LVD: '00000000-0000-4000-8000-000000001151',
  CERT_ROHS: '00000000-0000-4000-8000-000000001152',
  CERT_ISO9001: '00000000-0000-4000-8000-000000001153',
} as const)

export const T01_PAGE_SPECS: readonly T01PageSpec[] = Object.freeze([
  Object.freeze({
    role: 'Home',
    kind: 'home',
    pageId: T01_PAGE_IDS.HOME,
    pageType: 'HOME',
    route: '/',
    figmaNodeId: '112:256',
    mobileFigmaNodeIds: Object.freeze({ en: '312:127607', 'zh-CN': '312:131100', 'zh-TW': '312:131602' }),
    titles: Object.freeze({
      en: 'Architectural & Commercial LED Lighting',
      'zh-CN': '建筑与商业工程 LED 照明制造',
      'zh-TW': '建築與商業工程 LED 照明製造',
    }),
    headings: Object.freeze({
      en: 'Precision Commercial LED Luminaires Built for Global Projects',
      'zh-CN': '面向全球商业工程的高光效 LED 照明方案',
      'zh-TW': '面向全球商業工程的高光效 LED 照明方案',
    }),
  }),
  Object.freeze({
    role: 'Collection',
    kind: 'products',
    pageId: T01_PAGE_IDS.COLLECTION,
    pageType: 'CUSTOM',
    route: '/products',
    figmaNodeId: '112:581',
    mobileFigmaNodeIds: Object.freeze({ en: '312:127644', 'zh-CN': '312:131137', 'zh-TW': '312:131639' }),
    titles: Object.freeze({
      en: 'Commercial Luminaire Collection',
      'zh-CN': '商业照明产品列表',
      'zh-TW': '商業照明產品列表',
    }),
    headings: Object.freeze({
      en: 'Commercial LED Downlight and Linear Collection',
      'zh-CN': '商用 LED 筒灯与线性照明系列',
      'zh-TW': '商用 LED 崁燈與線性照明系列',
    }),
  }),
  Object.freeze({
    role: 'Model',
    kind: 'product',
    pageId: T01_PAGE_IDS.MODEL,
    pageType: 'CUSTOM',
    route: '/products/dl-12',
    figmaNodeId: '112:764',
    mobileFigmaNodeIds: Object.freeze({ en: '312:127689', 'zh-CN': '312:131182', 'zh-TW': '312:131684' }),
    titles: Object.freeze({
      en: '12W LED Downlight DL-12',
      'zh-CN': '12W LED 筒灯 DL-12',
      'zh-TW': '12W LED 崁燈 DL-12',
    }),
    headings: Object.freeze({
      en: '12W LED Downlight DL-12',
      'zh-CN': '12W LED 筒灯 DL-12',
      'zh-TW': '12W LED 崁燈 DL-12',
    }),
  }),
  Object.freeze({
    role: 'About',
    kind: 'factory',
    pageId: T01_PAGE_IDS.ABOUT,
    pageType: 'ABOUT',
    route: '/about',
    figmaNodeId: '112:1138',
    mobileFigmaNodeIds: Object.freeze({ en: '312:127734', 'zh-CN': '312:131227', 'zh-TW': '312:131729' }),
    titles: Object.freeze({
      en: 'About Our Lighting Factory',
      'zh-CN': '照明工厂与公司介绍',
      'zh-TW': '照明工廠與公司介紹',
    }),
    headings: Object.freeze({
      en: 'In-House Die-Casting, SMT Assembly and Photometric Lab',
      'zh-CN': '自有压铸、贴片产线与光学实验室',
      'zh-TW': '自有壓鑄、貼片產線與光學實驗室',
    }),
  }),
  Object.freeze({
    role: 'Customization',
    kind: 'oem',
    pageId: T01_PAGE_IDS.CUSTOMIZATION,
    pageType: 'OEM',
    route: '/customization',
    figmaNodeId: '112:1322',
    mobileFigmaNodeIds: Object.freeze({ en: '312:127775', 'zh-CN': '312:131268', 'zh-TW': '312:131770' }),
    titles: Object.freeze({
      en: 'OEM & ODM Luminaire Customization',
      'zh-CN': 'OEM 与 ODM 照明定制工程',
      'zh-TW': 'OEM 與 ODM 照明客製工程',
    }),
    headings: Object.freeze({
      en: 'OEM and ODM Optical, Driver and Housing Customization',
      'zh-CN': 'OEM / ODM 配光、驱动与外观定制方案',
      'zh-TW': 'OEM / ODM 配光、驅動與外觀客製方案',
    }),
  }),
  Object.freeze({
    role: 'Evidence',
    kind: 'certifications',
    pageId: T01_PAGE_IDS.EVIDENCE,
    pageType: 'FACTORY',
    route: '/evidence',
    figmaNodeId: '112:1570',
    mobileFigmaNodeIds: Object.freeze({ en: '312:127814', 'zh-CN': '312:131307', 'zh-TW': '312:131809' }),
    titles: Object.freeze({
      en: 'Certifications & Quality Evidence',
      'zh-CN': '认证与检测证据',
      'zh-TW': '認證與檢測證據',
    }),
    headings: Object.freeze({
      en: 'Verified ENEC, CE and Photometric Inspection Evidence',
      'zh-CN': '已核验 ENEC、CE 认证与出厂检测证据',
      'zh-TW': '已核驗 ENEC、CE 認證與出廠檢測證據',
    }),
  }),
  Object.freeze({
    role: 'FAQ',
    kind: 'resources',
    pageId: T01_PAGE_IDS.FAQ,
    pageType: 'FAQ',
    route: '/faq',
    figmaNodeId: '112:1784',
    mobileFigmaNodeIds: Object.freeze({ en: '312:127853', 'zh-CN': '312:131346', 'zh-TW': '312:131848' }),
    titles: Object.freeze({
      en: 'FAQ & Photometric Documents',
      'zh-CN': '常见问题与光学技术资料',
      'zh-TW': '常見問題與光學技術資料',
    }),
    headings: Object.freeze({
      en: 'Lighting Trade FAQ and IES Technical Documents',
      'zh-CN': '照明外贸常见问题与 IES 配光技术资料',
      'zh-TW': '照明外貿常見問題與 IES 配光技術資料',
    }),
  }),
  Object.freeze({
    role: 'Contact',
    kind: 'contact',
    pageId: T01_PAGE_IDS.CONTACT,
    pageType: 'CONTACT',
    route: '/contact',
    figmaNodeId: '112:1964',
    mobileFigmaNodeIds: Object.freeze({ en: '312:127893', 'zh-CN': '312:131386', 'zh-TW': '312:131888' }),
    titles: Object.freeze({
      en: 'Contact Lighting Export Team',
      'zh-CN': '联系照明外贸工程团队',
      'zh-TW': '聯絡照明外貿工程團隊',
    }),
    headings: Object.freeze({
      en: 'Request Quotation and Engineering Support',
      'zh-CN': '提交照明项目询盘与样品申请',
      'zh-TW': '送出照明專案詢價與樣品申請',
    }),
  }),
])

type T01RawBlock = readonly [figma: string, figmaStyle: string, blockType: string | null]

function t01Page(kind: SitePageKind, figmaNodeId: string, blocks: readonly T01RawBlock[]): SitePageTemplate {
  return Object.freeze({
    kind,
    figmaNodeId,
    blocks: Object.freeze(blocks.map(([figma, figmaStyle, blockType]) => Object.freeze({ figma, figmaStyle, blockType }))),
  })
}

const T01_PAGES: readonly SitePageTemplate[] = Object.freeze([
  t01Page('home', '112:256', [
    ['Announcement', 'Notice', 'Announcement'],
    ['Header', 'Classic', 'Header'],
    ['Hero', 'Full-bleed', 'Hero'],
    ['Showcase', 'Logo Marquee', 'Showcase'],
    ['Trust', 'Stats Band', 'FactoryStats'],
    ['Categories', 'Tiles', 'CategoryGrid'],
    ['Products', 'Grid', 'ProductGrid'],
    ['Features', 'Cards', 'FeatureStrip'],
    ['Video', 'Feature', 'Video'],
    ['Showcase', 'Event Countdown', 'Showcase'],
    ['Trust', 'Certificates', 'CertificateWall'],
    ['Blog', 'Card Grid', 'ArticleList'],
    ['Global Trade', 'Export Map', 'GlobalTrade'],
    ['Inquiry', 'CTA Banner', 'CtaBanner'],
    ['Subscribe', 'Inline', 'Subscribe'],
    ['Footer', 'Columns', 'Footer'],
  ]),
  t01Page('products', '112:581', [
    ['Header', 'Classic', 'Header'],
    ['Page Header', 'Simple', 'PageHeader'],
    ['Categories', 'Icon List', 'CategoryGrid'],
    ['Catalog', 'Filter Sidebar', 'Catalog'],
    ['Catalog', 'Pagination', 'Catalog'],
    ['Compare', 'Us vs Others', 'ComparisonTable'],
    ['Downloads', 'Gated', 'DownloadList'],
    ['Inquiry', 'Bar', 'InquiryBar'],
    ['Footer', 'Columns', 'Footer'],
  ]),
  t01Page('product', '112:764', [
    ['Header', 'Classic', 'Header'],
    ['Purchase', 'Buy Box', 'Purchase'],
    ['Specs', 'Table', 'SpecTable'],
    ['Purchase', 'Trade Terms', 'Purchase'],
    ['Video', 'Gallery', 'Video'],
    ['Downloads', 'List', 'DownloadList'],
    ['Products', 'Spec Cards', 'ProductGrid'],
    ['Social', 'Share Bar', 'ShareBar'],
    ['Catalog', 'Buyer Reviews', 'Catalog'],
    ['FAQ', 'Accordion', 'Faq'],
    ['Inquiry · model request', 'Split Form', 'InquiryForm'],
    ['Footer', 'Columns', 'Footer'],
  ]),
  t01Page('factory', '112:1138', [
    ['Header', 'Classic', 'Header'],
    ['Page Header', 'Facts', 'PageHeader'],
    ['Content', 'Image Text', 'AboutStory'],
    ['Stats', 'Row', 'FactoryStats'],
    ['Gallery', 'Grid', 'FactoryGallery'],
    ['Global Trade', 'Factory Tour', 'GlobalTrade'],
    ['Process', 'Cards', 'OemProcess'],
    ['Global Trade', 'Quality Control', 'GlobalTrade'],
    ['Team', 'Grid', 'TeamGrid'],
    ['Trust', 'Timeline', 'CompanyTimeline'],
    ['Cases', 'Regions', 'CaseStudies'],
    ['Inquiry', 'CTA Banner', 'CtaBanner'],
    ['Footer', 'Columns', 'Footer'],
  ]),
  t01Page('oem', '112:1322', [
    ['Header', 'Classic', 'Header'],
    ['Page Header', 'Facts', 'PageHeader'],
    ['Pricing', 'Service Tiers', 'Pricing'],
    ['Global Trade', 'OEM Configurator', 'GlobalTrade'],
    ['Process', 'Numbered', 'OemProcess'],
    ['Compare', 'Us vs Others', 'ComparisonTable'],
    ['Gallery', 'Before After', 'FactoryGallery'],
    ['Pricing', 'Sample Offer', 'Pricing'],
    ['Global Trade', 'Packaging & Shipping', 'GlobalTrade'],
    ['FAQ', 'Two Column', 'Faq'],
    ['Consult', 'Sample Request', 'Consult'],
    ['Inquiry', 'RFQ Steps', 'InquiryForm'],
    ['Footer', 'Columns', 'Footer'],
  ]),
  t01Page('certifications', '112:1570', [
    ['Header', 'Classic', 'Header'],
    ['Page Header', 'Simple', 'PageHeader'],
    ['Trust', 'Certificates', 'CertificateWall'],
    ['Global Trade', 'Certificate Verify', 'GlobalTrade'],
    ['Stats', 'Row', 'FactoryStats'],
    ['Process', 'Cards', 'OemProcess'],
    ['Downloads', 'List', 'DownloadList'],
    ['Content', 'Callout', 'RichText'],
    ['Global Trade', 'Warranty & Support', 'GlobalTrade'],
    ['Inquiry', 'Contact Cards', 'ContactForm'],
    ['Footer', 'Columns', 'Footer'],
  ]),
  t01Page('resources', '112:1784', [
    ['Header', 'Classic', 'Header'],
    ['Page Header', 'Simple', 'PageHeader'],
    ['FAQ', 'Categories', 'Faq'],
    ['Downloads', 'Cards', 'DownloadList'],
    ['Blog', 'List', 'ArticleList'],
    ['Events', 'Next Up', 'TradeShows'],
    ['Subscribe', 'Card', 'Subscribe'],
    ['Global Trade', 'Distributor Program', 'GlobalTrade'],
    ['Footer', 'Columns', 'Footer'],
  ]),
  t01Page('contact', '112:1964', [
    ['Header', 'Classic', 'Header'],
    ['Page Header', 'Simple', 'PageHeader'],
    ['Inquiry', 'Contact Cards', 'ContactForm'],
    ['Inquiry · model request', 'Split Form', 'InquiryForm'],
    ['Consult', 'Book a Call', 'Consult'],
    ['Consult', 'Regional Sales', 'Consult'],
    ['Location', 'Map Card', 'StaticMap'],
    ['Team', 'Sales Contacts', 'TeamGrid'],
    ['Social', 'Follow Bar', 'SocialFollow'],
    ['Chat', 'Launchers', null],
    ['Consult', 'Callback', 'Consult'],
    ['Footer', 'Columns', 'Footer'],
  ]),
])

export const T01_LIGHTING_TEMPLATE: BuiltinSiteTemplate = Object.freeze({
  id: T01_TEMPLATE_ID,
  industry: 'lighting',
  name: Object.freeze({ 'zh-CN': '灯饰照明', en: 'Lighting' }),
  figmaThemeMode: 'Studio',
  figmaLabelNodeId: '112:255',
  themeId: T01_THEME_ID,
  pages: T01_PAGES,
})

export interface BuildT01ModelInquiryHrefOptions {
  readonly baseUrl?: string
  readonly locale?: T01BuyerLocale
  readonly defaultLocale?: T01BuyerLocale
  readonly model?: string
  readonly contactRoute?: string
}

export function buildT01ModelInquiryHref(options: BuildT01ModelInquiryHrefOptions = {}): string {
  const baseUrl = (options.baseUrl ?? T01_DEFAULT_BASE_URL).trim().replace(/\/+$/, '')
  const locale = options.locale ?? 'en'
  const defaultLocale = options.defaultLocale ?? 'en'
  const model = (options.model ?? T01_FLAGSHIP_MODEL).trim() || T01_FLAGSHIP_MODEL
  const rawContactRoute = options.contactRoute ?? '/contact'
  const cleanRoute = rawContactRoute.startsWith('/') ? rawContactRoute : `/${rawContactRoute}`
  const localizedPath = locale === defaultLocale ? cleanRoute : cleanRoute === '/' ? `/${locale}` : `/${locale}${cleanRoute}`
  return `${baseUrl}${localizedPath}?model=${encodeURIComponent(model)}#inquiry`
}

export function buildT01ConfirmedFacts(): ReadonlyMap<string, FactRecord> {
  const numberFact = (id: string, subjectType: FactRecord['subjectType'], attributeKey: string, n: number, unit?: string): FactRecord => ({
    id,
    subjectType,
    subjectId: null,
    attributeKey,
    value: unit ? { t: 'number', n, unit } : { t: 'number', n },
    status: 'CONFIRMED',
    riskLevel: 'LOW',
    validUntil: null,
  })
  const rangeFact = (id: string, subjectType: FactRecord['subjectType'], attributeKey: string, min: number, unit?: string): FactRecord => ({
    id,
    subjectType,
    subjectId: null,
    attributeKey,
    value: unit ? { t: 'range', min, unit } : { t: 'range', min },
    status: 'CONFIRMED',
    riskLevel: 'LOW',
    validUntil: null,
  })
  const textFact = (id: string, subjectType: FactRecord['subjectType'], attributeKey: string, text: string, validUntil: string | null = null): FactRecord => ({
    id,
    subjectType,
    subjectId: null,
    attributeKey,
    value: { t: 'text', text },
    status: 'CONFIRMED',
    riskLevel: 'LOW',
    validUntil,
  })

  return new Map<string, FactRecord>([
    [T01_FACT_IDS.DL12_POWER, numberFact(T01_FACT_IDS.DL12_POWER, 'PRODUCT', 'rated_power_w', 12, 'W')],
    [T01_FACT_IDS.DL12_FLUX, numberFact(T01_FACT_IDS.DL12_FLUX, 'PRODUCT', 'luminous_flux_lm', 1320, 'lm')],
    [T01_FACT_IDS.DL12_EFFICACY, numberFact(T01_FACT_IDS.DL12_EFFICACY, 'PRODUCT', 'luminous_efficacy', 110, 'lm/W')],
    [T01_FACT_IDS.DL12_CRI, rangeFact(T01_FACT_IDS.DL12_CRI, 'PRODUCT', 'cri_ra', 90, 'Ra')],
    [T01_FACT_IDS.DL12_CUTOUT, numberFact(T01_FACT_IDS.DL12_CUTOUT, 'PRODUCT', 'cutout_diameter_mm', 120, 'mm')],
    [T01_FACT_IDS.DL12_IP, textFact(T01_FACT_IDS.DL12_IP, 'PRODUCT', 'ingress_protection', 'IP44')],
    [T01_FACT_IDS.FACILITY_AREA, numberFact(T01_FACT_IDS.FACILITY_AREA, 'FACTORY', 'facility_area_m2', 18000, 'm²')],
    [T01_FACT_IDS.MONTHLY_OUTPUT, numberFact(T01_FACT_IDS.MONTHLY_OUTPUT, 'FACTORY', 'monthly_capacity_pcs', 150000, 'pcs')],
    [T01_FACT_IDS.ONTIME_RATE, numberFact(T01_FACT_IDS.ONTIME_RATE, 'FACTORY', 'ontime_dispatch_pct', 98.6, '%')],
    [T01_FACT_IDS.CERT_ENEC, textFact(T01_FACT_IDS.CERT_ENEC, 'CERTIFICATE', 'cert_enec', 'ENEC · ENEC-2026-DL12-04921', '2028-12-31')],
    [T01_FACT_IDS.CERT_CE_LVD, textFact(T01_FACT_IDS.CERT_CE_LVD, 'CERTIFICATE', 'cert_ce_lvd', 'CE-LVD · CE-2026-DL12-88310', '2028-12-31')],
    [T01_FACT_IDS.CERT_ROHS, textFact(T01_FACT_IDS.CERT_ROHS, 'CERTIFICATE', 'cert_rohs', 'RoHS · ROHS-2026-DL12-77105', '2028-12-31')],
    [T01_FACT_IDS.CERT_ISO9001, textFact(T01_FACT_IDS.CERT_ISO9001, 'CERTIFICATE', 'cert_iso9001', 'ISO 9001:2015 · CN26-09142', '2028-12-31')],
  ])
}

export function buildT01Assets(): ReadonlyMap<string, RenderAssetMeta> {
  const mk = (id: string, publicPath: string, width: number, height: number, altText: string, hexChar: string): RenderAssetMeta => ({
    id,
    publicPath,
    width,
    height,
    altText,
    contentSha256: hexChar.repeat(64),
  })
  return new Map<string, RenderAssetMeta>([
    [T01_ASSET_IDS.BRAND_LOGO, mk(T01_ASSET_IDS.BRAND_LOGO, '/media/t01-northlight-logo.svg', 160, 40, 'Northlight Architectural Lighting', '1')],
    [
      T01_ASSET_IDS.HERO_ARCHITECTURAL,
      mk(T01_ASSET_IDS.HERO_ARCHITECTURAL, '/media/t01-hero-downlight.webp', 1440, 810, 'Commercial ceiling downlight installation', '2'),
    ],
    [T01_ASSET_IDS.DL12_FRONT, mk(T01_ASSET_IDS.DL12_FRONT, '/media/dl-12-front.webp', 960, 960, '12W LED Downlight DL-12 front view', '3')],
    [T01_ASSET_IDS.DL12_ANGLE, mk(T01_ASSET_IDS.DL12_ANGLE, '/media/dl-12-angle.webp', 960, 960, 'DL-12 downlight angled view', '4')],
    [T01_ASSET_IDS.DL12_INSTALLED, mk(T01_ASSET_IDS.DL12_INSTALLED, '/media/dl-12-installed.webp', 960, 720, 'DL-12 downlight installed in ceiling', '5')],
    [T01_ASSET_IDS.DL12_CUTOUT, mk(T01_ASSET_IDS.DL12_CUTOUT, '/media/dl-12-cutout.webp', 960, 720, 'DL-12 cutout dimension drawing', '6')],
    [T01_ASSET_IDS.FACTORY_SMT, mk(T01_ASSET_IDS.FACTORY_SMT, '/media/t01-factory-smt.webp', 1200, 800, 'Automated LED SMT assembly workshop', '7')],
    [
      T01_ASSET_IDS.FACTORY_PHOTOMETRY,
      mk(T01_ASSET_IDS.FACTORY_PHOTOMETRY, '/media/t01-factory-photometry.webp', 1200, 800, 'Darkroom goniophotometer testing lab', '8'),
    ],
  ])
}

interface T01LocaleCopy {
  readonly crumbHome: string
  readonly navLabels: Readonly<Record<T01PageRole, string>>
  readonly inquiryCta: string
  readonly footerCols: readonly [
    { readonly title: string; readonly collection: string; readonly model: string; readonly customization: string },
    { readonly title: string; readonly about: string; readonly evidence: string; readonly faq: string },
    { readonly title: string; readonly contact: string; readonly home: string },
  ]
  readonly copyright: string
  readonly seoTitleTpl: string
  readonly seoDefaultDesc: string
  readonly home: {
    readonly description: string
    readonly announcement: string
    readonly announcementCta: string
    readonly eyebrow: string
    readonly subheadline: string
    readonly heroImgAlt: string
    readonly primaryCta: string
    readonly secondaryCta: string
    readonly features: readonly [
      { readonly title: string; readonly text: string },
      { readonly title: string; readonly text: string },
      { readonly title: string; readonly text: string },
    ]
    readonly statsTitle: string
    readonly statArea: string
    readonly statCapacity: string
    readonly statOntime: string
    readonly catTitle: string
    readonly cats: readonly [
      { readonly name: string; readonly summary: string; readonly alt: string },
      { readonly name: string; readonly summary: string; readonly alt: string },
      { readonly name: string; readonly summary: string; readonly alt: string },
    ]
    readonly ctaHeadline: string
    readonly ctaText: string
    readonly ctaLabel: string
  }
  readonly collection: {
    readonly description: string
    readonly intro: string
    readonly catTitle: string
    readonly matrixTitle: string
    readonly matrixHeaders: readonly [string, string, string, string, string]
    readonly matrixRows: readonly [
      readonly [string, string, string, string, string],
      readonly [string, string, string, string, string],
      readonly [string, string, string, string, string],
    ]
    readonly dlTitle: string
    readonly dlCatalog: string
    readonly dlPhotometry: string
    readonly ctaHeadline: string
    readonly ctaText: string
    readonly ctaLabel: string
  }
  readonly model: {
    readonly description: string
    readonly intro: string
    readonly buyTitle: string
    readonly buySubtitle: string
    readonly moq: string
    readonly leadTime: string
    readonly optCct: string
    readonly optBeam: string
    readonly optDimming: string
    readonly safetyNote: string
    readonly inquireDl12Cta: string
    readonly jumpFormCta: string
    readonly galleryTitle: string
    readonly galleryAlts: readonly [string, string, string, string]
    readonly specTitle: string
    readonly specLabels: readonly [string, string, string, string, string, string]
    readonly dlTitle: string
    readonly dlIes: string
    readonly dlSpec: string
    readonly faqTitle: string
    readonly faqs: readonly [{ readonly q: string; readonly a: string }, { readonly q: string; readonly a: string }]
    readonly formTitle: string
    readonly formIntro: string
    readonly formSubmit: string
    readonly formSuccess: string
    readonly formConsent: string
  }
  readonly about: {
    readonly description: string
    readonly intro: string
    readonly storyTitle: string
    readonly storySummary: string
    readonly storyParagraphs: readonly [string, string]
    readonly galleryTitle: string
    readonly galleryCaptions: readonly [string, string]
    readonly timelineTitle: string
    readonly milestones: readonly [
      { readonly year: string; readonly headline: string; readonly detail: string },
      { readonly year: string; readonly headline: string; readonly detail: string },
      { readonly year: string; readonly headline: string; readonly detail: string },
    ]
    readonly ctaHeadline: string
    readonly ctaText: string
    readonly ctaLabel: string
  }
  readonly customization: {
    readonly description: string
    readonly intro: string
    readonly processTitle: string
    readonly steps: readonly [
      { readonly title: string; readonly description: string; readonly leadTime: string },
      { readonly title: string; readonly description: string; readonly leadTime: string },
      { readonly title: string; readonly description: string; readonly leadTime: string },
      { readonly title: string; readonly description: string; readonly leadTime: string },
    ]
    readonly matrixTitle: string
    readonly matrixHeaders: readonly [string, string, string]
    readonly matrixRows: readonly [readonly [string, string, string], readonly [string, string, string], readonly [string, string, string]]
    readonly faqTitle: string
    readonly faqs: readonly [{ readonly q: string; readonly a: string }, { readonly q: string; readonly a: string }]
    readonly ctaHeadline: string
    readonly ctaText: string
    readonly ctaLabel: string
  }
  readonly evidence: {
    readonly description: string
    readonly intro: string
    readonly certWallTitle: string
    readonly qcTitle: string
    readonly qcIntro: string
    readonly qcCheckpoints: readonly [
      { readonly title: string; readonly detail: string },
      { readonly title: string; readonly detail: string },
      { readonly title: string; readonly detail: string },
      { readonly title: string; readonly detail: string },
    ]
    readonly dlTitle: string
    readonly dlEnec: string
    readonly dlLvd: string
    readonly ctaHeadline: string
    readonly ctaText: string
    readonly ctaLabel: string
  }
  readonly faq: {
    readonly description: string
    readonly intro: string
    readonly faqTitle: string
    readonly faqs: readonly [
      { readonly q: string; readonly a: string },
      { readonly q: string; readonly a: string },
      { readonly q: string; readonly a: string },
      { readonly q: string; readonly a: string },
    ]
    readonly dlTitle: string
    readonly dlGuide: string
    readonly dlIesPack: string
    readonly showsTitle: string
    readonly shows: readonly [
      { readonly name: string; readonly city: string; readonly dateRange: string },
      { readonly name: string; readonly city: string; readonly dateRange: string },
    ]
    readonly ctaHeadline: string
    readonly ctaText: string
    readonly ctaLabel: string
  }
  readonly contact: {
    readonly description: string
    readonly intro: string
    readonly formTitle: string
    readonly formIntro: string
    readonly formSubmit: string
    readonly formSuccess: string
    readonly formConsent: string
    readonly teamTitle: string
    readonly desks: readonly [
      { readonly name: string; readonly role: string; readonly bio: string },
      { readonly name: string; readonly role: string; readonly bio: string },
      { readonly name: string; readonly role: string; readonly bio: string },
    ]
    readonly mapTitle: string
    readonly mapAddress: string
  }
  readonly compliance: {
    readonly privacyTitle: string
    readonly privacyDisclaimer: string
    readonly privacyBody: string
    readonly termsTitle: string
    readonly termsDisclaimer: string
    readonly termsBody: string
    readonly notFoundTitle: string
    readonly notFoundText: string
    readonly notFoundCta: string
  }
}

const COPY_BY_LOCALE: Readonly<Record<T01BuyerLocale, T01LocaleCopy>> = {
  en: {
    crumbHome: 'Home',
    navLabels: {
      Home: 'Home',
      Collection: 'Collection',
      Model: 'Model DL-12',
      About: 'About',
      Customization: 'Customization',
      Evidence: 'Evidence',
      FAQ: 'FAQ',
      Contact: 'Contact',
    },
    inquiryCta: 'Inquire DL-12',
    footerCols: [
      { title: 'Luminaires', collection: 'All Luminaires', model: 'DL-12 Downlight', customization: 'OEM & ODM' },
      { title: 'Factory & Proof', about: 'About Factory', evidence: 'Quality Evidence', faq: 'FAQ & IES Files' },
      { title: 'Trade Desk', contact: 'Project Quotation', home: 'Overview' },
    ],
    copyright: 'Northlight Architectural Lighting Co., Ltd. All rights reserved.',
    seoTitleTpl: '%s · Northlight Architectural Lighting',
    seoDefaultDesc: 'Commercial LED downlight and linear luminaire manufacturer with ENEC, CE and IES photometric verification.',
    home: {
      description: 'Architectural LED downlights and linear luminaires manufactured with verified photometry for global B2B projects.',
      announcement: 'Flagship 12W LED Downlight DL-12 with ENEC & CE certificates and 5-day engineering samples.',
      announcementCta: 'Inspect DL-12',
      eyebrow: 'T01 Architectural Lighting Manufacturer',
      subheadline: 'Die-cast aluminum thermal management, flicker-free DALI-2 / TRIAC drivers, and verified IES files for commercial ceilings.',
      heroImgAlt: 'Recessed architectural LED downlights installed in a commercial lobby',
      primaryCta: 'Inquire about DL-12',
      secondaryCta: 'View DL-12 Specs',
      features: [
        { title: 'Low-Glare UGR<19 Optics', text: 'Faceted and matte reflectors engineered for hospitality, office, and retail visual comfort.' },
        { title: 'Certified External Drivers', text: 'ENEC and CE-LVD compliant flicker-free drivers supporting DALI-2, 0-10V, and phase-cut dimming.' },
        { title: '5-Day Sample Dispatch', text: 'Pre-stocked DL-12 optical modules and CCT bins ready for project mockup validation.' },
      ],
      statsTitle: 'Verified Lighting Production Capacity',
      statArea: 'Manufacturing Floor',
      statCapacity: 'Monthly Luminaire Output',
      statOntime: 'On-Schedule Shipment Rate',
      catTitle: 'Core Commercial Lighting Families',
      cats: [
        { name: 'Architectural Downlights', summary: 'DL-12 recessed anti-glare series from 8W to 24W.', alt: '12W LED Downlight DL-12 front view' },
        { name: 'Linear & Track Systems', summary: 'Modular extruded aluminum luminaires for galleries and offices.', alt: 'DL-12 downlight angled view' },
        {
          name: 'Cleanroom & Panel Troffers',
          summary: 'IP44 sealed backlit panels with uniform micro-prismatic diffusers.',
          alt: 'DL-12 downlight installed in ceiling',
        },
      ],
      ctaHeadline: 'Need IES files or tiered FOB pricing for model DL-12?',
      ctaText: 'Send your ceiling cut-out schedule, target CCT, and regional driver standard to receive a quotation within one business day.',
      ctaLabel: 'Request DL-12 Quote',
    },
    collection: {
      description: 'Browse architectural LED downlights, track luminaires, and recessed commercial fixtures with verified efficacy.',
      intro: 'Compare recessed downlight families by wattage, cut-out diameter, beam angle, and dimming protocol.',
      catTitle: 'Product Series',
      matrixTitle: 'Recessed Downlight Family Matrix',
      matrixHeaders: ['Model', 'Rated Power', 'Luminous Flux', 'Cut-out Size', 'Dimming Options'],
      matrixRows: [
        ['DL-12', '12 W', '1,320 lm (110 lm/W)', '120 mm', 'On-Off / TRIAC / 0-10V / DALI-2'],
        ['DL-18', '18 W', '1,980 lm (110 lm/W)', '150 mm', 'On-Off / 0-10V / DALI-2'],
        ['DL-24', '24 W', '2,640 lm (110 lm/W)', '175 mm', '0-10V / DALI-2 / Emergency'],
      ],
      dlTitle: 'Series Catalogs & Photometric Packages',
      dlCatalog: 'Architectural Downlight Master Catalog 2026',
      dlPhotometry: 'DL-12 EULUMDAT & IES Photometric Bundle',
      ctaHeadline: 'Evaluating flagship model DL-12 for an upcoming tender?',
      ctaText: 'Jump directly to our model inquiry form with DL-12 pre-tagged for engineering review.',
      ctaLabel: 'Inquire Model DL-12',
    },
    model: {
      description: 'Technical specifications, IES files, dimming configurations, and direct factory quotation for 12W LED Downlight DL-12.',
      intro: 'Deep-recessed die-cast aluminum architectural downlight delivering 1,320 lm at 110 lm/W with CRI Ra >= 90 and IP44 ceiling ingress protection.',
      buyTitle: 'DL-12 Project Sample & Bulk Order Specification',
      buySubtitle: 'Select correlated color temperature, reflector beam angle, and driver protocol before submitting your DL-12 RFQ.',
      moq: '100 pcs',
      leadTime: 'Lead time: 5 business days sample / 18 business days bulk',
      optCct: 'Color Temperature (CCT)',
      optBeam: 'Beam Angle',
      optDimming: 'Driver & Dimming',
      safetyNote: 'Quotations and proforma invoices are confirmed in writing before any hosted milestone payment.',
      inquireDl12Cta: 'Inquire DL-12 on Contact Desk',
      jumpFormCta: 'Send DL-12 RFQ Below',
      galleryTitle: 'DL-12 Optical, Ceiling & Cut-out Views',
      galleryAlts: [
        '12W LED Downlight DL-12 front view',
        'DL-12 downlight angled heatsink profile',
        'DL-12 downlight installed in commercial ceiling',
        'DL-12 120mm ceiling cut-out dimension drawing',
      ],
      specTitle: 'Confirmed Technical Specifications (Model DL-12)',
      specLabels: ['Rated Power', 'Luminous Flux', 'Luminous Efficacy', 'Color Rendering Index', 'Ceiling Cut-out Diameter', 'Front Ingress Protection'],
      dlTitle: 'DL-12 Engineering Downloads',
      dlIes: 'DL-12 Photometric Curve (24° / 36° / 60°)',
      dlSpec: 'DL-12 Cut-out & Wiring Specification Sheet',
      faqTitle: 'DL-12 Engineering Q&A',
      faqs: [
        {
          q: 'Which DALI-2 and emergency conversion kits pair with DL-12?',
          a: 'DL-12 ships with plug-in connectors compatible with ENEC certified DALI-2 drivers and 3-hour LiFePO4 emergency packs.',
        },
        {
          q: 'Can DL-12 be ordered with custom bezel finishes or pre-wired plugs?',
          a: 'Yes. Matte white, matte black, and brushed champagne trims plus GST18i3 or Wieland fast connectors are available from 200 pcs.',
        },
      ],
      formTitle: 'Inquire about DL-12',
      formIntro: 'Model reference DL-12 is attached to this inquiry. Share required wattage, CCT, dimming protocol, and target quantity.',
      formSubmit: 'Send DL-12 Inquiry',
      formSuccess: 'Your DL-12 inquiry has been recorded. Our lighting engineer will reply within one business day.',
      formConsent: 'I agree to the processing of my business contact details to respond to this DL-12 inquiry.',
    },
    about: {
      description: 'Inside our 18,000 m² lighting manufacturing facility: CNC die-casting, high-speed SMT lines, and darkroom goniophotometer lab.',
      intro: 'Vertical integration across thermal housing tooling, LED board assembly, and 100% burn-in aging ensures batch-to-batch chromatic consistency.',
      storyTitle: 'Built for Commercial Specification Consistencies',
      storySummary: 'Every luminaire batch undergoes SDCM <= 3 color-bin verification, hi-pot safety testing, and photometric distribution auditing.',
      storyParagraphs: [
        'Founded in Zhongshan lighting industrial zone, our engineering team serves electrical wholesalers, lighting designers, and OEM brands across Europe, Asia-Pacific, and the Middle East.',
        'By keeping CNC heatsink machining, powder coating, and darkroom IES measurement under one roof, we compress custom optical prototyping from weeks to five working days.',
      ],
      galleryTitle: 'Workshop & Photometric Laboratory',
      galleryCaptions: ['Automated LED SMT placement and reflow line', 'Darkroom goniophotometer & 2-meter integrating sphere lab'],
      timelineTitle: 'Manufacturing Milestones',
      milestones: [
        {
          year: '2015',
          headline: 'Die-Casting & Thermal Tooling Workshop',
          detail: 'Commissioned precision aluminum heatsink tooling for commercial downlights.',
        },
        {
          year: '2020',
          headline: 'Darkroom Goniophotometer Accreditation',
          detail: 'Added in-house IES & EULUMDAT optical measurement for every luminaire SKU.',
        },
        {
          year: '2025',
          headline: 'DALI-2 & Smart Architectural Series',
          detail: 'Launched flagship DL-12 low-glare downlight series with ENEC certified drivers.',
        },
      ],
      ctaHeadline: 'Schedule a factory audit or request DL-12 benchmark samples',
      ctaText: 'Connect with our export engineering team to review production schedules and QC checkpoints.',
      ctaLabel: 'Contact Factory Desk',
    },
    customization: {
      description: 'OEM and ODM commercial lighting customization: custom optics, CCT tuning, DALI-2 drivers, laser etching, and private-label boxes.',
      intro: 'Tailor flagship model DL-12 or develop bespoke architectural luminaires matched to your regional electrical codes.',
      processTitle: '4-Step OEM / ODM Engineering Workflow',
      steps: [
        {
          title: 'Optical & Thermal Brief',
          description: 'Confirm cut-out dimensions, UGR target, SDCM bin, and ambient ceiling temperature.',
          leadTime: '1–2 days',
        },
        { title: 'Driver & Dimming Matching', description: 'Pair ENEC / CE certified TRIAC, 0-10V, DALI-2, or Casambi wireless drivers.', leadTime: '2 days' },
        { title: '5-Day Golden Sample', description: 'Assemble engineering samples with integrating sphere report and IES file.', leadTime: '5 days' },
        {
          title: 'Private Label & Pilot Run',
          description: 'Laser-etch nameplate, print barcode cartons, and execute 4-hour full-load aging.',
          leadTime: '15–20 days',
        },
      ],
      matrixTitle: 'DL-12 Customization Scope & MOQ',
      matrixHeaders: ['Customization Scope', 'Minimum Order Quantity', 'Standard Lead Time'],
      matrixRows: [
        ['Laser-etched logo & custom outer carton', '100 pcs', '15 business days'],
        ['Custom RAL trim finish & reflector coat', '300 pcs', '20 business days'],
        ['Pre-wired fast connector & emergency kit', '200 pcs', '18 business days'],
      ],
      faqTitle: 'OEM & ODM Frequently Asked Questions',
      faqs: [
        {
          q: 'Do you support neutral packaging for tender contractors?',
          a: 'Yes. Unbranded white boxes with custom SKU barcode labels and multilingual wiring sheets are standard.',
        },
        {
          q: 'Can you co-apply for secondary brand listing on existing certificates?',
          a: 'Yes. Multiple-listing documentation support is available for qualified annual distribution agreements.',
        },
      ],
      ctaHeadline: 'Start your custom DL-12 OEM / ODM brief',
      ctaText: 'Send target wattage, trim color, and driver protocol to receive an engineering feasibility sheet.',
      ctaLabel: 'Submit OEM Inquiry',
    },
    evidence: {
      description: 'Verified ENEC, CE-LVD, RoHS, and ISO 9001 certificates alongside batch burn-in and photometric test procedures.',
      intro: 'All published compliance numbers correspond to confirmed certificates with validity tracking and traceable test reports.',
      certWallTitle: 'Confirmed Compliance Certificates',
      qcTitle: 'Four-Stage Luminaire Quality Control Protocol',
      qcIntro: 'Every production lot passes incoming LED bin verification, electrical safety hi-pot testing, and aging burn-in prior to packing.',
      qcCheckpoints: [
        { title: 'Incoming LED & Driver IQC', detail: 'Verify CRI, chromaticity SDCM <= 3, and driver power factor >= 0.90.' },
        { title: 'Hi-Pot & Ground Continuity', detail: '100% dielectric withstand and insulation resistance check per IEC 60598.' },
        { title: '4-Hour Full-Load Burn-In', detail: 'Automated switching and thermal stabilization test across aging racks.' },
        { title: 'Goniophotometer Batch Audit', detail: 'Sampled lumen output, beam angle, and IES curve verification before release.' },
      ],
      dlTitle: 'Compliance Declarations & Reports',
      dlEnec: 'DL-12 ENEC & IEC 60598 Test Summary',
      dlLvd: 'CE-LVD & EMC Declaration of Conformity',
      ctaHeadline: 'Need full lab reports for customs or project submittal?',
      ctaText: 'Request complete certificate PDFs and batch photometric test sheets referencing model DL-12.',
      ctaLabel: 'Request Compliance Pack',
    },
    faq: {
      description: 'Answers on MOQ, IES photometric files, dimming compatibility, warranty terms, and export trade logistics.',
      intro: 'Technical guidance for lighting specifiers, electrical distributors, and project procurement teams.',
      faqTitle: 'Commercial Lighting Trade & Specification FAQ',
      faqs: [
        {
          q: 'What is the standard MOQ and sample lead time for DL-12?',
          a: 'Trial orders start at 100 pcs per CCT, and pre-configured DL-12 evaluation samples dispatch within 5 business days.',
        },
        {
          q: 'Are IES and LDT files provided for DIALux lighting calculations?',
          a: 'Yes. Validated IES and EULUMDAT (.ldt) files measured in our darkroom goniophotometer are available for every beam angle.',
        },
        {
          q: 'What warranty terms cover commercial LED luminaires?',
          a: 'Our commercial downlight series carries a 5-year written warranty covering LED module lumen maintenance and external drivers.',
        },
        {
          q: 'Which trade terms and export ports do you support?',
          a: 'We quote EXW Zhongshan, FOB Shenzhen / Guangzhou, and CIF major global ports with palletized export cartons.',
        },
      ],
      dlTitle: 'Technical Reference Documents',
      dlGuide: 'DIALux Photometric Import & Cut-out Guide',
      dlIesPack: 'DL-12 Multi-Beam IES Archive',
      showsTitle: 'Upcoming International Lighting Exhibitions',
      shows: [
        { name: 'Hong Kong International Lighting Fair (Autumn Edition)', city: 'Hong Kong CEC · Hall 1', dateRange: 'Oct 27–30, 2027' },
        { name: 'Light + Building Commercial Luminaires Pavilion', city: 'Frankfurt Messe · Hall 3', dateRange: 'Mar 8–13, 2028' },
      ],
      ctaHeadline: 'Have a project schedule not covered above?',
      ctaText: 'Reach our lighting engineers directly with your luminaire schedule or DL-12 specification questions.',
      ctaLabel: 'Ask an Engineer',
    },
    contact: {
      description: 'Contact our lighting export engineers for DL-12 quotations, IES files, OEM customization, and sample orders.',
      intro: 'Submit your project BOQ or model DL-12 requirements below. Our regional lighting engineers respond within one business day.',
      formTitle: 'Send Project & Model DL-12 Inquiry',
      formIntro: 'Specify flagship model DL-12 (or other series), target wattage, CCT, dimming protocol, destination country, and estimated quantity.',
      formSubmit: 'Submit Lighting Inquiry',
      formSuccess: 'Thank you. Your lighting inquiry has been received and routed to our export engineering desk.',
      formConsent: 'I agree to the processing of my business contact details solely to respond to this trade inquiry.',
      teamTitle: 'Regional Lighting Engineering Desks',
      desks: [
        {
          name: 'Europe & UK Specification Desk',
          role: 'ENEC / CE / DALI-2 Projects',
          bio: 'Supports DIALux submittals, ENEC driver matching, and palletized EU shipments.',
        },
        {
          name: 'Asia-Pacific & Middle East Desk',
          role: 'Hospitality & Retail Rollouts',
          bio: 'Handles tropical thermal ratings, CB test reports, and consolidated sea/air freight.',
        },
        {
          name: 'OEM & Private-Label Engineering Desk',
          role: 'Custom Tooling & Packaging',
          bio: 'Coordinates custom trim finishes, pre-wired connectors, and barcode carton artwork.',
        },
      ],
      mapTitle: 'Manufacturing Base & Photometric Lab',
      mapAddress: 'No. 18 Guzhen Lighting Industrial Avenue, Zhongshan, Guangdong',
    },
    compliance: {
      privacyTitle: 'Privacy Policy',
      privacyDisclaimer: 'Standard trade data-processing notice for B2B luminaire inquiries.',
      privacyBody:
        'Business contact details submitted via inquiry forms are processed exclusively to prepare quotations, technical submittals, and sample shipments.',
      termsTitle: 'Commercial Supply Terms',
      termsDisclaimer: 'General B2B export quotation and supply framework.',
      termsBody: 'All technical specifications, lead times, and commercial quotations are subject to written proforma invoice confirmation.',
      notFoundTitle: 'Page Not Found',
      notFoundText: 'The lighting page you requested could not be located. Return to the homepage or inspect model DL-12.',
      notFoundCta: 'Back to Homepage',
    },
  },
  'zh-CN': {
    crumbHome: '首页',
    navLabels: {
      Home: '首页',
      Collection: '产品列表',
      Model: 'DL-12 详情',
      About: '公司介绍',
      Customization: '定制',
      Evidence: '认证与证据',
      FAQ: '问答与资料',
      Contact: '联系',
    },
    inquiryCta: '咨询 DL-12',
    footerCols: [
      { title: '照明产品', collection: '全部灯具系列', model: 'DL-12 筒灯详情', customization: 'OEM / ODM 定制' },
      { title: '工厂与实证', about: '工厂与实验室', evidence: '认证与检测证据', faq: '常见问题与配光文件' },
      { title: '外贸商务', contact: '项目询盘报价', home: '站点首页' },
    ],
    copyright: '诺光建筑照明有限公司 保留所有权利。',
    seoTitleTpl: '%s · 诺光建筑照明',
    seoDefaultDesc: '专注商用 LED 筒灯与线性照明研发制造，具备已核验 ENEC、CE 认证与暗室 IES 配光曲线。',
    home: {
      description: '面向全球商业工程提供高光效防眩 LED 筒灯与线性灯具，出厂配备实测 IES 光度文件。',
      announcement: '旗舰款 12W LED 筒灯 DL-12 已通过 ENEC 与 CE 认证，支持 5 个工作日快速寄样。',
      announcementCta: '查看 DL-12',
      eyebrow: 'T01 商用建筑照明制造商',
      subheadline: '压铸铝高导热散热器、无频闪 DALI-2 / 可控硅调光驱动与实测 IES 配光文件，适配酒店、办公与商业空间。',
      heroImgAlt: '商业大堂吊顶嵌入式防眩 LED 筒灯实景',
      primaryCta: '获取 DL-12 报价',
      secondaryCta: '浏览 DL-12 参数',
      features: [
        { title: 'UGR<19 深防眩光学', text: '精密多刻面与雾面反光杯设计，满足办公、酒店与连锁零售空间的视觉舒适度要求。' },
        { title: '认证外置无频闪驱动', text: '配备符合 ENEC 与 CE-LVD 标准的高功率因数驱动电源，支持 DALI-2、0-10V 及前沿切相调光。' },
        { title: '5 个工作日工程寄样', text: '常备 DL-12 核心色温段与光束角模组，快速响应项目样板间测试。' },
      ],
      statsTitle: '已核验照明制造产能',
      statArea: '厂房与实验室面积',
      statCapacity: '月均灯具产能',
      statOntime: '订单准时交付率',
      catTitle: '核心商业照明产品系列',
      cats: [
        { name: '建筑防眩筒灯系列', summary: '涵盖旗舰 DL-12 在内的 8W–24W 嵌入式防眩筒灯。', alt: '12W LED 筒灯 DL-12 正面视图' },
        { name: '商业线性与导轨灯', summary: '适用于展陈与现代办公空间的模块化挤压铝灯具。', alt: 'DL-12 筒灯侧面散热结构视图' },
        { name: '洁净与微棱镜面板灯', summary: 'IP44 密封防尘结构，均匀低眩光高光效背发光面板。', alt: 'DL-12 筒灯吊顶安装实景' },
      ],
      ctaHeadline: '需要 DL-12 的 IES 配光文件或 FOB 阶梯报价？',
      ctaText: '发送您的天花开孔清单、目标色温与调光协议要求，照明工程师将在 1 个工作日内回复。',
      ctaLabel: '立即咨询 DL-12',
    },
    collection: {
      description: '浏览嵌入式商用 LED 筒灯、线性导轨灯与工程面板灯，按功率、开孔尺寸与调光协议快速选型。',
      intro: '按额定功率、光通量、天花开孔直径与驱动调光方式对比选型。',
      catTitle: '灯具分类导览',
      matrixTitle: '嵌入式筒灯系列选型对比表',
      matrixHeaders: ['型号', '额定功率', '光通量与光效', '开孔尺寸', '调光配置'],
      matrixRows: [
        ['DL-12', '12 W', '1,320 lm (110 lm/W)', '120 mm', '非调光 / 可控硅 / 0-10V / DALI-2'],
        ['DL-18', '18 W', '1,980 lm (110 lm/W)', '150 mm', '非调光 / 0-10V / DALI-2'],
        ['DL-24', '24 W', '2,640 lm (110 lm/W)', '175 mm', '0-10V / DALI-2 / 应急电源'],
      ],
      dlTitle: '产品画册与配光资料包',
      dlCatalog: '2026 商用防眩筒灯工程选型手册',
      dlPhotometry: 'DL-12 全光束角 IES 与 LDT 配光数据包',
      ctaHeadline: '正在为工程招投标评估 DL-12 筒灯？',
      ctaText: '点击下方入口直达携带 DL-12 型号上下文的询盘表单，快速获取规格确认与阶梯报价。',
      ctaLabel: '提交 DL-12 询盘',
    },
    model: {
      description: '12W LED 筒灯 DL-12 已确认光学参数、开孔尺寸图、IES 配光下载与工厂直连询盘报价。',
      intro: '深藏防眩压铸铝商用筒灯，额定功率 12 W，整灯光通量 1,320 lm（110 lm/W），显色指数 Ra ≥ 90，前环 IP44 防护。',
      buyTitle: 'DL-12 工程寄样与批量采购配置',
      buySubtitle: '选择项目所需的色温、反光杯光束角与调光电源规格，直接发起 DL-12 型号询盘。',
      moq: '100 件',
      leadTime: '交期：样品 5 个工作日 / 批量 18 个工作日',
      optCct: '色温选择 (CCT)',
      optBeam: '光束角度',
      optDimming: '驱动与调光方式',
      safetyNote: '所有工程报价与交期均以书面形式发票确认为准，仅通过受托管合规渠道收款。',
      inquireDl12Cta: '带 DL-12 型号去联系页询盘',
      jumpFormCta: '在本页填写 DL-12 询盘',
      galleryTitle: 'DL-12 灯体结构、安装效果与开孔尺寸图',
      galleryAlts: ['12W LED 筒灯 DL-12 正面光学视图', 'DL-12 压铸铝散热器斜视细节', 'DL-12 筒灯商业吊顶安装效果', 'DL-12 120mm 开孔尺寸与高度示意图'],
      specTitle: '已确认技术规格表（型号 DL-12）',
      specLabels: ['额定功率', '整灯光通量', '整灯光效', '显色指数 (CRI)', '天花开孔直径', '防护等级'],
      dlTitle: 'DL-12 工程技术文件下载',
      dlIes: 'DL-12 暗室实测 IES 配光曲线（24° / 36° / 60°）',
      dlSpec: 'DL-12 安装开孔与接线规格书',
      faqTitle: 'DL-12 选型常见问题',
      faqs: [
        {
          q: 'DL-12 支持哪些 DALI-2 驱动与应急照明模块？',
          a: 'DL-12 采用快插端子连接，可匹配已获 ENEC 认证的 DALI-2 恒流驱动及 3 小时磷酸铁锂应急电源包。',
        },
        {
          q: 'DL-12 是否支持定制面环颜色或预装快接插头？',
          a: '支持。200 件起可定制哑光白、哑光黑、香槟金面环，并可预装 GST18i3 或 Wieland 工程快接插头。',
        },
      ],
      formTitle: '获取 DL-12 型号报价',
      formIntro: '当前表单已绑定旗舰型号 DL-12，请补充目标色温、调光协议、目的国及预计采购数量。',
      formSubmit: '发送 DL-12 询盘',
      formSuccess: '您的 DL-12 型号询盘已登记，照明工程师将在 1 个工作日内与您联系。',
      formConsent: '我同意供应商为回复本次 DL-12 产品询盘处理我提交的商务联系方式。',
    },
    about: {
      description: '走进 18,000 平方米商业照明制造基地：CNC 压铸散热加工、全自动 SMT 贴片产线与暗室分布光度计实验室。',
      intro: '从灯体模具压铸、光源贴片到 100% 满载老化测试全链路自主可控，确保跨批次色容差稳定。',
      storyTitle: '专注商业照明工程一致性制造',
      storySummary: '每批出厂灯具均经过 SDCM ≤ 3 色容差核验、耐压接地安规测试与积分球光电参数抽检。',
      storyParagraphs: [
        '工厂坐落于广东中山照明产业带，长期为欧洲、亚太及中东地区的电气批发商、照明设计顾问及品牌商提供稳定制造支持。',
        '依托自有 CNC 散热器加工、静电喷涂线与暗室分布光度计实验室，定制光学打样周期缩短至 5 个工作日。',
      ],
      galleryTitle: '生产车间与光学检测实验室',
      galleryCaptions: ['全自动高速 LED 贴片与回流焊产线', '暗室分布光度计与 2 米积分球光学实验室'],
      timelineTitle: '工厂发展历程',
      milestones: [
        { year: '2015', headline: '精密压铸与散热加工车间投产', detail: '建立商用筒灯铝合金散热器自主模具与加工产线。' },
        { year: '2020', headline: '暗室分布光度计实验室建成', detail: '实现全系灯具自主输出 IES 与 EULUMDAT 标准配光文件。' },
        { year: '2025', headline: '推出 DL-12 智能防眩建筑筒灯系列', detail: '全系配套 ENEC 认证无频闪驱动与 DALI-2 数字化调光方案。' },
      ],
      ctaHeadline: '预约视频验厂或申请 DL-12 工程测试样灯',
      ctaText: '与外贸照明工程团队直接对接排产周期与品质检验标准。',
      ctaLabel: '联系工厂团队',
    },
    customization: {
      description: '提供商用 LED 照明 OEM 与 ODM 定制：专属配光角度、色温显指调校、DALI-2 驱动匹配、激光刻字与品牌彩盒。',
      intro: '可基于旗舰型号 DL-12 快速改制，或按目的国安规标准协同开发专属工程灯具。',
      processTitle: 'OEM / ODM 四步定制开发流程',
      steps: [
        { title: '光学与结构需求评审', description: '确认天花开孔尺寸、防眩 UGR 指标、色容差档位与散热空间。', leadTime: '1–2 天' },
        { title: '认证驱动与调光匹配', description: '匹配符合目的国认证的可控硅、0-10V、DALI-2 或无线调光电源。', leadTime: '2 天' },
        { title: '5 个工作日封样测试', description: '完成工程样灯组装，随附积分球测试报告与实测 IES 配光文件。', leadTime: '5 天' },
        { title: '激光铭牌与批量老化', description: '定制激光铭牌与条码外箱，执行 4 小时满载老化后准时出货。', leadTime: '15–20 天' },
      ],
      matrixTitle: 'DL-12 定制项目与起订量参考',
      matrixHeaders: ['定制内容', '起订量 (MOQ)', '标准交付周期'],
      matrixRows: [
        ['激光雕刻品牌标识与定制外箱唛头', '100 件', '15 个工作日'],
        ['指定 RAL 色卡面环喷涂与反光杯电镀', '300 件', '20 个工作日'],
        ['预装工程快接端子线束与应急模块', '200 件', '18 个工作日'],
      ],
      faqTitle: 'OEM / ODM 定制常见问答',
      faqs: [
        { q: '工程招投标项目是否支持中性白盒包装？', a: '支持。可提供无品牌中性包装、定制 SKU 条码贴纸及多语种安装说明书。' },
        { q: '能否协助办理证书副证或列名申请？', a: '支持。针对年度框架合作客户，可配合提供认证机构列名所需的全套技术资料。' },
      ],
      ctaHeadline: '提交您的 DL-12 定制技术需求',
      ctaText: '告知目标功率、面环配色与调光接口，获取工程师定制可行性评估。',
      ctaLabel: '发起定制询盘',
    },
    evidence: {
      description: '公示已核验 ENEC、CE-LVD、RoHS 与 ISO 9001 证书编号，以及四道出厂光电与安规检测流程。',
      intro: '页面展示的全部证书编号均关联已核验有效记录，支持随大货提供批次检测报告。',
      certWallTitle: '已核验合规认证清单',
      qcTitle: '灯具出厂四道品质管控流程',
      qcIntro: '每一批次灯具均须通过来料色容差检验、高压绝缘安规测试与满载老化方可包装出库。',
      qcCheckpoints: [
        { title: '光源与驱动来料 IQC', detail: '核验灯珠显色指数、SDCM ≤ 3 色容差及驱动电源功率因数 ≥ 0.90。' },
        { title: '耐压与接地连续性测试', detail: '按 IEC 60598 标准执行 100% 介电强度与绝缘电阻安规检测。' },
        { title: '4 小时满载老化测试', detail: '在自动冲击老化架上完成高低温循环与整灯热平衡检验。' },
        { title: '分布光度计批次抽检', detail: '核对整灯光通量、光束角与 IES 配光曲线一致性后签发合格证。' },
      ],
      dlTitle: '认证声明与检测摘要文件',
      dlEnec: 'DL-12 ENEC 与 IEC 60598 安规测试摘要',
      dlLvd: 'CE-LVD 与 EMC 欧盟符合性声明',
      ctaHeadline: '清关或工程报验需要完整检测报告？',
      ctaText: '请注明型号 DL-12 与目的国市场，向合规团队索取完整证书扫描件与批次报告。',
      ctaLabel: '索取认证文件',
    },
    faq: {
      description: '解答商业照明起订量、DIALux 用 IES 配光文件、调光兼容性、五年质保条款及海空运出口流程。',
      intro: '为照明设计师、电气进口商与工程采购团队整理的高频外贸技术问答。',
      faqTitle: '商业照明采购与技术常见问题',
      faqs: [
        {
          q: '旗舰型号 DL-12 的标准起订量与寄样周期是多少？',
          a: '单色温试单起订量为 100 件；常规规格 DL-12 工程测试样灯可在 5 个工作日内发出。',
        },
        {
          q: '是否提供可用于 DIALux 照度计算的 IES 与 LDT 文件？',
          a: '提供。每个光束角版本均配有暗室分布光度计实测的 IES 与 EULUMDAT (.ldt) 配光文件。',
        },
        {
          q: '商用筒灯系列的质保期限如何约定？',
          a: '全系商用防眩筒灯提供 5 年书面质保，覆盖 LED 光源光衰指标与外置认证驱动电源。',
        },
        {
          q: '支持哪些国际贸易术语与出运港口？',
          a: '支持 EXW 中山、FOB 深圳/广州以及全球主要港口 CIF 报价，标配出口免熏蒸托盘包装。',
        },
      ],
      dlTitle: '光学与工程参考资料',
      dlGuide: 'DIALux 配光导入与天花开孔施工指南',
      dlIesPack: 'DL-12 多角度 IES 配光曲线合集',
      showsTitle: '近期国际照明展会计划',
      shows: [
        { name: '香港国际秋季灯饰展（名灯荟萃廊）', city: '香港会议展览中心 · 1 号馆', dateRange: '2027 年 10 月 27–30 日' },
        { name: '法兰克福国际灯光照明及建筑物技术展', city: '法兰克福展览中心 · 3 号馆', dateRange: '2028 年 3 月 8–13 日' },
      ],
      ctaHeadline: '有具体工程灯具清单需要核算？',
      ctaText: '直接向照明工程师发送项目灯具表或咨询 DL-12 选型细节。',
      ctaLabel: '联系照明工程师',
    },
    contact: {
      description: '联系外贸照明工程团队获取 DL-12 阶梯报价、IES 配光曲线、OEM 定制方案与测试样灯。',
      intro: '请在下方提交项目灯具清单或 DL-12 采购需求，区域照明工程师将在 1 个工作日内回复。',
      formTitle: '提交项目与 DL-12 型号询盘',
      formIntro: '可注明旗舰型号 DL-12（或其他系列）、目标功率、色温、调光协议、目的国与预计数量。',
      formSubmit: '提交照明询盘',
      formSuccess: '感谢联系，您的照明询盘已登记并分派至外贸工程组。',
      formConsent: '我同意供应商仅为回复本次外贸询盘处理我提交的商务联系方式。',
      teamTitle: '区域外贸照明工程组',
      desks: [
        { name: '欧洲与英国照明工程组', role: 'ENEC / CE / DALI-2 项目支持', bio: '协助 DIALux 照度计算报验、ENEC 驱动选型与欧洲托盘拼箱出运。' },
        { name: '亚太与中东工程项目组', role: '酒店与商业连锁交付', bio: '负责高温环境散热选型、CB 测试报告对接及海空联运单证。' },
        { name: 'OEM 品牌定制工程组', role: '专属模具与包装开发', bio: '统筹定制面环喷涂、预装快接端子线束及客户条码外箱印制。' },
      ],
      mapTitle: '制造基地与光学实验室地址',
      mapAddress: '广东省中山市古镇照明产业大道 18 号',
    },
    compliance: {
      privacyTitle: '隐私政策',
      privacyDisclaimer: '外贸 B2B 照明询盘商务信息处理说明。',
      privacyBody: '采购商通过询盘表单提交的商务联系方式仅用于提供产品报价、技术资料与样品寄送服务。',
      termsTitle: '商业供货条款',
      termsDisclaimer: '外贸照明报价与供货通用框架说明。',
      termsBody: '所有灯具技术规格、生产交期与商业报价均以双方书面确认的形式发票为准。',
      notFoundTitle: '页面不存在',
      notFoundText: '未找到您访问的照明页面，可返回首页或浏览旗舰型号 DL-12。',
      notFoundCta: '返回首页',
    },
  },
  'zh-TW': {
    crumbHome: '首頁',
    navLabels: {
      Home: '首頁',
      Collection: '產品列表',
      Model: 'DL-12 詳情',
      About: '公司介紹',
      Customization: '客製',
      Evidence: '認證與證據',
      FAQ: '問答與資料',
      Contact: '聯絡',
    },
    inquiryCta: '洽詢 DL-12',
    footerCols: [
      { title: '照明產品', collection: '全部燈具系列', model: 'DL-12 崁燈詳情', customization: 'OEM / ODM 客製' },
      { title: '工廠與實證', about: '工廠與實驗室', evidence: '認證與檢測證據', faq: '常見問題與配光檔案' },
      { title: '外貿商務', contact: '專案詢價與索樣', home: '網站首頁' },
    ],
    copyright: '諾光建築照明有限公司 保留所有權利。',
    seoTitleTpl: '%s · 諾光建築照明',
    seoDefaultDesc: '專注商用 LED 崁燈與線性照明研發製造，具備已核驗 ENEC、CE 認證與暗室 IES 配光曲線。',
    home: {
      description: '面向全球商業工程提供高光效防眩 LED 崁燈與線性燈具，出廠配備實測 IES 光度檔案。',
      announcement: '旗艦款 12W LED 崁燈 DL-12 已通過 ENEC 與 CE 認證，支援 5 個工作天快速寄送工程樣品。',
      announcementCta: '檢視 DL-12',
      eyebrow: 'T01 商用建築照明製造商',
      subheadline: '壓鑄鋁高導熱散熱器、無頻閃 DALI-2 / 相位切光驅動器與實測 IES 配光檔案，適配飯店、辦公與商業空間。',
      heroImgAlt: '商業大廳天花嵌入式防眩 LED 崁燈實景',
      primaryCta: '索取 DL-12 報價',
      secondaryCta: '檢視 DL-12 規格',
      features: [
        { title: 'UGR<19 深防眩光學', text: '精密多刻面與霧面反光杯設計，滿足辦公、飯店與連鎖零售空間的視覺舒適度要求。' },
        { title: '認證外置無頻閃驅動器', text: '配備符合 ENEC 與 CE-LVD 標準的高功率因數驅動器，支援 DALI-2、0-10V 及相位切光控制。' },
        { title: '5 個工作天工程寄樣', text: '常備 DL-12 核心色溫段與光束角模組，快速支援專案樣品室實測。' },
      ],
      statsTitle: '已核驗照明製造產能',
      statArea: '廠房與實驗室面積',
      statCapacity: '月均燈具產能',
      statOntime: '訂單準時出貨率',
      catTitle: '核心商業照明產品系列',
      cats: [
        { name: '建築防眩崁燈系列', summary: '涵蓋旗艦 DL-12 在內的 8W–24W 嵌入式防眩崁燈。', alt: '12W LED 崁燈 DL-12 正面視圖' },
        { name: '商業線性與軌道燈', summary: '適用於展演與現代辦公空間的模組化擠型鋁燈具。', alt: 'DL-12 崁燈側面散熱結構視圖' },
        { name: '無塵室與微稜鏡平板燈', summary: 'IP44 密封防塵結構，均勻低眩光高光效背發光平板燈。', alt: 'DL-12 崁燈天花安裝實景' },
      ],
      ctaHeadline: '需要 DL-12 的 IES 配光檔案或 FOB 階梯報價？',
      ctaText: '送出您的天花開孔清單、目標色溫與驅動協議需求，照明工程師將於 1 個工作天內回覆。',
      ctaLabel: '立即洽詢 DL-12',
    },
    collection: {
      description: '瀏覽嵌入式商用 LED 崁燈、線性軌道燈與工程平板燈，依功率、開孔尺寸與控制協議快速選型。',
      intro: '依額定功率、光通量、天花開孔直徑與驅動控制方式對照選型。',
      catTitle: '燈具分類導覽',
      matrixTitle: '嵌入式崁燈系列選型對照表',
      matrixHeaders: ['型號', '額定功率', '光通量與光效', '開孔尺寸', '控制配置'],
      matrixRows: [
        ['DL-12', '12 W', '1,320 lm (110 lm/W)', '120 mm', '非調光 / 相位切光 / 0-10V / DALI-2'],
        ['DL-18', '18 W', '1,980 lm (110 lm/W)', '150 mm', '非調光 / 0-10V / DALI-2'],
        ['DL-24', '24 W', '2,640 lm (110 lm/W)', '175 mm', '0-10V / DALI-2 / 緊急照明模組'],
      ],
      dlTitle: '產品型錄與配光檔案包',
      dlCatalog: '2026 商用防眩崁燈工程選型型錄',
      dlPhotometry: 'DL-12 全光束角 IES 與 LDT 配光套件',
      ctaHeadline: '正在為工程標案評估 DL-12 崁燈？',
      ctaText: '點擊下方入口直達附帶 DL-12 型號上下文的詢價表單，快速取得規格確認與階梯報價。',
      ctaLabel: '送出 DL-12 詢價',
    },
    model: {
      description: '12W LED 崁燈 DL-12 已確認光學規格、開孔尺寸圖、IES 配光下載與工廠直連詢價報價。',
      intro: '深藏防眩壓鑄鋁商用崁燈，額定功率 12 W，整燈光通量 1,320 lm（110 lm/W），演色性 Ra ≥ 90，前環 IP44 防護。',
      buyTitle: 'DL-12 工程索樣與量產採購配置',
      buySubtitle: '選擇專案所需的色溫、反光杯光束角與驅動器規格，直接發起 DL-12 型號詢價。',
      moq: '100 件',
      leadTime: '交期：樣品 5 個工作天 / 量產 18 個工作天',
      optCct: '色溫選擇 (CCT)',
      optBeam: '光束角度',
      optDimming: '驅動與控制方式',
      safetyNote: '所有工程報價與交期均以書面形式發票確認為準，僅透過受託管合規管道收款。',
      inquireDl12Cta: '攜帶 DL-12 型號前往聯絡頁詢價',
      jumpFormCta: '於本頁填寫 DL-12 詢價',
      galleryTitle: 'DL-12 燈體結構、安裝效果與開孔尺寸圖',
      galleryAlts: ['12W LED 崁燈 DL-12 正面光學視圖', 'DL-12 壓鑄鋁散熱器斜視細節', 'DL-12 崁燈商業天花安裝效果', 'DL-12 120mm 開孔尺寸與高度示意圖'],
      specTitle: '已確認技術規格表（型號 DL-12）',
      specLabels: ['額定功率', '整燈光通量', '整燈光效', '演色性指數 (CRI)', '天花開孔直徑', '防護等級'],
      dlTitle: 'DL-12 工程技術檔案下載',
      dlIes: 'DL-12 暗室實測 IES 配光曲線（24° / 36° / 60°）',
      dlSpec: 'DL-12 安裝開孔與接線規格書',
      faqTitle: 'DL-12 選型常見問題',
      faqs: [
        {
          q: 'DL-12 支援哪些 DALI-2 驅動器與緊急照明電池組？',
          a: 'DL-12 採用快插端子連接，可搭配已獲 ENEC 認證的 DALI-2 定電流驅動器及 3 小時磷酸鐵鋰緊急照明組。',
        },
        {
          q: 'DL-12 是否支援客製面環顏色或預裝快接插頭？',
          a: '支援。200 件起可客製霧面白、霧面黑、香檳金面環，並可預裝 GST18i3 或 Wieland 工程快接插頭。',
        },
      ],
      formTitle: '索取 DL-12 型號報價',
      formIntro: '目前表單已綁定旗艦型號 DL-12，請補充目標色溫、控制協議、目的國及預計採購數量。',
      formSubmit: '送出 DL-12 詢價',
      formSuccess: '您的 DL-12 型號詢價已成功登記，照明工程師將於 1 個工作天內與您聯繫。',
      formConsent: '我同意供應商為回覆本次 DL-12 產品詢價處理我提交的商務聯絡方式。',
    },
    about: {
      description: '走進 18,000 平方公尺商業照明製造基地：CNC 壓鑄散熱加工、全自動 SMT 貼片產線與暗室配光曲線儀實驗室。',
      intro: '從燈體模具壓鑄、光源貼片到 100% 滿載老化測試全鏈路自主可控，確保跨批次色容差穩定。',
      storyTitle: '專注商業照明工程一致性製造',
      storySummary: '每批出廠燈具均經過 SDCM ≤ 3 色容差核驗、耐壓接地安規測試與積分球光電規格抽檢。',
      storyParagraphs: [
        '工廠座落於廣東中山照明產業聚落，長期為歐洲、亞太及中東地區的電氣批發商、照明設計顧問及品牌商提供穩定製造支援。',
        '依託自有 CNC 散熱器加工、粉體塗裝線與暗室配光曲線儀實驗室，客製光學打樣週期縮短至 5 個工作天。',
      ],
      galleryTitle: '生產車間與光學檢測實驗室',
      galleryCaptions: ['全自動高速 LED 貼片與迴焊產線', '暗室配光曲線儀與 2 公尺積分球光學實驗室'],
      timelineTitle: '工廠發展歷程',
      milestones: [
        { year: '2015', headline: '精密壓鑄與散熱加工車間投產', detail: '建立商用崁燈鋁合金散熱器自主模具與加工產線。' },
        { year: '2020', headline: '暗室配光曲線儀實驗室啟用', detail: '實現全系燈具自主輸出 IES 與 EULUMDAT 標準配光檔案。' },
        { year: '2025', headline: '推出 DL-12 智慧防眩建築崁燈系列', detail: '全系搭配 ENEC 認證無頻閃驅動器與 DALI-2 數位控制方案。' },
      ],
      ctaHeadline: '預約視訊驗廠或申請 DL-12 工程測試樣燈',
      ctaText: '與外貿照明工程團隊直接對接排產週期與品質檢驗標準。',
      ctaLabel: '聯絡工廠團隊',
    },
    customization: {
      description: '提供商用 LED 照明 OEM 與 ODM 客製：專屬配光角度、色溫演色性調校、DALI-2 驅動匹配、雷射雕刻與品牌彩盒。',
      intro: '可基於旗艦型號 DL-12 快速改製，或依目的國安規標準協同開發專屬工程燈具。',
      processTitle: 'OEM / ODM 四步客製開發流程',
      steps: [
        { title: '光學與結構需求評審', description: '確認天花開孔尺寸、防眩 UGR 指標、色容差檔位與散熱空間。', leadTime: '1–2 天' },
        { title: '認證驅動與控制匹配', description: '匹配符合目的國認證的相位切光、0-10V、DALI-2 或無線控制驅動器。', leadTime: '2 天' },
        { title: '5 個工作天打樣測試', description: '完成工程樣燈組裝，隨附積分球測試報告與實測 IES 配光檔案。', leadTime: '5 天' },
        { title: '雷射銘牌與量產老化', description: '客製雷射銘牌與條碼外箱，執行 4 小時滿載老化後準時出貨。', leadTime: '15–20 天' },
      ],
      matrixTitle: 'DL-12 客製項目與起訂量參考',
      matrixHeaders: ['客製內容', '起訂量 (MOQ)', '標準交期'],
      matrixRows: [
        ['雷射雕刻品牌標誌與客製外箱嘜頭', '100 件', '15 個工作天'],
        ['指定 RAL 色卡面環塗裝與反光杯鍍膜', '300 件', '20 個工作天'],
        ['預裝工程快接端子線組與緊急照明模組', '200 件', '18 個工作天'],
      ],
      faqTitle: 'OEM / ODM 客製常見問答',
      faqs: [
        { q: '工程標案專案是否支援中性白盒包裝？', a: '支援。可提供無品牌中性包裝、客製 SKU 條碼貼紙及多語系安裝說明書。' },
        { q: '能否協助辦理證書副證或列名申請？', a: '支援。針對年度框架合作客戶，可配合提供認證機構列名所需的全套技術文件。' },
      ],
      ctaHeadline: '送出您的 DL-12 客製技術需求',
      ctaText: '告知目標功率、面環配色與控制介面，取得工程師客製可行性評估。',
      ctaLabel: '發起客製詢價',
    },
    evidence: {
      description: '揭示已核驗 ENEC、CE-LVD、RoHS 與 ISO 9001 證書編號，以及四道出廠光電與安規檢測流程。',
      intro: '頁面揭示的全部證書編號均關聯已核驗有效紀錄，支援隨大貨提供批次檢測報告。',
      certWallTitle: '已核驗合規認證清單',
      qcTitle: '燈具出廠四道品質管控流程',
      qcIntro: '每一批次燈具均須通過進料色容差檢驗、高壓絕緣安規測試與滿載老化方可包裝出庫。',
      qcCheckpoints: [
        { title: '光源與驅動進料 IQC', detail: '核驗燈珠演色性、SDCM ≤ 3 色容差及驅動器功率因數 ≥ 0.90。' },
        { title: '耐壓與接地連續性測試', detail: '依 IEC 60598 標準執行 100% 介電強度與絕緣電阻安規檢測。' },
        { title: '4 小時滿載老化測試', detail: '於自動衝擊老化架上完成高低溫循環與整燈熱平衡檢驗。' },
        { title: '配光曲線儀批次抽檢', detail: '核對整燈光通量、光束角與 IES 配光曲線一致性後簽發合格證。' },
      ],
      dlTitle: '認證聲明與檢測摘要檔案',
      dlEnec: 'DL-12 ENEC 與 IEC 60598 安規測試摘要',
      dlLvd: 'CE-LVD 與 EMC 歐盟符合性聲明',
      ctaHeadline: '報關或工程送審需要完整檢測報告？',
      ctaText: '請註明型號 DL-12 與目的國市場，向合規團隊索取完整證書掃描檔與批次報告。',
      ctaLabel: '索取認證檔案',
    },
    faq: {
      description: '解答商業照明起訂量、DIALux 用 IES 配光檔案、控制相容性、五年保固條款及海空運出口流程。',
      intro: '為照明設計師、電氣進口商與工程採購團隊整理的高頻外貿技術問答。',
      faqTitle: '商業照明採購與技術常見問題',
      faqs: [
        {
          q: '旗艦型號 DL-12 的標準起訂量與寄樣週期是多少？',
          a: '單色溫試單起訂量為 100 件；常規規格 DL-12 工程測試樣燈可於 5 個工作天內寄出。',
        },
        {
          q: '是否提供可用於 DIALux 照度計算的 IES 與 LDT 檔案？',
          a: '提供。每個光束角版本均配有暗室配光曲線儀實測的 IES 與 EULUMDAT (.ldt) 配光檔案。',
        },
        {
          q: '商用崁燈系列的保固期限如何約定？',
          a: '全系商用防眩崁燈提供 5 年書面保固，涵蓋 LED 光源光衰指標與外置認證驅動器。',
        },
        {
          q: '支援哪些國際貿易條件與出運港口？',
          a: '支援 EXW 中山、FOB 深圳/廣州以及全球主要港口 CIF 報價，標配出口免煙燻棧板包裝。',
        },
      ],
      dlTitle: '光學與工程參考檔案',
      dlGuide: 'DIALux 配光匯入與天花開孔施工指南',
      dlIesPack: 'DL-12 多角度 IES 配光曲線合集',
      showsTitle: '近期國際照明展會計畫',
      shows: [
        { name: '香港國際秋季燈飾展（名燈薈萃廊）', city: '香港會議展覽中心 · 1 號館', dateRange: '2027 年 10 月 27–30 日' },
        { name: '法蘭克福國際燈光照明及建築物技術展', city: '法蘭克福展覽中心 · 3 號館', dateRange: '2028 年 3 月 8–13 日' },
      ],
      ctaHeadline: '有具體工程燈具清單需要核算？',
      ctaText: '直接向照明工程師送出專案燈具表或洽詢 DL-12 選型細節。',
      ctaLabel: '聯絡照明工程師',
    },
    contact: {
      description: '聯絡外貿照明工程團隊取得 DL-12 階梯報價、IES 配光曲線、OEM 客製方案與測試樣燈。',
      intro: '請於下方送出專案燈具清單或 DL-12 採購需求，區域照明工程師將於 1 個工作天內回覆。',
      formTitle: '送出專案與 DL-12 型號詢價',
      formIntro: '可註明旗艦型號 DL-12（或其他系列）、目標功率、色溫、控制協議、目的國與預計數量。',
      formSubmit: '送出照明詢價',
      formSuccess: '感謝聯絡，您的照明詢價已成功登記並分派至外貿工程組。',
      formConsent: '我同意供應商僅為回覆本次外貿詢價處理我提交的商務聯絡方式。',
      teamTitle: '區域外貿照明工程組',
      desks: [
        { name: '歐洲與英國照明工程組', role: 'ENEC / CE / DALI-2 專案支援', bio: '協助 DIALux 照度計算送審、ENEC 驅動選型與歐洲棧板併櫃出運。' },
        { name: '亞太與中東工程專案組', role: '飯店與商業連鎖交付', bio: '負責高溫環境散熱選型、CB 測試報告對接及海空聯運單證。' },
        { name: 'OEM 品牌客製工程組', role: '專屬模具與包裝開發', bio: '統籌客製面環塗裝、預裝快接端子線組及客戶條碼外箱印製。' },
      ],
      mapTitle: '製造基地與光學實驗室地址',
      mapAddress: '廣東省中山市古鎮照明產業大道 18 號',
    },
    compliance: {
      privacyTitle: '隱私權政策',
      privacyDisclaimer: '外貿 B2B 照明詢價商務資訊處理說明。',
      privacyBody: '採購商透過詢價表單提交的商務聯絡方式僅用於提供產品報價、技術文件與樣品寄送服務。',
      termsTitle: '商業供貨服務條款',
      termsDisclaimer: '外貿照明報價與供貨通用框架說明。',
      termsBody: '所有燈具技術規格、生產交期與商業報價均以雙方書面確認的形式發票為準。',
      notFoundTitle: '找不到頁面',
      notFoundText: '找不到您造訪的照明頁面，可返回首頁或檢視旗艦型號 DL-12。',
      notFoundCta: '返回首頁',
    },
  },
}

type BlockEntry = PageData['content'][number]

function blk(type: string, id: string, props: Record<string, unknown>, opts?: { readonly v?: number; readonly variant?: string }): BlockEntry {
  return {
    type,
    props: {
      id,
      _v: opts?.v ?? 1,
      ...(opts?.variant ? { _variant: opts.variant } : {}),
      ...props,
    },
  } as BlockEntry
}

function paragraphDoc(...paragraphs: readonly string[]) {
  return {
    blocks: paragraphs.map((text) => ({
      type: 'p' as const,
      children: [{ text }],
    })),
  }
}

export interface BuildT01LightingSiteOptions {
  readonly tenantId?: string
  readonly releaseId?: string
  readonly baseUrl?: string
  readonly today?: string
  readonly defaultLocale?: T01BuyerLocale
  readonly locales?: readonly T01BuyerLocale[]
  readonly trustLevel?: TrustLevel
}

function specByRole(role: T01PageRole): T01PageSpec {
  const found = T01_PAGE_SPECS.find((s) => s.role === role)
  if (!found) throw new Error(`missing T01 page spec for role ${role}`)
  return found
}

function buildRolePageData(role: T01PageRole, locale: T01BuyerLocale, baseUrl: string, defaultLocale: T01BuyerLocale): PageData {
  const c = COPY_BY_LOCALE[locale]
  const spec = specByRole(role)
  const dl12InquiryLink: Link = {
    kind: 'url',
    href: buildT01ModelInquiryHref({ baseUrl, locale, defaultLocale, model: T01_FLAGSHIP_MODEL }),
  }
  const pageLink = (pageId: string): Link => ({ kind: 'page', pageId })

  switch (role) {
    case 'Home': {
      const h = c.home
      return {
        root: { props: { title: spec.titles[locale], description: h.description } },
        content: [
          blk(
            'Announcement',
            't01-home-ann',
            {
              text: h.announcement,
              link: pageLink(T01_PAGE_IDS.MODEL),
              linkLabel: h.announcementCta,
              tone: 'info',
            },
            { variant: 'bar' },
          ),
          blk(
            'Hero',
            't01-home-hero',
            {
              eyebrow: h.eyebrow,
              headline: spec.headings[locale],
              subheadline: h.subheadline,
              media: { kind: 'image', image: { assetId: T01_ASSET_IDS.HERO_ARCHITECTURAL, alt: h.heroImgAlt } },
              primaryAction: { label: h.primaryCta, link: dl12InquiryLink },
              secondaryAction: { label: h.secondaryCta, link: pageLink(T01_PAGE_IDS.MODEL) },
              align: 'start',
            },
            { variant: 'full-bleed' },
          ),
          blk('FeatureStrip', 't01-home-features', {
            items: [
              { icon: 'lightbulb', title: h.features[0].title, text: h.features[0].text },
              { icon: 'shield-check', title: h.features[1].title, text: h.features[1].text },
              { icon: 'clock', title: h.features[2].title, text: h.features[2].text },
            ],
          }),
          blk('FactoryStats', 't01-home-stats', {
            title: h.statsTitle,
            items: [
              { label: h.statArea, value: { $fact: T01_FACT_IDS.FACILITY_AREA }, icon: 'factory' },
              { label: h.statCapacity, value: { $fact: T01_FACT_IDS.MONTHLY_OUTPUT }, icon: 'zap' },
              { label: h.statOntime, value: { $fact: T01_FACT_IDS.ONTIME_RATE }, icon: 'award' },
            ],
          }),
          blk(
            'CategoryGrid',
            't01-home-categories',
            {
              title: h.catTitle,
              columns: 3,
              items: [
                {
                  categoryId: T01_CATEGORY_IDS.DOWNLIGHTS,
                  name: h.cats[0].name,
                  summary: h.cats[0].summary,
                  image: { assetId: T01_ASSET_IDS.DL12_FRONT, alt: h.cats[0].alt },
                },
                {
                  categoryId: T01_CATEGORY_IDS.TRACK_LINEAR,
                  name: h.cats[1].name,
                  summary: h.cats[1].summary,
                  image: { assetId: T01_ASSET_IDS.DL12_ANGLE, alt: h.cats[1].alt },
                },
                {
                  categoryId: T01_CATEGORY_IDS.PANEL_TROFFER,
                  name: h.cats[2].name,
                  summary: h.cats[2].summary,
                  image: { assetId: T01_ASSET_IDS.DL12_INSTALLED, alt: h.cats[2].alt },
                },
              ],
            },
            { variant: 'tiles' },
          ),
          blk('CtaBanner', 't01-home-cta', {
            headline: h.ctaHeadline,
            text: h.ctaText,
            action: { label: h.ctaLabel, link: dl12InquiryLink },
          }),
        ],
      }
    }

    case 'Collection': {
      const col = c.collection
      const h = c.home
      return {
        root: { props: { title: spec.titles[locale], description: col.description } },
        content: [
          blk('Breadcrumb', 't01-col-crumb', {
            homeLabel: c.crumbHome,
            items: [{ label: c.navLabels.Collection }],
          }),
          blk(
            'PageHeader',
            't01-col-header',
            {
              title: spec.headings[locale],
              intro: col.intro,
              image: { assetId: T01_ASSET_IDS.DL12_FRONT, alt: h.cats[0].alt },
              showBreadcrumb: false,
            },
            { variant: 'image' },
          ),
          blk(
            'CategoryGrid',
            't01-col-categories',
            {
              title: col.catTitle,
              columns: 3,
              items: [
                {
                  categoryId: T01_CATEGORY_IDS.DOWNLIGHTS,
                  name: h.cats[0].name,
                  summary: h.cats[0].summary,
                  image: { assetId: T01_ASSET_IDS.DL12_FRONT, alt: h.cats[0].alt },
                },
                {
                  categoryId: T01_CATEGORY_IDS.TRACK_LINEAR,
                  name: h.cats[1].name,
                  summary: h.cats[1].summary,
                  image: { assetId: T01_ASSET_IDS.DL12_ANGLE, alt: h.cats[1].alt },
                },
                {
                  categoryId: T01_CATEGORY_IDS.PANEL_TROFFER,
                  name: h.cats[2].name,
                  summary: h.cats[2].summary,
                  image: { assetId: T01_ASSET_IDS.DL12_INSTALLED, alt: h.cats[2].alt },
                },
              ],
            },
            { variant: 'icon-list' },
          ),
          blk('DataTable', 't01-col-matrix', {
            title: col.matrixTitle,
            headers: [...col.matrixHeaders],
            rows: col.matrixRows.map((row) => [...row]),
            striped: true,
          }),
          blk(
            'DownloadList',
            't01-col-downloads',
            {
              title: col.dlTitle,
              items: [
                { title: col.dlCatalog, fileType: 'PDF', fileSizeLabel: '3.2 MB', link: pageLink(T01_PAGE_IDS.MODEL) },
                { title: col.dlPhotometry, fileType: 'IES', fileSizeLabel: '680 KB', link: dl12InquiryLink },
              ],
            },
            { variant: 'cards' },
          ),
          blk('CtaBanner', 't01-col-cta', {
            headline: col.ctaHeadline,
            text: col.ctaText,
            action: { label: col.ctaLabel, link: dl12InquiryLink },
          }),
        ],
      }
    }

    case 'Model': {
      const m = c.model
      return {
        root: { props: { title: spec.titles[locale], description: m.description } },
        content: [
          blk('Breadcrumb', 't01-model-crumb', {
            homeLabel: c.crumbHome,
            items: [{ label: c.navLabels.Collection, link: pageLink(T01_PAGE_IDS.COLLECTION) }, { label: T01_FLAGSHIP_MODEL }],
          }),
          blk(
            'PageHeader',
            't01-model-header',
            {
              title: spec.headings[locale],
              intro: m.intro,
              image: { assetId: T01_ASSET_IDS.DL12_FRONT, alt: m.galleryAlts[0] },
              showBreadcrumb: false,
            },
            { variant: 'image' },
          ),
          blk(
            'Purchase',
            't01-model-buybox',
            {
              title: m.buyTitle,
              subtitle: m.buySubtitle,
              sku: T01_FLAGSHIP_MODEL,
              moq: m.moq,
              leadTime: m.leadTime,
              options: [
                { label: m.optCct, values: ['2700K', '3000K', '4000K'] },
                { label: m.optBeam, values: ['24°', '36°', '60°'] },
                { label: m.optDimming, values: ['TRIAC', '0-10V', 'DALI-2'] },
              ],
              terms: [],
              steps: [],
              paymentMethods: ['T/T', 'L/C'],
              paymentSafetyNote: m.safetyNote,
              primaryAction: { label: m.inquireDl12Cta, link: dl12InquiryLink },
              secondaryAction: { label: m.jumpFormCta, link: { kind: 'inquiry' } },
              image: { assetId: T01_ASSET_IDS.DL12_FRONT, alt: m.galleryAlts[0] },
            },
            { variant: 'buy-box' },
          ),
          blk('ProductGallery', 't01-model-gallery', {
            title: m.galleryTitle,
            layout: 'grid',
            images: [
              { assetId: T01_ASSET_IDS.DL12_FRONT, alt: m.galleryAlts[0] },
              { assetId: T01_ASSET_IDS.DL12_ANGLE, alt: m.galleryAlts[1] },
              { assetId: T01_ASSET_IDS.DL12_INSTALLED, alt: m.galleryAlts[2] },
              { assetId: T01_ASSET_IDS.DL12_CUTOUT, alt: m.galleryAlts[3] },
            ],
          }),
          blk('SpecTable', 't01-model-specs', {
            title: m.specTitle,
            striped: true,
            source: {
              kind: 'rows',
              rows: [
                { label: m.specLabels[0], value: { $fact: T01_FACT_IDS.DL12_POWER } },
                { label: m.specLabels[1], value: { $fact: T01_FACT_IDS.DL12_FLUX } },
                { label: m.specLabels[2], value: { $fact: T01_FACT_IDS.DL12_EFFICACY } },
                { label: m.specLabels[3], value: { $fact: T01_FACT_IDS.DL12_CRI } },
                { label: m.specLabels[4], value: { $fact: T01_FACT_IDS.DL12_CUTOUT } },
                { label: m.specLabels[5], value: { $fact: T01_FACT_IDS.DL12_IP } },
              ],
            },
          }),
          blk(
            'DownloadList',
            't01-model-downloads',
            {
              title: m.dlTitle,
              items: [
                { title: m.dlIes, fileType: 'IES', fileSizeLabel: '420 KB', link: dl12InquiryLink },
                { title: m.dlSpec, fileType: 'PDF', fileSizeLabel: '1.4 MB', link: dl12InquiryLink },
              ],
            },
            { variant: 'list' },
          ),
          blk('Faq', 't01-model-faq', {
            title: m.faqTitle,
            items: m.faqs.map((f) => ({ question: f.q, answer: paragraphDoc(f.a) })),
          }),
          blk('InquiryForm', 't01-model-dl12-inquiry', {
            title: m.formTitle,
            intro: m.formIntro,
            extraFields: ['company', 'country', 'quantity'],
            submitLabel: m.formSubmit,
            successMessage: m.formSuccess,
            consentText: m.formConsent,
          }),
        ],
      }
    }

    case 'About': {
      const ab = c.about
      const h = c.home
      return {
        root: { props: { title: spec.titles[locale], description: ab.description } },
        content: [
          blk('Breadcrumb', 't01-about-crumb', {
            homeLabel: c.crumbHome,
            items: [{ label: c.navLabels.About }],
          }),
          blk(
            'PageHeader',
            't01-about-header',
            {
              title: spec.headings[locale],
              intro: ab.intro,
              image: { assetId: T01_ASSET_IDS.FACTORY_SMT, alt: ab.galleryCaptions[0] },
              showBreadcrumb: false,
            },
            { variant: 'image' },
          ),
          blk('AboutStory', 't01-about-story', {
            title: ab.storyTitle,
            summary: ab.storySummary,
            story: paragraphDoc(...ab.storyParagraphs),
            image: { assetId: T01_ASSET_IDS.FACTORY_SMT, alt: ab.galleryCaptions[0] },
          }),
          blk('FactoryStats', 't01-about-stats', {
            title: h.statsTitle,
            items: [
              { label: h.statArea, value: { $fact: T01_FACT_IDS.FACILITY_AREA }, icon: 'factory' },
              { label: h.statCapacity, value: { $fact: T01_FACT_IDS.MONTHLY_OUTPUT }, icon: 'zap' },
              { label: h.statOntime, value: { $fact: T01_FACT_IDS.ONTIME_RATE }, icon: 'award' },
            ],
          }),
          blk('FactoryGallery', 't01-about-gallery', {
            title: ab.galleryTitle,
            layout: 'grid',
            items: [
              { image: { assetId: T01_ASSET_IDS.FACTORY_SMT, alt: ab.galleryCaptions[0] }, caption: ab.galleryCaptions[0] },
              { image: { assetId: T01_ASSET_IDS.FACTORY_PHOTOMETRY, alt: ab.galleryCaptions[1] }, caption: ab.galleryCaptions[1] },
            ],
          }),
          blk('CompanyTimeline', 't01-about-timeline', {
            title: ab.timelineTitle,
            milestones: [...ab.milestones],
          }),
          blk('CtaBanner', 't01-about-cta', {
            headline: ab.ctaHeadline,
            text: ab.ctaText,
            action: { label: ab.ctaLabel, link: dl12InquiryLink },
          }),
        ],
      }
    }

    case 'Customization': {
      const cu = c.customization
      return {
        root: { props: { title: spec.titles[locale], description: cu.description } },
        content: [
          blk('Breadcrumb', 't01-oem-crumb', {
            homeLabel: c.crumbHome,
            items: [{ label: c.navLabels.Customization }],
          }),
          blk(
            'PageHeader',
            't01-oem-header',
            {
              title: spec.headings[locale],
              intro: cu.intro,
              image: { assetId: T01_ASSET_IDS.DL12_ANGLE, alt: c.model.galleryAlts[1] },
              showBreadcrumb: false,
            },
            { variant: 'image' },
          ),
          blk(
            'OemProcess',
            't01-oem-process',
            {
              title: cu.processTitle,
              layoutStyle: 'horizontal',
              showLeadTime: true,
              steps: cu.steps.map((s, idx) => ({
                stepNumber: idx + 1,
                title: s.title,
                description: s.description,
                leadTime: s.leadTime,
              })),
            },
            { v: 2, variant: 'numbered' },
          ),
          blk('DataTable', 't01-oem-matrix', {
            title: cu.matrixTitle,
            headers: [...cu.matrixHeaders],
            rows: cu.matrixRows.map((row) => [...row]),
            striped: true,
          }),
          blk('Faq', 't01-oem-faq', {
            title: cu.faqTitle,
            items: cu.faqs.map((f) => ({ question: f.q, answer: paragraphDoc(f.a) })),
          }),
          blk('CtaBanner', 't01-oem-cta', {
            headline: cu.ctaHeadline,
            text: cu.ctaText,
            action: { label: cu.ctaLabel, link: dl12InquiryLink },
          }),
        ],
      }
    }

    case 'Evidence': {
      const ev = c.evidence
      return {
        root: { props: { title: spec.titles[locale], description: ev.description } },
        content: [
          blk('Breadcrumb', 't01-ev-crumb', {
            homeLabel: c.crumbHome,
            items: [{ label: c.navLabels.Evidence }],
          }),
          blk(
            'PageHeader',
            't01-ev-header',
            {
              title: spec.headings[locale],
              intro: ev.intro,
              image: { assetId: T01_ASSET_IDS.FACTORY_PHOTOMETRY, alt: c.about.galleryCaptions[1] },
              showBreadcrumb: false,
            },
            { variant: 'image' },
          ),
          blk('CertificateWall', 't01-ev-certs', {
            title: ev.certWallTitle,
            source: { kind: 'all' },
            showNumber: true,
          }),
          blk(
            'GlobalTrade',
            't01-ev-qc',
            {
              title: ev.qcTitle,
              intro: ev.qcIntro,
              regions: [],
              checkpoints: [...ev.qcCheckpoints],
              configOptions: [],
              certificates: [],
              image: { assetId: T01_ASSET_IDS.FACTORY_PHOTOMETRY, alt: c.about.galleryCaptions[1] },
            },
            { variant: 'quality-control' },
          ),
          blk(
            'DownloadList',
            't01-ev-downloads',
            {
              title: ev.dlTitle,
              items: [
                { title: ev.dlEnec, fileType: 'PDF', fileSizeLabel: '1.1 MB', link: dl12InquiryLink },
                { title: ev.dlLvd, fileType: 'PDF', fileSizeLabel: '940 KB', link: dl12InquiryLink },
              ],
            },
            { variant: 'list' },
          ),
          blk('CtaBanner', 't01-ev-cta', {
            headline: ev.ctaHeadline,
            text: ev.ctaText,
            action: { label: ev.ctaLabel, link: dl12InquiryLink },
          }),
        ],
      }
    }

    case 'FAQ': {
      const fq = c.faq
      return {
        root: { props: { title: spec.titles[locale], description: fq.description } },
        content: [
          blk('Breadcrumb', 't01-faq-crumb', {
            homeLabel: c.crumbHome,
            items: [{ label: c.navLabels.FAQ }],
          }),
          blk(
            'PageHeader',
            't01-faq-header',
            {
              title: spec.headings[locale],
              intro: fq.intro,
              image: { assetId: T01_ASSET_IDS.DL12_CUTOUT, alt: c.model.galleryAlts[3] },
              showBreadcrumb: false,
            },
            { variant: 'image' },
          ),
          blk('Faq', 't01-faq-list', {
            title: fq.faqTitle,
            items: fq.faqs.map((f) => ({ question: f.q, answer: paragraphDoc(f.a) })),
          }),
          blk(
            'DownloadList',
            't01-faq-downloads',
            {
              title: fq.dlTitle,
              items: [
                { title: fq.dlGuide, fileType: 'PDF', fileSizeLabel: '1.8 MB', link: pageLink(T01_PAGE_IDS.MODEL) },
                { title: fq.dlIesPack, fileType: 'ZIP', fileSizeLabel: '2.6 MB', link: dl12InquiryLink },
              ],
            },
            { variant: 'cards' },
          ),
          blk(
            'TradeShows',
            't01-faq-shows',
            {
              title: fq.showsTitle,
              events: [...fq.shows],
            },
            { variant: 'next-up' },
          ),
          blk('CtaBanner', 't01-faq-cta', {
            headline: fq.ctaHeadline,
            text: fq.ctaText,
            action: { label: fq.ctaLabel, link: dl12InquiryLink },
          }),
        ],
      }
    }

    case 'Contact': {
      const ct = c.contact
      return {
        root: { props: { title: spec.titles[locale], description: ct.description } },
        content: [
          blk('Breadcrumb', 't01-contact-crumb', {
            homeLabel: c.crumbHome,
            items: [{ label: c.navLabels.Contact }],
          }),
          blk(
            'PageHeader',
            't01-contact-header',
            {
              title: spec.headings[locale],
              intro: ct.intro,
              image: { assetId: T01_ASSET_IDS.DL12_INSTALLED, alt: c.model.galleryAlts[2] },
              showBreadcrumb: false,
            },
            { variant: 'image' },
          ),
          blk('InquiryForm', 't01-contact-inquiry', {
            title: ct.formTitle,
            intro: ct.formIntro,
            extraFields: ['company', 'phone', 'country', 'quantity'],
            submitLabel: ct.formSubmit,
            successMessage: ct.formSuccess,
            consentText: ct.formConsent,
          }),
          blk(
            'TeamGrid',
            't01-contact-desks',
            {
              title: ct.teamTitle,
              members: [...ct.desks],
            },
            { variant: 'sales-contacts' },
          ),
          blk(
            'StaticMap',
            't01-contact-map',
            {
              title: ct.mapTitle,
              address: ct.mapAddress,
            },
            { variant: 'map-card' },
          ),
        ],
      }
    }
  }
}

function buildCompliancePages(locales: readonly T01BuyerLocale[]): SitePageInput[] {
  const privacyLocales: Partial<Record<T01BuyerLocale, PageData>> = {}
  const termsLocales: Partial<Record<T01BuyerLocale, PageData>> = {}
  const notFoundLocales: Partial<Record<T01BuyerLocale, PageData>> = {}

  for (const loc of locales) {
    const cp = COPY_BY_LOCALE[loc].compliance
    privacyLocales[loc] = {
      root: { props: { title: cp.privacyTitle, description: cp.privacyDisclaimer } },
      content: [
        blk('LegalDocument', 't01-privacy-doc', {
          title: cp.privacyTitle,
          effectiveDate: T01_DEFAULT_TODAY,
          templateDisclaimer: cp.privacyDisclaimer,
          body: paragraphDoc(cp.privacyBody),
        }),
      ],
    }
    termsLocales[loc] = {
      root: { props: { title: cp.termsTitle, description: cp.termsDisclaimer } },
      content: [
        blk('LegalDocument', 't01-terms-doc', {
          title: cp.termsTitle,
          effectiveDate: T01_DEFAULT_TODAY,
          templateDisclaimer: cp.termsDisclaimer,
          body: paragraphDoc(cp.termsBody),
        }),
      ],
    }
    notFoundLocales[loc] = {
      root: { props: { title: cp.notFoundTitle, description: cp.notFoundText, noindex: true } },
      content: [
        blk('UtilityMessage', 't01-not-found', {
          kind: 'not-found',
          title: cp.notFoundTitle,
          text: cp.notFoundText,
          actions: [{ label: cp.notFoundCta, link: { kind: 'page', pageId: T01_PAGE_IDS.HOME } }],
        }),
      ],
    }
  }

  return [
    {
      id: T01_PAGE_IDS.PRIVACY,
      type: 'PRIVACY',
      route: '/privacy',
      document: { schemaVersion: SITESPEC_SCHEMA_VERSION, locales: privacyLocales },
    },
    {
      id: T01_PAGE_IDS.TERMS,
      type: 'TERMS',
      route: '/terms',
      document: { schemaVersion: SITESPEC_SCHEMA_VERSION, locales: termsLocales },
    },
    {
      id: T01_PAGE_IDS.NOT_FOUND,
      type: 'NOT_FOUND',
      route: '/not-found',
      document: { schemaVersion: SITESPEC_SCHEMA_VERSION, locales: notFoundLocales },
    },
  ]
}

function localizedMap(locales: readonly T01BuyerLocale[], pick: (c: T01LocaleCopy) => string): Partial<Record<T01BuyerLocale, string>> {
  const out: Partial<Record<T01BuyerLocale, string>> = {}
  for (const loc of locales) {
    out[loc] = pick(COPY_BY_LOCALE[loc])
  }
  return out
}

export function buildT01LightingSiteSpec(options: BuildT01LightingSiteOptions = {}): SiteSpec {
  const locales = options.locales && options.locales.length > 0 ? [...options.locales] : [...T01_BUYER_LOCALES]
  const defaultLocale = options.defaultLocale ?? locales[0] ?? 'en'
  const baseUrl = (options.baseUrl ?? T01_DEFAULT_BASE_URL).trim().replace(/\/+$/, '')

  const templatePages: SitePageInput[] = T01_PAGE_SPECS.map((spec) => {
    const docLocales: Partial<Record<T01BuyerLocale, PageData>> = {}
    for (const loc of locales) {
      docLocales[loc] = buildRolePageData(spec.role, loc, baseUrl, defaultLocale)
    }
    return {
      id: spec.pageId,
      type: spec.pageType,
      route: spec.route,
      document: { schemaVersion: SITESPEC_SCHEMA_VERSION, locales: docLocales },
    }
  })

  const pages: SitePageInput[] = [...templatePages, ...buildCompliancePages(locales)]

  const settings: SiteSettings = {
    schemaVersion: SITESPEC_SCHEMA_VERSION,
    theme: { id: T01_THEME_ID },
    defaultLocale,
    locales,
    header: {
      logo: { assetId: T01_ASSET_IDS.BRAND_LOGO, alt: 'Northlight Architectural Lighting' },
      nav: T01_PAGE_SPECS.map((spec) => ({
        label: localizedMap(locales, (c) => c.navLabels[spec.role]),
        link: { kind: 'page' as const, pageId: spec.pageId },
      })),
      languageSwitcher: true,
      inquiryButton: {
        enabled: true,
        label: localizedMap(locales, (c) => c.inquiryCta),
      },
    },
    footer: {
      columns: [
        {
          title: localizedMap(locales, (c) => c.footerCols[0].title),
          links: [
            { label: localizedMap(locales, (c) => c.footerCols[0].collection), link: { kind: 'page', pageId: T01_PAGE_IDS.COLLECTION } },
            { label: localizedMap(locales, (c) => c.footerCols[0].model), link: { kind: 'page', pageId: T01_PAGE_IDS.MODEL } },
            { label: localizedMap(locales, (c) => c.footerCols[0].customization), link: { kind: 'page', pageId: T01_PAGE_IDS.CUSTOMIZATION } },
          ],
        },
        {
          title: localizedMap(locales, (c) => c.footerCols[1].title),
          links: [
            { label: localizedMap(locales, (c) => c.footerCols[1].about), link: { kind: 'page', pageId: T01_PAGE_IDS.ABOUT } },
            { label: localizedMap(locales, (c) => c.footerCols[1].evidence), link: { kind: 'page', pageId: T01_PAGE_IDS.EVIDENCE } },
            { label: localizedMap(locales, (c) => c.footerCols[1].faq), link: { kind: 'page', pageId: T01_PAGE_IDS.FAQ } },
          ],
        },
        {
          title: localizedMap(locales, (c) => c.footerCols[2].title),
          links: [
            { label: localizedMap(locales, (c) => c.footerCols[2].contact), link: { kind: 'page', pageId: T01_PAGE_IDS.CONTACT } },
            { label: localizedMap(locales, (c) => c.footerCols[2].home), link: { kind: 'page', pageId: T01_PAGE_IDS.HOME } },
          ],
        },
      ],
      legal: {
        privacyPageId: T01_PAGE_IDS.PRIVACY,
        termsPageId: T01_PAGE_IDS.TERMS,
      },
      copyright: localizedMap(locales, (c) => c.copyright),
      social: [],
      aiNotice: false,
    },
    contact: {
      email: 'sales@northlight-lighting.example.com',
      phone: '+86-760-8820-1200',
      whatsapp: '+8613800760120',
    },
    seo: {
      titleTemplate: localizedMap(locales, (c) => c.seoTitleTpl),
      defaultDescription: localizedMap(locales, (c) => c.seoDefaultDesc),
    },
    analytics: {},
  }

  return { settings, pages }
}

export function buildT01LightingCompileInput(options: BuildT01LightingSiteOptions = {}): CompileInput {
  const site = buildT01LightingSiteSpec(options)
  const theme = getBuiltinThemeById(T01_THEME_ID) ?? BUILTIN_THEMES[0]
  if (!theme) throw new Error(`missing builtin lighting theme ${T01_THEME_ID}`)

  return {
    tenantId: options.tenantId ?? T01_DEFAULT_TENANT_ID,
    releaseId: options.releaseId ?? T01_DEFAULT_RELEASE_ID,
    baseUrl: (options.baseUrl ?? T01_DEFAULT_BASE_URL).trim().replace(/\/+$/, ''),
    trustLevel: options.trustLevel ?? 'T2',
    servingState: 'NORMAL',
    today: options.today ?? T01_DEFAULT_TODAY,
    site,
    theme,
    confirmedFacts: buildT01ConfirmedFacts(),
    assets: buildT01Assets(),
    inquiryForm: {
      fields: [
        { key: 'name', labelEn: 'Full name', labelZh: '姓名', required: true },
        { key: 'email', labelEn: 'Business email', labelZh: 'Email', required: true },
        { key: 'company', labelEn: 'Company', labelZh: '公司', required: false },
        { key: 'phone', labelEn: 'Phone / WhatsApp', labelZh: 'Tel / WhatsApp', required: false },
        { key: 'country', labelEn: 'Country / Region', labelZh: 'Country / Region', required: false },
        { key: 'quantity', labelEn: 'Target quantity (pcs)', labelZh: 'MOQ / Pcs', required: false },
        { key: 'model', labelEn: 'Model reference (DL-12)', labelZh: 'Model / DL-12', required: false },
        { key: 'message', labelEn: 'Project specifications', labelZh: '留言', required: true },
      ],
      postSubmitMessageZh: '',
      postSubmitMessageEn: '',
    },
  }
}
