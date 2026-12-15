// RENDER-TRADE-DETAILS-BLOCK（UI-DS-05 / P1 · Figma Site/Trade Details 145:1929）独立验收锁测（J2-03 测试先行）：
// 全面覆盖：
//   1. 字段齐全（MOQ、交期 Lead Time、付款方式 Payment Terms、Incoterms/港口、样品政策 Sample Policy）时输出无障碍语义化 <section> + <dl> + 成对 <dt>/<dd>，
//      并对所有动态文本与属性严格做 HTML 转义防 XSS（拦截 <script>、引号属性逃逸与 Unicode Bidi 覆盖控制符）
//   2. 部分已确认字段存在时仅渲染已确认项、严禁编造“MOQ 100 pcs”或“T/T 30%”等假默认值；
//      当所有贸易条款均为空/空白/DRAFT/已过期（空档案）时，整块完全不输出（返回空串 ""，不渲染空壳标题且不污染搜索索引）
//   3. 多语种标签（en / zh-CN / zh-TW / ar / es / de / fr 及区域回退）与阿拉伯语 dir="rtl" 镜像排版、CSS 逻辑属性
//      （margin-inline / padding-inline / border-inline-start / text-align: start）与 Tokens v2 CSS 变量（var(--buyer-*)）、零硬编码色值，通过 checkCssLogicalRtlCompliance 审计
//   4. 区块注册表与渲染分发入口（FULL_BLOCK_REGISTRY / EXTENDED_BLOCKS 的 TradeDetails 与 trade-details 别名、CompileInput.tradeDetails、
//      confirmedFacts 的 company-incoterms / sample-policy 读取，以及 compileIncrementalSiteRelease 增量重编联动）

import { type FactRecord, factRef, type SiteLocale } from '@platform/core'
import type { BlockDefinition, PageData, PageDocument, PageType, SiteSettings } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { checkCssLogicalRtlCompliance } from '../../../packages/launch-readiness/src/buyer-rtl-theme-audit.ts'
import { ALL_BUILTIN_THEMES } from '../src/builtin-themes.ts'
import { EXTENDED_BLOCKS, FULL_BLOCK_REGISTRY } from '../src/extended-blocks.ts'
import * as RendererIndex from '../src/index.ts'
import { type CompileInput, compileIncrementalSiteRelease, compileStaticSiteRelease, createStaticSiteRenderer } from '../src/index.ts'

type TradeDetailsFieldKey = 'moq' | 'leadTime' | 'paymentTerms' | 'incoterms' | 'samplePolicy'

interface TradeDetailsEntry {
  readonly key: TradeDetailsFieldKey
  readonly label: string
  readonly value: string
}

interface CompileTradeDetailsData {
  readonly moq?: string | null
  readonly leadTime?: string | null
  readonly lead_time?: string | null
  readonly paymentTerms?: string | readonly string[] | null
  readonly payment_terms?: string | readonly string[] | null
  readonly paymentMethods?: readonly string[] | null
  readonly payment_methods?: readonly string[] | null
  readonly incoterms?: string | readonly string[] | null
  readonly ports?: string | readonly string[] | null
  readonly samplePolicy?: string | null
  readonly sample_policy?: string | null
}

interface RenderTradeDetailsOpts {
  readonly id?: string
  readonly title?: string
  readonly intro?: string
  readonly variant?: string
  readonly locale?: SiteLocale | string
  readonly defaultLocale?: SiteLocale
  readonly today?: string
  readonly useProfileFacts?: boolean
  readonly moq?: unknown
  readonly leadTime?: unknown
  readonly paymentTerms?: unknown
  readonly incoterms?: unknown
  readonly ports?: unknown
  readonly samplePolicy?: unknown
  readonly tradeDetails?: CompileTradeDetailsData | null
  readonly confirmedFacts?: ReadonlyMap<string, FactRecord>
}

interface TradeDetailsExportsContract {
  readonly TRADE_DETAILS_BLOCK_SLUG?: string
  readonly TRADE_DETAILS_CSS?: readonly string[]
  readonly TRADE_DETAILS_LABELS?: Readonly<
    Record<
      SiteLocale,
      Readonly<{
        heading: string
        moq: string
        leadTime: string
        paymentTerms: string
        incoterms: string
        samplePolicy: string
      }>
    >
  >
  readonly TradeDetails?: BlockDefinition
  readonly resolveTradeDetailsEntries?: (options: RenderTradeDetailsOpts) => readonly TradeDetailsEntry[]
  readonly renderTradeDetailsBlock?: (options: RenderTradeDetailsOpts) => string
}

const tradeExports = RendererIndex as unknown as TradeDetailsExportsContract

const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`
const TODAY = '2026-12-15'

const PAGE_IDS = {
  home: uuid(0x7101),
  contact: uuid(0x7102),
  privacy: uuid(0x7103),
  terms: uuid(0x7104),
  notFound: uuid(0x7105),
} as const

const FACT_IDS = {
  moq: uuid(0x7201),
  leadTime: uuid(0x7202),
  payment: uuid(0x7203),
  incoterms: uuid(0x7204),
  ports: uuid(0x7205),
  samplePolicy: uuid(0x7206),
  xssFact: uuid(0x7207),
  draftIncoterms: uuid(0x7208),
  expiredSample: uuid(0x7209),
} as const

type Block = PageData['content'][number]
const makeBlock = (type: string, id: string, props: Record<string, unknown>, variant?: string): Block =>
  ({ type, props: { id, _v: 1, ...props, ...(variant === undefined ? {} : { _variant: variant }) } }) as Block

function makeFact(
  id: string,
  attributeKey: string,
  value: FactRecord['value'],
  opts?: { subjectType?: FactRecord['subjectType']; status?: FactRecord['status']; validUntil?: string | null },
): FactRecord {
  return {
    id,
    subjectType: opts?.subjectType ?? 'COMPANY',
    subjectId: null,
    attributeKey,
    value,
    status: opts?.status ?? 'CONFIRMED',
    riskLevel: 'LOW',
    validUntil: opts?.validUntil ?? null,
  }
}

function requireExportedRenderer() {
  const renderFn = tradeExports.renderTradeDetailsBlock
  const resolveFn = tradeExports.resolveTradeDetailsEntries
  expect(typeof renderFn, 'renderTradeDetailsBlock 必须从 @platform/renderer 导出').toBe('function')
  expect(typeof resolveFn, 'resolveTradeDetailsEntries 必须从 @platform/renderer 导出').toBe('function')
  if (!renderFn || !resolveFn) {
    throw new Error('TradeDetails exports missing from @platform/renderer')
  }
  return { renderTradeDetailsBlock: renderFn, resolveTradeDetailsEntries: resolveFn }
}

function extractDtDdPairs(html: string): { readonly dt: string; readonly dd: string; readonly field: string }[] {
  const pairs: { readonly dt: string; readonly dd: string; readonly field: string }[] = []
  const itemRe =
    /<div\b[^>]*class="[^"]*\btrade-details-item\b[^"]*"[^>]*data-trade-field="([^"]+)"[^>]*>\s*<dt\b[^>]*>([\s\S]*?)<\/dt>\s*<dd\b[^>]*>([\s\S]*?)<\/dd>\s*<\/div>/gi
  let m: RegExpExecArray | null = itemRe.exec(html)
  while (m) {
    pairs.push({
      field: m[1] ?? '',
      dt: (m[2] ?? '').replace(/<[^>]+>/g, '').trim(),
      dd: (m[3] ?? '').replace(/<[^>]+>/g, '').trim(),
    })
    m = itemRe.exec(html)
  }
  return pairs
}

function buildCompileSiteInput(params: {
  readonly locales: readonly SiteLocale[]
  readonly defaultLocale?: SiteLocale
  readonly homeBlocksByLocale: Readonly<Record<string, readonly Block[]>>
  readonly confirmedFacts?: ReadonlyMap<string, FactRecord>
  readonly tradeDetails?: CompileTradeDetailsData | null
  readonly themeId?: string
}): CompileInput & { readonly tradeDetails?: CompileTradeDetailsData | null } {
  const defaultLocale = params.defaultLocale ?? params.locales[0] ?? 'en'
  const theme = ALL_BUILTIN_THEMES.find((t) => t.id === (params.themeId ?? 'lighting-studio')) ?? ALL_BUILTIN_THEMES[0]
  if (!theme) throw new Error('missing builtin theme')

  const makeDoc = (builder: (loc: SiteLocale) => PageData): PageDocument => {
    const locales: Record<string, PageData> = {}
    for (const loc of params.locales) {
      locales[loc] = builder(loc)
    }
    return { schemaVersion: 1, locales }
  }

  const labelMap = (en: string, zh: string, ar: string): Partial<Record<SiteLocale, string>> => {
    const out: Partial<Record<SiteLocale, string>> = {}
    for (const loc of params.locales) {
      out[loc] = loc === 'zh-CN' || loc === 'zh-TW' ? zh : loc === 'ar' ? ar : en
    }
    return out
  }

  const settings: SiteSettings = {
    schemaVersion: 1,
    theme: { id: theme.id },
    defaultLocale,
    locales: [...params.locales],
    header: {
      logo: null,
      nav: [
        { label: labelMap('Home', '首页', 'الرئيسية'), link: { kind: 'page', pageId: PAGE_IDS.home } },
        { label: labelMap('Contact', '联系我们', 'اتصل بنا'), link: { kind: 'page', pageId: PAGE_IDS.contact } },
      ],
      languageSwitcher: params.locales.length > 1,
      inquiryButton: { enabled: true, label: labelMap('Get Quote', '获取报价', 'اطلب عرض سعر') },
    },
    footer: {
      columns: [
        {
          title: labelMap('Company', '企业信息', 'الشركة'),
          links: [{ label: labelMap('Contact', '联系我们', 'اتصل بنا'), link: { kind: 'page', pageId: PAGE_IDS.contact } }],
        },
      ],
      legal: { privacyPageId: PAGE_IDS.privacy, termsPageId: PAGE_IDS.terms },
      copyright: labelMap('Apex Industrial Co., Ltd.', '艾派克工业有限公司', 'شركة أبيكس الصناعية المحدودة'),
      social: [],
      aiNotice: false,
    },
    contact: { email: 'export@apex-industrial.example', phone: '+86-755-8600-1234' },
    seo: {
      titleTemplate: labelMap('%s | Apex Industrial', '%s | 艾派克智造', '%s | أبيكس الصناعية'),
      defaultDescription: labelMap('Verified B2B manufacturer.', '已核验外贸制造工厂。', 'مصنع تصدير موثق للأعمال B2B.'),
    },
    analytics: {},
  } as SiteSettings

  const rt = (id: string, text: string): Block => makeBlock('RichText', id, { width: 'normal', content: { blocks: [{ type: 'p', children: [{ text }] }] } })

  return {
    tenantId: uuid(0x7001),
    releaseId: 'rel-trade-details-qa-001',
    baseUrl: 'https://apex.sites.neutral-host.test',
    trustLevel: 'T2',
    today: TODAY,
    theme,
    confirmedFacts: params.confirmedFacts ?? new Map(),
    assets: new Map(),
    ...(params.tradeDetails !== undefined ? { tradeDetails: params.tradeDetails } : {}),
    site: {
      settings,
      pages: [
        {
          id: PAGE_IDS.home,
          type: 'HOME' as PageType,
          route: '/',
          document: makeDoc((loc) => ({
            root: { props: { title: loc === 'ar' ? 'الرئيسية للتصدير' : loc === 'zh-CN' ? '外贸工厂首页' : 'Export Home' } },
            content: [
              ...(params.homeBlocksByLocale[loc] ?? params.homeBlocksByLocale[defaultLocale] ?? []),
              makeBlock('InquiryForm', 'home-inq', {
                title: loc === 'ar' ? 'اطلب عرض سعر' : loc === 'zh-CN' ? '发送询盘' : 'Request Quotation',
                extraFields: ['company'],
                submitLabel: loc === 'ar' ? 'إرسال' : loc === 'zh-CN' ? '提交' : 'Send',
                successMessage: loc === 'ar' ? 'تم الإرسال.' : loc === 'zh-CN' ? '已提交。' : 'Submitted.',
                consentText: loc === 'ar' ? 'أوافق على معالجة بيانات الاتصال.' : loc === 'zh-CN' ? '同意处理商务联系方式。' : 'I agree to inquiry processing.',
              }),
            ],
          })),
        },
        {
          id: PAGE_IDS.contact,
          type: 'CONTACT' as PageType,
          route: '/contact',
          document: makeDoc(() => ({
            root: { props: { title: 'Contact' } },
            content: [
              makeBlock('InquiryForm', 'contact-inq', {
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
          document: makeDoc(() => ({ root: { props: { title: 'Privacy Policy' } }, content: [rt('priv-rt', 'Privacy policy.')] })),
        },
        {
          id: PAGE_IDS.terms,
          type: 'TERMS' as PageType,
          route: '/terms',
          document: makeDoc(() => ({ root: { props: { title: 'Terms of Use' } }, content: [rt('terms-rt', 'Commercial terms.')] })),
        },
        {
          id: PAGE_IDS.notFound,
          type: 'NOT_FOUND' as PageType,
          route: '/404',
          document: makeDoc(() => ({ root: { props: { title: 'Not Found', noindex: true } }, content: [rt('nf-rt', 'Page not found.')] })),
        },
      ],
    },
  }
}

describe('RENDER-TRADE-DETAILS-BLOCK · 1. 五项贸易条款齐全语义 <dl>/<dt>/<dd> 渲染与 HTML 转义防 XSS', () => {
  it('五项已确认贸易条款齐全时，按固定顺序输出语义化 <section> + <dl> + 成对 <dt>/<dd>', () => {
    const { renderTradeDetailsBlock } = requireExportedRenderer()
    const html = renderTradeDetailsBlock({
      id: 'product-trade-terms',
      locale: 'en',
      moq: '200 pcs (mixed SKU supported)',
      leadTime: '7 days sample / 25 days mass production',
      paymentTerms: ['30% T/T deposit', '70% before shipment', 'Irrevocable L/C at sight'],
      incoterms: ['FOB', 'CIF', 'DDP'],
      ports: ['Shenzhen', 'Ningbo'],
      samplePolicy: '1–2 standard samples available; sample fee credited to bulk order',
    })

    expect(html).toContain('<section id="product-trade-terms"')
    expect(html).toContain('data-block-type="trade-details"')
    expect(html).toContain('<dl class="trade-details-list">')
    expect(html.match(/<dl\b/gi)).toHaveLength(1)
    expect(html.match(/<dt\b/gi)).toHaveLength(5)
    expect(html.match(/<dd\b/gi)).toHaveLength(5)

    const pairs = extractDtDdPairs(html)
    expect(pairs.map((p) => p.field)).toEqual(['moq', 'leadTime', 'paymentTerms', 'incoterms', 'samplePolicy'])
    expect(pairs[0]).toEqual({
      field: 'moq',
      dt: 'Minimum Order Quantity (MOQ)',
      dd: '200 pcs (mixed SKU supported)',
    })
    expect(pairs[1]).toEqual({
      field: 'leadTime',
      dt: 'Lead Time',
      dd: '7 days sample / 25 days mass production',
    })
    expect(pairs[2]).toEqual({
      field: 'paymentTerms',
      dt: 'Payment Terms',
      dd: '30% T/T deposit, 70% before shipment, Irrevocable L/C at sight',
    })
    expect(pairs[3]).toEqual({
      field: 'incoterms',
      dt: 'Incoterms & Ports',
      dd: 'FOB, CIF, DDP (Shenzhen, Ningbo)',
    })
    expect(pairs[4]).toEqual({
      field: 'samplePolicy',
      dt: 'Sample Policy',
      dd: '1–2 standard samples available; sample fee credited to bulk order',
    })
  })

  it('防御 XSS 与 Bidi 伪造：恶意 <script>、属性双引号/单引号逃逸与 Unicode Bidi 覆盖控制符均被安全净化与转义', () => {
    const { renderTradeDetailsBlock } = requireExportedRenderer()
    const html = renderTradeDetailsBlock({
      id: 'td-" onclick="alert(1)',
      title: 'Terms <img src=x onerror="alert(2)">',
      intro: "Note ' onmouseover='evil()' & <script>alert(3)</script>",
      variant: 'cards" data-injected="1',
      locale: 'en',
      moq: '<script>window.pwned=1</script> 300 pcs " onfocus="alert(4)',
      samplePolicy: 'Paid sample \u202E8821-FAKE\u202D & freight collect',
    })

    expect(html).not.toContain('<script')
    expect(html).not.toContain('<img')
    expect(html).not.toMatch(/[\u202A-\u202E\u2066-\u2069]/)

    // 剥离所有合法引号属性值后不得出现任何 on*= 事件处理器逃逸
    const tags = html.match(/<[^>]+>/g) ?? []
    expect(tags.length).toBeGreaterThan(0)
    for (const tag of tags) {
      const stripped = tag.replace(/=\s*"[^"]*"/g, '').replace(/=\s*'[^']*'/g, '')
      expect(stripped).not.toMatch(/\son[a-z]+\s*=/i)
      expect(stripped).not.toContain('data-injected')
    }

    expect(html).toContain('&lt;script&gt;window.pwned=1&lt;/script&gt;')
    expect(html).toContain('&amp; freight collect')

    // Schema 层同样拦截直接写入未转义 HTML 标签与未声明属性
    const def = FULL_BLOCK_REGISTRY.get('TradeDetails')
    expect(def).toBeDefined()
    expect(def?.props.safeParse({ moq: '<script>alert(1)</script>' }).success).toBe(false)
    expect(def?.props.safeParse({ customHtml: '<b>bad</b>' }).success).toBe(false)
  })
})

describe('RENDER-TRADE-DETAILS-BLOCK · 2. 部分字段按实渲染、禁编造假默认值与空档案整块隐藏', () => {
  it('仅部分贸易条款已确认（如仅 company-incoterms 与 sample-policy）时只输出该两项，绝不编造 MOQ 100 pcs 或 T/T 30%', () => {
    const { renderTradeDetailsBlock } = requireExportedRenderer()
    const facts = new Map<string, FactRecord>([
      [FACT_IDS.incoterms, makeFact(FACT_IDS.incoterms, 'company-incoterms', { t: 'list', items: ['FOB', 'EXW'] })],
      [FACT_IDS.samplePolicy, makeFact(FACT_IDS.samplePolicy, 'sample-policy', { t: 'text', text: 'Samples shipped within 5 working days' })],
      [FACT_IDS.draftIncoterms, makeFact(FACT_IDS.draftIncoterms, 'moq', { t: 'text', text: 'DRAFT-MOQ-9999' }, { status: 'DRAFT' })],
      [
        FACT_IDS.expiredSample,
        makeFact(FACT_IDS.expiredSample, 'payment-terms', { t: 'text', text: 'EXPIRED-LC-TERM' }, { status: 'CONFIRMED', validUntil: TODAY }),
      ],
    ])

    const html = renderTradeDetailsBlock({
      locale: 'en',
      today: TODAY,
      confirmedFacts: facts,
    })

    const pairs = extractDtDdPairs(html)
    expect(pairs).toEqual([
      { field: 'incoterms', dt: 'Incoterms & Ports', dd: 'FOB, EXW' },
      { field: 'samplePolicy', dt: 'Sample Policy', dd: 'Samples shipped within 5 working days' },
    ])
    expect(html).not.toContain('Minimum Order Quantity')
    expect(html).not.toContain('Lead Time')
    expect(html).not.toContain('Payment Terms')
    expect(html).not.toContain('100 pcs')
    expect(html).not.toContain('T/T 30%')
    expect(html).not.toContain('DRAFT-MOQ-9999')
    expect(html).not.toContain('EXPIRED-LC-TERM')
  })

  it('空档案（所有字段未填、空白字符串、空数组或仅有未确认/过期事实）时整块返回空串 ""，不输出空壳标题且不污染站内搜索索引', () => {
    const { renderTradeDetailsBlock } = requireExportedRenderer()

    expect(
      renderTradeDetailsBlock({
        id: 'empty-trade-block',
        title: 'Should Never Render Empty Shell Heading',
        intro: 'Should Never Render Intro',
        locale: 'en',
        today: TODAY,
        moq: '   \n\t  ',
        leadTime: '',
        paymentTerms: [],
        incoterms: [],
        ports: [],
        samplePolicy: '   ',
        tradeDetails: { incoterms: [], ports: [], payment_methods: [], sample_policy: null },
        confirmedFacts: new Map([
          [FACT_IDS.draftIncoterms, makeFact(FACT_IDS.draftIncoterms, 'company-incoterms', { t: 'list', items: ['FOB'] }, { status: 'DRAFT' })],
          [
            FACT_IDS.expiredSample,
            makeFact(FACT_IDS.expiredSample, 'sample-policy', { t: 'text', text: 'Old sample rule' }, { status: 'CONFIRMED', validUntil: '2026-12-01' }),
          ],
        ]),
      }),
    ).toBe('')

    // 整站静态编译下：空档案 TradeDetails 区块不产生任何 DOM 空壳，且标题不会泄漏进 search-index.en.json
    const renderer = createStaticSiteRenderer()
    const input = buildCompileSiteInput({
      locales: ['en'],
      homeBlocksByLocale: {
        en: [
          makeBlock('TradeDetails', 'empty-td', {
            title: 'UnconfiguredGhostTradeHeading',
            intro: 'UnconfiguredGhostTradeIntro',
          }),
        ],
      },
      tradeDetails: null,
    })

    const artifact = compileStaticSiteRelease(input, renderer.fullBlockRegistry)
    const homeHtml = artifact.files['index.html']?.content ?? ''
    const searchJson = artifact.files['search-index.en.json']?.content ?? ''

    expect(homeHtml).not.toContain('block-trade-details')
    expect(homeHtml).not.toContain('trade-details-list')
    expect(homeHtml).not.toContain('UnconfiguredGhostTradeHeading')
    expect(homeHtml).not.toContain('UnconfiguredGhostTradeIntro')
    expect(searchJson).not.toContain('UnconfiguredGhostTradeHeading')
  })
})

describe('RENDER-TRADE-DETAILS-BLOCK · 3. 多语种标签回退与阿拉伯语 dir="rtl" 镜像逻辑排版（buyer-rtl-theme-qa 对齐）', () => {
  it('完整支持 en / zh-CN / zh-TW / ar / es / de / fr 等买家站多语种标签与子区域回退，仅 RTL 语种输出 dir="rtl"', () => {
    const { renderTradeDetailsBlock } = requireExportedRenderer()
    const sampleTerms = {
      moq: '500 pcs',
      leadTime: '18 days',
      paymentTerms: 'T/T, L/C',
      incoterms: 'FOB Ningbo',
      samplePolicy: 'Available on request',
    }

    const enHtml = renderTradeDetailsBlock({ locale: 'en', ...sampleTerms })
    const zhCnHtml = renderTradeDetailsBlock({ locale: 'zh-CN', ...sampleTerms })
    const zhTwHtml = renderTradeDetailsBlock({ locale: 'zh-TW', ...sampleTerms })
    const esHtml = renderTradeDetailsBlock({ locale: 'es', ...sampleTerms })
    const deHtml = renderTradeDetailsBlock({ locale: 'de', ...sampleTerms })
    const frHtml = renderTradeDetailsBlock({ locale: 'fr', ...sampleTerms })
    const arHtml = renderTradeDetailsBlock({ locale: 'ar', ...sampleTerms })
    const arAeFallbackHtml = renderTradeDetailsBlock({ locale: 'ar-AE', ...sampleTerms })
    const unknownFallbackHtml = renderTradeDetailsBlock({ locale: 'xx-UNKNOWN', defaultLocale: 'zh-CN', ...sampleTerms })

    expect(enHtml).not.toContain('dir="rtl"')
    expect(zhCnHtml).not.toContain('dir="rtl"')
    expect(zhTwHtml).not.toContain('dir="rtl"')
    expect(esHtml).not.toContain('dir="rtl"')

    expect(zhCnHtml).toContain('最小起订量 (MOQ)')
    expect(zhCnHtml).toContain('交期')
    expect(zhCnHtml).toContain('付款方式')
    expect(zhCnHtml).toContain('国际贸易术语 (Incoterms)')
    expect(zhCnHtml).toContain('样品政策')

    expect(zhTwHtml).toContain('最小起訂量 (MOQ)')
    expect(zhTwHtml).toContain('樣品政策')
    expect(esHtml).toContain('Política de muestras')
    expect(deHtml).toContain('Mindestbestellmenge (MOQ)')
    expect(frHtml).toContain('Conditions de paiement')
    expect(unknownFallbackHtml).toContain('最小起订量 (MOQ)')

    expect(arHtml).toMatch(/<section\b[^>]*\bdir="rtl"/)
    expect(arAeFallbackHtml).toMatch(/<section\b[^>]*\bdir="rtl"/)
    expect(arHtml).toContain('الحد الأدنى لكمية الطلب (MOQ)')
    expect(arHtml).toContain('مدة التسليم')
    expect(arHtml).toContain('شروط الدفع')
    expect(arHtml).toContain('شروط التجارة الدولية (Incoterms)')
    expect(arHtml).toContain('سياسة العينات')
    // Bidi 双向隔离保护：混合英文缩写与数字的贸易事实包裹于 <bdi>
    expect(arHtml).toContain('<bdi>FOB Ningbo</bdi>')
  })

  it('编译产物 CSS 与阿拉伯语页面使用逻辑属性与 var(--buyer-*) CSS 变量，零硬编码色值与零物理 left/right 泄漏，通过 checkCssLogicalRtlCompliance', () => {
    const tradeCssRules = (tradeExports.TRADE_DETAILS_CSS ?? []).join('\n')
    expect(tradeCssRules.length).toBeGreaterThan(0)
    expect(tradeCssRules).toContain('var(--buyer-')
    expect(tradeCssRules).toContain('margin-inline')
    expect(tradeCssRules).toContain('padding-inline')
    expect(tradeCssRules).toContain('border-inline-start')
    expect(tradeCssRules).toContain('text-align: start')
    expect(tradeCssRules).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(tradeCssRules).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/i)
    expect(tradeCssRules).not.toMatch(/\b(?:margin|padding|border|inset)-(?:left|right)\b/i)
    expect(tradeCssRules).not.toMatch(/\btext-align\s*:\s*(?:left|right)\b/i)

    const input = buildCompileSiteInput({
      locales: ['en', 'zh-CN', 'ar'],
      defaultLocale: 'en',
      themeId: 'machinery-midnight',
      tradeDetails: {
        moq: '100 sets',
        lead_time: '20 working days',
        payment_methods: ['T/T', 'L/C at sight'],
        incoterms: ['FOB', 'CIF'],
        ports: ['Shanghai'],
        sample_policy: 'Sample unit available with test certificate',
      },
      homeBlocksByLocale: {
        en: [makeBlock(' trade-details '.trim(), 'home-td-en', {}, 'table')],
        'zh-CN': [makeBlock('trade-details', 'home-td-zh', {}, 'table')],
        ar: [makeBlock('trade-details', 'home-td-ar', {}, 'cards')],
      },
    })

    const artifact = compileStaticSiteRelease(input, FULL_BLOCK_REGISTRY)
    const css = artifact.files[artifact.hashedCssPath]?.content ?? ''
    const arHtml = artifact.files['ar/index.html']?.content ?? ''
    const enHtml = artifact.files['index.html']?.content ?? ''
    const zhHtml = artifact.files['zh-CN/index.html']?.content ?? ''

    expect(arHtml).toMatch(/<html\s+lang="ar"\s+dir="rtl">/)
    expect(arHtml).toMatch(/<section\b[^>]*id="home-td-ar"[^>]*\bdir="rtl"/)
    expect(arHtml).toContain('سياسة العينات')
    expect(arHtml).toContain('FOB، CIF (Shanghai)')

    const rtlAudit = checkCssLogicalRtlCompliance({
      stylesheets: { [artifact.hashedCssPath]: css },
      documents: [
        { path: 'index.html', locale: 'en', html: enHtml },
        { path: 'zh-CN/index.html', locale: 'zh-CN', html: zhHtml },
        { path: 'ar/index.html', locale: 'ar', html: arHtml },
      ],
    })
    expect(rtlAudit.passed, JSON.stringify(rtlAudit.violations)).toBe(true)
    expect(rtlAudit.violations).toEqual([])
  })
})

describe('RENDER-TRADE-DETAILS-BLOCK · 4. 区块注册表、trade-details / TradeDetails 分发入口与增量编译联动', () => {
  it('TradeDetails 已注册至 EXTENDED_BLOCKS 与 FULL_BLOCK_REGISTRY，同时兼容 trade-details 分发别名、$fact 引用及增量重编', () => {
    const defPascal = FULL_BLOCK_REGISTRY.get('TradeDetails')
    const defKebab = FULL_BLOCK_REGISTRY.get('trade-details')
    expect(defPascal).toBeDefined()
    expect(defKebab).toBe(defPascal)
    expect(FULL_BLOCK_REGISTRY.has('TradeDetails')).toBe(true)
    expect(FULL_BLOCK_REGISTRY.has('trade-details')).toBe(true)
    expect(EXTENDED_BLOCKS.some((b) => b.type === 'TradeDetails')).toBe(true)
    expect(tradeExports.TRADE_DETAILS_BLOCK_SLUG).toBe('trade-details')
    expect(defPascal?.defaults).toEqual({})
    expect(defPascal?.props.safeParse(defPascal.defaults).success).toBe(true)

    // 初始空档案编译：整块隐藏
    const initialInput = buildCompileSiteInput({
      locales: ['en', 'zh-CN'],
      confirmedFacts: new Map([[FACT_IDS.moq, makeFact(FACT_IDS.moq, 'product_moq', { t: 'number', n: 250, unit: 'pcs' }, { subjectType: 'PRODUCT' })]]),
      homeBlocksByLocale: {
        en: [makeBlock('trade-details', 'td-dispatch', {})],
        'zh-CN': [makeBlock('TradeDetails', 'td-dispatch', {})],
      },
    })
    const initialArtifact = compileStaticSiteRelease(initialInput, FULL_BLOCK_REGISTRY)
    expect(initialArtifact.files['index.html']?.content ?? '').not.toContain('block-trade-details')
    expect(initialArtifact.files['zh-CN/index.html']?.content ?? '').not.toContain('block-trade-details')

    // 增量更新：confirmedFacts 新增已确认 company-incoterms 与 sample-policy 后，受影响页自动重编渲染并写入搜索索引
    const updatedFacts = new Map<string, FactRecord>([
      [FACT_IDS.moq, makeFact(FACT_IDS.moq, 'product_moq', { t: 'number', n: 250, unit: 'pcs' }, { subjectType: 'PRODUCT' })],
      [FACT_IDS.incoterms, makeFact(FACT_IDS.incoterms, 'company-incoterms', { t: 'list', items: ['FOB', 'CIF'] })],
      [FACT_IDS.samplePolicy, makeFact(FACT_IDS.samplePolicy, 'sample-policy', { t: 'text', text: 'Free sample with courier account' })],
    ])
    const nextInput = { ...initialInput, confirmedFacts: updatedFacts }
    const inc = compileIncrementalSiteRelease(initialArtifact, initialInput, nextInput, FULL_BLOCK_REGISTRY)

    expect(inc.recompiledPageIds).toContain(PAGE_IDS.home)
    expect(inc.artifact.files['index.html']?.content ?? '').toContain('FOB, CIF')
    expect(inc.artifact.files['index.html']?.content ?? '').toContain('Free sample with courier account')
    expect(inc.artifact.files['zh-CN/index.html']?.content ?? '').toContain('FOB、CIF')
    expect(inc.artifact.files['zh-CN/index.html']?.content ?? '').toContain('样品政策')
    expect(inc.artifact.files['search-index.en.json']?.content ?? '').toContain('Free sample with courier account')

    // 显式 $fact 引用 + 显式字段组合编译同样精确渲染
    const factBoundInput = buildCompileSiteInput({
      locales: ['en'],
      confirmedFacts: updatedFacts,
      homeBlocksByLocale: {
        en: [
          makeBlock(
            'TradeDetails',
            'td-fact-bound',
            {
              title: 'Verified Commercial Terms',
              moq: factRef(FACT_IDS.moq),
              leadTime: '15 days after deposit',
              paymentTerms: '30% T/T advance, 70% against B/L copy',
            },
            'table',
          ),
        ],
      },
    })
    const factArtifact = compileStaticSiteRelease(factBoundInput, FULL_BLOCK_REGISTRY)
    const factHtml = factArtifact.files['index.html']?.content ?? ''
    const factPairs = extractDtDdPairs(factHtml)
    expect(factHtml).toContain('trade-details-table')
    expect(factHtml).toContain('<h2 class="trade-details-title">Verified Commercial Terms</h2>')
    expect(factPairs).toEqual([
      { field: 'moq', dt: 'Minimum Order Quantity (MOQ)', dd: '250 pcs' },
      { field: 'leadTime', dt: 'Lead Time', dd: '15 days after deposit' },
      { field: 'paymentTerms', dt: 'Payment Terms', dd: '30% T/T advance, 70% against B/L copy' },
      { field: 'incoterms', dt: 'Incoterms & Ports', dd: 'FOB, CIF' },
      { field: 'samplePolicy', dt: 'Sample Policy', dd: 'Free sample with courier account' },
    ])
  })
})
