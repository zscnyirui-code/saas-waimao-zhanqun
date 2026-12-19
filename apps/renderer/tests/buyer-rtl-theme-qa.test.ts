// RENDERER-BUYER-RTL-THEME-QA 独立验收锁测（J2-03 测试先行）：
// 覆盖赛道 Track-3/5 买家站多行业模板、阿拉伯语 dir="rtl" 镜像排版、WCAG 2.2 AA 对比度与跨页零死链核验：
//   1. 全部 14 套内置行业主题（原 6 套 + T03–T10 8 套，覆盖 10 大行业与 6 种 Figma 主题模式）+ 3 套买家页主题预设
//      按 WCAG 2.1/2.2 相对亮度公式精确核验对比度（正文/次要文字/按钮 >= 4.5:1，大号标题/UI 控件边界 >= 3.0:1，表单危险错误色对比度），并拦截低对比度退化反例
//   2. 阿拉伯语 ar (lang="ar" dir="rtl") 镜像排版、CSS 逻辑属性（margin-inline* / padding-inline* / inset-inline* / border-inline* / text-align: start）
//      与电话/邮箱/型号/SKU/证书号/URL 等 LTR 令牌双向隔离保护，并拦截缺 dir="rtl"、硬编码物理方向偏移、LTR 令牌失保及 Bidi 覆盖伪造反例
//   3. 买家站五大核心页面切片（首页 Home、产品列表 Products/Catalog、产品详情 Product Detail、询盘抽屉/询盘车/三步询盘 Inquiry Drawer & Flow、
//      合规页 Privacy/Terms/DSAR/Report）在 ar / en / zh-CN 三语下的零死链与同语种路由可达性核验，并拦截空 href、# 死锚点、javascript: 伪协议、断链与跨语种漏前缀反例

import { type FactRecord, factRef } from '@platform/core'
import type { PageData, PageDocument, PageType, SiteSettings, Theme } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import {
  type AuditableThemeInput,
  auditBuyerPagesZeroDeadLinks,
  auditBuyerRtlAndThemeReadiness,
  auditThemeContrastWcagAa,
  BUYER_REQUIRED_PAGE_SLICES,
  checkCssLogicalRtlCompliance,
  computeRelativeLuminance,
  computeWcagContrastRatio,
} from '../../../packages/launch-readiness/src/buyer-rtl-theme-audit.ts'
import { BUILTIN_SITE_TEMPLATES } from '../src/builtin-site-templates.ts'
import { ALL_BUILTIN_THEMES, BUILTIN_THEMES, TEMPLATE_THEMES } from '../src/builtin-themes.ts'
import {
  buildBuyerThemeCss,
  type CompiledReleaseArtifact,
  type CompileInput,
  compileStaticSiteRelease,
  createStaticSiteRenderer,
  listBuyerThemePresets,
} from '../src/index.ts'

const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`
const renderer = createStaticSiteRenderer()
const registry = renderer.fullBlockRegistry

const LOCALES = ['en', 'zh-CN', 'ar'] as const
type TestLocale = (typeof LOCALES)[number]

const PAGE_IDS = {
  home: uuid(0x901),
  productDetail: uuid(0x902),
  contact: uuid(0x903),
  privacy: uuid(0x904),
  terms: uuid(0x905),
  notFound: uuid(0x906),
} as const

const FACT_IDS = {
  sku: uuid(0xf11),
  price: uuid(0xf12),
  moq: uuid(0xf13),
  leadTime: uuid(0xf14),
  certNo: uuid(0xf15),
  warranty: uuid(0xf16),
  capacity: uuid(0xf17),
} as const

const ASSET_IDS = {
  hero: uuid(0xa11),
  product: uuid(0xa12),
} as const

const QUOTE_TOKEN = 'quote-ar-rtl-verify-token-20261215'

type Block = PageData['content'][number]
const block = (type: string, id: string, props: Record<string, unknown>, variant?: string): Block =>
  ({ type, props: { id, _v: 1, ...props, ...(variant === undefined ? {} : { _variant: variant }) } }) as Block

function buildConfirmedFacts(): Map<string, FactRecord> {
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
    [FACT_IDS.sku, mk(FACT_IDS.sku, 'PRODUCT', 'HB-150W-DALI2')],
    [FACT_IDS.price, mk(FACT_IDS.price, 'PRODUCT', 'USD 46.50 / pc (FOB Shenzhen)')],
    [FACT_IDS.moq, mk(FACT_IDS.moq, 'PRODUCT', '50 pcs')],
    [FACT_IDS.leadTime, mk(FACT_IDS.leadTime, 'FACTORY', '5 days sample / 20 days bulk')],
    [FACT_IDS.certNo, mk(FACT_IDS.certNo, 'CERTIFICATE', 'CE-2026-HB150W-88412')],
    [FACT_IDS.warranty, mk(FACT_IDS.warranty, 'COMPANY', '5-year LED & driver warranty')],
    [FACT_IDS.capacity, mk(FACT_IDS.capacity, 'FACTORY', '120,000 pcs / month')],
  ])
}

function buildAssets() {
  return new Map([
    [
      ASSET_IDS.hero,
      {
        id: ASSET_IDS.hero,
        publicPath: '/media/hero-industrial.webp',
        width: 1600,
        height: 900,
        altText: 'Automated B2B export manufacturing line',
        contentSha256: 'a'.repeat(64),
      },
    ],
    [
      ASSET_IDS.product,
      {
        id: ASSET_IDS.product,
        publicPath: '/media/hb-150w-dali2.webp',
        width: 960,
        height: 960,
        altText: 'HB-150W-DALI2 industrial luminaire',
        contentSha256: 'b'.repeat(64),
      },
    ],
  ])
}

const COPY_BY_LOCALE = {
  en: {
    homeTitle: 'Industrial Export Storefront',
    notice: 'Factory direct export with verified CE, ENEC & ISO 9001 certificates.',
    heroHeadline: 'Engineered Industrial Solutions for Global B2B Buyers',
    heroSub: 'Confirmed capacity, OEM/ODM customization, and fast 5-day samples.',
    ctaQuote: 'Request Quote',
    ctaDetail: 'Inspect Flagship SKU',
    statsTitle: 'Verified Factory Capacity',
    statCapLabel: 'Monthly Output',
    statLeadLabel: 'Lead Time',
    featuredTitle: 'Featured Export Models',
    marqueeTitle: 'Trusted by Importers in 60+ Markets',
    chatTitle: 'AI Export Specification Assistant',
    chatIntro: 'Ask about specs, MOQ, or open the inquiry drawer for a custom quotation.',
    chatBtn: 'Open AI & Inquiry Drawer',
    subTitle: 'Subscribe to Engineering Catalog Updates',
    subBtn: 'Subscribe',
    subConsent: 'I consent to receive monthly catalog updates and may unsubscribe anytime.',
    subOk: 'Subscribed.',
    inqTitle: 'Send Project Inquiry',
    inqSubmit: 'Send Inquiry',
    inqOk: 'Inquiry recorded.',
    inqConsent: 'By submitting this form you consent to processing your business contact details.',
    crumbHome: 'Home',
    crumbProducts: 'Products',
    pdTitle: '150W DALI-2 UFO High Bay (HB-150W-DALI2)',
    pdSubtitle: '160 lm/W die-cast aluminum industrial luminaire for warehouses.',
    drawerTitle: 'Quick Engineer & RFQ Drawer',
    drawerIntro: 'Leave your target quantity, business email, and destination port.',
    drawerBtn: 'Open RFQ Drawer',
    specTitle: 'Confirmed Technical Specifications',
    faqTitle: 'Product & Trade FAQ',
    faqQ: 'Do you support OEM private label and IES files?',
    faqA: 'Yes, OEM laser engraving starts at 50 pcs with full IES photometric files.',
    barText: 'Need project pricing for HB-150W-DALI2?',
    barBtn: 'Inquire Now',
    contactTitle: 'Contact Export Team',
    privacyTitle: 'Privacy Policy & Data Protection',
    termsTitle: 'Commercial Terms of Use',
    legalDisclaimer: 'Standard B2B trade compliance notice based on confirmed merchant facts.',
    privacyBody: 'Business contact details are processed strictly to answer B2B trade inquiries.',
    cookieBody: 'Essential cookies only by default; optional analytics require explicit opt-in.',
    dsarBody: 'Buyers may request access, rectification, or deletion of inquiry records.',
    termsBody: 'All quotations and Proforma Invoices remain subject to written contract confirmation.',
    notFoundTitle: 'Page Not Found',
  },
  'zh-CN': {
    homeTitle: '外贸工厂买家站首页',
    notice: '源头工厂直供，已核验 CE、ENEC 与 ISO 9001 国际认证。',
    heroHeadline: '面向全球工程采购商的精密工业制造方案',
    heroSub: '已核验月产能、OEM/ODM 定制工程与 5 天快速打样。',
    ctaQuote: '立即询盘',
    ctaDetail: '查看主打型号',
    statsTitle: '已核验工厂产能指标',
    statCapLabel: '月度产能',
    statLeadLabel: '打样与大货交期',
    featuredTitle: '核心出口型号',
    marqueeTitle: '服务全球 60+ 国家与地区工程采购商',
    chatTitle: 'AI 规格与外贸询盘助手',
    chatIntro: '可随时查询规格、起订量，或唤起询盘抽屉提交定制需求。',
    chatBtn: '打开询盘助手抽屉',
    subTitle: '订阅工程产品目录更新',
    subBtn: '立即订阅',
    subConsent: '我同意接收月度产品目录邮件，并可随时退订。',
    subOk: '已订阅。',
    inqTitle: '提交项目采购询盘',
    inqSubmit: '发送询盘',
    inqOk: '询盘已登记。',
    inqConsent: '提交本表单即表示同意为回复询盘处理您的商务联系方式。',
    crumbHome: '首页',
    crumbProducts: '产品目录',
    pdTitle: '150W DALI-2 工业工矿灯 (HB-150W-DALI2)',
    pdSubtitle: '160 lm/W 压铸铝高光效仓储照明灯具。',
    drawerTitle: '工程师快速询盘抽屉',
    drawerIntro: '请填写目标采购数量、商务邮箱与目的港信息。',
    drawerBtn: '打开询盘抽屉',
    specTitle: '已确认技术规格参数表',
    faqTitle: '产品与外贸常见问题',
    faqQ: '是否支持 OEM 贴牌与提供 IES 配光文件？',
    faqA: '支持，50 件起即可激光刻字定制并提供完整 IES 光度文件。',
    barText: '需要 HB-150W-DALI2 的工程阶梯报价？',
    barBtn: '获取报价',
    contactTitle: '联系外贸团队',
    privacyTitle: '隐私政策与数据保护声明',
    termsTitle: '商业使用与供货条款',
    legalDisclaimer: '本合规声明基于已确认企业事实生成，供跨境贸易透明披露使用。',
    privacyBody: '采购商提交的商务联系方式仅用于外贸询盘回复与订单履约。',
    cookieBody: '默认仅启用必要 Cookie，任何统计分析均须买家明确同意。',
    dsarBody: '买家可随时提交数据访问、更正或删除（DSAR）请求。',
    termsBody: '所有线上报价与形式发票均以双方书面确认合同为准。',
    notFoundTitle: '页面未找到',
  },
  ar: {
    homeTitle: 'الواجهة الصناعية للتصدير العالمي',
    notice: 'توريد مباشر من المصنع بشهادات CE و ENEC و ISO 9001 الموثقة.',
    heroHeadline: 'حلول التصنيع الصناعي الدقيق للمشترين العالميين B2B',
    heroSub: 'طاقة إنتاجية مؤكدة وتخصيص OEM/ODM مع عينات سريعة خلال 5 أيام.',
    ctaQuote: 'اطلب عرض سعر',
    ctaDetail: 'عرض تفاصيل الطراز',
    statsTitle: 'مؤشرات الطاقة الإنتاجية الموثقة',
    statCapLabel: 'الإنتاج الشهري',
    statLeadLabel: 'مدة التسليم',
    featuredTitle: 'نماذج التصدير الرئيسية',
    marqueeTitle: 'موثوق به من المستوردين في أكثر من 60 سوقاً دولياً',
    chatTitle: 'مساعد المواصفات والاستفسار الذكي',
    chatIntro: 'استفسر عن المواصفات أو الحد الأدنى للطلب أو افتح درج الاستفسار المباشر.',
    chatBtn: 'افتح درج الاستفسار',
    subTitle: 'اشترك في تحديثات الكتالوج الهندسي',
    subBtn: 'اشتراك',
    subConsent: 'أوافق على تلقي تحديثات الكتالوج الشهرية ويمكنني إلغاء الاشتراك في أي وقت.',
    subOk: 'تم الاشتراك.',
    inqTitle: 'أرسل استفسار المشروع',
    inqSubmit: 'إرسال الاستفسار',
    inqOk: 'تم تسجيل الاستفسار.',
    inqConsent: 'بإرسال هذا النموذج فإنك توافق على معالجة بيانات الاتصال التجارية للرد على طلبك.',
    crumbHome: 'الرئيسية',
    crumbProducts: 'المنتجات',
    pdTitle: 'وحدة إضاءة صناعية 150 واط (HB-150W-DALI2)',
    pdSubtitle: 'إضاءة مستودعات عالية الكفاءة 160 lm/W بهيكل ألومنيوم متين.',
    drawerTitle: 'درج الاستفسار الهندسي السريع',
    drawerIntro: 'أدخل الكمية المطلوبة والبريد التجاري وميناء الوصول.',
    drawerBtn: 'افتح درج عرض السعر',
    specTitle: 'جدول المواصفات الفنية المؤكدة',
    faqTitle: 'الأسئلة الشائعة للمنتج والتصدير',
    faqQ: 'هل تدعمون تخصيص OEM وملفات القياس الضوئي IES؟',
    faqA: 'نعم، يتوفر تخصيص العلامة التجارية بدءاً من 50 قطعة مع ملفات IES الكاملة.',
    barText: 'هل تحتاج إلى تسعير مشروع لطراز HB-150W-DALI2؟',
    barBtn: 'اطلب السعر الآن',
    contactTitle: 'تواصل مع فريق التصدير',
    privacyTitle: 'سياسة الخصوصية وحماية البيانات',
    termsTitle: 'شروط الاستخدام التجاري',
    legalDisclaimer: 'إشعار امتثال تجاري قياسي مبني على بيانات المصنع الموثقة.',
    privacyBody: 'تُعالج بيانات الاتصال التجارية حصرياً للرد على استفسارات الأعمال وطلبات عروض الأسعار.',
    cookieBody: 'يتم تفعيل ملفات الارتباط الضرورية فقط افتراضياً، وتتطلب التحليلات موافقة صريحة.',
    dsarBody: 'يحق للمشتري طلب الوصول إلى بياناته أو تصحيحها أو حذفها في أي وقت.',
    termsBody: 'تخضع جميع عروض الأسعار والفواتير المبدئية للتأكيد التعاقدي المكتوب.',
    notFoundTitle: 'الصفحة غير موجودة',
  },
} as const

function makeLocales(builder: (loc: TestLocale) => PageData): PageDocument {
  const locales: Record<string, PageData> = {}
  for (const loc of LOCALES) {
    locales[loc] = builder(loc)
  }
  return { schemaVersion: 1, locales }
}

function buildHomePage(loc: TestLocale): PageData {
  const c = COPY_BY_LOCALE[loc]
  return {
    root: { props: { title: c.homeTitle, description: c.heroSub } },
    content: [
      block('Announcement', 'home-ann', { text: c.notice, tone: 'info' }, 'bar'),
      block('Hero', 'home-hero', {
        headline: c.heroHeadline,
        subheadline: c.heroSub,
        media: { kind: 'image', image: { assetId: ASSET_IDS.hero, alt: c.heroHeadline } },
        align: 'start',
        primaryAction: { label: c.ctaQuote, link: { kind: 'inquiry' } },
        secondaryAction: { label: c.ctaDetail, link: { kind: 'page', pageId: PAGE_IDS.productDetail } },
      }),
      block('FactoryStats', 'home-stats', {
        title: c.statsTitle,
        items: [
          { label: c.statCapLabel, value: factRef(FACT_IDS.capacity), icon: 'factory' },
          { label: c.statLeadLabel, value: factRef(FACT_IDS.leadTime), icon: 'clock' },
        ],
      }),
      block('ProductGrid', 'home-products', {
        title: c.featuredTitle,
        source: { kind: 'all' },
        limit: 6,
        columns: 3,
        showInquiryButton: true,
      }),
      block(
        'Showcase',
        'home-marquee',
        {
          title: c.marqueeTitle,
          logos: [{ name: 'Nordlicht GmbH' }, { name: 'Al-Noor Industrial' }, { name: 'Keller Licht' }],
          awards: [],
          tabs: [],
        },
        'logo-marquee',
      ),
      block(
        'ChatLauncher',
        'home-chat-drawer',
        {
          title: c.chatTitle,
          intro: c.chatIntro,
          buttonLabel: c.chatBtn,
          position: 'inline',
        },
        'inline-card',
      ),
      block(
        'Subscribe',
        'home-sub',
        {
          title: c.subTitle,
          buttonLabel: c.subBtn,
          consentText: c.subConsent,
          successMessage: c.subOk,
        },
        'inline',
      ),
      block('InquiryForm', 'home-inq', {
        title: c.inqTitle,
        extraFields: ['company', 'phone', 'country'],
        submitLabel: c.inqSubmit,
        successMessage: c.inqOk,
        consentText: c.inqConsent,
      }),
    ],
  }
}

function buildProductDetailPage(loc: TestLocale): PageData {
  const c = COPY_BY_LOCALE[loc]
  return {
    root: { props: { title: c.pdTitle, description: c.pdSubtitle } },
    content: [
      block('Breadcrumb', 'pd-crumb', {
        homeLabel: c.crumbHome,
        items: [{ label: c.crumbProducts }, { label: 'HB-150W-DALI2' }],
      }),
      block(
        'Purchase',
        'pd-buybox',
        {
          title: c.pdTitle,
          subtitle: c.pdSubtitle,
          sku: 'HB-150W-DALI2',
          priceSummary: factRef(FACT_IDS.price),
          moq: factRef(FACT_IDS.moq),
          leadTime: factRef(FACT_IDS.leadTime),
          options: [
            { label: 'CCT', values: ['4000K', '5000K', '5700K'] },
            { label: 'Driver', values: ['DALI-2', '0-10V'] },
          ],
          terms: [],
          steps: [],
          paymentMethods: ['Airwallex', 'PayPal', 'T/T'],
          image: { assetId: ASSET_IDS.product, alt: c.pdTitle },
          primaryAction: { label: c.ctaQuote, link: { kind: 'inquiry' } },
        },
        'buy-box',
      ),
      block(
        'Consult',
        'pd-inquiry-drawer',
        {
          title: c.drawerTitle,
          intro: c.drawerIntro,
          submitLabel: c.drawerBtn,
          consentText: c.inqConsent,
          successMessage: c.inqOk,
          channels: [],
          salesReps: [],
          slots: [],
          wizardSteps: [],
        },
        'modal',
      ),
      block('SpecTable', 'pd-specs', {
        title: c.specTitle,
        striped: true,
        source: {
          kind: 'rows',
          rows: [
            { label: 'Model / SKU', value: factRef(FACT_IDS.sku) },
            { label: 'Certificate Reference', value: factRef(FACT_IDS.certNo) },
            { label: 'FOB Reference Price', value: factRef(FACT_IDS.price) },
            { label: 'Minimum Order Quantity', value: factRef(FACT_IDS.moq) },
            { label: 'Warranty', value: factRef(FACT_IDS.warranty) },
          ],
        },
      }),
      block('Faq', 'pd-faq', {
        title: c.faqTitle,
        items: [
          {
            question: c.faqQ,
            answer: { blocks: [{ type: 'p', children: [{ text: c.faqA }] }] },
          },
        ],
      }),
      block('InquiryBar', 'pd-bar', {
        text: c.barText,
        buttonLabel: c.barBtn,
        showWhatsapp: true,
      }),
      block('InquiryForm', 'pd-inq', {
        title: c.inqTitle,
        extraFields: ['company', 'phone', 'quantity'],
        submitLabel: c.inqSubmit,
        successMessage: c.inqOk,
        consentText: c.inqConsent,
      }),
    ],
  }
}

function buildPrivacyCompliancePage(loc: TestLocale): PageData {
  const c = COPY_BY_LOCALE[loc]
  return {
    root: { props: { title: c.privacyTitle, description: c.legalDisclaimer } },
    content: [
      block('LegalDocument', 'priv-legal', {
        title: c.privacyTitle,
        effectiveDate: '2026-12-15',
        templateDisclaimer: c.legalDisclaimer,
        body: { blocks: [{ type: 'p', children: [{ text: c.privacyBody }] }] },
      }),
      block('Section', 'priv-sec-cookies', {
        background: 'surface',
        width: 'container',
        padding: 'compact',
        anchor: 'cookies',
        children: [
          block('RichText', 'priv-rt-cookies', {
            width: 'normal',
            content: { blocks: [{ type: 'p', children: [{ text: c.cookieBody }] }] },
          }),
        ],
      }),
      block('Section', 'priv-sec-dsar', {
        background: 'default',
        width: 'container',
        padding: 'compact',
        anchor: 'dsar',
        children: [
          block('RichText', 'priv-rt-dsar', {
            width: 'normal',
            content: { blocks: [{ type: 'p', children: [{ text: c.dsarBody }] }] },
          }),
        ],
      }),
    ],
  }
}

function buildTermsCompliancePage(loc: TestLocale): PageData {
  const c = COPY_BY_LOCALE[loc]
  return {
    root: { props: { title: c.termsTitle, description: c.legalDisclaimer } },
    content: [
      block('LegalDocument', 'terms-legal', {
        title: c.termsTitle,
        effectiveDate: '2026-12-15',
        templateDisclaimer: c.legalDisclaimer,
        body: { blocks: [{ type: 'p', children: [{ text: c.termsBody }] }] },
      }),
    ],
  }
}

function compileFullBuyerReleaseForTheme(theme: Theme): CompiledReleaseArtifact {
  const settings = {
    schemaVersion: 1,
    theme: { id: theme.id },
    defaultLocale: 'en',
    locales: [...LOCALES],
    header: {
      logo: null,
      nav: [
        { label: { en: 'Home', 'zh-CN': '首页', ar: 'الرئيسية' }, link: { kind: 'page', pageId: PAGE_IDS.home } },
        { label: { en: 'Flagship SKU', 'zh-CN': '主打产品', ar: 'المنتج الرئيسي' }, link: { kind: 'page', pageId: PAGE_IDS.productDetail } },
        { label: { en: 'Contact', 'zh-CN': '联系我们', ar: 'اتصل بنا' }, link: { kind: 'page', pageId: PAGE_IDS.contact } },
      ],
      languageSwitcher: true,
      inquiryButton: { enabled: true, label: { en: 'Get Quote', 'zh-CN': '获取报价', ar: 'اطلب عرض سعر' } },
    },
    footer: {
      columns: [
        {
          title: { en: 'Catalog & Support', 'zh-CN': '产品与支持', ar: 'الكتالوج والدعم' },
          links: [
            { label: { en: 'HB-150W Detail', 'zh-CN': 'HB-150W 详情', ar: 'تفاصيل HB-150W' }, link: { kind: 'page', pageId: PAGE_IDS.productDetail } },
            { label: { en: 'Contact Sales', 'zh-CN': '联系销售', ar: 'مبيعات التصدير' }, link: { kind: 'page', pageId: PAGE_IDS.contact } },
          ],
        },
      ],
      legal: { privacyPageId: PAGE_IDS.privacy, termsPageId: PAGE_IDS.terms },
      copyright: {
        en: 'LumenPro Industrial Co., Ltd.',
        'zh-CN': '朗明工业科技有限公司',
        ar: 'شركة لومن برو الصناعية المحدودة',
      },
      social: [{ platform: 'linkedin', url: 'https://www.linkedin.com/company/lumenpro-example' }],
      aiNotice: true,
    },
    contact: {
      email: 'sales@lumenpro.example',
      phone: '+86-755-8800-9911',
      whatsapp: '+8613800138000',
      address: 'No. 88 Export Ave, Shenzhen, China',
    },
    seo: {
      titleTemplate: { en: '%s | LumenPro', 'zh-CN': '%s | 朗明智造', ar: '%s | لومن برو' },
      defaultDescription: {
        en: 'Verified B2B industrial exporter.',
        'zh-CN': '已核验外贸工业制造企业。',
        ar: 'مصنع تصدير صناعي موثق للأعمال B2B.',
      },
    },
    analytics: {},
  } as SiteSettings

  const input: CompileInput = {
    tenantId: uuid(0xd9),
    releaseId: `rel-buyer-rtl-qa-${theme.id}`,
    baseUrl: `https://${theme.id}.sites.neutral-host.test`,
    trustLevel: 'T2',
    today: '2026-12-15',
    enableStorefrontChat: true,
    site: {
      settings,
      pages: [
        {
          id: PAGE_IDS.home,
          type: 'HOME' as PageType,
          route: '/',
          document: makeLocales(buildHomePage),
        },
        {
          id: PAGE_IDS.productDetail,
          type: 'CUSTOM' as PageType,
          route: '/products/hb-150w',
          document: makeLocales(buildProductDetailPage),
        },
        {
          id: PAGE_IDS.contact,
          type: 'CONTACT' as PageType,
          route: '/contact',
          document: makeLocales((loc) => {
            const c = COPY_BY_LOCALE[loc]
            return {
              root: { props: { title: c.contactTitle } },
              content: [
                block('InquiryForm', 'contact-inq', {
                  title: c.contactTitle,
                  extraFields: ['company', 'phone'],
                  submitLabel: c.inqSubmit,
                  successMessage: c.inqOk,
                  consentText: c.inqConsent,
                }),
              ],
            }
          }),
        },
        {
          id: PAGE_IDS.privacy,
          type: 'PRIVACY' as PageType,
          route: '/privacy',
          document: makeLocales(buildPrivacyCompliancePage),
        },
        {
          id: PAGE_IDS.terms,
          type: 'TERMS' as PageType,
          route: '/terms',
          document: makeLocales(buildTermsCompliancePage),
        },
        {
          id: PAGE_IDS.notFound,
          type: 'NOT_FOUND' as PageType,
          route: '/404',
          document: makeLocales((loc) => ({
            root: { props: { title: COPY_BY_LOCALE[loc].notFoundTitle, noindex: true } },
            content: [
              block('RichText', 'nf-rt', {
                width: 'normal',
                content: { blocks: [{ type: 'p', children: [{ text: COPY_BY_LOCALE[loc].notFoundTitle }] }] },
              }),
            ],
          })),
        },
      ],
    },
    buyerPages: {
      brandName: 'LUMENPRO INDUSTRIAL',
      legalEntityName: 'Shenzhen LumenPro Industrial Co., Ltd.',
      companyAddress: 'No. 88 Export Ave, Shenzhen, China',
      contactEmail: 'sales@lumenpro.example',
      reportSiteHref: '/_api/report',
      basket: {
        mode: 'basket',
        items: [
          {
            sku: 'HB-150W-DALI2',
            name: '150W DALI-2 UFO High Bay',
            specSummary: '160 lm/W · ENEC / CE · IP66',
            moq: 50,
            quantity: 200,
          },
        ],
        attachments: [{ filename: 'warehouse-lighting-layout.pdf', sizeLabel: '2.8 MB', scanStatus: 'clean' }],
      },
      catalog: {
        certificationFilters: ['CE', 'ENEC', 'ISO 9001'],
        categories: [
          {
            id: 'cat-ind',
            name: 'Industrial Luminaires',
            count: 1,
            children: [{ id: 'cat-hb', name: 'UFO High Bay', count: 1 }],
          },
        ],
        products: [
          {
            id: 'prod-hb-150w',
            sku: 'HB-150W-DALI2',
            name: '150W DALI-2 UFO High Bay',
            categoryPath: ['Industrial Luminaires', 'UFO High Bay'],
            powerLabel: '150W',
            certifications: ['CE', 'ENEC'],
            moqLabel: 'MOQ 50 pcs',
            tieredPricingConfirmed: true,
            detailHref: '/products/hb-150w',
          },
        ],
      },
      privacyCenter: {
        controllerName: 'Shenzhen LumenPro Industrial Co., Ltd.',
        processorName: 'Neutral Storefront Host',
        subProcessors: [{ name: 'Edge Static Storage', purpose: 'Static HTML delivery', region: 'EU / MENA', retentionPolicy: '30 days logs' }],
      },
      quotes: [
        {
          token: QUOTE_TOKEN,
          quote: {
            quoteNo: 'PI-2026-0915',
            versionLabel: 'v1',
            buyerCompany: 'Al-Noor Industrial Trading LLC',
            trustBadgeLabel: 'T2 Verified Supplier',
            incoterms: 'FOB Shenzhen',
            currency: 'USD',
            validUntil: '2027-01-31',
            lineItems: [
              {
                sku: 'HB-150W-DALI2',
                description: '150W DALI-2 UFO High Bay',
                quantity: 200,
                unitPrice: 'USD 46.50',
                lineTotal: 'USD 9,300.00',
              },
            ],
            grandTotal: 'USD 9,300.00',
            milestones: [{ index: 1, totalMilestones: 2, title: '30% Deposit', percentage: 30, amount: 'USD 2,790.00', status: 'due' }],
          },
          checkout: {
            piNumber: 'PI-2026-0915',
            versionLabel: 'v1',
            milestoneLabel: '30% Production Deposit',
            amountDisplay: 'USD 2,790.00',
            remainingValidityLabel: '47:59:00',
            trustBadgeLabel: 'T2 Verified Supplier',
            bankWire: {
              bankName: 'Citibank N.A. Hong Kong',
              swiftCode: 'CITIHKHX',
              maskedAccount: '6218 **** **** 8821',
              tailDigits: '8821',
              remittanceRef: 'REF-20260915',
            },
          },
          bankVerify: {
            piNumber: 'PI-2026-0915',
            versionLabel: 'v1',
            depositAmount: 'USD 2,790.00',
            bankName: 'Citibank N.A. Hong Kong',
            swiftCode: 'CITIHKHX',
            maskedAccount: '6218 **** **** 8821',
            tailDigits: '8821',
            lastLockedLabel: 'Locked 120 days ago',
          },
        },
      ],
    },
    theme,
    confirmedFacts: buildConfirmedFacts(),
    assets: buildAssets(),
  }

  return compileStaticSiteRelease(input, registry)
}

function buildAllAuditableThemes(): AuditableThemeInput[] {
  const siteThemes: AuditableThemeInput[] = ALL_BUILTIN_THEMES.map((t) => ({
    id: t.id,
    kind: 'site-theme',
    industry: t.industry,
    colors: {
      ...t.tokens.color,
      danger: '#dc2626',
    },
  }))
  const buyerPresets: AuditableThemeInput[] = listBuyerThemePresets().map((preset) => {
    const css = buildBuyerThemeCss(preset.id, { includeStickyMobileBar: true })
    const successText = /--bt-success-text:\s*(#[0-9a-fA-F]{6})\s*;/.exec(css)?.[1] ?? preset.colors.success
    return {
      id: preset.id,
      kind: 'buyer-preset',
      industry: preset.industry,
      darkMode: preset.darkMode,
      colors: {
        ...preset.colors,
        successText,
      },
    }
  })
  return [...siteThemes, ...buyerPresets]
}

describe('RENDERER-BUYER-RTL-THEME-QA · 多行业主题 WCAG 2.2 AA 对比度精确数学核验', () => {
  it('覆盖全部 14 套内置行业主题（6 套基础 + T03–T10 8 套，含 6 种主题模式）与 3 套买家页主题预设共 17 套主题，全部通过 WCAG 2.2 AA', () => {
    expect(BUILTIN_THEMES).toHaveLength(6)
    expect(TEMPLATE_THEMES).toHaveLength(8)
    expect(ALL_BUILTIN_THEMES).toHaveLength(14)
    expect(BUILTIN_SITE_TEMPLATES).toHaveLength(8)

    expect(computeRelativeLuminance('#000000')).toBe(0)
    expect(computeRelativeLuminance('#ffffff')).toBe(1)
    expect(computeWcagContrastRatio('#ffffff', '#000000')).toBe(21)
    expect(computeWcagContrastRatio('#0b4f8a', '#ffffff')).toBeCloseTo(computeWcagContrastRatio('#ffffff', '#0b4f8a'), 6)
    expect(Number.isNaN(computeRelativeLuminance('not-a-hex'))).toBe(true)

    const allThemes = buildAllAuditableThemes()
    expect(allThemes).toHaveLength(17)

    const report = auditThemeContrastWcagAa(allThemes)
    expect(report.passed, JSON.stringify(report.violations)).toBe(true)
    expect(report.auditedThemeCount).toBe(17)
    expect(report.violations).toEqual([])
    expect(report.totalPairsChecked).toBeGreaterThanOrEqual(17 * 8)
  })

  it('故障注入反向拦截：空主题列表、非法色值、正文/次级文字/主按钮/卡片表面/表单危险错误色低对比度均被精确检出', () => {
    const emptyReport = auditThemeContrastWcagAa([])
    expect(emptyReport.passed).toBe(false)
    expect(emptyReport.violations.length).toBeGreaterThan(0)

    const baseTheme = ALL_BUILTIN_THEMES[0]
    if (!baseTheme) throw new Error('missing builtin theme')

    const degradedSiteTheme: AuditableThemeInput = {
      id: 'degraded-site-theme',
      kind: 'site-theme',
      colors: {
        ...baseTheme.tokens.color,
        background: '#ffffff',
        surface: '#f8fafc',
        text: '#8c8c8c', // < 4.5:1 against #ffffff
        textMuted: '#a0aec0', // < 4.5:1 against #ffffff & #f8fafc
        primary: '#38bdf8',
        onPrimary: '#ffffff', // ~2.12:1 < 4.5:1
        danger: '#fca5a5', // < 3.0:1 against #ffffff
      },
    }
    const siteRes = auditThemeContrastWcagAa([degradedSiteTheme])
    expect(siteRes.passed).toBe(false)
    const violatedPairs = new Set(siteRes.violations.map((v) => v.pair))
    expect(violatedPairs.has('text/background')).toBe(true)
    expect(violatedPairs.has('text/surface')).toBe(true)
    expect(violatedPairs.has('textMuted/background')).toBe(true)
    expect(violatedPairs.has('onPrimary/primary')).toBe(true)
    expect(siteRes.violations.some((v) => v.category === 'form-danger')).toBe(true)

    const buyerPreset = listBuyerThemePresets()[0]
    if (!buyerPreset) throw new Error('missing buyer preset')
    const degradedBuyerPreset: AuditableThemeInput = {
      id: 'degraded-buyer-preset',
      kind: 'buyer-preset',
      colors: {
        ...buyerPreset.colors,
        danger: '#f87171',
        dangerBg: '#fef2f2', // ~2.57:1 < 4.5:1
      },
    }
    const buyerRes = auditThemeContrastWcagAa([degradedBuyerPreset])
    expect(buyerRes.passed).toBe(false)
    expect(buyerRes.violations.some((v) => v.pair === 'danger/dangerBg' && v.category === 'form-danger')).toBe(true)

    const invalidHexTheme: AuditableThemeInput = {
      id: 'invalid-hex-theme',
      kind: 'site-theme',
      colors: {
        ...baseTheme.tokens.color,
        primary: '#12345g',
      },
    }
    const invalidRes = auditThemeContrastWcagAa([invalidHexTheme])
    expect(invalidRes.passed).toBe(false)
    expect(invalidRes.violations.some((v) => v.themeId === 'invalid-hex-theme')).toBe(true)
  })
})

describe('RENDERER-BUYER-RTL-THEME-QA · 阿拉伯语 dir="rtl" 镜像排版、CSS 逻辑属性与 LTR 令牌双向隔离核验', () => {
  it('编译产物 CSS 与 3 套买家预设 CSS 全面采用逻辑属性且无物理方向泄漏，ar 页面均具 dir="rtl" 与 LTR 令牌隔离保护', () => {
    const sampleTheme = ALL_BUILTIN_THEMES.find((t) => t.id === 'machinery-midnight') ?? ALL_BUILTIN_THEMES[0]
    if (!sampleTheme) throw new Error('missing sample theme')
    const artifact = compileFullBuyerReleaseForTheme(sampleTheme)

    const stylesheets: Record<string, string> = {}
    for (const [path, file] of Object.entries(artifact.files)) {
      if (path.endsWith('.css')) {
        stylesheets[path] = file.content
      }
    }
    for (const preset of listBuyerThemePresets()) {
      stylesheets[`buyer-preset:${preset.id}.css`] = buildBuyerThemeCss(preset.id, { includeStickyMobileBar: true })
    }

    const documents = [
      { path: 'ar/index.html', locale: 'ar', html: artifact.files['ar/index.html']?.content ?? '' },
      { path: 'ar/products/index.html', locale: 'ar', html: artifact.files['ar/products/index.html']?.content ?? '' },
      { path: 'ar/products/hb-150w/index.html', locale: 'ar', html: artifact.files['ar/products/hb-150w/index.html']?.content ?? '' },
      { path: 'ar/inquiry/index.html', locale: 'ar', html: artifact.files['ar/inquiry/index.html']?.content ?? '' },
      { path: 'ar/inquiry-basket/index.html', locale: 'ar', html: artifact.files['ar/inquiry-basket/index.html']?.content ?? '' },
      { path: 'ar/privacy/index.html', locale: 'ar', html: artifact.files['ar/privacy/index.html']?.content ?? '' },
      { path: 'ar/privacy-center/index.html', locale: 'ar', html: artifact.files['ar/privacy-center/index.html']?.content ?? '' },
      { path: 'ar/terms/index.html', locale: 'ar', html: artifact.files['ar/terms/index.html']?.content ?? '' },
      { path: 'index.html', locale: 'en', html: artifact.files['index.html']?.content ?? '' },
      { path: 'zh-CN/index.html', locale: 'zh-CN', html: artifact.files['zh-CN/index.html']?.content ?? '' },
    ]

    const report = checkCssLogicalRtlCompliance({ stylesheets, documents })
    expect(report.passed, JSON.stringify(report.violations)).toBe(true)
    expect(report.rtlDocumentCount).toBe(8)
    expect(report.ltrDocumentCount).toBe(2)
    expect(report.detectedLogicalProperties).toEqual(
      expect.arrayContaining(['margin-inline', 'padding-inline', 'inset-inline', 'border-inline-or-block', 'text-align-logical']),
    )
    expect(report.protectedLtrTokenCount).toBeGreaterThanOrEqual(10)
    expect(report.violations).toEqual([])
  })

  it('故障注入反向拦截：缺失 dir="rtl"、LTR 误标 dir="rtl"、CSS 物理方向偏移泄漏、LTR 邮箱/SKU 令牌失保与 Bidi 伪造字符均被检出', () => {
    const emptyRes = checkCssLogicalRtlCompliance({ stylesheets: {}, documents: [] })
    expect(emptyRes.passed).toBe(false)

    const validLogicalCss = [
      'body { text-align: start; overflow-wrap: anywhere; }',
      '.box { margin-inline: auto; padding-inline: 1rem; inset-inline-start: 0; border-inline-start: 2px solid #000; }',
    ].join('\n')

    // 1. 阿拉伯语缺失 dir="rtl" + 英语误标 dir="rtl"
    const dirBroken = checkCssLogicalRtlCompliance({
      stylesheets: { 'site.css': validLogicalCss },
      documents: [
        { path: 'ar/index.html', locale: 'ar', html: '<!doctype html><html lang="ar"><body><h1>مرحبا</h1></body></html>' },
        { path: 'index.html', locale: 'en', html: '<!doctype html><html lang="en" dir="rtl"><body><h1>Hello</h1></body></html>' },
      ],
    })
    expect(dirBroken.passed).toBe(false)
    expect(dirBroken.violations.some((v) => v.code === 'MISSING_RTL_ROOT_DIR')).toBe(true)
    expect(dirBroken.violations.some((v) => v.code === 'UNEXPECTED_RTL_ON_LTR_LOCALE')).toBe(true)

    // 2. 硬编码物理方向声明与四值不对称 padding 泄漏 + 内联 style 物理偏移泄漏
    const physicalCssBroken = checkCssLogicalRtlCompliance({
      stylesheets: {
        'leaked.css': `${validLogicalCss}\n.drawer { left: 0; margin-left: 16px; text-align: left; float: right; padding: 8px 24px 8px 4px; }`,
      },
      documents: [
        {
          path: 'ar/products/index.html',
          locale: 'ar',
          html: '<!doctype html><html lang="ar" dir="rtl"><body><div style="border-right: 2px solid red">SKU</div></body></html>',
        },
      ],
    })
    expect(physicalCssBroken.passed).toBe(false)
    const physicalLeaks = physicalCssBroken.violations.filter((v) => v.code === 'PHYSICAL_DIRECTION_CSS_LEAK')
    expect(physicalLeaks.length).toBeGreaterThanOrEqual(5)

    // 3. 邮箱/电话输入框退化为无 dir="ltr" 的 type="text"、SKU/邮箱被强行加 dir="rtl"、以及混入 Bidi RLO (\u202E) 覆盖欺骗字符
    const bidiBroken = checkCssLogicalRtlCompliance({
      stylesheets: { 'site.css': validLogicalCss },
      documents: [
        {
          path: 'ar/inquiry/index.html',
          locale: 'ar',
          html: [
            '<!doctype html><html lang="ar" dir="rtl"><body>',
            '<input id="inq-email" name="businessEmail" type="text">',
            '<span class="bt-mono" dir="rtl">HB-150W-DALI2</span>',
            '<p>Account: \u202E8821-0000</p>',
            '</body></html>',
          ].join(''),
        },
      ],
    })
    expect(bidiBroken.passed).toBe(false)
    expect(bidiBroken.violations.some((v) => v.code === 'UNPROTECTED_LTR_INPUT_IN_RTL')).toBe(true)
    expect(bidiBroken.violations.some((v) => v.code === 'FORCED_RTL_ON_LTR_TOKEN')).toBe(true)
    expect(bidiBroken.violations.some((v) => v.code === 'BIDI_OVERRIDE_SPOOF_DETECTED')).toBe(true)
  })
})

describe('RENDERER-BUYER-RTL-THEME-QA · 全页面切片零死链与同语种可达核验', () => {
  it('真实编译产物中首页、产品列表、产品详情、询盘抽屉/三步询盘与合规页在 en / zh-CN / ar 下全部零死链且同语种可达', () => {
    const sampleTheme = ALL_BUILTIN_THEMES.find((t) => t.id === 'lighting-architectural') ?? ALL_BUILTIN_THEMES[0]
    if (!sampleTheme) throw new Error('missing sample theme')
    const artifact = compileFullBuyerReleaseForTheme(sampleTheme)

    const report = auditBuyerPagesZeroDeadLinks({
      files: artifact.files,
      locales: LOCALES,
      defaultLocale: 'en',
      verifyCrossPageFragments: true,
    })
    expect(report.passed, JSON.stringify(report.violations)).toBe(true)
    expect(report.auditedPageCount).toBeGreaterThanOrEqual(24)
    expect(report.totalLinksChecked).toBeGreaterThan(100)
    expect(report.sameLocaleLinksVerified).toBeGreaterThan(50)
    expect(report.violations).toEqual([])

    // 确认阿拉伯语产品目录页中的详情链接精确重写到同语种产品详情页 /ar/products/hb-150w
    const arCatalogHtml = artifact.files['ar/products/index.html']?.content ?? ''
    expect(arCatalogHtml).toContain('href="/ar/products/hb-150w"')
    expect(arCatalogHtml).toContain('href="/ar/inquiry-basket?add=HB-150W-DALI2"')

    // 确认阿拉伯语产品详情页具备原生 <dialog> 询盘抽屉、同语种面包屑返回 /ar 及页内 #inquiry 锚点闭环
    const arDetailHtml = artifact.files['ar/products/hb-150w/index.html']?.content ?? ''
    expect(arDetailHtml).toContain('<html lang="ar" dir="rtl">')
    expect(arDetailHtml).toContain('href="/ar"')
    expect(arDetailHtml).toContain('<dialog id="pd-inquiry-drawer:consult-dialog"')
    expect(arDetailHtml).toContain('<dialog id="buyer-chat-dialog"')
    expect(arDetailHtml).toContain('id="inquiry"')
  })

  it('故障注入反向拦截：空 href=""、死锚点 href="#"、缺失页内锚点、javascript: 伪协议、断链路由与阿拉伯语跨语种漏前缀均被检出', () => {
    const emptyFilesRes = auditBuyerPagesZeroDeadLinks({ files: {} })
    expect(emptyFilesRes.passed).toBe(false)

    const mutatedFiles: Record<string, { readonly content: string; readonly contentType: string }> = {
      'index.html': {
        content: '<!doctype html><html lang="en"><body><main id="main"><a href="/privacy">Privacy</a></main></body></html>',
        contentType: 'text/html; charset=utf-8',
      },
      'privacy/index.html': {
        content: '<!doctype html><html lang="en"><body><main id="main"><h1>Privacy</h1></main></body></html>',
        contentType: 'text/html; charset=utf-8',
      },
      'ar/index.html': {
        content: [
          '<!doctype html><html lang="ar" dir="rtl"><body><main id="main-content">',
          '<a href="">Empty link</a>',
          '<a href="#">Dead hash</a>',
          '<a href="#missing-drawer-anchor">Missing target</a>',
          '<a href="javascript:alert(1)">XSS pseudo</a>',
          '<a href="/ar/products/ghost-sku-404">Broken product</a>',
          '<a href="/privacy">Unlocalized privacy leak</a>',
          '</main></body></html>',
        ].join('\n'),
        contentType: 'text/html; charset=utf-8',
      },
      'ar/privacy/index.html': {
        content: '<!doctype html><html lang="ar" dir="rtl"><body><main id="main"><h1>الخصوصية</h1></main></body></html>',
        contentType: 'text/html; charset=utf-8',
      },
    }

    const report = auditBuyerPagesZeroDeadLinks({
      files: mutatedFiles,
      locales: ['en', 'ar'],
      defaultLocale: 'en',
    })
    expect(report.passed).toBe(false)
    const codes = new Set(report.violations.map((v) => v.code))
    expect(codes.has('EMPTY_HREF')).toBe(true)
    expect(codes.has('DEAD_HASH_ANCHOR')).toBe(true)
    expect(codes.has('MISSING_FRAGMENT_TARGET')).toBe(true)
    expect(codes.has('DISALLOWED_PROTOCOL')).toBe(true)
    expect(codes.has('DEAD_INTERNAL_ROUTE')).toBe(true)
    expect(codes.has('CROSS_LOCALE_UNPREFIXED_LINK')).toBe(true)
  })
})

describe('RENDERER-BUYER-RTL-THEME-QA · 全部 14 套内置行业主题 × 五大买家页面切片全链路总装门禁', () => {
  it.each(ALL_BUILTIN_THEMES.map((t) => [t.id, t] as const))(
    '内置行业主题 %s：五大买家页面切片（首页/产品列表/产品详情/询盘抽屉与流程/合规页）在 ar RTL 下全链路一次全绿',
    (_themeId, theme) => {
      const artifact = compileFullBuyerReleaseForTheme(theme)
      const themeInput: AuditableThemeInput = {
        id: theme.id,
        kind: 'site-theme',
        industry: theme.industry,
        colors: { ...theme.tokens.color, danger: '#dc2626' },
      }

      const readiness = auditBuyerRtlAndThemeReadiness({
        files: artifact.files,
        themes: [themeInput],
        locales: LOCALES,
        defaultLocale: 'en',
        rtlLocale: 'ar',
        verifyCrossPageFragments: true,
      })

      expect(readiness.passed, `${theme.id}: ${readiness.summaryViolations.join(' | ')}`).toBe(true)
      expect(readiness.coveredSlices).toEqual(BUYER_REQUIRED_PAGE_SLICES)
      expect(readiness.missingSlices).toEqual([])
      expect(readiness.rtlCompliance.passed).toBe(true)
      expect(readiness.themeContrast.passed).toBe(true)
      expect(readiness.deadLinks.passed).toBe(true)
    },
  )

  it('故障注入反向拦截：缺失任意必需买家页面切片（如缺失阿拉伯语产品详情页或合规页）时总装门禁拒绝放行', () => {
    const theme = ALL_BUILTIN_THEMES[0]
    if (!theme) throw new Error('missing builtin theme')
    const artifact = compileFullBuyerReleaseForTheme(theme)

    const incompleteFiles = { ...artifact.files }
    delete incompleteFiles['ar/products/hb-150w/index.html']
    delete incompleteFiles['ar/terms/index.html']

    const readiness = auditBuyerRtlAndThemeReadiness({
      files: incompleteFiles,
      themes: [{ id: theme.id, kind: 'site-theme', colors: { ...theme.tokens.color, danger: '#dc2626' } }],
      locales: LOCALES,
      defaultLocale: 'en',
      rtlLocale: 'ar',
    })

    expect(readiness.passed).toBe(false)
    expect(readiness.missingSlices).toContain('product-detail')
    expect(readiness.missingSlices).toContain('compliance')
    expect(readiness.summaryViolations.length).toBeGreaterThan(0)
  })
})
