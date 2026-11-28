// C1 完整 40+ 区块注册表：无损复用 @platform/sitespec 的 16 个核心区块，并扩展至覆盖全部 9 个分组的外贸 B2B 区块目录。

import {
  type BlockDefinition,
  type BlockRegistry,
  CORE_BLOCKS,
  createRegistry,
  defineBlock,
  type embedSchema,
  type factOnly,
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
  variants: ['classic', 'centered', 'split'],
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
] as unknown as readonly BlockDefinition[]

export const ALL_BLOCKS: readonly BlockDefinition[] = [...CORE_BLOCKS, ...EXTENDED_BLOCKS]

export const FULL_BLOCK_REGISTRY: BlockRegistry = createRegistry(ALL_BLOCKS)
