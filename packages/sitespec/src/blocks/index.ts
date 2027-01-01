// 首批区块的结构定义（冻结接口阶段定下的骨干；C1 模块把清单补到约 40 个）。
// 这里只有“数据长什么样”，渲染用的 React 组件在 packages/blocks。
// 规矩：数值、证书、产能这类事实只能绑定事实，不能手写（factOnly）；可以是文字也可以是事实的用 textOrFact。

import { z } from 'zod'
import { type BlockDefinition, createRegistry, defineBlock } from '../block.ts'
import { embedSchema, factOnly, idSchema, imageSchema, linkSchema, plainText, richTextSchema, slot, textOrFact } from '../primitives.ts'

/** 图标只能从自带的这一套里选，不加载外部图标字体 */
export const ICONS = ['award', 'badge-check', 'box', 'building', 'calendar', 'clock', 'cog', 'factory', 'globe', 'handshake', 'leaf', 'lightbulb', 'package', 'ruler', 'shield-check', 'ship', 'sparkles', 'truck', 'users', 'wrench', 'zap'] as const
const icon = z.enum(ICONS)
const button = z.strictObject({ label: plainText(40, 1), link: linkSchema })

// ---------------------------------------------------------------- 布局

export const Section = defineBlock({
  type: 'Section',
  version: 1,
  group: 'layout',
  label: { 'zh-CN': '区段', en: 'Section' },
  props: z.strictObject({
    background: z.enum(['default', 'surface', 'primary']),
    width: z.enum(['container', 'wide', 'full']),
    padding: z.enum(['none', 'compact', 'normal', 'spacious']),
    /** 页内锚点，导航可以跳到这里 */
    anchor: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/).optional(),
    children: slot(),
  }),
  defaults: { background: 'default', width: 'container', padding: 'normal', children: [] },
  slots: ['children'],
})

/** Shares of the row from the first column on: a preset such as 1:2, or what a merchant dragged, such as 35:65 */
const COLUMN_RATIO = /^[1-9]\d?(?::[1-9]\d?){1,2}$/

/** The shares as numbers; anything that is not a ratio counts as two equal columns */
export function columnShares(ratio: unknown): number[] {
  return (typeof ratio === 'string' && COLUMN_RATIO.test(ratio) ? ratio : '1:1').split(':').map(Number)
}

/** Grid tracks for the shares. minmax(0, …) lets a column shrink below its content instead of overflowing the page. */
export const columnTracks = (ratio: unknown): string =>
  columnShares(ratio)
    .map((share) => `minmax(0, ${share}fr)`)
    .join(' ')

export const Columns = defineBlock({
  type: 'Columns',
  version: 1,
  group: 'layout',
  label: { 'zh-CN': '分栏', en: 'Columns' },
  props: z.strictObject({
    ratio: z.string().regex(COLUMN_RATIO),
    /** 手机上堆叠时谁在上面 */
    stackOrder: z.enum(['first', 'last']),
    first: slot(),
    second: slot(),
    third: slot(),
  }),
  defaults: { ratio: '1:1', stackOrder: 'first', first: [], second: [], third: [] },
  slots: ['first', 'second', 'third'],
})

export const Spacer = defineBlock({
  type: 'Spacer',
  version: 1,
  group: 'layout',
  label: { 'zh-CN': '间距', en: 'Spacer' },
  props: z.strictObject({ size: z.enum(['xs', 'sm', 'md', 'lg', 'xl']), divider: z.boolean() }),
  defaults: { size: 'md', divider: false },
})

// ---------------------------------------------------------------- 首屏

export const Hero = defineBlock({
  type: 'Hero',
  version: 1,
  group: 'hero',
  label: { 'zh-CN': '主视觉', en: 'Hero' },
  props: z.strictObject({
    eyebrow: plainText(60).optional(),
    headline: plainText(90, 1),
    subheadline: plainText(220).optional(),
    media: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('none') }),
      z.strictObject({ kind: z.literal('image'), image: imageSchema }),
      z.strictObject({ kind: z.literal('carousel'), images: z.array(imageSchema).min(2).max(6) }),
      z.strictObject({ kind: z.literal('video'), video: embedSchema, poster: imageSchema }),
    ]),
    primaryAction: button.optional(),
    secondaryAction: button.optional(),
    align: z.enum(['start', 'center']),
  }),
  defaults: { headline: 'Headline', media: { kind: 'none' }, align: 'start' },
  variants: ['full-bleed', 'split', 'boxed'],
})

export const FeatureStrip = defineBlock({
  type: 'FeatureStrip',
  version: 1,
  group: 'hero',
  label: { 'zh-CN': '卖点条', en: 'Feature strip' },
  props: z.strictObject({
    // `look` is how the same content is laid out. Absent (the first name) is the drawing of before; it has no default.
    look: z.enum(['columns', 'rows', 'panel']).optional(),
    items: z.array(z.strictObject({ icon, title: plainText(50, 1), text: textOrFact(140).optional() })).min(2).max(6),
  }),
  defaults: {
    items: [
      { icon: 'factory', title: 'Own factory' },
      { icon: 'shield-check', title: 'Quality control' },
      { icon: 'truck', title: 'On-time delivery' },
    ],
  },
})

// ---------------------------------------------------------------- 产品

export const ProductGrid = defineBlock({
  type: 'ProductGrid',
  version: 1,
  group: 'product',
  label: { 'zh-CN': '产品网格', en: 'Product grid' },
  props: z.strictObject({
    title: plainText(80).optional(),
    source: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('all') }),
      z.strictObject({ kind: z.literal('category'), categoryId: idSchema }),
      /** 分类页模板里用：当前地址对应的分类 */
      z.strictObject({ kind: z.literal('current_category') }),
      z.strictObject({ kind: z.literal('manual'), productIds: z.array(idSchema).min(1).max(48) }),
    ]),
    limit: z.number().int().min(1).max(48),
    columns: z.union([z.literal(2), z.literal(3), z.literal(4)]),
    showInquiryButton: z.boolean(),
    /** Added from the library: plainly marked example cards stand in until a product is on sale */
    examples: z.boolean().optional(),
    /** Photos on those example cards in place of the drawings; set when a design is taken, and changed in the editor while the samples are shown */
    examplePictures: z.array(imageSchema).max(4).optional(),
  }),
  defaults: { source: { kind: 'all' }, limit: 12, columns: 3, showInquiryButton: true },
  requires: ['products'],
  variants: ['image-top', 'side-by-side', 'overlay'],
})

export const SpecTable = defineBlock({
  type: 'SpecTable',
  version: 1,
  group: 'product',
  label: { 'zh-CN': '规格表', en: 'Specification table' },
  props: z.strictObject({
    look: z.enum(['table', 'two-columns', 'value-tiles']).optional(),
    title: plainText(80).optional(),
    source: z.discriminatedUnion('kind', [
      /** 产品详情页模板里用：当前产品已确认的全部参数，按行业包的属性顺序排 */
      z.strictObject({ kind: z.literal('current_product') }),
      z.strictObject({ kind: z.literal('product'), productId: idSchema }),
      /** 手工挑几条：名称可以手写，值只能绑定事实 */
      z.strictObject({ kind: z.literal('rows'), rows: z.array(z.strictObject({ label: plainText(80, 1), value: factOnly })).min(1).max(60) }),
    ]),
    striped: z.boolean(),
    /** Added from the library: fixed words that say what goes here stand in until a confirmed fact does */
    examples: z.boolean().optional(),
  }),
  defaults: { source: { kind: 'current_product' }, striped: true },
  requires: ['products'],
})

// ---------------------------------------------------------------- 信任

export const CertificateWall = defineBlock({
  type: 'CertificateWall',
  version: 1,
  group: 'trust',
  label: { 'zh-CN': '证书墙', en: 'Certificates' },
  props: z.strictObject({
    look: z.enum(['plain-list', 'badges']).optional(),
    title: plainText(80).optional(),
    /** 只展示已确认、未过期的证书；到期的那一天徽章自动撤下（B2-10） */
    source: z.discriminatedUnion('kind', [z.strictObject({ kind: z.literal('all') }), z.strictObject({ kind: z.literal('selected'), certificates: z.array(factOnly).min(1).max(24) })]),
    showNumber: z.boolean(),
    /** Added from the library: fixed words that say what goes here stand in until a confirmed fact does */
    examples: z.boolean().optional(),
  }),
  defaults: { source: { kind: 'all' }, showNumber: false },
  requires: ['certificates'],
})

export const FactoryStats = defineBlock({
  type: 'FactoryStats',
  version: 1,
  group: 'trust',
  label: { 'zh-CN': '工厂数字', en: 'Factory in numbers' },
  props: z.strictObject({
    look: z.enum(['tiles', 'ribbon', 'ledger']).optional(),
    title: plainText(80).optional(),
    items: z.array(z.strictObject({ label: plainText(60, 1), value: factOnly, icon: icon.optional() })).max(6),
    /** Added from the library: fixed words that say what goes here stand in until a confirmed fact does */
    examples: z.boolean().optional(),
  }),
  // 默认不带任何数字：数字只能来自已确认的事实，拖进页面后由商户或模型逐项绑定
  defaults: { items: [] },
})

// ---------------------------------------------------------------- 转化

export const INQUIRY_FIELDS = ['company', 'phone', 'country', 'quantity', 'attachment'] as const

export const InquiryForm = defineBlock({
  type: 'InquiryForm',
  version: 1,
  group: 'conversion',
  label: { 'zh-CN': '询价表单', en: 'Inquiry form' },
  props: z.strictObject({
    look: z.enum(['stacked', 'two-columns', 'intro-beside']).optional(),
    title: plainText(80, 1),
    intro: plainText(240).optional(),
    /** 姓名、邮箱、留言是必填的固定字段；这里选额外要收哪些 */
    extraFields: z.array(z.enum(INQUIRY_FIELDS)).max(INQUIRY_FIELDS.length),
    submitLabel: plainText(30, 1),
    successMessage: plainText(200, 1),
    /** 表单下方的同意说明；买家提交时连同版本一起记下（D1） */
    consentText: plainText(400, 1),
  }),
  defaults: {
    title: 'Send us an inquiry',
    extraFields: ['company', 'country'],
    submitLabel: 'Send inquiry',
    successMessage: 'Thank you. We will reply within one business day.',
    consentText: 'By submitting this form you agree that we process your details to answer your inquiry.',
  },
  inquiryEntry: true,
})

export const InquiryBar = defineBlock({
  type: 'InquiryBar',
  version: 1,
  group: 'conversion',
  label: { 'zh-CN': '底部询盘条', en: 'Sticky inquiry bar' },
  props: z.strictObject({ text: plainText(80, 1), buttonLabel: plainText(30, 1), showWhatsapp: z.boolean() }),
  defaults: { text: 'Need a quote?', buttonLabel: 'Get a quote', showWhatsapp: false },
  inquiryEntry: true,
})

export const CtaBanner = defineBlock({
  type: 'CtaBanner',
  version: 1,
  group: 'conversion',
  label: { 'zh-CN': '行动号召条', en: 'Call to action' },
  props: z.strictObject({ look: z.enum(['stacked', 'button-beside', 'boxed']).optional(), headline: plainText(90, 1), text: plainText(200).optional(), action: button }),
  defaults: { headline: 'Ready to start your project?', action: { label: 'Contact us', link: { kind: 'inquiry' } } },
})

// ---------------------------------------------------------------- 内容

export const RichText = defineBlock({
  type: 'RichText',
  version: 1,
  group: 'content',
  label: { 'zh-CN': '富文本', en: 'Rich text' },
  props: z.strictObject({ content: richTextSchema, width: z.enum(['narrow', 'normal']) }),
  defaults: { content: { blocks: [{ type: 'p', children: [{ text: 'Text' }] }] }, width: 'normal' },
})

export const ImageBlock = defineBlock({
  type: 'Image',
  version: 1,
  group: 'content',
  label: { 'zh-CN': '图片', en: 'Image' },
  props: z.strictObject({ look: z.enum(['plain', 'wide', 'caption-beside']).optional(), image: imageSchema.nullable(), caption: plainText(160).optional(), aspect: z.enum(['auto', '1:1', '4:3', '16:9', '3:4']), link: linkSchema.optional() }),
  defaults: { image: null, aspect: 'auto' },
})

export const Video = defineBlock({
  type: 'Video',
  version: 1,
  group: 'content',
  label: { 'zh-CN': '视频', en: 'Video' },
  props: z.strictObject({ video: embedSchema.nullable(), title: plainText(120, 1), poster: imageSchema.optional() }),
  defaults: { video: null, title: 'Video' },
})

export const Faq = defineBlock({
  type: 'Faq',
  version: 1,
  group: 'content',
  label: { 'zh-CN': '常见问题', en: 'FAQ' },
  props: z.strictObject({
    title: plainText(80).optional(),
    items: z.array(z.strictObject({ question: plainText(200, 1), answer: richTextSchema })).min(1).max(40),
  }),
  defaults: { items: [{ question: 'Question', answer: { blocks: [{ type: 'p', children: [{ text: 'Answer' }] }] } }] },
})

/** 冻结接口阶段的全部区块 */
export const CORE_BLOCKS: readonly BlockDefinition[] = [Section, Columns, Spacer, Hero, FeatureStrip, ProductGrid, SpecTable, CertificateWall, FactoryStats, InquiryForm, InquiryBar, CtaBanner, RichText, ImageBlock, Video, Faq] as unknown as readonly BlockDefinition[]

export const coreRegistry = createRegistry(CORE_BLOCKS)
