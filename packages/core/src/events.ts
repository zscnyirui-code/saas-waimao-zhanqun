// 领域事件目录。模块之间不直接互相调用副作用，而是发事件：通知、统计、工作流、审计都订阅它。
// 规矩：
//   1. 事件只带编号和少量枚举，不带个人数据和正文（要正文的订阅者按编号、用自己的权限去读）。
//   2. 只加不改：新增事件、给载荷加可选字段可以；改名、删字段、改含义要写架构决定记录。
//   3. 每个事件都有 notify 标记：是否进通知中心的事件目录（A6-03）。

import { z } from 'zod'
import { AppError } from './errors.ts'

export const ACTOR_TYPES = ['USER', 'STAFF', 'AI', 'SYSTEM', 'BUYER', 'PROVIDER'] as const
export type ActorType = (typeof ACTOR_TYPES)[number]

export const actorSchema = z.strictObject({
  type: z.enum(ACTOR_TYPES),
  /** USER、STAFF 是账号编号；AI 是任务键；PROVIDER 是外部系统的代码；SYSTEM、BUYER 为空 */
  id: z.string().min(1).max(120).nullable(),
})
export type Actor = z.infer<typeof actorSchema>

export const SYSTEM_ACTOR: Actor = Object.freeze({ type: 'SYSTEM', id: null })

const id = z.uuid()
/** 三位大写字母的 ISO 4217 币种，与 money.ts 的 isCurrencyCode、数据库约束 currency ~ '^[A-Z]{3}$' 同一种写法 */
const currency = z.string().regex(/^[A-Z]{3}$/, 'currency must be a three-letter upper-case ISO 4217 code')
const o = <T extends z.ZodRawShape>(shape: T) => z.strictObject(shape)

interface EventDef<S extends z.ZodType = z.ZodType> {
  payload: S
  /** 进通知中心的事件目录（A6-03） */
  notify: boolean
  description: string
}
const def = <S extends z.ZodType>(description: string, payload: S, notify = false): EventDef<S> => ({ payload, notify, description })

export const EVENTS = {
  // ---- 接入与账户
  'tenant.created': def('租户开通', o({ slug: z.string(), country: z.string().length(2) })),
  'tenant.status_changed': def('租户状态变化（冻结、解冻、关闭）', o({ from: z.string(), to: z.string(), reason: z.string().max(500).optional() })),
  'tenant.trust_level_changed': def('信任等级变化', o({ from: z.enum(['T0', 'T1', 'T2']), to: z.enum(['T0', 'T1', 'T2']) })),
  'member.invited': def('邀请了成员', o({ invite_id: id, role: z.string() })),
  'member.joined': def('成员加入', o({ membership_id: id, role: z.string() })),
  'member.removed': def('成员被移除，其会话立即吊销', o({ membership_id: id, user_id: id })),
  'member.role_changed': def('成员角色变化', o({ membership_id: id, from: z.string(), to: z.string() })),
  'security.alert': def('安全提醒：新设备登录、两步验证变更、所有权转让', o({ kind: z.string(), user_id: id.optional() }), true),
  'kyb.submitted': def('提交了企业验证', o({ case_id: id })),
  'kyb.decided': def('企业验证有了结果', o({ case_id: id, result: z.enum(['APPROVED', 'NEEDS_INFO', 'REJECTED']) }), true),
  'ai_eligibility.changed': def('某个供应商的模型资格变化', o({ provider: z.string(), from: z.string(), to: z.string() })),
  'cn_consent.signed': def('签了境内处理同意书', o({ consent_id: id })),
  'cn_consent.revoked': def('撤回了境内处理同意书', o({ consent_id: id })),

  // ---- 钱包与计费
  'wallet.topped_up': def('充值入账', o({ topup_id: id, currency, amount_minor: z.number().int().positive(), method: z.enum(['ONLINE', 'MANUAL']) }), true),
  'wallet.topup_refused': def('银行转账充值未通过', o({ topup_id: id, currency, amount_minor: z.number().int().positive(), note: z.string().max(500) }), true),
  'wallet.low_balance': def('余额低于提醒阈值', o({ available_micros: z.number().int(), currency }), true),
  'wallet.empty': def('余额为零：自动任务暂停', o({ currency }), true),
  'wallet.restored': def('充值后恢复', o({ currency })),
  'wallet.auto_topup_failed': def('自动充值失败', o({ reason: z.string().max(300) }), true),
  'budget.reached': def('某项预算用尽，该项自动化暂停', o({ scope: z.string(), period: z.string() }), true),
  'usage.charged': def('记了一笔消耗', o({ charge_id: id, task_key: z.string(), amount_micros: z.number().int(), currency })),
  'refund_request.decided': def('钱包退款申请有了结果', o({ request_id: id, result: z.enum(['APPROVED', 'REJECTED', 'FAILED']) }), true),

  // ---- 企业数字资产
  'source_file.uploaded': def('上传了资料', o({ source_file_id: id, kind: z.string(), data_level: z.string() })),
  'source_file.parsed': def('资料解析完成', o({ source_file_id: id, ok: z.boolean(), candidate_facts: z.number().int().nonnegative() })),
  'import.completed': def('旧站或店铺导入完成', o({ job_id: id, ok: z.boolean() })),
  'fact.proposed': def('有一批候选事实待确认', o({ fact_ids: z.array(id).min(1).max(500) })),
  'fact.confirmed': def('事实被人确认', o({ fact_id: id, superseded_fact_id: id.nullable() })),
  'fact.rejected': def('候选事实被拒绝', o({ fact_id: id })),
  'fact.expired': def('事实到期：相关徽章撤下并重新发布，排队中的相关帖子取消', o({ fact_id: id })),
  'certificate.expiring': def('证书将到期（提前 30 天、7 天）', o({ certificate_id: id, days_left: z.number().int() }), true),
  'product.changed': def('产品上架、下架或资料变化', o({ product_id: id, status: z.string() })),

  // ---- 网站
  'page.changed': def('页面草稿有修改', o({ page_id: id, version: z.number().int().positive(), author: z.enum(['AI', 'USER', 'SYSTEM']) })),
  'site.qa_completed': def('发布质检完成', o({ release_id: id, passed: z.boolean(), blocking: z.number().int().nonnegative() })),
  'site.published': def('网站已发布', o({ release_id: id, previous_release_id: id.nullable() }), true),
  'site.publish_failed': def('发布失败，已切回上一版本', o({ release_id: id, stage: z.string() }), true),
  'site.rolled_back': def('回滚到旧版本', o({ release_id: id, rollback_of_id: id })),
  'site.suspended': def('站点被下线', o({ reason: z.string().max(500) }), true),
  'domain.status_changed': def('域名或证书状态变化', o({ domain_id: id, from: z.string(), to: z.string() }), true),

  // ---- 询盘与客户
  'inquiry.received': def('新询盘', o({ inquiry_id: id, channel: z.string(), spam: z.boolean() }), true),
  'inquiry.unattended': def('询盘超时未处理（5 分钟未读、30 分钟未处理）', o({ inquiry_id: id, minutes: z.number().int().positive() }), true),
  'inquiry.status_changed': def('询盘状态变化', o({ inquiry_id: id, from: z.string(), to: z.string() })),
  'inquiry.assigned': def('询盘分配给成员', o({ inquiry_id: id, assignee_id: id.nullable() }), true),
  'inquiry.reply_sent': def('发出了回复', o({ inquiry_id: id, message_id: id })),

  // ---- 报价与收款
  'quote.sent': def('报价已发送', o({ quote_id: id, version: z.number().int().positive() })),
  'quote.viewed': def('买家查看了报价', o({ quote_id: id })),
  'quote.accepted': def('买家接受了报价', o({ quote_id: id }), true),
  'quote.expired': def('报价过期', o({ quote_id: id })),
  'payment_request.created': def('发起了收款请求', o({ payment_request_id: id, currency, amount_minor: z.number().int().positive() })),
  'payment.succeeded': def('收款到账', o({ payment_request_id: id }), true),
  'payment.failed': def('收款失败', o({ payment_request_id: id, reason: z.string().max(300).optional() }), true),
  'payment.refunded': def('已退款', o({ payment_request_id: id, refund_id: id })),
  'payment.disputed': def('买家发起争议', o({ payment_request_id: id, dispute_id: id }), true),

  // ---- 营销与社媒
  'social.account_unhealthy': def('社媒账号授权失效或被限制', o({ social_account_id: id, reason: z.string().max(300) }), true),
  'autopilot.granted': def('签署了常设授权', o({ grant_id: id, scope: z.string() })),
  'autopilot.revoked': def('撤销了常设授权：1 分钟内不再发帖', o({ grant_id: id })),
  'autopilot.expired': def('常设授权到期', o({ grant_id: id }), true),
  'automation.paused': def('自动化被暂停', o({ scope: z.string(), by: z.enum(['TENANT', 'PLATFORM']) })),
  'automation.resumed': def('自动化恢复', o({ scope: z.string(), by: z.enum(['TENANT', 'PLATFORM']) })),
  'content_plan.upcoming': def('本周待发预告', o({ plan_id: id, posts: z.number().int().nonnegative() }), true),
  'post.blocked': def('帖子被闸门拦下', o({ post_id: id, gate: z.string() })),
  'post.published': def('帖子已发布', o({ post_id: id, platform: z.string() })),
  'post.failed': def('帖子发布失败', o({ post_id: id, platform: z.string(), reason: z.string().max(300).optional() }), true),
  'post.cancelled': def('帖子被取消', o({ post_id: id, by: z.enum(['USER', 'SYSTEM']) })),

  // ---- 平台
  'workflow.failed': def('工作流失败', o({ run_id: id, workflow_key: z.string() })),
  'ticket.replied': def('工单有了回复', o({ ticket_id: id, by: z.enum(['USER', 'STAFF']) }), true),
  'abuse.reported': def('收到举报', o({ report_id: id, target_type: z.string() })),
  'support_access.requested': def('平台员工申请查看商户后台', o({ grant_id: id }), true),
} as const satisfies Record<string, EventDef>

export type EventType = keyof typeof EVENTS
export type EventPayload<T extends EventType> = z.infer<(typeof EVENTS)[T]['payload']>
export const EVENT_TYPES = Object.keys(EVENTS) as EventType[]
export const isEventType = (v: unknown): v is EventType => typeof v === 'string' && Object.hasOwn(EVENTS, v)

/** 进通知中心的事件（A6-03） */
export const NOTIFIABLE_EVENTS = EVENT_TYPES.filter((t) => EVENTS[t].notify)

export interface DomainEvent<T extends EventType = EventType> {
  /** 事件编号，订阅者按它去重 */
  id: string
  type: T
  /** 平台级事件为空 */
  tenant_id: string | null
  occurred_at: string
  actor: Actor
  payload: EventPayload<T>
}

const envelopeSchema = z.strictObject({
  id,
  type: z.string(),
  tenant_id: id.nullable(),
  occurred_at: z.iso.datetime({ offset: true }),
  actor: actorSchema,
  payload: z.unknown(),
})

/** 构造一个事件并校验载荷；载荷不合目录就抛 validation_failed */
export function makeEvent<T extends EventType>(input: {
  id: string
  type: T
  tenant_id: string | null
  occurred_at: string
  actor: Actor
  payload: EventPayload<T>
}): DomainEvent<T> {
  return parseEvent(input) as DomainEvent<T>
}

/** 校验一个来历不明的事件（从发件箱、队列里读出来的） */
export function parseEvent(input: unknown): DomainEvent {
  const env = envelopeSchema.safeParse(input)
  if (!env.success) throw new AppError('validation_failed', 'invalid event envelope', { issues: env.error.issues })
  if (!isEventType(env.data.type)) throw new AppError('validation_failed', `unknown event type: ${env.data.type}`)
  const payload = EVENTS[env.data.type].payload.safeParse(env.data.payload)
  if (!payload.success) throw new AppError('validation_failed', `invalid payload for ${env.data.type}`, { issues: payload.error.issues })
  return { ...env.data, type: env.data.type, payload: payload.data } as DomainEvent
}

/**
 * What a member can switch in the notification matrix: the notification-centre events and the buyer's bank slip,
 * which the database notifies and mails on its own (migration 1430) without being a domain event.
 */
export const PREFERENCE_EVENTS = [...NOTIFIABLE_EVENTS, 'payment.slip_uploaded' as const]
export type PreferenceEventType = (typeof PREFERENCE_EVENTS)[number]
