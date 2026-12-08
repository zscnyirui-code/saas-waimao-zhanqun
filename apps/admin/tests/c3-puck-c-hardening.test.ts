// C3-PUCK-C 补充验收（规格 docs/engineering/c3-puck-c-spec.md 第 D 节 D.1–D.5）：reviewAiProposal 的加固要求。
// 由非实现方编写并锁定，实现者不得修改。页面构造与 FactLine 写法复制自已锁定的 c3-puck-c-ai.test.ts。
//
// 假设与说明：
// - 拒绝只断言 ok:false、issues 为非空字符串数组、不带 preview、不改入参（规格未规定错误文字）。
// - D.3 规模上限：sitespec 的整页校验本来就限制每页 200 个区块、patchSchema 限 200 条 op，
//   单看最终结果的用例无法证明“逐条检查”。所以这里构造“中间状态超限、最终结果合法”的补丁：
//     · 先 add 一个插槽里带 600 个子区块的 Section（> 500 区块），下一条再 remove 它；
//     · 先把 /root/props/description 换成 1,100,000 字符的字符串（> 1,000,000），下一条再换回原值。
//   最终页面与原页面相同，只有逐条检查才能拒绝；同时要求耗时 < 2s。
// - D.2 指数膨胀：20 条 copy /content → /content/2/props/children/0（每次复制都包含上一次的结果，体积翻倍），
//   要求拒绝且 < 2s——实现必须在应用之前或规模上限处停下，而不是先全部展开。
// - D.5 新增区块是否列入 changedBlockIds 不断言；removedBlockIds 按集合比较。

import { type BlockDefinition, CORE_BLOCKS, coreRegistry, createRegistry, defineBlock, type PageData, textOrFact } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { reviewAiProposal } from '../src/editor/ai-edit.ts'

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
const factRegistry = createRegistry([...CORE_BLOCKS, FactLine])

const defaults = (type: string): Record<string, unknown> => structuredClone(coreRegistry.get(type)!.defaults as Record<string, unknown>)
const block = (type: string, id: string, extra: Record<string, unknown> = {}) => ({ type, props: { ...defaults(type), ...extra, id } })

/** 主视觉 + 卖点条 + 区段（插槽里有行动号召条）+ 询价表单 + 第二个主视觉 */
function samplePage(): PageData {
  return {
    root: { props: { title: 'Home', description: 'Factory direct' } },
    content: [
      block('Hero', 'hero-1', { _v: 1, _variant: 'split', headline: 'Old headline' }),
      block('FeatureStrip', 'strip-1'),
      block('Section', 'sec-1', { children: [block('CtaBanner', 'cta-1')] }),
      block('InquiryForm', 'form-1'),
      block('Hero', 'hero-2', { headline: 'Second hero' }),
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
      block('InquiryForm', 'form-1'),
    ],
  } as PageData
}
const factBindings = [
  { blockId: 'fl-1', propKey: 'value', factId: FACT_A },
  { blockId: 'fl-2', propKey: 'value', factId: FACT_B },
]
const factOpts = { requiredBlockIds: ['form-1'], factBindings }
const baseOpts = { requiredBlockIds: ['form-1'], factBindings: [] as typeof factBindings }

type OkReview = { ok: true; preview: PageData; summary: string; changedBlockIds: string[]; removedBlockIds: string[]; rootChanged: boolean }
type Review = OkReview | { ok: false; issues: string[] }

function review(page: PageData, proposal: unknown, opts: Record<string, unknown> = baseOpts, registry = coreRegistry): Review {
  let r: Review | undefined
  expect(() => {
    r = reviewAiProposal(page, proposal as never, registry, opts as never) as unknown as Review
  }).not.toThrow()
  return r as Review
}

function expectOk(page: PageData, proposal: unknown, opts: Record<string, unknown> = baseOpts, registry = coreRegistry): OkReview {
  const sp = structuredClone(page)
  const sq = structuredClone(proposal)
  const r = review(page, proposal, opts, registry)
  expect(r.ok, r.ok ? '' : JSON.stringify((r as { issues: string[] }).issues)).toBe(true)
  expect(page).toEqual(sp)
  expect(proposal).toEqual(sq)
  return r as OkReview
}

function expectRejected(page: PageData, proposal: unknown, opts: Record<string, unknown> = baseOpts, registry = coreRegistry): string[] {
  const sp = structuredClone(page)
  const sq = structuredClone(proposal)
  const r = review(page, proposal, opts, registry)
  expect(r.ok).toBe(false)
  const issues = (r as { ok: false; issues: string[] }).issues
  expect(Array.isArray(issues)).toBe(true)
  expect(issues.length).toBeGreaterThan(0)
  for (const i of issues) expect(typeof i).toBe('string')
  expect(Object.hasOwn(r as object, 'preview')).toBe(false)
  expect(page).toEqual(sp)
  expect(proposal).toEqual(sq)
  return issues
}

const contentOf = (p: PageData) => p.content as unknown as { type: string; props: Record<string, any> }[]
const p = (ops: unknown[]) => ({ ops, summary: 's' })

// ================================================================ D.1 不许整块替换

describe('D.1 不许整块替换', () => {
  it('replace /content/0 换成另一个 id 的主视觉 → 拒', () => {
    expectRejected(samplePage(), p([{ op: 'replace', path: '/content/0', value: block('Hero', 'hero-x', { headline: 'X' }) }]))
  })

  it('replace /content/0 同 id 但换 _variant → 拒', () => {
    const page = samplePage()
    const v = structuredClone(contentOf(page)[0]!)
    v.props._variant = 'boxed'
    expectRejected(page, p([{ op: 'replace', path: '/content/0', value: v }]))
  })

  it('replace /content/0 同 id 同内容（原样）也拒', () => {
    const page = samplePage()
    expectRejected(page, p([{ op: 'replace', path: '/content/0', value: structuredClone(contentOf(page)[0]) }]))
  })

  it('replace /content/0 同 id、只改 headline 的整块写法也拒（必须落到 props/<键>）', () => {
    const page = samplePage()
    const v = structuredClone(contentOf(page)[0]!)
    v.props.headline = 'Via whole block'
    expectRejected(page, p([{ op: 'replace', path: '/content/0', value: v }]))
  })

  it('replace /content（整个区块数组，原样）→ 拒', () => {
    const page = samplePage()
    expectRejected(page, p([{ op: 'replace', path: '/content', value: structuredClone(page.content) }]))
  })

  it('replace 插槽数组本身 /content/2/props/children → 拒', () => {
    const page = samplePage()
    expectRejected(page, p([{ op: 'replace', path: '/content/2/props/children', value: structuredClone(contentOf(page)[2]!.props.children) }]))
    expectRejected(page, p([{ op: 'replace', path: '/content/2/props/children', value: [block('CtaBanner', 'cta-new')] }]))
  })

  it('replace 插槽元素 /content/2/props/children/0 → 拒（原样或换 id）', () => {
    const page = samplePage()
    expectRejected(page, p([{ op: 'replace', path: '/content/2/props/children/0', value: structuredClone(contentOf(page)[2]!.props.children[0]) }]))
    expectRejected(page, p([{ op: 'replace', path: '/content/2/props/children/0', value: block('CtaBanner', 'cta-x') }]))
  })

  it('replace /content/0/props/headline 仍 ok', () => {
    const r = expectOk(samplePage(), p([{ op: 'replace', path: '/content/0/props/headline', value: 'New headline' }]))
    expect(contentOf(r.preview)[0]!.props.headline).toBe('New headline')
    expect(r.changedBlockIds).toEqual(['hero-1'])
  })

  it('replace 插槽内子区块的 props 键仍 ok', () => {
    const r = expectOk(samplePage(), p([{ op: 'replace', path: '/content/2/props/children/0/props/headline', value: 'Talk to us' }]))
    expect(contentOf(r.preview)[2]!.props.children[0].props.headline).toBe('Talk to us')
  })

  it('add 新区块（新 id）到 /content/- 与插槽里 → ok', () => {
    const r = expectOk(samplePage(), p([{ op: 'add', path: '/content/-', value: block('CtaBanner', 'cta-new') }]))
    expect(contentOf(r.preview).map((b) => b.props.id)).toEqual(['hero-1', 'strip-1', 'sec-1', 'form-1', 'hero-2', 'cta-new'])
    const r2 = expectOk(samplePage(), p([{ op: 'add', path: '/content/2/props/children/1', value: block('CtaBanner', 'cta-2') }]))
    expect(contentOf(r2.preview)[2]!.props.children.map((b: any) => b.props.id)).toEqual(['cta-1', 'cta-2'])
  })

  it('add 新区块但用已有 id（顶层或插槽里的）→ 拒', () => {
    expectRejected(samplePage(), p([{ op: 'add', path: '/content/-', value: block('Hero', 'hero-2') }]))
    expectRejected(samplePage(), p([{ op: 'add', path: '/content/1', value: block('CtaBanner', 'cta-1') }]))
    expectRejected(samplePage(), p([{ op: 'add', path: '/content/2/props/children/-', value: block('CtaBanner', 'cta-1') }]))
  })

  it('先删再用同一 id 新增（变相整块替换）→ 拒', () => {
    expectRejected(
      samplePage(),
      p([
        { op: 'remove', path: '/content/4' },
        { op: 'add', path: '/content/-', value: block('Hero', 'hero-2', { headline: 'Replaced' }) },
      ]),
    )
  })
})

// ================================================================ D.2 不许 copy

describe('D.2 不许 copy', () => {
  it('props 内看似无害的 copy（标题复制到另一个主视觉标题）→ 拒', () => {
    expectRejected(samplePage(), p([{ op: 'copy', from: '/content/0/props/headline', path: '/content/4/props/headline' }]))
  })

  it('root.props 内的 copy → 拒', () => {
    expectRejected(samplePage(), p([{ op: 'copy', from: '/root/props/title', path: '/root/props/description' }]))
  })

  it('复制整个区块到新位置 → 拒', () => {
    expectRejected(samplePage(), p([{ op: 'copy', from: '/content/1', path: '/content/-' }]))
  })

  it('重复 copy /content 20 次（指数膨胀）→ 拒且耗时 < 2s', () => {
    const ops = Array.from({ length: 20 }, () => ({ op: 'copy', from: '/content', path: '/content/2/props/children/0' }))
    const t0 = performance.now()
    expectRejected(samplePage(), p(ops))
    expect(performance.now() - t0).toBeLessThan(2000)
  })
})

// ================================================================ D.3 规模上限（逐条）

describe('D.3 规模上限：逐条检查，超限立即停止', () => {
  it('中间状态超过 500 个区块（add 一个带 600 个子区块的 Section，再 remove）→ 拒且 < 2s', () => {
    const children = Array.from({ length: 600 }, (_, i) => block('CtaBanner', `bulk-${i}`))
    const ops = [
      { op: 'add', path: '/content/-', value: block('Section', 'sec-bulk', { children }) },
      { op: 'remove', path: '/content/5' },
    ]
    const t0 = performance.now()
    expectRejected(samplePage(), p(ops))
    expect(performance.now() - t0).toBeLessThan(2000)
  })

  it('中间状态整页 JSON 超过 1,000,000 字符（root 描述换成 1.1M 字符，再换回）→ 拒且 < 2s', () => {
    const ops = [
      { op: 'replace', path: '/root/props/description', value: 'x'.repeat(1_100_000) },
      { op: 'replace', path: '/root/props/description', value: 'Factory direct' },
    ]
    const t0 = performance.now()
    expectRejected(samplePage(), p(ops))
    expect(performance.now() - t0).toBeLessThan(2000)
  })

  it('用多条 add 区块凑超过 500 个区块（每条 add 一个带 100 个子区块的 Section，6 条后再全部删掉）→ 拒且 < 2s', () => {
    const ops: unknown[] = []
    for (let s = 0; s < 6; s++) {
      ops.push({ op: 'add', path: '/content/-', value: block('Section', `sec-b${s}`, { children: Array.from({ length: 100 }, (_, i) => block('CtaBanner', `b${s}-${i}`)) }) })
    }
    for (let s = 0; s < 6; s++) ops.push({ op: 'remove', path: '/content/5' })
    const t0 = performance.now()
    expectRejected(samplePage(), p(ops))
    expect(performance.now() - t0).toBeLessThan(2000)
  })

  it('对照：同样的“先加后删”在规模内（加 10 个子区块）→ ok，结果等于原页面', () => {
    const page = samplePage()
    const children = Array.from({ length: 10 }, (_, i) => block('CtaBanner', `small-${i}`))
    const r = expectOk(page, p([
      { op: 'add', path: '/content/-', value: block('Section', 'sec-small', { children }) },
      { op: 'remove', path: '/content/5' },
    ]))
    expect(r.preview).toEqual(page)
  })
})

// ================================================================ D.4 事实绑定区块不得消失

describe('D.4 事实绑定区块不得消失', () => {
  it('remove 顶层事实区块 /content/0（fl-1）→ 拒', () => {
    expectRejected(factPage(), p([{ op: 'remove', path: '/content/0' }]), factOpts, factRegistry)
  })

  it('remove 插槽里的事实区块（fl-2）→ 拒', () => {
    expectRejected(factPage(), p([{ op: 'remove', path: '/content/1/props/children/0' }]), factOpts, factRegistry)
  })

  it('remove 包含事实区块的区段（sec-1 连带 fl-2）→ 拒', () => {
    expectRejected(factPage(), p([{ op: 'remove', path: '/content/1' }]), factOpts, factRegistry)
  })

  it('删除非事实、非必需区块（hero-1）→ ok，removedBlockIds 含 hero-1', () => {
    const r = expectOk(factPage(), p([{ op: 'remove', path: '/content/2' }]), factOpts, factRegistry)
    expect(r.removedBlockIds).toEqual(['hero-1'])
    expect(contentOf(r.preview).map((b) => b.props.id)).toEqual(['fl-1', 'sec-1', 'form-1'])
  })
})

// ================================================================ D.5 removedBlockIds 与 rootChanged

describe('D.5 返回 removedBlockIds 与 rootChanged', () => {
  it('删除非事实非必需区块 strip-1 → removedBlockIds 恰为 [strip-1]，rootChanged false', () => {
    const r = expectOk(samplePage(), p([{ op: 'remove', path: '/content/1' }]))
    expect(r.removedBlockIds).toEqual(['strip-1'])
    expect(r.rootChanged).toBe(false)
  })

  it('删除带插槽的区段 sec-1 → removedBlockIds 含 sec-1 与插槽里的 cta-1', () => {
    const r = expectOk(samplePage(), p([{ op: 'remove', path: '/content/2' }]))
    expect([...r.removedBlockIds].sort()).toEqual(['cta-1', 'sec-1'])
  })

  it('只改 root.props → ok，rootChanged true，changedBlockIds 与 removedBlockIds 为空', () => {
    const r = expectOk(samplePage(), p([{ op: 'replace', path: '/root/props/title', value: 'Welcome' }]))
    expect(r.rootChanged).toBe(true)
    expect(r.changedBlockIds).toEqual([])
    expect(r.removedBlockIds).toEqual([])
  })

  it('改 root 值为原值 → rootChanged false', () => {
    const r = expectOk(samplePage(), p([{ op: 'replace', path: '/root/props/title', value: 'Home' }]))
    expect(r.rootChanged).toBe(false)
  })

  it('改标题 → rootChanged false，removedBlockIds []', () => {
    const r = expectOk(samplePage(), p([{ op: 'replace', path: '/content/0/props/headline', value: 'Hi' }]))
    expect(r.rootChanged).toBe(false)
    expect(r.removedBlockIds).toEqual([])
    expect(r.changedBlockIds).toEqual(['hero-1'])
  })

  it('空 ops → rootChanged false，removedBlockIds []', () => {
    const r = expectOk(samplePage(), p([]))
    expect(r.rootChanged).toBe(false)
    expect(r.removedBlockIds).toEqual([])
  })

  it('同一提案审查多次结果一致（可重放）', () => {
    const page = samplePage()
    const prop = p([{ op: 'remove', path: '/content/1' }])
    const a = expectOk(page, prop)
    const b = expectOk(page, prop)
    expect(b).toEqual(a)
  })
})
