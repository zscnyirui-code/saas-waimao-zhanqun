// ADM-SET 验收（规格 docs/engineering/adm-set-spec.md 第 A 节 0～29）：商户后台设置页面的服务端仓库 apps/admin/src/server/settings.ts。
// 由非实现方编写并锁定，实现者不得修改。模块背景见 docs/spec/modules/A2、A6、D2。
//
// 数据库：@platform/db/testing 的 createTestDb（进程内 PGlite，已跑全量迁移）。只在 PGlite 上跑，未在真实 PostgreSQL 上验证。
// 被测函数只拿 t.db。平台侧的动作（建租户与成员、邀请的旧数据、支持代入申请、代发暂停、询盘、品类、平台员工）
// 用库所有者连接（t.admin）切到 app_platform 按真实流转直接写；代入申请人是本文件建的 staff_account。
// 只有两处由库所有者在事务内临时 DISABLE TRIGGER USER 直接写（真实流程靠数据库时钟，测试里等不了）：
//   1. ownership_transfer：造一条“冷静期已过”的 COOLING_OFF 记录（cooling_off_started_at = now() - 25h、cooling_off_until = now() - 1h），
//      触发器会把应用传的冷静期时间改回去，所以只能关掉触发器写；之后的 completeOwnershipTransfer 在触发器打开的情况下跑。
//   2. support_access_grant：造一条“已同意但已到期”的 APPROVED 记录（同意只能出自商户请求，且到期要等 2 小时）。
//
// 假设（规格没写死的地方）：
// - session 形如 { tenantId, userId }；非成员、已停用成员、拿别家租户号冒充：所有带 db 的函数一律 forbidden。
// - 对没有 member.manage 的角色，权限检查先于 id 校验与业务检查：用本租户真实存在的 id 调用，断言 forbidden。
// - “返回 id”的函数：接受字符串，或带 id 字段的对象。
// - 时间字段允许是 ISO 字符串或 Date，一律 new Date(x) 比较；数值允许以字符串返回，用 Number() 比较。
// - 管理员把人设成所有者（changeRole 传 OWNER）：invalid_input 与 forbidden 都接受；所有者改自己的角色：invalid_input 与 forbidden 都接受
//   （“目标是所有者”和“改自己”两条同时命中）。管理员给所有者单独授权：invalid_input 与 forbidden 都接受（所有者没有可授权的格子）。
// - 拿别家租户的成员号发起转让、建分配规则，别家的品类：invalid_input 与 not_found 都接受（规格两条通则都可能命中）。
// - listMembers 的 name：display_name 为空串时视为“没有”，取邮箱 @ 前（库里 display_name NOT NULL，空串是唯一的“没有”）。
// - permissionMatrix() 的顺序不断言，按 permission 找行。
// - notificationEvents() 的形状没写死：只断言返回值里出现全部可通知事件、不出现不可通知的事件、出现六个分组名。
// - inviteMember 的令牌哈希：SHA-256(令牌字符串的 UTF-8) 或 SHA-256(base64url 解码后的 32 字节) 都接受。
// - getMyNotificationPrefs：没有任何行时 defaults.digest 不断言；tenant.inquiryRemindMinutes / inquiryEscalateMinutes 为 5 / 30 或 null 都接受；
//   tenant.channels 在没有租户行时不断言。channels 按集合比较（排序后比较）。quiet 的 start/end 为 'HH:MM'。
// - 审计 metadata.fields 里的字段名：驼峰或下划线都接受（只断言包含对应字段）。
// - createAssignmentRule 的默认 position：没有规则时为 0 或 10 都接受；有规则时为当前最大 + 10，上限 999。
// - listSupportAccess 的“最近 20 条”按 requested_at 倒序。staffName 只断言是非空、不含邮箱的字符串：商户请求（app_user）
//   按 0002 的 user_visible 策略读不到非本租户成员的 user_account，规格又写明不改迁移，取不到员工的 display_name 时给通用称呼也接受。
// - removeMember 只清空未结束（不在 WON / LOST / SPAM）的询盘分配；已结束的保留负责人。
// - 重放：撤销邀请、改角色、停用、移除、授权、撤销授权、代入决定、转让确认 / 完成 / 取消、询盘设置、可见范围、删规则，
//   重放第二次被拒（invalid_transition / not_found / conflict），库里只生效一次、审计只一条。

import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { AppError, grantablePermissions, NOTIFIABLE_EVENTS, PERMISSION_MATRIX, PERMISSIONS, ROLES } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  acceptOwnershipTransfer,
  cancelOwnershipTransfer,
  changeRole,
  completeOwnershipTransfer,
  createAssignmentRule,
  decideSupportAccess,
  deleteAssignmentRule,
  getInquirySettings,
  getMyNotificationPrefs,
  getOwnershipTransfer,
  grantPermission,
  inviteMember,
  listAssignmentRules,
  listInvites,
  listMembers,
  listSupportAccess,
  notificationEvents,
  permissionMatrix,
  removeMember,
  revokeInvite,
  revokePermission,
  revokeSupportAccess,
  saveMyNotificationPrefs,
  saveNotificationDefaults,
  setInquiryVisibility,
  setMemberStatus,
  settingsCapabilities,
  startOwnershipTransfer,
  updateAssignmentRule,
  updateInquirySettings,
} from '../src/server/settings'

let t: TestDb

// ---------------------------------------------------------------- 常量与工具

type Q = (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>
type Role = 'OWNER' | 'ADMIN' | 'EDITOR' | 'SALES' | 'FINANCE' | 'VIEWER'
type Session = { tenantId: string; userId: string }
type Member = Session & { membershipId: string; email: string; name: string }

// biome-ignore lint/suspicious/noExplicitAny: 被测模块由实现方提供，返回形状按规格断言
type Any = any

const STAFF = randomUUID()
const STAFF_NAME = '支持小林'
const STAFF_EMAIL = `staff-${randomBytes(4).toString('hex')}@platform.example`
const tag = () => randomBytes(4).toString('hex')
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ms = (v: unknown) => new Date(v as string).getTime()
const HOUR = 3_600_000
const sorted = (a: unknown) => [...((a as string[]) ?? [])].sort()

async function asPlat<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  let out: T | undefined
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    out = await fn(async (sql, params = []) => (await tx.query<Record<string, unknown>>(sql, params)).rows)
  })
  return out as T
}
const one = async (sql: string, params: unknown[] = []) => (await asPlat((q) => q(sql, params)))[0]
const rows = (sql: string, params: unknown[] = []) => asPlat((q) => q(sql, params))
const countOf = async (sql: string, params: unknown[] = []) => Number((await one(sql, params))!.n)

/** 临时关掉若干表的用户触发器，以 app_platform 直接写（只用于文件头写明的两处） */
async function forced<T>(tables: string[], fn: (q: Q) => Promise<T>): Promise<T> {
  let out: T | undefined
  await t.admin.transaction(async (tx) => {
    for (const tb of tables) await tx.query(`ALTER TABLE ${tb} DISABLE TRIGGER USER`)
    await tx.query('SET LOCAL ROLE app_platform')
    out = await fn(async (sql, params = []) => (await tx.query<Record<string, unknown>>(sql, params)).rows)
    await tx.query('RESET ROLE')
    for (const tb of tables) await tx.query(`ALTER TABLE ${tb} ENABLE TRIGGER USER`)
  })
  return out as T
}

async function caught(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => null,
    (e: unknown) => e,
  )
}
async function expectAppError(p: Promise<unknown>, code: string | readonly string[]): Promise<AppError> {
  const err = await caught(p)
  const codes = typeof code === 'string' ? [code] : code
  expect(err, `应当抛出 AppError(${codes.join('|')})`).toBeInstanceOf(AppError)
  expect(codes).toContain((err as AppError).code)
  return err as AppError
}
const sess = (m: Session): Session => ({ tenantId: m.tenantId, userId: m.userId })
const idOf = (r: unknown): string => (typeof r === 'string' ? r : ((r as Any)?.id as string))

const auditsIn = (tenantId: string, action: string) =>
  rows(`SELECT *, metadata::text AS m FROM audit_log WHERE tenant_id = $1 AND action = $2 ORDER BY created_at`, [tenantId, action])
const auditCount = (tenantId: string) => countOf(`SELECT count(*) AS n FROM audit_log WHERE tenant_id = $1`, [tenantId])
const meta = (a: Record<string, unknown>): Any => (typeof a.metadata === 'string' ? JSON.parse(a.metadata) : a.metadata)

/** 审计：USER、本人、本租户；metadata 不含邮箱、令牌、姓名 */
function expectAudit(a: Record<string, unknown> | undefined, actor: Session, secrets: string[] = []): void {
  expect(a, '应当有审计').toBeTruthy()
  expect(a!.actor_type).toBe('USER')
  expect(a!.actor_id).toBe(actor.userId)
  expect(a!.tenant_id).toBe(actor.tenantId)
  const m = String(a!.m ?? '')
  expect(m, 'metadata 不能含邮箱').not.toContain('@')
  for (const s of secrets) expect(m).not.toContain(s)
}

// ---------------------------------------------------------------- 造数据

interface Org {
  tenantId: string
  owner: Member
}

async function seedOrg(o: { timeZone?: string } = {}): Promise<Org> {
  const tenantId = randomUUID()
  const ownerId = randomUUID()
  const tg = randomBytes(5).toString('hex')
  const email = `owner-${tg}@example.com`
  const name = `老板${tg}`
  const membershipId = await asPlat(async (q) => {
    await q(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, time_zone)
       VALUES ($1, $2, $3, '测试灯具', 'VN', 'lighting', '1.0', $4)`,
      [tenantId, `st-${tg}`, `Lumen ${tg} Co., Ltd`, o.timeZone ?? 'Asia/Kuala_Lumpur'],
    )
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)`, [ownerId, email, name])
    const r = await q(`INSERT INTO membership (tenant_id, user_id, role, created_at) VALUES ($1, $2, 'OWNER', now() - interval '30 days') RETURNING id`, [
      tenantId,
      ownerId,
    ])
    return r[0]!.id as string
  })
  return { tenantId, owner: { tenantId, userId: ownerId, membershipId, email, name } }
}

interface MemberOpts {
  suspended?: boolean
  name?: string
  email?: string
  daysAgo?: number
  userId?: string // 已有的用户（加入第二个租户）
}
async function addMember(org: Org, role: Role, o: MemberOpts = {}): Promise<Member> {
  const tg = randomBytes(5).toString('hex')
  const userId = o.userId ?? randomUUID()
  const email = o.email ?? `${role.toLowerCase()}-${tg}@example.com`
  const name = o.name ?? `成员${tg}`
  const membershipId = await asPlat(async (q) => {
    if (!o.userId) await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)`, [userId, email, name])
    const days = o.daysAgo ?? 10
    const r = o.suspended
      ? await q(
          `INSERT INTO membership (tenant_id, user_id, role, status, suspended_at, created_at)
           VALUES ($1, $2, $3, 'SUSPENDED', now(), now() - make_interval(days => $4::int)) RETURNING id`,
          [org.tenantId, userId, role, days],
        )
      : await q(`INSERT INTO membership (tenant_id, user_id, role, created_at) VALUES ($1, $2, $3, now() - make_interval(days => $4::int)) RETURNING id`, [
          org.tenantId,
          userId,
          role,
          days,
        ])
    return r[0]!.id as string
  })
  return { tenantId: org.tenantId, userId, membershipId, email, name }
}

async function addLoneUser(): Promise<string> {
  const userId = randomUUID()
  await asPlat((q) => q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '路人')`, [userId, `lone-${tag()}@example.com`]))
  return userId
}

/** 所有角色齐全的租户 */
async function fullOrg(): Promise<{ org: Org; m: Record<Role, Member> }> {
  const org = await seedOrg()
  const m = { OWNER: org.owner } as Record<Role, Member>
  let d = 9
  for (const r of ['ADMIN', 'EDITOR', 'SALES', 'FINANCE', 'VIEWER'] as Role[]) m[r] = await addMember(org, r, { daysAgo: d-- })
  return { org, m }
}

async function membershipRow(id: string) {
  return one(`SELECT * FROM membership WHERE id = $1`, [id])
}

async function seedGrant(org: Org, membershipId: string, permission: string): Promise<string> {
  const r = await one(`INSERT INTO role_grant (tenant_id, membership_id, permission, granted_by) VALUES ($1, $2, $3, $4) RETURNING id`, [
    org.tenantId,
    membershipId,
    permission,
    org.owner.userId,
  ])
  return r!.id as string
}
const activeGrants = async (membershipId: string) =>
  (await rows(`SELECT permission FROM role_grant WHERE membership_id = $1 AND revoked_at IS NULL ORDER BY permission`, [membershipId])).map(
    (r) => r.permission as string,
  )

interface InviteSeed {
  email?: string
  role?: Exclude<Role, 'OWNER'>
  expired?: boolean
  minutesAgo?: number
  by?: string
}
async function seedInvite(org: Org, o: InviteSeed = {}): Promise<string> {
  const id = randomUUID()
  const hash = createHash('sha256').update(randomBytes(32)).digest()
  if (o.expired) {
    await asPlat((q) =>
      q(
        `INSERT INTO member_invite (id, tenant_id, email, role, token_hash, invited_by, created_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, now() - interval '8 days', now() - interval '1 day')`,
        [id, org.tenantId, o.email ?? `inv-${tag()}@example.com`, o.role ?? 'VIEWER', hash, o.by ?? org.owner.userId],
      ),
    )
  } else {
    await asPlat((q) =>
      q(
        `INSERT INTO member_invite (id, tenant_id, email, role, token_hash, invited_by, created_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, now() - make_interval(mins => $7::int), now() - make_interval(mins => $7::int) + interval '7 days')`,
        [id, org.tenantId, o.email ?? `inv-${tag()}@example.com`, o.role ?? 'VIEWER', hash, o.by ?? org.owner.userId, o.minutesAgo ?? 0],
      ),
    )
  }
  return id
}

async function seedSupportRequest(org: Org, o: { reason?: string; minutesAgo?: number; mode?: 'READ_ONLY' | 'READ_WRITE' } = {}): Promise<string> {
  const r = await one(
    `INSERT INTO support_access_grant (tenant_id, staff_user_id, reason, access_mode, requested_at)
     VALUES ($1, $2, $3, $4, now() - make_interval(mins => $5::int)) RETURNING id`,
    [org.tenantId, STAFF, o.reason ?? '排查发布失败的问题', o.mode ?? 'READ_ONLY', o.minutesAgo ?? 0],
  )
  return r!.id as string
}

/** 已同意但已到期（文件头写明：关触发器写） */
async function seedExpiredApproval(org: Org): Promise<string> {
  const id = randomUUID()
  await forced(['support_access_grant'], (q) =>
    q(
      `INSERT INTO support_access_grant (id, tenant_id, staff_user_id, reason, status, consent_via, requested_at, decided_by, decided_at, expires_at)
       VALUES ($1, $2, $3, '看一下域名配置', 'APPROVED', 'ADMIN_CONSOLE', now() - interval '4 hours', $4, now() - interval '3 hours', now() - interval '2 hours')`,
      [id, org.tenantId, STAFF, org.owner.userId],
    ),
  )
  return id
}

/** 冷静期已过的 COOLING_OFF 转让（文件头写明：关触发器写） */
async function seedRipeTransfer(org: Org, to: Member): Promise<string> {
  const id = randomUUID()
  await forced(['ownership_transfer'], (q) =>
    q(
      `INSERT INTO ownership_transfer (id, tenant_id, kind, from_user_id, to_user_id, status, from_confirmed_at, to_confirmed_at,
                                       cooling_off_started_at, cooling_off_until, created_at)
       VALUES ($1, $2, 'TRANSFER', $3, $4, 'COOLING_OFF', now() - interval '26 hours', now() - interval '25 hours',
               now() - interval '25 hours', now() - interval '1 hour', now() - interval '26 hours')`,
      [id, org.tenantId, org.owner.userId, to.userId],
    ),
  )
  return id
}

async function seedInquiry(org: Org, o: { assignee?: string | null; status?: string } = {}): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(`INSERT INTO inquiry (id, tenant_id, channel, buyer_name, message, status, assignee_id) VALUES ($1, $2, 'WEB_FORM', 'John', 'Need lamps', $3, $4)`, [
      id,
      org.tenantId,
      o.status ?? 'NEW',
      o.assignee ?? null,
    ]),
  )
  return id
}

async function seedCategory(org: Org, name = `分类${tag()}`): Promise<string> {
  const id = randomUUID()
  await asPlat((q) => q(`INSERT INTO product_category (id, tenant_id, name_zh, slug) VALUES ($1, $2, $3, $4)`, [id, org.tenantId, name, `c-${tag()}-${tag()}`]))
  return id
}

async function seedRule(org: Org, membershipId: string, o: { country?: string | null; categoryId?: string | null; position?: number } = {}): Promise<string> {
  const r = await one(
    `INSERT INTO inquiry_assignment_rule (tenant_id, membership_id, match_country, match_category_id, position) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [org.tenantId, membershipId, o.country ?? null, o.categoryId ?? null, o.position ?? 0],
  )
  return r!.id as string
}

const ruleRow = (id: string) => one(`SELECT * FROM inquiry_assignment_rule WHERE id = $1`, [id])
const prefRows = (tenantId: string, userId: string | null) =>
  userId === null
    ? rows(`SELECT * FROM notification_pref WHERE tenant_id = $1 AND user_id IS NULL ORDER BY event_type`, [tenantId])
    : rows(`SELECT * FROM notification_pref WHERE tenant_id = $1 AND user_id = $2 ORDER BY event_type`, [tenantId, userId])

beforeAll(async () => {
  t = await createTestDb()
  await asPlat(async (q) => {
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)`, [STAFF, STAFF_EMAIL, STAFF_NAME])
    await q(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'SUPPORT')`, [STAFF])
  })
}, 120_000)

afterAll(async () => {
  await t?.close()
})

// ---------------------------------------------------------------- 权限总表

describe('权限：六个角色、非成员、停用成员、别家租户号', () => {
  let org: Org
  let other: Org
  let m: Record<Role, Member>
  let suspended: Member
  let lone: string
  let inviteId: string
  let supportId: string
  let ruleId: string
  let grantTarget: Member

  beforeAll(async () => {
    ;({ org, m } = await fullOrg())
    other = await seedOrg()
    suspended = await addMember(org, 'VIEWER', { suspended: true })
    lone = await addLoneUser()
    grantTarget = await addMember(org, 'SALES')
    await seedGrant(org, grantTarget.membershipId, 'quote.send')
    inviteId = await seedInvite(org)
    supportId = await seedSupportRequest(org)
    ruleId = await seedRule(org, m.SALES.membershipId, { country: 'US' })
  })

  // member.manage 读
  const managerReads: [string, (s: Session) => Promise<unknown>][] = [
    ['listMembers', (s) => listMembers(t.db, s)],
    ['listInvites', (s) => listInvites(t.db, s)],
    ['listSupportAccess', (s) => listSupportAccess(t.db, s)],
    ['getInquirySettings', (s) => getInquirySettings(t.db, s)],
    ['listAssignmentRules', (s) => listAssignmentRules(t.db, s)],
  ]
  // member.manage 写（目标都是本租户真实存在的）
  const managerWrites = (): [string, (s: Session) => Promise<unknown>][] => [
    ['inviteMember', (s) => inviteMember(t.db, s, { email: `new-${tag()}@example.com`, role: 'VIEWER' })],
    ['revokeInvite', (s) => revokeInvite(t.db, s, inviteId)],
    ['changeRole', (s) => changeRole(t.db, s, m.VIEWER.membershipId, 'SALES')],
    ['setMemberStatus', (s) => setMemberStatus(t.db, s, m.VIEWER.membershipId, 'SUSPENDED')],
    ['removeMember', (s) => removeMember(t.db, s, m.VIEWER.membershipId)],
    ['grantPermission', (s) => grantPermission(t.db, s, m.EDITOR.membershipId, 'site.publish')],
    ['revokePermission', (s) => revokePermission(t.db, s, grantTarget.membershipId, 'quote.send')],
    ['decideSupportAccess', (s) => decideSupportAccess(t.db, s, supportId, 'DENY', {})],
    ['revokeSupportAccess', (s) => revokeSupportAccess(t.db, s, supportId)],
    ['updateInquirySettings', (s) => updateInquirySettings(t.db, s, { firstResponseTargetMinutes: 60 })],
    ['setInquiryVisibility', (s) => setInquiryVisibility(t.db, s, true)],
    ['createAssignmentRule', (s) => createAssignmentRule(t.db, s, { membershipId: m.SALES.membershipId, matchCountry: 'DE' })],
    ['updateAssignmentRule', (s) => updateAssignmentRule(t.db, s, ruleId, { enabled: false })],
    ['deleteAssignmentRule', (s) => deleteAssignmentRule(t.db, s, ruleId)],
    ['saveNotificationDefaults', (s) => saveNotificationDefaults(t.db, s, { inquiryRemindMinutes: 10 })],
    ['startOwnershipTransfer', (s) => startOwnershipTransfer(t.db, s, m.ADMIN.membershipId)],
  ]
  // 任何在任成员
  const memberCalls: [string, (s: Session) => Promise<unknown>][] = [
    ['settingsCapabilities', (s) => settingsCapabilities(t.db, s)],
    ['getOwnershipTransfer', (s) => getOwnershipTransfer(t.db, s)],
    ['getMyNotificationPrefs', (s) => getMyNotificationPrefs(t.db, s)],
    ['saveMyNotificationPrefs', (s) => saveMyNotificationPrefs(t.db, s, { defaults: { channels: ['EMAIL'] } })],
  ]

  async function snapshot() {
    return {
      members: await rows(`SELECT id, role, status FROM membership WHERE tenant_id = $1 ORDER BY id`, [org.tenantId]),
      invites: await rows(`SELECT id, status FROM member_invite WHERE tenant_id = $1 ORDER BY id`, [org.tenantId]),
      grants: await rows(`SELECT id, revoked_at FROM role_grant WHERE tenant_id = $1 ORDER BY id`, [org.tenantId]),
      support: await rows(`SELECT id, status FROM support_access_grant WHERE tenant_id = $1 ORDER BY id`, [org.tenantId]),
      settings: await rows(`SELECT * FROM inquiry_setting WHERE tenant_id = $1`, [org.tenantId]),
      visibility: (await one(`SELECT sales_sees_own_inquiries_only AS v FROM tenant WHERE id = $1`, [org.tenantId]))!.v,
      rules: await rows(`SELECT id, enabled FROM inquiry_assignment_rule WHERE tenant_id = $1 ORDER BY id`, [org.tenantId]),
      tenantPrefs: await prefRows(org.tenantId, null),
      transfers: await countOf(`SELECT count(*) AS n FROM ownership_transfer WHERE tenant_id = $1`, [org.tenantId]),
      audits: await auditCount(org.tenantId),
    }
  }

  it('编辑、业务、财务、只读：member.manage 的读写全部 forbidden，库里不变、不写审计', async () => {
    const before = await snapshot()
    for (const r of ['EDITOR', 'SALES', 'FINANCE', 'VIEWER'] as Role[]) {
      for (const [name, fn] of [...managerReads, ...managerWrites()]) {
        const err = await caught(fn(sess(m[r])))
        expect(err, `${r} ${name}`).toBeInstanceOf(AppError)
        expect((err as AppError).code, `${r} ${name}`).toBe('forbidden')
      }
    }
    expect(await snapshot()).toEqual(before)
  })

  it('编辑、业务、财务、只读：本人的通知偏好、能力、转让卡片照常可用', async () => {
    for (const r of ['EDITOR', 'SALES', 'FINANCE', 'VIEWER'] as Role[]) {
      for (const [name, fn] of memberCalls) {
        const err = await caught(fn(sess(m[r])))
        expect(err, `${r} ${name}`).toBeNull()
      }
    }
  })

  it('所有者、管理员能读 member.manage 的全部页面', async () => {
    for (const r of ['OWNER', 'ADMIN'] as Role[]) {
      for (const [name, fn] of [...managerReads, ...memberCalls]) {
        const err = await caught(fn(sess(m[r])))
        expect(err, `${r} ${name}`).toBeNull()
      }
    }
  })

  it('非成员、已停用成员、拿别家租户号冒充：所有带 db 的函数 forbidden，库里不变', async () => {
    const before = await snapshot()
    const bad = [{ tenantId: org.tenantId, userId: lone }, sess(suspended), { tenantId: org.tenantId, userId: other.owner.userId }]
    for (const s of bad) {
      for (const [name, fn] of [...managerReads, ...managerWrites(), ...memberCalls]) {
        const err = await caught(fn(s))
        expect(err, `${s.userId} ${name}`).toBeInstanceOf(AppError)
        expect((err as AppError).code, `${s.userId} ${name}`).toBe('forbidden')
      }
    }
    expect(await snapshot()).toEqual(before)
    expect(await prefRows(org.tenantId, suspended.userId)).toHaveLength(0)
  })

  it('settingsCapabilities 按角色给出', async () => {
    expect(await settingsCapabilities(t.db, sess(m.OWNER))).toMatchObject({ canManageMembers: true, isOwner: true, role: 'OWNER' })
    expect(await settingsCapabilities(t.db, sess(m.ADMIN))).toMatchObject({ canManageMembers: true, isOwner: false, role: 'ADMIN' })
    for (const r of ['EDITOR', 'SALES', 'FINANCE', 'VIEWER'] as Role[]) {
      expect(await settingsCapabilities(t.db, sess(m[r])), r).toMatchObject({ canManageMembers: false, isOwner: false, role: r })
    }
  })

  it('单独授权不让人获得 member.manage：带 site.publish 授权的编辑照样 forbidden', async () => {
    const ed = await addMember(org, 'EDITOR')
    await seedGrant(org, ed.membershipId, 'site.publish')
    await expectAppError(listMembers(t.db, sess(ed)), 'forbidden')
    expect(await settingsCapabilities(t.db, sess(ed))).toMatchObject({ canManageMembers: false })
  })
})

// ---------------------------------------------------------------- 10 / 26 纯函数

describe('10 permissionMatrix、26 notificationEvents', () => {
  it('permissionMatrix 覆盖全部权限，marks 与 PERMISSION_MATRIX 一致', () => {
    const mx = permissionMatrix() as Any[]
    expect(Array.isArray(mx)).toBe(true)
    expect(mx).toHaveLength(PERMISSIONS.length)
    for (const p of PERMISSIONS) {
      const row = mx.find((r) => r.permission === p)
      expect(row, p).toBeTruthy()
      expect(row.label).toBe(PERMISSION_MATRIX[p].label)
      expect(row.marks).toEqual(PERMISSION_MATRIX[p].marks)
    }
    expect(mx.find((r) => r.permission === 'site.publish').marks.EDITOR).toBe('G')
    expect(mx.find((r) => r.permission === 'member.manage').marks).toEqual({ OWNER: 'W', ADMIN: 'W', EDITOR: '-', SALES: '-', FINANCE: '-', VIEWER: '-' })
  })

  it('notificationEvents 含全部可通知事件、六个分组，不含不可通知的事件', () => {
    const ev = notificationEvents()
    const s = JSON.stringify(ev)
    for (const e of NOTIFIABLE_EVENTS) expect(s, e).toContain(`"${e}"`)
    for (const bad of ['member.invited', 'fact.confirmed', 'usage.charged', 'post.published']) expect(s).not.toContain(`"${bad}"`)
    for (const g of ['inquiry', 'payment', 'social', 'site', 'wallet', 'account']) expect(s, g).toContain(`"${g}"`)
  })
})

// ---------------------------------------------------------------- 1 listMembers

describe('1 listMembers', () => {
  let org: Org
  let other: Org
  let m: Record<Role, Member>
  let sales2: Member
  let noName: Member
  let susp: Member

  beforeAll(async () => {
    org = await seedOrg()
    other = await seedOrg()
    m = { OWNER: org.owner } as Record<Role, Member>
    // 加入时间故意打乱：业务 2 比业务 1 早加入
    m.VIEWER = await addMember(org, 'VIEWER', { daysAgo: 20 })
    m.SALES = await addMember(org, 'SALES', { daysAgo: 5 })
    sales2 = await addMember(org, 'SALES', { daysAgo: 8 })
    m.ADMIN = await addMember(org, 'ADMIN', { daysAgo: 1 })
    noName = await addMember(org, 'EDITOR', { name: '', email: `nick.wang-${tag()}@example.com`, daysAgo: 3 })
    m.EDITOR = noName
    m.FINANCE = await addMember(org, 'FINANCE', { daysAgo: 2 })
    susp = await addMember(org, 'FINANCE', { suspended: true, daysAgo: 1 })
    await seedGrant(org, m.SALES.membershipId, 'quote.send')
    const revoked = await seedGrant(org, sales2.membershipId, 'quote.send')
    await asPlat((q) => q(`UPDATE role_grant SET revoked_at = now(), revoked_by = $2 WHERE id = $1`, [revoked, org.owner.userId]))
    await seedInvite(org) // 待接受、未过期：算名额
    await seedInvite(org, { expired: true }) // 已过期：不算
    await addMember(other, 'SALES')
  })

  it('按角色顺序、加入时间排列；字段齐全；本人标 isSelf', async () => {
    const r = (await listMembers(t.db, sess(m.ADMIN))) as Any
    const ids = r.items.map((x: Any) => x.membershipId)
    expect(ids).toEqual([
      org.owner.membershipId,
      m.ADMIN.membershipId,
      noName.membershipId,
      sales2.membershipId,
      m.SALES.membershipId,
      m.FINANCE.membershipId,
      susp.membershipId,
      m.VIEWER.membershipId,
    ])
    // 精确顺序：OWNER、ADMIN、EDITOR、SALES(早)、SALES(晚)、FINANCE(早)、FINANCE(晚)、VIEWER
    const roleOrder = r.items.map((x: Any) => ROLES.indexOf(x.role))
    expect([...roleOrder].sort((a: number, b: number) => a - b)).toEqual(roleOrder)
    expect(ids.indexOf(sales2.membershipId)).toBeLessThan(ids.indexOf(m.SALES.membershipId))
    expect(ids.indexOf(m.FINANCE.membershipId)).toBeLessThan(ids.indexOf(susp.membershipId))
    expect(ids).toHaveLength(8)
    const self = r.items.find((x: Any) => x.membershipId === m.ADMIN.membershipId)
    expect(self).toMatchObject({ userId: m.ADMIN.userId, name: m.ADMIN.name, email: m.ADMIN.email, role: 'ADMIN', status: 'ACTIVE', isSelf: true })
    expect(Number.isNaN(ms(self.joinedAt))).toBe(false)
    expect(r.items.filter((x: Any) => x.isSelf)).toHaveLength(1)
    expect(r.items.find((x: Any) => x.membershipId === susp.membershipId).status).toBe('SUSPENDED')
  })

  it('display_name 为空时 name 取邮箱 @ 前', async () => {
    const r = (await listMembers(t.db, sess(m.OWNER))) as Any
    const x = r.items.find((i: Any) => i.membershipId === noName.membershipId)
    expect(x.name).toBe(noName.email.split('@')[0])
  })

  it('grants 只列未撤销的单独授权', async () => {
    const r = (await listMembers(t.db, sess(m.OWNER))) as Any
    expect(r.items.find((i: Any) => i.membershipId === m.SALES.membershipId).grants).toEqual(['quote.send'])
    expect(r.items.find((i: Any) => i.membershipId === sales2.membershipId).grants).toEqual([])
  })

  it('limit = 10；used = 在任成员（含停用）+ 待接受未过期的邀请；看不到别家的成员', async () => {
    const r = (await listMembers(t.db, sess(m.OWNER))) as Any
    expect(r.limit).toBe(10)
    expect(r.used).toBe(9)
    const s = JSON.stringify(r)
    expect(s).not.toContain(other.owner.userId)
    expect(s).not.toContain(other.owner.email)
  })
})

// ---------------------------------------------------------------- 2 / 3 / 4 邀请

describe('2/3/4 listInvites、inviteMember、revokeInvite', () => {
  let org: Org
  let other: Org
  let admin: Member
  let sales: Member

  // 每个用例一个新租户：避免前面用例的邀请占满 10 个名额
  beforeEach(async () => {
    org = await seedOrg()
    other = await seedOrg()
    admin = await addMember(org, 'ADMIN')
    sales = await addMember(org, 'SALES')
  })

  it('inviteMember：邮箱去空格转小写；令牌 32 字节 base64url 只返回一次，库里只存 SHA-256；审计不含邮箱与令牌', async () => {
    const raw = `  Alice.${tag()}@Example.COM `
    const email = raw.trim().toLowerCase()
    const r = (await inviteMember(t.db, sess(org.owner), { email: raw, role: 'EDITOR' })) as Any
    expect(r.id).toMatch(UUID_RE)
    expect(typeof r.token).toBe('string')
    expect(r.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(Buffer.from(r.token, 'base64url')).toHaveLength(32)
    const exp = ms(r.expiresAt)
    expect(exp).toBeGreaterThan(Date.now() + 6.9 * 24 * HOUR)
    expect(exp).toBeLessThanOrEqual(Date.now() + 7 * 24 * HOUR + 60_000)

    const row = (await one(`SELECT *, encode(token_hash, 'hex') AS h FROM member_invite WHERE id = $1`, [r.id]))!
    expect(row).toMatchObject({ tenant_id: org.tenantId, email, role: 'EDITOR', status: 'PENDING', invited_by: org.owner.userId })
    const h1 = createHash('sha256').update(r.token, 'utf8').digest('hex')
    const h2 = createHash('sha256').update(Buffer.from(r.token, 'base64url')).digest('hex')
    expect([h1, h2]).toContain(row.h)

    // 令牌明文不出现在库里的任何邀请列、列表、审计里
    const list = await listInvites(t.db, sess(org.owner))
    const ls = JSON.stringify(list)
    expect(ls).not.toContain(r.token)
    expect(ls).not.toMatch(/token/i)
    expect(ls).not.toContain(row.h as string)
    const a = await auditsIn(org.tenantId, 'member.invite')
    expect(a).toHaveLength(1)
    expectAudit(a[0], sess(org.owner), [r.token, email, row.h as string])
    expect(String(a[0]!.m)).toContain('EDITOR')
  })

  it('两次邀请的令牌不同', async () => {
    const a = (await inviteMember(t.db, sess(org.owner), { email: `t1-${tag()}@example.com`, role: 'VIEWER' })) as Any
    const b = (await inviteMember(t.db, sess(org.owner), { email: `t2-${tag()}@example.com`, role: 'VIEWER' })) as Any
    expect(a.token).not.toBe(b.token)
  })

  it('邮箱格式不对、超过 254 字 → invalid_input', async () => {
    for (const email of ['not-an-email', '', '   ', 'a@', '@b.com', `${'a'.repeat(250)}@example.com`, 42]) {
      await expectAppError(inviteMember(t.db, sess(org.owner), { email: email as string, role: 'VIEWER' }), 'invalid_input')
    }
  })

  it('role 只能是 ADMIN/EDITOR/SALES/FINANCE/VIEWER', async () => {
    for (const role of ['OWNER', 'GOD', '', 'admin']) {
      await expectAppError(inviteMember(t.db, sess(org.owner), { email: `r-${tag()}@example.com`, role: role as Any }), 'invalid_input')
    }
  })

  it('管理员邀请 ADMIN → forbidden；邀请 SALES 可以', async () => {
    const before = await countOf(`SELECT count(*) AS n FROM member_invite WHERE tenant_id = $1`, [org.tenantId])
    await expectAppError(inviteMember(t.db, sess(admin), { email: `adm-${tag()}@example.com`, role: 'ADMIN' }), 'forbidden')
    expect(await countOf(`SELECT count(*) AS n FROM member_invite WHERE tenant_id = $1`, [org.tenantId])).toBe(before)
    const r = (await inviteMember(t.db, sess(admin), { email: `s-${tag()}@example.com`, role: 'SALES' })) as Any
    expect((await one(`SELECT invited_by FROM member_invite WHERE id = $1`, [r.id]))!.invited_by).toBe(admin.userId)
  })

  it('所有者可以邀请 ADMIN', async () => {
    const r = (await inviteMember(t.db, sess(org.owner), { email: `a-${tag()}@example.com`, role: 'ADMIN' })) as Any
    expect((await one(`SELECT role FROM member_invite WHERE id = $1`, [r.id]))!.role).toBe('ADMIN')
  })

  it('已是本租户在任成员（大小写不同也算） → conflict；别家租户的成员可以邀请', async () => {
    await expectAppError(inviteMember(t.db, sess(org.owner), { email: sales.email.toUpperCase(), role: 'VIEWER' }), 'conflict')
    const r = await inviteMember(t.db, sess(org.owner), { email: other.owner.email, role: 'VIEWER' })
    expect(idOf(r)).toMatch(UUID_RE)
  })

  it('同邮箱已有待接受未过期的邀请 → conflict（重放只生效一次）', async () => {
    const email = `dup-${tag()}@example.com`
    await inviteMember(t.db, sess(org.owner), { email, role: 'VIEWER' })
    await expectAppError(inviteMember(t.db, sess(org.owner), { email, role: 'SALES' }), 'conflict')
    await expectAppError(inviteMember(t.db, sess(org.owner), { email: ` ${email.toUpperCase()}`, role: 'VIEWER' }), 'conflict')
    expect(await countOf(`SELECT count(*) AS n FROM member_invite WHERE tenant_id = $1 AND email = $2`, [org.tenantId, email])).toBe(1)
  })

  it('同邮箱的旧邀请已过期：先标 EXPIRED，再建新的', async () => {
    const email = `old-${tag()}@example.com`
    const old = await seedInvite(org, { email, expired: true })
    const r = (await inviteMember(t.db, sess(org.owner), { email, role: 'FINANCE' })) as Any
    const o = (await one(`SELECT status, closed_at FROM member_invite WHERE id = $1`, [old]))!
    expect(o.status).toBe('EXPIRED')
    expect(o.closed_at).not.toBeNull()
    expect((await one(`SELECT status FROM member_invite WHERE id = $1`, [r.id]))!.status).toBe('PENDING')
  })

  it('同邮箱在别家租户有待接受邀请不影响本租户', async () => {
    const email = `x-${tag()}@example.com`
    await seedInvite(other, { email })
    expect(idOf(await inviteMember(t.db, sess(org.owner), { email, role: 'VIEWER' }))).toMatch(UUID_RE)
  })

  it('listInvites：只列本租户 PENDING 的，按创建时间倒序，带 invitedBy 与 expired，不含 token_hash', async () => {
    const o2 = await seedOrg()
    const ad = await addMember(o2, 'ADMIN', { name: '管理员阿美' })
    const older = await seedInvite(o2, { minutesAgo: 120, by: ad.userId, role: 'SALES', email: `older-${tag()}@example.com` })
    const newer = await seedInvite(o2, { minutesAgo: 5 })
    const expired = await seedInvite(o2, { expired: true })
    const revoked = await seedInvite(o2, { minutesAgo: 1 })
    await asPlat((q) => q(`UPDATE member_invite SET status = 'REVOKED' WHERE id = $1`, [revoked]))
    await seedInvite(other)

    const list = (await listInvites(t.db, sess(o2.owner))) as Any[]
    expect(list.map((x) => x.id)).toEqual([newer, older, expired])
    const o = list.find((x) => x.id === older)
    expect(o).toMatchObject({ role: 'SALES', invitedBy: { id: ad.userId, name: '管理员阿美' }, expired: false })
    expect(o.email).toMatch(/^older-/)
    expect(Number.isNaN(ms(o.createdAt))).toBe(false)
    expect(Number.isNaN(ms(o.expiresAt))).toBe(false)
    expect(list.find((x) => x.id === expired).expired).toBe(true)
    expect(JSON.stringify(list)).not.toMatch(/token_?hash|tokenHash/i)
  })

  it('revokeInvite：PENDING → REVOKED；重放 invalid_transition，审计一条', async () => {
    const id = await seedInvite(org)
    await revokeInvite(t.db, sess(admin), id)
    const r = (await one(`SELECT status, closed_at FROM member_invite WHERE id = $1`, [id]))!
    expect(r.status).toBe('REVOKED')
    expect(r.closed_at).not.toBeNull()
    await expectAppError(revokeInvite(t.db, sess(admin), id), 'invalid_transition')
    const a = (await auditsIn(org.tenantId, 'member.invite_revoke')).filter((x) => x.target_id === id || String(x.m).includes(id))
    expect(a).toHaveLength(1)
    expectAudit(a[0], sess(admin))
  })

  it('revokeInvite：已过期标 EXPIRED 的 → invalid_transition；id 不是 UUID → invalid_input；不存在、别家的 → not_found 且不变', async () => {
    const email = `e-${tag()}@example.com`
    const exp = await seedInvite(org, { email, expired: true })
    await asPlat((q) => q(`UPDATE member_invite SET status = 'EXPIRED' WHERE id = $1`, [exp]))
    await expectAppError(revokeInvite(t.db, sess(org.owner), exp), 'invalid_transition')
    await expectAppError(revokeInvite(t.db, sess(org.owner), 'abc'), 'invalid_input')
    await expectAppError(revokeInvite(t.db, sess(org.owner), randomUUID()), 'not_found')
    const theirs = await seedInvite(other)
    await expectAppError(revokeInvite(t.db, sess(org.owner), theirs), 'not_found')
    expect((await one(`SELECT status FROM member_invite WHERE id = $1`, [theirs]))!.status).toBe('PENDING')
  })
})

describe('3 inviteMember：成员上限 10', () => {
  it('在任成员（含停用）+ 待接受未过期邀请达到 10 → precondition_failed；过期邀请不算', async () => {
    const org = await seedOrg()
    for (let i = 0; i < 7; i++) await addMember(org, 'VIEWER')
    await addMember(org, 'SALES', { suspended: true }) // 9 人
    await seedInvite(org, { expired: true })
    // 9 人 + 0 份有效邀请：还能邀 1 个
    const first = await inviteMember(t.db, sess(org.owner), { email: `cap1-${tag()}@example.com`, role: 'VIEWER' })
    expect(idOf(first)).toMatch(UUID_RE)
    const before = await countOf(`SELECT count(*) AS n FROM member_invite WHERE tenant_id = $1`, [org.tenantId])
    await expectAppError(inviteMember(t.db, sess(org.owner), { email: `cap2-${tag()}@example.com`, role: 'VIEWER' }), 'precondition_failed')
    expect(await countOf(`SELECT count(*) AS n FROM member_invite WHERE tenant_id = $1`, [org.tenantId])).toBe(before)
    const lm = (await listMembers(t.db, sess(org.owner))) as Any
    expect(lm.used).toBe(10)
    // 撤销一份邀请后又能邀
    await revokeInvite(t.db, sess(org.owner), idOf(first))
    expect(idOf(await inviteMember(t.db, sess(org.owner), { email: `cap3-${tag()}@example.com`, role: 'VIEWER' }))).toMatch(UUID_RE)
  })
})

// ---------------------------------------------------------------- 5 changeRole

describe('5 changeRole', () => {
  let org: Org
  let other: Org
  let m: Record<Role, Member>

  beforeAll(async () => {
    ;({ org, m } = await fullOrg())
    other = await seedOrg()
  })

  it('所有者把只读改成财务；审计带 from、to；重放 invalid_transition，审计一条', async () => {
    const v = await addMember(org, 'VIEWER')
    await changeRole(t.db, sess(org.owner), v.membershipId, 'FINANCE')
    expect((await membershipRow(v.membershipId))!.role).toBe('FINANCE')
    await expectAppError(changeRole(t.db, sess(org.owner), v.membershipId, 'FINANCE'), 'invalid_transition')
    const a = (await auditsIn(org.tenantId, 'member.role')).filter((x) => String(x.m).includes(v.membershipId) || x.target_id === v.membershipId)
    expect(a).toHaveLength(1)
    expectAudit(a[0], sess(org.owner), [v.name])
    expect(meta(a[0]!)).toMatchObject({ from: 'VIEWER', to: 'FINANCE' })
  })

  it('换角色时撤销不可授权的单独授权：业务带 quote.send 改成编辑，授权被撤销，审计 revokedGrants', async () => {
    const s = await addMember(org, 'SALES')
    const g = await seedGrant(org, s.membershipId, 'quote.send')
    await changeRole(t.db, sess(m.ADMIN), s.membershipId, 'EDITOR')
    const row = (await one(`SELECT revoked_at, revoked_by FROM role_grant WHERE id = $1`, [g]))!
    expect(row.revoked_at).not.toBeNull()
    expect(row.revoked_by).toBe(m.ADMIN.userId)
    expect(await activeGrants(s.membershipId)).toEqual([])
    const a = (await auditsIn(org.tenantId, 'member.role')).filter((x) => String(x.m).includes(s.membershipId) || x.target_id === s.membershipId)
    expect(a).toHaveLength(1)
    expect(meta(a[0]!)).toMatchObject({ from: 'SALES', to: 'EDITOR', revokedGrants: ['quote.send'] })
    // grantablePermissions(EDITOR) 不含 quote.send，前提成立
    expect(grantablePermissions('EDITOR')).not.toContain('quote.send')
  })

  it('编辑带 site.publish 改成只读：授权被撤销；没有授权时 revokedGrants 为空', async () => {
    const e = await addMember(org, 'EDITOR')
    await seedGrant(org, e.membershipId, 'site.publish')
    await changeRole(t.db, sess(org.owner), e.membershipId, 'VIEWER')
    expect(await activeGrants(e.membershipId)).toEqual([])
    const f = await addMember(org, 'FINANCE')
    await changeRole(t.db, sess(org.owner), f.membershipId, 'VIEWER')
    const a = (await auditsIn(org.tenantId, 'member.role')).find((x) => String(x.m).includes(f.membershipId) || x.target_id === f.membershipId)
    expect(meta(a!).revokedGrants ?? []).toEqual([])
  })

  it('role 不能是 OWNER 或非法值 → invalid_input', async () => {
    for (const role of ['OWNER', 'BOSS', '', null]) {
      await expectAppError(changeRole(t.db, sess(org.owner), m.VIEWER.membershipId, role as Any), 'invalid_input')
    }
    expect((await membershipRow(m.VIEWER.membershipId))!.role).toBe('VIEWER')
  })

  it('管理员不能动所有者、不能把人设成管理员或所有者、不能改另一位管理员', async () => {
    const admin2 = await addMember(org, 'ADMIN')
    await expectAppError(changeRole(t.db, sess(m.ADMIN), org.owner.membershipId, 'VIEWER'), 'forbidden')
    await expectAppError(changeRole(t.db, sess(m.ADMIN), m.VIEWER.membershipId, 'ADMIN'), 'forbidden')
    await expectAppError(changeRole(t.db, sess(m.ADMIN), m.VIEWER.membershipId, 'OWNER'), ['forbidden', 'invalid_input'])
    await expectAppError(changeRole(t.db, sess(m.ADMIN), admin2.membershipId, 'VIEWER'), 'forbidden')
    expect((await membershipRow(org.owner.membershipId))!.role).toBe('OWNER')
    expect((await membershipRow(m.VIEWER.membershipId))!.role).toBe('VIEWER')
    expect((await membershipRow(admin2.membershipId))!.role).toBe('ADMIN')
  })

  it('所有者可以把人提成管理员、把管理员降级', async () => {
    const v = await addMember(org, 'VIEWER')
    await changeRole(t.db, sess(org.owner), v.membershipId, 'ADMIN')
    expect((await membershipRow(v.membershipId))!.role).toBe('ADMIN')
    await changeRole(t.db, sess(org.owner), v.membershipId, 'SALES')
    expect((await membershipRow(v.membershipId))!.role).toBe('SALES')
  })

  it('改自己 → invalid_input（所有者改自己：invalid_input 或 forbidden）', async () => {
    await expectAppError(changeRole(t.db, sess(m.ADMIN), m.ADMIN.membershipId, 'VIEWER'), 'invalid_input')
    await expectAppError(changeRole(t.db, sess(org.owner), org.owner.membershipId, 'ADMIN'), ['invalid_input', 'forbidden'])
    expect((await membershipRow(m.ADMIN.membershipId))!.role).toBe('ADMIN')
    expect((await membershipRow(org.owner.membershipId))!.role).toBe('OWNER')
  })

  it('id 不是 UUID → invalid_input；不存在、别家的成员 → not_found，别家不变', async () => {
    await expectAppError(changeRole(t.db, sess(org.owner), 'nope', 'VIEWER'), 'invalid_input')
    await expectAppError(changeRole(t.db, sess(org.owner), randomUUID(), 'VIEWER'), 'not_found')
    const theirs = await addMember(other, 'SALES')
    await expectAppError(changeRole(t.db, sess(org.owner), theirs.membershipId, 'VIEWER'), 'not_found')
    expect((await membershipRow(theirs.membershipId))!.role).toBe('SALES')
  })
})

// ---------------------------------------------------------------- 6 setMemberStatus

describe('6 setMemberStatus', () => {
  let org: Org
  let other: Org
  let m: Record<Role, Member>

  beforeAll(async () => {
    ;({ org, m } = await fullOrg())
    other = await seedOrg()
  })

  it('停用：写 suspended_at，下一次请求即被拒；恢复清空；重放 invalid_transition，审计各一条', async () => {
    const s = await addMember(org, 'SALES')
    expect(await caught(settingsCapabilities(t.db, sess(s)))).toBeNull()
    await setMemberStatus(t.db, sess(m.ADMIN), s.membershipId, 'SUSPENDED')
    let row = (await membershipRow(s.membershipId))!
    expect(row.status).toBe('SUSPENDED')
    expect(row.suspended_at).not.toBeNull()
    await expectAppError(settingsCapabilities(t.db, sess(s)), 'forbidden')
    await expectAppError(getMyNotificationPrefs(t.db, sess(s)), 'forbidden')
    await expectAppError(setMemberStatus(t.db, sess(m.ADMIN), s.membershipId, 'SUSPENDED'), 'invalid_transition')

    await setMemberStatus(t.db, sess(org.owner), s.membershipId, 'ACTIVE')
    row = (await membershipRow(s.membershipId))!
    expect(row.status).toBe('ACTIVE')
    expect(row.suspended_at).toBeNull()
    expect(await caught(settingsCapabilities(t.db, sess(s)))).toBeNull()
    await expectAppError(setMemberStatus(t.db, sess(org.owner), s.membershipId, 'ACTIVE'), 'invalid_transition')

    const sus = (await auditsIn(org.tenantId, 'member.suspend')).filter((x) => String(x.m).includes(s.membershipId) || x.target_id === s.membershipId)
    const re = (await auditsIn(org.tenantId, 'member.reactivate')).filter((x) => String(x.m).includes(s.membershipId) || x.target_id === s.membershipId)
    expect(sus).toHaveLength(1)
    expect(re).toHaveLength(1)
    expectAudit(sus[0], sess(m.ADMIN), [s.name])
    expectAudit(re[0], sess(org.owner), [s.name])
  })

  it('状态值非法 → invalid_input', async () => {
    for (const st of ['BANNED', '', 'suspended', null]) {
      await expectAppError(setMemberStatus(t.db, sess(org.owner), m.VIEWER.membershipId, st as Any), 'invalid_input')
    }
  })

  it('管理员不能停用所有者、另一位管理员；所有者可以停用管理员', async () => {
    const admin2 = await addMember(org, 'ADMIN')
    await expectAppError(setMemberStatus(t.db, sess(m.ADMIN), org.owner.membershipId, 'SUSPENDED'), 'forbidden')
    await expectAppError(setMemberStatus(t.db, sess(m.ADMIN), admin2.membershipId, 'SUSPENDED'), 'forbidden')
    expect((await membershipRow(admin2.membershipId))!.status).toBe('ACTIVE')
    await setMemberStatus(t.db, sess(org.owner), admin2.membershipId, 'SUSPENDED')
    expect((await membershipRow(admin2.membershipId))!.status).toBe('SUSPENDED')
    // 被停用的管理员已经不能管人
    await expectAppError(setMemberStatus(t.db, sess(admin2), m.VIEWER.membershipId, 'SUSPENDED'), 'forbidden')
  })

  it('停用自己 → invalid_input（所有者停用自己：invalid_input 或 forbidden）', async () => {
    await expectAppError(setMemberStatus(t.db, sess(m.ADMIN), m.ADMIN.membershipId, 'SUSPENDED'), 'invalid_input')
    await expectAppError(setMemberStatus(t.db, sess(org.owner), org.owner.membershipId, 'SUSPENDED'), ['invalid_input', 'forbidden'])
    expect((await membershipRow(m.ADMIN.membershipId))!.status).toBe('ACTIVE')
  })

  it('别家的成员 → not_found，别家不变；不是 UUID → invalid_input', async () => {
    const theirs = await addMember(other, 'VIEWER')
    await expectAppError(setMemberStatus(t.db, sess(org.owner), theirs.membershipId, 'SUSPENDED'), 'not_found')
    expect((await membershipRow(theirs.membershipId))!.status).toBe('ACTIVE')
    await expectAppError(setMemberStatus(t.db, sess(org.owner), '123', 'SUSPENDED'), 'invalid_input')
  })
})

// ---------------------------------------------------------------- 7 removeMember

describe('7 removeMember', () => {
  let org: Org
  let other: Org
  let m: Record<Role, Member>

  beforeAll(async () => {
    ;({ org, m } = await fullOrg())
    other = await seedOrg()
  })

  it('删除成员：单独授权、分配规则随之删除；未结束的询盘分配清空，已结束的保留；别家与别人的不动；审计 unassignedInquiries', async () => {
    const s = await addMember(org, 'SALES')
    // 同一个人也是别家租户的成员，名下有别家的询盘
    await addMember(other, 'SALES', { userId: s.userId })
    await seedGrant(org, s.membershipId, 'quote.send')
    const rule = await seedRule(org, s.membershipId, { country: 'FR' })
    const open1 = await seedInquiry(org, { assignee: s.userId, status: 'NEW' })
    const open2 = await seedInquiry(org, { assignee: s.userId, status: 'NEGOTIATING' })
    const won = await seedInquiry(org, { assignee: s.userId, status: 'WON' })
    const mine = await seedInquiry(org, { assignee: m.SALES.userId })
    const theirs = await seedInquiry(other, { assignee: s.userId })

    await removeMember(t.db, sess(m.ADMIN), s.membershipId)
    expect(await membershipRow(s.membershipId)).toBeUndefined()
    expect(await countOf(`SELECT count(*) AS n FROM role_grant WHERE membership_id = $1`, [s.membershipId])).toBe(0)
    expect(await ruleRow(rule)).toBeUndefined()
    const asg = async (id: string) => (await one(`SELECT assignee_id FROM inquiry WHERE id = $1`, [id]))!.assignee_id
    expect(await asg(open1)).toBeNull()
    expect(await asg(open2)).toBeNull()
    expect(await asg(won)).toBe(s.userId)
    expect(await asg(mine)).toBe(m.SALES.userId)
    expect(await asg(theirs)).toBe(s.userId)
    expect(await countOf(`SELECT count(*) AS n FROM membership WHERE tenant_id = $1 AND user_id = $2`, [other.tenantId, s.userId])).toBe(1)

    const a = (await auditsIn(org.tenantId, 'member.remove')).filter((x) => String(x.m).includes(s.membershipId) || x.target_id === s.membershipId)
    expect(a).toHaveLength(1)
    expectAudit(a[0], sess(m.ADMIN), [s.name])
    expect(Number(meta(a[0]!).unassignedInquiries)).toBe(2)

    // 重放：成员已不在 → not_found，审计不增
    await expectAppError(removeMember(t.db, sess(m.ADMIN), s.membershipId), 'not_found')
    expect((await auditsIn(org.tenantId, 'member.remove')).filter((x) => String(x.m).includes(s.membershipId) || x.target_id === s.membershipId)).toHaveLength(
      1,
    )
  })

  it('管理员不能移除所有者、另一位管理员；所有者可以移除管理员', async () => {
    const admin2 = await addMember(org, 'ADMIN')
    await expectAppError(removeMember(t.db, sess(m.ADMIN), org.owner.membershipId), 'forbidden')
    await expectAppError(removeMember(t.db, sess(m.ADMIN), admin2.membershipId), 'forbidden')
    expect(await membershipRow(admin2.membershipId)).toBeTruthy()
    await removeMember(t.db, sess(org.owner), admin2.membershipId)
    expect(await membershipRow(admin2.membershipId)).toBeUndefined()
  })

  it('移除自己 → invalid_input（所有者移除自己：invalid_input 或 forbidden）', async () => {
    await expectAppError(removeMember(t.db, sess(m.ADMIN), m.ADMIN.membershipId), 'invalid_input')
    await expectAppError(removeMember(t.db, sess(org.owner), org.owner.membershipId), ['invalid_input', 'forbidden'])
    expect(await membershipRow(m.ADMIN.membershipId)).toBeTruthy()
    expect(await membershipRow(org.owner.membershipId)).toBeTruthy()
  })

  it('进行中的所有权转让的接手方 → precondition_failed', async () => {
    const o2 = await seedOrg()
    const heir = await addMember(o2, 'ADMIN')
    await startOwnershipTransfer(t.db, sess(o2.owner), heir.membershipId)
    await expectAppError(removeMember(t.db, sess(o2.owner), heir.membershipId), 'precondition_failed')
    expect(await membershipRow(heir.membershipId)).toBeTruthy()
  })

  it('别家的成员 → not_found，别家不变；不是 UUID → invalid_input', async () => {
    const theirs = await addMember(other, 'VIEWER')
    await expectAppError(removeMember(t.db, sess(org.owner), theirs.membershipId), 'not_found')
    expect(await membershipRow(theirs.membershipId)).toBeTruthy()
    await expectAppError(removeMember(t.db, sess(org.owner), 'x'), 'invalid_input')
  })
})

// ---------------------------------------------------------------- 8 / 9 单独授权

describe('8/9 grantPermission、revokePermission', () => {
  let org: Org
  let other: Org
  let m: Record<Role, Member>

  beforeAll(async () => {
    ;({ org, m } = await fullOrg())
    other = await seedOrg()
  })

  it('给业务授 quote.send：granted_by 本人；重放 invalid_transition；listMembers 里出现；审计一条', async () => {
    const s = await addMember(org, 'SALES')
    await grantPermission(t.db, sess(m.ADMIN), s.membershipId, 'quote.send')
    const g = await rows(`SELECT * FROM role_grant WHERE membership_id = $1`, [s.membershipId])
    expect(g).toHaveLength(1)
    expect(g[0]).toMatchObject({ tenant_id: org.tenantId, permission: 'quote.send', granted_by: m.ADMIN.userId, revoked_at: null })
    await expectAppError(grantPermission(t.db, sess(org.owner), s.membershipId, 'quote.send'), 'invalid_transition')
    expect(await countOf(`SELECT count(*) AS n FROM role_grant WHERE membership_id = $1`, [s.membershipId])).toBe(1)
    const lm = (await listMembers(t.db, sess(org.owner))) as Any
    expect(lm.items.find((x: Any) => x.membershipId === s.membershipId).grants).toEqual(['quote.send'])
    const a = (await auditsIn(org.tenantId, 'member.grant')).filter((x) => String(x.m).includes(s.membershipId) || x.target_id === s.membershipId)
    expect(a).toHaveLength(1)
    expectAudit(a[0], sess(m.ADMIN), [s.name])
    expect(String(a[0]!.m)).toContain('quote.send')
  })

  it('不在 grantablePermissions(目标角色) 里 → invalid_input', async () => {
    await expectAppError(grantPermission(t.db, sess(org.owner), m.SALES.membershipId, 'site.publish'), 'invalid_input')
    await expectAppError(grantPermission(t.db, sess(org.owner), m.EDITOR.membershipId, 'quote.send'), 'invalid_input')
    await expectAppError(grantPermission(t.db, sess(org.owner), m.VIEWER.membershipId, 'site.publish'), 'invalid_input')
    await expectAppError(grantPermission(t.db, sess(org.owner), m.FINANCE.membershipId, 'member.manage'), 'invalid_input')
    await expectAppError(grantPermission(t.db, sess(org.owner), m.EDITOR.membershipId, 'bogus.perm' as Any), 'invalid_input')
    await expectAppError(grantPermission(t.db, sess(m.ADMIN), org.owner.membershipId, 'site.publish'), ['invalid_input', 'forbidden'])
    for (const x of [m.SALES, m.EDITOR, m.VIEWER, m.FINANCE, org.owner]) expect(await activeGrants(x.membershipId)).toEqual([])
  })

  it('停用成员 → precondition_failed', async () => {
    const e = await addMember(org, 'EDITOR', { suspended: true })
    await expectAppError(grantPermission(t.db, sess(org.owner), e.membershipId, 'site.publish'), 'precondition_failed')
    expect(await activeGrants(e.membershipId)).toEqual([])
  })

  it('revokePermission：写 revoked_at、revoked_by 本人；重放 invalid_transition；审计一条', async () => {
    const e = await addMember(org, 'EDITOR')
    const g = await seedGrant(org, e.membershipId, 'site.publish')
    await revokePermission(t.db, sess(m.ADMIN), e.membershipId, 'site.publish')
    const row = (await one(`SELECT revoked_at, revoked_by FROM role_grant WHERE id = $1`, [g]))!
    expect(row.revoked_at).not.toBeNull()
    expect(row.revoked_by).toBe(m.ADMIN.userId)
    await expectAppError(revokePermission(t.db, sess(m.ADMIN), e.membershipId, 'site.publish'), 'invalid_transition')
    const a = (await auditsIn(org.tenantId, 'member.grant_revoke')).filter((x) => String(x.m).includes(e.membershipId) || x.target_id === e.membershipId)
    expect(a).toHaveLength(1)
    expectAudit(a[0], sess(m.ADMIN), [e.name])
    // 撤销后可以重新授
    await grantPermission(t.db, sess(org.owner), e.membershipId, 'site.publish')
    expect(await activeGrants(e.membershipId)).toEqual(['site.publish'])
  })

  it('没有未撤销的授权 → invalid_transition', async () => {
    await expectAppError(revokePermission(t.db, sess(org.owner), m.SALES.membershipId, 'quote.send'), 'invalid_transition')
  })

  it('管理员撤销所有者的授权 → forbidden', async () => {
    await expectAppError(revokePermission(t.db, sess(m.ADMIN), org.owner.membershipId, 'site.publish'), 'forbidden')
  })

  it('别家的成员 → not_found，库里不变；不是 UUID → invalid_input', async () => {
    const theirs = await addMember(other, 'SALES')
    const g = await seedGrant(other, theirs.membershipId, 'quote.send')
    await expectAppError(revokePermission(t.db, sess(org.owner), theirs.membershipId, 'quote.send'), 'not_found')
    expect((await one(`SELECT revoked_at FROM role_grant WHERE id = $1`, [g]))!.revoked_at).toBeNull()
    const t2 = await addMember(other, 'EDITOR')
    await expectAppError(grantPermission(t.db, sess(org.owner), t2.membershipId, 'site.publish'), 'not_found')
    expect(await activeGrants(t2.membershipId)).toEqual([])
    await expectAppError(grantPermission(t.db, sess(org.owner), 'not-a-uuid', 'site.publish'), 'invalid_input')
  })
})

// ---------------------------------------------------------------- 11～15 所有权转让

describe('11～15 所有权转让', () => {
  it('全流程：发起 → 卡片 → 接手方确认 → 冷静期未过 precondition_failed；第三人看得到卡片但不能操作', async () => {
    const { org, m } = await fullOrg()
    expect(await getOwnershipTransfer(t.db, sess(org.owner))).toBeNull()

    await expectAppError(startOwnershipTransfer(t.db, sess(m.ADMIN), m.SALES.membershipId), 'forbidden')
    const id = idOf(await startOwnershipTransfer(t.db, sess(org.owner), m.ADMIN.membershipId))
    expect(id).toMatch(UUID_RE)
    const row = (await one(`SELECT * FROM ownership_transfer WHERE id = $1`, [id]))!
    expect(row).toMatchObject({ tenant_id: org.tenantId, kind: 'TRANSFER', status: 'PENDING', from_user_id: org.owner.userId, to_user_id: m.ADMIN.userId })
    expect(row.from_confirmed_at).not.toBeNull()
    const st = await auditsIn(org.tenantId, 'ownership.transfer_start')
    expect(st).toHaveLength(1)
    expectAudit(st[0], sess(org.owner), [org.owner.name, m.ADMIN.name])

    // 已有进行中的 → conflict
    await expectAppError(startOwnershipTransfer(t.db, sess(org.owner), m.SALES.membershipId), 'conflict')

    const heirView = (await getOwnershipTransfer(t.db, sess(m.ADMIN))) as Any
    expect(heirView).toMatchObject({
      id,
      kind: 'TRANSFER',
      status: 'PENDING',
      from: { id: org.owner.userId, name: org.owner.name },
      to: { id: m.ADMIN.userId, name: m.ADMIN.name },
      canAccept: true,
      canComplete: false,
      canCancel: true,
    })
    expect(heirView.toConfirmedAt ?? null).toBeNull()
    expect(heirView.fromConfirmedAt).toBeTruthy()
    const ownerView = (await getOwnershipTransfer(t.db, sess(org.owner))) as Any
    expect(ownerView).toMatchObject({ canAccept: false, canComplete: false, canCancel: true })
    const edView = (await getOwnershipTransfer(t.db, sess(m.EDITOR))) as Any
    expect(edView).toMatchObject({ id, canAccept: false, canComplete: false, canCancel: false })

    // 只有接手方能确认
    await expectAppError(acceptOwnershipTransfer(t.db, sess(org.owner), id), 'forbidden')
    await expectAppError(acceptOwnershipTransfer(t.db, sess(m.EDITOR), id), 'forbidden')
    // 还没进冷静期 → invalid_transition
    await expectAppError(completeOwnershipTransfer(t.db, sess(org.owner), id), 'invalid_transition')

    await acceptOwnershipTransfer(t.db, sess(m.ADMIN), id)
    const r2 = (await one(`SELECT * FROM ownership_transfer WHERE id = $1`, [id]))!
    expect(r2.status).toBe('COOLING_OFF')
    expect(r2.to_confirmed_at).not.toBeNull()
    expect(ms(r2.cooling_off_until) - ms(r2.cooling_off_started_at)).toBeGreaterThanOrEqual(24 * HOUR)
    expect(ms(r2.cooling_off_until)).toBeGreaterThan(Date.now() + 23 * HOUR)
    // 重放确认 → invalid_transition，审计一条
    await expectAppError(acceptOwnershipTransfer(t.db, sess(m.ADMIN), id), 'invalid_transition')
    const ac = await auditsIn(org.tenantId, 'ownership.transfer_accept')
    expect(ac).toHaveLength(1)
    expectAudit(ac[0], sess(m.ADMIN))

    const cv = (await getOwnershipTransfer(t.db, sess(m.ADMIN))) as Any
    expect(cv).toMatchObject({ status: 'COOLING_OFF', canAccept: false, canComplete: false, canCancel: true })
    expect(ms(cv.coolingOffUntil)).toBe(ms(r2.cooling_off_until))

    // 冷静期未过
    await expectAppError(completeOwnershipTransfer(t.db, sess(m.ADMIN), id), 'precondition_failed')
    await expectAppError(completeOwnershipTransfer(t.db, sess(m.EDITOR), id), 'forbidden')
    expect((await membershipRow(org.owner.membershipId))!.role).toBe('OWNER')
    expect((await membershipRow(m.ADMIN.membershipId))!.role).toBe('ADMIN')
    expect(await auditsIn(org.tenantId, 'ownership.transfer_complete')).toHaveLength(0)
  })

  it('冷静期已过：完成转让，原所有者改为管理员、接手方成为所有者；审计带双方 user id；重放 invalid_transition', async () => {
    const { org, m } = await fullOrg()
    const id = await seedRipeTransfer(org, m.SALES)
    const v = (await getOwnershipTransfer(t.db, sess(m.SALES))) as Any
    expect(v).toMatchObject({ id, status: 'COOLING_OFF', canAccept: false, canComplete: true, canCancel: true })
    expect(((await getOwnershipTransfer(t.db, sess(m.EDITOR))) as Any).canComplete).toBe(false)

    await completeOwnershipTransfer(t.db, sess(m.SALES), id)
    expect((await membershipRow(org.owner.membershipId))!.role).toBe('ADMIN')
    expect((await membershipRow(m.SALES.membershipId))!.role).toBe('OWNER')
    const r = (await one(`SELECT status, completed_at FROM ownership_transfer WHERE id = $1`, [id]))!
    expect(r.status).toBe('COMPLETED')
    expect(r.completed_at).not.toBeNull()
    const a = await auditsIn(org.tenantId, 'ownership.transfer_complete')
    expect(a).toHaveLength(1)
    expectAudit(a[0], sess(m.SALES), [org.owner.name, m.SALES.name])
    expect(String(a[0]!.m)).toContain(org.owner.userId)
    expect(String(a[0]!.m)).toContain(m.SALES.userId)

    await expectAppError(completeOwnershipTransfer(t.db, sess(m.SALES), id), 'invalid_transition')
    expect(await auditsIn(org.tenantId, 'ownership.transfer_complete')).toHaveLength(1)
    expect(await getOwnershipTransfer(t.db, sess(m.SALES))).toBeNull()

    // 新的所有者能力随之变化
    expect(await settingsCapabilities(t.db, sess(m.SALES))).toMatchObject({ isOwner: true, role: 'OWNER', canManageMembers: true })
    expect(await settingsCapabilities(t.db, sess(org.owner))).toMatchObject({ isOwner: false, role: 'ADMIN' })
    await expectAppError(startOwnershipTransfer(t.db, sess(org.owner), m.EDITOR.membershipId), 'forbidden')
  })

  it('原所有者也能完成；接手方已不是 ACTIVE 成员 → precondition_failed，角色不变', async () => {
    const { org, m } = await fullOrg()
    const id = await seedRipeTransfer(org, m.FINANCE)
    await asPlat((q) => q(`UPDATE membership SET status = 'SUSPENDED', suspended_at = now() WHERE id = $1`, [m.FINANCE.membershipId]))
    await expectAppError(completeOwnershipTransfer(t.db, sess(org.owner), id), 'precondition_failed')
    expect((await membershipRow(org.owner.membershipId))!.role).toBe('OWNER')
    expect((await membershipRow(m.FINANCE.membershipId))!.role).toBe('FINANCE')
    expect((await one(`SELECT status FROM ownership_transfer WHERE id = $1`, [id]))!.status).toBe('COOLING_OFF')

    const o2 = await seedOrg()
    const heir = await addMember(o2, 'EDITOR')
    const id2 = await seedRipeTransfer(o2, heir)
    await completeOwnershipTransfer(t.db, sess(o2.owner), id2)
    expect((await membershipRow(heir.membershipId))!.role).toBe('OWNER')
    expect((await membershipRow(o2.owner.membershipId))!.role).toBe('ADMIN')
  })

  it('发起的校验：自己、停用成员 → invalid_input；别家成员 → invalid_input 或 not_found；不是 UUID → invalid_input', async () => {
    const org = await seedOrg()
    const other = await seedOrg()
    const susp = await addMember(org, 'ADMIN', { suspended: true })
    const theirs = await addMember(other, 'ADMIN')
    await expectAppError(startOwnershipTransfer(t.db, sess(org.owner), org.owner.membershipId), 'invalid_input')
    await expectAppError(startOwnershipTransfer(t.db, sess(org.owner), susp.membershipId), 'invalid_input')
    await expectAppError(startOwnershipTransfer(t.db, sess(org.owner), theirs.membershipId), ['invalid_input', 'not_found'])
    await expectAppError(startOwnershipTransfer(t.db, sess(org.owner), 'zzz'), 'invalid_input')
    expect(await countOf(`SELECT count(*) AS n FROM ownership_transfer WHERE tenant_id IN ($1, $2)`, [org.tenantId, other.tenantId])).toBe(0)
  })

  it('取消：双方之一或管理员可以，第三人 forbidden；cancelled_by 本人；重放 invalid_transition', async () => {
    const { org, m } = await fullOrg()
    const heir = await addMember(org, 'SALES')
    const id = idOf(await startOwnershipTransfer(t.db, sess(org.owner), heir.membershipId))
    await expectAppError(cancelOwnershipTransfer(t.db, sess(m.EDITOR), id), 'forbidden')
    await cancelOwnershipTransfer(t.db, sess(heir), id)
    const r = (await one(`SELECT status, cancelled_by, cancelled_at FROM ownership_transfer WHERE id = $1`, [id]))!
    expect(r).toMatchObject({ status: 'CANCELLED', cancelled_by: heir.userId })
    expect(r.cancelled_at).not.toBeNull()
    await expectAppError(cancelOwnershipTransfer(t.db, sess(org.owner), id), 'invalid_transition')
    const a = await auditsIn(org.tenantId, 'ownership.transfer_cancel')
    expect(a).toHaveLength(1)
    expectAudit(a[0], sess(heir))
    expect(await getOwnershipTransfer(t.db, sess(org.owner))).toBeNull()

    // 管理员（非当事人）可以取消
    const id2 = idOf(await startOwnershipTransfer(t.db, sess(org.owner), m.SALES.membershipId))
    await cancelOwnershipTransfer(t.db, sess(m.ADMIN), id2)
    expect(await one(`SELECT status, cancelled_by FROM ownership_transfer WHERE id = $1`, [id2])).toMatchObject({
      status: 'CANCELLED',
      cancelled_by: m.ADMIN.userId,
    })
    // 冷静期中的也能取消
    const id3 = await seedRipeTransfer(org, m.FINANCE)
    await cancelOwnershipTransfer(t.db, sess(org.owner), id3)
    expect((await one(`SELECT status FROM ownership_transfer WHERE id = $1`, [id3]))!.status).toBe('CANCELLED')
    await expectAppError(completeOwnershipTransfer(t.db, sess(m.FINANCE), id3), 'invalid_transition')
  })

  it('跨租户：别家的转让读不到；确认、完成、取消 → not_found，别家不变；不是 UUID → invalid_input', async () => {
    const org = await seedOrg()
    const other = await seedOrg()
    const theirHeir = await addMember(other, 'ADMIN')
    // 同一个人在本租户也是成员
    const meToo = await addMember(org, 'ADMIN', { userId: theirHeir.userId })
    const id = idOf(await startOwnershipTransfer(t.db, sess(other.owner), theirHeir.membershipId))
    expect(await getOwnershipTransfer(t.db, sess(meToo))).toBeNull()
    await expectAppError(acceptOwnershipTransfer(t.db, sess(meToo), id), 'not_found')
    await expectAppError(cancelOwnershipTransfer(t.db, sess(org.owner), id), 'not_found')
    await expectAppError(completeOwnershipTransfer(t.db, sess(org.owner), id), 'not_found')
    expect(await one(`SELECT status, to_confirmed_at FROM ownership_transfer WHERE id = $1`, [id])).toMatchObject({ status: 'PENDING', to_confirmed_at: null })
    await expectAppError(acceptOwnershipTransfer(t.db, sess(meToo), 'bad'), 'invalid_input')
    await expectAppError(acceptOwnershipTransfer(t.db, sess(meToo), randomUUID()), 'not_found')
  })
})

// ---------------------------------------------------------------- 16～18 支持人员代入

describe('16～18 支持人员代入', () => {
  let org: Org
  let other: Org
  let m: Record<Role, Member>

  beforeAll(async () => {
    ;({ org, m } = await fullOrg())
    other = await seedOrg()
  })

  it('listSupportAccess：最近 20 条，员工只给显示名不给邮箱；active 只认 APPROVED 未到期；看不到别家', async () => {
    const o2 = await seedOrg()
    const ids: string[] = []
    for (let i = 0; i < 22; i++) ids.push(await seedSupportRequest(o2, { minutesAgo: 300 - i * 10, reason: `第${i}次排查` }))
    const expired = await seedExpiredApproval(o2) // requested_at = now() - 4h，在最近 20 条之外还是之内取决于排序
    await seedSupportRequest(other, { reason: '别家的申请' })
    const list = (await listSupportAccess(t.db, sess(o2.owner))) as Any[]
    expect(list).toHaveLength(20)
    const got = list.map((x) => x.id)
    // 最旧的几条不在
    expect(got).not.toContain(ids[0])
    expect(got).not.toContain(ids[1])
    expect(got[0]).toBe(ids[21])
    const x = list[0]
    expect(x).toMatchObject({ id: ids[21], reason: '第21次排查', accessMode: 'READ_ONLY', status: 'REQUESTED', active: false })
    // 员工显示名：商户请求按 0002 的 user_visible 策略读不到非成员的 user_account，只断言是非空字符串、不含邮箱（见文件头）
    expect(typeof x.staffName).toBe('string')
    expect(x.staffName.trim().length).toBeGreaterThan(0)
    expect(x.staffName).not.toContain('@')
    expect(Number.isNaN(ms(x.requestedAt))).toBe(false)
    const s = JSON.stringify(list)
    expect(s).not.toContain(STAFF_EMAIL)
    expect(s).not.toContain(STAFF)
    expect(s).not.toContain('别家的申请')
    const e = list.find((i) => i.id === expired)
    if (e) expect(e).toMatchObject({ status: 'APPROVED', active: false })
  })

  it('同意：consent_via ADMIN_CONSOLE、decided_by 本人、默认 120 分钟；active 为 true；重放 invalid_transition', async () => {
    const id = await seedSupportRequest(org)
    await decideSupportAccess(t.db, sess(m.ADMIN), id, 'APPROVE', {})
    const r = (await one(`SELECT * FROM support_access_grant WHERE id = $1`, [id]))!
    expect(r).toMatchObject({ status: 'APPROVED', consent_via: 'ADMIN_CONSOLE', decided_by: m.ADMIN.userId })
    expect(Math.abs(ms(r.expires_at) - ms(r.decided_at) - 120 * 60_000)).toBeLessThan(5_000)
    const list = (await listSupportAccess(t.db, sess(org.owner))) as Any[]
    expect(list.find((x) => x.id === id)).toMatchObject({ status: 'APPROVED', active: true })
    await expectAppError(decideSupportAccess(t.db, sess(org.owner), id, 'APPROVE', {}), 'invalid_transition')
    await expectAppError(decideSupportAccess(t.db, sess(org.owner), id, 'DENY', {}), 'invalid_transition')
    const a = (await auditsIn(org.tenantId, 'support_access.approve')).filter((x) => x.target_id === id || String(x.m).includes(id))
    expect(a).toHaveLength(1)
    expectAudit(a[0], sess(m.ADMIN), [STAFF_NAME])
  })

  it('同意时可指定 1～120 分钟；越界或非整数 → invalid_input，库里不变', async () => {
    const id = await seedSupportRequest(org)
    for (const minutes of [0, 121, -5, 1.5, '30' as Any, Number.NaN]) {
      await expectAppError(decideSupportAccess(t.db, sess(org.owner), id, 'APPROVE', { minutes }), 'invalid_input')
    }
    expect((await one(`SELECT status FROM support_access_grant WHERE id = $1`, [id]))!.status).toBe('REQUESTED')
    await decideSupportAccess(t.db, sess(org.owner), id, 'APPROVE', { minutes: 30 })
    const r = (await one(`SELECT * FROM support_access_grant WHERE id = $1`, [id]))!
    expect(Math.abs(ms(r.expires_at) - ms(r.decided_at) - 30 * 60_000)).toBeLessThan(5_000)
    const id1 = await seedSupportRequest(org)
    await decideSupportAccess(t.db, sess(org.owner), id1, 'APPROVE', { minutes: 1 })
    const r1 = (await one(`SELECT * FROM support_access_grant WHERE id = $1`, [id1]))!
    expect(Math.abs(ms(r1.expires_at) - ms(r1.decided_at) - 60_000)).toBeLessThan(5_000)
  })

  it('决定值非法 → invalid_input', async () => {
    const id = await seedSupportRequest(org)
    await expectAppError(decideSupportAccess(t.db, sess(org.owner), id, 'MAYBE' as Any, {}), 'invalid_input')
  })

  it('拒绝：DENIED、decided_by 本人、没有到期时间；审计一条', async () => {
    const id = await seedSupportRequest(org)
    await decideSupportAccess(t.db, sess(org.owner), id, 'DENY', {})
    const r = (await one(`SELECT * FROM support_access_grant WHERE id = $1`, [id]))!
    expect(r).toMatchObject({ status: 'DENIED', decided_by: org.owner.userId, expires_at: null })
    await expectAppError(decideSupportAccess(t.db, sess(org.owner), id, 'DENY', {}), 'invalid_transition')
    const a = (await auditsIn(org.tenantId, 'support_access.deny')).filter((x) => x.target_id === id || String(x.m).includes(id))
    expect(a).toHaveLength(1)
    expectAudit(a[0], sess(org.owner))
  })

  it('撤销：REQUESTED 与 APPROVED 未到期的能撤，ended_by 本人；DENIED、已到期、已撤销 → invalid_transition', async () => {
    const req = await seedSupportRequest(org)
    await revokeSupportAccess(t.db, sess(m.ADMIN), req)
    expect(await one(`SELECT status, ended_by FROM support_access_grant WHERE id = $1`, [req])).toMatchObject({ status: 'REVOKED', ended_by: m.ADMIN.userId })
    await expectAppError(revokeSupportAccess(t.db, sess(m.ADMIN), req), 'invalid_transition')

    const ap = await seedSupportRequest(org)
    await decideSupportAccess(t.db, sess(org.owner), ap, 'APPROVE', { minutes: 60 })
    await revokeSupportAccess(t.db, sess(org.owner), ap)
    const r = (await one(`SELECT status, ended_by, ended_at FROM support_access_grant WHERE id = $1`, [ap]))!
    expect(r).toMatchObject({ status: 'REVOKED', ended_by: org.owner.userId })
    expect(r.ended_at).not.toBeNull()

    const den = await seedSupportRequest(org)
    await decideSupportAccess(t.db, sess(org.owner), den, 'DENY', {})
    await expectAppError(revokeSupportAccess(t.db, sess(org.owner), den), 'invalid_transition')

    const exp = await seedExpiredApproval(org)
    await expectAppError(revokeSupportAccess(t.db, sess(org.owner), exp), 'invalid_transition')
    expect((await one(`SELECT status FROM support_access_grant WHERE id = $1`, [exp]))!.status).toBe('APPROVED')

    const a = (await auditsIn(org.tenantId, 'support_access.revoke')).filter(
      (x) => [req, ap].includes(x.target_id as string) || [req, ap].some((i) => String(x.m).includes(i)),
    )
    expect(a).toHaveLength(2)
    expectAudit(a[0], sess(m.ADMIN))
  })

  it('跨租户：别家的申请 → not_found，别家不变；不是 UUID → invalid_input', async () => {
    const theirs = await seedSupportRequest(other)
    await expectAppError(decideSupportAccess(t.db, sess(org.owner), theirs, 'APPROVE', {}), 'not_found')
    await expectAppError(revokeSupportAccess(t.db, sess(org.owner), theirs), 'not_found')
    expect((await one(`SELECT status FROM support_access_grant WHERE id = $1`, [theirs]))!.status).toBe('REQUESTED')
    await expectAppError(decideSupportAccess(t.db, sess(org.owner), 'nope', 'APPROVE', {}), 'invalid_input')
    await expectAppError(revokeSupportAccess(t.db, sess(org.owner), randomUUID()), 'not_found')
  })
})

// ---------------------------------------------------------------- 19～21 询盘设置与可见范围

describe('19/20/21 询盘设置、可见范围', () => {
  let org: Org
  let other: Org
  let m: Record<Role, Member>

  beforeAll(async () => {
    ;({ org, m } = await fullOrg())
    other = await seedOrg()
  })

  it('没有 inquiry_setting 行时给库默认值', async () => {
    const r = (await getInquirySettings(t.db, sess(m.ADMIN))) as Any
    expect(r).toMatchObject({
      firstResponseTargetMinutes: 120,
      assignmentMode: 'MANUAL',
      retentionMonths: 12,
      chatRetentionDays: 90,
      replyToEmail: null,
      salesSeesOwnOnly: false,
      sendingPaused: null,
    })
    expect(r.dailySendLimit ?? null).toBeNull()
  })

  it('更新：没有行时插入；审计 metadata.fields；与现值相同 → invalid_transition，审计一条；别家不受影响', async () => {
    await asPlat((q) => q(`INSERT INTO inquiry_setting (tenant_id, first_response_target_minutes) VALUES ($1, 240)`, [other.tenantId]))
    await updateInquirySettings(t.db, sess(org.owner), { firstResponseTargetMinutes: 30, assignmentMode: 'ROUND_ROBIN' })
    const row = (await one(`SELECT * FROM inquiry_setting WHERE tenant_id = $1`, [org.tenantId]))!
    expect(row).toMatchObject({ first_response_target_minutes: 30, assignment_mode: 'ROUND_ROBIN', retention_months: 12, chat_retention_days: 90 })
    expect(await getInquirySettings(t.db, sess(org.owner))).toMatchObject({ firstResponseTargetMinutes: 30, assignmentMode: 'ROUND_ROBIN' })
    await expectAppError(updateInquirySettings(t.db, sess(m.ADMIN), { firstResponseTargetMinutes: 30, assignmentMode: 'ROUND_ROBIN' }), 'invalid_transition')
    const a = await auditsIn(org.tenantId, 'inquiry_settings.update')
    expect(a).toHaveLength(1)
    expectAudit(a[0], sess(org.owner))
    const fields = meta(a[0]!).fields as string[]
    expect(Array.isArray(fields)).toBe(true)
    expect(fields.some((f) => /first_?response/i.test(f))).toBe(true)
    expect(fields.some((f) => /assignment_?mode/i.test(f))).toBe(true)
    expect(Number((await one(`SELECT first_response_target_minutes AS v FROM inquiry_setting WHERE tenant_id = $1`, [other.tenantId]))!.v)).toBe(240)
  })

  it('回信邮箱可设可清空；审计不含邮箱', async () => {
    const email = `sales-${tag()}@lumen.example`
    await updateInquirySettings(t.db, sess(m.ADMIN), { replyToEmail: email, retentionMonths: 24, chatRetentionDays: 30 })
    expect(await getInquirySettings(t.db, sess(m.ADMIN))).toMatchObject({ replyToEmail: email, retentionMonths: 24, chatRetentionDays: 30 })
    await updateInquirySettings(t.db, sess(m.ADMIN), { replyToEmail: null })
    expect(((await getInquirySettings(t.db, sess(m.ADMIN))) as Any).replyToEmail).toBeNull()
    for (const a of await auditsIn(org.tenantId, 'inquiry_settings.update')) expect(String(a.m)).not.toContain(email)
  })

  it('都没给或越界 → invalid_input，库里不变', async () => {
    const before = await one(`SELECT * FROM inquiry_setting WHERE tenant_id = $1`, [org.tenantId])
    const bad: Any[] = [
      {},
      { firstResponseTargetMinutes: 4 },
      { firstResponseTargetMinutes: 10081 },
      { firstResponseTargetMinutes: 60.5 },
      { firstResponseTargetMinutes: '60' },
      { assignmentMode: 'RANDOM' },
      { retentionMonths: 0 },
      { retentionMonths: 61 },
      { chatRetentionDays: 0 },
      { chatRetentionDays: 91 },
      { replyToEmail: 'not-an-email' },
      { replyToEmail: 42 },
      { firstResponseTargetMinutes: 60, retentionMonths: 100 },
    ]
    for (const p of bad) await expectAppError(updateInquirySettings(t.db, sess(org.owner), p), 'invalid_input')
    expect(await one(`SELECT * FROM inquiry_setting WHERE tenant_id = $1`, [org.tenantId])).toEqual(before)
  })

  it('代发暂停与每日上限由平台写，只读显示；商户更新不动它们', async () => {
    await asPlat((q) =>
      q(`UPDATE inquiry_setting SET sending_paused_at = now(), sending_pause_reason = 'BOUNCE_RATE', daily_send_limit = 50 WHERE tenant_id = $1`, [
        org.tenantId,
      ]),
    )
    const r = (await getInquirySettings(t.db, sess(org.owner))) as Any
    expect(r.sendingPaused).toMatchObject({ reason: 'BOUNCE_RATE' })
    expect(Number.isNaN(ms(r.sendingPaused.at))).toBe(false)
    expect(Number(r.dailySendLimit)).toBe(50)
    await updateInquirySettings(t.db, sess(org.owner), { firstResponseTargetMinutes: 45 })
    const row = (await one(`SELECT * FROM inquiry_setting WHERE tenant_id = $1`, [org.tenantId]))!
    expect(row).toMatchObject({ sending_pause_reason: 'BOUNCE_RATE', daily_send_limit: 50 })
  })

  it('setInquiryVisibility：改 tenant 列；相同 → invalid_transition；非布尔 → invalid_input；审计一条；别家不变', async () => {
    await setInquiryVisibility(t.db, sess(m.ADMIN), true)
    expect((await one(`SELECT sales_sees_own_inquiries_only AS v FROM tenant WHERE id = $1`, [org.tenantId]))!.v).toBe(true)
    expect(((await getInquirySettings(t.db, sess(org.owner))) as Any).salesSeesOwnOnly).toBe(true)
    await expectAppError(setInquiryVisibility(t.db, sess(m.ADMIN), true), 'invalid_transition')
    for (const v of ['true', 1, null, undefined]) await expectAppError(setInquiryVisibility(t.db, sess(m.ADMIN), v as Any), 'invalid_input')
    const a = await auditsIn(org.tenantId, 'inquiry_visibility.update')
    expect(a).toHaveLength(1)
    expectAudit(a[0], sess(m.ADMIN))
    expect((await one(`SELECT sales_sees_own_inquiries_only AS v FROM tenant WHERE id = $1`, [other.tenantId]))!.v).toBe(false)
    await setInquiryVisibility(t.db, sess(org.owner), false)
    expect((await one(`SELECT sales_sees_own_inquiries_only AS v FROM tenant WHERE id = $1`, [org.tenantId]))!.v).toBe(false)
  })
})

// ---------------------------------------------------------------- 22～25 分配规则

describe('22～25 分配规则', () => {
  let org: Org
  let other: Org
  let m: Record<Role, Member>
  let cat: string

  beforeAll(async () => {
    ;({ org, m } = await fullOrg())
    other = await seedOrg()
    cat = await seedCategory(org, '台灯')
  })

  it('创建：业务、管理员、所有者可被分配；默认排最后（最大 + 10）；审计一条', async () => {
    const id1 = idOf(await createAssignmentRule(t.db, sess(m.ADMIN), { membershipId: m.SALES.membershipId, matchCountry: 'US' }))
    expect(id1).toMatch(UUID_RE)
    const r1 = (await ruleRow(id1))!
    expect(r1).toMatchObject({ tenant_id: org.tenantId, membership_id: m.SALES.membershipId, match_country: 'US', enabled: true })
    expect([0, 10]).toContain(Number(r1.position))
    const id2 = idOf(await createAssignmentRule(t.db, sess(org.owner), { membershipId: m.ADMIN.membershipId, matchCategoryId: cat }))
    expect(Number((await ruleRow(id2))!.position)).toBe(Number(r1.position) + 10)
    const id3 = idOf(await createAssignmentRule(t.db, sess(org.owner), { membershipId: org.owner.membershipId, position: 995 }))
    expect(Number((await ruleRow(id3))!.position)).toBe(995)
    const id4 = idOf(await createAssignmentRule(t.db, sess(org.owner), { membershipId: m.SALES.membershipId, matchCountry: 'VN', matchCategoryId: cat }))
    expect(Number((await ruleRow(id4))!.position)).toBe(999)
    const a = (await auditsIn(org.tenantId, 'inquiry_rule.create')).filter((x) => x.target_id === id1 || String(x.m).includes(id1))
    expect(a).toHaveLength(1)
    expectAudit(a[0], sess(m.ADMIN), [m.SALES.name])
  })

  it('listAssignmentRules：按 position、创建时间；带品类与成员；看不到别家的', async () => {
    const o2 = await seedOrg()
    const s = await addMember(o2, 'SALES', { name: '业务小陈' })
    const c = await seedCategory(o2, '吊灯')
    const late = await seedRule(o2, s.membershipId, { country: 'DE', position: 50 })
    const early = await seedRule(o2, s.membershipId, { categoryId: c, position: 10 })
    const tie = await seedRule(o2, o2.owner.membershipId, { position: 50, country: 'DE' })
    await seedRule(other, (await addMember(other, 'SALES')).membershipId, { country: 'US' })
    const list = (await listAssignmentRules(t.db, sess(o2.owner))) as Any[]
    expect(list.map((x) => x.id)).toEqual([early, late, tie])
    expect(list[0]).toMatchObject({
      id: early,
      position: 10,
      matchCountry: null,
      matchCategory: { id: c, name: '吊灯' },
      member: { membershipId: s.membershipId, name: '业务小陈', role: 'SALES' },
      enabled: true,
    })
    expect(list[0].lastAssignedAt ?? null).toBeNull()
    expect(list[1]).toMatchObject({ matchCountry: 'DE', matchCategory: null })
  })

  it('成员必须是本租户 ACTIVE 且能回复询盘；国家两位大写；品类必须是本租户的 → invalid_input', async () => {
    const before = await countOf(`SELECT count(*) AS n FROM inquiry_assignment_rule WHERE tenant_id = $1`, [org.tenantId])
    for (const r of ['EDITOR', 'FINANCE', 'VIEWER'] as Role[]) {
      await expectAppError(createAssignmentRule(t.db, sess(org.owner), { membershipId: m[r].membershipId, matchCountry: 'JP' }), 'invalid_input')
    }
    const susp = await addMember(org, 'SALES', { suspended: true })
    await expectAppError(createAssignmentRule(t.db, sess(org.owner), { membershipId: susp.membershipId }), 'invalid_input')
    const theirs = await addMember(other, 'SALES')
    await expectAppError(createAssignmentRule(t.db, sess(org.owner), { membershipId: theirs.membershipId }), ['invalid_input', 'not_found'])
    for (const c of ['us', 'USA', 'U', '12']) {
      await expectAppError(createAssignmentRule(t.db, sess(org.owner), { membershipId: m.SALES.membershipId, matchCountry: c }), 'invalid_input')
    }
    const theirCat = await seedCategory(other)
    await expectAppError(createAssignmentRule(t.db, sess(org.owner), { membershipId: m.SALES.membershipId, matchCategoryId: theirCat }), [
      'invalid_input',
      'not_found',
    ])
    await expectAppError(createAssignmentRule(t.db, sess(org.owner), { membershipId: 'x' }), 'invalid_input')
    await expectAppError(createAssignmentRule(t.db, sess(org.owner), { membershipId: m.SALES.membershipId, position: 1000 }), 'invalid_input')
    await expectAppError(createAssignmentRule(t.db, sess(org.owner), { membershipId: m.SALES.membershipId, position: -1 }), 'invalid_input')
    expect(await countOf(`SELECT count(*) AS n FROM inquiry_assignment_rule WHERE tenant_id = $1`, [org.tenantId])).toBe(before)
  })

  it('同条件同成员已存在 → conflict（条件为空也算相同），只有一条', async () => {
    const o2 = await seedOrg()
    const s = await addMember(o2, 'SALES')
    await createAssignmentRule(t.db, sess(o2.owner), { membershipId: s.membershipId, matchCountry: 'GB' })
    await expectAppError(createAssignmentRule(t.db, sess(o2.owner), { membershipId: s.membershipId, matchCountry: 'GB' }), 'conflict')
    await createAssignmentRule(t.db, sess(o2.owner), { membershipId: s.membershipId })
    await expectAppError(createAssignmentRule(t.db, sess(o2.owner), { membershipId: s.membershipId }), 'conflict')
    expect(await countOf(`SELECT count(*) AS n FROM inquiry_assignment_rule WHERE tenant_id = $1`, [o2.tenantId])).toBe(2)
  })

  it('最多 100 条 → precondition_failed', async () => {
    const o2 = await seedOrg()
    const s = await addMember(o2, 'SALES')
    await asPlat(async (q) => {
      for (let i = 0; i < 100; i++) {
        const cc = String.fromCharCode(65 + Math.floor(i / 26)) + String.fromCharCode(65 + (i % 26))
        await q(`INSERT INTO inquiry_assignment_rule (tenant_id, membership_id, match_country, position) VALUES ($1, $2, $3, $4)`, [
          o2.tenantId,
          s.membershipId,
          cc,
          i,
        ])
      }
    })
    await expectAppError(createAssignmentRule(t.db, sess(o2.owner), { membershipId: s.membershipId, matchCountry: 'ZZ' }), 'precondition_failed')
    expect(await countOf(`SELECT count(*) AS n FROM inquiry_assignment_rule WHERE tenant_id = $1`, [o2.tenantId])).toBe(100)
  })

  it('updateAssignmentRule：改启用与顺序；都没给或越界 → invalid_input；相同 → invalid_transition；审计', async () => {
    const id = await seedRule(org, m.SALES.membershipId, { country: 'IT', position: 20 })
    await updateAssignmentRule(t.db, sess(m.ADMIN), id, { enabled: false })
    expect((await ruleRow(id))!.enabled).toBe(false)
    await updateAssignmentRule(t.db, sess(m.ADMIN), id, { position: 70, enabled: true })
    expect(await ruleRow(id)).toMatchObject({ position: 70, enabled: true })
    await expectAppError(updateAssignmentRule(t.db, sess(m.ADMIN), id, { position: 70 }), 'invalid_transition')
    await expectAppError(updateAssignmentRule(t.db, sess(m.ADMIN), id, { enabled: true, position: 70 }), 'invalid_transition')
    for (const p of [{}, { position: 1000 }, { position: -1 }, { position: 1.5 }, { enabled: 'yes' }] as Any[]) {
      await expectAppError(updateAssignmentRule(t.db, sess(m.ADMIN), id, p), 'invalid_input')
    }
    expect(await ruleRow(id)).toMatchObject({ position: 70, enabled: true })
    const a = (await auditsIn(org.tenantId, 'inquiry_rule.update')).filter((x) => x.target_id === id || String(x.m).includes(id))
    expect(a).toHaveLength(2)
    expectAudit(a[0], sess(m.ADMIN))
  })

  it('deleteAssignmentRule：删除；重放 not_found，审计一条', async () => {
    const id = await seedRule(org, m.SALES.membershipId, { country: 'ES' })
    await deleteAssignmentRule(t.db, sess(org.owner), id)
    expect(await ruleRow(id)).toBeUndefined()
    await expectAppError(deleteAssignmentRule(t.db, sess(org.owner), id), 'not_found')
    const a = (await auditsIn(org.tenantId, 'inquiry_rule.delete')).filter((x) => x.target_id === id || String(x.m).includes(id))
    expect(a).toHaveLength(1)
    expectAudit(a[0], sess(org.owner))
  })

  it('跨租户：别家的规则改不了、删不了 → not_found，别家不变；不是 UUID → invalid_input', async () => {
    const theirs = await seedRule(other, (await addMember(other, 'SALES')).membershipId, { country: 'CA', position: 5 })
    await expectAppError(updateAssignmentRule(t.db, sess(org.owner), theirs, { enabled: false }), 'not_found')
    await expectAppError(deleteAssignmentRule(t.db, sess(org.owner), theirs), 'not_found')
    expect(await ruleRow(theirs)).toMatchObject({ enabled: true, position: 5 })
    await expectAppError(updateAssignmentRule(t.db, sess(org.owner), 'q', { enabled: false }), 'invalid_input')
    await expectAppError(deleteAssignmentRule(t.db, sess(org.owner), 'q'), 'invalid_input')
  })
})

// ---------------------------------------------------------------- 27～29 通知偏好与时区

describe('27/28/29 通知偏好、租户默认、时区', () => {
  it('getMyNotificationPrefs：没有任何行时的默认；timeZone 取租户时区；events 覆盖全部可通知事件且为 null', async () => {
    const org = await seedOrg({ timeZone: 'Asia/Singapore' })
    const s = await addMember(org, 'SALES')
    const r = (await getMyNotificationPrefs(t.db, sess(s))) as Any
    expect(r.timeZone).toBe('Asia/Singapore')
    expect(sorted(r.defaults.channels)).toEqual(['EMAIL', 'WEB_PUSH'])
    expect(r.defaults.quiet).toBeNull()
    expect(r.events).toHaveLength(NOTIFIABLE_EVENTS.length)
    expect(sorted(r.events.map((e: Any) => e.eventType))).toEqual(sorted(NOTIFIABLE_EVENTS))
    for (const e of r.events) {
      expect(e.channels, e.eventType).toBeNull()
      expect(e.digest, e.eventType).toBeNull()
    }
    expect([5, null]).toContain(r.tenant.inquiryRemindMinutes)
    expect([30, null]).toContain(r.tenant.inquiryEscalateMinutes)
  })

  it('默认渠道：本人 * 行 → 租户 * 行 → 系统默认；只看得到本人与租户级的行', async () => {
    const org = await seedOrg()
    const s = await addMember(org, 'SALES')
    const v = await addMember(org, 'VIEWER')
    await asPlat(async (q) => {
      await q(`INSERT INTO notification_pref (tenant_id, user_id, event_type, channels) VALUES ($1, NULL, '*', ARRAY['EMAIL'])`, [org.tenantId])
      await q(
        `INSERT INTO notification_pref (tenant_id, user_id, event_type, channels, digest, quiet_start_minute, quiet_end_minute) VALUES ($1, $2, '*', ARRAY['WEB_PUSH'], true, 1320, 420)`,
        [org.tenantId, org.owner.userId],
      )
      await q(`INSERT INTO notification_pref (tenant_id, user_id, event_type, channels, digest) VALUES ($1, $2, 'inquiry.received', '{}', true)`, [
        org.tenantId,
        org.owner.userId,
      ])
      await q(`INSERT INTO notification_pref (tenant_id, user_id, event_type, channels) VALUES ($1, $2, '*', '{}')`, [org.tenantId, v.userId])
    })
    // 业务：没有本人行 → 租户 * 行；看不到老板的事件行与免打扰
    const rs = (await getMyNotificationPrefs(t.db, sess(s))) as Any
    expect(sorted(rs.defaults.channels)).toEqual(['EMAIL'])
    expect(rs.defaults.quiet).toBeNull()
    expect(rs.events.find((e: Any) => e.eventType === 'inquiry.received')).toMatchObject({ channels: null, digest: null })
    expect(sorted(rs.tenant.channels)).toEqual(['EMAIL'])
    // 老板：本人 * 行优先
    const ro = (await getMyNotificationPrefs(t.db, sess(org.owner))) as Any
    expect(sorted(ro.defaults.channels)).toEqual(['WEB_PUSH'])
    expect(ro.defaults.digest).toBe(true)
    expect(ro.defaults.quiet).toEqual({ start: '22:00', end: '07:00' })
    expect(ro.events.find((e: Any) => e.eventType === 'inquiry.received')).toMatchObject({ channels: [], digest: true })
    // 只读：本人 * 行是空数组（不往站外推），不回落
    const rv = (await getMyNotificationPrefs(t.db, sess(v))) as Any
    expect(rv.defaults.channels).toEqual([])
  })

  it('saveMyNotificationPrefs：只写本人的行；事件行可设可删；时区写 user_account；不写审计', async () => {
    const org = await seedOrg()
    const s = await addMember(org, 'SALES')
    await asPlat((q) =>
      q(`INSERT INTO notification_pref (tenant_id, user_id, event_type, channels) VALUES ($1, $2, 'inquiry.received', ARRAY['EMAIL'])`, [
        org.tenantId,
        org.owner.userId,
      ]),
    )
    const ownerBefore = await prefRows(org.tenantId, org.owner.userId)
    const audits0 = await auditCount(org.tenantId)

    await saveMyNotificationPrefs(t.db, sess(s), {
      defaults: { channels: ['EMAIL'], digest: true, quiet: { start: '22:00', end: '07:30' } },
      events: [
        { eventType: 'inquiry.received', channels: ['WEB_PUSH', 'EMAIL'], digest: false },
        { eventType: 'payment.succeeded', channels: [], digest: null },
      ],
      timeZone: 'Asia/Shanghai',
    })
    const mine = await prefRows(org.tenantId, s.userId)
    const star = mine.find((r) => r.event_type === '*')!
    expect(sorted(star.channels)).toEqual(['EMAIL'])
    expect(star).toMatchObject({ digest: true, quiet_start_minute: 1320, quiet_end_minute: 450 })
    const inq = mine.find((r) => r.event_type === 'inquiry.received')!
    expect(sorted(inq.channels)).toEqual(['EMAIL', 'WEB_PUSH'])
    expect(inq.digest).toBe(false)
    expect(mine.find((r) => r.event_type === 'payment.succeeded')!.channels).toEqual([])
    expect((await one(`SELECT time_zone FROM user_account WHERE id = $1`, [s.userId]))!.time_zone).toBe('Asia/Shanghai')
    expect(await prefRows(org.tenantId, org.owner.userId)).toEqual(ownerBefore)
    expect(await prefRows(org.tenantId, null)).toHaveLength(0)
    expect(await auditCount(org.tenantId)).toBe(audits0)

    const r = (await getMyNotificationPrefs(t.db, sess(s))) as Any
    expect(r.timeZone).toBe('Asia/Shanghai')
    expect(r.defaults.quiet).toEqual({ start: '22:00', end: '07:30' })
    expect(r.events.find((e: Any) => e.eventType === 'inquiry.received')).toMatchObject({ digest: false })

    // channels 与 digest 都为 null → 删除事件行；quiet: null → 清除
    await saveMyNotificationPrefs(t.db, sess(s), {
      defaults: { quiet: null },
      events: [{ eventType: 'inquiry.received', channels: null, digest: null }],
    })
    const after = await prefRows(org.tenantId, s.userId)
    expect(after.find((x) => x.event_type === 'inquiry.received')).toBeUndefined()
    const star2 = after.find((x) => x.event_type === '*')!
    expect(star2.quiet_start_minute).toBeNull()
    expect(star2.quiet_end_minute).toBeNull()
    expect(((await getMyNotificationPrefs(t.db, sess(s))) as Any).events.find((e: Any) => e.eventType === 'inquiry.received')).toMatchObject({
      channels: null,
      digest: null,
    })
    expect(await prefRows(org.tenantId, org.owner.userId)).toEqual(ownerBefore)
    expect(await auditCount(org.tenantId)).toBe(audits0)
  })

  it('渠道只收 WEB_PUSH、EMAIL；重复、非法事件、免打扰格式、超过 50 个事件、非法时区 → invalid_input；整体一个事务', async () => {
    const org = await seedOrg()
    const s = await addMember(org, 'VIEWER')
    const bad: Any[] = [
      { defaults: { channels: ['WHATSAPP'] } },
      { defaults: { channels: ['SMS'] } },
      { defaults: { channels: ['IN_APP'] } },
      { defaults: { channels: ['EMAIL', 'EMAIL'] } },
      { defaults: { channels: 'EMAIL' } },
      { defaults: { quiet: { start: '22:00', end: '22:00' } } },
      { defaults: { quiet: { start: '25:00', end: '07:00' } } },
      { defaults: { quiet: { start: '7:00', end: '08:00' } } },
      { defaults: { quiet: { start: '22:00' } } },
      { events: [{ eventType: 'member.invited', channels: ['EMAIL'], digest: null }] },
      { events: [{ eventType: '*', channels: ['EMAIL'], digest: null }] },
      { events: [{ eventType: 'inquiry.received', channels: ['TELEGRAM'], digest: null }] },
      { events: Array.from({ length: 51 }, () => ({ eventType: 'inquiry.received', channels: ['EMAIL'], digest: null })) },
      { timeZone: 'Mars/Olympus' },
      { timeZone: '' },
      { timeZone: "Asia/Shanghai'; --" },
    ]
    for (const p of bad) await expectAppError(saveMyNotificationPrefs(t.db, sess(s), p), 'invalid_input')
    // 一处非法，其余合法部分也不写
    await expectAppError(
      saveMyNotificationPrefs(t.db, sess(s), {
        defaults: { channels: ['EMAIL'] },
        events: [{ eventType: 'inquiry.received', channels: ['EMAIL'], digest: true }],
        timeZone: 'Nowhere/Land',
      }),
      'invalid_input',
    )
    await expectAppError(
      saveMyNotificationPrefs(t.db, sess(s), {
        defaults: { channels: ['EMAIL'] },
        events: [
          { eventType: 'inquiry.received', channels: ['EMAIL'], digest: true },
          { eventType: 'not.a_real_event', channels: ['EMAIL'], digest: true },
        ],
      }),
      'invalid_input',
    )
    expect(await prefRows(org.tenantId, s.userId)).toHaveLength(0)
    expect((await one(`SELECT time_zone FROM user_account WHERE id = $1`, [s.userId]))!.time_zone).toBeNull()
    // 50 个事件以内可以
    const ev = NOTIFIABLE_EVENTS.slice(0, 20).map((e) => ({ eventType: e, channels: ['EMAIL'], digest: null }))
    await saveMyNotificationPrefs(t.db, sess(s), { events: ev })
    expect((await prefRows(org.tenantId, s.userId)).filter((r) => r.event_type !== '*')).toHaveLength(20)
  })

  it('跨租户：同一个人在两个租户，各自的偏好互不影响', async () => {
    const a = await seedOrg()
    const b = await seedOrg()
    const ma = await addMember(a, 'SALES')
    const mb = await addMember(b, 'SALES', { userId: ma.userId })
    await saveMyNotificationPrefs(t.db, sess(ma), { defaults: { channels: ['EMAIL'] } })
    expect(await prefRows(b.tenantId, mb.userId)).toHaveLength(0)
    expect(sorted(((await getMyNotificationPrefs(t.db, sess(mb))) as Any).defaults.channels)).toEqual(['EMAIL', 'WEB_PUSH'])
    await asPlat((q) => q(`INSERT INTO notification_pref (tenant_id, user_id, event_type, channels) VALUES ($1, NULL, '*', ARRAY['WEB_PUSH'])`, [b.tenantId]))
    expect(sorted(((await getMyNotificationPrefs(t.db, sess(ma))) as Any).defaults.channels)).toEqual(['EMAIL'])
    expect(((await getMyNotificationPrefs(t.db, sess(ma))) as Any).tenant.channels ?? null).not.toEqual(['WEB_PUSH'])
  })

  it('saveNotificationDefaults：写租户级 * 行（user_id 为空）；审计；getMyNotificationPrefs 的 tenant 反映出来', async () => {
    const { org, m } = await fullOrg()
    const other = await seedOrg()
    await saveNotificationDefaults(t.db, sess(m.ADMIN), { channels: ['EMAIL'], inquiryRemindMinutes: 15, inquiryEscalateMinutes: 60 })
    const rowsT = await prefRows(org.tenantId, null)
    expect(rowsT).toHaveLength(1)
    expect(rowsT[0]).toMatchObject({ event_type: '*', user_id: null, inquiry_remind_minutes: 15, inquiry_escalate_minutes: 60 })
    expect(sorted(rowsT[0]!.channels)).toEqual(['EMAIL'])
    expect(await prefRows(org.tenantId, m.ADMIN.userId)).toHaveLength(0)
    expect(await prefRows(other.tenantId, null)).toHaveLength(0)
    const a = await auditsIn(org.tenantId, 'notification_defaults.update')
    expect(a).toHaveLength(1)
    expectAudit(a[0], sess(m.ADMIN))

    const r = (await getMyNotificationPrefs(t.db, sess(m.VIEWER))) as Any
    expect(r.tenant).toMatchObject({ inquiryRemindMinutes: 15, inquiryEscalateMinutes: 60 })
    expect(sorted(r.tenant.channels)).toEqual(['EMAIL'])
    expect(sorted(r.defaults.channels)).toEqual(['EMAIL'])

    // null 回到系统默认
    await saveNotificationDefaults(t.db, sess(org.owner), { inquiryRemindMinutes: null, inquiryEscalateMinutes: null })
    const row2 = (await prefRows(org.tenantId, null))[0]!
    expect(row2.inquiry_remind_minutes).toBeNull()
    expect(row2.inquiry_escalate_minutes).toBeNull()
    const r2 = (await getMyNotificationPrefs(t.db, sess(m.VIEWER))) as Any
    expect([5, null]).toContain(r2.tenant.inquiryRemindMinutes)
    expect([30, null]).toContain(r2.tenant.inquiryEscalateMinutes)
  })

  it('saveNotificationDefaults：提醒 1～1440、升级 1～10080、升级 ≥ 提醒、渠道只收 WEB_PUSH/EMAIL，否则 invalid_input', async () => {
    const org = await seedOrg()
    const bad: Any[] = [
      { inquiryRemindMinutes: 0 },
      { inquiryRemindMinutes: 1441 },
      { inquiryEscalateMinutes: 0 },
      { inquiryEscalateMinutes: 10081 },
      { inquiryRemindMinutes: 60, inquiryEscalateMinutes: 30 },
      { inquiryRemindMinutes: 2.5 },
      { channels: ['WECHAT'] },
      { channels: ['EMAIL', 'EMAIL'] },
    ]
    for (const p of bad) await expectAppError(saveNotificationDefaults(t.db, sess(org.owner), p), 'invalid_input')
    expect(await prefRows(org.tenantId, null)).toHaveLength(0)
    expect(await auditsIn(org.tenantId, 'notification_defaults.update')).toHaveLength(0)
    await saveNotificationDefaults(t.db, sess(org.owner), { inquiryRemindMinutes: 30, inquiryEscalateMinutes: 30 })
    expect((await prefRows(org.tenantId, null))[0]).toMatchObject({ inquiry_remind_minutes: 30, inquiry_escalate_minutes: 30 })
  })
})
