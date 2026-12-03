// FIX-M-I6 第四轮独立验收测试（J2-03，非实现方编写）：I6-01 日志脱敏的邮箱识别回退分支不得平方级。
// 依据：docs/spec/modules/I6-可观测性-备份与安全工程.md（I6-01“结构化日志不含个人数据；上报前清洗敏感字段”），
// 第三轮修复后独立审查（低）：邮箱识别在“域名由大量 1. 标签组成”的输入上走回退分支，耗时随长度平方增长。
// 约定（接口）：
//   - redactSensitivePayload 对 'x@' + '1.'.repeat(4000)（约 8KB）一次调用在 100ms 内完成；
//     一次调用里放 4 个这样的串（数组）同样 100ms 内完成；%40 编码与全角＠变体同样适用。
//   - 调用不得抛错；同一次调用里排在前面的正常邮箱照常被遮蔽（本地部分不以原值出现）。
// 与已锁定测试的关系：沿用 fix-m-i6-round2-redaction / round3-redaction-budget 的 worker 加硬超时写法；
//   单串截断、总量预算与 [TRUNCATED 约定不变（这里不对截断与否做要求）。
// 纯函数测试，不连数据库。

import { Worker } from 'node:worker_threads'
import { describe, expect, it } from 'vitest'

const GROWTH_OPS_URL = new URL('../src/index.ts', import.meta.url).href
const LIMIT_MS = 100
/** 正常邮箱的本地部分，运行时拼接 */
const REAL_LOCAL = ['buyer', 'r4', 'qz7'].join('')

type Kind = 'single' | 'four' | 'singleEncoded' | 'singleFullwidth' | 'fourMixed' | 'singleTrailingLabel'

interface WorkerResult {
  readonly status: 'done' | 'timeout' | 'error'
  readonly elapsedMs: number
  readonly output?: string
  readonly error?: string
}

function runInWorker(kind: Kind, hardTimeoutMs = 5000): Promise<WorkerResult> {
  const code = `
const { parentPort, workerData } = require('node:worker_threads');
const { kind, realLocal } = workerData;
const labels = '1.'.repeat(4000);
const plain = 'x@' + labels;
const encoded = 'x%40' + labels;
const fullwidth = 'x\\uff20' + labels;
const real = 'contact ' + realLocal + '@buyer-r4.example.com please';
function build() {
  if (kind === 'single') return plain;
  if (kind === 'singleTrailingLabel') return plain + '1';
  if (kind === 'singleEncoded') return encoded;
  if (kind === 'singleFullwidth') return fullwidth;
  if (kind === 'four') return [real, plain, plain, plain, plain];
  return [real, plain, encoded, fullwidth, plain + '1'];
}
import(workerData.mod).then((m) => {
  const s = m.createSecurityAndObservabilityService({ db: {} });
  // 预热：排除模块首次加载与正则编译的固定开销
  s.redactSensitivePayload('warm a@b.example ' + 'z'.repeat(64));
  const payload = build();
  const t = performance.now();
  const out = s.redactSensitivePayload(payload);
  const elapsedMs = performance.now() - t;
  parentPort.postMessage({ status: 'done', elapsedMs, output: JSON.stringify(out) });
}).catch((e) => parentPort.postMessage({ status: 'error', elapsedMs: 0, error: String((e && e.stack) || e) }));
`
  return new Promise((resolve) => {
    const started = performance.now()
    const worker = new Worker(code, { eval: true, workerData: { mod: GROWTH_OPS_URL, kind, realLocal: REAL_LOCAL } })
    const timer = setTimeout(() => {
      void worker.terminate()
      resolve({ status: 'timeout', elapsedMs: performance.now() - started })
    }, hardTimeoutMs)
    worker.once('message', (msg: WorkerResult) => {
      clearTimeout(timer)
      void worker.terminate()
      resolve(msg)
    })
    worker.once('error', (err) => {
      clearTimeout(timer)
      resolve({ status: 'error', elapsedMs: 0, error: err.message })
    })
  })
}

function expectFast(label: string, r: WorkerResult): string {
  expect(r.error, `${label} 抛错：${r.error}`).toBeUndefined()
  expect(r.status, `${label} 5 秒内没有返回`).toBe('done')
  expect(r.elapsedMs, `${label} 耗时 ${r.elapsedMs.toFixed(1)}ms`).toBeLessThan(LIMIT_MS)
  const output = r.output ?? ''
  expect(output.length, `${label} 没有输出`).toBeGreaterThan(0)
  return output
}

describe('FIX-M-I6 第四轮 · 邮箱识别回退分支线性耗时', () => {
  it(`单串 'x@' + '1.'.repeat(4000)：${LIMIT_MS}ms 内完成`, async () => {
    expectFast('single', await runInWorker('single'))
  }, 15_000)

  it(`单串 'x@' + '1.'.repeat(4000) + '1'（末尾合法标签）：${LIMIT_MS}ms 内完成`, async () => {
    expectFast('singleTrailingLabel', await runInWorker('singleTrailingLabel'))
  }, 15_000)

  it(`%40 编码变体 'x%40' + '1.'.repeat(4000)：${LIMIT_MS}ms 内完成`, async () => {
    expectFast('singleEncoded', await runInWorker('singleEncoded'))
  }, 15_000)

  it(`全角＠变体 'x＠' + '1.'.repeat(4000)：${LIMIT_MS}ms 内完成`, async () => {
    expectFast('singleFullwidth', await runInWorker('singleFullwidth'))
  }, 15_000)

  it(`一次调用 4 个 8KB 串：${LIMIT_MS}ms 内完成，排在前面的正常邮箱仍被遮蔽`, async () => {
    const out = expectFast('four', await runInWorker('four'))
    expect(out, '正常邮箱本地部分以原值出现').not.toContain(REAL_LOCAL)
  }, 15_000)

  it(`一次调用 4 个混合变体串：${LIMIT_MS}ms 内完成，正常邮箱仍被遮蔽`, async () => {
    const out = expectFast('fourMixed', await runInWorker('fourMixed'))
    expect(out, '正常邮箱本地部分以原值出现').not.toContain(REAL_LOCAL)
  }, 15_000)
})
