// UI-BY-07b (TPL-T02-APPLIANCE-8P)：买家站 T02 小家电（Home Appliances）8 页
// （Home / Collection / Model / About / Customization / Evidence / FAQ / Contact）
// 三语（en / zh-CN / zh-TW）内置模板、旗舰型号 AF-55（productSku="AF-55"）询盘上下文构建器，
// 以及桌面（2247:16880）与手机（2213:127891）双端条款预览页（对齐 FRZ09-UI-DESKTOP-TERMS 缺文案诚实兜底与 Tokens v2）。
// 对齐 Figma 7mr9fvY1SlHWP3QUu2ndvK 页 10（113:254..113:1700、2247:16880）与页 15 BM/T02（312:132104..312:133394、2213:127891），绑定内置主题 appliance-minimal。

import type { FactRecord, TrustLevel } from '@platform/core'
import { type Link, type PageData, type PageType, SITESPEC_SCHEMA_VERSION, type SitePageInput, type SiteSettings } from '@platform/sitespec'
import type { BuiltinSiteTemplate, SitePageKind, SitePageTemplate } from './builtin-site-templates.ts'
import { BUILTIN_THEMES, getBuiltinThemeById } from './builtin-themes.ts'
import type { CompileInput } from './compiler.ts'
import type { RenderAssetMeta, SiteSpec } from './types.ts'

export const T02_TEMPLATE_ID = 'T02' as const
export const T02_THEME_ID = 'appliance-minimal' as const
export const T02_FLAGSHIP_MODEL = 'AF-55' as const
export const T02_FLAGSHIP_PRODUCT_SKU = 'AF-55' as const
export const T02_BRAND_NAME = 'BRIGHTWAY APPLIANCES' as const
export const T02_DEFAULT_TENANT_ID = '00000000-0000-4000-8000-000000001200'
export const T02_DEFAULT_RELEASE_ID = 'rel-tpl-t02-appliance-8p'
export const T02_DEFAULT_BASE_URL = 'https://brightway-appliances.example.com'
export const T02_DEFAULT_TODAY = '2026-12-16'

export const T02_TERMS_PREVIEW_FIGMA_NODES = Object.freeze({
  desktop: '2247:16880',
  mobile: '2213:127891',
} as const)

export type T02TermsPreviewViewport = keyof typeof T02_TERMS_PREVIEW_FIGMA_NODES

export const T02_BUYER_LOCALES = Object.freeze(['en', 'zh-CN', 'zh-TW'] as const)
export type T02BuyerLocale = (typeof T02_BUYER_LOCALES)[number]

export const T02_PAGE_ROLES = Object.freeze(['Home', 'Collection', 'Model', 'About', 'Customization', 'Evidence', 'FAQ', 'Contact'] as const)
export type T02PageRole = (typeof T02_PAGE_ROLES)[number]

export interface T02PageSpec {
  readonly role: T02PageRole
  readonly kind: SitePageKind
  readonly pageId: string
  readonly pageType: PageType
  readonly route: string
  readonly figmaNodeId: string
  readonly mobileFigmaNodeIds: Readonly<Record<T02BuyerLocale, string>>
  readonly titles: Readonly<Record<T02BuyerLocale, string>>
  readonly headings: Readonly<Record<T02BuyerLocale, string>>
}

export const T02_PAGE_IDS = Object.freeze({
  HOME: '00000000-0000-4000-8000-000000001201',
  COLLECTION: '00000000-0000-4000-8000-000000001202',
  MODEL: '00000000-0000-4000-8000-000000001203',
  ABOUT: '00000000-0000-4000-8000-000000001204',
  CUSTOMIZATION: '00000000-0000-4000-8000-000000001205',
  EVIDENCE: '00000000-0000-4000-8000-000000001206',
  FAQ: '00000000-0000-4000-8000-000000001207',
  CONTACT: '00000000-0000-4000-8000-000000001208',
  PRIVACY: '00000000-0000-4000-8000-000000001209',
  TERMS: '00000000-0000-4000-8000-000000001210',
  NOT_FOUND: '00000000-0000-4000-8000-000000001211',
} as const)

const T02_CATEGORY_IDS = Object.freeze({
  AIR_FRYERS: '00000000-0000-4000-8000-000000001221',
  KETTLES_BREWERS: '00000000-0000-4000-8000-000000001222',
  BLENDERS_PREP: '00000000-0000-4000-8000-000000001223',
} as const)

const T02_ASSET_IDS = Object.freeze({
  BRAND_LOGO: '00000000-0000-4000-8000-000000001231',
  HERO_APPLIANCE: '00000000-0000-4000-8000-000000001232',
  AF55_FRONT: '00000000-0000-4000-8000-000000001233',
  AF55_BASKET: '00000000-0000-4000-8000-000000001234',
  AF55_PANEL: '00000000-0000-4000-8000-000000001235',
  AF55_DIMENSIONS: '00000000-0000-4000-8000-000000001236',
  FACTORY_INJECTION: '00000000-0000-4000-8000-000000001237',
  FACTORY_SAFETY_LAB: '00000000-0000-4000-8000-000000001238',
} as const)

const T02_FACT_IDS = Object.freeze({
  AF55_POWER: '00000000-0000-4000-8000-000000001241',
  AF55_CAPACITY: '00000000-0000-4000-8000-000000001242',
  AF55_VOLTAGE: '00000000-0000-4000-8000-000000001243',
  AF55_TEMP_RANGE: '00000000-0000-4000-8000-000000001244',
  AF55_NOISE: '00000000-0000-4000-8000-000000001245',
  AF55_FOOD_CONTACT: '00000000-0000-4000-8000-000000001246',
  FACILITY_AREA: '00000000-0000-4000-8000-000000001247',
  MONTHLY_OUTPUT: '00000000-0000-4000-8000-000000001248',
  ONTIME_RATE: '00000000-0000-4000-8000-000000001249',
  CERT_CE: '00000000-0000-4000-8000-000000001250',
  CERT_CB: '00000000-0000-4000-8000-000000001251',
  CERT_LFGB: '00000000-0000-4000-8000-000000001252',
  CERT_ERP_ROHS: '00000000-0000-4000-8000-000000001253',
  CERT_ISO9001: '00000000-0000-4000-8000-000000001254',
} as const)

export const T02_PAGE_SPECS: readonly T02PageSpec[] = Object.freeze([
  Object.freeze({
    role: 'Home',
    kind: 'home',
    pageId: T02_PAGE_IDS.HOME,
    pageType: 'HOME',
    route: '/',
    figmaNodeId: '113:255',
    mobileFigmaNodeIds: Object.freeze({ en: '312:132104', 'zh-CN': '312:132606', 'zh-TW': '312:133108' }),
    titles: Object.freeze({
      en: 'Smart Kitchen & Small Home Appliances OEM',
      'zh-CN': '厨房与生活小家电外贸智造',
      'zh-TW': '廚房與生活小家電外貿製造',
    }),
    headings: Object.freeze({
      en: 'Countertop Kitchen Appliances Engineered for Global Retail Brands',
      'zh-CN': '面向全球零售品牌的高可靠厨房小家电制造',
      'zh-TW': '面向全球零售品牌的高可靠廚房小家電製造',
    }),
  }),
  Object.freeze({
    role: 'Collection',
    kind: 'products',
    pageId: T02_PAGE_IDS.COLLECTION,
    pageType: 'CUSTOM',
    route: '/products',
    figmaNodeId: '113:516',
    mobileFigmaNodeIds: Object.freeze({ en: '312:132141', 'zh-CN': '312:132643', 'zh-TW': '312:133145' }),
    titles: Object.freeze({
      en: 'Kitchen & Home Appliance Collection',
      'zh-CN': '厨房与生活小家电产品列表',
      'zh-TW': '廚房與生活小家電產品列表',
    }),
    headings: Object.freeze({
      en: 'Digital Air Fryer and Countertop Appliance Collection',
      'zh-CN': '数显空气炸锅与台面厨电系列',
      'zh-TW': '數位氣炸鍋與檯面廚電系列',
    }),
  }),
  Object.freeze({
    role: 'Model',
    kind: 'product',
    pageId: T02_PAGE_IDS.MODEL,
    pageType: 'CUSTOM',
    route: '/products/af-55',
    figmaNodeId: '113:673',
    mobileFigmaNodeIds: Object.freeze({ en: '312:132186', 'zh-CN': '312:132688', 'zh-TW': '312:133190' }),
    titles: Object.freeze({
      en: '5.5L Digital Air Fryer AF-55',
      'zh-CN': '5.5L 数显空气炸锅 AF-55',
      'zh-TW': '5.5L 數位氣炸鍋 AF-55',
    }),
    headings: Object.freeze({
      en: '5.5L Digital Air Fryer AF-55',
      'zh-CN': '5.5L 数显空气炸锅 AF-55',
      'zh-TW': '5.5L 數位氣炸鍋 AF-55',
    }),
  }),
  Object.freeze({
    role: 'About',
    kind: 'factory',
    pageId: T02_PAGE_IDS.ABOUT,
    pageType: 'ABOUT',
    route: '/about',
    figmaNodeId: '113:939',
    mobileFigmaNodeIds: Object.freeze({ en: '312:132231', 'zh-CN': '312:132733', 'zh-TW': '312:133235' }),
    titles: Object.freeze({
      en: 'About Brightway Appliances Factory',
      'zh-CN': '小家电工厂与公司介绍',
      'zh-TW': '小家電工廠與公司介紹',
    }),
    headings: Object.freeze({
      en: 'In-House Injection Molding, Heating Assembly and Safety Testing Lab',
      'zh-CN': '自有注塑车间、发热总装产线与安规实验室',
      'zh-TW': '自有射出成型車間、發熱總裝產線與安規實驗室',
    }),
  }),
  Object.freeze({
    role: 'Customization',
    kind: 'oem',
    pageId: T02_PAGE_IDS.CUSTOMIZATION,
    pageType: 'OEM',
    route: '/customization',
    figmaNodeId: '113:1133',
    mobileFigmaNodeIds: Object.freeze({ en: '312:132272', 'zh-CN': '312:132774', 'zh-TW': '312:133276' }),
    titles: Object.freeze({
      en: 'OEM & ODM Small Appliance Customization',
      'zh-CN': 'OEM 与 ODM 小家电定制工程',
      'zh-TW': 'OEM 與 ODM 小家電客製工程',
    }),
    headings: Object.freeze({
      en: 'OEM and ODM Regional Voltage, Plug, UI Panel and Gift-Box Customization',
      'zh-CN': 'OEM / ODM 多国电压插头、触控面板与彩盒定制',
      'zh-TW': 'OEM / ODM 多國電壓插頭、觸控面板與彩盒客製',
    }),
  }),
  Object.freeze({
    role: 'Evidence',
    kind: 'certifications',
    pageId: T02_PAGE_IDS.EVIDENCE,
    pageType: 'FACTORY',
    route: '/evidence',
    figmaNodeId: '113:1339',
    mobileFigmaNodeIds: Object.freeze({ en: '312:132311', 'zh-CN': '312:132813', 'zh-TW': '312:133315' }),
    titles: Object.freeze({
      en: 'Appliance Safety & Food-Contact Evidence',
      'zh-CN': '安规认证与食品接触检测证据',
      'zh-TW': '安規認證與食品接觸檢測證據',
    }),
    headings: Object.freeze({
      en: 'Verified CE, CB, LFGB Food-Contact and Life-Test Evidence',
      'zh-CN': '已核验 CE、CB、LFGB 食品接触与寿命测试证据',
      'zh-TW': '已核驗 CE、CB、LFGB 食品接觸與壽命測試證據',
    }),
  }),
  Object.freeze({
    role: 'FAQ',
    kind: 'resources',
    pageId: T02_PAGE_IDS.FAQ,
    pageType: 'FAQ',
    route: '/faq',
    figmaNodeId: '113:1532',
    mobileFigmaNodeIds: Object.freeze({ en: '312:132350', 'zh-CN': '312:132852', 'zh-TW': '312:133354' }),
    titles: Object.freeze({
      en: 'FAQ & Appliance Compliance Documents',
      'zh-CN': '常见问题与家电技术资料',
      'zh-TW': '常見問題與家電技術資料',
    }),
    headings: Object.freeze({
      en: 'Small Appliance Trade FAQ and Regional Plug Guides',
      'zh-CN': '小家电外贸常见问题与多国插头安规指南',
      'zh-TW': '小家電外貿常見問題與多國插頭安規指南',
    }),
  }),
  Object.freeze({
    role: 'Contact',
    kind: 'contact',
    pageId: T02_PAGE_IDS.CONTACT,
    pageType: 'CONTACT',
    route: '/contact',
    figmaNodeId: '113:1700',
    mobileFigmaNodeIds: Object.freeze({ en: '312:132390', 'zh-CN': '312:132892', 'zh-TW': '312:133394' }),
    titles: Object.freeze({
      en: 'Contact Brightway Appliance Export Desk',
      'zh-CN': '联系小家电外贸业务团队',
      'zh-TW': '聯絡小家電外貿業務團隊',
    }),
    headings: Object.freeze({
      en: 'Request AF-55 Quotation and Engineering Sample',
      'zh-CN': '提交 AF-55 采购询盘与工程样机申请',
      'zh-TW': '送出 AF-55 採購詢價與工程樣機申請',
    }),
  }),
])

type T02RawBlock = readonly [figma: string, figmaStyle: string, blockType: string | null]

function t02Page(kind: SitePageKind, figmaNodeId: string, blocks: readonly T02RawBlock[]): SitePageTemplate {
  return Object.freeze({
    kind,
    figmaNodeId,
    blocks: Object.freeze(blocks.map(([figma, figmaStyle, blockType]) => Object.freeze({ figma, figmaStyle, blockType }))),
  })
}

const T02_PAGES: readonly SitePageTemplate[] = Object.freeze([
  t02Page('home', '113:255', [
    ['Announcement', 'Promo', 'Announcement'],
    ['Header', 'Classic', 'Header'],
    ['Hero', 'Full-bleed', 'Hero'],
    ['Showcase', 'Logo Marquee', 'Showcase'],
    ['Trust', 'Stats Band', 'FactoryStats'],
    ['Categories', 'Tiles', 'CategoryGrid'],
    ['Products', 'Grid', 'ProductGrid'],
    ['Features', 'Cards', 'FeatureStrip'],
    ['Video', 'Split', 'Video'],
    ['Showcase', 'Event Countdown', 'Showcase'],
    ['Trust', 'Certificates', 'CertificateWall'],
    ['Blog', 'Card Grid', 'ArticleList'],
    ['Global Trade', 'Export Map', 'GlobalTrade'],
    ['Inquiry', 'CTA Banner', 'CtaBanner'],
    ['Subscribe', 'Inline', 'Subscribe'],
    ['Footer', 'Columns', 'Footer'],
  ]),
  t02Page('products', '113:516', [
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
  t02Page('product', '113:673', [
    ['Header', 'Classic', 'Header'],
    ['Purchase', 'Buy Box', 'Purchase'],
    ['Specs', 'Table', 'SpecTable'],
    ['Purchase', 'Trade Terms', 'Purchase'],
    ['Video', 'Split', 'Video'],
    ['Downloads', 'List', 'DownloadList'],
    ['Products', 'Spec Cards', 'ProductGrid'],
    ['Social', 'Share Bar', 'ShareBar'],
    ['Catalog', 'Buyer Reviews', 'Catalog'],
    ['FAQ', 'Accordion', 'Faq'],
    ['Inquiry · model request', 'Split Form', 'InquiryForm'],
    ['Footer', 'Columns', 'Footer'],
  ]),
  t02Page('factory', '113:939', [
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
  t02Page('oem', '113:1133', [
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
  t02Page('certifications', '113:1339', [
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
  t02Page('resources', '113:1532', [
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
  t02Page('contact', '113:1700', [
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

export const T02_APPLIANCE_TEMPLATE: BuiltinSiteTemplate = Object.freeze({
  id: T02_TEMPLATE_ID,
  industry: 'small_appliance',
  name: Object.freeze({ 'zh-CN': '小家电', en: 'Home Appliances' }),
  figmaThemeMode: 'Fresh',
  figmaLabelNodeId: '113:254',
  themeId: T02_THEME_ID,
  pages: T02_PAGES,
})

export interface BuildT02ModelInquiryHrefOptions {
  readonly baseUrl?: string
  readonly locale?: T02BuyerLocale
  readonly defaultLocale?: T02BuyerLocale
  readonly productSku?: string
  readonly model?: string
  readonly contactRoute?: string
}

export interface T02InquiryContext {
  readonly templateId: typeof T02_TEMPLATE_ID
  readonly brandName: typeof T02_BRAND_NAME
  readonly productSku: string
  readonly model: string
  readonly locale: T02BuyerLocale
  readonly href: string
}

export function buildT02ModelInquiryHref(options: BuildT02ModelInquiryHrefOptions = {}): string {
  const baseUrl = (options.baseUrl ?? T02_DEFAULT_BASE_URL).trim().replace(/\/+$/, '')
  const locale = options.locale ?? 'en'
  const defaultLocale = options.defaultLocale ?? 'en'
  const resolvedSku = (options.productSku ?? options.model ?? T02_FLAGSHIP_PRODUCT_SKU).trim() || T02_FLAGSHIP_PRODUCT_SKU
  const resolvedModel = (options.model ?? resolvedSku).trim() || resolvedSku
  const rawContactRoute = options.contactRoute ?? '/contact'
  const cleanRoute = rawContactRoute.startsWith('/') ? rawContactRoute : `/${rawContactRoute}`
  const localizedPath = locale === defaultLocale ? cleanRoute : cleanRoute === '/' ? `/${locale}` : `/${locale}${cleanRoute}`
  const params = new URLSearchParams({
    productSku: resolvedSku,
    model: resolvedModel,
  })
  return `${baseUrl}${localizedPath}?${params.toString()}#inquiry`
}

export function buildT02InquiryContext(options: BuildT02ModelInquiryHrefOptions = {}): T02InquiryContext {
  const locale = options.locale ?? 'en'
  const productSku = (options.productSku ?? options.model ?? T02_FLAGSHIP_PRODUCT_SKU).trim() || T02_FLAGSHIP_PRODUCT_SKU
  const model = (options.model ?? productSku).trim() || productSku
  return Object.freeze({
    templateId: T02_TEMPLATE_ID,
    brandName: T02_BRAND_NAME,
    productSku,
    model,
    locale,
    href: buildT02ModelInquiryHref({ ...options, locale, productSku, model }),
  })
}

export function buildT02ConfirmedFacts(): ReadonlyMap<string, FactRecord> {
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
  const rangeFact = (id: string, subjectType: FactRecord['subjectType'], attributeKey: string, min: number, max: number, unit?: string): FactRecord => ({
    id,
    subjectType,
    subjectId: null,
    attributeKey,
    value: unit ? { t: 'range', min, max, unit } : { t: 'range', min, max },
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
    [T02_FACT_IDS.AF55_POWER, numberFact(T02_FACT_IDS.AF55_POWER, 'PRODUCT', 'rated_power', 1500, 'W')],
    [T02_FACT_IDS.AF55_CAPACITY, numberFact(T02_FACT_IDS.AF55_CAPACITY, 'PRODUCT', 'capacity', 5.5, 'L')],
    [T02_FACT_IDS.AF55_VOLTAGE, textFact(T02_FACT_IDS.AF55_VOLTAGE, 'PRODUCT', 'rated_voltage_frequency', '100-120V / 220-240V, 50/60Hz')],
    [T02_FACT_IDS.AF55_TEMP_RANGE, rangeFact(T02_FACT_IDS.AF55_TEMP_RANGE, 'PRODUCT', 'temperature_range_c', 80, 200, '°C')],
    [T02_FACT_IDS.AF55_NOISE, numberFact(T02_FACT_IDS.AF55_NOISE, 'PRODUCT', 'noise_level_db', 52, 'dB(A)')],
    [T02_FACT_IDS.AF55_FOOD_CONTACT, textFact(T02_FACT_IDS.AF55_FOOD_CONTACT, 'PRODUCT', 'food_contact_material', 'LFGB / EC 1935/2004')],
    [T02_FACT_IDS.FACILITY_AREA, numberFact(T02_FACT_IDS.FACILITY_AREA, 'FACTORY', 'facility_area_m2', 24000, 'm²')],
    [T02_FACT_IDS.MONTHLY_OUTPUT, numberFact(T02_FACT_IDS.MONTHLY_OUTPUT, 'FACTORY', 'monthly_capacity_pcs', 180000, 'pcs')],
    [T02_FACT_IDS.ONTIME_RATE, numberFact(T02_FACT_IDS.ONTIME_RATE, 'FACTORY', 'ontime_dispatch_pct', 98.8, '%')],
    [T02_FACT_IDS.CERT_CE, textFact(T02_FACT_IDS.CERT_CE, 'CERTIFICATE', 'cert_ce_lvd_emc', 'CE-LVD/EMC · CE-2026-AF55-61204', '2028-12-31')],
    [T02_FACT_IDS.CERT_CB, textFact(T02_FACT_IDS.CERT_CB, 'CERTIFICATE', 'cert_cb_scheme', 'CB Scheme · CB-2026-AF55-39018', '2028-12-31')],
    [T02_FACT_IDS.CERT_LFGB, textFact(T02_FACT_IDS.CERT_LFGB, 'CERTIFICATE', 'cert_lfgb', 'LFGB · LFGB-2026-AF55-50412', '2028-12-31')],
    [T02_FACT_IDS.CERT_ERP_ROHS, textFact(T02_FACT_IDS.CERT_ERP_ROHS, 'CERTIFICATE', 'cert_erp_rohs', 'RoHS & ErP · ERP-2026-AF55-71829', '2028-12-31')],
    [T02_FACT_IDS.CERT_ISO9001, textFact(T02_FACT_IDS.CERT_ISO9001, 'CERTIFICATE', 'cert_iso9001', 'ISO 9001:2015 · CN26-18420', '2028-12-31')],
  ])
}

export function buildT02Assets(): ReadonlyMap<string, RenderAssetMeta> {
  const mk = (id: string, publicPath: string, width: number, height: number, altText: string, hexChar: string): RenderAssetMeta => ({
    id,
    publicPath,
    width,
    height,
    altText,
    contentSha256: hexChar.repeat(64),
  })
  return new Map<string, RenderAssetMeta>([
    [T02_ASSET_IDS.BRAND_LOGO, mk(T02_ASSET_IDS.BRAND_LOGO, '/media/t02-brightway-logo.svg', 168, 40, 'Brightway Home Appliances', '1')],
    [T02_ASSET_IDS.HERO_APPLIANCE, mk(T02_ASSET_IDS.HERO_APPLIANCE, '/media/t02-hero-air-fryer.webp', 1440, 810, 'Countertop digital air fryer AF-55', '2')],
    [T02_ASSET_IDS.AF55_FRONT, mk(T02_ASSET_IDS.AF55_FRONT, '/media/af-55-front.webp', 960, 960, '5.5L Digital Air Fryer AF-55 front view', '3')],
    [T02_ASSET_IDS.AF55_BASKET, mk(T02_ASSET_IDS.AF55_BASKET, '/media/af-55-basket.webp', 960, 960, 'AF-55 non-stick crisper basket view', '4')],
    [T02_ASSET_IDS.AF55_PANEL, mk(T02_ASSET_IDS.AF55_PANEL, '/media/af-55-panel.webp', 960, 720, 'AF-55 capacitive touch control panel', '5')],
    [T02_ASSET_IDS.AF55_DIMENSIONS, mk(T02_ASSET_IDS.AF55_DIMENSIONS, '/media/af-55-dimensions.webp', 960, 720, 'AF-55 housing dimension diagram', '6')],
    [
      T02_ASSET_IDS.FACTORY_INJECTION,
      mk(T02_ASSET_IDS.FACTORY_INJECTION, '/media/t02-factory-injection.webp', 1200, 800, 'Appliance housing injection workshop', '7'),
    ],
    [
      T02_ASSET_IDS.FACTORY_SAFETY_LAB,
      mk(T02_ASSET_IDS.FACTORY_SAFETY_LAB, '/media/t02-factory-safety-lab.webp', 1200, 800, 'Electrical hi-pot and thermal safety lab', '8'),
    ],
  ])
}

interface T02TermsPreviewCopy {
  readonly title: string
  readonly badge: string
  readonly missingNotice: string
  readonly sectionTitle: string
  readonly tableCaption: string
  readonly rowBrandLabel: string
  readonly rowModelLabel: string
  readonly rowLocaleLabel: string
  readonly rowLocaleValue: string
  readonly rowStatusLabel: string
  readonly rowStatusMissing: string
  readonly rowStatusApproved: string
  readonly backLabel: string
  readonly skipToMain: string
  readonly langNavLabel: string
  readonly footerNote: string
}

interface T02LocaleCopy {
  readonly crumbHome: string
  readonly navLabels: Readonly<Record<T02PageRole, string>>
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
    readonly dlPlugMatrix: string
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
    readonly optVoltage: string
    readonly optPlug: string
    readonly optFinish: string
    readonly safetyNote: string
    readonly inquireAf55Cta: string
    readonly jumpFormCta: string
    readonly galleryTitle: string
    readonly galleryAlts: readonly [string, string, string, string]
    readonly specTitle: string
    readonly specLabels: readonly [string, string, string, string, string, string]
    readonly dlTitle: string
    readonly dlLfgb: string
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
    readonly dlCbReport: string
    readonly dlLfgbReport: string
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
    readonly dlPackingSpec: string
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
    readonly notFoundTitle: string
    readonly notFoundText: string
    readonly notFoundCta: string
  }
  readonly termsPreview: T02TermsPreviewCopy
}

const COPY_BY_LOCALE: Readonly<Record<T02BuyerLocale, T02LocaleCopy>> = {
  en: {
    crumbHome: 'Home',
    navLabels: {
      Home: 'Home',
      Collection: 'Collection',
      Model: 'Model AF-55',
      About: 'About',
      Customization: 'Customization',
      Evidence: 'Evidence',
      FAQ: 'FAQ',
      Contact: 'Contact',
    },
    inquiryCta: 'Inquire AF-55',
    footerCols: [
      { title: 'Appliances', collection: 'All Appliances', model: 'AF-55 Air Fryer', customization: 'OEM & ODM' },
      { title: 'Factory & Proof', about: 'About Factory', evidence: 'Safety Evidence', faq: 'FAQ & Plug Guides' },
      { title: 'Export Desk', contact: 'Request AF-55 Quote', home: 'Overview' },
    ],
    copyright: 'BRIGHTWAY APPLIANCES Co., Ltd. All rights reserved.',
    seoTitleTpl: '%s · BRIGHTWAY APPLIANCES',
    seoDefaultDesc: 'Countertop kitchen and small home appliance OEM manufacturer with CE, CB, RoHS, ErP and LFGB food-contact verification.',
    home: {
      description:
        'Digital air fryers, rapid electric kettles, and food-prep appliances manufactured with verified safety compliance for global retail brands.',
      announcement: 'Flagship 5.5L Digital Air Fryer AF-55 with CB, CE & LFGB food-contact reports and 7-day regional voltage samples.',
      announcementCta: 'Inspect AF-55',
      eyebrow: 'T02 Home Appliances · BRIGHTWAY APPLIANCES',
      subheadline: '360-degree rapid convection heating, LFGB food-contact non-stick baskets, and multi-region 100V-240V plug engineering.',
      heroImgAlt: '5.5L Digital Air Fryer AF-55 on a modern kitchen countertop',
      primaryCta: 'Inquire about AF-55',
      secondaryCta: 'View AF-55 Specs',
      features: [
        { title: 'Dual-NTC Thermal Control', text: '80-200 °C PID temperature regulation with automatic drawer micro-switch power cutoff.' },
        { title: 'LFGB Food-Contact Basket', text: 'Detachable 5.5 L crisper drawer tested to LFGB and EC 1935/2004 food-contact material standards.' },
        { title: 'Multi-Region Plug Tooling', text: 'Pre-certified Type A/B, C/F, G, and I cord sets for North America, Europe, UK, and APAC.' },
      ],
      statsTitle: 'Verified Appliance Manufacturing Capacity',
      statArea: 'Production Campus',
      statCapacity: 'Monthly Appliance Output',
      statOntime: 'On-Schedule Container Dispatch',
      catTitle: 'Core Small Appliance Product Lines',
      cats: [
        {
          name: 'Digital Air Fryers',
          summary: 'AF-55 5.5L flagship series from 3.5L compact to 8.0L dual-zone.',
          alt: '5.5L Digital Air Fryer AF-55 front view',
        },
        {
          name: 'Temperature-Control Kettles',
          summary: 'Double-wall 304 stainless steel kettles with boil-dry auto shutoff.',
          alt: 'AF-55 non-stick crisper basket view',
        },
        {
          name: 'Countertop Food Prep',
          summary: 'Low-noise blenders and compact choppers engineered for retail private label.',
          alt: 'AF-55 capacitive touch control panel',
        },
      ],
      ctaHeadline: 'Planning a private-label program around model AF-55?',
      ctaText: 'Share target market voltage, plug configuration, and annual volume to receive an FOB container quotation within one business day.',
      ctaLabel: 'Request AF-55 Quote',
    },
    collection: {
      description: 'Compare digital air fryers and countertop kitchen appliances by basket capacity, rated wattage, voltage range, and container loading.',
      intro: 'Structured technical comparison across our export air fryer and countertop kitchen appliance lineup.',
      catTitle: 'Appliance Categories',
      matrixTitle: 'Countertop Air Fryer Series Matrix',
      matrixHeaders: ['SKU', 'Capacity', 'Rated Power', 'Voltage Options', '40HQ Loading'],
      matrixRows: [
        ['AF-55', '5.5 L', '1,500 W', '120V 60Hz / 220-240V 50/60Hz', '2,180 pcs'],
        ['AF-40', '4.0 L', '1,350 W', '100V / 120V / 220-240V', '2,640 pcs'],
        ['AF-80D', '8.0 L (4L+4L)', '1,700 W', '120V 60Hz / 220-240V 50/60Hz', '1,420 pcs'],
      ],
      dlTitle: 'Lineup Catalogs & Plug Compliance Matrices',
      dlCatalog: 'Brightway Kitchen Appliances Export Catalog 2026',
      dlPlugMatrix: 'AF-55 Regional Voltage, Plug & Cord Specification',
      ctaHeadline: 'Evaluating flagship SKU AF-55 for retail distribution?',
      ctaText: 'Open the pre-tagged AF-55 inquiry desk with productSku AF-55 attached automatically.',
      ctaLabel: 'Inquire SKU AF-55',
    },
    model: {
      description: 'Confirmed electrical specifications, LFGB food-contact evidence, regional plug options, and factory RFQ for 5.5L Digital Air Fryer AF-55.',
      intro:
        '1,500 W rapid-air countertop fryer featuring a 5.5 L LFGB-compliant crisper basket, 80-200 °C digital touch presets, and 52 dB(A) low-noise airflow.',
      buyTitle: 'AF-55 OEM Sample & Container Order Configuration',
      buySubtitle: 'Select destination voltage, certified power plug, and housing trim before submitting your AF-55 quotation request.',
      moq: '500 pcs',
      leadTime: 'Lead time: 7 business days sample / 25 business days mass production',
      optVoltage: 'Rated Voltage',
      optPlug: 'Regional Plug',
      optFinish: 'Housing Finish',
      safetyNote: 'Proforma invoices and regional compliance checklists are confirmed in writing prior to hosted deposit settlement.',
      inquireAf55Cta: 'Inquire AF-55 on Export Desk',
      jumpFormCta: 'Send AF-55 RFQ Below',
      galleryTitle: 'AF-55 Exterior, Crisper Basket & Touch UI Views',
      galleryAlts: [
        '5.5L Digital Air Fryer AF-55 front view',
        'AF-55 removable LFGB food-contact crisper basket',
        'AF-55 digital touch temperature and timer panel',
        'AF-55 external dimensions and carton layout diagram',
      ],
      specTitle: 'Confirmed Technical Specifications (SKU AF-55)',
      specLabels: [
        'Rated Power',
        'Basket Capacity',
        'Rated Voltage & Frequency',
        'Temperature Control Range',
        'Operating Noise Level',
        'Food-Contact Compliance',
      ],
      dlTitle: 'AF-55 Engineering & Compliance Files',
      dlLfgb: 'AF-55 LFGB & EC 1935/2004 Food-Contact Summary',
      dlSpec: 'AF-55 Electrical & Carton Packing Specification',
      faqTitle: 'AF-55 Product & OEM Q&A',
      faqs: [
        {
          q: 'Can AF-55 be supplied in both 120V North American and 230V European configurations?',
          a: 'Yes. AF-55 is engineered with dedicated 120V 60Hz (ETL cord set) and 220-240V 50/60Hz (VDE / BS1363 / SAA cord set) heating assemblies.',
        },
        {
          q: 'What private-label customizations are available for SKU AF-55?',
          a: 'Custom Pantone housing injection, silkscreen logo, localized UI icon overlays, multilingual manuals, and 5-ply retail gift boxes start at 500 pcs.',
        },
      ],
      formTitle: 'Inquire about AF-55',
      formIntro: 'Product SKU AF-55 is attached to this inquiry. Share target market voltage, plug type, packaging artwork needs, and order quantity.',
      formSubmit: 'Send AF-55 Inquiry',
      formSuccess: 'Your AF-55 inquiry has been recorded. Our appliance export engineer will reply within one business day.',
      formConsent: 'I agree to the processing of my business contact details to respond to this AF-55 inquiry.',
    },
    about: {
      description:
        'Inside Brightway Appliances 24,000 m² small appliance manufacturing base: precision injection molding, automated assembly, and safety testing.',
      intro: 'Integrated plastic housing molding, metal stamping, PCB assembly, and 100% hi-pot electrical testing under ISO 9001:2015 management.',
      storyTitle: 'Engineered for Repeatable High-Volume Appliance Launches',
      storySummary: 'Every AF-55 production lot passes earth-continuity, dielectric withstand, power-draw, and thermal-cutoff verification on the line.',
      storyParagraphs: [
        'Located in Shunde home appliance manufacturing hub, BRIGHTWAY APPLIANCES partners with supermarket chains, kitchenware importers, and DTC appliance brands across 45+ countries.',
        'In-house mold maintenance, automated coil winding, and an accredited thermal-endurance laboratory keep sample turnarounds predictable and container shipments on schedule.',
      ],
      galleryTitle: 'Injection Workshop & Electrical Safety Lab',
      galleryCaptions: ['Automated injection molding for heat-resistant appliance housings', 'Hi-pot, earth-continuity, and 500-cycle thermal endurance lab'],
      timelineTitle: 'Factory Development Milestones',
      milestones: [
        {
          year: '2016',
          headline: 'Countertop Heating Appliance Plant',
          detail: 'Commissioned 12 injection presses and 4 high-speed air fryer assembly lines.',
        },
        { year: '2021', headline: 'In-House Thermal & ErP Lab', detail: 'Added standby-power, abnormal-operation, and food-contact migration pre-testing.' },
        { year: '2025', headline: 'AF-55 Modular Platform Launch', detail: 'Released 5.5 L low-noise airflow chassis supporting multi-region 100V-240V SKUs.' },
      ],
      ctaHeadline: 'Book a factory audit or request AF-55 evaluation samples',
      ctaText: 'Connect with our export engineering desk to review production schedules and quality control records.',
      ctaLabel: 'Contact Export Team',
    },
    customization: {
      description: 'OEM and ODM small appliance customization covering voltage, plugs, housing colors, touch UI presets, and retail gift-box engineering.',
      intro: 'Structured four-stage OEM/ODM workflow from regional electrical specification to drop-tested retail master cartons.',
      processTitle: '4-Step Small Appliance OEM / ODM Workflow',
      steps: [
        {
          title: 'Regional Spec Alignment',
          description: 'Lock voltage, plug standard, cooking presets, and target compliance marks for AF-55.',
          leadTime: '2 days',
        },
        {
          title: 'UI, Color & Gift-Box Proof',
          description: 'Deliver Pantone housing plaques, touch-panel film artwork, and dieline proofs.',
          leadTime: '5 days',
        },
        {
          title: 'Working Sample & Safety Check',
          description: 'Assemble golden AF-55 samples with temperature-rise and hi-pot verification.',
          leadTime: '7 days',
        },
        {
          title: 'Pilot Run & Container Loading',
          description: 'Execute AQL pre-shipment inspection, drop-test cartons, and book vessel space.',
          leadTime: '25 days',
        },
      ],
      matrixTitle: 'AF-55 OEM / ODM Customization Tiers',
      matrixHeaders: ['Customization Scope', 'Standard MOQ', 'Engineering Deliverables'],
      matrixRows: [
        ['Silkscreen Logo + Multilingual Manual + Gift Box', '500 pcs', 'Print dielines, ISTA-1A carton spec & golden sample'],
        ['Custom Pantone Housing + Localized Touch Icons', '1,000 pcs', 'Color masterbatch plaques & customized LED touch film'],
        ['ODM Industrial Design & New Basket Tooling', '3,000 pcs', '3D CAD, DFM mold flow report & CB/CE test coordination'],
      ],
      faqTitle: 'OEM & Packaging Engineering FAQ',
      faqs: [
        {
          q: 'Do you support ISTA mail-order packaging for e-commerce channels?',
          a: 'Yes. Molded pulp or reinforced honeycomb inserts with 5-ply double-wall mail-order cartons pass standard drop tests for parcel fulfillment.',
        },
        {
          q: 'Can cooking preset icons on AF-55 be localized for different regions?',
          a: 'Yes. Touch-screen light-guide masks and NTC time-temperature curves can be tailored to regional recipes from 1,000 pcs.',
        },
      ],
      ctaHeadline: 'Ready to customize AF-55 for your brand?',
      ctaText: 'Submit your target voltage, plug type, and artwork requirements for a tailored OEM schedule.',
      ctaLabel: 'Start AF-55 OEM Inquiry',
    },
    evidence: {
      description: 'Verified CB, CE-LVD/EMC, RoHS, ErP, LFGB food-contact reports, and four-stage production quality control for Brightway small appliances.',
      intro: 'Traceable compliance certificates and 100% inline electrical safety testing for every export container.',
      certWallTitle: 'Verified Appliance Safety & Management Certificates',
      qcTitle: 'Four-Stage Appliance Quality Assurance',
      qcIntro: 'From incoming thermostat calibration to container loading AQL inspection, every AF-55 unit is serialized by batch.',
      qcCheckpoints: [
        { title: 'IQC Component Screening', detail: '100% batch verification on NTC sensors, thermal fuses, power cords, and non-stick coatings.' },
        { title: '100% Inline Electrical Safety', detail: 'Automated hi-pot, insulation resistance, earth continuity, and wattage tolerance check.' },
        { title: 'Burn-In & Thermal Cutoff Audit', detail: 'Full-load heating aging plus drawer micro-switch and boil-dry/overheat cutoff sampling.' },
        { title: 'FQC Salt-Spray, Cross-Hatch & Drop Test', detail: 'Coating adhesion test on baskets and carton vibration/drop testing before sealing.' },
      ],
      dlTitle: 'Certificate & Test Report Summaries',
      dlCbReport: 'AF-55 IEC 60335-2-9 CB & CE-LVD/EMC Verification Summary',
      dlLfgbReport: 'AF-55 LFGB & EC 1935/2004 Food-Contact Migration Summary',
      ctaHeadline: 'Need full certificate copies for customs or retail onboarding?',
      ctaText: 'Request the complete AF-55 compliance dossier from our export documentation team.',
      ctaLabel: 'Request AF-55 Dossier',
    },
    faq: {
      description: 'Frequently asked questions on MOQ, voltage and plug standards, spare parts ratio, warranty support, and appliance trade exhibitions.',
      intro: 'Answers to common buyer questions on electrical compliance, OEM lead times, after-sales spare parts, and container logistics.',
      faqTitle: 'Appliance Export & Compliance FAQ',
      faqs: [
        {
          q: 'Which regional voltage and plug combinations are stocked for AF-55?',
          a: 'We build 120V Type A/B, 220-240V EU Type C/F, UK Type G, AU Type I, and 100V JP Type A versions matched to destination rules.',
        },
        {
          q: 'Do container orders include free critical spare parts?',
          a: 'Standard 40HQ shipments include 1% FOC critical spare parts (PCBs, NTC sensors, micro-switches, and silicone feet) for local service centers.',
        },
        {
          q: 'How are food-contact materials documented for EU and German importers?',
          a: 'All food-zone baskets and racks carry LFGB and EC 1935/2004 test reports; we never make unpermitted regulatory claims.',
        },
        {
          q: 'What trade terms and payment milestones are supported?',
          a: 'We support FOB Shenzhen/Guangzhou, CIF, and EXW with written Proforma Invoice confirmation.',
        },
      ],
      dlTitle: 'Buyer Reference Guides',
      dlGuide: 'Global Small Appliance Voltage & Plug Reference Guide',
      dlPackingSpec: 'AF-55 Master Carton & Container Loading Plan',
      showsTitle: 'Upcoming Home Appliance Trade Shows',
      shows: [
        { name: 'Canton Fair Phase 1 · Household Electrical Appliances', city: 'Guangzhou', dateRange: 'Apr 15 – Apr 19, 2027' },
        { name: 'IFA Berlin · Home & Kitchen Appliances Hall', city: 'Berlin', dateRange: 'Sep 03 – Sep 07, 2027' },
      ],
      ctaHeadline: 'Have a specific compliance or MOQ question on AF-55?',
      ctaText: 'Reach our appliance export specialists with productSku AF-55 pre-filled.',
      ctaLabel: 'Ask About AF-55',
    },
    contact: {
      description: 'Contact Brightway Appliances export engineering desk for AF-55 quotations, OEM customization schedules, and sample dispatch.',
      intro: 'Direct factory quotation desk for 5.5L Digital Air Fryer AF-55 and private-label countertop appliances.',
      formTitle: 'Inquire about AF-55 & OEM Projects',
      formIntro: 'Product SKU AF-55 is supported directly in this form. Let us know destination market, plug type, target quantity, and customization scope.',
      formSubmit: 'Submit AF-55 Inquiry',
      formSuccess: 'Thank you. Your AF-55 inquiry has been logged and assigned to a regional export manager.',
      formConsent: 'I consent to BRIGHTWAY APPLIANCES processing my business contact details to reply to this trade inquiry.',
      teamTitle: 'Regional Appliance Export Desks',
      desks: [
        { name: 'Europe & UK Compliance Desk', role: 'CE / GS / LFGB Retail Programs', bio: 'Supports 220-240V Type C/F & Type G private-label tenders.' },
        { name: 'North America Desk', role: '120V ETL & Mail-Order Packaging', bio: 'Handles 120V 60Hz appliance programs and ISTA e-commerce cartons.' },
        { name: 'APAC & Middle East Desk', role: 'PSE / RCM / GCC Multi-Plug', bio: 'Coordinates 100V and 220-240V regional plug and manual localization.' },
      ],
      mapTitle: 'Manufacturing Base & Showroom',
      mapAddress: 'No. 28 Ronggui Appliance Avenue, Shunde District, Foshan, Guangdong, China',
    },
    compliance: {
      privacyTitle: 'Privacy Policy',
      privacyDisclaimer: 'B2B trade inquiry contact data processing notice for BRIGHTWAY APPLIANCES.',
      privacyBody:
        'Business contact information submitted through inquiry forms is used solely to prepare quotations, compliance documents, and sample shipments.',
      notFoundTitle: 'Page Not Found',
      notFoundText: 'The requested appliance page could not be found. Return to the homepage or inspect flagship SKU AF-55.',
      notFoundCta: 'Back to Home',
    },
    termsPreview: {
      title: 'Terms Preview',
      badge: 'Preview Only · Unapproved Copy',
      missingNotice: 'The merchant has not provided approved terms copy yet; this page is a preview only and does not publish binding legal terms.',
      sectionTitle: 'Preview Information',
      tableCaption: 'Storefront context for terms preview',
      rowBrandLabel: 'Brand',
      rowModelLabel: 'Model / SKU',
      rowLocaleLabel: 'Current Language',
      rowLocaleValue: 'English (en)',
      rowStatusLabel: 'Terms Status',
      rowStatusMissing: 'Pending merchant-approved terms text (preview only)',
      rowStatusApproved: 'Merchant-approved terms text displayed',
      backLabel: 'Back to previous page',
      skipToMain: 'Skip to main content',
      langNavLabel: 'Language switcher',
      footerNote: 'BRIGHTWAY APPLIANCES · Model AF-55 · No legal terms are fabricated when merchant copy is absent.',
    },
  },
  'zh-CN': {
    crumbHome: '首页',
    navLabels: {
      Home: '首页',
      Collection: '产品列表',
      Model: '型号 AF-55',
      About: '公司介绍',
      Customization: '定制',
      Evidence: '认证与证据',
      FAQ: '问答与资料',
      Contact: '联系',
    },
    inquiryCta: '询盘 AF-55',
    footerCols: [
      { title: '小家电系列', collection: '全部小家电', model: 'AF-55 空气炸锅', customization: 'OEM / ODM 定制' },
      { title: '工厂与证据', about: '工厂与公司介绍', evidence: '安规与食品接触证据', faq: '问答与插头资料' },
      { title: '外贸业务台', contact: '申请 AF-55 报价', home: '站点概览' },
    ],
    copyright: 'BRIGHTWAY APPLIANCES 明途电器有限公司 版权所有。',
    seoTitleTpl: '%s · BRIGHTWAY APPLIANCES 明途小家电',
    seoDefaultDesc: '专注数显空气炸锅与台面厨房小家电 OEM/ODM 出口制造，具备 CE、CB、RoHS、ErP 与 LFGB 食品接触检测验证。',
    home: {
      description: '面向全球商超与品牌商的数显空气炸锅、温控电水壶与料理小家电 OEM/ODM 制造工厂。',
      announcement: '主打 5.5L 数显空气炸锅 AF-55，备齐 CB、CE 与 LFGB 食品接触报告，支持 7 天多国电压打样。',
      announcementCta: '查看 AF-55',
      eyebrow: 'T02 小家电制造 · BRIGHTWAY APPLIANCES',
      subheadline: '360° 热风循环加热、LFGB 食品接触级不粘炸篮与 100V–240V 多国安规插头工程配套。',
      heroImgAlt: '现代厨房台面上的 5.5L 数显空气炸锅 AF-55',
      primaryCta: '立即询盘 AF-55',
      secondaryCta: '查看 AF-55 参数',
      features: [
        { title: '双 NTC 精准温控', text: '80–200 °C 电子恒温控制，配备抽拉断电微动开关与过热熔断双重保护。' },
        { title: 'LFGB 食品接触炸篮', text: '5.5 L 可拆卸不粘炸篮与滤油架通过 LFGB 与 EC 1935/2004 食品接触材料测试。' },
        { title: '多国电压插头模具', text: '成熟配套美规、欧规、英规、澳规与日规认证电源线组件，缩短贴牌上市周期。' },
      ],
      statsTitle: '已核验小家电制造产能',
      statArea: '现代化厂区面积',
      statCapacity: '小家电月度产能',
      statOntime: '整柜准时出货率',
      catTitle: '核心出口小家电品类',
      cats: [
        { name: '数显空气炸锅系列', summary: '以旗舰 AF-55（5.5L）为核心，覆盖 3.5L 单人款至 8.0L 双仓款。', alt: '5.5L 数显空气炸锅 AF-55 正面图' },
        { name: '温控双层电水壶', summary: '304 不锈钢内胆与防干烧自动断电温控器，适配商超贴牌。', alt: 'AF-55 食品接触级不粘炸篮视图' },
        { name: '台面料理与搅拌系列', summary: '低噪音电机与安全联锁结构，满足跨境电商与零售渠道标准。', alt: 'AF-55 电容触控菜单面板视图' },
      ],
      ctaHeadline: '正在为零售或贴牌项目评估型号 AF-55？',
      ctaText: '提交目标市场电压、插头制式与预计采购柜量，1 个工作日内获取 FOB 阶梯报价。',
      ctaLabel: '获取 AF-55 报价',
    },
    collection: {
      description: '按容量、额定功率、电压制式与 40HQ 装柜量对比数显空气炸锅及台面厨房小家电系列。',
      intro: '结构化对比出口空气炸锅主力型号的功率、炸篮容量、多国电压选配与整柜装载效率。',
      catTitle: '小家电产品分类',
      matrixTitle: '台面空气炸锅系列参数对比表',
      matrixHeaders: ['型号 SKU', '额定容量', '额定功率', '可选电压制式', '40HQ 装柜量'],
      matrixRows: [
        ['AF-55', '5.5 L', '1,500 W', '120V 60Hz / 220-240V 50/60Hz', '2,180 台'],
        ['AF-40', '4.0 L', '1,350 W', '100V / 120V / 220-240V', '2,640 台'],
        ['AF-80D', '8.0 L (4L+4L)', '1,700 W', '120V 60Hz / 220-240V 50/60Hz', '1,420 台'],
      ],
      dlTitle: '产品目录与多国插头配置表',
      dlCatalog: 'Brightway 厨房小家电 2026 出口产品总册',
      dlPlugMatrix: 'AF-55 各国电压、插头与电源线配置手册',
      ctaHeadline: '需要主打型号 AF-55 的工程样机与整柜报价？',
      ctaText: '点击直达预带 productSku=AF-55 上下文的外贸询盘表单。',
      ctaLabel: '询盘型号 AF-55',
    },
    model: {
      description: '5.5L 数显空气炸锅 AF-55 的已确认电气参数、LFGB 食品接触合规资料、多国插头选配与工厂直连询盘。',
      intro: '1,500 W 高效热风循环台面空气炸锅，配备 5.5 L 符合 LFGB 标准的食品接触炸篮、80–200 °C 触控菜单与 52 dB(A) 低噪风道。',
      buyTitle: 'AF-55 工程打样与整柜订单规格选配',
      buySubtitle: '提交 AF-55 询盘前可先行确认目的国电压、安规插头制式与机身配色方案。',
      moq: '500 台',
      leadTime: '交期：工程样机 7 个工作日 / 大货生产 25 个工作日',
      optVoltage: '额定电压',
      optPlug: '安规插头',
      optFinish: '机身外观',
      safetyNote: '所有报价、技术规格与形式发票均经书面确认后再进入托管定金环节。',
      inquireAf55Cta: '前往业务台询盘 AF-55',
      jumpFormCta: '页内提交 AF-55 询盘',
      galleryTitle: 'AF-55 整机外观、不粘炸篮与触控面板实拍',
      galleryAlts: ['5.5L 数显空气炸锅 AF-55 正面图', 'AF-55 可拆卸 LFGB 食品接触炸篮', 'AF-55 数显触控温控定时面板', 'AF-55 机身尺寸与彩盒包装示意图'],
      specTitle: '已确认技术规格参数（型号 SKU：AF-55）',
      specLabels: ['额定功率', '炸篮容量', '额定电压与频率', '温控范围', '工作噪音', '食品接触合规标准'],
      dlTitle: 'AF-55 工程与合规资料下载',
      dlLfgb: 'AF-55 LFGB 与 EC 1935/2004 食品接触检测摘要',
      dlSpec: 'AF-55 电气参数与外箱装柜规格书',
      faqTitle: 'AF-55 产品与贴牌常见问题',
      faqs: [
        {
          q: 'AF-55 是否同时支持北美 120V 与欧洲 230V 电压版本？',
          a: '支持。AF-55 分别备有 120V 60Hz（美规电源线组件）与 220–240V 50/60Hz（欧规/英规/澳规电源线组件）发热盘总成。',
        },
        {
          q: 'AF-55 贴牌定制包含哪些项目，起订量是多少？',
          a: '500 台起支持机身丝印 Logo、多语种说明书与五层彩盒定制；1,000 台起支持潘通色号注塑机身与触控图标定制。',
        },
      ],
      formTitle: '提交 AF-55 型号询盘',
      formIntro: '本表单已绑定型号上下文 productSku: AF-55。请填写目标市场电压、插头制式、包装需求与预计采购量。',
      formSubmit: '发送 AF-55 询盘',
      formSuccess: '您的 AF-55 询盘已登记，小家电外贸工程师将在 1 个工作日内回复。',
      formConsent: '我同意为回复本次 AF-55 商务询盘处理所提交的企业联系方式。',
    },
    about: {
      description: '走进 Brightway Appliances 24,000 m² 小家电制造基地：耐高温精密注塑、自动化总装产线与电气安规实验室。',
      intro: '在 ISO 9001:2015 体系下垂直整合外壳注塑、五金冲压、控制板贴片与 100% 在线耐压安规检测。',
      storyTitle: '为大批量稳定交付而建的小家电产线体系',
      storySummary: '每一批次 AF-55 均执行接地电阻、高压耐压、功率偏差与温控器保护动作全检或抽检留档。',
      storyParagraphs: [
        'BRIGHTWAY APPLIANCES 位于顺德小家电产业集群，长期服务欧洲、北美、亚太及中东 45+ 国家与地区的连锁商超、厨电进口商与品牌客户。',
        '依托自有模具保养车间、自动化发热管装配与温升寿命实验室，我们将定制打样压缩至 7 个工作日，并保障旺季整柜交期稳定。',
      ],
      galleryTitle: '注塑车间与安规寿命实验室',
      galleryCaptions: ['耐高温家电外壳自动化注塑车间', '高压耐压、接地导通与 500 次热循环寿命实验室'],
      timelineTitle: '工厂建设里程碑',
      milestones: [
        { year: '2016', headline: '台面加热厨电制造基地投产', detail: '建成 12 台精密注塑机与 4 条空气炸锅自动化总装流水线。' },
        { year: '2021', headline: '自建温升与 ErP 能效预检实验室', detail: '覆盖待机功耗、非正常温升与食品接触涂层附着力内部核验。' },
        { year: '2025', headline: '推出 AF-55 低噪模块化平台', detail: '发布 5.5 L 低噪风道底座，全面兼容 100V–240V 多国安规配置。' },
      ],
      ctaHeadline: '预约审厂或申请 AF-55 测试样机',
      ctaText: '联系外贸工程团队获取产线排期、质量检验记录与打样方案。',
      ctaLabel: '联系外贸团队',
    },
    customization: {
      description: '小家电 OEM 与 ODM 定制服务：覆盖各国电压插头、潘通机身配色、触控菜单本地化与电商防摔包装。',
      intro: '从目的国电气安规锁定到 ISTA 跌落测试彩盒交付的四步标准化 OEM/ODM 流程。',
      processTitle: '小家电 OEM / ODM 四步定制流程',
      steps: [
        { title: '锁定目的国电气规格', description: '确认 AF-55 目标市场电压、插头制式、预设菜单温度曲线与认证要求。', leadTime: '2 天' },
        { title: '机身配色与彩盒打样', description: '提供潘通色板、触控面板丝印菲林稿以及彩盒与说明书刀线确认稿。', leadTime: '5 天' },
        { title: '功能样机与安规复核', description: '装配 AF-55 签样机并完成温升、耐压、功率及涂层百格测试记录。', leadTime: '7 天' },
        { title: '试产验货与整柜出运', description: '按 AQL 标准执行出货前检验、外箱跌落测试并安排订舱装柜。', leadTime: '25 天' },
      ],
      matrixTitle: 'AF-55 OEM / ODM 定制梯度',
      matrixHeaders: ['定制范围', '标准起订量', '工程交付物'],
      matrixRows: [
        ['机身丝印 Logo + 多语说明书 + 定制彩盒', '500 台', '包装刀线稿、ISTA-1A 纸箱规范与封样机'],
        ['指定潘通注塑机身 + 定制触控菜单图标', '1,000 台', '色母打板样件与专属导光触控面板膜'],
        ['ODM 全新外观ID与专属炸篮模具开发', '3,000 台', '3D 结构图、模流分析报告与 CB/CE 报备协同'],
      ],
      faqTitle: 'OEM 与电商包装工程问答',
      faqs: [
        {
          q: '是否支持跨境电商直发所需的邮购防摔包装？',
          a: '支持。可选纸浆模塑或加厚蜂窝内衬配五层双瓦楞邮购外箱，满足快递单件派送跌落测试要求。',
        },
        {
          q: 'AF-55 触控屏上的预设食谱图标能否按目标市场语言调整？',
          a: '支持。1,000 台起可定制触控面板导光图标及对应 NTC 时间与温度曲线。',
        },
      ],
      ctaHeadline: '准备启动 AF-55 品牌贴牌定制？',
      ctaText: '告知目标国家电压插头与包装设计需求，获取详细 OEM 排期表。',
      ctaLabel: '发起 AF-55 定制询盘',
    },
    evidence: {
      description: '已核验 CB、CE-LVD/EMC、RoHS、ErP 与 LFGB 食品接触报告及四道产线质量控制记录。',
      intro: '证书编号与有效期透明可查，每批出口订单均执行 100% 在线电气安规检测。',
      certWallTitle: '已核验家电安规与体系证书',
      qcTitle: '小家电四道质量检验关卡',
      qcIntro: '从温控器来料标定到装柜前 AQL 抽检，每台 AF-55 均按生产批次留存检验记录。',
      qcCheckpoints: [
        { title: 'IQC 关键元器件筛查', detail: '对 NTC 感温包、温度保险丝、认证电源线与不粘涂层批次逐一核验。' },
        { title: '100% 在线电气安规全检', detail: '流水线自动完成高压耐压、绝缘电阻、接地导通与额定功率偏差测试。' },
        { title: '满载老化与断电保护抽检', detail: '执行整机加热老化，并抽检抽桶微动断电与过热保护响应时间。' },
        { title: 'FQC 盐雾百格与跌落检验', detail: '出货前完成炸篮涂层百格附着力测试及整箱振动与跌落测试。' },
      ],
      dlTitle: '认证与检测摘要文件',
      dlCbReport: 'AF-55 IEC 60335-2-9 CB 与 CE-LVD/EMC 合规摘要',
      dlLfgbReport: 'AF-55 LFGB 与 EC 1935/2004 食品接触迁移测试摘要',
      ctaHeadline: '需要清关或商超入驻所用的完整认证资料包？',
      ctaText: '向单证合规团队申请 AF-55 完整证书与检测报告核验包。',
      ctaLabel: '索取 AF-55 认证资料',
    },
    faq: {
      description: '小家电外贸起订量、各国电压插头选配、备品配件比例、食品接触合规与参展计划常见问题。',
      intro: '集中解答海外采购商关于多国电气标准、OEM 交期、售后易损件配套与装柜出运的常见疑问。',
      faqTitle: '小家电出口与合规常见问题',
      faqs: [
        {
          q: 'AF-55 支持哪些国家与地区的电压和插头配置？',
          a: '支持北美 120V 美规、欧盟 220–240V 欧规、英国/新马英规三脚、澳新八字脚及日本 100V 日规两脚版本。',
        },
        {
          q: '整柜订单是否随货配备售后易损备件？',
          a: '标准 40HQ 整柜订单随柜附赠 1% 关键易损备件（控制板、NTC 传感器、微动开关与硅胶脚垫）。',
        },
        {
          q: '出口欧盟及德国市场的食品接触材料如何提供合规证明？',
          a: '炸篮与滤油架均提供 LFGB 与 EC 1935/2004 检测报告支撑，严守合规边界，绝不作违规认证表述。',
        },
        {
          q: '支持哪些贸易术语与付款结算方式？',
          a: '支持 FOB 深圳/广州、CIF 与 EXW 报价，所有规格与交期均以双方书面确认的形式发票为准。',
        },
      ],
      dlTitle: '采购参考资料',
      dlGuide: '全球小家电电压频率与安规插头速查手册',
      dlPackingSpec: 'AF-55 外箱尺寸与集装箱装柜方案表',
      showsTitle: '近期小家电行业展会计划',
      shows: [
        { name: '广交会第一期 · 家用电器展区', city: '广州', dateRange: '2027-04-15 至 2027-04-19' },
        { name: '柏林国际电子消费品及家电展 (IFA)', city: '柏林', dateRange: '2027-09-03 至 2027-09-07' },
      ],
      ctaHeadline: '还有关于 AF-55 规格或定制起订量的具体问题？',
      ctaText: '直接发送带 AF-55 型号标记的询盘，由对应区域产品经理解答。',
      ctaLabel: '咨询型号 AF-55',
    },
    contact: {
      description: '联系 Brightway Appliances 外贸业务台，获取 AF-55 阶梯报价、OEM 打样排期与样品寄送支持。',
      intro: '5.5L 数显空气炸锅 AF-55 与台面厨房小家电工厂直连询盘窗口。',
      formTitle: '提交 AF-55 与小家电项目询盘',
      formIntro: '表单支持透传 productSku: AF-55 型号上下文。请说明目标销售国家、电压插头、预计数量与定制需求。',
      formSubmit: '提交 AF-55 询盘',
      formSuccess: '感谢询盘！您的 AF-55 需求已记录并分派给对应区域外贸经理。',
      formConsent: '我同意 BRIGHTWAY APPLIANCES 为回复本次外贸询盘处理我提交的商务联系信息。',
      teamTitle: '分区域小家电外贸业务组',
      desks: [
        { name: '欧洲与英国合规业务组', role: 'CE / GS / LFGB 商超贴牌项目', bio: '负责 220–240V 欧规与英规三脚插头小家电投标与单证协同。' },
        { name: '北美市场业务组', role: '120V ETL 与电商防摔包装项目', bio: '负责 120V 60Hz 版本开发与 ISTA 邮购包装落地。' },
        { name: '亚太与中东业务组', role: 'PSE / RCM / GCC 多国插头本地化', bio: '负责 100V 及 220–240V 多语种说明书与面板定制。' },
      ],
      mapTitle: '制造基地与样品展厅地址',
      mapAddress: '中国广东省佛山市顺德区容桂家电大道 28 号',
    },
    compliance: {
      privacyTitle: '隐私政策',
      privacyDisclaimer: 'BRIGHTWAY APPLIANCES 外贸 B2B 询盘商务联系信息处理说明。',
      privacyBody: '采购商通过询盘表单提交的商务联系方式仅用于提供产品报价、安规技术文件与工程样机寄送服务。',
      notFoundTitle: '页面未找到',
      notFoundText: '未找到您访问的小家电页面，可返回首页或查看主打型号 AF-55。',
      notFoundCta: '返回首页',
    },
    termsPreview: {
      title: '条款预览',
      badge: '仅预览 · 待提供获批正文',
      missingNotice: '商家尚未提供已批准的条款正文，此处仅为预览，平台不代写或发布正式法律条款。',
      sectionTitle: '预览信息',
      tableCaption: '条款预览站点上下文信息',
      rowBrandLabel: '品牌',
      rowModelLabel: '型号 / SKU',
      rowLocaleLabel: '当前语言',
      rowLocaleValue: '简体中文 (zh-CN)',
      rowStatusLabel: '条款状态',
      rowStatusMissing: '商家尚未提供已批准的条款正文（仅预览）',
      rowStatusApproved: '已展示商家批准的条款正文',
      backLabel: '返回上一页',
      skipToMain: '跳至主要内容',
      langNavLabel: '语言切换',
      footerNote: 'BRIGHTWAY APPLIANCES · 型号 AF-55 · 缺获批正文时不代写或编造任何法律条款。',
    },
  },
  'zh-TW': {
    crumbHome: '首頁',
    navLabels: {
      Home: '首頁',
      Collection: '產品列表',
      Model: '型號 AF-55',
      About: '公司介紹',
      Customization: '客製',
      Evidence: '認證與證據',
      FAQ: '問答與資料',
      Contact: '聯絡',
    },
    inquiryCta: '詢價 AF-55',
    footerCols: [
      { title: '小家電系列', collection: '全部小家電', model: 'AF-55 氣炸鍋', customization: 'OEM / ODM 客製' },
      { title: '工廠與證據', about: '工廠與公司介紹', evidence: '安規與食品接觸證據', faq: '問答與插頭資料' },
      { title: '外貿業務台', contact: '申請 AF-55 報價', home: '網站概覽' },
    ],
    copyright: 'BRIGHTWAY APPLIANCES 明途電器有限公司 版權所有。',
    seoTitleTpl: '%s · BRIGHTWAY APPLIANCES 明途小家電',
    seoDefaultDesc: '專注數位氣炸鍋與檯面廚房小家電 OEM/ODM 出口製造，具備 CE、CB、RoHS、ErP 與 LFGB 食品接觸檢測驗證。',
    home: {
      description: '面向全球量販通路與品牌商的數位氣炸鍋、溫控電茶壺與料理小家電 OEM/ODM 製造工廠。',
      announcement: '主打 5.5L 數位氣炸鍋 AF-55，備齊 CB、CE 與 LFGB 食品接觸報告，支援 7 天多國電壓打樣。',
      announcementCta: '檢視 AF-55',
      eyebrow: 'T02 小家電製造 · BRIGHTWAY APPLIANCES',
      subheadline: '360° 熱風循環加熱、LFGB 食品接觸級不沾炸籃與 100V–240V 多國安規插頭工程配套。',
      heroImgAlt: '現代廚房檯面上的 5.5L 數位氣炸鍋 AF-55',
      primaryCta: '立即詢價 AF-55',
      secondaryCta: '檢視 AF-55 規格',
      features: [
        { title: '雙 NTC 精準溫控', text: '80–200 °C 電子恆溫控制，配備抽拉斷電微動開關與過熱熔斷雙重保護。' },
        { title: 'LFGB 食品接觸炸籃', text: '5.5 L 可拆卸不沾炸籃與濾油架通過 LFGB 與 EC 1935/2004 食品接觸材質測試。' },
        { title: '多國電壓插頭模具', text: '成熟配套美規、歐規、英規、澳規與日規認證電源線組件，縮短貼牌上市週期。' },
      ],
      statsTitle: '已核驗小家電製造產能',
      statArea: '現代化廠區面積',
      statCapacity: '小家電月度產能',
      statOntime: '整櫃準時出貨率',
      catTitle: '核心出口小家電品類',
      cats: [
        { name: '數位氣炸鍋系列', summary: '以旗艦 AF-55（5.5L）為核心，涵蓋 3.5L 單人款至 8.0L 雙倉款。', alt: '5.5L 數位氣炸鍋 AF-55 正面圖' },
        { name: '溫控雙層電茶壺', summary: '304 不鏽鋼內膽與防乾燒自動斷電溫控器，適配量販通路貼牌。', alt: 'AF-55 食品接觸級不沾炸籃視圖' },
        { name: '檯面料理與攪拌系列', summary: '低噪音馬達與安全聯鎖結構，滿足跨境電商與零售通路標準。', alt: 'AF-55 電容觸控選單面板視圖' },
      ],
      ctaHeadline: '正在為零售或貼牌專案評估型號 AF-55？',
      ctaText: '送出目標市場電壓、插頭制式與預計採購櫃量，1 個工作天內取得 FOB 階梯報價。',
      ctaLabel: '取得 AF-55 報價',
    },
    collection: {
      description: '按容量、額定功率、電壓制式與 40HQ 裝櫃量對比數位氣炸鍋及檯面廚房小家電系列。',
      intro: '結構化對比出口氣炸鍋主力型號的功率、炸籃容量、多國電壓選配與整櫃裝載效率。',
      catTitle: '小家電產品分類',
      matrixTitle: '檯面氣炸鍋系列規格對照表',
      matrixHeaders: ['型號 SKU', '額定容量', '額定功率', '可選電壓制式', '40HQ 裝櫃量'],
      matrixRows: [
        ['AF-55', '5.5 L', '1,500 W', '120V 60Hz / 220-240V 50/60Hz', '2,180 台'],
        ['AF-40', '4.0 L', '1,350 W', '100V / 120V / 220-240V', '2,640 台'],
        ['AF-80D', '8.0 L (4L+4L)', '1,700 W', '120V 60Hz / 220-240V 50/60Hz', '1,420 台'],
      ],
      dlTitle: '產品型錄與多國插頭配置表',
      dlCatalog: 'Brightway 廚房小家電 2026 出口產品總冊',
      dlPlugMatrix: 'AF-55 各國電壓、插頭與電源線配置手冊',
      ctaHeadline: '需要主打型號 AF-55 的工程樣機與整櫃報價？',
      ctaText: '點擊直達預帶 productSku=AF-55 上下文的外貿詢價表單。',
      ctaLabel: '詢價型號 AF-55',
    },
    model: {
      description: '5.5L 數位氣炸鍋 AF-55 的已確認電氣規格、LFGB 食品接觸合規資料、多國插頭選配與工廠直連詢價。',
      intro: '1,500 W 高效熱風循環檯面氣炸鍋，配備 5.5 L 符合 LFGB 標準的食品接觸炸籃、80–200 °C 觸控選單與 52 dB(A) 低噪風道。',
      buyTitle: 'AF-55 工程打樣與整櫃訂單規格選配',
      buySubtitle: '送出 AF-55 詢價前可先行確認目的國電壓、安規插頭制式與機身配色方案。',
      moq: '500 台',
      leadTime: '交期：工程樣機 7 個工作天 / 大貨生產 25 個工作天',
      optVoltage: '額定電壓',
      optPlug: '安規插頭',
      optFinish: '機身外觀',
      safetyNote: '所有報價、技術規格與形式發票均經書面確認後再進入託管訂金環節。',
      inquireAf55Cta: '前往業務台詢價 AF-55',
      jumpFormCta: '頁內送出 AF-55 詢價',
      galleryTitle: 'AF-55 整機外觀、不沾炸籃與觸控面板實拍',
      galleryAlts: ['5.5L 數位氣炸鍋 AF-55 正面圖', 'AF-55 可拆卸 LFGB 食品接觸炸籃', 'AF-55 數位觸控溫控定時面板', 'AF-55 機身尺寸與彩盒包裝示意圖'],
      specTitle: '已確認技術規格表（型號 SKU：AF-55）',
      specLabels: ['額定功率', '炸籃容量', '額定電壓與頻率', '溫控範圍', '工作噪音', '食品接觸合規標準'],
      dlTitle: 'AF-55 工程與合規檔案下載',
      dlLfgb: 'AF-55 LFGB 與 EC 1935/2004 食品接觸檢測摘要',
      dlSpec: 'AF-55 電氣規格與外箱裝櫃規格書',
      faqTitle: 'AF-55 產品與貼牌常見問題',
      faqs: [
        {
          q: 'AF-55 是否同時支援北美 120V 與歐洲 230V 電壓版本？',
          a: '支援。AF-55 分別備有 120V 60Hz（美規電源線組件）與 220–240V 50/60Hz（歐規/英規/澳規電源線組件）發熱盤總成。',
        },
        {
          q: 'AF-55 貼牌客製包含哪些項目，最低起訂量是多少？',
          a: '500 台起支援機身網印 Logo、多語系說明書與五層彩盒客製；1,000 台起支援 Pantone 色號射出機身與觸控圖示客製。',
        },
      ],
      formTitle: '送出 AF-55 型號詢價',
      formIntro: '本表單已綁定型號上下文 productSku: AF-55。請填寫目標市場電壓、插頭制式、包裝需求與預計採購量。',
      formSubmit: '送出 AF-55 詢價',
      formSuccess: '您的 AF-55 詢價已登錄，小家電外貿工程師將於 1 個工作天內回覆。',
      formConsent: '我同意為回覆本次 AF-55 商務詢價處理所提交的企業聯絡方式。',
    },
    about: {
      description: '走進 Brightway Appliances 24,000 m² 小家電製造基地：耐高溫精密射出成型、自動化總裝產線與電氣安規實驗室。',
      intro: '在 ISO 9001:2015 體系下垂直整合外殼射出、五金沖壓、控制板貼片與 100% 線上耐壓安規檢測。',
      storyTitle: '為大批量穩定交付而建的小家電產線體系',
      storySummary: '每一批次 AF-55 均執行接地電阻、高壓耐壓、功率偏差與溫控器保護動作全檢或抽檢留檔。',
      storyParagraphs: [
        'BRIGHTWAY APPLIANCES 位於順德小家電產業聚落，長期服務歐洲、北美、亞太及中東 45+ 國家與地區的連鎖量販通路、廚電進口商與品牌客戶。',
        '依託自有模具保養車間、自動化發熱管裝配與溫升壽命實驗室，我們將客製打樣壓縮至 7 個工作天，並保障旺季整櫃交期穩定。',
      ],
      galleryTitle: '射出成型車間與安規壽命實驗室',
      galleryCaptions: ['耐高溫家電外殼自動化射出成型車間', '高壓耐壓、接地導通與 500 次熱循環壽命實驗室'],
      timelineTitle: '工廠建設里程碑',
      milestones: [
        { year: '2016', headline: '檯面加熱廚電製造基地投產', detail: '建成 12 台精密射出成型機與 4 條氣炸鍋自動化總裝流水線。' },
        { year: '2021', headline: '自建溫升與 ErP 能效預檢實驗室', detail: '涵蓋待機功耗、非正常溫升與食品接觸塗層附著力內部核驗。' },
        { year: '2025', headline: '推出 AF-55 低噪模組化平台', detail: '發布 5.5 L 低噪風道底座，全面相容 100V–240V 多國安規配置。' },
      ],
      ctaHeadline: '預約驗廠或申請 AF-55 測試樣機',
      ctaText: '聯絡外貿工程團隊取得產線排程、品質檢驗紀錄與打樣方案。',
      ctaLabel: '聯絡外貿團隊',
    },
    customization: {
      description: '小家電 OEM 與 ODM 客製服務：涵蓋各國電壓插頭、Pantone 機身配色、觸控選單在地化與電商防摔包裝。',
      intro: '從目的國電氣安規鎖定到 ISTA 落下測試彩盒交付的四步標準化 OEM/ODM 流程。',
      processTitle: '小家電 OEM / ODM 四步客製流程',
      steps: [
        { title: '鎖定目的國電氣規格', description: '確認 AF-55 目標市場電壓、插頭制式、預設選單溫度曲線與認證要求。', leadTime: '2 天' },
        { title: '機身配色與彩盒打樣', description: '提供 Pantone 色板、觸控面板網印菲林稿以及彩盒與說明書刀模確認稿。', leadTime: '5 天' },
        { title: '功能樣機與安規複核', description: '裝配 AF-55 簽樣機並完成溫升、耐壓、功率及塗層百格測試紀錄。', leadTime: '7 天' },
        { title: '試產驗貨與整櫃出運', description: '按 AQL 標準執行出貨前檢驗、外箱落下測試並安排訂艙裝櫃。', leadTime: '25 天' },
      ],
      matrixTitle: 'AF-55 OEM / ODM 客製方案對照',
      matrixHeaders: ['客製範圍', '標準起訂量', '工程交付物'],
      matrixRows: [
        ['機身網印 Logo + 多語說明書 + 客製彩盒', '500 台', '包裝刀模稿、ISTA-1A 紙箱規範與封樣機'],
        ['指定 Pantone 射出機身 + 客製觸控選單圖示', '1,000 台', '色母打板樣件與專屬導光觸控面板膜'],
        ['ODM 全新外觀 ID 與專屬炸籃模具開發', '3,000 台', '3D 結構圖、模流分析報告與 CB/CE 報備協同'],
      ],
      faqTitle: 'OEM 與電商包裝工程問答',
      faqs: [
        {
          q: '是否支援跨境電商直發所需的郵購防摔包裝？',
          a: '支援。可選紙漿模塑或加厚蜂巢內襯配五層雙瓦楞郵購外箱，滿足宅配單件派送落下測試要求。',
        },
        {
          q: 'AF-55 觸控螢幕上的預設食譜圖示能否按目標市場語系調整？',
          a: '支援。1,000 台起可客製觸控面板導光圖示及對應 NTC 時間與溫度曲線。',
        },
      ],
      ctaHeadline: '準備啟動 AF-55 品牌貼牌客製？',
      ctaText: '告知目標國家電壓插頭與包裝設計需求，取得詳細 OEM 排程表。',
      ctaLabel: '發起 AF-55 客製詢價',
    },
    evidence: {
      description: '已核驗 CB、CE-LVD/EMC、RoHS、ErP 與 LFGB 食品接觸報告及四道產線品質管制紀錄。',
      intro: '證書編號與效期透明可查，每批出口訂單均執行 100% 線上電氣安規檢測。',
      certWallTitle: '已核驗家電安規與體系證書',
      qcTitle: '小家電四道品質檢驗關卡',
      qcIntro: '從溫控器進料標定到裝櫃前 AQL 抽檢，每台 AF-55 均按生產批次留存檢驗紀錄。',
      qcCheckpoints: [
        { title: 'IQC 關鍵零組件篩查', detail: '對 NTC 感溫包、溫度保險絲、認證電源線與不沾塗層批次逐一核驗。' },
        { title: '100% 線上電氣安規全檢', detail: '流水線自動完成高壓耐壓、絕緣電阻、接地導通與額定功率偏差測試。' },
        { title: '滿載老化與斷電保護抽檢', detail: '執行整機加熱老化，並抽檢抽桶微動斷電與過熱保護響應時間。' },
        { title: 'FQC 鹽霧百格與落下檢驗', detail: '出貨前完成炸籃塗層百格附著力測試及整箱振動與落下測試。' },
      ],
      dlTitle: '認證與檢測摘要文件',
      dlCbReport: 'AF-55 IEC 60335-2-9 CB 與 CE-LVD/EMC 合規摘要',
      dlLfgbReport: 'AF-55 LFGB 與 EC 1935/2004 食品接觸遷移測試摘要',
      ctaHeadline: '需要報關或量販通路上架所用的完整認證資料包？',
      ctaText: '向單證合規團隊申請 AF-55 完整證書與檢測報告核驗包。',
      ctaLabel: '索取 AF-55 認證資料',
    },
    faq: {
      description: '小家電外貿起訂量、各國電壓插頭選配、備品配件比例、食品接觸合規與參展計畫常見問題。',
      intro: '集中解答海外採購商關於多國電氣標準、OEM 交期、售後耗材配套與裝櫃出運的常見疑問。',
      faqTitle: '小家電出口與合規常見問題',
      faqs: [
        {
          q: 'AF-55 支援哪些國家與地區的電壓和插頭配置？',
          a: '支援北美 120V 美規、歐盟 220–240V 歐規、英國/新馬英規三腳、澳新八字腳及日本 100V 日規兩腳版本。',
        },
        {
          q: '整櫃訂單是否隨貨配備售後維修備品？',
          a: '標準 40HQ 整櫃訂單隨櫃附贈 1% 關鍵維修備品（控制板、NTC 感測器、微動開關與矽膠腳墊）。',
        },
        {
          q: '出口歐盟及德國市場的食品接觸材質如何提供合規證明？',
          a: '炸籃與濾油架均提供 LFGB 與 EC 1935/2004 檢測報告支撐，嚴守合規邊界，絕不作違規認證表述。',
        },
        {
          q: '支援哪些貿易條件與付款結算方式？',
          a: '支援 FOB 深圳/廣州、CIF 與 EXW 報價，所有規格與交期均以雙方書面確認的形式發票為準。',
        },
      ],
      dlTitle: '採購參考資料',
      dlGuide: '全球小家電電壓頻率與安規插頭速查手冊',
      dlPackingSpec: 'AF-55 外箱尺寸與貨櫃裝櫃方案表',
      showsTitle: '近期小家電產業展會計畫',
      shows: [
        { name: '廣交會第一期 · 家用電器展區', city: '廣州', dateRange: '2027-04-15 至 2027-04-19' },
        { name: '柏林國際消費性電子及家電展 (IFA)', city: '柏林', dateRange: '2027-09-03 至 2027-09-07' },
      ],
      ctaHeadline: '還有關於 AF-55 規格或客製起訂量的具體問題？',
      ctaText: '直接送出帶 AF-55 型號標記的詢價，由對應區域產品經理解答。',
      ctaLabel: '洽詢型號 AF-55',
    },
    contact: {
      description: '聯絡 Brightway Appliances 外貿業務台，取得 AF-55 階梯報價、OEM 打樣排程與樣機寄送支援。',
      intro: '5.5L 數位氣炸鍋 AF-55 與檯面廚房小家電工廠直連詢價窗口。',
      formTitle: '送出 AF-55 與小家電專案詢價',
      formIntro: '表單支援透傳 productSku: AF-55 型號上下文。請說明目標銷售國家、電壓插頭、預計數量與客製需求。',
      formSubmit: '送出 AF-55 詢價',
      formSuccess: '感謝詢價！您的 AF-55 需求已登錄並分派給對應區域外貿經理。',
      formConsent: '我同意 BRIGHTWAY APPLIANCES 為回覆本次外貿詢價處理我提交的商務聯絡資訊。',
      teamTitle: '分區域小家電外貿業務組',
      desks: [
        { name: '歐洲與英國合規業務組', role: 'CE / GS / LFGB 量販貼牌專案', bio: '負責 220–240V 歐規與英規三腳插頭小家電投標與單證協同。' },
        { name: '北美市場業務組', role: '120V ETL 與電商防摔包裝專案', bio: '負責 120V 60Hz 版本開發與 ISTA 郵購包裝落地。' },
        { name: '亞太與中東業務組', role: 'PSE / RCM / GCC 多國插頭在地化', bio: '負責 100V 及 220–240V 多語系說明書與面板客製。' },
      ],
      mapTitle: '製造基地與樣品展廳地址',
      mapAddress: '中國廣東省佛山市順德區容桂家電大道 28 號',
    },
    compliance: {
      privacyTitle: '隱私權政策',
      privacyDisclaimer: 'BRIGHTWAY APPLIANCES 外貿 B2B 詢價商務聯絡資訊處理說明。',
      privacyBody: '採購商透過詢價表單提交的商務聯絡方式僅用於提供產品報價、安規技術文件與工程樣機寄送服務。',
      notFoundTitle: '找不到頁面',
      notFoundText: '找不到您造訪的小家電頁面，可返回首頁或檢視主打型號 AF-55。',
      notFoundCta: '返回首頁',
    },
    termsPreview: {
      title: '條款預覽',
      badge: '僅預覽 · 待提供已核准正文',
      missingNotice: '商家尚未提供已核准的條款正文，此處僅為預覽，平台不代寫或發布正式法律條款。',
      sectionTitle: '預覽資訊',
      tableCaption: '條款預覽網站上下文資訊',
      rowBrandLabel: '品牌',
      rowModelLabel: '型號 / SKU',
      rowLocaleLabel: '目前語系',
      rowLocaleValue: '繁體中文 (zh-TW)',
      rowStatusLabel: '條款狀態',
      rowStatusMissing: '商家尚未提供已核准的條款正文（僅預覽）',
      rowStatusApproved: '已顯示商家核准的條款正文',
      backLabel: '返回上一頁',
      skipToMain: '跳至主要內容',
      langNavLabel: '語系切換',
      footerNote: 'BRIGHTWAY APPLIANCES · 型號 AF-55 · 缺已核准正文時不代寫或編造任何法律條款。',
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

export interface BuildT02ApplianceSiteOptions {
  readonly tenantId?: string
  readonly releaseId?: string
  readonly baseUrl?: string
  readonly today?: string
  readonly defaultLocale?: T02BuyerLocale
  readonly locales?: readonly T02BuyerLocale[]
  readonly trustLevel?: TrustLevel
  /** 仅当商户已提供获批条款正文时传入；未传时严格按 FRZ09-UI-DESKTOP-TERMS 输出缺文案诚实预览态 */
  readonly approvedTermsBody?: Partial<Record<T02BuyerLocale, string>>
}

function specByRole(role: T02PageRole): T02PageSpec {
  const found = T02_PAGE_SPECS.find((s) => s.role === role)
  if (!found) throw new Error(`missing T02 page spec for role ${role}`)
  return found
}

function buildRolePageData(role: T02PageRole, locale: T02BuyerLocale, baseUrl: string, defaultLocale: T02BuyerLocale): PageData {
  const c = COPY_BY_LOCALE[locale]
  const spec = specByRole(role)
  const af55InquiryLink: Link = {
    kind: 'url',
    href: buildT02ModelInquiryHref({
      baseUrl,
      locale,
      defaultLocale,
      productSku: T02_FLAGSHIP_PRODUCT_SKU,
      model: T02_FLAGSHIP_MODEL,
    }),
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
            't02-home-ann',
            {
              text: h.announcement,
              link: pageLink(T02_PAGE_IDS.MODEL),
              linkLabel: h.announcementCta,
              tone: 'promo',
            },
            { variant: 'bar' },
          ),
          blk(
            'Hero',
            't02-home-hero',
            {
              eyebrow: h.eyebrow,
              headline: spec.headings[locale],
              subheadline: h.subheadline,
              media: { kind: 'image', image: { assetId: T02_ASSET_IDS.HERO_APPLIANCE, alt: h.heroImgAlt } },
              primaryAction: { label: h.primaryCta, link: af55InquiryLink },
              secondaryAction: { label: h.secondaryCta, link: pageLink(T02_PAGE_IDS.MODEL) },
              align: 'start',
            },
            { variant: 'full-bleed' },
          ),
          blk('FeatureStrip', 't02-home-features', {
            items: [
              { icon: 'zap', title: h.features[0].title, text: h.features[0].text },
              { icon: 'shield-check', title: h.features[1].title, text: h.features[1].text },
              { icon: 'clock', title: h.features[2].title, text: h.features[2].text },
            ],
          }),
          blk('FactoryStats', 't02-home-stats', {
            title: h.statsTitle,
            items: [
              { label: h.statArea, value: { $fact: T02_FACT_IDS.FACILITY_AREA }, icon: 'factory' },
              { label: h.statCapacity, value: { $fact: T02_FACT_IDS.MONTHLY_OUTPUT }, icon: 'zap' },
              { label: h.statOntime, value: { $fact: T02_FACT_IDS.ONTIME_RATE }, icon: 'award' },
            ],
          }),
          blk(
            'CategoryGrid',
            't02-home-categories',
            {
              title: h.catTitle,
              columns: 3,
              items: [
                {
                  categoryId: T02_CATEGORY_IDS.AIR_FRYERS,
                  name: h.cats[0].name,
                  summary: h.cats[0].summary,
                  image: { assetId: T02_ASSET_IDS.AF55_FRONT, alt: h.cats[0].alt },
                },
                {
                  categoryId: T02_CATEGORY_IDS.KETTLES_BREWERS,
                  name: h.cats[1].name,
                  summary: h.cats[1].summary,
                  image: { assetId: T02_ASSET_IDS.AF55_BASKET, alt: h.cats[1].alt },
                },
                {
                  categoryId: T02_CATEGORY_IDS.BLENDERS_PREP,
                  name: h.cats[2].name,
                  summary: h.cats[2].summary,
                  image: { assetId: T02_ASSET_IDS.AF55_PANEL, alt: h.cats[2].alt },
                },
              ],
            },
            { variant: 'tiles' },
          ),
          blk('CtaBanner', 't02-home-cta', {
            headline: h.ctaHeadline,
            text: h.ctaText,
            action: { label: h.ctaLabel, link: af55InquiryLink },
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
          blk('Breadcrumb', 't02-col-crumb', {
            homeLabel: c.crumbHome,
            items: [{ label: c.navLabels.Collection }],
          }),
          blk(
            'PageHeader',
            't02-col-header',
            {
              title: spec.headings[locale],
              intro: col.intro,
              image: { assetId: T02_ASSET_IDS.AF55_FRONT, alt: h.cats[0].alt },
              showBreadcrumb: false,
            },
            { variant: 'image' },
          ),
          blk(
            'CategoryGrid',
            't02-col-categories',
            {
              title: col.catTitle,
              columns: 3,
              items: [
                {
                  categoryId: T02_CATEGORY_IDS.AIR_FRYERS,
                  name: h.cats[0].name,
                  summary: h.cats[0].summary,
                  image: { assetId: T02_ASSET_IDS.AF55_FRONT, alt: h.cats[0].alt },
                },
                {
                  categoryId: T02_CATEGORY_IDS.KETTLES_BREWERS,
                  name: h.cats[1].name,
                  summary: h.cats[1].summary,
                  image: { assetId: T02_ASSET_IDS.AF55_BASKET, alt: h.cats[1].alt },
                },
                {
                  categoryId: T02_CATEGORY_IDS.BLENDERS_PREP,
                  name: h.cats[2].name,
                  summary: h.cats[2].summary,
                  image: { assetId: T02_ASSET_IDS.AF55_PANEL, alt: h.cats[2].alt },
                },
              ],
            },
            { variant: 'icon-list' },
          ),
          blk('DataTable', 't02-col-matrix', {
            title: col.matrixTitle,
            headers: [...col.matrixHeaders],
            rows: col.matrixRows.map((row) => [...row]),
            striped: true,
          }),
          blk(
            'DownloadList',
            't02-col-downloads',
            {
              title: col.dlTitle,
              items: [
                { title: col.dlCatalog, fileType: 'PDF', fileSizeLabel: '3.6 MB', link: pageLink(T02_PAGE_IDS.MODEL) },
                { title: col.dlPlugMatrix, fileType: 'PDF', fileSizeLabel: '820 KB', link: af55InquiryLink },
              ],
            },
            { variant: 'cards' },
          ),
          blk('CtaBanner', 't02-col-cta', {
            headline: col.ctaHeadline,
            text: col.ctaText,
            action: { label: col.ctaLabel, link: af55InquiryLink },
          }),
        ],
      }
    }

    case 'Model': {
      const m = c.model
      return {
        root: { props: { title: spec.titles[locale], description: m.description } },
        content: [
          blk('Breadcrumb', 't02-model-crumb', {
            homeLabel: c.crumbHome,
            items: [{ label: c.navLabels.Collection, link: pageLink(T02_PAGE_IDS.COLLECTION) }, { label: T02_FLAGSHIP_PRODUCT_SKU }],
          }),
          blk(
            'PageHeader',
            't02-model-header',
            {
              title: spec.headings[locale],
              intro: m.intro,
              image: { assetId: T02_ASSET_IDS.AF55_FRONT, alt: m.galleryAlts[0] },
              showBreadcrumb: false,
            },
            { variant: 'image' },
          ),
          blk(
            'Purchase',
            't02-model-buybox',
            {
              title: m.buyTitle,
              subtitle: m.buySubtitle,
              sku: T02_FLAGSHIP_PRODUCT_SKU,
              moq: m.moq,
              leadTime: m.leadTime,
              options: [
                { label: m.optVoltage, values: ['120V 60Hz', '220-240V 50/60Hz', '100V 50/60Hz'] },
                { label: m.optPlug, values: ['Type A/B', 'Type C/F', 'Type G', 'Type I'] },
                { label: m.optFinish, values: ['Matte Slate', 'Pearl White', 'Brushed Steel'] },
              ],
              terms: [],
              steps: [],
              paymentMethods: ['T/T', 'L/C'],
              paymentSafetyNote: m.safetyNote,
              primaryAction: { label: m.inquireAf55Cta, link: af55InquiryLink },
              secondaryAction: { label: m.jumpFormCta, link: { kind: 'inquiry' } },
              image: { assetId: T02_ASSET_IDS.AF55_FRONT, alt: m.galleryAlts[0] },
            },
            { variant: 'buy-box' },
          ),
          blk('ProductGallery', 't02-model-gallery', {
            title: m.galleryTitle,
            layout: 'grid',
            images: [
              { assetId: T02_ASSET_IDS.AF55_FRONT, alt: m.galleryAlts[0] },
              { assetId: T02_ASSET_IDS.AF55_BASKET, alt: m.galleryAlts[1] },
              { assetId: T02_ASSET_IDS.AF55_PANEL, alt: m.galleryAlts[2] },
              { assetId: T02_ASSET_IDS.AF55_DIMENSIONS, alt: m.galleryAlts[3] },
            ],
          }),
          blk('SpecTable', 't02-model-specs', {
            title: m.specTitle,
            striped: true,
            source: {
              kind: 'rows',
              rows: [
                { label: m.specLabels[0], value: { $fact: T02_FACT_IDS.AF55_POWER } },
                { label: m.specLabels[1], value: { $fact: T02_FACT_IDS.AF55_CAPACITY } },
                { label: m.specLabels[2], value: { $fact: T02_FACT_IDS.AF55_VOLTAGE } },
                { label: m.specLabels[3], value: { $fact: T02_FACT_IDS.AF55_TEMP_RANGE } },
                { label: m.specLabels[4], value: { $fact: T02_FACT_IDS.AF55_NOISE } },
                { label: m.specLabels[5], value: { $fact: T02_FACT_IDS.AF55_FOOD_CONTACT } },
              ],
            },
          }),
          blk(
            'DownloadList',
            't02-model-downloads',
            {
              title: m.dlTitle,
              items: [
                { title: m.dlLfgb, fileType: 'PDF', fileSizeLabel: '960 KB', link: af55InquiryLink },
                { title: m.dlSpec, fileType: 'PDF', fileSizeLabel: '1.5 MB', link: af55InquiryLink },
              ],
            },
            { variant: 'list' },
          ),
          blk('Faq', 't02-model-faq', {
            title: m.faqTitle,
            items: m.faqs.map((f) => ({ question: f.q, answer: paragraphDoc(f.a) })),
          }),
          blk('InquiryForm', 't02-model-af55-inquiry', {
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
          blk('Breadcrumb', 't02-about-crumb', {
            homeLabel: c.crumbHome,
            items: [{ label: c.navLabels.About }],
          }),
          blk(
            'PageHeader',
            't02-about-header',
            {
              title: spec.headings[locale],
              intro: ab.intro,
              image: { assetId: T02_ASSET_IDS.FACTORY_INJECTION, alt: ab.galleryCaptions[0] },
              showBreadcrumb: false,
            },
            { variant: 'image' },
          ),
          blk('AboutStory', 't02-about-story', {
            title: ab.storyTitle,
            summary: ab.storySummary,
            story: paragraphDoc(...ab.storyParagraphs),
            image: { assetId: T02_ASSET_IDS.FACTORY_INJECTION, alt: ab.galleryCaptions[0] },
          }),
          blk('FactoryStats', 't02-about-stats', {
            title: h.statsTitle,
            items: [
              { label: h.statArea, value: { $fact: T02_FACT_IDS.FACILITY_AREA }, icon: 'factory' },
              { label: h.statCapacity, value: { $fact: T02_FACT_IDS.MONTHLY_OUTPUT }, icon: 'zap' },
              { label: h.statOntime, value: { $fact: T02_FACT_IDS.ONTIME_RATE }, icon: 'award' },
            ],
          }),
          blk('FactoryGallery', 't02-about-gallery', {
            title: ab.galleryTitle,
            layout: 'grid',
            items: [
              { image: { assetId: T02_ASSET_IDS.FACTORY_INJECTION, alt: ab.galleryCaptions[0] }, caption: ab.galleryCaptions[0] },
              { image: { assetId: T02_ASSET_IDS.FACTORY_SAFETY_LAB, alt: ab.galleryCaptions[1] }, caption: ab.galleryCaptions[1] },
            ],
          }),
          blk('CompanyTimeline', 't02-about-timeline', {
            title: ab.timelineTitle,
            milestones: [...ab.milestones],
          }),
          blk('CtaBanner', 't02-about-cta', {
            headline: ab.ctaHeadline,
            text: ab.ctaText,
            action: { label: ab.ctaLabel, link: af55InquiryLink },
          }),
        ],
      }
    }

    case 'Customization': {
      const cu = c.customization
      return {
        root: { props: { title: spec.titles[locale], description: cu.description } },
        content: [
          blk('Breadcrumb', 't02-oem-crumb', {
            homeLabel: c.crumbHome,
            items: [{ label: c.navLabels.Customization }],
          }),
          blk(
            'PageHeader',
            't02-oem-header',
            {
              title: spec.headings[locale],
              intro: cu.intro,
              image: { assetId: T02_ASSET_IDS.AF55_BASKET, alt: c.model.galleryAlts[1] },
              showBreadcrumb: false,
            },
            { variant: 'image' },
          ),
          blk(
            'OemProcess',
            't02-oem-process',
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
          blk('DataTable', 't02-oem-matrix', {
            title: cu.matrixTitle,
            headers: [...cu.matrixHeaders],
            rows: cu.matrixRows.map((row) => [...row]),
            striped: true,
          }),
          blk('Faq', 't02-oem-faq', {
            title: cu.faqTitle,
            items: cu.faqs.map((f) => ({ question: f.q, answer: paragraphDoc(f.a) })),
          }),
          blk('CtaBanner', 't02-oem-cta', {
            headline: cu.ctaHeadline,
            text: cu.ctaText,
            action: { label: cu.ctaLabel, link: af55InquiryLink },
          }),
        ],
      }
    }

    case 'Evidence': {
      const ev = c.evidence
      return {
        root: { props: { title: spec.titles[locale], description: ev.description } },
        content: [
          blk('Breadcrumb', 't02-ev-crumb', {
            homeLabel: c.crumbHome,
            items: [{ label: c.navLabels.Evidence }],
          }),
          blk(
            'PageHeader',
            't02-ev-header',
            {
              title: spec.headings[locale],
              intro: ev.intro,
              image: { assetId: T02_ASSET_IDS.FACTORY_SAFETY_LAB, alt: c.about.galleryCaptions[1] },
              showBreadcrumb: false,
            },
            { variant: 'image' },
          ),
          blk('CertificateWall', 't02-ev-certs', {
            title: ev.certWallTitle,
            source: { kind: 'all' },
            showNumber: true,
          }),
          blk(
            'GlobalTrade',
            't02-ev-qc',
            {
              title: ev.qcTitle,
              intro: ev.qcIntro,
              regions: [],
              checkpoints: [...ev.qcCheckpoints],
              configOptions: [],
              certificates: [],
              image: { assetId: T02_ASSET_IDS.FACTORY_SAFETY_LAB, alt: c.about.galleryCaptions[1] },
            },
            { variant: 'quality-control' },
          ),
          blk(
            'DownloadList',
            't02-ev-downloads',
            {
              title: ev.dlTitle,
              items: [
                { title: ev.dlCbReport, fileType: 'PDF', fileSizeLabel: '1.2 MB', link: af55InquiryLink },
                { title: ev.dlLfgbReport, fileType: 'PDF', fileSizeLabel: '1.0 MB', link: af55InquiryLink },
              ],
            },
            { variant: 'list' },
          ),
          blk('CtaBanner', 't02-ev-cta', {
            headline: ev.ctaHeadline,
            text: ev.ctaText,
            action: { label: ev.ctaLabel, link: af55InquiryLink },
          }),
        ],
      }
    }

    case 'FAQ': {
      const fq = c.faq
      return {
        root: { props: { title: spec.titles[locale], description: fq.description } },
        content: [
          blk('Breadcrumb', 't02-faq-crumb', {
            homeLabel: c.crumbHome,
            items: [{ label: c.navLabels.FAQ }],
          }),
          blk(
            'PageHeader',
            't02-faq-header',
            {
              title: spec.headings[locale],
              intro: fq.intro,
              image: { assetId: T02_ASSET_IDS.AF55_DIMENSIONS, alt: c.model.galleryAlts[3] },
              showBreadcrumb: false,
            },
            { variant: 'image' },
          ),
          blk('Faq', 't02-faq-list', {
            title: fq.faqTitle,
            items: fq.faqs.map((f) => ({ question: f.q, answer: paragraphDoc(f.a) })),
          }),
          blk(
            'DownloadList',
            't02-faq-downloads',
            {
              title: fq.dlTitle,
              items: [
                { title: fq.dlGuide, fileType: 'PDF', fileSizeLabel: '1.9 MB', link: pageLink(T02_PAGE_IDS.MODEL) },
                { title: fq.dlPackingSpec, fileType: 'PDF', fileSizeLabel: '1.1 MB', link: af55InquiryLink },
              ],
            },
            { variant: 'cards' },
          ),
          blk(
            'TradeShows',
            't02-faq-shows',
            {
              title: fq.showsTitle,
              events: [...fq.shows],
            },
            { variant: 'next-up' },
          ),
          blk('CtaBanner', 't02-faq-cta', {
            headline: fq.ctaHeadline,
            text: fq.ctaText,
            action: { label: fq.ctaLabel, link: af55InquiryLink },
          }),
        ],
      }
    }

    case 'Contact': {
      const ct = c.contact
      return {
        root: { props: { title: spec.titles[locale], description: ct.description } },
        content: [
          blk('Breadcrumb', 't02-contact-crumb', {
            homeLabel: c.crumbHome,
            items: [{ label: c.navLabels.Contact }],
          }),
          blk(
            'PageHeader',
            't02-contact-header',
            {
              title: spec.headings[locale],
              intro: ct.intro,
              image: { assetId: T02_ASSET_IDS.AF55_PANEL, alt: c.model.galleryAlts[2] },
              showBreadcrumb: false,
            },
            { variant: 'image' },
          ),
          blk('InquiryForm', 't02-contact-inquiry', {
            title: ct.formTitle,
            intro: ct.formIntro,
            extraFields: ['company', 'phone', 'country', 'quantity'],
            submitLabel: ct.formSubmit,
            successMessage: ct.formSuccess,
            consentText: ct.formConsent,
          }),
          blk(
            'TeamGrid',
            't02-contact-desks',
            {
              title: ct.teamTitle,
              members: [...ct.desks],
            },
            { variant: 'sales-contacts' },
          ),
          blk(
            'StaticMap',
            't02-contact-map',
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

function buildCompliancePages(locales: readonly T02BuyerLocale[], approvedTermsBody?: Partial<Record<T02BuyerLocale, string>>): SitePageInput[] {
  const privacyLocales: Partial<Record<T02BuyerLocale, PageData>> = {}
  const termsLocales: Partial<Record<T02BuyerLocale, PageData>> = {}
  const notFoundLocales: Partial<Record<T02BuyerLocale, PageData>> = {}

  for (const loc of locales) {
    const cp = COPY_BY_LOCALE[loc].compliance
    const tp = COPY_BY_LOCALE[loc].termsPreview
    const approvedText = approvedTermsBody?.[loc]?.trim() ?? ''

    privacyLocales[loc] = {
      root: { props: { title: cp.privacyTitle, description: cp.privacyDisclaimer } },
      content: [
        blk('LegalDocument', 't02-privacy-doc', {
          title: cp.privacyTitle,
          effectiveDate: T02_DEFAULT_TODAY,
          templateDisclaimer: cp.privacyDisclaimer,
          body: paragraphDoc(cp.privacyBody),
        }),
      ],
    }

    if (approvedText.length > 0) {
      termsLocales[loc] = {
        root: { props: { title: tp.title, description: tp.rowStatusApproved } },
        content: [
          blk('LegalDocument', 't02-terms-approved-doc', {
            title: tp.title,
            effectiveDate: T02_DEFAULT_TODAY,
            templateDisclaimer: tp.rowStatusApproved,
            body: paragraphDoc(approvedText),
          }),
        ],
      }
    } else {
      // FRZ09-UI-DESKTOP-TERMS：未获批正文时诚实展示预览缺文案状态、保留品牌 BRIGHTWAY APPLIANCES 与型号 AF-55，不编造法务条款，且标记 noindex
      termsLocales[loc] = {
        root: { props: { title: tp.title, description: tp.missingNotice, noindex: true } },
        content: [
          blk(
            'PageHeader',
            't02-terms-preview-header',
            {
              title: tp.title,
              intro: tp.missingNotice,
              showBreadcrumb: false,
            },
            { variant: 'simple' },
          ),
          blk('DataTable', 't02-terms-preview-meta', {
            title: tp.sectionTitle,
            headers: [tp.rowBrandLabel, tp.rowModelLabel, tp.rowLocaleLabel, tp.rowStatusLabel],
            rows: [[T02_BRAND_NAME, T02_FLAGSHIP_PRODUCT_SKU, tp.rowLocaleValue, tp.rowStatusMissing]],
            striped: true,
          }),
          blk('CtaBanner', 't02-terms-preview-back', {
            headline: tp.sectionTitle,
            text: tp.missingNotice,
            action: { label: tp.backLabel, link: { kind: 'page', pageId: T02_PAGE_IDS.HOME } },
          }),
        ],
      }
    }

    notFoundLocales[loc] = {
      root: { props: { title: cp.notFoundTitle, description: cp.notFoundText, noindex: true } },
      content: [
        blk('UtilityMessage', 't02-not-found', {
          kind: 'not-found',
          title: cp.notFoundTitle,
          text: cp.notFoundText,
          actions: [{ label: cp.notFoundCta, link: { kind: 'page', pageId: T02_PAGE_IDS.HOME } }],
        }),
      ],
    }
  }

  return [
    {
      id: T02_PAGE_IDS.PRIVACY,
      type: 'PRIVACY',
      route: '/privacy',
      document: { schemaVersion: SITESPEC_SCHEMA_VERSION, locales: privacyLocales },
    },
    {
      id: T02_PAGE_IDS.TERMS,
      type: 'TERMS',
      route: '/terms',
      document: { schemaVersion: SITESPEC_SCHEMA_VERSION, locales: termsLocales },
    },
    {
      id: T02_PAGE_IDS.NOT_FOUND,
      type: 'NOT_FOUND',
      route: '/not-found',
      document: { schemaVersion: SITESPEC_SCHEMA_VERSION, locales: notFoundLocales },
    },
  ]
}

function localizedMap(locales: readonly T02BuyerLocale[], pick: (c: T02LocaleCopy) => string): Partial<Record<T02BuyerLocale, string>> {
  const out: Partial<Record<T02BuyerLocale, string>> = {}
  for (const loc of locales) {
    out[loc] = pick(COPY_BY_LOCALE[loc])
  }
  return out
}

export function buildT02ApplianceSiteSpec(options: BuildT02ApplianceSiteOptions = {}): SiteSpec {
  const locales = options.locales && options.locales.length > 0 ? [...options.locales] : [...T02_BUYER_LOCALES]
  const defaultLocale = options.defaultLocale ?? locales[0] ?? 'en'
  const baseUrl = (options.baseUrl ?? T02_DEFAULT_BASE_URL).trim().replace(/\/+$/, '')

  const templatePages: SitePageInput[] = T02_PAGE_SPECS.map((spec) => {
    const docLocales: Partial<Record<T02BuyerLocale, PageData>> = {}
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

  const pages: SitePageInput[] = [...templatePages, ...buildCompliancePages(locales, options.approvedTermsBody)]

  const settings: SiteSettings = {
    schemaVersion: SITESPEC_SCHEMA_VERSION,
    theme: { id: T02_THEME_ID },
    defaultLocale,
    locales,
    header: {
      logo: { assetId: T02_ASSET_IDS.BRAND_LOGO, alt: 'Brightway Home Appliances' },
      nav: T02_PAGE_SPECS.map((spec) => ({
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
            { label: localizedMap(locales, (c) => c.footerCols[0].collection), link: { kind: 'page', pageId: T02_PAGE_IDS.COLLECTION } },
            { label: localizedMap(locales, (c) => c.footerCols[0].model), link: { kind: 'page', pageId: T02_PAGE_IDS.MODEL } },
            { label: localizedMap(locales, (c) => c.footerCols[0].customization), link: { kind: 'page', pageId: T02_PAGE_IDS.CUSTOMIZATION } },
          ],
        },
        {
          title: localizedMap(locales, (c) => c.footerCols[1].title),
          links: [
            { label: localizedMap(locales, (c) => c.footerCols[1].about), link: { kind: 'page', pageId: T02_PAGE_IDS.ABOUT } },
            { label: localizedMap(locales, (c) => c.footerCols[1].evidence), link: { kind: 'page', pageId: T02_PAGE_IDS.EVIDENCE } },
            { label: localizedMap(locales, (c) => c.footerCols[1].faq), link: { kind: 'page', pageId: T02_PAGE_IDS.FAQ } },
          ],
        },
        {
          title: localizedMap(locales, (c) => c.footerCols[2].title),
          links: [
            { label: localizedMap(locales, (c) => c.footerCols[2].contact), link: { kind: 'page', pageId: T02_PAGE_IDS.CONTACT } },
            { label: localizedMap(locales, (c) => c.footerCols[2].home), link: { kind: 'page', pageId: T02_PAGE_IDS.HOME } },
          ],
        },
      ],
      legal: {
        privacyPageId: T02_PAGE_IDS.PRIVACY,
        termsPageId: T02_PAGE_IDS.TERMS,
      },
      copyright: localizedMap(locales, (c) => c.copyright),
      social: [],
      aiNotice: false,
    },
    contact: {
      email: 'export@brightway-appliances.example.com',
      phone: '+86-757-2830-5500',
      whatsapp: '+8613800757550',
    },
    seo: {
      titleTemplate: localizedMap(locales, (c) => c.seoTitleTpl),
      defaultDescription: localizedMap(locales, (c) => c.seoDefaultDesc),
    },
    analytics: {},
  }

  return { settings, pages }
}

export function buildT02ApplianceCompileInput(options: BuildT02ApplianceSiteOptions = {}): CompileInput {
  const site = buildT02ApplianceSiteSpec(options)
  const theme = getBuiltinThemeById(T02_THEME_ID) ?? BUILTIN_THEMES[0]
  if (!theme) throw new Error(`missing builtin small_appliance theme ${T02_THEME_ID}`)

  return {
    tenantId: options.tenantId ?? T02_DEFAULT_TENANT_ID,
    releaseId: options.releaseId ?? T02_DEFAULT_RELEASE_ID,
    baseUrl: (options.baseUrl ?? T02_DEFAULT_BASE_URL).trim().replace(/\/+$/, ''),
    trustLevel: options.trustLevel ?? 'T2',
    servingState: 'NORMAL',
    today: options.today ?? T02_DEFAULT_TODAY,
    site,
    theme,
    confirmedFacts: buildT02ConfirmedFacts(),
    assets: buildT02Assets(),
    inquiryForm: {
      fields: [
        { key: 'name', labelEn: 'Full name', labelZh: '姓名', required: true },
        { key: 'email', labelEn: 'Business email', labelZh: 'Email', required: true },
        { key: 'company', labelEn: 'Company', labelZh: '公司', required: false },
        { key: 'phone', labelEn: 'Phone / WhatsApp', labelZh: 'Tel / WhatsApp', required: false },
        { key: 'country', labelEn: 'Country / Region', labelZh: 'Country / Region', required: false },
        { key: 'quantity', labelEn: 'Target quantity (pcs)', labelZh: 'MOQ / Pcs', required: false },
        { key: 'productSku', labelEn: 'Product SKU (AF-55)', labelZh: 'SKU / AF-55', required: false },
        { key: 'model', labelEn: 'Model reference (AF-55)', labelZh: 'Model / AF-55', required: false },
        { key: 'message', labelEn: 'Voltage, plug & OEM notes', labelZh: '留言', required: true },
      ],
      postSubmitMessageZh: '',
      postSubmitMessageEn: '',
    },
  }
}

export interface RenderT02TermsPreviewOptions {
  readonly locale?: T02BuyerLocale
  readonly defaultLocale?: T02BuyerLocale
  readonly viewport?: T02TermsPreviewViewport
  /** 进入条款预览页之前的同源相对路径（如 /zh-TW/contact），点击返回时回到原进入页而非固定跳回首页 */
  readonly returnHref?: string
  readonly brandName?: string
  readonly productSku?: string
  /** 商户已获批的条款正文；未提供或为空时严格按 FRZ09-UI-DESKTOP-TERMS 渲染缺文案诚实预览态 */
  readonly approvedTermsText?: string | null
}

export interface T02TermsPreviewDocument {
  readonly html: string
  readonly locale: T02BuyerLocale
  readonly viewport: T02TermsPreviewViewport
  readonly figmaNodeId: string
  readonly hasApprovedTerms: boolean
  readonly brandName: string
  readonly productSku: string
  readonly returnHref: string
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

function localizedHomePath(locale: T02BuyerLocale, defaultLocale: T02BuyerLocale): string {
  return locale === defaultLocale ? '/' : `/${locale}`
}

function localizedTermsPath(locale: T02BuyerLocale, defaultLocale: T02BuyerLocale): string {
  return locale === defaultLocale ? '/terms' : `/${locale}/terms`
}

function sanitizeSameOriginReturnHref(rawHref: string | undefined, locale: T02BuyerLocale, defaultLocale: T02BuyerLocale): string {
  const fallback = localizedHomePath(locale, defaultLocale)
  if (!rawHref) return fallback
  const trimmed = rawHref.trim()
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return fallback
  if (/^\/_api(?:\/|$|\?|#)/i.test(trimmed)) return fallback
  if (/[\r\n\t]/.test(trimmed)) return fallback
  return trimmed
}

/**
 * UI-BY-07b / FRZ09-UI-DESKTOP-TERMS：渲染买家站 T02 桌面（1440 · 2247:16880）与手机（390 · 2213:127891）双端条款预览页。
 * - 缺获批正文时诚实提示“仅为预览、商家尚未提供获批条款正文”，保留 BRIGHTWAY APPLIANCES、型号 AF-55 与当前语言，绝不编造虚假法务条款；
 * - 返回动作优先回到进入前的同源页面（returnHref），而非一律固定跳到首页；
 * - 严格使用内置主题 Tokens v2 CSS 自定义属性、逻辑属性与 >=44px 触控目标，零第三方脚本与零硬编码色值。
 */
export function renderT02TermsPreviewPage(options: RenderT02TermsPreviewOptions = {}): T02TermsPreviewDocument {
  const locale = options.locale ?? 'en'
  const defaultLocale = options.defaultLocale ?? 'en'
  const viewport: T02TermsPreviewViewport = options.viewport ?? 'desktop'
  const figmaNodeId = T02_TERMS_PREVIEW_FIGMA_NODES[viewport]
  const brandName = (options.brandName ?? T02_BRAND_NAME).trim() || T02_BRAND_NAME
  const productSku = (options.productSku ?? T02_FLAGSHIP_PRODUCT_SKU).trim() || T02_FLAGSHIP_PRODUCT_SKU
  const returnHref = sanitizeSameOriginReturnHref(options.returnHref, locale, defaultLocale)
  const approvedRaw = typeof options.approvedTermsText === 'string' ? options.approvedTermsText.trim() : ''
  const hasApprovedTerms = approvedRaw.length > 0

  const theme = getBuiltinThemeById(T02_THEME_ID) ?? BUILTIN_THEMES[0]
  if (!theme) throw new Error(`missing builtin theme ${T02_THEME_ID}`)
  const { color, radius } = theme.tokens
  const copy = COPY_BY_LOCALE[locale].termsPreview

  const langLabels: Readonly<Record<T02BuyerLocale, string>> = {
    en: 'English',
    'zh-CN': '简体中文',
    'zh-TW': '繁體中文',
  }

  const langLinksHtml = T02_BUYER_LOCALES.map((loc) => {
    const targetTerms = localizedTermsPath(loc, defaultLocale)
    const activeAttr = loc === locale ? ' aria-current="page"' : ''
    return `<a class="t02-terms-lang-link" href="${escapeHtml(targetTerms)}" hreflang="${escapeHtml(loc)}"${activeAttr}>${escapeHtml(langLabels[loc])}</a>`
  }).join('')

  const bodySectionHtml = hasApprovedTerms
    ? `<section class="t02-terms-prose" aria-label="${escapeHtml(copy.title)}">${approvedRaw
        .split(/\n{2,}/)
        .map((para) => `<p>${escapeHtml(para.trim())}</p>`)
        .join('')}</section>`
    : `<p class="t02-terms-missing" role="status">${escapeHtml(copy.missingNotice)}</p>`

  const statusText = hasApprovedTerms ? copy.rowStatusApproved : copy.rowStatusMissing

  const css = [
    `:root {`,
    `  --color-primary: ${color.primary};`,
    `  --color-on-primary: ${color.onPrimary};`,
    `  --color-accent: ${color.accent};`,
    `  --color-on-accent: ${color.onAccent};`,
    `  --color-bg: ${color.background};`,
    `  --color-surface: ${color.surface};`,
    `  --color-text: ${color.text};`,
    `  --color-text-muted: ${color.textMuted};`,
    `  --color-border: ${color.border};`,
    `  --radius-sm: ${radius.sm}px;`,
    `  --radius-md: ${radius.md}px;`,
    `  --radius-lg: ${radius.lg}px;`,
    `  --touch-target-min: 44px;`,
    `  --container-max: ${viewport === 'mobile' ? '24.375rem' : '75rem'};`,
    `}`,
    `*, *::before, *::after { box-sizing: border-box; }`,
    `body {`,
    `  margin: 0;`,
    `  font-family: "Inter", system-ui, -apple-system, sans-serif;`,
    `  font-size: 1rem;`,
    `  line-height: 1.6;`,
    `  background: var(--color-bg);`,
    `  color: var(--color-text);`,
    `}`,
    `.t02-skip-link {`,
    `  position: absolute;`,
    `  inset-block-start: -999px;`,
    `  inset-inline-start: 0.75rem;`,
    `  padding-block: 0.625rem;`,
    `  padding-inline: 1rem;`,
    `  min-block-size: 44px;`,
    `  min-inline-size: 44px;`,
    `  background: var(--color-primary);`,
    `  color: var(--color-on-primary);`,
    `  border-radius: var(--radius-sm);`,
    `  text-decoration: none;`,
    `}`,
    `.t02-skip-link:focus-visible { inset-block-start: 0.75rem; outline: 3px solid var(--color-accent); outline-offset: 2px; }`,
    `.t02-shell {`,
    `  max-inline-size: var(--container-max);`,
    `  margin-inline: auto;`,
    `  padding-inline: ${viewport === 'mobile' ? '1rem' : '1.5rem'};`,
    `}`,
    `.t02-terms-header {`,
    `  border-block-end: 1px solid var(--color-border);`,
    `  background: var(--color-surface);`,
    `  padding-block: 0.75rem;`,
    `}`,
    `.t02-terms-header-inner {`,
    `  display: flex;`,
    `  flex-wrap: wrap;`,
    `  align-items: center;`,
    `  justify-content: space-between;`,
    `  gap: 0.75rem;`,
    `}`,
    `.t02-brand-lockup { font-weight: 700; letter-spacing: 0.02em; color: var(--color-text); }`,
    `.t02-terms-lang { display: flex; flex-wrap: wrap; gap: 0.5rem; }`,
    `.t02-terms-lang-link, .t02-terms-back-btn {`,
    `  display: inline-flex;`,
    `  align-items: center;`,
    `  justify-content: center;`,
    `  min-block-size: 44px;`,
    `  min-inline-size: 44px;`,
    `  padding-block: 0.625rem;`,
    `  padding-inline: 1rem;`,
    `  border-radius: var(--radius-md);`,
    `  font-weight: 600;`,
    `  text-decoration: none;`,
    `  transition: opacity 160ms ease;`,
    `}`,
    `.t02-terms-lang-link {`,
    `  border: 1px solid var(--color-border);`,
    `  background: var(--color-bg);`,
    `  color: var(--color-text);`,
    `}`,
    `.t02-terms-lang-link[aria-current="page"] {`,
    `  border-color: var(--color-primary);`,
    `  color: var(--color-primary);`,
    `}`,
    `.t02-terms-main { padding-block: ${viewport === 'mobile' ? '1.5rem' : '2.5rem'}; }`,
    `.t02-terms-card {`,
    `  background: var(--color-surface);`,
    `  border: 1px solid var(--color-border);`,
    `  border-radius: var(--radius-lg);`,
    `  padding-block: ${viewport === 'mobile' ? '1.25rem' : '2rem'};`,
    `  padding-inline: ${viewport === 'mobile' ? '1rem' : '2rem'};`,
    `}`,
    `.t02-terms-badge {`,
    `  display: inline-block;`,
    `  padding-block: 0.25rem;`,
    `  padding-inline: 0.75rem;`,
    `  border-radius: var(--radius-sm);`,
    `  border: 1px solid var(--color-border);`,
    `  background: var(--color-bg);`,
    `  color: var(--color-text-muted);`,
    `  font-size: 0.875rem;`,
    `}`,
    `.t02-terms-card h1 { margin-block: 0.75rem 0.5rem; font-size: ${viewport === 'mobile' ? '1.5rem' : '2rem'}; line-height: 1.25; }`,
    `.t02-terms-missing, .t02-terms-prose { margin-block: 0.75rem 1.5rem; color: var(--color-text); }`,
    `.t02-terms-meta { margin-block-start: 1.25rem; }`,
    `.t02-terms-meta h2 { font-size: 1.125rem; margin-block: 0 0.75rem; }`,
    `.t02-terms-table-wrap { overflow-x: auto; }`,
    `.t02-terms-table { inline-size: 100%; border-collapse: collapse; background: var(--color-bg); border: 1px solid var(--color-border); }`,
    `.t02-terms-table caption { text-align: start; padding-block: 0.5rem; color: var(--color-text-muted); font-size: 0.875rem; }`,
    `.t02-terms-table th, .t02-terms-table td {`,
    `  text-align: start;`,
    `  padding-block: 0.75rem;`,
    `  padding-inline: 0.875rem;`,
    `  border-block-end: 1px solid var(--color-border);`,
    `}`,
    `.t02-terms-table th { inline-size: 36%; color: var(--color-text-muted); font-weight: 600; }`,
    `.t02-terms-actions { margin-block-start: 1.5rem; display: flex; flex-wrap: wrap; gap: 0.75rem; }`,
    `.t02-terms-back-btn {`,
    `  background: var(--color-primary);`,
    `  color: var(--color-on-primary);`,
    `  border: 1px solid var(--color-primary);`,
    `}`,
    `.t02-terms-lang-link:focus-visible, .t02-terms-back-btn:focus-visible {`,
    `  outline: 3px solid var(--color-accent);`,
    `  outline-offset: 2px;`,
    `}`,
    `.t02-terms-footer {`,
    `  border-block-start: 1px solid var(--color-border);`,
    `  padding-block: 1.25rem;`,
    `  color: var(--color-text-muted);`,
    `  font-size: 0.875rem;`,
    `}`,
    `@media (max-width: 40rem) {`,
    `  .t02-terms-table th, .t02-terms-table td { display: block; inline-size: 100%; }`,
    `  .t02-terms-back-btn { inline-size: 100%; }`,
    `}`,
    `@media (prefers-reduced-motion: reduce) {`,
    `  *, *::before, *::after { animation-duration: 0.01ms !important; transition-duration: 0.01ms !important; scroll-behavior: auto !important; }`,
    `}`,
  ].join('\n')

  const html = [
    '<!doctype html>',
    `<html lang="${escapeHtml(locale)}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(`${copy.title} · ${brandName}`)}</title>`,
    '<meta name="robots" content="noindex, nofollow">',
    `<style>${css}</style>`,
    '</head>',
    `<body data-template-id="T02" data-viewport="${escapeHtml(viewport)}" data-figma-node="${escapeHtml(figmaNodeId)}" data-product-sku="${escapeHtml(productSku)}">`,
    `<a class="t02-skip-link" href="#main-content">${escapeHtml(copy.skipToMain)}</a>`,
    '<header class="t02-terms-header">',
    `<div class="t02-shell t02-terms-header-inner">`,
    `<span class="t02-brand-lockup">${escapeHtml(brandName)} · ${escapeHtml(productSku)}</span>`,
    `<nav class="t02-terms-lang" aria-label="${escapeHtml(copy.langNavLabel)}">${langLinksHtml}</nav>`,
    '</div>',
    '</header>',
    '<main id="main-content" class="t02-terms-main">',
    '<div class="t02-shell">',
    '<article class="t02-terms-card">',
    hasApprovedTerms ? '' : `<span class="t02-terms-badge">${escapeHtml(copy.badge)}</span>`,
    `<h1>${escapeHtml(copy.title)}</h1>`,
    bodySectionHtml,
    '<section class="t02-terms-meta" aria-labelledby="t02-terms-meta-heading">',
    `<h2 id="t02-terms-meta-heading">${escapeHtml(copy.sectionTitle)}</h2>`,
    '<div class="t02-terms-table-wrap" tabindex="0" role="region" aria-labelledby="t02-terms-meta-heading">',
    '<table class="t02-terms-table">',
    `<caption>${escapeHtml(copy.tableCaption)}</caption>`,
    '<tbody>',
    `<tr><th scope="row">${escapeHtml(copy.rowBrandLabel)}</th><td>${escapeHtml(brandName)}</td></tr>`,
    `<tr><th scope="row">${escapeHtml(copy.rowModelLabel)}</th><td>${escapeHtml(productSku)}</td></tr>`,
    `<tr><th scope="row">${escapeHtml(copy.rowLocaleLabel)}</th><td>${escapeHtml(copy.rowLocaleValue)}</td></tr>`,
    `<tr><th scope="row">${escapeHtml(copy.rowStatusLabel)}</th><td>${escapeHtml(statusText)}</td></tr>`,
    '</tbody>',
    '</table>',
    '</div>',
    '</section>',
    '<div class="t02-terms-actions">',
    `<a class="t02-terms-back-btn" href="${escapeHtml(returnHref)}" data-terms-action="go-back">${escapeHtml(copy.backLabel)}</a>`,
    '</div>',
    '</article>',
    '</div>',
    '</main>',
    '<footer class="t02-terms-footer">',
    `<div class="t02-shell"><p>${escapeHtml(copy.footerNote)}</p></div>`,
    '</footer>',
    '</body>',
    '</html>',
  ]
    .filter(Boolean)
    .join('\n')

  return Object.freeze({
    html,
    locale,
    viewport,
    figmaNodeId,
    hasApprovedTerms,
    brandName,
    productSku,
    returnHref,
  })
}
