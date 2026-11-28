import { describe, expect, it } from 'vitest'
import {
  createAutonomyPromotionController,
  createWorkflowEngine,
  registerAllStandardWorkflows,
  type StepExecutionContext,
  WORKFLOW_KEYS,
  type WorkflowKey,
} from '../src/index.ts'

describe('H2-01 / H2-02 全量 15 条标准工作流注册与执行', () => {
  it('registerAllStandardWorkflows 100% 精确覆盖 WORKFLOW_KEYS 全部 15 条工作流（W1..W15）且均为多步幂等定义', async () => {
    const engine = createWorkflowEngine({ tenantProvider: () => 'tenant-std-all' })
    const { registeredKeys } = registerAllStandardWorkflows(engine)

    expect(registeredKeys).toHaveLength(15)
    expect(new Set(registeredKeys).size).toBe(15)
    expect([...registeredKeys].sort()).toEqual([...WORKFLOW_KEYS].sort())

    for (const key of WORKFLOW_KEYS) {
      const started = await engine.start({
        workflowKey: key,
        input: { tenantId: 'tenant-std-all', resourceId: `res-${key.toLowerCase()}` },
        idempotencyKey: `idem-init-${key}`,
      })
      expect(started.created).toBe(true)

      const run = engine.getRun('tenant-std-all', started.runId)
      expect(run).not.toBeNull()
      expect(run?.steps.length).toBeGreaterThanOrEqual(2)
      for (const step of run?.steps ?? []) {
        expect(step.stepIdempotencyKey).toBe(`wf:${started.runId}:${step.stepKey}`)
      }
    }
  })

  it('纯自动多步标准工作流（W1_INTAKE_EXTRACT、W11_SOCIAL_PLAN、W15_WEEKLY_REPORT）经 drainQueue 跑通达 COMPLETED', async () => {
    const executedSteps: StepExecutionContext[] = []
    const engine = createWorkflowEngine({ tenantProvider: () => 'tenant-std-auto' })
    registerAllStandardWorkflows(engine, {
      onStepExecuted: (ctx) => {
        executedSteps.push(ctx)
      },
    })

    const autoWorkflows: readonly WorkflowKey[] = ['W1_INTAKE_EXTRACT', 'W11_SOCIAL_PLAN', 'W15_WEEKLY_REPORT']

    const startedRuns: Array<{ readonly key: WorkflowKey; readonly runId: string }> = []
    for (const key of autoWorkflows) {
      const { runId } = await engine.start({
        workflowKey: key,
        input: { tenantId: 'tenant-std-auto', targetId: `obj-${key.toLowerCase()}` },
        idempotencyKey: `idem-auto-${key}`,
      })
      startedRuns.push({ key, runId })
    }

    await engine.drainQueue()

    for (const { key, runId } of startedRuns) {
      const run = engine.getRun('tenant-std-auto', runId)
      expect(run).not.toBeNull()
      expect(run?.status).toBe('COMPLETED')
      expect(run?.steps.length).toBeGreaterThanOrEqual(2)

      for (const step of run?.steps ?? []) {
        expect(step.status).toBe('COMPLETED')
        expect(step.attempts).toBe(1)
        expect(step.stepIdempotencyKey).toBe(`wf:${runId}:${step.stepKey}`)
      }

      const hookCallsForRun = executedSteps.filter((ctx) => ctx.runId === runId && ctx.workflowKey === key)
      expect(hookCallsForRun.length).toBe(run?.steps.length ?? 0)
    }
  })

  it('带人工审批卡点的工作流（W4_SITE_PUBLISH 与 W13_QUOTE_PAYMENT）挂起于 WAITING_APPROVAL，APPROVE 后跑完达 COMPLETED', async () => {
    const engine = createWorkflowEngine({ tenantProvider: () => 'tenant-std-approve' })
    registerAllStandardWorkflows(engine)

    const pubStart = await engine.start({
      workflowKey: 'W4_SITE_PUBLISH',
      input: { tenantId: 'tenant-std-approve', siteId: 'site-01', releaseId: 'rel-01' },
      idempotencyKey: 'idem-w4-approve',
    })
    const quoteStart = await engine.start({
      workflowKey: 'W13_QUOTE_PAYMENT',
      input: { tenantId: 'tenant-std-approve', quoteId: 'qt-01' },
      idempotencyKey: 'idem-w13-approve',
    })

    await engine.drainQueue()

    const pubPaused = engine.getRun('tenant-std-approve', pubStart.runId)
    const quotePaused = engine.getRun('tenant-std-approve', quoteStart.runId)
    expect(pubPaused?.status).toBe('WAITING_APPROVAL')
    expect(quotePaused?.status).toBe('WAITING_APPROVAL')

    const pendingApprovals = engine.listApprovals('tenant-std-approve').filter((a) => a.status === 'PENDING')
    expect(pendingApprovals).toHaveLength(2)

    for (const approval of pendingApprovals) {
      const finished = await engine.resolveApproval({
        approvalId: approval.id,
        decision: 'APPROVE',
        actorId: 'user-owner-1',
      })
      expect(finished.status).toBe('COMPLETED')
      for (const step of finished.steps) {
        expect(step.status).toBe('COMPLETED')
      }
    }
  })

  it('带人工审批卡点的工作流在 REJECT 拒绝时逆向触发前置已完成步骤 compensate 并回滚至 COMPENSATED', async () => {
    const compensatedSteps: StepExecutionContext[] = []
    const engine = createWorkflowEngine({ tenantProvider: () => 'tenant-std-reject' })
    registerAllStandardWorkflows(engine, {
      onStepCompensated: (ctx) => {
        compensatedSteps.push(ctx)
      },
    })

    const { runId } = await engine.start({
      workflowKey: 'W4_SITE_PUBLISH',
      input: { tenantId: 'tenant-std-reject', siteId: 'site-99', releaseId: 'rel-99' },
      idempotencyKey: 'idem-w4-reject',
    })

    await engine.drainQueue()

    const waitingRun = engine.getRun('tenant-std-reject', runId)
    expect(waitingRun?.status).toBe('WAITING_APPROVAL')
    const completedBeforeGate = (waitingRun?.steps ?? []).filter((s) => s.status === 'COMPLETED')
    expect(completedBeforeGate.length).toBeGreaterThanOrEqual(1)

    const approval = engine.listApprovals('tenant-std-reject').find((a) => a.runId === runId && a.status === 'PENDING')
    expect(approval).toBeDefined()
    if (!approval) return

    const rejectedRun = await engine.resolveApproval({
      approvalId: approval.id,
      decision: 'REJECT',
      actorId: 'user-reviewer-2',
    })

    expect(rejectedRun.status).toBe('COMPENSATED')
    expect(rejectedRun.steps.some((s) => s.status === 'COMPENSATED')).toBe(true)
    expect(compensatedSteps.length).toBeGreaterThanOrEqual(1)
    expect(compensatedSteps.every((ctx) => ctx.runId === runId && ctx.workflowKey === 'W4_SITE_PUBLISH')).toBe(true)
  })
})

describe('H6-04 / H6-05 细粒度平台暂停开关与零差错晋升 L2 守卫', () => {
  it('允许 L2 的动作（article.publish / social.reply_comment）连续无差错未满门槛时拒绝升级，达标后晋升 L2', () => {
    const controller = createAutonomyPromotionController()

    for (let i = 1; i <= 9; i += 1) {
      const outcome = controller.recordActionExecutionOutcome({
        tenantId: 'tenant-l2-promo',
        action: 'article.publish',
        succeededWithoutError: true,
      })
      expect(outcome.consecutiveCleanRuns).toBe(i)
    }

    const premature = controller.requestUpgradeToL2({
      tenantId: 'tenant-l2-promo',
      action: 'article.publish',
    })
    expect(premature).toEqual({
      promoted: false,
      currentLevel: 'L1',
      requiredCleanRuns: 10,
      observedCleanRuns: 9,
    })

    const tenth = controller.recordActionExecutionOutcome({
      tenantId: 'tenant-l2-promo',
      action: 'article.publish',
      succeededWithoutError: true,
    })
    expect(tenth.consecutiveCleanRuns).toBe(10)

    const promoted = controller.requestUpgradeToL2({
      tenantId: 'tenant-l2-promo',
      action: 'article.publish',
    })
    expect(promoted).toEqual({
      promoted: true,
      currentLevel: 'L2',
      requiredCleanRuns: 10,
      observedCleanRuns: 10,
    })

    // 自定义门槛同样生效
    const customController = createAutonomyPromotionController({ requiredCleanRunsForL2: 4 })
    for (let i = 0; i < 4; i += 1) {
      customController.recordActionExecutionOutcome({
        tenantId: 'tenant-custom',
        action: 'social.reply_comment',
        succeededWithoutError: true,
      })
    }
    expect(
      customController.requestUpgradeToL2({
        tenantId: 'tenant-custom',
        action: 'social.reply_comment',
      }),
    ).toEqual({
      promoted: true,
      currentLevel: 'L2',
      requiredCleanRuns: 4,
      observedCleanRuns: 4,
    })
  })

  it('连续无差错中途出现一次失败（succeededWithoutError: false）立即清零重计，且跨租户计数严格隔离', () => {
    const controller = createAutonomyPromotionController({ requiredCleanRunsForL2: 10 })

    for (let i = 0; i < 8; i += 1) {
      controller.recordActionExecutionOutcome({
        tenantId: 'tenant-reset-a',
        action: 'site.publish_fact_sync',
        succeededWithoutError: true,
      })
    }

    const failedOnce = controller.recordActionExecutionOutcome({
      tenantId: 'tenant-reset-a',
      action: 'site.publish_fact_sync',
      succeededWithoutError: false,
    })
    expect(failedOnce.consecutiveCleanRuns).toBe(0)

    for (let i = 0; i < 2; i += 1) {
      controller.recordActionExecutionOutcome({
        tenantId: 'tenant-reset-a',
        action: 'site.publish_fact_sync',
        succeededWithoutError: true,
      })
    }

    // 8 + 2 但中间失败清零后当前连续无差错仅为 2，严禁升入 L2
    expect(
      controller.requestUpgradeToL2({
        tenantId: 'tenant-reset-a',
        action: 'site.publish_fact_sync',
      }),
    ).toEqual({
      promoted: false,
      currentLevel: 'L1',
      requiredCleanRuns: 10,
      observedCleanRuns: 2,
    })

    // 再补齐剩余 8 次无差错达连续 10 次后允许晋升，且另一租户仍保持 L1 零计数
    for (let i = 0; i < 8; i += 1) {
      controller.recordActionExecutionOutcome({
        tenantId: 'tenant-reset-a',
        action: 'site.publish_fact_sync',
        succeededWithoutError: true,
      })
    }
    expect(
      controller.requestUpgradeToL2({
        tenantId: 'tenant-reset-a',
        action: 'site.publish_fact_sync',
      }).promoted,
    ).toBe(true)

    expect(
      controller.requestUpgradeToL2({
        tenantId: 'tenant-reset-b',
        action: 'site.publish_fact_sync',
      }),
    ).toEqual({
      promoted: false,
      currentLevel: 'L1',
      requiredCleanRuns: 10,
      observedCleanRuns: 0,
    })
  })

  it('最高仅限 L1 或 L0 的动作（inquiry.reply、site.publish、refund.create）即使满 100 次无差错也严禁升入 L2', () => {
    const controller = createAutonomyPromotionController({ requiredCleanRunsForL2: 10 })

    for (let i = 0; i < 100; i += 1) {
      controller.recordActionExecutionOutcome({
        tenantId: 'tenant-capped',
        action: 'inquiry.reply',
        succeededWithoutError: true,
      })
      controller.recordActionExecutionOutcome({
        tenantId: 'tenant-capped',
        action: 'site.publish',
        succeededWithoutError: true,
      })
      controller.recordActionExecutionOutcome({
        tenantId: 'tenant-capped',
        action: 'refund.create',
        succeededWithoutError: true,
      })
    }

    const inquiryUpgrade = controller.requestUpgradeToL2({
      tenantId: 'tenant-capped',
      action: 'inquiry.reply',
    })
    expect(inquiryUpgrade.promoted).toBe(false)
    expect(inquiryUpgrade.currentLevel).toBe('L1')

    const sitePublishUpgrade = controller.requestUpgradeToL2({
      tenantId: 'tenant-capped',
      action: 'site.publish',
    })
    expect(sitePublishUpgrade.promoted).toBe(false)
    expect(sitePublishUpgrade.currentLevel).toBe('L1')

    const refundUpgrade = controller.requestUpgradeToL2({
      tenantId: 'tenant-capped',
      action: 'refund.create',
    })
    expect(refundUpgrade.promoted).toBe(false)
    expect(refundUpgrade.currentLevel).toBe('L0')
  })

  it('setPlatformFeatureOrIndustryPause 支持按单个功能动作独立暂停与恢复，不影响其他动作', () => {
    const controller = createAutonomyPromotionController()

    expect(
      controller.isExecutionPausedAtPlatformGranularity({
        action: 'social.post',
        industryCode: 'lighting',
      }),
    ).toEqual({ paused: false })

    controller.setPlatformFeatureOrIndustryPause({
      featureAction: 'social.post',
      paused: true,
    })

    expect(
      controller.isExecutionPausedAtPlatformGranularity({
        action: 'social.post',
        industryCode: 'lighting',
      }),
    ).toEqual({
      paused: true,
      reason: 'paused_by_platform_feature',
    })
    expect(
      controller.isExecutionPausedAtPlatformGranularity({
        action: 'article.publish',
        industryCode: 'lighting',
      }),
    ).toEqual({ paused: false })

    controller.setPlatformFeatureOrIndustryPause({
      featureAction: 'social.post',
      paused: false,
    })

    expect(
      controller.isExecutionPausedAtPlatformGranularity({
        action: 'social.post',
        industryCode: 'lighting',
      }),
    ).toEqual({ paused: false })
  })

  it('setPlatformFeatureOrIndustryPause 支持按单个行业（如 small_appliance）独立暂停与恢复，不影响其他行业', () => {
    const controller = createAutonomyPromotionController()

    controller.setPlatformFeatureOrIndustryPause({
      industryCode: 'small_appliance',
      paused: true,
    })

    expect(
      controller.isExecutionPausedAtPlatformGranularity({
        action: 'article.publish',
        industryCode: 'small_appliance',
      }),
    ).toEqual({
      paused: true,
      reason: 'paused_by_platform_industry',
    })

    expect(
      controller.isExecutionPausedAtPlatformGranularity({
        action: 'article.publish',
        industryCode: 'lighting',
      }),
    ).toEqual({ paused: false })

    expect(
      controller.isExecutionPausedAtPlatformGranularity({
        action: 'article.publish',
      }),
    ).toEqual({ paused: false })

    controller.setPlatformFeatureOrIndustryPause({
      industryCode: 'small_appliance',
      paused: false,
    })

    expect(
      controller.isExecutionPausedAtPlatformGranularity({
        action: 'article.publish',
        industryCode: 'small_appliance',
      }),
    ).toEqual({ paused: false })
  })
})
