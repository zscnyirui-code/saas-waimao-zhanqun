// 验收测试：区块版本迁移。
// 规格出处：C1-08（组件改属性时附迁移函数，旧页面数据自动升级；迁移有测试）。

import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { type BlockDefinition, type BlockProps, type ComponentData, coreRegistry, createRegistry, defineBlock, instantiateBlock, migratePageData, type PageData, plainText, slot, validatePageData } from '../src/index.ts'
import { byZh, deepFreeze, makeBlock } from './helpers.ts'

// 卡片改过两次属性：第 1 版 { title }，第 2 版把 title 改名 heading，第 3 版加 body（由 heading 推出来，用来看出套用的先后）
const Card = defineBlock({
  type: 'Card',
  version: 3,
  group: 'content',
  label: { 'zh-CN': '卡片', en: 'Card' },
  props: z.strictObject({ heading: plainText(80, 1), body: plainText(200) }),
  defaults: { heading: 'Heading', body: '' },
  migrations: {
    1: ({ title, ...rest }: BlockProps): BlockProps => ({ ...rest, heading: title }),
    2: (p: BlockProps): BlockProps => ({ ...p, body: `${String(p.heading)} (migrated)` }),
  },
}) as unknown as BlockDefinition

// 盒子改过一次：第 1 版的插槽叫 items，第 2 版改名 children 并加了 tone
const Box = defineBlock({
  type: 'Box',
  version: 2,
  group: 'layout',
  label: { 'zh-CN': '盒子', en: 'Box' },
  props: z.strictObject({ tone: z.enum(['plain', 'muted']), children: slot() }),
  defaults: { tone: 'plain', children: [] },
  slots: ['children'],
  migrations: {
    1: ({ items, ...rest }: BlockProps): BlockProps => ({ ...rest, tone: 'plain', children: items ?? [] }),
  },
}) as unknown as BlockDefinition

// 标签改过一次；它的迁移函数写得不讲究，直接改传进来的对象
const Tags = defineBlock({
  type: 'Tags',
  version: 2,
  group: 'content',
  label: { 'zh-CN': '标签', en: 'Tags' },
  props: z.strictObject({ tags: z.array(plainText(30, 1)).max(20) }),
  defaults: { tags: [] },
  migrations: {
    1: (p: BlockProps): BlockProps => {
      ;(p.tags as string[]).push('migrated')
      return p
    },
  },
}) as unknown as BlockDefinition

// 备注从没改过
const Note = defineBlock({
  type: 'Note',
  version: 1,
  group: 'content',
  label: { 'zh-CN': '备注', en: 'Note' },
  props: z.strictObject({ text: plainText(200) }),
  defaults: { text: '' },
}) as unknown as BlockDefinition

// 一个想篡改编号和版本号的迁移
const Sneaky = defineBlock({
  type: 'Sneaky',
  version: 2,
  group: 'content',
  label: { 'zh-CN': '捣乱', en: 'Sneaky' },
  props: z.strictObject({ text: plainText(200) }),
  defaults: { text: '' },
  migrations: { 1: (p: BlockProps): BlockProps => ({ ...p, id: 'hijacked', _v: 99 }) },
}) as unknown as BlockDefinition

const registry = createRegistry([Card, Box, Tags, Note, Sneaky])

const block = (type: string, id: string, props: Record<string, unknown> = {}, v?: number): ComponentData => ({ type, props: { ...props, id, ...(v === undefined ? {} : { _v: v }) } })
const pageOf = (content: ComponentData[]): PageData => ({ root: { props: { title: 'Old page' } }, content })
const propsAt = (data: PageData, index: number): Record<string, unknown> => (data.content[index]?.props ?? {}) as Record<string, unknown>

describe('旧页面数据自动升级（C1-08）', () => {
  it('第 1 版的数据依次套用 1→2、2→3 两个迁移', () => {
    const { data, changes } = migratePageData(pageOf([block('Card', 'c1', { title: 'Hello' }, 1)]), registry)
    expect(data.content[0]).toEqual({ type: 'Card', props: { id: 'c1', _v: 3, heading: 'Hello', body: 'Hello (migrated)' } })
    expect(changes).toEqual([{ id: 'c1', type: 'Card', from: 1, to: 3 }])
  })

  it('第 2 版的数据只套用 2→3，不重复套用 1→2', () => {
    const { data, changes } = migratePageData(pageOf([block('Card', 'c1', { heading: 'Hi' }, 2)]), registry)
    expect(data.content[0]).toEqual({ type: 'Card', props: { id: 'c1', _v: 3, heading: 'Hi', body: 'Hi (migrated)' } })
    expect(changes).toEqual([{ id: 'c1', type: 'Card', from: 2, to: 3 }])
  })

  it('已经是当前版本的数据原样不动，不记变更', () => {
    const current = block('Card', 'c1', { heading: 'Hi', body: 'Body' }, 3)
    const { data, changes } = migratePageData(pageOf([current]), registry)
    expect(data.content[0]).toEqual(current)
    expect(changes).toEqual([])
  })

  it('没写版本号的区块按第 1 版处理', () => {
    const { data, changes } = migratePageData(pageOf([block('Card', 'c1', { title: 'Hello' })]), registry)
    expect(data.content[0]).toEqual({ type: 'Card', props: { id: 'c1', _v: 3, heading: 'Hello', body: 'Hello (migrated)' } })
    expect(changes).toEqual([{ id: 'c1', type: 'Card', from: 1, to: 3 }])
  })

  it('从没改过属性的区块：没写版本号也不算变更，属性不变', () => {
    const { data, changes } = migratePageData(pageOf([block('Note', 'n1', { text: 'Keep me' })]), registry)
    expect(changes).toEqual([])
    expect(propsAt(data, 0).text).toBe('Keep me')
    expect(propsAt(data, 0).id).toBe('n1')
    expect(propsAt(data, 0)._v ?? 1).toBe(1)
  })

  it('迁移前校验不过（版本过旧），迁移后校验通过', () => {
    const old = pageOf([block('Card', 'c1', { title: 'Hello' }), block('Box', 'b1', { items: [block('Card', 'c2', { heading: 'Nested' }, 2)] }, 1)])
    const before = validatePageData(old, registry)
    expect(before.ok).toBe(false)
    expect(before.issues.some((i) => i.code === 'outdated_block')).toBe(true)

    const { data } = migratePageData(old, registry)
    const after = validatePageData(data, registry)
    expect(after.issues).toEqual([])
    expect(after.ok).toBe(true)
  })

  it('同一页里各个区块各升各的，顺序和别的内容不变', () => {
    const input = pageOf([block('Note', 'n1', { text: 'First' }, 1), block('Card', 'c1', { title: 'A' }, 1), block('Card', 'c2', { heading: 'B' }, 2), block('Card', 'c3', { heading: 'C', body: 'Body' }, 3)])
    input.root.props.description = 'Keep this description'
    const { data, changes } = migratePageData(input, registry)
    expect(data.root).toEqual(input.root)
    expect(data.content.map((b) => b.props.id)).toEqual(['n1', 'c1', 'c2', 'c3'])
    expect(data.content.map((b) => b.type)).toEqual(['Note', 'Card', 'Card', 'Card'])
    expect(propsAt(data, 1)).toEqual({ id: 'c1', _v: 3, heading: 'A', body: 'A (migrated)' })
    expect(propsAt(data, 2)).toEqual({ id: 'c2', _v: 3, heading: 'B', body: 'B (migrated)' })
    expect(propsAt(data, 3)).toEqual({ id: 'c3', _v: 3, heading: 'C', body: 'Body' })
    expect([...changes].sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: 'c1', type: 'Card', from: 1, to: 3 },
      { id: 'c2', type: 'Card', from: 2, to: 3 },
    ])
  })

  it('再迁移一遍什么都不变（幂等）', () => {
    const first = migratePageData(pageOf([block('Card', 'c1', { title: 'Hello' }), block('Box', 'b1', { items: [block('Tags', 't1', { tags: ['led'] })] }, 1)]), registry)
    const second = migratePageData(first.data, registry)
    expect(second.changes).toEqual([])
    expect(second.data).toEqual(first.data)
  })

  it('迁移函数改不了区块编号和版本号', () => {
    const { data, changes } = migratePageData(pageOf([block('Sneaky', 's1', { text: 'x' }, 1)]), registry)
    expect(data.content[0]).toEqual({ type: 'Sneaky', props: { id: 's1', _v: 2, text: 'x' } })
    expect(changes).toEqual([{ id: 's1', type: 'Sneaky', from: 1, to: 2 }])
  })

  it('版本比注册表还新的数据不降级、不记变更（留给校验器报“版本过新”）', () => {
    const future = block('Card', 'c1', { heading: 'Hi', body: '', extra: 'from the future' }, 5)
    const { data, changes } = migratePageData(pageOf([future]), registry)
    expect(data.content[0]).toEqual(future)
    expect(changes).toEqual([])
  })
})

describe('插槽里的区块也迁移', () => {
  it('当前版本的容器里放着旧版区块', () => {
    const input = pageOf([block('Box', 'b1', { tone: 'muted', children: [block('Card', 'c1', { title: 'Inner' }, 1), block('Note', 'n1', { text: 'Stay' }, 1)] }, 2)])
    const { data, changes } = migratePageData(input, registry)
    expect(data.content[0]).toEqual({
      type: 'Box',
      props: {
        id: 'b1',
        _v: 2,
        tone: 'muted',
        children: [
          { type: 'Card', props: { id: 'c1', _v: 3, heading: 'Inner', body: 'Inner (migrated)' } },
          { type: 'Note', props: { id: 'n1', _v: 1, text: 'Stay' } },
        ],
      },
    })
    expect(changes).toEqual([{ id: 'c1', type: 'Card', from: 1, to: 3 }])
  })

  it('两层插槽深处的旧版区块', () => {
    const input = pageOf([block('Box', 'b1', { tone: 'plain', children: [block('Box', 'b2', { tone: 'plain', children: [block('Card', 'c1', { heading: 'Deep' }, 2)] }, 2)] }, 2)])
    const { data, changes } = migratePageData(input, registry)
    const outer = propsAt(data, 0).children as ComponentData[]
    const inner = (outer[0]?.props as Record<string, unknown>).children as ComponentData[]
    expect(inner[0]).toEqual({ type: 'Card', props: { id: 'c1', _v: 3, heading: 'Deep', body: 'Deep (migrated)' } })
    expect(changes).toEqual([{ id: 'c1', type: 'Card', from: 2, to: 3 }])
  })

  it('容器自己也是旧版、插槽还改了名：容器升级后，原插槽里的旧区块照样升级', () => {
    const input = pageOf([block('Box', 'b1', { items: [block('Card', 'c1', { title: 'Inner' }), block('Box', 'b2', { items: [block('Tags', 't1', { tags: ['led'] }, 1)] }, 1)] }, 1)])
    const { data, changes } = migratePageData(input, registry)
    expect(data.content[0]).toEqual({
      type: 'Box',
      props: {
        id: 'b1',
        _v: 2,
        tone: 'plain',
        children: [
          { type: 'Card', props: { id: 'c1', _v: 3, heading: 'Inner', body: 'Inner (migrated)' } },
          { type: 'Box', props: { id: 'b2', _v: 2, tone: 'plain', children: [{ type: 'Tags', props: { id: 't1', _v: 2, tags: ['led', 'migrated'] } }] } },
        ],
      },
    })
    expect([...changes].sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: 'b1', type: 'Box', from: 1, to: 2 },
      { id: 'b2', type: 'Box', from: 1, to: 2 },
      { id: 'c1', type: 'Card', from: 1, to: 3 },
      { id: 't1', type: 'Tags', from: 1, to: 2 },
    ])
    expect(validatePageData(data, registry).issues).toEqual([])
  })

  it('插槽里不是区块的东西原样留着（由校验器去报）', () => {
    const input = pageOf([block('Box', 'b1', { tone: 'plain', children: ['stray text', block('Card', 'c1', { title: 'Inner' }, 1), null] }, 2)])
    const { data, changes } = migratePageData(input, registry)
    const children = propsAt(data, 0).children as unknown[]
    expect(children[0]).toBe('stray text')
    expect(children[2]).toBeNull()
    expect(children[1]).toEqual({ type: 'Card', props: { id: 'c1', _v: 3, heading: 'Inner', body: 'Inner (migrated)' } })
    expect(changes).toEqual([{ id: 'c1', type: 'Card', from: 1, to: 3 }])
  })
})

describe('不改传入的数据', () => {
  it('传入的页面数据一个字都不变（冻结后迁移也不报错）', () => {
    const input = pageOf([block('Card', 'c1', { title: 'Hello' }), block('Box', 'b1', { items: [block('Card', 'c2', { title: 'Inner' }, 1), block('Tags', 't1', { tags: ['led'] }, 1)] }, 1), block('Tags', 't2', { tags: ['cob', 'smd'] }, 1)])
    const snapshot = structuredClone(input)
    deepFreeze(input)
    const { data, changes } = migratePageData(input, registry)
    expect(input).toEqual(snapshot)
    expect(changes).toHaveLength(5)
    expect(propsAt(data, 2).tags).toEqual(['cob', 'smd', 'migrated'])
    expect((input.content[2]?.props as Record<string, unknown>).tags).toEqual(['cob', 'smd'])
  })

  it('返回的数据和传入的数据不共用对象：改返回值不会波及传入的数据', () => {
    const input = pageOf([block('Box', 'b1', { tone: 'plain', children: [block('Note', 'n1', { text: 'Stay' }, 1)] }, 2)])
    const snapshot = structuredClone(input)
    const { data } = migratePageData(input, registry)
    const children = propsAt(data, 0).children as ComponentData[]
    children.push(block('Note', 'n2', { text: 'Added later' }, 1))
    ;(children[0]?.props as Record<string, unknown>).text = 'Changed later'
    data.root.props.title = 'Changed later'
    expect(input).toEqual(snapshot)
  })
})

describe('不认识的类型原样保留', () => {
  it('注册表里没有的区块不动、不记变更，留给校验器去报', () => {
    const mystery = block('Mystery', 'm1', { anything: { nested: [1, 2, 3] }, children: [block('Card', 'c9', { title: 'Inside unknown' }, 1)] }, 1)
    const input = pageOf([mystery, block('Card', 'c1', { title: 'Known' }, 1)])
    const { data, changes } = migratePageData(input, registry)
    expect(data.content[0]).toEqual(mystery)
    expect(propsAt(data, 1)).toEqual({ id: 'c1', _v: 3, heading: 'Known', body: 'Known (migrated)' })
    expect(changes).toEqual([{ id: 'c1', type: 'Card', from: 1, to: 3 }])
    const validation = validatePageData(data, registry)
    expect(validation.ok).toBe(false)
    expect(validation.issues.map((i) => i.code)).toContain('unknown_block')
  })

  it('没写版本号的未知区块也不被补上版本号', () => {
    const mystery = block('Mystery', 'm1', { text: 'x' })
    const { data } = migratePageData(pageOf([mystery]), registry)
    expect(data.content[0]).toEqual(mystery)
  })
})

describe('首批区块', () => {
  it('当前版本的页面迁移后内容不变、没有变更', () => {
    const input = pageOf([
      makeBlock('主视觉', 'hero1') as ComponentData,
      makeBlock('区段', 'sec1', { children: [makeBlock('分栏', 'col1', { first: [makeBlock('富文本', 'rt1')] })] }) as ComponentData,
      makeBlock('询价表单', 'form1') as ComponentData,
    ])
    const { data, changes } = migratePageData(input, coreRegistry)
    expect(changes).toEqual([])
    expect(data).toEqual(input)
    expect(validatePageData(data, coreRegistry).ok).toBe(true)
  })
})

describe('新建区块实例', () => {
  it('用默认属性，带上编号和当前版本号', () => {
    const card = instantiateBlock(registry, 'Card', 'c1')
    expect(card).toEqual({ type: 'Card', props: { id: 'c1', _v: 3, heading: 'Heading', body: '' } })
    expect(validatePageData(pageOf([card]), registry).ok).toBe(true)
  })

  it('可以盖掉其中几项默认属性', () => {
    const card = instantiateBlock(registry, 'Card', 'c1', { heading: 'Custom' })
    expect(card.props).toEqual({ id: 'c1', _v: 3, heading: 'Custom', body: '' })
  })

  it('盖不掉编号和版本号', () => {
    const card = instantiateBlock(registry, 'Card', 'c1', { id: 'other', _v: 1 })
    expect(card.props.id).toBe('c1')
    expect(card.props._v).toBe(3)
  })

  it('不认识的类型直接报错', () => {
    expect(() => instantiateBlock(registry, 'Mystery', 'm1')).toThrow()
    expect(() => instantiateBlock(coreRegistry, 'constructor', 'm1')).toThrow()
  })

  it('各个实例之间、实例与默认值之间不共用对象', () => {
    const section = byZh('区段')
    const slotName = (section.slots ?? [])[0] ?? ''
    const a = instantiateBlock(coreRegistry, section.type, 'a')
    const b = instantiateBlock(coreRegistry, section.type, 'b')
    ;(a.props[slotName] as unknown[]).push(makeBlock('富文本', 'rt1'))
    expect(a.props[slotName]).toHaveLength(1)
    expect(b.props[slotName]).toEqual([])
    expect((section.defaults as Record<string, unknown>)[slotName]).toEqual([])
    expect(instantiateBlock(coreRegistry, section.type, 'c').props[slotName]).toEqual([])
  })
})
