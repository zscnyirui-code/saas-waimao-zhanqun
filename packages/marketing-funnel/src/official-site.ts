// I7-01 / I7-02 / I7-03 平台官网自举：使用本平台 SiteSpec、@platform/renderer 与 @platform/guards 构建并审计中英双语官网。

import { REQUIRED_LEGAL_DOCS, runSiteReleaseQa } from '@platform/guards'
import { type CompiledReleaseArtifact, createStaticSiteRenderer, type PerformanceBudgetAudit, type SiteSpec } from '@platform/renderer'
import {
  type ComponentData,
  type Link,
  type PageData,
  type PageDocument,
  type PageType,
  type RichTextDoc,
  SITESPEC_SCHEMA_VERSION,
  type SitePageInput,
  type SiteSettings,
} from '@platform/sitespec'

const OFFICIAL_PAGE_IDS = {
  home: '00000000-0000-4000-8000-000000000101',
  features: '00000000-0000-4000-8000-000000000102',
  pricing: '00000000-0000-4000-8000-000000000103',
  casesLighting: '00000000-0000-4000-8000-000000000104',
  casesSmallAppliance: '00000000-0000-4000-8000-000000000105',
  templates: '00000000-0000-4000-8000-000000000106',
  docs: '00000000-0000-4000-8000-000000000107',
  signup: '00000000-0000-4000-8000-000000000108',
  privacy: '00000000-0000-4000-8000-000000000109',
  terms: '00000000-0000-4000-8000-000000000110',
  notFound: '00000000-0000-4000-8000-000000000111',
} as const

const OFFICIAL_SITE_BASE_URL = 'https://www.tradesite-platform.example.com'
const OFFICIAL_ALLOWED_DOMAINS = ['tradesite-platform.example.com', 'www.tradesite-platform.example.com'] as const

function pageLink(pageId: string): Link {
  return { kind: 'page', pageId }
}

function makeRichText(heading: string, paragraphs: readonly string[], bullets?: readonly string[]): RichTextDoc {
  const blocks: RichTextDoc['blocks'] = [
    { type: 'h', level: 2, children: [{ text: heading }] },
    ...paragraphs.map((text) => ({ type: 'p' as const, children: [{ text }] })),
  ]
  if (bullets && bullets.length > 0) {
    blocks.push({
      type: 'ul',
      items: bullets.map((item) => [{ text: item }]),
    })
  }
  return { blocks }
}

function heroBlock(
  id: string,
  opts: {
    readonly eyebrow: string
    readonly headline: string
    readonly subheadline: string
    readonly primaryLabel: string
    readonly primaryLink: Link
    readonly secondaryLabel?: string
    readonly secondaryLink?: Link
  },
): ComponentData {
  return {
    type: 'Hero',
    props: {
      id,
      _v: 1,
      eyebrow: opts.eyebrow,
      headline: opts.headline,
      subheadline: opts.subheadline,
      media: { kind: 'none' },
      primaryAction: { label: opts.primaryLabel, link: opts.primaryLink },
      ...(opts.secondaryLabel && opts.secondaryLink ? { secondaryAction: { label: opts.secondaryLabel, link: opts.secondaryLink } } : {}),
      align: 'start',
    },
  }
}

function featureStripBlock(
  id: string,
  items: readonly {
    readonly icon: 'factory' | 'shield-check' | 'globe' | 'lightbulb' | 'sparkles' | 'handshake'
    readonly title: string
    readonly text: string
  }[],
): ComponentData {
  return {
    type: 'FeatureStrip',
    props: {
      id,
      _v: 1,
      items: items.map((item) => ({
        icon: item.icon,
        title: item.title,
        text: item.text,
      })),
    },
  }
}

function richTextBlock(id: string, doc: RichTextDoc): ComponentData {
  return {
    type: 'RichText',
    props: {
      id,
      _v: 1,
      content: doc,
      width: 'normal',
    },
  }
}

function ctaBannerBlock(id: string, headline: string, text: string, buttonLabel: string, link: Link): ComponentData {
  return {
    type: 'CtaBanner',
    props: {
      id,
      _v: 1,
      headline,
      text,
      action: { label: buttonLabel, link },
    },
  }
}

function makeBilingualPage(input: {
  readonly id: string
  readonly type: PageType
  readonly route: string
  readonly en: {
    readonly title: string
    readonly description: string
    readonly content: readonly ComponentData[]
    readonly noindex?: boolean
  }
  readonly zh: {
    readonly title: string
    readonly description: string
    readonly content: readonly ComponentData[]
    readonly noindex?: boolean
  }
}): SitePageInput {
  const enPage: PageData = {
    root: {
      props: {
        title: input.en.title,
        description: input.en.description,
        ...(input.en.noindex !== undefined ? { noindex: input.en.noindex } : {}),
      },
    },
    content: [...input.en.content],
  }
  const zhPage: PageData = {
    root: {
      props: {
        title: input.zh.title,
        description: input.zh.description,
        ...(input.zh.noindex !== undefined ? { noindex: input.zh.noindex } : {}),
      },
    },
    content: [...input.zh.content],
  }
  const document: PageDocument = {
    schemaVersion: SITESPEC_SCHEMA_VERSION,
    locales: {
      en: enPage,
      'zh-CN': zhPage,
    },
  }
  return {
    id: input.id,
    type: input.type,
    route: input.route,
    document,
  }
}

export function buildOfficialPlatformSiteSpecImpl(defaultThemeId = 'lighting-studio'): SiteSpec {
  const signupLink = pageLink(OFFICIAL_PAGE_IDS.signup)
  const featuresLink = pageLink(OFFICIAL_PAGE_IDS.features)
  const pricingLink = pageLink(OFFICIAL_PAGE_IDS.pricing)
  const lightingLink = pageLink(OFFICIAL_PAGE_IDS.casesLighting)
  const applianceLink = pageLink(OFFICIAL_PAGE_IDS.casesSmallAppliance)
  const templatesLink = pageLink(OFFICIAL_PAGE_IDS.templates)
  const docsLink = pageLink(OFFICIAL_PAGE_IDS.docs)
  const homeLink = pageLink(OFFICIAL_PAGE_IDS.home)

  const settings: SiteSettings = {
    schemaVersion: SITESPEC_SCHEMA_VERSION,
    theme: { id: defaultThemeId },
    defaultLocale: 'en',
    locales: ['en', 'zh-CN'],
    header: {
      logo: null,
      nav: [
        {
          label: { en: 'Features', 'zh-CN': '核心功能' },
          link: featuresLink,
        },
        {
          label: { en: 'Pricing', 'zh-CN': '透明价目' },
          link: pricingLink,
        },
        {
          label: { en: 'Case Studies', 'zh-CN': '行业案例' },
          link: lightingLink,
          children: [
            { label: { en: 'Lighting Exporters', 'zh-CN': '灯饰照明出海' }, link: lightingLink },
            { label: { en: 'Small Appliances', 'zh-CN': '小家电制造出海' }, link: applianceLink },
          ],
        },
        {
          label: { en: 'Templates', 'zh-CN': '站点模板' },
          link: templatesLink,
        },
        {
          label: { en: 'Docs', 'zh-CN': '帮助文档' },
          link: docsLink,
        },
        {
          label: { en: 'Sign Up', 'zh-CN': '免费开通' },
          link: signupLink,
        },
      ],
      languageSwitcher: true,
      inquiryButton: {
        enabled: true,
        label: { en: 'Get Started', 'zh-CN': '立即体验' },
      },
    },
    footer: {
      columns: [
        {
          title: { en: 'Platform', 'zh-CN': '平台能力' },
          links: [
            { label: { en: 'Overview', 'zh-CN': '平台首页' }, link: homeLink },
            { label: { en: 'Core Features', 'zh-CN': '功能总览' }, link: featuresLink },
            { label: { en: 'Pricing Plans', 'zh-CN': '套餐与计费' }, link: pricingLink },
            { label: { en: 'Theme Gallery', 'zh-CN': '行业模板库' }, link: templatesLink },
          ],
        },
        {
          title: { en: 'Industries & Support', 'zh-CN': '行业方案与支持' },
          links: [
            { label: { en: 'Lighting Case Study', 'zh-CN': '灯饰行业实践' }, link: lightingLink },
            { label: { en: 'Appliance Case Study', 'zh-CN': '小家电行业实践' }, link: applianceLink },
            { label: { en: 'Documentation', 'zh-CN': '使用指南' }, link: docsLink },
            { label: { en: 'Create Account', 'zh-CN': '注册与咨询' }, link: signupLink },
          ],
        },
      ],
      legal: {
        privacyPageId: OFFICIAL_PAGE_IDS.privacy,
        termsPageId: OFFICIAL_PAGE_IDS.terms,
      },
      copyright: {
        en: 'TradeSite AI Export Platform. Built on our own static storefront engine.',
        'zh-CN': '外贸智能建站与经营平台 版权所有 · 本官网由平台自身引擎构建发布。',
      },
      social: [],
      aiNotice: false,
    },
    contact: {
      email: 'onboarding@tradesite-platform.example.com',
    },
    seo: {
      titleTemplate: {
        en: '%s | TradeSite Export Platform',
        'zh-CN': '%s | 外贸智能建站与经营平台',
      },
      defaultDescription: {
        en: 'Fact-verified B2B website builder, product catalog governance, and buyer inquiry workspace for manufacturers.',
        'zh-CN': '面向外贸制造工厂的事实账本驱动建站、目录参数治理与海外买家询盘转化工作台。',
      },
    },
    analytics: {},
  }

  const pages: readonly SitePageInput[] = [
    makeBilingualPage({
      id: OFFICIAL_PAGE_IDS.home,
      type: 'HOME',
      route: '/',
      en: {
        title: 'Fact-Verified Websites and Inquiry Growth for Exporters',
        description: 'Launch fast bilingual and multilingual B2B storefronts grounded in human-confirmed factory and product facts.',
        content: [
          heroBlock('home-hero-en', {
            eyebrow: 'B2B Export Digital Workspace',
            headline: 'Turn Verified Factory Facts into Global Buyer Inquiries',
            subheadline: 'Import catalogs, confirm specifications once, publish static storefronts at the edge, and manage quotes with human oversight.',
            primaryLabel: 'Start Onboarding',
            primaryLink: signupLink,
            secondaryLabel: 'Explore Features',
            secondaryLink: featuresLink,
          }),
          featureStripBlock('home-strip-en', [
            {
              icon: 'shield-check',
              title: 'Human-Confirmed Facts',
              text: 'Every specification and credential on your public site comes from confirmed ledger records.',
            },
            {
              icon: 'globe',
              title: 'Edge Static Publishing',
              text: 'Deterministic HTML compilation delivers fast Core Web Vitals with zero third-party script bloat.',
            },
            {
              icon: 'handshake',
              title: 'Inquiry to Quote Flow',
              text: 'Capture buyer RFQs with fallback mail delivery and review every commercial quote before sending.',
            },
          ]),
          richTextBlock(
            'home-body-en',
            makeRichText(
              'Built for Export Manufacturers Who Value Accuracy',
              [
                'Generic website builders force factories to maintain scattered copy across product pages, brochures, and social posts. Our platform centralizes your verified product ledger so every channel stays consistent.',
                'From lighting fixtures to kitchen and home appliances, industry packs structure your technical attributes, compliance reminders, and buyer-ready inquiry forms.',
              ],
              [
                'Structured document intake from spreadsheets, catalogs, and existing product pages',
                'Visual block editor with conversational patch previews and instant release rollback',
                'Privacy-friendly storefront analytics without intrusive tracking banners',
              ],
            ),
          ),
          ctaBannerBlock(
            'home-cta-en',
            'Ready to Build Your Verified Storefront?',
            'Create your workspace and launch a preview subdomain with guided onboarding.',
            'Create Merchant Account',
            signupLink,
          ),
        ],
      },
      zh: {
        title: '面向外贸工厂的事实驱动建站与海外获客工作台',
        description: '以人工确认的工厂与产品事实账本为底座，快速编译边缘静态独立站并承接海外买家询盘。',
        content: [
          heroBlock('home-hero-zh', {
            eyebrow: '外贸制造出海数字化底座',
            headline: '把经过核实的工厂与产品实力转化为真实海外询盘',
            subheadline: '一键解析历史样册与表格，人工逐条确认参数事实，编译高性能静态独立站并闭环管理询盘与报价。',
            primaryLabel: '免费开通账号',
            primaryLink: signupLink,
            secondaryLabel: '查看核心功能',
            secondaryLink: featuresLink,
          }),
          featureStripBlock('home-strip-zh', [
            { icon: 'shield-check', title: '事实账本防幻觉', text: '公开页面上的技术规格与资质声明均绑定经人工确认且在有效期内的事实记录。' },
            { icon: 'globe', title: '边缘静态极速渲染', text: '确定性编译纯净静态页面与离线搜索索引，告别臃肿第三方脚本。' },
            { icon: 'handshake', title: '询盘与报价闭环', text: '内置反垃圾与免邮保底收件箱，AI 辅助起草回复并由业务员审核发送报价。' },
          ]),
          richTextBlock(
            'home-body-zh',
            makeRichText(
              '专为注重专业度与合规性的制造型出口企业打造',
              [
                '传统建站工具需要人工在多个语言页面反复修改参数，极易出现前后矛盾或证书过期未撤下的合规风险。本平台以统一事实库驱动整站页面与社媒内容。',
                '深耕灯饰照明与小家电等核心出口品类，预置行业参数模板、买家高频问答结构与成套差异化视觉主题。',
              ],
              [
                '支持表格、文档与旧站页面的安全脱宏解析与结构化提取',
                '可视化区块编辑与对话式改站同构运行，支持整站原子发布与一键回滚',
                '无 Cookie 隐私友好访问统计，清晰追踪从访问到询盘的真实转化漏斗',
              ],
            ),
          ),
          ctaBannerBlock('home-cta-zh', '立即搭建您的专业外贸独立站', '注册即可进入开通向导，在预览子域名上完整验证整站效果。', '立即注册开通', signupLink),
        ],
      },
    }),

    makeBilingualPage({
      id: OFFICIAL_PAGE_IDS.features,
      type: 'CUSTOM',
      route: '/features',
      en: {
        title: 'Platform Capabilities Across Intake, Storefront, and CRM',
        description: 'Explore our end-to-end architecture covering catalog parsing, fact confirmation, static site publishing, and inquiry management.',
        content: [
          heroBlock('features-hero-en', {
            eyebrow: 'End-to-End Architecture',
            headline: 'Every Module Engineered for Export Reliability',
            subheadline: 'Deterministic program gates guard your public claims while AI accelerates drafting, translation, and buyer response.',
            primaryLabel: 'View Pricing',
            primaryLink: pricingLink,
            secondaryLabel: 'Read Documentation',
            secondaryLink: docsLink,
          }),
          featureStripBlock('features-strip-en', [
            {
              icon: 'factory',
              title: 'Catalog & Fact Ledger',
              text: 'Safe document parsing extracts candidate attributes for human confirmation and expiration tracking.',
            },
            {
              icon: 'sparkles',
              title: 'Visual & Chat Editing',
              text: 'Modify block layouts visually or apply validated conversational patches with undo history.',
            },
            {
              icon: 'shield-check',
              title: 'Seven-Gate Guardrails',
              text: 'Automated pre-release QA scans broken links, missing translations, and unbacked numeric claims.',
            },
          ]),
          richTextBlock(
            'features-body-en',
            makeRichText(
              'Unified Workflow from Product Sheet to Buyer Deposit',
              [
                'Merchants retain full ownership of customer records, domains, and media assets. Role-based permissions separate owner governance, editorial updates, sales follow-ups, and finance reconciliation.',
                'When credentials reach their expiration date, scheduled guards automatically refresh affected pages so outdated badges do not remain live.',
              ],
              [
                'Custom domain onboarding with anti-spoofing verification and managed certificates',
                'Buyer inbox with language detection, AI disclosure labels, and team assignment',
                'Controlled quotation workflow with mandatory human approval before buyer delivery',
              ],
            ),
          ),
          ctaBannerBlock(
            'features-cta-en',
            'See How Industry Packs Accelerate Setup',
            'Inspect tailored workflows for lighting and small appliance exporters.',
            'Explore Templates',
            templatesLink,
          ),
        ],
      },
      zh: {
        title: '全链路产品能力：从资料解析、合规建站到询盘成交',
        description: '深入了解资料导入、事实账本、静态站点引擎、自动发布质检与外贸收件箱的完整能力矩阵。',
        content: [
          heroBlock('features-hero-zh', {
            eyebrow: '全栈工程与安全护栏',
            headline: '用确定性程序守住合规底线，让智能助手专注提效',
            subheadline: '从产品参数治理到多语言页面生成，再到买家询盘分配与报价审批，全流程透明可控。',
            primaryLabel: '了解套餐价格',
            primaryLink: pricingLink,
            secondaryLabel: '查阅帮助文档',
            secondaryLink: docsLink,
          }),
          featureStripBlock('features-strip-zh', [
            { icon: 'factory', title: '目录解析与事实库', text: '安全提取产品规格与企业实力草稿，经人工确认后供整站与社媒统一引用。' },
            { icon: 'sparkles', title: '拖拽与对话双模改站', text: '区块编辑器与结构化补丁共享同一套站点规范，随时撤销重做并预览对比。' },
            { icon: 'shield-check', title: '发布前自动质检', text: '自动核查必需页面、断链、多语言缺失与未绑定事实的数字声明。' },
          ]),
          richTextBlock(
            'features-body-zh',
            makeRichText(
              '围绕制造型出口团队分工设计的协同底座',
              [
                '细粒度角色权限清晰划分所有者、管理员、编辑、业务与财务职责。商户沉淀的产品资料、询盘客户与静态构建产物均可随时导出。',
                '每日定时巡检任务自动处理到期资质撤下与域名健康检查，降低日常运维负担。',
              ],
              [
                '支持自有域名平滑接入与旧站路径跳转映射，保护既有搜索收录权重',
                '多渠道询盘汇总收件箱，提供智能语种识别、草稿生成与AI身份透明披露',
                '报价单与收款请求强制经过人工确认与冷静期守卫，保障资金与履约安全',
              ],
            ),
          ),
          ctaBannerBlock('features-cta-zh', '查看开箱即用的行业主题模板', '浏览专为灯饰照明与小家电品类设计的差异化版式。', '浏览模板库', templatesLink),
        ],
      },
    }),

    makeBilingualPage({
      id: OFFICIAL_PAGE_IDS.pricing,
      type: 'CUSTOM',
      route: '/pricing',
      en: {
        title: 'Transparent Subscription Tiers and Prepaid Usage Wallet',
        description: 'Predictable plans paired with a spending-capped prepaid wallet so AI tasks never produce surprise bills.',
        content: [
          heroBlock('pricing-hero-en', {
            eyebrow: 'Predictable Cost Control',
            headline: 'Clear Plans with Hard Wallet Budget Caps',
            subheadline: 'Start on a free preview subdomain, top up your usage wallet as needed, and set monthly spending limits for automated workflows.',
            primaryLabel: 'Open Free Workspace',
            primaryLink: signupLink,
            secondaryLabel: 'Compare Templates',
            secondaryLink: templatesLink,
          }),
          richTextBlock(
            'pricing-body-en',
            makeRichText(
              'How Billing and Usage Protection Work',
              [
                'Every AI generation or translation task reserves an estimated hold from your prepaid wallet before execution and settles on actual token usage afterward, returning unused balance immediately.',
                'Workspace owners and finance members can inspect itemized ledger entries, configure monthly social and AI caps, and pause automated tasks whenever budgets are reached.',
              ],
              [
                'Starter Preview: Build your catalog, confirm facts, and test on a platform subdomain',
                'Growth Exporter: Connect custom domains, publish bilingual storefronts, and manage buyer inquiries',
                'Enterprise Factory: Multi-brand workspaces, standing autopilot grants, and dedicated compliance exports',
              ],
            ),
          ),
          ctaBannerBlock(
            'pricing-cta-en',
            'Start Building Before You Commit',
            'Sign up, run the onboarding wizard, and top up your wallet when ready to scale.',
            'Sign Up Now',
            signupLink,
          ),
        ],
      },
      zh: {
        title: '透明套餐方案与预充值钱包预算上限机制',
        description: '清晰的订阅档位配合先冻结后按实结算的预付钱包，杜绝任何超额账单风险。',
        content: [
          heroBlock('pricing-hero-zh', {
            eyebrow: '费用清晰可控',
            headline: '按需充值与硬性预算上限，每一笔消耗都有据可查',
            subheadline: '支持免费注册并在预览子域名完成建站验证，正式投产后按实际模型调用与增值任务透明计量。',
            primaryLabel: '立即免费注册',
            primaryLink: signupLink,
            secondaryLabel: '查看站点模板',
            secondaryLink: templatesLink,
          }),
          richTextBlock(
            'pricing-body-zh',
            makeRichText(
              '钱包余额闸与分项计量说明',
              [
                '所有智能生成、翻译与多模态任务在启动前均通过钱包余额闸预留额度，完成后按实际消耗多退少补，并发请求绝不透支。',
                '企业所有者与财务人员可随时查看不可篡改的账本流水，设定月度自动任务预算上限，并在触达阈值时自动暂停非交互任务。',
              ],
              [
                '体验版：支持上传产品资料、确认事实库并在平台子域名预览整站效果',
                '成长版：绑定企业自有域名、开启搜索引擎收录并启用外贸询盘与报价工作台',
                '旗舰版：支持多成员精细分工、社媒常设授权计划与全量合规数据包可移植导出',
              ],
            ),
          ),
          ctaBannerBlock(
            'pricing-cta-zh',
            '先体验完整向导再按需充值',
            '立即开通商户工作台，逐步验证产品目录导入与静态发布流程。',
            '免费开通工作台',
            signupLink,
          ),
        ],
      },
    }),

    makeBilingualPage({
      id: OFFICIAL_PAGE_IDS.casesLighting,
      type: 'CUSTOM',
      route: '/cases-lighting',
      en: {
        title: 'Case Study: Architectural and Commercial Lighting Exporters',
        description: 'How lighting manufacturers organize photometric parameters, project galleries, and distributor inquiries.',
        content: [
          heroBlock('lighting-hero-en', {
            eyebrow: 'Industry Pack · Lighting',
            headline: 'Structured Optical Catalogs for Global Lighting Projects',
            subheadline: 'Present luminaire families, beam distribution options, and project references without inconsistent spec sheets.',
            primaryLabel: 'Launch Lighting Site',
            primaryLink: signupLink,
            secondaryLabel: 'View Lighting Themes',
            secondaryLink: templatesLink,
          }),
          featureStripBlock('lighting-strip-en', [
            {
              icon: 'lightbulb',
              title: 'Optical Attribute Schema',
              text: 'Standardized fields for color appearance, dimming protocols, mounting styles, and housing finishes.',
            },
            {
              icon: 'shield-check',
              title: 'Credential Lifecycle',
              text: 'Track regional safety and testing records with automatic site refresh before validity dates lapse.',
            },
            {
              icon: 'globe',
              title: 'Project Specifier Flow',
              text: 'Guide architects, contractors, and wholesalers directly to tailored sample and quotation requests.',
            },
          ]),
          richTextBlock(
            'lighting-body-en',
            makeRichText('Solving Spec Sheet Drift for Lighting Factories', [
              'Lighting buyers compare optical consistency, driver compatibility, and installation accessories across dozens of SKUs. Manual copy-pasting often leaves outdated parameters on translated pages.',
              'With our Lighting Industry Pack, engineering updates to a confirmed product fact propagate cleanly to comparison tables and downloadable product summaries.',
            ]),
          ),
          ctaBannerBlock(
            'lighting-cta-en',
            'Build Your Lighting Export Storefront',
            'Select from three dedicated lighting themes engineered for visual clarity.',
            'Start with Lighting Pack',
            signupLink,
          ),
        ],
      },
      zh: {
        title: '灯饰照明行业案例：光学参数标准化与工程商询盘转化',
        description: '看商业照明与户外灯具工厂如何统一管理配光参数、工程案例图集与海外经销商询价。',
        content: [
          heroBlock('lighting-hero-zh', {
            eyebrow: '垂直行业包 · 灯饰照明',
            headline: '让每一款灯具的光学规格与工程实景清晰呈现给海外买家',
            subheadline: '告别多语种规格书手工同步错漏，帮助照明出口工厂高效对接工程承包商、设计师与批发商。',
            primaryLabel: '使用灯饰方案建站',
            primaryLink: signupLink,
            secondaryLabel: '预览灯饰主题',
            secondaryLink: templatesLink,
          }),
          featureStripBlock('lighting-strip-zh', [
            { icon: 'lightbulb', title: '照明专属属性模型', text: '内置色温氛围、调光方式、安装结构与外壳材质等结构化参数字段。' },
            { icon: 'shield-check', title: '资质有效期联动', text: '集中登记各国准入测试与体系文件，到期自动触发页面更新以规避合规风险。' },
            { icon: 'globe', title: '工程选型询盘引导', text: '针对寄样申请、定制开模与批量工程报价提供结构化表单采集。' },
          ]),
          richTextBlock(
            'lighting-body-zh',
            makeRichText('解决多系列灯具目录频繁改版的痛点', [
              '灯饰企业往往拥有庞大的细分型号矩阵，传统静态网页难以保持中英文规格表的一致性。通过绑定事实账本，研发团队更新确认参数后即可一键重新编译整站。',
              '配合高对比度建筑光影与工作室主题，兼顾画册质感与移动端首屏加载速度。',
            ]),
          ),
          ctaBannerBlock('lighting-cta-zh', '立即启用灯饰照明行业包', '三套差异化照明专属主题任选，快速上线专业工程级独立站。', '免费开通体验', signupLink),
        ],
      },
    }),

    makeBilingualPage({
      id: OFFICIAL_PAGE_IDS.casesSmallAppliance,
      type: 'CUSTOM',
      route: '/cases-small-appliance',
      en: {
        title: 'Case Study: Kitchen and Home Small Appliance Manufacturers',
        description: 'How OEM and ODM small appliance factories showcase customization workflows, regional plug options, and compliance readiness.',
        content: [
          heroBlock('appliance-hero-en', {
            eyebrow: 'Industry Pack · Small Appliances',
            headline: 'OEM and ODM Storefronts Built for Retail Brand Buyers',
            subheadline: 'Highlight tooling capabilities, regional power configurations, and packaging customization with verified factory facts.',
            primaryLabel: 'Launch Appliance Site',
            primaryLink: signupLink,
            secondaryLabel: 'Browse Themes',
            secondaryLink: templatesLink,
          }),
          featureStripBlock('appliance-strip-en', [
            {
              icon: 'factory',
              title: 'OEM Process Clarity',
              text: 'Present industrial design, mold fabrication, pilot runs, and pre-shipment inspection steps clearly.',
            },
            {
              icon: 'shield-check',
              title: 'Food-Contact & Safety',
              text: 'Keep material declarations and laboratory reports organized with strict human confirmation.',
            },
            {
              icon: 'handshake',
              title: 'Private Label RFQs',
              text: 'Collect target market, plug preference, and custom colorway requirements right in the inquiry form.',
            },
          ]),
          richTextBlock(
            'appliance-body-en',
            makeRichText('Accelerating Private-Label Buyer Evaluation', [
              'International appliance brands evaluate supplier responsiveness, regional voltage adaptability, and quality assurance workflows before requesting samples.',
              'Our Small Appliance Industry Pack structures product family comparisons and prohibits unsubstantiated health or efficacy claims before publication.',
            ]),
          ),
          ctaBannerBlock(
            'appliance-cta-en',
            'Showcase Your Appliance Factory Today',
            'Start with dedicated kitchen and home appliance themes and structured RFQ forms.',
            'Start with Appliance Pack',
            signupLink,
          ),
        ],
      },
      zh: {
        title: '小家电行业案例：OEM/ODM 定制流程展示与品牌商获客',
        description: '助力厨房与生活小家电工厂系统呈现开模定制能力、目标市场电源适配与品控体系。',
        content: [
          heroBlock('appliance-hero-zh', {
            eyebrow: '垂直行业包 · 厨房与生活小家电',
            headline: '向全球零售商与品牌买家专业展示小家电代工与研发实力',
            subheadline: '结构化呈现工业设计、模具开发、各国插头电源适配与彩盒定制流程，提升大客户询盘质量。',
            primaryLabel: '使用小家电方案建站',
            primaryLink: signupLink,
            secondaryLabel: '查看配套模板',
            secondaryLink: templatesLink,
          }),
          featureStripBlock('appliance-strip-zh', [
            { icon: 'factory', title: '代工定制全流程', text: '清晰拆解外观定制、丝印配色、打样确认与出货检验节点，降低买家沟通成本。' },
            { icon: 'shield-check', title: '声明合规自动把关', text: '内置食品接触材料与功效表述扫描守卫，拦截缺乏检测依据的夸大宣传。' },
            { icon: 'handshake', title: '高质量定制询盘', text: '表单直接采集目标销售地区、定制需求与预计采购规模，便于业务快速分级跟进。' },
          ]),
          richTextBlock(
            'appliance-body-zh',
            makeRichText('缩短海外品牌买家的审厂与选品周期', [
              '小家电采购商高度关注供应链稳定性与目标市场准入匹配度。平台通过结构化规格对比与工厂实景区块，让买家在首访时即可获取关键决策依据。',
              '所有公开参数均溯源至已确认事实，避免业务沟通口径与网站展示不一致。',
            ]),
          ),
          ctaBannerBlock('appliance-cta-zh', '一键创建小家电出海独立站', '预置现代厨电与温馨家居多套主题，快速开启全球获客。', '立即注册试用', signupLink),
        ],
      },
    }),

    makeBilingualPage({
      id: OFFICIAL_PAGE_IDS.templates,
      type: 'CUSTOM',
      route: '/templates',
      en: {
        title: 'Differentiated Industry Themes with Accessible Contrast',
        description:
          'Browse distinct B2B storefront themes designed for lighting and small appliance exporters with verified color contrast and fast layout performance.',
        content: [
          heroBlock('templates-hero-en', {
            eyebrow: 'Theme & Block System',
            headline: 'Distinctive Layouts Without Sacrificing Speed or Accessibility',
            subheadline: 'Switch themes non-destructively while keeping every confirmed product fact, route, and inquiry entry intact.',
            primaryLabel: 'Try Theme Studio',
            primaryLink: signupLink,
            secondaryLabel: 'Lighting Case Study',
            secondaryLink: lightingLink,
          }),
          richTextBlock(
            'templates-body-en',
            makeRichText(
              'Composable Blocks Across Every Export Page Type',
              [
                'Each builtin theme enforces readable typography, high contrast tokens, and distinct header, hero, product card, and footer arrangements so merchant storefronts never look like clones.',
                'Every block outputs semantic server-rendered HTML with responsive container spacing and localized search indexing.',
              ],
              [
                'Lighting Studio, Architectural Light, and Industrial Lumen presets for luminaire makers',
                'Modern Kitchen, Clean Living, and Craft Appliance presets for home appliance exporters',
                'Safe color and font token overrides validated automatically for readability',
              ],
            ),
          ),
          ctaBannerBlock(
            'templates-cta-en',
            'Pick a Theme During Onboarding',
            'Preview your real catalog inside any theme before publishing to your domain.',
            'Launch Workspace',
            signupLink,
          ),
        ],
      },
      zh: {
        title: '高对比度无障碍行业主题与模块化区块模板库',
        description: '提供灯饰照明与小家电多套差异化版式主题，支持无损切换与可读性对比度自动校验。',
        content: [
          heroBlock('templates-hero-zh', {
            eyebrow: '主题与组件体系',
            headline: '告别千篇一律的模板站，兼顾品牌辨识度与极致加载性能',
            subheadline: '切换主题只改变视觉令牌与版式变体，所有已确认的产品事实、页面结构与多语言文案完整保留。',
            primaryLabel: '进入向导挑选主题',
            primaryLink: signupLink,
            secondaryLabel: '查看灯饰案例',
            secondaryLink: lightingLink,
          }),
          richTextBlock(
            'templates-body-zh',
            makeRichText(
              '标准化B2B外贸区块库，覆盖从展示到转化的全部场景',
              [
                '同行业多套预置主题在页头导航、首屏构图、产品卡片与页脚布局上保持显著差异，且全部通过无障碍对比度校验。',
                '支持品牌主色、圆角与字体的安全微调，超出可读性范围的配色将在保存与质检阶段自动提示修正。',
              ],
              [
                '灯饰照明系列：照明工作室、建筑光影、工业光学三套专属主题',
                '小家电系列：现代厨电、纯净生活、匠心家电三套专属主题',
                '内置首屏主视觉、卖点条、规格表、证书墙、常见问题与底部询盘条等丰富区块',
              ],
            ),
          ),
          ctaBannerBlock('templates-cta-zh', '用真实产品数据预览主题效果', '注册后即可在开通向导中自由切换版式并生成预览站点。', '免费开始体验', signupLink),
        ],
      },
    }),

    makeBilingualPage({
      id: OFFICIAL_PAGE_IDS.docs,
      type: 'FAQ',
      route: '/docs',
      en: {
        title: 'Documentation, Onboarding Guide, and Compliance FAQ',
        description: 'Step-by-step answers on catalog import, fact confirmation, custom domain binding, and portable data export.',
        content: [
          heroBlock('docs-hero-en', {
            eyebrow: 'Knowledge Base & Guides',
            headline: 'Clear Documentation for Every Stage of Export Operations',
            subheadline: 'Learn how fact verification, static compilation, domain cutover, and workspace governance work together.',
            primaryLabel: 'Start Setup Wizard',
            primaryLink: signupLink,
            secondaryLabel: 'Platform Features',
            secondaryLink: featuresLink,
          }),
          {
            type: 'Faq',
            props: {
              id: 'docs-faq-en',
              _v: 1,
              title: 'Frequently Asked Questions',
              items: [
                {
                  question: 'Why must technical specifications be confirmed in the fact ledger before publishing?',
                  answer: makeRichText('Preventing AI Hallucinations', [
                    'AI models assist with drafting structure and translations, while numeric ratings and credentials require human confirmation so buyers only see accurate factory facts.',
                  ]),
                },
                {
                  question: 'Which languages are supported on the official platform site and merchant storefronts?',
                  answer: makeRichText('Language Rollout Policy', [
                    'Our official platform site operates in English and Simplified Chinese. Merchant storefronts configure target buyer locales according to their active release settings.',
                  ]),
                },
                {
                  question: 'Can workspace owners export all tenant data if they decide to migrate?',
                  answer: makeRichText('Portable Tenant Export', [
                    'Yes. Workspace owners can complete step-up verification to download a checksummed JSON archive containing site specifications, products, facts, and inquiry records.',
                  ]),
                },
              ],
            },
          },
          ctaBannerBlock(
            'docs-cta-en',
            'Ready to Follow the Guided Setup?',
            'Create your account and complete onboarding step by step.',
            'Go to Sign Up',
            signupLink,
          ),
        ],
      },
      zh: {
        title: '帮助文档、快速上手指南与合规常见问题解答',
        description: '全面解答资料解析导入、事实账本确认、自有域名解析切换与租户全量数据可移植导出流程。',
        content: [
          heroBlock('docs-hero-zh', {
            eyebrow: '帮助中心与操作指南',
            headline: '清晰透明的操作指引，助您稳妥推进外贸独立站上线',
            subheadline: '从首次导入样册到绑定企业域名、配置收件箱与管理钱包预算，每一步均有明确规范。',
            primaryLabel: '开启建站向导',
            primaryLink: signupLink,
            secondaryLabel: '浏览功能详情',
            secondaryLink: featuresLink,
          }),
          {
            type: 'Faq',
            props: {
              id: 'docs-faq-zh',
              _v: 1,
              title: '常见问题解答',
              items: [
                {
                  question: '为什么产品技术规格与资质必须先在事实账本中人工确认才能发布？',
                  answer: makeRichText('杜绝模型编造参数', [
                    '外贸交易高度依赖规格准确性。模型仅负责提取候选草稿与润色版式，所有关键参数与资质由人工核对确认后方可渲染上线。',
                  ]),
                },
                {
                  question: '平台官网目前支持哪些语言版本？',
                  answer: makeRichText('双语标准服务', [
                    '本平台官网提供简体中文与英文完整双语内容；商户在搭建自己的买家站点时，可按目标市场需求启用对应语言。',
                  ]),
                },
                {
                  question: '商户是否拥有完整的数据主权并支持随时迁出？',
                  answer: makeRichText('可移植数据包导出', [
                    '是的。租户所有者通过步进安全验证后，可一键导出带哈希校验摘要的结构化数据包，涵盖站点配置、产品目录与历史询盘。',
                  ]),
                },
              ],
            },
          },
          ctaBannerBlock('docs-cta-zh', '准备好开始实战建站了吗？', '立即注册账号，跟随引导向导快速生成您的外贸站点。', '前往免费注册', signupLink),
        ],
      },
    }),

    makeBilingualPage({
      id: OFFICIAL_PAGE_IDS.signup,
      type: 'CONTACT',
      route: '/signup',
      en: {
        title: 'Create Your Merchant Workspace or Request Onboarding Support',
        description: 'Register your factory account, launch the guided onboarding wizard, or connect with our export specialists.',
        content: [
          heroBlock('signup-hero-en', {
            eyebrow: 'Merchant Registration & Contact',
            headline: 'Launch Your Verified Export Storefront Today',
            subheadline: 'Submit your company details below to activate your workspace or schedule a guided catalog migration walkthrough.',
            primaryLabel: 'Review Pricing',
            primaryLink: pricingLink,
            secondaryLabel: 'Read Docs',
            secondaryLink: docsLink,
          }),
          {
            type: 'InquiryForm',
            props: {
              id: 'signup-form-en',
              _v: 1,
              title: 'Register Workspace & Onboarding Request',
              intro: 'Tell us your primary export product category and target buyer regions to initialize your industry pack.',
              extraFields: ['company', 'country'],
              submitLabel: 'Create Workspace',
              successMessage: 'Your onboarding request has been recorded. Check your inbox to continue workspace setup.',
              consentText: 'By submitting this registration form you agree to our Privacy Policy and Terms of Service for workspace provisioning.',
            },
          },
        ],
      },
      zh: {
        title: '免费注册商户工作台或预约建站迁移顾问',
        description: '填写企业与主营品类信息，立即开启智能建站开通向导或获取专属接入支持。',
        content: [
          heroBlock('signup-hero-zh', {
            eyebrow: '商户开通与咨询入口',
            headline: '开启您的事实驱动外贸独立站之旅',
            subheadline: '提交以下注册与建站需求表单，即刻初始化所属行业包并进入预览站点向导。',
            primaryLabel: '查看套餐说明',
            primaryLink: pricingLink,
            secondaryLabel: '阅读上手指南',
            secondaryLink: docsLink,
          }),
          {
            type: 'InquiryForm',
            props: {
              id: 'signup-form-zh',
              _v: 1,
              title: '商户注册与开通向导申请',
              intro: '请填写企业名称与主营出口品类，系统将为您匹配对应的行业属性模板与预置主题。',
              extraFields: ['company', 'country'],
              submitLabel: '提交并开通工作台',
              successMessage: '您的开通申请已提交成功，请查收邮件以继续完成向导配置。',
              consentText: '提交本表单即表示您已阅读并同意本平台的隐私政策与服务条款，授权我们处理开通所需联系信息。',
            },
          },
        ],
      },
    }),

    makeBilingualPage({
      id: OFFICIAL_PAGE_IDS.privacy,
      type: 'PRIVACY',
      route: '/privacy',
      en: {
        title: 'Platform Privacy Policy and Data Protection Notice',
        description: 'How we process merchant account records, buyer inquiry submissions, and cookie-free analytics.',
        content: [
          heroBlock('privacy-hero-en', {
            eyebrow: 'Legal & Compliance',
            headline: 'Privacy Policy',
            subheadline: 'Transparent data minimization, tenant isolation, and portable export rights.',
            primaryLabel: 'Contact Onboarding',
            primaryLink: signupLink,
          }),
          richTextBlock(
            'privacy-body-en',
            makeRichText('Data Processing Principles', [
              'We isolate every merchant workspace at the tenant level and process buyer contact details strictly on behalf of the respective merchant to fulfill commercial inquiries.',
              'Storefront traffic metrics rely on privacy-preserving server-side counting without setting tracking cookies on visitor browsers.',
            ]),
          ),
        ],
      },
      zh: {
        title: '平台隐私政策与个人信息保护声明',
        description: '说明商户账户信息、海外买家询盘数据隔离保护以及无 Cookie 站点访问统计机制。',
        content: [
          heroBlock('privacy-hero-zh', {
            eyebrow: '法律与合规文件',
            headline: '隐私政策',
            subheadline: '坚持最小必要采集、租户级严格隔离与数据可移植透明治理。',
            primaryLabel: '联系我们',
            primaryLink: signupLink,
          }),
          richTextBlock(
            'privacy-body-zh',
            makeRichText('数据处理与安全保护原则', [
              '各商户租户的数据在存储与访问层严格隔离；海外买家提交的询盘联系信息仅用于协助对应商户完成商业沟通与报价履约。',
              '买家站点默认采用无 Cookie 隐私统计方案，不在访客终端植入跨站追踪标识。',
            ]),
          ),
        ],
      },
    }),

    makeBilingualPage({
      id: OFFICIAL_PAGE_IDS.terms,
      type: 'TERMS',
      route: '/terms',
      en: {
        title: 'Platform Terms of Service and Acceptable Use',
        description: 'Commercial terms governing workspace subscriptions, prepaid wallet usage, fact accuracy responsibilities, and prohibited goods.',
        content: [
          heroBlock('terms-hero-en', {
            eyebrow: 'Legal & Governance',
            headline: 'Terms of Service',
            subheadline: 'Clear responsibilities for verified product claims, lawful trade, and workspace ownership.',
            primaryLabel: 'Return Home',
            primaryLink: homeLink,
          }),
          richTextBlock(
            'terms-body-en',
            makeRichText('Merchant Responsibilities and Service Scope', [
              'Merchants are responsible for ensuring that all human-confirmed facts, uploaded media assets, and commercial quotations accurately reflect lawful goods and authorized brand rights.',
              'Workspace owners retain full portability rights and may export or close their workspace following step-up verification.',
            ]),
          ),
        ],
      },
      zh: {
        title: '平台服务条款与合规使用规范',
        description: '明确工作台订阅服务、预付钱包结算规则、商户事实确认责任与合规经营边界。',
        content: [
          heroBlock('terms-hero-zh', {
            eyebrow: '法律与服务约定',
            headline: '服务条款',
            subheadline: '保障真实合规贸易，明确平台技术服务边界与商户数据所有权。',
            primaryLabel: '返回官网首页',
            primaryLink: homeLink,
          }),
          richTextBlock(
            'terms-body-zh',
            makeRichText('服务范围与合规承诺', [
              '商户应对其在事实账本中人工确认的技术规格、上传的资质文件及发出的商业报价真实性负责，严禁发布侵犯第三方权益或违反贸易法规的商品信息。',
              '租户所有者享有完整的数据导出与注销权利，经步进验证后可随时获取可移植归档数据包。',
            ]),
          ),
        ],
      },
    }),

    makeBilingualPage({
      id: OFFICIAL_PAGE_IDS.notFound,
      type: 'NOT_FOUND',
      route: '/404',
      en: {
        title: 'Page Not Found',
        description: 'The requested page could not be located on the official platform site.',
        noindex: true,
        content: [
          heroBlock('notfound-hero-en', {
            eyebrow: 'Navigation Notice',
            headline: 'We Could Not Find That Page',
            subheadline: 'Return to the platform homepage or browse documentation and onboarding guides.',
            primaryLabel: 'Back to Homepage',
            primaryLink: homeLink,
            secondaryLabel: 'Open Docs',
            secondaryLink: docsLink,
          }),
        ],
      },
      zh: {
        title: '未找到所请求的页面',
        description: '您访问的地址不存在或已调整，请返回官网首页或查阅帮助文档。',
        noindex: true,
        content: [
          heroBlock('notfound-hero-zh', {
            eyebrow: '访问提示',
            headline: '抱歉，未找到您访问的页面',
            subheadline: '您可以返回平台首页浏览核心功能，或直接前往帮助中心与注册入口。',
            primaryLabel: '返回官网首页',
            primaryLink: homeLink,
            secondaryLabel: '查看帮助文档',
            secondaryLink: docsLink,
          }),
        ],
      },
    }),
  ]

  return {
    settings,
    pages,
  }
}

export function compileAndVerifyOfficialSiteImpl(opts: { readonly tenantId: string; readonly today: string; readonly site: SiteSpec }): {
  readonly artifact: CompiledReleaseArtifact
  readonly performanceAuditEn: PerformanceBudgetAudit
  readonly performanceAuditZh: PerformanceBudgetAudit
  readonly qaPassed: boolean
} {
  const renderer = createStaticSiteRenderer()
  const theme = renderer.builtinThemes.find((t) => t.id === opts.site.settings.theme.id) ?? renderer.builtinThemes[0]
  if (!theme) {
    throw new Error('builtin theme registry is empty')
  }

  const artifact = renderer.compileStaticSiteRelease({
    tenantId: opts.tenantId,
    releaseId: 'official-platform-release-v1',
    baseUrl: OFFICIAL_SITE_BASE_URL,
    trustLevel: 'T2',
    servingState: 'NORMAL',
    today: opts.today,
    site: opts.site,
    theme,
    confirmedFacts: new Map(),
    assets: new Map(),
  })

  const performanceAuditEn = renderer.auditCompiledReleasePerformance(artifact, 'index.html')
  const performanceAuditZh = renderer.auditCompiledReleasePerformance(artifact, 'zh-CN/index.html')

  const qaReport = runSiteReleaseQa({
    profile: 'NORMAL',
    today: opts.today,
    site: { settings: opts.site.settings, pages: opts.site.pages },
    blockRegistry: renderer.fullBlockRegistry,
    knownIds: { themeIds: new Set(renderer.builtinThemes.map((t) => t.id)) },
    facts: new Map(),
    allowedDomains: OFFICIAL_ALLOWED_DOMAINS,
    acceptedLegalDocs: new Set(REQUIRED_LEGAL_DOCS),
    formDeliveryProbeOk: true,
  })

  const qaOk = qaReport.blockers.length === 0 && performanceAuditEn.withinBudget && performanceAuditZh.withinBudget

  return {
    artifact,
    performanceAuditEn,
    performanceAuditZh,
    qaPassed: qaOk,
  }
}
