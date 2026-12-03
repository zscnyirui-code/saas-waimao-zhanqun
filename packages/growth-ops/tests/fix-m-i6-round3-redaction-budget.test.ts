// FIX-M-I6 第三轮独立验收测试（J2-03，非实现方编写）：I6-01 日志脱敏一次调用的总量预算（N1）。
// 依据：docs/spec/modules/I6-可观测性-备份与安全工程.md（I6-01“结构化日志不含个人数据；上报前清洗敏感字段”、I6-05“日志里没有明文密钥”），
// 第二轮修复后独立审查 N1：单串截断到 8KB，但一次调用的总量没有上限，100 个 8KB 字母数字串的数组约 7.9 秒，可拖垮请求线程。
// 约定（接口）：
//   - redactSensitivePayload 与 emitStructuredLog 一次调用在 500ms 内完成，下列形状都算：
//     100 个 8KB 串的数组、1000 个键且每值 8KB 的对象、1000 层深嵌套、20000 层深嵌套、10 万个短串的数组。
//   - 允许按总量（字符数、节点数、深度）设预算；超出预算的部分必须以含 [TRUNCATED 的标记出现在输出里，
//     预算之后的凭据不得以原值出现（截掉或遮蔽都可以），预算之前的凭据照常遮蔽；调用不得抛错（包括栈溢出）。
//   - 判定方式：每个负载末尾放一个无害的尾哨兵，输出里尾哨兵不见了，就必须出现 [TRUNCATED。
//   - 小负载不受影响：不出现 [TRUNCATED，普通字段原样保留。
// 与已锁定测试的关系：fix-m-i6-round2-redaction.test.ts 的单串 100KB / 500ms 与 [TRUNCATED 约定不变，worker 写法沿用；
//   fix-m-i6-redaction.test.ts 的“同一对象多处引用每处都脱敏”不受影响（这里不要求去重）。
// 纯函数测试，不连数据库。负载在 worker 里按 kind 构造，凭据样例运行时拼接，避免被密钥扫描误报。

import { Worker } from 'node:worker_threads'
import { describe, expect, it } from 'vitest'

const GROWTH_OPS_URL = new URL('../src/index.ts', import.meta.url).href
const TENANT_A = '16000000-0000-4000-8000-0000000003a1'
const TENANT_B = '16000000-0000-4000-8000-0000000003b2'

/** 运行时拼接的口令值与触发脱敏的前缀（前缀与值分开拼，源码里不出现“键名=值”字面形态） */
const SECRET_HEAD = ['MRK', 'R3', 'Q7Z9', 'vW4x'].join('')
const SECRET_TAIL = ['MRK', 'R3', 'TAIL', 'k8Jd'].join('')
const KV_PREFIX = ['pass', 'word'].join('')
const TAIL_SENTINEL = ['END', 'OF', 'PAYLOAD', 'r3'].join('_')

type Kind = 'array100x8k' | 'object1000x8k' | 'deep1000' | 'deep20000' | 'array100kShort' | 'small'
type Mode = 'redact' | 'log'

interface WorkerResult {
  readonly status: 'done' | 'timeout' | 'error'
  readonly elapsedMs: number
  readonly output?: string
  readonly tenantBCount?: number
  readonly tenantACount?: number
  readonly error?: string
}

/**
 * worker 里构造负载并调用一次脱敏，返回耗时与 JSON 输出；硬超时终止 worker，避免平方级耗时拖垮测试进程。
 * 负载规则：开头一个“前置凭据”（预算内，必须被遮蔽），中间是大量填充，最后是“预算后凭据”与尾哨兵。
 */
function runInWorker(kind: Kind, mode: Mode, hardTimeoutMs = 5000): Promise<WorkerResult> {
  const code = `
const { parentPort, workerData } = require('node:worker_threads');
const { kind, mode, kv, head, tail, sentinel, tenantA, tenantB } = workerData;
const fill = 'a'.repeat(8192);
const headText = 'note ' + kv + '=' + head;
const tailText = 'note ' + kv + '=' + tail;
function build() {
  if (kind === 'array100x8k') {
    const arr = [headText];
    for (let i = 0; i < 100; i += 1) arr.push(fill);
    arr.push(tailText, sentinel);
    return arr;
  }
  if (kind === 'object1000x8k') {
    const obj = { k0000: headText };
    for (let i = 1; i <= 1000; i += 1) obj['k' + String(i).padStart(4, '0')] = fill;
    obj.zz_tail = tailText;
    obj.zz_sentinel = sentinel;
    return obj;
  }
  if (kind === 'deep1000' || kind === 'deep20000') {
    const depth = kind === 'deep1000' ? 1000 : 20000;
    let node = { note: tailText, end: sentinel };
    for (let i = 0; i < depth; i += 1) node = { level: i, child: node };
    return { first: headText, root: node };
  }
  if (kind === 'array100kShort') {
    const arr = [headText];
    for (let i = 0; i < 100000; i += 1) arr.push('x' + (i % 10));
    arr.push(tailText, sentinel);
    return arr;
  }
  return { first: headText, orderId: 'ORD-1001', count: 3, tags: ['a', 'b'], end: sentinel };
}
import(workerData.mod).then((m) => {
  const s = m.createSecurityAndObservabilityService({ db: {} });
  const payload = build();
  const t = performance.now();
  let out;
  if (mode === 'log') {
    out = s.emitStructuredLog({ level: 'INFO', tenantId: tenantA, requestId: 'req-r3', traceId: 'trace-r3', event: 'bulk.payload', context: { payload } });
  } else {
    out = s.redactSensitivePayload(payload);
  }
  const elapsedMs = performance.now() - t;
  const msg = { status: 'done', elapsedMs, output: JSON.stringify(out) };
  if (mode === 'log') {
    msg.tenantACount = s.listTenantLogs(tenantA).length;
    msg.tenantBCount = s.listTenantLogs(tenantB).length;
    msg.output = JSON.stringify(s.listTenantLogs(tenantA));
  }
  parentPort.postMessage(msg);
}).catch((e) => parentPort.postMessage({ status: 'error', elapsedMs: 0, error: String((e && e.stack) || e) }));
`
  return new Promise((resolve) => {
    const started = performance.now()
    const worker = new Worker(code, {
      eval: true,
      workerData: {
        mod: GROWTH_OPS_URL,
        kind,
        mode,
        kv: KV_PREFIX,
        head: SECRET_HEAD,
        tail: SECRET_TAIL,
        sentinel: TAIL_SENTINEL,
        tenantA: TENANT_A,
        tenantB: TENANT_B,
      },
    })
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

function expectBudgeted(label: string, r: WorkerResult): string {
  expect(r.error, `${label} 抛错：${r.error}`).toBeUndefined()
  expect(r.status, `${label} 5 秒内没有返回`).toBe('done')
  expect(r.elapsedMs, `${label} 耗时 ${r.elapsedMs.toFixed(0)}ms`).toBeLessThan(500)
  const output = r.output ?? ''
  expect(output.length, `${label} 没有输出`).toBeGreaterThan(0)
  expect(output, `${label} 预算前的口令原值泄漏`).not.toContain(SECRET_HEAD)
  expect(output, `${label} 预算后的口令原值泄漏`).not.toContain(SECRET_TAIL)
  if (!output.includes(TAIL_SENTINEL)) {
    expect(output, `${label} 丢弃了预算外内容却没有 [TRUNCATED 标记`).toContain('[TRUNCATED')
  }
  return output
}

const BIG_CASES: Array<[Kind, string]> = [
  ['array100x8k', '100 个 8KB 字母串的数组'],
  ['object1000x8k', '1000 个键、每值 8KB 的对象'],
  ['deep1000', '1000 层深嵌套对象'],
  ['deep20000', '20000 层深嵌套对象（不得栈溢出）'],
  ['array100kShort', '10 万个短串的数组'],
]

describe('FIX-M-I6 第三轮 · N1 redactSensitivePayload 一次调用的总量预算', () => {
  for (const [kind, label] of BIG_CASES) {
    it(`${label}：500ms 内完成，前后凭据都不以原值出现，丢弃部分带 [TRUNCATED`, async () => {
      const r = await runInWorker(kind, 'redact')
      expectBudgeted(label, r)
    }, 15_000)
  }

  it('对照组：小负载不截断，普通字段原样保留，凭据照常遮蔽', async () => {
    const r = await runInWorker('small', 'redact')
    expect(r.status).toBe('done')
    const output = r.output ?? ''
    expect(output).not.toContain('[TRUNCATED')
    expect(output).not.toContain(SECRET_HEAD)
    expect(output).toContain(TAIL_SENTINEL)
    const parsed = JSON.parse(output) as Record<string, unknown>
    expect(parsed.orderId).toBe('ORD-1001')
    expect(parsed.count).toBe(3)
    expect(parsed.tags).toEqual(['a', 'b'])
  }, 15_000)
})

describe('FIX-M-I6 第三轮 · N1 emitStructuredLog 一次调用的总量预算', () => {
  for (const [kind, label] of BIG_CASES) {
    it(`emitStructuredLog 携带${label}：500ms 内完成，listTenantLogs 里前后凭据都不以原值出现`, async () => {
      const r = await runInWorker(kind, 'log')
      expectBudgeted(`日志 ${label}`, r)
      expect(r.tenantACount).toBe(1)
    }, 15_000)
  }

  it('跨租户：A 租户写入的大日志 B 租户查不到', async () => {
    const r = await runInWorker('array100x8k', 'log')
    expect(r.status).toBe('done')
    expect(r.tenantACount).toBe(1)
    expect(r.tenantBCount).toBe(0)
  }, 15_000)
})
