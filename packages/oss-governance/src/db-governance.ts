// M-J5 开源组件选用与治理真库服务（0145_j5_oss_tenancy.sql：oss_component / provision_run / ext_tenant_map）
// 覆盖规格：J5-01..05、J5-08..15；全部操作经 @platform/db 角色门禁（asPlatform / asSystem）与 audit_log 留痕。

import type { PlatformAdapterSuite, TenantDataLifecycle } from '@platform/adapters'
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

export interface TenantExportSystemResult {
  readonly system: string
  readonly exportId: string
  readonly sha256: string
  readonly exportedCount: number
  readonly runId: string
  /** 本次真实调用适配器时为导出的记录；从台账回放已完成步骤时为 null（台账不存租户数据） */
  readonly records: readonly unknown[] | null
}

export interface TenantExportReport {
  readonly completed: boolean
  readonly exportedSystems: readonly TenantExportSystemResult[]
  readonly failedSystems: readonly string[]
}

export interface TenantPurgeSystemResult {
  readonly system: string
  readonly purgedCount: number
  readonly proofId: string
  readonly runId: string
  /** 本次清理使用的截止时间（ISO，取自数据库时间）；重放时为首次记录值 */
  readonly cutoff: string
}

export interface TenantPurgeReport {
  readonly completed: boolean
  readonly purgedSystems: readonly TenantPurgeSystemResult[]
  /** 没有保留期限策略的系统：不调适配器、不写台账 */
  readonly skippedSystems: readonly string[]
  readonly failedSystems: readonly string[]
}

/** J5-09 保留期限（共用规范 §5.5）：按受管系统 db key；null 表示该系统没有到期清理的带时间业务记录 */
export const J5_RETENTION_POLICY: Readonly<
  Record<string, { readonly months: number; readonly dataClass: string } | { readonly days: number; readonly dataClass: string } | null>
> = Object.freeze({
  chatwoot: { days: 90, dataClass: '聊天记录' },
  hyperswitch: null,
  lago: null,
  langfuse: { months: 13, dataClass: '模型调用记录' },
  litellm: { months: 13, dataClass: '模型调用记录' },
  logto: null,
  novu: null,
  'trigger-dev': null,
  umami: { months: 13, dataClass: '统计明细（13 个月）' },
})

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
  /** J5-09 导出：逐个系统导出并留记录；台账只存数量、exportId、sha256，不存租户数据；任一系统失败则 completed=false */
  exportTenantSystems(
    sysCtx: SystemCtx,
    input: { tenantId: string; requestId: string; requestedBy?: string | null; reason?: string | null },
  ): Promise<TenantExportReport>
  /** J5-09 保留期到期清理：逐个有保留期的系统按数据库时间算截止并清理，留记录；任一系统失败则 completed=false */
  purgeExpiredTenantSystems(sysCtx: SystemCtx, input: { tenantId: string; requestId: string; requestedBy?: string | null }): Promise<TenantPurgeReport>
  deleteTenantSystems(
    sysCtx: SystemCtx,
    input: { tenantId: string; requestId: string; reason: string; requestedBy?: string | null },
  ): Promise<{
    completed: boolean
    deletedSystems: readonly { system: string; proofId: string; runId: string }[]
    failedSystems: readonly string[]
  }>
  listTenantMappings(ctx: PlatformCtx, tenantId: string): Promise<readonly TenantMappingRecord[]>
  /**
   * 运营放弃卡住的 RUNNING 步骤（租约已过期）：置 FAILED、写 STAFF 审计 j5.step.abandoned。
   * 租约内（防僵尸调用落地）与已成功的步骤拒绝（invalid_state）；已是 FAILED 幂等返回 changed:false；找不到（含别的租户）not_found
   */
  abandonStuckStep(
    ctx: PlatformCtx,
    input: { tenantId: string; requestId: string; system: string; reason: string },
  ): Promise<{ runId: string; status: 'FAILED'; changed: boolean }>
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
  readonly selectAdapter: (suite: PlatformAdapterSuite) => TenantDataLifecycle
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

// 编排请求必须按 租户 + 动作 核对：同一 requestId 已被别的租户或别的动作用过则拒绝（触发器只是兜底）
async function assertRequestScope(tx: Tx, requestId: string, tenantId: string, action: ProvisionAction): Promise<void> {
  const res = await tx.query<{ one: number }>(`SELECT 1 AS one FROM provision_run WHERE request_id = $1 AND (tenant_id <> $2 OR action <> $3) LIMIT 1`, [
    requestId,
    tenantId,
    action,
  ])
  if (res.rows.length > 0) {
    throw new AppError('idempotency_conflict', `编排请求 ${requestId} 已用于别的租户或别的动作`)
  }
}

// 租户与请求标识统一 trim + 小写：SQL、幂等键、外部适配器调用、审计都只用规范化后的值
function normalizeIds<T extends { tenantId: string; requestId: string }>(raw: T): T {
  return { ...raw, tenantId: raw.tenantId.trim().toLowerCase(), requestId: raw.requestId.trim().toLowerCase() }
}

async function lockTenantLifecycle(tx: Tx, tenantId: string): Promise<void> {
  await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`j5-tenant-lifecycle:${tenantId}`])
}

// 本租户存在未到终态（非 SUCCEEDED / FAILED）的 PROVISION 或 RESUME 步骤；调用方须已持有租户级咨询锁
// 开户/恢复步骤的租约：RUNNING 步骤只有 started_at 距数据库 now() 不超过该时长才算“进行中”；
// 超过租约视为崩溃残留，不再挡删除（残留进程之后回来写结果，会被墓碑拒绝）。一律用数据库时间比较
const PROVISION_LEASE_MINUTES = 15

// 本租户存在进行中的 EXPORT 步骤（PENDING，或租约内的 RUNNING）；调用方须已持有租户级咨询锁。
// 删除要等导出跑完，否则导出会拿到删到一半的数据却报告完成（FIX-M-J5-B 安全预审 C1）
async function hasActiveExport(tx: Tx, tenantId: string): Promise<boolean> {
  const res = await tx.query<{ one: number }>(
    `SELECT 1 AS one FROM provision_run
      WHERE tenant_id = $1 AND action = 'EXPORT'
        AND (status = 'PENDING'
             OR (status = 'RUNNING' AND (started_at IS NULL OR started_at > now() - make_interval(mins => $2::int))))
      LIMIT 1`,
    [tenantId, PROVISION_LEASE_MINUTES],
  )
  return res.rows.length > 0
}

// 本租户存在进行中的 PURGE 步骤（PENDING，或租约内的 RUNNING）；导出须等清理跑完，否则导出与清理交错
async function hasActivePurge(tx: Tx, tenantId: string): Promise<boolean> {
  const res = await tx.query<{ one: number }>(
    `SELECT 1 AS one FROM provision_run
      WHERE tenant_id = $1 AND action = 'PURGE'
        AND (status = 'PENDING'
             OR (status = 'RUNNING' AND (started_at IS NULL OR started_at > now() - make_interval(mins => $2::int))))
      LIMIT 1`,
    [tenantId, PROVISION_LEASE_MINUTES],
  )
  return res.rows.length > 0
}

async function hasActiveProvisionOrResume(tx: Tx, tenantId: string): Promise<boolean> {
  const res = await tx.query<{ one: number }>(
    `SELECT 1 AS one FROM provision_run
      WHERE tenant_id = $1 AND action IN ('PROVISION', 'RESUME')
        AND (status = 'PENDING'
             OR (status = 'RUNNING' AND (started_at IS NULL OR started_at > now() - make_interval(mins => $2::int))))
      LIMIT 1`,
    [tenantId, PROVISION_LEASE_MINUTES],
  )
  return res.rows.length > 0
}

// 该租户一旦发起过删除（provision_run 里有 DELETE 步骤：删除起步会一次建好全部系统的步骤），开户与恢复必须被拒：
// 步骤未全部成功时是“删除进行中”，全部成功时是墓碑（删除不可撤回）。墓碑以 provision_run 为准而不是审计：
// 商户角色可以向本租户 audit_log 追加任意 action，审计不能作为状态来源；provision_run 商户角色无权写。
// 先取租户级咨询锁，与删除的起步/收尾事务串行。按租户判断，与 requestId 无关（含旧号重放、大小写变体）
async function assertNoDeleteInProgress(tx: Tx, tenantId: string): Promise<void> {
  await lockTenantLifecycle(tx, tenantId)
  const res = await tx.query<{ pending: number; total: number }>(
    `SELECT count(*) FILTER (WHERE status <> 'SUCCEEDED')::int AS pending, count(*)::int AS total
       FROM provision_run WHERE tenant_id = $1 AND action = 'DELETE'`,
    [tenantId],
  )
  const row = res.rows[0]
  if (row && row.pending > 0) {
    throw new AppError('invalid_state', `租户 ${tenantId} 正在删除外部系统数据，暂不允许开户或恢复`)
  }
  if (row && row.total > 0) {
    throw new AppError('invalid_state', `租户 ${tenantId} 已完成外部系统删除，不允许再开户或恢复`)
  }
}

interface BeginStepResult {
  readonly runId: string
  readonly idemKey: string
  readonly attempts: number
  readonly done: boolean
  readonly externalRef: string | null
  /** 步骤在租约内被另一个持有者占着：调用方不得调外部、不得改该步骤，该系统按 RUNNING 报告 */
  readonly held: boolean
}

// 步骤持有者：发起它的 SystemCtx（asSystem 已把同一组值写进 app.access_reason）
function leaseOwnerOf(ctx: SystemCtx): string {
  return `${ctx.workflowKey}:${ctx.runId}`
}

// 平台自己写的审计行都带系统员工编号；商户角色能写 audit_log 但伪造不了这个员工（触发器把 staff_id 校正为会话员工）
const SYSTEM_STAFF_ID = '00000000-0000-4000-8000-000000000000'

// 数据库错误映射成 AppError：触发器 RAISE（P0001）与唯一约束（23505）不得原样外抛
function mapDbError(err: unknown): unknown {
  if (err instanceof AppError) return err
  const code = (err as { code?: unknown } | null)?.code
  const message = String((err as Error | null)?.message ?? err)
  if (code === 'P0001') {
    return new AppError(message.includes('已用于别的租户或别的动作') ? 'idempotency_conflict' : 'invalid_state', message)
  }
  if (code === '23505') return new AppError('idempotency_conflict', message)
  return err
}

// 单个系统的“开始”步骤：查（租户+动作+请求+系统）已有步骤；已成功则原样返回；否则建/沿用并置 RUNNING。调用方单独事务提交
async function beginStep(
  tx: Tx,
  p: {
    tenantId: string
    requestId: string
    action: ProvisionAction
    system: string
    idemKey: string
    requestedBy?: string | null
    reason: string | null
    owner: string
  },
): Promise<BeginStepResult> {
  const existingRes = await tx.query<{
    id: string
    status: ProvisionStepStatus
    attempts: number
    idempotency_key: string
    external_ref: string | null
    lease_expired: boolean
    lease_owner: string | null
  }>(
    `SELECT id, status, attempts, idempotency_key, external_ref, lease_owner,
            (status = 'RUNNING' AND started_at < now() - make_interval(mins => ${PROVISION_LEASE_MINUTES})) AS lease_expired
       FROM provision_run
      WHERE tenant_id = $1 AND action = $2 AND request_id = $3 AND system = $4
      FOR UPDATE`,
    [p.tenantId, p.action, p.requestId, p.system],
  )
  const existing = existingRes.rows[0]
  if (existing?.status === 'SUCCEEDED') {
    return { runId: existing.id, idemKey: existing.idempotency_key, attempts: existing.attempts, done: true, externalRef: existing.external_ref, held: false }
  }
  // 租约内被别的持有者占着的 RUNNING 步骤：不碰它（attempts 不变），也不让调用方再调外部
  if (existing?.status === 'RUNNING' && !existing.lease_expired && existing.lease_owner !== p.owner) {
    return { runId: existing.id, idemKey: existing.idempotency_key, attempts: existing.attempts, done: false, externalRef: null, held: true }
  }
  let runId: string
  let idemKey: string
  if (existing) {
    runId = existing.id
    idemKey = existing.idempotency_key
    // 过期租约的 RUNNING 步骤：状态不变时触发器不刷新 started_at/attempts，故先置 FAILED 再 RUNNING 以续租（本租户本请求的这一步）
    if (existing.lease_expired) await failStep(tx, runId, '租约过期')
  } else {
    idemKey = p.idemKey
    const ins = await tx.query<{ id: string }>(
      `INSERT INTO provision_run (tenant_id, request_id, action, system, idempotency_key, requested_by, reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id`,
      [p.tenantId, p.requestId, p.action, p.system, idemKey, p.requestedBy ?? null, p.reason],
    )
    runId = ins.rows[0]?.id ?? ''
  }
  const running = await tx.query<{ attempts: number }>(`UPDATE provision_run SET status = 'RUNNING', lease_owner = $2 WHERE id = $1 RETURNING attempts`, [
    runId,
    p.owner,
  ])
  return { runId, idemKey, attempts: running.rows[0]?.attempts ?? 1, done: false, externalRef: null, held: false }
}

// 写回按租约持有者把关：只有仍持有该 RUNNING 步骤的持有者能把它写成 FAILED；owner 缺省仅用于 beginStep 接手过期租约。返回是否写成功
async function failStep(tx: Tx, runId: string, errMsg: string, owner?: string): Promise<boolean> {
  const res =
    owner === undefined
      ? await tx.query<{ id: string }>(`UPDATE provision_run SET status = 'FAILED', last_error = $2 WHERE id = $1 RETURNING id`, [runId, errMsg])
      : await tx.query<{ id: string }>(
          `UPDATE provision_run SET status = 'FAILED', last_error = $2 WHERE id = $1 AND status = 'RUNNING' AND lease_owner = $3 RETURNING id`,
          [runId, errMsg, owner],
        )
  return res.rows.length > 0
}

// 成功写回同样按持有者把关：失去租约（被别的持有者接手）时影响 0 行，返回 false，调用方按“已失去租约”处理
async function succeedStep(tx: Tx, runId: string, owner: string, externalRef: string | null, result: Record<string, unknown> | null): Promise<boolean> {
  const res = await tx.query<{ id: string }>(
    `UPDATE provision_run SET status = 'SUCCEEDED', external_ref = $3, result = $4::jsonb, last_error = NULL
      WHERE id = $1 AND status = 'RUNNING' AND lease_owner = $2 RETURNING id`,
    [runId, owner, externalRef, result ? JSON.stringify(result) : null],
  )
  return res.rows.length > 0
}

// 调外部之前重新核对本持有者仍持有该步骤（旧持有者不得按旧快照继续调外部）
async function holdsStep(tx: Tx, runId: string, owner: string): Promise<boolean> {
  const res = await tx.query<{ one: number }>(`SELECT 1 AS one FROM provision_run WHERE id = $1 AND status = 'RUNNING' AND lease_owner = $2`, [runId, owner])
  return res.rows.length > 0
}

// 外部编号是否已映射给别的租户（外部编号唯一约束跨状态）：别的租户的编号不得写进本租户的任何记录
async function externalIdOwnedByOtherTenant(tx: Tx, tenantId: string, system: string, objectKind: ExtObjectKind, externalId: string): Promise<boolean> {
  const res = await tx.query<{ one: number }>(
    `SELECT 1 AS one FROM ext_tenant_map WHERE system = $1 AND object_kind = $2 AND external_id = $3 AND tenant_id <> $4 LIMIT 1`,
    [system, objectKind, externalId, tenantId],
  )
  return res.rows.length > 0
}

// 孤儿编号审计：同一请求、系统、编号只记一次；去重只认平台写的行
async function recordOrphan(
  tx: Tx,
  p: { tenantId: string; requestId: string; system: string; orphanExternalId: string; externalId?: string | null },
): Promise<void> {
  const dup = await tx.query<{ one: number }>(
    `SELECT 1 AS one FROM audit_log
      WHERE tenant_id = $1 AND action = 'j5.tenant.orphan_detected' AND staff_id = $2
        AND metadata->>'requestId' = $3 AND metadata->>'system' = $4 AND metadata->>'orphanExternalId' = $5 LIMIT 1`,
    [p.tenantId, SYSTEM_STAFF_ID, p.requestId, p.system, p.orphanExternalId],
  )
  if (dup.rows.length > 0) return
  await appendPlatformAudit(tx, {
    tenantId: p.tenantId,
    actorType: 'SYSTEM',
    action: 'j5.tenant.orphan_detected',
    targetType: 'tenant',
    targetId: p.tenantId,
    metadata: {
      requestId: p.requestId,
      system: p.system,
      ...(p.externalId ? { externalId: p.externalId } : {}),
      orphanExternalId: p.orphanExternalId,
    },
  })
}

// 成功审计每个请求只写一次（重放不重复写）
async function auditOncePerRequest(tx: Tx, requestId: string, input: Parameters<typeof appendPlatformAudit>[1]): Promise<void> {
  const dup = await tx.query<{ one: number }>(
    `SELECT 1 AS one FROM audit_log WHERE tenant_id = $1 AND action = $2 AND metadata->>'requestId' = $3 AND staff_id = $4 LIMIT 1`,
    [input.tenantId ?? null, input.action, requestId, SYSTEM_STAFF_ID],
  )
  if (dup.rows.length > 0) return
  await appendPlatformAudit(tx, input)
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

/** 创建基于 PostgreSQL 真库（0145_j5_oss_tenancy.sql）的 J5 开源组件治理与跨系统租户编排服务 */
export function createPgOssGovernanceService(opts: { db: Db; suite: PlatformAdapterSuite }): PgOssGovernanceService {
  const { db, suite } = opts

  return {
    async seedComponentRegistry(ctx) {
      const specs = loadDefaultSelfHostedSpecs()
      const specByKey = new Map(specs.map((s) => [s.key, s]))
      const releasedAt = new Date('2026-06-01T00:00:00.000Z')
      const pinnedAt = new Date('2026-07-01T00:00:00.000Z')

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
            versionReleasedAt: releasedAt,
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
          versionReleasedAt: releasedAt,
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
          // 复查时间不得晚于数据库 now()，也不得倒退；库里修复前写入的未来值先被 LEAST 压回 now()；旧值为空时直接取传入时间（LEAST/GREATEST 会忽略空值，所以用 CASE 区分）
          `UPDATE oss_component
              SET last_reviewed_at = CASE WHEN last_reviewed_at IS NULL THEN LEAST($2::timestamptz, now())
                                          ELSE GREATEST(LEAST(last_reviewed_at, now()), LEAST($2::timestamptz, now())) END,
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
          metadata: {
            key: row.key,
            reviewedAtIso: (row.last_reviewed_at instanceof Date ? row.last_reviewed_at : new Date(row.last_reviewed_at)).toISOString(),
          },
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

    async provisionTenantSystems(sysCtx, rawInput) {
      const input = normalizeIds(rawInput)
      const scopedSysCtx: SystemCtx = { ...sysCtx, tenantId: input.tenantId }
      const targetKeys = await db.asSystem(scopedSysCtx, async (tx) => {
        await assertRequestScope(tx, input.requestId, input.tenantId, 'PROVISION')
        await assertNoDeleteInProgress(tx, input.tenantId)
        const compRes = await tx.query<{ key: string }>(`SELECT key FROM oss_component WHERE kind = 'SYSTEM' AND status = 'ADOPTED' ORDER BY key ASC`)
        return compRes.rows.map((r) => r.key).filter((k) => MANAGED_BY_DB_KEY.has(k))
      })
      const steps: ProvisionStepSummary[] = []

      for (const sysKey of targetKeys) {
        const descriptor = MANAGED_BY_DB_KEY.get(sysKey)
        if (!descriptor) continue

        // 第一步（独立事务，先提交）：按 租户 + 动作 + requestId + 系统 找步骤，没有就建，置 RUNNING
        const begin = await db
          .asSystem(scopedSysCtx, async (tx) => {
            await assertNoDeleteInProgress(tx, input.tenantId)
            return beginStep(tx, {
              tenantId: input.tenantId,
              requestId: input.requestId,
              action: 'PROVISION',
              system: sysKey,
              owner: leaseOwnerOf(scopedSysCtx),
              idemKey: `prov:${input.tenantId}:${input.requestId}:${sysKey}`,
              requestedBy: input.requestedBy,
              reason: null,
            })
          })
          .catch((err: unknown) => {
            throw mapDbError(err)
          })
        if (begin.done) {
          steps.push({ system: sysKey, status: 'SUCCEEDED', attempts: begin.attempts, externalId: begin.externalRef ?? undefined })
          continue
        }
        if (begin.held) {
          steps.push({ system: sysKey, status: 'RUNNING', attempts: begin.attempts })
          continue
        }

        const adapter = descriptor.selectAdapter(suite)
        let externalId = ''
        let errMsg: string | null = null
        try {
          const provisioned = await adapter.provisionTenant(input.tenantId, begin.idemKey)
          externalId = provisioned.externalOrgId
          if (typeof externalId !== 'string' || externalId.trim().length === 0) {
            errMsg = `${sysKey} 返回的外部编号为空`
          }
        } catch (err) {
          errMsg = err instanceof Error ? err.message : String(err)
        }

        // 第二步（新事务）：记结果与映射。写回按租约持有者把关：失去租约（被别的持有者接手）就不写步骤行、不写映射
        const owner = leaseOwnerOf(scopedSysCtx)
        if (errMsg === null) {
          try {
            const outcome = await db.asSystem(scopedSysCtx, async (tx) => {
              // 结果事务里再查一次：开户与删除互斥，避免外部已建对象后映射写在删除之后
              await assertNoDeleteInProgress(tx, input.tenantId)
              const foreign = await externalIdOwnedByOtherTenant(tx, input.tenantId, sysKey, descriptor.objectKind, externalId)
              if (!(await holdsStep(tx, begin.runId, owner))) {
                // 已失去租约：这次外部返回的编号记为孤儿（别的租户的编号不记，免得泄露）。
                // 等于本租户该系统有效映射的编号是正在用的对象（外部按幂等键返回同一对象），不记，免得清理时误删。
                // 接手者尚未写映射时这里无从判断，孤儿记录只是线索，清理前须按 ext_tenant_map 重新核对。
                const own = await tx.query<{ external_id: string }>(
                  `SELECT external_id FROM ext_tenant_map WHERE tenant_id = $1 AND system = $2 AND object_kind = $3 AND status <> 'DELETED'`,
                  [input.tenantId, sysKey, descriptor.objectKind],
                )
                const isOwnActive = own.rows.some((r) => r.external_id === externalId)
                if (!foreign && !isOwnActive) await recordOrphan(tx, { tenantId: input.tenantId, requestId: input.requestId, system: sysKey, orphanExternalId: externalId })
                return { kind: 'lost' as const }
              }
              if (foreign) {
                const msg = `${sysKey} 返回的外部编号已被别的租户占用`
                await failStep(tx, begin.runId, msg, owner)
                return { kind: 'foreign' as const, msg }
              }
              // 该租户该系统已有有效映射时它是唯一权威：外部这次返回了不同的编号，多出来的对象记为孤儿，不覆盖也不另建映射
              const existingMap = await tx.query<{ external_id: string }>(
                `SELECT external_id FROM ext_tenant_map WHERE tenant_id = $1 AND system = $2 AND object_kind = $3 AND status <> 'DELETED' FOR UPDATE`,
                [input.tenantId, sysKey, descriptor.objectKind],
              )
              const authId = existingMap.rows[0]?.external_id ?? externalId
              const orphans = authId === externalId ? [] : [externalId]
              await succeedStep(tx, begin.runId, owner, authId, orphans.length > 0 ? { orphanExternalIds: orphans } : null)
              if (orphans.length === 0) {
                await tx.query(
                  `INSERT INTO ext_tenant_map (tenant_id, system, object_kind, external_id, status, last_run_id)
                   VALUES ($1, $2, $3, $4, 'ACTIVE', $5)
                   ON CONFLICT (tenant_id, system, object_kind) WHERE status <> 'DELETED'
                   DO NOTHING`,
                  [input.tenantId, sysKey, descriptor.objectKind, externalId, begin.runId],
                )
              }
              for (const orphan of orphans) {
                await recordOrphan(tx, { tenantId: input.tenantId, requestId: input.requestId, system: sysKey, orphanExternalId: orphan, externalId: authId })
              }
              return { kind: 'ok' as const, authId }
            })
            if (outcome.kind === 'ok') steps.push({ system: sysKey, status: 'SUCCEEDED', attempts: begin.attempts, externalId: outcome.authId })
            else if (outcome.kind === 'foreign') steps.push({ system: sysKey, status: 'FAILED', attempts: begin.attempts, error: outcome.msg })
            else steps.push({ system: sysKey, status: 'RUNNING', attempts: begin.attempts })
          } catch (err) {
            // 并发下外部编号唯一约束兜底：该系统步骤记 FAILED，不停在 RUNNING；其余错误映射后外抛
            if ((err as { code?: unknown } | null)?.code !== '23505') throw mapDbError(err)
            const msg = `${sysKey} 返回的外部编号已被别的租户占用`
            const ok = await db.asSystem(scopedSysCtx, (tx) => failStep(tx, begin.runId, msg, owner))
            steps.push({ system: sysKey, status: ok ? 'FAILED' : 'RUNNING', attempts: begin.attempts, ...(ok ? { error: msg } : {}) })
          }
        } else {
          const ok = await db.asSystem(scopedSysCtx, (tx) => failStep(tx, begin.runId, errMsg, owner))
          steps.push({ system: sysKey, status: ok ? 'FAILED' : 'RUNNING', attempts: begin.attempts, ...(ok ? { error: errMsg } : {}) })
        }
      }

      // 本请求若还有未到终态的步骤（含已不在 ADOPTED 目标里的系统），不报告完成
      const unfinished = await db.asSystem(scopedSysCtx, async (tx) => {
        const res = await tx.query<{ c: number }>(
          `SELECT count(*)::int AS c FROM provision_run
            WHERE tenant_id = $1 AND action = 'PROVISION' AND request_id = $2 AND status NOT IN ('SUCCEEDED', 'FAILED')`,
          [input.tenantId, input.requestId],
        )
        return res.rows[0]?.c ?? 0
      })
      const completed = steps.length > 0 && steps.every((s) => s.status === 'SUCCEEDED') && unfinished === 0
      if (completed) {
        await db.asSystem(scopedSysCtx, (tx) =>
          auditOncePerRequest(tx, input.requestId, {
            tenantId: input.tenantId,
            actorType: 'SYSTEM',
            action: 'j5.tenant.provisioned',
            targetType: 'tenant',
            targetId: input.tenantId,
            metadata: { requestId: input.requestId, systemCount: steps.length },
          }),
        )
      }
      return { completed, steps }
    },

    async transitionTenantSystems(sysCtx, rawInput) {
      const input = normalizeIds(rawInput)
      if (input.action === 'SUSPEND' && !input.reason?.trim()) {
        throw new AppError('invalid_input', '停用外部系统（SUSPEND）必须提供 reason')
      }
      const scopedSysCtx: SystemCtx = { ...sysCtx, tenantId: input.tenantId }
      const targetStatus: ExtMappingStatus = input.action === 'SUSPEND' ? 'SUSPENDED' : 'ACTIVE'

      const maps = await db.asSystem(scopedSysCtx, async (tx) => {
        await assertRequestScope(tx, input.requestId, input.tenantId, input.action)
        if (input.action === 'RESUME') await assertNoDeleteInProgress(tx, input.tenantId)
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
        const compRes = await tx.query<{ key: string; status: OssComponentStatus }>(`SELECT key, status FROM oss_component WHERE kind = 'SYSTEM'`)
        // 恢复目标还要含“停用时成功过 SUSPEND、但没有映射”的系统（开户时外部建出对象却没留映射）
        const suspended = await tx.query<{ system: string }>(
          `SELECT DISTINCT system FROM provision_run WHERE tenant_id = $1 AND action = 'SUSPEND' AND status = 'SUCCEEDED'`,
          [input.tenantId],
        )
        return {
          rows: mapsRes.rows,
          suspendedSystems: suspended.rows.map((r) => r.system),
          compStatus: new Map(compRes.rows.map((c) => [c.key, c.status])),
        }
      })

      const updatedSystems: string[] = []
      const failedSystems: string[] = []

      const mapBySystem = new Map(maps.rows.map((m) => [m.system, m]))
      // 停用遍历全部受管系统（外部可能已建出对象却没留映射）；恢复 = （有非 DELETED 映射的系统 ∪ 有成功 SUSPEND 步骤的系统）∩ 采用中的组件
      const targets =
        input.action === 'SUSPEND' ? MANAGED_R1_SYSTEMS.map((d) => d.dbKey) : [...new Set([...maps.rows.map((m) => m.system), ...maps.suspendedSystems])].sort()

      for (const system of targets) {
        const mapRow = mapBySystem.get(system)
        if (input.action === 'RESUME' && maps.compStatus.get(system) !== 'ADOPTED') continue
        const descriptor = MANAGED_BY_DB_KEY.get(system)
        if (!descriptor) continue
        // 停用遍历全部受管系统；触发器（0145）对 ADOPTED 与 RETIRED 都允许停用编排，
        // 只有 CANDIDATE/REJECTED 等会被拦下，这里先判断，记为该系统失败，其余系统照常
        const compStatus = maps.compStatus.get(system)
        if (input.action === 'SUSPEND' && compStatus !== 'ADOPTED' && compStatus !== 'RETIRED') {
          failedSystems.push(system)
          continue
        }

        const begin = await db
          .asSystem(scopedSysCtx, async (tx) => {
            if (input.action === 'RESUME') await assertNoDeleteInProgress(tx, input.tenantId)
            else await lockTenantLifecycle(tx, input.tenantId)
            return beginStep(tx, {
              tenantId: input.tenantId,
              requestId: input.requestId,
              action: input.action,
              system,
              owner: leaseOwnerOf(scopedSysCtx),
              idemKey: `${input.action.toLowerCase()}:${input.tenantId}:${input.requestId}:${system}`,
              requestedBy: input.requestedBy,
              reason: input.reason?.trim() ?? null,
            })
          })
          .catch((err: unknown) => {
            throw mapDbError(err)
          })
        if (begin.done) {
          updatedSystems.push(system)
          continue
        }
        if (begin.held) {
          failedSystems.push(system)
          continue
        }

        const adapter = descriptor.selectAdapter(suite)
        const owner = leaseOwnerOf(scopedSysCtx)
        let errMsg: string | null = null
        let returnedId: string | null = null
        try {
          if (input.action === 'SUSPEND') {
            await adapter.suspendTenant(input.tenantId)
          } else {
            returnedId = (await adapter.provisionTenant(input.tenantId, begin.idemKey)).externalOrgId
          }
        } catch (err) {
          errMsg = err instanceof Error ? err.message : String(err)
        }

        if (errMsg === null) {
          const wrote = await db
            .asSystem(scopedSysCtx, async (tx) => {
              if (input.action === 'RESUME') await assertNoDeleteInProgress(tx, input.tenantId)
              // 恢复返回的编号与有效映射不同、或没有映射时记孤儿（映射不改不建）；别的租户的编号不记
              let orphans: string[] = []
              let foreign = false
              if (input.action === 'RESUME' && typeof returnedId === 'string' && returnedId.trim().length > 0) {
                const cur = await tx.query<{ external_id: string }>(
                  `SELECT external_id FROM ext_tenant_map WHERE tenant_id = $1 AND system = $2 AND object_kind = $3 AND status <> 'DELETED'`,
                  [input.tenantId, system, descriptor.objectKind],
                )
                if (cur.rows[0]?.external_id !== returnedId) {
                  foreign = await externalIdOwnedByOtherTenant(tx, input.tenantId, system, descriptor.objectKind, returnedId)
                  if (!foreign) orphans = [returnedId]
                }
              }
              const ok = await succeedStep(tx, begin.runId, owner, mapRow?.external_id ?? null, orphans.length > 0 ? { orphanExternalIds: orphans } : null)
              if (!ok) return false
              if (mapRow && mapRow.status !== targetStatus) {
                await tx.query(`UPDATE ext_tenant_map SET status = $2, last_run_id = $3 WHERE id = $1`, [mapRow.id, targetStatus, begin.runId])
              }
              for (const orphan of orphans) {
                await recordOrphan(tx, {
                  tenantId: input.tenantId,
                  requestId: input.requestId,
                  system,
                  orphanExternalId: orphan,
                  externalId: mapRow?.external_id ?? null,
                })
              }
              return true
            })
            .catch((err: unknown) => {
              throw mapDbError(err)
            })
          if (wrote) updatedSystems.push(system)
          else failedSystems.push(system)
        } else {
          await db.asSystem(scopedSysCtx, (tx) => failStep(tx, begin.runId, errMsg, owner))
          failedSystems.push(system)
        }
      }

      const completed = failedSystems.length === 0
      if (completed && updatedSystems.length > 0) {
        await db.asSystem(scopedSysCtx, (tx) =>
          auditOncePerRequest(tx, input.requestId, {
            tenantId: input.tenantId,
            actorType: 'SYSTEM',
            action: input.action === 'SUSPEND' ? 'j5.tenant.suspended' : 'j5.tenant.resumed',
            targetType: 'tenant',
            targetId: input.tenantId,
            metadata: { requestId: input.requestId, systemCount: updatedSystems.length },
          }),
        )
      }
      return { completed, updatedSystems, failedSystems }
    },

    async reconcileTenantSystems(sysCtx, rawInput) {
      const input = normalizeIds(rawInput)
      const scopedSysCtx: SystemCtx = { ...sysCtx, tenantId: input.tenantId }
      return db
        .asSystem(scopedSysCtx, async (tx) => {
          await assertRequestScope(tx, input.requestId, input.tenantId, 'RECONCILE')
          const mapsRes = await tx.query<{
            id: string
            system: string
            external_id: string
          }>(
            `SELECT id, system, external_id
             FROM ext_tenant_map
            WHERE tenant_id = $1
              AND status <> 'DELETED'
            ORDER BY system ASC`,
            [input.tenantId],
          )

          const results: { system: string; externalId: string; reconcileResult: ReconcileResult; runId: string }[] = []

          for (const mapRow of mapsRes.rows) {
            const descriptor = MANAGED_BY_DB_KEY.get(mapRow.system)
            if (!descriptor) continue

            const idemKey = `recn:${input.tenantId}:${input.requestId}:${mapRow.system}`
            const ins = await tx.query<{ id: string }>(
              `INSERT INTO provision_run (tenant_id, request_id, action, system, idempotency_key)
             VALUES ($1, $2, 'RECONCILE', $3, $4)
             RETURNING id`,
              [input.tenantId, input.requestId, mapRow.system, idemKey],
            )
            const runId = ins.rows[0]?.id ?? ''
            await tx.query(`UPDATE provision_run SET status = 'RUNNING' WHERE id = $1`, [runId])

            const adapter = descriptor.selectAdapter(suite)
            const exists = await Promise.resolve(adapter.hasAnyTenantData(input.tenantId))
            const reconcileResult: ReconcileResult = exists ? 'MATCH' : 'MISSING'

            await tx.query(
              `UPDATE provision_run
                SET status = 'SUCCEEDED',
                    external_ref = $2,
                    result = $3::jsonb
              WHERE id = $1`,
              [runId, mapRow.external_id, JSON.stringify({ reconcileResult })],
            )

            // 0145 触发器规定：对账更新与状态变化严格分开，只改 last_run_id、reconciled_at、reconcile_result
            await tx.query(
              `UPDATE ext_tenant_map
                SET last_run_id = $2,
                    reconciled_at = now(),
                    reconcile_result = $3
              WHERE id = $1`,
              [mapRow.id, runId, reconcileResult],
            )

            results.push({
              system: mapRow.system,
              externalId: mapRow.external_id,
              reconcileResult,
              runId,
            })
          }

          await appendPlatformAudit(tx, {
            tenantId: input.tenantId,
            actorType: 'SYSTEM',
            action: 'j5.tenant.reconciled',
            targetType: 'tenant',
            targetId: input.tenantId,
            metadata: {
              requestId: input.requestId,
              checkedCount: results.length,
              missingCount: results.filter((r) => r.reconcileResult !== 'MATCH').length,
            },
          })

          return results
        })
        .catch((err: unknown) => {
          throw mapDbError(err)
        })
    },

    async exportTenantSystems(sysCtx, rawInput) {
      const input = normalizeIds(rawInput)
      const reason = input.reason?.trim() || null
      const scopedSysCtx: SystemCtx = { ...sysCtx, tenantId: input.tenantId }

      // 起步事务：核对请求归属、取租户级咨询锁、拒绝已删除/删除进行中的租户，再建好全部系统的 EXPORT 步骤
      const begins = await db.asSystem(scopedSysCtx, async (tx) => {
        await assertRequestScope(tx, input.requestId, input.tenantId, 'EXPORT')
        await lockTenantLifecycle(tx, input.tenantId)
        const del = await tx.query<{ pending: number; total: number }>(
          `SELECT count(*) FILTER (WHERE status <> 'SUCCEEDED')::int AS pending, count(*)::int AS total
             FROM provision_run WHERE tenant_id = $1 AND action = 'DELETE'`,
          [input.tenantId],
        )
        const delRow = del.rows[0]
        if (delRow && delRow.pending > 0) {
          throw new AppError('invalid_state', `租户 ${input.tenantId} 正在删除外部系统数据，不允许导出`)
        }
        if (delRow && delRow.total > 0) {
          throw new AppError('invalid_state', `租户 ${input.tenantId} 已完成外部系统删除，不允许导出`)
        }
        if (await hasActivePurge(tx, input.tenantId)) {
          throw new AppError('invalid_state', `租户 ${input.tenantId} 有进行中的保留期清理，暂不允许导出`)
        }
        const out: { descriptor: ManagedSystemDescriptor; begin: BeginStepResult; recorded: Record<string, unknown> | null }[] = []
        // J5-09：遍历全部受管系统，不只看已有映射
        for (const descriptor of MANAGED_R1_SYSTEMS) {
          const begin = await beginStep(tx, {
            tenantId: input.tenantId,
            requestId: input.requestId,
            action: 'EXPORT',
            system: descriptor.dbKey,
            owner: leaseOwnerOf(scopedSysCtx),
            idemKey: `exp:${input.tenantId}:${input.requestId}:${descriptor.dbKey}`,
            requestedBy: input.requestedBy,
            reason,
          })
          let recorded: Record<string, unknown> | null = null
          if (begin.done) {
            const r = await tx.query<{ result: Record<string, unknown> | string | null }>(`SELECT result FROM provision_run WHERE id = $1`, [begin.runId])
            const raw = r.rows[0]?.result ?? null
            recorded = typeof raw === 'string' ? (JSON.parse(raw) as Record<string, unknown>) : raw
          }
          out.push({ descriptor, begin, recorded })
        }
        return out
      })

      const exportedSystems: TenantExportSystemResult[] = []
      const failedSystems: string[] = []

      for (const { descriptor, begin, recorded } of begins) {
        const sysKey = descriptor.dbKey
        if (begin.done) {
          exportedSystems.push({
            system: sysKey,
            exportId: String(recorded?.exportId ?? begin.externalRef ?? ''),
            sha256: String(recorded?.sha256 ?? ''),
            exportedCount: Number(recorded?.exportedCount ?? 0),
            runId: begin.runId,
            records: null,
          })
          continue
        }
        if (begin.held) {
          failedSystems.push(sysKey)
          continue
        }
        if (!(await db.asSystem(scopedSysCtx, (tx) => holdsStep(tx, begin.runId, leaseOwnerOf(scopedSysCtx))))) {
          failedSystems.push(sysKey)
          continue
        }
        const adapter = descriptor.selectAdapter(suite)
        let errMsg: string | null = null
        let exported: Awaited<ReturnType<TenantDataLifecycle['exportTenantData']>> | null = null
        try {
          exported = await adapter.exportTenantData(input.tenantId)
        } catch (err) {
          errMsg = err instanceof Error ? err.message : String(err)
        }
        if (errMsg === null && exported) {
          // 服务层导出编号按执行记录区分（租户、请求各不相同），不沿用适配器按内容算的编号：空数据时那个编号跨租户相同（预审 C2）
          const ex = { ...exported, exportId: `exp-${sysKey}-${begin.runId}` }
          const wrote = await db.asSystem(scopedSysCtx, (tx) =>
            succeedStep(tx, begin.runId, leaseOwnerOf(scopedSysCtx), ex.exportId, {
              exportedCount: ex.exportedCount,
              exportId: ex.exportId,
              sha256: ex.sha256,
            }),
          )
          if (!wrote) {
            failedSystems.push(sysKey)
            continue
          }
          exportedSystems.push({
            system: sysKey,
            exportId: ex.exportId,
            sha256: ex.sha256,
            exportedCount: ex.exportedCount,
            runId: begin.runId,
            records: ex.records,
          })
        } else {
          await db.asSystem(scopedSysCtx, (tx) => failStep(tx, begin.runId, errMsg ?? 'unknown', leaseOwnerOf(scopedSysCtx)))
          failedSystems.push(sysKey)
        }
      }

      let completed = failedSystems.length === 0
      if (completed) {
        // 收尾事务（持租户锁）：导出期间若有删除插进来（导出步骤超租约后删除不再等它），这次导出不是一致快照，不报告完成、不写审计
        completed = await db.asSystem(scopedSysCtx, async (tx) => {
          await lockTenantLifecycle(tx, input.tenantId)
          const del = await tx.query<{ one: number }>(`SELECT 1 AS one FROM provision_run WHERE tenant_id = $1 AND action = 'DELETE' LIMIT 1`, [input.tenantId])
          if (del.rows.length > 0) return false
          await auditOncePerRequest(tx, input.requestId, {
            tenantId: input.tenantId,
            actorType: 'SYSTEM',
            action: 'j5.tenant.exported',
            targetType: 'tenant',
            targetId: input.tenantId,
            metadata: { requestId: input.requestId, systemCount: exportedSystems.length },
          })
          return true
        })
      }
      return { completed, exportedSystems, failedSystems }
    },

    async deleteTenantSystems(sysCtx, rawInput) {
      const input = normalizeIds(rawInput)
      const reason = input.reason.trim()
      if (!reason) {
        throw new AppError('invalid_input', '级联清理外部系统数据（DELETE）必须提供 reason')
      }
      const scopedSysCtx: SystemCtx = { ...sysCtx, tenantId: input.tenantId }

      // 起步事务：取租户级咨询锁后一次建好全部 9 个系统的 DELETE 步骤（RUNNING），
      // 从此刻起开户/恢复被 assertNoDeleteInProgress 拒绝，直到所有步骤 SUCCEEDED
      const startup = await db.asSystem(scopedSysCtx, async (tx) => {
        await assertRequestScope(tx, input.requestId, input.tenantId, 'DELETE')
        await lockTenantLifecycle(tx, input.tenantId)
        // 与进行中的开户/恢复互斥：必须在建 DELETE 步骤之前、同一事务内判断，被拒则整事务回滚、不留任何步骤。
        // 注意：开户进程若崩溃，残留的 RUNNING 步骤只在租约（PROVISION_LEASE_MINUTES）内挡删除，过期后不再阻塞。
        if (await hasActiveProvisionOrResume(tx, input.tenantId)) {
          throw new AppError('invalid_state', `租户 ${input.tenantId} 有进行中的开户或恢复，暂不允许删除`)
        }
        if (await hasActiveExport(tx, input.tenantId)) {
          throw new AppError('invalid_state', `租户 ${input.tenantId} 有进行中的导出，暂不允许删除`)
        }
        const out: { descriptor: ManagedSystemDescriptor; begin: BeginStepResult }[] = []
        const blocked: string[] = []
        const compRes = await tx.query<{ key: string; status: OssComponentStatus }>(`SELECT key, status FROM oss_component`)
        const compStatus = new Map(compRes.rows.map((c) => [c.key, c.status]))
        // J5-09：遍历全部受管系统，不只看已有映射；外部可能已建出对象却没留映射
        for (const descriptor of [...MANAGED_R1_SYSTEMS].sort((a, b) => a.dbKey.localeCompare(b.dbKey))) {
          // 组件已被改成 CANDIDATE / REJECTED 等：触发器不允许为它建编排步骤。不整体失败：该系统记为失败、不清理，其余照常
          const cs = compStatus.get(descriptor.dbKey)
          if (cs !== 'ADOPTED' && cs !== 'RETIRED') {
            blocked.push(descriptor.dbKey)
            continue
          }
          const begin = await beginStep(tx, {
            tenantId: input.tenantId,
            requestId: input.requestId,
            action: 'DELETE',
            system: descriptor.dbKey,
            owner: leaseOwnerOf(scopedSysCtx),
            idemKey: `del:${input.tenantId}:${input.requestId}:${descriptor.dbKey}`,
            requestedBy: input.requestedBy,
            reason,
          })
          out.push({ descriptor, begin })
        }
        return { out, blocked }
      })

      const deletedSystems: { system: string; proofId: string; runId: string }[] = []
      const failedSystems: string[] = [...startup.blocked]

      for (const { descriptor, begin } of startup.out) {
        const sysKey = descriptor.dbKey
        if (begin.done) {
          deletedSystems.push({ system: sysKey, proofId: begin.externalRef ?? `proof-${sysKey}`, runId: begin.runId })
          continue
        }
        if (begin.held) {
          // 租约内被另一个持有者占着：不调 purge、不改步骤，不算完成
          failedSystems.push(sysKey)
          continue
        }

        if (!(await db.asSystem(scopedSysCtx, (tx) => holdsStep(tx, begin.runId, leaseOwnerOf(scopedSysCtx))))) {
          failedSystems.push(sysKey)
          continue
        }
        const adapter = descriptor.selectAdapter(suite)
        let errMsg: string | null = null
        let purged: { deletedCount: number; proofId: string } | null = null
        try {
          purged = await adapter.purgeTenantData(input.tenantId)
          // 清理之后必须复核：外部仍报告有数据就算失败
          if (await Promise.resolve(adapter.hasAnyTenantData(input.tenantId))) {
            errMsg = `${sysKey} 清理后复核仍有租户数据`
          }
        } catch (err) {
          errMsg = err instanceof Error ? err.message : String(err)
        }

        if (errMsg === null && purged) {
          const proof = purged
          const wrote = await db.asSystem(scopedSysCtx, async (tx) => {
            const ok = await succeedStep(tx, begin.runId, leaseOwnerOf(scopedSysCtx), proof.proofId, {
              deletedCount: proof.deletedCount,
              proofId: proof.proofId,
            })
            if (!ok) return false
            // 在结果事务里重新读该系统当前的全部有效映射并加锁（不用开始时的快照），逐条置 DELETED
            const live = await tx.query<{ id: string }>(
              `SELECT id FROM ext_tenant_map WHERE tenant_id = $1 AND system = $2 AND status <> 'DELETED' FOR UPDATE`,
              [input.tenantId, sysKey],
            )
            for (const row of live.rows) {
              await tx.query(`UPDATE ext_tenant_map SET status = 'DELETED', last_run_id = $2 WHERE id = $1`, [row.id, begin.runId])
            }
            return true
          })
          if (!wrote) {
            failedSystems.push(sysKey)
            continue
          }
          deletedSystems.push({ system: sysKey, proofId: proof.proofId, runId: begin.runId })
        } else {
          await db.asSystem(scopedSysCtx, (tx) => failStep(tx, begin.runId, errMsg ?? 'unknown', leaseOwnerOf(scopedSysCtx)))
          failedSystems.push(sysKey)
        }
      }

      // 兜底：本次结束后仍有非 DELETED 映射的系统（含不在受管清单里的已采用系统）逐个列进 failedSystems，保证 completed === (failedSystems.length === 0)
      const leftoverSystems = await db.asSystem(scopedSysCtx, async (tx) => {
        const res = await tx.query<{ system: string }>(
          `SELECT DISTINCT system FROM ext_tenant_map WHERE tenant_id = $1 AND status <> 'DELETED' ORDER BY system`,
          [input.tenantId],
        )
        return res.rows.map((r) => r.system)
      })
      for (const sys of leftoverSystems) if (!failedSystems.includes(sys)) failedSystems.push(sys)
      let completed = failedSystems.length === 0
      if (completed && deletedSystems.length > 0) {
        // 收尾事务（持租户锁）：再确认没有进行中的开户/恢复与未删映射，才写删除审计（即墓碑）；否则不报告完成
        completed = await db.asSystem(scopedSysCtx, async (tx) => {
          await lockTenantLifecycle(tx, input.tenantId)
          if (await hasActiveProvisionOrResume(tx, input.tenantId)) return false
          const live = await tx.query<{ c: number }>(`SELECT count(*)::int AS c FROM ext_tenant_map WHERE tenant_id = $1 AND status <> 'DELETED'`, [
            input.tenantId,
          ])
          if ((live.rows[0]?.c ?? 0) > 0) return false
          await auditOncePerRequest(tx, input.requestId, {
            tenantId: input.tenantId,
            actorType: 'SYSTEM',
            action: 'j5.tenant.deleted',
            targetType: 'tenant',
            targetId: input.tenantId,
            metadata: { requestId: input.requestId, deletedCount: deletedSystems.length },
          })
          return true
        })
      }
      return { completed, deletedSystems, failedSystems }
    },

    async purgeExpiredTenantSystems(sysCtx, rawInput) {
      const input = normalizeIds(rawInput)
      const scopedSysCtx: SystemCtx = { ...sysCtx, tenantId: input.tenantId }

      // 起步事务：核对请求归属、取租户级咨询锁、拒绝已删除/删除进行中与有进行中导出的租户，按各系统天数取数据库时间算截止，再建好各步骤
      const plan = await db.asSystem(scopedSysCtx, async (tx) => {
        await assertRequestScope(tx, input.requestId, input.tenantId, 'PURGE')
        await lockTenantLifecycle(tx, input.tenantId)
        const del = await tx.query<{ one: number }>(`SELECT 1 AS one FROM provision_run WHERE tenant_id = $1 AND action = 'DELETE' LIMIT 1`, [input.tenantId])
        if (del.rows.length > 0) {
          throw new AppError('invalid_state', `租户 ${input.tenantId} 已发起外部系统删除，不允许保留期清理`)
        }
        if (await hasActiveExport(tx, input.tenantId)) {
          throw new AppError('invalid_state', `租户 ${input.tenantId} 有进行中的导出，暂不允许保留期清理`)
        }
        const skipped: string[] = []
        const steps: {
          descriptor: ManagedSystemDescriptor
          days: number
          begin: BeginStepResult
          cutoff: string
          recorded: Record<string, unknown> | null
        }[] = []
        for (const descriptor of MANAGED_R1_SYSTEMS) {
          const policy = J5_RETENTION_POLICY[descriptor.dbKey] ?? null
          if (!policy) {
            skipped.push(descriptor.dbKey)
            continue
          }
          const begin = await beginStep(tx, {
            tenantId: input.tenantId,
            requestId: input.requestId,
            action: 'PURGE',
            system: descriptor.dbKey,
            owner: leaseOwnerOf(scopedSysCtx),
            idemKey: `pur:${input.tenantId}:${input.requestId}:${descriptor.dbKey}`,
            requestedBy: input.requestedBy,
            reason: null,
          })
          let recorded: Record<string, unknown> | null = null
          if (begin.done) {
            const r = await tx.query<{ result: Record<string, unknown> | string | null }>(`SELECT result FROM provision_run WHERE id = $1`, [begin.runId])
            const raw = r.rows[0]?.result ?? null
            recorded = typeof raw === 'string' ? (JSON.parse(raw) as Record<string, unknown>) : raw
          }
          const c = await tx.query<{ cutoff: string }>(
            `SELECT to_char((now() - make_interval(${'months' in policy ? 'months' : 'days'} => $1::int)) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS cutoff`,
            ['months' in policy ? policy.months : policy.days],
          )
          steps.push({ descriptor, days: 'months' in policy ? policy.months : policy.days, begin, cutoff: String(c.rows[0]?.cutoff ?? ''), recorded })
        }
        return { skipped, steps }
      })

      const purgedSystems: TenantPurgeSystemResult[] = []
      const failedSystems: string[] = []
      for (const { descriptor, begin, cutoff, recorded } of plan.steps) {
        const sysKey = descriptor.dbKey
        if (begin.done) {
          purgedSystems.push({
            system: sysKey,
            purgedCount: Number(recorded?.purgedCount ?? 0),
            proofId: String(recorded?.proofId ?? begin.externalRef ?? ''),
            runId: begin.runId,
            cutoff: String(recorded?.cutoff ?? cutoff),
          })
          continue
        }
        if (begin.held) {
          failedSystems.push(sysKey)
          continue
        }
        if (!(await db.asSystem(scopedSysCtx, (tx) => holdsStep(tx, begin.runId, leaseOwnerOf(scopedSysCtx))))) {
          failedSystems.push(sysKey)
          continue
        }
        const adapter = descriptor.selectAdapter(suite)
        let errMsg: string | null = null
        let out: { purgedCount: number; proofId: string } | null = null
        try {
          out = await adapter.purgeExpiredTenantData(input.tenantId, new Date(cutoff))
        } catch (err) {
          errMsg = err instanceof Error ? err.message : String(err)
        }
        if (errMsg === null && out) {
          const done = out
          const wrote = await db.asSystem(scopedSysCtx, (tx) =>
            succeedStep(tx, begin.runId, leaseOwnerOf(scopedSysCtx), done.proofId, { purgedCount: done.purgedCount, cutoff, proofId: done.proofId }),
          )
          if (!wrote) {
            failedSystems.push(sysKey)
            continue
          }
          purgedSystems.push({ system: sysKey, purgedCount: done.purgedCount, proofId: done.proofId, runId: begin.runId, cutoff })
        } else {
          await db.asSystem(scopedSysCtx, (tx) => failStep(tx, begin.runId, errMsg ?? 'unknown', leaseOwnerOf(scopedSysCtx)))
          failedSystems.push(sysKey)
        }
      }

      let completed = failedSystems.length === 0
      if (completed) {
        // 收尾事务（持租户锁）：清理期间若有删除插进来，不报告完成、不写审计
        completed = await db.asSystem(scopedSysCtx, async (tx) => {
          await lockTenantLifecycle(tx, input.tenantId)
          const del = await tx.query<{ one: number }>(`SELECT 1 AS one FROM provision_run WHERE tenant_id = $1 AND action = 'DELETE' LIMIT 1`, [input.tenantId])
          if (del.rows.length > 0) return false
          await auditOncePerRequest(tx, input.requestId, {
            tenantId: input.tenantId,
            actorType: 'SYSTEM',
            action: 'j5.tenant.retention_purged',
            targetType: 'tenant',
            targetId: input.tenantId,
            metadata: {
              requestId: input.requestId,
              systemCount: purgedSystems.length,
              purgedCount: purgedSystems.reduce((n, e) => n + e.purgedCount, 0),
            },
          })
          return true
        })
      }
      return { completed, purgedSystems, skippedSystems: plan.skipped, failedSystems }
    },

    async abandonStuckStep(ctx, rawInput) {
      const input = normalizeIds(rawInput)
      const reason = input.reason.trim()
      if (!reason) {
        throw new AppError('invalid_input', '放弃卡住的编排步骤必须提供 reason')
      }
      return db.asPlatform({ ...ctx, tenantId: input.tenantId }, async (tx) => {
        const res = await tx.query<{ id: string; status: ProvisionStepStatus; action: ProvisionAction; lease_live: boolean }>(
          `SELECT id, status, action,
                  (status = 'RUNNING' AND started_at >= now() - make_interval(mins => ${PROVISION_LEASE_MINUTES})) AS lease_live
             FROM provision_run
            WHERE tenant_id = $1 AND request_id = $2 AND system = $3
            FOR UPDATE`,
          [input.tenantId, input.requestId, input.system],
        )
        const row = res.rows[0]
        if (!row) {
          throw new AppError('not_found', `未找到租户 ${input.tenantId} 请求 ${input.requestId} 在系统 ${input.system} 上的编排步骤`)
        }
        if (row.status === 'FAILED') return { runId: row.id, status: 'FAILED' as const, changed: false }
        if (row.status !== 'RUNNING') {
          throw new AppError('invalid_state', `编排步骤 ${row.id} 状态为 ${row.status}，不是卡住的 RUNNING 步骤，不能放弃`)
        }
        if (row.lease_live) {
          throw new AppError('invalid_state', `编排步骤 ${row.id} 的租约（${PROVISION_LEASE_MINUTES} 分钟）尚未过期，可能仍在执行，暂不允许放弃`)
        }
        await tx.query(`UPDATE provision_run SET status = 'FAILED', last_error = $2 WHERE id = $1`, [row.id, `运营放弃卡住的步骤：${reason}`])
        await appendPlatformAudit(tx, {
          tenantId: input.tenantId,
          actorType: 'STAFF',
          action: 'j5.step.abandoned',
          targetType: 'provision_run',
          targetId: row.id,
          metadata: { requestId: input.requestId, system: input.system, action: row.action, reason },
        })
        return { runId: row.id, status: 'FAILED' as const, changed: true }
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
