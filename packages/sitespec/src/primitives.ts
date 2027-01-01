// 区块属性里反复用到的字段类型。规矩（C1-05、C1-07）：
//   文案是纯文本，不接受任何 HTML 或脚本；图片只引用素材库里的素材；外链只认 https、mailto、tel；
//   嵌入内容只认白名单来源并且只存视频编号；统计代码只填编号。

import { factRefSchema, SITE_LOCALES } from '@platform/core'
import { z } from 'zod'

export const idSchema = z.uuid()

/** 像 HTML 标签的东西：<b>、</div>、<!-- -->。渲染时本来就会转义，这里拒绝是为了让模型和导入器别往里塞标记。 */
const TAG_LIKE = /<\/?[a-zA-Z!][^>]*>/
/**
 * 不该出现在文案里的字符：除换行和制表符之外的控制字符（C0 区、DEL、C1 区），
 * 以及能颠倒显示顺序的双向控制符（U+202A–U+202E、U+2066–U+2069，常被用来伪装文字）。
 */
// biome-ignore lint/suspicious/noControlCharactersInRegex: 就是要找控制字符
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F‪-‮⁦-⁩]/

/** 纯文本字段 */
export const plainText = (max: number, min = 0) =>
  z
    .string()
    .min(min)
    .max(max)
    .refine((s) => !TAG_LIKE.test(s), 'HTML is not allowed')
    .refine((s) => !CONTROL.test(s), 'control characters are not allowed')

/** 可以直接写文字，也可以绑定一条事实 */
export const textOrFact = (max: number, min = 0) => z.union([plainText(max, min), factRefSchema])

/** 只能绑定事实，不能手写（规格表里的数值、证书编号、工厂数字） */
export const factOnly = factRefSchema

/** 站点级的少量文案按语言存成一张表；页面正文不用它，页面是每种语言一份数据 */
export const localized = (max: number) => z.partialRecord(z.enum(SITE_LOCALES), plainText(max, 1))
export type Localized = Partial<Record<(typeof SITE_LOCALES)[number], string>>

const ALLOWED_PROTOCOLS = new Set(['https:', 'mailto:', 'tel:'])
export const isSafeUrl = (value: string): boolean => {
  if (value !== value.trim() || CONTROL.test(value) || /\s/.test(value)) return false
  let u: URL
  try {
    u = new URL(value)
  } catch {
    return false
  }
  if (!ALLOWED_PROTOCOLS.has(u.protocol)) return false
  if (u.protocol === 'https:' && (u.username !== '' || u.password !== '' || u.hostname === '')) return false
  return true
}
export const safeUrl = z.string().max(2000).refine(isSafeUrl, 'only https, mailto and tel links are allowed')

/** 链接：指向站内页面、产品、分类，或一个安全的外链，或打开询盘表单 */
export const linkSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('page'), pageId: idSchema }),
  z.strictObject({ kind: z.literal('product'), productId: idSchema }),
  z.strictObject({ kind: z.literal('category'), categoryId: idSchema }),
  z.strictObject({ kind: z.literal('url'), href: safeUrl, newTab: z.boolean().optional() }),
  z.strictObject({ kind: z.literal('inquiry') }),
])
export type Link = z.infer<typeof linkSchema>

/** 图片：只引用素材库里的素材；alt 是这门语言下的替代文本，纯装饰的图留空 */
export const imageSchema = z.strictObject({ assetId: idSchema, alt: plainText(200) })
export type ImageRef = z.infer<typeof imageSchema>

/** 嵌入视频：只认 YouTube 和 Vimeo，只存视频编号；渲染成点击后才加载的占位，不预先加载第三方脚本 */
export const embedSchema = z.discriminatedUnion('provider', [
  z.strictObject({ provider: z.literal('youtube'), videoId: z.string().regex(/^[A-Za-z0-9_-]{11}$/) }),
  z.strictObject({ provider: z.literal('vimeo'), videoId: z.string().regex(/^\d{6,12}$/) }),
])
export type Embed = z.infer<typeof embedSchema>

/** 统计代码只填编号（C1-07） */
export const analyticsSchema = z.strictObject({
  ga4MeasurementId: z.string().regex(/^G-[A-Z0-9]{4,16}$/).optional(),
  metaPixelId: z.string().regex(/^\d{8,20}$/).optional(),
})

// ---------------------------------------------------------------- 富文本

const inlineSchema = z.union([
  z.strictObject({
    text: plainText(4000, 1),
    bold: z.boolean().optional(),
    italic: z.boolean().optional(),
    link: linkSchema.optional(),
  }),
  factRefSchema,
])
const inlines = z.array(inlineSchema).min(1).max(200)

/**
 * 富文本是结构化的 JSON，不是 HTML：段落、小标题、列表、引用，行内只有加粗、斜体、链接和事实引用。
 * 这样校验、翻译、声明扫描、渲染都不用解析 HTML，也就没有注入的口子。
 */
export const richTextSchema = z.strictObject({
  blocks: z
    .array(
      z.discriminatedUnion('type', [
        z.strictObject({ type: z.literal('p'), children: inlines }),
        z.strictObject({ type: z.literal('h'), level: z.union([z.literal(2), z.literal(3), z.literal(4)]), children: inlines }),
        z.strictObject({ type: z.literal('ul'), items: z.array(inlines).min(1).max(100) }),
        z.strictObject({ type: z.literal('ol'), items: z.array(inlines).min(1).max(100) }),
        z.strictObject({ type: z.literal('quote'), children: inlines }),
      ]),
    )
    .max(400),
})
export type RichTextDoc = z.infer<typeof richTextSchema>

/** 把富文本压成纯文字：给声明扫描、搜索描述、字数检查用。事实引用留一个占位。 */
export function richTextToPlain(doc: RichTextDoc, factPlaceholder = '▢'): string {
  const line = (nodes: z.infer<typeof inlines>): string => nodes.map((n) => ('text' in n ? n.text : factPlaceholder)).join('')
  return doc.blocks
    .map((b) => ('items' in b ? b.items.map(line).join('\n') : line(b.children)))
    .join('\n')
}

/** 一页最多装这么多部分，嵌套的也算；一个容器或页面最外层也用同一个数。AI 一次能写多少另有限制（json-schema.ts）。 */
export const MAX_BLOCKS_PER_PAGE = 500

/** 子区块的插槽。这里只占位；里面的区块由校验器按注册表逐个递归校验。 */
export const slot = () => z.array(z.unknown()).max(MAX_BLOCKS_PER_PAGE)
