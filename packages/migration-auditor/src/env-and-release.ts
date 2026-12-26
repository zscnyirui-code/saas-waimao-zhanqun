// M-J4 环境与发布治理服务（四套环境拓扑、PR 预览编排、PostgreSQL 真库功能开关、数据库三步变更校验与生产金丝雀自动回滚演练）。
// 覆盖规格：docs/spec/modules/J4-环境与发布.md、infra/environments/environments.json 与 0920_i1_ops_console.sql。

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { AppError } from '@platform/core'
import type { Db, PlatformCtx, TenantCtx, Tx } from '@platform/db'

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

const DB_CHANGE_PHASES = ['EXPAND', 'MIGRATE_DUAL_WRITE', 'CONTRACT'] as const
export type DbChangePhase = (typeof DB_CHANGE_PHASES)[number]

export interface DbChangeStepInput {
  readonly phase: DbChangePhase
  readonly sql: string
  readonly rollbackSql: string
  readonly dualWriteFlagKey?: string
  readonly backupVerified?: boolean
}

export interface DbChangePlanInput {
  readonly changeId: string
  readonly steps: readonly DbChangeStepInput[]
  readonly targetVersion?: string
  readonly backupId?: string
}

export interface DbChangePlanResult {
  /** 计划校验（查库入口还核对开关），不代表可回退。 */
  readonly valid: boolean
  readonly violations: readonly string[]
  /** 仅请求核验时返回。只有显式 true 才表示本次变更有匹配的回退证据。 */
  readonly rollbackReady?: boolean
}

export interface RestoreBinding {
  readonly changeId: string
  readonly targetVersion: string
  readonly backupId: string
}

export interface RestoreVerification extends RestoreBinding {
  readonly verificationId: string
  readonly backupVerified: boolean
  readonly restoreVerified: boolean
  readonly phases: readonly DbChangePhase[]
}

/** 仅由服务构造方接入可信、按旧到新排列的只读历史。计划调用方不能提供核验记录。 */
export type ReadRestoreHistory = (binding: RestoreBinding) => readonly RestoreVerification[]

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
  validateThreeStepDbChangePlan(input: DbChangePlanInput): DbChangePlanResult
  validateThreeStepDbChangePlanWithDb(ctx: PlatformCtx, input: DbChangePlanInput): Promise<DbChangePlanResult>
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

function isEvidenceId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value
}

/** 每次读取完整历史，不缓存、不覆盖旧失败；仅最后一次核验可决定就绪。 */
function hasRestoreProof(input: DbChangePlanInput, read: ReadRestoreHistory | undefined): boolean {
  if (!read) return false
  try {
    if (!Object.hasOwn(input, 'changeId') || !Object.hasOwn(input, 'targetVersion') || !Object.hasOwn(input, 'backupId')) return false
    const { changeId, targetVersion, backupId } = input
    if (!isEvidenceId(changeId) || !isEvidenceId(targetVersion) || !isEvidenceId(backupId)) return false
    const history = read({ changeId, targetVersion, backupId })
    if (!Array.isArray(history) || history.length === 0) return false
    const seen = new Set<string>()
    let latestVerified = false
    for (const row of history) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) return false
      for (const key of ['changeId', 'targetVersion', 'backupId', 'verificationId', 'backupVerified', 'restoreVerified', 'phases']) {
        if (!Object.hasOwn(row, key)) return false
      }
      if (row.changeId !== changeId || row.targetVersion !== targetVersion || row.backupId !== backupId) return false
      const { verificationId, backupVerified, restoreVerified, phases } = row
      if (!isEvidenceId(verificationId) || seen.has(verificationId)) return false
      seen.add(verificationId)
      if (typeof backupVerified !== 'boolean' || typeof restoreVerified !== 'boolean') return false
      if (!Array.isArray(phases) || phases.length !== DB_CHANGE_PHASES.length) return false
      const covered = new Set(phases)
      if (!DB_CHANGE_PHASES.every((phase) => covered.has(phase))) return false
      latestVerified = backupVerified && restoreVerified
    }
    return latestVerified
  } catch {
    // 读取故障与畸形记录都不能放行，也不能向计划调用方回显来源信息。
    return false
  }
}

type SqlToken = { readonly kind: 'word' | 'quoted' | 'punct'; readonly text: string }

/** 小型 PostgreSQL 词法器：跳过字符串、引号标识符、美元引号与（嵌套）注释，只返回代码 token */
function lexSql(sql: string): SqlToken[] {
  const out: SqlToken[] = []
  const n = sql.length
  let i = 0
  const isWord = (c: string) => /[\p{L}\p{N}_$]/u.test(c)
  while (i < n) {
    const c = sql[i] as string
    const d = sql[i + 1]
    if (/\s/.test(c)) {
      i++
    } else if (c === '-' && d === '-') {
      while (i < n && sql[i] !== '\n' && sql[i] !== '\r') i++
    } else if (c === '/' && d === '*') {
      let depth = 1
      i += 2
      while (i < n && depth > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') {
          depth++
          i += 2
        } else if (sql[i] === '*' && sql[i + 1] === '/') {
          depth--
          i += 2
        } else i++
      }
    } else if (c === "'" || ((c === 'E' || c === 'e') && d === "'")) {
      const escaped = c !== "'"
      i += escaped ? 2 : 1
      while (i < n) {
        if (escaped && sql[i] === '\\') i += 2
        else if (sql[i] === "'" && sql[i + 1] === "'") i += 2
        else if (sql[i] === "'") {
          i++
          break
        } else i++
      }
      out.push({ kind: 'quoted', text: "''" })
    } else if (c === '"') {
      i++
      let id = ''
      while (i < n) {
        if (sql[i] === '"' && sql[i + 1] === '"') {
          id += '"'
          i += 2
        } else if (sql[i] === '"') {
          i++
          break
        } else id += sql[i++]
      }
      out.push({ kind: 'quoted', text: id })
    } else if (c === '$') {
      const m = /^\$([\p{L}_][\p{L}\p{N}_]*)?\$/u.exec(sql.slice(i))
      if (m) {
        const end = sql.indexOf(m[0], i + m[0].length)
        i = end < 0 ? n : end + m[0].length
        out.push({ kind: 'quoted', text: "''" })
      } else {
        i++
        out.push({ kind: 'punct', text: c })
      }
    } else if (isWord(c)) {
      let j = i
      while (j < n && isWord(sql[j] as string)) j++
      out.push({ kind: 'word', text: sql.slice(i, j).toLowerCase() })
      i = j
    } else {
      out.push({ kind: 'punct', text: c })
      i++
    }
  }
  return out
}

/** 词法器已略过注释和空白；剩下的分号只分隔语句，不代表提供了动作。 */
function hasStatement(tokens: readonly SqlToken[]): boolean {
  return tokens.some((token) => token.kind !== 'punct' || token.text !== ';')
}

/** 收缩前的正向 SQL 只做词法检查，不执行计划，也不验证回退能力。 */
function findDestructiveSql(toks: readonly SqlToken[], phase: 'EXPAND' | 'MIGRATE_DUAL_WRITE'): string[] {
  const found = new Set<string>()
  const w = (k: number) => (toks[k]?.kind === 'word' ? toks[k]?.text : undefined)
  let onConflict = false
  for (let k = 0; k < toks.length; k++) {
    const t = w(k)
    if (toks[k]?.kind === 'punct' && toks[k]?.text === ';') onConflict = false
    if (t === 'on' && w(k + 1) === 'conflict') onConflict = true
    if (t === 'drop') found.add('DROP（列 / 表 / 索引 / 架构 / 视图 / 约束）')
    else if (t === 'truncate') found.add('TRUNCATE')
    else if (t === 'rename') found.add('RENAME（列 / 约束 / 表改名）')
    else if (t === 'delete') found.add('DELETE')
    else if (t === 'do') {
      // 双写回填的 ON CONFLICT [冲突目标] DO NOTHING / UPDATE 不是匿名代码块。
      const upsert = phase === 'MIGRATE_DUAL_WRITE' && onConflict && (w(k + 1) === 'nothing' || w(k + 1) === 'update')
      if (!upsert) found.add('DO 块（不可审计）')
      onConflict = false
    } else if (t === 'execute') found.add('EXECUTE 动态 SQL（不可审计）')
    else if (t === 'alter' && w(k + 1) === 'table') {
      for (let j = k + 2; j < toks.length && toks[j]?.text !== ';'; j++) {
        if (w(j) !== 'type') continue
        let m = j - 1
        if (toks[m]?.text === 'data' && toks[m - 1]?.text === 'set') m -= 2
        // m 指向列标识符，其前为 ALTER [COLUMN]
        const colTok = toks[m]
        if (!colTok || colTok.kind === 'punct') continue
        const before = toks[m - 1]?.text === 'column' ? m - 2 : m - 1
        if (toks[before]?.kind === 'word' && toks[before]?.text === 'alter') found.add('原位修改列类型（ALTER ... TYPE）')
      }
    }
  }
  return [...found]
}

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
  if (!Array.isArray(stages) || stages.length < 2) invalidMatrix('canaryPolicy.stagesPercent 至少需要试投和全量两个阶段')
  let previous = 0
  for (const stage of stages) {
    if (typeof stage !== 'number' || !Number.isFinite(stage) || stage <= previous || stage > 100) {
      invalidMatrix('canaryPolicy.stagesPercent 必须在 (0, 100] 内严格递增')
    }
    previous = stage
  }
  if (previous !== 100) invalidMatrix('canaryPolicy.stagesPercent 必须以 100 结束')
  for (const k of ['maxErrorRateBps', 'maxP95LatencyMs'] as const) {
    const limit = cp[k]
    if (typeof limit !== 'number' || !Number.isFinite(limit) || limit < 0 || (k === 'maxErrorRateBps' && limit > 10_000)) {
      invalidMatrix(`canaryPolicy.${k} 非法`)
    }
  }
  if (!Array.isArray(m.environments)) invalidMatrix('缺少 environments')
  const seen = new Set<string>()
  for (const e of m.environments as unknown[]) {
    const env = e as Record<string, unknown> | null
    if (!env || typeof env !== 'object') invalidMatrix('environments 项非法')
    if (typeof env.key !== 'string' || !ENV_KEY_SET.has(env.key)) invalidMatrix('未知环境键')
    if (seen.has(env.key)) invalidMatrix(`环境键重复 ${env.key}`)
    seen.add(env.key)
    if (env.dataPolicy !== 'SYNTHETIC_ONLY' && env.dataPolicy !== 'REAL_TENANT_ISOLATED') invalidMatrix(`${env.key} 的 dataPolicy 未知`)
    if (env.key === 'staging' && env.dataPolicy !== 'SYNTHETIC_ONLY') invalidMatrix('staging 仅允许使用合成数据（SYNTHETIC_ONLY）')
    // 对象入口也要求显式的配置值，不能从原型或 getter 借来同构声明。
    if (env.key === 'staging' && Object.getOwnPropertyDescriptor(env, 'parityWithProduction')?.value !== true) {
      invalidMatrix('staging 必须显式声明与生产同构（parityWithProduction）')
    }
    if (typeof env.allowSandboxAdapters !== 'boolean') invalidMatrix(`${env.key} 缺少 allowSandboxAdapters`)
    if ((env.key === 'staging' || env.key === 'production') && env.allowSandboxAdapters) invalidMatrix(`${env.key} 不得允许沙盒适配器`)
  }
  return raw as EnvironmentMatrixConfig
}

/**
 * 生产构建漏配档位的问题说明；没问题时返回 null（三个应用的启动守卫共用）。
 * NODE_ENV 严格等于 production 且 APP_PROFILE 未设或 trim 后为空时返回问题描述。
 */
export function productionProfileProblem(env: { readonly NODE_ENV?: string; readonly APP_PROFILE?: string } = process.env): string | null {
  if (env.NODE_ENV !== 'production') return null
  if (env.APP_PROFILE !== undefined && env.APP_PROFILE.trim() !== '') return null
  return '生产构建（NODE_ENV=production）必须显式设置 APP_PROFILE（local、staging 或 production）；未设时拒绝启动，免得按本机档位放开登录'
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
  let matrix: EnvironmentMatrixConfig
  try {
    matrix = validateMatrixShape(raw)
  } catch (e) {
    // 启动守卫路径：形状不合法统一按“前置条件不满足”失败关闭（validateMatrixShape 对其他调用方仍抛 invalid_input）
    if (e instanceof AppError && e.code === 'invalid_input') throw new AppError('precondition_failed', e.message)
    throw e
  }
  const spec = matrix.environments.find((e) => e.key === input.envKey)
  // 不回显环境变量原值，避免日志带出配置内容
  if (!spec) throw new AppError('precondition_failed', '未知环境标识（APP_PROFILE 不在环境矩阵内）')
  const mode = input.runtimeEnv.ADAPTER_MODE?.trim() || undefined
  if (mode !== undefined && mode !== 'live' && mode !== 'sandbox') {
    throw new AppError('precondition_failed', 'ADAPTER_MODE 只认 live 或 sandbox')
  }
  if (!spec.allowSandboxAdapters && mode !== 'live') {
    throw new AppError('precondition_failed', `${spec.key} 环境必须显式设置 ADAPTER_MODE=live，禁止沙盒适配器`)
  }
  return spec
}

// 惰性求值：模块顶层求值会在 Next 构建收集页面数据时抛错（FIX-M-J4-BOOT-B 预审 H1）
// 直接取模块目录，避免 Turbopack 把目录 URL 解析成入口 index.ts 并复制为静态资源。
const repoRoot = (): string => resolve(import.meta.dirname, '../../..')

/** 创建 M-J4 四套环境拓扑、真库功能开关、数据库三步变更与金丝雀自动回滚治理服务 */
export function createEnvAndReleaseGovernanceService(opts: {
  readonly db: Db
  readonly readRestoreHistory?: ReadRestoreHistory
}): EnvAndReleaseGovernanceService {
  const { db, readRestoreHistory } = opts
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

  // 仅在本次演练服务实例内互斥。审计未提交时，同一编号不能启动或推进到其他阶段。
  const pendingCanaryAudits = new Set<string>()
  function readCanaryForChange(releaseId: string) {
    if (pendingCanaryAudits.has(releaseId)) throw new AppError('conflict', '该金丝雀发布正在提交审计，请稍后重试')
    return canaries.get(releaseId)
  }

  async function commitCanaryChange(ctx: PlatformCtx, state: CanaryReleaseState, stageIndex: number, writeAudit: (tx: Tx) => Promise<void>) {
    const { releaseId } = state
    pendingCanaryAudits.add(releaseId)
    try {
      // INSERT 返回不代表事务已提交。失败时保留原阶段和计数，允许重试。
      await db.asPlatform(ctx, writeAudit)
      canaries.set(releaseId, { state, stageIndex })
      if (state.status === 'PROMOTED') canaryPromotions += 1
      if (state.status === 'ROLLED_BACK') canaryRollbacks += 1
      return state
    } finally {
      pendingCanaryAudits.delete(releaseId)
    }
  }

  return {
    loadEnvironmentMatrix() {
      const configPath = resolve(repoRoot(), 'infra/environments/environments.json')
      return validateMatrixShape(JSON.parse(readFileSync(configPath, 'utf8')))
    },

    validateEnvironmentBoot(input) {
      const matrix = this.loadEnvironmentMatrix()
      const spec = matrix.environments.find((e) => e.key === input.envKey)
      const violations: string[] = []

      if (!spec) {
        violations.push('未知环境标识')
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

      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.tenantId)) {
        throw new AppError('invalid_input', 'tenantId 必须是合法 uuid')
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
      if (input.steps.length !== DB_CHANGE_PHASES.length) {
        violations.push(`数据库无停机变更计划必须严格分为 3 步（EXPAND -> MIGRATE_DUAL_WRITE -> CONTRACT），实际 ${input.steps.length} 步`)
      } else {
        input.steps.forEach((step, idx) => {
          if (step.phase !== DB_CHANGE_PHASES[idx]) {
            violations.push(`第 ${idx + 1} 步阶段应为 ${DB_CHANGE_PHASES[idx]}，实际为 ${step.phase}`)
          }
        })
      }

      for (const step of input.steps) {
        const forward = lexSql(step.sql)
        if (!hasStatement(forward)) {
          violations.push(`阶段 ${step.phase} 缺少正向执行 SQL`)
        }
        if (!hasStatement(lexSql(step.rollbackSql))) {
          violations.push(`阶段 ${step.phase} 缺少可回退 rollbackSql`)
        }

        if (step.phase === 'EXPAND' || step.phase === 'MIGRATE_DUAL_WRITE') {
          for (const label of findDestructiveSql(forward, step.phase)) violations.push(`${step.phase} 阶段禁止破坏性语句：${label}`)
        }

        if (step.phase === 'MIGRATE_DUAL_WRITE' && !step.dualWriteFlagKey?.trim()) {
          violations.push('MIGRATE_DUAL_WRITE 阶段必须关联双写控制功能开关 dualWriteFlagKey')
        }

        if (step.phase === 'CONTRACT' && step.backupVerified !== true) {
          violations.push('CONTRACT 删旧结构阶段前必须确认快照与数据一致性核验（backupVerified=true）')
        }
      }

      const valid = violations.length === 0
      if (!('targetVersion' in input || 'backupId' in input)) return { valid, violations }
      return { valid, violations, rollbackReady: valid && hasRestoreProof(input, readRestoreHistory) }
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
      if (violations.length === base.violations.length) return base
      return base.rollbackReady === undefined ? { valid: false, violations } : { valid: false, violations, rollbackReady: false }
    },

    async startCanaryRelease(ctx, input) {
      const matrix = this.loadEnvironmentMatrix()
      const releaseId = input.releaseId.trim()
      const existing = readCanaryForChange(releaseId)
      if (existing && existing.state.status === 'CANARY_RUNNING') {
        throw new AppError('conflict', `发布 ${releaseId} 仍在金丝雀进行中，不能重复启动`)
      }
      const firstPercent = matrix.canaryPolicy.stagesPercent[0] ?? 5
      const state: CanaryReleaseState = {
        releaseId,
        previousStableVersion: input.previousStableVersion.trim(),
        candidateVersion: input.candidateVersion.trim(),
        activeVersion: input.candidateVersion.trim(),
        trafficPercent: firstPercent,
        status: 'CANARY_RUNNING',
        isDrill: Boolean(input.isDrill),
      }
      return commitCanaryChange(ctx, state, 0, async (tx) => {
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
    },

    async evaluateCanaryStep(ctx, releaseId, telemetry) {
      const entry = readCanaryForChange(releaseId.trim())
      if (!entry) {
        throw new AppError('not_found', `未找到金丝雀发布记录: ${releaseId}`)
      }
      if (entry.state.status !== 'CANARY_RUNNING') {
        throw new AppError('invalid_state', `发布 ${entry.state.releaseId} 已处于终态 ${entry.state.status}，不再接受评估`)
      }
      // 整包不合法时尚未发生评估；对象内的异常指标仍按下方不健康规则回滚。
      if (telemetry === null || typeof telemetry !== 'object' || Array.isArray(telemetry)) {
        throw new AppError('invalid_input', '金丝雀评估需要非数组的遥测对象')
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
        return commitCanaryChange(ctx, rolledBack, entry.stageIndex, async (tx) => {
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
      if (promoted) {
        return commitCanaryChange(ctx, nextState, nextIndex, async (tx) => {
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

      entry.stageIndex = nextIndex
      entry.state = nextState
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
