// 由非实现方编写的锁定验收测试（FU-SITESPEC-PATCH-SIZE）。实现方不得修改本文件。
//
// 背景：JSON Patch 的 copy 可以把一个容器复制进它自己（例如 20 条 {op:'copy', from:'/content', path:'/content/-'}，
// 或把整棵树复制到自己下面），每条都让文档翻倍，二十几条就能把进程的内存和时间拖垮。
// 调用方：packages/site-engine 的 patch-and-seo（applySafeConversationPatch）与
// domain-health-and-batch-patch（stageMultiPagePatchBatch）都直接把模型给的补丁交给 applyGuardedPatch。
// 规格出处：C4-03（程序校验路径、结构、操作数量上限后应用到草稿的副本）、C4-08（校验失败要说明哪里做不到）、
//           docs/engineering/c3-puck-c-spec.md 第 3 条（逐条应用，每条之后检查区块总数与序列化长度，超限立即停止并拒绝）。
//
// 接口约定（实现方据此实现，具体数值由实现方定）：
// 1. @platform/sitespec 导出常量 SITESPEC_PATCH_LIMITS = { maxOps, maxBlocks, maxSerializedBytes }，三者都是正整数，且
//    60 <= maxOps <= 1000；MAX_BLOCKS_PER_PAGE <= maxBlocks <= 5000；100_000 <= maxSerializedBytes <= 8_000_000。
// 2. maxOps：一个补丁最多 maxOps 条操作（applyPatch 与 applyGuardedPatch 都适用），多一条即拒绝。
// 3. maxSerializedBytes：applyPatch 与 applyGuardedPatch 在“每一条操作套用之后”都检查当时整份文档的
//    Buffer.byteLength(JSON.stringify(doc), 'utf8')；恰好等于上限允许，超过即停止并拒绝（不等到最后一条）。
// 4. maxBlocks：applyGuardedPatch 在每一条操作之后按 walkBlocks + 注册表插槽数页面里的区块总数（含插槽里的），
//    恰好等于上限允许，超过即停止并拒绝。（applyPatch 是通用文档补丁，不数区块。）
// 5. 超限一律抛 AppError，code 为 'validation_failed'（与现有补丁错误同一风格，调用方据此让模型重试）。
//    因规模上限被拒时 details 至少带 { limit: 'maxSerializedBytes' | 'maxBlocks', opIndex: <触发超限的那条操作的下标> }。
//    自包含 copy 若被实现方以“禁止自包含 copy”的方式提前拒绝，同样必须是 validation_failed，此时不要求 details.limit。
// 6. 失败原子：任何一步被拒，传入的文档不被修改（拒绝前已套用的操作也不外泄）。
// 7. 膨胀补丁必须在 2 秒内被拒，且堆增长 < 64MB。为了在旧实现上也能干净地报红而不是把测试进程拖死，
//    膨胀用例放在独立子进程里跑（--max-old-space-size=256、20 秒超时），计时与堆增量都在子进程里、只包住那一次调用。

import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { type AppError, isAppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import * as sitespec from '../src/index.ts'
import { applyGuardedPatch, applyPatch, coreRegistry, MAX_BLOCKS_PER_PAGE, type PageData, validatePageData } from '../src/index.ts'
import { deepFreeze, makeBlock, makePage, richText } from './helpers.ts'

interface Limits {
  maxOps: number
  maxBlocks: number
  maxSerializedBytes: number
}

/** 读实现方导出的上限常量；没导出时给出明确的失败原因 */
function limits(): Limits {
  const value = (sitespec as Record<string, unknown>).SITESPEC_PATCH_LIMITS as Limits | undefined
  if (!value || typeof value !== 'object') throw new Error('@platform/sitespec 没有导出 SITESPEC_PATCH_LIMITS（约定见文件头）')
  return value
}

const bytes = (v: unknown): number => Buffer.byteLength(JSON.stringify(v), 'utf8')

/** 期望抛 validation_failed 的 AppError；抛别的或不抛都算失败 */
function rejected(fn: () => unknown): AppError {
  let thrown: unknown
  try {
    fn()
  } catch (e) {
    thrown = e
  }
  if (thrown === undefined) throw new Error('期望补丁被拒绝，实际却成功了')
  if (!isAppError(thrown)) throw new Error(`期望 validation_failed 的 AppError，实际抛出 ${String(thrown)}`)
  expect(thrown.code).toBe('validation_failed')
  return thrown
}

const detailsOf = (e: AppError): Record<string, unknown> => (e.details ?? {}) as Record<string, unknown>

/** 普通页面：主视觉、带一个富文本的区段、询价表单 */
const basePage = (): PageData =>
  makePage([
    makeBlock('主视觉', 'hero1', { headline: 'Bright warehouses' }),
    makeBlock('区段', 'sec1', { children: [makeBlock('富文本', 'rt1', { content: richText({ text: 'Hello' }) })] }),
    makeBlock('询价表单', 'form1'),
  ]) as unknown as PageData

// ---------------------------------------------------------------- 子进程里跑膨胀用例

const SITESPEC_URL = pathToFileURL(fileURLToPath(new URL('../src/index.ts', import.meta.url))).href

const RUNNER = `
import { readFileSync } from 'node:fs'
const input = JSON.parse(readFileSync(0, 'utf8'))
const m = await import(input.moduleUrl)
const before = JSON.stringify(input.doc)
const call = input.fn === 'applyPatch' ? () => m.applyPatch(input.doc, input.ops) : () => m.applyGuardedPatch(input.doc, input.ops, m.coreRegistry)
globalThis.gc()
const h0 = process.memoryUsage().heapUsed
const t0 = performance.now()
let ok = false
let error = null
try {
  call()
  ok = true
} catch (e) {
  const d = e && typeof e === 'object' && e.details && typeof e.details === 'object' ? e.details : {}
  error = { name: e?.constructor?.name, code: e?.code, message: String(e?.message).slice(0, 300), limit: d.limit, opIndex: d.opIndex }
}
const ms = performance.now() - t0
const heapDelta = process.memoryUsage().heapUsed - h0
process.stdout.write(JSON.stringify({ ok, error, ms, heapDelta, unchanged: JSON.stringify(input.doc) === before }))
`

interface IsolatedResult {
  ok: boolean
  error: { name?: string; code?: string; message?: string; limit?: string; opIndex?: number } | null
  ms: number
  heapDelta: number
  unchanged: boolean
}

function runIsolated(fn: 'applyPatch' | 'applyGuardedPatch', doc: unknown, ops: unknown): IsolatedResult {
  const child = spawnSync(process.execPath, ['--expose-gc', '--max-old-space-size=256', '--input-type=module', '-e', RUNNER], {
    input: JSON.stringify({ moduleUrl: SITESPEC_URL, fn, doc, ops }),
    encoding: 'utf8',
    timeout: 20_000,
    maxBuffer: 1024 * 1024,
  })
  if (child.error || child.status !== 0) {
    const why = child.error ? String(child.error) : `退出码 ${child.status}，信号 ${child.signal}`
    throw new Error(`膨胀补丁把子进程拖垮了（${why}）：${(child.stderr ?? '').slice(-600)}`)
  }
  return JSON.parse(child.stdout) as IsolatedResult
}

const MB = 1024 * 1024

function expectBoundedRejection(r: IsolatedResult): void {
  expect(r.ok, '膨胀补丁竟然被套用成功').toBe(false)
  expect(r.error?.name).toBe('AppError')
  expect(r.error?.code).toBe('validation_failed')
  expect(r.ms, `耗时 ${Math.round(r.ms)}ms`).toBeLessThan(2000)
  expect(r.heapDelta, `堆增长 ${(r.heapDelta / MB).toFixed(1)}MB`).toBeLessThan(64 * MB)
  expect(r.unchanged, '传入的文档被改了').toBe(true)
}

const repeat = <T>(n: number, make: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => make(i))

// ---------------------------------------------------------------- 常量约定

describe('SITESPEC_PATCH_LIMITS 常量约定', () => {
  it('导出 maxOps、maxBlocks、maxSerializedBytes，都是正整数且落在约定区间', () => {
    const l = limits()
    for (const key of ['maxOps', 'maxBlocks', 'maxSerializedBytes'] as const) expect(Number.isInteger(l[key]) && l[key] > 0, key).toBe(true)
    expect(l.maxOps).toBeGreaterThanOrEqual(60)
    expect(l.maxOps).toBeLessThanOrEqual(1000)
    expect(l.maxBlocks).toBeGreaterThanOrEqual(MAX_BLOCKS_PER_PAGE)
    expect(l.maxBlocks).toBeLessThanOrEqual(5000)
    expect(l.maxSerializedBytes).toBeGreaterThanOrEqual(100_000)
    expect(l.maxSerializedBytes).toBeLessThanOrEqual(8_000_000)
  })
})

// ---------------------------------------------------------------- 膨胀补丁：2 秒内被拒、内存有界

describe('自包含 copy 与其他膨胀形态：2 秒内被拒、堆增长 < 64MB、原文档不变', () => {
  const twentyCopies = repeat(20, () => ({ op: 'copy', from: '/content', path: '/content/-' }))
  const intoOwnChild = repeat(20, () => ({ op: 'copy', from: '/content', path: '/content/1/props/children/-' }))

  it('applyPatch：20 条 copy /content → /content/-', () => {
    expectBoundedRejection(runIsolated('applyPatch', basePage(), twentyCopies))
  })

  it('applyGuardedPatch：20 条 copy /content → /content/-', () => {
    expectBoundedRejection(runIsolated('applyGuardedPatch', basePage(), twentyCopies))
  })

  it('applyPatch：20 条 copy /content → 自己的子路径 /content/1/props/children/-', () => {
    expectBoundedRejection(runIsolated('applyPatch', basePage(), intoOwnChild))
  })

  it('applyGuardedPatch：20 条 copy /content → 自己的子路径 /content/1/props/children/-', () => {
    expectBoundedRejection(runIsolated('applyGuardedPatch', basePage(), intoOwnChild))
  })

  it('applyPatch：把整棵树复制进自身（from "" → /kN）30 次', () => {
    const doc = { a: { b: [1, 2, 3], c: 'some text here' } }
    expectBoundedRejection(
      runIsolated(
        'applyPatch',
        doc,
        repeat(30, (i) => ({ op: 'copy', from: '', path: `/k${i}` })),
      ),
    )
  })

  it('applyGuardedPatch：把 /root/props 复制进自身（/root/props → /root/props/kN）30 次', () => {
    expectBoundedRejection(
      runIsolated(
        'applyGuardedPatch',
        basePage(),
        repeat(30, (i) => ({ op: 'copy', from: '/root/props', path: `/root/props/k${i}` })),
      ),
    )
  })
})

describe('少量 copy 但每次翻倍：按序列化长度在越界那一条被拒', () => {
  const doc = (): { a: { s: string } } => ({ a: { s: 'x'.repeat(Math.floor(limits().maxSerializedBytes / 5)) } })
  const twoCopies = [
    { op: 'copy', from: '/a', path: '/b' },
    { op: 'copy', from: '', path: '/c' },
  ]

  it('两条翻倍后仍在上限内：照常套用', () => {
    const d = doc()
    const out = applyPatch(deepFreeze(structuredClone(d)), twoCopies) as Record<string, unknown>
    expect(out).toEqual({ a: d.a, b: d.a, c: { a: d.a, b: d.a } })
  })

  it('第三条再翻倍就超上限：被拒，details 指明 maxSerializedBytes 与 opIndex 2，原文档不变', () => {
    const d = doc()
    const snapshot = structuredClone(d)
    const e = rejected(() => applyPatch(d, [...twoCopies, { op: 'copy', from: '', path: '/d' }]))
    expect(detailsOf(e).limit).toBe('maxSerializedBytes')
    expect(detailsOf(e).opIndex).toBe(2)
    expect(d).toEqual(snapshot)
  })
})

describe('move 不膨胀：允许', () => {
  it('applyPatch：20 条 move 把首个区块轮转到末尾，结果正确', () => {
    const page = basePage()
    const out = applyPatch(
      deepFreeze(structuredClone(page)),
      repeat(20, () => ({ op: 'move', from: '/content/0', path: '/content/-' })),
    )
    const ids = (out as PageData).content.map((b) => b.props.id)
    // 3 个区块转 20 次 = 转 2 次
    expect(ids).toEqual(['form1', 'hero1', 'sec1'])
  })

  it('applyGuardedPatch：20 条 move 轮转，校验通过', () => {
    const { data } = applyGuardedPatch(
      deepFreeze(basePage()),
      repeat(20, () => ({ op: 'move', from: '/content/0', path: '/content/-' })),
      coreRegistry,
    )
    expect(data.content.map((b) => b.props.id)).toEqual(['form1', 'hero1', 'sec1'])
  })
})

// ---------------------------------------------------------------- 序列化长度上限的边界

describe('maxSerializedBytes 边界（每条之后检查）', () => {
  /** {"a":"<s>"} 的序列化长度 = s 长度 + 8（全是 ASCII，字节数等于字符数） */
  const fill = (total: number): string => 'x'.repeat(total - bytes({ a: '' }))

  it('applyPatch：恰好等于上限允许', () => {
    const max = limits().maxSerializedBytes
    const s = fill(max)
    const out = applyPatch(deepFreeze({ a: '' }), [{ op: 'add', path: '/a', value: s }])
    expect(bytes(out)).toBe(max)
    expect(out).toEqual({ a: s })
  })

  it('applyPatch：超出 1 字节被拒，details 带 limit 与 opIndex 0', () => {
    const max = limits().maxSerializedBytes
    const e = rejected(() => applyPatch(deepFreeze({ a: '' }), [{ op: 'add', path: '/a', value: fill(max + 1) }]))
    expect(detailsOf(e)).toMatchObject({ limit: 'maxSerializedBytes', opIndex: 0 })
  })

  it('applyPatch：中途超限后又改小也要拒（逐条检查，不只看最后结果）', () => {
    const max = limits().maxSerializedBytes
    const e = rejected(() =>
      applyPatch(deepFreeze({ a: '' }), [
        { op: 'test', path: '/a', value: '' },
        { op: 'replace', path: '/a', value: fill(max + 1) },
        { op: 'replace', path: '/a', value: 'small' },
      ]),
    )
    expect(detailsOf(e)).toMatchObject({ limit: 'maxSerializedBytes', opIndex: 1 })
  })

  it('applyPatch：add / replace 一个远超上限的值被拒', () => {
    const big = 'y'.repeat(limits().maxSerializedBytes * 2)
    rejected(() => applyPatch(deepFreeze({ a: '' }), [{ op: 'add', path: '/b', value: big }]))
    rejected(() => applyPatch(deepFreeze({ a: '' }), [{ op: 'replace', path: '/a', value: [big] }]))
  })

  it('applyGuardedPatch：中途把页面撑到恰好等于上限、再删掉，允许，结果与原页面一致', () => {
    const max = limits().maxSerializedBytes
    const page = basePage()
    const s = 'z'.repeat(max - bytes({ ...page, root: { props: { ...page.root.props, pad: '' } } }))
    const { data } = applyGuardedPatch(
      deepFreeze(structuredClone(page)),
      [
        { op: 'add', path: '/root/props/pad', value: s },
        { op: 'remove', path: '/root/props/pad' },
      ],
      coreRegistry,
    )
    expect(data).toEqual(page)
  })

  it('applyGuardedPatch：中途超出 1 字节就拒，即使下一条又删掉；details 带 limit 与 opIndex 0', () => {
    const max = limits().maxSerializedBytes
    const page = basePage()
    const s = 'z'.repeat(max + 1 - bytes({ ...page, root: { props: { ...page.root.props, pad: '' } } }))
    const e = rejected(() =>
      applyGuardedPatch(
        deepFreeze(structuredClone(page)),
        [
          { op: 'add', path: '/root/props/pad', value: s },
          { op: 'remove', path: '/root/props/pad' },
        ],
        coreRegistry,
      ),
    )
    expect(detailsOf(e)).toMatchObject({ limit: 'maxSerializedBytes', opIndex: 0 })
  })

  it('applyGuardedPatch：add 一个远超上限的区块属性被拒', () => {
    const big = 'y'.repeat(limits().maxSerializedBytes * 2)
    rejected(() => applyGuardedPatch(deepFreeze(basePage()), [{ op: 'add', path: '/content/0/props/subheadline', value: big }], coreRegistry))
  })
})

// ---------------------------------------------------------------- 区块总数上限的边界

describe('maxBlocks 边界（applyGuardedPatch，每条之后数区块，含插槽里的）', () => {
  /** 分栏区块：children 个间距依次放进三个插槽（每个插槽最多 60），共 1 + children 个区块 */
  const columns = (id: string, children: number) => {
    const spacers = repeat(children, (i) => makeBlock('间距', `${id}-s${i}`))
    return makeBlock('分栏', id, { first: spacers.slice(0, 60), second: spacers.slice(60, 120), third: spacers.slice(120, 180) })
  }
  const UNIT = 181 // 一个装满的分栏：1 + 3×60

  /** 先 copy 整块分栏 n 次，再 add 一个补足余数的分栏，然后全部删掉，回到原页面 */
  function plan(target: number) {
    const page = makePage([columns('col0', 180)]) as unknown as PageData
    const n = Math.floor(target / UNIT) - 1
    const r = target - (n + 1) * UNIT
    const ops: unknown[] = repeat(n, () => ({ op: 'copy', from: '/content/0', path: '/content/-' }))
    if (r > 0) ops.push({ op: 'add', path: '/content/-', value: columns('extra', r - 1) })
    const extra = n + (r > 0 ? 1 : 0)
    ops.push(...repeat(extra, () => ({ op: 'remove', path: '/content/1' })))
    // 前置条件：用例本身要合法，且中途的页面体积不会先撞上序列化上限
    const peak = { ...page, content: [...repeat(n + 1, () => page.content[0]), ...(r > 0 ? [columns('extra', r - 1)] : [])] }
    expect(validatePageData(page, coreRegistry).ok).toBe(true)
    expect(ops.length).toBeLessThanOrEqual(limits().maxOps)
    expect(bytes(peak)).toBeLessThan(limits().maxSerializedBytes)
    return { page, ops, breachIndex: extra > 0 ? extra - 1 : -1 }
  }

  it('中途区块总数恰好等于 maxBlocks：允许，结果与原页面一致', () => {
    const { page, ops } = plan(limits().maxBlocks)
    const { data } = applyGuardedPatch(deepFreeze(structuredClone(page)), ops, coreRegistry)
    expect(data).toEqual(page)
  })

  it('中途区块总数为 maxBlocks + 1：被拒，details 带 limit maxBlocks 与触发那一条的 opIndex，原页面不变', () => {
    const { page, ops, breachIndex } = plan(limits().maxBlocks + 1)
    const input = structuredClone(page)
    const e = rejected(() => applyGuardedPatch(input, ops, coreRegistry))
    expect(detailsOf(e)).toMatchObject({ limit: 'maxBlocks', opIndex: breachIndex })
    expect(input).toEqual(page)
  })
})

// ---------------------------------------------------------------- 操作条数上限

describe('maxOps 边界', () => {
  const testOps = (n: number) => repeat(n, () => ({ op: 'test', path: '/content/0/props/id', value: 'hero1' }))

  it('applyPatch：恰好 maxOps 条允许，多 1 条被拒', () => {
    const { maxOps } = limits()
    const page = basePage()
    expect(applyPatch(deepFreeze(structuredClone(page)), testOps(maxOps))).toEqual(page)
    rejected(() => applyPatch(deepFreeze(structuredClone(page)), testOps(maxOps + 1)))
  })

  it('applyGuardedPatch：恰好 maxOps 条允许，多 1 条被拒', () => {
    const { maxOps } = limits()
    const page = basePage()
    expect(applyGuardedPatch(deepFreeze(structuredClone(page)), testOps(maxOps), coreRegistry).data).toEqual(page)
    rejected(() => applyGuardedPatch(deepFreeze(structuredClone(page)), testOps(maxOps + 1), coreRegistry))
  })
})

// ---------------------------------------------------------------- 失败原子（不冻结，直接看传入对象有没有被改）

describe('失败原子：拒绝后传入的文档原样不动', () => {
  it('applyPatch：前几条合法、最后一条超限，前面的改动不外泄', () => {
    const doc = { a: '', list: [1, 2], obj: { k: 'v' } }
    const snapshot = structuredClone(doc)
    rejected(() =>
      applyPatch(doc, [
        { op: 'add', path: '/list/-', value: 3 },
        { op: 'replace', path: '/obj/k', value: 'changed' },
        { op: 'remove', path: '/list/0' },
        { op: 'add', path: '/a', value: 'x'.repeat(limits().maxSerializedBytes) },
      ]),
    )
    expect(doc).toEqual(snapshot)
  })

  it('applyGuardedPatch：前几条合法、最后一条超限，页面不被修改', () => {
    const page = basePage()
    const input = structuredClone(page)
    rejected(() =>
      applyGuardedPatch(
        input,
        [
          { op: 'replace', path: '/content/0/props/headline', value: 'Changed' },
          { op: 'remove', path: '/content/2' },
          { op: 'add', path: '/root/props/pad', value: 'x'.repeat(limits().maxSerializedBytes) },
        ],
        coreRegistry,
      ),
    )
    expect(input).toEqual(page)
  })
})

// ---------------------------------------------------------------- 回归：正常补丁行为不变

describe('回归：正常补丁照常套用', () => {
  it('applyPatch：add / replace / remove / 少量 copy', () => {
    const doc = { title: 'T', tags: ['a', 'b'], meta: { n: 1 } }
    const out = applyPatch(deepFreeze(structuredClone(doc)), [
      { op: 'add', path: '/tags/1', value: 'x' },
      { op: 'replace', path: '/meta/n', value: 2 },
      { op: 'remove', path: '/tags/0' },
      { op: 'copy', from: '/meta', path: '/meta2' },
      { op: 'copy', from: '/tags', path: '/meta/tags' },
    ])
    expect(out).toEqual({ title: 'T', tags: ['x', 'b'], meta: { n: 2, tags: ['x', 'b'] }, meta2: { n: 2 } })
  })

  it('applyPatch：copy 一个区块到列表末尾（一次复制，不膨胀）', () => {
    const page = basePage()
    const out = applyPatch(deepFreeze(structuredClone(page)), [{ op: 'copy', from: '/content/0', path: '/content/-' }]) as PageData
    expect(out.content).toHaveLength(4)
    expect(out.content[3]).toEqual(page.content[0])
  })

  it('applyGuardedPatch：改属性、加区块、删区块、少量 copy 属性', () => {
    const page = basePage()
    const { data, validation } = applyGuardedPatch(
      deepFreeze(structuredClone(page)),
      [
        { op: 'replace', path: '/content/0/props/headline', value: 'Brighter warehouses' },
        { op: 'add', path: '/content/-', value: makeBlock('间距', 'sp1') },
        { op: 'remove', path: '/content/1/props/children/0' },
        { op: 'copy', from: '/content/0/props/headline', path: '/root/props/description' },
      ],
      coreRegistry,
    )
    expect(validation.ok).toBe(true)
    expect(data.content.map((b) => b.props.id)).toEqual(['hero1', 'sec1', 'form1', 'sp1'])
    expect((data.content[0]?.props as Record<string, unknown>).headline).toBe('Brighter warehouses')
    expect((data.content[1]?.props as Record<string, unknown>).children).toEqual([])
    expect(data.root.props.description).toBe('Brighter warehouses')
  })

  it('applyGuardedPatch：空补丁原样返回', () => {
    const page = basePage()
    expect(applyGuardedPatch(deepFreeze(structuredClone(page)), [], coreRegistry).data).toEqual(page)
  })
})
