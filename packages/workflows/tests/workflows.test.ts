import { AppError } from '@platform/core'
import type { AuditEntry, AuditSink } from '@platform/core'
import { describe, expect, it } from 'vitest'
import {
  WORKFLOW_KEYS,
  assertMinimalWorkflowPayload,
  createWorkflowEngine,
} from '../src/index.ts'
import type {
  StepExecutionContext,
  WorkflowDefinition,
  WorkflowKey,
} from '../src/index.ts'

const createDeferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

const createMemoryAuditSink = () => {
  const entries: AuditEntry[] = []
  const sink: AuditSink = {
    async record(entry) {
      entries.push(entry)
    },
  }
  return { entries, sink }
}

describe('H2-01 / H2-02 标准工作流键注册表', () => {
  it('WORKFLOW_KEYS 完整包含 W1–W10 (R1) 与 W11–W15 (R2) 共 15 条标准工作流键', () => {
    const expected: readonly WorkflowKey[] = [
      'W1_INTAKE_EXTRACT',
      'W2_SITE_GENERATE',
      'W3_SITE_AI_EDIT',
      'W4_SITE_PUBLISH',
      'W5_INQUIRY_PROCESS',
      'W6_DOMAIN_BIND',
      'W7_KYB_VERIFY',
      'W8_WALLET_BUDGET',
      'W9_CERT_EXPIRY',
      'W10_DATA_EXPORT_PURGE',
      'W11_SOCIAL_PLAN',
      'W12_SOCIAL_PUBLISH',
      'W13_QUOTE_PAYMENT',
      'W14_TRANSLATION_SYNC',
      'W15_WEEKLY_REPORT',
    ]

    expect(WORKFLOW_KEYS).toHaveLength(15)
    expect(new Set(WORKFLOW_KEYS).size).toBe(15)
    expect([...WORKFLOW_KEYS]).toEqual([...expected])
  })
})

describe('H2-04 负载只带编号（assertMinimalWorkflowPayload & engine.start）', () => {
  it('仅含 ID 与短枚举的轻量负载正常放行', async () => {
    const minimal = {
      tenantId: 'tenant-1',
      inquiryId: 'inq-1001',
      siteId: 'site-42',
      locale: 'en-US',
      priority: 'HIGH',
    }
    expect(() => assertMinimalWorkflowPayload(minimal)).not.toThrow()

    const engine = createWorkflowEngine({ tenantProvider: () => 'tenant-1' })
    engine.register({
      key: 'W5_INQUIRY_PROCESS',
      defaultPriority: 'INTERACTIVE',
      steps: [
        {
          key: 'load_inquiry',
          execute: async () => ({ kind: 'completed', output: { ok: true } }),
        },
      ],
    })

    const started = await engine.start({
      workflowKey: 'W5_INQUIRY_PROCESS',
      input: minimal,
      idempotencyKey: 'idem-minimal-1',
    })
    expect(started.created).toBe(true)
    expect(started.runId.length).toBeGreaterThan(0)
  })

  it('负载包含邮箱、_enc 密文字段或超长正文（>512 字符）时抛 AppError(invalid_input) 拒绝入队', async () => {
    const badPayloads: Array<{ name: string; payload: Record<string, unknown> }> = [
      {
        name: '含买家邮箱',
        payload: { tenantId: 'tenant-1', inquiryId: 'inq-1', email: 'buyer@example.com' },
      },
      {
        name: '嵌套对象中含邮箱',
        payload: { tenantId: 'tenant-1', meta: { contact: 'buyer@example.com' } },
      },
      {
        name: '含 _enc 密文字段',
        payload: { tenantId: 'tenant-1', contact_enc: 'enc:v1:cipher' },
      },
      {
        name: '含超过 512 字符的业务正文',
        payload: { tenantId: 'tenant-1', body: 'a'.repeat(513) },
      },
    ]

    for (const { payload } of badPayloads) {
      let caught: unknown
      try {
        assertMinimalWorkflowPayload(payload)
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(AppError)
      expect((caught as AppError).code).toBe('invalid_input')
    }

    const engine = createWorkflowEngine({ tenantProvider: () => 'tenant-1' })
    engine.register({
      key: 'W5_INQUIRY_PROCESS',
      defaultPriority: 'INTERACTIVE',
      steps: [
        {
          key: 'step1',
          execute: async () => ({ kind: 'completed' }),
        },
      ],
    })

    for (const [idx, { payload }] of badPayloads.entries()) {
      let caught: unknown
      try {
        await engine.start({
          workflowKey: 'W5_INQUIRY_PROCESS',
          input: payload,
          idempotencyKey: `idem-bad-${idx}`,
        })
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(AppError)
      expect((caught as AppError).code).toBe('invalid_input')
    }
  })
})

describe('H2-03 幂等启动、步骤幂等与跨租户隔离', () => {
  it('同租户相同 idempotencyKey 连续启动 5 次仅创建 1 条运行记录，不同租户同键互不冲突且数据完全隔离', async () => {
    let activeTenant = 'tenant-a'
    const engine = createWorkflowEngine({ tenantProvider: () => activeTenant })

    engine.register({
      key: 'W2_SITE_GENERATE',
      defaultPriority: 'INTERACTIVE',
      steps: [
        {
          key: 'gen_spec',
          execute: async (ctx) => {
            if (ctx.stepIdempotencyKey !== `wf:${ctx.runId}:gen_spec`) {
              throw new Error(`unexpected stepIdempotencyKey: ${ctx.stepIdempotencyKey}`)
            }
            return { kind: 'completed', output: { siteId: 'site-new' } }
          },
        },
      ],
    })

    const results: Array<{ runId: string; created: boolean }> = []
    for (let i = 0; i < 5; i += 1) {
      results.push(
        await engine.start({
          workflowKey: 'W2_SITE_GENERATE',
          input: { tenantId: 'tenant-a', siteId: 'site-1' },
          idempotencyKey: 'shared-idem-key',
        }),
      )
    }

    const first = results[0]
    expect(first).toBeDefined()
    expect(first?.created).toBe(true)
    for (const res of results.slice(1)) {
      expect(res.created).toBe(false)
      expect(res.runId).toBe(first?.runId)
    }

    activeTenant = 'tenant-b'
    const tenantBStart = await engine.start({
      workflowKey: 'W2_SITE_GENERATE',
      input: { tenantId: 'tenant-b', siteId: 'site-2' },
      idempotencyKey: 'shared-idem-key',
    })
    expect(tenantBStart.created).toBe(true)
    expect(tenantBStart.runId).not.toBe(first?.runId)

    const runA = first ? engine.getRun('tenant-a', first.runId) : null
    const runB = engine.getRun('tenant-b', tenantBStart.runId)
    expect(runA?.tenantId).toBe('tenant-a')
    expect(runB?.tenantId).toBe('tenant-b')

    // 跨租户隔离：租户 A 查不到租户 B 的运行记录，反之亦然
    expect(engine.getRun('tenant-a', tenantBStart.runId)).toBeNull()
    if (first) {
      expect(engine.getRun('tenant-b', first.runId)).toBeNull()
    }
  })
})

describe('H2 核心验收：中途杀进程断点续跑', () => {
  it('第 3 步开始前模拟进程崩溃，resumeRun 后前 2 步绝不重复执行，直接跑完第 3、4 步且结果与无中断完全一致', async () => {
    const buildSteps = (
      sideEffectCounts: Record<string, number>,
      seenIdempotencyKeys: Record<string, string>,
    ): WorkflowDefinition => ({
      key: 'W4_SITE_PUBLISH',
      defaultPriority: 'INTERACTIVE',
      steps: [
        {
          key: 'step1',
          execute: async (ctx) => {
            sideEffectCounts.step1 = (sideEffectCounts.step1 ?? 0) + 1
            seenIdempotencyKeys.step1 = ctx.stepIdempotencyKey
            return {
              kind: 'completed',
              output: { artifactId: 'art-1' },
              modelCostMicrosUsd: 1200,
            }
          },
        },
        {
          key: 'step2',
          execute: async (ctx) => {
            sideEffectCounts.step2 = (sideEffectCounts.step2 ?? 0) + 1
            seenIdempotencyKeys.step2 = ctx.stepIdempotencyKey
            return {
              kind: 'completed',
              output: { buildId: 'bld-2', fromStep1: ctx.stepOutputs.step1?.artifactId },
              modelCostMicrosUsd: 2300,
            }
          },
        },
        {
          key: 'step3',
          execute: async (ctx) => {
            sideEffectCounts.step3 = (sideEffectCounts.step3 ?? 0) + 1
            seenIdempotencyKeys.step3 = ctx.stepIdempotencyKey
            return {
              kind: 'completed',
              output: { releaseId: 'rel-3', fromStep2: ctx.stepOutputs.step2?.buildId },
              modelCostMicrosUsd: 3400,
            }
          },
        },
        {
          key: 'step4',
          execute: async (ctx) => {
            sideEffectCounts.step4 = (sideEffectCounts.step4 ?? 0) + 1
            seenIdempotencyKeys.step4 = ctx.stepIdempotencyKey
            return {
              kind: 'completed',
              output: { publishedUrlId: 'url-4', fromStep3: ctx.stepOutputs.step3?.releaseId },
              modelCostMicrosUsd: 500,
            }
          },
        },
      ],
    })

    // 1. 基线：无中断完整跑完
    const baselineCounts: Record<string, number> = {}
    const baselineKeys: Record<string, string> = {}
    const baselineEngine = createWorkflowEngine({ tenantProvider: () => 'tenant-1' })
    baselineEngine.register(buildSteps(baselineCounts, baselineKeys))
    const baseStarted = await baselineEngine.start({
      workflowKey: 'W4_SITE_PUBLISH',
      input: { tenantId: 'tenant-1', siteId: 'site-1' },
      idempotencyKey: 'baseline-run',
    })
    await baselineEngine.drainQueue()
    const baselineRun = baselineEngine.getRun('tenant-1', baseStarted.runId)
    expect(baselineRun?.status).toBe('COMPLETED')

    // 2. 断点实验：在 step3 开始前抛错模拟杀进程
    const crashCounts: Record<string, number> = {}
    const crashKeys: Record<string, string> = {}
    let shouldCrashBeforeStep3 = true

    const crashEngine = createWorkflowEngine({
      tenantProvider: () => 'tenant-1',
      onBeforeStep: (_runId, stepKey) => {
        if (shouldCrashBeforeStep3 && stepKey === 'step3') {
          throw new Error('simulated_process_crash')
        }
      },
    })
    crashEngine.register(buildSteps(crashCounts, crashKeys))

    const started = await crashEngine.start({
      workflowKey: 'W4_SITE_PUBLISH',
      input: { tenantId: 'tenant-1', siteId: 'site-1' },
      idempotencyKey: 'crash-resume-run',
    })

    await expect(crashEngine.drainQueue()).rejects.toThrow('simulated_process_crash')

    const crashedRun = crashEngine.getRun('tenant-1', started.runId)
    expect(crashedRun).not.toBeNull()
    expect(crashedRun?.steps[0]?.status).toBe('COMPLETED')
    expect(crashedRun?.steps[1]?.status).toBe('COMPLETED')
    expect(crashCounts.step1).toBe(1)
    expect(crashCounts.step2).toBe(1)
    expect(crashCounts.step3 ?? 0).toBe(0)
    expect(crashCounts.step4 ?? 0).toBe(0)

    // 3. 进程重启恢复：关闭崩溃开关并调用 resumeRun
    shouldCrashBeforeStep3 = false
    const resumed = await crashEngine.resumeRun(started.runId)

    expect(resumed.status).toBe('COMPLETED')
    // 核心断言：第 1、2 步外部副作用计数保持为 1，绝不重复执行
    expect(crashCounts).toEqual({
      step1: 1,
      step2: 1,
      step3: 1,
      step4: 1,
    })
    expect(crashKeys).toEqual({
      step1: `wf:${started.runId}:step1`,
      step2: `wf:${started.runId}:step2`,
      step3: `wf:${started.runId}:step3`,
      step4: `wf:${started.runId}:step4`,
    })
    expect(resumed.steps.map((s) => s.status)).toEqual([
      'COMPLETED',
      'COMPLETED',
      'COMPLETED',
      'COMPLETED',
    ])
    expect(resumed.steps.map((s) => s.output)).toEqual(
      baselineRun?.steps.map((s) => s.output),
    )
    expect(resumed.totalModelCostMicrosUsd).toBe(baselineRun?.totalModelCostMicrosUsd)
    expect(resumed.totalModelCostMicrosUsd).toBe(7400)
  })
})

describe('H2-07 Saga 逆向补偿链', () => {
  it('第 1、2 步成功，第 3 步失败时，按逆序（先 step2 后 step1）执行补偿并变为 COMPENSATED', async () => {
    const engine = createWorkflowEngine({ tenantProvider: () => 'tenant-1' })
    const compensated: Array<{ stepKey: string; output: Record<string, unknown>; runId: string }> = []

    engine.register({
      key: 'W6_DOMAIN_BIND',
      defaultPriority: 'INTERACTIVE',
      steps: [
        {
          key: 'step1',
          execute: async () => ({ kind: 'completed', output: { dnsId: 'dns-1' } }),
          compensate: async (ctx: StepExecutionContext, output: Record<string, unknown>) => {
            compensated.push({ stepKey: 'step1', output, runId: ctx.runId })
          },
        },
        {
          key: 'step2',
          execute: async () => ({ kind: 'completed', output: { certId: 'cert-2' } }),
          compensate: async (ctx: StepExecutionContext, output: Record<string, unknown>) => {
            compensated.push({ stepKey: 'step2', output, runId: ctx.runId })
          },
        },
        {
          key: 'step3',
          execute: async () => {
            throw new AppError('external_unavailable', 'registrar timeout')
          },
          compensate: async (ctx: StepExecutionContext, output: Record<string, unknown>) => {
            compensated.push({ stepKey: 'step3', output, runId: ctx.runId })
          },
        },
      ],
    })

    const { runId } = await engine.start({
      workflowKey: 'W6_DOMAIN_BIND',
      input: { tenantId: 'tenant-1', domainId: 'dom-1' },
      idempotencyKey: 'saga-reverse-1',
    })
    await engine.drainQueue()

    const run = engine.getRun('tenant-1', runId)
    expect(run?.status).toBe('COMPENSATED')
    expect(compensated.map((c) => c.stepKey)).toEqual(['step2', 'step1'])
    expect(compensated[0]).toEqual({
      stepKey: 'step2',
      output: { certId: 'cert-2' },
      runId,
    })
    expect(compensated[1]).toEqual({
      stepKey: 'step1',
      output: { dnsId: 'dns-1' },
      runId,
    })
    expect(run?.steps.map((s) => s.status)).toEqual(['COMPENSATED', 'COMPENSATED', 'FAILED'])
  })
})

describe('H2-06 人工审批等待点与超时处理', () => {
  const registerApprovalWorkflow = (
    engine: ReturnType<typeof createWorkflowEngine>,
    onTimeout: 'REJECT' | 'AUTO_CONTINUE',
    compensated: string[],
    executedSteps: string[],
  ) => {
    engine.register({
      key: 'W13_QUOTE_PAYMENT',
      defaultPriority: 'INTERACTIVE',
      steps: [
        {
          key: 'prepare_quote',
          execute: async () => {
            executedSteps.push('prepare_quote')
            return { kind: 'completed', output: { quoteId: 'q-1' } }
          },
          compensate: async () => {
            compensated.push('prepare_quote')
          },
        },
        {
          key: 'human_review',
          execute: async () => {
            executedSteps.push('human_review')
            return {
              kind: 'wait_approval',
              reason: 'quote_send_requires_owner_approval',
              timeoutSec: 60,
              onTimeout,
            }
          },
        },
        {
          key: 'send_quote',
          execute: async () => {
            executedSteps.push('send_quote')
            return { kind: 'completed', output: { sentId: 'msg-9' } }
          },
        },
      ],
    })
  }

  it('wait_approval 进入 WAITING_APPROVAL，APPROVE 后继续跑完后续步骤', async () => {
    let now = 1_700_000_000_000
    const engine = createWorkflowEngine({
      tenantProvider: () => 'tenant-1',
      nowMs: () => now,
    })
    const compensated: string[] = []
    const executed: string[] = []
    registerApprovalWorkflow(engine, 'REJECT', compensated, executed)

    const { runId } = await engine.start({
      workflowKey: 'W13_QUOTE_PAYMENT',
      input: { tenantId: 'tenant-1', quoteId: 'q-1' },
      idempotencyKey: 'approval-approve-1',
    })
    await engine.drainQueue()

    const paused = engine.getRun('tenant-1', runId)
    expect(paused?.status).toBe('WAITING_APPROVAL')
    expect(executed).toEqual(['prepare_quote', 'human_review'])

    const approvals = engine.listApprovals('tenant-1')
    expect(approvals).toHaveLength(1)
    const req = approvals[0]
    expect(req?.status).toBe('PENDING')
    expect(req?.runId).toBe(runId)
    expect(req?.stepKey).toBe('human_review')
    expect(req?.onTimeout).toBe('REJECT')
    expect(req?.dueAtMs).toBe((req?.createdAtMs ?? 0) + 60_000)

    // 跨租户看不到审批请求
    expect(engine.listApprovals('tenant-other')).toEqual([])

    now += 5_000
    const finished = await engine.resolveApproval({
      approvalId: req?.id ?? '',
      decision: 'APPROVE',
      actorId: 'owner-1',
    })

    expect(finished.status).toBe('COMPLETED')
    expect(executed).toEqual(['prepare_quote', 'human_review', 'send_quote'])
    expect(compensated).toEqual([])
    const updatedApproval = engine.listApprovals('tenant-1').find((a) => a.id === req?.id)
    expect(updatedApproval?.status).toBe('APPROVED')
    expect(updatedApproval?.decidedBy).toBe('owner-1')
  })

  it('REJECT 后中止工作流并触发前序步骤补偿', async () => {
    const engine = createWorkflowEngine({ tenantProvider: () => 'tenant-1' })
    const compensated: string[] = []
    const executed: string[] = []
    registerApprovalWorkflow(engine, 'REJECT', compensated, executed)

    const { runId } = await engine.start({
      workflowKey: 'W13_QUOTE_PAYMENT',
      input: { tenantId: 'tenant-1', quoteId: 'q-2' },
      idempotencyKey: 'approval-reject-1',
    })
    await engine.drainQueue()

    const req = engine.listApprovals('tenant-1')[0]
    expect(req?.status).toBe('PENDING')

    const rejectedRun = await engine.resolveApproval({
      approvalId: req?.id ?? '',
      decision: 'REJECT',
      actorId: 'owner-1',
    })

    expect(rejectedRun.status).toBe('COMPENSATED')
    expect(compensated).toEqual(['prepare_quote'])
    expect(executed).toEqual(['prepare_quote', 'human_review'])
    expect(engine.listApprovals('tenant-1')[0]?.status).toBe('REJECTED')
  })

  it('processApprovalTimeouts 分别按 onTimeout: REJECT 与 AUTO_CONTINUE 准确处理超时审批', async () => {
    let now = 1_700_000_000_000
    const engineReject = createWorkflowEngine({
      tenantProvider: () => 'tenant-1',
      nowMs: () => now,
    })
    const rejectCompensated: string[] = []
    const rejectExecuted: string[] = []
    registerApprovalWorkflow(engineReject, 'REJECT', rejectCompensated, rejectExecuted)

    const { runId: rejectRunId } = await engineReject.start({
      workflowKey: 'W13_QUOTE_PAYMENT',
      input: { tenantId: 'tenant-1', quoteId: 'q-timeout-reject' },
      idempotencyKey: 'timeout-reject-1',
    })
    await engineReject.drainQueue()

    const reqReject = engineReject.listApprovals('tenant-1')[0]
    expect(reqReject).toBeDefined()
    // 未到期不触发
    const earlyScan = await engineReject.processApprovalTimeouts((reqReject?.dueAtMs ?? 0) - 1)
    expect(earlyScan).toEqual([])

    // 到期触发 REJECT 策略
    const rejectTimedOut = await engineReject.processApprovalTimeouts((reqReject?.dueAtMs ?? 0) + 1)
    expect(rejectTimedOut.map((r) => r.runId)).toContain(rejectRunId)
    expect(engineReject.getRun('tenant-1', rejectRunId)?.status).toBe('COMPENSATED')
    expect(rejectCompensated).toEqual(['prepare_quote'])
    expect(engineReject.listApprovals('tenant-1')[0]?.status).toBe('TIMED_OUT')

    // AUTO_CONTINUE 策略
    const engineAuto = createWorkflowEngine({
      tenantProvider: () => 'tenant-2',
      nowMs: () => now,
    })
    const autoCompensated: string[] = []
    const autoExecuted: string[] = []
    registerApprovalWorkflow(engineAuto, 'AUTO_CONTINUE', autoCompensated, autoExecuted)

    const { runId: autoRunId } = await engineAuto.start({
      workflowKey: 'W13_QUOTE_PAYMENT',
      input: { tenantId: 'tenant-2', quoteId: 'q-timeout-auto' },
      idempotencyKey: 'timeout-auto-1',
    })
    await engineAuto.drainQueue()

    const reqAuto = engineAuto.listApprovals('tenant-2')[0]
    expect(reqAuto?.onTimeout).toBe('AUTO_CONTINUE')
    const autoTimedOut = await engineAuto.processApprovalTimeouts((reqAuto?.dueAtMs ?? 0) + 1)
    expect(autoTimedOut.map((r) => r.runId)).toContain(autoRunId)
    expect(engineAuto.getRun('tenant-2', autoRunId)?.status).toBe('COMPLETED')
    expect(autoCompensated).toEqual([])
    expect(autoExecuted).toEqual(['prepare_quote', 'human_review', 'send_quote'])
    expect(engineAuto.listApprovals('tenant-2')[0]?.status).toBe('TIMED_OUT')
  })
})

describe('H2-08 / H2-09 租户公平并发调度、优先级与计量审计', () => {
  it('maxConcurrentPerTenant=2 时，租户 A 并发绝不超过 2 且不阻塞租户 B', async () => {
    let activeTenant = 'tenant-a'
    const engine = createWorkflowEngine({
      tenantProvider: () => activeTenant,
      maxConcurrentPerTenant: 2,
      maxTotalConcurrent: 4,
    })

    let activeA = 0
    let maxActiveA = 0
    const tenantAGates = Array.from({ length: 5 }, () => createDeferred())
    const timeline: string[] = []
    let aIndex = 0

    engine.register({
      key: 'W12_SOCIAL_PUBLISH',
      defaultPriority: 'BATCH',
      steps: [
        {
          key: 'publish',
          execute: async (ctx) => {
            if (ctx.tenantId === 'tenant-a') {
              const myGate = tenantAGates[aIndex]
              const myNum = aIndex
              aIndex += 1
              activeA += 1
              if (activeA > maxActiveA) maxActiveA = activeA
              timeline.push(`A-start-${myNum}`)
              await myGate?.promise
              activeA -= 1
              timeline.push(`A-end-${myNum}`)
            } else {
              timeline.push('B-start')
              timeline.push('B-end')
            }
            return { kind: 'completed', output: { ok: true } }
          },
        },
      ],
    })

    const aRunIds: string[] = []
    for (let i = 0; i < 5; i += 1) {
      const res = await engine.start({
        workflowKey: 'W12_SOCIAL_PUBLISH',
        input: { tenantId: 'tenant-a', postId: `post-${i}` },
        idempotencyKey: `a-batch-${i}`,
      })
      aRunIds.push(res.runId)
    }

    activeTenant = 'tenant-b'
    const bRes = await engine.start({
      workflowKey: 'W12_SOCIAL_PUBLISH',
      input: { tenantId: 'tenant-b', postId: 'post-b' },
      idempotencyKey: 'b-batch-0',
    })

    const drainPromise = engine.drainQueue()

    // 让 microtask 跑起来，使前 2 个 A 任务进入执行且 B 任务也能执行完
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(maxActiveA).toBeLessThanOrEqual(2)
    expect(activeA).toBe(2)
    expect(timeline).toContain('B-end')

    // 依次释放租户 A 的 5 个任务
    for (const gate of tenantAGates) {
      gate.resolve()
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    await drainPromise

    expect(maxActiveA).toBe(2)
    expect(engine.getRun('tenant-b', bRes.runId)?.status).toBe('COMPLETED')
    for (const id of aRunIds) {
      expect(engine.getRun('tenant-a', id)?.status).toBe('COMPLETED')
    }
  })

  it('同队列内后提交的 INTERACTIVE 任务优先于先排队的 BATCH 任务执行', async () => {
    const engine = createWorkflowEngine({
      tenantProvider: () => 'tenant-1',
      maxConcurrentPerTenant: 1,
    })

    const executionOrder: string[] = []

    engine.register({
      key: 'W15_WEEKLY_REPORT',
      defaultPriority: 'BATCH',
      steps: [
        {
          key: 'run_batch',
          execute: async (ctx) => {
            executionOrder.push(String(ctx.payload.jobId))
            return { kind: 'completed' }
          },
        },
      ],
    })

    engine.register({
      key: 'W3_SITE_AI_EDIT',
      defaultPriority: 'INTERACTIVE',
      steps: [
        {
          key: 'run_interactive',
          execute: async (ctx) => {
            executionOrder.push(String(ctx.payload.jobId))
            return { kind: 'completed' }
          },
        },
      ],
    })

    await engine.start({
      workflowKey: 'W15_WEEKLY_REPORT',
      input: { tenantId: 'tenant-1', jobId: 'batch-1' },
      idempotencyKey: 'prio-batch-1',
    })
    await engine.start({
      workflowKey: 'W15_WEEKLY_REPORT',
      input: { tenantId: 'tenant-1', jobId: 'batch-2' },
      idempotencyKey: 'prio-batch-2',
    })
    await engine.start({
      workflowKey: 'W3_SITE_AI_EDIT',
      input: { tenantId: 'tenant-1', jobId: 'interactive-1' },
      idempotencyKey: 'prio-inter-1',
    })

    await engine.drainQueue()

    expect(executionOrder[0]).toBe('interactive-1')
    expect(executionOrder).toEqual(['interactive-1', 'batch-1', 'batch-2'])
  })

  it('H2-09 / H2-05：准确累计每步与总计 durationMs、modelCostMicrosUsd，并写入 AuditSink', async () => {
    let clock = 1_700_000_000_000
    const { entries, sink } = createMemoryAuditSink()

    const engine = createWorkflowEngine({
      tenantProvider: () => 'tenant-meter',
      nowMs: () => clock,
      auditSink: sink,
    })

    engine.register({
      key: 'W1_INTAKE_EXTRACT',
      defaultPriority: 'INTERACTIVE',
      steps: [
        {
          key: 'parse_file',
          execute: async () => {
            clock += 45
            return { kind: 'completed', output: { docId: 'd-1' }, modelCostMicrosUsd: 1500 }
          },
        },
        {
          key: 'extract_facts',
          execute: async () => {
            clock += 125
            return { kind: 'completed', output: { batchId: 'b-1' }, modelCostMicrosUsd: 2500 }
          },
        },
      ],
    })

    const { runId } = await engine.start({
      workflowKey: 'W1_INTAKE_EXTRACT',
      input: { tenantId: 'tenant-meter', fileId: 'file-1' },
      idempotencyKey: 'meter-run-1',
    })
    await engine.drainQueue()

    const run = engine.getRun('tenant-meter', runId)
    expect(run?.status).toBe('COMPLETED')
    expect(run?.steps[0]?.durationMs).toBe(45)
    expect(run?.steps[0]?.modelCostMicrosUsd).toBe(1500)
    expect(run?.steps[1]?.durationMs).toBe(125)
    expect(run?.steps[1]?.modelCostMicrosUsd).toBe(2500)
    expect(run?.totalDurationMs).toBe(170)
    expect(run?.totalModelCostMicrosUsd).toBe(4000)

    expect(entries.length).toBeGreaterThanOrEqual(2)
    for (const entry of entries) {
      expect(entry.tenantId).toBe('tenant-meter')
      expect(entry.action.length).toBeGreaterThan(0)
      expect(entry.targetId).toBe(runId)
    }
  })
})
