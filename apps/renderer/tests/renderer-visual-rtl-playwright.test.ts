// RENDERER-VISUAL-RTL-PLAYWRIGHT 独立验收测试（J2-03 测试先行）：
// 覆盖：
//   1. 全部 6 套 Site Theme 主题模式（Studio / Fresh / Midnight / Warm / Ruby / Forest）+ 全部 14 套内置行业主题（原 6 套 + T03–T10）
//      在 en（LTR）、zh-CN（LTR）、ar（RTL dir="rtl"）三语下确定性编译，零第三方脚本、首屏 JS <= 70 KB、延迟动效层 <= 120 KB、WCAG 2.2 AA >= 4.5:1
//   2. 编译产物 CSS 的 390px 移动端零横向溢出守卫（body/table overflow-wrap: anywhere、grid/flex min-inline-size: 0、
//      narrow viewport 单列化 side-by-side 产品网格与 subscribe-inline 表单、零 100vw）
//   3. 阿拉伯语 dir="rtl" 逻辑属性与阅读方向一致性（text-align: start、margin-inline / padding-inline / inset-inline / border-block、
//      [dir="rtl"] 跑马灯反向关键帧且严格位于 @media (prefers-reduced-motion: no-preference) 内、零 0.01ms）
//   4. 移动端 >= 44px 可点击触控目标（nav-list a / page-link / social-link / share-link / tab-btn / dock-link / accordion & faq summary）
//   5. 3 套买家主题预设（warm-architectural / midnight-technical / industrial-catalog）与代表性买家页（B05/B06/B09/P01/P02/P03）：
//      WCAG 2.2 AA >= 4.5:1 全语义色板对比度、>= 44px 触控目标（含 .bt-lang-pill / .bt-chip / .bt-details summary）、
//      :focus-visible 焦点框、RTL 逻辑属性、prefers-reduced-motion: reduce 降级且禁用 0.01ms 写法

import { type FactRecord, factRef } from '@platform/core'
import { checkContrast, type PageData, type PageDocument, type PageType, type SiteSettings, type Theme } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { BUILTIN_SITE_TEMPLATES } from '../src/builtin-site-templates.ts'
import { ALL_BUILTIN_THEMES, BUILTIN_THEMES, TEMPLATE_THEMES } from '../src/builtin-themes.ts'
import {
  auditBuyerTemplateHtml,
  buildBuyerThemeCss,
  type CompileInput,
  compileStaticSiteRelease,
  createStaticSiteRenderer,
  listBuyerThemePresets,
  MAX_COMPRESSED_SCRIPT_BYTES,
  MAX_DEFERRED_MOTION_BYTES,
  renderAntiFraudBankVerifyPage,
  renderBuyerQuotePiPage,
  renderInquiryBasketPage,
  renderMilestoneCheckoutPage,
  renderProductCatalogSearchPage,
  renderTechnicalDownloadsFaqPage,
} from '../src/index.ts'

const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`
const renderer = createStaticSiteRenderer()
const registry = renderer.fullBlockRegistry

const PAGE_IDS = {
  home: uuid(0x601),
  contact: uuid(0x602),
  privacy: uuid(0x603),
  terms: uuid(0x604),
  notFound: uuid(0x605),
} as const

const FACT = {
  price: uuid(0xf01),
  moq: uuid(0xf02),
  leadTime: uuid(0xf03),
  certNo: uuid(0xf04),
  warranty: uuid(0xf05),
} as const

const ASSET = {
  hero: uuid(0xa01),
  product: uuid(0xa02),
} as const

type Block = PageData['content'][number]
const block = (type: string, id: string, props: Record<string, unknown>, variant?: string): Block =>
  ({ type, props: { id, _v: 1, ...props, ...(variant === undefined ? {} : { _variant: variant }) } }) as Block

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
    [FACT.price, mk(FACT.price, 'PRODUCT', 'USD 12.50 / pc (FOB Shenzhen)')],
    [FACT.moq, mk(FACT.moq, 'PRODUCT', '500 pcs')],
    [FACT.leadTime, mk(FACT.leadTime, 'FACTORY', '7 days sample / 25 days mass production')],
    [FACT.certNo, mk(FACT.certNo, 'CERTIFICATE', 'CE-2026-HB150W-DALI2-IP66-88412')],
    [FACT.warranty, mk(FACT.warranty, 'COMPANY', '5-year driver and LED warranty')],
  ])
}

function makeAssets() {
  return new Map([
    [
      ASSET.hero,
      {
        id: ASSET.hero,
        publicPath: '/media/hero.webp',
        width: 1600,
        height: 900,
        altText: 'Industrial factory hero banner',
        contentSha256: '1'.repeat(64),
      },
    ],
    [
      ASSET.product,
      {
        id: ASSET.product,
        publicPath: '/media/product.webp',
        width: 800,
        height: 800,
        altText: 'Commercial LED luminaire',
        contentSha256: '2'.repeat(64),
      },
    ],
  ])
}

function buildRepresentativeBlocks(locale: 'en' | 'zh-CN' | 'ar'): Block[] {
  const copy = {
    en: {
      notice: 'Direct factory supply with CE, UL & ISO 9001 compliance.',
      headline: 'Precision Industrial Manufacturing for Global B2B Projects',
      subheadline: 'Verified capacity, OEM/ODM engineering, and 7-day samples.',
      pageHead: 'Export Catalog & Engineering Specifications',
      specTitle: 'Technical Specifications',
      subTitle: 'Receive Monthly Catalog Updates',
      subConsent: 'I agree to receive catalog emails and can unsubscribe anytime.',
      inqTitle: 'Request a Project Quotation',
      inqConsent: 'By submitting you consent to inquiry processing.',
      marqueeTitle: 'Trusted in 60+ Countries',
      faqTitle: 'Technical FAQ',
    },
    'zh-CN': {
      notice: '源头工厂直供，具备 CE、UL 与 ISO 9001 国际认证。',
      headline: '面向全球工程项目的精密工业制造方案',
      subheadline: '已核验产能、OEM/ODM 工程定制与 7 天打样交付。',
      pageHead: '出口产品目录与工程规格参数',
      specTitle: '核心技术规格表',
      subTitle: '订阅月度新品目录',
      subConsent: '同意接收目录邮件，可随时退订。',
      inqTitle: '提交项目询盘获取报价',
      inqConsent: '提交即表示同意为回复询盘处理联系方式。',
      marqueeTitle: '服务全球 60+ 国家与地区采购商',
      faqTitle: '常见技术问题',
    },
    ar: {
      notice: 'توريد مباشر من المصنع بشهادات CE و UL و ISO 9001 الدولية.',
      headline: 'التصنيع الصناعي الدقيق لمشاريع الأعمال العالمية B2B',
      subheadline: 'طاقة إنتاجية موثقة وتخصيص OEM/ODM مع عينات خلال 7 أيام.',
      pageHead: 'كتالوج التصدير والمواصفات الهندسية',
      specTitle: 'المواصفات الفنية التفصيلية',
      subTitle: 'اشترك لتحديثات الكتالوج الشهرية',
      subConsent: 'أوافق على تلقي رسائل الكتالوج ويمكنني إلغاء الاشتراك في أي وقت.',
      inqTitle: 'اطلب عرض سعر لمشروعك',
      inqConsent: 'بإرسال هذا النموذج فإنك توافق على معالجة بيانات الاستفسار.',
      marqueeTitle: 'موثوق به من المستوردين في أكثر من 60 دولة',
      faqTitle: 'الأسئلة الفنية الشائعة',
    },
  }[locale]

  return [
    block('Announcement', 'ann-1', { text: copy.notice, tone: 'info' }, 'bar'),
    block('Hero', 'hero-1', {
      headline: copy.headline,
      subheadline: copy.subheadline,
      media: { kind: 'image', image: { assetId: ASSET.hero, alt: copy.headline } },
      align: 'start',
      primaryAction: { label: 'Get Quote', link: { kind: 'inquiry' } },
      secondaryAction: { label: 'Contact', link: { kind: 'page', pageId: PAGE_IDS.contact } },
    }),
    block('PageHeader', 'ph-1', { title: copy.pageHead, intro: copy.subheadline, showBreadcrumb: true }, 'banded'),
    block('ProductGrid', 'pg-1', {
      title: 'Featured Products',
      source: { kind: 'all' },
      limit: 6,
      columns: 3,
      showInquiryButton: true,
    }),
    block('SpecTable', 'spec-1', {
      title: copy.specTitle,
      striped: true,
      source: {
        kind: 'rows',
        rows: [
          { label: 'Certification Reference', value: factRef(FACT.certNo) },
          { label: 'Unit Price Reference', value: factRef(FACT.price) },
          { label: 'MOQ', value: factRef(FACT.moq) },
          { label: 'Lead Time', value: factRef(FACT.leadTime) },
        ],
      },
    }),
    block(
      'Catalog',
      'cat-page',
      {
        totalCount: 96,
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
      'Showcase',
      'sh-marquee',
      {
        title: copy.marqueeTitle,
        logos: [{ name: 'Nordlicht GmbH' }, { name: 'Keller Licht' }, { name: 'Gulf Industrial' }],
        awards: [],
        tabs: [],
      },
      'logo-marquee',
    ),
    block('SocialFollow', 'sfo-1', {
      title: 'Follow Us',
      profiles: [
        { network: 'linkedin', url: 'https://www.linkedin.com/company/example' },
        { network: 'youtube', url: 'https://www.youtube.com/@example' },
      ],
    }),
    block('Tabs', 'tabs-1', {
      title: 'Applications',
      items: [
        { label: 'Warehouses', content: { blocks: [{ type: 'p', children: [{ text: '160 lm/W industrial optics.' }] }] } },
        { label: 'Factories', content: { blocks: [{ type: 'p', children: [{ text: 'IP66 waterproof housings.' }] }] } },
      ],
    }),
    block(
      'Subscribe',
      'sub-1',
      {
        title: copy.subTitle,
        buttonLabel: 'Subscribe',
        consentText: copy.subConsent,
        successMessage: 'Subscribed.',
      },
      'inline',
    ),
    block('Accordion', 'acc-1', {
      title: copy.faqTitle,
      allowMultiple: false,
      items: [{ heading: 'What is the warranty?', body: { blocks: [{ type: 'p', children: [{ text: '5 years on drivers and LEDs.' }] }] } }],
    }),
    block('InquiryForm', 'inq-1', {
      title: copy.inqTitle,
      extraFields: ['company', 'country'],
      submitLabel: 'Send Inquiry',
      successMessage: 'Thank you.',
      consentText: copy.inqConsent,
    }),
  ]
}

function compileMultiLocaleSite(theme: Theme) {
  const locales = ['en', 'zh-CN', 'ar'] as const
  const makeLocales = (builder: (loc: (typeof locales)[number]) => PageData): PageDocument => {
    const out: Record<string, PageData> = {}
    for (const loc of locales) out[loc] = builder(loc)
    return { schemaVersion: 1, locales: out }
  }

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
      languageSwitcher: true,
      inquiryButton: { enabled: true, label: { en: 'Get Quote', 'zh-CN': '获取报价', ar: 'عرض سعر' } },
    },
    footer: {
      columns: [
        {
          title: { en: 'Company', 'zh-CN': '公司', ar: 'الشركة' },
          links: [{ label: { en: 'Contact', 'zh-CN': '联系我们', ar: 'اتصل بنا' }, link: { kind: 'page', pageId: PAGE_IDS.contact } }],
        },
      ],
      legal: { privacyPageId: PAGE_IDS.privacy, termsPageId: PAGE_IDS.terms },
      copyright: { en: 'Global Manufacturer Co., Ltd.', 'zh-CN': '全球智造有限公司', ar: 'شركة التصنيع العالمية المحدودة' },
      social: [],
      aiNotice: false,
    },
    contact: { email: 'sales@manufacturer.example', whatsapp: '+8613800138000' },
    seo: {
      titleTemplate: { en: '%s | Manufacturer', 'zh-CN': '%s | 制造商', ar: '%s | المصنع' },
      defaultDescription: { en: 'B2B export factory.', 'zh-CN': 'B2B 外贸工厂。', ar: 'مصنع تصدير B2B.' },
    },
    analytics: {},
  } as SiteSettings

  const input: CompileInput = {
    tenantId: uuid(0xd1),
    releaseId: `rel-visual-rtl-${theme.id}`,
    baseUrl: `https://${theme.id}.sites.neutral-host.test`,
    trustLevel: 'T2',
    today: '2026-12-15',
    site: {
      settings,
      pages: [
        {
          id: PAGE_IDS.home,
          type: 'HOME' as PageType,
          route: '/',
          document: makeLocales((loc) => ({ root: { props: { title: `${theme.name.en} (${loc})` } }, content: buildRepresentativeBlocks(loc) })),
        },
        {
          id: PAGE_IDS.contact,
          type: 'CONTACT' as PageType,
          route: '/contact',
          document: makeLocales(() => ({
            root: { props: { title: 'Contact' } },
            content: [
              block('InquiryForm', 'c-inq', {
                title: 'Contact Export Sales',
                extraFields: ['company'],
                submitLabel: 'Send',
                successMessage: 'Received.',
                consentText: 'I agree.',
              }),
            ],
          })),
        },
        {
          id: PAGE_IDS.privacy,
          type: 'PRIVACY' as PageType,
          route: '/privacy',
          document: makeLocales(() => ({
            root: { props: { title: 'Privacy' } },
            content: [block('RichText', 'p-rt', { content: { blocks: [{ type: 'p', children: [{ text: 'Privacy policy.' }] }] }, width: 'normal' })],
          })),
        },
        {
          id: PAGE_IDS.terms,
          type: 'TERMS' as PageType,
          route: '/terms',
          document: makeLocales(() => ({
            root: { props: { title: 'Terms' } },
            content: [block('RichText', 't-rt', { content: { blocks: [{ type: 'p', children: [{ text: 'Terms of service.' }] }] }, width: 'normal' })],
          })),
        },
        {
          id: PAGE_IDS.notFound,
          type: 'NOT_FOUND' as PageType,
          route: '/404',
          document: makeLocales(() => ({
            root: { props: { title: 'Not Found', noindex: true } },
            content: [block('RichText', 'nf-rt', { content: { blocks: [{ type: 'p', children: [{ text: 'Not found.' }] }] }, width: 'normal' })],
          })),
        },
      ],
    },
    theme,
    confirmedFacts: makeFacts(),
    assets: makeAssets(),
  }

  const artifact = compileStaticSiteRelease(input, registry)
  const css = artifact.files[artifact.hashedCssPath]?.content ?? ''
  return {
    artifact,
    css,
    enHtml: artifact.files['index.html']?.content ?? '',
    zhHtml: artifact.files['zh-CN/index.html']?.content ?? '',
    arHtml: artifact.files['ar/index.html']?.content ?? '',
  }
}

const normCss = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ')

function extractMediaBlocks(css: string): { cond: string; body: string; start: number; end: number }[] {
  const out: { cond: string; body: string; start: number; end: number }[] = []
  const re = /@media\s*([^{]+)\{/g
  let m: RegExpExecArray | null = re.exec(css)
  while (m) {
    let depth = 1
    let i = m.index + m[0].length
    while (i < css.length && depth > 0) {
      if (css[i] === '{') depth++
      else if (css[i] === '}') depth--
      i++
    }
    out.push({ cond: (m[1] as string).trim(), body: css.slice(m.index + m[0].length, i - 1), start: m.index, end: i })
    re.lastIndex = i
    m = re.exec(css)
  }
  return out
}

function relativeLuminance(hex: string): number {
  const cleaned = hex.replace('#', '')
  const n = Number.parseInt(cleaned, 16)
  const channels = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * (channels[0] ?? 0) + 0.7152 * (channels[1] ?? 0) + 0.0722 * (channels[2] ?? 0)
}

function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA)
  const l2 = relativeLuminance(hexB)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

describe('RENDERER-VISUAL-RTL-PLAYWRIGHT · 全部 6 套主题模式与 T01–T10 多语/RTL 编译验收', () => {
  it('覆盖全部 6 套 Site Theme 模式（Studio/Fresh/Midnight/Warm/Ruby/Forest）与 T03–T10 共 14 套内置主题，全部通过 WCAG 2.2 AA 4.5:1', () => {
    expect(BUILTIN_THEMES).toHaveLength(6)
    expect(TEMPLATE_THEMES).toHaveLength(8)
    expect(ALL_BUILTIN_THEMES).toHaveLength(14)

    const figmaModes = new Set(BUILTIN_SITE_TEMPLATES.map((t) => t.figmaThemeMode))
    for (const mode of ['Studio', 'Midnight', 'Warm', 'Ruby', 'Forest'] as const) {
      expect(figmaModes.has(mode), `missing Figma mode ${mode}`).toBe(true)
    }
    // Fresh 主题对应内置小家电极简清新色板（appliance-minimal）
    expect(ALL_BUILTIN_THEMES.some((t) => t.id === 'appliance-minimal')).toBe(true)

    for (const theme of ALL_BUILTIN_THEMES) {
      expect(checkContrast(theme.tokens), `WCAG contrast failure on ${theme.id}`).toEqual([])
    }
  })

  it.each(ALL_BUILTIN_THEMES.map((t) => [t.id, t] as const))(
    '主题 %s：en/zh-CN/ar 三语编译通过性能预算（<= 70 KB 首屏 JS、<= 120 KB 动效、零第三方脚本）与 dir="rtl" 方向标记',
    (_id, theme) => {
      const { artifact, enHtml, zhHtml, arHtml, css } = compileMultiLocaleSite(theme)

      expect(enHtml).toMatch(/<html\s+lang="en">/)
      expect(enHtml).not.toContain('dir="rtl"')
      expect(zhHtml).toMatch(/<html\s+lang="zh-CN">/)
      expect(zhHtml).not.toContain('dir="rtl"')
      expect(arHtml).toMatch(/<html\s+lang="ar"\s+dir="rtl">/)

      expect(css).not.toMatch(/https?:\/\//i)
      expect(css).not.toContain('100vw')
      expect(css).not.toContain('0.01ms')

      for (const entryPath of ['index.html', 'zh-CN/index.html', 'ar/index.html']) {
        const audit = renderer.auditCompiledReleasePerformance(artifact, entryPath)
        expect(audit.withinBudget, `${theme.id} ${entryPath}: ${audit.violations.join('; ')}`).toBe(true)
        expect(audit.compressedScriptBytes).toBeLessThanOrEqual(MAX_COMPRESSED_SCRIPT_BYTES)
        expect(audit.deferredMotionScriptBytes).toBeLessThanOrEqual(MAX_DEFERRED_MOTION_BYTES)
        expect(audit.thirdPartyScriptCount).toBe(0)
      }
    },
  )

  it('编译 CSS 强制 390px 移动端零横向溢出守卫（长 token/表格换行、grid/flex min-inline-size: 0、窄屏单列折叠）', () => {
    const sampleTheme = ALL_BUILTIN_THEMES.find((t) => t.id === 'lighting-architectural') ?? ALL_BUILTIN_THEMES[0]
    if (!sampleTheme) throw new Error('missing sample theme')
    const { css } = compileMultiLocaleSite(sampleTheme)
    const n = normCss(css)

    // 长 SKU / URL 在正文与表格中必须允许换行，防止 390px 横向撑爆
    expect(n).toMatch(/body\s*\{[^}]*overflow-wrap:\s*anywhere/)
    expect(n).toMatch(/table\s*\{[^}]*max-inline-size:\s*100%/)
    expect(n).toMatch(/th,\s*td\s*\{[^}]*overflow-wrap:\s*anywhere/)
    expect(n).toContain('min-inline-size: 0')

    // 窄屏（<= 47.99rem）下 side-by-side 产品网格与 subscribe-inline 表单折叠为单列，消除 390px 溢出风险
    const mobileBlocks = extractMediaBlocks(n)
      .filter((b) => /max-width:\s*47\.99rem/.test(b.cond))
      .map((b) => b.body)
      .join(' ')
    expect(mobileBlocks).toContain('.product-grid-side-by-side .card-grid')
    expect(mobileBlocks).toContain('.subscribe-inline form')
    expect(mobileBlocks).toContain('minmax(0, 1fr)')
  })

  it('编译 CSS 强制 >= 44px 可点击触控目标（导航链接/分页/社媒/选项卡/快捷渠道/折叠标题）', () => {
    const sampleTheme = ALL_BUILTIN_THEMES[0]
    if (!sampleTheme) throw new Error('missing sample theme')
    const { css } = compileMultiLocaleSite(sampleTheme)
    const n = normCss(css)

    // 确认这些在真实 390px 视口下曾实测 < 44px 的交互控件全部拥有 >= 44px 的最小块/行内尺寸规则
    expect(n).toMatch(/\.nav-list a[^}]*min-block-size:\s*44px/)
    expect(n).toMatch(/\.page-link[^}]*min-inline-size:\s*(?:44px|2\.75rem|48px)/)
    expect(n).toMatch(/\.social-link[^}]*min-block-size:\s*44px/)
    expect(n).toMatch(/\.tab-btn[^}]*min-block-size:\s*44px/)
    expect(n).toMatch(/\.dock-link[^}]*min-block-size:\s*44px/)
    expect(n).toMatch(/\.block-accordion summary,\s*\.block-faq summary[^}]*min-block-size:\s*44px/)
  })

  it('编译 CSS 遵循 MWG typography / css-layout / motion：逻辑属性、text-wrap: balance/pretty 与 RTL 跑马灯门控在 no-preference 内', () => {
    const sampleTheme = ALL_BUILTIN_THEMES.find((t) => t.id === 'machinery-midnight') ?? ALL_BUILTIN_THEMES[0]
    if (!sampleTheme) throw new Error('missing sample theme')
    const { css } = compileMultiLocaleSite(sampleTheme)
    const n = normCss(css)

    expect(n).toMatch(/body\s*\{[^}]*text-align:\s*start/)
    expect(n).toMatch(/h1,\s*h2,\s*h3,\s*h4\s*\{[^}]*text-wrap:\s*balance/)
    expect(n).toMatch(/p,\s*li\s*\{[^}]*text-wrap:\s*pretty/)
    expect(n).toContain('padding-inline')
    expect(n).toContain('inset-inline')
    expect(n).toContain('border-block')
    expect(n).toContain('margin-block')

    // RTL 跑马灯动画必须存在，且严格门控在 @media (prefers-reduced-motion: no-preference) 内
    const noPrefBody = extractMediaBlocks(n)
      .filter((b) => /prefers-reduced-motion\s*:\s*no-preference/.test(b.cond))
      .map((b) => b.body)
      .join(' ')
    expect(noPrefBody).toContain('@keyframes marquee-scroll-rtl')
    expect(noPrefBody).toContain('translateX(50%)')
    expect(noPrefBody).toContain('[dir="rtl"] .showcase-logo-marquee .marquee-track')

    // no-preference 外部不得出现 marquee-scroll-rtl
    let outside = ''
    let pos = 0
    for (const b of extractMediaBlocks(n).filter((x) => /prefers-reduced-motion\s*:\s*no-preference/.test(x.cond))) {
      outside += n.slice(pos, b.start)
      pos = b.end
    }
    outside += n.slice(pos)
    expect(outside).not.toContain('marquee-scroll-rtl')
  })
})

describe('RENDERER-VISUAL-RTL-PLAYWRIGHT · 三套买家主题预设（20:56 / 20:2628 / 17:2）视觉、对比度与 RTL 验收', () => {
  it('全部 3 套买家主题预设满足 WCAG 2.2 AA >= 4.5:1 对比度（含正文、次要文字、按钮、危险/警示/成功状态徽章）', () => {
    const presets = listBuyerThemePresets()
    expect(presets).toHaveLength(3)

    for (const preset of presets) {
      const c = preset.colors
      expect(contrastRatio(c.text, c.bg), `${preset.id} text/bg`).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(c.text, c.surface), `${preset.id} text/surface`).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(c.textMuted, c.bg), `${preset.id} muted/bg`).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(c.textMuted, c.surface), `${preset.id} muted/surface`).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(c.primary, c.onPrimary), `${preset.id} primary/onPrimary`).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(c.accent, c.onAccent), `${preset.id} accent/onAccent`).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(c.warning, c.warningBg), `${preset.id} warning/warningBg`).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(c.danger, c.dangerBg), `${preset.id} danger/dangerBg`).toBeGreaterThanOrEqual(4.5)

      const css = buildBuyerThemeCss(preset.id, { includeStickyMobileBar: true })
      const successTextMatch = /--bt-success-text:\s*(#[0-9a-fA-F]{6})\s*;/.exec(css)
      expect(successTextMatch, `${preset.id} missing --bt-success-text token`).not.toBeNull()
      expect(contrastRatio(successTextMatch?.[1] ?? '#ffffff', c.successBg), `${preset.id} success-text/successBg`).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('买家主题 CSS 满足 >= 44px 触控目标（含 lang-pill / chip / details summary）、:focus-visible 焦点框、RTL 逻辑属性与无 0.01ms reduced-motion', () => {
    for (const preset of listBuyerThemePresets()) {
      const css = buildBuyerThemeCss(preset.id, { includeStickyMobileBar: true })
      const n = normCss(css)

      expect(n).toMatch(/body\s*\{[^}]*text-align:\s*start/)
      expect(n).toContain('margin-inline')
      expect(n).toContain('padding-inline')
      expect(n).toContain('inset-inline')
      expect(n).toContain('border-inline-start')
      expect(n).toContain(':focus-visible')
      expect(n).toContain('outline-offset')

      // 曾实测 36px 的三个控件必须全部提升至 var(--bt-target-min)（44px）
      expect(n).toMatch(/\.bt-lang-pill\s*\{[^}]*min-block-size:\s*var\(--bt-target-min\)/)
      expect(n).toMatch(/\.bt-lang-pill\s*\{[^}]*min-inline-size:\s*var\(--bt-target-min\)/)
      expect(n).toMatch(/\.bt-chip\s*\{[^}]*min-block-size:\s*var\(--bt-target-min\)/)
      expect(n).toMatch(/\.bt-details summary\s*\{[^}]*min-block-size:\s*var\(--bt-target-min\)/)

      // 保留 prefers-reduced-motion: reduce 且去除 0.01ms 反模式
      expect(n).toContain('prefers-reduced-motion: reduce')
      expect(n).not.toContain('0.01ms')
      expect(n).not.toContain('100vw')
      expect(n).not.toMatch(/https?:\/\//i)
    }
  })

  it('代表性买家页面（B05/B06/B09/P01/P02/P03）在 en / zh-CN / ar (dir="rtl") 下全部通过预算、零外链与无障碍审计', () => {
    for (const preset of listBuyerThemePresets()) {
      for (const locale of ['en', 'zh-CN', 'ar'] as const) {
        const shell = {
          locale,
          themePreset: preset.id,
          brandName: 'LUMENPRO LIGHTING',
          legalEntityName: 'Shenzhen LumenPro Optoelectronics Co., Ltd.',
          companyAddress: 'No. 88 Industrial Rd, Shenzhen, China',
          contactEmail: 'sales@lumenpro.example.com',
          basketCount: 2,
          includeStickyMobileBar: true,
          whatsappHref: 'https://wa.me/8613800000000',
          reportSiteHref: '/report-site',
        }
        const docs = [
          renderInquiryBasketPage({
            ...shell,
            mode: 'basket',
            items: [{ sku: 'HB-150W', name: '150W UFO High Bay', specSummary: '160 lm/W · ENEC', moq: 50, quantity: 100 }],
          }),
          renderProductCatalogSearchPage({
            ...shell,
            certificationFilters: ['ENEC', 'CE'],
            categories: [{ id: 'ind', name: 'Industrial', count: 12 }],
            products: [
              {
                id: 'p1',
                sku: 'HB-150W',
                name: '150W UFO High Bay',
                categoryPath: ['Industrial'],
                powerLabel: '150W',
                certifications: ['ENEC'],
                moqLabel: 'MOQ 50 pcs',
                tieredPricingConfirmed: true,
                detailHref: '/products/hb-150w',
              },
            ],
          }),
          renderTechnicalDownloadsFaqPage({
            ...shell,
            downloads: [{ id: 'd1', title: 'HB-150W IES', format: 'IES', sizeLabel: '340 KB', category: 'Photometry', href: '/files/hb.ies' }],
            faqs: [{ question: 'MOQ?', answer: '50 pcs.' }],
          }),
          renderBuyerQuotePiPage({
            ...shell,
            quoteNo: 'PI-2026-0142',
            versionLabel: 'v2',
            buyerCompany: 'Keller Licht GmbH',
            trustBadgeLabel: 'T2 Verified',
            incoterms: 'FOB Shenzhen',
            currency: 'USD',
            validUntil: '2026-12-31',
            lineItems: [{ sku: 'HB-150W', description: '150W High Bay', quantity: 100, unitPrice: 'USD 48.00', lineTotal: 'USD 4,800.00' }],
            grandTotal: 'USD 4,800.00',
            milestones: [{ index: 1, totalMilestones: 2, title: '30% Deposit', percentage: 30, amount: 'USD 1,440.00', status: 'due' }],
            checkoutHref: '/checkout/pi-2026-0142',
            pdfHref: '/quotes/pi-2026-0142.pdf',
            revisionActionHref: '/quotes/pi-2026-0142/revision',
          }),
          renderMilestoneCheckoutPage({
            ...shell,
            piNumber: 'PI-2026-0142',
            versionLabel: 'v2',
            milestoneLabel: '30% Deposit',
            amountDisplay: 'USD 1,440.00',
            remainingValidityLabel: '47:50:00',
            trustBadgeLabel: 'T2 Verified',
            bankWire: {
              bankName: 'Citibank HK',
              swiftCode: 'CITIHKHX',
              maskedAccount: '6218 **** **** 8821',
              tailDigits: '8821',
              remittanceRef: 'REF-0142',
            },
            verifyAccountHref: '/verify/pi-2026-0142',
            wireSlipUploadAction: '/api/pay/slip',
          }),
          renderAntiFraudBankVerifyPage({
            ...shell,
            piNumber: 'PI-2026-0142',
            versionLabel: 'v2',
            depositAmount: 'USD 1,440.00',
            bankName: 'Citibank HK',
            swiftCode: 'CITIHKHX',
            maskedAccount: '6218 **** **** 8821',
            tailDigits: '8821',
            lastLockedLabel: 'Locked 128 days ago',
            returnToCheckoutHref: '/pay/pi-2026-0142',
            reportMismatchHref: '/report-bank-mismatch',
          }),
        ]

        for (const doc of docs) {
          expect(doc.dir).toBe(locale === 'ar' ? 'rtl' : 'ltr')
          expect(doc.html).toContain(`dir="${locale === 'ar' ? 'rtl' : 'ltr'}"`)
          const audit = auditBuyerTemplateHtml(doc.html)
          expect(audit.passed, `${preset.id} ${locale} ${doc.pageId}: ${audit.violations.join('; ')}`).toBe(true)
          expect(audit.thirdPartyScriptCount).toBe(0)
          expect(audit.criticalPathBytes).toBeLessThanOrEqual(MAX_COMPRESSED_SCRIPT_BYTES)
        }
      }
    }
  })
})
