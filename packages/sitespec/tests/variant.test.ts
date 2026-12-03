// 验收测试（J2-03，C1-VAR）：区块实例级的变体 _variant。
// 目标行为：变体原来只能按主题挑（theme.blockVariants / theme.layout.hero）；现在单个区块实例可以带保留属性 _variant，
// 商户或模型的 JSON 补丁能只改某一页上某一个区块的版式。
//   - 格式 /^[a-z][a-z0-9-]{1,39}$/，可选；不写就是原来的行为。
//   - 校验：_variant 不交给区块自己的属性结构；值必须在定义的 variants 里，否则报 unknown_variant（指针 <区块>/props/_variant）。
//   - defineBlock：属性结构里声明 _variant 要被拒绝（和 id、_v 一样是保留键）。
//   - 迁移：_variant 原样保留，且不交给迁移函数。
//   - 受限补丁：改 _variant 走同一套校验；未知变体、锁定区块都报 validation_failed。
//   - 给模型的 JSON Schema：有变体的区块给出 _variant 的 enum，没有变体的区块不提供 _variant。

import { type AppError, isAppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  applyGuardedPatch,
  type BlockDefinition,
  type BlockProps,
  coreRegistry,
  createRegistry,
  defineBlock,
  type Issue,
  migratePageData,
  type PageData,
  type PageValidation,
  type PatchOp,
  pageJsonSchema,
  plainText,
  validatePageData,
} from '../src/index.ts'
import { byZh, deepFreeze, makeBlock, makePage, parentResolves } from './helpers.ts'

type Json = Record<string, unknown>

const errorsOf = (r: PageValidation, code?: string): Issue[] => r.issues.filter((i) => i.level === 'error' && (code === undefined || i.code === code))

/** Hero 的变体按 packages/sitespec/src/blocks/index.ts 现有的声明；不依赖以后新增的变体 */
const HERO_VARIANTS = ['full-bleed', 'split', 'boxed'] as const

/** 期望抛出 validation_failed 的应用错误；抛别的或不抛都算失败 */
function failure(fn: () => unknown): AppError {
  let thrown: unknown
  try {
    fn()
  } catch (e) {
    thrown = e
  }
  if (thrown === undefined) throw new Error('期望被拒绝，实际却成功了')
  if (!isAppError(thrown)) throw new Error(`期望 validation_failed 的应用错误，实际抛出的是 ${String(thrown)}`)
  expect(thrown.code).toBe('validation_failed')
  return thrown
}

// ---------------------------------------------------------------- 测试用的自定义区块

/** 属性结构是 strictObject、声明了变体：_variant 若被交给属性结构，就会因“多余的键”失败 */
const Tile = defineBlock({
  type: 'Tile',
  version: 1,
  group: 'content',
  label: { 'zh-CN': '磁贴', en: 'Tile' },
  props: z.strictObject({ title: plainText(80, 1) }),
  defaults: { title: 'Tile' },
  variants: ['plain', 'card-2'],
}) as unknown as BlockDefinition

/** 同样严格，但没有声明任何变体 */
const Plain = defineBlock({
  type: 'Plain',
  version: 1,
  group: 'content',
  label: { 'zh-CN': '素块', en: 'Plain' },
  props: z.strictObject({ text: plainText(80, 1) }),
  defaults: { text: 'Plain' },
}) as unknown as BlockDefinition

const customRegistry = createRegistry([Tile, Plain])

const heroWith = (id: string, variant?: unknown) => {
  const b = makeBlock('主视觉', id)
  if (variant !== undefined) (b.props as Record<string, unknown>)._variant = variant
  return b
}

// ---------------------------------------------------------------- 校验

describe('validatePageData：区块实例的 _variant', () => {
  it.each(HERO_VARIANTS)('Hero 带声明过的变体 %s：没有任何问题，数据原样返回', (variant) => {
    const input = makePage([heroWith('hero1', variant)])
    const r = validatePageData(input, coreRegistry)
    expect(r.issues).toEqual([])
    expect(r.ok).toBe(true)
    expect(r.data).toEqual(input)
    expect((r.data?.content[0]?.props as Json)._variant).toBe(variant)
  })

  it('不写 _variant 仍然合法（保持原来的行为）', () => {
    const r = validatePageData(makePage([heroWith('hero1')]), coreRegistry)
    expect(r.issues).toEqual([])
    expect(r.ok).toBe(true)
  })

  it('_variant 不交给区块自己的属性结构：严格的属性结构不会因它报 invalid_props', () => {
    const input = makePage([{ type: 'Tile', props: { id: 't1', _v: 1, title: 'Hello', _variant: 'card-2' } }])
    const r = validatePageData(input, customRegistry)
    expect(r.issues).toEqual([])
    expect(r.ok).toBe(true)
  })

  it('不在定义的变体清单里：报 unknown_variant，位置是 /content/0/props/_variant', () => {
    const input = makePage([heroWith('hero1', 'zigzag')])
    const r = validatePageData(input, coreRegistry)
    expect(r.ok).toBe(false)
    expect(r.data).toBeNull()
    const errs = errorsOf(r, 'unknown_variant')
    expect(errs.map((e) => e.pointer)).toEqual(['/content/0/props/_variant'])
    expect(errs[0]?.message.trim()).not.toBe('')
    expect(parentResolves(input, '/content/0/props/_variant')).toBe(true)
    // 未知变体不应被当成属性结构的问题
    expect(errorsOf(r, 'invalid_props')).toEqual([])
  })

  it('换成别的区块的变体（ProductGrid 的 overlay）也不行：只认本区块声明的', () => {
    const r = validatePageData(makePage([heroWith('hero1', 'overlay')]), coreRegistry)
    expect(r.ok).toBe(false)
    expect(errorsOf(r, 'unknown_variant').map((e) => e.pointer)).toEqual(['/content/0/props/_variant'])
  })

  it('区块定义没有声明任何变体时，带 _variant 一律报 unknown_variant', () => {
    const input = makePage([{ type: 'Plain', props: { id: 'p1', _v: 1, text: 'x', _variant: 'plain' } }])
    const r = validatePageData(input, customRegistry)
    expect(r.ok).toBe(false)
    expect(errorsOf(r, 'unknown_variant').map((e) => e.pointer)).toEqual(['/content/0/props/_variant'])
  })

  it('核心区块里没有变体的富文本带 _variant 也报 unknown_variant', () => {
    const rt = makeBlock('富文本', 'rt1', { _variant: 'boxed' })
    const r = validatePageData(makePage([makeBlock('主视觉', 'hero1'), rt]), coreRegistry)
    expect(r.ok).toBe(false)
    expect(errorsOf(r, 'unknown_variant').map((e) => e.pointer)).toEqual(['/content/1/props/_variant'])
  })

  it.each([
    ['首字母大写', 'Split'],
    ['空字符串', ''],
    ['数字', 3],
    ['只有一个字符', 's'],
    ['含空格', 'full bleed'],
    ['以数字开头', '1split'],
    ['含下划线', 'full_bleed'],
    ['超过 40 个字符', `a${'b'.repeat(40)}`],
    ['含 HTML', 'split"><script>'],
    ['null', null],
    ['对象', { name: 'split' }],
  ])('格式不对的 _variant 被拒绝（%s）', (_name, value) => {
    const input = makePage([{ type: 'Hero', props: { ...structuredClone(byZh('主视觉').defaults as Json), id: 'hero1', _v: 1, _variant: value } }])
    const r = validatePageData(input, coreRegistry)
    expect(r.ok).toBe(false)
    expect(r.data).toBeNull()
    const errs = errorsOf(r).filter((e) => e.code === 'invalid_shape' || e.code === 'unknown_variant')
    expect(errs.length).toBeGreaterThan(0)
  })

  it('插槽里的区块同样检查：区段 → 分栏里的 Hero 带未知变体，指针指到嵌套位置', () => {
    const input = makePage([
      makeBlock('区段', 'sec1', {
        children: [makeBlock('分栏', 'col1', { first: [heroWith('hero1', 'zigzag')], second: [] })],
      }),
    ])
    const r = validatePageData(input, coreRegistry)
    expect(r.ok).toBe(false)
    const ptr = '/content/0/props/children/0/props/first/0/props/_variant'
    expect(errorsOf(r, 'unknown_variant').map((e) => e.pointer)).toEqual([ptr])
    expect(parentResolves(input, ptr)).toBe(true)
  })

  it('插槽里的区块带声明过的变体是合法的', () => {
    const input = makePage([makeBlock('区段', 'sec1', { children: [heroWith('hero1', 'boxed')] })])
    const r = validatePageData(input, coreRegistry)
    expect(r.issues).toEqual([])
    expect(r.ok).toBe(true)
  })

  it('同一页上两个 Hero 可以各用各的变体', () => {
    const r = validatePageData(makePage([heroWith('hero1', 'split'), heroWith('hero2', 'boxed'), heroWith('hero3')]), coreRegistry)
    expect(r.issues).toEqual([])
    expect(r.ok).toBe(true)
  })
})

// ---------------------------------------------------------------- 定义

describe('defineBlock：_variant 是保留键', () => {
  it('属性结构里声明 _variant 的定义被拒绝', () => {
    expect(() =>
      defineBlock({
        type: 'BadVariant',
        version: 1,
        group: 'content',
        label: { 'zh-CN': '坏', en: 'Bad' },
        props: z.strictObject({ title: plainText(80, 1), _variant: z.string().optional() }),
        defaults: { title: 'x' },
        variants: ['a-b'],
      }),
    ).toThrow(/_variant/)
  })

  it('没有声明 _variant 的同一份定义仍然被接受（确认拒绝的原因就是 _variant）', () => {
    expect(() =>
      defineBlock({
        type: 'GoodVariant',
        version: 1,
        group: 'content',
        label: { 'zh-CN': '好', en: 'Good' },
        props: z.strictObject({ title: plainText(80, 1) }),
        defaults: { title: 'x' },
        variants: ['a-b'],
      }),
    ).not.toThrow()
  })
})

// ---------------------------------------------------------------- 迁移

describe('migratePageData：_variant 原样保留、不交给迁移函数', () => {
  const seen: BlockProps[] = []
  const Badge = defineBlock({
    type: 'Badge',
    version: 3,
    group: 'content',
    label: { 'zh-CN': '徽章', en: 'Badge' },
    props: z.strictObject({ heading: plainText(80, 1), note: plainText(80) }),
    defaults: { heading: 'H', note: '' },
    variants: ['round', 'square'],
    migrations: {
      1: (p: BlockProps): BlockProps => {
        seen.push(structuredClone(p))
        const { title, ...rest } = p
        return { ...rest, heading: title }
      },
      2: (p: BlockProps): BlockProps => {
        seen.push(structuredClone(p))
        return { ...p, note: 'v3' }
      },
    },
  }) as unknown as BlockDefinition
  const registry = createRegistry([Badge])

  it('从第 1 版升到第 3 版：迁移函数看不到 _variant，结果里 _variant 不变，且能通过校验', () => {
    seen.length = 0
    const input = deepFreeze({ root: { props: { title: 'P' } }, content: [{ type: 'Badge', props: { id: 'b1', _v: 1, title: 'Old', _variant: 'square' } }] }) as unknown as PageData
    const { data, changes } = migratePageData(input, registry)
    expect(seen.length).toBe(2)
    for (const p of seen) expect(Object.hasOwn(p, '_variant')).toBe(false)
    expect(data.content[0]).toEqual({ type: 'Badge', props: { id: 'b1', _v: 3, heading: 'Old', note: 'v3', _variant: 'square' } })
    expect(changes).toEqual([{ id: 'b1', type: 'Badge', from: 1, to: 3 }])
    const r = validatePageData(data, registry)
    expect(r.issues).toEqual([])
    expect(r.ok).toBe(true)
  })

  it('不需要迁移的区块：_variant 也原样保留', () => {
    const input = { root: { props: { title: 'P' } }, content: [{ type: 'Badge', props: { id: 'b1', _v: 3, heading: 'H', note: '', _variant: 'round' } }] } as unknown as PageData
    const { data, changes } = migratePageData(input, registry)
    expect(changes).toEqual([])
    expect((data.content[0]?.props as Json)._variant).toBe('round')
  })

  it('迁移跑两遍结果一样（重放只生效一次）', () => {
    const input = { root: { props: { title: 'P' } }, content: [{ type: 'Badge', props: { id: 'b1', _v: 1, title: 'Old', _variant: 'square' } }] } as unknown as PageData
    const once = migratePageData(input, registry).data
    const twice = migratePageData(once, registry)
    expect(twice.changes).toEqual([])
    expect(twice.data).toEqual(once)
  })
})

// ---------------------------------------------------------------- 受限补丁

describe('applyGuardedPatch：模型改单个区块的 _variant', () => {
  const basePage = (): PageData => makePage([heroWith('hero1'), makeBlock('富文本', 'rt1')]) as unknown as PageData
  const withVariant = (): PageData => makePage([heroWith('hero1', 'split'), makeBlock('富文本', 'rt1')]) as unknown as PageData

  it('add：给没有变体的 Hero 加上声明过的变体，被接受', () => {
    const { data } = applyGuardedPatch(deepFreeze(basePage()), [{ op: 'add', path: '/content/0/props/_variant', value: 'boxed' }] as PatchOp[], coreRegistry)
    expect((data.content[0]?.props as Json)._variant).toBe('boxed')
    // 别的区块不受影响
    expect(data.content[1]).toEqual(basePage().content[1])
  })

  it('replace：把 split 换成 boxed，被接受', () => {
    const { data } = applyGuardedPatch(deepFreeze(withVariant()), [{ op: 'replace', path: '/content/0/props/_variant', value: 'boxed' }] as PatchOp[], coreRegistry)
    expect((data.content[0]?.props as Json)._variant).toBe('boxed')
  })

  it('remove：去掉 _variant 回到主题默认，被接受', () => {
    const { data } = applyGuardedPatch(deepFreeze(withVariant()), [{ op: 'remove', path: '/content/0/props/_variant' }] as PatchOp[], coreRegistry)
    expect(Object.hasOwn(data.content[0]?.props as Json, '_variant')).toBe(false)
  })

  it('同一个补丁重放两次，结果和放一次一样', () => {
    const ops = [{ op: 'add', path: '/content/0/props/_variant', value: 'boxed' }] as PatchOp[]
    const once = applyGuardedPatch(deepFreeze(basePage()), ops, coreRegistry).data
    const twice = applyGuardedPatch(deepFreeze(structuredClone(once)), ops, coreRegistry).data
    expect(twice).toEqual(once)
  })

  it.each([
    ['add', basePage],
    ['replace', withVariant],
  ] as const)('%s 一个未知变体：validation_failed，问题里有 unknown_variant', (op, page) => {
    const error = failure(() => applyGuardedPatch(deepFreeze(page()), [{ op, path: '/content/0/props/_variant', value: 'zigzag' }] as PatchOp[], coreRegistry))
    const issues = ((error.details as { issues?: Issue[] } | undefined)?.issues ?? []) as Issue[]
    expect(issues.some((i) => i.code === 'unknown_variant' && i.pointer === '/content/0/props/_variant')).toBe(true)
  })

  it('格式不对的变体（大写）：validation_failed', () => {
    failure(() => applyGuardedPatch(deepFreeze(basePage()), [{ op: 'add', path: '/content/0/props/_variant', value: 'Split' }] as PatchOp[], coreRegistry))
  })

  it('给没有变体的富文本加 _variant：validation_failed', () => {
    failure(() => applyGuardedPatch(deepFreeze(basePage()), [{ op: 'add', path: '/content/1/props/_variant', value: 'boxed' }] as PatchOp[], coreRegistry))
  })

  it('锁定的区块不能改 _variant：validation_failed，并指出是哪个区块', () => {
    const ops = [{ op: 'replace', path: '/content/0/props/_variant', value: 'boxed' }] as PatchOp[]
    // 先确认不锁时同一个补丁是合法的，拒绝的原因只能是锁定
    expect(() => applyGuardedPatch(deepFreeze(withVariant()), ops, coreRegistry)).not.toThrow()
    const error = failure(() => applyGuardedPatch(deepFreeze(withVariant()), ops, coreRegistry, { lockedBlockIds: ['hero1'] }))
    expect((error.details as { lockedBlockIds?: string[] }).lockedBlockIds).toEqual(['hero1'])
  })

  it('锁定的区块不能被加上 _variant', () => {
    const ops = [{ op: 'add', path: '/content/0/props/_variant', value: 'split' }] as PatchOp[]
    const error = failure(() => applyGuardedPatch(deepFreeze(basePage()), ops, coreRegistry, { lockedBlockIds: ['hero1'] }))
    expect((error.details as { lockedBlockIds?: string[] }).lockedBlockIds).toEqual(['hero1'])
  })

  it('锁的是别的区块时，改 Hero 的 _variant 不受影响', () => {
    const { data } = applyGuardedPatch(deepFreeze(withVariant()), [{ op: 'replace', path: '/content/0/props/_variant', value: 'full-bleed' }] as PatchOp[], coreRegistry, {
      lockedBlockIds: ['rt1'],
    })
    expect((data.content[0]?.props as Json)._variant).toBe('full-bleed')
  })
})

// ---------------------------------------------------------------- 给模型的 JSON Schema

describe('pageJsonSchema：_variant 的约束', () => {
  const instanceOf = (schema: Json, type: string): Json => {
    const anyOf = ((schema.$defs as Json).block as Json).anyOf as Json[]
    const found = anyOf.find((s) => ((s.properties as Json).type as Json).const === type)
    if (!found) throw new Error(`Schema 里没有 ${type}`)
    return (found.properties as Json).props as Json
  }

  it('Hero 的 props 里有 _variant，enum 等于声明的变体清单，且不是必填', () => {
    const props = instanceOf(pageJsonSchema(coreRegistry), 'Hero')
    const v = (props.properties as Json)._variant as Json | undefined
    expect(v).toBeDefined()
    expect([...((v?.enum as string[]) ?? [])].sort()).toEqual([...HERO_VARIANTS].sort())
    expect((props.required as string[]) ?? []).not.toContain('_variant')
  })

  it('ProductGrid 的 _variant enum 是它自己的变体，不混进 Hero 的', () => {
    const props = instanceOf(pageJsonSchema(coreRegistry), 'ProductGrid')
    const v = (props.properties as Json)._variant as Json | undefined
    expect([...((v?.enum as string[]) ?? [])].sort()).toEqual([...(byZh('产品网格').variants ?? [])].sort())
    expect((v?.enum as string[]) ?? []).not.toContain('split')
  })

  it('没有变体的区块不提供 _variant（props 是封闭的，模型写了会被 Schema 拦下）', () => {
    const schema = pageJsonSchema(coreRegistry)
    for (const type of ['RichText', 'Section']) {
      const props = instanceOf(schema, type)
      expect(Object.hasOwn(props.properties as Json, '_variant')).toBe(false)
      expect(props.additionalProperties).toBe(false)
    }
  })

  it('自定义注册表：有变体的 Tile 给出 enum，没有变体的 Plain 不给', () => {
    const schema = pageJsonSchema(customRegistry)
    expect(((instanceOf(schema, 'Tile').properties as Json)._variant as Json).enum).toEqual(['plain', 'card-2'])
    expect(Object.hasOwn(instanceOf(schema, 'Plain').properties as Json, '_variant')).toBe(false)
  })
})
