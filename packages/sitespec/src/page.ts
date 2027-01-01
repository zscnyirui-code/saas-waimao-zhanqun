// 页面数据（C1-01）。每个页面保存路由、类型、各语言的数据；单种语言的数据与 Puck 编辑器的 Data 同构：
//   { root: { props }, content: [ { type, props: { id, _v, … } } ] }
// 子区块放在父区块的插槽属性里（数组），不用 Puck 旧式的 zones。

import { SITE_LOCALES } from '@platform/core'
import { z } from 'zod'
import { blockDevicesSchema } from './block-devices.ts'
import { blockMotionSchema } from './block-motion.ts'
import { blockPlaceSchema } from './block-place.ts'
import { blockStyleSchema } from './block-style.ts'
import { imageSchema, MAX_BLOCKS_PER_PAGE, plainText } from './primitives.ts'

export const SITESPEC_SCHEMA_VERSION = 1

/** 默认页面集（C2-04）加上文章与自定义页 */
export const PAGE_TYPES = [
  'HOME',
  'CATEGORY',
  'PRODUCT',
  'ABOUT',
  'FACTORY',
  'OEM',
  'DOWNLOADS',
  'CONTACT',
  'FAQ',
  'ARTICLE_LIST',
  'ARTICLE',
  'PRIVACY',
  'TERMS',
  'LEGAL',
  'NOT_FOUND',
  'CUSTOM',
] as const
export type PageType = (typeof PAGE_TYPES)[number]

/** 缺了就不能发布的页面（C2-02、C6-02：缺隐私政策或联系方式是阻断项） */
export const REQUIRED_PAGE_TYPES: readonly PageType[] = ['HOME', 'CONTACT', 'PRIVACY', 'TERMS', 'NOT_FOUND']
/** 一个站点只能有一个的页面 */
export const SINGLETON_PAGE_TYPES: readonly PageType[] = [
  'HOME',
  'CATEGORY',
  'PRODUCT',
  'ABOUT',
  'FACTORY',
  'OEM',
  'DOWNLOADS',
  'CONTACT',
  'FAQ',
  'ARTICLE_LIST',
  'ARTICLE',
  'PRIVACY',
  'TERMS',
  'NOT_FOUND',
]
/** 模板页：一份版式加数据批量生成多个地址（C2-05），路由里带 :slug */
export const TEMPLATE_PAGE_TYPES: readonly PageType[] = ['CATEGORY', 'PRODUCT', 'ARTICLE']

const RESERVED_PREFIXES = ['/_api', '/_assets', '/_next', '/cdn-cgi']
const SEGMENT = /^(?:[a-z0-9]+(?:-[a-z0-9]+)*|:slug)$/

/** 路由是相对于语言根目录的路径：/、/about、/products/:slug。语言前缀（/es/）由渲染器加。 */
export function isValidRoute(route: string, type: PageType): boolean {
  if (route === '/') return type === 'HOME'
  if (type === 'HOME') return false
  if (!route.startsWith('/') || route.endsWith('/') || route.length > 200) return false
  if (RESERVED_PREFIXES.some((p) => route === p || route.startsWith(`${p}/`))) return false
  const segments = route.slice(1).split('/')
  if (!segments.every((s) => SEGMENT.test(s))) return false
  if ((SITE_LOCALES as readonly string[]).some((l) => l.toLowerCase() === segments[0])) return false // 第一段不能和语言前缀撞
  const params = segments.filter((s) => s === ':slug').length
  return TEMPLATE_PAGE_TYPES.includes(type) ? params === 1 && segments.length >= 2 && segments[segments.length - 1] === ':slug' : params === 0
}

/** 区块样式名：小写字母开头，2–40 个字符 */
export const BLOCK_VARIANT = /^[a-z][a-z0-9-]{1,39}$/

export const componentSchema = z.strictObject({
  type: z.string().min(1).max(40),
  props: z.looseObject({
    id: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
    /** 这个区块实例的属性结构版本；缺省按 1 */
    _v: z.number().int().positive().optional(),
    /** 这个区块实例单独选的样式（区块定义的 variants 之一）；缺省按主题设置（C1-VAR） */
    _variant: z.string().regex(BLOCK_VARIANT).optional(),
    /** 这个区块实例自己的文字颜色、字体、字号；没写的跟主题 */
    _style: blockStyleSchema.optional(),
    /** 这个区块实例在手机、平板、电脑上各自的隐藏和前后位置；没写的各设备一样 */
    _devices: blockDevicesSchema.optional(),
    /** How many columns and rows this block takes inside a Grid; absent = one of each */
    _place: blockPlaceSchema.optional(),
    /** The motion chosen for this block; absent = as the site and the kind of block decide */
    _motion: blockMotionSchema.optional(),
  }),
})
export type ComponentData = z.infer<typeof componentSchema>

export const pageRootSchema = z.strictObject({
  props: z.strictObject({
    /** 页面标题（搜索结果和浏览器标签上显示） */
    title: plainText(120, 1),
    description: plainText(320).optional(),
    ogImage: imageSchema.optional(),
    /** 这一页单独要求不被收录；站点级的 noindex 由信任等级决定，不在这里 */
    noindex: z.boolean().optional(),
  }),
})

/** 单种语言的页面数据 */
export const pageDataSchema = z.strictObject({
  root: pageRootSchema,
  content: z.array(componentSchema).max(MAX_BLOCKS_PER_PAGE),
  /** Puck 旧式的 zones：为了和编辑器的数据同构而保留这个键，但必须是空的 */
  zones: z.record(z.string(), z.array(z.unknown()).max(0)).optional(),
})
export type PageData = z.infer<typeof pageDataSchema>

/** 一个页面版本存进数据库的整份文档：各语言一份数据 */
export const pageDocumentSchema = z.strictObject({
  schemaVersion: z.literal(SITESPEC_SCHEMA_VERSION),
  locales: z.partialRecord(z.enum(SITE_LOCALES), pageDataSchema),
})
export type PageDocument = z.infer<typeof pageDocumentSchema>

const isPlainRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

/**
 * 读库时用：旧版 SEO 保存在某语言数据上多写了一个 `seo` 键，严格结构不收，页面就存不了也发不出去。
 * 把其中编辑器收得下的标题、描述、noindex 并进 root.props（旧 `seo` 的值优先），去掉这个键。
 * 只有 `seo`、没有页面内容的语言条目返回 undefined。没有 `seo` 键的数据原样返回。
 */
export function normalizeStoredPage<T>(page: T): T {
  if (!isPlainRecord(page) || !('seo' in page)) return page
  const { seo, ...rest } = page as Record<string, unknown>
  if (!('root' in rest) && !('content' in rest)) return undefined as T
  if (!isPlainRecord(rest.root) || !isPlainRecord(rest.root.props) || !isPlainRecord(seo)) return rest as T
  const props = { ...rest.root.props }
  for (const key of ['title', 'description', 'noindex'] as const) {
    const value = seo[key]
    // 空白等于没填。noindex 只并入 true：旧保存在调用方没传时也写 false，不能让隐藏的页面变成可收录
    if (value === undefined || (typeof value === 'string' && value.trim() === '') || (key === 'noindex' && value !== true)) continue
    if (pageRootSchema.shape.props.shape[key].safeParse(value).success) props[key] = value
  }
  return { ...rest, root: { ...rest.root, props } } as T
}

/** 整份页面文档（各语言）的同一处理。 */
export function normalizeStoredDocument<T>(doc: T): T {
  if (!isPlainRecord(doc) || !isPlainRecord(doc.locales)) return doc
  const locales = Object.entries(doc.locales).flatMap(([locale, page]) => {
    const next = normalizeStoredPage(page)
    return next === undefined ? [] : [[locale, next] as const]
  })
  return { ...doc, locales: Object.fromEntries(locales) } as T
}

export interface VisitedBlock {
  block: ComponentData
  /** RFC 6901 指针，相对于这份 PageData */
  pointer: string
  depth: number
  parentId: string | null
}

const escapePointer = (segment: string): string => segment.replace(/~/g, '~0').replace(/\//g, '~1')
const looksLikeBlock = (v: unknown): v is ComponentData =>
  v !== null &&
  typeof v === 'object' &&
  typeof (v as ComponentData).type === 'string' &&
  typeof (v as ComponentData).props === 'object' &&
  (v as ComponentData).props !== null

/**
 * 按文档顺序走遍页面里的每个区块，包括插槽里的。slotsOf 告诉它某个类型的哪些属性是插槽。
 * 不认识的类型当作没有插槽。
 */
export function walkBlocks(data: Pick<PageData, 'content'>, slotsOf: (type: string) => readonly string[], visit: (v: VisitedBlock) => void): void {
  const go = (list: readonly unknown[], base: string, depth: number, parentId: string | null): void => {
    list.forEach((item, i) => {
      if (!looksLikeBlock(item)) return
      const pointer = `${base}/${i}`
      visit({ block: item, pointer, depth, parentId })
      for (const s of slotsOf(item.type)) {
        const children = (item.props as Record<string, unknown>)[s]
        if (Array.isArray(children)) go(children, `${pointer}/props/${escapePointer(s)}`, depth + 1, item.props.id)
      }
    })
  }
  go(data.content, '/content', 0, null)
}
