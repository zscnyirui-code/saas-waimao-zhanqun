// 状态机汇总（共用规范 §5.1）。状态的取值就是数据库里对应字段的取值；
// 状态取值与数据库 CHECK 约束的一致性由 packages/db/tests/core-alignment.test.ts 核对（随 FRZ-04 全量建表补上）。流转规则只在这里定义一处。

import type { Permission } from './authz.ts'
import { AppError } from './errors.ts'

/**
 * 谁在推动这次流转：
 *   human 商户成员   ai 模型（只允许出现在“起草”类流转上）   system 平台程序（定时任务、工作流、规则）
 *   buyer 买家       provider 外部系统的回调（支付机构、聚合商、证书签发）   staff 平台员工
 */
export const ACTOR_KINDS = ['human', 'ai', 'system', 'buyer', 'provider', 'staff'] as const
export type ActorKind = (typeof ACTOR_KINDS)[number]

export interface Transition<S extends string> {
  /** '*' 表示任意非终态 */
  from: S | '*'
  to: S
  by: readonly ActorKind[]
  /** 由商户成员推动时需要的权限 */
  permission?: Permission
  note?: string
}

export interface Machine<S extends string = string> {
  key: string
  /** 状态存在哪张表的哪个字段；derived 表示不落库，由别的数据推出 */
  storage: { table: string; column: string } | 'derived'
  states: readonly S[]
  initial: S
  /** 终态：不再有任何流出的流转，'*' 也不从这里出发 */
  terminal: readonly S[]
  transitions: readonly Transition<S>[]
}

function defineMachine<const S extends string>(m: Machine<S>): Machine<S> {
  const known = new Set<string>(m.states)
  const bad = (msg: string): never => {
    throw new Error(`state machine ${m.key}: ${msg}`)
  }
  if (!known.has(m.initial)) bad(`initial ${m.initial} is not a state`)
  for (const t of m.terminal) if (!known.has(t)) bad(`terminal ${t} is not a state`)
  const seen = new Set<string>()
  for (const t of m.transitions) {
    if (t.from !== '*' && !known.has(t.from)) bad(`unknown from ${t.from}`)
    if (!known.has(t.to)) bad(`unknown to ${t.to}`)
    if (t.from !== '*' && m.terminal.includes(t.from)) bad(`transition out of terminal ${t.from}`)
    if (t.by.length === 0) bad(`${t.from} → ${t.to} has no actor`)
    const k = `${t.from}>${t.to}`
    if (seen.has(k)) bad(`duplicate transition ${k}`)
    seen.add(k)
  }
  return m
}

// ---------------------------------------------------------------- 十二个状态机

/** 事实：候选 → 已确认 → 已被替代、已过期；候选 → 已拒绝。确认与拒绝只能是人；过期由系统按日期。 */
export const factMachine = defineMachine({
  key: 'fact',
  storage: { table: 'fact', column: 'status' },
  states: ['DRAFT', 'CONFIRMED', 'REJECTED', 'EXPIRED', 'SUPERSEDED'],
  initial: 'DRAFT',
  terminal: ['REJECTED', 'EXPIRED', 'SUPERSEDED'],
  transitions: [
    { from: 'DRAFT', to: 'CONFIRMED', by: ['human'], permission: 'fact.manage', note: '只有人能确认；数据库要求确认人和确认时间' },
    { from: 'DRAFT', to: 'REJECTED', by: ['human'], permission: 'fact.manage' },
    { from: 'CONFIRMED', to: 'SUPERSEDED', by: ['human', 'system'], permission: 'fact.manage', note: '同一主体同一属性确认了新值，旧值在同一事务里被替代' },
    { from: 'CONFIRMED', to: 'EXPIRED', by: ['system'], note: '到了 valid_until' },
  ],
})

/** 页面：草稿 ⇄ 待发布 → 已发布。编辑、AI 只能改草稿；发布需发布权限。已发布的页面再改，回到草稿。 */
export const pageMachine = defineMachine({
  key: 'page',
  storage: { table: 'page', column: 'status' },
  states: ['DRAFT', 'READY', 'PUBLISHED'],
  initial: 'DRAFT',
  terminal: [],
  transitions: [
    { from: 'DRAFT', to: 'READY', by: ['human'], permission: 'page.edit' },
    { from: 'READY', to: 'DRAFT', by: ['human', 'ai'], permission: 'page.edit', note: '继续修改' },
    { from: 'READY', to: 'PUBLISHED', by: ['system'], note: '所在的发布版本上线时由发布流程推动；发起发布需要 site.publish' },
    { from: 'PUBLISHED', to: 'DRAFT', by: ['human', 'ai'], permission: 'page.edit', note: '已发布的页面有了新的修改' },
  ],
})

/** 发布版本：候选 → 质检通过 → 已上线 → 已被替代；候选 → 质检未过。回滚是用旧版本的内容生成一个新版本。 */
export const releaseMachine = defineMachine({
  key: 'release',
  storage: { table: 'site_release', column: 'status' },
  states: ['BUILDING', 'READY', 'LIVE', 'SUPERSEDED', 'FAILED'],
  initial: 'BUILDING',
  terminal: ['SUPERSEDED', 'FAILED'],
  transitions: [
    { from: 'BUILDING', to: 'READY', by: ['system'], note: '自动质检通过' },
    { from: 'BUILDING', to: 'FAILED', by: ['system'], note: '质检有阻断项' },
    { from: 'READY', to: 'LIVE', by: ['system'], note: '切换指针并通过冒烟检查' },
    { from: 'READY', to: 'FAILED', by: ['system'], note: '渲染、上传或冒烟检查失败，指针切回上一版本' },
    { from: 'LIVE', to: 'SUPERSEDED', by: ['system'], note: '新版本上线' },
  ],
})

/** 域名：待验证 → 签发中 → 已生效 → 异常、已解绑。系统轮询；绑定解绑需管理员。 */
export const domainMachine = defineMachine({
  key: 'domain',
  storage: { table: 'site_domain', column: 'status' },
  states: ['PENDING_DNS', 'VERIFYING', 'ACTIVE', 'FAILED', 'REMOVED'],
  initial: 'PENDING_DNS',
  terminal: ['REMOVED'],
  transitions: [
    { from: 'PENDING_DNS', to: 'VERIFYING', by: ['system', 'provider'] },
    { from: 'PENDING_DNS', to: 'FAILED', by: ['system', 'provider'] },
    { from: 'VERIFYING', to: 'ACTIVE', by: ['system', 'provider'] },
    { from: 'VERIFYING', to: 'FAILED', by: ['system', 'provider'] },
    { from: 'ACTIVE', to: 'FAILED', by: ['system', 'provider'], note: '证书续期失败、解析被改走' },
    { from: 'FAILED', to: 'VERIFYING', by: ['system', 'provider', 'human'], permission: 'domain.manage', note: '改好记录后重新验证' },
    { from: 'FAILED', to: 'ACTIVE', by: ['system', 'provider'] },
    { from: '*', to: 'REMOVED', by: ['human', 'staff'], permission: 'domain.manage' },
  ],
})

/**
 * 询盘：新 → 处理中 → 已报价 → 洽谈中 → 成交、流失；任意 → 垃圾。误判可由人捞回。
 * 系统判垃圾只发生在入库那一刻（D1-04 的反垃圾手段都在入库时，判了进隔离箱），所以系统只能把“新”判成垃圾；
 * 进入处理流程以后只有人能标垃圾（D2-09）。否则系统误判会把已报价、已成交的询盘标成垃圾，30 天后被删（D2-11）。裁定 R-032。
 */
export const inquiryMachine = defineMachine({
  key: 'inquiry',
  storage: { table: 'inquiry', column: 'status' },
  states: ['NEW', 'IN_PROGRESS', 'QUOTED', 'NEGOTIATING', 'WON', 'LOST', 'SPAM'],
  initial: 'NEW',
  terminal: [],
  transitions: [
    { from: 'NEW', to: 'IN_PROGRESS', by: ['human', 'system'], permission: 'inquiry.reply', note: '有人打开处理，或发出了第一条回复' },
    { from: 'NEW', to: 'QUOTED', by: ['human', 'system'], permission: 'inquiry.reply' },
    { from: 'NEW', to: 'LOST', by: ['human'], permission: 'inquiry.reply' },
    { from: 'IN_PROGRESS', to: 'QUOTED', by: ['human', 'system'], permission: 'inquiry.reply', note: '发出了报价' },
    { from: 'IN_PROGRESS', to: 'NEGOTIATING', by: ['human'], permission: 'inquiry.reply' },
    { from: 'IN_PROGRESS', to: 'WON', by: ['human'], permission: 'inquiry.reply' },
    { from: 'IN_PROGRESS', to: 'LOST', by: ['human'], permission: 'inquiry.reply' },
    { from: 'QUOTED', to: 'NEGOTIATING', by: ['human', 'system'], permission: 'inquiry.reply' },
    { from: 'QUOTED', to: 'WON', by: ['human', 'system'], permission: 'inquiry.reply', note: '报价被接受或收到货款' },
    { from: 'QUOTED', to: 'LOST', by: ['human'], permission: 'inquiry.reply' },
    { from: 'NEGOTIATING', to: 'QUOTED', by: ['human', 'system'], permission: 'inquiry.reply', note: '改了报价重新发出' },
    { from: 'NEGOTIATING', to: 'WON', by: ['human', 'system'], permission: 'inquiry.reply' },
    { from: 'NEGOTIATING', to: 'LOST', by: ['human'], permission: 'inquiry.reply' },
    { from: 'WON', to: 'NEGOTIATING', by: ['human'], permission: 'inquiry.reply', note: '标错了，改回来' },
    { from: 'LOST', to: 'IN_PROGRESS', by: ['human'], permission: 'inquiry.reply', note: '买家又回来了' },
    { from: 'SPAM', to: 'NEW', by: ['human'], permission: 'inquiry.reply', note: '系统误判，人工捞回' },
    { from: 'NEW', to: 'SPAM', by: ['human', 'system'], permission: 'inquiry.reply', note: '入库时的反垃圾判定，或人工标记' },
    { from: '*', to: 'SPAM', by: ['human'], permission: 'inquiry.reply', note: '进入处理流程后只有人能标垃圾' },
  ],
})

/** 报价：草稿 → 已发送 → 已查看 → 已接受、已过期、已修订。发送需报价权限；查看接受由买家。 */
export const quoteMachine = defineMachine({
  key: 'quote',
  storage: { table: 'quote', column: 'status' },
  states: ['DRAFT', 'SENT', 'VIEWED', 'ACCEPTED', 'EXPIRED', 'REVISED'],
  initial: 'DRAFT',
  terminal: ['ACCEPTED', 'EXPIRED', 'REVISED'],
  transitions: [
    { from: 'DRAFT', to: 'SENT', by: ['human'], permission: 'quote.send', note: 'AI 只预填草稿，发送必须人批准（L1）' },
    { from: 'SENT', to: 'VIEWED', by: ['buyer'] },
    { from: 'SENT', to: 'ACCEPTED', by: ['buyer'] },
    { from: 'SENT', to: 'EXPIRED', by: ['system'] },
    { from: 'SENT', to: 'REVISED', by: ['human'], permission: 'quote.create', note: '改了以后生成新版本，旧版本作废' },
    { from: 'VIEWED', to: 'ACCEPTED', by: ['buyer'] },
    { from: 'VIEWED', to: 'EXPIRED', by: ['system'] },
    { from: 'VIEWED', to: 'REVISED', by: ['human'], permission: 'quote.create' },
  ],
})

/** 收款请求：待付 → 处理中 → 成功、失败、过期；成功 → 已退款、争议中。支付机构回调推动；退款需财务。 */
export const paymentRequestMachine = defineMachine({
  key: 'payment_request',
  storage: { table: 'payment_request', column: 'status' },
  states: ['PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'EXPIRED', 'REFUNDED', 'DISPUTED'],
  initial: 'PENDING',
  terminal: ['FAILED', 'EXPIRED', 'REFUNDED'],
  transitions: [
    { from: 'PENDING', to: 'PROCESSING', by: ['provider'] },
    { from: 'PENDING', to: 'SUCCEEDED', by: ['provider', 'human'], permission: 'payment.reconcile', note: '回调直接成功；或银行转账由财务核销（E3-09，要填备注）' },
    { from: 'PENDING', to: 'FAILED', by: ['provider'] },
    { from: 'PENDING', to: 'EXPIRED', by: ['system'] },
    { from: 'PROCESSING', to: 'SUCCEEDED', by: ['provider'] },
    { from: 'PROCESSING', to: 'FAILED', by: ['provider'] },
    { from: 'PROCESSING', to: 'EXPIRED', by: ['system'] },
    { from: 'SUCCEEDED', to: 'REFUNDED', by: ['provider'], note: '退款由财务发起，全额退完后以支付机构的回调为准' },
    { from: 'SUCCEEDED', to: 'DISPUTED', by: ['provider'] },
    { from: 'DISPUTED', to: 'SUCCEEDED', by: ['provider'], note: '争议胜诉' },
    { from: 'DISPUTED', to: 'REFUNDED', by: ['provider'], note: '争议败诉' },
  ],
})

/** 帖子：已计划 → 已生成 → 闸门通过 → 已排期 → 已发布；任意 → 已取消、被拦截、失败。系统推动；商户可取消。 */
export const postMachine = defineMachine({
  key: 'post',
  storage: { table: 'social_post', column: 'status' },
  states: ['PLANNED', 'GENERATED', 'GATE_PASSED', 'SCHEDULED', 'PUBLISHED', 'CANCELLED', 'BLOCKED', 'FAILED'],
  initial: 'PLANNED',
  terminal: ['PUBLISHED', 'CANCELLED', 'BLOCKED', 'FAILED'],
  transitions: [
    { from: 'PLANNED', to: 'GENERATED', by: ['system'], note: '模型出草案，程序校验通过后才落库' },
    { from: 'GENERATED', to: 'GATE_PASSED', by: ['system'], note: '七道闸门全过' },
    { from: 'GATE_PASSED', to: 'SCHEDULED', by: ['system', 'human'], permission: 'content_plan.manage', note: 'L2 自动排期；L1（如 TikTok）由人确认' },
    { from: 'SCHEDULED', to: 'PUBLISHED', by: ['system', 'provider'] },
    { from: '*', to: 'CANCELLED', by: ['human', 'system'], permission: 'content_plan.manage', note: '商户取消；或授权撤销、证书到期时系统取消' },
    { from: '*', to: 'BLOCKED', by: ['system'], note: '被闸门拦下' },
    { from: '*', to: 'FAILED', by: ['system', 'provider'] },
  ],
})

/** 常设授权：生效 → 已到期、已撤销。所有者或管理员签署与撤销。 */
export const autopilotGrantMachine = defineMachine({
  key: 'autopilot_grant',
  storage: { table: 'autopilot_grant', column: 'status' },
  states: ['ACTIVE', 'EXPIRED', 'REVOKED'],
  initial: 'ACTIVE',
  terminal: ['EXPIRED', 'REVOKED'],
  transitions: [
    { from: 'ACTIVE', to: 'EXPIRED', by: ['system'] },
    { from: 'ACTIVE', to: 'REVOKED', by: ['human', 'staff'], permission: 'autopilot.grant' },
  ],
})

/** 企业验证：待提交 → 审核中 → 通过、需补件、未通过。系统规则或平台员工判定；可补件申诉一次；通过后按期复核。 */
export const kybMachine = defineMachine({
  key: 'kyb_case',
  storage: { table: 'kyb_case', column: 'status' },
  states: ['NOT_SUBMITTED', 'IN_REVIEW', 'APPROVED', 'NEEDS_INFO', 'REJECTED'],
  initial: 'NOT_SUBMITTED',
  terminal: [],
  transitions: [
    { from: 'NOT_SUBMITTED', to: 'IN_REVIEW', by: ['human'], permission: 'kyb.manage' },
    { from: 'IN_REVIEW', to: 'APPROVED', by: ['system', 'staff'] },
    { from: 'IN_REVIEW', to: 'NEEDS_INFO', by: ['system', 'staff'] },
    { from: 'IN_REVIEW', to: 'REJECTED', by: ['system', 'staff'] },
    { from: 'NEEDS_INFO', to: 'IN_REVIEW', by: ['human'], permission: 'kyb.manage', note: '补件' },
    { from: 'REJECTED', to: 'IN_REVIEW', by: ['human'], permission: 'kyb.manage', note: '申诉，只有一次（A4-12）' },
    { from: 'APPROVED', to: 'IN_REVIEW', by: ['system', 'staff'], note: '每 12 个月复核，或信息变更、被投诉时触发（A4-10）' },
  ],
})

/** 钱包：有余额 → 低余额 → 余额为零（自动任务暂停）；充值后恢复。状态不落库，由可用余额和提醒阈值推出。 */
export const walletMachine = defineMachine({
  key: 'wallet',
  storage: 'derived',
  states: ['FUNDED', 'LOW', 'EMPTY'],
  initial: 'EMPTY',
  terminal: [],
  transitions: [
    { from: 'FUNDED', to: 'LOW', by: ['system'] },
    { from: 'FUNDED', to: 'EMPTY', by: ['system'] },
    { from: 'LOW', to: 'EMPTY', by: ['system'] },
    { from: 'LOW', to: 'FUNDED', by: ['system'], note: '充值入账' },
    { from: 'EMPTY', to: 'FUNDED', by: ['system'], note: '充值入账' },
    { from: 'EMPTY', to: 'LOW', by: ['system'], note: '充值入账但仍低于阈值' },
  ],
})

/** 由可用余额推出钱包状态。余额与阈值用同一个单位（钱包币种的百万分之一）。 */
export function walletState(availableMicros: number, lowThresholdMicros: number): 'FUNDED' | 'LOW' | 'EMPTY' {
  // ADR-0006：金额处处断言是安全整数。余额算坏了（NaN、无穷大、小数）不能判成有余额，否则自动任务会照跑。
  // 这两个数来自服务端的账本与设置，坏了是内部数据错误（500，触发告警），不是调用方的输入错误
  if (!Number.isSafeInteger(availableMicros) || !Number.isSafeInteger(lowThresholdMicros)) {
    throw new AppError('internal', 'wallet balance and low-balance threshold must be safe integers in micros', { availableMicros: String(availableMicros), lowThresholdMicros: String(lowThresholdMicros) })
  }
  if (availableMicros <= 0) return 'EMPTY'
  return availableMicros < lowThresholdMicros ? 'LOW' : 'FUNDED'
}

/** 模型资格：未知 → 合资格；任意 → 不合资格、已撤销；复核到期回到未知。按供应商分别判定（A4-09）。 */
export const aiEligibilityMachine = defineMachine({
  key: 'ai_eligibility',
  storage: { table: 'tenant_ai_eligibility', column: 'status' },
  states: ['UNKNOWN', 'ELIGIBLE', 'INELIGIBLE', 'REVOKED'],
  initial: 'UNKNOWN',
  terminal: [],
  transitions: [
    { from: 'UNKNOWN', to: 'ELIGIBLE', by: ['staff', 'system'] },
    { from: 'ELIGIBLE', to: 'UNKNOWN', by: ['system'], note: '复核到期' },
    { from: 'INELIGIBLE', to: 'UNKNOWN', by: ['staff'], note: '重新核验' },
    { from: 'REVOKED', to: 'UNKNOWN', by: ['staff'], note: '重新核验' },
    { from: '*', to: 'INELIGIBLE', by: ['staff', 'system'] },
    { from: '*', to: 'REVOKED', by: ['staff', 'system'] },
  ],
})

export const MACHINES = {
  fact: factMachine,
  page: pageMachine,
  release: releaseMachine,
  domain: domainMachine,
  inquiry: inquiryMachine,
  quote: quoteMachine,
  payment_request: paymentRequestMachine,
  post: postMachine,
  autopilot_grant: autopilotGrantMachine,
  kyb_case: kybMachine,
  wallet: walletMachine,
  ai_eligibility: aiEligibilityMachine,
} as const
export type MachineKey = keyof typeof MACHINES

// ---------------------------------------------------------------- 查询

function find<S extends string>(m: Machine<S>, from: S, to: S): Transition<S> | undefined {
  // “任意”指的是这个状态机里列出的状态：不认识的状态既不能当起点，也不能当终点
  if (!m.states.includes(from) || !m.states.includes(to)) return undefined
  const exact = m.transitions.find((t) => t.from === from && t.to === to)
  if (exact) return exact
  if (m.terminal.includes(from) || from === to) return undefined
  return m.transitions.find((t) => t.from === '*' && t.to === to)
}

/** 这次流转是否合法。不传 by 时只看流转本身存不存在。 */
export function canTransition<S extends string>(m: Machine<S>, from: S, to: S, by?: ActorKind): boolean {
  const t = find(m, from, to)
  if (!t) return false
  return by === undefined || t.by.includes(by)
}

/** 不合法就抛 invalid_transition；合法时返回这条流转（调用方据此检查权限） */
export function assertTransition<S extends string>(m: Machine<S>, from: S, to: S, by: ActorKind): Transition<S> {
  const t = find(m, from, to)
  if (!t) throw new AppError('invalid_transition', `${m.key}: ${from} → ${to} is not allowed`, { machine: m.key, from, to })
  if (!t.by.includes(by)) {
    throw new AppError('invalid_transition', `${m.key}: ${from} → ${to} cannot be driven by ${by}`, { machine: m.key, from, to, by, allowed: t.by })
  }
  return t
}

/** 从某个状态能去哪些状态；传 by 时只列这类推动者能做的 */
export function nextStates<S extends string>(m: Machine<S>, from: S, by?: ActorKind): S[] {
  return m.states.filter((to) => to !== from && canTransition(m, from, to, by))
}

export const isTerminal = <S extends string>(m: Machine<S>, state: S): boolean => m.terminal.includes(state)
