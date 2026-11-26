// 验收测试：导出给模型用的页面 JSON Schema、单个区块的属性结构、区块目录。
// 规格出处：C1-02（每个组件的属性结构只写一次，编辑器字段、AI 输出校验、发布校验都由它生成）、
//           C2-03（模型为每页输出“区块类型加属性”的 JSON；事实只能以引用形式出现）、C1-06（询盘入口）、
//           C1-07（不允许自定义代码）、C1-08（组件版本）、C2-06（无素材不造假）、共用规范 §1 第 2 条（模型只输出受约束的 JSON）。
// 这里既看 Schema 的结构，也拿一个最小的 JSON Schema 校验器实际套一遍：合法的页面要过，不合法的要被拦下。

import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  type BlockDefinition,
  type BlockRegistry,
  blockCatalog,
  blockPropsJsonSchema,
  CORE_BLOCKS,
  coreRegistry,
  createRegistry,
  defineBlock,
  pageJsonSchema,
  plainText,
  slot,
  validatePageData,
} from '../src/index.ts'
import { byZh, makePage, richText, uuid } from './helpers.ts'

type Json = Record<string, unknown>
const isObject = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v)

// ---------------------------------------------------------------- 一个最小的 JSON Schema 校验器

/** 只起说明作用、不参与校验的关键字 */
const ANNOTATIONS = new Set(['$schema', '$id', '$defs', 'definitions', '$comment', 'title', 'description', 'default', 'examples', 'format', 'deprecated', 'readOnly', 'writeOnly'])

function resolveRef(root: Json, ref: string): unknown {
  if (ref === '#') return root
  if (!ref.startsWith('#/')) throw new Error(`只支持文档内部的引用：${ref}`)
  let node: unknown = root
  for (const raw of ref.slice(2).split('/')) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~')
    node = isObject(node) || Array.isArray(node) ? (node as Record<string, unknown>)[key] : undefined
    if (node === undefined) throw new Error(`引用 ${ref} 指向的位置不存在`)
  }
  return node
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]))
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a)
    return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && deepEqual(a[k], b[k]))
  }
  return false
}

const hasType = (value: unknown, type: string): boolean => {
  switch (type) {
    case 'object':
      return isObject(value)
    case 'array':
      return Array.isArray(value)
    case 'string':
      return typeof value === 'string'
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value)
    case 'boolean':
      return typeof value === 'boolean'
    case 'null':
      return value === null
    default:
      throw new Error(`测试里的校验器不认识类型 ${type}`)
  }
}

/**
 * 按 JSON Schema（2020-12 的常用子集）检查一个值，返回不符合的地方；空数组表示符合。
 * 遇到不认识的关键字直接抛错——宁可让测试停下来补校验器，也不悄悄跳过一条约束。
 */
function violations(root: Json, schema: unknown, value: unknown, at = ''): string[] {
  if (schema === true) return []
  if (schema === false) return [`${at}：这里什么都不允许`]
  if (!isObject(schema)) throw new Error(`${at}：结构定义不是对象`)
  const out: string[] = []
  const here = at === '' ? '（根）' : at
  for (const [keyword, arg] of Object.entries(schema)) {
    switch (keyword) {
      case '$ref':
        out.push(...violations(root, resolveRef(root, arg as string), value, at))
        break
      case 'type': {
        const types = (Array.isArray(arg) ? arg : [arg]) as string[]
        if (!types.some((t) => hasType(value, t))) out.push(`${here}：类型应为 ${types.join(' 或 ')}`)
        break
      }
      case 'const':
        if (!deepEqual(value, arg)) out.push(`${here}：应等于 ${JSON.stringify(arg)}`)
        break
      case 'enum':
        if (!(arg as unknown[]).some((e) => deepEqual(value, e))) out.push(`${here}：不在可选值之内`)
        break
      case 'properties':
        if (isObject(value)) for (const [k, sub] of Object.entries(arg as Json)) if (Object.hasOwn(value, k)) out.push(...violations(root, sub, value[k], `${at}/${k}`))
        break
      case 'required':
        if (isObject(value)) for (const k of arg as string[]) if (!Object.hasOwn(value, k)) out.push(`${here}：缺 ${k}`)
        break
      case 'additionalProperties':
        if (isObject(value)) {
          const declared = isObject(schema.properties) ? schema.properties : {}
          for (const k of Object.keys(value)) if (!Object.hasOwn(declared, k)) out.push(...violations(root, arg, value[k], `${at}/${k}`))
        }
        break
      case 'propertyNames':
        if (isObject(value)) for (const k of Object.keys(value)) out.push(...violations(root, arg, k, `${at}/${k}（键名）`))
        break
      case 'minProperties':
        if (isObject(value) && Object.keys(value).length < (arg as number)) out.push(`${here}：成员太少`)
        break
      case 'maxProperties':
        if (isObject(value) && Object.keys(value).length > (arg as number)) out.push(`${here}：成员太多`)
        break
      case 'prefixItems':
        if (Array.isArray(value)) (arg as unknown[]).forEach((sub, i) => i < value.length && out.push(...violations(root, sub, value[i], `${at}/${i}`)))
        break
      case 'items':
        if (Array.isArray(value)) {
          const skip = Array.isArray(schema.prefixItems) ? schema.prefixItems.length : 0
          value.forEach((v, i) => i >= skip && out.push(...violations(root, arg, v, `${at}/${i}`)))
        }
        break
      case 'minItems':
        if (Array.isArray(value) && value.length < (arg as number)) out.push(`${here}：元素太少`)
        break
      case 'maxItems':
        if (Array.isArray(value) && value.length > (arg as number)) out.push(`${here}：元素太多`)
        break
      case 'minLength':
        if (typeof value === 'string' && [...value].length < (arg as number)) out.push(`${here}：太短`)
        break
      case 'maxLength':
        if (typeof value === 'string' && [...value].length > (arg as number)) out.push(`${here}：太长`)
        break
      case 'pattern':
        if (typeof value === 'string' && !new RegExp(arg as string).test(value)) out.push(`${here}：格式不对`)
        break
      case 'minimum':
        if (typeof value === 'number' && value < (arg as number)) out.push(`${here}：太小`)
        break
      case 'maximum':
        if (typeof value === 'number' && value > (arg as number)) out.push(`${here}：太大`)
        break
      case 'exclusiveMinimum':
        if (typeof value === 'number' && value <= (arg as number)) out.push(`${here}：太小`)
        break
      case 'exclusiveMaximum':
        if (typeof value === 'number' && value >= (arg as number)) out.push(`${here}：太大`)
        break
      case 'multipleOf':
        if (typeof value === 'number' && !Number.isInteger(value / (arg as number))) out.push(`${here}：不是 ${String(arg)} 的倍数`)
        break
      case 'anyOf':
        if (!(arg as unknown[]).some((sub) => violations(root, sub, value, at).length === 0)) out.push(`${here}：几种写法都不符合`)
        break
      case 'oneOf':
        if ((arg as unknown[]).filter((sub) => violations(root, sub, value, at).length === 0).length !== 1) out.push(`${here}：应当恰好符合其中一种写法`)
        break
      case 'allOf':
        for (const sub of arg as unknown[]) out.push(...violations(root, sub, value, at))
        break
      case 'not':
        if (violations(root, arg, value, at).length === 0) out.push(`${here}：不应符合`)
        break
      default:
        if (!ANNOTATIONS.has(keyword)) throw new Error(`测试里的校验器不认识关键字 ${keyword}，请先补上再测`)
    }
  }
  return out
}

const conforms = (schema: Json, value: unknown): boolean => violations(schema, schema, value).length === 0

// ---------------------------------------------------------------- 在 Schema 里找东西

const propertiesOf = (schema: Json): Json => {
  if (!isObject(schema.properties)) throw new Error('这一层没有 properties')
  return schema.properties
}

/** 顺着 $ref 走到真正的定义 */
function deref(root: Json, schema: unknown): Json {
  let node = schema
  for (let hops = 0; isObject(node) && typeof node.$ref === 'string'; hops++) {
    if (hops > 20) throw new Error('引用绕圈了')
    node = resolveRef(root, node.$ref)
  }
  if (!isObject(node)) throw new Error('引用指向的不是结构定义')
  return node
}

/** 一个定义如果是“几种写法任选其一”，把每一种都列出来 */
function alternatives(root: Json, schema: unknown): Json[] {
  const node = deref(root, schema)
  const list = node.anyOf ?? node.oneOf
  return Array.isArray(list) ? list.flatMap((sub) => alternatives(root, sub)) : [node]
}

const contentSchema = (root: Json): Json => deref(root, propertiesOf(root).content)
/** 页面上可以放的每一种区块的定义 */
const blockSchemas = (root: Json): Json[] => alternatives(root, contentSchema(root).items)
const blockTypeOf = (root: Json, block: Json): string => {
  const type = deref(root, propertiesOf(block).type)
  if (typeof type.const === 'string') return type.const
  if (Array.isArray(type.enum) && type.enum.length === 1 && typeof type.enum[0] === 'string') return type.enum[0]
  throw new Error('区块定义里的 type 不是一个固定的类型名')
}
const blockTypes = (root: Json): string[] => blockSchemas(root).map((b) => blockTypeOf(root, b))
const blockSchemaFor = (root: Json, type: string): Json => {
  const found = blockSchemas(root).find((b) => blockTypeOf(root, b) === type)
  if (!found) throw new Error(`Schema 里没有区块 ${type}`)
  return found
}
const propsSchemaFor = (root: Json, type: string): Json => deref(root, propertiesOf(blockSchemaFor(root, type)).props)

/** 走遍 Schema 里的每一个子定义 */
function eachSubschema(node: unknown, visit: (schema: Json, path: string) => void, path = '#'): void {
  if (!isObject(node)) return
  visit(node, path)
  for (const key of ['properties', '$defs', 'definitions', 'patternProperties']) {
    const map = node[key]
    if (isObject(map)) for (const [k, sub] of Object.entries(map)) eachSubschema(sub, visit, `${path}/${key}/${k}`)
  }
  for (const key of ['anyOf', 'oneOf', 'allOf', 'prefixItems']) {
    const list = node[key]
    if (Array.isArray(list)) list.forEach((sub, i) => eachSubschema(sub, visit, `${path}/${key}/${i}`))
  }
  for (const key of ['items', 'additionalProperties', 'not', 'propertyNames']) eachSubschema(node[key], visit, `${path}/${key}`)
}

// ---------------------------------------------------------------- 造数据

const T = (zh: string): string => byZh(zh).type
const SECTION_SLOT = (byZh('区段').slots ?? [])[0] ?? ''

/** 模型输出的写法（C2-03）：区块类型加属性，带编号，不带版本号 */
const modelBlock = (zh: string, id: string, overrides: Record<string, unknown> = {}) => {
  const def = byZh(zh)
  return { type: def.type, props: { ...(structuredClone(def.defaults) as Record<string, unknown>), ...overrides, id } }
}
const section = (id: string, children: unknown[]) => modelBlock('区段', id, { [SECTION_SLOT]: children })

const fullSchema = (): Json => pageJsonSchema(coreRegistry)

/**
 * 这份 Schema 实际接受首批区块里的哪几种（各拿一个默认实例去试）。
 * 生成 Schema 时直接报错的，算作一种都不接受。
 */
function acceptedTypes(build: () => Json): string[] {
  let schema: Json
  try {
    schema = build()
  } catch {
    return []
  }
  return CORE_BLOCKS.filter((def) => conforms(schema, makePage([{ type: def.type, props: { ...(structuredClone(def.defaults) as Record<string, unknown>), id: 'b1' } }]))).map((def) => def.type)
}

/** 一页像样的内容：有嵌套、有事实引用、有图片、有链接 */
const richPage = () =>
  makePage([
    modelBlock('主视觉', 'hero1', {
      headline: 'LED high bay lights',
      media: { kind: 'image', image: { assetId: uuid(0x21), alt: 'Warehouse lit by high bay lights' } },
      primaryAction: { label: 'Get a quote', link: { kind: 'inquiry' } },
      secondaryAction: { label: 'Catalog', link: { kind: 'url', href: 'https://example.com/catalog.pdf', newTab: true } },
    }),
    section('sec1', [
      modelBlock('分栏', 'col1', {
        first: [modelBlock('富文本', 'rt1', { content: richText({ text: 'Rated power: ' }, { $fact: uuid(1) }) })],
        second: [modelBlock('工厂数字', 'fs1', { items: [{ label: 'Production lines', value: { $fact: uuid(2) } }] })],
      }),
    ]),
    modelBlock('规格表', 'st1', { source: { kind: 'rows', rows: [{ label: 'Input voltage', value: { $fact: uuid(3) } }] } }),
    modelBlock('证书墙', 'cw1', { source: { kind: 'selected', certificates: [{ $fact: uuid(4) }] } }),
    modelBlock('视频', 'v1', { video: { provider: 'youtube', videoId: 'dQw4w9WgXcQ' } }),
    modelBlock('询价表单', 'form1'),
  ])

// ---------------------------------------------------------------- 测试

describe('测试用的校验器自检', () => {
  const schema: Json = {
    type: 'object',
    required: ['kind', 'items'],
    additionalProperties: false,
    properties: {
      kind: { const: 'list' },
      items: { type: 'array', maxItems: 2, items: { $ref: '#/$defs/item' } },
      note: { type: 'string', minLength: 1, maxLength: 5, pattern: '^[a-z]+$' },
    },
    $defs: { item: { anyOf: [{ type: 'integer', minimum: 0 }, { type: 'object', required: ['id'], properties: { id: { type: 'string' } }, additionalProperties: false }] } },
  }

  it('符合的值没有问题', () => {
    expect(violations(schema, schema, { kind: 'list', items: [1, { id: 'a' }], note: 'abc' })).toEqual([])
    expect(conforms(schema, { kind: 'list', items: [] })).toBe(true)
  })

  it.each([
    ['缺必填的成员', { kind: 'list' }],
    ['固定值不对', { kind: 'set', items: [] }],
    ['多了成员', { kind: 'list', items: [], extra: 1 }],
    ['数组太长', { kind: 'list', items: [1, 2, 3] }],
    ['数组元素哪种写法都不符合', { kind: 'list', items: ['x'] }],
    ['数组元素是负数', { kind: 'list', items: [-1] }],
    ['引用的定义里多了成员', { kind: 'list', items: [{ id: 'a', html: '<b>x</b>' }] }],
    ['字符串太长', { kind: 'list', items: [], note: 'abcdef' }],
    ['字符串太短', { kind: 'list', items: [], note: '' }],
    ['字符串格式不对', { kind: 'list', items: [], note: 'ABC' }],
    ['类型不对', 'list'],
    ['空值', null],
  ])('查得出：%s', (_name, value) => {
    expect(conforms(schema, value)).toBe(false)
  })

  it('oneOf 要求恰好符合一种；不认识的关键字直接报错', () => {
    const one: Json = { oneOf: [{ type: 'number' }, { type: 'integer' }] }
    expect(conforms(one, 1.5)).toBe(true)
    expect(conforms(one, 1)).toBe(false)
    expect(() => conforms({ type: 'string', contentEncoding: 'base64' }, 'x')).toThrow()
  })
})

describe('页面这一层的结构', () => {
  it('是一个对象：必须有 root 和 content，不允许别的成员', () => {
    const schema = fullSchema()
    expect(schema.type).toBe('object')
    expect([...(schema.required as string[])].sort()).toEqual(['content', 'root'])
    expect(schema.additionalProperties).toBe(false)
    expect(Object.keys(propertiesOf(schema))).toEqual(expect.arrayContaining(['content', 'root']))
  })

  it('content 是区块的数组', () => {
    const schema = fullSchema()
    expect(contentSchema(schema).type).toBe('array')
    expect(blockSchemas(schema).length).toBeGreaterThan(0)
    expect(conforms(schema, makePage([]))).toBe(true)
    expect(conforms(schema, { ...makePage([]), content: 'none' })).toBe(false)
    expect(conforms(schema, { ...makePage([]), content: modelBlock('富文本', 'rt1') })).toBe(false)
  })

  it('root 里是页面属性，页面标题必填', () => {
    const schema = fullSchema()
    expect(conforms(schema, { root: { props: { title: 'LED lights' } }, content: [] })).toBe(true)
    expect(conforms(schema, { root: { props: { title: 'LED lights', description: 'Panel lights.', noindex: true } }, content: [] })).toBe(true)
    expect(conforms(schema, { root: { props: {} }, content: [] })).toBe(false)
    expect(conforms(schema, { root: { props: { title: '' } }, content: [] })).toBe(false)
    expect(conforms(schema, { root: { props: { title: 42 } }, content: [] })).toBe(false)
    expect(conforms(schema, { root: {}, content: [] })).toBe(false)
    expect(conforms(schema, { content: [] })).toBe(false)
    expect(conforms(schema, { root: { props: { title: 'T' } } })).toBe(false)
  })

  it('是纯数据：能原样转成 JSON 交给模型接口，两次生成的结果相同', () => {
    const schema = fullSchema()
    expect(JSON.parse(JSON.stringify(schema))).toEqual(schema)
    expect(pageJsonSchema(coreRegistry)).toEqual(schema)
  })

  it('里面的每一个引用都指得到东西', () => {
    const schema = fullSchema()
    const refs: string[] = []
    eachSubschema(schema, (sub) => {
      if (typeof sub.$ref === 'string') refs.push(sub.$ref)
    })
    expect(refs.length).toBeGreaterThan(0)
    for (const ref of new Set(refs)) expect(() => resolveRef(schema, ref)).not.toThrow()
  })

  it('可以指定区块数量的上限', () => {
    const schema = pageJsonSchema(coreRegistry, { maxBlocks: 3 })
    const blocks = (n: number) => Array.from({ length: n }, (_, i) => modelBlock('富文本', `rt${i}`))
    expect(conforms(schema, makePage(blocks(3)))).toBe(true)
    expect(conforms(schema, makePage(blocks(4)))).toBe(false)
  })

  it('不指定上限时也不是无限多：校验器不收的一千个区块，Schema 也不接受', () => {
    const blocks = Array.from({ length: 1000 }, (_, i) => modelBlock('富文本', `rt${i}`))
    expect(validatePageData(makePage(blocks), coreRegistry).ok).toBe(false)
    expect(conforms(fullSchema(), makePage(blocks))).toBe(false)
    expect(conforms(fullSchema(), makePage(blocks.slice(0, 5)))).toBe(true)
  })
})

describe('只包含指定的区块类型', () => {
  it('不指定时是注册表里的全部区块，每种恰好一份', () => {
    expect(blockTypes(fullSchema()).sort()).toEqual([...coreRegistry.types()].sort())
  })

  it('指定了类型就只有这几种', () => {
    const wanted = [T('主视觉'), T('富文本'), T('询价表单')]
    expect(blockTypes(pageJsonSchema(coreRegistry, { types: wanted })).sort()).toEqual([...wanted].sort())
    expect(blockTypes(pageJsonSchema(coreRegistry, { types: [T('规格表')] }))).toEqual([T('规格表')])
  })

  it('没指定的类型，放在页面上不符合', () => {
    const schema = pageJsonSchema(coreRegistry, { types: [T('区段'), T('富文本')] })
    expect(conforms(schema, makePage([modelBlock('富文本', 'rt1')]))).toBe(true)
    expect(conforms(schema, makePage([section('sec1', [modelBlock('富文本', 'rt1')])]))).toBe(true)
    expect(conforms(schema, makePage([modelBlock('主视觉', 'hero1')]))).toBe(false)
    expect(conforms(schema, makePage([modelBlock('富文本', 'rt1'), modelBlock('询价表单', 'form1')]))).toBe(false)
  })

  it('没指定的类型，藏在插槽里也不符合', () => {
    const schema = pageJsonSchema(coreRegistry, { types: [T('区段'), T('富文本')] })
    expect(conforms(schema, makePage([section('sec1', [modelBlock('主视觉', 'hero1')])]))).toBe(false)
    expect(conforms(schema, makePage([section('sec1', [section('sec2', [modelBlock('询价表单', 'form1')])])]))).toBe(false)
    // 同样的页面，放开全部类型就符合
    expect(conforms(fullSchema(), makePage([section('sec1', [modelBlock('主视觉', 'hero1')])]))).toBe(true)
  })

  it('注册表里没有的类型，任何 Schema 都不接受', () => {
    for (const type of ['RawHtml', 'Html', 'Script', 'CustomCode', 'Iframe']) {
      const page = makePage([{ type, props: { id: 'x1', html: '<script>alert(1)</script>' } }])
      expect({ type, ok: conforms(fullSchema(), page) }).toEqual({ type, ok: false })
    }
  })

  it('类型名区分大小写', () => {
    const hero = modelBlock('主视觉', 'hero1')
    expect(conforms(fullSchema(), makePage([hero]))).toBe(true)
    expect(conforms(fullSchema(), makePage([{ ...hero, type: hero.type.toLowerCase() }]))).toBe(false)
    expect(conforms(fullSchema(), makePage([{ ...hero, type: hero.type.toUpperCase() }]))).toBe(false)
  })

  it.each([
    ['只写了不存在的类型', ['NoSuchBlock']],
    ['大小写不对的类型名', [T('主视觉').toLowerCase()]],
    ['空清单', []],
  ])('%s：要么报错，要么一个区块都不接受——不能反而放开成全部类型', (_name, types) => {
    expect(acceptedTypes(() => pageJsonSchema(coreRegistry, { types }))).toEqual([])
  })

  it('清单里夹着不存在的类型，也不会多出别的区块：要么报错，要么只接受清单里存在的那一种', () => {
    const accepted = acceptedTypes(() => pageJsonSchema(coreRegistry, { types: [T('主视觉'), 'NoSuchBlock'] }))
    expect(accepted.filter((type) => type !== T('主视觉'))).toEqual([])
  })

  it('空的注册表生成不出可用的 Schema：要么报错，要么一个区块都不接受', () => {
    expect(acceptedTypes(() => pageJsonSchema(createRegistry([])))).toEqual([])
  })
})

describe('插槽指向区块定义', () => {
  const withSlots = CORE_BLOCKS.filter((d) => (d.slots ?? []).length > 0)

  it('首批区块里有带插槽的容器', () => {
    expect(withSlots.map((d) => d.label['zh-CN']).sort()).toEqual(expect.arrayContaining(['区段', '分栏']))
  })

  it.each(withSlots.flatMap((d) => (d.slots ?? []).map((s) => [d.type, s] as const)))('%s 的插槽 %s 是数组，元素用引用指回页面上的区块定义', (type, slotName) => {
    const schema = fullSchema()
    const slotSchema = deref(schema, propertiesOf(propsSchemaFor(schema, type))[slotName])
    expect(slotSchema.type).toBe('array')
    // 用引用，而不是把定义抄一份：区块可以一层套一层
    expect(isObject(slotSchema.items) && typeof slotSchema.items.$ref === 'string').toBe(true)
    expect(deref(schema, slotSchema.items)).toBe(deref(schema, contentSchema(schema).items))
  })

  it('插槽里能放的区块，就是页面上能放的那些；指定了类型时插槽也跟着收窄', () => {
    for (const schema of [fullSchema(), pageJsonSchema(coreRegistry, { types: [T('区段'), T('分栏'), T('富文本')] })]) {
      const allowed = blockTypes(schema).sort()
      for (const def of withSlots.filter((d) => allowed.includes(d.type))) {
        for (const slotName of def.slots ?? []) {
          const slotSchema = deref(schema, propertiesOf(propsSchemaFor(schema, def.type))[slotName])
          expect(
            alternatives(schema, slotSchema.items)
              .map((b) => blockTypeOf(schema, b))
              .sort(),
          ).toEqual(allowed)
        }
      }
    }
  })

  it('插槽里的区块按区块定义检查，一层套一层都查得到', () => {
    const schema = fullSchema()
    const nested = (leaf: unknown) => makePage([section('s1', [modelBlock('分栏', 'c1', { second: [section('s2', [leaf])] })])])
    expect(violations(schema, schema, nested(modelBlock('富文本', 'rt1')))).toEqual([])
    const bad: readonly (readonly [string, unknown])[] = [
      ['不认识的区块', { type: 'RawHtml', props: { id: 'x1', html: '<script>alert(1)</script>' } }],
      ['没有编号的区块', { type: T('富文本'), props: structuredClone(byZh('富文本').defaults) }],
      ['属性不对的区块', modelBlock('主视觉', 'hero1', { headline: 42 })],
      ['多了属性的区块', modelBlock('主视觉', 'hero1', { onclick: 'alert(1)' })],
      ['一段文字', 'stray text'],
      ['HTML 字符串', '<div>hello</div>'],
      ['数字', 42],
      ['空值', null],
      ['空对象', {}],
      ['富文本的段落（不是区块）', { type: 'p', children: [{ text: 'hello' }] }],
    ]
    for (const [name, leaf] of bad) expect({ name, ok: conforms(schema, nested(leaf)) }).toEqual({ name, ok: false })
  })

  it('插槽必须是数组', () => {
    const schema = fullSchema()
    expect(conforms(schema, makePage([modelBlock('区段', 'sec1', { [SECTION_SLOT]: 'nothing' })]))).toBe(false)
    expect(conforms(schema, makePage([modelBlock('区段', 'sec1', { [SECTION_SLOT]: modelBlock('富文本', 'rt1') })]))).toBe(false)
  })
})

describe('id 必填', () => {
  it.each(CORE_BLOCKS.map((d) => [d.type] as const))('%s：属性里的 id 必填，是字符串', (type) => {
    const schema = fullSchema()
    const props = propsSchemaFor(schema, type)
    expect(props.required).toEqual(expect.arrayContaining(['id']))
    expect(deref(schema, propertiesOf(props).id).type).toBe('string')
  })

  it.each(CORE_BLOCKS.map((d) => [d.type] as const))('%s：区块这一层 type 和 props 必填', (type) => {
    const block = blockSchemaFor(fullSchema(), type)
    expect([...(block.required as string[])].sort()).toEqual(['props', 'type'])
  })

  it.each(CORE_BLOCKS.map((d) => [d.type, d] as const))('%s：带编号的默认实例符合，去掉编号就不符合', (_type, def) => {
    const schema = fullSchema()
    const props = structuredClone(def.defaults) as Record<string, unknown>
    expect(violations(schema, schema, makePage([{ type: def.type, props: { ...props, id: 'b1' } }]))).toEqual([])
    expect(conforms(schema, makePage([{ type: def.type, props }]))).toBe(false)
  })

  it.each([
    ['数字', 7],
    ['空值', null],
    ['空字符串', ''],
    ['带空格', 'my block'],
    ['带标签', '<script>'],
    ['带斜杠', 'a/b'],
    ['对象', { id: 'x' }],
  ])('编号是%s不符合', (_name, id) => {
    expect(conforms(fullSchema(), makePage([modelBlock('富文本', id as string)]))).toBe(false)
  })

  it('只有类型没有属性、只有属性没有类型，都不符合', () => {
    const schema = fullSchema()
    expect(conforms(schema, makePage([{ type: T('富文本') }]))).toBe(false)
    expect(conforms(schema, makePage([{ props: modelBlock('富文本', 'rt1').props }]))).toBe(false)
  })
})

describe('不允许多余属性（C1-07：没有塞自定义代码的口子）', () => {
  it('Schema 里每一个带成员定义的对象，都写明不允许多余的成员', () => {
    const schema = fullSchema()
    const open: string[] = []
    let checked = 0
    eachSubschema(schema, (sub, path) => {
      if (!isObject(sub.properties)) return
      checked++
      if (sub.additionalProperties !== false) open.push(path)
    })
    expect(open).toEqual([])
    // 页面、root、root.props，再加每个区块的两层，至少这么多
    expect(checked).toBeGreaterThanOrEqual(3 + CORE_BLOCKS.length * 2)
  })

  it.each([
    ['页面这一层', (p: Json) => void (p.scripts = ['https://evil.example/x.js'])],
    ['页面这一层的 zones', (p: Json) => void (p.zones = { 'sec1:children': [{ type: 'RawHtml', props: { id: 'x', html: '<b>x</b>' } }] })],
    ['root 这一层', (p: Json) => void ((p.root as Json).head = '<script>alert(1)</script>')],
    ['页面属性里', (p: Json) => void (((p.root as Json).props as Json).customCss = 'body{display:none}')],
    ['区块这一层', (p: Json) => void (((p.content as Json[])[0] as Json).html = '<div>x</div>')],
    ['区块属性里', (p: Json) => void ((((p.content as Json[])[0] as Json).props as Json).onclick = 'alert(1)')],
    ['区块属性里的按钮上', (p: Json) => void (((((p.content as Json[])[0] as Json).props as Json).primaryAction as Json).onclick = 'alert(1)')],
    ['按钮的链接上', (p: Json) => void ((((((p.content as Json[])[0] as Json).props as Json).primaryAction as Json).link as Json).href = 'javascript:alert(1)')],
    ['图片上', (p: Json) => void ((((((p.content as Json[])[0] as Json).props as Json).media as Json).image as Json).src = 'https://evil.example/t.gif')],
    ['插槽里的区块属性里', (p: Json) => void (((((((p.content as Json[])[1] as Json).props as Json)[SECTION_SLOT] as Json[])[0] as Json).props as Json).style = 'position:fixed')],
  ])('%s多了成员：不符合', (_name, tamper) => {
    const schema = fullSchema()
    const page = structuredClone(richPage()) as unknown as Json
    expect(violations(schema, schema, page)).toEqual([])
    tamper(page)
    expect(conforms(schema, page)).toBe(false)
  })

  it('事实引用里夹带字面量：不符合', () => {
    const schema = fullSchema()
    const ok = makePage([modelBlock('规格表', 'st1', { source: { kind: 'rows', rows: [{ label: 'Rated power', value: { $fact: uuid(1) } }] } })])
    const smuggled = makePage([modelBlock('规格表', 'st1', { source: { kind: 'rows', rows: [{ label: 'Rated power', value: { $fact: uuid(1), text: '50 W' } }] } })])
    expect(violations(schema, schema, ok)).toEqual([])
    expect(conforms(schema, smuggled)).toBe(false)
  })
})

describe('Schema 与校验器出自同一份结构（C1-02）', () => {
  it('一页像样的内容：Schema 接受，校验器也接受', () => {
    const page = richPage()
    expect(violations(fullSchema(), fullSchema(), page)).toEqual([])
    const validation = validatePageData(page, coreRegistry)
    expect(validation.issues).toEqual([])
    expect(validation.factRefs.map((f) => f.factId).sort()).toEqual([uuid(1), uuid(2), uuid(3), uuid(4)])
  })

  it.each(CORE_BLOCKS.map((d) => [d.type, d] as const))('%s 的默认实例：Schema 接受，校验器也接受', (_type, def) => {
    const page = makePage([{ type: def.type, props: { ...(structuredClone(def.defaults) as Record<string, unknown>), id: 'b1' } }])
    expect(violations(fullSchema(), fullSchema(), page)).toEqual([])
    expect(validatePageData(page, coreRegistry).issues).toEqual([])
  })

  it.each([
    ['不认识的区块', () => makePage([{ type: 'RawHtml', props: { id: 'x1', html: '<script>alert(1)</script>' } }])],
    ['缺必填属性', () => makePage([{ type: T('主视觉'), props: { id: 'hero1', media: { kind: 'none' }, align: 'start' } }])],
    ['属性类型不对', () => makePage([modelBlock('主视觉', 'hero1', { headline: 42 })])],
    ['枚举值不在可选范围内', () => makePage([modelBlock('主视觉', 'hero1', { align: 'diagonal' })])],
    ['文案超长（C2-08）', () => makePage([modelBlock('主视觉', 'hero1', { headline: 'x'.repeat(5000) })])],
    ['必填的文案是空的', () => makePage([modelBlock('主视觉', 'hero1', { headline: '' })])],
    ['多了属性', () => makePage([modelBlock('主视觉', 'hero1', { customHtml: '<div>x</div>' })])],
    ['没有编号', () => makePage([{ type: T('富文本'), props: structuredClone(byZh('富文本').defaults) }])],
    ['插槽里塞了文字', () => makePage([section('sec1', ['stray text'])])],
    ['规格表的值写成数字加单位的字面量（C2-03）', () => makePage([modelBlock('规格表', 'st1', { source: { kind: 'rows', rows: [{ label: 'Rated power', value: '50 W' }] } })])],
    ['规格表的值写成数字', () => makePage([modelBlock('规格表', 'st1', { source: { kind: 'rows', rows: [{ label: 'Rated power', value: 50 }] } })])],
    ['工厂数字写成字面量', () => makePage([modelBlock('工厂数字', 'fs1', { items: [{ label: 'Workers', value: '200+' }] })])],
    ['证书写成名称', () => makePage([modelBlock('证书墙', 'cw1', { source: { kind: 'selected', certificates: ['ISO 9001'] } })])],
    ['事实编号不是 UUID', () => makePage([modelBlock('工厂数字', 'fs1', { items: [{ label: 'Workers', value: { $fact: 'worker-count' } }] })])],
    ['视频来源不在白名单里', () => makePage([modelBlock('视频', 'v1', { video: { provider: 'bilibili', videoId: 'BV1xx411c7mD' } })])],
    ['视频编号填了整条网址', () => makePage([modelBlock('视频', 'v1', { video: { provider: 'youtube', videoId: 'https://youtu.be/dQw4w9WgXcQ' } })])],
    ['图片用外部地址', () => makePage([modelBlock('图片', 'img1', { image: { src: 'https://evil.example/a.png', alt: '' } })])],
    ['富文本写成 HTML 字符串', () => makePage([modelBlock('富文本', 'rt1', { content: '<p>Hello</p>' })])],
    ['链接种类不认识', () => makePage([modelBlock('行动号召条', 'cta1', { action: { label: 'Go', link: { kind: 'html', html: '<a href="#">x</a>' } } })])],
    ['页面没有标题', () => ({ root: { props: {} }, content: [] })],
    ['页面上多了成员', () => ({ ...makePage([]), scripts: [] })],
  ])('%s：Schema 不接受，校验器也不接受', (_name, build) => {
    const page = build()
    expect(conforms(fullSchema(), page)).toBe(false)
    expect(validatePageData(page, coreRegistry).ok).toBe(false)
  })

  it('Schema 表达不了的检查（文案里的 HTML、链接协议）仍由校验器把关', () => {
    // JSON Schema 只管形状；这两条它拦不拦都行，但过了 Schema 之后校验器必须拦下
    for (const page of [makePage([modelBlock('主视觉', 'hero1', { headline: '<b>Best</b> lights' })]), makePage([modelBlock('行动号召条', 'cta1', { action: { label: 'Go', link: { kind: 'url', href: 'javascript:alert(1)' } } })])]) {
      expect(validatePageData(page, coreRegistry).ok).toBe(false)
    }
  })
})

describe('改过属性的区块（C1-08）', () => {
  // 卡片改过一次属性：第 1 版叫 title，第 2 版改名 heading 并加了 body
  const Card = defineBlock({
    type: 'Card',
    version: 2,
    group: 'content',
    label: { 'zh-CN': '卡片', en: 'Card' },
    props: z.strictObject({ heading: plainText(80, 1), body: plainText(200) }),
    defaults: { heading: 'Heading', body: '' },
    migrations: { 1: ({ title, ...rest }) => ({ ...rest, heading: title, body: '' }) },
  }) as unknown as BlockDefinition
  const Box = defineBlock({
    type: 'Box',
    version: 1,
    group: 'layout',
    label: { 'zh-CN': '盒子', en: 'Box' },
    props: z.strictObject({ children: slot() }),
    defaults: { children: [] },
    slots: ['children'],
  }) as unknown as BlockDefinition
  const registry: BlockRegistry = createRegistry([Card, Box])
  const schema = (): Json => pageJsonSchema(registry)

  it('Schema 描述的是当前版本的属性：旧版本的写法不符合', () => {
    expect(conforms(schema(), makePage([{ type: 'Card', props: { id: 'c1', title: 'Old' } }]))).toBe(false)
    expect(Object.keys(propertiesOf(propsSchemaFor(schema(), 'Card'))).sort()).toEqual(expect.arrayContaining(['body', 'heading', 'id']))
  })

  it('没改过属性的区块：照着 Schema 写出来的，校验器认', () => {
    const page = makePage([{ type: 'Box', props: { id: 'b1', children: [{ type: 'Box', props: { id: 'b2', children: [] } }] } }])
    expect(violations(schema(), schema(), page)).toEqual([])
    expect(validatePageData(page, registry).issues).toEqual([])
  })

  it('改过属性的区块：照着 Schema 写出来的当前版本，校验器也要认（模型输出过了 Schema 之后直接进校验器）', () => {
    const current = { heading: 'Hello', body: 'World' }
    // 模型输出可能的写法：不带版本号，或者带上当前版本号；放在顶层，或者放在插槽里
    const candidates = [
      { type: 'Card', props: { id: 'c1', ...current } },
      { type: 'Card', props: { id: 'c1', _v: 2, ...current } },
      { type: 'Box', props: { id: 'b1', children: [{ type: 'Card', props: { id: 'c1', ...current } }] } },
      { type: 'Box', props: { id: 'b1', _v: 1, children: [{ type: 'Card', props: { id: 'c1', _v: 2, ...current } }] } },
    ]
    // 至少有一种写法是 Schema 允许的；凡是 Schema 允许的写法，校验器都不该再挑出毛病
    const accepted = candidates.filter((block) => conforms(schema(), makePage([block])))
    expect(accepted.length).toBeGreaterThan(0)
    const rejectedByValidator = accepted.map((block) => ({ block, issues: validatePageData(makePage([block]), registry).issues })).filter((r) => r.issues.length > 0)
    expect(rejectedByValidator).toEqual([])
  })
})

describe('Schema 写明每个区块的当前版本号（裁定 R-021）', () => {
  // R-021：没写 _v 的区块一律按第 1 版。导出给模型的 Schema 里，props._v 是 { const: 当前版本 }；
  // 升过版本的区块 _v 必填（否则模型照 Schema 写出的当前结构会被校验器当成第 1 版），第 1 版的区块可写可不写。
  const Card = defineBlock({
    type: 'Card',
    version: 2,
    group: 'content',
    label: { 'zh-CN': '卡片', en: 'Card' },
    props: z.strictObject({ heading: plainText(80, 1), body: plainText(200) }),
    defaults: { heading: 'Heading', body: '' },
    migrations: { 1: ({ title, ...rest }) => ({ ...rest, heading: title, body: '' }) },
  }) as unknown as BlockDefinition
  const Tile = defineBlock({
    type: 'Tile',
    version: 3,
    group: 'content',
    label: { 'zh-CN': '磁贴', en: 'Tile' },
    props: z.strictObject({ caption: plainText(80, 1) }),
    defaults: { caption: 'Caption' },
    migrations: { 1: (p) => p, 2: (p) => p },
  }) as unknown as BlockDefinition
  const Box = defineBlock({
    type: 'Box',
    version: 1,
    group: 'layout',
    label: { 'zh-CN': '盒子', en: 'Box' },
    props: z.strictObject({ children: slot() }),
    defaults: { children: [] },
    slots: ['children'],
  }) as unknown as BlockDefinition
  const registry: BlockRegistry = createRegistry([Card, Tile, Box])
  const schema = (): Json => pageJsonSchema(registry)
  const versionSchema = (root: Json, type: string): Json => deref(root, propertiesOf(propsSchemaFor(root, type))._v)
  const requiredOf = (root: Json, type: string): string[] => (propsSchemaFor(root, type).required as string[] | undefined) ?? []

  it.each(CORE_BLOCKS.map((d) => [d.type, d] as const))('%s：props._v 是 { const: 当前版本 }', (type, def) => {
    const root = fullSchema()
    expect(versionSchema(root, type)).toEqual({ const: def.version })
  })

  it.each(CORE_BLOCKS.map((d) => [d.type] as const))('%s 是第 1 版：_v 可写可不写，不在必填之列', (type) => {
    expect(requiredOf(fullSchema(), type)).not.toContain('_v')
  })

  it('升过版本的区块：_v 是 { const: 当前版本 }，而且必填', () => {
    const root = schema()
    expect(versionSchema(root, 'Card')).toEqual({ const: 2 })
    expect(versionSchema(root, 'Tile')).toEqual({ const: 3 })
    expect(requiredOf(root, 'Card')).toContain('_v')
    expect(requiredOf(root, 'Tile')).toContain('_v')
    expect(versionSchema(root, 'Box')).toEqual({ const: 1 })
    expect(requiredOf(root, 'Box')).not.toContain('_v')
  })

  it('照 Schema 套一遍：升过版本的区块只认写明当前版本号的写法', () => {
    const root = schema()
    const card = (props: Record<string, unknown>) => makePage([{ type: 'Card', props: { id: 'c1', heading: 'Hello', body: 'World', ...props } }])
    expect(violations(root, root, card({ _v: 2 }))).toEqual([])
    expect(conforms(root, card({}))).toBe(false)
    expect(conforms(root, card({ _v: 1 }))).toBe(false)
    expect(conforms(root, card({ _v: 3 }))).toBe(false)
    expect(conforms(root, card({ _v: '2' }))).toBe(false)
    const tile = (props: Record<string, unknown>) => makePage([{ type: 'Tile', props: { id: 't1', caption: 'Hi', ...props } }])
    expect(violations(root, root, tile({ _v: 3 }))).toEqual([])
    expect(conforms(root, tile({}))).toBe(false)
    expect(conforms(root, tile({ _v: 2 }))).toBe(false)
  })

  it('第 1 版的区块：不写版本号、写 1 都符合，写别的版本号不符合', () => {
    const root = schema()
    const box = (props: Record<string, unknown>) => makePage([{ type: 'Box', props: { id: 'b1', children: [], ...props } }])
    expect(violations(root, root, box({}))).toEqual([])
    expect(violations(root, root, box({ _v: 1 }))).toEqual([])
    expect(conforms(root, box({ _v: 2 }))).toBe(false)
    expect(conforms(root, box({ _v: 0 }))).toBe(false)
  })

  it('插槽里的升版区块同样要写明版本号', () => {
    const root = schema()
    const nested = (cardProps: Record<string, unknown>) => makePage([{ type: 'Box', props: { id: 'b1', children: [{ type: 'Card', props: { id: 'c1', heading: 'Hello', body: 'World', ...cardProps } }] } }])
    expect(violations(root, root, nested({ _v: 2 }))).toEqual([])
    expect(conforms(root, nested({}))).toBe(false)
  })

  it('Schema 认的写法校验器都认；Schema 不认的“升版区块不写版本号”，校验器同样当作第 1 版的旧数据拦下（outdated_block）', () => {
    const root = schema()
    const current = makePage([{ type: 'Card', props: { id: 'c1', _v: 2, heading: 'Hello', body: 'World' } }])
    expect(conforms(root, current)).toBe(true)
    expect(validatePageData(current, registry).issues).toEqual([])
    const unversioned = makePage([{ type: 'Card', props: { id: 'c1', heading: 'Hello', body: 'World' } }])
    expect(conforms(root, unversioned)).toBe(false)
    const r = validatePageData(unversioned, registry)
    expect(r.ok).toBe(false)
    expect(r.issues.map((i) => [i.code, i.pointer])).toEqual(expect.arrayContaining([['outdated_block', '/content/0/props/_v']]))
  })
})

describe('单个区块的属性结构（给编辑器生成字段）', () => {
  it.each(CORE_BLOCKS.map((d) => [d.type, d] as const))('%s：属性清单与 Zod 结构一致，不含 id 和 _v，不允许多余成员', (_type, def) => {
    const schema = blockPropsJsonSchema(def)
    expect(schema.type).toBe('object')
    expect(schema.additionalProperties).toBe(false)
    const names = Object.keys(propertiesOf(schema)).sort()
    expect(names).toEqual(Object.keys(def.props.shape).sort())
    expect(names).not.toContain('id')
    expect(names).not.toContain('_v')
  })

  it.each(CORE_BLOCKS.map((d) => [d.type, d] as const))('%s：哪些属性必填，与 Zod 结构一致', (_type, def) => {
    const required = new Set((blockPropsJsonSchema(def).required as string[] | undefined) ?? [])
    for (const key of Object.keys(def.props.shape)) {
      const without = structuredClone(def.defaults) as Record<string, unknown>
      delete without[key]
      // 默认值里去掉这一项之后还能不能通过 Zod：通不过就是必填
      const zodRequires = !def.props.safeParse(without).success
      expect({ key, required: required.has(key) }).toEqual({ key, required: zodRequires })
    }
  })

  it.each(CORE_BLOCKS.filter((d) => (d.slots ?? []).length > 0).flatMap((d) => (d.slots ?? []).map((s) => [d.type, s, d] as const)))('%s 的插槽 %s 是区块引用的数组', (_type, slotName, def) => {
    const slotSchema = propertiesOf(blockPropsJsonSchema(def))[slotName]
    expect(isObject(slotSchema) && slotSchema.type).toBe('array')
    expect(isObject(slotSchema) && isObject(slotSchema.items) && typeof slotSchema.items.$ref).toBe('string')
  })

  it('绑定事实的值在 Schema 里只能是事实引用（C2-03）', () => {
    const wrap = (def: BlockDefinition): Json => ({ ...blockPropsJsonSchema(def), $defs: { block: false } })
    const spec = wrap(byZh('规格表'))
    expect(conforms(spec, { ...structuredClone(byZh('规格表').defaults), source: { kind: 'rows', rows: [{ label: 'Rated power', value: { $fact: uuid(1) } }] } })).toBe(true)
    expect(conforms(spec, { ...structuredClone(byZh('规格表').defaults), source: { kind: 'rows', rows: [{ label: 'Rated power', value: '50 W' }] } })).toBe(false)
    const stats = wrap(byZh('工厂数字'))
    expect(conforms(stats, { ...structuredClone(byZh('工厂数字').defaults), items: [{ label: 'Workers', value: { $fact: uuid(2) } }] })).toBe(true)
    expect(conforms(stats, { ...structuredClone(byZh('工厂数字').defaults), items: [{ label: 'Workers', value: 200 }] })).toBe(false)
    const certs = wrap(byZh('证书墙'))
    expect(conforms(certs, { ...structuredClone(byZh('证书墙').defaults), source: { kind: 'selected', certificates: [{ $fact: uuid(3) }] } })).toBe(true)
    expect(conforms(certs, { ...structuredClone(byZh('证书墙').defaults), source: { kind: 'selected', certificates: ['CE'] } })).toBe(false)
  })

  it('生成 Schema 不改区块定义', () => {
    for (const def of CORE_BLOCKS) {
      const before = JSON.stringify(def.defaults)
      const first = blockPropsJsonSchema(def)
      first.properties = {}
      first.required = []
      expect(Object.keys(propertiesOf(blockPropsJsonSchema(def))).sort()).toEqual(Object.keys(def.props.shape).sort())
      expect(JSON.stringify(def.defaults)).toBe(before)
      expect(def.props.safeParse(def.defaults).success).toBe(true)
    }
  })
})

describe('区块目录（给模型的提示词和编辑器的侧栏）', () => {
  const catalog = blockCatalog(coreRegistry)
  const entry = (zh: string) => {
    const found = catalog.find((c) => c.type === T(zh))
    if (!found) throw new Error(`目录里没有“${zh}”`)
    return found
  }

  it('注册表里的每个区块各一条，内容与区块定义一致', () => {
    expect(catalog.map((c) => c.type).sort()).toEqual([...coreRegistry.types()].sort())
    for (const def of CORE_BLOCKS) {
      const c = catalog.find((x) => x.type === def.type)
      expect(c).toEqual({
        type: def.type,
        group: def.group,
        label: def.label,
        version: def.version,
        slots: def.slots ?? [],
        variants: def.variants ?? [],
        requires: def.requires ?? [],
        inquiryEntry: def.inquiryEntry ?? false,
      })
    }
  })

  it('每条都有中英文名称', () => {
    for (const c of catalog) {
      expect(c.label['zh-CN'].trim()).not.toBe('')
      expect(c.label.en.trim()).not.toBe('')
    }
  })

  it('询价表单和底部询盘条标成询盘入口，别的不标（C1-06）', () => {
    expect(entry('询价表单').inquiryEntry).toBe(true)
    expect(entry('底部询盘条').inquiryEntry).toBe(true)
    for (const zh of ['区段', '主视觉', '富文本', '规格表', '证书墙', '图片']) expect({ zh, inquiryEntry: entry(zh).inquiryEntry }).toEqual({ zh, inquiryEntry: false })
  })

  it('容器写明有哪些插槽', () => {
    expect(entry('区段').slots.length).toBeGreaterThan(0)
    expect(entry('分栏').slots.length).toBeGreaterThan(1)
    expect(entry('富文本').slots).toEqual([])
  })

  it('证书墙写明前置条件：租户要有已确认的证书（C2-06：没有就不放）', () => {
    expect(entry('证书墙').requires).toContain('certificates')
    expect(entry('富文本').requires).toEqual([])
  })

  it('是纯数据，能原样放进提示词', () => {
    expect(JSON.parse(JSON.stringify(catalog))).toEqual(catalog)
  })

  it('空的注册表给出空的目录', () => {
    expect(blockCatalog(createRegistry([]))).toEqual([])
  })
})
