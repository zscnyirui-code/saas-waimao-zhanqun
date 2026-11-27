// H2 工作流（R1 9 个 + R2 1 个功能点）与 H6 自主度与常设授权的类型契约。
// 对接 @platform/core 的 WorkflowStarter、AutopilotGuard、AuditSink、AutonomousAction。

import type { AuditSink, AutonomousAction, AutonomyLevel, AutopilotDecision, AutopilotGuard, WorkflowStarter } from '@platform/core'

/** H2-01、H2-02 全部 15 条标准工作流键（W1–W15） */
export const WORKFLOW_KEYS = [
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
] as const
export type WorkflowKey = (typeof WORKFLOW_KEYS)[number]

export type WorkflowPriority = 'INTERACTIVE' | 'BATCH'

export type WorkflowRunStatus = 'PENDING' | 'RUNNING' | 'WAITING_APPROVAL' | 'COMPLETED' | 'FAILED' | 'COMPENSATED' | 'CANCELLED'

export type WorkflowStepStatus = 'PENDING' | 'RUNNING' | 'WAITING_APPROVAL' | 'COMPLETED' | 'FAILED' | 'COMPENSATED'

export interface StepExecutionContext {
  readonly runId: string
  readonly tenantId: string
  readonly workflowKey: WorkflowKey
  readonly stepKey: string
  /** H2-03 每步唯一确定性幂等键：`wf:<runId>:<stepKey>` */
  readonly stepIdempotencyKey: string
  readonly payload: Readonly<Record<string, unknown>>
  /** 前面已完成步骤的返回结果快照（只存轻量编号与状态） */
  readonly stepOutputs: Readonly<Record<string, Record<string, unknown>>>
}

export type StepOutcome =
  | {
      readonly kind: 'completed'
      readonly output?: Record<string, unknown>
      readonly modelCostMicrosUsd?: number
    }
  | {
      readonly kind: 'wait_approval'
      readonly reason: string
      readonly timeoutSec: number
      readonly onTimeout: 'REJECT' | 'AUTO_CONTINUE'
    }

export interface WorkflowStepDef {
  readonly key: string
  readonly execute: (ctx: StepExecutionContext) => Promise<StepOutcome>
  /** H2-07 逆向补偿：后续步骤失败时，对已完成的本步骤按逆序调用撤回副作用 */
  readonly compensate?: (ctx: StepExecutionContext, output: Record<string, unknown>) => Promise<void>
}

export interface WorkflowDefinition {
  readonly key: WorkflowKey
  readonly defaultPriority: WorkflowPriority
  readonly steps: readonly WorkflowStepDef[]
}

export interface WorkflowStepRecord {
  readonly stepKey: string
  readonly stepIdempotencyKey: string
  readonly status: WorkflowStepStatus
  readonly attempts: number
  readonly output: Record<string, unknown>
  readonly durationMs: number
  readonly modelCostMicrosUsd: number
  readonly error?: string
}

export interface ApprovalRequestRecord {
  readonly id: string
  readonly runId: string
  readonly tenantId: string
  readonly stepKey: string
  readonly reason: string
  readonly status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'TIMED_OUT'
  readonly createdAtMs: number
  readonly dueAtMs: number
  readonly onTimeout: 'REJECT' | 'AUTO_CONTINUE'
  readonly decidedBy?: string
}

export interface WorkflowRunRecord {
  readonly runId: string
  readonly tenantId: string
  readonly workflowKey: WorkflowKey
  readonly priority: WorkflowPriority
  readonly idempotencyKey: string
  readonly payload: Record<string, unknown>
  readonly status: WorkflowRunStatus
  readonly steps: readonly WorkflowStepRecord[]
  readonly totalDurationMs: number
  readonly totalModelCostMicrosUsd: number
  readonly createdAtMs: number
  readonly updatedAtMs: number
  readonly error?: string
}

export interface WorkflowEngine extends WorkflowStarter {
  register(def: WorkflowDefinition): void
  /** H2-08 按租户并发上限与优先级（INTERACTIVE 优先于 BATCH）推进队列 */
  drainQueue(): Promise<void>
  /** H2 验收：进程崩溃中断后，从中断的那一步恢复继续执行，已完成步骤绝不重复执行 */
  resumeRun(runId: string): Promise<WorkflowRunRecord>
  /** H2-06 处理人工审批决定并驱动挂起的工作流继续或中止 */
  resolveApproval(input: { approvalId: string; decision: 'APPROVE' | 'REJECT'; actorId: string }): Promise<WorkflowRunRecord>
  /** H2-06 扫描超时的审批单并按 onTimeout 默认策略推进 */
  processApprovalTimeouts(nowMs: number): Promise<readonly WorkflowRunRecord[]>
  getRun(tenantId: string, runId: string): WorkflowRunRecord | null
  listApprovals(tenantId: string): readonly ApprovalRequestRecord[]
}

export interface WorkflowEngineOptions {
  readonly tenantProvider: () => string
  readonly maxConcurrentPerTenant?: number
  readonly maxTotalConcurrent?: number
  readonly nowMs?: () => number
  readonly auditSink?: AuditSink
  /** 模拟崩溃钩子（仅供验收测试在某一步执行前后截断进程状态） */
  readonly onBeforeStep?: (runId: string, stepKey: string) => void | Promise<void>
}

// ---------------------------------------------------------------- H6 自主度与常设授权（AutopilotGuard）

export interface StandingGrantRecord {
  readonly id: string
  readonly tenantId: string
  readonly action: AutonomousAction
  readonly status: 'ACTIVE' | 'EXPIRED' | 'REVOKED'
  /** H6 / R-090：最长不超过 90 天 */
  readonly signedAtIso: string
  readonly expiresAtIso: string
  readonly scope?: Readonly<Record<string, unknown>>
  readonly maxUses?: number
  readonly usedCount: number
}

export interface TenantAutonomyState {
  readonly tenantId: string
  readonly pausedAll: boolean
  readonly pausedActions: ReadonlySet<string>
  readonly platformPaused: boolean
  readonly customLevels?: Partial<Record<AutonomousAction, AutonomyLevel>>
  readonly grants: readonly StandingGrantRecord[]
}

export type { AutopilotDecision, AutopilotGuard, WorkflowStarter }
