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
  validateThreeStepDbChangePlanWithDb(
    ctx: PlatformCtx,
    input: { readonly changeId: string; readonly steps: readonly DbChangeStepInput[] },
  ): Promise<{ readonly valid: boolean; readonly violations: readonly string[] }>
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

const FLAG_KEY_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/

/** 去注释、折叠空白并转小写，供破坏性语句关键字规则使用（注释替换为空格，防止行内注释拆开关键字绕过） */
function normalizeSqlForScan(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

const EXPAND_DESTRUCTIVE_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bdrop\b/, 'DROP（列 / 表 / 索引 / 架构 / 视图 / 约束）'],
  [/\btruncate\b/, 'TRUNCATE'],
  [/\bdelete\s+from\b/, 'DELETE FROM'],
  [/\balter\s+table\b.*\balter\s+(column\s+)?[\w"]+\s+(set\s+data\s+)?type\b/, '原位修改列类型（ALTER ... TYPE）'],
  [/\brename\s+(column|to)\b/, '原位 RENAME'],
]

const ENV_KEY_SET: ReadonlySet<string> = new Set(ENVIRONMENT_KEYS)

function invalidMatrix(msg: string): never {
  throw new AppError('invalid_input', `环境配置不合法: ${msg}`)
}

function validateMatrixShape(raw: unknown): EnvironmentMatrixConfig {
  if (raw === null || typeof raw !== 'object') invalidMatrix('配置须为对象')
  const m = raw as Record<string, unknown>
  const cp = m.canaryPolicy as Record<string, unknown> | undefined
  if (!cp || typeof cp !== 'object') invalidMatrix('缺少 canaryPolicy')
  const stages = cp.stagesPercent
  if (!Array.isArray(stages) || stages.length === 0 || !stages.every((n) => typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= 100)) {
    invalidMatrix('canaryPolicy.stagesPercent 非法')
  }
  for (const k of ['maxErrorRateBps', 'maxP95LatencyMs'] as const) {
    if (typeof cp[k] !== 'number' || !Number.isFinite(cp[k]) || (cp[k] as number) < 0) invalidMatrix(`canaryPolicy.${k} 非法`)
  }
  if (!Array.isArray(m.environments)) invalidMatrix('缺少 environments')
  const seen = new Set<string>()
  for (const e of m.environments as unknown[]) {
    const env = e as Record<string, unknown> | null
    if (!env || typeof env !== 'object') invalidMatrix('environments 项非法')
    if (typeof env.key !== 'string' || !ENV_KEY_SET.has(env.key)) invalidMatrix(`未知环境键 ${String(env.key)}`)
    if (seen.has(env.key)) invalidMatrix(`环境键重复 ${env.key}`)
    seen.add(env.key)
    if (env.dataPolicy !== 'SYNTHETIC_ONLY' && env.dataPolicy !== 'REAL_TENANT_ISOLATED') invalidMatrix(`${env.key} 的 dataPolicy 未知`)
    if (typeof env.allowSandboxAdapters !== 'boolean') invalidMatrix(`${env.key} 缺少 allowSandboxAdapters`)
    if ((env.key === 'staging' || env.key === 'production') && env.allowSandboxAdapters) invalidMatrix(`${env.key} 不得允许沙盒适配器`)
  }
  return raw as EnvironmentMatrixConfig
}

/** 启动守卫：读真实环境矩阵与进程环境变量，失败关闭（抛 AppError） */
export function assertBootEnvironmentFromConfig(input: {
  readonly config: string | EnvironmentMatrixConfig
  readonly envKey: string
  readonly runtimeEnv: Readonly<Record<string, string | undefined>>
}): EnvironmentSpec {
  let raw: unknown = input.config
  if (typeof input.config === 'string') {
    try {
      raw = JSON.parse(readFileSync(input.config, 'utf8'))
    } catch {
      throw new AppError('precondition_failed', `无法读取或解析环境配置: ${input.config}`)
    }
  }
  const matrix = validateMatrixShape(raw)
  const spec = matrix.environments.find((e) => e.key === input.envKey)
  if (!spec) throw new AppError('precondition_failed', `未知环境标识: ${input.envKey}`)
  const mode = input.runtimeEnv.ADAPTER_MODE
  if (mode !== undefined && mode !== 'live' && mode !== 'sandbox') {
    throw new AppError('precondition_failed', 'ADAPTER_MODE 只认 live 或 sandbox')
  }
  if (!spec.allowSandboxAdapters && mode !== 'live') {
    throw new AppError('precondition_failed', `${spec.key} 环境必须显式设置 ADAPTER_MODE=live，禁止沙盒适配器`)
  }
  return spec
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
      if (key.length > 100 || !FLAG_KEY_RE.test(key)) {
        throw new AppError('invalid_input', '功能开关 key 须匹配 ^[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*)*$ 且不超过 100 字符')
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

      const flagKey = input.flagKey.trim()
      const exists = await db.asPlatform(ctx, async (tx) => {
        const f = await tx.query(`SELECT 1 FROM feature_flag WHERE key = $1`, [flagKey])
        const t = await tx.query(`SELECT 1 FROM tenant WHERE id = $1`, [input.tenantId])
        return { flag: f.rows.length > 0, tenant: t.rows.length > 0 }
      })
      if (!exists.flag) throw new AppError('not_found', `功能开关不存在: ${flagKey}`)
      if (!exists.tenant) throw new AppError('not_found', `租户不存在: ${input.tenantId}`)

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
          const scan = normalizeSqlForScan(step.sql)
          for (const [re, label] of EXPAND_DESTRUCTIVE_RULES) {
            if (re.test(scan)) violations.push(`EXPAND 阶段禁止破坏性语句：${label}`)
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

    async validateThreeStepDbChangePlanWithDb(ctx, input) {
      const base = this.validateThreeStepDbChangePlan(input)
      const violations = [...base.violations]
      for (const step of input.steps) {
        if (step.phase !== 'MIGRATE_DUAL_WRITE') continue
        const key = step.dualWriteFlagKey?.trim()
        if (!key) continue
        const found = await db.asPlatform(ctx, async (tx) => {
          const r = await tx.query(`SELECT 1 FROM feature_flag WHERE key = $1`, [key])
          return r.rows.length > 0
        })
        if (!found) violations.push(`双写控制功能开关 ${key} 在 feature_flag 中不存在`)
      }
      return { valid: violations.length === 0, violations }
    },

    async startCanaryRelease(ctx, input) {
      const matrix = this.loadEnvironmentMatrix()
      const existing = canaries.get(input.releaseId.trim())
      if (existing && existing.state.status === 'CANARY_RUNNING') {
        throw new AppError('conflict', `发布 ${input.releaseId.trim()} 仍在金丝雀进行中，不能重复启动`)
      }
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
      const entry = canaries.get(releaseId.trim())
      if (!entry) {
        throw new AppError('not_found', `未找到金丝雀发布记录: ${releaseId}`)
      }
      if (entry.state.status !== 'CANARY_RUNNING') {
        throw new AppError('invalid_state', `发布 ${entry.state.releaseId} 已处于终态 ${entry.state.status}，不再接受评估`)
      }
      const { canaryPolicy } = this.loadEnvironmentMatrix()
      const validMetric = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
      // 指标缺失、非有限数或为负：按不健康处理（失败关闭，回滚）
      const breached =
        !validMetric(telemetry?.errorRateBps) ||
        !validMetric(telemetry?.p95LatencyMs) ||
        telemetry.errorRateBps > canaryPolicy.maxErrorRateBps ||
        telemetry.p95LatencyMs > canaryPolicy.maxP95LatencyMs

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
