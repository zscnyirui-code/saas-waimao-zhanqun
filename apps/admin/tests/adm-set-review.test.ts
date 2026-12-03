// ADM-SET 安全审查回归（C1～C4）：商户后台设置页面的服务端仓库 apps/admin/src/server/settings.ts。
// 由非实现方编写并锁定，实现者不得修改。夹具照抄 adm-set-settings.test.ts（不 import 那个锁定文件）。
//
// 数据库：@platform/db/testing 的 createTestDb（进程内 PGlite，已跑全量迁移）。只在 PGlite 上跑，未在真实 PostgreSQL 上验证。
// 平台侧造数据用库所有者连接切到 app_platform 直接写；一处临时 DISABLE TRIGGER USER（seedRipeTransfer，造冷静期已过的转让）。
//
// 目标行为：
// C1 执行人只能指派不超出自己写权限的角色：新角色在某权限上为 W，执行人在该权限上也必须为 W。
//    按 PERMISSION_MATRIX，管理员对 wallet.manage / psp.manage / refund.create / payment.reconcile 没有 W，财务有，
//    所以管理员不能邀请财务、不能把人改成财务；所有者可以。导出纯函数 assignableRoles(role)。
// C2 某人不再能管理成员（被移除、停用、降成没有 member.manage 写权限的角色）时，他在本租户发出的 PENDING 邀请作废（REVOKED），
//    每张一条 member.invite_revoke 审计；别人发的、已 EXPIRED / REVOKED 的、别家租户的不受影响；重新启用不恢复。
// C3 revokeInvite：邀请角色为 ADMIN 时只有所有者能撤销。
// C4 getOwnershipTransfer：当事方与有 member.manage 写权限的人看到的名字照旧（display_name 为空退回邮箱 @ 前）；
//    其他成员在 display_name 为空时看到 '—'，结果里不出现邮箱或邮箱前缀；display_name 非空时照常看到姓名。
//
// 假设：
// - user_account.display_name 在库里 NOT NULL，“为空”用空串表示（与 adm-set-settings 的假设一致），无法 SET NULL。
// - 审计与邀请的对应：target_id 等于邀请 id，或 metadata 里含邀请 id。
// - C2 的“已过期”指 status = 'EXPIRED' 的邀请（状态仍为 PENDING 但已过 expires_at 的旧行，作废与否不断言）。

import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { AppError, PERMISSION_MATRIX, PERMISSIONS } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  assignableRoles,
  changeRole,
  getOwnershipTransfer,
  inviteMember,
  removeMember,
  revokeInvite,
  setMemberStatus,
  startOwnershipTransfer,
} from '../src/server/settings'

let t: TestDb

// ---------------------------------------------------------------- 常量与工具

type Q = (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>
type Role = 'OWNER' | 'ADMIN' | 'EDITOR' | 'SALES' | 'FINANCE' | 'VIEWER'
type Session = { tenantId: string; userId: string }
type Member = Session & { membershipId: string; email: string; name: string }

// biome-ignore lint/suspicious/noExplicitAny: 被测模块由实现方提供，返回形状按规格断言
type Any = any

const tag = () => randomBytes(4).toString('hex')
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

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

/** 临时关掉若干表的用户触发器，以 app_platform 直接写（只用于 seedRipeTransfer） */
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

/** 审计：USER、本人、本租户；metadata 不含邮箱 */
function expectAudit(a: Record<string, unknown> | undefined, actor: Session, secrets: string[] = []): void {
  expect(a, '应当有审计').toBeTruthy()
  expect(a!.actor_type).toBe('USER')
  expect(a!.actor_id).toBe(actor.userId)
  expect(a!.tenant_id).toBe(actor.tenantId)
  const m = String(a!.m ?? '')
  expect(m, 'metadata 不能含邮箱').not.toContain('@')
  for (const s of secrets) expect(m).not.toContain(s)
}

/** 某张邀请的 member.invite_revoke 审计 */
const revokeAuditsOf = async (tenantId: string, inviteId: string) =>
  (await auditsIn(tenantId, 'member.invite_revoke')).filter((x) => x.target_id === inviteId || String(x.m).includes(inviteId))

// ---------------------------------------------------------------- 造数据

interface Org {
  tenantId: string
  owner: Member
}

async function seedOrg(o: { timeZone?: string; ownerName?: string; ownerEmail?: string } = {}): Promise<Org> {
  const tenantId = randomUUID()
  const ownerId = randomUUID()
  const tg = randomBytes(5).toString('hex')
  const email = o.ownerEmail ?? `owner-${tg}@example.com`
  const name = o.ownerName ?? `老板${tg}`
  const membershipId = await asPlat(async (q) => {
    await q(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, time_zone)
       VALUES ($1, $2, $3, '测试灯具', 'VN', 'lighting', '1.0', $4)`,
      [tenantId, `sr-${tg}`, `Lumen ${tg} Co., Ltd`, o.timeZone ?? 'Asia/Kuala_Lumpur'],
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

/** 状态已标 EXPIRED 的邀请 */
async function seedExpiredInvite(org: Org, by: string): Promise<string> {
  const id = await seedInvite(org, { expired: true, by })
  await asPlat((q) => q(`UPDATE member_invite SET status = 'EXPIRED' WHERE id = $1`, [id]))
  return id
}
/** 已撤销的邀请 */
async function seedRevokedInvite(org: Org, by: string): Promise<string> {
  const id = await seedInvite(org, { by })
  await asPlat((q) => q(`UPDATE member_invite SET status = 'REVOKED' WHERE id = $1`, [id]))
  return id
}

/** 冷静期已过的 COOLING_OFF 转让（关触发器写） */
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

const inviteStatus = async (id: string) => (await one(`SELECT status, closed_at FROM member_invite WHERE id = $1`, [id]))!
const inviteCount = (tenantId: string) => countOf(`SELECT count(*) AS n FROM member_invite WHERE tenant_id = $1`, [tenantId])

beforeAll(async () => {
  t = await createTestDb()
}, 120_000)

afterAll(async () => {
  await t?.close()
})

// ---------------------------------------------------------------- C1 指派角色不超出执行人的写权限

describe('C1 assignableRoles（纯函数）', () => {
  it('所有者可指派 ADMIN/EDITOR/SALES/FINANCE/VIEWER', () => {
    expect(assignableRoles('OWNER')).toEqual(['ADMIN', 'EDITOR', 'SALES', 'FINANCE', 'VIEWER'])
  })

  it('管理员只能指派 EDITOR/SALES/VIEWER（不含 ADMIN、FINANCE、OWNER）', () => {
    expect(assignableRoles('ADMIN')).toEqual(['EDITOR', 'SALES', 'VIEWER'])
  })

  it('矩阵前提：管理员对 wallet.manage/psp.manage/refund.create/payment.reconcile 无 W，财务有 W', () => {
    for (const p of ['wallet.manage', 'psp.manage', 'refund.create', 'payment.reconcile'] as const) {
      expect(PERMISSION_MATRIX[p].marks.ADMIN, p).not.toBe('W')
      expect(PERMISSION_MATRIX[p].marks.FINANCE, p).toBe('W')
    }
  })

  it('性质：对 OWNER/ADMIN，返回的每个角色在每个权限上为 W 时，执行人也为 W；返回值从不含 OWNER', () => {
    for (const actor of ['OWNER', 'ADMIN'] as const) {
      const got = assignableRoles(actor) as Role[]
      expect(got.length, actor).toBeGreaterThan(0)
      expect(got, actor).not.toContain('OWNER')
      for (const r of got) {
        for (const p of PERMISSIONS) {
          if (PERMISSION_MATRIX[p].marks[r] === 'W') expect(PERMISSION_MATRIX[p].marks[actor], `${actor} 指派 ${r}：${p}`).toBe('W')
        }
      }
    }
  })
})

describe('C1 inviteMember / changeRole 按执行人写权限限制角色', () => {
  let org: Org
  let admin: Member

  beforeEach(async () => {
    org = await seedOrg()
    admin = await addMember(org, 'ADMIN')
  })

  it('管理员邀请 FINANCE → forbidden；邀请不新增、无 member.invite 审计；重放三次仍一张不增', async () => {
    const before = await inviteCount(org.tenantId)
    const auditsBefore = (await auditsIn(org.tenantId, 'member.invite')).length
    const email = `fin-${tag()}@example.com`
    for (let i = 0; i < 3; i++) await expectAppError(inviteMember(t.db, sess(admin), { email, role: 'FINANCE' }), 'forbidden')
    expect(await inviteCount(org.tenantId)).toBe(before)
    expect(await countOf(`SELECT count(*) AS n FROM member_invite WHERE tenant_id = $1 AND email = $2`, [org.tenantId, email])).toBe(0)
    expect((await auditsIn(org.tenantId, 'member.invite')).length).toBe(auditsBefore)
  })

  it('管理员 changeRole(SALES 成员, FINANCE) → forbidden；角色不变、单独授权不被撤销、无 member.role 审计', async () => {
    const s = await addMember(org, 'SALES')
    await seedGrant(org, s.membershipId, 'quote.send')
    const auditsBefore = await auditCount(org.tenantId)
    await expectAppError(changeRole(t.db, sess(admin), s.membershipId, 'FINANCE'), 'forbidden')
    expect((await membershipRow(s.membershipId))!.role).toBe('SALES')
    expect(await activeGrants(s.membershipId)).toEqual(['quote.send'])
    expect(await auditsIn(org.tenantId, 'member.role')).toHaveLength(0)
    expect(await auditCount(org.tenantId)).toBe(auditsBefore)
  })

  it('管理员把 VIEWER、EDITOR 改成 FINANCE 同样 forbidden', async () => {
    for (const from of ['VIEWER', 'EDITOR'] as Role[]) {
      const x = await addMember(org, from)
      await expectAppError(changeRole(t.db, sess(admin), x.membershipId, 'FINANCE'), 'forbidden')
      expect((await membershipRow(x.membershipId))!.role, from).toBe(from)
    }
    expect(await auditsIn(org.tenantId, 'member.role')).toHaveLength(0)
  })

  it('所有者邀请 FINANCE 可以：PENDING、role=FINANCE、invited_by=所有者，审计一条', async () => {
    const r = (await inviteMember(t.db, sess(org.owner), { email: `f-${tag()}@example.com`, role: 'FINANCE' })) as Any
    expect(idOf(r)).toMatch(UUID_RE)
    const row = (await one(`SELECT role, status, invited_by FROM member_invite WHERE id = $1`, [idOf(r)]))!
    expect(row).toMatchObject({ role: 'FINANCE', status: 'PENDING', invited_by: org.owner.userId })
    const a = await auditsIn(org.tenantId, 'member.invite')
    expect(a).toHaveLength(1)
    expectAudit(a[0], sess(org.owner))
  })

  it('所有者把 SALES 成员改成 FINANCE 可以：角色变更、审计 from/to', async () => {
    const s = await addMember(org, 'SALES')
    await changeRole(t.db, sess(org.owner), s.membershipId, 'FINANCE')
    expect((await membershipRow(s.membershipId))!.role).toBe('FINANCE')
    const a = (await auditsIn(org.tenantId, 'member.role')).filter((x) => x.target_id === s.membershipId || String(x.m).includes(s.membershipId))
    expect(a).toHaveLength(1)
    expectAudit(a[0], sess(org.owner))
    expect(String(a[0]!.m)).toContain('SALES')
    expect(String(a[0]!.m)).toContain('FINANCE')
  })

  it('管理员仍可邀请 EDITOR、SALES、VIEWER', async () => {
    for (const role of ['EDITOR', 'SALES', 'VIEWER'] as const) {
      const r = await inviteMember(t.db, sess(admin), { email: `${role.toLowerCase()}-${tag()}@example.com`, role })
      const row = (await one(`SELECT role, invited_by, status FROM member_invite WHERE id = $1`, [idOf(r)]))!
      expect(row, role).toMatchObject({ role, invited_by: admin.userId, status: 'PENDING' })
    }
  })

  it('管理员仍可把人改成 EDITOR、SALES、VIEWER', async () => {
    const x = await addMember(org, 'VIEWER')
    for (const role of ['SALES', 'EDITOR', 'VIEWER'] as const) {
      await changeRole(t.db, sess(admin), x.membershipId, role)
      expect((await membershipRow(x.membershipId))!.role, role).toBe(role)
    }
    expect(await auditsIn(org.tenantId, 'member.role')).toHaveLength(3)
  })
})

// ---------------------------------------------------------------- C2 不再能管理成员时作废其发出的邀请

describe('C2 失去成员管理权时作废其发出的 PENDING 邀请', () => {
  let org: Org
  let admin: Member
  let byAdmin: string[]
  let byOwner: string
  let adminExpired: string
  let adminRevoked: string

  beforeEach(async () => {
    org = await seedOrg()
    admin = await addMember(org, 'ADMIN')
    byAdmin = [await seedInvite(org, { by: admin.userId, role: 'SALES' }), await seedInvite(org, { by: admin.userId, role: 'VIEWER', minutesAgo: 30 })]
    byOwner = await seedInvite(org, { by: org.owner.userId, role: 'EDITOR' })
    adminExpired = await seedExpiredInvite(org, admin.userId)
    adminRevoked = await seedRevokedInvite(org, admin.userId)
  })

  /** 断言：该管理员的 PENDING 邀请全部 REVOKED，每张一条审计（执行人为所有者）；其余邀请状态不变、无审计 */
  async function expectRevokedOnce() {
    for (const id of byAdmin) {
      const r = await inviteStatus(id)
      expect(r.status, id).toBe('REVOKED')
      expect(r.closed_at, id).not.toBeNull()
      const a = await revokeAuditsOf(org.tenantId, id)
      expect(a, `邀请 ${id} 的 member.invite_revoke 审计`).toHaveLength(1)
      expectAudit(a[0], sess(org.owner), [admin.email, admin.name])
    }
    expect((await inviteStatus(byOwner)).status).toBe('PENDING')
    expect(await revokeAuditsOf(org.tenantId, byOwner)).toHaveLength(0)
    expect((await inviteStatus(adminExpired)).status).toBe('EXPIRED')
    expect(await revokeAuditsOf(org.tenantId, adminExpired)).toHaveLength(0)
    expect((await inviteStatus(adminRevoked)).status).toBe('REVOKED')
    expect(await revokeAuditsOf(org.tenantId, adminRevoked)).toHaveLength(0)
    expect(await auditsIn(org.tenantId, 'member.invite_revoke')).toHaveLength(byAdmin.length)
  }

  it('所有者 removeMember(管理员)：管理员发出的邀请变 REVOKED，所有者发出的不受影响；重放 not_found 且不重复审计', async () => {
    await removeMember(t.db, sess(org.owner), admin.membershipId)
    await expectRevokedOnce()
    await expectAppError(removeMember(t.db, sess(org.owner), admin.membershipId), 'not_found')
    await expectRevokedOnce()
  })

  it('所有者 setMemberStatus(管理员, SUSPENDED)：同上；重放 invalid_transition 不重复审计', async () => {
    await setMemberStatus(t.db, sess(org.owner), admin.membershipId, 'SUSPENDED')
    await expectRevokedOnce()
    await expectAppError(setMemberStatus(t.db, sess(org.owner), admin.membershipId, 'SUSPENDED'), 'invalid_transition')
    await expectRevokedOnce()
  })

  it('重新启用管理员不会恢复已作废的邀请，也不再写 member.invite_revoke', async () => {
    await setMemberStatus(t.db, sess(org.owner), admin.membershipId, 'SUSPENDED')
    await setMemberStatus(t.db, sess(org.owner), admin.membershipId, 'ACTIVE')
    expect((await membershipRow(admin.membershipId))!.status).toBe('ACTIVE')
    await expectRevokedOnce()
  })

  it('所有者 changeRole(管理员, SALES)：同上；重放 invalid_transition 不重复审计', async () => {
    await changeRole(t.db, sess(org.owner), admin.membershipId, 'SALES')
    expect((await membershipRow(admin.membershipId))!.role).toBe('SALES')
    await expectRevokedOnce()
    await expectAppError(changeRole(t.db, sess(org.owner), admin.membershipId, 'SALES'), 'invalid_transition')
    await expectRevokedOnce()
  })

  it('管理员降成 EDITOR、VIEWER、FINANCE 同样作废（这几个角色都没有 member.manage 写权限）', async () => {
    for (const to of ['EDITOR', 'VIEWER', 'FINANCE'] as Role[]) {
      expect(PERMISSION_MATRIX['member.manage'].marks[to], to).not.toBe('W')
      const a2 = await addMember(org, 'ADMIN')
      const inv = await seedInvite(org, { by: a2.userId })
      await changeRole(t.db, sess(org.owner), a2.membershipId, to)
      expect((await inviteStatus(inv)).status, to).toBe('REVOKED')
      expect(await revokeAuditsOf(org.tenantId, inv), to).toHaveLength(1)
    }
  })

  it('被作废后的邀请再手工撤销 → invalid_transition，审计仍只一条', async () => {
    await removeMember(t.db, sess(org.owner), admin.membershipId)
    await expectAppError(revokeInvite(t.db, sess(org.owner), byAdmin[0]!), 'invalid_transition')
    expect(await revokeAuditsOf(org.tenantId, byAdmin[0]!)).toHaveLength(1)
  })

  it('别家租户：同一用户在别家发出的邀请不受影响（移除、停用、降级三种）', async () => {
    const actions: [string, (o: Org, m: Member) => Promise<unknown>][] = [
      ['remove', (o, m) => removeMember(t.db, sess(o.owner), m.membershipId)],
      ['suspend', (o, m) => setMemberStatus(t.db, sess(o.owner), m.membershipId, 'SUSPENDED')],
      ['demote', (o, m) => changeRole(t.db, sess(o.owner), m.membershipId, 'SALES')],
    ]
    for (const [name, act] of actions) {
      const a = await seedOrg()
      const b = await seedOrg()
      const inA = await addMember(a, 'ADMIN')
      await addMember(b, 'ADMIN', { userId: inA.userId })
      const invA = await seedInvite(a, { by: inA.userId })
      const invB = await seedInvite(b, { by: inA.userId })
      const bAuditsBefore = await auditCount(b.tenantId)
      await act(a, inA)
      expect((await inviteStatus(invA)).status, `${name} 本租户`).toBe('REVOKED')
      expect((await inviteStatus(invB)).status, `${name} 别家`).toBe('PENDING')
      expect(await revokeAuditsOf(b.tenantId, invB), name).toHaveLength(0)
      expect(await auditCount(b.tenantId), name).toBe(bAuditsBefore)
      // 审计只写在本租户
      expect(await revokeAuditsOf(a.tenantId, invA), name).toHaveLength(1)
    }
  })
})

// ---------------------------------------------------------------- C3 管理员邀请只归所有者撤销

describe('C3 revokeInvite：ADMIN 邀请只有所有者能撤销', () => {
  let org: Org
  let admin: Member

  beforeEach(async () => {
    org = await seedOrg()
    admin = await addMember(org, 'ADMIN')
  })

  it('管理员撤销 ADMIN 邀请 → forbidden，状态仍 PENDING、无审计；重放仍 forbidden', async () => {
    const id = await seedInvite(org, { role: 'ADMIN' })
    const before = await auditCount(org.tenantId)
    await expectAppError(revokeInvite(t.db, sess(admin), id), 'forbidden')
    await expectAppError(revokeInvite(t.db, sess(admin), id), 'forbidden')
    const r = await inviteStatus(id)
    expect(r.status).toBe('PENDING')
    expect(r.closed_at).toBeNull()
    expect(await revokeAuditsOf(org.tenantId, id)).toHaveLength(0)
    expect(await auditCount(org.tenantId)).toBe(before)
  })

  it('管理员撤销自己发出的 ADMIN 邀请（若存在旧数据）同样 forbidden', async () => {
    const id = await seedInvite(org, { role: 'ADMIN', by: admin.userId })
    await expectAppError(revokeInvite(t.db, sess(admin), id), 'forbidden')
    expect((await inviteStatus(id)).status).toBe('PENDING')
  })

  it('管理员撤销 SALES 邀请仍可以，审计一条', async () => {
    const id = await seedInvite(org, { role: 'SALES' })
    await revokeInvite(t.db, sess(admin), id)
    expect((await inviteStatus(id)).status).toBe('REVOKED')
    const a = await revokeAuditsOf(org.tenantId, id)
    expect(a).toHaveLength(1)
    expectAudit(a[0], sess(admin))
  })

  it('所有者撤销 ADMIN 邀请可以；重放 invalid_transition，审计一条', async () => {
    const id = await seedInvite(org, { role: 'ADMIN' })
    await revokeInvite(t.db, sess(org.owner), id)
    expect((await inviteStatus(id)).status).toBe('REVOKED')
    await expectAppError(revokeInvite(t.db, sess(org.owner), id), 'invalid_transition')
    const a = await revokeAuditsOf(org.tenantId, id)
    expect(a).toHaveLength(1)
    expectAudit(a[0], sess(org.owner))
  })

  it('别家租户的所有者撤销本租户的 ADMIN 邀请 → forbidden 或 not_found，状态不变', async () => {
    const other = await seedOrg()
    const id = await seedInvite(org, { role: 'ADMIN' })
    await expectAppError(revokeInvite(t.db, sess(other.owner), id), ['forbidden', 'not_found'])
    await expectAppError(revokeInvite(t.db, { tenantId: org.tenantId, userId: other.owner.userId }, id), 'forbidden')
    expect((await inviteStatus(id)).status).toBe('PENDING')
  })
})

// ---------------------------------------------------------------- C4 转让卡片里的名字不向其他成员泄露邮箱

describe('C4 getOwnershipTransfer：display_name 为空时只对当事方与管理者退回邮箱前缀', () => {
  it('双方 display_name 为空：当事方与管理员看到邮箱前缀，编辑/业务/财务/只读看到 —，且结果不含邮箱或前缀', async () => {
    const { org, m } = await fullOrg()
    const ownerPrefix = `boss.zhang-${tag()}`
    await asPlat((q) => q(`UPDATE user_account SET display_name = '', email = $2 WHERE id = $1`, [org.owner.userId, `${ownerPrefix}@example.com`]))
    const heirPrefix = `nick.wang-${tag()}`
    const heir = await addMember(org, 'SALES', { name: '', email: `${heirPrefix}@example.com` })
    const id = idOf(await startOwnershipTransfer(t.db, sess(org.owner), heir.membershipId))

    for (const who of [org.owner, heir, m.ADMIN]) {
      const v = (await getOwnershipTransfer(t.db, sess(who))) as Any
      expect(v, who.userId).toMatchObject({ id, from: { id: org.owner.userId, name: ownerPrefix }, to: { id: heir.userId, name: heirPrefix } })
    }
    for (const r of ['EDITOR', 'SALES', 'FINANCE', 'VIEWER'] as Role[]) {
      const v = (await getOwnershipTransfer(t.db, sess(m[r]))) as Any
      expect(v, r).toMatchObject({ id, from: { id: org.owner.userId, name: '—' }, to: { id: heir.userId, name: '—' } })
      const s = JSON.stringify(v)
      expect(s, r).not.toContain('@')
      expect(s, r).not.toContain(ownerPrefix)
      expect(s, r).not.toContain(heirPrefix)
      expect(s, r).not.toContain('example.com')
    }
  })

  it('只有接手方 display_name 为空：其他成员看到所有者姓名与 —', async () => {
    const { org, m } = await fullOrg()
    const heirPrefix = `li.lei-${tag()}`
    const heir = await addMember(org, 'EDITOR', { name: '', email: `${heirPrefix}@example.com` })
    await startOwnershipTransfer(t.db, sess(org.owner), heir.membershipId)
    const v = (await getOwnershipTransfer(t.db, sess(m.VIEWER))) as Any
    expect(v).toMatchObject({ from: { name: org.owner.name }, to: { name: '—' } })
    const s = JSON.stringify(v)
    expect(s).not.toContain(heirPrefix)
    expect(s).not.toContain('@')
    // 管理员仍看到前缀
    expect(((await getOwnershipTransfer(t.db, sess(m.ADMIN))) as Any).to.name).toBe(heirPrefix)
  })

  it('display_name 非空：其他成员照常看到双方姓名', async () => {
    const { org, m } = await fullOrg()
    await startOwnershipTransfer(t.db, sess(org.owner), m.SALES.membershipId)
    for (const r of ['EDITOR', 'FINANCE', 'VIEWER'] as Role[]) {
      const v = (await getOwnershipTransfer(t.db, sess(m[r]))) as Any
      expect(v, r).toMatchObject({ from: { id: org.owner.userId, name: org.owner.name }, to: { id: m.SALES.userId, name: m.SALES.name } })
      expect(JSON.stringify(v), r).not.toContain('@')
    }
  })

  it('冷静期中的转让（COOLING_OFF）同样遮蔽：编辑看到 —，接手方看到前缀', async () => {
    const { org, m } = await fullOrg()
    const heirPrefix = `han.mei-${tag()}`
    const heir = await addMember(org, 'FINANCE', { name: '', email: `${heirPrefix}@example.com` })
    const id = await seedRipeTransfer(org, heir)
    const ed = (await getOwnershipTransfer(t.db, sess(m.EDITOR))) as Any
    expect(ed).toMatchObject({ id, status: 'COOLING_OFF', to: { id: heir.userId, name: '—' } })
    expect(JSON.stringify(ed)).not.toContain(heirPrefix)
    expect(((await getOwnershipTransfer(t.db, sess(heir))) as Any).to.name).toBe(heirPrefix)
  })
})
