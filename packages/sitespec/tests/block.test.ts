// 验收测试：区块定义的自检与注册表。
// 规格出处：C1-02（每个组件的属性结构用 Zod 只写一次）、C1-08（组件改属性时附迁移函数）、
//           C1“验收”（每个组件有结构定义、默认值）、C1“补充说明”（九个分组）。

import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { BLOCK_GROUPS, type BlockDefinition, type BlockProps, createRegistry, defineBlock, plainText, slot } from '../src/index.ts'

const props = z.strictObject({ title: plainText(80, 1), children: slot() })

/** 一份自洽的定义；下面每条用例只改坏其中一处 */
const good = () => ({
  type: 'Sample',
  version: 1,
  group: 'content' as const,
  label: { 'zh-CN': '示例', en: 'Sample' },
  props,
  defaults: { title: 'Title', children: [] as unknown[] },
  slots: ['children'] as const,
})

const addSubtitle = (p: BlockProps): BlockProps => ({ ...p, subtitle: '' })

describe('区块定义的自检', () => {
  it('自洽的定义被接受，内容原样返回', () => {
    const def = defineBlock(good())
    expect(def.type).toBe('Sample')
    expect(def.version).toBe(1)
    expect(def.group).toBe('content')
    expect(def.label).toEqual({ 'zh-CN': '示例', en: 'Sample' })
    expect(def.slots).toEqual(['children'])
    expect(def.props.safeParse(def.defaults).success).toBe(true)
    expect(def.props.safeParse({ title: '', children: [] }).success).toBe(false)
  })

  it.each([
    ['单个单词', 'Hero'],
    ['两个单词', 'SpecTable'],
    ['带数字', 'Columns3'],
  ])('类型名用大驼峰：接受 %s（%s）', (_name, type) => {
    expect(defineBlock({ ...good(), type }).type).toBe(type)
  })

  it.each([
    ['小写开头', 'hero'],
    ['全小写带连字符', 'spec-table'],
    ['带空格', 'Spec Table'],
    ['带下划线', 'Spec_Table'],
    ['带点号', 'Spec.Table'],
    ['带斜杠', 'Spec/Table'],
    ['数字开头', '3Columns'],
    ['空字符串', ''],
    ['中文', '规格表'],
    ['像标签', '<Hero>'],
  ])('类型名用大驼峰：拒绝%s', (_name, type) => {
    expect(() => defineBlock({ ...good(), type })).toThrow()
  })

  it.each([
    ['零', 0],
    ['负数', -1],
    ['小数', 1.5],
    ['不是数', Number.NaN],
    ['无穷大', Number.POSITIVE_INFINITY],
  ])('版本必须是从 1 开始的整数：拒绝%s', (_name, version) => {
    expect(() => defineBlock({ ...good(), version })).toThrow()
  })

  it('版本是字符串也被拒绝', () => {
    expect(() => defineBlock({ ...good(), version: '1' as unknown as number })).toThrow()
  })

  it.each([
    ['必填属性不满足下限', { title: '', children: [] }],
    ['缺必填属性', { children: [] }],
    ['属性类型不对', { title: 42, children: [] }],
    ['多了结构里没有的属性', { title: 'Title', children: [], color: 'red' }],
    ['文案里带 HTML', { title: '<b>Title</b>', children: [] }],
    ['插槽不是数组', { title: 'Title', children: 'none' }],
  ])('默认值必须满足属性结构：拒绝%s', (_name, defaults) => {
    expect(() => defineBlock({ ...good(), defaults: defaults as never })).toThrow()
  })

  it('插槽必须在属性结构里声明', () => {
    expect(() => defineBlock({ ...good(), slots: ['children', 'sidebar'] })).toThrow()
    expect(() => defineBlock({ ...good(), slots: ['sidebar'] })).toThrow()
  })

  it('没有插槽的区块不用写 slots', () => {
    const def = defineBlock({
      type: 'Leaf',
      version: 1,
      group: 'content',
      label: { 'zh-CN': '叶子', en: 'Leaf' },
      props: z.strictObject({ title: plainText(80, 1) }),
      defaults: { title: 'Title' },
    })
    expect(def.slots ?? []).toEqual([])
  })

  it.each([['id'], ['_v']])('属性结构里不许声明保留的 %s', (reserved) => {
    const withReserved = z.strictObject({ title: plainText(80, 1), [reserved]: z.string().optional() })
    expect(() =>
      defineBlock({
        type: 'Reserved',
        version: 1,
        group: 'content',
        label: { 'zh-CN': '保留字', en: 'Reserved' },
        props: withReserved,
        defaults: { title: 'Title' } as never,
      }),
    ).toThrow()
  })

  describe('迁移必须齐全（C1-08）', () => {
    const v3 = z.strictObject({ title: plainText(80, 1), subtitle: plainText(80), children: slot() })
    const base = () => ({ ...good(), version: 3, props: v3, defaults: { title: 'Title', subtitle: '', children: [] as unknown[] } })

    it('第 3 版带齐 1→2、2→3 两个迁移函数才被接受', () => {
      const def = defineBlock({ ...base(), migrations: { 1: addSubtitle, 2: (p) => p } })
      expect(def.version).toBe(3)
      expect(typeof def.migrations?.[1]).toBe('function')
      expect(typeof def.migrations?.[2]).toBe('function')
    })

    it('第 1 版不需要迁移函数', () => {
      expect(defineBlock(good()).version).toBe(1)
    })

    it.each([
      ['完全没写迁移', undefined],
      ['迁移表是空的', {}],
      ['缺 2→3', { 1: addSubtitle }],
      ['缺 1→2', { 2: addSubtitle }],
    ])('拒绝：%s', (_name, migrations) => {
      expect(() => defineBlock({ ...base(), ...(migrations ? { migrations } : {}) })).toThrow()
    })

    it('迁移表里放的不是函数也算缺', () => {
      expect(() => defineBlock({ ...base(), migrations: { 1: addSubtitle, 2: 'rename title' } as never })).toThrow()
    })

    it('迁移表里出现“从当前版本再往上升”的函数，说明版本号忘了加，拒绝', () => {
      expect(() => defineBlock({ ...base(), migrations: { 1: addSubtitle, 2: (p) => p, 3: (p) => p } })).toThrow()
      expect(() => defineBlock({ ...good(), migrations: { 1: addSubtitle } })).toThrow()
    })
  })
})

describe('分组', () => {
  it('与规格的组件清单一致：九个分组，互不重复', () => {
    expect(BLOCK_GROUPS).toHaveLength(9)
    expect(new Set(BLOCK_GROUPS).size).toBe(9)
  })
})

describe('注册表', () => {
  const sample = defineBlock(good()) as unknown as BlockDefinition
  const leaf = defineBlock({
    type: 'Leaf',
    version: 2,
    group: 'layout',
    label: { 'zh-CN': '叶子', en: 'Leaf' },
    props: z.strictObject({ title: plainText(80, 1) }),
    defaults: { title: 'Title' },
    migrations: { 1: (p) => p },
  }) as unknown as BlockDefinition

  it('按类型名查到定义', () => {
    const registry = createRegistry([sample, leaf])
    expect(registry.size).toBe(2)
    expect(registry.has('Sample')).toBe(true)
    expect(registry.has('Leaf')).toBe(true)
    expect(registry.get('Sample')?.type).toBe('Sample')
    expect(registry.get('Leaf')?.version).toBe(2)
    expect([...registry.types()].sort()).toEqual(['Leaf', 'Sample'])
    expect(
      registry
        .list()
        .map((d) => d.type)
        .sort(),
    ).toEqual(['Leaf', 'Sample'])
  })

  it('查不到的类型返回空，类型名区分大小写', () => {
    const registry = createRegistry([sample])
    expect(registry.has('Leaf')).toBe(false)
    expect(registry.get('Leaf')).toBeUndefined()
    expect(registry.has('sample')).toBe(false)
    expect(registry.get('SAMPLE')).toBeUndefined()
  })

  it.each([['constructor'], ['__proto__'], ['toString'], ['hasOwnProperty'], ['prototype']])('对象原型上的名字 %s 不会被当成区块类型', (name) => {
    const registry = createRegistry([sample])
    expect(registry.has(name)).toBe(false)
    expect(registry.get(name)).toBeUndefined()
  })

  it('拒绝重名的区块', () => {
    const twin = defineBlock({ ...good(), label: { 'zh-CN': '另一个示例', en: 'Another sample' } }) as unknown as BlockDefinition
    expect(() => createRegistry([sample, twin])).toThrow()
    expect(() => createRegistry([sample, leaf, sample])).toThrow()
  })

  it('空的注册表也能建', () => {
    const registry = createRegistry([])
    expect(registry.size).toBe(0)
    expect(registry.types()).toEqual([])
    expect(registry.list()).toEqual([])
  })
})
