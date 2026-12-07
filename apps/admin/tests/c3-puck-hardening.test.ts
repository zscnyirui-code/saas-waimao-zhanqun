// C3-PUCK 补充验收（规格 docs/engineering/c3-puck-spec.md 第 G 节）：必需区块兜底加固、fromPuckData 结构上限。
// 由非实现方编写并锁定，实现者不得修改。
//
// 假设：
// - AppError 按 `.code` 断言（packages/core/src/errors.ts），信息按 `.message` 断言含 blockId。
// - 嵌套深度：顶层区块为第 1 层，插槽里的子区块为第 2 层，以此类推；上限 4 层。
// - 全页区块总数含插槽内的区块，上限 500；构造时用 Columns 的三个插槽分摊，
//   避免顶层 120、每插槽 60 的既有上限先触发。
// - 结构超限时 fromPuckData 返回 ok:false，不抛错（包括 10000 层嵌套的输入）。

import { AppError } from '@platform/core'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { assertRequiredBlocksKept, fromPuckData } from '../src/editor/puck-data.ts'

const defaults = (type: string): Record<string, unknown> => structuredClone(coreRegistry.get(type)!.defaults as Record<string, unknown>)
const block = (type: string, id: string, extra: Record<string, unknown> = {}) => ({ type, props: { ...defaults(type), ...extra, id } })

/** 主视觉 + 区段（插槽里有一个卖点条和一个行动号召条）+ 询价表单 */
function samplePage(): PageData {
  return {
    root: { props: { title: 'Home', description: 'Factory direct' } },
    content: [
      block('Hero', 'hero-1'),
      block('Section', 'sec-1', { children: [block('FeatureStrip', 'strip-1'), block('CtaBanner', 'cta-1')] }),
      block('InquiryForm', 'form-1'),
    ],
  } as PageData
}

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
function run(data: unknown): FromResult {
  let r: FromResult | undefined
  expect(() => {
    r = fromPuckData(data, coreRegistry) as FromResult
  }).not.toThrow()
  return r as FromResult
}
function expectRejected(data: unknown): string[] {
  const r = run(data)
  expect(r.ok).toBe(false)
  const issues = (r as { ok: false; issues: string[] }).issues
  expect(Array.isArray(issues)).toBe(true)
  expect(issues.length).toBeGreaterThan(0)
  for (const i of issues) expect(typeof i).toBe('string')
  return issues
}
function expectAccepted(data: unknown): PageData {
  const r = run(data)
  expect(r.ok, r.ok ? '' : (r as { issues: string[] }).issues.join('\n')).toBe(true)
  return (r as { ok: true; page: PageData }).page
}

const page = (content: unknown[], rootProps: Record<string, unknown> = { title: 'Home' }) => ({ root: { props: rootProps }, content })

/** depth 层：depth-1 个 Section 逐层嵌套，最里面一个 Spacer */
function nested(depth: number, prefix = 'n'): Record<string, unknown> {
  let inner: Record<string, unknown> = block('Spacer', `${prefix}-leaf`)
  for (let d = depth - 1; d >= 1; d--) inner = block('Section', `${prefix}-${d}`, { children: [inner] })
  return inner
}

/** 共 total 个区块：3 个 Columns（各 3 插槽 × perSlot 个 Spacer）+ 补足的顶层 Spacer；深度 2 */
function manyBlocks(total: number, perSlot = 55): unknown[] {
  let n = 0
  const sp = () => block('Spacer', `sp-${n++}`)
  const content: unknown[] = []
  for (let c = 0; c < 3; c++) {
    const slots = (['first', 'second', 'third'] as const).map(() => Array.from({ length: perSlot }, sp))
    content.push(block('Columns', `col-${c}`, { ratio: '1:1:1', first: slots[0], second: slots[1], third: slots[2] }))
  }
  const used = 3 + 3 * 3 * perSlot
  for (let i = used; i < total; i++) content.push(sp())
  return content
}

function countBlocks(list: unknown[]): number {
  let n = 0
  const stack = [...list]
  while (stack.length) {
    const b = stack.pop() as { type: string; props: Record<string, unknown> }
    n++
    for (const s of coreRegistry.get(b.type)?.slots ?? []) {
      const ch = b.props[s]
      if (Array.isArray(ch)) stack.push(...ch)
    }
  }
  return n
}

// ================================================================ G.1 换类型

describe('G.1 assertRequiredBlocksKept：必需区块换类型视为删除', () => {
  it('顶层必需区块 InquiryForm 换成同 id 的 Spacer → validation_failed，信息含 blockId', () => {
    const before = samplePage()
    const after = structuredClone(before) as any
    after.content[2] = block('Spacer', 'form-1')
    const err = expectAppError(() => assertRequiredBlocksKept(before, after, ['form-1']), 'validation_failed')
    expect(err.message).toContain('form-1')
  })

  it('插槽里的必需区块换类型（CtaBanner → Spacer 同 id）→ validation_failed，信息含 blockId', () => {
    const before = samplePage()
    const after = structuredClone(before) as any
    after.content[1].props.children[1] = block('Spacer', 'cta-1')
    const err = expectAppError(() => assertRequiredBlocksKept(before, after, ['cta-1']), 'validation_failed')
    expect(err.message).toContain('cta-1')
  })

  it('必需区块移进插槽并同时换类型 → validation_failed', () => {
    const before = samplePage()
    const after = structuredClone(before) as any
    after.content.splice(2, 1)
    after.content[1].props.children.push(block('RichText', 'form-1'))
    const err = expectAppError(() => assertRequiredBlocksKept(before, after, ['form-1']), 'validation_failed')
    expect(err.message).toContain('form-1')
  })

  it('非必需区块换类型不抛错', () => {
    const before = samplePage()
    const after = structuredClone(before) as any
    after.content[0] = block('Spacer', 'hero-1')
    expect(() => assertRequiredBlocksKept(before, after, ['form-1', 'cta-1'])).not.toThrow()
  })

  it('类型相同只改文字不抛错（顶层与插槽）', () => {
    const before = samplePage()
    const after = structuredClone(before) as any
    after.content[0].props.headline = 'Changed headline'
    after.content[1].props.children[1].props.headline = 'Changed CTA'
    expect(() => assertRequiredBlocksKept(before, after, ['hero-1', 'cta-1', 'form-1'])).not.toThrow()
  })
})

// ================================================================ G.1 隐藏

describe('G.1 assertRequiredBlocksKept：必需区块不能隐藏', () => {
  it('顶层必需区块 props.hidden === true → validation_failed，信息含 blockId', () => {
    const before = samplePage()
    const after = structuredClone(before) as any
    after.content[2].props.hidden = true
    const err = expectAppError(() => assertRequiredBlocksKept(before, after, ['form-1']), 'validation_failed')
    expect(err.message).toContain('form-1')
  })

  it('插槽里的必需区块 hidden === true → validation_failed，信息含 blockId', () => {
    const before = samplePage()
    const after = structuredClone(before) as any
    after.content[1].props.children[1].props.hidden = true
    const err = expectAppError(() => assertRequiredBlocksKept(before, after, ['cta-1']), 'validation_failed')
    expect(err.message).toContain('cta-1')
  })

  it('必需区块 hidden: false 或缺省不抛错', () => {
    const before = samplePage()
    const after = structuredClone(before) as any
    after.content[2].props.hidden = false
    expect(() => assertRequiredBlocksKept(before, after, ['form-1', 'cta-1'])).not.toThrow()
    expect(() => assertRequiredBlocksKept(before, structuredClone(before), ['form-1', 'cta-1'])).not.toThrow()
  })

  it('非必需区块 hidden: true 不抛错', () => {
    const before = samplePage()
    const after = structuredClone(before) as any
    after.content[0].props.hidden = true
    after.content[1].props.children[0].props.hidden = true
    expect(() => assertRequiredBlocksKept(before, after, ['form-1', 'cta-1'])).not.toThrow()
  })
})

// ================================================================ G.2 深度

describe('G.2 fromPuckData：嵌套深度不超过 4 层', () => {
  it('4 层（Section > Section > Section > Spacer）通过', () => {
    const data = page([nested(4)])
    const p = expectAccepted(data)
    expect(p.content).toEqual(data.content)
  })

  it('5 层 → ok:false', () => {
    expectRejected(page([nested(5)]))
  })

  it('5 层出现在插槽深处（顶层旁边还有合法区块）同样 ok:false', () => {
    expectRejected(page([block('Hero', 'hero-1'), block('Section', 'outer', { children: [block('Spacer', 'x'), nested(4, 'deep')] })]))
  })

  it('嵌套 10000 层的输入调用不抛错，且 ok:false', () => {
    const data = page([nested(10000, 'z')])
    expectRejected(data)
  })
})

// ================================================================ G.2 总数

describe('G.2 fromPuckData：全页区块总数不超过 500', () => {
  it('构造自检：501 与 500 的计数正确，且未超过顶层 120、每插槽 60', () => {
    const c501 = manyBlocks(501)
    const c500 = manyBlocks(500)
    expect(countBlocks(c501)).toBe(501)
    expect(countBlocks(c500)).toBe(500)
    expect(c501.length).toBeLessThanOrEqual(120)
  })

  it('501 个（含插槽）→ ok:false', () => {
    expectRejected(page(manyBlocks(501)))
  })

  it('500 个且层数合法 → 不因总数被拒，ok:true', () => {
    const data = page(manyBlocks(500))
    const p = expectAccepted(data)
    expect(countBlocks(p.content as unknown[])).toBe(500)
  })
})

// ================================================================ G.2 原型键

describe('G.2 fromPuckData：自有键 __proto__ / constructor / prototype 一律拒绝', () => {
  const FORBIDDEN = ['__proto__', 'constructor', 'prototype'] as const

  /** 用 JSON.parse 确保 key 是自有键（字面量里的 __proto__ 会改原型而不是建键） */
  const withOwnKey = (obj: Record<string, unknown>, key: string): Record<string, unknown> => {
    const json = JSON.stringify(obj)
    const injected = `{${JSON.stringify(key)}:{"polluted":true},${json.slice(1)}`
    const out = JSON.parse(injected) as Record<string, unknown>
    expect(Object.hasOwn(out, key)).toBe(true)
    return out
  }

  for (const key of FORBIDDEN) {
    it(`顶层区块 props 有自有键 ${key} → ok:false`, () => {
      const b = block('Spacer', 'sp-1')
      const data = page([{ type: b.type, props: withOwnKey(b.props, key) }])
      expectRejected(data)
    })

    it(`插槽子区块 props 有自有键 ${key} → ok:false`, () => {
      const child = block('Spacer', 'sp-1')
      const data = page([block('Section', 'sec-1', { children: [{ type: child.type, props: withOwnKey(child.props, key) }] })])
      expectRejected(data)
    })

    it(`root.props 有自有键 ${key} → ok:false`, () => {
      const data = page([block('Spacer', 'sp-1')], withOwnKey({ title: 'Home' }, key))
      expectRejected(data)
    })

    it(`区块对象本身（type/props 同级）有自有键 ${key} → ok:false`, () => {
      const data = page([withOwnKey(block('Spacer', 'sp-1'), key)])
      expectRejected(data)
    })

    it(`页面顶层对象有自有键 ${key} → ok:false`, () => {
      const data = withOwnKey(page([block('Spacer', 'sp-1')]), key)
      expectRejected(data)
    })
  }

  it('对照：同样的页面不带这些键时 ok:true（保证上面的拒绝来自键名）', () => {
    expectAccepted(page([block('Section', 'sec-1', { children: [block('Spacer', 'sp-1')] })]))
  })
})
