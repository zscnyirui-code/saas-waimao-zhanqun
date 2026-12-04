// FIX-A2-MEMBER-RLS 验收：成员相关表的写入在数据库层要求成员管理权（member.manage 写权限），不再只按租户隔离。
//
// 期望值来自任务规格与 packages/core/src/authz.ts 的权限矩阵（不取自实现）：
//   member.manage：OWNER W、ADMIN W、EDITOR -、SALES -、FINANCE -、VIEWER -；数据库里对应 app_member_can(tenant, perm, mode)，
//   只认 membership.status = 'ACTIVE' 的成员（被停用的 ADMIN 等于没有权限）。
//   1. membership：没有 member.manage 的成员不能 INSERT（42501）、不能 UPDATE 任何成员（含把自己改成 ADMIN/OWNER，行不变）、不能 DELETE；
//      OWNER、ADMIN 可以（仍受唯一所有者等原有约束）。
//   2. 所有权转让例外：COOLING_OFF 且 cooling_off_until 已过，接手方可先把原所有者改成 ADMIN、再把自己改成 OWNER；
//      不能把原所有者改成其他角色、不能改第三人；冷静期未满、PENDING、非当事方都不行。
//   3. role_grant：无 member.manage 不能 INSERT、不能 UPDATE（撤销无效）；OWNER、ADMIN 可以。
//   4. member_invite：无 member.manage 不能 INSERT、不能 UPDATE；OWNER、ADMIN 可以；系统程序会话只能把已过期的 PENDING 标 EXPIRED；
//      认证流程（app_auth）接受邀请不受影响。
//   5. support_access_grant：无 member.manage 不能同意、拒绝、撤销；OWNER、ADMIN 可以。
//   6. ownership_transfer：COMPLETED 只能由转让双方标（非当事方 ADMIN 也被拒）；CANCELLED 可由双方或 OWNER/ADMIN，其余被拒。
//   7. notification_pref：租户级默认行（user_id 为空）只有 member.manage 成员能删；任何成员能删自己的行，删不了别人的。
//   8. 跨租户不变；app_platform 不受影响。
//
// 做法：库所有者（t.admin）以 app_platform 造数；每条探测在最后回滚的事务里，以 SET LOCAL ROLE app_user 加
// set_config(app.tenant_id / app.user_id / app.initiator) 模拟成员会话直接写库（绕开应用层，测的是数据库这一道）。
// “拒绝”的判定：INSERT 必须报 42501；UPDATE / DELETE 要么报 42501、要么影响 0 行，并且再以 app_platform 读回确认行未变。
// 冷静期已满的转让无法经触发器自然造出（冷静期由数据库按 now() 盖章），造数时在回滚事务内临时停用 ownership_transfer_guard 触发器。
// 只在 PGlite 上跑，未在真实 PostgreSQL 上验证。
import { createHash } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Queryable } from '../src/driver.ts'
import { createTestDb, type TestDb, testRange } from '../src/testing.ts'

const FULL = testRange() === null

const A = 'fa200000-0000-4000-8000-00000000000a'
const B = 'fa200000-0000-4000-8000-00000000000b'
const U = {
  owner: 'fa200000-1111-4000-8000-000000000001',
  admin: 'fa200000-1111-4000-8000-000000000002',
  editor: 'fa200000-1111-4000-8000-000000000003',
  sales: 'fa200000-1111-4000-8000-000000000004',
  finance: 'fa200000-1111-4000-8000-000000000005',
  viewer: 'fa200000-1111-4000-8000-000000000006',
  suspAdmin: 'fa200000-1111-4000-8000-000000000007', // 被停用的 ADMIN
  newbie: 'fa200000-1111-4000-8000-000000000008', // 还不是成员
  invitee: 'fa200000-1111-4000-8000-000000000009', // 接受邀请的人
  staff: 'fa200000-1111-4000-8000-00000000000f', // 平台员工
  ownerB: 'fa200000-1111-4000-8000-0000000000b1',
  salesB: 'fa200000-1111-4000-8000-0000000000b2',
}
type Who = keyof typeof U
const M = {
  owner: 'fa200000-2222-4000-8000-000000000001',
  admin: 'fa200000-2222-4000-8000-000000000002',
  editor: 'fa200000-2222-4000-8000-000000000003',
  sales: 'fa200000-2222-4000-8000-000000000004',
  finance: 'fa200000-2222-4000-8000-000000000005',
  viewer: 'fa200000-2222-4000-8000-000000000006',
  suspAdmin: 'fa200000-2222-4000-8000-000000000007',
  ownerB: 'fa200000-2222-4000-8000-0000000000b1',
  salesB: 'fa200000-2222-4000-8000-0000000000b2',
}
const MANAGERS = ['owner', 'admin'] as const
const NON_MANAGERS = ['editor', 'sales', 'finance', 'viewer', 'suspAdmin'] as const

const GRANT_EDITOR = 'fa200000-3333-4000-8000-000000000001' // 编辑的 site.publish 授权（可授权格）
const GRANT_SALES = 'fa200000-3333-4000-8000-000000000002' // 业务的 quote.send 授权
const GRANT_B = 'fa200000-3333-4000-8000-0000000000b1'
const INV_PENDING = 'fa200000-4444-4000-8000-000000000001'
const INV_EXPIRED = 'fa200000-4444-4000-8000-000000000002'
const INV_ACCEPT = 'fa200000-4444-4000-8000-000000000003' // 给认证流程接受用
const INV_B = 'fa200000-4444-4000-8000-0000000000b1'
const SAG_REQ = 'fa200000-5555-4000-8000-000000000001'
const NP_TENANT = 'fa200000-6666-4000-8000-000000000001'
const NP_SALES = 'fa200000-6666-4000-8000-000000000002'
const NP_EDITOR = 'fa200000-6666-4000-8000-000000000003'
const OT = 'fa200000-7777-4000-8000-000000000001'

const tokenHash = (s: string): Buffer => createHash('sha256').update(s).digest()
const ACCEPT_TOKEN = 'fix-a2-accept-token'

let t: TestDb

class Rollback extends Error {}
async function rolledBack<R>(fn: (tx: Queryable) => Promise<R>): Promise<R> {
  let out: R | undefined
  try {
    await t.admin.transaction(async (tx) => {
      out = await fn(tx)
      throw new Rollback()
    })
  } catch (e) {
    if (!(e instanceof Rollback)) throw e
  }
  return out as R
}

let sp = 0
type Outcome = { ok: true; rowCount: number; rows: Record<string, unknown>[] } | { ok: false; code: string; message: string }
async function attempt(tx: Queryable, sql: string, params: unknown[] = []): Promise<Outcome> {
  const name = `a2m_${++sp}`
  await tx.query(`SAVEPOINT ${name}`)
  try {
    const r = await tx.query<Record<string, unknown>>(sql, params)
    await tx.query(`RELEASE SAVEPOINT ${name}`)
    return { ok: true, rowCount: r.rowCount, rows: r.rows }
  } catch (e) {
    await tx.query(`ROLLBACK TO SAVEPOINT ${name}`)
    return { ok: false, code: (e as { code?: string }).code ?? '?', message: (e as Error).message }
  }
}

async function asMember(tx: Queryable, who: Who, tenant: string = A): Promise<void> {
  await tx.query('RESET ROLE')
  await tx.query('SET LOCAL ROLE app_user')
  await tx.query(
    `SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true), set_config('app.initiator', 'MEMBER', true),
            set_config('app.staff_id', '', true), set_config('app.access_reason', '', true)`,
    [tenant, U[who]],
  )
}
/** 系统程序会话：app_user、有租户、没有用户号、发起者 SYSTEM（app_is_program_session 为真） */
async function asSystem(tx: Queryable, tenant: string = A): Promise<void> {
  await tx.query('RESET ROLE')
  await tx.query('SET LOCAL ROLE app_user')
  await tx.query(
    `SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', '', true), set_config('app.initiator', 'SYSTEM', true),
            set_config('app.staff_id', '', true), set_config('app.access_reason', '', true)`,
    [tenant],
  )
}
async function asPlatform(tx: Queryable): Promise<void> {
  await tx.query('RESET ROLE')
  await tx.query('SET LOCAL ROLE app_platform')
}
/** 库里的真实情况（app_platform 看得到全部） */
async function platformRow(tx: Queryable, sql: string, params: unknown[] = []): Promise<Record<string, unknown> | undefined> {
  await asPlatform(tx)
  const r = await tx.query<Record<string, unknown>>(sql, params)
  await tx.query('RESET ROLE')
  return r.rows[0]
}
const memberRow = (tx: Queryable, tenant: string, user: string) =>
  platformRow(tx, `SELECT role, status FROM membership WHERE tenant_id = $1 AND user_id = $2`, [tenant, user])
const grantRow = (tx: Queryable, id: string) => platformRow(tx, `SELECT revoked_at IS NULL AS active FROM role_grant WHERE id = $1`, [id])
const inviteStatus = async (tx: Queryable, id: string) => (await platformRow(tx, `SELECT status FROM member_invite WHERE id = $1`, [id]))?.status
const sagStatus = async (tx: Queryable, id: string) => (await platformRow(tx, `SELECT status FROM support_access_grant WHERE id = $1`, [id]))?.status
const otStatus = async (tx: Queryable, id: string) => (await platformRow(tx, `SELECT status FROM ownership_transfer WHERE id = $1`, [id]))?.status
const npExists = async (tx: Queryable, id: string) => (await platformRow(tx, `SELECT count(*)::int AS n FROM notification_pref WHERE id = $1`, [id]))?.n === 1

function expectRlsDenied(o: Outcome, what: string): void {
  expect(o.ok, `${what}：应当被拒，实际执行成功`).toBe(false)
  if (!o.ok) {
    expect(o.code, `${what}：错误码（${o.message}）`).toBe('42501')
    expect(o.message, what).toMatch(/row-level security|permission denied|行级安全|权限/i)
  }
}
function expectOk(o: Outcome, what: string): void {
  expect(o.ok ? 'ok' : `${o.code} ${o.message}`, what).toBe('ok')
}
function expectOneRow(o: Outcome, what: string): void {
  expectOk(o, what)
  if (o.ok) expect(o.rowCount, `${what}：影响行数`).toBe(1)
}
/** UPDATE / DELETE 被拒：要么报 42501，要么影响 0 行（调用方另外读回确认行未变） */
function expectBlocked(o: Outcome, what: string): void {
  if (o.ok) expect(o.rowCount, `${what}：应当影响 0 行，实际影响 ${o.rowCount} 行`).toBe(0)
  else expect(`${o.code} ${o.message}`, what).toMatch(/^42501 /)
}

/** 造一件转让（回滚事务内）：临时停用守卫触发器，以 app_platform 直接写入任意状态与冷静期 */
async function seedTransfer(
  tx: Queryable,
  opts: { status: 'PENDING' | 'COOLING_OFF'; coolingEnded: boolean; from?: Who; to?: Who },
): Promise<void> {
  const from = U[opts.from ?? 'owner']
  const to = U[opts.to ?? 'sales']
  await tx.query('RESET ROLE')
  await tx.query('ALTER TABLE ownership_transfer DISABLE TRIGGER ownership_transfer_guard')
  await asPlatform(tx)
  if (opts.status === 'PENDING') {
    await tx.query(
      `INSERT INTO ownership_transfer (id, tenant_id, kind, from_user_id, to_user_id, status, from_confirmed_at)
       VALUES ($1, $2, 'TRANSFER', $3, $4, 'PENDING', now() - interval '30 hours')`,
      [OT, A, from, to],
    )
  } else {
    const [started, until] = opts.coolingEnded ? ['30 hours', '6 hours'] : ['23 hours', '-1 hours']
    await tx.query(
      `INSERT INTO ownership_transfer (id, tenant_id, kind, from_user_id, to_user_id, status, from_confirmed_at, to_confirmed_at,
                                       cooling_off_started_at, cooling_off_until)
       VALUES ($1, $2, 'TRANSFER', $3, $4, 'COOLING_OFF', now() - interval '31 hours', now() - interval '30 hours',
               now() - $5::interval, now() - $6::interval)`,
      [OT, A, from, to, started, until],
    )
  }
  await tx.query('RESET ROLE')
  await tx.query('ALTER TABLE ownership_transfer ENABLE TRIGGER ownership_transfer_guard')
}

beforeAll(async () => {
  t = await createTestDb()
  if (!FULL) return
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
         ($1, 'fix-a2m-a', 'A2M A Co', '成员甲', 'VN', 'lighting', '1.0'),
         ($2, 'fix-a2m-b', 'A2M B Co', '成员乙', 'MY', 'lighting', '1.0')`,
      [A, B],
    )
    for (const [k, id] of Object.entries(U)) {
      await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)`, [id, `a2m-${k.toLowerCase()}@example.com`, `a2m ${k}`])
    }
    await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'SUPPORT')`, [U.staff])
    const rows: [string, string, Who, string][] = [
      [M.owner, A, 'owner', 'OWNER'],
      [M.admin, A, 'admin', 'ADMIN'],
      [M.editor, A, 'editor', 'EDITOR'],
      [M.sales, A, 'sales', 'SALES'],
      [M.finance, A, 'finance', 'FINANCE'],
      [M.viewer, A, 'viewer', 'VIEWER'],
      [M.suspAdmin, A, 'suspAdmin', 'ADMIN'],
      [M.ownerB, B, 'ownerB', 'OWNER'],
      [M.salesB, B, 'salesB', 'SALES'],
    ]
    for (const [id, tenant, who, role] of rows) {
      await tx.query(`INSERT INTO membership (id, tenant_id, user_id, role) VALUES ($1, $2, $3, $4)`, [id, tenant, U[who], role])
    }
    await tx.query(`UPDATE membership SET status = 'SUSPENDED', suspended_at = now() WHERE id = $1`, [M.suspAdmin])
    await tx.query(
      `INSERT INTO role_grant (id, tenant_id, membership_id, permission, granted_by) VALUES
         ($1, $4, $5, 'site.publish', $6), ($2, $4, $7, 'quote.send', $6), ($3, $8, $9, 'quote.send', $10)`,
      [GRANT_EDITOR, GRANT_SALES, GRANT_B, A, M.editor, U.owner, M.sales, B, M.salesB, U.ownerB],
    )
    await tx.query(
      `INSERT INTO member_invite (id, tenant_id, email, role, token_hash, invited_by, created_at, expires_at) VALUES
         ($1, $5, 'pending@example.com', 'EDITOR', $6, $7, now(), now() + interval '72 hours'),
         ($2, $5, 'expired@example.com', 'VIEWER', $8, $7, now() - interval '8 days', now() - interval '1 day'),
         ($3, $5, 'a2m-invitee@example.com', 'SALES', $9, $7, now(), now() + interval '72 hours'),
         ($4, $10, 'pending-b@example.com', 'EDITOR', $11, $12, now(), now() + interval '72 hours')`,
      [
        INV_PENDING,
        INV_EXPIRED,
        INV_ACCEPT,
        INV_B,
        A,
        tokenHash('fix-a2-pending'),
        U.owner,
        tokenHash('fix-a2-expired'),
        tokenHash(ACCEPT_TOKEN),
        B,
        tokenHash('fix-a2-b'),
        U.ownerB,
      ],
    )
    await tx.query(`INSERT INTO support_access_grant (id, tenant_id, staff_user_id, reason) VALUES ($1, $2, $3, '排查发布失败的问题')`, [SAG_REQ, A, U.staff])
    await tx.query(
      `INSERT INTO notification_pref (id, tenant_id, user_id, event_type, inquiry_escalate_minutes, digest) VALUES
         ($1, $4, NULL, '*', 30, NULL),
         ($2, $4, $5, '*', NULL, true),
         ($3, $4, $6, '*', NULL, true)`,
      [NP_TENANT, NP_SALES, NP_EDITOR, A, U.sales, U.editor],
    )
    await tx.query('RESET ROLE')
  })
}, 180_000)
afterAll(async () => {
  await t.close()
})

// ---------------------------------------------------------------------
describe.skipIf(!FULL)('FIX-A2-MEMBER-RLS · membership 写入要求 member.manage', () => {
  it.each(NON_MANAGERS)('%s（无 member.manage）不能新增成员：42501', async (who) => {
    await rolledBack(async (tx) => {
      await asMember(tx, who)
      expectRlsDenied(
        await attempt(tx, `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'VIEWER')`, [A, U.newbie]),
        `${who} 新增成员`,
      )
      expect(await memberRow(tx, A, U.newbie)).toBeUndefined()
    })
  })

  it.each(NON_MANAGERS)('%s 不能把自己改成 ADMIN 或 OWNER，行不变', async (who) => {
    await rolledBack(async (tx) => {
      const before = await memberRow(tx, A, U[who])
      await asMember(tx, who)
      expectBlocked(await attempt(tx, `UPDATE membership SET role = 'ADMIN' WHERE tenant_id = $1 AND user_id = $2`, [A, U[who]]), `${who} 自升 ADMIN`)
      await asMember(tx, who)
      expectBlocked(
        await attempt(tx, `UPDATE membership SET role = 'OWNER', status = 'ACTIVE', suspended_at = NULL WHERE tenant_id = $1 AND user_id = $2`, [
          A,
          U[who],
        ]),
        `${who} 自升 OWNER`,
      )
      expect(await memberRow(tx, A, U[who])).toEqual(before)
    })
  })

  it.each(NON_MANAGERS)('%s 不能改别人（降级所有者、改他人角色、停用管理员），行不变', async (who) => {
    await rolledBack(async (tx) => {
      await asMember(tx, who)
      expectBlocked(await attempt(tx, `UPDATE membership SET role = 'VIEWER' WHERE id = $1`, [M.owner]), `${who} 降级所有者`)
      expectBlocked(
        await attempt(tx, `UPDATE membership SET role = 'SALES' WHERE id = $1`, [who === 'viewer' ? M.editor : M.viewer]),
        `${who} 改他人角色`,
      )
      expectBlocked(await attempt(tx, `UPDATE membership SET status = 'SUSPENDED', suspended_at = now() WHERE id = $1`, [M.admin]), `${who} 停用管理员`)
      expect(await memberRow(tx, A, U.owner)).toEqual({ role: 'OWNER', status: 'ACTIVE' })
      expect(await memberRow(tx, A, U.admin)).toEqual({ role: 'ADMIN', status: 'ACTIVE' })
      expect(await memberRow(tx, A, U.viewer)).toEqual({ role: 'VIEWER', status: 'ACTIVE' })
      expect(await memberRow(tx, A, U.editor)).toEqual({ role: 'EDITOR', status: 'ACTIVE' })
    })
  })

  it.each(NON_MANAGERS)('%s 不能删除成员（别人和自己都不行），行仍在', async (who) => {
    await rolledBack(async (tx) => {
      await asMember(tx, who)
      expectBlocked(await attempt(tx, `DELETE FROM membership WHERE id = $1`, [M.admin]), `${who} 删管理员`)
      expectBlocked(await attempt(tx, `DELETE FROM membership WHERE id = $1`, [who === 'viewer' ? M.editor : M.viewer]), `${who} 删他人`)
      expectBlocked(await attempt(tx, `DELETE FROM membership WHERE tenant_id = $1 AND user_id = $2`, [A, U[who]]), `${who} 删自己`)
      expect(await memberRow(tx, A, U.admin)).toBeDefined()
      expect(await memberRow(tx, A, U.viewer)).toBeDefined()
      expect(await memberRow(tx, A, U.editor)).toBeDefined()
      expect(await memberRow(tx, A, U[who])).toBeDefined()
    })
  })

  it.each(MANAGERS)('%s（member.manage W）可以新增、改角色、停用、删除成员', async (who) => {
    await rolledBack(async (tx) => {
      await asMember(tx, who)
      expectOk(await attempt(tx, `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'VIEWER')`, [A, U.newbie]), `${who} 新增成员`)
      expectOneRow(await attempt(tx, `UPDATE membership SET role = 'SALES' WHERE id = $1`, [M.editor]), `${who} 改编辑为业务`)
      expectOneRow(await attempt(tx, `UPDATE membership SET status = 'SUSPENDED', suspended_at = now() WHERE id = $1`, [M.finance]), `${who} 停用财务`)
      expectOneRow(await attempt(tx, `DELETE FROM membership WHERE id = $1`, [M.viewer]), `${who} 删除只读成员`)
      expect(await memberRow(tx, A, U.newbie)).toEqual({ role: 'VIEWER', status: 'ACTIVE' })
      expect(await memberRow(tx, A, U.editor)).toEqual({ role: 'SALES', status: 'ACTIVE' })
      expect(await memberRow(tx, A, U.finance)).toEqual({ role: 'FINANCE', status: 'SUSPENDED' })
      expect(await memberRow(tx, A, U.viewer)).toBeUndefined()
    })
  })

  it('ADMIN 仍受唯一所有者约束：另立所有者报 23505', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'admin')
      const o = await attempt(tx, `UPDATE membership SET role = 'OWNER' WHERE id = $1`, [M.editor])
      expect(o.ok ? 'ok' : o.code).toBe('23505')
      expect(await memberRow(tx, A, U.editor)).toEqual({ role: 'EDITOR', status: 'ACTIVE' })
    })
  })

  it('跨租户：甲的所有者改不了、删不了、加不进乙的成员；乙的所有者也动不了甲', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'owner')
      expectBlocked(await attempt(tx, `UPDATE membership SET role = 'ADMIN' WHERE id = $1`, [M.salesB]), '甲改乙成员')
      expectBlocked(await attempt(tx, `DELETE FROM membership WHERE id = $1`, [M.salesB]), '甲删乙成员')
      expectRlsDenied(await attempt(tx, `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'VIEWER')`, [B, U.newbie]), '甲往乙加成员')
      await asMember(tx, 'ownerB', B)
      expectBlocked(await attempt(tx, `UPDATE membership SET role = 'VIEWER' WHERE id = $1`, [M.admin]), '乙改甲成员')
      expect(await memberRow(tx, B, U.salesB)).toEqual({ role: 'SALES', status: 'ACTIVE' })
      expect(await memberRow(tx, B, U.newbie)).toBeUndefined()
      expect(await memberRow(tx, A, U.admin)).toEqual({ role: 'ADMIN', status: 'ACTIVE' })
    })
  })

  it('app_platform 不受影响：可以改甲的成员角色', async () => {
    await rolledBack(async (tx) => {
      await asPlatform(tx)
      expectOneRow(await attempt(tx, `UPDATE membership SET role = 'VIEWER' WHERE id = $1`, [M.sales]), '平台改角色')
      expect(await memberRow(tx, A, U.sales)).toEqual({ role: 'VIEWER', status: 'ACTIVE' })
    })
  })
})

// ---------------------------------------------------------------------
describe.skipIf(!FULL)('FIX-A2-MEMBER-RLS · 所有权转让冷静期满后，双方交换所有者 / 管理员', () => {
  it('冷静期已满：接手方（SALES）先把原所有者改成 ADMIN、再把自己改成 OWNER，然后标完成', async () => {
    await rolledBack(async (tx) => {
      await seedTransfer(tx, { status: 'COOLING_OFF', coolingEnded: true })
      await asMember(tx, 'sales')
      expectOneRow(await attempt(tx, `UPDATE membership SET role = 'ADMIN' WHERE tenant_id = $1 AND user_id = $2`, [A, U.owner]), '原所有者降为 ADMIN')
      expectOneRow(await attempt(tx, `UPDATE membership SET role = 'OWNER' WHERE tenant_id = $1 AND user_id = $2`, [A, U.sales]), '接手方升为 OWNER')
      expectOneRow(await attempt(tx, `UPDATE ownership_transfer SET status = 'COMPLETED' WHERE id = $1`, [OT]), '标转让完成')
      expect(await memberRow(tx, A, U.owner)).toEqual({ role: 'ADMIN', status: 'ACTIVE' })
      expect(await memberRow(tx, A, U.sales)).toEqual({ role: 'OWNER', status: 'ACTIVE' })
      expect(await otStatus(tx, OT)).toBe('COMPLETED')
    })
  })

  it('冷静期已满也不能借机把原所有者改成 VIEWER 等其他角色', async () => {
    await rolledBack(async (tx) => {
      await seedTransfer(tx, { status: 'COOLING_OFF', coolingEnded: true })
      for (const role of ['VIEWER', 'EDITOR', 'SALES', 'FINANCE']) {
        await asMember(tx, 'sales')
        expectBlocked(await attempt(tx, `UPDATE membership SET role = $3 WHERE tenant_id = $1 AND user_id = $2`, [A, U.owner, role]), `原所有者改成 ${role}`)
      }
      expect(await memberRow(tx, A, U.owner)).toEqual({ role: 'OWNER', status: 'ACTIVE' })
    })
  })

  it('交换例外只放行角色在所有者 / 管理员之间互换：不能借机把原所有者停用', async () => {
    await rolledBack(async (tx) => {
      await seedTransfer(tx, { status: 'COOLING_OFF', coolingEnded: true })
      await asMember(tx, 'sales')
      expectBlocked(
        await attempt(tx, `UPDATE membership SET role = 'ADMIN', status = 'SUSPENDED', suspended_at = now() WHERE tenant_id = $1 AND user_id = $2`, [A, U.owner]),
        '降级同时停用原所有者',
      )
      expect(await memberRow(tx, A, U.owner)).toEqual({ role: 'OWNER', status: 'ACTIVE' })
    })
  })

  it('冷静期已满也不能改第三人（把编辑升管理员、降管理员）', async () => {
    await rolledBack(async (tx) => {
      await seedTransfer(tx, { status: 'COOLING_OFF', coolingEnded: true })
      await asMember(tx, 'sales')
      expectBlocked(await attempt(tx, `UPDATE membership SET role = 'ADMIN' WHERE id = $1`, [M.editor]), '编辑升 ADMIN')
      expectBlocked(await attempt(tx, `UPDATE membership SET role = 'VIEWER' WHERE id = $1`, [M.admin]), '管理员降 VIEWER')
      expect(await memberRow(tx, A, U.editor)).toEqual({ role: 'EDITOR', status: 'ACTIVE' })
      expect(await memberRow(tx, A, U.admin)).toEqual({ role: 'ADMIN', status: 'ACTIVE' })
    })
  })

  it('冷静期未满：接手方不能交换角色', async () => {
    await rolledBack(async (tx) => {
      await seedTransfer(tx, { status: 'COOLING_OFF', coolingEnded: false })
      await asMember(tx, 'sales')
      expectBlocked(await attempt(tx, `UPDATE membership SET role = 'ADMIN' WHERE tenant_id = $1 AND user_id = $2`, [A, U.owner]), '未满时降原所有者')
      expect(await memberRow(tx, A, U.owner)).toEqual({ role: 'OWNER', status: 'ACTIVE' })
      expect(await memberRow(tx, A, U.sales)).toEqual({ role: 'SALES', status: 'ACTIVE' })
    })
  })

  it('PENDING 状态：接手方不能交换角色', async () => {
    await rolledBack(async (tx) => {
      await seedTransfer(tx, { status: 'PENDING', coolingEnded: false })
      await asMember(tx, 'sales')
      expectBlocked(await attempt(tx, `UPDATE membership SET role = 'ADMIN' WHERE tenant_id = $1 AND user_id = $2`, [A, U.owner]), 'PENDING 时降原所有者')
      expect(await memberRow(tx, A, U.owner)).toEqual({ role: 'OWNER', status: 'ACTIVE' })
    })
  })

  it('非当事方（EDITOR）在冷静期满时也不能改双方角色', async () => {
    await rolledBack(async (tx) => {
      await seedTransfer(tx, { status: 'COOLING_OFF', coolingEnded: true })
      await asMember(tx, 'editor')
      expectBlocked(await attempt(tx, `UPDATE membership SET role = 'ADMIN' WHERE tenant_id = $1 AND user_id = $2`, [A, U.owner]), '编辑降原所有者')
      expectBlocked(await attempt(tx, `UPDATE membership SET role = 'ADMIN' WHERE tenant_id = $1 AND user_id = $2`, [A, U.sales]), '编辑升接手方')
      expect(await memberRow(tx, A, U.owner)).toEqual({ role: 'OWNER', status: 'ACTIVE' })
      expect(await memberRow(tx, A, U.sales)).toEqual({ role: 'SALES', status: 'ACTIVE' })
    })
  })
})

// ---------------------------------------------------------------------
describe.skipIf(!FULL)('FIX-A2-MEMBER-RLS · role_grant 写入要求 member.manage', () => {
  it.each(NON_MANAGERS)('%s 不能给自己授权（42501），也不能撤销别人的授权（行不变）', async (who) => {
    await rolledBack(async (tx) => {
      await asMember(tx, who)
      expectRlsDenied(
        await attempt(tx, `INSERT INTO role_grant (tenant_id, membership_id, permission, granted_by) VALUES ($1, $2, 'member.manage', $3)`, [
          A,
          M[who],
          U[who],
        ]),
        `${who} 给自己授 member.manage`,
      )
      await asMember(tx, who)
      const target = who === 'editor' ? GRANT_SALES : GRANT_EDITOR
      expectBlocked(await attempt(tx, `UPDATE role_grant SET revoked_at = now(), revoked_by = $2 WHERE id = $1`, [target, U[who]]), `${who} 撤销授权`)
      expect(await grantRow(tx, target)).toEqual({ active: true })
      expect(
        (await platformRow(tx, `SELECT count(*)::int AS n FROM role_grant WHERE membership_id = $1 AND permission = 'member.manage'`, [M[who]]))?.n,
      ).toBe(0)
    })
  })

  it.each(MANAGERS)('%s 可以授权与撤销', async (who) => {
    await rolledBack(async (tx) => {
      await asMember(tx, who)
      expectOk(
        await attempt(tx, `INSERT INTO role_grant (tenant_id, membership_id, permission, granted_by) VALUES ($1, $2, 'site.publish', $3)`, [
          A,
          M.viewer,
          U[who],
        ]),
        `${who} 授权`,
      )
      expectOneRow(await attempt(tx, `UPDATE role_grant SET revoked_at = now(), revoked_by = $2 WHERE id = $1`, [GRANT_EDITOR, U[who]]), `${who} 撤销授权`)
      expect(await grantRow(tx, GRANT_EDITOR)).toEqual({ active: false })
    })
  })

  it('跨租户：甲的所有者撤不了乙的授权、也不能往乙插授权', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'owner')
      expectBlocked(await attempt(tx, `UPDATE role_grant SET revoked_at = now(), revoked_by = $2 WHERE id = $1`, [GRANT_B, U.owner]), '撤乙授权')
      expectRlsDenied(
        await attempt(tx, `INSERT INTO role_grant (tenant_id, membership_id, permission, granted_by) VALUES ($1, $2, 'site.publish', $3)`, [B, M.salesB, U.owner]),
        '往乙插授权',
      )
      expect(await grantRow(tx, GRANT_B)).toEqual({ active: true })
    })
  })
})

// ---------------------------------------------------------------------
describe.skipIf(!FULL)('FIX-A2-MEMBER-RLS · member_invite 写入要求 member.manage', () => {
  const insertInvite = (tx: Queryable, tenant: string, email: string, by: string) =>
    attempt(tx, `INSERT INTO member_invite (tenant_id, email, role, token_hash, invited_by) VALUES ($1, $2, 'ADMIN', $3, $4)`, [
      tenant,
      email,
      tokenHash(`new-${email}`),
      by,
    ])

  it.each(NON_MANAGERS)('%s 不能发邀请（42501），也不能撤销邀请（行不变）', async (who) => {
    await rolledBack(async (tx) => {
      await asMember(tx, who)
      expectRlsDenied(await insertInvite(tx, A, `x-${who.toLowerCase()}@example.com`, U[who]), `${who} 发邀请`)
      await asMember(tx, who)
      expectBlocked(await attempt(tx, `UPDATE member_invite SET status = 'REVOKED' WHERE id = $1`, [INV_PENDING]), `${who} 撤销邀请`)
      expect(await inviteStatus(tx, INV_PENDING)).toBe('PENDING')
      expect((await platformRow(tx, `SELECT count(*)::int AS n FROM member_invite WHERE email = $1`, [`x-${who.toLowerCase()}@example.com`]))?.n).toBe(0)
    })
  })

  it.each(MANAGERS)('%s 可以发邀请与撤销邀请', async (who) => {
    await rolledBack(async (tx) => {
      await asMember(tx, who)
      expectOk(await insertInvite(tx, A, 'new-hire@example.com', U[who]), `${who} 发邀请`)
      expectOneRow(await attempt(tx, `UPDATE member_invite SET status = 'REVOKED' WHERE id = $1`, [INV_PENDING]), `${who} 撤销邀请`)
      expect(await inviteStatus(tx, INV_PENDING)).toBe('REVOKED')
    })
  })

  it('系统程序会话可以把已过期的 PENDING 邀请标为 EXPIRED', async () => {
    await rolledBack(async (tx) => {
      await asSystem(tx)
      expect((await tx.query<{ p: boolean }>(`SELECT app_is_program_session() AS p`)).rows[0]?.p, '确认是程序会话').toBe(true)
      expectOneRow(await attempt(tx, `UPDATE member_invite SET status = 'EXPIRED' WHERE id = $1`, [INV_EXPIRED]), '系统标过期')
      expect(await inviteStatus(tx, INV_EXPIRED)).toBe('EXPIRED')
    })
  })

  it('系统程序会话不能把邀请标为 REVOKED 或 ACCEPTED', async () => {
    await rolledBack(async (tx) => {
      await asSystem(tx)
      expectBlocked(await attempt(tx, `UPDATE member_invite SET status = 'REVOKED' WHERE id = $1`, [INV_EXPIRED]), '系统撤销过期邀请')
      await asSystem(tx)
      expectBlocked(await attempt(tx, `UPDATE member_invite SET status = 'REVOKED' WHERE id = $1`, [INV_PENDING]), '系统撤销待接受邀请')
      await asSystem(tx)
      expectBlocked(
        await attempt(tx, `UPDATE member_invite SET status = 'ACCEPTED', accepted_by = $2 WHERE id = $1`, [INV_PENDING, U.newbie]),
        '系统代人接受邀请',
      )
      expect(await inviteStatus(tx, INV_EXPIRED)).toBe('PENDING')
      expect(await inviteStatus(tx, INV_PENDING)).toBe('PENDING')
    })
  })

  it('认证流程（app_auth）按令牌哈希接受邀请不受影响（回归）', async () => {
    await rolledBack(async (tx) => {
      await tx.query('RESET ROLE')
      await tx.query('SET LOCAL ROLE app_auth')
      await tx.query(
        `SELECT set_config('app.tenant_id', '', true), set_config('app.user_id', $1, true), set_config('app.lookup_hash', $2, true)`,
        [U.invitee, tokenHash(ACCEPT_TOKEN).toString('hex')],
      )
      const o = await attempt(tx, `UPDATE member_invite SET status = 'ACCEPTED', accepted_by = $1 WHERE token_hash = $2`, [U.invitee, tokenHash(ACCEPT_TOKEN)])
      expectOneRow(o, 'app_auth 接受邀请')
      expect(await inviteStatus(tx, INV_ACCEPT)).toBe('ACCEPTED')
    })
  })

  it('跨租户：甲的所有者撤不了乙的邀请、也不能往乙发邀请', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'owner')
      expectBlocked(await attempt(tx, `UPDATE member_invite SET status = 'REVOKED' WHERE id = $1`, [INV_B]), '撤乙邀请')
      expectRlsDenied(await insertInvite(tx, B, 'cross@example.com', U.owner), '往乙发邀请')
      expect(await inviteStatus(tx, INV_B)).toBe('PENDING')
    })
  })
})

// ---------------------------------------------------------------------
describe.skipIf(!FULL)('FIX-A2-MEMBER-RLS · support_access_grant 的同意、拒绝、撤销要求 member.manage', () => {
  const approve = (tx: Queryable, who: Who) =>
    attempt(tx, `UPDATE support_access_grant SET status = 'APPROVED', consent_via = 'ADMIN_CONSOLE', decided_by = $2 WHERE id = $1`, [SAG_REQ, U[who]])
  const deny = (tx: Queryable, who: Who) => attempt(tx, `UPDATE support_access_grant SET status = 'DENIED', decided_by = $2 WHERE id = $1`, [SAG_REQ, U[who]])
  const revoke = (tx: Queryable, who: Who) => attempt(tx, `UPDATE support_access_grant SET status = 'REVOKED', ended_by = $2 WHERE id = $1`, [SAG_REQ, U[who]])

  it.each(NON_MANAGERS)('%s 不能同意或拒绝代入申请（仍是 REQUESTED）', async (who) => {
    await rolledBack(async (tx) => {
      await asMember(tx, who)
      expectBlocked(await approve(tx, who), `${who} 同意代入`)
      await asMember(tx, who)
      expectBlocked(await deny(tx, who), `${who} 拒绝代入`)
      expect(await sagStatus(tx, SAG_REQ)).toBe('REQUESTED')
    })
  })

  it.each(NON_MANAGERS)('%s 不能撤销已同意的代入（仍是 APPROVED）', async (who) => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'owner')
      expectOneRow(await approve(tx, 'owner'), '所有者先同意')
      await asMember(tx, who)
      expectBlocked(await revoke(tx, who), `${who} 撤销代入`)
      expect(await sagStatus(tx, SAG_REQ)).toBe('APPROVED')
    })
  })

  it.each(MANAGERS)('%s 可以同意、撤销，也可以拒绝', async (who) => {
    await rolledBack(async (tx) => {
      await asMember(tx, who)
      expectOneRow(await approve(tx, who), `${who} 同意`)
      expect(await sagStatus(tx, SAG_REQ)).toBe('APPROVED')
      await asMember(tx, who)
      expectOneRow(await revoke(tx, who), `${who} 撤销`)
      expect(await sagStatus(tx, SAG_REQ)).toBe('REVOKED')
    })
    await rolledBack(async (tx) => {
      await asMember(tx, who)
      expectOneRow(await deny(tx, who), `${who} 拒绝`)
      expect(await sagStatus(tx, SAG_REQ)).toBe('DENIED')
    })
  })

  it('跨租户：乙的所有者不能同意甲的代入申请', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'ownerB', B)
      expectBlocked(await approve(tx, 'ownerB'), '乙同意甲的代入')
      expect(await sagStatus(tx, SAG_REQ)).toBe('REQUESTED')
    })
  })
})

// ---------------------------------------------------------------------
describe.skipIf(!FULL)('FIX-A2-MEMBER-RLS · ownership_transfer 完成只能由双方，取消由双方或 member.manage', () => {
  const complete = (tx: Queryable) => attempt(tx, `UPDATE ownership_transfer SET status = 'COMPLETED' WHERE id = $1`, [OT])
  const cancel = (tx: Queryable, who: Who) => attempt(tx, `UPDATE ownership_transfer SET status = 'CANCELLED', cancelled_by = $2 WHERE id = $1`, [OT, U[who]])

  it.each(['owner', 'sales'] as const)('转让一方（%s）可以在冷静期满后标完成', async (who) => {
    await rolledBack(async (tx) => {
      await seedTransfer(tx, { status: 'COOLING_OFF', coolingEnded: true })
      await asMember(tx, who)
      expectOneRow(await complete(tx), `${who} 标完成`)
      expect(await otStatus(tx, OT)).toBe('COMPLETED')
    })
  })

  it.each(['admin', 'editor', 'viewer'] as const)('非当事方（%s，含 ADMIN）不能标完成', async (who) => {
    await rolledBack(async (tx) => {
      await seedTransfer(tx, { status: 'COOLING_OFF', coolingEnded: true })
      await asMember(tx, who)
      expectBlocked(await complete(tx), `${who} 标完成`)
      expect(await otStatus(tx, OT)).toBe('COOLING_OFF')
    })
  })

  it.each(['owner', 'sales', 'admin'] as const)('%s（当事方或有 member.manage）可以取消', async (who) => {
    await rolledBack(async (tx) => {
      await seedTransfer(tx, { status: 'COOLING_OFF', coolingEnded: false })
      await asMember(tx, who)
      expectOneRow(await cancel(tx, who), `${who} 取消`)
      expect(await otStatus(tx, OT)).toBe('CANCELLED')
    })
  })

  it('ADMIN 作为非当事方也能取消 PENDING 的转让', async () => {
    await rolledBack(async (tx) => {
      await seedTransfer(tx, { status: 'PENDING', coolingEnded: false })
      await asMember(tx, 'admin')
      expectOneRow(await cancel(tx, 'admin'), 'ADMIN 取消 PENDING')
      expect(await otStatus(tx, OT)).toBe('CANCELLED')
    })
  })

  it.each(['editor', 'finance', 'viewer', 'suspAdmin'] as const)('非当事方 %s 不能取消', async (who) => {
    await rolledBack(async (tx) => {
      await seedTransfer(tx, { status: 'COOLING_OFF', coolingEnded: false })
      await asMember(tx, who)
      expectBlocked(await cancel(tx, who), `${who} 取消`)
      expect(await otStatus(tx, OT)).toBe('COOLING_OFF')
    })
  })

  it('跨租户：乙的所有者不能取消甲的转让', async () => {
    await rolledBack(async (tx) => {
      await seedTransfer(tx, { status: 'COOLING_OFF', coolingEnded: false })
      await asMember(tx, 'ownerB', B)
      expectBlocked(await cancel(tx, 'ownerB'), '乙取消甲的转让')
      expect(await otStatus(tx, OT)).toBe('COOLING_OFF')
    })
  })
})

// ---------------------------------------------------------------------
describe.skipIf(!FULL)('FIX-A2-MEMBER-RLS · notification_pref 租户级默认行的删除要求 member.manage', () => {
  it.each(NON_MANAGERS)('%s 删不掉租户级默认行（行仍在）', async (who) => {
    await rolledBack(async (tx) => {
      await asMember(tx, who)
      expectBlocked(await attempt(tx, `DELETE FROM notification_pref WHERE id = $1`, [NP_TENANT]), `${who} 删租户默认行`)
      expect(await npExists(tx, NP_TENANT)).toBe(true)
    })
  })

  it.each(MANAGERS)('%s 可以删租户级默认行', async (who) => {
    await rolledBack(async (tx) => {
      await asMember(tx, who)
      expectOneRow(await attempt(tx, `DELETE FROM notification_pref WHERE id = $1`, [NP_TENANT]), `${who} 删租户默认行`)
      expect(await npExists(tx, NP_TENANT)).toBe(false)
    })
  })

  it('成员能删自己的那行，删不了别人的', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'sales')
      expectBlocked(await attempt(tx, `DELETE FROM notification_pref WHERE id = $1`, [NP_EDITOR]), '业务删编辑的偏好')
      expectOneRow(await attempt(tx, `DELETE FROM notification_pref WHERE id = $1`, [NP_SALES]), '业务删自己的偏好')
      expect(await npExists(tx, NP_EDITOR)).toBe(true)
      expect(await npExists(tx, NP_SALES)).toBe(false)
    })
  })

  it('管理员也删不了别人的个人行', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'admin')
      expectBlocked(await attempt(tx, `DELETE FROM notification_pref WHERE id = $1`, [NP_SALES]), '管理员删业务的偏好')
      expect(await npExists(tx, NP_SALES)).toBe(true)
    })
  })

  it('跨租户：乙的所有者删不了甲的租户级默认行', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'ownerB', B)
      expectBlocked(await attempt(tx, `DELETE FROM notification_pref WHERE id = $1`, [NP_TENANT]), '乙删甲默认行')
      expect(await npExists(tx, NP_TENANT)).toBe(true)
    })
  })
})
