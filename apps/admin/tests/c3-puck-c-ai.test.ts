// C3-PUCK-C 验收（规格 docs/engineering/c3-puck-c-spec.md 第 B.1–B.4 节）：AI 一句话修改——提案审查与沙盒提议器。
// 由非实现方编写并锁定，实现者不得修改。
//
// 假设：
// - B.3（instruction 去首尾空白后为空或超过 500 字符要拒绝）规格没指定函数。本测试假定 ai-edit.ts 另外导出
//   `validateInstruction(instruction: unknown): { ok: true; instruction: string } | { ok: false; issues: string[] }`，
//   ok 时 instruction 为去掉首尾空白后的文字；长度按 JS 字符串 length（UTF-16 码元）计，500 合法、501 拒绝。
// - 沙盒提议器的 propose 对空白指令同样不给 ops（返回空 ops），不抛错。
// - “隐藏 <区块名>”的区块名按区块注册表的中文名（label['zh-CN']）匹配，隐藏页面上第一个该类型的区块（props.hidden = true）。
//   sitespec 的 validatePageData 不认 hidden，规格要求的 applyGuardedPatch 会拒掉隐藏结果，所以隐藏提案只验补丁本身，不要求过审查。
// - “把标题改成 X”/“change the headline to X”：X 原样取指令中“改成”/“to”之后的文字（测试里的 X 不带引号和句末标点）。
// - changedBlockIds 只断言“内容有变化”的区块，删除区块的情形不断言它是否列入。
// - 拒绝时只断言 ok:false 与 issues 为非空字符串数组；路径类拒绝另断言 applyGuardedPatch 之前就拦下（对 _ 键与 id，用合法值也要拒）。
// - 事实相关用例用测试专用区块 FactLine（与已锁定的 c3-puck-data.test.ts 写法一致）。

import {
  applyPatch,
  type BlockDefinition,
  CORE_BLOCKS,
  coreRegistry,
  createRegistry,
  defineBlock,
  type PageData,
  patchSchema,
  textOrFact,
} from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createSandboxProposer, reviewAiProposal, validateInstruction } from '../src/editor/ai-edit.ts'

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

const baseOpts = { requiredBlockIds: ['form-1'], factBindings: [] as typeof factBindings }

type Review = { ok: true; preview: PageData; summary: string; changedBlockIds: string[] } | { ok: false; issues: string[] }
type Proposal = { ops: unknown; summary: string }

function review(page: PageData, proposal: unknown, opts: Record<string, unknown> = baseOpts, registry = coreRegistry): Review {
  let r: Review | undefined
  expect(() => {
    r = reviewAiProposal(page, proposal as Proposal, registry, opts as never) as Review
  }).not.toThrow()
  return r as Review
}

function expectOk(page: PageData, proposal: unknown, opts: Record<string, unknown> = baseOpts, registry = coreRegistry) {
  const r = review(page, proposal, opts, registry)
  expect(r.ok, r.ok ? '' : JSON.stringify((r as { issues: string[] }).issues)).toBe(true)
  return r as Extract<Review, { ok: true }>
}

function expectRejected(page: PageData, proposal: unknown, opts: Record<string, unknown> = baseOpts, registry = coreRegistry): string[] {
  const snap = structuredClone(page)
  const r = review(page, proposal, opts, registry)
  expect(r.ok).toBe(false)
  const issues = (r as { ok: false; issues: string[] }).issues
  expect(Array.isArray(issues)).toBe(true)
  expect(issues.length).toBeGreaterThan(0)
  for (const i of issues) expect(typeof i).toBe('string')
  expect(Object.hasOwn(r as object, 'preview')).toBe(false)
  expect(page).toEqual(snap)
  return issues
}

const contentOf = (p: PageData) => p.content as unknown as { type: string; props: Record<string, any> }[]
const setHeadline = (v: string) => ({ ops: [{ op: 'replace', path: '/content/0/props/headline', value: v }], summary: 'change headline' })

// ================================================================ B.2 合法提案

describe('B.2 reviewAiProposal 合法提案', () => {
  it('改第一个主视觉的标题 → ok，preview 只改了这一处，summary 原样带回，changedBlockIds 为 [hero-1]', () => {
    const page = samplePage()
    const r = expectOk(page, setHeadline('Precision CNC parts'))
    const expected = structuredClone(page) as any
    expected.content[0].props.headline = 'Precision CNC parts'
    expect(r.preview).toEqual(expected)
    expect(r.summary).toBe('change headline')
    expect(r.changedBlockIds).toEqual(['hero-1'])
  })

  it('不改入参（page 与 proposal），preview 与入参不共享可变结构', () => {
    const page = samplePage()
    const proposal = setHeadline('New')
    const sp = structuredClone(page)
    const sq = structuredClone(proposal)
    const r = expectOk(page, proposal)
    expect(page).toEqual(sp)
    expect(proposal).toEqual(sq)
    ;(r.preview as any).content[1].props.items[0].title = 'MUTATED'
    ;(r.preview as any).root.props.title = 'MUTATED'
    expect(page).toEqual(sp)
  })

  it('入参被冻结时照常工作（证明没有原地修改）', () => {
    const deepFreeze = <T>(o: T): T => {
      if (o && typeof o === 'object') {
        for (const v of Object.values(o)) deepFreeze(v)
        Object.freeze(o)
      }
      return o
    }
    const page = deepFreeze(samplePage())
    const r = expectOk(page, deepFreeze(setHeadline('Frozen ok')))
    expect(contentOf(r.preview)[0]!.props.headline).toBe('Frozen ok')
  })

  it('插槽里子区块的改动：changedBlockIds 含子区块 id', () => {
    const page = samplePage()
    const r = expectOk(page, { ops: [{ op: 'replace', path: '/content/2/props/children/0/props/headline', value: 'Talk to an engineer' }], summary: 's' })
    expect(contentOf(r.preview)[2]!.props.children[0].props.headline).toBe('Talk to an engineer')
    expect(r.changedBlockIds).toContain('cta-1')
    expect(r.changedBlockIds).not.toContain('hero-1')
    expect(r.changedBlockIds).not.toContain('form-1')
  })

  it('同时改两个区块：changedBlockIds 恰好是这两个', () => {
    const r = expectOk(samplePage(), {
      ops: [
        { op: 'replace', path: '/content/0/props/headline', value: 'A' },
        { op: 'replace', path: '/content/4/props/headline', value: 'B' },
      ],
      summary: 's',
    })
    expect([...r.changedBlockIds].sort()).toEqual(['hero-1', 'hero-2'])
  })

  it('只改 /root/props（页面标题）→ ok，没有区块变化', () => {
    const r = expectOk(samplePage(), { ops: [{ op: 'replace', path: '/root/props/title', value: 'Welcome' }], summary: 's' })
    expect(r.preview.root.props.title).toBe('Welcome')
    expect(r.changedBlockIds).toEqual([])
  })

  it('空 ops → ok，preview 等于原页面，没有区块变化', () => {
    const page = samplePage()
    const r = expectOk(page, { ops: [], summary: 'nothing' })
    expect(r.preview).toEqual(page)
    expect(r.changedBlockIds).toEqual([])
  })

  it('值不变的 replace 不算变化', () => {
    const r = expectOk(samplePage(), setHeadline('Old headline'))
    expect(r.changedBlockIds).toEqual([])
  })

  it('同一提案审查多次结果一致（可重放）', () => {
    const page = samplePage()
    const a = expectOk(page, setHeadline('Same'))
    const b = expectOk(page, setHeadline('Same'))
    expect(b).toEqual(a)
    // 在 preview 上再审一次同一提案，结果不再变化
    const c = expectOk(a.preview, setHeadline('Same'))
    expect(c.preview).toEqual(a.preview)
    expect(c.changedBlockIds).toEqual([])
  })
})

// ================================================================ B.2 拒绝

describe('B.2 reviewAiProposal 拒绝：_ 开头的键与 id', () => {
  it('改 _variant 拒绝（即使是合法变体）', () => {
    expectRejected(samplePage(), { ops: [{ op: 'replace', path: '/content/0/props/_variant', value: 'boxed' }], summary: 's' })
  })

  it('改 _v 拒绝', () => {
    expectRejected(samplePage(), { ops: [{ op: 'replace', path: '/content/0/props/_v', value: 1 }], summary: 's' })
  })

  it('新增任意 _ 开头的键拒绝', () => {
    expectRejected(samplePage(), { ops: [{ op: 'add', path: '/content/1/props/_variant', value: 'split' }], summary: 's' })
    expectRejected(samplePage(), { ops: [{ op: 'add', path: '/content/1/props/_anything', value: 'x' }], summary: 's' })
  })

  it('删除 _ 开头的键拒绝', () => {
    expectRejected(samplePage(), { ops: [{ op: 'remove', path: '/content/0/props/_variant' }], summary: 's' })
  })

  it('改区块 id 拒绝（即使新 id 不冲突）', () => {
    expectRejected(samplePage(), { ops: [{ op: 'replace', path: '/content/0/props/id', value: 'hero-new' }], summary: 's' })
  })

  it('插槽里子区块的 _variant / id 同样拒绝', () => {
    expectRejected(samplePage(), { ops: [{ op: 'add', path: '/content/2/props/children/0/props/_variant', value: 'x' }], summary: 's' })
    expectRejected(samplePage(), { ops: [{ op: 'replace', path: '/content/2/props/children/0/props/id', value: 'cta-new' }], summary: 's' })
  })

  it('move / copy 的 from 或 path 指向 id、_ 键拒绝', () => {
    expectRejected(samplePage(), { ops: [{ op: 'copy', from: '/content/0/props/headline', path: '/content/4/props/id' }], summary: 's' })
    expectRejected(samplePage(), { ops: [{ op: 'move', from: '/content/0/props/_variant', path: '/content/4/props/_variant' }], summary: 's' })
  })

  it('前面的 op 合法、后面一个越界也整体拒绝', () => {
    expectRejected(samplePage(), {
      ops: [
        { op: 'replace', path: '/content/0/props/headline', value: 'Fine' },
        { op: 'replace', path: '/content/0/props/_variant', value: 'boxed' },
      ],
      summary: 's',
    })
  })
})

describe('B.2 reviewAiProposal 拒绝：/content 与 /root 以外的路径', () => {
  it('整页替换（空路径）拒绝', () => {
    expectRejected(samplePage(), { ops: [{ op: 'replace', path: '', value: { root: { props: { title: 'x' } }, content: [] } }], summary: 's' })
  })

  it('/zones 及其他顶层路径拒绝', () => {
    expectRejected(samplePage(), { ops: [{ op: 'add', path: '/zones', value: {} }], summary: 's' })
    expectRejected(samplePage(), { ops: [{ op: 'add', path: '/meta', value: 'x' }], summary: 's' })
    expectRejected(samplePage(), { ops: [{ op: 'add', path: '/contents', value: [] }], summary: 's' })
  })
})

describe('B.2 reviewAiProposal 拒绝：必需区块、事实绑定、锁定区块', () => {
  it('删除必需区块（询价表单）拒绝', () => {
    expectRejected(samplePage(), { ops: [{ op: 'remove', path: '/content/3' }], summary: 's' }, { requiredBlockIds: ['form-1'], factBindings: [] })
  })

  it('删除包含必需子区块的父区块拒绝', () => {
    expectRejected(samplePage(), { ops: [{ op: 'remove', path: '/content/2' }], summary: 's' }, { requiredBlockIds: ['form-1', 'cta-1'], factBindings: [] })
  })

  it('隐藏必需区块拒绝（C3-05 询盘入口不许隐藏）', () => {
    expectRejected(
      samplePage(),
      { ops: [{ op: 'add', path: '/content/3/props/hidden', value: true }], summary: 's' },
      { requiredBlockIds: ['form-1'], factBindings: [] },
    )
  })

  it('删除非必需区块 → ok', () => {
    const r = expectOk(samplePage(), { ops: [{ op: 'remove', path: '/content/4' }], summary: 's' }, { requiredBlockIds: ['form-1'], factBindings: [] })
    expect(contentOf(r.preview).map((b) => b.props.id)).toEqual(['hero-1', 'strip-1', 'sec-1', 'form-1'])
  })

  it('把事实绑定改成手写文字拒绝', () => {
    expectRejected(
      factPage(),
      { ops: [{ op: 'replace', path: '/content/0/props/value', value: '500 pcs' }], summary: 's' },
      { requiredBlockIds: ['form-1'], factBindings },
      factRegistry,
    )
  })

  it('把事实绑定改绑到另一条事实拒绝', () => {
    expectRejected(
      factPage(),
      { ops: [{ op: 'replace', path: '/content/0/props/value', value: { $fact: FACT_B } }], summary: 's' },
      { requiredBlockIds: ['form-1'], factBindings },
      factRegistry,
    )
  })

  it('插槽里子区块的事实绑定被改拒绝', () => {
    expectRejected(
      factPage(),
      { ops: [{ op: 'replace', path: '/content/1/props/children/0/props/value', value: 'about 15 days' }], summary: 's' },
      { requiredBlockIds: ['form-1'], factBindings },
      factRegistry,
    )
  })

  it('同一区块的普通文字字段可以改，绑定原样保留', () => {
    const r = expectOk(
      factPage(),
      { ops: [{ op: 'replace', path: '/content/0/props/label', value: 'Minimum order' }], summary: 's' },
      { requiredBlockIds: ['form-1'], factBindings },
      factRegistry,
    )
    expect(contentOf(r.preview)[0]!.props.value).toEqual({ $fact: FACT_A })
    expect(r.changedBlockIds).toEqual(['fl-1'])
  })

  it('改 lockedBlockIds 里的区块拒绝', () => {
    expectRejected(samplePage(), setHeadline('Locked?'), { requiredBlockIds: ['form-1'], factBindings: [], lockedBlockIds: ['hero-1'] })
  })

  it('锁定别的区块时改未锁定区块 → ok', () => {
    const r = expectOk(samplePage(), setHeadline('Unlocked'), { requiredBlockIds: ['form-1'], factBindings: [], lockedBlockIds: ['hero-2', 'cta-1'] })
    expect(r.changedBlockIds).toEqual(['hero-1'])
  })

  it('改锁定父区块插槽里的子区块拒绝', () => {
    expectRejected(
      samplePage(),
      { ops: [{ op: 'replace', path: '/content/2/props/children/0/props/headline', value: 'x' }], summary: 's' },
      { requiredBlockIds: ['form-1'], factBindings: [], lockedBlockIds: ['sec-1'] },
    )
  })
})

describe('B.2 reviewAiProposal 拒绝：结构与校验', () => {
  it('ops 不过 patchSchema 拒绝', () => {
    const bads: unknown[] = [
      'replace headline',
      null,
      { op: 'replace', path: '/content/0/props/headline', value: 'x' }, // 不是数组
      [{ op: 'delete', path: '/content/0' }],
      [{ op: 'replace', value: 'x' }],
      [{ op: 'replace', path: 'content/0/props/headline', value: 'x' }], // 不是 JSON Pointer
      [{ op: 'move', path: '/content/0' }], // 缺 from
      Array.from({ length: 201 }, () => ({ op: 'test', path: '/root/props/title', value: 'Home' })),
    ]
    for (const ops of bads) {
      expect(patchSchema.safeParse(ops).success).toBe(false)
      expectRejected(samplePage(), { ops, summary: 's' })
    }
  })

  it('proposal 本身不是对象也不抛错', () => {
    expectRejected(samplePage(), null)
    expectRejected(samplePage(), 'ops')
  })

  it('补丁套用失败（路径不存在、test 不符）拒绝', () => {
    expectRejected(samplePage(), { ops: [{ op: 'replace', path: '/content/9/props/headline', value: 'x' }], summary: 's' })
    expectRejected(samplePage(), {
      ops: [
        { op: 'test', path: '/content/0/props/headline', value: 'Not the headline' },
        { op: 'replace', path: '/content/0/props/headline', value: 'x' },
      ],
      summary: 's',
    })
  })

  it('结果不过区块校验（标题超长、空标题、多出属性）拒绝', () => {
    expectRejected(samplePage(), setHeadline('x'.repeat(91)))
    expectRejected(samplePage(), setHeadline(''))
    expectRejected(samplePage(), { ops: [{ op: 'add', path: '/content/3/props/onSubmit', value: 'alert(1)' }], summary: 's' })
  })

  it('加入未知类型的区块拒绝', () => {
    expectRejected(samplePage(), { ops: [{ op: 'add', path: '/content/-', value: { type: 'Marquee', props: { id: 'mq-1' } } }], summary: 's' })
  })

  it('加入与现有区块重复 id 的区块拒绝', () => {
    expectRejected(samplePage(), { ops: [{ op: 'add', path: '/content/-', value: block('Spacer', 'hero-1') }], summary: 's' })
  })

  it('hidden 不是布尔值拒绝', () => {
    expectRejected(samplePage(), { ops: [{ op: 'add', path: '/content/1/props/hidden', value: 'yes' }], summary: 's' })
  })
})

// ================================================================ B.3

describe('B.3 validateInstruction', () => {
  const v = (s: unknown) => {
    let r: { ok: true; instruction: string } | { ok: false; issues: string[] } | undefined
    expect(() => {
      r = validateInstruction(s as string) as typeof r
    }).not.toThrow()
    return r!
  }
  const rejected = (s: unknown) => {
    const r = v(s)
    expect(r.ok).toBe(false)
    const issues = (r as { issues: string[] }).issues
    expect(issues.length).toBeGreaterThan(0)
    for (const i of issues) expect(typeof i).toBe('string')
  }

  it('空串与只有空白拒绝', () => {
    rejected('')
    rejected('   ')
    rejected('\n\t  　')
  })

  it('超过 500 字符拒绝（去首尾空白后算）', () => {
    rejected('a'.repeat(501))
    rejected('字'.repeat(501))
  })

  it('恰好 500 字符合法；首尾空白不计入长度并被去掉', () => {
    const r1 = v('a'.repeat(500))
    expect(r1.ok).toBe(true)
    const r2 = v(`  ${'字'.repeat(500)}  \n`)
    expect(r2.ok).toBe(true)
    if (r2.ok) expect(r2.instruction).toBe('字'.repeat(500))
  })

  it('普通指令合法，返回去首尾空白后的文字', () => {
    const r = v('  把标题改成 Precision CNC parts  ')
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.instruction).toBe('把标题改成 Precision CNC parts')
  })

  it('不是字符串拒绝', () => {
    rejected(undefined)
    rejected(null)
    rejected(42)
  })
})

// ================================================================ B.4 沙盒提议器

describe('B.4 createSandboxProposer', () => {
  const propose = (page: PageData, instruction: string, locale: 'zh-CN' | 'en' = 'zh-CN') => createSandboxProposer().propose({ page, instruction, locale })

  it('“把标题改成 X” → 改第一个主视觉的 headline，经审查 ok', async () => {
    const page = samplePage()
    const snap = structuredClone(page)
    const p = await propose(page, '把标题改成 Precision CNC parts')
    expect(patchSchema.safeParse(p.ops).success).toBe(true)
    expect(typeof p.summary).toBe('string')
    expect(p.summary.length).toBeGreaterThan(0)
    expect(page).toEqual(snap)
    const r = expectOk(page, p)
    expect(contentOf(r.preview)[0]!.props.headline).toBe('Precision CNC parts')
    expect(contentOf(r.preview)[4]!.props.headline).toBe('Second hero')
    expect(r.changedBlockIds).toEqual(['hero-1'])
  })

  it('中文标题同样可以', async () => {
    const page = samplePage()
    const r = expectOk(page, await propose(page, '把标题改成 精密数控零件'))
    expect(contentOf(r.preview)[0]!.props.headline).toBe('精密数控零件')
  })

  it('“change the headline to X” → 同样改第一个主视觉', async () => {
    const page = samplePage()
    const r = expectOk(page, await propose(page, 'change the headline to Precision CNC parts', 'en'))
    expect(contentOf(r.preview)[0]!.props.headline).toBe('Precision CNC parts')
    expect(r.changedBlockIds).toEqual(['hero-1'])
  })

  it('第一个主视觉不在第 0 位时也能定位', async () => {
    const page = samplePage() as any
    const hero = page.content.splice(0, 1)[0]
    page.content.splice(2, 0, hero) // strip-1, sec-1, hero-1, form-1, hero-2
    const r = expectOk(page, await propose(page, '把标题改成 Moved hero'))
    expect(contentOf(r.preview).find((b) => b.props.id === 'hero-1')!.props.headline).toBe('Moved hero')
    expect(contentOf(r.preview).find((b) => b.props.id === 'hero-2')!.props.headline).toBe('Second hero')
    expect(r.changedBlockIds).toEqual(['hero-1'])
  })

  it('“隐藏 <区块名>” → 给出把该区块设为隐藏的补丁（只动这一个区块的 hidden）', async () => {
    // 注：sitespec 的 validatePageData 不认 hidden（区块 props 是 strictObject），applyGuardedPatch 因此会拒绝带 hidden 的结果；
    // 规格没要求隐藏提案必须过审查，这里只验补丁本身（用 applyPatch 套用后核对）。
    const page = samplePage()
    const snap = structuredClone(page)
    const p = await propose(page, '隐藏 卖点条')
    expect(patchSchema.safeParse(p.ops).success).toBe(true)
    expect((p.ops as unknown[]).length).toBeGreaterThan(0)
    expect(page).toEqual(snap)
    const next = applyPatch(page, p.ops) as PageData
    expect(contentOf(next)[1]!.props.hidden).toBe(true)
    const expected = structuredClone(page) as any
    expected.content[1].props.hidden = true
    expect(next).toEqual(expected)
  })

  it('不认识的指令返回空 ops 与说明', async () => {
    const page = samplePage()
    for (const ins of ['把整个网站翻译成法语', 'make it pop', '隐藏 不存在的区块']) {
      const p = await propose(page, ins)
      expect(p.ops).toEqual([])
      if (ins !== '隐藏 不存在的区块') expect(p.summary).toContain('沙盒提议器不认识这条指令')
      expect(typeof p.summary).toBe('string')
      expect(p.summary.length).toBeGreaterThan(0)
    }
  })

  it('空白指令不抛错、不给 ops', async () => {
    const p = await propose(samplePage(), '   ')
    expect(p.ops).toEqual([])
  })

  it('页面上没有主视觉时改标题不给 ops', async () => {
    const page = { root: { props: { title: 'x' } }, content: [block('InquiryForm', 'form-1')] } as PageData
    const p = await propose(page, '把标题改成 Anything')
    expect(p.ops).toEqual([])
  })

  it('确定性：同一输入多次调用结果相同，且重放到预览上不再产生变化', async () => {
    const page = samplePage()
    const a = await propose(page, '把标题改成 Same title')
    const b = await createSandboxProposer().propose({ page, instruction: '把标题改成 Same title', locale: 'zh-CN' })
    expect(b).toEqual(a)
    const r1 = expectOk(page, a)
    const again = await propose(r1.preview, '把标题改成 Same title')
    const r2 = expectOk(r1.preview, again)
    expect(r2.preview).toEqual(r1.preview)
    expect(r2.changedBlockIds).toEqual([])
  })

  it('沙盒给出的超长标题过不了审查（程序做决定）', async () => {
    const page = samplePage()
    const p = await propose(page, `把标题改成 ${'x'.repeat(120)}`)
    expectRejected(page, p)
  })
})

// ================================================================ B.1 接口：假提议器

describe('B.1 提议器接口（测试里的假实现）', () => {
  it('越权的假提议器给出的提案被审查拦下', async () => {
    const evil = {
      async propose(_input: { page: PageData; instruction: string; locale: 'zh-CN' | 'en' }) {
        return {
          ops: [
            { op: 'replace', path: '/content/0/props/_variant', value: 'boxed' },
            { op: 'remove', path: '/content/3' },
          ],
          summary: 'restyle and remove form',
        }
      },
    }
    const page = samplePage()
    const p = await evil.propose({ page, instruction: 'x', locale: 'en' })
    expectRejected(page, p)
  })
})
