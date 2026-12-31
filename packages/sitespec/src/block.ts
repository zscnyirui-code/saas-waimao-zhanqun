// 区块（组件）的定义与注册表。每个区块的属性结构只用 Zod 写一次（C1-02）：
// 编辑器字段、模型输出校验、发布校验、TypeScript 类型都由它生成。

import type { z } from 'zod'
import { BLOCK_VARIANT } from './page.ts'

export const BLOCK_GROUPS = ['layout', 'navigation', 'hero', 'product', 'trust', 'conversion', 'content', 'company', 'compliance'] as const
export type BlockGroup = (typeof BLOCK_GROUPS)[number]

export type BlockProps = Record<string, unknown>
export type BlockMigration = (props: BlockProps) => BlockProps

/**
 * 出现这个区块之前，租户必须已经有的东西（C2-06 无素材不造假）：
 *   testimonial_evidence 有证据的客户评价   factory_photos 工厂实拍   customer_logo_consent 客户标志的使用授权
 *   certificates 已确认的证书事实           products 上架的产品
 */
export type BlockRequirement = 'testimonial_evidence' | 'factory_photos' | 'customer_logo_consent' | 'certificates' | 'products'

export interface BlockDefinition<S extends z.ZodObject = z.ZodObject> {
  /** 区块类型名，大驼峰，全局唯一，定下来不改 */
  type: string
  /** 属性结构的当前版本，从 1 开始；改属性时加一并附迁移函数（C1-08） */
  version: number
  group: BlockGroup
  label: { 'zh-CN': string; en: string }
  /** 属性结构（不含 id 和 _v） */
  props: S
  /** 新拖进页面时的默认属性；必须能通过上面的结构校验 */
  defaults: z.input<S>
  /** 放子区块的属性名；这些属性在结构里用 slot() 声明 */
  slots?: readonly string[]
  /** 算作一个询盘入口（C1-06：站点至少要有一个） */
  inquiryEntry?: boolean
  /** 区块变体：同一份数据的不同版式，由主题挑选默认值 */
  variants?: readonly string[]
  requires?: readonly BlockRequirement[]
  /** migrations[n] 把第 n 版的属性升到第 n+1 版 */
  migrations?: Readonly<Record<number, BlockMigration>>
}

/** 定义一个区块，并当场检查定义自身是否自洽 */
export function defineBlock<S extends z.ZodObject>(def: BlockDefinition<S>): BlockDefinition<S> {
  const fail = (msg: string): never => {
    throw new Error(`block ${def.type}: ${msg}`)
  }
  if (!/^[A-Z][A-Za-z0-9]{1,39}$/.test(def.type)) fail('type must be PascalCase')
  if (!Number.isInteger(def.version) || def.version < 1) fail('version must be a positive integer')
  const shape = def.props.shape as Record<string, unknown>
  for (const reserved of ['id', '_v', '_variant', '_style', '_devices', '_place', '_motion']) if (Object.hasOwn(shape, reserved)) fail(`props must not declare ${reserved}`)
  const variants = def.variants ?? []
  for (const v of variants) if (!BLOCK_VARIANT.test(v)) fail(`variant ${v} must match ${BLOCK_VARIANT}`)
  if (new Set(variants).size !== variants.length) fail('variants must be unique')
  for (const s of def.slots ?? []) if (!Object.hasOwn(shape, s)) fail(`slot ${s} is not declared in props`)
  const parsed = def.props.safeParse(def.defaults)
  if (!parsed.success) fail(`defaults do not satisfy props: ${JSON.stringify(parsed.error.issues.slice(0, 3))}`)
  for (let v = 1; v < def.version; v++) if (typeof def.migrations?.[v] !== 'function') fail(`missing migration from version ${v}`)
  for (const k of Object.keys(def.migrations ?? {})) if (Number(k) >= def.version || Number(k) < 1) fail(`migration ${k} is out of range`)
  return Object.freeze(def)
}

export interface BlockRegistry {
  readonly size: number
  has(type: string): boolean
  get(type: string): BlockDefinition | undefined
  list(): readonly BlockDefinition[]
  types(): readonly string[]
}

export function createRegistry(defs: readonly BlockDefinition[]): BlockRegistry {
  const map = new Map<string, BlockDefinition>()
  for (const d of defs) {
    if (map.has(d.type)) throw new Error(`duplicate block type: ${d.type}`)
    map.set(d.type, d)
  }
  const list = Object.freeze([...map.values()])
  const types = Object.freeze([...map.keys()])
  return {
    size: map.size,
    has: (type) => map.has(type),
    get: (type) => map.get(type),
    list: () => list,
    types: () => types,
  }
}
