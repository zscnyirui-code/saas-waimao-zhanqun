// C3-PUCK 验收（规格 docs/engineering/c3-puck-spec.md 第 B、D 节）：编辑器数据进出、事实绑定与必需区块兜底、行内修改键名约束。
// 由非实现方编写并锁定，实现者不得修改。
//
// 假设：
// - AppError 按 `.code` 断言（packages/core/src/errors.ts）。
// - assertFactBindingsUnchanged 的 blockId 在全页（含插槽子区块）范围内查找。
// - assertRequiredBlocksKept 中，必需区块被移进插槽仍算“还在页面上”。
// - 核心区块没有顶层事实字段，事实相关用例使用测试专用区块 FactLine（只在需要注册表时用扩展注册表）。

import { AppError } from '@platform/core'
import { type BlockDefinition, CORE_BLOCKS, coreRegistry, createRegistry, defineBlock, factOnly, type PageData, textOrFact } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { applyInlineTextEdit } from '../src/editor/inline-edit.ts'
import { assertFactBindingsUnchanged, assertRequiredBlocksKept, fromPuckData, toPuckData } from '../src/editor/puck-data.ts'

const FACT_A = '11111111-1111-4111-8111-111111111111'
const FACT_B = '22222222-2222-4222-8222-222222222222'

const FactLine = defineBlock({
  type: 'FactLine',
  version: 1,
  group: 'trust',
  label: { 'zh-CN': '事实行', en: 'Fact line' },
  props: z.strictObject({ label: z.string().max(60), value: textOrFact(100) }),
  defaults: { label: 'MOQ', value: { $fact: FACT_A } },
}) as unknown as BlockDefinition
const FactOnlyLine = defineBlock({
  type: 'FactOnlyLine',
  version: 1,
  group: 'trust',
  label: { 'zh-CN': '纯事实', en: 'Fact only' },
  props: z.strictObject({ value: factOnly }),
  defaults: { value: { $fact: FACT_A } },
}) as unknown as BlockDefinition
const factRegistry = createRegistry([...CORE_BLOCKS, FactLine, FactOnlyLine])

const defaults = (type: string): Record<string, unknown> => structuredClone(coreRegistry.get(type)!.defaults as Record<string, unknown>)
const block = (type: string, id: string, extra: Record<string, unknown> = {}) => ({ type, props: { ...defaults(type), ...extra, id } })

/** 主视觉 + 区段（插槽里有一个卖点条和一个行动号召条）+ 询价表单 */
function samplePage(): PageData {
  return {
    root: { props: { title: 'Home', description: 'Factory direct' } },
    content: [
      block('Hero', 'hero-1', { _v: 1, _variant: 'split' }),
      block('Section', 'sec-1', { children: [block('FeatureStrip', 'strip-1'), block('CtaBanner', 'cta-1')] }),
      block('InquiryForm', 'form-1'),
    ],
  } as PageData
}

function factPage(): PageData {
  return {
    root: { props: { title: 'Facts' } },
    content: [
      { type: 'FactLine', props: { id: 'fl-1', label: 'MOQ', value: { $fact: FACT_A } } },
      {
        type: 'Section',
        props: { ...defaults('Section'), id: 'sec-1', children: [{ type: 'FactLine', props: { id: 'fl-2', label: 'Lead time', value: { $fact: FACT_B } } }] },
      },
      block('Hero', 'hero-1'),
    ],
  } as PageData
}

const contentOf = (p: PageData) => p.content as unknown as { type: string; props: Record<string, any> }[]

function expectAppError(fn: () => unknown, code: string): AppError {
  let caught: unknown
  try {
    fn()
  } catch (e) {
    caught = e
  }
  expect(caught, `expected AppError(${code})`).toBeInstanceOf(AppError)
  expect((caught as AppError).code).toBe(code)
  return caught as AppError
}

type FromResult = { ok: true; page: PageData } | { ok: false; issues: string[] }
const from = (data: unknown, reg = coreRegistry): FromResult => fromPuckData(data, reg) as FromResult
function expectRejected(data: unknown, mention?: string, reg = coreRegistry): string[] {
  let r: FromResult | undefined
  expect(() => {
    r = from(data, reg)
  }).not.toThrow()
  expect(r?.ok).toBe(false)
  const issues = (r as { ok: false; issues: string[] }).issues
  expect(Array.isArray(issues)).toBe(true)
  expect(issues.length).toBeGreaterThan(0)
  for (const i of issues) expect(typeof i).toBe('string')
  if (mention) expect(issues.join('\n')).toContain(mention)
  return issues
}

// ================================================================ B.1

describe('B.1 toPuckData', () => {
  it('结构同构，root.props 照搬', () => {
    const page = samplePage()
    const data = toPuckData(page) as unknown as PageData
    expect(data.root).toEqual(page.root)
    expect(data.content).toEqual(page.content)
  })

  it('返回深拷贝：改返回值不影响入参，入参也不被修改', () => {
    const page = samplePage()
    const snapshot = structuredClone(page)
    const data = toPuckData(page) as any
    expect(data).not.toBe(page)
    expect(data.content).not.toBe(page.content)
    expect(data.root.props).not.toBe(page.root.props)
    data.root.props.title = 'X'
    data.content[0].props.headline = 'X'
    data.content[1].props.children[0].props.items.push({ icon: 'zap', title: 'x' })
    data.content.pop()
    expect(page).toEqual(snapshot)
  })

  it('不产生 zones', () => {
    const data = toPuckData(samplePage()) as Record<string, unknown>
    expect(data.zones === undefined || (typeof data.zones === 'object' && Object.keys(data.zones as object).length === 0)).toBe(true)
    expect(Object.hasOwn(data, 'zones') && data.zones !== undefined && Object.keys(data.zones as object).length > 0).toBe(false)
  })
})

// ================================================================ B.2

describe('B.2 fromPuckData', () => {
  it('合法数据 ok:true，page 与原页面相同', () => {
    const page = samplePage()
    const r = from(toPuckData(page))
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.page).toEqual(page)
  })

  it('往返 toPuckData → fromPuckData 不改入参', () => {
    const page = samplePage()
    const data = toPuckData(page)
    const snap = structuredClone(data)
    from(data)
    expect(data).toEqual(snap)
  })

  it('去掉 Puck 加的空 zones（{}）', () => {
    const r = from({ ...samplePage(), zones: {} })
    expect(r.ok).toBe(true)
    if (r.ok) {
      const z = (r.page as Record<string, unknown>).zones
      expect(z === undefined || Object.keys(z as object).length === 0).toBe(true)
    }
  })

  it('zones 非空时拒绝（只用插槽）', () => {
    expectRejected({ ...samplePage(), zones: { 'sec-1:extra': [block('Spacer', 'sp-z')] } })
  })

  it('不是对象、缺 root、缺 content 时 ok:false，不抛错', () => {
    expectRejected(null)
    expectRejected('page')
    expectRejected(42)
    expectRejected({ content: [] })
    expectRejected({ root: { props: { title: 'x' } } })
  })

  it('root.props 不过 pageDataSchema 时拒绝（缺 title）', () => {
    expectRejected({ root: { props: {} }, content: [] })
  })

  it('未知区块类型拒绝，问题带区块 id', () => {
    const page = samplePage() as any
    page.content.push({ type: 'Marquee', props: { id: 'mq-1' } })
    expectRejected(page, 'mq-1')
  })

  it('插槽里的未知类型同样拒绝，问题带子区块 id 或路径', () => {
    const page = samplePage() as any
    page.content[1].props.children.push({ type: 'Marquee', props: { id: 'mq-child' } })
    const issues = expectRejected(page)
    expect(issues.join('\n')).toMatch(/mq-child|\/content\/1\/props\/children\/2/)
  })

  it('属性不过区块 Zod 结构拒绝，问题带区块 id', () => {
    const page = samplePage() as any
    page.content[0].props.headline = 'x'.repeat(91)
    expectRejected(page, 'hero-1')
  })

  it('多出未声明的属性拒绝（strictObject）', () => {
    const page = samplePage() as any
    page.content[2].props.onSubmit = 'alert(1)'
    expectRejected(page, 'form-1')
  })

  it('插槽子区块属性非法拒绝，问题带子区块 id', () => {
    const page = samplePage() as any
    page.content[1].props.children[1].props.headline = '<b>x</b>'
    expectRejected(page, 'cta-1')
  })

  it('id、_v、_variant、hidden 不算区块属性：合法值时通过', () => {
    const page = samplePage() as any
    page.content[2].props.hidden = true
    page.content[1].props.children[0].props.hidden = false
    page.content[1].props._v = 1
    const r = from(page)
    expect(r.ok).toBe(true)
  })

  it('hidden 不是布尔值时拒绝', () => {
    for (const bad of ['true', 1, null, {}]) {
      const page = samplePage() as any
      page.content[2].props.hidden = bad
      expectRejected(page, 'form-1')
    }
  })

  it('_variant 必须是该区块声明的变体之一', () => {
    const okPage = samplePage() as any
    okPage.content[0].props._variant = 'boxed'
    expect(from(okPage).ok).toBe(true)

    const bad = samplePage() as any
    bad.content[0].props._variant = 'carousel'
    expectRejected(bad, 'hero-1')
  })

  it('没有声明变体的区块带 _variant 拒绝', () => {
    const page = samplePage() as any
    page.content[2].props._variant = 'split'
    expectRejected(page, 'form-1')
  })

  it('插槽子区块的非法 _variant 同样拒绝', () => {
    const page = samplePage() as any
    page.content[1].props.children[0].props._variant = 'split'
    expectRejected(page, 'strip-1')
  })

  it('区块 id 全页唯一：顶层重复拒绝', () => {
    const page = samplePage() as any
    page.content.push(block('Spacer', 'hero-1'))
    expectRejected(page, 'hero-1')
  })

  it('区块 id 全页唯一：插槽子区块与顶层重复也拒绝', () => {
    const page = samplePage() as any
    page.content[1].props.children.push(block('Spacer', 'form-1'))
    expectRejected(page, 'form-1')
  })

  it('多条问题全部列出，不止第一条', () => {
    const page = samplePage() as any
    page.content[0].props.headline = ''
    page.content[2].props.hidden = 'no'
    const issues = expectRejected(page)
    const all = issues.join('\n')
    expect(all).toContain('hero-1')
    expect(all).toContain('form-1')
  })

  it('事实字段：合法事实引用通过，手写文字填进 factOnly 拒绝', () => {
    const good = { root: { props: { title: 'F' } }, content: [{ type: 'FactOnlyLine', props: { id: 'fo-1', value: { $fact: FACT_A } } }] }
    expect(from(good, factRegistry).ok).toBe(true)
    const bad = { root: { props: { title: 'F' } }, content: [{ type: 'FactOnlyLine', props: { id: 'fo-1', value: '500 pcs' } }] }
    expectRejected(bad, 'fo-1', factRegistry)
  })
})

// ================================================================ B.3

describe('B.3 assertFactBindingsUnchanged', () => {
  const bindings = [
    { blockId: 'fl-1', propKey: 'value', factId: FACT_A },
    { blockId: 'fl-2', propKey: 'value', factId: FACT_B },
  ]

  it('绑定未变时不抛错（其他字段改了也不管）', () => {
    const before = factPage()
    const after = structuredClone(before) as any
    after.content[0].props.label = 'Minimum order'
    after.content[2].props.headline = 'New headline'
    expect(() => assertFactBindingsUnchanged(before, after, bindings)).not.toThrow()
  })

  it('改绑到另一条事实时抛 validation_failed，信息含 blockId 与 propKey', () => {
    const before = factPage()
    const after = structuredClone(before) as any
    after.content[0].props.value = { $fact: FACT_B }
    const err = expectAppError(() => assertFactBindingsUnchanged(before, after, bindings), 'validation_failed')
    expect(err.message).toContain('fl-1')
    expect(err.message).toContain('value')
  })

  it('改成普通文字时抛 validation_failed', () => {
    const before = factPage()
    const after = structuredClone(before) as any
    after.content[0].props.value = '500 pcs'
    expectAppError(() => assertFactBindingsUnchanged(before, after, bindings), 'validation_failed')
  })

  it('绑定字段被删掉时抛 validation_failed', () => {
    const before = factPage()
    const after = structuredClone(before) as any
    delete after.content[0].props.value
    expectAppError(() => assertFactBindingsUnchanged(before, after, bindings), 'validation_failed')
  })

  it('插槽里子区块的绑定被改也抛 validation_failed，信息含子区块 id', () => {
    const before = factPage()
    const after = structuredClone(before) as any
    after.content[1].props.children[0].props.value = 'about 15 days'
    const err = expectAppError(() => assertFactBindingsUnchanged(before, after, bindings), 'validation_failed')
    expect(err.message).toContain('fl-2')
  })

  it('绑定的区块整个被删除不算改值', () => {
    const before = factPage()
    const after = structuredClone(before) as any
    after.content.splice(0, 1)
    expect(() => assertFactBindingsUnchanged(before, after, bindings)).not.toThrow()
    const after2 = structuredClone(before) as any
    after2.content[1].props.children = []
    expect(() => assertFactBindingsUnchanged(before, after2, bindings)).not.toThrow()
  })

  it('绑定的区块被移动位置（值不变）不抛错', () => {
    const before = factPage()
    const after = structuredClone(before) as any
    const moved = after.content.splice(0, 1)[0]
    after.content[0].props.children.push(moved)
    expect(() => assertFactBindingsUnchanged(before, after, bindings)).not.toThrow()
  })

  it('不修改入参', () => {
    const before = factPage()
    const after = structuredClone(before) as any
    after.content[0].props.value = 'x'
    const sb = structuredClone(before)
    const sa = structuredClone(after)
    try {
      assertFactBindingsUnchanged(before, after, bindings)
    } catch {}
    expect(before).toEqual(sb)
    expect(after).toEqual(sa)
  })
})

// ================================================================ B.4

describe('B.4 assertRequiredBlocksKept', () => {
  it('必需区块都在时不抛错', () => {
    const before = samplePage()
    const after = structuredClone(before) as any
    after.content[0].props.headline = 'Changed'
    expect(() => assertRequiredBlocksKept(before, after, ['hero-1', 'form-1', 'cta-1'])).not.toThrow()
  })

  it('顶层必需区块被删时抛 validation_failed', () => {
    const before = samplePage()
    const after = structuredClone(before) as any
    after.content = after.content.filter((b: any) => b.props.id !== 'form-1')
    expectAppError(() => assertRequiredBlocksKept(before, after, ['hero-1', 'form-1']), 'validation_failed')
  })

  it('插槽里的必需区块被删时抛 validation_failed', () => {
    const before = samplePage()
    const after = structuredClone(before) as any
    after.content[1].props.children = after.content[1].props.children.filter((b: any) => b.props.id !== 'cta-1')
    expectAppError(() => assertRequiredBlocksKept(before, after, ['cta-1']), 'validation_failed')
  })

  it('父区块被删导致插槽里的必需区块消失也抛 validation_failed', () => {
    const before = samplePage()
    const after = structuredClone(before) as any
    after.content.splice(1, 1)
    expectAppError(() => assertRequiredBlocksKept(before, after, ['cta-1']), 'validation_failed')
  })

  it('必需区块被移进插槽仍算保留', () => {
    const before = samplePage()
    const after = structuredClone(before) as any
    const form = after.content.splice(2, 1)[0]
    after.content[1].props.children.push(form)
    expect(() => assertRequiredBlocksKept(before, after, ['form-1'])).not.toThrow()
  })

  it('删除非必需区块不抛错；必需列表为空时不抛错', () => {
    const before = samplePage()
    const after = structuredClone(before) as any
    after.content.splice(0, 1)
    expect(() => assertRequiredBlocksKept(before, after, ['form-1'])).not.toThrow()
    expect(() => assertRequiredBlocksKept(before, { ...after, content: [] }, [])).not.toThrow()
  })
})

// ================================================================ D

describe('D applyInlineTextEdit', () => {
  it('改顶层区块的字符串属性，返回新对象，不改入参', () => {
    const page = samplePage()
    const snap = structuredClone(page)
    const next = applyInlineTextEdit(page, 'hero-1', 'headline', 'Precision CNC parts')
    expect(next).not.toBe(page)
    expect(contentOf(next)[0]!.props.headline).toBe('Precision CNC parts')
    expect(page).toEqual(snap)
    // 其余部分不变
    const expected = structuredClone(snap) as any
    expected.content[0].props.headline = 'Precision CNC parts'
    expect(next).toEqual(expected)
  })

  it('插槽里的子区块同样能定位', () => {
    const page = samplePage()
    const snap = structuredClone(page)
    const next = applyInlineTextEdit(page, 'cta-1', 'headline', 'Talk to an engineer')
    expect(contentOf(next)[1]!.props.children[1].props.headline).toBe('Talk to an engineer')
    expect(page).toEqual(snap)
  })

  it('返回值与入参不共享可变结构', () => {
    const page = samplePage()
    const next = applyInlineTextEdit(page, 'hero-1', 'headline', 'A') as any
    next.content[1].props.children[0].props.items[0].title = 'MUTATED'
    next.root.props.title = 'MUTATED'
    expect(contentOf(page)[1]!.props.children[0].props.items[0].title).toBe('Own factory')
    expect(page.root.props.title).toBe('Home')
  })

  it('同一修改重复应用结果一致（幂等）', () => {
    const once = applyInlineTextEdit(samplePage(), 'hero-1', 'headline', 'Same')
    const twice = applyInlineTextEdit(once, 'hero-1', 'headline', 'Same')
    expect(twice).toEqual(once)
  })

  it('propKey 为 id、hidden 或以 _ 开头时抛 validation_failed', () => {
    for (const key of ['id', 'hidden', '_variant', '_v', '_anything']) {
      const page = samplePage()
      const snap = structuredClone(page)
      expectAppError(() => applyInlineTextEdit(page, 'hero-1', key, 'boxed'), 'validation_failed')
      expect(page).toEqual(snap)
    }
  })

  it('找不到区块抛 not_found', () => {
    expectAppError(() => applyInlineTextEdit(samplePage(), 'nope', 'headline', 'x'), 'not_found')
  })

  it('目标属性当前不是字符串时抛 validation_failed', () => {
    // 对象
    expectAppError(() => applyInlineTextEdit(samplePage(), 'hero-1', 'media', 'x'), 'validation_failed')
    // 数组
    expectAppError(() => applyInlineTextEdit(samplePage(), 'form-1', 'extraFields', 'x'), 'validation_failed')
    // 插槽
    expectAppError(() => applyInlineTextEdit(samplePage(), 'sec-1', 'children', 'x'), 'validation_failed')
    // 缺省（Hero 默认没有 eyebrow）
    expectAppError(() => applyInlineTextEdit(samplePage(), 'hero-1', 'eyebrow', 'x'), 'validation_failed')
  })

  it('目标属性是事实引用时抛 validation_failed（顶层与插槽内）', () => {
    const page = factPage()
    const snap = structuredClone(page)
    expectAppError(() => applyInlineTextEdit(page, 'fl-1', 'value', '500 pcs'), 'validation_failed')
    expectAppError(() => applyInlineTextEdit(page, 'fl-2', 'value', '15 days'), 'validation_failed')
    expect(page).toEqual(snap)
    // 同一区块的普通文字字段可以改
    const next = applyInlineTextEdit(page, 'fl-1', 'label', 'Minimum order')
    expect(contentOf(next)[0]!.props.label).toBe('Minimum order')
    expect(contentOf(next)[0]!.props.value).toEqual({ $fact: FACT_A })
  })
})
