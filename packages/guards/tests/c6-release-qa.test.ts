import { factRef, type ResolvableFact } from '@platform/core'
import { CORE_BLOCKS, createRegistry, type KnownIds, type PageType } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { type AssetMetaSnapshot, type LegalDocKind, type QaFinding, REQUIRED_LEGAL_DOCS, runSiteReleaseQa, type SiteReleaseQaInput } from '../src/index.ts'

const TODAY = '2026-11-27'
const REGISTRY = createRegistry(CORE_BLOCKS)

const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

const PAGE_IDS = {
  home: uuid(0x101),
  contact: uuid(0x102),
  privacy: uuid(0x103),
  terms: uuid(0x104),
  notFound: uuid(0x105),
  about: uuid(0x106),
  productTemplate: uuid(0x107),
} as const

const FACT_IDS = {
  confirmedLumen: uuid(0x201),
  confirmedPhone: uuid(0x202),
  draftFact: uuid(0x203),
  expiringToday: uuid(0x204),
  missingFact: uuid(0x299),
} as const

const ASSET_IDS = {
  workshop: uuid(0x301),
  missingFromKnown: uuid(0x399),
} as const

const PRODUCT_IDS = {
  valid: uuid(0x401),
  missing: uuid(0x499),
} as const

const CATEGORY_IDS = {
  valid: uuid(0x501),
  missing: uuid(0x599),
} as const

interface TestPageEntry {
  id: string
  type: PageType
  route: string
  document: {
    schemaVersion: 1
    locales: Record<string, { root: { props: { title: string } }; content: unknown[] }>
  }
}

interface TestSiteSettings {
  schemaVersion: 1
  theme: { id: string }
  defaultLocale: 'en'
  locales: ['en', 'zh-CN']
  header: {
    logo: null
    nav: { label: Record<string, string>; link: unknown }[]
    languageSwitcher: boolean
    inquiryButton: { enabled: boolean; label: Record<string, string> }
  }
  footer: {
    columns: { title: Record<string, string>; links: { label: Record<string, string>; link: unknown }[] }[]
    legal: { privacyPageId: string; termsPageId: string }
    copyright: Record<string, string>
    social: unknown[]
    aiNotice: boolean
  }
  contact: {
    email?: unknown
    phone?: unknown
    whatsapp?: string
    address?: unknown
  }
  seo: {
    titleTemplate: Record<string, string>
    defaultDescription: Record<string, string>
  }
  analytics: Record<string, never>
}

function makeFacts(): Map<string, ResolvableFact> {
  return new Map<string, ResolvableFact>([
    [
      FACT_IDS.confirmedLumen,
      {
        status: 'CONFIRMED',
        valid_until: '2027-06-01',
        value: { t: 'number', n: 1500, unit: 'lm' },
      },
    ],
    [
      FACT_IDS.confirmedPhone,
      {
        status: 'CONFIRMED',
        valid_until: null,
        value: { t: 'text', text: '+86-755-55550100' },
      },
    ],
    [
      FACT_IDS.draftFact,
      {
        status: 'DRAFT',
        valid_until: null,
        value: { t: 'number', n: 2800, unit: 'lm' },
      },
    ],
    [
      FACT_IDS.expiringToday,
      {
        status: 'CONFIRMED',
        valid_until: TODAY,
        value: { t: 'number', n: 1900, unit: 'lm' },
      },
    ],
  ])
}

function makePageEntry(
  id: string,
  type: PageType,
  route: string,
  titles: { en: string; 'zh-CN': string },
  contentByLocale: (locale: 'en' | 'zh-CN') => unknown[] = () => [],
): TestPageEntry {
  return {
    id,
    type,
    route,
    document: {
      schemaVersion: 1,
      locales: {
        en: { root: { props: { title: titles.en } }, content: contentByLocale('en') },
        'zh-CN': { root: { props: { title: titles['zh-CN'] } }, content: contentByLocale('zh-CN') },
      },
    },
  }
}

function makeBaselineSettings(): TestSiteSettings {
  return {
    schemaVersion: 1,
    theme: { id: 'lighting-studio' },
    defaultLocale: 'en',
    locales: ['en', 'zh-CN'],
    header: {
      logo: null,
      nav: [
        { label: { en: 'Home', 'zh-CN': '首页' }, link: { kind: 'page', pageId: PAGE_IDS.home } },
        { label: { en: 'Contact', 'zh-CN': '联系我们' }, link: { kind: 'page', pageId: PAGE_IDS.contact } },
      ],
      languageSwitcher: true,
      inquiryButton: { enabled: true, label: { en: 'Get a quote', 'zh-CN': '获取报价' } },
    },
    footer: {
      columns: [
        {
          title: { en: 'Company', 'zh-CN': '公司' },
          links: [{ label: { en: 'Contact', 'zh-CN': '联系我们' }, link: { kind: 'page', pageId: PAGE_IDS.contact } }],
        },
      ],
      legal: { privacyPageId: PAGE_IDS.privacy, termsPageId: PAGE_IDS.terms },
      copyright: { en: 'Example Lighting Co., Ltd.', 'zh-CN': '示例照明有限公司' },
      social: [],
      aiNotice: false,
    },
    contact: {
      email: 'sales@example-lighting.com',
      phone: factRef(FACT_IDS.confirmedPhone),
    },
    seo: {
      titleTemplate: { en: '%s | Example Lighting', 'zh-CN': '%s | 示例照明' },
      defaultDescription: { en: 'Commercial LED luminaire manufacturer.', 'zh-CN': '商业照明灯具制造商。' },
    },
    analytics: {},
  }
}

function makeBaselinePages(): TestPageEntry[] {
  return [
    makePageEntry(PAGE_IDS.home, 'HOME', '/', { en: 'Home', 'zh-CN': '首页' }, (locale) => [
      {
        type: 'Hero',
        props: {
          id: `hero-${locale}`,
          _v: 1,
          headline: locale === 'en' ? 'Commercial Lighting Manufacturer' : '商业照明灯具制造',
          subheadline: locale === 'en' ? 'Engineered luminaires for industrial facilities.' : '面向工业设施的照明灯具。',
          media: { kind: 'none' },
          align: 'start',
        },
      },
      {
        type: 'FactoryStats',
        props: {
          id: `stats-${locale}`,
          _v: 1,
          title: locale === 'en' ? 'Verified Output' : '已核验参数',
          items: [
            {
              label: locale === 'en' ? 'Luminous Flux' : '光通量',
              value: factRef(FACT_IDS.confirmedLumen),
              icon: 'lightbulb',
            },
          ],
        },
      },
      {
        type: 'Image',
        props: {
          id: `img-${locale}`,
          _v: 1,
          image: {
            assetId: ASSET_IDS.workshop,
            alt: locale === 'en' ? 'Assembly workshop' : '装配车间实拍',
          },
          aspect: '16:9',
        },
      },
    ]),
    makePageEntry(PAGE_IDS.contact, 'CONTACT', '/contact', { en: 'Contact Us', 'zh-CN': '联系我们' }, (locale) => [
      {
        type: 'InquiryForm',
        props: {
          id: `inq-${locale}`,
          _v: 1,
          title: locale === 'en' ? 'Send us an inquiry' : '发送询盘',
          extraFields: ['company', 'country'],
          submitLabel: locale === 'en' ? 'Send inquiry' : '提交询盘',
          successMessage: locale === 'en' ? 'Thank you. We will reply promptly.' : '感谢留言，我们将尽快回复。',
          consentText:
            locale === 'en'
              ? 'By submitting this form you agree that we process your details to answer your inquiry.'
              : '提交表单即表示您同意我们为回复询盘而处理您的联系信息。',
        },
      },
    ]),
    makePageEntry(PAGE_IDS.privacy, 'PRIVACY', '/privacy', { en: 'Privacy Policy', 'zh-CN': '隐私政策' }, (locale) => [
      {
        type: 'RichText',
        props: {
          id: `privacy-rt-${locale}`,
          _v: 1,
          content: {
            blocks: [
              {
                type: 'p',
                children: [
                  {
                    text:
                      locale === 'en'
                        ? 'We collect inquiry contact details solely to respond to business requests.'
                        : '我们仅收集必要的联系信息以响应商业询盘。',
                  },
                ],
              },
            ],
          },
          width: 'normal',
        },
      },
    ]),
    makePageEntry(PAGE_IDS.terms, 'TERMS', '/terms', { en: 'Terms of Service', 'zh-CN': '使用条款' }, (locale) => [
      {
        type: 'RichText',
        props: {
          id: `terms-rt-${locale}`,
          _v: 1,
          content: {
            blocks: [
              {
                type: 'p',
                children: [
                  {
                    text: locale === 'en' ? 'All product quotations are subject to formal confirmation.' : '所有产品报价均以正式书面确认为准。',
                  },
                ],
              },
            ],
          },
          width: 'normal',
        },
      },
    ]),
    makePageEntry(PAGE_IDS.notFound, 'NOT_FOUND', '/404', {
      en: 'Page Not Found',
      'zh-CN': '页面未找到',
    }),
  ]
}

function makeKnownIds(): KnownIds {
  return {
    productIds: new Set([PRODUCT_IDS.valid]),
    categoryIds: new Set([CATEGORY_IDS.valid]),
    assetIds: new Set([ASSET_IDS.workshop]),
    themeIds: new Set(['lighting-studio']),
  }
}

function makeAssetsMap(): Map<string, AssetMetaSnapshot> {
  return new Map<string, AssetMetaSnapshot>([
    [
      ASSET_IDS.workshop,
      {
        id: ASSET_IDS.workshop,
        exists: true,
        bytes: 120_000,
        altText: 'Assembly workshop',
        publishable: true,
      },
    ],
  ])
}

function makeQaInput(overrides: Partial<SiteReleaseQaInput> = {}): SiteReleaseQaInput {
  return {
    profile: 'NORMAL',
    today: TODAY,
    site: {
      settings: makeBaselineSettings(),
      pages: makeBaselinePages(),
    },
    blockRegistry: REGISTRY,
    knownIds: makeKnownIds(),
    facts: makeFacts(),
    allowedDomains: ['example-lighting.com'],
    acceptedLegalDocs: new Set<LegalDocKind>(REQUIRED_LEGAL_DOCS),
    formDeliveryProbeOk: true,
    assets: makeAssetsMap(),
    scores: {
      performance: 95,
      accessibility: 96,
      seo: 94,
    },
    staleTranslationRoutes: [],
    brokenExternalUrls: [],
    ...overrides,
  }
}

function assertFindingShape(finding: QaFinding): void {
  expect(finding.code.length).toBeGreaterThan(0)
  expect(finding.pointer.startsWith('/')).toBe(true)
  expect(finding.message.length).toBeGreaterThan(0)
  expect(finding.fixHint.length).toBeGreaterThan(0)
}

describe('C6 网站发布自动质检引擎 (runSiteReleaseQa)', () => {
  it('完整合规的基准整站草稿通过质检，且无阻断项和警告项', () => {
    const report = runSiteReleaseQa(makeQaInput())

    expect(report.profile).toBe('NORMAL')
    expect(report.passed).toBe(true)
    expect(report.blockers).toEqual([])
    expect(report.warnings).toEqual([])
    expect(report.referencedFactIds).toContain(FACT_IDS.confirmedLumen)
    expect(report.referencedFactIds).toContain(FACT_IDS.confirmedPhone)
  })

  it('R-017: 仅配置 phone 或 whatsapp 时（至少一种联系方式渠道）允许发布', () => {
    const settingsOnlyWhatsapp = makeBaselineSettings()
    settingsOnlyWhatsapp.contact = { whatsapp: '+8613800138000' }

    const report = runSiteReleaseQa(
      makeQaInput({
        site: { settings: settingsOnlyWhatsapp, pages: makeBaselinePages() },
      }),
    )
    expect(report.passed).toBe(true)
    expect(report.blockers).toEqual([])
  })

  interface InvalidDraftScenario {
    readonly name: string
    readonly build: () => SiteReleaseQaInput
    readonly expectedCode?: string
    readonly expectedPointerPrefix?: string
  }

  const invalidDrafts: readonly InvalidDraftScenario[] = [
    // 1-5: 缺少必需页面
    ...(['HOME', 'CONTACT', 'PRIVACY', 'TERMS', 'NOT_FOUND'] as const).map(
      (missingType, idx): InvalidDraftScenario => ({
        name: `${String(idx + 1).padStart(2, '0')}. 缺少必需页面 ${missingType}`,
        expectedCode: 'missing_required_page',
        expectedPointerPrefix: '/pages',
        build: () => {
          const pages = makeBaselinePages().filter((p) => p.type !== missingType)
          return makeQaInput({ site: { settings: makeBaselineSettings(), pages } })
        },
      }),
    ),

    // 6-7: 法律链接指向错误页面 / 不存在页面
    {
      name: '06. 隐私政策法律链接指错页面 (指向 HOME)',
      expectedCode: 'legal_link_wrong_page',
      expectedPointerPrefix: '/settings/footer/legal/privacyPageId',
      build: () => {
        const settings = makeBaselineSettings()
        settings.footer.legal.privacyPageId = PAGE_IDS.home
        return makeQaInput({ site: { settings, pages: makeBaselinePages() } })
      },
    },
    {
      name: '07. 使用条款法律链接指向不存在页面',
      expectedCode: 'legal_link_missing_page',
      expectedPointerPrefix: '/settings/footer/legal/termsPageId',
      build: () => {
        const settings = makeBaselineSettings()
        settings.footer.legal.termsPageId = uuid(0x998)
        return makeQaInput({ site: { settings, pages: makeBaselinePages() } })
      },
    },

    // 8: 全站无任何询盘入口
    {
      name: '08. 全站无任何询盘入口（关闭页头询盘按钮且无询盘区块）',
      expectedCode: 'no_inquiry_entry',
      expectedPointerPrefix: '/settings/header/inquiryButton',
      build: () => {
        const settings = makeBaselineSettings()
        settings.header.inquiryButton.enabled = false
        const pages = makeBaselinePages().map((p) =>
          p.type === 'CONTACT'
            ? makePageEntry(PAGE_IDS.contact, 'CONTACT', '/contact', {
                en: 'Contact Us',
                'zh-CN': '联系我们',
              })
            : p,
        )
        return makeQaInput({ site: { settings, pages } })
      },
    },

    // 9: R-017 联系方式全空
    {
      name: '09. R-017: 有 CONTACT 页但联系方式邮箱/电话/WhatsApp 全空',
      expectedPointerPrefix: '/settings/contact',
      build: () => {
        const settings = makeBaselineSettings()
        settings.contact = { address: 'Shenzhen Industrial Park' }
        return makeQaInput({ site: { settings, pages: makeBaselinePages() } })
      },
    },

    // 10-13: 页面事实引用不合法
    {
      name: '10. 页面区块引用 DRAFT 未确认事实',
      expectedPointerPrefix: `/pages/${PAGE_IDS.home}`,
      build: () => {
        const pages = makeBaselinePages()
        const home = pages[0] as TestPageEntry
        home.document.locales.en?.content.push({
          type: 'FactoryStats',
          props: {
            id: 'stats-draft',
            _v: 1,
            items: [{ label: 'Draft Lumen', value: factRef(FACT_IDS.draftFact) }],
          },
        })
        return makeQaInput({ site: { settings: makeBaselineSettings(), pages } })
      },
    },
    {
      name: '11. 页面区块引用不存在的事实',
      expectedPointerPrefix: `/pages/${PAGE_IDS.home}`,
      build: () => {
        const pages = makeBaselinePages()
        const home = pages[0] as TestPageEntry
        home.document.locales.en?.content.push({
          type: 'FactoryStats',
          props: {
            id: 'stats-missing',
            _v: 1,
            items: [{ label: 'Missing Fact', value: factRef(FACT_IDS.missingFact) }],
          },
        })
        return makeQaInput({ site: { settings: makeBaselineSettings(), pages } })
      },
    },
    {
      name: '12. R-001: 页面区块引用今天正好到期的事实',
      expectedPointerPrefix: `/pages/${PAGE_IDS.home}`,
      build: () => {
        const pages = makeBaselinePages()
        const home = pages[0] as TestPageEntry
        home.document.locales.en?.content.push({
          type: 'FactoryStats',
          props: {
            id: 'stats-expiring-today',
            _v: 1,
            items: [{ label: 'Expiring Lumen', value: factRef(FACT_IDS.expiringToday) }],
          },
        })
        return makeQaInput({ site: { settings: makeBaselineSettings(), pages } })
      },
    },
    {
      name: '13. 页面存在畸形 $fact 引用',
      expectedCode: 'malformed_fact_ref',
      expectedPointerPrefix: `/pages/${PAGE_IDS.home}`,
      build: () => {
        const pages = makeBaselinePages()
        const home = pages[0] as TestPageEntry
        home.document.locales.en?.content.push({
          type: 'RichText',
          props: {
            id: 'rt-malformed',
            _v: 1,
            content: {
              blocks: [{ type: 'p', children: [{ $fact: 'invalid-fact-id' }] }],
            },
            width: 'normal',
          },
        })
        return makeQaInput({ site: { settings: makeBaselineSettings(), pages } })
      },
    },

    // 14: R-031 站点设置 /settings 引用未确认事实
    {
      name: '14. R-031: 站点设置 /settings 引用未确认或过期事实',
      expectedPointerPrefix: '/settings',
      build: () => {
        const settings = makeBaselineSettings()
        settings.contact.phone = factRef(FACT_IDS.draftFact)
        return makeQaInput({ site: { settings, pages: makeBaselinePages() } })
      },
    },

    // 15-16: R-020 页面纯文本手写未绑定高风险声明 / 功效声明
    {
      name: '15. R-020: 页面纯文本手写未绑定数值与单位声明',
      expectedPointerPrefix: `/pages/${PAGE_IDS.home}`,
      build: () => {
        const pages = makeBaselinePages()
        const home = pages[0] as TestPageEntry
        home.document.locales.en?.content.push({
          type: 'RichText',
          props: {
            id: 'rt-unbound-num',
            _v: 1,
            content: {
              blocks: [{ type: 'p', children: [{ text: 'Our high bay delivers 2800 lm at 25 W.' }] }],
            },
            width: 'normal',
          },
        })
        return makeQaInput({ site: { settings: makeBaselineSettings(), pages } })
      },
    },
    {
      name: '16. 页面纯文本包含无证据除菌与绝对化最高级声明',
      expectedPointerPrefix: `/pages/${PAGE_IDS.home}`,
      build: () => {
        const pages = makeBaselinePages()
        const home = pages[0] as TestPageEntry
        home.document.locales.en?.content.push({
          type: 'RichText',
          props: {
            id: 'rt-efficacy',
            _v: 1,
            content: {
              blocks: [
                {
                  type: 'p',
                  children: [{ text: 'Kills 99.9% of bacteria and recognized as #1 in the world.' }],
                },
              ],
            },
            width: 'normal',
          },
        })
        return makeQaInput({ site: { settings: makeBaselineSettings(), pages } })
      },
    },

    // 17-20: 断链与缺失引用目标
    {
      name: '17. 站内链接指向不存在页面 ID',
      expectedCode: 'broken_link',
      expectedPointerPrefix: `/pages/${PAGE_IDS.home}`,
      build: () => {
        const pages = makeBaselinePages()
        const home = pages[0] as TestPageEntry
        home.document.locales.en?.content.push({
          type: 'CtaBanner',
          props: {
            id: 'cta-broken-page',
            _v: 1,
            headline: 'Explore factory tour',
            action: { label: 'Visit page', link: { kind: 'page', pageId: uuid(0x997) } },
          },
        })
        return makeQaInput({ site: { settings: makeBaselineSettings(), pages } })
      },
    },
    {
      name: '18. 产品网格引用不存在的 productId',
      expectedCode: 'broken_link',
      expectedPointerPrefix: `/pages/${PAGE_IDS.home}`,
      build: () => {
        const pages = makeBaselinePages()
        const home = pages[0] as TestPageEntry
        home.document.locales.en?.content.push({
          type: 'ProductGrid',
          props: {
            id: 'pg-missing-prod',
            _v: 1,
            source: { kind: 'manual', productIds: [PRODUCT_IDS.missing] },
            limit: 6,
            columns: 3,
            showInquiryButton: true,
          },
        })
        return makeQaInput({ site: { settings: makeBaselineSettings(), pages } })
      },
    },
    {
      name: '19. 产品网格引用不存在的 categoryId',
      expectedCode: 'broken_link',
      expectedPointerPrefix: `/pages/${PAGE_IDS.home}`,
      build: () => {
        const pages = makeBaselinePages()
        const home = pages[0] as TestPageEntry
        home.document.locales.en?.content.push({
          type: 'ProductGrid',
          props: {
            id: 'pg-missing-cat',
            _v: 1,
            source: { kind: 'category', categoryId: CATEGORY_IDS.missing },
            limit: 6,
            columns: 3,
            showInquiryButton: true,
          },
        })
        return makeQaInput({ site: { settings: makeBaselineSettings(), pages } })
      },
    },
    {
      name: '20. 图片引用不存在于 knownIds.assetIds 的素材 ID',
      expectedCode: 'missing_asset',
      expectedPointerPrefix: `/pages/${PAGE_IDS.home}`,
      build: () => {
        const pages = makeBaselinePages()
        const home = pages[0] as TestPageEntry
        home.document.locales.en?.content.push({
          type: 'Image',
          props: {
            id: 'img-unknown-asset',
            _v: 1,
            image: { assetId: ASSET_IDS.missingFromKnown, alt: 'Missing' },
            aspect: 'auto',
          },
        })
        return makeQaInput({ site: { settings: makeBaselineSettings(), pages } })
      },
    },

    // 21-22: R-025 模板页断链
    {
      name: '21. R-025: 站内 page 链接直接指向带 :slug 的模板页 (/products/:slug)',
      expectedPointerPrefix: `/pages/${PAGE_IDS.home}`,
      build: () => {
        const pages = [
          ...makeBaselinePages(),
          makePageEntry(PAGE_IDS.productTemplate, 'PRODUCT', '/products/:slug', {
            en: 'Product Detail',
            'zh-CN': '产品详情',
          }),
        ]
        const home = pages[0] as TestPageEntry
        home.document.locales.en?.content.push({
          type: 'CtaBanner',
          props: {
            id: 'cta-template-page',
            _v: 1,
            headline: 'Product template link',
            action: { label: 'View', link: { kind: 'page', pageId: PAGE_IDS.productTemplate } },
          },
        })
        return makeQaInput({ site: { settings: makeBaselineSettings(), pages } })
      },
    },
    {
      name: '22. R-025: URL 链接路由直接指向模板页路径 /products/:slug',
      expectedPointerPrefix: `/pages/${PAGE_IDS.home}`,
      build: () => {
        const pages = makeBaselinePages()
        const home = pages[0] as TestPageEntry
        home.document.locales.en?.content.push({
          type: 'CtaBanner',
          props: {
            id: 'cta-template-url',
            _v: 1,
            headline: 'Template URL link',
            action: {
              label: 'View',
              link: { kind: 'url', href: 'https://example-lighting.com/products/:slug' },
            },
          },
        })
        return makeQaInput({ site: { settings: makeBaselineSettings(), pages } })
      },
    },

    // 23: 表单投递探测失败
    {
      name: '23. 表单投递探测失败 (formDeliveryProbeOk=false)',
      expectedPointerPrefix: '/',
      build: () => makeQaInput({ formDeliveryProbeOk: false }),
    },

    // 24: 命中违禁词
    {
      name: '24. 页面内容命中仿牌违禁内容 (I2-01 / C6-02)',
      expectedPointerPrefix: `/pages/${PAGE_IDS.home}`,
      build: () => {
        const pages = makeBaselinePages()
        const home = pages[0] as TestPageEntry
        home.document.locales.en?.content.push({
          type: 'RichText',
          props: {
            id: 'rt-prohibited',
            _v: 1,
            content: {
              blocks: [
                {
                  type: 'p',
                  children: [{ text: 'Wholesale counterfeit Rolex replica watches with customs bypass.' }],
                },
              ],
            },
            width: 'normal',
          },
        })
        return makeQaInput({ site: { settings: makeBaselineSettings(), pages } })
      },
    },

    // 25-29: 五项必签法律文件任一未签
    ...REQUIRED_LEGAL_DOCS.map(
      (missingDoc, idx): InvalidDraftScenario => ({
        name: `${25 + idx}. 必签法律文件未接受: ${missingDoc}`,
        expectedPointerPrefix: '/',
        build: () => {
          const accepted = new Set<LegalDocKind>(REQUIRED_LEGAL_DOCS)
          accepted.delete(missingDoc)
          return makeQaInput({ acceptedLegalDocs: accepted })
        },
      }),
    ),

    // 30-31: 素材资产库状态不可用
    {
      name: '30. 页面引用图片在资产快照中 exists=false',
      expectedPointerPrefix: `/pages/${PAGE_IDS.home}`,
      build: () => {
        const assets = makeAssetsMap()
        assets.set(ASSET_IDS.workshop, {
          id: ASSET_IDS.workshop,
          exists: false,
          bytes: 120_000,
          altText: 'Assembly workshop',
          publishable: true,
        })
        return makeQaInput({ assets })
      },
    },
    {
      name: '31. 页面引用图片在资产快照中 publishable=false',
      expectedPointerPrefix: `/pages/${PAGE_IDS.home}`,
      build: () => {
        const assets = makeAssetsMap()
        assets.set(ASSET_IDS.workshop, {
          id: ASSET_IDS.workshop,
          exists: true,
          bytes: 120_000,
          altText: 'Assembly workshop',
          publishable: false,
        })
        return makeQaInput({ assets })
      },
    },

    // 32: 非法未知区块结构
    {
      name: '32. 页面包含未在注册表中的未知区块类型',
      expectedCode: 'unknown_block',
      expectedPointerPrefix: `/pages/${PAGE_IDS.home}`,
      build: () => {
        const pages = makeBaselinePages()
        const home = pages[0] as TestPageEntry
        home.document.locales.en?.content.push({
          type: 'UnregisteredHackBlock',
          props: { id: 'bad-block', _v: 1 },
        })
        return makeQaInput({ site: { settings: makeBaselineSettings(), pages } })
      },
    },
  ]

  it.each(invalidDrafts)('阻断不合格网站草稿: $name', (scenario) => {
    const report = runSiteReleaseQa(scenario.build())

    expect(report.passed).toBe(false)
    expect(report.blockers.length).toBeGreaterThan(0)
    for (const b of report.blockers) assertFindingShape(b)

    if (scenario.expectedCode) {
      expect(report.blockers.some((b) => b.code === scenario.expectedCode)).toBe(true)
    }
    if (scenario.expectedPointerPrefix) {
      const prefix = scenario.expectedPointerPrefix
      expect(report.blockers.some((b) => b.pointer.startsWith(prefix))).toBe(true)
    }
  })

  describe('C6-03 警告项（不阻断发布 passed=true）', () => {
    interface WarningScenario {
      readonly name: string
      readonly build: () => SiteReleaseQaInput
    }

    const warningScenarios: readonly WarningScenario[] = [
      {
        name: '性能评分低于阈值',
        build: () => makeQaInput({ scores: { performance: 40, accessibility: 96, seo: 95 } }),
      },
      {
        name: '无障碍评分低于阈值',
        build: () => makeQaInput({ scores: { performance: 95, accessibility: 45, seo: 95 } }),
      },
      {
        name: 'SEO 评分低于阈值',
        build: () => makeQaInput({ scores: { performance: 95, accessibility: 96, seo: 45 } }),
      },
      {
        name: '图片缺失替代文本 altText',
        build: () => {
          const pages = makeBaselinePages()
          const home = pages[0] as TestPageEntry
          const enImg = home.document.locales.en?.content[2] as {
            props: { image: { assetId: string; alt: string } }
          }
          const zhImg = home.document.locales['zh-CN']?.content[2] as {
            props: { image: { assetId: string; alt: string } }
          }
          enImg.props.image.alt = ''
          zhImg.props.image.alt = ''
          const assets = makeAssetsMap()
          assets.set(ASSET_IDS.workshop, {
            id: ASSET_IDS.workshop,
            exists: true,
            bytes: 120_000,
            altText: '',
            publishable: true,
          })
          return makeQaInput({
            site: { settings: makeBaselineSettings(), pages },
            assets,
          })
        },
      },
      {
        name: '图片文件体积过大',
        build: () => {
          const assets = makeAssetsMap()
          assets.set(ASSET_IDS.workshop, {
            id: ASSET_IDS.workshop,
            exists: true,
            bytes: 10 * 1024 * 1024,
            altText: 'Assembly workshop',
            publishable: true,
          })
          return makeQaInput({ assets })
        },
      },
      {
        name: '多个页面标题重复',
        build: () => {
          const pages = [
            ...makeBaselinePages(),
            makePageEntry(PAGE_IDS.about, 'ABOUT', '/about', {
              en: 'Home',
              'zh-CN': '首页',
            }),
          ]
          return makeQaInput({ site: { settings: makeBaselineSettings(), pages } })
        },
      },
      {
        name: '存在过期译文路由 staleTranslationRoutes',
        build: () => makeQaInput({ staleTranslationRoutes: ['/zh-CN/contact'] }),
      },
      {
        name: '存在失效外链 brokenExternalUrls',
        build: () => makeQaInput({ brokenExternalUrls: ['https://partner.example.org/broken'] }),
      },
    ]

    it.each(warningScenarios)('产出警告但放行发布: $name', (scenario) => {
      const report = runSiteReleaseQa(scenario.build())

      expect(report.passed).toBe(true)
      expect(report.blockers).toEqual([])
      expect(report.warnings.length).toBeGreaterThan(0)
      for (const w of report.warnings) assertFindingShape(w)
    })
  })

  describe('C6-08 ROLLBACK 回滚质检档', () => {
    it('合规快照在 ROLLBACK 档通过并返回 profile=ROLLBACK', () => {
      const report = runSiteReleaseQa(makeQaInput({ profile: 'ROLLBACK' }))
      expect(report.profile).toBe('ROLLBACK')
      expect(report.passed).toBe(true)
      expect(report.blockers).toEqual([])
    })

    it('回滚快照若缺少必需页面或引用过期事实仍阻断', () => {
      const pagesWithoutPrivacy = makeBaselinePages().filter((p) => p.type !== 'PRIVACY')
      const missingPageReport = runSiteReleaseQa(
        makeQaInput({
          profile: 'ROLLBACK',
          site: { settings: makeBaselineSettings(), pages: pagesWithoutPrivacy },
        }),
      )
      expect(missingPageReport.profile).toBe('ROLLBACK')
      expect(missingPageReport.passed).toBe(false)
      expect(missingPageReport.blockers.length).toBeGreaterThan(0)

      const pagesWithExpiredFact = makeBaselinePages()
      const home = pagesWithExpiredFact[0] as TestPageEntry
      home.document.locales.en?.content.push({
        type: 'FactoryStats',
        props: {
          id: 'stats-rollback-expired',
          _v: 1,
          items: [{ label: 'Expired Output', value: factRef(FACT_IDS.expiringToday) }],
        },
      })
      const expiredFactReport = runSiteReleaseQa(
        makeQaInput({
          profile: 'ROLLBACK',
          site: { settings: makeBaselineSettings(), pages: pagesWithExpiredFact },
        }),
      )
      expect(expiredFactReport.profile).toBe('ROLLBACK')
      expect(expiredFactReport.passed).toBe(false)
      expect(expiredFactReport.blockers.length).toBeGreaterThan(0)
    })
  })
})
