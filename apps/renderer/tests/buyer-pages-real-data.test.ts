// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableJavaScriptFileLoading":true,"disableCSSFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}
/// <reference lib="dom" />
// BUYER-PAGES-REAL-DATA 独立验收锁定测试（J2-03 TDD 先红后锁再绿）。
// 覆盖：
// 1. 零空壳原则：supplier / factory / certificates / resources / faqs 数据为空、缺失或无 confirmed: true 事实时，整页不生成且不进 sitemapPaths / sitemapXml；
// 2. /supplier 供应商信息页：仅在法定名称与工厂地址均已确认时生成，展示已确认事实并反向断言 confirmed: false 文本 0 出现；
// 3. 三语（en / zh-CN / zh-TW）QC 与 OEM 流程文案：zh-CN 与 zh-TW 零英文 QC/OEM 硬编码段落残留，zh-TW 地道繁体零简体字混入；
// 4. OEM 三步交互闭环（edit -> review -> sent）：纯状态机与 SSR 协同覆盖填写校验、信息复核、提交失败保稿重试、role="status" 播报脱敏回执号（零原始 UUID 泄露）；
// 5. 全量 XSS 转义、零 <a href="/_api/..."> 死链、语义化响应式表格、Tokens v2 零硬编码色值、min-h-11 (>=44px)、1280/390 零溢出与零内部规格代号泄露。

import { describe, expect, it } from 'vitest'
import {
  BUYER_OEM_STEPS,
  BUYER_REAL_DATA_PAGE_KINDS,
  type CompileBuyerRealDataPagesInput,
  compileBuyerRealDataPages,
  createInitialBuyerOemFlowState,
  maskBuyerOemReceiptCode,
  scanDisallowedApiAnchorsInRealDataHtml,
  transitionBuyerOemFlowState,
} from '../src/buyer-pages-real-data.ts'
import { auditBuyerTemplateHtml } from '../src/index.ts'

const SAMPLE_RAW_UUID = '550e8400-e29b-41d4-a716-446655440000'

const FORBIDDEN_ENGLISH_QC_OEM_PHRASES = [
  'Incoming QC',
  'In-Process Inspection',
  'Final OQC',
  'Sample Approval',
  'Pilot Production',
  'Mass Production',
  'Engineering Feasibility',
  'Working Prototype',
  'Factory Capabilities',
  'Specify Requirements',
  'Review Details',
  'Submission Receipt',
] as const

const SIMPLIFIED_RESIDUE_IN_ZHTW = [
  '供应商',
  '档案',
  '信息',
  '企业',
  '创立年份',
  '工厂',
  '核验',
  '状态',
  '质检',
  '概况',
  '联系人',
  '邮箱',
  '电话',
  '产线',
  '设备',
  '清单',
  '产能',
  '车间',
  '检验',
  '来料',
  '制程',
  '巡检',
  '测试',
  '出厂',
  '终检',
  '标准',
  '型号',
  '规格',
  '数量',
  '认证',
  '证书',
  '编号',
  '发证',
  '范围',
  '下载',
  '报告',
  '整机',
  '质量',
  '技术资料',
  '目录',
  '常见问题',
  '问答',
  '定制',
  '填写',
  '复核',
  '回执',
  '脱敏',
  '说明',
  '必填',
  '选填',
  '预计采购',
  '图纸',
  '隐私政策',
  '条款',
  '设置',
  '举报',
  '网站',
  '首页',
  '产品目录',
  '询盘车',
] as const

const FORBIDDEN_INTERNAL_SPEC_CODES = ['UI-BY-05', 'BUYER-PAGES-REAL-DATA', 'B05', 'B06', 'B07', 'B08', 'B09', 'B-009', 'BM/T01'] as const

function stripNonVisibleCopy(html: string): string {
  return html
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<div class="bt-lang-switch"[\s\S]*?<\/div>/gi, '')
}

function mountHtmlInDom(html: string): Document {
  document.open()
  document.write(html)
  document.close()
  return document
}

function buildFullConfirmedFixture(): CompileBuyerRealDataPagesInput {
  return {
    locales: ['en', 'zh-CN', 'zh-TW'],
    defaultLocale: 'en',
    baseUrl: 'https://aurora-lighting.sites.neutral-host.test',
    themePreset: 'industrial-catalog',
    brandName: {
      en: 'AURORA OPTO',
      'zh-CN': '极光光电',
      'zh-TW': '極光光電',
    },
    contactEmail: 'sales@aurora-lighting.example.com',
    supplier: {
      legalEntityName: {
        value: {
          en: 'Shenzhen Aurora Optoelectronics Co., Ltd.',
          'zh-CN': '深圳极光光电科技有限公司',
          'zh-TW': '深圳極光光電科技有限公司',
        },
        confirmed: true,
      },
      establishedYear: { value: 2015, confirmed: true },
      factoryAddress: {
        value: {
          en: 'No. 68 Precision Avenue, Guangming District, Shenzhen',
          'zh-CN': '深圳市光明区精密大道 68 号',
          'zh-TW': '深圳市光明區精密大道 68 號',
        },
        confirmed: true,
      },
      verificationTier: { value: 'verified_manufacturer', confirmed: true },
      qcOverview: {
        value: {
          en: 'Four-stage traceable inspection with 100% four-hour aging verification prior to shipment.',
          'zh-CN': '执行四段式全流程可追溯检验，出货前完成百分百四小时老化核验。',
          'zh-TW': '執行四段式全流程可追溯檢驗，出貨前完成百分百四小時老化查核。',
        },
        confirmed: true,
      },
      contacts: [
        {
          name: {
            en: ' Elena Lin',
            'zh-CN': '林工',
            'zh-TW': '林經理',
          },
          role: {
            en: 'Export Engineering Director',
            'zh-CN': '外贸工程主管',
            'zh-TW': '外貿工程主管',
          },
          email: 'elena.lin@aurora-lighting.example.com',
          confirmed: true,
        },
      ],
    },
    factory: {
      metrics: [
        {
          label: {
            en: 'Workshop Floor Area',
            'zh-CN': '现代化厂房面积',
            'zh-TW': '現代化廠房面積',
          },
          value: {
            en: '14,000 sqm',
            'zh-CN': '14,000 平方米',
            'zh-TW': '14,000 平方公尺',
          },
          confirmed: true,
        },
      ],
      productionLines: [
        {
          id: 'line-smt-01',
          name: {
            en: 'High-Speed Automated SMT Line 01',
            'zh-CN': '全自动高速贴片产线一号线',
            'zh-TW': '全自動高速貼片產線一號線',
          },
          capacityOrSpec: {
            en: '18,000 modules per day',
            'zh-CN': '日产能 18,000 组模组',
            'zh-TW': '日產能 18,000 組模組',
          },
          confirmed: true,
        },
      ],
      equipment: [
        {
          id: 'eq-sphere-01',
          name: {
            en: '2.0m Integrating Sphere Photometer',
            'zh-CN': '两米分布式积分球光谱测试系统',
            'zh-TW': '兩米分佈式積分球光譜量測系統',
          },
          modelOrSpec: 'LMS-9000C',
          quantityLabel: {
            en: '2 Sets',
            'zh-CN': '2 台',
            'zh-TW': '2 台',
          },
          purpose: {
            en: 'Luminous flux, CCT, and CRI verification',
            'zh-CN': '光通量、色温与显色指数核验',
            'zh-TW': '光通量、色溫與演色性指數查核',
          },
          confirmed: true,
        },
      ],
    },
    certificates: [
      {
        id: 'cert-enec-01',
        name: {
          en: 'ENEC Luminaire Safety Certification',
          'zh-CN': '欧洲灯具安全整机认证',
          'zh-TW': '歐洲燈具安全整機認證',
        },
        certificateNo: 'ENEC-2025-88412',
        issuer: {
          en: 'DEKRA Certification B.V.',
          'zh-CN': '德凯认证机构',
          'zh-TW': '德凱認證機構',
        },
        validUntil: '2028-11-30',
        complianceScope: 'whole_unit_listed',
        scopeNote: {
          en: 'Industrial high-bay LED luminaires 100W-240W',
          'zh-CN': '工业高天棚照明灯具 100W-240W 系列',
          'zh-TW': '工業高天井照明燈具 100W-240W 系列',
        },
        downloadHref: '/files/certs/enec-2025-88412.pdf',
        confirmed: true,
      },
    ],
    resources: [
      {
        id: 'res-ies-01',
        title: {
          en: 'Photometric Distribution Curves Archive',
          'zh-CN': '工业照明配光曲线数据包',
          'zh-TW': '工業照明配光曲線資料包',
        },
        format: 'IES',
        sizeLabel: '4.2 MB',
        category: {
          en: 'Photometric Files',
          'zh-CN': '配光工程文件',
          'zh-TW': '配光工程檔案',
        },
        versionOrDate: '2026-10',
        href: '/files/resources/photometric-ies-2026.zip',
        confirmed: true,
      },
    ],
    faqs: [
      {
        id: 'faq-moq-01',
        question: {
          en: 'What is the minimum order quantity for custom optical lenses?',
          'zh-CN': '定制光学透镜方案的最低起订量是多少？',
          'zh-TW': '客製光學透鏡方案的最低起訂量是多少？',
        },
        answer: {
          en: 'Confirmed custom optical tooling orders start at 500 units per luminaire model.',
          'zh-CN': '经确认的定制光学模具订单按单型号 500 套起订。',
          'zh-TW': '經確認之客製光學模具訂單依單一型號 500 套起訂。',
        },
        confirmed: true,
      },
    ],
    oem: {
      enabled: true,
      step: 'edit',
      capabilities: [
        {
          label: {
            en: 'Prototype Lead Time',
            'zh-CN': '工程样机交付周期',
            'zh-TW': '工程樣機交付週期',
          },
          value: {
            en: '7-10 working days',
            'zh-CN': '7 至 10 个工作日',
            'zh-TW': '7 至 10 個工作天',
          },
          confirmed: true,
        },
      ],
    },
  }
}

describe('BUYER-PAGES-REAL-DATA · 空态路由与 Sitemap 裁剪（零空壳原则）', () => {
  it('五类数据源为空、缺失或仅含 confirmed: false 事实时，对应路由既不在 files 中也不在 sitemapPaths / sitemapXml 中', () => {
    expect(BUYER_REAL_DATA_PAGE_KINDS).toEqual(['supplier', 'factory', 'certificates', 'resources', 'faqs'])

    const emptyOut = compileBuyerRealDataPages({
      locales: ['en', 'zh-CN', 'zh-TW'],
      defaultLocale: 'en',
      baseUrl: 'https://empty-merchant.sites.neutral-host.test',
      brandName: 'Aurora Empty Store',
      supplier: {
        legalEntityName: { value: 'Unconfirmed Draft Co.', confirmed: false },
        factoryAddress: { value: 'Unconfirmed Road 99', confirmed: false },
      },
      factory: {
        metrics: [{ label: 'Output', value: '999,999 pcs', confirmed: false }],
        productionLines: [{ name: 'Draft Line', confirmed: false }],
        equipment: [],
        qcStages: [],
      },
      certificates: [
        {
          name: 'Unverified ISO',
          certificateNo: 'DRAFT-001',
          issuer: 'Self',
          validUntil: '2029-01-01',
          confirmed: false,
        },
        {
          name: 'Expired CE',
          certificateNo: 'EXP-2020',
          issuer: 'Lab',
          validUntil: '2020-01-01',
          expired: true,
          confirmed: true,
        },
      ],
      resources: [
        {
          id: 'draft-doc',
          title: 'Unconfirmed Catalog',
          format: 'PDF',
          sizeLabel: '1.2 MB',
          href: '/files/draft.pdf',
          confirmed: false,
        },
      ],
      faqs: [
        {
          question: 'Draft Question?',
          answer: 'Draft Answer.',
          confirmed: false,
        },
      ],
    })

    expect(Object.keys(emptyOut.files)).toEqual([])
    expect(Object.keys(emptyOut.routesByPath)).toEqual([])
    expect(emptyOut.sitemapPaths).toEqual([])
    expect(emptyOut.sitemapXml).not.toContain('<loc>')
    expect(emptyOut.omittedPages).toEqual(['supplier', 'factory', 'certificates', 'resources', 'faqs', 'oem'])
  })

  it('局部数据源已确认时仅生成有确认数据的页面，未确认类别从 files、sitemapPaths 与页眉主导航同步剔除', () => {
    const full = buildFullConfirmedFixture()
    const partialOut = compileBuyerRealDataPages({
      ...full,
      factory: { productionLines: [], equipment: [], metrics: [] },
      resources: [],
      faqs: undefined,
      oem: { enabled: false },
    })

    expect(partialOut.sitemapPaths).toEqual(['/supplier', '/certificates', '/zh-CN/supplier', '/zh-CN/certificates', '/zh-TW/supplier', '/zh-TW/certificates'])

    expect(Object.keys(partialOut.files).sort()).toEqual([
      'certificates/index.html',
      'supplier/index.html',
      'zh-CN/certificates/index.html',
      'zh-CN/supplier/index.html',
      'zh-TW/certificates/index.html',
      'zh-TW/supplier/index.html',
    ])

    for (const prunedRoute of ['/factory', '/resources', '/faq', '/oem']) {
      expect(partialOut.sitemapPaths).not.toContain(prunedRoute)
      expect(partialOut.sitemapXml).not.toContain(prunedRoute)
      expect(partialOut.routesByPath[prunedRoute]).toBeUndefined()
    }

    // 页眉主导航不得保留指向已裁剪空页面的死链
    const supplierDoc = mountHtmlInDom(partialOut.routesByPath['/supplier']?.content ?? '')
    const navHrefs = [...supplierDoc.querySelectorAll('header nav a')].map((a) => a.getAttribute('href'))
    expect(navHrefs).toContain('/supplier')
    expect(navHrefs).toContain('/certificates')
    expect(navHrefs).not.toContain('/factory')
    expect(navHrefs).not.toContain('/resources')
    expect(navHrefs).not.toContain('/faq')
    expect(navHrefs).not.toContain('/oem')
  })

  it('/supplier 缺少已确认法定名称或缺少已确认工厂地址时整页不生成，绝不输出残缺空字段页面', () => {
    const missingFactoryAddr = compileBuyerRealDataPages({
      locales: ['en', 'zh-CN'],
      brandName: 'Aurora',
      supplier: {
        legalEntityName: { value: 'Shenzhen Aurora Optoelectronics Co., Ltd.', confirmed: true },
        factoryAddress: { value: 'Pending Verification Address', confirmed: false },
      },
    })
    expect(missingFactoryAddr.routesByPath['/supplier']).toBeUndefined()
    expect(missingFactoryAddr.sitemapPaths).not.toContain('/supplier')

    const missingLegalName = compileBuyerRealDataPages({
      locales: ['en', 'zh-CN'],
      brandName: 'Aurora',
      supplier: {
        legalEntityName: { value: 'Unconfirmed Name LLC', confirmed: false },
        factoryAddress: { value: 'Confirmed Industrial Park Building A', confirmed: true },
      },
    })
    expect(missingLegalName.routesByPath['/supplier']).toBeUndefined()
    expect(missingLegalName.sitemapPaths).not.toContain('/supplier')
  })
})

describe('BUYER-PAGES-REAL-DATA · /supplier 与各功能页 confirmed: true 事实门禁及反向零泄露断言', () => {
  it('/supplier 完整渲染已确认法定名称、成立年份、工厂地址、核验状态与质检概况，且 confirmed: false 字符串在 HTML 中 0 出现', () => {
    const base = buildFullConfirmedFixture()
    const out = compileBuyerRealDataPages({
      ...base,
      supplier: {
        ...base.supplier,
        establishedYear: { value: 2015, confirmed: true },
        verificationStatus: { value: 'UNCONFIRMED_NO1_GLOBAL_LEADER_CLAIM', confirmed: false },
        contacts: [
          ...(base.supplier?.contacts ?? []),
          {
            name: 'UNCONFIRMED_BROKER_GHOST_TOM',
            role: 'Unverified Intermediary',
            email: 'ghost-tom@unverified.example.org',
            phone: '+86-755-00009999',
            confirmed: false,
          },
        ],
        extraFacts: [
          {
            label: { en: 'Cleanroom Class', 'zh-CN': '无尘车间等级', 'zh-TW': '無塵車間等級' },
            value: 'ISO Class 8',
            confirmed: true,
          },
          {
            label: 'Unverified Annual Revenue',
            value: 'UNCONFIRMED_USD_500M_REVENUE',
            confirmed: false,
          },
        ],
      },
    })

    for (const route of ['/supplier', '/zh-CN/supplier', '/zh-TW/supplier'] as const) {
      const html = out.routesByPath[route]?.content ?? ''
      expect(html.length).toBeGreaterThan(500)
      expect(html).toContain('2015')
      expect(html).toContain('ISO Class 8')
      expect(html).toContain('elena.lin@aurora-lighting.example.com')

      // 反向硬断言：所有 confirmed: false 字段与联系人在整份 HTML（含 head / meta / footer）0 出现
      expect(html).not.toContain('UNCONFIRMED_NO1_GLOBAL_LEADER_CLAIM')
      expect(html).not.toContain('UNCONFIRMED_BROKER_GHOST_TOM')
      expect(html).not.toContain('Unverified Intermediary')
      expect(html).not.toContain('ghost-tom@unverified.example.org')
      expect(html).not.toContain('+86-755-00009999')
      expect(html).not.toContain('UNCONFIRMED_USD_500M_REVENUE')
      expect(html).not.toContain('Unverified Annual Revenue')
    }

    // 当成立年份 confirmed: false 时，成立年份数值与空行同样 0 出现
    const unconfirmedYearOut = compileBuyerRealDataPages({
      ...base,
      supplier: {
        ...base.supplier,
        establishedYear: { value: 1984, confirmed: false },
      },
    })
    expect(unconfirmedYearOut.routesByPath['/supplier']?.content ?? '').not.toContain('1984')
  })

  it('factory / certificates / resources / faqs 页面严格剔除单条 confirmed: false 与过期记录，FAQ JSON-LD 同步零未确认项', () => {
    const base = buildFullConfirmedFixture()
    const out = compileBuyerRealDataPages({
      ...base,
      factory: {
        ...base.factory,
        productionLines: [...(base.factory?.productionLines ?? []), { name: 'UNCONFIRMED_ROBOTIC_LINE_X99', capacityOrSpec: '999k/day', confirmed: false }],
        equipment: [
          ...(base.factory?.equipment ?? []),
          {
            name: 'UNCONFIRMED_XRAY_INSPECTOR_Z',
            modelOrSpec: 'XR-UNVERIFIED',
            quantityLabel: '99 Sets',
            confirmed: false,
          },
        ],
      },
      certificates: [
        ...(base.certificates ?? []),
        {
          name: 'UNCONFIRMED_UL_FAKE_CERT',
          certificateNo: 'FAKE-UL-9999',
          issuer: 'Unverified Body',
          validUntil: '2029-12-31',
          confirmed: false,
        },
        {
          name: 'EXPIRED_OLD_CB_REPORT',
          certificateNo: 'CB-EXP-2019',
          issuer: ' Lab',
          validUntil: '2019-05-01',
          expired: true,
          confirmed: true,
        },
      ],
      resources: [
        ...(base.resources ?? []),
        {
          id: 'unconfirmed-res',
          title: 'UNCONFIRMED_INTERNAL_SPEC_DRAFT',
          format: 'PDF',
          sizeLabel: '9.9 MB',
          href: '/files/unconfirmed-spec.pdf',
          confirmed: false,
        },
      ],
      faqs: [
        ...(base.faqs ?? []),
        {
          question: 'UNCONFIRMED_SECRET_WARRANTY_PROMISE?',
          answer: 'UNCONFIRMED_LIFETIME_FREE_REPLACEMENT',
          confirmed: false,
        },
      ],
    })

    const factoryHtml = out.routesByPath['/factory']?.content ?? ''
    expect(factoryHtml).toContain('LMS-9000C')
    expect(factoryHtml).not.toContain('UNCONFIRMED_ROBOTIC_LINE_X99')
    expect(factoryHtml).not.toContain('UNCONFIRMED_XRAY_INSPECTOR_Z')
    expect(factoryHtml).not.toContain('XR-UNVERIFIED')

    const certHtml = out.routesByPath['/certificates']?.content ?? ''
    expect(certHtml).toContain('ENEC-2025-88412')
    expect(certHtml).not.toContain('UNCONFIRMED_UL_FAKE_CERT')
    expect(certHtml).not.toContain('FAKE-UL-9999')
    expect(certHtml).not.toContain('EXPIRED_OLD_CB_REPORT')
    expect(certHtml).not.toContain('CB-EXP-2019')

    const resHtml = out.routesByPath['/resources']?.content ?? ''
    expect(resHtml).toContain('/files/resources/photometric-ies-2026.zip')
    expect(resHtml).not.toContain('UNCONFIRMED_INTERNAL_SPEC_DRAFT')
    expect(resHtml).not.toContain('/files/unconfirmed-spec.pdf')

    const faqHtml = out.routesByPath['/faq']?.content ?? ''
    expect(faqHtml).toContain('500 units')
    expect(faqHtml).not.toContain('UNCONFIRMED_SECRET_WARRANTY_PROMISE')
    expect(faqHtml).not.toContain('UNCONFIRMED_LIFETIME_FREE_REPLACEMENT')
  })
})

describe('BUYER-PAGES-REAL-DATA · 三语（en / zh-CN / zh-TW）QC 与 OEM 文案零英文硬编码泄露与简繁零混杂', () => {
  it('zh-CN 全部页面使用纯正简体中文 QC/OEM 流程文案，严禁残留 Incoming QC / Final OQC / Sample Approval 等英文硬编码段落', () => {
    const out = compileBuyerRealDataPages(buildFullConfirmedFixture())
    const zhCnRoutes = ['/zh-CN/supplier', '/zh-CN/factory', '/zh-CN/certificates', '/zh-CN/resources', '/zh-CN/faq', '/zh-CN/oem'] as const

    for (const route of zhCnRoutes) {
      const file = out.routesByPath[route]
      expect(file, `missing compiled route ${route}`).toBeDefined()
      const visible = stripNonVisibleCopy(file?.content ?? '')
      for (const engPhrase of FORBIDDEN_ENGLISH_QC_OEM_PHRASES) {
        expect(visible, `${route} leaked hardcoded English phrase: ${engPhrase}`).not.toContain(engPhrase)
      }
    }

    const cnFactoryVisible = stripNonVisibleCopy(out.routesByPath['/zh-CN/factory']?.content ?? '')
    expect(cnFactoryVisible).toContain('来料检验')
    expect(cnFactoryVisible).toContain('制程巡检')
    expect(cnFactoryVisible).toContain('出厂终检')

    const cnOemVisible = stripNonVisibleCopy(out.routesByPath['/zh-CN/oem']?.content ?? '')
    expect(cnOemVisible).toContain('工程可行性与技术规格评审')
    expect(cnOemVisible).toContain('工程打样与封样签认')
    expect(cnOemVisible).toContain('小批试产与产线工艺定型')
    expect(cnOemVisible).toContain('批量投产与出货批次质检放行')
  })

  it('zh-TW 全部页面与 OEM 三态均使用地道繁体中文且零简体字混入，en 页面零中文残留，三语 H1 标题完整互异', () => {
    const base = buildFullConfirmedFixture()
    const out = compileBuyerRealDataPages(base)

    const baseRoutes = ['/supplier', '/factory', '/certificates', '/resources', '/faq', '/oem'] as const
    for (const baseRoute of baseRoutes) {
      const enHtml = out.routesByPath[baseRoute]?.content ?? ''
      const cnHtml = out.routesByPath[`/zh-CN${baseRoute}`]?.content ?? ''
      const twHtml = out.routesByPath[`/zh-TW${baseRoute}`]?.content ?? ''

      const enH1 = mountHtmlInDom(enHtml).querySelector('main h1')?.textContent?.trim()
      const cnH1 = mountHtmlInDom(cnHtml).querySelector('main h1')?.textContent?.trim()
      const twH1 = mountHtmlInDom(twHtml).querySelector('main h1')?.textContent?.trim()

      expect(enH1, `missing en H1 on ${baseRoute}`).toBeTruthy()
      expect(cnH1, `missing zh-CN H1 on ${baseRoute}`).toBeTruthy()
      expect(twH1, `missing zh-TW H1 on ${baseRoute}`).toBeTruthy()
      expect(enH1).not.toBe(cnH1)
      expect(twH1).not.toBe(enH1)
      expect(twH1).not.toBe(cnH1)

      const enVisibleText = stripNonVisibleCopy(enHtml).replace(/<[^>]+>/g, ' ')
      expect(enVisibleText, `en ${baseRoute} leaked CJK characters`).not.toMatch(/[\u4e00-\u9fff]/)

      const twVisible = stripNonVisibleCopy(twHtml)
      for (const engPhrase of FORBIDDEN_ENGLISH_QC_OEM_PHRASES) {
        expect(twVisible, `zh-TW ${baseRoute} leaked English phrase: ${engPhrase}`).not.toContain(engPhrase)
      }
      for (const simplifiedWord of SIMPLIFIED_RESIDUE_IN_ZHTW) {
        expect(twVisible, `zh-TW ${baseRoute} leaked Simplified Chinese word: ${simplifiedWord}`).not.toContain(simplifiedWord)
      }
    }

    // 额外校验 OEM review 与 sent 两态在 zh-TW 下同样零简体字混入
    for (const step of ['review', 'sent'] as const) {
      const stepOut = compileBuyerRealDataPages({
        ...base,
        locales: ['zh-TW'],
        defaultLocale: 'en',
        oem: {
          enabled: true,
          step,
          receiptId: SAMPLE_RAW_UUID,
          submissionError: step === 'review' ? '網路連線逾時，請重新送出' : undefined,
          draft: {
            contactName: '陳志明',
            businessEmail: 'chen@taipei-lighting.example.tw',
            companyName: '曜光照明股份有限公司',
            targetMarket: '歐盟與日本市場',
            estimatedQuantity: '2500',
            customSpecsSummary: '需客製非對稱配光透鏡與防眩光格柵機構',
          },
        },
      })
      const twStepVisible = stripNonVisibleCopy(stepOut.routesByPath['/zh-TW/oem']?.content ?? '')
      for (const simplifiedWord of SIMPLIFIED_RESIDUE_IN_ZHTW) {
        expect(twStepVisible, `zh-TW OEM/${step} leaked Simplified word: ${simplifiedWord}`).not.toContain(simplifiedWord)
      }
    }
  })
})

describe('BUYER-PAGES-REAL-DATA · OEM 定制三步状态流转（edit -> review -> sent）与失败保稿可重试闭环', () => {
  it('纯状态机完整闭环：edit 必填校验拦截 -> review 信息复核 -> 返回修改保留草稿 -> sent 确定性脱敏回执号', () => {
    expect(BUYER_OEM_STEPS).toEqual(['edit', 'review', 'sent'])

    const s0 = createInitialBuyerOemFlowState({
      contactName: '',
      businessEmail: 'invalid-email',
      estimatedQuantity: '',
      customSpecsSummary: 'short',
    })
    expect(s0.step).toBe('edit')

    // 校验不通过时停留在 edit 态并记录字段错误，草稿不丢失
    const sInvalid = transitionBuyerOemFlowState(s0, { type: 'PROCEED_TO_REVIEW' }, 'zh-CN')
    expect(sInvalid.step).toBe('edit')
    expect(sInvalid.draft.businessEmail).toBe('invalid-email')
    expect(Object.keys(sInvalid.fieldErrors).length).toBeGreaterThanOrEqual(3)

    // 补齐有效定制草稿后进入 review 复核态
    const sEdited = transitionBuyerOemFlowState(
      sInvalid,
      {
        type: 'UPDATE_DRAFT',
        patch: {
          contactName: '王工',
          businessEmail: 'wang.eng@buyer.example.com',
          companyName: '北欧建筑照明采购中心',
          targetMarket: 'DE / SE / NO',
          estimatedQuantity: '3000 套',
          customSpecsSummary: '定制 4000K 高显指防眩光洗墙灯，要求阳极氧化深灰外壳与防水插接件。',
          drawingNotes: '随询盘附 STEP 三维结构草图说明',
        },
      },
      'zh-CN',
    )
    const sReview = transitionBuyerOemFlowState(sEdited, { type: 'PROCEED_TO_REVIEW' }, 'zh-CN')
    expect(sReview.step).toBe('review')
    expect(sReview.fieldErrors).toEqual({})
    expect(sReview.draft.companyName).toBe('北欧建筑照明采购中心')

    // 从 review 返回 edit 修改草稿，所有字段原样保留
    const sBackEdit = transitionBuyerOemFlowState(sReview, { type: 'BACK_TO_EDIT' }, 'zh-CN')
    expect(sBackEdit.step).toBe('edit')
    expect(sBackEdit.draft.estimatedQuantity).toBe('3000 套')

    // 再次进入 review 并模拟提交失败：保留全部草稿且累加 retryCount
    const sReviewAgain = transitionBuyerOemFlowState(sBackEdit, { type: 'PROCEED_TO_REVIEW' }, 'zh-CN')
    const sFailed = transitionBuyerOemFlowState(sReviewAgain, { type: 'SUBMIT_FAILURE', reason: '网关响应超时，草稿已完整保留，请直接重试。' }, 'zh-CN')
    expect(sFailed.step).toBe('review')
    expect(sFailed.retryCount).toBe(1)
    expect(sFailed.submissionError).toContain('草稿已完整保留')
    expect(sFailed.draft.customSpecsSummary).toContain('阳极氧化深灰外壳')

    // 重试提交成功进入 sent 回执态，生成脱敏短码且绝不暴露原始 UUID
    const sSent = transitionBuyerOemFlowState(
      sFailed,
      {
        type: 'SUBMIT_SUCCESS',
        receiptId: SAMPLE_RAW_UUID,
        submittedAtLabel: '2026-12-17 14:30 UTC',
      },
      'zh-CN',
    )
    expect(sSent.step).toBe('sent')
    expect(sSent.submissionError).toBeNull()
    expect(sSent.maskedReceiptCode).toMatch(/^OEM-[A-F0-9]{4}-[A-F0-9]{4}$/)
    expect(sSent.maskedReceiptCode).not.toContain('550E')
    expect(sSent.maskedReceiptCode).not.toContain('8400')
  })

  it('SSR 三步渲染：edit 表单、review 复核摘要与失败保稿重试横幅、sent 态 role="status" 脱敏回执播报与 noindex 保护', () => {
    const base = buildFullConfirmedFixture()
    const draftPayload = {
      contactName: 'Marcus Weber',
      businessEmail: 'm.weber@licht-projekt.example.de',
      companyName: 'LichtProjekt GmbH',
      targetMarket: 'Germany & Austria',
      estimatedQuantity: '4,000 units',
      customSpecsSummary: 'Custom asymmetric 60x120 deg optic with DALI-2 dimmable driver and marine-grade powder coat.',
      drawingNotes: 'STEP assembly rev.3 ready for NDA exchange.',
    }

    // 1. edit 态（可索引，进入 sitemapPaths）
    const editOut = compileBuyerRealDataPages({
      ...base,
      oem: { enabled: true, step: 'edit', draft: draftPayload },
    })
    expect(editOut.sitemapPaths).toContain('/oem')
    const editDoc = mountHtmlInDom(editOut.routesByPath['/oem']?.content ?? '')
    expect(editDoc.querySelector('[data-oem-step="edit"]')).not.toBeNull()
    const editForm = editDoc.querySelector<HTMLFormElement>('form[data-buyer-oem-form="true"]')
    expect(editForm?.getAttribute('method')?.toLowerCase()).toBe('post')
    expect(editForm?.getAttribute('action')).toBe('/_api/inquiry')
    expect(editDoc.querySelector<HTMLInputElement>('input[name="businessEmail"]')?.value).toBe(draftPayload.businessEmail)
    expect(editDoc.querySelector<HTMLTextAreaElement>('textarea[name="customSpecsSummary"]')?.value).toBe(draftPayload.customSpecsSummary)

    // 2. review 失败保稿可重试态（noindex，不进 sitemapPaths，role="alert" 播报错误且完整保留隐藏表单草稿与复核摘要）
    const reviewRetryOut = compileBuyerRealDataPages({
      ...base,
      oem: {
        enabled: true,
        step: 'review',
        draft: draftPayload,
        submissionError: 'Temporary network timeout while saving your inquiry. Your draft is preserved for retry.',
        retryCount: 1,
      },
    })
    expect(reviewRetryOut.sitemapPaths).not.toContain('/oem')
    const reviewHtml = reviewRetryOut.routesByPath['/oem']?.content ?? ''
    expect(reviewHtml).toContain('<meta name="robots" content="noindex, nofollow">')
    const reviewDoc = mountHtmlInDom(reviewHtml)
    expect(reviewDoc.querySelector('[data-oem-step="review"][data-oem-retryable="true"]')).not.toBeNull()
    const retryAlert = reviewDoc.querySelector('[role="alert"][data-oem-retry-alert="true"]')
    expect(retryAlert?.textContent).toContain('Temporary network timeout')
    expect(reviewDoc.querySelector('[data-oem-review-summary="true"]')?.textContent).toContain('LichtProjekt GmbH')
    expect(reviewDoc.querySelector<HTMLInputElement>('form[data-buyer-oem-confirm-form="true"] input[name="customSpecsSummary"]')?.value).toBe(
      draftPayload.customSpecsSummary,
    )
    expect(reviewDoc.querySelector('button[data-oem-action="confirm-submit"]')).not.toBeNull()
    expect(reviewDoc.querySelector('a[data-oem-action="back-to-edit"]')?.getAttribute('href')).toBe('/oem')

    // 3. sent 回执态（noindex，role="status" + aria-live="polite" 播报脱敏回执编号，绝不泄露原始 UUID）
    const expectedMasked = maskBuyerOemReceiptCode(SAMPLE_RAW_UUID)
    const sentOut = compileBuyerRealDataPages({
      ...base,
      oem: {
        enabled: true,
        step: 'sent',
        draft: draftPayload,
        receiptId: SAMPLE_RAW_UUID,
        submittedAtLabel: '2026-12-17 15:00 UTC',
      },
    })
    expect(sentOut.sitemapPaths).not.toContain('/oem')
    const sentHtml = sentOut.routesByPath['/oem']?.content ?? ''
    expect(sentHtml).toContain('<meta name="robots" content="noindex, nofollow">')
    expect(sentHtml).not.toContain(SAMPLE_RAW_UUID)
    expect(sentHtml.toLowerCase()).not.toContain('550e8400')

    const sentDoc = mountHtmlInDom(sentHtml)
    const statusBox = sentDoc.querySelector('[role="status"][aria-live="polite"][data-oem-receipt-status="true"]')
    expect(statusBox).not.toBeNull()
    expect(statusBox?.textContent).toContain(expectedMasked)
    expect(sentDoc.querySelector('[data-oem-receipt-code="true"]')?.textContent?.trim()).toBe(expectedMasked)
  })
})

describe('BUYER-PAGES-REAL-DATA · XSS 防御、零 /_api/ 锚点死链、Tokens v2、语义化表格与双视口无障碍契约', () => {
  it('全量 HTML 转义与伪协议拦截：恶意脚本、事件属性注入与 javascript: 链接在正文、表单草稿及 JSON-LD 中零逃逸', () => {
    const xssPayload = '<script>window.__xss=1</script><img src=x onerror="alert(1)">'
    const attrBreakout = '" autofocus onfocus="alert(2)'
    const out = compileBuyerRealDataPages({
      locales: ['en'],
      brandName: `Aurora ${xssPayload}`,
      supplier: {
        legalEntityName: { value: `Aurora Legal ${xssPayload}`, confirmed: true },
        factoryAddress: { value: `Shenzhen Park ${attrBreakout}`, confirmed: true },
      },
      certificates: [
        {
          name: `ISO 9001 ${xssPayload}`,
          certificateNo: `CERT-${attrBreakout}`,
          issuer: 'TUV',
          validUntil: '2028-12-31',
          downloadHref: 'javascript:alert(3)',
          confirmed: true,
        },
      ],
      faqs: [
        {
          question: `How safe? </script>${xssPayload}`,
          answer: `Fully escaped ${attrBreakout}`,
          confirmed: true,
        },
      ],
      oem: {
        enabled: true,
        step: 'edit',
        draft: {
          contactName: attrBreakout,
          businessEmail: 'sec@buyer.example.com',
          customSpecsSummary: xssPayload,
        },
      },
    })

    for (const file of Object.values(out.files)) {
      expect(file.content).not.toContain('<script>window.__xss=1</script>')
      expect(file.content).not.toContain('<img src=x onerror="alert(1)">')
      expect(file.content).not.toMatch(/\bonerror\s*=/i)
      expect(file.content).not.toMatch(/\bonfocus\s*=/i)
      expect(file.content).not.toMatch(/href\s*=\s*["']javascript:/i)
    }
  })

  it('全站零 <a href="/_api/..."> 死链硬守卫：即便传入污染的 reportSiteHref 或下载链接，所有编译产物 <a href> 扫描 0 命中 /_api/', () => {
    const base = buildFullConfirmedFixture()
    const out = compileBuyerRealDataPages({
      ...base,
      reportSiteHref: '/_api/report',
      certificates: [
        {
          name: 'CE LVD Compliance',
          certificateNo: 'CE-2026-101',
          issuer: 'SGS',
          validUntil: '2029-06-30',
          downloadHref: '/_api/internal-cert-download',
          confirmed: true,
        },
      ],
      resources: [
        ...(base.resources ?? []),
        {
          id: 'bad-api-res',
          title: 'Polluted API Resource',
          format: 'PDF',
          sizeLabel: '1.0 MB',
          href: 'https://aurora-lighting.sites.neutral-host.test/_api/private-blob',
          confirmed: true,
        },
      ],
    })

    expect(Object.keys(out.files).length).toBeGreaterThanOrEqual(18)
    for (const [filePath, file] of Object.entries(out.files)) {
      const offending = scanDisallowedApiAnchorsInRealDataHtml(file.content)
      expect(offending, `${filePath} emitted disallowed /_api/ anchor hrefs: ${offending.join(', ')}`).toEqual([])
    }
  })

  it('语义化响应式表格、min-h-11 (>=44px)、Tokens v2 零硬编码十六进制色值、1280/390 零溢出、auditBuyerTemplateHtml 全绿与零内部代号泄露', () => {
    const presets = ['warm-architectural', 'midnight-technical', 'industrial-catalog'] as const
    const base = buildFullConfirmedFixture()

    for (const themePreset of presets) {
      const out = compileBuyerRealDataPages({
        ...base,
        themePreset,
      })

      for (const [filePath, file] of Object.entries(out.files)) {
        const audit = auditBuyerTemplateHtml(file.content)
        expect(audit.passed, `${themePreset}/${filePath} failed audit: ${audit.violations.join('; ')}`).toBe(true)
        expect(audit.thirdPartyScriptCount).toBe(0)
        expect(audit.externalResourceCount).toBe(0)

        expect(file.content).toContain('--bt-container-max: 1280px')
        expect(file.content).toContain('--bt-target-min: 44px')
        expect(file.content).not.toContain('100vw')

        const scopedCssMatch = /\/\* buyer-pages-real-data-css-start \*\/([\s\S]*?)\/\* buyer-pages-real-data-css-end \*\//.exec(file.content)
        expect(scopedCssMatch, `${filePath} missing scoped CSS block`).not.toBeNull()
        expect(scopedCssMatch?.[1] ?? '').not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
        expect(scopedCssMatch?.[1] ?? '').toContain('.min-h-11')

        for (const code of FORBIDDEN_INTERNAL_SPEC_CODES) {
          expect(file.content, `${filePath} leaked internal spec code ${code}`).not.toContain(code)
        }
        expect(file.content).not.toMatch(/\bBX\b/)
      }

      // 核验认证页与工厂设备页语义化响应式表格（role="region" + tabindex="0" + caption + thead th[scope="col"] + tbody th[scope="row"]）
      const certDoc = mountHtmlInDom(out.routesByPath['/certificates']?.content ?? '')
      const tableRegion = certDoc.querySelector('div[role="region"][tabindex="0"] table')
      expect(tableRegion).not.toBeNull()
      expect(tableRegion?.querySelector('caption')?.textContent?.trim().length).toBeGreaterThan(2)
      expect(tableRegion?.querySelectorAll('thead th[scope="col"]').length).toBeGreaterThanOrEqual(4)
      expect(tableRegion?.querySelectorAll('tbody th[scope="row"]').length).toBeGreaterThanOrEqual(1)

      // 核验 OEM 交互控件具备 min-h-11 类名（>=44px 触控高度）
      const oemDoc = mountHtmlInDom(out.routesByPath['/oem']?.content ?? '')
      const oemControls = [...oemDoc.querySelectorAll('form[data-buyer-oem-form="true"] :is(input:not([type="hidden"]), textarea, button)')]
      expect(oemControls.length).toBeGreaterThanOrEqual(7)
      for (const ctrl of oemControls) {
        expect(ctrl.classList.contains('min-h-11')).toBe(true)
      }
    }
  })
})
