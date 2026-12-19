// @platform/scheduler 入口：分布式租约互斥锁、八大定时巡检执行、单任务故障隔离与死信队列记录。

import { randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { types } from 'node:util'
import { AppError } from '@platform/core'
import { executeScheduledJob } from './jobs.ts'
import {
  type DeadLetterEntry,
  type JobExecutionOutcome,
  type PlatformScheduler,
  type PlatformSchedulerDeps,
  SCHEDULED_JOB_KEYS,
  type ScheduledJobKey,
} from './types.ts'

export * from './types.ts'

const DEFAULT_LEASE_TTL_MS = 60_000

interface JobLease {
  readonly holderId: string
  readonly expiresAtMs: number
}

const FAILURE_FALLBACK = 'Scheduled job failed'
const MAX_DIAGNOSTIC_LENGTH = 256

// I6-01/05、I3-06：结果、死信、审计共用同一个摘要。命中时整条丢弃，不保留局部凭据或截断的正文。
const privateDiagnostics = [
  /[\r\n\u0085\u2028\u2029]/,
  /\S(?:@|%(?:25)*40)\S/,
  /(?:\+|00)\d(?:[\s().-]*\d){6,}|\(?\d{2,4}\)?[ .-]?\d{3,4}[ .-]?\d{4}|\b\d{3}-\d{4}\b/,
  /(?:authorization|cookie|pass(?:word|phrase|code|wd)?|pwd|(?:api|access|private|secret)[ _-]?key|token|secret|credentials?|sig(?:nature)?)["']?\s*(?:[:=]|%(?:25)*3[ad])/i,
  /(?:\b(?:auth|jwt|session[ _-]?id|sid|otp|cvv|cvc)|密码|口令|密钥|令牌|验证码)["']?\s*[:=]|\bcode=(?!\d{3}\b)\S/i,
  /\bbearer\s+\S|\bbasic\s+(?:[a-z0-9+/]{4,}={1,2}|(?:[a-z0-9+/]{4}){2,}\b)|-----BEGIN [A-Z ]*PRIVATE KEY-----|\bey[\w-]{5,}\.[\w-]{5,}\./i,
  /\b(?:(?:sk|pk|rk)_(?:live|test)_|sk-ant-|sk-proj-|whsec_|gh[pousr]_|github_pat_|glpat-|xox[abprs]-)[\w-]+|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\bAIza[\w-]{30,}/,
]

function minimizeDiagnostic(message: string): string {
  if (message.length > MAX_DIAGNOSTIC_LENGTH || !message.trim()) return FAILURE_FALLBACK
  // 仅检测时折叠全角字符，普通的短诊断按原文保留。
  const normalized = message.normalize('NFKC')
  return privateDiagnostics.some((pattern) => pattern.test(normalized)) ? FAILURE_FALLBACK : message
}

function describeJobFailure(reason: unknown): string {
  if (reason === null || (typeof reason !== 'object' && typeof reason !== 'function')) return minimizeDiagnostic(String(reason))

  // 不调用未知对象的字符串转换或 message getter，避免收尾时再次抛错或泄露对象内容。
  if (types.isNativeError(reason)) {
    const message = Object.getOwnPropertyDescriptor(reason, 'message')?.value
    if (typeof message === 'string') return minimizeDiagnostic(message)
  }
  return FAILURE_FALLBACK
}

function normalizeHolderId(holderId: string): string {
  const trimmed = holderId.trim()
  if (trimmed.length === 0) {
    throw new AppError('invalid_input', 'holderId must be a non-empty string')
  }
  return trimmed
}

export function createPlatformScheduler(deps: PlatformSchedulerDeps): PlatformScheduler {
  const now = deps.now ?? (() => new Date())
  const leaseTtlMs = deps.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS
  if (!Number.isFinite(leaseTtlMs) || leaseTtlMs <= 0) {
    throw new AppError('invalid_input', 'leaseTtlMs must be a positive finite number')
  }

  const leases = new Map<ScheduledJobKey, JobLease>()
  const customHooks = new Map<ScheduledJobKey, () => Promise<void> | void>()
  const deadLetters: DeadLetterEntry[] = []

  function acquireJobLease(jobKey: ScheduledJobKey, holderId: string): JobLease | null {
    const nowMs = now().getTime()
    const existing = leases.get(jobKey)
    if (existing && nowMs < existing.expiresAtMs && existing.holderId !== holderId) {
      return null
    }

    // 每次获取或续租都用新对象标识这一代；同名持有者在同一毫秒也可能重新获取。
    const lease = { holderId, expiresAtMs: nowMs + leaseTtlMs }
    leases.set(jobKey, lease)
    return lease
  }

  const tryAcquireJobLease: PlatformScheduler['tryAcquireJobLease'] = (jobKey, holderId) => acquireJobLease(jobKey, normalizeHolderId(holderId)) !== null

  const releaseJobLease: PlatformScheduler['releaseJobLease'] = (jobKey, holderId) => {
    const normalizedHolder = normalizeHolderId(holderId)
    const existing = leases.get(jobKey)
    if (existing && existing.holderId === normalizedHolder) {
      leases.delete(jobKey)
    }
  }

  const recordJobAudit = async (params: {
    jobKey: ScheduledJobKey
    holderId: string
    action: 'scheduler.job_succeeded' | 'scheduler.job_failed_isolated'
    metadata: Record<string, unknown>
  }): Promise<void> => {
    try {
      await deps.runtime.growthOps.auditLedger.record({
        tenantId: null,
        actor: { type: 'SYSTEM', id: params.holderId },
        action: params.action,
        targetType: 'scheduled_job',
        targetId: params.jobKey,
        metadata: params.metadata,
      })
    } catch {
      // 审计写入异常不得破坏单任务故障隔离契约
    }
  }

  const runJob: PlatformScheduler['runJob'] = async (jobKey, opts) => {
    const holderId = opts?.holderId !== undefined ? normalizeHolderId(opts.holderId) : `scheduler-${randomUUID()}`

    const runLease = acquireJobLease(jobKey, holderId)
    if (!runLease) {
      return {
        jobKey,
        status: 'SKIPPED_LOCKED',
        durationMs: 0,
        summary: {},
      }
    }

    const startPerf = performance.now()
    try {
      const hook = customHooks.get(jobKey)
      if (hook) {
        await hook()
      }

      const summary = await executeScheduledJob(jobKey, deps, now, {
        hoursInactiveForOnboarding: opts?.hoursInactiveForOnboarding,
      })
      const durationMs = Math.max(0, Math.round(performance.now() - startPerf))

      await recordJobAudit({
        jobKey,
        holderId,
        action: 'scheduler.job_succeeded',
        metadata: {
          durationMs,
          summary,
        },
      })

      return {
        jobKey,
        status: 'SUCCEEDED',
        durationMs,
        summary,
      }
    } catch (error) {
      const durationMs = Math.max(0, Math.round(performance.now() - startPerf))
      const errorMessage = describeJobFailure(error)

      deadLetters.push({
        jobKey,
        occurredAtIso: now().toISOString(),
        errorMessage,
      })

      await recordJobAudit({
        jobKey,
        holderId,
        action: 'scheduler.job_failed_isolated',
        metadata: {
          durationMs,
          errorMessage,
        },
      })

      return {
        jobKey,
        status: 'FAILED_ISOLATED',
        durationMs,
        summary: {},
        errorMessage,
      }
    } finally {
      if (leases.get(jobKey) === runLease) {
        leases.delete(jobKey)
      }
    }
  }

  const runAllDueJobs: PlatformScheduler['runAllDueJobs'] = async (opts) => {
    const outcomes: JobExecutionOutcome[] = []
    for (const jobKey of SCHEDULED_JOB_KEYS) {
      outcomes.push(await runJob(jobKey, opts))
    }
    return outcomes
  }

  return {
    registerCustomJobHook(jobKey, hook) {
      customHooks.set(jobKey, hook)
    },
    tryAcquireJobLease,
    releaseJobLease,
    runJob,
    runAllDueJobs,
    listDeadLetters() {
      return [...deadLetters]
    },
  }
}
