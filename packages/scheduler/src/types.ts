// 全平台八大定时巡检任务（B2-10 证书到期、C8 孤儿CNAME清扫、E3 小时级收款对账、I6 5分钟合成探针、D2/R-056 询盘超时与留存清理、A3-12 流失提醒、E2 收款户冷静期激活、A5/I3 日终对账与哈希链摘要）调度契约。

import type { PlatformBackendRuntime } from '@platform/orchestration'

export const SCHEDULED_JOB_KEYS = [
  'CERT_EXPIRY_SWEEP',
  'DANGLING_DOMAIN_SWEEP',
  'PAYOUT_COOLDOWN_ACTIVATION',
  'PAYMENT_HOURLY_RECONCILE',
  'SYNTHETIC_STOREFRONT_PROBE',
  'INQUIRY_SLA_AND_RETENTION',
  'ONBOARDING_CHURN_REMINDER',
  'DAILY_LEDGER_AND_AUDIT_DIGEST',
] as const

export type ScheduledJobKey = (typeof SCHEDULED_JOB_KEYS)[number]

export interface JobExecutionOutcome {
  readonly jobKey: ScheduledJobKey
  readonly status: 'SUCCEEDED' | 'SKIPPED_LOCKED' | 'FAILED_ISOLATED'
  readonly durationMs: number
  readonly summary: Readonly<Record<string, unknown>>
  readonly errorMessage?: string
}

export interface DeadLetterEntry {
  readonly jobKey: ScheduledJobKey
  readonly occurredAtIso: string
  readonly errorMessage: string
}

export interface PlatformSchedulerDeps {
  readonly runtime: PlatformBackendRuntime
  /** 本地沙盒成功发布的站点，仅供合成探针与孤域清退前的活跃租户保护。 */
  readonly getLocalPublishedTenantIds?: () => readonly string[]
  readonly getKnownTenantIds: () => readonly string[]
  /** 最近成功发布的规范化主机；没有发布信息时沿用默认子域。 */
  readonly getPublishedStorefrontHost?: (tenantId: string) => string | undefined
  readonly getExternalPointedHostnames?: () => readonly string[]
  /** B2-10 证书到期巡检发现受影响页面后，触发对应租户站点撤下过期证书并重发 */
  readonly republishTenantSiteAfterCertExpiry?: (params: {
    readonly tenantId: string
    readonly expiredFactIds: readonly string[]
    readonly affectedPageIds: readonly string[]
  }) => Promise<boolean>
  /** J5-09/L8 保留期清理钩子：由 INQUIRY_SLA_AND_RETENTION 按租户与每次新生成的 requestId 触发外部系统到期清理 */
  readonly purgeExternalTenantSystems?: (tenantId: string, requestId: string) => Promise<unknown>
  readonly now?: () => Date
  readonly leaseTtlMs?: number
}

export interface PlatformScheduler {
  /** 注册租户生命周期小时偏移或自定义钩子以支持确定性批处理测试 */
  registerCustomJobHook(jobKey: ScheduledJobKey, hook: () => Promise<void> | void): void
  /** 获取/释放分布式租约互斥锁（防止多副本 Worker 并发重复跑同一周期任务） */
  tryAcquireJobLease(jobKey: ScheduledJobKey, holderId: string): boolean
  releaseJobLease(jobKey: ScheduledJobKey, holderId: string): void

  /** 单独运行指定定时任务（带租约互斥与审计留痕） */
  runJob(jobKey: ScheduledJobKey, opts?: { readonly holderId?: string; readonly hoursInactiveForOnboarding?: number }): Promise<JobExecutionOutcome>
  /** 按序运行整轮平台巡检（单任务抛错自动隔离进死信队列，绝不阻断其余 7 个任务执行！） */
  runAllDueJobs(opts?: { readonly holderId?: string; readonly hoursInactiveForOnboarding?: number }): Promise<readonly JobExecutionOutcome[]>
  listDeadLetters(): readonly DeadLetterEntry[]
}
