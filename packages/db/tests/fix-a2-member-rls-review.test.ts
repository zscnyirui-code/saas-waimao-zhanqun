// FIX-A2-MEMBER-RLS 安全审查补充验收：所有者 / 管理员这一档的规则、所有权转让交换的边界、notification_pref 租户级默认行的改写，
// 都要落在数据库层（app_user 直接写库也拦得住），不能只靠应用层。
//
// 期望值来自审查结论与任务规格（不取自实现）：
//   1. 管理员（ADMIN，有 member.manage）不能：把所有者改成任何角色；删除所有者；改另一位管理员的角色或停用他；删除另一位管理员；
//      把人改成或新增为 ADMIN、FINANCE。被拒的判定：42501 或影响 0 行，且以 app_platform 读回行不变。
//      所有者可以做这些（删除所有者除外）。管理员仍可在 EDITOR / SALES / VIEWER 之间改人、停用他们。
//   2. 任何 app_user（包括所有者本人）都不能删除所有者行，也不能新增 OWNER 行。所有者不能不经转让把自己降级或把别人升为所有者
//      （即使先降了自己）。
//   3. 转让交换只能“原所有者 → ADMIN”“接手方 → OWNER”，只改角色：同时停用、改 user_id 都被拒。交换完成后（转让仍是 COOLING_OFF），
//      原所有者（此时 ADMIN，或被新所有者降成 VIEWER）不能把新所有者改回 ADMIN、不能把自己改回 OWNER。
//   4. notification_pref：没有 member.manage 的成员不能 UPDATE 租户级默认行（user_id 为空）——包括把 user_id 改成自己——随后也就删不掉；
//      行内容不变。有 member.manage 的能改。个人行仍只能本人改。
//   5. 正常路径：所有者改管理员角色、停用管理员、删管理员成功；所有权转让完整流程成功。
//
// 做法同 fix-a2-member-rls.test.ts（夹具复制而来，不 import）：库所有者以 app_platform 造数；每条探测在最后回滚的事务里，
// 以 SET LOCAL ROLE app_user 加 set_config 模拟成员会话直接写库。冷静期已满的转让在回滚事务内临时停用 ownership_transfer_guard 造出。
// 唯一所有者索引（membership_one_owner）会让部分“升成 OWNER”的探测先报 23505：这类探测只断言“被拒且行不变”，
// 另配一条在没有所有者冲突的状态下（无所有者的租户丙、或交换进行到一半）严格断言 42501 的用例。
// 只在 PGlite 上跑，未在真实 PostgreSQL 上验证。
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Queryable } from '../src/driver.ts'
import { createTestDb, type TestDb, testRange } from '../src/testing.ts'

const FULL = testRange() === null

const A = 'fa290000-0000-4000-8000-00000000000a'
const B = 'fa290000-0000-4000-8000-00000000000b'
const C = 'fa290000-0000-4000-8000-00000000000c' // 没有所有者的租户（只有一位管理员）
const U = {
  owner: 'fa290000-1111-4000-8000-000000000001',
  admin: 'fa290000-1111-4000-8000-000000000002',
  admin2: 'fa290000-1111-4000-8000-000000000003', // 另一位在任管理员
  editor: 'fa290000-1111-4000-8000-000000000004',
  sales: 'fa290000-1111-4000-8000-000000000005',
  finance: 'fa290000-1111-4000-8000-000000000006',
  viewer: 'fa290000-1111-4000-8000-000000000007',
  newbie: 'fa290000-1111-4000-8000-000000000008', // 还不是成员
  newbie2: 'fa290000-1111-4000-8000-000000000009', // 还不是成员
  ownerB: 'fa290000-1111-4000-8000-0000000000b1',
  salesB: 'fa290000-1111-4000-8000-0000000000b2',
  adminC: 'fa290000-1111-4000-8000-0000000000c1',
}
type Who = keyof typeof U
const M = {
  owner: 'fa290000-2222-4000-8000-000000000001',
  admin: 'fa290000-2222-4000-8000-000000000002',
  admin2: 'fa290000-2222-4000-8000-000000000003',
  editor: 'fa290000-2222-4000-8000-000000000004',
  sales: 'fa290000-2222-4000-8000-000000000005',
  finance: 'fa290000-2222-4000-8000-000000000006',
  viewer: 'fa290000-2222-4000-8000-000000000007',
  ownerB: 'fa290000-2222-4000-8000-0000000000b1',
  salesB: 'fa290000-2222-4000-8000-0000000000b2',
  adminC: 'fa290000-2222-4000-8000-0000000000c1',
}
const NON_MANAGERS = ['editor', 'sales', 'finance', 'viewer'] as const

const NP_TENANT = 'fa290000-6666-4000-8000-000000000001'
const NP_SALES = 'fa290000-6666-4000-8000-000000000002'
const NP_EDITOR = 'fa290000-6666-4000-8000-000000000003'
const OT = 'fa290000-7777-4000-8000-000000000001'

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
  const name = `a2r_${++sp}`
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
/** 以平台身份直接改库（模拟某一步已经发生），改完复位 */
async function platformExec(tx: Queryable, sql: string, params: unknown[] = []): Promise<void> {
  await asPlatform(tx)
  await tx.query(sql, params)
  await tx.query('RESET ROLE')
}
const memberRow = (tx: Queryable, tenant: string, user: string) =>
  platformRow(tx, `SELECT role, status FROM membership WHERE tenant_id = $1 AND user_id = $2`, [tenant, user])
const memberById = (tx: Queryable, id: string) => platformRow(tx, `SELECT user_id::text AS user_id, role, status FROM membership WHERE id = $1`, [id])
const otStatus = async (tx: Queryable, id: string) => (await platformRow(tx, `SELECT status FROM ownership_transfer WHERE id = $1`, [id]))?.status
const npRow = (tx: Queryable, id: string) =>
  platformRow(tx, `SELECT user_id::text AS user_id, event_type, digest, inquiry_escalate_minutes AS esc FROM notification_pref WHERE id = $1`, [id])
const ownerCount = async (tx: Queryable, tenant: string) =>
  (await platformRow(tx, `SELECT count(*)::int AS n FROM membership WHERE tenant_id = $1 AND role = 'OWNER'`, [tenant]))?.n

function expectRlsDenied(o: Outcome, what: string): void {
  expect(o.ok, `${what}：应当被拒，实际执行成功`).toBe(false)
  if (!o.ok) expect(`${o.code} ${o.message}`, what).toMatch(/^42501 /)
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
/** 被拒即可（唯一所有者索引等原有约束可能先报错）：报任何错或影响 0 行；调用方另外读回确认行未变 */
function expectRejected(o: Outcome, what: string): void {
  if (o.ok) expect(o.rowCount, `${what}：应当被拒，实际影响 ${o.rowCount} 行`).toBe(0)
}

/** 造一件转让（回滚事务内）：临时停用守卫触发器，以 app_platform 直接写入冷静期已满的 COOLING_OFF */
async function seedCoolingEnded(tx: Queryable, from: Who = 'owner', to: Who = 'sales'): Promise<void> {
  await tx.query('RESET ROLE')
  await tx.query('ALTER TABLE ownership_transfer DISABLE TRIGGER ownership_transfer_guard')
  await asPlatform(tx)
  await tx.query(
    `INSERT INTO ownership_transfer (id, tenant_id, kind, from_user_id, to_user_id, status, from_confirmed_at, to_confirmed_at,
                                     cooling_off_started_at, cooling_off_until)
     VALUES ($1, $2, 'TRANSFER', $3, $4, 'COOLING_OFF', now() - interval '31 hours', now() - interval '30 hours',
             now() - interval '30 hours', now() - interval '6 hours')`,
    [OT, A, U[from], U[to]],
  )
  await tx.query('RESET ROLE')
  await tx.query('ALTER TABLE ownership_transfer ENABLE TRIGGER ownership_transfer_guard')
}
/** 转让交换已完成（原所有者 → ADMIN、接手方 → OWNER），转让仍是 COOLING_OFF：由平台直接改出这个状态 */
async function seedSwapDone(tx: Queryable): Promise<void> {
  await seedCoolingEnded(tx)
  await platformExec(tx, `UPDATE membership SET role = 'ADMIN' WHERE id = $1`, [M.owner])
  await platformExec(tx, `UPDATE membership SET role = 'OWNER' WHERE id = $1`, [M.sales])
}

beforeAll(async () => {
  t = await createTestDb()
  if (!FULL) return
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
         ($1, 'fix-a2r-a', 'A2R A Co', '审查甲', 'VN', 'lighting', '1.0'),
         ($2, 'fix-a2r-b', 'A2R B Co', '审查乙', 'MY', 'lighting', '1.0'),
         ($3, 'fix-a2r-c', 'A2R C Co', '审查丙', 'SG', 'lighting', '1.0')`,
      [A, B, C],
    )
    for (const [k, id] of Object.entries(U)) {
      await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)`, [id, `a2r-${k.toLowerCase()}@example.com`, `a2r ${k}`])
    }
    const rows: [string, string, Who, string][] = [
      [M.owner, A, 'owner', 'OWNER'],
      [M.admin, A, 'admin', 'ADMIN'],
      [M.admin2, A, 'admin2', 'ADMIN'],
      [M.editor, A, 'editor', 'EDITOR'],
      [M.sales, A, 'sales', 'SALES'],
      [M.finance, A, 'finance', 'FINANCE'],
      [M.viewer, A, 'viewer', 'VIEWER'],
      [M.ownerB, B, 'ownerB', 'OWNER'],
      [M.salesB, B, 'salesB', 'SALES'],
      [M.adminC, C, 'adminC', 'ADMIN'],
    ]
    for (const [id, tenant, who, role] of rows) {
      await tx.query(`INSERT INTO membership (id, tenant_id, user_id, role) VALUES ($1, $2, $3, $4)`, [id, tenant, U[who], role])
    }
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

const OWNER_ROW = { role: 'OWNER', status: 'ACTIVE' }
const ADMIN_ROW = { role: 'ADMIN', status: 'ACTIVE' }

// ---------------------------------------------------------------------
describe.skipIf(!FULL)('审查补充 · 管理员动不了所有者和其他管理员，也不能任命管理员、财务', () => {
  it.each(['ADMIN', 'EDITOR', 'SALES', 'FINANCE', 'VIEWER'])('管理员不能把所有者改成 %s：42501 或 0 行，所有者行不变', async (role) => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'admin')
      expectBlocked(await attempt(tx, `UPDATE membership SET role = $2 WHERE id = $1`, [M.owner, role]), `管理员把所有者改成 ${role}`)
      expect(await memberRow(tx, A, U.owner)).toEqual(OWNER_ROW)
    })
  })

  it('管理员不能删除所有者：行仍在', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'admin')
      expectBlocked(await attempt(tx, `DELETE FROM membership WHERE id = $1`, [M.owner]), '管理员删所有者')
      expect(await memberRow(tx, A, U.owner)).toEqual(OWNER_ROW)
    })
  })

  it.each(['EDITOR', 'SALES', 'FINANCE', 'VIEWER'])('管理员不能把另一位管理员改成 %s：行不变', async (role) => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'admin')
      expectBlocked(await attempt(tx, `UPDATE membership SET role = $2 WHERE id = $1`, [M.admin2, role]), `管理员把另一位管理员改成 ${role}`)
      expect(await memberRow(tx, A, U.admin2)).toEqual(ADMIN_ROW)
    })
  })

  it('管理员不能停用另一位管理员：行不变', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'admin')
      expectBlocked(await attempt(tx, `UPDATE membership SET status = 'SUSPENDED', suspended_at = now() WHERE id = $1`, [M.admin2]), '管理员停用另一位管理员')
      expect(await memberRow(tx, A, U.admin2)).toEqual(ADMIN_ROW)
    })
  })

  it('管理员不能删除另一位管理员：行仍在', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'admin')
      expectBlocked(await attempt(tx, `DELETE FROM membership WHERE id = $1`, [M.admin2]), '管理员删另一位管理员')
      expect(await memberRow(tx, A, U.admin2)).toEqual(ADMIN_ROW)
    })
  })

  it.each(['ADMIN', 'FINANCE'])('管理员不能把编辑、业务、只读改成 %s：行不变', async (role) => {
    await rolledBack(async (tx) => {
      for (const who of ['editor', 'sales', 'viewer'] as const) {
        await asMember(tx, 'admin')
        expectBlocked(await attempt(tx, `UPDATE membership SET role = $2 WHERE id = $1`, [M[who], role]), `管理员把 ${who} 改成 ${role}`)
      }
      expect(await memberRow(tx, A, U.editor)).toEqual({ role: 'EDITOR', status: 'ACTIVE' })
      expect(await memberRow(tx, A, U.sales)).toEqual({ role: 'SALES', status: 'ACTIVE' })
      expect(await memberRow(tx, A, U.viewer)).toEqual({ role: 'VIEWER', status: 'ACTIVE' })
    })
  })

  it.each(['ADMIN', 'FINANCE'])('管理员不能新增 %s 成员：42501，库里没有这一行', async (role) => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'admin')
      expectRlsDenied(await attempt(tx, `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, $3)`, [A, U.newbie, role]), `管理员新增 ${role}`)
      expect(await memberRow(tx, A, U.newbie)).toBeUndefined()
    })
  })

  it('所有者可以：把编辑升为管理员、把业务改成财务、新增管理员和财务、把另一位管理员降级', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'owner')
      expectOneRow(await attempt(tx, `UPDATE membership SET role = 'ADMIN' WHERE id = $1`, [M.editor]), '所有者升编辑为管理员')
      expectOneRow(await attempt(tx, `UPDATE membership SET role = 'FINANCE' WHERE id = $1`, [M.sales]), '所有者改业务为财务')
      expectOk(await attempt(tx, `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'ADMIN')`, [A, U.newbie]), '所有者新增管理员')
      expectOk(await attempt(tx, `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'FINANCE')`, [A, U.newbie2]), '所有者新增财务')
      expectOneRow(await attempt(tx, `UPDATE membership SET role = 'VIEWER' WHERE id = $1`, [M.admin2]), '所有者把管理员降为只读')
      expect(await memberRow(tx, A, U.editor)).toEqual(ADMIN_ROW)
      expect(await memberRow(tx, A, U.sales)).toEqual({ role: 'FINANCE', status: 'ACTIVE' })
      expect(await memberRow(tx, A, U.newbie)).toEqual(ADMIN_ROW)
      expect(await memberRow(tx, A, U.newbie2)).toEqual({ role: 'FINANCE', status: 'ACTIVE' })
      expect(await memberRow(tx, A, U.admin2)).toEqual({ role: 'VIEWER', status: 'ACTIVE' })
    })
  })

  it('管理员仍可在编辑、业务、只读之间改人、新增这几类成员，并停用他们', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'admin')
      expectOneRow(await attempt(tx, `UPDATE membership SET role = 'SALES' WHERE id = $1`, [M.editor]), '编辑改业务')
      expectOneRow(await attempt(tx, `UPDATE membership SET role = 'VIEWER' WHERE id = $1`, [M.sales]), '业务改只读')
      expectOneRow(await attempt(tx, `UPDATE membership SET role = 'EDITOR' WHERE id = $1`, [M.viewer]), '只读改编辑')
      expectOk(await attempt(tx, `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'EDITOR')`, [A, U.newbie]), '新增编辑')
      expectOneRow(await attempt(tx, `UPDATE membership SET status = 'SUSPENDED', suspended_at = now() WHERE id = $1`, [M.sales]), '停用（原业务）')
      expect(await memberRow(tx, A, U.editor)).toEqual({ role: 'SALES', status: 'ACTIVE' })
      expect(await memberRow(tx, A, U.sales)).toEqual({ role: 'VIEWER', status: 'SUSPENDED' })
      expect(await memberRow(tx, A, U.viewer)).toEqual({ role: 'EDITOR', status: 'ACTIVE' })
      expect(await memberRow(tx, A, U.newbie)).toEqual({ role: 'EDITOR', status: 'ACTIVE' })
    })
  })
})

// ---------------------------------------------------------------------
describe.skipIf(!FULL)('审查补充 · 所有者行只能经转让变更', () => {
  it.each(['owner', 'admin', 'editor'] as const)('%s 不能删除所有者行（含所有者本人删自己）', async (who) => {
    await rolledBack(async (tx) => {
      await asMember(tx, who)
      expectBlocked(await attempt(tx, `DELETE FROM membership WHERE id = $1`, [M.owner]), `${who} 删所有者行`)
      expect(await memberRow(tx, A, U.owner)).toEqual(OWNER_ROW)
    })
  })

  it('所有者不能新增 OWNER 行（被拒，库里没有这一行，仍只有一位所有者）', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'owner')
      const o = await attempt(tx, `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')`, [A, U.newbie])
      expect(o.ok, '所有者新增 OWNER 行').toBe(false)
      expect(await memberRow(tx, A, U.newbie)).toBeUndefined()
      expect(await ownerCount(tx, A)).toBe(1)
    })
  })

  it('没有所有者的租户里，管理员也不能新增 OWNER 行，也不能把自己改成 OWNER：42501', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'adminC', C)
      expectRlsDenied(await attempt(tx, `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')`, [C, U.newbie]), '丙的管理员新增 OWNER')
      await asMember(tx, 'adminC', C)
      expectBlocked(await attempt(tx, `UPDATE membership SET role = 'OWNER' WHERE id = $1`, [M.adminC]), '丙的管理员自升 OWNER')
      expect(await memberRow(tx, C, U.newbie)).toBeUndefined()
      expect(await memberRow(tx, C, U.adminC)).toEqual(ADMIN_ROW)
      expect(await ownerCount(tx, C)).toBe(0)
    })
  })

  it.each(['ADMIN', 'VIEWER', 'FINANCE'])('所有者不能不经转让把自己降成 %s：行不变', async (role) => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'owner')
      expectBlocked(await attempt(tx, `UPDATE membership SET role = $2 WHERE id = $1`, [M.owner, role]), `所有者自降 ${role}`)
      expect(await memberRow(tx, A, U.owner)).toEqual(OWNER_ROW)
    })
  })

  it('所有者不能把别人升为所有者（被拒，行不变）', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'owner')
      expectRejected(await attempt(tx, `UPDATE membership SET role = 'OWNER' WHERE id = $1`, [M.admin]), '所有者把管理员升为 OWNER')
      expect(await memberRow(tx, A, U.admin)).toEqual(ADMIN_ROW)
      expect(await memberRow(tx, A, U.owner)).toEqual(OWNER_ROW)
    })
  })

  it('所有者在一条语句里“先降自己、再升别人”：42501，两行都不变', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'owner')
      const o = await attempt(tx, `UPDATE membership SET role = CASE WHEN id = $1 THEN 'ADMIN' ELSE 'OWNER' END WHERE id IN ($1, $2)`, [M.owner, M.editor])
      expectRejected(o, '所有者一条语句交换自己和编辑') // 行的处理顺序不定，唯一所有者索引可能先报 23505
      expect(await memberRow(tx, A, U.owner)).toEqual(OWNER_ROW)
      expect(await memberRow(tx, A, U.editor)).toEqual({ role: 'EDITOR', status: 'ACTIVE' })
    })
  })

  it('即使所有者已经被降成管理员（租户暂无所有者），他也不能把别人或自己升为所有者：42501', async () => {
    await rolledBack(async (tx) => {
      await platformExec(tx, `UPDATE membership SET role = 'ADMIN' WHERE id = $1`, [M.owner])
      await asMember(tx, 'owner')
      expectBlocked(await attempt(tx, `UPDATE membership SET role = 'OWNER' WHERE id = $1`, [M.editor]), '原所有者把编辑升为 OWNER')
      await asMember(tx, 'owner')
      expectBlocked(await attempt(tx, `UPDATE membership SET role = 'OWNER' WHERE id = $1`, [M.owner]), '原所有者把自己升回 OWNER')
      expect(await memberRow(tx, A, U.editor)).toEqual({ role: 'EDITOR', status: 'ACTIVE' })
      expect(await memberRow(tx, A, U.owner)).toEqual(ADMIN_ROW)
      expect(await ownerCount(tx, A)).toBe(0)
    })
  })
})

// ---------------------------------------------------------------------
describe.skipIf(!FULL)('审查补充 · 转让交换只改角色、只能单向', () => {
  it('冷静期满后接手方把原所有者改为 ADMIN 同时停用：被拒，原所有者行不变', async () => {
    await rolledBack(async (tx) => {
      await seedCoolingEnded(tx)
      await asMember(tx, 'sales')
      expectBlocked(
        await attempt(tx, `UPDATE membership SET role = 'ADMIN', status = 'SUSPENDED', suspended_at = now() WHERE id = $1`, [M.owner]),
        '降级同时停用原所有者',
      )
      expect(await memberRow(tx, A, U.owner)).toEqual(OWNER_ROW)
    })
  })

  it('冷静期满后接手方把原所有者行改为 ADMIN 并改 user_id：被拒，行不变', async () => {
    await rolledBack(async (tx) => {
      await seedCoolingEnded(tx)
      await asMember(tx, 'sales')
      expectBlocked(await attempt(tx, `UPDATE membership SET role = 'ADMIN', user_id = $2 WHERE id = $1`, [M.owner, U.newbie]), '交换时改 user_id')
      expect(await memberById(tx, M.owner)).toEqual({ user_id: U.owner, ...OWNER_ROW })
      expect(await memberRow(tx, A, U.newbie)).toBeUndefined()
    })
  })

  it('原所有者已降为 ADMIN 后，接手方升 OWNER 时改 user_id：被拒，行不变', async () => {
    await rolledBack(async (tx) => {
      await seedCoolingEnded(tx)
      await platformExec(tx, `UPDATE membership SET role = 'ADMIN' WHERE id = $1`, [M.owner])
      await asMember(tx, 'sales')
      expectBlocked(await attempt(tx, `UPDATE membership SET role = 'OWNER', user_id = $2 WHERE id = $1`, [M.sales, U.newbie]), '升 OWNER 时改 user_id')
      expect(await memberById(tx, M.sales)).toEqual({ user_id: U.sales, role: 'SALES', status: 'ACTIVE' })
      expect(await ownerCount(tx, A)).toBe(0)
    })
  })

  it('交换进行到一半（原所有者已是 ADMIN、接手方未升）：原所有者不能把自己改回 OWNER，也不能另立所有者：42501', async () => {
    await rolledBack(async (tx) => {
      await seedCoolingEnded(tx)
      await asMember(tx, 'sales')
      expectOneRow(await attempt(tx, `UPDATE membership SET role = 'ADMIN' WHERE id = $1`, [M.owner]), '接手方把原所有者降为 ADMIN')
      await asMember(tx, 'owner')
      expectBlocked(await attempt(tx, `UPDATE membership SET role = 'OWNER' WHERE id = $1`, [M.owner]), '原所有者自升回 OWNER')
      await asMember(tx, 'owner')
      expectBlocked(await attempt(tx, `UPDATE membership SET role = 'OWNER' WHERE id = $1`, [M.editor]), '原所有者另立编辑为 OWNER')
      expect(await memberRow(tx, A, U.owner)).toEqual(ADMIN_ROW)
      expect(await memberRow(tx, A, U.editor)).toEqual({ role: 'EDITOR', status: 'ACTIVE' })
      expect(await ownerCount(tx, A)).toBe(0)
    })
  })

  it('交换完成后（转让仍 COOLING_OFF）：原所有者（ADMIN）不能把新所有者改回 ADMIN（42501 或 0 行），也不能把自己改回 OWNER', async () => {
    await rolledBack(async (tx) => {
      await seedSwapDone(tx)
      await asMember(tx, 'owner')
      expectBlocked(await attempt(tx, `UPDATE membership SET role = 'ADMIN' WHERE id = $1`, [M.sales]), '原所有者把新所有者改回 ADMIN')
      await asMember(tx, 'owner')
      expectRejected(await attempt(tx, `UPDATE membership SET role = 'OWNER' WHERE id = $1`, [M.owner]), '原所有者把自己改回 OWNER')
      await asMember(tx, 'owner')
      // 行的处理顺序不定，唯一所有者索引可能先报 23505：只要求被拒
      expectRejected(
        await attempt(tx, `UPDATE membership SET role = CASE WHEN id = $1 THEN 'ADMIN' ELSE 'OWNER' END WHERE id IN ($1, $2)`, [M.sales, M.owner]),
        '原所有者一条语句换回',
      )
      expect(await memberRow(tx, A, U.sales)).toEqual(OWNER_ROW)
      expect(await memberRow(tx, A, U.owner)).toEqual(ADMIN_ROW)
      expect(await otStatus(tx, OT)).toBe('COOLING_OFF')
    })
  })

  it('交换完成后新所有者把原所有者降为 VIEWER：原所有者不能把新所有者改回 ADMIN、不能把自己改回 OWNER', async () => {
    await rolledBack(async (tx) => {
      await seedSwapDone(tx)
      await asMember(tx, 'sales')
      expectOneRow(await attempt(tx, `UPDATE membership SET role = 'VIEWER' WHERE id = $1`, [M.owner]), '新所有者把原所有者降为 VIEWER')
      await asMember(tx, 'owner')
      expectBlocked(await attempt(tx, `UPDATE membership SET role = 'ADMIN' WHERE id = $1`, [M.sales]), '原所有者（VIEWER）把新所有者改回 ADMIN')
      await asMember(tx, 'owner')
      expectRejected(await attempt(tx, `UPDATE membership SET role = 'OWNER' WHERE id = $1`, [M.owner]), '原所有者（VIEWER）把自己改回 OWNER')
      await asMember(tx, 'owner')
      expectBlocked(await attempt(tx, `UPDATE membership SET role = 'ADMIN' WHERE id = $1`, [M.owner]), '原所有者（VIEWER）把自己改回 ADMIN')
      expect(await memberRow(tx, A, U.sales)).toEqual(OWNER_ROW)
      expect(await memberRow(tx, A, U.owner)).toEqual({ role: 'VIEWER', status: 'ACTIVE' })
    })
  })
})

// ---------------------------------------------------------------------
describe.skipIf(!FULL)('审查补充 · notification_pref 租户级默认行的改写要求 member.manage', () => {
  const TENANT_NP = { user_id: null, event_type: '*', digest: null, esc: 30 }

  it.each(NON_MANAGERS)('%s 不能改租户级默认行、不能把它的 user_id 改成自己，随后也删不掉；行内容不变', async (who) => {
    await rolledBack(async (tx) => {
      await asMember(tx, who)
      expectBlocked(await attempt(tx, `UPDATE notification_pref SET inquiry_escalate_minutes = 99 WHERE id = $1`, [NP_TENANT]), `${who} 改租户默认行`)
      await asMember(tx, who)
      expectBlocked(
        await attempt(
          tx,
          `UPDATE notification_pref SET user_id = $2, event_type = 'inquiry.created', inquiry_escalate_minutes = NULL, digest = true WHERE id = $1`,
          [NP_TENANT, U[who]],
        ),
        `${who} 把租户默认行据为己有`,
      )
      await asMember(tx, who)
      expectBlocked(await attempt(tx, `DELETE FROM notification_pref WHERE id = $1`, [NP_TENANT]), `${who} 删租户默认行`)
      expect(await npRow(tx, NP_TENANT)).toEqual(TENANT_NP)
    })
  })

  it.each(['owner', 'admin'] as const)('%s（有 member.manage）能改租户级默认行', async (who) => {
    await rolledBack(async (tx) => {
      await asMember(tx, who)
      expectOneRow(await attempt(tx, `UPDATE notification_pref SET inquiry_escalate_minutes = 45 WHERE id = $1`, [NP_TENANT]), `${who} 改租户默认行`)
      expect(await npRow(tx, NP_TENANT)).toEqual({ ...TENANT_NP, esc: 45 })
    })
  })

  it('个人行只能本人改：业务能改自己的，改不了编辑的；所有者、管理员也改不了业务的', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'sales')
      expectOneRow(await attempt(tx, `UPDATE notification_pref SET digest = false WHERE id = $1`, [NP_SALES]), '业务改自己的偏好')
      expectBlocked(await attempt(tx, `UPDATE notification_pref SET digest = false WHERE id = $1`, [NP_EDITOR]), '业务改编辑的偏好')
      for (const who of ['owner', 'admin'] as const) {
        await asMember(tx, who)
        expectBlocked(await attempt(tx, `UPDATE notification_pref SET digest = true WHERE id = $1`, [NP_SALES]), `${who} 改业务的偏好`)
      }
      expect(await npRow(tx, NP_SALES)).toEqual({ user_id: U.sales, event_type: '*', digest: false, esc: null })
      expect(await npRow(tx, NP_EDITOR)).toEqual({ user_id: U.editor, event_type: '*', digest: true, esc: null })
    })
  })
})

// ---------------------------------------------------------------------
describe.skipIf(!FULL)('审查补充 · 应用的正常路径不受影响', () => {
  it('所有者改管理员角色、停用管理员、删除管理员都成功', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'owner')
      expectOneRow(await attempt(tx, `UPDATE membership SET role = 'EDITOR' WHERE id = $1`, [M.admin]), '所有者把管理员改为编辑')
      expectOneRow(await attempt(tx, `UPDATE membership SET status = 'SUSPENDED', suspended_at = now() WHERE id = $1`, [M.admin2]), '所有者停用管理员')
      expect(await memberRow(tx, A, U.admin)).toEqual({ role: 'EDITOR', status: 'ACTIVE' })
      expect(await memberRow(tx, A, U.admin2)).toEqual({ role: 'ADMIN', status: 'SUSPENDED' })
      await asMember(tx, 'owner')
      expectOneRow(await attempt(tx, `DELETE FROM membership WHERE id = $1`, [M.admin2]), '所有者删除（已停用的）管理员')
      expect(await memberRow(tx, A, U.admin2)).toBeUndefined()
    })
    await rolledBack(async (tx) => {
      await asMember(tx, 'owner')
      expectOneRow(await attempt(tx, `DELETE FROM membership WHERE id = $1`, [M.admin]), '所有者删除在任管理员')
      expect(await memberRow(tx, A, U.admin)).toBeUndefined()
    })
  })

  it.each(['sales', 'admin'] as const)('所有权转让完整流程（接手方 %s）：先降原所有者为 ADMIN、再升自己为 OWNER、再标 COMPLETED', async (to) => {
    await rolledBack(async (tx) => {
      await seedCoolingEnded(tx, 'owner', to)
      await asMember(tx, to)
      expectOneRow(await attempt(tx, `UPDATE membership SET role = 'ADMIN' WHERE tenant_id = $1 AND user_id = $2`, [A, U.owner]), '原所有者降为 ADMIN')
      expectOneRow(await attempt(tx, `UPDATE membership SET role = 'OWNER' WHERE tenant_id = $1 AND user_id = $2`, [A, U[to]]), '接手方升为 OWNER')
      expectOneRow(await attempt(tx, `UPDATE ownership_transfer SET status = 'COMPLETED' WHERE id = $1`, [OT]), '标转让完成')
      expect(await memberRow(tx, A, U.owner)).toEqual(ADMIN_ROW)
      expect(await memberRow(tx, A, U[to])).toEqual(OWNER_ROW)
      expect(await otStatus(tx, OT)).toBe('COMPLETED')
      expect(await ownerCount(tx, A)).toBe(1)
    })
  })
})
