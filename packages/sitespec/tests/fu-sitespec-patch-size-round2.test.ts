// 由非实现方编写的锁定验收测试（FU-SITESPEC-PATCH-SIZE 第二轮，独立审查发现）。实现方不得修改本文件。
//
// 第一轮（fu-sitespec-patch-size.test.ts，锁定不改）约定了 maxOps / maxBlocks / maxSerializedBytes 与“每条操作之后检查”。
// 独立审查在第一轮实现上发现三处问题，本文件把修正后的行为锁定下来：
//   M1（中）每条操作之后全量遍历整份文档，耗时是 O(操作数 × 文档大小)：先 add 一个 ~970KB 的数组、再接 199 条小 replace，
//            单次调用要 4~5 秒（第一轮之前的实现约 140ms）。
//   L1（低）嵌套 2000 层的 value 在 structuredClone 处抛 RangeError（不是 AppError），调用方无法按 validation_failed 处理。
//   L2（低）copy 覆盖同等大小的已有值被误拒：预检按“文档大小 + 被复制值”估算，没扣掉被覆盖的旧值。
//
// 接口约定（在第一轮约定之上新增）：
// 1. SITESPEC_PATCH_LIMITS 增加 maxDepth（正整数，32 <= maxDepth <= 256）：套用过程中任何时刻文档的嵌套层数
//    （对象与数组都算一层）都不得超过它。补丁里 add / replace 的 value 嵌套超过 maxDepth 层，或 copy 把文档逐层加深
//    到超过 maxDepth，一律抛 AppError('validation_failed')，details.limit === 'maxDepth'，传入的文档不变；不得抛 RangeError
//    或其他异常。正常深度（20 层）照常套用。
// 2. 规模检查的代价与“本条操作改动的部分”成正比，而不是每条都重新遍历整份文档：下列最坏构造在子进程里单次调用
//    applyPatch / applyGuardedPatch 都必须 < 1000ms（只计这一次调用）：
//      a. applyGuardedPatch：op0 往 /root/props/x 加 12 万个 {a:0}（约 971KB），中间 198 条 replace /root/props/title，
//         最后一条 remove /root/props/x——结果是合法页面，必须套用成功；
//      b. applyPatch：同样 op0 加 12 万个 {a:0}，再接 199 条 replace；
//      c. applyPatch：文档里有 4 万个小对象（约 469KB），做 200 条 replace；
//      d. applyPatch：同一份 4 万小对象文档，200 条 copy 一个小值到新键。
//    第一轮的逐条检查语义不变（恰好等于上限允许、超出 1 字节就拒、中途超限再改小也拒）——由第一轮锁定文件继续把关。
// 3. copy 的序列化字节数按“套用之后的真实结果”判定：copy 覆盖对象里已有的键时，被覆盖的旧值不计入，
//    与等价的 replace 行为一致（结果在上限内就允许，超出就拒，details.limit === 'maxSerializedBytes'）。
// 计时用例放在独立子进程里跑（--max-old-space-size=512、60 秒超时），计时只包住那一次调用。

import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { type AppError, isAppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import * as sitespec from '../src/index.ts'
import { applyGuardedPatch, applyPatch, coreRegistry, type PageData } from '../src/index.ts'
import { deepFreeze, makeBlock, makePage, richText } from './helpers.ts'

interface Limits {
  maxOps: number
  maxBlocks: number
  maxSerializedBytes: number
  maxDepth: number
}

function limits(): Limits {
  const value = (sitespec as Record<string, unknown>).SITESPEC_PATCH_LIMITS as Limits | undefined
  if (!value || typeof value !== 'object') throw new Error('@platform/sitespec 没有导出 SITESPEC_PATCH_LIMITS')
  return value
}

/** 读 maxDepth；没导出时给出明确的失败原因 */
function depthLimits(): Limits {
  const value = limits()
  if (!Number.isInteger(value.maxDepth)) throw new Error('SITESPEC_PATCH_LIMITS 没有整数 maxDepth（约定见文件头第 1 条）')
  return value
}

const bytes = (v: unknown): number => Buffer.byteLength(JSON.stringify(v), 'utf8')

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

/** 嵌套 n 层的对象：n=1 是 { a: 1 } */
function nestedObject(n: number): unknown {
  let v: unknown = 1
  for (let i = 0; i < n; i++) v = { a: v }
  return v
}

/** 对象与数组交替嵌套 n 层 */
function nestedMixed(n: number): unknown {
  let v: unknown = 'leaf'
  for (let i = 0; i < n; i++) v = i % 2 === 0 ? [v] : { k: v }
  return v
}

const basePage = (): PageData =>
  makePage([
    makeBlock('主视觉', 'hero1', { headline: 'Bright warehouses' }),
    makeBlock('区段', 'sec1', { children: [makeBlock('富文本', 'rt1', { content: richText({ text: 'Hello' }) })] }),
    makeBlock('询价表单', 'form1'),
  ]) as unknown as PageData

const repeat = <T>(n: number, make: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => make(i))

// ---------------------------------------------------------------- 子进程计时

const SITESPEC_URL = pathToFileURL(fileURLToPath(new URL('../src/index.ts', import.meta.url))).href

const RUNNER = `
import { readFileSync } from 'node:fs'
const input = JSON.parse(readFileSync(0, 'utf8'))
const m = await import(input.moduleUrl)
const call = input.fn === 'applyPatch' ? () => m.applyPatch(input.doc, input.ops) : () => m.applyGuardedPatch(input.doc, input.ops, m.coreRegistry).data
const t0 = performance.now()
let ok = false
let error = null
let result
try {
  result = call()
  ok = true
} catch (e) {
  const d = e && typeof e === 'object' && e.details && typeof e.details === 'object' ? e.details : {}
  error = { name: e?.constructor?.name, code: e?.code, message: String(e?.message).slice(0, 300), limit: d.limit }
}
const ms = performance.now() - t0
const picked = {}
if (ok) for (const p of input.pick) {
  let node = result
  for (const t of p.split('/').slice(1)) node = node == null ? undefined : node[t]
  picked[p] = node === undefined ? '<missing>' : node
}
process.stdout.write(JSON.stringify({ ok, error, ms, picked }))
`

interface TimedResult {
  ok: boolean
  error: { name?: string; code?: string; message?: string; limit?: string } | null
  ms: number
  picked: Record<string, unknown>
}

function runTimed(fn: 'applyPatch' | 'applyGuardedPatch', doc: unknown, ops: unknown, pick: string[] = []): TimedResult {
  const child = spawnSync(process.execPath, ['--max-old-space-size=512', '--input-type=module', '-e', RUNNER], {
    input: JSON.stringify({ moduleUrl: SITESPEC_URL, fn, doc, ops, pick }),
    encoding: 'utf8',
    timeout: 60_000,
    maxBuffer: 4 * 1024 * 1024,
  })
  if (child.error || child.status !== 0) {
    const why = child.error ? String(child.error) : `退出码 ${child.status}，信号 ${child.signal}`
    throw new Error(`子进程没有正常结束（${why}）：${(child.stderr ?? '').slice(-600)}`)
  }
  return JSON.parse(child.stdout) as TimedResult
}

const BUDGET_MS = 1000

function expectFastSuccess(r: TimedResult): void {
  expect(r.error, '应当套用成功').toBeNull()
  expect(r.ok).toBe(true)
  expect(r.ms, `单次调用耗时 ${Math.round(r.ms)}ms，约定 < ${BUDGET_MS}ms`).toBeLessThan(BUDGET_MS)
}

/** 12 万个 {a:0}：序列化约 971KB，落在 maxSerializedBytes 之内 */
const BIG_ARRAY = (): unknown[] => repeat(120_000, () => ({ a: 0 }))
/** 4 万个小对象的文档，约 469KB */
const SMALL_OBJECTS_DOC = () => ({ content: repeat(40_000, (i) => ({ k: i })) })

// ---------------------------------------------------------------- M1：规模检查不随操作数 × 文档大小增长

describe('M1：最坏构造下单次调用 < 1000ms（子进程计时）', () => {
  it('前提：构造的大值在 maxSerializedBytes 之内', () => {
    const l = limits()
    expect(bytes({ root: { props: { title: 't', x: BIG_ARRAY() } }, content: [] })).toBeLessThan(l.maxSerializedBytes)
    expect(bytes(SMALL_OBJECTS_DOC())).toBeLessThan(l.maxSerializedBytes)
  })

  it('applyGuardedPatch：add 12 万对象 → 198 条 replace 标题 → remove，套用成功且 < 1000ms', () => {
    const ops: unknown[] = [{ op: 'add', path: '/root/props/x', value: BIG_ARRAY() }]
    for (let i = 0; i < 198; i++) ops.push({ op: 'replace', path: '/root/props/title', value: `Title ${i}` })
    ops.push({ op: 'remove', path: '/root/props/x' })
    expect(ops.length).toBe(200)
    const r = runTimed('applyGuardedPatch', basePage(), ops, ['/root/props/title', '/root/props/x', '/content/0/props/headline'])
    expectFastSuccess(r)
    expect(r.picked).toEqual({ '/root/props/title': 'Title 197', '/root/props/x': '<missing>', '/content/0/props/headline': 'Bright warehouses' })
  })

  it('applyPatch：add 12 万对象 → 199 条 replace，套用成功且 < 1000ms', () => {
    const ops: unknown[] = [{ op: 'add', path: '/x', value: BIG_ARRAY() }]
    for (let i = 0; i < 199; i++) ops.push({ op: 'replace', path: '/title', value: `t${i}` })
    const r = runTimed('applyPatch', { title: 't' }, ops, ['/title', '/x/119999/a'])
    expectFastSuccess(r)
    expect(r.picked).toEqual({ '/title': 't198', '/x/119999/a': 0 })
  })

  it('applyPatch：4 万个小对象的文档上 200 条 replace，< 1000ms', () => {
    const ops = repeat(200, (i) => ({ op: 'replace', path: `/content/${i}/k`, value: -i }))
    const r = runTimed('applyPatch', SMALL_OBJECTS_DOC(), ops, ['/content/199/k', '/content/200/k'])
    expectFastSuccess(r)
    expect(r.picked).toEqual({ '/content/199/k': -199, '/content/200/k': 200 })
  })

  it('applyPatch：4 万个小对象的文档上 200 条 copy 小值到新键，< 1000ms', () => {
    const ops = repeat(200, (i) => ({ op: 'copy', from: `/content/${i}`, path: `/c${i}` }))
    const r = runTimed('applyPatch', SMALL_OBJECTS_DOC(), ops, ['/c0/k', '/c199/k'])
    expectFastSuccess(r)
    expect(r.picked).toEqual({ '/c0/k': 0, '/c199/k': 199 })
  })
})

// ---------------------------------------------------------------- L1：超深嵌套

describe('L1：超深嵌套一律 validation_failed（details.limit = maxDepth），不抛 RangeError', () => {
  it('SITESPEC_PATCH_LIMITS.maxDepth 是 32..256 之间的整数', () => {
    const { maxDepth } = depthLimits()
    expect(maxDepth).toBeGreaterThanOrEqual(32)
    expect(maxDepth).toBeLessThanOrEqual(256)
  })

  it('applyPatch：add 一个嵌套 2000 层的对象被拒，原文档不变', () => {
    const doc = deepFreeze({ x: 1 })
    const e = rejected(() => applyPatch(doc, [{ op: 'add', path: '/y', value: nestedObject(2000) }]))
    expect(detailsOf(e).limit).toBe('maxDepth')
    expect(doc).toEqual({ x: 1 })
  })

  it('applyPatch：replace 成嵌套 maxDepth + 1 层的值被拒', () => {
    const { maxDepth } = depthLimits()
    const e = rejected(() => applyPatch({ x: 1 }, [{ op: 'replace', path: '/x', value: nestedObject(maxDepth + 1) }]))
    expect(detailsOf(e).limit).toBe('maxDepth')
  })

  it('applyPatch：对象与数组交替嵌套 300 层被拒（数组也算层）', () => {
    const e = rejected(() => applyPatch({ x: 1 }, [{ op: 'add', path: '/y', value: nestedMixed(300) }]))
    expect(detailsOf(e).limit).toBe('maxDepth')
  })

  it('applyPatch：整份替换（path ""）成嵌套 2000 层的值被拒', () => {
    const e = rejected(() => applyPatch({ x: 1 }, [{ op: 'replace', path: '', value: nestedObject(2000) }]))
    expect(detailsOf(e).limit).toBe('maxDepth')
  })

  it('applyPatch：copy 把整份文档逐层复制进自身、深度超过 maxDepth 时被拒', () => {
    const { maxDepth, maxOps } = depthLimits()
    // 从 {} 开始，每条 copy "" → /a 让深度 +1、体积只线性增长，所以只有深度上限能拦住它
    const n = Math.min(maxOps, maxDepth + 2)
    const ops = repeat(n, () => ({ op: 'copy', from: '', path: '/a' }))
    if (maxDepth + 2 > maxOps) {
      expect(() => applyPatch({}, ops)).not.toThrow()
      return
    }
    const doc = deepFreeze({})
    const e = rejected(() => applyPatch(doc, ops))
    expect(detailsOf(e).limit).toBe('maxDepth')
    expect(doc).toEqual({})
  })

  it('applyGuardedPatch：往页面属性 add 嵌套 2000 层的值被拒，原页面不变', () => {
    const page = deepFreeze(basePage())
    const snapshot = structuredClone(page)
    const e = rejected(() => applyGuardedPatch(page, [{ op: 'add', path: '/root/props/x', value: nestedObject(2000) }], coreRegistry))
    expect(detailsOf(e).limit).toBe('maxDepth')
    expect(page).toEqual(snapshot)
  })

  it('applyGuardedPatch：往区块属性 replace 嵌套 300 层的值被拒（即使下一条又删掉）', () => {
    const e = rejected(() =>
      applyGuardedPatch(
        basePage(),
        [
          { op: 'add', path: '/content/0/props/deep', value: nestedMixed(300) },
          { op: 'remove', path: '/content/0/props/deep' },
        ],
        coreRegistry,
      ),
    )
    expect(detailsOf(e).limit).toBe('maxDepth')
  })

  it('正常深度：applyPatch add 嵌套 20 层的值照常套用，结果正确', () => {
    const value = nestedObject(20)
    const out = applyPatch({ x: 1 }, [{ op: 'add', path: '/y', value }]) as { x: number; y: unknown }
    expect(out).toEqual({ x: 1, y: value })
  })

  it('正常深度：applyGuardedPatch 中途 add 20 层再删掉，套用成功', () => {
    const out = applyGuardedPatch(
      basePage(),
      [
        { op: 'add', path: '/root/props/x', value: nestedMixed(20) },
        { op: 'replace', path: '/root/props/title', value: 'Deep ok' },
        { op: 'remove', path: '/root/props/x' },
      ],
      coreRegistry,
    )
    expect(out.data.root.props.title).toBe('Deep ok')
  })
})

// ---------------------------------------------------------------- L2：copy 覆盖已有值

describe('L2：copy 覆盖已有键时按真实结果计字节，与等价 replace 一致', () => {
  const big = (ch: string, n: number): string => ch.repeat(n)

  it('{a: 40 万字符, b: 40 万字符} copy /a → /b 允许，结果与 replace 相同', () => {
    const doc = deepFreeze({ a: big('x', 400_000), b: big('y', 400_000) })
    const viaCopy = applyPatch(doc, [{ op: 'copy', from: '/a', path: '/b' }]) as { a: string; b: string }
    const viaReplace = applyPatch(doc, [{ op: 'replace', path: '/b', value: doc.a }])
    expect(viaCopy.b).toBe(doc.a)
    expect(viaCopy).toEqual(viaReplace)
    expect(bytes(viaCopy)).toBeLessThan(limits().maxSerializedBytes)
    expect(doc.b).toBe(big('y', 400_000))
  })

  it('{a: 40 万, b: 55 万} copy /a → /b（结果变小）允许', () => {
    const doc = { a: big('x', 400_000), b: big('y', 550_000) }
    const out = applyPatch(doc, [{ op: 'copy', from: '/a', path: '/b' }]) as { a: string; b: string }
    expect(out.b.length).toBe(400_000)
    expect(out.b[0]).toBe('x')
  })

  it('applyGuardedPatch：页面属性 a、b 各 40 万字符，copy a → b 再删掉二者，允许', () => {
    const page = basePage()
    const out = applyGuardedPatch(
      page,
      [
        { op: 'add', path: '/root/props/a', value: big('x', 400_000) },
        { op: 'add', path: '/root/props/b', value: big('y', 400_000) },
        { op: 'copy', from: '/root/props/a', path: '/root/props/b' },
        { op: 'remove', path: '/root/props/a' },
        { op: 'remove', path: '/root/props/b' },
      ],
      coreRegistry,
    )
    expect(out.data).toEqual(page)
  })

  it('对照：copy 到新键使结果超上限仍被拒，details.limit = maxSerializedBytes，原文档不变', () => {
    const doc = deepFreeze({ a: big('x', 400_000), b: big('y', 400_000) })
    const e = rejected(() => applyPatch(doc, [{ op: 'copy', from: '/a', path: '/c' }]))
    expect(detailsOf(e).limit).toBe('maxSerializedBytes')
    expect(doc.b).toBe(big('y', 400_000))
  })

  it('对照：copy 覆盖较小的旧值、结果超上限被拒，与等价 replace 同样被拒', () => {
    const doc = { a: big('x', 600_000), b: big('y', 300_000) }
    const viaCopy = rejected(() => applyPatch(doc, [{ op: 'copy', from: '/a', path: '/b' }]))
    const viaReplace = rejected(() => applyPatch(doc, [{ op: 'replace', path: '/b', value: doc.a }]))
    expect(detailsOf(viaCopy).limit).toBe('maxSerializedBytes')
    expect(detailsOf(viaReplace).limit).toBe('maxSerializedBytes')
  })
})
