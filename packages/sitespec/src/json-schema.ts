// 从区块的 Zod 定义导出 JSON Schema（C1-02）：
//   给模型做结构化输出的约束（C2-03：模型为每页输出“区块类型加属性”的 JSON）；
//   给编辑器生成字段；给文档与外部工具。
// 注意：JSON Schema 表达不了的检查（纯文本里不许有 HTML、链接协议白名单、插槽里的区块递归）
// 仍然只在 validate.ts 里做——模型输出过了 JSON Schema 之后还要再过一遍校验器。

import { z } from 'zod'
import type { BlockDefinition, BlockRegistry } from './block.ts'
import { pageRootSchema } from './page.ts'

type Json = Record<string, unknown>

const toSchema = (schema: z.ZodType): Json => {
  const out = z.toJSONSchema(schema, { target: 'draft-2020-12', io: 'input', unrepresentable: 'any' }) as Json
  delete out.$schema
  return out
}

/** 一个区块的属性结构（不含 id 与 _v）。插槽属性指向 #/$defs/block。 */
export function blockPropsJsonSchema(def: BlockDefinition): Json {
  const schema = toSchema(def.props)
  const properties = (schema.properties ?? {}) as Record<string, Json>
  for (const s of def.slots ?? []) properties[s] = { type: 'array', maxItems: 60, items: { $ref: '#/$defs/block' } }
  return { ...schema, properties }
}

/**
 * 一个区块实例：{ type, props: { id, _v?, …属性 } }
 * 版本号的约定：没写 _v 的区块按第 1 版处理（存量数据就是这么存的，validate.ts 与 migrate.ts 都按这条）。
 * 所以第 1 版的区块 _v 可写可不写；升过版本的区块在 Schema 里要求写明当前版本号——
 * 否则模型照 Schema 写出的当前结构会被校验器当成第 1 版，要求先迁移，迁移又会把已是当前结构的属性再改一遍（C1-08）。
 */
function blockInstanceSchema(def: BlockDefinition): Json {
  const props = blockPropsJsonSchema(def)
  const required = new Set<string>([...((props.required as string[] | undefined) ?? []), 'id'])
  if (def.version > 1) required.add('_v')
  return {
    type: 'object',
    title: def.label.en,
    description: def.label['zh-CN'],
    additionalProperties: false,
    required: ['type', 'props'],
    properties: {
      type: { const: def.type },
      props: {
        ...props,
        required: [...required],
        properties: {
          id: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' },
          _v: { const: def.version },
          // 有样式可选的区块才给模型 _variant（C1-VAR）；不写就按主题
          ...(def.variants && def.variants.length > 0 ? { _variant: { enum: [...def.variants] } } : {}),
          ...(props.properties as Json),
        },
      },
    },
  }
}

export interface PageSchemaOptions {
  /** 只允许这些区块类型（例如某类页面的可用区块）；不传则是注册表里的全部 */
  types?: readonly string[]
  maxBlocks?: number
}

/** 单种语言的页面数据的 JSON Schema，交给模型做结构化输出 */
export function pageJsonSchema(registry: BlockRegistry, opts: PageSchemaOptions = {}): Json {
  const defs = registry.list().filter((d) => !opts.types || opts.types.includes(d.type))
  if (defs.length === 0) throw new Error('page schema needs at least one block type')
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    additionalProperties: false,
    required: ['root', 'content'],
    properties: {
      root: toSchema(pageRootSchema),
      content: { type: 'array', maxItems: opts.maxBlocks ?? 40, items: { $ref: '#/$defs/block' } },
    },
    $defs: { block: { anyOf: defs.map(blockInstanceSchema) } },
  }
}

/** 区块目录：给模型的提示词和编辑器的侧栏用（类型、分组、名称、变体、前置条件） */
export function blockCatalog(registry: BlockRegistry): { type: string; group: string; label: { 'zh-CN': string; en: string }; version: number; slots: readonly string[]; variants: readonly string[]; requires: readonly string[]; inquiryEntry: boolean }[] {
  return registry.list().map((d) => ({
    type: d.type,
    group: d.group,
    label: d.label,
    version: d.version,
    slots: d.slots ?? [],
    variants: d.variants ?? [],
    requires: d.requires ?? [],
    inquiryEntry: d.inquiryEntry ?? false,
  }))
}
