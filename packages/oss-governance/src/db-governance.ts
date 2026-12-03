// M-J5 开源组件选用与治理真库服务（0145_j5_oss_tenancy.sql：oss_component / provision_run / ext_tenant_map）
// 覆盖规格：J5-01..05、J5-08..15；全部操作经 @platform/db 角色门禁（asPlatform / asSystem）与 audit_log 留痕。

import type { PlatformAdapterSuite, TenantDataLifecycle } from '@platform/adapters'
import { AppError, type DataLevel } from '@platform/core'
import { type Db, type PlatformCtx, SYSTEM_STAFF_ID, type SystemCtx, type Tx } from '@platform/db'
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
  /** 运营收尾：把本租户、本请求、本动作下租约已过期的 RUNNING 步骤置 FAILED（如系统退役后残留的开户步骤） */
  abandonStaleSteps(
    ctx: PlatformCtx,
    input: { tenantId: string; requestId: string; action: ProvisionAction; reason: string },
  ): Promise<{ abandonedSystems: readonly string[] }>
}

const PROVISION_ACTIONS: readonly ProvisionAction[] = ['PROVISION', 'SUSPEND', 'RESUME', 'DELETE', 'EXPORT', 'PURGE', 'RECONCILE']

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

// 0145 触发器拒绝（P0001）与唯一约束冲突（23505）不让原始数据库错误外冒，映射为 AppError；其余错误原样抛出
function mapDbError(err: unknown): never {
  if (err instanceof AppError) throw err
  const code = typeof err === 'object' && err !== null ? (err as { code?: unknown }).code : undefined
  const message = err instanceof Error ? err.message : String(err)
  if (code === 'P0001') throw new AppError('invalid_state', message, { sqlstate: code })
  if (code === '23505') throw new AppError('idempotency_conflict', message, { sqlstate: code })
  throw err
}

// 编排请求按 requestId 串行：同一事务里先取请求级咨询锁再核对和插入，核对与插入之间没有并发窗口。
// 锁顺序固定为“先租户锁、后请求锁”，避免两个事务交叉等待
async function lockRequest(tx: Tx, requestId: string): Promise<void> {
  await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`j5-request:${requestId}`])
}

// 编排请求必须按 租户 + 动作 核对：同一 requestId 已被别的租户或别的动作用过则拒绝（触发器只是兜底）
async function assertRequestScope(tx: Tx, requestId: string, tenantId: string, action: ProvisionAction): Promise<void> {
  await lockRequest(tx, requestId)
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
// 只接受标准 8-4-4-4-12 写法：PostgreSQL 认为去连字符、加花括号等写法与之相等，但咨询锁键与审计去重按字符串算，必须先统一
const CANONICAL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
function normalizeIds<T extends { tenantId: string; requestId: string }>(raw: T): T {
  const tenantId = raw.tenantId.trim().toLowerCase()
  const requestId = raw.requestId.trim().toLowerCase()
  if (!CANONICAL_UUID.test(tenantId)) throw new AppError('invalid_input', 'tenantId 必须是标准写法的 uuid')
  if (!CANONICAL_UUID.test(requestId)) throw new AppError('invalid_input', 'requestId 必须是标准写法的 uuid')
  return { ...raw, tenantId, requestId }
}

// 64 位哈希作锁键：降低不同租户碰撞到同一把锁而互相排队的概率（碰撞只会排队，不会串租户）
async function lockTenantLifecycle(tx: Tx, tenantId: string): Promise<void> {
  await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`j5-tenant-lifecycle:${tenantId}`])
}

// 本租户存在未到终态（非 SUCCEEDED / FAILED）的 PROVISION 或 RESUME 步骤；调用方须已持有租户级咨询锁
// 开户/恢复步骤的租约：RUNNING 步骤只有 started_at 距数据库 now() 不超过该时长才算“进行中”；
// 超过租约视为崩溃残留，不再挡删除（残留进程之后回来写结果，会被墓碑拒绝）。一律用数据库时间比较
const PROVISION_LEASE_MINUTES = 15
const PROVISION_LEASE_MS = PROVISION_LEASE_MINUTES * 60 * 1000
// 外部调用超时默认 5 分钟，必须明显短于租约：编排不会在租约过期后还在等一个外部调用
const DEFAULT_EXTERNAL_CALL_TIMEOUT_MS = 5 * 60 * 1000

// 超时只是编排不再等，已发出的外部请求可能还在执行：因超时记 FAILED 的开户/恢复步骤在租约内仍算“进行中”，挡住删除
const TIMEOUT_MARK = '外部调用超时'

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
             OR (status = 'RUNNING' AND (started_at IS NULL OR started_at > now() - make_interval(mins => $2::int)))
             OR (status = 'FAILED' AND strpos(last_error, $3) > 0 AND started_at > now() - make_interval(mins => $2::int)))
      LIMIT 1`,
    [tenantId, PROVISION_LEASE_MINUTES, TIMEOUT_MARK],
  )
  return res.rows.length > 0
}

// 本租户存在进行中的 SUSPEND 步骤（PENDING，或租约内的 RUNNING）；调用方须已持有租户级咨询锁。
// 停用起步时一次建好全部系统的步骤，所以“进行中”没有缝隙；开户/恢复遇到它必须拒绝（FIX-M-J5-F N2）
async function hasActiveSuspend(tx: Tx, tenantId: string): Promise<boolean> {
  const res = await tx.query<{ one: number }>(
    `SELECT 1 AS one FROM provision_run
      WHERE tenant_id = $1 AND action = 'SUSPEND'
        AND (status = 'PENDING'
             OR (status = 'RUNNING' AND (started_at IS NULL OR started_at > now() - make_interval(mins => $2::int))))
      LIMIT 1`,
    [tenantId, PROVISION_LEASE_MINUTES],
  )
  return res.rows.length > 0
}

// 该租户任一已采用系统上，“最近一次成功的生命周期动作（PROVISION / SUSPEND / RESUME，按步骤发起时间 created_at）”是 SUSPEND，
// 或存在 SUSPENDED 映射，即视为停用态。按发起时间而不是完成时间排序：晚落地的旧请求不能“赢”过较新的停用。
// 逐系统判断：RESUME 只恢复了一部分时仍为停用态。以 provision_run 为准（商户角色无权写），不看审计。调用方须已持有租户级咨询锁
async function isTenantSuspended(tx: Tx, tenantId: string): Promise<boolean> {
  const res = await tx.query<{ one: number }>(
    `SELECT 1 AS one FROM (
        SELECT DISTINCT ON (p.system) p.system, p.action
          FROM provision_run p
          JOIN oss_component c ON c.key = p.system AND c.kind = 'SYSTEM' AND c.status = 'ADOPTED'
         WHERE p.tenant_id = $1 AND p.action IN ('PROVISION', 'SUSPEND', 'RESUME') AND p.status = 'SUCCEEDED'
         ORDER BY p.system, p.created_at DESC
      ) x
      WHERE x.action = 'SUSPEND'
      UNION ALL
      SELECT 1 FROM ext_tenant_map WHERE tenant_id = $1 AND status = 'SUSPENDED'
      LIMIT 1`,
    [tenantId],
  )
  return res.rows.length > 0
}

// 成功或进行中（PENDING / 租约内 RUNNING）的 SUSPEND 步骤条件，别名 s，租约分钟数占位符由调用方给出
const SUSPEND_LIVE_COND = `(s.status IN ('SUCCEEDED', 'PENDING')
        OR (s.status = 'RUNNING' AND (s.started_at IS NULL OR s.started_at > now() - make_interval(mins => ${PROVISION_LEASE_MINUTES}))))`

// 本请求（租户+动作+requestId）第一步建立之后，是否出现过成功或进行中的 SUSPEND 步骤（R2-1：旧请求不得撤销较新的停用）。调用方须持租户锁
async function suspendAppearedAfterRequestStart(tx: Tx, tenantId: string, action: ProvisionAction, requestId: string): Promise<boolean> {
  const res = await tx.query<{ one: number }>(
    `SELECT 1 AS one FROM provision_run s
      WHERE s.tenant_id = $1 AND s.action = 'SUSPEND' AND ${SUSPEND_LIVE_COND}
        AND s.created_at > (SELECT min(created_at) FROM provision_run WHERE tenant_id = $1 AND action = $2 AND request_id = $3)
      LIMIT 1`,
    [tenantId, action, requestId],
  )
  return res.rows.length > 0
}

// 本步骤发起之后，同系统是否出现过成功或进行中的 SUSPEND，且之后没有成功的 RESUME 盖过它（R2-2：僵尸步骤不得越过停用）。调用方须持租户锁
async function suspendedAfterStepStart(tx: Tx, tenantId: string, runId: string): Promise<boolean> {
  const res = await tx.query<{ one: number }>(
    `SELECT 1 AS one FROM provision_run me
       JOIN provision_run s ON s.tenant_id = me.tenant_id AND s.system = me.system AND s.action = 'SUSPEND'
      WHERE me.id = $2 AND me.tenant_id = $1
        AND s.created_at > COALESCE(me.started_at, me.created_at)
        AND ${SUSPEND_LIVE_COND}
        AND NOT EXISTS (SELECT 1 FROM provision_run r
                         WHERE r.tenant_id = s.tenant_id AND r.system = s.system AND r.action = 'RESUME'
                           AND r.status = 'SUCCEEDED' AND r.created_at > s.created_at)
      LIMIT 1`,
    [tenantId, runId],
  )
  return res.rows.length > 0
}

// 开户/恢复的前置闸门：删除进行中或已删除拒绝；有进行中的停用一律拒绝；开户还须租户未处于停用态（显式 RESUME 才能解除）；
// 恢复请求在其第一步建立之后若出现过 SUSPEND，则该请求作废（须用新 requestId）
async function assertCanProvisionOrResume(tx: Tx, tenantId: string, action: 'PROVISION' | 'RESUME', requestId: string): Promise<void> {
  await assertNoDeleteInProgress(tx, tenantId)
  if (await hasActiveSuspend(tx, tenantId)) {
    throw new AppError('invalid_state', `租户 ${tenantId} 有进行中的停用，暂不允许${action === 'PROVISION' ? '开户' : '恢复'}`)
  }
  if (action === 'RESUME' && !(await hasLifecycleHistory(tx, tenantId))) {
    throw new AppError('invalid_state', `租户 ${tenantId} 从未开户也未停用，没有可恢复的外部对象，请先开户`)
  }
  if (action === 'RESUME' && (await suspendAppearedAfterRequestStart(tx, tenantId, 'RESUME', requestId))) {
    throw new AppError('invalid_state', `租户 ${tenantId} 在本恢复请求之后又被停用，旧恢复请求不得撤销较新的停用，请用新请求恢复`)
  }
  if (action === 'PROVISION' && (await isTenantSuspended(tx, tenantId))) {
    throw new AppError('invalid_state', `租户 ${tenantId} 已停用，开户不能解除停用，请先显式恢复（RESUME）`)
  }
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
}

// 单个系统的“开始”步骤：锁住（租户+动作+请求+系统）已有步骤；已成功则原样返回；否则建/沿用并置 RUNNING。调用方单独事务提交。
// 重入 RUNNING 步骤（租约内的崩溃重跑或并发的另一次执行）一律“接管”：先置 FAILED 再置 RUNNING，attempts 加一、started_at 刷新。
// 幂等键沿用原值，外部按同一个键去重；被接管的旧执行回来写结果时，按 attempts 围栏被挡下（见 finishStep / failStepFenced）
async function beginStep(
  tx: Tx,
  p: { tenantId: string; requestId: string; action: ProvisionAction; system: string; idemKey: string; requestedBy?: string | null; reason: string | null },
): Promise<BeginStepResult> {
  // 先取请求锁再查已有步骤：同号并发进入同一系统时串行，后来者看到前者的步骤并接管，而不是撞唯一约束
  await lockRequest(tx, p.requestId)
  const existingRes = await tx.query<{
    id: string
    status: ProvisionStepStatus
    attempts: number
    idempotency_key: string
    external_ref: string | null
    lease_expired: boolean
  }>(
    `SELECT id, status, attempts, idempotency_key, external_ref,
            (status = 'RUNNING' AND started_at < now() - make_interval(mins => ${PROVISION_LEASE_MINUTES})) AS lease_expired
       FROM provision_run
      WHERE tenant_id = $1 AND action = $2 AND request_id = $3 AND system = $4
      FOR UPDATE`,
    [p.tenantId, p.action, p.requestId, p.system],
  )
  const existing = existingRes.rows[0]
  if (existing?.status === 'SUCCEEDED') {
    return { runId: existing.id, idemKey: existing.idempotency_key, attempts: existing.attempts, done: true, externalRef: existing.external_ref }
  }
  let runId: string
  let idemKey: string
  if (existing) {
    runId = existing.id
    idemKey = existing.idempotency_key
    // 状态不变时触发器不刷新 started_at/attempts，故先置 FAILED 再 RUNNING：续租并换代
    if (existing.status === 'RUNNING') await failStep(tx, runId, existing.lease_expired ? '租约过期' : '被重入接管（上次执行中断或另一次执行并发）')
  } else {
    // 插入前在同一事务里取请求锁并核对租户与动作，核对与插入之间没有并发窗口
    await assertRequestScope(tx, p.requestId, p.tenantId, p.action)
    idemKey = p.idemKey
    const ins = await tx.query<{ id: string }>(
      `INSERT INTO provision_run (tenant_id, request_id, action, system, idempotency_key, requested_by, reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id`,
      [p.tenantId, p.requestId, p.action, p.system, idemKey, p.requestedBy ?? null, p.reason],
    )
    runId = ins.rows[0]?.id ?? ''
  }
  const running = await tx.query<{ attempts: number }>(`UPDATE provision_run SET status = 'RUNNING' WHERE id = $1 RETURNING attempts`, [runId])
  return { runId, idemKey, attempts: running.rows[0]?.attempts ?? 1, done: false, externalRef: null }
}

async function failStep(tx: Tx, runId: string, errMsg: string): Promise<void> {
  await tx.query(`UPDATE provision_run SET status = 'FAILED', last_error = $2 WHERE id = $1`, [runId, errMsg])
}

// 结果围栏：只有步骤仍是 RUNNING 且 attempts 等于本次开始时拿到的值，才算本次执行仍持有该步骤
async function holdsStep(tx: Tx, runId: string, attempts: number): Promise<boolean> {
  const res = await tx.query<{ status: ProvisionStepStatus; attempts: number }>(`SELECT status, attempts FROM provision_run WHERE id = $1 FOR UPDATE`, [runId])
  const row = res.rows[0]
  return row?.status === 'RUNNING' && row.attempts === attempts
}

// 带围栏的成功写入；返回 false 表示已被别的执行接管，本次什么都不写
async function finishStep(tx: Tx, runId: string, attempts: number, externalRef: string | null, result?: Record<string, unknown>): Promise<boolean> {
  const res = await tx.query<{ id: string }>(
    `UPDATE provision_run SET status = 'SUCCEEDED', external_ref = $3, result = coalesce($4::jsonb, result), last_error = NULL
      WHERE id = $1 AND status = 'RUNNING' AND attempts = $2
      RETURNING id`,
    [runId, attempts, externalRef, result ? JSON.stringify(result) : null],
  )
  return res.rows.length > 0
}
// 带围栏的失败写入；被接管时不写（接管者的结果为准）
async function failStepFenced(tx: Tx, runId: string, attempts: number, errMsg: string): Promise<boolean> {
  const res = await tx.query<{ id: string }>(
    `UPDATE provision_run SET status = 'FAILED', last_error = $3 WHERE id = $1 AND status = 'RUNNING' AND attempts = $2 RETURNING id`,
    [runId, attempts, errMsg],
  )
  return res.rows.length > 0
}
// 僵尸步骤落地后补停失败：留一条独立的 SUSPEND 补停步骤（新 request_id，FAILED），同号停用重放时据此对该系统重新调用 suspendTenant。
// 成功的步骤不可改（触发器），所以不改写原 SUSPEND 步骤，而是另记一条可重试的步骤
async function recordBackfillSuspendFailure(
  tx: Tx,
  p: { tenantId: string; system: string; sourceRunId: string; requestedBy?: string | null; errMsg: string },
): Promise<void> {
  await lockTenantLifecycle(tx, p.tenantId)
  const ins = await tx.query<{ id: string }>(
    `INSERT INTO provision_run (tenant_id, request_id, action, system, idempotency_key, requested_by, reason)
     VALUES ($1, gen_random_uuid(), 'SUSPEND', $2, $3, $4, $5)
     RETURNING id`,
    [p.tenantId, p.system, `suspend-backfill:${p.tenantId}:${p.system}:${p.sourceRunId}`, p.requestedBy ?? null, '僵尸步骤落地后补停'],
  )
  const runId = ins.rows[0]?.id ?? ''
  await tx.query(`UPDATE provision_run SET status = 'RUNNING' WHERE id = $1`, [runId])
  await failStep(tx, runId, `补停失败：${p.errMsg}`)
}

// 把该系统上待补停的步骤置 RUNNING 并返回 id；没有待补停步骤返回 null；他人租约内正在补停返回 'busy'。
// 待补停 = 补停步骤未成功，且之后没有成功的 RESUME 盖过它
async function claimBackfillSuspend(tx: Tx, tenantId: string, system: string): Promise<string | null | 'busy'> {
  await lockTenantLifecycle(tx, tenantId)
  const res = await tx.query<{ id: string; status: ProvisionStepStatus; lease_active: boolean }>(
    `SELECT b.id, b.status,
            (b.status = 'RUNNING' AND b.started_at > now() - make_interval(mins => ${PROVISION_LEASE_MINUTES})) AS lease_active
       FROM provision_run b
      WHERE b.tenant_id = $1 AND b.system = $2 AND b.action = 'SUSPEND' AND b.status <> 'SUCCEEDED'
        AND b.idempotency_key LIKE 'suspend-backfill:%'
        AND NOT EXISTS (SELECT 1 FROM provision_run r
                         WHERE r.tenant_id = b.tenant_id AND r.system = b.system AND r.action = 'RESUME'
                           AND r.status = 'SUCCEEDED' AND r.created_at > b.created_at)
      ORDER BY b.created_at ASC LIMIT 1`,
    [tenantId, system],
  )
  const row = res.rows[0]
  if (!row) return null
  if (row.lease_active) return 'busy'
  if (row.status === 'RUNNING') await failStep(tx, row.id, '租约过期')
  await tx.query(`UPDATE provision_run SET status = 'RUNNING' WHERE id = $1`, [row.id])
  return row.id
}

// 本请求（租户+SUSPEND+requestId）的步骤之后，是否已有成功的 RESUME：有则未完成的旧停用请求作废（与 R2-1 对称）。
// 全部步骤都已成功的旧停用请求重放只原样返回已记的结果（不调外部、不改映射），不算作废
async function resumeSucceededAfterSuspendRequest(tx: Tx, tenantId: string, requestId: string): Promise<boolean> {
  const res = await tx.query<{ one: number }>(
    `SELECT 1 AS one FROM provision_run s
       JOIN provision_run r ON r.tenant_id = s.tenant_id AND r.action = 'RESUME' AND r.status = 'SUCCEEDED' AND r.created_at > s.created_at
      WHERE s.tenant_id = $1 AND s.action = 'SUSPEND' AND s.request_id = $2
        AND EXISTS (SELECT 1 FROM provision_run u
                     WHERE u.tenant_id = $1 AND u.action = 'SUSPEND' AND u.request_id = $2 AND u.status <> 'SUCCEEDED')
      LIMIT 1`,
    [tenantId, requestId],
  )
  return res.rows.length > 0
}
// 租户有过开户或停用的成功步骤，或有未删除的映射：才有“恢复”可言（L2：从未开户的租户直接 RESUME 不得在外部建对象）
async function hasLifecycleHistory(tx: Tx, tenantId: string): Promise<boolean> {
  const res = await tx.query<{ one: number }>(
    `SELECT 1 AS one FROM provision_run WHERE tenant_id = $1 AND action IN ('PROVISION', 'SUSPEND') AND status = 'SUCCEEDED'
     UNION ALL
     SELECT 1 FROM ext_tenant_map WHERE tenant_id = $1 AND status <> 'DELETED'
     LIMIT 1`,
    [tenantId],
  )
  return res.rows.length > 0
}
// 重放停用时对已成功的系统重新补停：有待补停步骤就重新调用 suspendTenant，成功则收口，失败则保持待补停并返回 false
async function retryBackfillSuspend(db: Db, sysCtx: SystemCtx, tenantId: string, system: string, adapter: TenantDataLifecycle): Promise<boolean> {
  const claimed = await db.asSystem(sysCtx, (tx) => claimBackfillSuspend(tx, tenantId, system))
  if (claimed === null) return true
  if (claimed === 'busy') return false
  try {
    await adapter.suspendTenant(tenantId)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    await db.asSystem(sysCtx, (tx) => failStep(tx, claimed, `补停失败：${msg}`))
    return false
  }
  await db.asSystem(sysCtx, (tx) => tx.query(`UPDATE provision_run SET status = 'SUCCEEDED', last_error = NULL WHERE id = $1`, [claimed]))
  return true
}

const SUPERSEDED_MSG = '该步骤已被另一次执行接管，本次结果未写入'
const ZOMBIE_PROVISION_MSG = '开户步骤发起后租户已被停用，结果作废'

// 成功审计每个请求只写一次（重放不重复写）。去重只认系统员工账号以 SYSTEM 身份写的行：
// 商户角色能向本租户 audit_log 追加任意 action/actor_type，但 staff_id 由触发器按会话盖成空，伪造不了系统员工
async function auditOncePerRequest(tx: Tx, requestId: string, input: Parameters<typeof appendPlatformAudit>[1]): Promise<void> {
  const dup = await tx.query<{ one: number }>(
    `SELECT 1 AS one FROM audit_log
      WHERE tenant_id = $1 AND action = $2 AND metadata->>'requestId' = $3 AND actor_type = 'SYSTEM' AND staff_id = $4::uuid
      LIMIT 1`,
    [input.tenantId ?? null, input.action, requestId, SYSTEM_STAFF_ID],
  )
  if (dup.rows.length > 0) return
  await appendPlatformAudit(tx, input)
}

function withTimeout<T>(work: Promise<T> | T, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} ${TIMEOUT_MARK}（${ms} ms）`)), ms)
  })
  return Promise.race([Promise.resolve(work), timeout]).finally(() => {
    if (timer) clearTimeout(timer)
  })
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
export function createPgOssGovernanceService(opts: { db: Db; suite: PlatformAdapterSuite; externalCallTimeoutMs?: number }): PgOssGovernanceService {
  const { db, suite } = opts
  const externalCallTimeoutMs = opts.externalCallTimeoutMs ?? DEFAULT_EXTERNAL_CALL_TIMEOUT_MS
  if (!Number.isFinite(externalCallTimeoutMs) || externalCallTimeoutMs <= 0 || externalCallTimeoutMs >= PROVISION_LEASE_MS) {
    throw new AppError('invalid_input', `externalCallTimeoutMs 必须是正数且小于 ${PROVISION_LEASE_MINUTES} 分钟租约`)
  }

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
      const sys = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> => db.asSystem(scopedSysCtx, fn).catch(mapDbError)
      const targetKeys = await sys(async (tx) => {
        // 锁顺序：先租户锁（闸门内取）、后请求锁
        await assertCanProvisionOrResume(tx, input.tenantId, 'PROVISION', input.requestId)
        await assertRequestScope(tx, input.requestId, input.tenantId, 'PROVISION')
        const compRes = await tx.query<{ key: string }>(`SELECT key FROM oss_component WHERE kind = 'SYSTEM' AND status = 'ADOPTED' ORDER BY key ASC`)
        return compRes.rows.map((r) => r.key).filter((k) => MANAGED_BY_DB_KEY.has(k))
      })
      const steps: ProvisionStepSummary[] = []

      for (const sysKey of targetKeys) {
        const descriptor = MANAGED_BY_DB_KEY.get(sysKey)
        if (!descriptor) continue

        // 第一步（独立事务，先提交）：按 租户 + 动作 + requestId + 系统 找步骤，没有就建，置 RUNNING。
        // 本租户该系统已有有效映射时不再调外部：ACTIVE 直接沿用已有外部编号记成功，SUSPENDED 记失败（须先恢复）
        const begin = await sys(async (tx) => {
          await assertCanProvisionOrResume(tx, input.tenantId, 'PROVISION', input.requestId)
          const b = await beginStep(tx, {
            tenantId: input.tenantId,
            requestId: input.requestId,
            action: 'PROVISION',
            system: sysKey,
            idemKey: `prov:${input.tenantId}:${input.requestId}:${sysKey}`,
            requestedBy: input.requestedBy,
            reason: null,
          })
          if (b.done) return { b, reuse: null as ProvisionStepSummary | null }
          const mapRes = await tx.query<{ external_id: string; status: ExtMappingStatus }>(
            `SELECT external_id, status FROM ext_tenant_map
              WHERE tenant_id = $1 AND system = $2 AND object_kind = $3 AND status <> 'DELETED' FOR UPDATE`,
            [input.tenantId, sysKey, descriptor.objectKind],
          )
          const live = mapRes.rows[0]
          if (live?.status === 'ACTIVE') {
            await finishStep(tx, b.runId, b.attempts, live.external_id, { reusedMapping: true })
            return { b, reuse: { system: sysKey, status: 'SUCCEEDED', attempts: b.attempts, externalId: live.external_id } as ProvisionStepSummary }
          }
          if (live?.status === 'SUSPENDED') {
            const msg = `${sysKey} 的映射已停用，须先恢复，不能重复开户`
            await failStep(tx, b.runId, msg)
            return { b, reuse: { system: sysKey, status: 'FAILED', attempts: b.attempts, error: msg } as ProvisionStepSummary }
          }
          return { b, reuse: null as ProvisionStepSummary | null }
        })
        if (begin.b.done) {
          steps.push({ system: sysKey, status: 'SUCCEEDED', attempts: begin.b.attempts, externalId: begin.b.externalRef ?? undefined })
          continue
        }
        if (begin.reuse) {
          steps.push(begin.reuse)
          continue
        }
        const b = begin.b

        const adapter = descriptor.selectAdapter(suite)
        let externalId = ''
        let errMsg: string | null = null
        try {
          const provisioned = await withTimeout(adapter.provisionTenant(input.tenantId, b.idemKey), externalCallTimeoutMs, sysKey)
          externalId = provisioned.externalOrgId
          if (typeof externalId !== 'string' || externalId.trim().length === 0) {
            errMsg = `${sysKey} 返回的外部编号为空`
          }
        } catch (err) {
          errMsg = err instanceof Error ? err.message : String(err)
        }

        // 第二步（新事务）：按 attempts 围栏记结果与映射
        if (errMsg === null) {
          const outcome = await sys(async (tx): Promise<ProvisionStepSummary & { zombie?: boolean }> => {
            // 结果事务里再查一次：开户与删除互斥，避免外部已建对象后映射写在删除之后
            await assertNoDeleteInProgress(tx, input.tenantId)
            if (!(await holdsStep(tx, b.runId, b.attempts))) {
              return { system: sysKey, status: 'RUNNING', attempts: b.attempts, error: SUPERSEDED_MSG }
            }
            // 本步骤发起后若出现过停用（僵尸开户在停用之后才返回）：该步记失败，不写映射（R2-2）
            if (await suspendedAfterStepStart(tx, input.tenantId, b.runId)) {
              await failStepFenced(tx, b.runId, b.attempts, ZOMBIE_PROVISION_MSG)
              return { system: sysKey, status: 'FAILED', attempts: b.attempts, error: ZOMBIE_PROVISION_MSG, zombie: true }
            }
            const mapRes = await tx.query<{ external_id: string }>(
              `SELECT external_id FROM ext_tenant_map
                WHERE tenant_id = $1 AND system = $2 AND object_kind = $3 AND status <> 'DELETED' FOR UPDATE`,
              [input.tenantId, sysKey, descriptor.objectKind],
            )
            const existing = mapRes.rows[0]
            // 外部返回的编号已挂在别的租户名下：严重的串租户信号。记该系统失败并留审计（不写对方租户信息），其余系统照常
            const foreign = await tx.query<{ one: number }>(
              `SELECT 1 AS one FROM ext_tenant_map WHERE system = $1 AND object_kind = $2 AND external_id = $3 AND tenant_id <> $4 LIMIT 1`,
              [sysKey, descriptor.objectKind, externalId, input.tenantId],
            )
            if (foreign.rows.length > 0) {
              const msg = `${sysKey} 外部返回的编号 ${externalId} 已属于别的租户，拒绝映射`
              await failStepFenced(tx, b.runId, b.attempts, msg)
              await appendPlatformAudit(tx, {
                tenantId: input.tenantId,
                actorType: 'SYSTEM',
                action: 'j5.tenant.cross_tenant_external_id',
                targetType: 'tenant',
                targetId: input.tenantId,
                metadata: { requestId: input.requestId, system: sysKey, externalId },
              })
              return { system: sysKey, status: 'FAILED', attempts: b.attempts, error: msg }
            }
            if (existing && existing.external_id !== externalId) {
              // 外部给了一个新对象，而本租户该系统已有映射：新对象是孤儿，记失败并留审计供运营清理，已有映射不动
              const msg = `${sysKey} 外部返回新对象 ${externalId}，与已有映射 ${existing.external_id} 不一致，疑似孤儿对象`
              await failStepFenced(tx, b.runId, b.attempts, msg)
              await appendPlatformAudit(tx, {
                tenantId: input.tenantId,
                actorType: 'SYSTEM',
                action: 'j5.tenant.orphan_detected',
                targetType: 'tenant',
                targetId: input.tenantId,
                metadata: { requestId: input.requestId, system: sysKey, orphanExternalId: externalId, existingExternalId: existing.external_id },
              })
              return { system: sysKey, status: 'FAILED', attempts: b.attempts, error: msg }
            }
            await finishStep(tx, b.runId, b.attempts, externalId)
            if (!existing) {
              await tx.query(
                `INSERT INTO ext_tenant_map (tenant_id, system, object_kind, external_id, status, last_run_id)
                 VALUES ($1, $2, $3, $4, 'ACTIVE', $5)`,
                [input.tenantId, sysKey, descriptor.objectKind, externalId, b.runId],
              )
            }
            return { system: sysKey, status: 'SUCCEEDED', attempts: b.attempts, externalId }
          })
          if (outcome.zombie) {
            // 外部已被这次迟到的开户重新写入：对该系统补停，然后中止后续系统，不报完成
            try {
              await adapter.suspendTenant(input.tenantId)
            } catch (err) {
              // 补停失败：留一条可重试的补停步骤，同号停用重放会对该系统重新调用 suspendTenant
              const msg = err instanceof Error ? err.message : String(err)
              await sys((tx) =>
                recordBackfillSuspendFailure(tx, {
                  tenantId: input.tenantId,
                  system: sysKey,
                  sourceRunId: b.runId,
                  requestedBy: input.requestedBy,
                  errMsg: msg,
                }),
              )
            }
            const { zombie: _zombie, ...summary } = outcome
            steps.push(summary)
            break
          }
          steps.push(outcome)
        } else {
          const failMsg = errMsg
          const wrote = await sys((tx) => failStepFenced(tx, b.runId, b.attempts, failMsg))
          steps.push(
            wrote
              ? { system: sysKey, status: 'FAILED', attempts: b.attempts, error: failMsg }
              : { system: sysKey, status: 'RUNNING', attempts: b.attempts, error: SUPERSEDED_MSG },
          )
        }
      }

      // 本请求若还有未到终态的步骤（含已不在 ADOPTED 目标里的系统），不报告完成
      const unfinished = await sys(async (tx) => {
        const res = await tx.query<{ c: number }>(
          `SELECT count(*)::int AS c FROM provision_run
            WHERE tenant_id = $1 AND action = 'PROVISION' AND request_id = $2 AND status NOT IN ('SUCCEEDED', 'FAILED')`,
          [input.tenantId, input.requestId],
        )
        return res.rows[0]?.c ?? 0
      })
      const completed = steps.length > 0 && steps.every((s) => s.status === 'SUCCEEDED') && unfinished === 0
      if (completed) {
        await sys((tx) =>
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
      const sys = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> => db.asSystem(scopedSysCtx, fn).catch(mapDbError)
      const targetStatus: ExtMappingStatus = input.action === 'SUSPEND' ? 'SUSPENDED' : 'ACTIVE'

      const maps = await sys(async (tx) => {
        // 锁顺序：先租户锁（闸门内取）、后请求锁
        if (input.action === 'RESUME') await assertCanProvisionOrResume(tx, input.tenantId, 'RESUME', input.requestId)
        else {
          // 停用：已删除/删除进行中拒绝（N5）；与同租户进行中的开户/恢复互斥（N2），被拒时不建步骤、不调外部
          await assertNoDeleteInProgress(tx, input.tenantId)
          if (await resumeSucceededAfterSuspendRequest(tx, input.tenantId, input.requestId)) {
            throw new AppError('invalid_state', `停用请求 ${input.requestId} 之后租户已成功恢复，旧停用请求不得重放，请用新请求停用`)
          }
          if (await hasActiveProvisionOrResume(tx, input.tenantId)) {
            throw new AppError('invalid_state', `租户 ${input.tenantId} 有进行中的开户或恢复，暂不允许停用`)
          }
        }
        await assertRequestScope(tx, input.requestId, input.tenantId, input.action)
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
        const compStatus = new Map(compRes.rows.map((c) => [c.key, c.status]))
        // 没有映射的系统恢复时沿用该系统最近一次开户步骤的幂等键，让外部按同一个键去重，不另建对象
        const provKeyRes =
          input.action === 'RESUME'
            ? await tx.query<{ system: string; idempotency_key: string }>(
                `SELECT DISTINCT ON (system) system, idempotency_key FROM provision_run
                  WHERE tenant_id = $1 AND action = 'PROVISION' ORDER BY system, created_at DESC`,
                [input.tenantId],
              )
            : { rows: [] as { system: string; idempotency_key: string }[] }
        // 停用在同一事务里一次建好全部可停用系统的步骤（RUNNING，持租户锁），开户/恢复从此刻起被拒，没有缝隙
        const suspendBegins = new Map<string, BeginStepResult>()
        if (input.action === 'SUSPEND') {
          for (const d of MANAGED_R1_SYSTEMS) {
            const cs = compStatus.get(d.dbKey)
            if (cs !== 'ADOPTED' && cs !== 'RETIRED') continue
            suspendBegins.set(
              d.dbKey,
              await beginStep(tx, {
                tenantId: input.tenantId,
                requestId: input.requestId,
                action: 'SUSPEND',
                system: d.dbKey,
                idemKey: `suspend:${input.tenantId}:${input.requestId}:${d.dbKey}`,
                requestedBy: input.requestedBy,
                reason: input.reason?.trim() ?? null,
              }),
            )
          }
        }
        return { rows: mapsRes.rows, compStatus, suspendBegins, provisionKeys: new Map(provKeyRes.rows.map((r) => [r.system, r.idempotency_key])) }
      })

      const updatedSystems: string[] = []
      const failedSystems: string[] = []

      const mapBySystem = new Map(maps.rows.map((m) => [m.system, m]))
      // 停用与恢复都遍历全部受管系统：外部可能已建出对象却没留映射，从未开户就被停用的租户也要有恢复的出路（R2-4）；
      // 恢复也覆盖停用过但没有映射的系统
      const targets = MANAGED_R1_SYSTEMS.map((d) => d.dbKey)

      for (const system of targets) {
        const mapRow = mapBySystem.get(system)
        const compStatus = maps.compStatus.get(system)
        if (input.action === 'RESUME' && compStatus !== 'ADOPTED') continue
        const descriptor = MANAGED_BY_DB_KEY.get(system)
        if (!descriptor) continue
        // 停用遍历全部受管系统；触发器（0145）对 ADOPTED 与 RETIRED 都允许停用编排，
        // 只有 CANDIDATE/REJECTED 等会被拦下，这里先判断，记为该系统失败，其余系统照常
        if (input.action === 'SUSPEND' && compStatus !== 'ADOPTED' && compStatus !== 'RETIRED') {
          failedSystems.push(system)
          continue
        }

        const begin =
          maps.suspendBegins.get(system) ??
          (await sys(async (tx) => {
            if (input.action === 'RESUME') await assertCanProvisionOrResume(tx, input.tenantId, 'RESUME', input.requestId)
            return beginStep(tx, {
              tenantId: input.tenantId,
              requestId: input.requestId,
              action: input.action,
              system,
              idemKey: `${input.action.toLowerCase()}:${input.tenantId}:${input.requestId}:${system}`,
              requestedBy: input.requestedBy,
              reason: input.reason?.trim() ?? null,
            })
          }))
        if (begin.done) {
          if (input.action === 'SUSPEND') {
            // 该系统有僵尸落地后补停失败的记录：重放时重新补停，成功才算该系统已停用
            const retried = await retryBackfillSuspend(db, scopedSysCtx, input.tenantId, system, descriptor.selectAdapter(suite))
            if (!retried) {
              failedSystems.push(system)
              continue
            }
          }
          updatedSystems.push(system)
          continue
        }

        const adapter = descriptor.selectAdapter(suite)
        let errMsg: string | null = null
        let resumedRef: string | null = null
        try {
          if (input.action === 'SUSPEND') {
            await withTimeout(adapter.suspendTenant(input.tenantId), externalCallTimeoutMs, system)
          } else {
            const key = mapRow ? begin.idemKey : (maps.provisionKeys.get(system) ?? begin.idemKey)
            const r = await withTimeout(adapter.provisionTenant(input.tenantId, key), externalCallTimeoutMs, system)
            resumedRef = typeof r?.externalOrgId === 'string' && r.externalOrgId.trim() ? r.externalOrgId : null
          }
        } catch (err) {
          errMsg = err instanceof Error ? err.message : String(err)
        }

        if (errMsg === null) {
          const outcome = await sys(async (tx): Promise<'ok' | 'fail' | 'zombie'> => {
            if (input.action === 'RESUME') await assertNoDeleteInProgress(tx, input.tenantId)
            if (!(await holdsStep(tx, begin.runId, begin.attempts))) return 'fail'
            // 本恢复步骤发起后若出现过停用：该步记失败，不改映射（R2-2）
            if (input.action === 'RESUME' && (await suspendedAfterStepStart(tx, input.tenantId, begin.runId))) {
              await failStepFenced(tx, begin.runId, begin.attempts, '恢复步骤发起后租户已被停用，结果作废')
              return 'zombie'
            }
            // 恢复时外部返回的编号与已有映射不一致：按孤儿处理，记失败并留审计，映射不动
            if (input.action === 'RESUME' && mapRow && resumedRef && resumedRef !== mapRow.external_id) {
              const msg = `${system} 恢复时外部返回新对象 ${resumedRef}，与已有映射 ${mapRow.external_id} 不一致，疑似孤儿对象`
              await failStepFenced(tx, begin.runId, begin.attempts, msg)
              await appendPlatformAudit(tx, {
                tenantId: input.tenantId,
                actorType: 'SYSTEM',
                action: 'j5.tenant.orphan_detected',
                targetType: 'tenant',
                targetId: input.tenantId,
                metadata: { requestId: input.requestId, system, orphanExternalId: resumedRef, existingExternalId: mapRow.external_id },
              })
              return 'fail'
            }
            await finishStep(tx, begin.runId, begin.attempts, mapRow?.external_id ?? resumedRef)
            if (mapRow) {
              // 收尾时重新读当前映射（不用开始时的快照）：并发删除已置 DELETED 的就不再改
              const cur = await tx.query<{ status: ExtMappingStatus }>(`SELECT status FROM ext_tenant_map WHERE id = $1 FOR UPDATE`, [mapRow.id])
              const curStatus = cur.rows[0]?.status
              if (curStatus && curStatus !== 'DELETED' && curStatus !== targetStatus) {
                await tx.query(`UPDATE ext_tenant_map SET status = $2, last_run_id = $3 WHERE id = $1`, [mapRow.id, targetStatus, begin.runId])
              }
            }
            return 'ok'
          })
          if (outcome === 'zombie') {
            try {
              await adapter.suspendTenant(input.tenantId)
            } catch (err) {
              // 补停失败：留一条可重试的补停步骤，同号停用重放会对该系统重新调用 suspendTenant
              const msg = err instanceof Error ? err.message : String(err)
              await sys((tx) =>
                recordBackfillSuspendFailure(tx, { tenantId: input.tenantId, system, sourceRunId: begin.runId, requestedBy: input.requestedBy, errMsg: msg }),
              )
            }
            failedSystems.push(system)
            break
          }
          if (outcome === 'ok') updatedSystems.push(system)
          else failedSystems.push(system)
        } else {
          const failMsg = errMsg
          await sys((tx) => failStepFenced(tx, begin.runId, begin.attempts, failMsg))
          failedSystems.push(system)
        }
      }

      const completed = failedSystems.length === 0
      if (completed && updatedSystems.length > 0) {
        await sys((tx) =>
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
            const exists = await withTimeout(adapter.hasAnyTenantData(input.tenantId), externalCallTimeoutMs, mapRow.system)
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
        .catch(mapDbError)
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
          await db.asSystem(scopedSysCtx, async (tx) => {
            await tx.query(
              `UPDATE provision_run
                  SET status = 'SUCCEEDED', external_ref = $2, result = $3::jsonb, last_error = NULL
                WHERE id = $1`,
              [begin.runId, ex.exportId, JSON.stringify({ exportedCount: ex.exportedCount, exportId: ex.exportId, sha256: ex.sha256 })],
            )
          })
          exportedSystems.push({
            system: sysKey,
            exportId: ex.exportId,
            sha256: ex.sha256,
            exportedCount: ex.exportedCount,
            runId: begin.runId,
            records: ex.records,
          })
        } else {
          await db.asSystem(scopedSysCtx, (tx) => failStep(tx, begin.runId, errMsg ?? 'unknown'))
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
      const sys = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> => db.asSystem(scopedSysCtx, fn).catch(mapDbError)

      // 起步事务：取租户级咨询锁后一次建好全部受管系统的 DELETE 步骤（RUNNING），
      // 从此刻起开户/恢复被 assertNoDeleteInProgress 拒绝，直到所有步骤 SUCCEEDED
      const started = await sys(async (tx) => {
        await lockTenantLifecycle(tx, input.tenantId)
        await assertRequestScope(tx, input.requestId, input.tenantId, 'DELETE')
        // 与进行中的开户/恢复互斥：必须在建 DELETE 步骤之前、同一事务内判断，被拒则整事务回滚、不留任何步骤。
        // 注意：开户进程若崩溃，残留的 RUNNING 步骤只在租约（PROVISION_LEASE_MINUTES）内挡删除，过期后不再阻塞。
        if (await hasActiveProvisionOrResume(tx, input.tenantId)) {
          throw new AppError('invalid_state', `租户 ${input.tenantId} 有进行中的开户或恢复，暂不允许删除`)
        }
        const compRes = await tx.query<{ key: string; status: OssComponentStatus }>(`SELECT key, status FROM oss_component WHERE kind = 'SYSTEM'`)
        const compStatus = new Map(compRes.rows.map((c) => [c.key, c.status]))
        if (await hasActiveExport(tx, input.tenantId)) {
          throw new AppError('invalid_state', `租户 ${input.tenantId} 有进行中的导出，暂不允许删除`)
        }
        const out: { descriptor: ManagedSystemDescriptor; begin: BeginStepResult }[] = []
        const blocked: string[] = []
        // J5-09：遍历全部受管系统，不只看已有映射；外部可能已建出对象却没留映射
        for (const descriptor of MANAGED_R1_SYSTEMS) {
          const status = compStatus.get(descriptor.dbKey)
          if (status !== 'ADOPTED' && status !== 'RETIRED') {
            // 组件不在采用或退出状态时触发器会拒绝建步骤：先判断，记为该系统失败，其余系统照常（已成功的旧步骤仍算数）
            const prior = await tx.query<{ id: string; external_ref: string | null }>(
              `SELECT id, external_ref FROM provision_run WHERE tenant_id = $1 AND action = 'DELETE' AND request_id = $2 AND system = $3 AND status = 'SUCCEEDED'`,
              [input.tenantId, input.requestId, descriptor.dbKey],
            )
            const done = prior.rows[0]
            if (done) {
              out.push({ descriptor, begin: { runId: done.id, idemKey: '', attempts: 0, done: true, externalRef: done.external_ref } })
            } else {
              blocked.push(descriptor.dbKey)
            }
            continue
          }
          const begin = await beginStep(tx, {
            tenantId: input.tenantId,
            requestId: input.requestId,
            action: 'DELETE',
            system: descriptor.dbKey,
            idemKey: `del:${input.tenantId}:${input.requestId}:${descriptor.dbKey}`,
            requestedBy: input.requestedBy,
            reason,
          })
          out.push({ descriptor, begin })
        }
        return { out, blocked }
      })

      const deletedSystems: { system: string; proofId: string; runId: string }[] = []
      const failedSystems: string[] = [...started.blocked]

      // 清理并复核：外部仍报告有数据就算失败
      const purgeAndVerify = async (
        descriptor: ManagedSystemDescriptor,
      ): Promise<{ ok: true; purged: { deletedCount: number; proofId: string } } | { ok: false; error: string }> => {
        const adapter = descriptor.selectAdapter(suite)
        try {
          const purged = await withTimeout(adapter.purgeTenantData(input.tenantId), externalCallTimeoutMs, descriptor.dbKey)
          if (await withTimeout(adapter.hasAnyTenantData(input.tenantId), externalCallTimeoutMs, descriptor.dbKey)) {
            return { ok: false, error: `${descriptor.dbKey} 清理后复核仍有租户数据` }
          }
          return { ok: true, purged }
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : String(err) }
        }
      }
      const liveMappingIds = async (tx: Tx, sysKey: string): Promise<string[]> => {
        const live = await tx.query<{ id: string }>(`SELECT id FROM ext_tenant_map WHERE tenant_id = $1 AND system = $2 AND status <> 'DELETED' FOR UPDATE`, [
          input.tenantId,
          sysKey,
        ])
        return live.rows.map((r) => r.id)
      }

      for (const { descriptor, begin } of started.out) {
        const sysKey = descriptor.dbKey
        if (begin.done) {
          // 同号重放已完成的删除：外部可能被僵尸调用重新写入，必须复核（N3）；若仍有残留映射（R3）也要再清理复核。
          // 复核有残留就补删，补删后仍有残留则报未完成；通过后把残留映射置 DELETED，同号重跑因此能收敛
          const hasLeftover = await sys(async (tx) => (await liveMappingIds(tx, sysKey)).length > 0)
          let needPurge = hasLeftover
          if (!needPurge) {
            try {
              needPurge = await withTimeout(descriptor.selectAdapter(suite).hasAnyTenantData(input.tenantId), externalCallTimeoutMs, sysKey)
            } catch {
              failedSystems.push(sysKey)
              continue
            }
          }
          if (needPurge) {
            const r = await purgeAndVerify(descriptor)
            if (!r.ok) {
              failedSystems.push(sysKey)
              continue
            }
          }
          if (hasLeftover) {
            await sys(async (tx) => {
              for (const id of await liveMappingIds(tx, sysKey)) {
                await tx.query(`UPDATE ext_tenant_map SET status = 'DELETED', last_run_id = $2 WHERE id = $1`, [id, begin.runId])
              }
            })
          }
          deletedSystems.push({ system: sysKey, proofId: begin.externalRef ?? `proof-${sysKey}`, runId: begin.runId })
          continue
        }

        const r = await purgeAndVerify(descriptor)
        if (r.ok) {
          const proof = r.purged
          const ok = await sys(async (tx) => {
            if (!(await finishStep(tx, begin.runId, begin.attempts, proof.proofId, { deletedCount: proof.deletedCount, proofId: proof.proofId }))) return false
            // 在结果事务里重新读该系统当前的全部有效映射并加锁（不用开始时的快照），逐条置 DELETED
            for (const id of await liveMappingIds(tx, sysKey)) {
              await tx.query(`UPDATE ext_tenant_map SET status = 'DELETED', last_run_id = $2 WHERE id = $1`, [id, begin.runId])
            }
            return true
          })
          if (ok) deletedSystems.push({ system: sysKey, proofId: proof.proofId, runId: begin.runId })
          else failedSystems.push(sysKey)
        } else {
          const failMsg = r.error
          await sys((tx) => failStepFenced(tx, begin.runId, begin.attempts, failMsg))
          failedSystems.push(sysKey)
        }
      }

      // 兜底：仍有非 DELETED 映射的系统记为失败（不让 failedSystems 为空却报告未完成）；同号重跑会对它们再清理复核
      const leftoverSystems = await sys(async (tx) => {
        const res = await tx.query<{ system: string }>(
          `SELECT DISTINCT system FROM ext_tenant_map WHERE tenant_id = $1 AND status <> 'DELETED' ORDER BY system`,
          [input.tenantId],
        )
        return res.rows.map((r) => r.system)
      })
      for (const s of leftoverSystems) if (!failedSystems.includes(s)) failedSystems.push(s)

      let completed = failedSystems.length === 0
      if (completed && deletedSystems.length > 0) {
        // 收尾事务（持租户锁）：再确认没有进行中的开户/恢复与未删映射，才写删除审计（即墓碑）；否则不报告完成
        completed = await sys(async (tx) => {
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

    async abandonStaleSteps(ctx, rawInput) {
      const input = normalizeIds(rawInput)
      const reason = rawInput.reason?.trim() ?? ''
      if (!reason) {
        throw new AppError('invalid_input', '放弃编排步骤必须提供 reason')
      }
      if (!PROVISION_ACTIONS.includes(input.action)) {
        throw new AppError('invalid_input', `未知的编排动作: ${String(input.action)}`)
      }
      return db
        .asPlatform({ ...ctx, tenantId: input.tenantId }, async (tx) => {
          // 只放弃本租户、本请求、本动作下租约已过期的 RUNNING 步骤；租约内的仍可能有执行在跑，不动
          const res = await tx.query<{ system: string }>(
            `UPDATE provision_run SET status = 'FAILED', last_error = $5
              WHERE tenant_id = $1 AND request_id = $2 AND action = $3 AND status = 'RUNNING'
                AND started_at < now() - make_interval(mins => $4::int)
              RETURNING system`,
            [input.tenantId, input.requestId, input.action, PROVISION_LEASE_MINUTES, `运营放弃：${reason}`],
          )
          const abandonedSystems = res.rows.map((r) => r.system).sort()
          if (abandonedSystems.length > 0) {
            await appendPlatformAudit(tx, {
              tenantId: input.tenantId,
              actorType: 'STAFF',
              action: 'j5.step.abandoned',
              targetType: 'tenant',
              targetId: input.tenantId,
              metadata: { requestId: input.requestId, action: input.action, systems: abandonedSystems },
            })
          }
          return { abandonedSystems }
        })
        .catch(mapDbError)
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
          await db.asSystem(scopedSysCtx, async (tx) => {
            await tx.query(
              `UPDATE provision_run
                  SET status = 'SUCCEEDED', external_ref = $2, result = $3::jsonb, last_error = NULL
                WHERE id = $1`,
              [begin.runId, done.proofId, JSON.stringify({ purgedCount: done.purgedCount, cutoff, proofId: done.proofId })],
            )
          })
          purgedSystems.push({ system: sysKey, purgedCount: done.purgedCount, proofId: done.proofId, runId: begin.runId, cutoff })
        } else {
          await db.asSystem(scopedSysCtx, (tx) => failStep(tx, begin.runId, errMsg ?? 'unknown'))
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
