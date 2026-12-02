// M-J4 环境与发布治理服务（四套环境拓扑、PR 预览编排、PostgreSQL 真库功能开关、数据库三步变更校验与生产金丝雀自动回滚演练）。
// 覆盖规格：docs/spec/modules/J4-环境与发布.md、infra/environments/environments.json 与 0920_i1_ops_console.sql。

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AppError } from '@platform/core'
import type { Db, PlatformCtx, TenantCtx } from '@platform/db'

export const ENVIRONMENT_KEYS = ['local', 'preview', 'staging', 'production'] as const
export type EnvironmentKey = (typeof ENVIRONMENT_KEYS)[number]

export interface EnvironmentSpec {
  readonly key: EnvironmentKey
  readonly nameZh: string
  readonly dataPolicy: 'SYNTHETIC_ONLY' | 'REAL_TENANT_ISOLATED'
  readonly allowSandboxAdapters: boolean
  readonly ephemeralPerPr: boolean
  readonly ttlHoursAfterPrClose?: number
  readonly parityWithProduction: boolean
  readonly canaryEnabled: boolean
}

export interface CanaryPolicySpec {
  readonly stagesPercent: readonly number[]
  readonly maxErrorRateBps: number
  readonly maxP95LatencyMs: number
}

export interface EnvironmentMatrixConfig {
  readonly schemaVersion: number
  readonly environments: readonly EnvironmentSpec[]
  readonly canaryPolicy: CanaryPolicySpec
}

export interface PullRequestPreviewInstance {
  readonly prNumber: number
  readonly previewId: string
  readonly branchName: string
  readonly commitSha: string
  readonly databaseSchema: string
  readonly previewUrl: string
  readonly status: 'ACTIVE' | 'DESTROYED'
}

export type DbChangePhase = 'EXPAND' | 'MIGRATE_DUAL_WRITE' | 'CONTRACT'

export interface DbChangeStepInput {
  readonly phase: DbChangePhase
  readonly sql: string
  readonly rollbackSql: string
  readonly dualWriteFlagKey?: string
  readonly backupVerified?: boolean
}

export type CanaryReleaseStatus = 'CANARY_RUNNING' | 'PROMOTED' | 'ROLLED_BACK'

export interface CanaryReleaseState {
  readonly releaseId: string
  readonly previousStableVersion: string
  readonly candidateVersion: string
  readonly activeVersion: string
  readonly trafficPercent: number
  readonly status: CanaryReleaseStatus
  readonly isDrill: boolean
}

export interface EnvAndReleaseGovernanceService {
  loadEnvironmentMatrix(): EnvironmentMatrixConfig
  validateEnvironmentBoot(input: { readonly envKey: EnvironmentKey; readonly sandboxEnabled: boolean; readonly usesRealPiiInStaging: boolean }): {
    readonly allowed: boolean
    readonly violations: readonly string[]
  }
  assertEnvironmentBootSafe(input: { readonly envKey: EnvironmentKey; readonly sandboxEnabled: boolean; readonly usesRealPiiInStaging: boolean }): void
  provisionPullRequestPreview(input: { readonly prNumber: number; readonly branchName: string; readonly commitSha: string }): PullRequestPreviewInstance
  teardownPullRequestPreview(prNumber: number): PullRequestPreviewInstance
  upsertFeatureFlag(
    ctx: PlatformCtx,
    input: {
      readonly key: string
      readonly description: string
      readonly enabled: boolean
      readonly rolloutPercent: number
      readonly industries?: readonly string[]
    },
  ): Promise<void>
  setTenantFeatureOverride(
    ctx: PlatformCtx,
    input: {
      readonly tenantId: string
      readonly flagKey: string
      readonly enabled: boolean
      readonly reason: string
    },
  ): Promise<void>
  isFeatureEnabledForTenant(ctx: TenantCtx, flagKey: string): Promise<boolean>
  validateThreeStepDbChangePlan(input: { readonly changeId: string; readonly steps: readonly DbChangeStepInput[] }): {
    readonly valid: boolean
    readonly violations: readonly string[]
  }
  startCanaryRelease(
    ctx: PlatformCtx,
    input: {
      readonly releaseId: string
      readonly previousStableVersion: string
      readonly candidateVersion: string
      readonly isDrill?: boolean
    },
  ): Promise<CanaryReleaseState>
  evaluateCanaryStep(
    ctx: PlatformCtx,
    releaseId: string,
    telemetry: {
      readonly errorRateBps: number
      readonly p95LatencyMs: number
    },
  ): Promise<CanaryReleaseState>
  getReleaseGovernanceMetrics(): {
    readonly previewEnvsCreated: number
    readonly canaryRollbacks: number
    readonly canaryPromotions: number
  }
}

const REPO_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..')

/** 创建 M-J4 四套环境拓扑、真库功能开关、数据库三步变更与金丝雀自动回滚治理服务 */
export function createEnvAndReleaseGovernanceService(opts: { readonly db: Db }): EnvAndReleaseGovernanceService {
  const { db } = opts
  const previews = new Map<number, PullRequestPreviewInstance>()
  const canaries = new Map<
    string,
    {
      state: CanaryReleaseState
      stageIndex: number
    }
  >()
  let previewEnvsCreated = 0
  let canaryRollbacks = 0
  let canaryPromotions = 0

  return {
    loadEnvironmentMatrix() {
      const configPath = resolve(REPO_ROOT, 'infra/environments/environments.json')
      return JSON.parse(readFileSync(configPath, 'utf8')) as EnvironmentMatrixConfig
    },

    validateEnvironmentBoot(input) {
      const matrix = this.loadEnvironmentMatrix()
      const spec = matrix.environments.find((e) => e.key === input.envKey)
      const violations: string[] = []

      if (!spec) {
        violations.push(`未知环境标识: ${input.envKey}`)
        return { allowed: false, violations }
      }
      if (input.sandboxEnabled && !spec.allowSandboxAdapters) {
        violations.push(`${input.envKey} 环境严禁启用本地沙盒适配器（sandboxEnabled=true）`)
      }
      if (input.usesRealPiiInStaging && spec.dataPolicy === 'SYNTHETIC_ONLY') {
        violations.push(`${input.envKey} 环境强制要求仅使用合成数据（SYNTHETIC_ONLY），禁止灌入真实商户或买家个人数据`)
      }

      return {
        allowed: violations.length === 0,
        violations,
      }
    },

    assertEnvironmentBootSafe(input) {
      const res = this.validateEnvironmentBoot(input)
      if (!res.allowed) {
        throw new AppError('precondition_failed', `环境启动安全守卫拦截: ${res.violations.join('; ')}`)
      }
    },

    provisionPullRequestPreview(input) {
      if (!Number.isInteger(input.prNumber) || input.prNumber <= 0) {
        throw new AppError('invalid_input', 'PR 编号必须为正整数')
      }
      const existing = previews.get(input.prNumber)
      if (existing) {
        const updated: PullRequestPreviewInstance = {
          ...existing,
          branchName: input.branchName.trim(),
          commitSha: input.commitSha.trim(),
          status: 'ACTIVE',
        }
        previews.set(input.prNumber, updated)
        return updated
      }

      const instance: PullRequestPreviewInstance = {
        prNumber: input.prNumber,
        previewId: `pr-preview-${input.prNumber}`,
        branchName: input.branchName.trim(),
        commitSha: input.commitSha.trim(),
        databaseSchema: `preview_pr_${input.prNumber}`,
        previewUrl: `https://pr-${input.prNumber}.preview.platform.example`,
        status: 'ACTIVE',
      }
      previews.set(input.prNumber, instance)
      previewEnvsCreated += 1
      return instance
    },

    teardownPullRequestPreview(prNumber) {
      const existing = previews.get(prNumber)
      if (!existing) {
        throw new AppError('not_found', `未找到 PR #${prNumber} 的预览环境`)
      }
      const destroyed: PullRequestPreviewInstance = {
        ...existing,
        status: 'DESTROYED',
      }
      previews.set(prNumber, destroyed)
      return destroyed
    },

    async upsertFeatureFlag(ctx, input) {
      const key = input.key.trim()
      const desc = input.description.trim()
      if (!key || !desc) {
        throw new AppError('invalid_input', '功能开关 key 与 description 不能为空')
      }
      if (!Number.isInteger(input.rolloutPercent) || input.rolloutPercent < 0 || input.rolloutPercent > 100) {
        throw new AppError('invalid_input', 'rolloutPercent 必须为 0..100 的整数')
      }

      await db.asPlatform(ctx, async (tx) => {
        await tx.query(
          `INSERT INTO feature_flag (key, description, enabled, rollout_percent, industries, updated_by)
           VALUES ($1, $2, $3, $4, $5::text[], $6)
           ON CONFLICT (key) DO UPDATE SET
             description = EXCLUDED.description,
             enabled = EXCLUDED.enabled,
             rollout_percent = EXCLUDED.rollout_percent,
             industries = EXCLUDED.industries,
             updated_by = EXCLUDED.updated_by`,
          [key, desc, input.enabled, input.rolloutPercent, input.industries ? [...input.industries] : [], ctx.staffId],
        )
      })
    },

    async setTenantFeatureOverride(ctx, input) {
      const reason = input.reason.trim()
      if (reason.length < 4) {
        throw new AppError('invalid_input', '单租户开关覆盖理由至少需要 4 个字符')
      }

      await db.asPlatform({ ...ctx, tenantId: input.tenantId }, async (tx) => {
        const res = await tx.query<{ id: string }>(
          `INSERT INTO feature_flag_tenant (tenant_id, flag_key, enabled, reason, set_by)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (tenant_id, flag_key) DO UPDATE SET
             enabled = EXCLUDED.enabled,
             reason = EXCLUDED.reason,
             set_by = EXCLUDED.set_by
           RETURNING id`,
          [input.tenantId, input.flagKey.trim(), input.enabled, reason, ctx.staffId],
        )
        const overrideId = res.rows[0]?.id ?? null
        await tx.query(
          `INSERT INTO audit_log (tenant_id, actor_type, action, target_type, target_id, metadata)
           VALUES ($1, 'STAFF', 'j4.feature_flag.tenant_override', 'feature_flag_tenant', $2, $3::jsonb)`,
          [input.tenantId, overrideId, JSON.stringify({ flagKey: input.flagKey.trim(), enabled: input.enabled })],
        )
      })
    },

    async isFeatureEnabledForTenant(ctx, flagKey) {
      return db.asTenant(ctx, async (tx) => {
        const res = await tx.query<{ enabled: boolean }>(`SELECT feature_enabled($1) AS enabled`, [flagKey.trim()])
        return Boolean(res.rows[0]?.enabled)
      })
    },

    validateThreeStepDbChangePlan(input) {
      const violations: string[] = []
      const expectedOrder: readonly DbChangePhase[] = ['EXPAND', 'MIGRATE_DUAL_WRITE', 'CONTRACT']

      if (input.steps.length !== 3) {
        violations.push(`数据库无停机变更计划必须严格分为 3 步（EXPAND -> MIGRATE_DUAL_WRITE -> CONTRACT），实际 ${input.steps.length} 步`)
      } else {
        input.steps.forEach((step, idx) => {
          if (step.phase !== expectedOrder[idx]) {
            violations.push(`第 ${idx + 1} 步阶段应为 ${expectedOrder[idx]}，实际为 ${step.phase}`)
          }
        })
      }

      for (const step of input.steps) {
        if (!step.sql.trim()) {
          violations.push(`阶段 ${step.phase} 缺少正向执行 SQL`)
        }
        if (!step.rollbackSql.trim()) {
          violations.push(`阶段 ${step.phase} 缺少可回退 rollbackSql`)
        }

        if (step.phase === 'EXPAND') {
          if (/\bDROP\s+(COLUMN|TABLE|CONSTRAINT)\b/i.test(step.sql)) {
            violations.push('EXPAND 阶段禁止执行 DROP COLUMN / DROP TABLE 等破坏性语句')
          }
          if (/\bRENAME\s+(COLUMN|TO)\b/i.test(step.sql)) {
            violations.push('EXPAND 阶段禁止执行原位 RENAME 破坏旧版代码兼容性')
          }
        }

        if (step.phase === 'MIGRATE_DUAL_WRITE' && !step.dualWriteFlagKey?.trim()) {
          violations.push('MIGRATE_DUAL_WRITE 阶段必须关联双写控制功能开关 dualWriteFlagKey')
        }

        if (step.phase === 'CONTRACT' && !step.backupVerified) {
          violations.push('CONTRACT 删旧结构阶段前必须确认快照与数据一致性核验（backupVerified=true）')
        }
      }

      return {
        valid: violations.length === 0,
        violations,
      }
    },

    async startCanaryRelease(ctx, input) {
      const matrix = this.loadEnvironmentMatrix()
      const firstPercent = matrix.canaryPolicy.stagesPercent[0] ?? 5
      const state: CanaryReleaseState = {
        releaseId: input.releaseId.trim(),
        previousStableVersion: input.previousStableVersion.trim(),
        candidateVersion: input.candidateVersion.trim(),
        activeVersion: input.candidateVersion.trim(),
        trafficPercent: firstPercent,
        status: 'CANARY_RUNNING',
        isDrill: Boolean(input.isDrill),
      }
      canaries.set(state.releaseId, { state, stageIndex: 0 })

      await db.asPlatform(ctx, async (tx) => {
        await tx.query(
          `INSERT INTO audit_log (actor_type, action, target_type, metadata)
           VALUES ('STAFF', 'j4.release.canary_started', 'release', $1::jsonb)`,
          [
            JSON.stringify({
              releaseId: state.releaseId,
              candidateVersion: state.candidateVersion,
              previousStableVersion: state.previousStableVersion,
              trafficPercent: state.trafficPercent,
              isDrill: state.isDrill,
            }),
          ],
        )
      })

      return state
    },

    async evaluateCanaryStep(ctx, releaseId, telemetry) {
      const entry = canaries.get(releaseId)
      if (!entry) {
        throw new AppError('not_found', `未找到金丝雀发布记录: ${releaseId}`)
      }
      const { canaryPolicy } = this.loadEnvironmentMatrix()
      const breached = telemetry.errorRateBps > canaryPolicy.maxErrorRateBps || telemetry.p95LatencyMs > canaryPolicy.maxP95LatencyMs

      if (breached) {
        const rolledBack: CanaryReleaseState = {
          ...entry.state,
          activeVersion: entry.state.previousStableVersion,
          trafficPercent: 0,
          status: 'ROLLED_BACK',
        }
        entry.state = rolledBack
        canaryRollbacks += 1

        await db.asPlatform(ctx, async (tx) => {
          await tx.query(
            `INSERT INTO audit_log (actor_type, action, target_type, metadata)
             VALUES ('STAFF', 'j4.release.canary_rolled_back', 'release', $1::jsonb)`,
            [
              JSON.stringify({
                releaseId: rolledBack.releaseId,
                rolledBackToVersion: rolledBack.activeVersion,
                candidateVersion: rolledBack.candidateVersion,
                errorRateBps: telemetry.errorRateBps,
                p95LatencyMs: telemetry.p95LatencyMs,
                isDrill: rolledBack.isDrill,
              }),
            ],
          )
        })

        return rolledBack
      }

      const nextIndex = entry.stageIndex + 1
      const stages = canaryPolicy.stagesPercent
      const nextPercent = stages[Math.min(nextIndex, stages.length - 1)] ?? 100
      const promoted = nextPercent >= 100
      const nextState: CanaryReleaseState = {
        ...entry.state,
        trafficPercent: nextPercent,
        status: promoted ? 'PROMOTED' : 'CANARY_RUNNING',
      }
      entry.stageIndex = nextIndex
      entry.state = nextState

      if (promoted) {
        canaryPromotions += 1
        await db.asPlatform(ctx, async (tx) => {
          await tx.query(
            `INSERT INTO audit_log (actor_type, action, target_type, metadata)
             VALUES ('STAFF', 'j4.release.canary_promoted', 'release', $1::jsonb)`,
            [
              JSON.stringify({
                releaseId: nextState.releaseId,
                promotedVersion: nextState.activeVersion,
              }),
            ],
          )
        })
      }

      return nextState
    },

    getReleaseGovernanceMetrics() {
      return {
        previewEnvsCreated,
        canaryRollbacks,
        canaryPromotions,
      }
    },
  }
}
