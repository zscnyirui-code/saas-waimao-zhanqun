// C1 完整 40+ 区块注册表：无损复用 @platform/sitespec 的 16 个核心区块，并扩展至覆盖全部 9 个分组的外贸 B2B 区块目录。

import { type FactRecord, formatFactValue, isFactRef, isFactUsable, isRtl, isSiteLocale, SITE_LOCALES, type SiteLocale } from '@platform/core'
import {
  type BlockDefinition,
  type BlockRegistry,
  CORE_BLOCKS,
  createRegistry,
  defineBlock,
  embedSchema,
  factOnly,
  ICONS,
  idSchema,
  imageSchema,
  linkSchema,
  plainText,
  richTextSchema,
  safeUrl,
  slot,
  textOrFact,
} from '@platform/sitespec'
import { z } from 'zod'

const icon = z.enum(ICONS)
const button = z.strictObject({ label: plainText(40, 1), link: linkSchema })

// ---------------------------------------------------------------- 布局 (layout: +2)

export const Grid = defineBlock({
  type: 'Grid',
  version: 1,
  group: 'layout',
  label: { 'zh-CN': '网格容器', en: 'Grid' },
  props: z.strictObject({
    title: plainText(80).optional(),
    columns: z.union([z.literal(2), z.literal(3), z.literal(4)]),
    gap: z.enum(['sm', 'md', 'lg']),
    items: slot(),
  }),
  defaults: { columns: 3, gap: 'md', items: [] },
  slots: ['items'],
})

export const Divider = defineBlock({
  type: 'Divider',
  version: 1,
  group: 'layout',
  label: { 'zh-CN': '分隔线', en: 'Divider' },
  props: z.strictObject({
    style: z.enum(['solid', 'dashed', 'subtle']),
    spacing: z.enum(['sm', 'md', 'lg']),
    label: plainText(40).optional(),
  }),
  defaults: { style: 'solid', spacing: 'md' },
})

// ---------------------------------------------------------------- 导航 (navigation: +3)

export const Header = defineBlock({
  type: 'Header',
  version: 1,
  group: 'navigation',
  label: { 'zh-CN': '页头导航', en: 'Header' },
  props: z.strictObject({
    brandName: plainText(60, 1),
    sticky: z.boolean(),
    showLanguageSwitcher: z.boolean(),
    showSearch: z.boolean(),
    ctaLabel: plainText(30).optional(),
    ctaLink: linkSchema.optional(),
  }),
  defaults: { brandName: 'Manufacturer', sticky: true, showLanguageSwitcher: true, showSearch: false },
  variants: ['classic', 'centered', 'split', 'mega-menu', 'transparent', 'with-search'],
})

export const Footer = defineBlock({
  type: 'Footer',
  version: 1,
  group: 'navigation',
  label: { 'zh-CN': '页脚导航', en: 'Footer' },
  props: z.strictObject({
    companySummary: plainText(200).optional(),
    showSocial: z.boolean(),
    showLegalLinks: z.boolean(),
    showReportLink: z.boolean(),
  }),
  defaults: { showSocial: true, showLegalLinks: true, showReportLink: true },
  variants: ['columns', 'compact', 'centered'],
})

export const Breadcrumb = defineBlock({
  type: 'Breadcrumb',
  version: 1,
  group: 'navigation',
  label: { 'zh-CN': '面包屑导航', en: 'Breadcrumb' },
  props: z.strictObject({
    homeLabel: plainText(30, 1),
    items: z.array(z.strictObject({ label: plainText(60, 1), link: linkSchema.optional() })).max(8),
  }),
  defaults: { homeLabel: 'Home', items: [] },
})

// ---------------------------------------------------------------- 产品 (product: +6)

export const CategoryGrid = defineBlock({
  type: 'CategoryGrid',
  version: 1,
  group: 'product',
  label: { 'zh-CN': '分类网格', en: 'Category grid' },
  props: z.strictObject({
    title: plainText(80).optional(),
    columns: z.union([z.literal(2), z.literal(3), z.literal(4)]),
    items: z
      .array(
        z.strictObject({
          categoryId: idSchema,
          name: plainText(60, 1),
          summary: textOrFact(140).optional(),
          image: imageSchema.optional(),
        }),
      )
      .max(24),
  }),
  defaults: { columns: 3, items: [] },
  requires: ['products'],
  variants: ['tiles', 'icon-list', 'large', 'sidebar'],
})

export const ProductGallery = defineBlock({
  type: 'ProductGallery',
  version: 1,
  group: 'product',
  label: { 'zh-CN': '产品图集', en: 'Product gallery' },
  props: z.strictObject({
    title: plainText(80).optional(),
    layout: z.enum(['thumbnails', 'grid', 'carousel']),
    images: z.array(imageSchema).max(16),
  }),
  defaults: { layout: 'thumbnails', images: [] },
  requires: ['products'],
})

export const VariantSelector = defineBlock({
  type: 'VariantSelector',
  version: 1,
  group: 'product',
  label: { 'zh-CN': '变体选择', en: 'Variant selector' },
  props: z.strictObject({
    title: plainText(80).optional(),
    attributeLabel: plainText(40, 1),
    options: z
      .array(
        z.strictObject({
          code: plainText(40, 1),
          label: textOrFact(60, 1),
          skuRef: plainText(60).optional(),
        }),
      )
      .max(20),
    showInquiryAction: z.boolean(),
  }),
  defaults: { attributeLabel: 'Model Variant', options: [], showInquiryAction: true },
  requires: ['products'],
})

export const DownloadList = defineBlock({
  type: 'DownloadList',
  version: 1,
  group: 'product',
  label: { 'zh-CN': '下载列表', en: 'Download list' },
  props: z.strictObject({
    title: plainText(80, 1),
    items: z
      .array(
        z.strictObject({
          title: plainText(100, 1),
          fileType: z.enum(['PDF', 'IES', 'CAD', 'STEP', 'ZIP']),
          fileSizeLabel: plainText(30).optional(),
          link: linkSchema,
        }),
      )
      .max(30),
  }),
  defaults: { title: 'Datasheets & Certificates', items: [] },
  variants: ['list', 'cards', 'gated'],
})

export const RelatedProducts = defineBlock({
  type: 'RelatedProducts',
  version: 1,
  group: 'product',
  label: { 'zh-CN': '相关产品', en: 'Related products' },
  props: z.strictObject({
    title: plainText(80, 1),
    limit: z.number().int().min(1).max(12),
    productIds: z.array(idSchema).max(12),
  }),
  defaults: { title: 'Related Products', limit: 4, productIds: [] },
  requires: ['products'],
})

export const ComparisonTable = defineBlock({
  type: 'ComparisonTable',
  version: 2,
  group: 'product',
  label: { 'zh-CN': '产品对比表', en: 'Comparison table' },
  props: z.strictObject({
    title: plainText(80, 1),
    columns: z.array(plainText(60, 1)).min(1).max(6),
    rows: z
      .array(
        z.strictObject({
          feature: plainText(80, 1),
          values: z.array(textOrFact(80, 1)).min(1).max(6),
        }),
      )
      .max(30),
    highlightRecommended: z.boolean(),
    showUnitRow: z.boolean(),
  }),
  defaults: {
    title: 'Model Comparison',
    columns: ['Standard', 'Pro'],
    rows: [],
    highlightRecommended: false,
    showUnitRow: true,
  },
  requires: ['products'],
  variants: ['products', 'us-vs-others'],
  migrations: {
    1: (props) => ({
      ...props,
      highlightRecommended: typeof props.highlightRecommended === 'boolean' ? props.highlightRecommended : false,
      showUnitRow: typeof props.showUnitRow === 'boolean' ? props.showUnitRow : true,
    }),
  },
})

// ---------------------------------------------------------------- 信任 (trust: +5)

export const FactoryGallery = defineBlock({
  type: 'FactoryGallery',
  version: 1,
  group: 'trust',
  label: { 'zh-CN': '工厂图集', en: 'Factory gallery' },
  props: z.strictObject({
    title: plainText(80).optional(),
    layout: z.enum(['grid', 'carousel']),
    items: z
      .array(
        z.strictObject({
          image: imageSchema,
          caption: textOrFact(140).optional(),
        }),
      )
      .max(24),
  }),
  defaults: { layout: 'grid', items: [] },
  requires: ['factory_photos'],
  variants: ['grid', 'masonry', 'carousel', 'before-after'],
})

export const CompanyTimeline = defineBlock({
  type: 'CompanyTimeline',
  version: 1,
  group: 'trust',
  label: { 'zh-CN': '发展历程', en: 'Company timeline' },
  props: z.strictObject({
    title: plainText(80, 1),
    milestones: z
      .array(
        z.strictObject({
          year: plainText(12, 1),
          headline: plainText(80, 1),
          detail: textOrFact(200).optional(),
        }),
      )
      .max(20),
  }),
  defaults: { title: 'Company Milestones', milestones: [] },
})

export const CustomerLogos = defineBlock({
  type: 'CustomerLogos',
  version: 1,
  group: 'trust',
  label: { 'zh-CN': '客户标志', en: 'Customer logos' },
  props: z.strictObject({
    title: plainText(80).optional(),
    items: z
      .array(
        z.strictObject({
          partnerName: plainText(80, 1),
          logo: imageSchema,
          consentRef: plainText(80, 1),
        }),
      )
      .max(24),
  }),
  defaults: { items: [] },
  requires: ['customer_logo_consent'],
})

export const Testimonials = defineBlock({
  type: 'Testimonials',
  version: 1,
  group: 'trust',
  label: { 'zh-CN': '客户评价', en: 'Testimonials' },
  props: z.strictObject({
    title: plainText(80).optional(),
    items: z
      .array(
        z.strictObject({
          quote: plainText(400, 1),
          authorName: plainText(80, 1),
          company: plainText(100, 1),
          country: plainText(60).optional(),
          evidenceRef: plainText(80, 1),
        }),
      )
      .max(12),
  }),
  defaults: { items: [] },
  requires: ['testimonial_evidence'],
})

export const TradeShows = defineBlock({
  type: 'TradeShows',
  version: 1,
  group: 'trust',
  label: { 'zh-CN': '展会列表', en: 'Trade shows' },
  props: z.strictObject({
    title: plainText(80, 1),
    events: z
      .array(
        z.strictObject({
          name: plainText(100, 1),
          city: plainText(60, 1),
          dateRange: plainText(40, 1),
          boothNumber: plainText(40).optional(),
        }),
      )
      .max(20),
  }),
  defaults: { title: 'Upcoming Trade Shows', events: [] },
  variants: ['list', 'next-up'],
})

// ---------------------------------------------------------------- 转化 (conversion: +3)

export const ContactForm = defineBlock({
  type: 'ContactForm',
  version: 1,
  group: 'conversion',
  label: { 'zh-CN': '联系表单', en: 'Contact form' },
  props: z.strictObject({
    title: plainText(80, 1),
    intro: plainText(240).optional(),
    showPhone: z.boolean(),
    showSubject: z.boolean(),
    submitLabel: plainText(30, 1),
    consentText: plainText(400, 1),
  }),
  defaults: {
    title: 'Contact Us',
    showPhone: true,
    showSubject: true,
    submitLabel: 'Send Message',
    consentText: 'By submitting this form you agree that we process your contact details to respond.',
  },
  inquiryEntry: true,
})

export const WhatsAppButton = defineBlock({
  type: 'WhatsAppButton',
  version: 1,
  group: 'conversion',
  label: { 'zh-CN': 'WhatsApp 按钮', en: 'WhatsApp button' },
  props: z.strictObject({
    label: plainText(40, 1),
    prefillMessage: plainText(160).optional(),
    position: z.enum(['inline', 'floating']),
  }),
  defaults: { label: 'Chat on WhatsApp', position: 'inline' },
  inquiryEntry: true,
})

export const InquiryCart = defineBlock({
  type: 'InquiryCart',
  version: 1,
  group: 'conversion',
  label: { 'zh-CN': '询盘车', en: 'Inquiry cart' },
  props: z.strictObject({
    title: plainText(80, 1),
    emptyText: plainText(140, 1),
    submitLabel: plainText(30, 1),
    consentText: plainText(400, 1),
  }),
  defaults: {
    title: 'Inquiry List',
    emptyText: 'Add products to request a consolidated quotation.',
    submitLabel: 'Request Quote',
    consentText: 'By submitting your inquiry list you agree to our privacy policy.',
  },
  inquiryEntry: true,
  variants: ['drawer', 'page'],
})

// ---------------------------------------------------------------- 内容 (content: +5)

export const DataTable = defineBlock({
  type: 'DataTable',
  version: 1,
  group: 'content',
  label: { 'zh-CN': '数据表格', en: 'Data table' },
  props: z.strictObject({
    title: plainText(80).optional(),
    headers: z.array(plainText(60, 1)).min(1).max(8),
    rows: z.array(z.array(textOrFact(160)).min(1).max(8)).max(60),
    striped: z.boolean(),
  }),
  defaults: { headers: ['Item', 'Detail'], rows: [], striped: true },
})

export const Accordion = defineBlock({
  type: 'Accordion',
  version: 1,
  group: 'content',
  label: { 'zh-CN': '折叠面板', en: 'Accordion' },
  props: z.strictObject({
    title: plainText(80).optional(),
    allowMultiple: z.boolean(),
    items: z
      .array(
        z.strictObject({
          heading: plainText(120, 1),
          body: richTextSchema,
          defaultOpen: z.boolean().optional(),
        }),
      )
      .min(1)
      .max(30),
  }),
  defaults: {
    allowMultiple: false,
    items: [{ heading: 'Overview', body: { blocks: [{ type: 'p', children: [{ text: 'Details' }] }] } }],
  },
})

export const Tabs = defineBlock({
  type: 'Tabs',
  version: 1,
  group: 'content',
  label: { 'zh-CN': '选项卡', en: 'Tabs' },
  props: z.strictObject({
    title: plainText(80).optional(),
    items: z
      .array(
        z.strictObject({
          label: plainText(50, 1),
          content: richTextSchema,
        }),
      )
      .min(1)
      .max(10),
  }),
  defaults: {
    items: [{ label: 'Overview', content: { blocks: [{ type: 'p', children: [{ text: 'Tab content' }] }] } }],
  },
})

export const ArticleList = defineBlock({
  type: 'ArticleList',
  version: 1,
  group: 'content',
  label: { 'zh-CN': '文章列表', en: 'Article list' },
  props: z.strictObject({
    title: plainText(80, 1),
    columns: z.union([z.literal(2), z.literal(3)]),
    limit: z.number().int().min(1).max(24),
    showDate: z.boolean(),
  }),
  defaults: { title: 'Industry Insights', columns: 3, limit: 6, showDate: true },
  variants: ['card-grid', 'featured', 'list', 'article'],
})

export const ArticleBody = defineBlock({
  type: 'ArticleBody',
  version: 1,
  group: 'content',
  label: { 'zh-CN': '文章正文', en: 'Article body' },
  props: z.strictObject({
    headline: plainText(120, 1),
    publishedDate: plainText(30).optional(),
    author: plainText(80).optional(),
    coverImage: imageSchema.optional(),
    content: richTextSchema,
  }),
  defaults: {
    headline: 'Technical Guide',
    content: { blocks: [{ type: 'p', children: [{ text: 'Article body' }] }] },
  },
})

// ---------------------------------------------------------------- 公司 (company: +4)

export const AboutStory = defineBlock({
  type: 'AboutStory',
  version: 1,
  group: 'company',
  label: { 'zh-CN': '关于我们', en: 'About story' },
  props: z.strictObject({
    title: plainText(80, 1),
    summary: textOrFact(400, 1),
    story: richTextSchema,
    image: imageSchema.optional(),
  }),
  defaults: {
    title: 'About Our Factory',
    summary: 'Dedicated OEM and ODM manufacturer serving global B2B partners.',
    story: { blocks: [{ type: 'p', children: [{ text: 'Company overview' }] }] },
  },
})

export const TeamGrid = defineBlock({
  type: 'TeamGrid',
  version: 1,
  group: 'company',
  label: { 'zh-CN': '团队介绍', en: 'Team grid' },
  props: z.strictObject({
    title: plainText(80, 1),
    members: z
      .array(
        z.strictObject({
          name: plainText(60, 1),
          role: plainText(80, 1),
          bio: plainText(200).optional(),
          photo: imageSchema.optional(),
        }),
      )
      .max(24),
  }),
  defaults: { title: 'Engineering & Sales Team', members: [] },
  variants: ['grid', 'sales-contacts', 'leader-quote'],
})

export const StaticMap = defineBlock({
  type: 'StaticMap',
  version: 1,
  group: 'company',
  label: { 'zh-CN': '静态位置图', en: 'Static map' },
  props: z.strictObject({
    title: plainText(80, 1),
    address: textOrFact(240, 1),
    mapImage: imageSchema.optional(),
    directionsLabel: plainText(60).optional(),
    directionsUrl: safeUrl.optional(),
  }),
  defaults: { title: 'Factory Location', address: 'Industrial Park' },
  variants: ['map-card', 'offices'],
})

export const OemProcess = defineBlock({
  type: 'OemProcess',
  version: 2,
  group: 'company',
  label: { 'zh-CN': '贴牌定制流程', en: 'OEM process' },
  props: z.strictObject({
    title: plainText(80, 1),
    layoutStyle: z.enum(['horizontal', 'vertical']),
    showLeadTime: z.boolean(),
    steps: z
      .array(
        z.strictObject({
          stepNumber: z.number().int().min(1).max(20),
          title: plainText(80, 1),
          description: textOrFact(200, 1),
          leadTime: textOrFact(60).optional(),
        }),
      )
      .min(1)
      .max(10),
  }),
  defaults: {
    title: 'OEM & ODM Process',
    layoutStyle: 'horizontal',
    showLeadTime: true,
    steps: [
      {
        stepNumber: 1,
        title: 'Specification Review',
        description: 'Confirm electrical, optical, and compliance requirements.',
      },
    ],
  },
  variants: ['numbered', 'vertical', 'cards', 'arrows'],
  migrations: {
    1: (props) => ({
      ...props,
      layoutStyle: props.layoutStyle === 'vertical' ? 'vertical' : 'horizontal',
      showLeadTime: typeof props.showLeadTime === 'boolean' ? props.showLeadTime : true,
    }),
  },
})

// ---------------------------------------------------------------- 合规 (compliance: +3)

export const CookieNotice = defineBlock({
  type: 'CookieNotice',
  version: 1,
  group: 'compliance',
  label: { 'zh-CN': 'Cookie 提示条', en: 'Cookie notice' },
  props: z.strictObject({
    message: plainText(300, 1),
    acceptLabel: plainText(30, 1),
    rejectLabel: plainText(30, 1),
    policyPageId: idSchema.optional(),
  }),
  defaults: {
    message: 'We use essential cookies and only load analytics after your consent.',
    acceptLabel: 'Accept',
    rejectLabel: 'Decline',
  },
})

export const AiDisclosureBadge = defineBlock({
  type: 'AiDisclosureBadge',
  version: 1,
  group: 'compliance',
  label: { 'zh-CN': 'AI 内容标注', en: 'AI disclosure badge' },
  props: z.strictObject({
    label: plainText(80, 1),
    scope: z.enum(['image', 'chat', 'content']),
    note: plainText(200).optional(),
  }),
  defaults: {
    label: 'AI-assisted visual / content disclosure',
    scope: 'content',
  },
})

export const LegalDocument = defineBlock({
  type: 'LegalDocument',
  version: 1,
  group: 'compliance',
  label: { 'zh-CN': '法律声明文档', en: 'Legal document' },
  props: z.strictObject({
    title: plainText(100, 1),
    effectiveDate: plainText(30).optional(),
    templateDisclaimer: plainText(240, 1),
    body: richTextSchema,
  }),
  defaults: {
    title: 'Legal Notice',
    templateDisclaimer: 'This document is generated from a standard business template and does not constitute formal legal advice.',
    body: { blocks: [{ type: 'p', children: [{ text: 'Legal terms' }] }] },
  },
})

// ---------------------------------------------------------------- C1-BLK2 第一批新增区块

const httpsUrl = safeUrl.refine((u) => u.startsWith('https://'), 'only https links are allowed')
const SOCIAL_NETWORKS = ['linkedin', 'facebook', 'instagram', 'x', 'youtube', 'tiktok', 'pinterest'] as const
const socialNetwork = z.enum(SOCIAL_NETWORKS)

export const Announcement = defineBlock({
  type: 'Announcement',
  version: 1,
  group: 'navigation',
  label: { 'zh-CN': '公告条', en: 'Announcement bar' },
  props: z.strictObject({
    text: plainText(140, 1),
    link: linkSchema.optional(),
    linkLabel: plainText(30).optional(),
    tone: z.enum(['info', 'promo', 'notice']),
  }),
  defaults: { text: 'Free samples available this month', tone: 'info' },
  variants: ['bar', 'centered', 'split'],
})

export const PageHeader = defineBlock({
  type: 'PageHeader',
  version: 1,
  group: 'hero',
  label: { 'zh-CN': '页面标题区', en: 'Page header' },
  props: z.strictObject({
    title: plainText(90, 1),
    intro: plainText(240).optional(),
    image: imageSchema.optional(),
    showBreadcrumb: z.boolean(),
  }),
  defaults: { title: 'Page title', showBreadcrumb: true },
  variants: ['simple', 'banded', 'image'],
})

export const SocialFollow = defineBlock({
  type: 'SocialFollow',
  version: 1,
  group: 'conversion',
  label: { 'zh-CN': '社媒关注条', en: 'Social follow' },
  props: z.strictObject({
    title: plainText(80).optional(),
    profiles: z
      .array(z.strictObject({ network: socialNetwork, url: httpsUrl }))
      .min(1)
      .max(10),
  }),
  defaults: { profiles: [{ network: 'linkedin', url: 'https://www.linkedin.com/' }] },
  variants: ['bar', 'icons', 'cards'],
})

export const SocialFeed = defineBlock({
  type: 'SocialFeed',
  version: 1,
  group: 'content',
  label: { 'zh-CN': '社媒内容卡片', en: 'Social feed' },
  props: z.strictObject({
    title: plainText(80).optional(),
    posts: z
      .array(z.strictObject({ network: socialNetwork, url: httpsUrl, caption: plainText(200, 1), cover: imageSchema.optional() }))
      .min(1)
      .max(12),
  }),
  defaults: { posts: [{ network: 'instagram', url: 'https://www.instagram.com/', caption: 'Latest from our factory' }] },
  variants: ['grid', 'carousel'],
})

export const ShareBar = defineBlock({
  type: 'ShareBar',
  version: 1,
  group: 'content',
  label: { 'zh-CN': '分享条', en: 'Share bar' },
  props: z.strictObject({
    label: plainText(40).optional(),
    networks: z
      .array(z.enum(['linkedin', 'facebook', 'x', 'whatsapp', 'email']))
      .min(1)
      .max(5)
      .refine((a) => new Set(a).size === a.length, 'networks must not repeat'),
  }),
  defaults: { networks: ['linkedin', 'facebook', 'x'] },
})

export const Subscribe = defineBlock({
  type: 'Subscribe',
  version: 1,
  group: 'conversion',
  label: { 'zh-CN': '营销订阅', en: 'Subscribe' },
  props: z.strictObject({
    title: plainText(80, 1),
    intro: plainText(240).optional(),
    buttonLabel: plainText(30, 1),
    consentText: plainText(400, 1),
    successMessage: plainText(200, 1),
  }),
  defaults: {
    title: 'Get product news',
    buttonLabel: 'Subscribe',
    consentText: 'I agree to receive marketing emails. I can unsubscribe at any time.',
    successMessage: 'Thanks for subscribing.',
  },
  variants: ['band', 'card', 'inline'],
})

export const Pricing = defineBlock({
  type: 'Pricing',
  version: 1,
  group: 'product',
  label: { 'zh-CN': '价格与合作', en: 'Pricing' },
  props: z.strictObject({
    title: plainText(80).optional(),
    note: plainText(200).optional(),
    plan: z.discriminatedUnion('kind', [
      z.strictObject({
        kind: z.literal('ladder'),
        rows: z
          .array(z.strictObject({ quantityLabel: plainText(40, 1), price: factOnly }))
          .min(1)
          .max(8),
      }),
      z.strictObject({
        kind: z.literal('tiers'),
        tiers: z
          .array(
            z.strictObject({
              name: plainText(40, 1),
              features: z.array(plainText(80, 1)).max(8),
              price: factOnly.optional(),
              action: button.optional(),
            }),
          )
          .min(1)
          .max(4),
      }),
      z.strictObject({ kind: z.literal('sample'), description: plainText(200, 1), price: factOnly, action: button }),
    ]),
  }),
  defaults: { plan: { kind: 'tiers', tiers: [{ name: 'Standard', features: [] }] } },
  variants: ['cards', 'table'],
})

export const CaseStudies = defineBlock({
  type: 'CaseStudies',
  version: 1,
  group: 'trust',
  label: { 'zh-CN': '客户案例', en: 'Case studies' },
  props: z.strictObject({
    title: plainText(80).optional(),
    items: z
      .array(
        z.strictObject({
          title: plainText(90, 1),
          customer: plainText(80).optional(),
          summary: plainText(300, 1),
          image: imageSchema.optional(),
          results: z.array(z.strictObject({ label: plainText(40, 1), value: factOnly })).max(4),
          link: linkSchema.optional(),
        }),
      )
      .min(1)
      .max(12),
  }),
  defaults: { items: [{ title: 'Case title', summary: 'Case summary', results: [] }] },
  variants: ['cards', 'alternating', 'featured'],
  requires: ['testimonial_evidence'],
})

export const UtilityMessage = defineBlock({
  type: 'UtilityMessage',
  version: 1,
  group: 'content',
  label: { 'zh-CN': '功能页提示', en: 'Utility message' },
  props: z.strictObject({
    kind: z.enum(['not-found', 'search-results', 'thank-you']),
    title: plainText(90, 1),
    text: plainText(300).optional(),
    actions: z.array(button).max(3),
  }),
  defaults: { kind: 'not-found', title: 'Page not found', actions: [] },
})

// ---------------------------------------------------------------- C1-BLK2 第二轮新增区块（Figma 96:266 第二排）

export const Purchase = defineBlock({
  type: 'Purchase',
  version: 1,
  group: 'product',
  label: { 'zh-CN': '样品与交易', en: 'Purchase' },
  props: z.strictObject({
    title: plainText(90, 1),
    subtitle: plainText(160).optional(),
    sku: plainText(40).optional(),
    priceSummary: textOrFact(80).optional(),
    moq: textOrFact(60).optional(),
    leadTime: textOrFact(80).optional(),
    options: z.array(z.strictObject({ label: plainText(40, 1), values: z.array(plainText(40, 1)).min(1).max(12) })).max(6),
    terms: z.array(z.strictObject({ title: plainText(50, 1), detail: textOrFact(180, 1) })).max(8),
    steps: z.array(z.strictObject({ label: plainText(50, 1), status: z.enum(['done', 'current', 'upcoming']), meta: plainText(60).optional() })).max(8),
    paymentMethods: z.array(plainText(40, 1)).max(8),
    hostedCheckoutUrl: httpsUrl.optional(),
    paymentSafetyNote: plainText(240).optional(),
    primaryAction: button.optional(),
    secondaryAction: button.optional(),
    image: imageSchema.optional(),
  }),
  defaults: {
    title: 'Sample & Trade Order',
    options: [],
    terms: [],
    steps: [],
    paymentMethods: ['PayPal', 'T/T Bank transfer'],
    paymentSafetyNote: 'Hosted secure checkout only. This site never handles card numbers.',
  },
  variants: ['buy-box', 'sample-checkout', 'sticky-bar', 'quick-view', 'order-tracking', 'trade-terms'],
})

export const Consult = defineBlock({
  type: 'Consult',
  version: 1,
  group: 'conversion',
  label: { 'zh-CN': '咨询与预约', en: 'Consult' },
  props: z.strictObject({
    title: plainText(90, 1),
    intro: plainText(240).optional(),
    submitLabel: plainText(40, 1),
    consentText: plainText(400, 1),
    successMessage: plainText(200, 1),
    responseNote: plainText(160).optional(),
    channels: z.array(z.strictObject({ kind: z.enum(['whatsapp', 'email', 'phone', 'video']), label: plainText(40, 1), href: safeUrl })).max(6),
    salesReps: z
      .array(
        z.strictObject({
          name: plainText(60, 1),
          region: plainText(60, 1),
          languages: plainText(80, 1),
          hours: plainText(60, 1),
          contactUrl: safeUrl.optional(),
          photo: imageSchema.optional(),
        }),
      )
      .max(8),
    slots: z.array(plainText(40, 1)).max(12),
    wizardSteps: z.array(plainText(40, 1)).max(5),
  }),
  defaults: {
    title: 'Talk to an Engineer',
    submitLabel: 'Send Request',
    consentText: 'By submitting this form you agree that we process your contact details to respond.',
    successMessage: 'Thank you. Our regional specialist will reply within one business day.',
    channels: [],
    salesReps: [],
    slots: [],
    wizardSteps: ['Products', 'Specs & files', 'Contact'],
  },
  inquiryEntry: true,
  variants: ['modal', 'book-a-call', 'rfq-wizard', 'contact-dock', 'callback', 'regional-sales', 'sample-request'],
})

export const Catalog = defineBlock({
  type: 'Catalog',
  version: 1,
  group: 'product',
  label: { 'zh-CN': '目录与筛选', en: 'Catalog' },
  props: z.strictObject({
    title: plainText(90).optional(),
    totalCount: z.number().int().min(0).max(100000).optional(),
    query: plainText(80).optional(),
    filterGroups: z
      .array(
        z.strictObject({
          name: plainText(50, 1),
          key: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
          options: z.array(plainText(50, 1)).min(1).max(20),
        }),
      )
      .max(10),
    items: z
      .array(
        z.strictObject({
          id: idSchema,
          name: plainText(90, 1),
          specSummary: textOrFact(140).optional(),
          priceHint: textOrFact(60).optional(),
          moq: textOrFact(40).optional(),
          image: imageSchema.optional(),
          link: linkSchema.optional(),
        }),
      )
      .max(48),
    reviews: z
      .array(
        z.strictObject({
          authorName: plainText(80, 1),
          company: plainText(100, 1),
          rating: z.number().int().min(1).max(5),
          quote: plainText(400, 1),
          evidenceRef: plainText(80, 1),
        }),
      )
      .max(20),
    currentPage: z.number().int().min(1).max(1000).optional(),
    totalPages: z.number().int().min(1).max(1000).optional(),
    suggestions: z.array(plainText(50, 1)).max(8),
    emptyAction: button.optional(),
  }),
  defaults: {
    filterGroups: [],
    items: [],
    reviews: [],
    suggestions: [],
  },
  requires: ['products'],
  variants: ['filter-sidebar', 'list-view', 'pagination', 'no-results', 'buyer-reviews', 'compare-tray'],
})

export const GlobalTrade = defineBlock({
  type: 'GlobalTrade',
  version: 1,
  group: 'company',
  label: { 'zh-CN': '外贸能力与保障', en: 'Global trade' },
  props: z.strictObject({
    title: plainText(90, 1),
    intro: plainText(240).optional(),
    regions: z.array(plainText(60, 1)).max(30),
    checkpoints: z.array(z.strictObject({ title: plainText(60, 1), detail: textOrFact(200, 1) })).max(12),
    configOptions: z.array(z.strictObject({ label: plainText(50, 1), choices: z.array(plainText(50, 1)).min(1).max(10) })).max(8),
    certificates: z
      .array(
        z.strictObject({
          name: plainText(60, 1),
          issuer: plainText(80, 1),
          number: factOnly,
          verifyUrl: httpsUrl,
        }),
      )
      .max(24),
    image: imageSchema.optional(),
    video: embedSchema.optional(),
    videoPoster: imageSchema.optional(),
    action: button.optional(),
    consentText: plainText(400).optional(),
  }),
  defaults: {
    title: 'Global Trade Capabilities',
    regions: [],
    checkpoints: [],
    configOptions: [],
    certificates: [],
  },
  variants: [
    'export-map',
    'distributor-program',
    'oem-configurator',
    'quality-control',
    'packaging-shipping',
    'factory-tour',
    'warranty-support',
    'certificate-verify',
  ],
})

export const OverlayPanel = defineBlock({
  type: 'OverlayPanel',
  version: 1,
  group: 'content',
  label: { 'zh-CN': '站点浮层组件', en: 'Overlay panel' },
  props: z.strictObject({
    title: plainText(90, 1),
    triggerLabel: plainText(40, 1),
    description: plainText(240).optional(),
    closeLabel: plainText(30, 1),
    items: z
      .array(
        z.strictObject({
          label: plainText(80, 1),
          link: linkSchema.optional(),
          image: imageSchema.optional(),
          caption: plainText(160).optional(),
          tone: z.enum(['info', 'success', 'error']).optional(),
        }),
      )
      .max(16),
    video: embedSchema.optional(),
    videoPoster: imageSchema.optional(),
    subscribeConsentText: plainText(400).optional(),
    subscribeButtonLabel: plainText(30).optional(),
    currencies: z.array(plainText(12, 1)).max(12),
  }),
  defaults: {
    title: 'Quick Panel',
    triggerLabel: 'Open',
    closeLabel: 'Close',
    items: [],
    currencies: ['USD', 'EUR'],
  },
  variants: ['mobile-menu', 'search', 'lightbox', 'video-modal', 'subscribe-popup', 'language-currency', 'toasts'],
})

export const Showcase = defineBlock({
  type: 'Showcase',
  version: 1,
  group: 'trust',
  label: { 'zh-CN': '品牌展示与对比', en: 'Showcase' },
  props: z.strictObject({
    title: plainText(90).optional(),
    intro: plainText(240).optional(),
    logos: z.array(z.strictObject({ name: plainText(60, 1), image: imageSchema.optional() })).max(24),
    beforeImage: imageSchema.optional(),
    afterImage: imageSchema.optional(),
    beforeLabel: plainText(40).optional(),
    afterLabel: plainText(40).optional(),
    eventDateIso: plainText(32).optional(),
    eventLocation: plainText(100).optional(),
    awards: z.array(z.strictObject({ year: plainText(12, 1), title: plainText(80, 1), issuer: plainText(80, 1) })).max(16),
    tabs: z.array(z.strictObject({ label: plainText(50, 1), heading: plainText(90, 1), bullets: z.array(plainText(120, 1)).max(6) })).max(8),
    quote: plainText(400).optional(),
    author: plainText(80).optional(),
    video: embedSchema.optional(),
    videoPoster: imageSchema.optional(),
    action: button.optional(),
  }),
  defaults: {
    logos: [],
    awards: [],
    tabs: [],
  },
  variants: ['logo-marquee', 'before-after', 'event-countdown', 'press-awards', 'tabs', 'video-testimonial'],
})

export const ChatLauncher = defineBlock({
  type: 'ChatLauncher',
  version: 1,
  group: 'conversion',
  label: { 'zh-CN': '站内 AI 客服', en: 'AI Chat Launcher' },
  props: z.strictObject({
    title: plainText(80).optional(),
    intro: plainText(240).optional(),
    buttonLabel: plainText(40).optional(),
    welcomeMessage: plainText(240).optional(),
    publishedFactsSummary: z.array(plainText(200, 1)).max(20).optional(),
    position: z.enum(['floating', 'inline']).optional(),
  }),
  defaults: {
    position: 'floating',
  },
  inquiryEntry: true,
  variants: ['launchers', 'floating', 'inline-card'],
})

export const TRADE_DETAILS_BLOCK_SLUG = 'trade-details' as const

export const TRADE_DETAILS_FIELD_KEYS = ['moq', 'leadTime', 'paymentTerms', 'incoterms', 'samplePolicy'] as const
export type TradeDetailsFieldKey = (typeof TRADE_DETAILS_FIELD_KEYS)[number]

export interface TradeDetailsEntry {
  readonly key: TradeDetailsFieldKey
  readonly label: string
  readonly value: string
}

export interface CompileTradeDetailsInput {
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

export interface RenderTradeDetailsOptions {
  readonly id?: string
  readonly title?: string
  readonly intro?: string
  readonly variant?: 'cards' | 'table' | string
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
  readonly tradeDetails?: CompileTradeDetailsInput | null
  readonly confirmedFacts?: ReadonlyMap<string, FactRecord>
}

export type TradeDetailsLocaleCopy = Readonly<{
  heading: string
  moq: string
  leadTime: string
  paymentTerms: string
  incoterms: string
  samplePolicy: string
}>

export const TRADE_DETAILS_LABELS: Readonly<Record<SiteLocale, TradeDetailsLocaleCopy>> = Object.freeze({
  en: Object.freeze({
    heading: 'Trade & Commercial Terms',
    moq: 'Minimum Order Quantity (MOQ)',
    leadTime: 'Lead Time',
    paymentTerms: 'Payment Terms',
    incoterms: 'Incoterms & Ports',
    samplePolicy: 'Sample Policy',
  }),
  'zh-CN': Object.freeze({
    heading: '贸易与交易条款',
    moq: '最小起订量 (MOQ)',
    leadTime: '交期',
    paymentTerms: '付款方式',
    incoterms: '国际贸易术语 (Incoterms)',
    samplePolicy: '样品政策',
  }),
  'zh-TW': Object.freeze({
    heading: '貿易與交易條款',
    moq: '最小起訂量 (MOQ)',
    leadTime: '交期',
    paymentTerms: '付款方式',
    incoterms: '國際貿易術語 (Incoterms)',
    samplePolicy: '樣品政策',
  }),
  ar: Object.freeze({
    heading: 'شروط التجارة والتوريد',
    moq: 'الحد الأدنى لكمية الطلب (MOQ)',
    leadTime: 'مدة التسليم',
    paymentTerms: 'شروط الدفع',
    incoterms: 'شروط التجارة الدولية (Incoterms)',
    samplePolicy: 'سياسة العينات',
  }),
  es: Object.freeze({
    heading: 'Condiciones Comerciales',
    moq: 'Cantidad mínima de pedido (MOQ)',
    leadTime: 'Plazo de entrega',
    paymentTerms: 'Condiciones de pago',
    incoterms: 'Incoterms y puertos',
    samplePolicy: 'Política de muestras',
  }),
  de: Object.freeze({
    heading: 'Handels- und Lieferbedingungen',
    moq: 'Mindestbestellmenge (MOQ)',
    leadTime: 'Lieferzeit',
    paymentTerms: 'Zahlungsbedingungen',
    incoterms: 'Incoterms & Häfen',
    samplePolicy: 'Musterpolitik',
  }),
  fr: Object.freeze({
    heading: 'Conditions Commerciales',
    moq: 'Quantité minimale de commande (MOQ)',
    leadTime: 'Délai de livraison',
    paymentTerms: 'Conditions de paiement',
    incoterms: 'Incoterms et ports',
    samplePolicy: 'Politique d’échantillons',
  }),
  pt: Object.freeze({
    heading: 'Condições Comerciais',
    moq: 'Quantidade mínima de pedido (MOQ)',
    leadTime: 'Prazo de entrega',
    paymentTerms: 'Condições de pagamento',
    incoterms: 'Incoterms e portos',
    samplePolicy: 'Política de amostras',
  }),
  ru: Object.freeze({
    heading: 'Торговые условия',
    moq: 'Минимальный объем заказа (MOQ)',
    leadTime: 'Срок поставки',
    paymentTerms: 'Условия оплаты',
    incoterms: 'Инкотермс и порты',
    samplePolicy: 'Политика образцов',
  }),
  ja: Object.freeze({
    heading: '取引・貿易条件',
    moq: '最小注文数量 (MOQ)',
    leadTime: '納期・リードタイム',
    paymentTerms: '支払条件',
    incoterms: 'インコタームズ・積出港',
    samplePolicy: 'サンプルポリシー',
  }),
  vi: Object.freeze({
    heading: 'Điều khoản thương mại',
    moq: 'Số lượng đặt hàng tối thiểu (MOQ)',
    leadTime: 'Thời gian giao hàng',
    paymentTerms: 'Phương thức thanh toán',
    incoterms: 'Điều kiện Incoterms & cảng',
    samplePolicy: 'Chính sách mẫu thử',
  }),
  id: Object.freeze({
    heading: 'Ketentuan Perdagangan',
    moq: 'Jumlah Pesanan Minimum (MOQ)',
    leadTime: 'Waktu Pengerjaan',
    paymentTerms: 'Ketentuan Pembayaran',
    incoterms: 'Incoterms & Pelabuhan',
    samplePolicy: 'Kebijakan Sampel',
  }),
  ms: Object.freeze({
    heading: 'Syarat Perdagangan',
    moq: 'Kuantiti Pesanan Minimum (MOQ)',
    leadTime: 'Masa Penghantaran',
    paymentTerms: 'Syarat Pembayaran',
    incoterms: 'Incoterms & Pelabuhan',
    samplePolicy: 'Polisi Sampel',
  }),
  th: Object.freeze({
    heading: 'เงื่อนไขการค้าและการจัดส่ง',
    moq: 'ปริมาณการสั่งซื้อขั้นต่ำ (MOQ)',
    leadTime: 'ระยะเวลาจัดส่ง',
    paymentTerms: 'เงื่อนไขการชำระเงิน',
    incoterms: 'เงื่อนไข Incoterms และท่าเรือ',
    samplePolicy: 'นโยบายตัวอย่างสินค้า',
  }),
  ko: Object.freeze({
    heading: '무역 및 거래 조건',
    moq: '최소 주문 수량 (MOQ)',
    leadTime: '납기 (리드타임)',
    paymentTerms: '결제 조건',
    incoterms: '인코텀즈 (Incoterms)',
    samplePolicy: '샘플 정책',
  }),
})

/**
 * Site/Trade Details 145:1929 样式规则：
 * - 100% 采用 CSS 逻辑属性（margin-inline / padding-inline / border-inline-start / border-block-end / text-align: start）
 * - 遵循 Tokens v2 var(--buyer-*) 与站点主题 CSS 变量链，零硬编码色值，原生兼容阿拉伯语 dir="rtl" 与 390px 窄屏
 */
export const TRADE_DETAILS_CSS: readonly string[] = Object.freeze([
  `.block-trade-details { padding-block: var(--buyer-section-pad, var(--section-pad)); color: var(--buyer-text, var(--bt-text, var(--color-text))); text-align: start; }`,
  `.block-trade-details .trade-details-header { margin-block: 0 1.25rem; margin-inline: 0; }`,
  `.block-trade-details .trade-details-intro { margin-block: 0.35rem 0; margin-inline: 0; color: var(--buyer-text-muted, var(--bt-text-muted, var(--color-text-muted))); max-inline-size: 48rem; }`,
  `.block-trade-details .trade-details-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); gap: 1rem; margin-block: 0; margin-inline: 0; padding-block: 0; padding-inline: 0; }`,
  `.block-trade-details .trade-details-item { min-inline-size: 0; padding-block: 1rem; padding-inline: 1.125rem; border: 1px solid var(--buyer-border, var(--bt-border, var(--color-border))); border-inline-start: 3px solid var(--buyer-primary, var(--bt-primary, var(--color-primary))); border-radius: var(--buyer-radius-md, var(--bt-radius-md, var(--radius-md))); background: var(--buyer-surface, var(--bt-surface, var(--color-surface))); box-shadow: var(--buyer-shadow-card, var(--shadow-card)); text-align: start; }`,
  `.block-trade-details .trade-details-term { margin-block: 0 0.35rem; margin-inline: 0; font-size: 0.85rem; font-weight: 600; color: var(--buyer-text-muted, var(--bt-text-muted, var(--color-text-muted))); text-align: start; }`,
  `.block-trade-details .trade-details-value { margin-block: 0; margin-inline: 0; font-size: 1rem; font-weight: 600; color: var(--buyer-text, var(--bt-text, var(--color-text))); overflow-wrap: anywhere; unicode-bidi: isolate; text-align: start; }`,
  `.block-trade-details.trade-details-table .trade-details-list { grid-template-columns: minmax(0, 1fr); gap: 0; border: 1px solid var(--buyer-border, var(--bt-border, var(--color-border))); border-radius: var(--buyer-radius-md, var(--bt-radius-md, var(--radius-md))); background: var(--buyer-surface, var(--bt-surface, var(--color-surface))); overflow: clip; }`,
  `.block-trade-details.trade-details-table .trade-details-item { display: grid; grid-template-columns: minmax(0, 14rem) minmax(0, 1fr); gap: 0.5rem 1.25rem; align-items: baseline; border: 0; border-inline-start: 3px solid var(--buyer-primary, var(--bt-primary, var(--color-primary))); border-radius: 0; box-shadow: none; }`,
  `.block-trade-details.trade-details-table .trade-details-item:not(:last-child) { border-block-end: 1px solid var(--buyer-border, var(--bt-border, var(--color-border))); }`,
  `@media (max-width: 47.99rem) { .block-trade-details.trade-details-table .trade-details-item { grid-template-columns: minmax(0, 1fr); } }`,
])

// biome-ignore lint/suspicious/noControlCharactersInRegex: 净化控制字符与 Unicode Bidi 覆盖控制符防伪造
const UNSAFE_TEXT_CTRL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g

function sanitizeTradePlainText(raw: string): string {
  return raw
    .replace(UNSAFE_TEXT_CTRL_RE, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function escapeTradeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

function escapeStaticTermHtml(label: string): string {
  return label
    .replace(/&(?=[#a-zA-Z0-9])/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function resolveTradeDetailsLocale(rawLocale: SiteLocale | string | undefined, defaultLocale?: SiteLocale): SiteLocale {
  const fallback: SiteLocale = defaultLocale && isSiteLocale(defaultLocale) ? defaultLocale : 'en'
  if (typeof rawLocale !== 'string') return fallback
  const trimmed = rawLocale.trim()
  if (!trimmed) return fallback
  if (isSiteLocale(trimmed)) return trimmed

  const lower = trimmed.toLowerCase()
  for (const candidate of SITE_LOCALES) {
    if (candidate.toLowerCase() === lower) return candidate
  }
  if (/^zh-(?:tw|hk|mo|hant)(?:-|$)/i.test(trimmed)) return 'zh-TW'
  if (/^zh(?:-|$)/i.test(trimmed)) return 'zh-CN'

  const base = lower.split('-')[0] ?? ''
  for (const candidate of SITE_LOCALES) {
    if (candidate.toLowerCase() === base) return candidate
  }
  return fallback
}

function isTradeDetailsRtlLocale(rawLocale: SiteLocale | string | undefined, resolvedLocale: SiteLocale): boolean {
  if (isRtl(resolvedLocale)) return true
  if (typeof rawLocale === 'string' && /^(?:ar|he|fa|ur)(?:-|$)/i.test(rawLocale.trim())) return true
  return false
}

function listSeparatorForLocale(locale: SiteLocale): string {
  if (locale === 'zh-CN' || locale === 'zh-TW' || locale === 'ja') return '、'
  if (locale === 'ar') return '، '
  return ', '
}

const TRADE_FACT_KEYS: Readonly<Record<'moq' | 'leadTime' | 'paymentTerms' | 'incoterms' | 'ports' | 'samplePolicy', ReadonlySet<string>>> = {
  moq: new Set(['moq', 'company_moq', 'min_order_quantity', 'minimum_order_quantity']),
  leadTime: new Set(['lead_time', 'company_lead_time', 'delivery_lead_time']),
  paymentTerms: new Set(['payment_terms', 'payment_methods', 'company_payment_terms', 'company_payment_methods']),
  incoterms: new Set(['company_incoterms', 'incoterms', 'trade_incoterms']),
  ports: new Set(['company_ports', 'ports', 'loading_ports', 'port_of_loading']),
  samplePolicy: new Set(['sample_policy', 'company_sample_policy']),
}

const PROFILE_SUBJECT_PRIORITY: Readonly<Record<string, number>> = {
  COMPANY: 0,
  BRAND: 1,
  FACTORY: 2,
}

function normalizeFactAttrKey(rawKey: string): string {
  return rawKey.trim().toLowerCase().replace(/-/g, '_')
}

export function isTradeDetailsFactAttributeKey(rawKey: string): boolean {
  const norm = normalizeFactAttrKey(rawKey)
  for (const keySet of Object.values(TRADE_FACT_KEYS)) {
    if (keySet.has(norm)) return true
  }
  return false
}

function isFactRecordUsableNow(fact: FactRecord, today?: string): boolean {
  if (fact.status !== 'CONFIRMED') return false
  if (typeof today === 'string' && today.trim().length > 0) {
    return isFactUsable({ status: fact.status, valid_until: fact.validUntil }, today)
  }
  return fact.validUntil === null
}

function findFactById(facts: ReadonlyMap<string, FactRecord> | undefined, factId: string): FactRecord | undefined {
  if (!facts) return undefined
  const direct = facts.get(factId) ?? facts.get(factId.toLowerCase())
  if (direct) return direct
  const target = factId.toLowerCase()
  for (const [k, rec] of facts.entries()) {
    if (k.toLowerCase() === target || rec.id.toLowerCase() === target) return rec
  }
  return undefined
}

function resolveExplicitOrProfileValue(
  raw: unknown,
  locale: SiteLocale,
  facts: ReadonlyMap<string, FactRecord> | undefined,
  today: string | undefined,
): string {
  if (raw === null || raw === undefined) return ''
  if (typeof raw === 'string') return sanitizeTradePlainText(raw)
  if (Array.isArray(raw)) {
    const items = raw.map((item) => (typeof item === 'string' ? sanitizeTradePlainText(item) : '')).filter((item) => item.length > 0)
    return items.join(listSeparatorForLocale(locale))
  }
  if (isFactRef(raw)) {
    const rec = findFactById(facts, raw.$fact)
    if (!rec || !isFactRecordUsableNow(rec, today)) return ''
    return sanitizeTradePlainText(formatFactValue(rec.value, locale))
  }
  return ''
}

function readProfileFactText(
  slot: keyof typeof TRADE_FACT_KEYS,
  locale: SiteLocale,
  facts: ReadonlyMap<string, FactRecord> | undefined,
  today: string | undefined,
): string {
  if (!facts || facts.size === 0) return ''
  const keySet = TRADE_FACT_KEYS[slot]
  const candidates = [...facts.values()]
    .filter((f) => {
      if (!(f.subjectType in PROFILE_SUBJECT_PRIORITY)) return false
      if (!keySet.has(normalizeFactAttrKey(f.attributeKey))) return false
      return isFactRecordUsableNow(f, today)
    })
    .sort((a, b) => {
      const pa = PROFILE_SUBJECT_PRIORITY[a.subjectType] ?? 9
      const pb = PROFILE_SUBJECT_PRIORITY[b.subjectType] ?? 9
      if (pa !== pb) return pa - pb
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    })

  const chosen = candidates[0]
  if (!chosen) return ''
  return sanitizeTradePlainText(formatFactValue(chosen.value, locale))
}

/**
 * 解析已确认贸易条款条目（MOQ / 交期 / 付款方式 / Incoterms & 港口 / 样品政策）。
 * 未确认、已过期或空白字段单行省略；严禁编造任何假默认值。
 */
export function resolveTradeDetailsEntries(options: RenderTradeDetailsOptions): readonly TradeDetailsEntry[] {
  const locale = resolveTradeDetailsLocale(options.locale, options.defaultLocale)
  const labels = TRADE_DETAILS_LABELS[locale]
  const facts = options.confirmedFacts
  const today = options.today
  const allowProfile = options.useProfileFacts !== false
  const td = allowProfile && options.tradeDetails ? options.tradeDetails : null

  const pickField = (explicitVal: unknown, profileVal: unknown, factSlot: keyof typeof TRADE_FACT_KEYS): string => {
    const fromExplicit = resolveExplicitOrProfileValue(explicitVal, locale, facts, today)
    if (fromExplicit.length > 0) return fromExplicit
    if (explicitVal !== undefined && !allowProfile) return ''
    if (!allowProfile) return ''
    const fromTd = resolveExplicitOrProfileValue(profileVal, locale, facts, today)
    if (fromTd.length > 0) return fromTd
    return readProfileFactText(factSlot, locale, facts, today)
  }

  const moq = pickField(options.moq, td?.moq, 'moq')
  const leadTime = pickField(options.leadTime, td?.leadTime ?? td?.lead_time, 'leadTime')
  const paymentTerms = pickField(options.paymentTerms, td?.paymentTerms ?? td?.payment_terms ?? td?.paymentMethods ?? td?.payment_methods, 'paymentTerms')
  const incotermsRaw = pickField(options.incoterms, td?.incoterms, 'incoterms')
  const portsRaw = pickField(options.ports, td?.ports, 'ports')
  const samplePolicy = pickField(options.samplePolicy, td?.samplePolicy ?? td?.sample_policy, 'samplePolicy')

  let incoterms = incotermsRaw
  if (incotermsRaw.length > 0 && portsRaw.length > 0) {
    incoterms = incotermsRaw.toLowerCase().includes(portsRaw.toLowerCase()) ? incotermsRaw : `${incotermsRaw} (${portsRaw})`
  } else if (incotermsRaw.length === 0 && portsRaw.length > 0) {
    incoterms = portsRaw
  }

  const resolvedByKey: Readonly<Record<TradeDetailsFieldKey, string>> = {
    moq,
    leadTime,
    paymentTerms,
    incoterms,
    samplePolicy,
  }

  const entries: TradeDetailsEntry[] = []
  for (const key of TRADE_DETAILS_FIELD_KEYS) {
    const val = resolvedByKey[key]
    if (val.length > 0) {
      entries.push({ key, label: labels[key], value: val })
    }
  }
  return entries
}

/**
 * 渲染买家站 Site/Trade Details（Figma 145:1929 / UI-DS-05）区块：
 * - 空档案（entries.length === 0）时整块隐藏，返回空串 ""（绝不输出空壳标题或假默认占位）
 * - 存在至少一项已确认贸易条款时输出无障碍语义化 <section> + <dl>（成对 <dt>/<dd> + <bdi> 双向隔离）
 * - RTL 语种（如 ar）输出 dir="rtl" 容器标记
 */
export function renderTradeDetailsBlock(options: RenderTradeDetailsOptions): string {
  const locale = resolveTradeDetailsLocale(options.locale, options.defaultLocale)
  const entries = resolveTradeDetailsEntries({ ...options, locale })
  if (entries.length === 0) return ''

  const labels = TRADE_DETAILS_LABELS[locale]
  const rawTitle = typeof options.title === 'string' ? sanitizeTradePlainText(options.title) : ''
  const headingText = rawTitle.length > 0 ? rawTitle : labels.heading
  const introText = typeof options.intro === 'string' ? sanitizeTradePlainText(options.intro) : ''
  const rawId = typeof options.id === 'string' ? sanitizeTradePlainText(options.id) : ''
  const idAttr = rawId.length > 0 ? ` id="${escapeTradeHtml(rawId)}"` : ''
  const rawVariant = typeof options.variant === 'string' ? options.variant.trim() : ''
  const safeVariant = /^[a-z][a-z0-9-]{1,39}$/.test(rawVariant) ? rawVariant : 'cards'
  const dirAttr = isTradeDetailsRtlLocale(options.locale, locale) ? ' dir="rtl"' : ''

  const itemsHtml = entries
    .map(
      (entry) =>
        `<div class="trade-details-item" data-trade-field="${escapeTradeHtml(entry.key)}"><dt class="trade-details-term">${escapeStaticTermHtml(entry.label)}</dt><dd class="trade-details-value"><bdi>${escapeTradeHtml(entry.value)}</bdi></dd></div>`,
    )
    .join('')

  return `<section${idAttr} class="block-trade-details trade-details-${escapeTradeHtml(safeVariant)}" data-block-type="${TRADE_DETAILS_BLOCK_SLUG}"${dirAttr}><div class="container"><div class="trade-details-header"><h2 class="trade-details-title">${escapeTradeHtml(headingText)}</h2>${introText.length > 0 ? `<p class="trade-details-intro">${escapeTradeHtml(introText)}</p>` : ''}</div><dl class="trade-details-list">${itemsHtml}</dl></div></section>`
}

export const TradeDetails = defineBlock({
  type: 'TradeDetails',
  version: 1,
  group: 'company',
  label: { 'zh-CN': '贸易条款详情', en: 'Trade details' },
  props: z.strictObject({
    title: plainText(90).optional(),
    intro: plainText(240).optional(),
    moq: textOrFact(160).optional(),
    leadTime: textOrFact(160).optional(),
    paymentTerms: z.union([textOrFact(240), z.array(plainText(80, 1)).max(12)]).optional(),
    incoterms: z.union([textOrFact(240), z.array(plainText(40, 1)).max(16)]).optional(),
    ports: z.union([textOrFact(200), z.array(plainText(80, 1)).max(16)]).optional(),
    samplePolicy: textOrFact(300).optional(),
    useProfileFacts: z.boolean().optional(),
  }),
  defaults: {},
  variants: ['cards', 'table'],
})

// Unused exports check: keep icon/button/factOnly/embedSchema cleanly available if needed
export type ExtendedBlockPrimitives = {
  icon: z.infer<typeof icon>
  button: z.infer<typeof button>
  factOnly: z.infer<typeof factOnly>
  embed: z.infer<typeof embedSchema>
}

export const EXTENDED_BLOCKS: readonly BlockDefinition[] = [
  Grid,
  Divider,
  Header,
  Footer,
  Breadcrumb,
  CategoryGrid,
  ProductGallery,
  VariantSelector,
  DownloadList,
  RelatedProducts,
  ComparisonTable,
  FactoryGallery,
  CompanyTimeline,
  CustomerLogos,
  Testimonials,
  TradeShows,
  ContactForm,
  WhatsAppButton,
  InquiryCart,
  DataTable,
  Accordion,
  Tabs,
  ArticleList,
  ArticleBody,
  AboutStory,
  TeamGrid,
  StaticMap,
  OemProcess,
  CookieNotice,
  AiDisclosureBadge,
  LegalDocument,
  Announcement,
  PageHeader,
  SocialFollow,
  SocialFeed,
  ShareBar,
  Subscribe,
  Pricing,
  CaseStudies,
  UtilityMessage,
  Purchase,
  Consult,
  Catalog,
  GlobalTrade,
  OverlayPanel,
  Showcase,
  ChatLauncher,
  TradeDetails,
] as unknown as readonly BlockDefinition[]

export const ALL_BLOCKS: readonly BlockDefinition[] = [...CORE_BLOCKS, ...EXTENDED_BLOCKS]

const BASE_FULL_BLOCK_REGISTRY: BlockRegistry = createRegistry(ALL_BLOCKS)

const BLOCK_TYPE_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  [TRADE_DETAILS_BLOCK_SLUG]: TradeDetails.type,
})

export const FULL_BLOCK_REGISTRY: BlockRegistry = {
  size: BASE_FULL_BLOCK_REGISTRY.size,
  has(type: string): boolean {
    const canonical = BLOCK_TYPE_ALIASES[type] ?? type
    return BASE_FULL_BLOCK_REGISTRY.has(canonical)
  },
  get(type: string): BlockDefinition | undefined {
    const canonical = BLOCK_TYPE_ALIASES[type] ?? type
    return BASE_FULL_BLOCK_REGISTRY.get(canonical)
  },
  list(): readonly BlockDefinition[] {
    return BASE_FULL_BLOCK_REGISTRY.list()
  },
  types(): readonly string[] {
    return BASE_FULL_BLOCK_REGISTRY.types()
  },
}
