// FIX-M-J3 视觉回归基线验收测试（J2-03 测试先行，独立测试作者编写，实现者不得修改）。
// 来源：docs/engineering/reviews/M-J3-cross-review.md “视觉回归没有基线”：
// verifyVisualBlockThemeMatrix() 只比较进程内两次渲染，主题 CSS 变化不会让门禁失败。
// 接口约定：
//   - 入库基线 packages/launch-readiness/visual-baseline/block-theme-digests.json
//     { schema: 1, kind: 'markup-css-sha256', digests: { '<themeId>::<variant>': '<64 位小写十六进制 sha256>' } }
//   - verifyVisualBlockThemeMatrix(opts?: { baseline? })：缺省读入库基线；返回新增 baselineMatched、driftedKeys（排序）、baselineKind；
//     baselineMatched 为 false 时 passed 必须为 false。
//   - quality-gate-matrix.ts 导出 loadVisualBaseline() 与 VISUAL_BASELINE_PATH。
// 只测摘要基线，不测像素截图。

import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { createQualityGateMatrixService } from '../src/index.ts'
import * as qgm from '../src/quality-gate-matrix.ts'

const PKG_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const BASELINE_FILE = resolve(PKG_ROOT, 'visual-baseline/block-theme-digests.json')
const HEX64 = /^[0-9a-f]{64}$/

type VisualResult = {
  readonly passed: boolean
  readonly combinationsVerified: number
  readonly snapshotDigests: Readonly<Record<string, string>>
  readonly baselineMatched: boolean
  readonly driftedKeys: readonly string[]
  readonly baselineKind: string
}
type VisualFn = (opts?: { baseline?: Readonly<Record<string, string>> }) => VisualResult

function readCommitted(): { schema: unknown; kind: unknown; digests: Record<string, string> } {
  return JSON.parse(readFileSync(BASELINE_FILE, 'utf8'))
}

function flipHex(d: string): string {
  const last = d.at(-1) === '0' ? '1' : '0'
  return d.slice(0, -1) + last
}

describe('FIX-M-J3 视觉回归入库基线（markup-css-sha256）', () => {
  let verify: VisualFn
  let committed: Record<string, string>

  beforeAll(() => {
    const svc = createQualityGateMatrixService()
    verify = (opts) => (svc.verifyVisualBlockThemeMatrix as unknown as VisualFn).call(svc, opts)
    committed = existsSync(BASELINE_FILE) ? readCommitted().digests : {}
  })

  it('1. 入库基线文件存在，schema=1、kind=markup-css-sha256，至少 18 条且全部为 64 位小写十六进制', () => {
    expect(existsSync(BASELINE_FILE), `基线文件不存在: ${BASELINE_FILE}`).toBe(true)
    const file = readCommitted()
    expect(file.schema).toBe(1)
    expect(file.kind).toBe('markup-css-sha256')
    const entries = Object.entries(file.digests)
    expect(entries.length).toBeGreaterThanOrEqual(18)
    for (const [key, digest] of entries) {
      expect(key).toMatch(/^[^:]+::(hero|factory_stats|inquiry_form)$/)
      expect(digest, `键 ${key} 摘要格式不合法`).toMatch(HEX64)
    }
  })

  it('2. VISUAL_BASELINE_PATH 指向入库基线文件的绝对路径', () => {
    expect(typeof qgm.VISUAL_BASELINE_PATH).toBe('string')
    expect(resolve(qgm.VISUAL_BASELINE_PATH)).toBe(qgm.VISUAL_BASELINE_PATH)
    expect(qgm.VISUAL_BASELINE_PATH).toBe(BASELINE_FILE)
  })

  it('3. loadVisualBaseline() 返回与文件 digests 完全相同的映射', () => {
    expect(typeof qgm.loadVisualBaseline).toBe('function')
    expect(qgm.loadVisualBaseline()).toEqual(readCommitted().digests)
  })

  it('4. 缺省调用（读入库基线）通过：baselineMatched=true、driftedKeys=[]、baselineKind 正确', () => {
    const res = verify()
    expect(res.baselineKind).toBe('markup-css-sha256')
    expect(res.baselineMatched).toBe(true)
    expect([...res.driftedKeys]).toEqual([])
    expect(res.passed).toBe(true)
    expect(res.combinationsVerified).toBeGreaterThanOrEqual(18)
  })

  it('5. 当前渲染的 snapshotDigests 与入库基线逐键相等（键集合与值都一致）', () => {
    const res = verify()
    expect(Object.keys(res.snapshotDigests).sort()).toEqual(Object.keys(committed).sort())
    for (const [key, digest] of Object.entries(committed)) {
      expect(res.snapshotDigests[key], `键 ${key} 当前渲染与基线不一致`).toBe(digest)
    }
  })

  it('6. 基线中一个摘要被改动 → passed=false、baselineMatched=false、driftedKeys 恰为该键', () => {
    const current = verify().snapshotDigests
    const keys = Object.keys(current).sort()
    expect(keys.length).toBeGreaterThanOrEqual(18)
    const target = keys[Math.floor(keys.length / 2)] as string
    const tampered = { ...current, [target]: flipHex(current[target] as string) }
    const res = verify({ baseline: tampered })
    expect(res.passed).toBe(false)
    expect(res.baselineMatched).toBe(false)
    expect([...res.driftedKeys]).toEqual([target])
  })

  it('7. 基线缺一个键 → 该键被报告为漂移且门禁失败', () => {
    const current = verify().snapshotDigests
    const keys = Object.keys(current).sort()
    const target = keys[0] as string
    const partial: Record<string, string> = { ...current }
    delete partial[target]
    const res = verify({ baseline: partial })
    expect(res.passed).toBe(false)
    expect(res.baselineMatched).toBe(false)
    expect([...res.driftedKeys]).toEqual([target])
  })

  it('8. 基线多出一个未知键 → 该键被报告为漂移且门禁失败', () => {
    const current = verify().snapshotDigests
    const extraKey = 'zz-unknown-theme::hero'
    const res = verify({ baseline: { ...current, [extraKey]: 'a'.repeat(64) } })
    expect(res.passed).toBe(false)
    expect(res.baselineMatched).toBe(false)
    expect([...res.driftedKeys]).toEqual([extraKey])
  })

  it('9. 多键漂移时 driftedKeys 按字典序排序且不重复', () => {
    const current = verify().snapshotDigests
    const keys = Object.keys(current).sort()
    const a = keys[keys.length - 1] as string
    const b = keys[1] as string
    const tampered = { ...current, [a]: flipHex(current[a] as string), [b]: flipHex(current[b] as string) }
    const res = verify({ baseline: tampered })
    expect(res.passed).toBe(false)
    expect([...res.driftedKeys]).toEqual([b, a].sort())
  })

  it('10. 空基线 {} → passed=false、baselineMatched=false，全部组合都被报告', () => {
    const res = verify({ baseline: {} })
    expect(res.passed).toBe(false)
    expect(res.baselineMatched).toBe(false)
    expect([...res.driftedKeys]).toEqual(Object.keys(res.snapshotDigests).sort())
    expect(res.driftedKeys.length).toBeGreaterThanOrEqual(18)
  })

  it('11. 显式传入与当前渲染一致的基线 → 通过且无漂移（不误报）', () => {
    const current = verify().snapshotDigests
    const res = verify({ baseline: { ...current } })
    expect(res.baselineMatched).toBe(true)
    expect([...res.driftedKeys]).toEqual([])
    expect(res.passed).toBe(true)
  })
})
