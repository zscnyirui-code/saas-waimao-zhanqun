// C3-PUCK 验收（规格 docs/engineering/c3-puck-spec.md 第 A 节）：Puck 配置由注册表推出。
// 由非实现方编写并锁定，实现者不得修改。
//
// 本文件的约定与假设：
// - custom 字段的类型标记读字段对象上的 `platformKind` 属性（'fact' | 'readonly-json'）；
//   为兼容把标记放进 Puck 的 BaseField.metadata 的写法，也接受 `field.metadata.platformKind`。
// - resolvePermissions 按 Puck 0.24 签名调用：(data: { props: { id, ... } }, params: { changed, lastPermissions,
//   permissions, appState, lastData, parent }) => Partial<Permissions> | Promise<Partial<Permissions>>。
// - categories 的键就是区块的 group 名（layout、hero……）。
// - radio（布尔）的选项值为 true / false；select 的选项值即枚举值 / 变体名。

import { type BlockDefinition, CORE_BLOCKS, coreRegistry, createRegistry, defineBlock, factOnly, textOrFact } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { buildPuckConfig, fieldsForBlock } from '../src/editor/puck-config.ts'

type AnyField = { type: string; options?: { label: string; value: unknown }[]; platformKind?: string; metadata?: { platformKind?: string } } & Record<
  string,
  unknown
>
type AnyFields = Record<string, AnyField>

const kindOf = (f: AnyField | undefined): string | undefined => f?.platformKind ?? f?.metadata?.platformKind
const def = (type: string): BlockDefinition => {
  const d = coreRegistry.get(type)
  if (!d) throw new Error(`missing block ${type}`)
  return d
}
const fieldsOf = (type: string, locale: 'zh-CN' | 'en' = 'zh-CN'): AnyFields => fieldsForBlock(def(type), locale) as unknown as AnyFields
const optionValues = (f: AnyField | undefined): unknown[] => (f?.options ?? []).map((o) => o.value)

const FACT_A = '11111111-1111-4111-8111-111111111111'
const FACT_B = '22222222-2222-4222-8222-222222222222'

// 核心区块里没有顶层事实字段，这里定义测试专用区块
const FactLine = defineBlock({
  type: 'FactLine',
  version: 1,
  group: 'trust',
  label: { 'zh-CN': '事实行', en: 'Fact line' },
  props: z.strictObject({ value: factOnly, note: textOrFact(100), caption: textOrFact(100) }),
  defaults: { value: { $fact: FACT_A }, note: { $fact: FACT_B }, caption: 'Plain caption' },
}) as unknown as BlockDefinition

const PERMS = { drag: true, duplicate: true, delete: true, edit: true, insert: true }
const permParams = (parent: unknown = null) => ({ changed: {}, lastPermissions: {}, permissions: { ...PERMS }, appState: {} as never, lastData: null, parent })

describe('A.1 components 与注册表一致', () => {
  it('components 的键与 registry.types() 完全一致，不多不少', () => {
    const cfg = buildPuckConfig(coreRegistry, { locale: 'zh-CN' })
    expect(Object.keys(cfg.components).sort()).toEqual([...coreRegistry.types()].sort())
    expect(Object.keys(cfg.components)).toHaveLength(coreRegistry.size)
  })

  it('自定义注册表也只出现注册过的类型', () => {
    const reg = createRegistry([def('Hero'), def('Spacer')])
    const cfg = buildPuckConfig(reg, { locale: 'en' })
    expect(Object.keys(cfg.components).sort()).toEqual(['Hero', 'Spacer'])
  })

  it('label 按 locale 取中文或英文', () => {
    const zh = buildPuckConfig(coreRegistry, { locale: 'zh-CN' })
    const en = buildPuckConfig(coreRegistry, { locale: 'en' })
    for (const d of CORE_BLOCKS) {
      expect(zh.components[d.type]?.label).toBe(d.label['zh-CN'])
      expect(en.components[d.type]?.label).toBe(d.label.en)
    }
  })

  it('defaultProps 等于 def.defaults', () => {
    const cfg = buildPuckConfig(coreRegistry, { locale: 'zh-CN' })
    for (const d of CORE_BLOCKS) expect(cfg.components[d.type]?.defaultProps).toEqual(d.defaults)
  })

  it('defaultProps 是深拷贝：改返回值不影响注册表', () => {
    const before = structuredClone(def('Hero').defaults)
    const beforeStrip = structuredClone(def('FeatureStrip').defaults)
    const cfg = buildPuckConfig(coreRegistry, { locale: 'zh-CN' })
    const hero = cfg.components.Hero?.defaultProps as Record<string, any>
    expect(hero).not.toBe(def('Hero').defaults)
    hero.headline = 'CHANGED'
    hero.media.kind = 'image'
    const strip = cfg.components.FeatureStrip?.defaultProps as Record<string, any>
    strip.items[0].title = 'CHANGED'
    strip.items.push({ icon: 'zap', title: 'x' })
    expect(def('Hero').defaults).toEqual(before)
    expect(def('FeatureStrip').defaults).toEqual(beforeStrip)
    // 再建一次也不受影响
    const again = buildPuckConfig(coreRegistry, { locale: 'zh-CN' })
    expect(again.components.Hero?.defaultProps).toEqual(before)
  })
})

describe('A.2 categories 按 group 分组', () => {
  it('每个出现过的 group 一组，列出该组全部类型，且只列注册过的类型', () => {
    const cfg = buildPuckConfig(coreRegistry, { locale: 'zh-CN' })
    const cats = (cfg.categories ?? {}) as Record<string, { components?: string[]; title?: string }>
    const groups = new Map<string, string[]>()
    for (const d of coreRegistry.list()) groups.set(d.group, [...(groups.get(d.group) ?? []), d.type])
    for (const [g, types] of groups) {
      expect(cats[g], `category ${g}`).toBeDefined()
      expect([...(cats[g]?.components ?? [])].sort()).toEqual([...types].sort())
    }
    const listed = Object.values(cats).flatMap((c) => c.components ?? [])
    for (const t of listed) expect(coreRegistry.has(t)).toBe(true)
    expect(new Set(listed).size).toBe(listed.length)
    expect(listed.length).toBe(coreRegistry.size)
  })

  it('组标题按 locale：中文含汉字，英文不含汉字，二者不同', () => {
    const zh = (buildPuckConfig(coreRegistry, { locale: 'zh-CN' }).categories ?? {}) as Record<string, { title?: string }>
    const en = (buildPuckConfig(coreRegistry, { locale: 'en' }).categories ?? {}) as Record<string, { title?: string }>
    for (const g of ['layout', 'hero', 'product', 'trust', 'conversion', 'content']) {
      expect(zh[g]?.title).toMatch(/[一-鿿]/)
      expect(en[g]?.title).toMatch(/^[\x20-\x7e]+$/)
      expect(en[g]?.title).not.toBe(zh[g]?.title)
    }
  })
})

describe('A.3 fieldsForBlock 由 Zod 结构推出字段', () => {
  it('字符串长度上限 ≤ 160 用 text，否则 textarea', () => {
    const hero = fieldsOf('Hero')
    expect(hero.headline?.type).toBe('text') // 90
    expect(hero.eyebrow?.type).toBe('text') // 60，可选
    expect(hero.subheadline?.type).toBe('textarea') // 220
    const form = fieldsOf('InquiryForm')
    expect(form.title?.type).toBe('text') // 80
    expect(form.intro?.type).toBe('textarea') // 240
    expect(form.consentText?.type).toBe('textarea') // 400
    expect(form.successMessage?.type).toBe('textarea') // 200
    expect(fieldsOf('Image').caption?.type).toBe('text') // 恰好 160：边界取 text
  })

  it('数字用 number', () => {
    expect(fieldsOf('ProductGrid').limit?.type).toBe('number')
  })

  it('布尔用 radio，选项为 true / false', () => {
    const f = fieldsOf('Spacer').divider
    expect(f?.type).toBe('radio')
    expect(optionValues(f).sort()).toEqual([false, true])
    expect(fieldsOf('ProductGrid').showInquiryButton?.type).toBe('radio')
  })

  it('枚举用 select，选项即枚举值', () => {
    const size = fieldsOf('Spacer').size
    expect(size?.type).toBe('select')
    expect(optionValues(size)).toEqual(['xs', 'sm', 'md', 'lg', 'xl'])
    const align = fieldsOf('Hero').align
    expect(align?.type).toBe('select')
    expect(optionValues(align)).toEqual(['start', 'center'])
    expect(optionValues(fieldsOf('Section').padding)).toEqual(['none', 'compact', 'normal', 'spacious'])
  })

  it('def.slots 里的属性用 slot', () => {
    expect(fieldsOf('Section').children?.type).toBe('slot')
    const cols = fieldsOf('Columns')
    for (const s of ['first', 'second', 'third']) expect(cols[s]?.type).toBe('slot')
    // 非插槽的数组不是 slot
    expect(fieldsOf('FeatureStrip').items?.type).not.toBe('slot')
  })

  it('factRef 用 custom 字段，类型标记 fact', () => {
    const f = fieldsForBlock(FactLine, 'zh-CN') as unknown as AnyFields
    expect(f.value?.type).toBe('custom')
    expect(kindOf(f.value)).toBe('fact')
  })

  it('textOrFact 当前值是事实引用时用 custom fact；当前值是文字时按字符串处理', () => {
    const f = fieldsForBlock(FactLine, 'en') as unknown as AnyFields
    expect(f.note?.type).toBe('custom')
    expect(kindOf(f.note)).toBe('fact')
    expect(f.caption?.type).toBe('text')
    expect(kindOf(f.caption)).not.toBe('fact')
  })

  it('对象、数组、图片、链接、富文本用 custom readonly-json', () => {
    const cases: [string, string][] = [
      ['Hero', 'media'],
      ['Hero', 'primaryAction'],
      ['FeatureStrip', 'items'],
      ['ProductGrid', 'source'],
      ['InquiryForm', 'extraFields'],
      ['RichText', 'content'],
      ['Image', 'image'],
      ['Image', 'link'],
      ['Video', 'video'],
      ['Faq', 'items'],
      ['CtaBanner', 'action'],
    ]
    for (const [type, key] of cases) {
      const f = fieldsOf(type)[key]
      expect(f?.type, `${type}.${key}`).toBe('custom')
      expect(kindOf(f), `${type}.${key}`).toBe('readonly-json')
    }
  })

  it('任何区块的字段里都不出现 id、_v、hidden', () => {
    for (const d of [...CORE_BLOCKS, FactLine]) {
      for (const locale of ['zh-CN', 'en'] as const) {
        const f = fieldsForBlock(d, locale) as unknown as AnyFields
        for (const k of ['id', '_v', 'hidden']) expect(Object.hasOwn(f, k), `${d.type}.${k}`).toBe(false)
      }
    }
  })

  it('_variant 只在 def.variants 非空时出现，为 select，选项是 def.variants', () => {
    for (const d of CORE_BLOCKS) {
      const f = fieldsForBlock(d, 'zh-CN') as unknown as AnyFields
      if (d.variants && d.variants.length > 0) {
        expect(f._variant?.type, d.type).toBe('select')
        expect(optionValues(f._variant), d.type).toEqual([...d.variants])
      } else {
        expect(Object.hasOwn(f, '_variant'), d.type).toBe(false)
      }
    }
    expect(optionValues(fieldsOf('Hero')._variant)).toEqual(['full-bleed', 'split', 'boxed'])
    expect(Object.hasOwn(fieldsOf('Spacer'), '_variant')).toBe(false)
  })

  it('每个 Zod 属性都有字段（除保留键外），字段 type 只用规格允许的值', () => {
    const allowed = new Set(['text', 'textarea', 'number', 'radio', 'select', 'slot', 'custom'])
    for (const d of CORE_BLOCKS) {
      const f = fieldsForBlock(d, 'en') as unknown as AnyFields
      for (const key of Object.keys(d.props.shape)) expect(f[key], `${d.type}.${key}`).toBeDefined()
      for (const [k, v] of Object.entries(f)) expect(allowed.has(v.type), `${d.type}.${k}=${v.type}`).toBe(true)
    }
  })

  it('buildPuckConfig 里每个组件的 fields 与 fieldsForBlock 结果的键一致', () => {
    const cfg = buildPuckConfig(coreRegistry, { locale: 'zh-CN' })
    for (const d of CORE_BLOCKS) {
      const a = Object.keys((cfg.components[d.type]?.fields ?? {}) as object).sort()
      const b = Object.keys(fieldsForBlock(d, 'zh-CN') as object).sort()
      expect(a, d.type).toEqual(b)
    }
  })
})

describe('A.4 根字段', () => {
  it('root.fields 有 title（text）与 description（textarea）', () => {
    const cfg = buildPuckConfig(coreRegistry, { locale: 'zh-CN' })
    const rf = (cfg.root?.fields ?? {}) as AnyFields
    expect(rf.title?.type).toBe('text')
    expect(rf.description?.type).toBe('textarea')
  })
})

describe('A.5 权限（C3-05）', () => {
  it('必需区块 resolvePermissions 返回 delete:false、duplicate:false', async () => {
    const cfg = buildPuckConfig(coreRegistry, { locale: 'zh-CN', requiredBlockIds: ['hero-1', 'form-1'] })
    const heroCfg = cfg.components.Hero
    expect(typeof heroCfg?.resolvePermissions).toBe('function')
    const p = await heroCfg!.resolvePermissions!({ props: { ...def('Hero').defaults, id: 'hero-1' } } as never, permParams() as never)
    expect(p.delete).toBe(false)
    expect(p.duplicate).toBe(false)
    const formCfg = cfg.components.InquiryForm
    const q = await formCfg!.resolvePermissions!({ props: { ...def('InquiryForm').defaults, id: 'form-1' } } as never, permParams() as never)
    expect(q.delete).toBe(false)
    expect(q.duplicate).toBe(false)
  })

  it('其他区块不收紧（delete、duplicate 不为 false）', async () => {
    const cfg = buildPuckConfig(coreRegistry, { locale: 'zh-CN', requiredBlockIds: ['hero-1'] })
    for (const [type, id] of [
      ['Hero', 'hero-2'],
      ['Spacer', 'spacer-1'],
      ['Section', 'sec-1'],
    ] as const) {
      const rp = cfg.components[type]?.resolvePermissions
      if (!rp) continue // 未定义即不收紧
      const p = await rp({ props: { ...def(type).defaults, id } } as never, permParams() as never)
      expect(p.delete, `${type}/${id}`).not.toBe(false)
      expect(p.duplicate, `${type}/${id}`).not.toBe(false)
    }
  })

  it('不给 requiredBlockIds 时没有区块被收紧', async () => {
    const cfg = buildPuckConfig(coreRegistry, { locale: 'en' })
    const rp = cfg.components.Hero?.resolvePermissions
    if (rp) {
      const p = await rp({ props: { ...def('Hero').defaults, id: 'hero-1' } } as never, permParams() as never)
      expect(p.delete).not.toBe(false)
      expect(p.duplicate).not.toBe(false)
    }
  })

  it('必需区块即使在插槽里（有 parent）也收紧', async () => {
    const cfg = buildPuckConfig(coreRegistry, { locale: 'zh-CN', requiredBlockIds: ['child-hero'] })
    const parent = { type: 'Section', props: { ...def('Section').defaults, id: 'sec-1' } }
    const p = await cfg.components.Hero!.resolvePermissions!({ props: { ...def('Hero').defaults, id: 'child-hero' } } as never, permParams(parent) as never)
    expect(p.delete).toBe(false)
    expect(p.duplicate).toBe(false)
  })
})
