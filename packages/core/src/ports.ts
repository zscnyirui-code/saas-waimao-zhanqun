// 模块之间的接口类型。业务模块只依赖这些接口，不直接读别的模块的表、不直接调外部系统。
// 这里只有类型；实现分别在各自的包里（事实账本、钱包、网关、工作流、通知、审计），由应用启动时装配。
// 冻结之后只加不改；要改，写架构决定记录。

import type { AdminLocale } from './locale.ts'
import type { Permission, Role, TrustLevel } from './authz.ts'
import type { DataLevel } from './data-level.ts'
import type { Actor, DomainEvent, EventType } from './events.ts'
import type { FactRiskLevel, FactStatus, FactSubjectType, FactValue } from './fact.ts'

// ---------------------------------------------------------------- 请求上下文

/** 一次商户请求的上下文：由登录会话和所选租户得出，传给每个领域服务 */
export interface TenantContext {
  tenantId: string
  userId: string
  membershipId: string
  role: Role
  /** 单独授权给这个成员的权限 */
  grants: readonly Permission[]
  trustLevel: TrustLevel
  locale: AdminLocale
  /** 用户时区（IANA），时间按它显示 */
  timeZone: string
  requestId: string
  ip: string | null
  /** 发起者当时所在的国家（模型路由用，H1-09） */
  country: string | null
}

/** 后台任务与工作流的上下文：没有登录用户，但一定有租户 */
export interface SystemContext {
  tenantId: string
  actor: Actor
  requestId: string
}

export interface Clock {
  now(): Date
}
export interface IdGenerator {
  uuid(): string
}

// ---------------------------------------------------------------- 审计与事件

export interface AuditEntry {
  tenantId: string | null
  actor: Actor
  /** 例如 fact.confirm、release.publish、domain.add */
  action: string
  targetType: string
  targetId: string | null
  ip?: string | null
  /** 不放个人数据和正文 */
  metadata?: Record<string, unknown>
}

/** 审计日志（I3）：只增不改。关键动作必须和业务变更在同一个事务里写。 */
export interface AuditSink {
  record(entry: AuditEntry): Promise<void>
}

/** 事件发件箱：和业务变更在同一个事务里写入，由投递器异步送给订阅者，至少一次 */
export interface EventOutbox {
  publish<T extends EventType>(event: DomainEvent<T>): Promise<void>
}

// ---------------------------------------------------------------- 事实账本

export interface FactRecord {
  id: string
  subjectType: FactSubjectType
  subjectId: string | null
  attributeKey: string
  value: FactValue
  status: FactStatus
  riskLevel: FactRiskLevel
  validUntil: string | null
}

/** 别的模块读事实只经这个接口；写入、确认只在事实账本模块里 */
export interface FactReader {
  /** 按编号批量取；查不到的不在结果里。只返回当前租户的事实。 */
  getMany(ids: readonly string[]): Promise<Map<string, FactRecord>>
  /** 某个主体当前已确认且未过期的全部事实 */
  confirmedFor(subjectType: FactSubjectType, subjectId: string | null): Promise<FactRecord[]>
}

/** 使用追踪（B2-11）：谁引用了哪条事实 */
export interface FactUsageRecorder {
  replaceUsages(consumer: { type: 'PAGE_VERSION' | 'SOCIAL_POST' | 'QUOTE' | 'REPLY'; id: string }, refs: readonly { factId: string; pointer: string }[]): Promise<void>
}

// ---------------------------------------------------------------- 钱包余额闸

export interface HoldTicket {
  holdId: string
  amountMicros: number
  currency: string
}

/**
 * 余额闸（A5-10、A5-25）：先过闸再开工。冻结、结算、释放都带幂等键，重放不重复扣；并发不透支。
 * 金额单位是钱包币种的百万分之一。
 */
export interface WalletGate {
  /** 余额不够抛 insufficient_balance；到了预算上限抛 budget_exceeded */
  hold(input: { taskKey: string; estimateMicrosUsd: number; idempotencyKey: string }): Promise<HoldTicket>
  /** 按实际消耗结算，多退少补；实际超过预估上限的 1.5 倍时抛 precondition_failed，由调用方停下来问商户 */
  settle(input: { holdId: string; actualMicrosUsd: number; idempotencyKey: string }): Promise<void>
  release(input: { holdId: string; idempotencyKey: string }): Promise<void>
  /** 不经冻结的小额即时扣费（单次模型调用、按次费用） */
  charge(input: { taskKey: string; costMicrosUsd: number; idempotencyKey: string; meta?: Record<string, unknown> }): Promise<void>
  available(): Promise<{ availableMicros: number; currency: string } | null>
}

// ---------------------------------------------------------------- 模型网关

export type Modality = 'TEXT' | 'VISION' | 'IMAGE' | 'VIDEO' | 'EMBEDDING'

export interface ModelRequest {
  /** 任务键，例如 intake.extract、inquiry.summarize、site.patch；决定用哪条路由策略和哪个提示词版本 */
  taskKey: string
  dataLevel: DataLevel
  modality: Modality
  /** 提示词模板的变量；模板本身按 taskKey 和版本从提示词库取 */
  variables: Record<string, unknown>
  /** 要求模型输出符合这个 JSON Schema；网关校验后才返回 */
  outputSchema?: Record<string, unknown>
  /** 发起者：商户成员、买家还是系统（路由时的地区判断不同，H1-10 第四条） */
  initiator: { kind: 'MEMBER' | 'BUYER' | 'SYSTEM'; country: string | null }
  idempotencyKey: string
  maxOutputTokens?: number
}

export interface ModelResponse<T = unknown> {
  output: T
  endpointKey: string
  usedFallback: boolean
  usage: { inputTokens: number; outputTokens: number; cachedTokens: number }
  costMicrosUsd: number
  promptVersion: string
  callId: string
}

/**
 * 模型网关（H1）：产品里唯一允许调用模型的入口。路由、守卫（数据级别、同意书、资格）、脱敏、计量、扣费都在里面。
 * 被守卫拦下时抛 data_level_forbidden、consent_required、eligibility_required；余额不够抛 insufficient_balance。
 */
export interface ModelGateway {
  invoke<T = unknown>(request: ModelRequest): Promise<ModelResponse<T>>
}

// ---------------------------------------------------------------- 工作流、授权、通知

export interface WorkflowStarter {
  /** 同一个幂等键只会启动一次；返回已有的运行编号 */
  start(input: { workflowKey: string; input: Record<string, unknown>; idempotencyKey: string; budgetMicrosUsd?: number }): Promise<{ runId: string; created: boolean }>
}

export interface AutopilotDecision {
  allowed: boolean
  /** 依据的常设授权编号（H6-03：每个自动动作记下所依据的授权） */
  grantId: string | null
  reason: 'ok' | 'no_grant' | 'expired' | 'revoked' | 'out_of_scope' | 'limit_reached' | 'paused_by_tenant' | 'paused_by_platform' | 'level_not_allowed'
}

/** 自动动作执行前问一句：现在有没有有效的常设授权，自动化有没有被暂停（H6） */
export interface AutopilotGuard {
  check(input: { action: string; scope?: Record<string, unknown> }): Promise<AutopilotDecision>
}

export interface Notifier {
  /** 按事件目录和各人的偏好分发；dedupeKey 相同只发一次 */
  notify(input: { event: DomainEvent; recipients: 'OWNERS' | 'ADMINS' | 'ASSIGNEE' | readonly string[]; dedupeKey: string }): Promise<void>
}

// ---------------------------------------------------------------- 分页

export interface Page<T> {
  items: T[]
  /** 下一页的游标；没有下一页为空 */
  nextCursor: string | null
}
export interface PageQuery {
  cursor?: string | null
  /** 1 到 100 */
  limit?: number
}
/** 分页大小收敛到 1 到 100 的整数（docs/API.md §3）。不是数（例如查询参数 "abc" 转出来的 NaN）时用默认值。 */
export const clampLimit = (limit: number | undefined, fallback = 20): number => {
  const pick = (v: unknown): number | null => (typeof v === 'number' && !Number.isNaN(v) ? v : null)
  const n = pick(limit) ?? pick(fallback) ?? 20
  return Math.min(100, Math.max(1, Math.trunc(n)))
}
