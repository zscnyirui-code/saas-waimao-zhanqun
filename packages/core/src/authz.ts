// 角色与权限矩阵（A2-01、A2-02，矩阵全文见共用规范 §5.2）。
// “资源 × 动作”只在这里定义一处：后台接口的守卫和界面的显隐都读它。
// 数据库 membership.role 的取值与 ROLES 一致。

import { AppError } from './errors.ts'

export const ROLES = ['OWNER', 'ADMIN', 'EDITOR', 'SALES', 'FINANCE', 'VIEWER'] as const
export type Role = (typeof ROLES)[number]
export const isRole = (v: unknown): v is Role => typeof v === 'string' && (ROLES as readonly string[]).includes(v)

/** 平台员工的角色（运营台，I1-08：最小权限）。数据库 staff_account.role 的取值与此一致。 */
export const STAFF_ROLES = ['PLATFORM_ADMIN', 'OPERATIONS', 'SUPPORT', 'FINANCE_OPS', 'REVIEWER'] as const
export type StaffRole = (typeof STAFF_ROLES)[number]
/** Who may freeze, unfreeze, take down or restore a tenant: the server guard and the console screens read this list */
export const TENANT_GOVERNANCE_ROLES: readonly StaffRole[] = ['PLATFORM_ADMIN', 'OPERATIONS', 'REVIEWER']

/** R-046 (migration 1438 holds the same line in the database): who publishes prices, moves money and grants credit */
export const PRICE_PUBLISH_ROLES: readonly StaffRole[] = ['PLATFORM_ADMIN']
export const MONEY_ROLES: readonly StaffRole[] = ['PLATFORM_ADMIN', 'FINANCE_OPS']
export const WALLET_ADJUSTMENT_ROLES = {
  MANUAL_CREDIT: MONEY_ROLES,
  REVERSAL: MONEY_ROLES,
  COMPENSATION_GRANT: ['PLATFORM_ADMIN', 'FINANCE_OPS', 'OPERATIONS'],
  FREE_QUOTA_CAP_ADJUST: ['PLATFORM_ADMIN', 'OPERATIONS'],
} as const satisfies Record<string, readonly StaffRole[]>

export const PERMISSIONS = [
  'member.manage',
  'wallet.manage',
  'fact.manage',
  'product.manage',
  'page.edit',
  'site.publish',
  'domain.manage',
  'inquiry.view',
  'inquiry.reply',
  'inquiry.export',
  'quote.create',
  'quote.send',
  'psp.manage',
  'payment_request.create',
  'refund.create',
  'payment.reconcile',
  'social.connect',
  'autopilot.grant',
  'content_plan.manage',
  'kyb.manage',
  'audit.view',
  'tenant.delete_export',
] as const
export type Permission = (typeof PERMISSIONS)[number]
export const isPermission = (v: unknown): v is Permission => typeof v === 'string' && (PERMISSIONS as readonly string[]).includes(v)

/**
 * 一格的含义：
 *   W 可操作（✓）   R 只读（○）   G 可授权：默认不可，所有者或管理员单独授权后可操作   - 不可见
 */
type Mark = 'W' | 'R' | 'G' | '-'

/**
 * 附带条件：矩阵里括号中的限定，由调用方负责落实。
 *   own_only_if_configured  租户开了“业务只看分配给自己的询盘”时，只能看分配给自己的（A2-06）
 *   redact_contact          看不到买家联系方式（D2-08）
 *   owner_consent_required  每次操作都要所有者同意
 */
export type Condition = 'own_only_if_configured' | 'redact_contact' | 'owner_consent_required'

interface Row {
  label: string
  marks: Record<Role, Mark>
  conditions?: Partial<Record<Role, Condition[]>>
}

const row = (label: string, o: Mark, a: Mark, e: Mark, s: Mark, f: Mark, v: Mark, conditions?: Row['conditions']): Row => ({
  label,
  marks: { OWNER: o, ADMIN: a, EDITOR: e, SALES: s, FINANCE: f, VIEWER: v },
  ...(conditions ? { conditions } : {}),
})

//                                                            所有者 管理员 编辑  业务  财务  只读
export const PERMISSION_MATRIX: Record<Permission, Row> = {
  'member.manage': row('成员与角色', 'W', 'W', '-', '-', '-', '-'),
  'wallet.manage': row('钱包、充值与预算', 'W', 'R', '-', '-', 'W', '-'),
  'fact.manage': row('资料上传、事实确认', 'W', 'W', 'W', '-', '-', 'R'),
  'product.manage': row('产品与素材', 'W', 'W', 'W', 'R', '-', 'R'),
  'page.edit': row('编辑页面', 'W', 'W', 'W', '-', '-', 'R'),
  'site.publish': row('发布与回滚', 'W', 'W', 'G', '-', '-', '-'),
  'domain.manage': row('域名', 'W', 'W', '-', '-', '-', '-'),
  'inquiry.view': row('查看询盘', 'W', 'W', '-', 'W', 'R', 'R', { SALES: ['own_only_if_configured'], VIEWER: ['redact_contact'] }),
  'inquiry.reply': row('回复询盘', 'W', 'W', '-', 'W', '-', '-'),
  'inquiry.export': row('导出询盘与客户', 'W', 'W', '-', '-', '-', '-'),
  'quote.create': row('创建报价', 'W', 'W', '-', 'W', 'W', '-'),
  'quote.send': row('批准并发送报价', 'W', 'W', '-', 'G', '-', '-'),
  'psp.manage': row('连接支付机构、改收款账户', 'W', '-', '-', '-', 'W', '-', { FINANCE: ['owner_consent_required'] }),
  'payment_request.create': row('创建收款请求', 'W', 'W', '-', 'W', 'W', '-'),
  'refund.create': row('退款', 'W', '-', '-', '-', 'W', '-'),
  // 矩阵之外、由功能点明确要求的权限写在这里并注明出处
  'payment.reconcile': row('核销银行转账（E3-09：需财务角色并填备注）', 'W', '-', '-', '-', 'W', '-'),
  'social.connect': row('连接社媒账号', 'W', 'W', '-', '-', '-', '-'),
  'autopilot.grant': row('签署与撤销常设授权', 'W', 'W', '-', '-', '-', '-'),
  'content_plan.manage': row('改内容计划、取消帖子', 'W', 'W', 'W', '-', '-', '-'),
  'kyb.manage': row('企业验证', 'W', '-', '-', '-', '-', '-'),
  'audit.view': row('查看审计日志', 'W', 'W', '-', '-', '-', '-'),
  'tenant.delete_export': row('删除租户、导出全部数据', 'W', '-', '-', '-', '-', '-'),
}

export type AccessLevel = 'write' | 'read' | 'none'

export interface Member {
  role: Role
  /** 单独授权给这个成员的权限（role_grant 表里未撤销的记录） */
  grants?: readonly string[]
}

export interface Access {
  level: AccessLevel
  /** 这一格是否属于“可授权”：level 为 none 时，界面可以提示“可向所有者申请授权” */
  grantable: boolean
  conditions: readonly Condition[]
}

/** 某个成员对某项权限的实际访问级别 */
export function accessOf(member: Member, permission: Permission): Access {
  const r = PERMISSION_MATRIX[permission]
  const mark = r.marks[member.role]
  const conditions = r.conditions?.[member.role] ?? []
  if (mark === 'W') return { level: 'write', grantable: false, conditions }
  if (mark === 'R') return { level: 'read', grantable: false, conditions }
  if (mark === 'G') {
    const granted = (member.grants ?? []).includes(permission)
    return { level: granted ? 'write' : 'none', grantable: true, conditions }
  }
  return { level: 'none', grantable: false, conditions: [] }
}

/** mode 为 read 时，只读和可操作都算通过；为 write 时只有可操作算通过 */
export function can(member: Member, permission: Permission, mode: 'read' | 'write' = 'write'): boolean {
  const { level } = accessOf(member, permission)
  return mode === 'write' ? level === 'write' : level !== 'none'
}

/** 不通过就抛 forbidden；通过时把附带条件返回给调用方去落实 */
export function assertCan(member: Member, permission: Permission, mode: 'read' | 'write' = 'write'): readonly Condition[] {
  const a = accessOf(member, permission)
  const ok = mode === 'write' ? a.level === 'write' : a.level !== 'none'
  if (!ok) throw new AppError('forbidden', `role ${member.role} lacks ${permission} (${mode})`, { permission, mode, grantable: a.grantable })
  return a.conditions
}

/** 哪些权限可以由所有者或管理员单独授权给哪些角色（A2-07 审批人） */
export function grantablePermissions(role: Role): Permission[] {
  return PERMISSIONS.filter((p) => PERMISSION_MATRIX[p].marks[role] === 'G')
}

/** 一个角色的全部权限，供界面一次取走 */
export function permissionsOf(member: Member): Record<Permission, Access> {
  const out = {} as Record<Permission, Access>
  for (const p of PERMISSIONS) out[p] = accessOf(member, p)
  return out
}

/**
 * 角色之间谁能管谁：只有所有者和管理员能改成员；管理员不能动所有者，也不能把人提成所有者。
 * 所有权转让走单独的流程（双方确认加 24 小时冷静期，A2-04），不经这里。
 */
export function canAssignRole(actor: Member, targetCurrent: Role | null, targetNext: Role): boolean {
  if (!can(actor, 'member.manage')) return false
  if (targetNext === 'OWNER' || targetCurrent === 'OWNER') return false
  return true
}

/** 信任等级（A4-01）。存在租户上，高风险能力在后端检查。 */
export const TRUST_LEVELS = ['T0', 'T1', 'T2'] as const
export type TrustLevel = (typeof TRUST_LEVELS)[number]

/** 各项高风险能力要求的最低信任等级（A4-02 至 A4-04） */
export const TRUST_REQUIREMENTS = {
  'site.publish_subdomain': 'T0',
  'site.indexable': 'T1',
  'domain.bind_custom': 'T1',
  'social.autopublish': 'T1',
  'site.certificate_badge': 'T1',
  /** 连接支付机构、新增收款账户与付款链接、沙箱收款（E2-01，R-062） */
  'psp.connect': 'T1',
  /** 线下收款：银行转账与付款链接（A4-02 规定 T0 不能收款，这两种又不属在线收款；R-062，所有者已确认默认值） */
  'payment.collect_offline': 'T1',
  /** 经支付机构的正式收款（A4-04、R-062） */
  'payment.collect_online': 'T2',
} as const satisfies Record<string, TrustLevel>
export type TrustCapability = keyof typeof TRUST_REQUIREMENTS

export function trustAllows(level: TrustLevel, capability: TrustCapability): boolean {
  // 没登记门槛的能力、不认识的等级一律不放行：默认拒绝，而不是默认对 T0 开放
  if (!Object.hasOwn(TRUST_REQUIREMENTS, capability)) return false
  const have = TRUST_LEVELS.indexOf(level)
  const need = TRUST_LEVELS.indexOf(TRUST_REQUIREMENTS[capability])
  return have >= 0 && need >= 0 && have >= need
}

export function assertTrust(level: TrustLevel, capability: TrustCapability): void {
  if (!trustAllows(level, capability)) {
    throw new AppError('trust_level_required', `${capability} requires ${TRUST_REQUIREMENTS[capability]}, tenant is ${level}`, {
      capability,
      required: TRUST_REQUIREMENTS[capability],
      actual: level,
    })
  }
}

/**
 * 自主度（H6-01、H6-02）。L0 只能人做；L1 AI 起草、人批准；L2 在常设授权内自动执行；L3 本方案不提供。
 * default 是默认等级，max 是商户最多能调到的等级。
 */
export const AUTONOMY_LEVELS = ['L0', 'L1', 'L2'] as const
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number]

export const ACTION_AUTONOMY = {
  'fact.confirm': { default: 'L0', max: 'L0' },
  'site.publish': { default: 'L1', max: 'L1' },
  /** 事实同步、证书到期撤下：可授权为 L2 */
  'site.publish_fact_sync': { default: 'L1', max: 'L2' },
  'social.post': { default: 'L2', max: 'L2' },
  /** TikTok 固定 L1 */
  'social.post_tiktok': { default: 'L1', max: 'L1' },
  'inquiry.auto_receipt': { default: 'L2', max: 'L2' },
  'inquiry.reply': { default: 'L1', max: 'L1' },
  'quote.send': { default: 'L1', max: 'L1' },
  'refund.create': { default: 'L0', max: 'L0' },
  'psp.change_payout': { default: 'L0', max: 'L0' },
  'domain.change': { default: 'L0', max: 'L0' },
  'article.publish': { default: 'L1', max: 'L2' },
  'social.reply_comment': { default: 'L1', max: 'L2' },
  'data.delete': { default: 'L0', max: 'L0' },
  'data.export': { default: 'L0', max: 'L0' },
} as const satisfies Record<string, { default: AutonomyLevel; max: AutonomyLevel }>
export type AutonomousAction = keyof typeof ACTION_AUTONOMY

/**
 * 常设授权的最长有效天数（R-090，所有者已确认默认值）：只有上限为 L2 的动作能签常设授权；
 * social.post 依 F3-01 不超过 90 天，其余动作默认同样不超过 90 天。库内镜像 app_grant_max_days() 由 core-alignment 测试核对。
 */
export const GRANT_MAX_DAYS = {
  'site.publish_fact_sync': 90,
  'social.post': 90,
  'inquiry.auto_receipt': 90,
  'article.publish': 90,
  'social.reply_comment': 90,
} as const satisfies Partial<Record<AutonomousAction, number>>

/** 商户想把某个动作调到某个等级，是否允许 */
export function autonomyAllowed(action: AutonomousAction, level: AutonomyLevel): boolean {
  // 不认识的动作、不认识的等级（包括本方案不提供的 L3）一律不允许
  if (!Object.hasOwn(ACTION_AUTONOMY, action)) return false
  const want = AUTONOMY_LEVELS.indexOf(level)
  return want >= 0 && want <= AUTONOMY_LEVELS.indexOf(ACTION_AUTONOMY[action].max)
}
