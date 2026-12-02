// M-J5 开源组件选用与治理真库服务（0145_j5_oss_tenancy.sql：oss_component / provision_run / ext_tenant_map）
// 覆盖规格：J5-01..05、J5-08..15；全部操作经 @platform/db 角色门禁（asPlatform / asSystem）与 audit_log 留痕。

import { createHash } from 'node:crypto'
import type { PlatformAdapterSuite, TenantSystemLifecycle } from '@platform/adapters'
import { AppError, type DataLevel } from '@platform/core'
import type { Db, PlatformCtx, SystemCtx, Tx } from '@platform/db'
import { classifyLicensePolicy } from './license-policy.ts'
import { loadDefaultSelfHostedSpecs } from './specs.ts'
import type { R1SelfHostedServiceKey } from './types.ts'

export type DbLicenseClass = 'PERMISSIVE' | 'CONDITIONAL' | 'FORBIDDEN'
export type OssComponentKind = 'SYSTEM' | 'LIBRARY'
export type OssComponentStatus = 'CANDIDATE' | 'ADOPTED' | 'REJECTED' | 'RETIRED'
export type OssReleasePhase = 'R1' | 'R2' | 'R3'
export type ProvisionAction = 'PROVISION' | 'SUSPEND' | 'RESUME' | 'DELETE' | 'EXPORT' | 'PURGE' | 'RECONCILE'
export type ProvisionStepStatus = 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED'
export type ExtObjectKind = 'ORGANIZATION' | 'TEAM' | 'PROJECT' | 'CUSTOMER' | 'ACCOUNT' | 'MERCHANT' | 'WEBSITE' | 'TENANT'
export type ExtMappingStatus = 'ACTIVE' | 'SUSPENDED' | 'DELETED'
export type ReconcileResult = 'MATCH' | 'MISMATCH' | 'MISSING'

export interface RegisterComponentDecisionInput {
  readonly key: string
  readonly name: string
  readonly capability: string
  readonly kind: OssComponentKind
  readonly status: OssComponentStatus
  readonly phase?: OssReleasePhase | null
  readonly purpose?: string | null
  readonly repoUrl: string
  readonly licenseSpdx: string
  readonly excludedPaths?: readonly string[]
  readonly stars?: number | null
  readonly starsCheckedOn?: string | null
  readonly lastCommitAt?: Date | null
  readonly tenantModel?: string | null
  readonly decisionReason?: string | null
  readonly version?: string | null
  readonly versionReleasedAt?: Date | null
  readonly imageDigest?: string | null
  readonly pinnedAt?: Date | null
  readonly isPatched?: boolean
  readonly patchRepoUrl?: string | null
  readonly stateful?: boolean | null
  readonly maxDataLevel?: DataLevel | null
  readonly owner?: string | null
  readonly exitPlan?: string | null
}

export interface ProvisionStepSummary {
  readonly system: string
  readonly status: ProvisionStepStatus
  readonly attempts: number
  readonly externalId?: string
  readonly error?: string
}

export interface TenantMappingRecord {
  readonly id: string
  readonly tenantId: string
  readonly system: string
  readonly objectKind: ExtObjectKind
  readonly externalId: string
  readonly status: ExtMappingStatus
  readonly lastRunId: string
  readonly reconcileResult: ReconcileResult | null
}

export interface PgOssGovernanceService {
  seedComponentRegistry(ctx: PlatformCtx): Promise<{ upsertedCount: number; adoptedSystems: readonly string[] }>
  registerComponentDecision(ctx: PlatformCtx, input: RegisterComponentDecisionInput): Promise<{ id: string; licenseClass: DbLicenseClass }>
  recordQuarterlyReview(
    ctx: PlatformCtx,
    input: { componentKey: string; reviewNote: string; reviewedAt?: Date },
  ): Promise<{ key: string; lastReviewedAt: Date }>
  listComponentsDueForReview(
    ctx: PlatformCtx,
    maxAgeDays?: number,
  ): Promise<readonly { key: string; name: string; kind: OssComponentKind; lastReviewedAt: Date | null }[]>
  provisionTenantSystems(
    sysCtx: SystemCtx,
    input: { tenantId: string; requestId: string; requestedBy?: string | null },
  ): Promise<{ completed: boolean; steps: readonly ProvisionStepSummary[] }>
  transitionTenantSystems(
    sysCtx: SystemCtx,
    input: {
      tenantId: string
      requestId: string
      action: 'SUSPEND' | 'RESUME'
      reason?: string | null
      requestedBy?: string | null
    },
  ): Promise<{ completed: boolean; updatedSystems: readonly string[]; failedSystems: readonly string[] }>
  reconcileTenantSystems(
    sysCtx: SystemCtx,
    input: { tenantId: string; requestId: string },
  ): Promise<readonly { system: string; externalId: string; reconcileResult: ReconcileResult; runId: string }[]>
  deleteTenantSystems(
    sysCtx: SystemCtx,
    input: { tenantId: string; requestId: string; reason: string; requestedBy?: string | null },
  ): Promise<{
    completed: boolean
    deletedSystems: readonly { system: string; proofId: string; runId: string }[]
    failedSystems: readonly string[]
  }>
  exportTenantSystems(
    sysCtx: SystemCtx,
    input: { tenantId: string; requestId: string; reason?: string | null; requestedBy?: string | null },
  ): Promise<{
    completed: boolean
    exportedSystems: readonly { system: string; runId: string; artifactRef: string }[]
    failedSystems: readonly string[]
  }>
  listTenantMappings(ctx: PlatformCtx, tenantId: string): Promise<readonly TenantMappingRecord[]>
}

interface ManagedSystemDescriptor {
  readonly dbKey: string
  readonly specKey: R1SelfHostedServiceKey
  readonly name: string
  readonly capability: string
  readonly purpose: string
  readonly repoUrl: string
  readonly stars: number
  readonly objectKind: ExtObjectKind
  readonly maxDataLevel: DataLevel
  readonly owner: string
  readonly tenantModel: string
  readonly exitPlan: string
  readonly selectAdapter: (suite: PlatformAdapterSuite) => TenantSystemLifecycle
}

const FOURTEEN_DAYS_MS = 14 * 24 * 60 * 60 * 1000

const MANAGED_R1_SYSTEMS: readonly ManagedSystemDescriptor[] = [
  {
    dbKey: 'logto',
    specKey: 'logto',
    name: 'Logto',
    capability: '商户与平台统一认证及组织身份（A1/A2）',
    purpose: '提供多租户组织身份映射、邮箱一次性验证码与会话认证',
    repoUrl: 'https://github.com/logto-io/logto',
    stars: 9800,
    objectKind: 'ORGANIZATION',
    maxDataLevel: 'PERSONAL',
    owner: 'identity-platform-owner',
    tenantModel: 'Organization 一对一映射平台 tenant_id，支持按组织停用与清理',
    exitPlan: '回退至 packages/adapters 内建 builtin 会话与 OTP 认证表（session/auth_factor）',
    selectAdapter: (s) => s.auth,
  },
  {
    dbKey: 'litellm',
    specKey: 'litellm',
    name: 'LiteLLM',
    capability: '统一大模型网关与多模型主备路由（H1）',
    purpose: '统一封装模型调用协议、租户虚拟密钥限额与主备自动降级（构建时排除 enterprise 目录）',
    repoUrl: 'https://github.com/BerriAI/litellm',
    stars: 18500,
    objectKind: 'TEAM',
    maxDataLevel: 'PERSONAL',
    owner: 'ai-gateway-owner',
    tenantModel: 'Team 与 Virtual Key 一对一绑定平台 tenant_id，按团队隔离预算与日志',
    exitPlan: '回退至 packages/ai-gateway 进程内 OpenAI 兼容路由与主备切换客户端',
    selectAdapter: (s) => s.modelGateway,
  },
  {
    dbKey: 'lago',
    specKey: 'lago',
    name: 'Lago',
    capability: '计量账本、价目表与按量扣费（A5/I4）',
    purpose: '经独立 HTTP 网络边界提供租户用量事件幂等计量与账单汇总',
    repoUrl: 'https://github.com/getlago/lago',
    stars: 7600,
    objectKind: 'CUSTOMER',
    maxDataLevel: 'INTERNAL',
    owner: 'billing-ledger-owner',
    tenantModel: 'Customer external_id 一对一映射平台 tenant_id，支持幂等事件对账与删除',
    exitPlan: '启用 PostgreSQL 自建计量与账本表（wallet_ledger/price_list/usage_charge）',
    selectAdapter: (s) => s.billing,
  },
  {
    dbKey: 'novu',
    specKey: 'novu',
    name: 'Novu',
    capability: '跨渠道通知编排与投递追踪（A6/D3）',
    purpose: '统一编排站内、邮件与消息渠道通知模板及重投状态',
    repoUrl: 'https://github.com/novuhq/novu',
    stars: 36000,
    objectKind: 'ORGANIZATION',
    maxDataLevel: 'PERSONAL',
    owner: 'messaging-hub-owner',
    tenantModel: 'Organization / Tenant 标识一对一映射平台 tenant_id，按租户清理投递记录',
    exitPlan: '回退至平台薄通知适配层直连邮件/消息适配器与 notification_delivery 表',
    selectAdapter: (s) => s.notification,
  },
  {
    dbKey: 'chatwoot',
    specKey: 'chatwoot',
    name: 'Chatwoot',
    capability: '多渠道买家客服会话与收件箱同步（D2）',
    purpose: '承载买家实时对话与多渠道消息汇聚（构建时排除 enterprise 目录）',
    repoUrl: 'https://github.com/chatwoot/chatwoot',
    stars: 22800,
    objectKind: 'ACCOUNT',
    maxDataLevel: 'PERSONAL',
    owner: 'crm-inbox-owner',
    tenantModel: 'Account 一对一映射平台 tenant_id，支持按账户级联删除全部会话与联系人',
    exitPlan: '回退至平台 PostgreSQL 自建最小收件箱表（conversation/message）',
    selectAdapter: (s) => s.inbox,
  },
  {
    dbKey: 'trigger-dev',
    specKey: 'trigger_dev',
    name: 'Trigger.dev',
    capability: '长时任务持久化工作流编排与审批恢复（H2）',
    purpose: '执行建站流水线、异步翻译、定时巡检与挂起等待人工审批的工作流',
    repoUrl: 'https://github.com/triggerdotdev/trigger.dev',
    stars: 10600,
    objectKind: 'PROJECT',
    maxDataLevel: 'INTERNAL',
    owner: 'workflow-runtime-owner',
    tenantModel: 'Project / Tenant 标签与平台 tenant_id 一对一映射，按租户取消并清理运行记录',
    exitPlan: '回退至基于 PostgreSQL workflow_run/workflow_step 的进程内持久化执行器',
    selectAdapter: (s) => s.workflow,
  },
  {
    dbKey: 'umami',
    specKey: 'umami',
    name: 'Umami',
    capability: '无 Cookie 买家站点隐私统计（G1/G2）',
    purpose: '采集买家站匿名浏览与转化漏斗事件，不落个人身份标识',
    repoUrl: 'https://github.com/umami-software/umami',
    stars: 25400,
    objectKind: 'WEBSITE',
    maxDataLevel: 'PUBLIC',
    owner: 'growth-analytics-owner',
    tenantModel: 'Website 一对一绑定租户站点，支持按 Website 独立清空统计数据',
    exitPlan: '回退至按月分区的 PostgreSQL 自建事件表（analytics_event/analytics_daily）',
    selectAdapter: (s) => s.analytics,
  },
  {
    dbKey: 'langfuse',
    specKey: 'langfuse',
    name: 'Langfuse',
    capability: '提示词版本追踪与脱敏模型调用观测（H3）',
    purpose: '记录脱敏后的模型生成轨迹、延迟成本与离线黄金评测结果',
    repoUrl: 'https://github.com/langfuse/langfuse',
    stars: 8900,
    objectKind: 'PROJECT',
    maxDataLevel: 'INTERNAL',
    owner: 'llm-observability-owner',
    tenantModel: 'Project 一对一映射平台 tenant_id，支持按项目清理全部 Trace',
    exitPlan: '回退至 PostgreSQL 自建调用与评测表（model_call/prompt_version/eval_run）',
    selectAdapter: (s) => s.observability,
  },
  {
    dbKey: 'hyperswitch',
    specKey: 'hyperswitch',
    name: 'Hyperswitch',
    capability: '托管收款路由编排与幂等回调核销（E2/E3/E4）',
    purpose: '编排托管跳付会话与支付通道回调对账，平台严禁接触卡号或持卡人敏感数据',
    repoUrl: 'https://github.com/juspay/hyperswitch',
    stars: 14200,
    objectKind: 'MERCHANT',
    maxDataLevel: 'INTERNAL',
    owner: 'payment-routing-owner',
    tenantModel: 'Merchant Account 一对一映射平台 tenant_id，按商户隔离收款通道凭据',
    exitPlan: '经 PaymentAdapter 直连 PayPal 官方托管结账 API 与 Webhook 验签',
    selectAdapter: (s) => s.payment,
  },
]

const MANAGED_BY_DB_KEY = new Map<string, ManagedSystemDescriptor>(MANAGED_R1_SYSTEMS.map((m) => [m.dbKey, m]))

function toDbLicenseClass(licenseSpdx: string): DbLicenseClass {
  const verdict = classifyLicensePolicy(licenseSpdx)
  if (verdict === 'ALLOWED') return 'PERMISSIVE'
  if (verdict === 'CONDITIONAL_NETWORK_ONLY') return 'CONDITIONAL'
  return 'FORBIDDEN'
}

function extractDigestPart(imageWithDigest: string): string {
  const idx = imageWithDigest.indexOf('@sha256:')
  if (idx === -1) {
    throw new AppError('validation_failed', `镜像引用缺少 @sha256 摘要: ${imageWithDigest}`)
  }
  return imageWithDigest.slice(idx + 1)
}

async function appendPlatformAudit(
  tx: Tx,
  input: {
    tenantId?: string | null
    actorType: 'STAFF' | 'SYSTEM'
    action: string
    targetType: string
    targetId?: string | null
    metadata?: Record<string, unknown>
  },
): Promise<void> {
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, action, target_type, target_id, metadata)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [input.tenantId ?? null, input.actorType, input.action, input.targetType, input.targetId ?? null, input.metadata ? JSON.stringify(input.metadata) : null],
  )
}

async function upsertComponentRow(tx: Tx, input: RegisterComponentDecisionInput): Promise<{ id: string; licenseClass: DbLicenseClass }> {
  const key = input.key.trim()
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(key)) {
    throw new AppError('invalid_input', `组件 key 格式不合法: ${input.key}`)
  }
  const licenseClass = toDbLicenseClass(input.licenseSpdx)

  // J5-02：禁用许可证不得采用
  if (input.status === 'ADOPTED' && licenseClass === 'FORBIDDEN') {
    throw new AppError('forbidden', `组件 ${key} 许可证 ${input.licenseSpdx} 属于禁用类别，严禁设为 ADOPTED`)
  }
  // J5-03：传染性许可证严禁作为嵌入库引入
  if (licenseClass === 'CONDITIONAL' && input.kind === 'LIBRARY') {
    throw new AppError('forbidden', `组件 ${key} 许可证 ${input.licenseSpdx} 为传染性许可，严禁作为嵌入库 LIBRARY 引入`)
  }
  // J5-12：二开补丁必须提供公开或独立补丁仓库
  const isPatched = Boolean(input.isPatched)
  const patchRepoUrl = input.patchRepoUrl?.trim() || null
  if (isPatched && !patchRepoUrl) {
    throw new AppError('validation_failed', `组件 ${key} 标记了源码修改（isPatched），必须提供 patchRepoUrl`)
  }
  // J5-05：版本发布未满 14 天冷静期不得锁定采用
  if (input.versionReleasedAt && input.pinnedAt) {
    if (input.pinnedAt.getTime() - input.versionReleasedAt.getTime() < FOURTEEN_DAYS_MS) {
      throw new AppError('validation_failed', `组件 ${key} 版本发布未满 14 天冷静期，禁止锁定采用`)
    }
  }
  if (input.status === 'ADOPTED' && input.kind === 'SYSTEM' && !input.imageDigest) {
    throw new AppError('validation_failed', `采用的自托管系统 ${key} 必须提供 sha256 镜像摘要`)
  }

  const res = await tx.query<{ id: string; license_class: DbLicenseClass }>(
    `INSERT INTO oss_component (
       key, name, capability, kind, status, phase, purpose, repo_url,
       license_spdx, license_class, excluded_paths, stars, stars_checked_on,
       last_commit_at, tenant_model, decision_reason, version, version_released_at,
       image_digest, pinned_at, is_patched, patch_repo_url, stateful, max_data_level,
       owner, exit_plan
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7, $8,
       $9, $10, $11::text[], $12, $13::date,
       $14::timestamptz, $15, $16, $17, $18::timestamptz,
       $19, $20::timestamptz, $21, $22, $23, $24,
       $25, $26
     )
     ON CONFLICT (key) DO UPDATE SET
       name = EXCLUDED.name,
       capability = EXCLUDED.capability,
       kind = EXCLUDED.kind,
       status = EXCLUDED.status,
       phase = EXCLUDED.phase,
       purpose = EXCLUDED.purpose,
       repo_url = EXCLUDED.repo_url,
       license_spdx = EXCLUDED.license_spdx,
       license_class = EXCLUDED.license_class,
       excluded_paths = EXCLUDED.excluded_paths,
       stars = EXCLUDED.stars,
       stars_checked_on = EXCLUDED.stars_checked_on,
       last_commit_at = EXCLUDED.last_commit_at,
       tenant_model = EXCLUDED.tenant_model,
       decision_reason = EXCLUDED.decision_reason,
       version = EXCLUDED.version,
       version_released_at = EXCLUDED.version_released_at,
       image_digest = EXCLUDED.image_digest,
       pinned_at = EXCLUDED.pinned_at,
       is_patched = EXCLUDED.is_patched,
       patch_repo_url = EXCLUDED.patch_repo_url,
       stateful = EXCLUDED.stateful,
       max_data_level = EXCLUDED.max_data_level,
       owner = EXCLUDED.owner,
       exit_plan = EXCLUDED.exit_plan
     RETURNING id, license_class`,
    [
      key,
      input.name.trim(),
      input.capability.trim(),
      input.kind,
      input.status,
      input.phase ?? null,
      input.purpose ?? null,
      input.repoUrl.trim(),
      input.licenseSpdx.trim(),
      licenseClass,
      input.excludedPaths ? [...input.excludedPaths] : [],
      input.stars ?? null,
      input.starsCheckedOn ?? null,
      input.lastCommitAt ? input.lastCommitAt.toISOString() : null,
      input.tenantModel ?? null,
      input.decisionReason ?? null,
      input.version ?? null,
      input.versionReleasedAt ? input.versionReleasedAt.toISOString() : null,
      input.imageDigest ?? null,
      input.pinnedAt ? input.pinnedAt.toISOString() : null,
      isPatched,
      patchRepoUrl,
      input.stateful ?? null,
      input.maxDataLevel ?? null,
      input.owner ?? null,
      input.exitPlan ?? null,
    ],
  )

  const row = res.rows[0]
  if (!row) {
    throw new AppError('precondition_failed', `写入 oss_component 失败: ${key}`)
  }
  return { id: row.id, licenseClass: row.license_class }
}

interface RunRow {
  readonly id: string
  readonly status: ProvisionStepStatus
  readonly attempts: number
  readonly idempotency_key: string
  readonly external_ref: string | null
  readonly last_error: string | null
  readonly result: Record<string, unknown> | null
}

/** J5-08：同一个 requestId 只属于一个租户、一个动作；归属不符在调用任何适配器之前就拒绝 */
async function assertRequestOwnership(tx: Tx, requestId: string, tenantId: string, action: ProvisionAction): Promise<void> {
  const res = await tx.query<{ tenant_id: string; action: ProvisionAction }>(`SELECT DISTINCT tenant_id, action FROM provision_run WHERE request_id = $1`, [
    requestId,
  ])
  for (const row of res.rows) {
    if (String(row.tenant_id).toLowerCase() !== tenantId.toLowerCase() || row.action !== action) {
      throw new AppError('conflict', `编排请求 ${requestId} 已用于别的租户或别的动作，不能复用`)
    }
  }
}

async function findRun(tx: Tx, requestId: string, tenantId: string, action: ProvisionAction, system: string): Promise<RunRow | undefined> {
  const res = await tx.query<RunRow>(
    `SELECT id, status, attempts, idempotency_key, external_ref, last_error, result
       FROM provision_run
      WHERE request_id = $1 AND tenant_id = $2 AND action = $3 AND system = $4`,
    [requestId, tenantId, action, system],
  )
  return res.rows[0]
}

/** 取已有的一步（失败的沿用同一行与幂等键），没有就新建；返回执行中的这一步 */
async function beginRun(
  tx: Tx,
  existing: RunRow | undefined,
  input: { tenantId: string; requestId: string; action: ProvisionAction; system: string; idemKey: string; requestedBy?: string | null; reason?: string | null },
): Promise<{ runId: string; idemKey: string; attempts: number }> {
  let runId: string
  let idemKey: string
  if (existing) {
    runId = existing.id
    idemKey = existing.idempotency_key
  } else {
    idemKey = input.idemKey
    const ins = await tx.query<{ id: string }>(
      `INSERT INTO provision_run (tenant_id, request_id, action, system, idempotency_key, requested_by, reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id`,
      [input.tenantId, input.requestId, input.action, input.system, idemKey, input.requestedBy ?? null, input.reason ?? null],
    )
    runId = ins.rows[0]?.id ?? ''
  }
  const running = await tx.query<{ attempts: number }>(`UPDATE provision_run SET status = 'RUNNING' WHERE id = $1 RETURNING attempts`, [runId])
  return { runId, idemKey, attempts: running.rows[0]?.attempts ?? 1 }
}

async function markRunFailed(tx: Tx, runId: string, err: unknown): Promise<string> {
  const errMsg = (err instanceof Error ? err.message : String(err)).trim() || '未知错误'
  await tx.query(`UPDATE provision_run SET status = 'FAILED', last_error = $2 WHERE id = $1`, [runId, errMsg])
  return errMsg
}

function sha256Hex(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

/** 读外部系统当前给出的本租户编号：适配器有 lookupExternalId 就用它；否则对在用映射以原幂等键回读 provisionTenant（幂等、无副作用） */
async function readCurrentExternalId(
  tx: Tx,
  adapter: TenantSystemLifecycle,
  tenantId: string,
  system: string,
  mapStatus: ExtMappingStatus,
): Promise<string | null> {
  const lookup = (adapter as { lookupExternalId?: (tenantId: string) => Promise<string | null> }).lookupExternalId
  if (typeof lookup === 'function') {
    return (await lookup.call(adapter, tenantId)) ?? null
  }
  if (mapStatus !== 'ACTIVE') return null
  const key = await tx.query<{ idempotency_key: string }>(
    `SELECT idempotency_key FROM provision_run
      WHERE tenant_id = $1 AND system = $2 AND action = 'PROVISION' AND status = 'SUCCEEDED'
      ORDER BY created_at DESC LIMIT 1`,
    [tenantId, system],
  )
  const idemKey = key.rows[0]?.idempotency_key
  if (!idemKey) return null
  return (await adapter.provisionTenant(tenantId, idemKey)).externalOrgId
}

/** 创建基于 PostgreSQL 真库（0145_j5_oss_tenancy.sql）的 J5 开源组件治理与跨系统租户编排服务 */
export function createPgOssGovernanceService(opts: { db: Db; suite: PlatformAdapterSuite }): PgOssGovernanceService {
  const { db, suite } = opts

  return {
    async seedComponentRegistry(ctx) {
      const specs = loadDefaultSelfHostedSpecs()
      const specByKey = new Map(specs.map((s) => [s.key, s]))
      // 锁定时间取固定的台账基线；发布时间 = 锁定时间 − 清单里的 releaseAgeDays（逐系统不同，不写死）
      const pinnedAt = new Date('2026-07-01T00:00:00.000Z')
      const releasedAtOf = (ageDays: number): Date => new Date(pinnedAt.getTime() - ageDays * 86_400_000)
      const libReleasedAt = new Date('2026-06-01T00:00:00.000Z')

      return db.asPlatform(ctx, async (tx) => {
        const adoptedSystems: string[] = []
        let upsertedCount = 0

        for (const desc of MANAGED_R1_SYSTEMS) {
          const spec = specByKey.get(desc.specKey)
          if (!spec) {
            throw new AppError('precondition_failed', `selfhosted-stack.json 缺少系统定义: ${desc.specKey}`)
          }
          await upsertComponentRow(tx, {
            key: desc.dbKey,
            name: desc.name,
            capability: desc.capability,
            kind: 'SYSTEM',
            status: 'ADOPTED',
            phase: 'R1',
            purpose: desc.purpose,
            repoUrl: desc.repoUrl,
            licenseSpdx: spec.licenseSpdx,
            excludedPaths: spec.excludedProprietaryPaths,
            stars: desc.stars,
            starsCheckedOn: '2026-10-15',
            lastCommitAt: new Date('2026-10-10T00:00:00.000Z'),
            tenantModel: desc.tenantModel,
            decisionReason: '满足 J5-15 成熟开源优先、租户隔离映射清晰且具备完整进程内/自建表退出预案',
            version: spec.upstreamVersion,
            versionReleasedAt: releasedAtOf(spec.releaseAgeDays),
            imageDigest: extractDigestPart(spec.imageWithDigest),
            pinnedAt,
            isPatched: false,
            stateful: true,
            maxDataLevel: desc.maxDataLevel,
            owner: desc.owner,
            exitPlan: desc.exitPlan,
          })
          adoptedSystems.push(desc.dbKey)
          upsertedCount += 1
        }

        // 嵌入库代表：Puck（MIT，ADOPTED LIBRARY）
        await upsertComponentRow(tx, {
          key: 'puck',
          name: 'Puck',
          capability: '可视化区块页面编辑器（B5）',
          kind: 'LIBRARY',
          status: 'ADOPTED',
          phase: 'R1',
          purpose: '商户后台 SiteSpec 页面区块可视化编辑与属性装配',
          repoUrl: 'https://github.com/measuredco/puck',
          licenseSpdx: 'MIT',
          stars: 6200,
          starsCheckedOn: '2026-10-15',
          tenantModel: '纯前端无状态嵌入库，数据经 SiteSpec JSON 归属各租户',
          decisionReason: 'MIT 宽松许可，React 组件契约与 SiteSpec V1.3 无缝贴合',
          version: '0.18.2',
          versionReleasedAt: libReleasedAt,
          pinnedAt,
          isPatched: false,
          stateful: false,
          maxDataLevel: 'PUBLIC',
          owner: 'editor-frontend-owner',
          exitPlan: '回退至内置结构化区块表单编辑器，SiteSpec 数据零迁移',
        })
        upsertedCount += 1

        // 选型被拒代表：Dify（商业多租户限制，FORBIDDEN + REJECTED）
        await upsertComponentRow(tx, {
          key: 'dify',
          name: 'Dify',
          capability: 'AI 工作流与知识库编排（H1/H2 选型对比）',
          kind: 'SYSTEM',
          status: 'REJECTED',
          phase: 'R1',
          repoUrl: 'https://github.com/langgenius/dify',
          licenseSpdx: 'Apache-2.0 WITH no-multi-tenant-commercial-hosting',
          stars: 55000,
          starsCheckedOn: '2026-10-15',
          tenantModel: '开源版附加多租户对外托管商业授权限制',
          decisionReason: '附加条款限制多租户 SaaS 商业托管，触发 J5-02 禁用许可红线，改用 LiteLLM + Trigger.dev + 自研检索',
        })
        upsertedCount += 1

        // R3 分期候选代表：Postiz（CANDIDATE + R3）
        await upsertComponentRow(tx, {
          key: 'postiz',
          name: 'Postiz',
          capability: '多平台社媒排期与自动发布（F1/F2）',
          kind: 'SYSTEM',
          status: 'CANDIDATE',
          phase: 'R3',
          purpose: 'R3 阶段评估替换商用社媒聚合 API 的自托管备选组件',
          repoUrl: 'https://github.com/gitroomhq/postiz-app',
          licenseSpdx: 'Apache-2.0',
          stars: 14000,
          starsCheckedOn: '2026-10-15',
          tenantModel: 'Workspace 级隔离，待 R3 验证多租户配额与 OAuth 凭据隔离边界',
        })
        upsertedCount += 1

        await appendPlatformAudit(tx, {
          actorType: 'STAFF',
          action: 'j5.catalog.seeded',
          targetType: 'oss_component',
          metadata: { upsertedCount, adoptedSystemCount: adoptedSystems.length },
        })

        return { upsertedCount, adoptedSystems }
      })
    },

    async registerComponentDecision(ctx, input) {
      return db.asPlatform(ctx, async (tx) => {
        const result = await upsertComponentRow(tx, input)
        await appendPlatformAudit(tx, {
          actorType: 'STAFF',
          action: 'j5.component.decided',
          targetType: 'oss_component',
          targetId: result.id,
          metadata: { key: input.key, status: input.status, licenseClass: result.licenseClass },
        })
        return result
      })
    },

    async recordQuarterlyReview(ctx, input) {
      const note = input.reviewNote.trim()
      if (!note) {
        throw new AppError('invalid_input', '季度复查结论 reviewNote 不能为空')
      }
      const reviewedAt = input.reviewedAt ?? new Date()

      return db.asPlatform(ctx, async (tx) => {
        const res = await tx.query<{ id: string; key: string; last_reviewed_at: Date | string }>(
          `UPDATE oss_component
              SET last_reviewed_at = $2::timestamptz,
                  review_note = $3
            WHERE key = $1
            RETURNING id, key, last_reviewed_at`,
          [input.componentKey, reviewedAt.toISOString(), note],
        )
        const row = res.rows[0]
        if (!row) {
          throw new AppError('not_found', `未找到开源组件: ${input.componentKey}`)
        }
        await appendPlatformAudit(tx, {
          actorType: 'STAFF',
          action: 'j5.component.reviewed',
          targetType: 'oss_component',
          targetId: row.id,
          metadata: { key: row.key, reviewedAtIso: reviewedAt.toISOString() },
        })
        return {
          key: row.key,
          lastReviewedAt: row.last_reviewed_at instanceof Date ? row.last_reviewed_at : new Date(row.last_reviewed_at),
        }
      })
    },

    async listComponentsDueForReview(ctx, maxAgeDays = 90) {
      const days = Math.max(1, Math.trunc(maxAgeDays))
      return db.asPlatform(ctx, async (tx) => {
        const res = await tx.query<{
          key: string
          name: string
          kind: OssComponentKind
          last_reviewed_at: Date | string | null
        }>(
          `SELECT key, name, kind, last_reviewed_at
             FROM oss_component
            WHERE status = 'ADOPTED'
              AND (last_reviewed_at IS NULL OR last_reviewed_at <= now() - make_interval(days => $1))
            ORDER BY last_reviewed_at NULLS FIRST, key ASC`,
          [days],
        )
        return res.rows.map((r) => ({
          key: r.key,
          name: r.name,
          kind: r.kind,
          lastReviewedAt: r.last_reviewed_at ? (r.last_reviewed_at instanceof Date ? r.last_reviewed_at : new Date(r.last_reviewed_at)) : null,
        }))
      })
    },

    async provisionTenantSystems(sysCtx, input) {
      const scopedSysCtx: SystemCtx = { ...sysCtx, tenantId: input.tenantId }
      return db.asSystem(scopedSysCtx, async (tx) => {
        await assertRequestOwnership(tx, input.requestId, input.tenantId, 'PROVISION')
        const compRes = await tx.query<{ key: string }>(`SELECT key FROM oss_component WHERE kind = 'SYSTEM' AND status = 'ADOPTED' ORDER BY key ASC`)
        const targetKeys = compRes.rows.map((r) => r.key).filter((k) => MANAGED_BY_DB_KEY.has(k))
        const steps: ProvisionStepSummary[] = []

        for (const sysKey of targetKeys) {
          const descriptor = MANAGED_BY_DB_KEY.get(sysKey)
          if (!descriptor) continue

          const existing = await findRun(tx, input.requestId, input.tenantId, 'PROVISION', sysKey)
          if (existing?.status === 'SUCCEEDED') {
            steps.push({ system: sysKey, status: 'SUCCEEDED', attempts: existing.attempts, externalId: existing.external_ref ?? undefined })
            continue
          }
          const { runId, idemKey, attempts } = await beginRun(tx, existing, {
            tenantId: input.tenantId,
            requestId: input.requestId,
            action: 'PROVISION',
            system: sysKey,
            idemKey: `prov:${input.tenantId}:${input.requestId}:${sysKey}`,
            requestedBy: input.requestedBy,
          })
          const adapter = descriptor.selectAdapter(suite)

          try {
            const provisioned = await adapter.provisionTenant(input.tenantId, idemKey)
            await tx.query(`SAVEPOINT prov_step`)
            try {
              await tx.query(`UPDATE provision_run SET status = 'SUCCEEDED', external_ref = $2, last_error = NULL WHERE id = $1`, [
                runId,
                provisioned.externalOrgId,
              ])
              await tx.query(
                `INSERT INTO ext_tenant_map (tenant_id, system, object_kind, external_id, status, last_run_id)
                 VALUES ($1, $2, $3, $4, 'ACTIVE', $5)
                 ON CONFLICT (tenant_id, system, object_kind) WHERE status <> 'DELETED'
                 DO NOTHING`,
                [input.tenantId, sysKey, descriptor.objectKind, provisioned.externalOrgId, runId],
              )
              await tx.query(`RELEASE SAVEPOINT prov_step`)
            } catch (dbErr) {
              await tx.query(`ROLLBACK TO SAVEPOINT prov_step`)
              await tx.query(`RELEASE SAVEPOINT prov_step`)
              throw dbErr
            }
            steps.push({ system: sysKey, status: 'SUCCEEDED', attempts, externalId: provisioned.externalOrgId })
          } catch (err) {
            const errMsg = await markRunFailed(tx, runId, err)
            steps.push({ system: sysKey, status: 'FAILED', attempts, error: errMsg })
          }
        }

        const completed = steps.length > 0 && steps.every((s) => s.status === 'SUCCEEDED')
        if (completed) {
          await appendPlatformAudit(tx, {
            tenantId: input.tenantId,
            actorType: 'SYSTEM',
            action: 'j5.tenant.provisioned',
            targetType: 'tenant',
            targetId: input.tenantId,
            metadata: { requestId: input.requestId, systemCount: steps.length },
          })
        }

        return { completed, steps }
      })
    },

    async transitionTenantSystems(sysCtx, input) {
      if (input.action === 'SUSPEND' && !input.reason?.trim()) {
        throw new AppError('invalid_input', '停用外部系统（SUSPEND）必须提供 reason')
      }
      const scopedSysCtx: SystemCtx = { ...sysCtx, tenantId: input.tenantId }
      const targetStatus: ExtMappingStatus = input.action === 'SUSPEND' ? 'SUSPENDED' : 'ACTIVE'

      return db.asSystem(scopedSysCtx, async (tx) => {
        await assertRequestOwnership(tx, input.requestId, input.tenantId, input.action)
        const mapsRes = await tx.query<{
          id: string
          system: string
          external_id: string
          status: ExtMappingStatus
          comp_status: OssComponentStatus
        }>(
          `SELECT m.id, m.system, m.external_id, m.status, c.status AS comp_status
             FROM ext_tenant_map m
             JOIN oss_component c ON c.key = m.system
            WHERE m.tenant_id = $1
              AND m.status <> 'DELETED'
            ORDER BY m.system ASC`,
          [input.tenantId],
        )

        const updatedSystems: string[] = []
        const failedSystems: string[] = []

        for (const mapRow of mapsRes.rows) {
          if (input.action === 'RESUME' && mapRow.comp_status !== 'ADOPTED') {
            continue
          }
          const descriptor = MANAGED_BY_DB_KEY.get(mapRow.system)
          if (!descriptor) continue

          const existingRun = await findRun(tx, input.requestId, input.tenantId, input.action, mapRow.system)
          if (existingRun?.status === 'SUCCEEDED') {
            updatedSystems.push(mapRow.system)
            continue
          }
          const { runId, idemKey } = await beginRun(tx, existingRun, {
            tenantId: input.tenantId,
            requestId: input.requestId,
            action: input.action,
            system: mapRow.system,
            idemKey: `${input.action.toLowerCase()}:${input.tenantId}:${input.requestId}:${mapRow.system}`,
            requestedBy: input.requestedBy,
            reason: input.reason?.trim() ?? null,
          })
          const adapter = descriptor.selectAdapter(suite)

          try {
            if (input.action === 'SUSPEND') {
              await adapter.suspendTenant(input.tenantId)
            } else {
              await adapter.provisionTenant(input.tenantId, idemKey)
            }
            await tx.query(`UPDATE provision_run SET status = 'SUCCEEDED', external_ref = $2, last_error = NULL WHERE id = $1`, [runId, mapRow.external_id])
            if (mapRow.status !== targetStatus) {
              await tx.query(`UPDATE ext_tenant_map SET status = $2, last_run_id = $3 WHERE id = $1`, [mapRow.id, targetStatus, runId])
            }
            updatedSystems.push(mapRow.system)
          } catch (err) {
            await markRunFailed(tx, runId, err)
            failedSystems.push(mapRow.system)
          }
        }

        const completed = failedSystems.length === 0
        if (completed && updatedSystems.length > 0) {
          await appendPlatformAudit(tx, {
            tenantId: input.tenantId,
            actorType: 'SYSTEM',
            action: input.action === 'SUSPEND' ? 'j5.tenant.suspended' : 'j5.tenant.resumed',
            targetType: 'tenant',
            targetId: input.tenantId,
            metadata: { requestId: input.requestId, systemCount: updatedSystems.length },
          })
        }

        return { completed, updatedSystems, failedSystems }
      })
    },

    async reconcileTenantSystems(sysCtx, input) {
      const scopedSysCtx: SystemCtx = { ...sysCtx, tenantId: input.tenantId }
      return db.asSystem(scopedSysCtx, async (tx) => {
        await assertRequestOwnership(tx, input.requestId, input.tenantId, 'RECONCILE')
        const mapsRes = await tx.query<{ id: string; system: string; external_id: string; status: ExtMappingStatus }>(
          `SELECT id, system, external_id, status
             FROM ext_tenant_map
            WHERE tenant_id = $1
              AND status <> 'DELETED'
            ORDER BY system ASC`,
          [input.tenantId],
        )

        const results: { system: string; externalId: string; reconcileResult: ReconcileResult; runId: string }[] = []
        let freshCount = 0
        let failedCount = 0

        for (const mapRow of mapsRes.rows) {
          const descriptor = MANAGED_BY_DB_KEY.get(mapRow.system)
          if (!descriptor) continue

          const existing = await findRun(tx, input.requestId, input.tenantId, 'RECONCILE', mapRow.system)
          if (existing?.status === 'SUCCEEDED') {
            const stored = existing.result?.reconcileResult
            results.push({
              system: mapRow.system,
              externalId: existing.external_ref ?? mapRow.external_id,
              reconcileResult: stored === 'MISMATCH' || stored === 'MISSING' ? stored : 'MATCH',
              runId: existing.id,
            })
            continue
          }
          const { runId } = await beginRun(tx, existing, {
            tenantId: input.tenantId,
            requestId: input.requestId,
            action: 'RECONCILE',
            system: mapRow.system,
            idemKey: `recn:${input.tenantId}:${input.requestId}:${mapRow.system}`,
          })
          const adapter = descriptor.selectAdapter(suite)

          try {
            const exists = await Promise.resolve(adapter.hasAnyTenantData(input.tenantId))
            let reconcileResult: ReconcileResult = 'MISSING'
            let currentExternalId: string | null = null
            if (exists) {
              currentExternalId = await readCurrentExternalId(tx, adapter, input.tenantId, mapRow.system, mapRow.status)
              reconcileResult = currentExternalId !== null && currentExternalId !== mapRow.external_id ? 'MISMATCH' : 'MATCH'
            }

            await tx.query(`SAVEPOINT recon_step`)
            try {
              await tx.query(`UPDATE provision_run SET status = 'SUCCEEDED', external_ref = $2, last_error = NULL, result = $3::jsonb WHERE id = $1`, [
                runId,
                mapRow.external_id,
                JSON.stringify({ reconcileResult, observedExternalId: currentExternalId }),
              ])
              // 0145 触发器规定：对账更新与状态变化严格分开，只改 last_run_id、reconciled_at、reconcile_result
              await tx.query(`UPDATE ext_tenant_map SET last_run_id = $2, reconciled_at = now(), reconcile_result = $3 WHERE id = $1`, [
                mapRow.id,
                runId,
                reconcileResult,
              ])
              await tx.query(`RELEASE SAVEPOINT recon_step`)
            } catch (dbErr) {
              await tx.query(`ROLLBACK TO SAVEPOINT recon_step`)
              await tx.query(`RELEASE SAVEPOINT recon_step`)
              throw dbErr
            }
            freshCount += 1
            results.push({ system: mapRow.system, externalId: mapRow.external_id, reconcileResult, runId })
          } catch (err) {
            await markRunFailed(tx, runId, err)
            failedCount += 1
          }
        }

        if (freshCount > 0) {
          await appendPlatformAudit(tx, {
            tenantId: input.tenantId,
            actorType: 'SYSTEM',
            action: 'j5.tenant.reconciled',
            targetType: 'tenant',
            targetId: input.tenantId,
            metadata: {
              requestId: input.requestId,
              checkedCount: results.length,
              failedCount,
              missingCount: results.filter((r) => r.reconcileResult === 'MISSING').length,
              mismatchCount: results.filter((r) => r.reconcileResult === 'MISMATCH').length,
            },
          })
        }

        return results
      })
    },

    async deleteTenantSystems(sysCtx, input) {
      const reason = input.reason.trim()
      if (!reason) {
        throw new AppError('invalid_input', '级联清理外部系统数据（DELETE）必须提供 reason')
      }
      const scopedSysCtx: SystemCtx = { ...sysCtx, tenantId: input.tenantId }

      return db.asSystem(scopedSysCtx, async (tx) => {
        await assertRequestOwnership(tx, input.requestId, input.tenantId, 'DELETE')
        const compRes = await tx.query<{ key: string }>(`SELECT key FROM oss_component WHERE kind = 'SYSTEM' AND status IN ('ADOPTED', 'RETIRED')`)
        const known = new Set(compRes.rows.map((r) => r.key))

        const deletedSystems: { system: string; proofId: string; runId: string }[] = []
        const failedSystems: string[] = []
        let freshCount = 0

        // J5-09：不论有没有映射，9 个 R1 系统都逐个清理并复核“已查不到该租户的数据”，才算完成
        for (const descriptor of MANAGED_R1_SYSTEMS) {
          const sys = descriptor.dbKey
          if (!known.has(sys)) {
            failedSystems.push(sys)
            continue
          }
          const existing = await findRun(tx, input.requestId, input.tenantId, 'DELETE', sys)
          if (existing?.status === 'SUCCEEDED') {
            deletedSystems.push({ system: sys, proofId: existing.external_ref ?? `proof-${sys}`, runId: existing.id })
            continue
          }
          const { runId } = await beginRun(tx, existing, {
            tenantId: input.tenantId,
            requestId: input.requestId,
            action: 'DELETE',
            system: sys,
            idemKey: `del:${input.tenantId}:${input.requestId}:${sys}`,
            requestedBy: input.requestedBy,
            reason,
          })
          const adapter = descriptor.selectAdapter(suite)

          try {
            const purged = await adapter.purgeTenantData(input.tenantId)
            if (await Promise.resolve(adapter.hasAnyTenantData(input.tenantId))) {
              throw new Error(`清理后复核发现 ${sys} 里仍有该租户的数据`)
            }
            await tx.query(`SAVEPOINT del_step`)
            try {
              await tx.query(`UPDATE provision_run SET status = 'SUCCEEDED', external_ref = $2, result = $3::jsonb, last_error = NULL WHERE id = $1`, [
                runId,
                purged.proofId,
                JSON.stringify({ deletedCount: purged.deletedCount, proofId: purged.proofId, verifiedEmpty: true }),
              ])
              await tx.query(`UPDATE ext_tenant_map SET status = 'DELETED', last_run_id = $3 WHERE tenant_id = $1 AND system = $2 AND status <> 'DELETED'`, [
                input.tenantId,
                sys,
                runId,
              ])
              await tx.query(`RELEASE SAVEPOINT del_step`)
            } catch (dbErr) {
              await tx.query(`ROLLBACK TO SAVEPOINT del_step`)
              await tx.query(`RELEASE SAVEPOINT del_step`)
              throw dbErr
            }
            freshCount += 1
            deletedSystems.push({ system: sys, proofId: purged.proofId, runId })
          } catch (err) {
            await markRunFailed(tx, runId, err)
            failedSystems.push(sys)
          }
        }

        const completed = failedSystems.length === 0
        if (completed && freshCount > 0) {
          await appendPlatformAudit(tx, {
            tenantId: input.tenantId,
            actorType: 'SYSTEM',
            action: 'j5.tenant.deleted',
            targetType: 'tenant',
            targetId: input.tenantId,
            metadata: { requestId: input.requestId, deletedCount: deletedSystems.length },
          })
        }

        return { completed, deletedSystems, failedSystems }
      })
    },

    async exportTenantSystems(sysCtx, input) {
      const scopedSysCtx: SystemCtx = { ...sysCtx, tenantId: input.tenantId }
      return db.asSystem(scopedSysCtx, async (tx) => {
        await assertRequestOwnership(tx, input.requestId, input.tenantId, 'EXPORT')
        const compRes = await tx.query<{ key: string }>(`SELECT key FROM oss_component WHERE kind = 'SYSTEM' AND status IN ('ADOPTED', 'RETIRED')`)
        const known = new Set(compRes.rows.map((r) => r.key))

        const exportedSystems: { system: string; runId: string; artifactRef: string }[] = []
        const failedSystems: string[] = []
        let freshCount = 0

        for (const descriptor of MANAGED_R1_SYSTEMS) {
          const sys = descriptor.dbKey
          if (!known.has(sys)) {
            failedSystems.push(sys)
            continue
          }
          const existing = await findRun(tx, input.requestId, input.tenantId, 'EXPORT', sys)
          if (existing?.status === 'SUCCEEDED') {
            exportedSystems.push({ system: sys, runId: existing.id, artifactRef: existing.external_ref ?? '' })
            continue
          }
          const { runId } = await beginRun(tx, existing, {
            tenantId: input.tenantId,
            requestId: input.requestId,
            action: 'EXPORT',
            system: sys,
            idemKey: `exp:${input.tenantId}:${input.requestId}:${sys}`,
            requestedBy: input.requestedBy,
            reason: input.reason?.trim() || null,
          })
          const adapter = descriptor.selectAdapter(suite)

          try {
            if (typeof adapter.exportTenantData !== 'function') {
              throw new Error(`${sys} 的适配器未实现 exportTenantData`)
            }
            const exported = await adapter.exportTenantData(input.tenantId)
            const digest = sha256Hex(JSON.stringify(exported.records))
            // 导出物只存对象键与哈希，不把租户数据写进编排记录
            const artifactRef = `export/${input.tenantId}/${input.requestId}/${sys}-${digest.slice(0, 16)}`
            await tx.query(`UPDATE provision_run SET status = 'SUCCEEDED', external_ref = $2, result = $3::jsonb, last_error = NULL WHERE id = $1`, [
              runId,
              artifactRef,
              JSON.stringify({ recordCount: exported.records.length, sha256: digest }),
            ])
            freshCount += 1
            exportedSystems.push({ system: sys, runId, artifactRef })
          } catch (err) {
            await markRunFailed(tx, runId, err)
            failedSystems.push(sys)
          }
        }

        const completed = failedSystems.length === 0
        if (completed && freshCount > 0) {
          await appendPlatformAudit(tx, {
            tenantId: input.tenantId,
            actorType: 'SYSTEM',
            action: 'j5.tenant.exported',
            targetType: 'tenant',
            targetId: input.tenantId,
            metadata: { requestId: input.requestId, systemCount: exportedSystems.length },
          })
        }

        return { completed, exportedSystems, failedSystems }
      })
    },

    async listTenantMappings(ctx, tenantId) {
      return db.asPlatform({ ...ctx, tenantId }, async (tx) => {
        const res = await tx.query<{
          id: string
          tenant_id: string
          system: string
          object_kind: ExtObjectKind
          external_id: string
          status: ExtMappingStatus
          last_run_id: string
          reconcile_result: ReconcileResult | null
        }>(
          `SELECT id, tenant_id, system, object_kind, external_id, status, last_run_id, reconcile_result
             FROM ext_tenant_map
            WHERE tenant_id = $1
            ORDER BY system ASC`,
          [tenantId],
        )
        return res.rows.map((r) => ({
          id: r.id,
          tenantId: r.tenant_id,
          system: r.system,
          objectKind: r.object_kind,
          externalId: r.external_id,
          status: r.status,
          lastRunId: r.last_run_id,
          reconcileResult: r.reconcile_result,
        }))
      })
    },
  }
}
