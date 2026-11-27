import { randomUUID } from 'node:crypto'
import type { Actor } from '@platform/core'
import { AppError, SYSTEM_ACTOR } from '@platform/core'
import { assertMinimalWorkflowPayload } from './payload.ts'
import type {
  ApprovalRequestRecord,
  StepExecutionContext,
  WorkflowDefinition,
  WorkflowEngine,
  WorkflowEngineOptions,
  WorkflowKey,
  WorkflowPriority,
  WorkflowRunRecord,
  WorkflowRunStatus,
  WorkflowStepRecord,
  WorkflowStepStatus,
} from './types.ts'
import { WORKFLOW_KEYS } from './types.ts'

interface MutableStepRecord {
  stepKey: string
  stepIdempotencyKey: string
  status: WorkflowStepStatus
  attempts: number
  output: Record<string, unknown>
  durationMs: number
  modelCostMicrosUsd: number
  error?: string
}

interface MutableRunRecord {
  seq: number
  runId: string
  tenantId: string
  workflowKey: WorkflowKey
  priority: WorkflowPriority
  idempotencyKey: string
  payload: Record<string, unknown>
  status: WorkflowRunStatus
  steps: MutableStepRecord[]
  totalDurationMs: number
  totalModelCostMicrosUsd: number
  createdAtMs: number
  updatedAtMs: number
  error?: string
}

interface MutableApprovalRecord {
  id: string
  runId: string
  tenantId: string
  stepKey: string
  reason: string
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'TIMED_OUT'
  createdAtMs: number
  dueAtMs: number
  onTimeout: 'REJECT' | 'AUTO_CONTINUE'
  decidedBy?: string
}

const PRIORITY_RANK: Record<WorkflowPriority, number> = {
  INTERACTIVE: 0,
  BATCH: 1,
}

const isWorkflowKey = (key: string): key is WorkflowKey => (WORKFLOW_KEYS as readonly string[]).includes(key)

const cloneStep = (step: MutableStepRecord): WorkflowStepRecord => ({
  stepKey: step.stepKey,
  stepIdempotencyKey: step.stepIdempotencyKey,
  status: step.status,
  attempts: step.attempts,
  output: structuredClone(step.output),
  durationMs: step.durationMs,
  modelCostMicrosUsd: step.modelCostMicrosUsd,
  ...(step.error !== undefined ? { error: step.error } : {}),
})

const cloneRun = (run: MutableRunRecord): WorkflowRunRecord => ({
  runId: run.runId,
  tenantId: run.tenantId,
  workflowKey: run.workflowKey,
  priority: run.priority,
  idempotencyKey: run.idempotencyKey,
  payload: structuredClone(run.payload),
  status: run.status,
  steps: run.steps.map(cloneStep),
  totalDurationMs: run.totalDurationMs,
  totalModelCostMicrosUsd: run.totalModelCostMicrosUsd,
  createdAtMs: run.createdAtMs,
  updatedAtMs: run.updatedAtMs,
  ...(run.error !== undefined ? { error: run.error } : {}),
})

const cloneApproval = (approval: MutableApprovalRecord): ApprovalRequestRecord => ({
  id: approval.id,
  runId: approval.runId,
  tenantId: approval.tenantId,
  stepKey: approval.stepKey,
  reason: approval.reason,
  status: approval.status,
  createdAtMs: approval.createdAtMs,
  dueAtMs: approval.dueAtMs,
  onTimeout: approval.onTimeout,
  ...(approval.decidedBy !== undefined ? { decidedBy: approval.decidedBy } : {}),
})

const recomputeTotals = (run: MutableRunRecord): void => {
  let duration = 0
  let cost = 0
  for (const step of run.steps) {
    duration += step.durationMs
    cost += step.modelCostMicrosUsd
  }
  run.totalDurationMs = duration
  run.totalModelCostMicrosUsd = cost
}

const collectCompletedOutputs = (steps: readonly MutableStepRecord[], limit: number): Record<string, Record<string, unknown>> => {
  const outputs: Record<string, Record<string, unknown>> = {}
  for (let i = 0; i < limit; i += 1) {
    const step = steps[i]
    if (step && step.status === 'COMPLETED') {
      outputs[step.stepKey] = structuredClone(step.output)
    }
  }
  return outputs
}

const errorMessageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/**
 * H2 工作流核心引擎：
 * 支持幂等启动、按租户与优先级公平并发调度、断点恢复、人工审批挂起与超时处理、以及 Saga 逆向补偿。
 */
export function createWorkflowEngine(opts: WorkflowEngineOptions): WorkflowEngine {
  const maxConcurrentPerTenant = opts.maxConcurrentPerTenant ?? 4
  const maxTotalConcurrent = opts.maxTotalConcurrent ?? Number.POSITIVE_INFINITY
  if (!Number.isInteger(maxConcurrentPerTenant) || maxConcurrentPerTenant < 1) {
    throw new AppError('invalid_input', 'maxConcurrentPerTenant must be a positive integer')
  }
  if (maxTotalConcurrent !== Number.POSITIVE_INFINITY && (!Number.isInteger(maxTotalConcurrent) || maxTotalConcurrent < 1)) {
    throw new AppError('invalid_input', 'maxTotalConcurrent must be a positive integer')
  }

  const nowMs = opts.nowMs ?? (() => Date.now())
  const definitions = new Map<WorkflowKey, WorkflowDefinition>()
  const runs = new Map<string, MutableRunRecord>()
  const idempotencyIndex = new Map<string, string>()
  const approvals = new Map<string, MutableApprovalRecord>()
  const pendingQueue: string[] = []
  const activeRunIds = new Set<string>()
  let nextSeq = 0
  let activeDrainPromise: Promise<void> | null = null

  const recordAudit = async (run: MutableRunRecord, action: string, actor: Actor, metadata?: Record<string, unknown>): Promise<void> => {
    if (!opts.auditSink) return
    await opts.auditSink.record({
      tenantId: run.tenantId,
      actor,
      action,
      targetType: 'workflow_run',
      targetId: run.runId,
      ...(metadata ? { metadata } : {}),
    })
  }

  const buildStepContext = (
    run: MutableRunRecord,
    stepKey: string,
    stepIdempotencyKey: string,
    stepOutputs: Record<string, Record<string, unknown>>,
  ): StepExecutionContext => ({
    runId: run.runId,
    tenantId: run.tenantId,
    workflowKey: run.workflowKey,
    stepKey,
    stepIdempotencyKey,
    payload: structuredClone(run.payload),
    stepOutputs: structuredClone(stepOutputs),
  })

  const compensatePrecedingSteps = async (run: MutableRunRecord, def: WorkflowDefinition, failedIndex: number): Promise<void> => {
    let compensatedCount = 0
    let compensationFailed = false

    for (let i = failedIndex - 1; i >= 0; i -= 1) {
      const stepRecord = run.steps[i]
      const stepDef = def.steps[i]
      if (!stepRecord || !stepDef || stepRecord.status !== 'COMPLETED') continue

      if (stepDef.compensate) {
        const priorOutputs = collectCompletedOutputs(run.steps, i)
        const ctx = buildStepContext(run, stepDef.key, stepRecord.stepIdempotencyKey, priorOutputs)
        try {
          await stepDef.compensate(ctx, structuredClone(stepRecord.output))
          stepRecord.status = 'COMPENSATED'
          compensatedCount += 1
          await recordAudit(run, 'workflow.step_compensated', SYSTEM_ACTOR, {
            workflowKey: run.workflowKey,
            stepKey: stepDef.key,
          })
        } catch (compErr) {
          compensationFailed = true
          if (run.error === undefined) {
            run.error = errorMessageOf(compErr)
          }
        }
      }
    }

    run.status = !compensationFailed && compensatedCount > 0 ? 'COMPENSATED' : 'FAILED'
    run.updatedAtMs = nowMs()
    await recordAudit(run, run.status === 'COMPENSATED' ? 'workflow.compensated' : 'workflow.failed', SYSTEM_ACTOR, {
      workflowKey: run.workflowKey,
      compensatedCount,
    })
  }

  const executeRun = async (run: MutableRunRecord): Promise<void> => {
    if (activeRunIds.has(run.runId)) {
      throw new AppError('conflict', `workflow run ${run.runId} is already executing`)
    }
    const def = definitions.get(run.workflowKey)
    if (!def) {
      throw new AppError('not_found', `workflow definition not registered: ${run.workflowKey}`)
    }

    activeRunIds.add(run.runId)
    try {
      run.status = 'RUNNING'
      run.updatedAtMs = nowMs()
      const stepOutputs: Record<string, Record<string, unknown>> = {}

      for (let i = 0; i < def.steps.length; i += 1) {
        const stepDef = def.steps[i]
        const stepRecord = run.steps[i]
        if (!stepDef || !stepRecord) continue

        if (stepRecord.status === 'COMPLETED') {
          stepOutputs[stepDef.key] = structuredClone(stepRecord.output)
          continue
        }

        if (stepRecord.status === 'WAITING_APPROVAL') {
          run.status = 'WAITING_APPROVAL'
          run.updatedAtMs = nowMs()
          return
        }

        // onBeforeStep 抛错用于模拟进程崩溃，必须向外透传且不触发补偿
        await opts.onBeforeStep?.(run.runId, stepDef.key)

        stepRecord.status = 'RUNNING'
        stepRecord.attempts += 1
        run.updatedAtMs = nowMs()

        const ctx = buildStepContext(run, stepDef.key, stepRecord.stepIdempotencyKey, stepOutputs)
        const stepStartMs = nowMs()

        try {
          const outcome = await stepDef.execute(ctx)
          const elapsed = Math.max(0, nowMs() - stepStartMs)
          stepRecord.durationMs += elapsed

          if (outcome.kind === 'wait_approval') {
            stepRecord.status = 'WAITING_APPROVAL'
            run.status = 'WAITING_APPROVAL'
            recomputeTotals(run)
            const createdAtMs = nowMs()
            const timeoutMs = Number.isFinite(outcome.timeoutSec) && outcome.timeoutSec > 0 ? outcome.timeoutSec * 1000 : 0
            const approval: MutableApprovalRecord = {
              id: randomUUID(),
              runId: run.runId,
              tenantId: run.tenantId,
              stepKey: stepDef.key,
              reason: outcome.reason,
              status: 'PENDING',
              createdAtMs,
              dueAtMs: createdAtMs + timeoutMs,
              onTimeout: outcome.onTimeout,
            }
            approvals.set(approval.id, approval)
            run.updatedAtMs = createdAtMs
            await recordAudit(run, 'workflow.approval_requested', SYSTEM_ACTOR, {
              workflowKey: run.workflowKey,
              stepKey: stepDef.key,
              approvalId: approval.id,
            })
            return
          }

          const output = outcome.output ? structuredClone(outcome.output) : {}
          stepRecord.status = 'COMPLETED'
          stepRecord.output = output
          stepRecord.modelCostMicrosUsd = outcome.modelCostMicrosUsd ?? 0
          stepOutputs[stepDef.key] = structuredClone(output)
          recomputeTotals(run)
          run.updatedAtMs = nowMs()
          await recordAudit(run, 'workflow.step_completed', SYSTEM_ACTOR, {
            workflowKey: run.workflowKey,
            stepKey: stepDef.key,
            durationMs: stepRecord.durationMs,
            modelCostMicrosUsd: stepRecord.modelCostMicrosUsd,
          })
        } catch (err) {
          const elapsed = Math.max(0, nowMs() - stepStartMs)
          stepRecord.durationMs += elapsed
          stepRecord.status = 'FAILED'
          const msg = errorMessageOf(err)
          stepRecord.error = msg
          run.error = msg
          recomputeTotals(run)
          await recordAudit(run, 'workflow.step_failed', SYSTEM_ACTOR, {
            workflowKey: run.workflowKey,
            stepKey: stepDef.key,
            durationMs: elapsed,
          })
          await compensatePrecedingSteps(run, def, i)
          return
        }
      }

      run.status = 'COMPLETED'
      recomputeTotals(run)
      run.updatedAtMs = nowMs()
      await recordAudit(run, 'workflow.completed', SYSTEM_ACTOR, {
        workflowKey: run.workflowKey,
        totalDurationMs: run.totalDurationMs,
        totalModelCostMicrosUsd: run.totalModelCostMicrosUsd,
      })
    } finally {
      activeRunIds.delete(run.runId)
    }
  }

  const removeFromQueue = (runId: string): void => {
    const idx = pendingQueue.indexOf(runId)
    if (idx >= 0) pendingQueue.splice(idx, 1)
  }

  const runDrainLoop = async (): Promise<void> => {
    let activeTotal = 0
    const activePerTenant = new Map<string, number>()
    const lastDispatchedTick = new Map<string, number>()
    let dispatchTick = 0
    const inFlight = new Set<Promise<void>>()
    let crashError: unknown = null
    let hasCrash = false

    const pickNextRun = (): MutableRunRecord | null => {
      if (hasCrash || activeTotal >= maxTotalConcurrent) return null
      let bestIndex = -1
      let bestRun: MutableRunRecord | null = null

      for (let i = 0; i < pendingQueue.length; i += 1) {
        const runId = pendingQueue[i]
        if (!runId) continue
        const run = runs.get(runId)
        if (run?.status !== 'PENDING') continue
        const tenantActive = activePerTenant.get(run.tenantId) ?? 0
        if (tenantActive >= maxConcurrentPerTenant) continue

        if (!bestRun) {
          bestRun = run
          bestIndex = i
          continue
        }

        const priorityDiff = PRIORITY_RANK[run.priority] - PRIORITY_RANK[bestRun.priority]
        if (priorityDiff !== 0) {
          if (priorityDiff < 0) {
            bestRun = run
            bestIndex = i
          }
          continue
        }

        const activeDiff = tenantActive - (activePerTenant.get(bestRun.tenantId) ?? 0)
        if (activeDiff !== 0) {
          if (activeDiff < 0) {
            bestRun = run
            bestIndex = i
          }
          continue
        }

        const tickRun = lastDispatchedTick.get(run.tenantId) ?? -1
        const tickBest = lastDispatchedTick.get(bestRun.tenantId) ?? -1
        if (tickRun !== tickBest) {
          if (tickRun < tickBest) {
            bestRun = run
            bestIndex = i
          }
          continue
        }

        if (run.seq < bestRun.seq) {
          bestRun = run
          bestIndex = i
        }
      }

      if (bestIndex >= 0) {
        pendingQueue.splice(bestIndex, 1)
      }
      return bestRun
    }

    while (true) {
      while (true) {
        const nextRun = pickNextRun()
        if (!nextRun) break

        activeTotal += 1
        activePerTenant.set(nextRun.tenantId, (activePerTenant.get(nextRun.tenantId) ?? 0) + 1)
        lastDispatchedTick.set(nextRun.tenantId, dispatchTick)
        dispatchTick += 1

        const task = executeRun(nextRun)
          .catch((err: unknown) => {
            if (!hasCrash) {
              hasCrash = true
              crashError = err
            }
          })
          .finally(() => {
            inFlight.delete(task)
            activeTotal -= 1
            const remaining = activePerTenant.get(nextRun.tenantId) ?? 1
            if (remaining <= 1) {
              activePerTenant.delete(nextRun.tenantId)
            } else {
              activePerTenant.set(nextRun.tenantId, remaining - 1)
            }
          })

        inFlight.add(task)
      }

      if (inFlight.size === 0) break
      await Promise.race(inFlight)
    }

    if (hasCrash) {
      throw crashError
    }
  }

  const settleApprovalRejection = async (
    run: MutableRunRecord,
    def: WorkflowDefinition,
    stepIdx: number,
    stepRecord: MutableStepRecord,
    reason: string,
  ): Promise<void> => {
    stepRecord.status = 'FAILED'
    stepRecord.error = reason
    run.error = reason
    await compensatePrecedingSteps(run, def, stepIdx)
  }

  return {
    register(def) {
      if (!isWorkflowKey(def.key)) {
        throw new AppError('invalid_input', `unknown workflowKey: ${def.key}`)
      }
      const seenStepKeys = new Set<string>()
      for (const step of def.steps) {
        if (!step.key || seenStepKeys.has(step.key)) {
          throw new AppError('invalid_input', `invalid or duplicate step key "${step.key}" in workflow ${def.key}`)
        }
        seenStepKeys.add(step.key)
      }
      definitions.set(def.key, def)
    },

    async start(input) {
      const tenantId = opts.tenantProvider()
      if (!tenantId) {
        throw new AppError('unauthenticated', 'tenantId is required to start workflow')
      }
      if (!input.idempotencyKey) {
        throw new AppError('invalid_input', 'idempotencyKey is required')
      }

      assertMinimalWorkflowPayload(input.input)

      if (typeof input.input.tenantId === 'string' && input.input.tenantId !== tenantId) {
        throw new AppError('forbidden', 'payload tenantId does not match current tenant')
      }

      if (!isWorkflowKey(input.workflowKey)) {
        throw new AppError('invalid_input', `unknown workflowKey: ${input.workflowKey}`)
      }
      const def = definitions.get(input.workflowKey)
      if (!def) {
        throw new AppError('not_found', `workflow definition not registered: ${input.workflowKey}`)
      }

      const dedupeKey = `${tenantId}::${input.workflowKey}::${input.idempotencyKey}`
      const existingRunId = idempotencyIndex.get(dedupeKey)
      if (existingRunId) {
        return { runId: existingRunId, created: false }
      }

      const runId = randomUUID()
      const createdAtMs = nowMs()
      const steps: MutableStepRecord[] = def.steps.map((step) => ({
        stepKey: step.key,
        stepIdempotencyKey: `wf:${runId}:${step.key}`,
        status: 'PENDING',
        attempts: 0,
        output: {},
        durationMs: 0,
        modelCostMicrosUsd: 0,
      }))

      const run: MutableRunRecord = {
        seq: nextSeq,
        runId,
        tenantId,
        workflowKey: def.key,
        priority: def.defaultPriority,
        idempotencyKey: input.idempotencyKey,
        payload: structuredClone(input.input),
        status: 'PENDING',
        steps,
        totalDurationMs: 0,
        totalModelCostMicrosUsd: 0,
        createdAtMs,
        updatedAtMs: createdAtMs,
      }
      nextSeq += 1

      runs.set(runId, run)
      idempotencyIndex.set(dedupeKey, runId)
      pendingQueue.push(runId)

      await recordAudit(run, 'workflow.started', SYSTEM_ACTOR, {
        workflowKey: run.workflowKey,
        priority: run.priority,
      })

      return { runId, created: true }
    },

    async drainQueue() {
      if (activeDrainPromise) {
        return activeDrainPromise
      }
      activeDrainPromise = runDrainLoop().finally(() => {
        activeDrainPromise = null
      })
      return activeDrainPromise
    },

    async resumeRun(runId) {
      const run = runs.get(runId)
      if (!run) {
        throw new AppError('not_found', `workflow run not found: ${runId}`)
      }
      removeFromQueue(runId)

      if (
        run.status === 'COMPLETED' ||
        run.status === 'COMPENSATED' ||
        run.status === 'FAILED' ||
        run.status === 'CANCELLED' ||
        run.status === 'WAITING_APPROVAL'
      ) {
        return cloneRun(run)
      }

      await executeRun(run)
      return cloneRun(run)
    },

    async resolveApproval(input) {
      if (!input.actorId) {
        throw new AppError('invalid_input', 'actorId is required')
      }
      const approval = approvals.get(input.approvalId)
      if (!approval) {
        throw new AppError('not_found', `approval request not found: ${input.approvalId}`)
      }
      if (approval.status !== 'PENDING') {
        throw new AppError('invalid_state', `approval request ${input.approvalId} is already ${approval.status}`)
      }

      const run = runs.get(approval.runId)
      if (!run || run.tenantId !== approval.tenantId || run.status !== 'WAITING_APPROVAL') {
        throw new AppError('invalid_state', `workflow run ${approval.runId} is not awaiting approval`)
      }
      const def = definitions.get(run.workflowKey)
      if (!def) {
        throw new AppError('not_found', `workflow definition not registered: ${run.workflowKey}`)
      }

      const stepIdx = run.steps.findIndex((s) => s.stepKey === approval.stepKey)
      const stepRecord = stepIdx >= 0 ? run.steps[stepIdx] : undefined
      if (!stepRecord) {
        throw new AppError('internal', `approval step ${approval.stepKey} not found on run ${run.runId}`)
      }

      const actor: Actor = { type: 'USER', id: input.actorId.slice(0, 120) }
      approval.decidedBy = input.actorId

      if (input.decision === 'APPROVE') {
        approval.status = 'APPROVED'
        stepRecord.status = 'COMPLETED'
        stepRecord.output = { approved: true, decidedBy: input.actorId }
        run.updatedAtMs = nowMs()
        await recordAudit(run, 'workflow.approval_approved', actor, {
          workflowKey: run.workflowKey,
          stepKey: approval.stepKey,
          approvalId: approval.id,
        })
        await executeRun(run)
        return cloneRun(run)
      }

      approval.status = 'REJECTED'
      await recordAudit(run, 'workflow.approval_rejected', actor, {
        workflowKey: run.workflowKey,
        stepKey: approval.stepKey,
        approvalId: approval.id,
      })
      await settleApprovalRejection(run, def, stepIdx, stepRecord, 'approval_rejected')
      return cloneRun(run)
    },

    async processApprovalTimeouts(currentNowMs) {
      const updatedRuns: WorkflowRunRecord[] = []

      for (const approval of approvals.values()) {
        if (approval.status !== 'PENDING' || currentNowMs < approval.dueAtMs) continue

        const run = runs.get(approval.runId)
        if (run?.status !== 'WAITING_APPROVAL') continue
        const def = definitions.get(run.workflowKey)
        if (!def) continue

        const stepIdx = run.steps.findIndex((s) => s.stepKey === approval.stepKey)
        const stepRecord = stepIdx >= 0 ? run.steps[stepIdx] : undefined
        if (!stepRecord) continue

        approval.status = 'TIMED_OUT'
        await recordAudit(run, 'workflow.approval_timed_out', SYSTEM_ACTOR, {
          workflowKey: run.workflowKey,
          stepKey: approval.stepKey,
          approvalId: approval.id,
          onTimeout: approval.onTimeout,
        })

        if (approval.onTimeout === 'AUTO_CONTINUE') {
          stepRecord.status = 'COMPLETED'
          stepRecord.output = { timedOutAction: 'AUTO_CONTINUE' }
          run.updatedAtMs = nowMs()
          await executeRun(run)
        } else {
          await settleApprovalRejection(run, def, stepIdx, stepRecord, 'approval_timed_out')
        }

        updatedRuns.push(cloneRun(run))
      }

      return updatedRuns
    },

    getRun(tenantId, runId) {
      const run = runs.get(runId)
      if (!run || run.tenantId !== tenantId) return null
      return cloneRun(run)
    },

    listApprovals(tenantId) {
      const result: ApprovalRequestRecord[] = []
      for (const approval of approvals.values()) {
        if (approval.tenantId === tenantId) {
          result.push(cloneApproval(approval))
        }
      }
      return result
    },
  }
}
