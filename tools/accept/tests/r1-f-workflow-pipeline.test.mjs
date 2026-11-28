// tools/accept/tests/r1-f-workflow-pipeline.test.mjs
//
// 第一轮独立审查（.eng/runtime/review/eng-tooling-r1.json）F 组 · Workflow 脚本回归测试：
//   #22（high） 反驳者 Agent 失败（返回 null / undefined / 抛错）时绝不静默放行：
//              高、中级发现必须进入 unverified（不丢失），触发修复轮次（fix 提示词含该未核验发现），
//              且在修复未消除或用尽轮次后绝不能给出 clean / ready_for_lead；
//              同时覆盖 independent-review.js 的 unverified 保留完整条目而非仅计数。
//   L12（low）  审查者漏填 tests_untouched（undefined / 缺失）或填 false 时绝不当成“测试没被改过”：
//              REVIEW_SCHEMA.required 必须包含 'tests_untouched'；
//              缺失或为 false 时 tests_touched 必须为 true，触发修复轮次并在用尽轮次后拒绝 ready_for_lead。
//
// 做法：在 node:vm 隔离沙盒中加载真实 .claude/workflows/*.js 的正文（剥离 export const meta），
// 注入可控的假 args / agent / parallel / pipeline / phase / log，纯内存黑盒运行，绝不改动真实仓库文件。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PROJECT_ROOT = path.resolve(HERE, '..', '..', '..')
const MODULE_PIPELINE_PATH = path.join(PROJECT_ROOT, '.claude', 'workflows', 'module-pipeline.js')
const INDEPENDENT_REVIEW_PATH = path.join(PROJECT_ROOT, '.claude', 'workflows', 'independent-review.js')

const DEFAULT_TEST_FILES = [{ path: 'packages/core/tests/a1.test.ts', sha256: 'deadbeef00112233' }]

function splitMeta(src, filePath) {
  const match = /^\s*export const meta = (\{[\s\S]*?\n\})\n/.exec(src)
  assert.ok(match, `工作流脚本 ${filePath} 开头应包含 export const meta = { ... }`)
  return { metaText: match[1], body: src.slice(match[0].length) }
}

/**
 * 在 node:vm 沙盒中执行工作流脚本（按真实宿主语义：parallel 对抛错 thunk 返回 null）。
 */
async function runWorkflowInVm(scriptPath, args, onAgent) {
  const src = fs.readFileSync(scriptPath, 'utf8')
  const { body } = splitMeta(src, scriptPath)
  const calls = []
  const logs = []
  const phases = []

  const agent = async (prompt, opts = {}) => {
    const safeOpts = structuredClone(opts)
    const call = { label: safeOpts.label ?? '', phase: safeOpts.phase ?? '', prompt: String(prompt), opts: safeOpts }
    calls.push(call)
    return await onAgent(call)
  }

  // 与 Workflow 运行时文档一致：parallel 把抛错的 thunk 记为 null，整体不 reject
  const parallel = async (thunks) =>
    Promise.all(
      Array.from(thunks).map(async (fn) => {
        try {
          return await fn()
        } catch {
          return null
        }
      }),
    )

  const pipeline = async (items, fn) => Promise.all(Array.from(items).map(fn))
  const wrapped = `(async () => {\n${body}\n})()`
  const context = vm.createContext({
    args: structuredClone(args),
    budget: {},
    agent,
    parallel,
    pipeline,
    phase: (title) => phases.push(String(title)),
    log: (msg) => logs.push(String(msg)),
    workflow: async () => null,
  })

  const raw = await vm.runInContext(wrapped, context, { filename: scriptPath })
  return { result: structuredClone(raw), calls, logs, phases }
}

/** 构造 module-pipeline 基础测试/实现桩，仅在 Review/Verify/Fix 阶段注入差异。 */
function runModulePipeline(args, { onReview, onVerify, onFix }) {
  return runWorkflowInVm(MODULE_PIPELINE_PATH, args, async (call) => {
    const { label } = call
    if (label.startsWith('tests:')) {
      return {
        test_files: DEFAULT_TEST_FILES,
        test_count: 3,
        covered_points: [{ id: 'A1-01', tests: ['accepts valid input'] }],
        spec_questions: [],
      }
    }
    if (label.startsWith('implement:')) {
      return {
        files: ['packages/core/src/a1.ts'],
        test_summary: { passed: 3, failed: 0 },
        typecheck_ok: true,
        test_disputes: [],
      }
    }
    if (label.startsWith('review:')) return onReview(call)
    if (label.startsWith('verify:')) return onVerify ? onVerify(call) : { real: false, reason: 'default ok' }
    if (label.startsWith('fix:')) {
      if (onFix) return onFix(call)
      return { fixed: [], not_fixed: [], test_summary: { passed: 3, failed: 0 } }
    }
    throw new Error(`未预期的 agent 调用：${label}`)
  })
}

function makeFinding(overrides = {}) {
  return {
    severity: 'high',
    file: 'packages/core/src/a1.ts',
    line: 42,
    summary: '租户隔离校验缺失',
    evidence: '查询未限定 tenant_id',
    how_verified: '实测',
    ...overrides,
  }
}

// =====================================================================================
// #22：反驳者 Agent 失败（返回 null / undefined / 抛错）绝不静默放行
// =====================================================================================

test('#22 high 发现的反驳者返回 null 时进入 unverified、触发 fix 并带入提示词，用尽轮次绝不判 ready_for_lead', async () => {
  const highFinding = makeFinding({ severity: 'high', summary: '跨租户读取越权' })
  const run = await runModulePipeline(
    { modules: ['A1'], ui: false, maxFixRounds: 1 },
    {
      onReview: ({ label }) => ({
        findings: label.includes(':spec:') ? [highFinding] : [],
        checked: ['spec-and-tenant'],
        tests_untouched: true,
      }),
      onVerify: () => null,
      onFix: () => ({ fixed: [], not_fixed: [{ summary: highFinding.summary, reason: '未修完' }], test_summary: { passed: 3, failed: 0 } }),
    },
  )

  const fixCalls = run.calls.filter((c) => c.label.startsWith('fix:A1:'))
  assert.equal(fixCalls.length, 1, '反驳者返回 null 的未核验 high 发现必须触发修复轮次')
  assert.ok(fixCalls[0].prompt.includes(highFinding.summary), 'fix 提示词必须包含未核验发现摘要')
  assert.ok(fixCalls[0].prompt.includes(highFinding.file), 'fix 提示词必须包含未核验发现文件路径')
  assert.ok(fixCalls[0].prompt.includes('未经反驳核验'), 'fix 提示词必须标明该发现未经反驳核验')

  const detail = run.result.details[0]
  assert.equal(run.result.modules[0].status, 'needs_lead', '用尽修复轮次后绝不能放行为 ready_for_lead')
  assert.equal(detail.status, 'needs_lead')
  assert.equal(detail.fix_rounds.length, 1)
  assert.equal(detail.final_review.confirmed.length, 0)
  assert.equal(detail.final_review.refuted.length, 0)
  assert.equal(detail.final_review.unverified.length, 1, '未核验发现必须保留在 final_review.unverified 中')
  assert.equal(detail.final_review.unverified[0].summary, highFinding.summary)
  assert.equal(detail.final_review.unverified[0].severity, 'high')
  assert.ok(detail.final_review.unverified[0].unverified_because, 'unverified 条目必须说明未核验原因')
})

test('#22 medium 发现的反驳者返回 undefined 或抛错时同样进入 unverified 且在 maxFixRounds=0 时直接阻断放行', async () => {
  const medFinding = makeFinding({ severity: 'medium', summary: '幂等键重复时未返回原结果' })

  for (const mode of ['undefined', 'throw']) {
    const run = await runModulePipeline(
      { modules: ['A1'], ui: false, maxFixRounds: 0 },
      {
        onReview: ({ label }) => ({
          findings: label.includes(':security:') ? [medFinding] : [],
          checked: ['idempotency'],
          tests_untouched: true,
        }),
        onVerify: () => {
          if (mode === 'throw') throw new Error('budget exhausted')
          return undefined
        },
      },
    )

    const detail = run.result.details[0]
    assert.equal(run.calls.filter((c) => c.label.startsWith('fix:')).length, 0, `${mode}：maxFixRounds=0 不调用 fix`)
    assert.equal(run.result.modules[0].status, 'needs_lead', `${mode}：反驳者失败且未修复时绝不能判为 ready_for_lead`)
    assert.equal(detail.status, 'needs_lead')
    assert.equal(detail.final_review.unverified.length, 1, `${mode}：medium 未核验发现不得丢失`)
    assert.equal(detail.final_review.unverified[0].summary, medFinding.summary)
    assert.equal(detail.final_review.unverified[0].severity, 'medium')
  }
})

test('#22 混合情形：一条 high 核验返回 null、一条 medium 被明确驳回时，refuted 存在但绝不掩盖未核验阻塞', async () => {
  const highFinding = makeFinding({ severity: 'high', summary: '订单金额未按整数分存储' })
  const medFinding = makeFinding({ severity: 'medium', summary: '疑似可疑边界输入', file: 'packages/core/src/b2.ts' })

  const run = await runModulePipeline(
    { modules: ['A1'], ui: false, maxFixRounds: 1 },
    {
      onReview: ({ label }) => ({
        findings: label.includes(':spec:') ? [highFinding, medFinding] : [],
        checked: ['money-and-bounds'],
        tests_untouched: true,
      }),
      onVerify: ({ prompt }) => {
        if (prompt.includes(highFinding.summary)) return null
        return { real: false, reason: '已有上游 schema 严格校验' }
      },
    },
  )

  const fixCalls = run.calls.filter((c) => c.label.startsWith('fix:A1:'))
  assert.equal(fixCalls.length, 1)
  assert.ok(fixCalls[0].prompt.includes(highFinding.summary), 'fix 提示词必须包含未核验的 high 发现')
  assert.ok(!fixCalls[0].prompt.includes(medFinding.summary), '已被驳回的 medium 发现不应进入 fix 提示词')

  const detail = run.result.details[0]
  assert.equal(detail.status, 'needs_lead', '即使存在 refuted 条目，只要有 unverified 就必须阻塞放行')
  assert.equal(detail.final_review.refuted.length, 1)
  assert.equal(detail.final_review.refuted[0].summary, medFinding.summary)
  assert.equal(detail.final_review.unverified.length, 1)
  assert.equal(detail.final_review.unverified[0].summary, highFinding.summary)
})

test('#22 对照与恢复：反驳者明确返回 real=false 时计入 refuted 且直接放行；修复后消除则可放行', async () => {
  const highFinding = makeFinding({ severity: 'high', summary: '疑似并发竞态' })
  const medFinding = makeFinding({ severity: 'medium', summary: '疑似冗余字段' })
  const lowFinding = makeFinding({ severity: 'low', summary: '日志文案可再润色' })

  // 对照组：高/中级均被明确反驳为 real:false，仅剩 low，不触发 fix 且直接 ready_for_lead
  const refutedControl = await runModulePipeline(
    { modules: ['A1'], ui: false, maxFixRounds: 2 },
    {
      onReview: ({ label }) => ({
        findings: label.includes(':spec:') ? [highFinding, medFinding, lowFinding] : [],
        checked: ['all'],
        tests_untouched: true,
      }),
      onVerify: () => ({ real: false, reason: '受事务串行化保护，不构成缺陷' }),
    },
  )

  assert.equal(refutedControl.calls.filter((c) => c.label.startsWith('verify:')).length, 2, '只对高/中级发现发起反驳核验')
  assert.equal(refutedControl.calls.filter((c) => c.label.startsWith('fix:')).length, 0, '全部被明确反驳后不应触发 fix')
  assert.equal(refutedControl.result.modules[0].status, 'ready_for_lead')
  const controlReview = refutedControl.result.details[0].final_review
  assert.equal(controlReview.confirmed.length, 0)
  assert.equal(controlReview.unverified.length, 0)
  assert.equal(controlReview.refuted.length, 2)
  assert.equal(controlReview.refuted[0].refuted_because, '受事务串行化保护，不构成缺陷')
  assert.equal(controlReview.low.length, 1)

  // 恢复组：r0 反驳者返回 null 触发 r1 修复；r1 审查无发现后变为 ready_for_lead
  const fixedRun = await runModulePipeline(
    { modules: ['A1'], ui: false, maxFixRounds: 2 },
    {
      onReview: ({ label }) => ({
        findings: label.endsWith(':r0') && label.includes(':spec:') ? [highFinding] : [],
        checked: ['spec'],
        tests_untouched: true,
      }),
      onVerify: () => null,
    },
  )

  assert.equal(fixedRun.calls.filter((c) => c.label.startsWith('fix:')).length, 1)
  assert.equal(fixedRun.result.details[0].status, 'ready_for_lead')
  assert.equal(fixedRun.result.details[0].final_review.unverified.length, 0)
})

test('#22 修复轮次中 fix Agent 本身返回 null 时停止修复并保持 needs_lead（不把未核验当通过）', async () => {
  const highFinding = makeFinding({ severity: 'high', summary: '鉴权逻辑遗漏' })

  const run = await runModulePipeline(
    { modules: ['A1'], ui: false, maxFixRounds: 2 },
    {
      onReview: ({ label }) => ({
        findings: label.includes(':spec:') ? [highFinding] : [],
        checked: ['auth'],
        tests_untouched: true,
      }),
      onVerify: () => undefined,
      onFix: () => null,
    },
  )

  assert.equal(run.calls.filter((c) => c.label.startsWith('fix:')).length, 1, 'fix 返回 null 后应中止后续轮次')
  assert.equal(run.calls.filter((c) => c.label.startsWith('review:') && c.label.endsWith(':r1')).length, 0, 'fix 失败后不应再进入 r1 复审')
  assert.equal(run.result.details[0].status, 'needs_lead')
  assert.equal(run.result.details[0].final_review.unverified.length, 1)
})

test('#22 independent-review.js 反驳者返回 null / undefined 时在 unverified 返回完整发现条目而非仅计数', async () => {
  const highFinding = makeFinding({ severity: 'high', summary: '锁续期竞态' })
  const medFinding = makeFinding({ severity: 'medium', summary: '误报样式问题' })
  const lowFinding = makeFinding({ severity: 'low', summary: '注释补充建议' })

  const run = await runWorkflowInVm(
    INDEPENDENT_REVIEW_PATH,
    { title: '工程工具审查', paths: ['tools/eng'], lenses: ['spec', 'security'] },
    async ({ label }) => {
      if (label === 'review:spec') return { findings: [highFinding], checked: ['spec-check'] }
      if (label === 'review:security') return { findings: [medFinding, lowFinding], checked: ['sec-check'] }
      if (label === 'verify:1') return null
      if (label === 'verify:2') return { real: false, reason: '无实际影响' }
      throw new Error(`未预期的调用：${label}`)
    },
  )

  assert.ok(Array.isArray(run.result.unverified), 'unverified 必须是包含完整条目的数组，而不是纯计数')
  assert.equal(run.result.unverified.length, 1)
  assert.equal(run.result.unverified[0].severity, 'high')
  assert.equal(run.result.unverified[0].file, highFinding.file)
  assert.equal(run.result.unverified[0].summary, highFinding.summary)
  assert.equal(run.result.unverified[0].evidence, highFinding.evidence)
  assert.equal(run.result.unverified[0].lens, 'spec')
  assert.ok(run.result.unverified[0].unverified_because)
  assert.equal(run.result.refuted.length, 1)
  assert.equal(run.result.confirmed.length, 0)
  assert.equal(run.result.low.length, 1)
})

// =====================================================================================
// L12：审查者漏填 tests_untouched（undefined）或填 false 时绝不当成“测试没被改过”
// =====================================================================================

test('L12 传给每个审查者（含默认 ui=true 的 frontend 视角）的 REVIEW_SCHEMA.required 必须包含 tests_untouched', async () => {
  const run = await runModulePipeline(
    { modules: ['A1'], maxFixRounds: 0 },
    {
      onReview: () => ({ findings: [], checked: ['all'], tests_untouched: true }),
    },
  )

  const reviewCalls = run.calls.filter((c) => c.label.startsWith('review:A1:'))
  assert.equal(reviewCalls.length, 3, '默认 ui=true 时应包含 spec、security、frontend 三个审查视角')
  for (const c of reviewCalls) {
    const schema = c.opts.schema
    assert.ok(schema && Array.isArray(schema.required), `${c.label} 必须传入带 required 的 schema`)
    assert.ok(schema.required.includes('tests_untouched'), `${c.label} 的 REVIEW_SCHEMA.required 必须包含 'tests_untouched'`)
    assert.equal(schema.properties?.tests_untouched?.type, 'boolean', `${c.label} 的 tests_untouched 属性类型应为 boolean`)
  }
})

test('L12 审查者漏填 tests_untouched（显式 undefined 或缺少字段）时 tests_touched=true，触发修复并用尽后拒绝 ready_for_lead', async () => {
  for (const variant of ['explicit-undefined', 'missing-key']) {
    const run = await runModulePipeline(
      { modules: ['A1'], ui: false, maxFixRounds: 1 },
      {
        onReview: ({ label }) => {
          // 仅其中一位审查者（security）漏填 tests_untouched，另一位填 true，也必须视为无法确认
          if (label.includes(':spec:')) return { findings: [], checked: ['a'], tests_untouched: true }
          return variant === 'explicit-undefined' ? { findings: [], checked: ['a'], tests_untouched: undefined } : { findings: [], checked: ['a'] }
        },
      },
    )

    const fixCalls = run.calls.filter((c) => c.label.startsWith('fix:A1:'))
    assert.equal(fixCalls.length, 1, `${variant}：漏填 tests_untouched 必须触发修复轮次`)
    assert.ok(fixCalls[0].prompt.includes(DEFAULT_TEST_FILES[0].path), `${variant}：fix 提示词必须指明要核对的测试文件路径`)
    assert.ok(fixCalls[0].prompt.includes(DEFAULT_TEST_FILES[0].sha256), `${variant}：fix 提示词必须包含测试文件 sha256`)

    const detail = run.result.details[0]
    assert.equal(detail.final_review.tests_touched, true, `${variant}：tests_touched 必须为 true`)
    assert.equal(detail.status, 'needs_lead', `${variant}：用尽修复轮次后绝不能给出 ready_for_lead`)
    assert.equal(run.result.modules[0].status, 'needs_lead')
  }
})

test('L12 审查者返回 tests_untouched: false 时 tests_touched=true，触发修复且用尽轮次后拒绝放行；复审恢复为 true 时放行', async () => {
  // 用尽轮次仍为 false -> 拒绝放行
  const exhausted = await runModulePipeline(
    { modules: ['A1'], ui: false, maxFixRounds: 1 },
    {
      onReview: () => ({ findings: [], checked: ['a'], tests_untouched: false }),
    },
  )

  assert.equal(exhausted.calls.filter((c) => c.label.startsWith('fix:A1:')).length, 1)
  assert.equal(exhausted.result.details[0].final_review.tests_touched, true)
  assert.equal(exhausted.result.details[0].status, 'needs_lead')
  assert.equal(exhausted.result.modules[0].status, 'needs_lead')

  // r0 为 false 触发修复，r1 复审恢复为 tests_untouched: true -> 放行
  const recovered = await runModulePipeline(
    { modules: ['A1'], ui: false, maxFixRounds: 1 },
    {
      onReview: ({ label }) => ({
        findings: [],
        checked: ['a'],
        tests_untouched: !label.endsWith(':r0'),
      }),
    },
  )

  assert.equal(recovered.calls.filter((c) => c.label.startsWith('fix:A1:')).length, 1)
  assert.equal(recovered.result.details[0].final_review.tests_touched, false)
  assert.equal(recovered.result.details[0].status, 'ready_for_lead')
  assert.equal(recovered.result.modules[0].status, 'ready_for_lead')
})

test('L12 对照组：全部审查者返回 tests_untouched: true 且无高/中级发现时，不触发修复并正常给出 ready_for_lead', async () => {
  const lowOnly = makeFinding({ severity: 'low', summary: '可补充一条边缘用例' })
  const run = await runModulePipeline(
    { modules: ['A1'], maxFixRounds: 2 },
    {
      onReview: ({ label }) => ({
        findings: label.includes(':spec:') ? [lowOnly] : [],
        checked: ['a'],
        tests_untouched: true,
      }),
    },
  )

  assert.equal(run.calls.filter((c) => c.label.startsWith('verify:')).length, 0)
  assert.equal(run.calls.filter((c) => c.label.startsWith('fix:')).length, 0)
  const detail = run.result.details[0]
  assert.equal(detail.final_review.reviewers_ok, 3)
  assert.equal(detail.final_review.reviewers_total, 3)
  assert.equal(detail.final_review.tests_touched, false)
  assert.equal(detail.final_review.low.length, 1)
  assert.equal(detail.status, 'ready_for_lead')
  assert.equal(run.result.modules[0].status, 'ready_for_lead')
})
