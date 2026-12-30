// C1 完整 40+ 区块注册表：无损复用 @platform/sitespec 的 16 个核心区块，并扩展至覆盖全部 9 个分组的外贸 B2B 区块目录。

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

/** How the section is drawn. The first look, or none, is the drawing the section always had. */
const look = <const T extends readonly [string, ...string[]]>(looks: T) => z.enum(looks).optional()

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
    look: look(['plain', 'cards', 'topline']),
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
    look: look(['line', 'dashed', 'short']),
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
    look: look(['list', 'path', 'pills']),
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
    /** Added from the library: the pictures stand side by side */
    examples: z.boolean().optional(),
    look: look(['plain', 'feature', 'framed']),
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
    look: look(['chips', 'buttons', 'rows']),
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
    /** Added from the library: plainly marked examples stand in for what only the shop's records and confirmed facts can fill */
    examples: z.boolean().optional(),
    look: look(['cards', 'strip', 'list']),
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
    /** Added from the library: the pictures stand side by side */
    examples: z.boolean().optional(),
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
    look: look(['cards', 'line', 'across']),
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
    /** Added from the library: the pictures stand side by side */
    examples: z.boolean().optional(),
    look: look(['plain', 'boxed', 'band']),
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
    look: look(['cards', 'large', 'lined']),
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
    /** Files (drawings, photos) from the buyer; off unless the merchant turns it on. */
    showFiles: z.boolean().optional(),
    submitLabel: plainText(30, 1),
    consentText: plainText(400, 1),
    look: look(['plain', 'card', 'side']),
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
    look: look(['button', 'pill', 'wide']),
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
    look: look(['grid', 'lines', 'striped']),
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
    look: look(['boxes', 'lines', 'columns']),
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
    look: look(['buttons', 'underline', 'folder']),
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
    /** Articles the merchant lists by hand */
    items: z
      .array(z.strictObject({ title: plainText(120, 1), summary: plainText(300).optional(), image: imageSchema.optional(), link: linkSchema.optional() }))
      .max(24)
      .optional(),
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
    look: look(['wide', 'reading', 'side']),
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
    look: look(['stacked', 'side', 'panel']),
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
    look: look(['plain', 'card', 'band']),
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
    look: look(['text', 'pill', 'note']),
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
    look: look(['wide', 'reading', 'paper']),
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
    look: look(['pills', 'filled', 'text']),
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
    look: look(['centered', 'card', 'start']),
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
    /** Added from the library: plainly marked examples stand in for what only the shop's records and confirmed facts can fill */
    examples: z.boolean().optional(),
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
    /** Added from the library: plainly marked examples stand in for what only the shop's records and confirmed facts can fill */
    examples: z.boolean().optional(),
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

// Unused exports check: keep icon/button/factOnly/embedSchema cleanly available if needed
// ---------------------------------------------------------------- 原子组件 (content: +4)：单件内容，可在 Section / Columns / Grid 里自由组合

const atomAlign = z.enum(['start', 'center', 'end'])

export const Heading = defineBlock({
  type: 'Heading',
  version: 1,
  group: 'content',
  label: { 'zh-CN': '标题', en: 'Heading' },
  props: z.strictObject({
    text: plainText(120, 1),
    /** 一级标题留给主视觉和页面标题 */
    level: z.enum(['h2', 'h3', 'h4']),
    align: atomAlign,
  }),
  defaults: { text: 'Heading', level: 'h2', align: 'start' },
})

export const Button = defineBlock({
  type: 'Button',
  version: 1,
  group: 'content',
  label: { 'zh-CN': '按钮', en: 'Button' },
  props: z.strictObject({
    action: button,
    style: z.enum(['primary', 'secondary', 'accent']),
    align: atomAlign,
  }),
  defaults: { action: { label: 'Contact us', link: { kind: 'inquiry' } }, style: 'primary', align: 'start' },
})

export const Icon = defineBlock({
  type: 'Icon',
  version: 1,
  group: 'content',
  label: { 'zh-CN': '图标', en: 'Icon' },
  props: z.strictObject({
    icon,
    size: z.enum(['sm', 'md', 'lg']),
    align: atomAlign,
  }),
  defaults: { icon: 'badge-check', size: 'md', align: 'start' },
})

export const TextRow = defineBlock({
  type: 'TextRow',
  version: 1,
  group: 'content',
  label: { 'zh-CN': '文本行', en: 'Text row' },
  props: z.strictObject({
    text: textOrFact(300, 1),
    /** 文字前面的图标 */
    icon: z.enum(['none', ...ICONS]),
    align: atomAlign,
  }),
  defaults: { text: 'Text', icon: 'none', align: 'start' },
})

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
  Heading,
  Button,
  Icon,
  TextRow,
] as unknown as readonly BlockDefinition[]

export const ALL_BLOCKS: readonly BlockDefinition[] = [...CORE_BLOCKS, ...EXTENDED_BLOCKS]

export const FULL_BLOCK_REGISTRY: BlockRegistry = createRegistry(ALL_BLOCKS)
