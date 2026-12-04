// 第二轮安全复审 · 数据库层回归（成员行身份列、所有者提交时核对、取消人、版本快照、自主度、断开级联、充值、买家程序会话）。
//
// 期望值来自复审结论与权限矩阵（packages/core/src/authz.ts），不取自实现：
//   product.manage：OWNER W、ADMIN W、EDITOR W、SALES R、FINANCE -、VIEWER R
//   wallet.manage ：OWNER W、ADMIN R、EDITOR -、SALES -、FINANCE W、VIEWER -
//   autopilot.grant：OWNER W、ADMIN W，其余无
//
//   C-1 app_user 不能改 membership 的 id、tenant_id、user_id、created_at（42501，行不变）。管理员用一条 CTE 语句
//       “删掉自己 + 把所有者行的 user_id 改成自己”、或“自己挂到别的账号 + 所有者行挂到自己”，都被拒（42501），整条语句回滚：
//       所有者行不变、管理员行仍在。app_platform 不受此限。
//   C-2 冷静期满的转让中，接手方只把原所有者降为 ADMIN 就提交（不升自己）→ 提交时 23514，库里所有者行不变；
//       完整交换（先降后升）照常提交成功。app_user 取消转让时 cancelled_by 必须是本人（填别人 42501），填本人可以。
//   C-3 买家发起的程序会话（app_user、无用户号、app.initiator = 'BUYER'）读 product_revision 得 0 行；'SYSTEM' 能读本租户的。
//   C-4 没有 autopilot.grant 的成员（SALES、VIEWER）DELETE autonomy_setting 被拒（42501）、只改 action 列的 UPDATE 被拒（42501）；
//       OWNER、ADMIN 可以；系统程序会话可以。
//   C-5 社媒账号有一条 SENDING 发布尝试的帖子时，账号改为 DISCONNECTED 成功；在途那条帖子保持原状态，其他待发帖子以
//       ACCOUNT_DISCONNECTED 取消；别的租户的帖子不受影响。
//   C-6 没有钱包写权限的成员（VIEWER、EDITOR、SALES，及只读的 ADMIN）插 topup 被拒（42501）；有写权限的（OWNER、FINANCE）
//       created_by 填别人被拒（42501），填本人或为空可以；买家程序会话插入被拒；系统程序会话可以；给别的租户插入被拒。
//   C-7 买家程序会话恢复停止开关（resumed_at 从空改为有值）被拒 42501；买家程序会话插或改 autonomy_setting 被拒；系统程序会话可以。
//
// 夹具复制自 fix-a2-member-rls*.test.ts、fix-b4-price-rls*.test.ts、fix-a5-wallet-db.test.ts、fix-f3-autonomy-gates.test.ts（不 import）。
// 探测多数在最后回滚的事务里跑；C-2 的“提交时核对”是延迟约束，另在独立事务里真正 COMMIT（用专门的租户丁、戊，失败会整体回滚），
// 并在回滚事务里用 SET CONSTRAINTS ALL IMMEDIATE 复核。只在 PGlite 上跑，未在真实 PostgreSQL 上验证。
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Queryable } from '../src/driver.ts'
import { createTestDb, type TestDb, testRange } from '../src/testing.ts'

const FULL = testRange() === null

const A = 'fd200000-0000-4000-8000-00000000000a'
const B = 'fd200000-0000-4000-8000-00000000000b'
const D = 'fd200000-0000-4000-8000-00000000000d' // 真正提交：半截交换（应当提交失败）
const E = 'fd200000-0000-4000-8000-00000000000e' // 真正提交：完整交换（应当提交成功）
const U = {
  owner: 'fd200000-1111-4000-8000-000000000001',
  admin: 'fd200000-1111-4000-8000-000000000002',
  admin2: 'fd200000-1111-4000-8000-000000000003',
  editor: 'fd200000-1111-4000-8000-000000000004',
  sales: 'fd200000-1111-4000-8000-000000000005',
  finance: 'fd200000-1111-4000-8000-000000000006',
  viewer: 'fd200000-1111-4000-8000-000000000007',
  newbie: 'fd200000-1111-4000-8000-000000000008', // 不是任何租户的成员
  ownerB: 'fd200000-1111-4000-8000-0000000000b1',
  salesB: 'fd200000-1111-4000-8000-0000000000b2',
  ownerD: 'fd200000-1111-4000-8000-0000000000d1',
  salesD: 'fd200000-1111-4000-8000-0000000000d2',
  ownerE: 'fd200000-1111-4000-8000-0000000000e1',
  salesE: 'fd200000-1111-4000-8000-0000000000e2',
}
type Who = keyof typeof U
const M = {
  owner: 'fd200000-2222-4000-8000-000000000001',
  admin: 'fd200000-2222-4000-8000-000000000002',
  admin2: 'fd200000-2222-4000-8000-000000000003',
  editor: 'fd200000-2222-4000-8000-000000000004',
  sales: 'fd200000-2222-4000-8000-000000000005',
  finance: 'fd200000-2222-4000-8000-000000000006',
  viewer: 'fd200000-2222-4000-8000-000000000007',
  ownerB: 'fd200000-2222-4000-8000-0000000000b1',
  salesB: 'fd200000-2222-4000-8000-0000000000b2',
  ownerD: 'fd200000-2222-4000-8000-0000000000d1',
  salesD: 'fd200000-2222-4000-8000-0000000000d2',
  ownerE: 'fd200000-2222-4000-8000-0000000000e1',
  salesE: 'fd200000-2222-4000-8000-0000000000e2',
}
const OT = 'fd200000-7777-4000-8000-000000000001'
const OT_D = 'fd200000-7777-4000-8000-0000000000d1'
const OT_E = 'fd200000-7777-4000-8000-0000000000e1'

const PA = 'fd200000-5000-4000-8000-00000000000a'
const PB = 'fd200000-5000-4000-8000-00000000000b'
const REV_A = 'fd200000-5100-4000-8000-00000000000a'
const REV_B = 'fd200000-5100-4000-8000-00000000000b'

const SYSTEM_STAFF = '00000000-0000-4000-8000-000000000000'
const G = { a: 'fd200000-6600-4000-8000-00000000000a', b: 'fd200000-6600-4000-8000-00000000000b' }
const CONN = { a: 'fd200000-6700-4000-8000-00000000000a', b: 'fd200000-6700-4000-8000-00000000000b' }
const ACC = { a: 'fd200000-6800-4000-8000-00000000000a', b: 'fd200000-6800-4000-8000-00000000000b' }
const PLAN = { a: 'fd200000-6900-4000-8000-00000000000a', b: 'fd200000-6900-4000-8000-00000000000b' }
const POST = {
  sending: 'fd200000-6a00-4000-8000-000000000001', // 排期后有 SENDING 尝试
  scheduled: 'fd200000-6a00-4000-8000-000000000002', // 排期、没有尝试
  pending: 'fd200000-6a00-4000-8000-000000000003', // 闸门通过、未排期
  b: 'fd200000-6a00-4000-8000-0000000000b1', // 乙的帖子
}
const GATES = ['FACT', 'PLATFORM_RULE', 'UNIQUENESS', 'MEDIA', 'QUOTA', 'CALENDAR', 'AUTHORIZATION']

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
  const name = `dh2_${++sp}`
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

async function setCtx(tx: Queryable, role: string, tenant: string, user: string, initiator: string): Promise<void> {
  await tx.query('RESET ROLE')
  await tx.query(`SET LOCAL ROLE ${role}`)
  await tx.query(
    `SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true), set_config('app.initiator', $3, true),
            set_config('app.staff_id', '', true), set_config('app.access_reason', '', true), set_config('app.buyer_token', '', true)`,
    [tenant, user, initiator],
  )
}
const asMember = (tx: Queryable, who: Who, tenant: string = A) => setCtx(tx, 'app_user', tenant, U[who], 'MEMBER')
/** 程序会话：app_user、有租户、没有用户号；发起者 SYSTEM（工作流）或 BUYER（买家端触发） */
async function asProgram(tx: Queryable, initiator: 'SYSTEM' | 'BUYER', tenant: string = A): Promise<void> {
  await setCtx(tx, 'app_user', tenant, '', initiator)
  const p = await tx.query<{ p: boolean }>(`SELECT app_is_program_session() AS p`)
  expect(p.rows[0]?.p, `确认是程序会话（${initiator}）`).toBe(true)
}
const asPlatform = (tx: Queryable) => setCtx(tx, 'app_platform', '', '', '')

async function platformRow(tx: Queryable, sql: string, params: unknown[] = []): Promise<Record<string, unknown> | undefined> {
  await asPlatform(tx)
  const r = await tx.query<Record<string, unknown>>(sql, params)
  await tx.query('RESET ROLE')
  return r.rows[0]
}
async function platformExec(tx: Queryable, sql: string, params: unknown[] = []): Promise<void> {
  await asPlatform(tx)
  await tx.query(sql, params)
  await tx.query('RESET ROLE')
}
const memberById = (tx: Queryable, id: string) =>
  platformRow(
    tx,
    `SELECT id::text AS id, tenant_id::text AS tenant_id, user_id::text AS user_id, role, status, created_at::text AS created_at FROM membership WHERE id = $1`,
    [id],
  )
const ownerUsers = async (tx: Queryable, tenant: string): Promise<string[]> => {
  await asPlatform(tx)
  const r = await tx.query<{ u: string }>(`SELECT user_id::text AS u FROM membership WHERE tenant_id = $1 AND role = 'OWNER' ORDER BY 1`, [tenant])
  await tx.query('RESET ROLE')
  return r.rows.map((x) => x.u)
}

function expectCode(o: Outcome, code: string, what: string): void {
  expect(o.ok ? `ok（应当被拒，影响 ${o.rowCount} 行）` : o.code, `${what}${o.ok ? '' : `（${o.message}）`}`).toBe(code)
}
function expectOk(o: Outcome, what: string, rows = 1): void {
  expect(o.ok ? 'ok' : `${o.code} ${o.message}`, what).toBe('ok')
  if (o.ok) expect(o.rowCount, `${what}：影响行数`).toBe(rows)
}

/** 冷静期已满的 COOLING_OFF 转让（临时停用守卫触发器，以平台写入）；用在调用方的事务里 */
async function seedCoolingEnded(tx: Queryable, id: string, tenant: string, from: string, to: string): Promise<void> {
  await tx.query('RESET ROLE')
  await tx.query('ALTER TABLE ownership_transfer DISABLE TRIGGER ownership_transfer_guard')
  await asPlatform(tx)
  await tx.query(
    `INSERT INTO ownership_transfer (id, tenant_id, kind, from_user_id, to_user_id, status, from_confirmed_at, to_confirmed_at,
                                     cooling_off_started_at, cooling_off_until)
     VALUES ($1, $2, 'TRANSFER', $3, $4, 'COOLING_OFF', now() - interval '31 hours', now() - interval '30 hours',
             now() - interval '30 hours', now() - interval '6 hours')`,
    [id, tenant, from, to],
  )
  await tx.query('RESET ROLE')
  await tx.query('ALTER TABLE ownership_transfer ENABLE TRIGGER ownership_transfer_guard')
}

/** 独立事务真正提交：返回提交结果（错误码或 ok） */
async function committed(fn: (tx: Queryable) => Promise<void>): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
  try {
    await t.admin.transaction(async (tx) => {
      await fn(tx)
    })
    return { ok: true }
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string }; message: string }
    return { ok: false, code: err.code ?? err.cause?.code ?? '?', message: err.message }
  }
}

async function setLevel(tx: Queryable, tenant: string, action: string, level: string): Promise<void> {
  await platformExec(
    tx,
    `INSERT INTO autonomy_setting (tenant_id, action, level) VALUES ($1, $2, $3)
     ON CONFLICT (tenant_id, action) DO UPDATE SET level = EXCLUDED.level`,
    [tenant, action, level],
  )
}
const levelOf = async (tx: Queryable, tenant: string, action: string): Promise<string | undefined> =>
  (await platformRow(tx, `SELECT level FROM autonomy_setting WHERE tenant_id = $1 AND action = $2`, [tenant, action]))?.level as string | undefined

beforeAll(async () => {
  t = await createTestDb()
  if (!FULL) return
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
         ($1, 'fix-dh2-a', 'DH2 A Co', '复审甲', 'VN', 'lighting', '1.0'),
         ($2, 'fix-dh2-b', 'DH2 B Co', '复审乙', 'MY', 'lighting', '1.0'),
         ($3, 'fix-dh2-d', 'DH2 D Co', '复审丁', 'SG', 'lighting', '1.0'),
         ($4, 'fix-dh2-e', 'DH2 E Co', '复审戊', 'TH', 'lighting', '1.0')`,
      [A, B, D, E],
    )
    for (const [k, id] of Object.entries(U)) {
      await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)`, [id, `dh2-${k.toLowerCase()}@example.com`, `dh2 ${k}`])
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
      [M.ownerD, D, 'ownerD', 'OWNER'],
      [M.salesD, D, 'salesD', 'SALES'],
      [M.ownerE, E, 'ownerE', 'OWNER'],
      [M.salesE, E, 'salesE', 'SALES'],
    ]
    for (const [id, tenant, who, role] of rows) {
      await tx.query(`INSERT INTO membership (id, tenant_id, user_id, role) VALUES ($1, $2, $3, $4)`, [id, tenant, U[who], role])
    }

    // 产品与版本（B4 夹具）
    await tx.query(`INSERT INTO product (id, tenant_id, name_zh, slug) VALUES ($1, $2, '吸顶灯', 'dh2-ceiling'), ($3, $4, '风扇', 'dh2-fan')`, [PA, A, PB, B])
    await tx.query(
      `INSERT INTO product_revision (id, tenant_id, product_id, revision, snapshot, author_type) VALUES
         ($1, $2, $3, 1, '{"prices":[{"kind":"COST","priceMinor":900},{"kind":"FLOOR","priceMinor":1200}]}'::jsonb, 'SYSTEM'),
         ($4, $5, $6, 1, '{"name_zh":"风扇"}'::jsonb, 'SYSTEM')`,
      [REV_A, A, PA, REV_B, B, PB],
    )

    // 钱包（A5 夹具）
    await tx.query(`INSERT INTO wallet (tenant_id, currency) VALUES ($1, 'USD'), ($2, 'USD')`, [A, B])

    // 社媒（F3 夹具）：T1、授权书、常设授权、账号、帖子
    await tx.query(`SELECT set_config('app.staff_id', $1, true), set_config('app.access_reason', 'system:fix-dh2.seed', true)`, [SYSTEM_STAFF])
    await tx.query(
      `INSERT INTO kyb_case (tenant_id, status, registration_country, registration_no, legal_name, legal_representative, registered_address,
                             submitted_at, decided_at, approved_at) VALUES
         ($1, 'APPROVED', 'VN', '0319876542', 'DH2 A Co', 'Tran Van Den', '1 Le Loi, HCMC', now(), now(), now()),
         ($2, 'APPROVED', 'MY', '202409876542', 'DH2 B Co', 'Lim Kipas', '2 Jalan Ampang, KL', now(), now(), now())`,
      [A, B],
    )
    await tx.query(`UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now() WHERE id IN ($1, $2)`, [A, B])
    await tx.query(
      `INSERT INTO legal_document_version (doc_type, version, effective_at, requires_reacceptance) VALUES ('SOCIAL_AUTOMATION', '2026-11', now() - interval '1 day', true)`,
    )
    await tx.query(
      `INSERT INTO legal_acceptance (tenant_id, doc_type, doc_version, accepted_by) VALUES ($1, 'SOCIAL_AUTOMATION', '2026-11', $2), ($3, 'SOCIAL_AUTOMATION', '2026-11', $4)`,
      [A, U.owner, B, U.ownerB],
    )
    await tx.query(
      `INSERT INTO autopilot_grant (id, tenant_id, action, scope_key, valid_until, signed_by) VALUES
         ($1, $3, 'social.post', 'FACEBOOK', now() + interval '60 days', $5),
         ($2, $4, 'social.post', 'FACEBOOK', now() + interval '60 days', $6)`,
      [G.a, G.b, A, B, U.owner, U.ownerB],
    )
    await tx.query(`SELECT set_config('app.staff_id', '', true), set_config('app.access_reason', '', true)`)
    await tx.query(
      `INSERT INTO social_connection (id, tenant_id, provider, external_team_id) VALUES ($1, $2, 'BUNDLE_SOCIAL', 'dh2-team-a'), ($3, $4, 'BUNDLE_SOCIAL', 'dh2-team-b')`,
      [CONN.a, A, CONN.b, B],
    )
    await tx.query(
      `INSERT INTO social_account (id, tenant_id, connection_id, provider, platform, external_account_id) VALUES
         ($1, $3, $5, 'BUNDLE_SOCIAL', 'FACEBOOK', 'dh2-fb-a'),
         ($2, $4, $6, 'BUNDLE_SOCIAL', 'FACEBOOK', 'dh2-fb-b')`,
      [ACC.a, ACC.b, A, B, CONN.a, CONN.b],
    )
    await tx.query(`UPDATE social_account SET status = 'ACTIVE' WHERE id IN ($1, $2)`, [ACC.a, ACC.b])
    await tx.query(`INSERT INTO content_plan (id, tenant_id, week_start) VALUES ($1, $2, '2026-11-30'), ($3, $4, '2026-11-30')`, [PLAN.a, A, PLAN.b, B])
    await tx.query(`INSERT INTO content_plan_setting (tenant_id, initial_confirm_count) VALUES ($1, 10)`, [A])
    const posts: [string, string, string, string, string][] = [
      [POST.sending, A, PLAN.a, ACC.a, G.a],
      [POST.scheduled, A, PLAN.a, ACC.a, G.a],
      [POST.pending, A, PLAN.a, ACC.a, G.a],
      [POST.b, B, PLAN.b, ACC.b, G.b],
    ]
    let hour = 0
    for (const [id, tenant, plan, acc] of posts) {
      hour += 1
      await tx.query(
        `INSERT INTO social_post (id, tenant_id, content_plan_id, social_account_id, platform, media_type, language, publish_at)
         VALUES ($1, $2, $3, $4, 'FACEBOOK', 'TEXT_ONLY', 'en', timestamptz '2026-12-10 08:00+00' + make_interval(hours => $5::int))`,
        [id, tenant, plan, acc, hour],
      )
      await tx.query(
        `UPDATE social_post SET status = 'GENERATED', caption = 'DH2 caption ' || id::text, generation_model = 'qwen-open-weights', prompt_version = 'social.caption@3' WHERE id = $1`,
        [id],
      )
      await tx.query(
        `INSERT INTO gate_result (tenant_id, post_id, post_revision, run_id, gate, passed, rule_version)
         SELECT p.tenant_id, p.id, p.content_revision, r.run, g, true, 'rules@1'
           FROM social_post p, (SELECT gen_random_uuid() AS run) r, unnest($2::text[]) AS g WHERE p.id = $1`,
        [id, GATES],
      )
    }
    for (const [id, , , , grant] of posts) {
      await tx.query(`UPDATE social_post SET status = 'GATE_PASSED', autopilot_grant_id = $2 WHERE id = $1`, [id, grant])
    }
    await tx.query('RESET ROLE')
  })
}, 180_000)
afterAll(async () => {
  await t.close()
})

// =====================================================================
describe.skipIf(!FULL)('C-1 · 成员行的身份列对商户不可改', () => {
  it.each([
    ['id', `UPDATE membership SET id = 'fd200000-2222-4000-8000-0000000000ff' WHERE id = $1`],
    ['tenant_id', `UPDATE membership SET tenant_id = '${B}' WHERE id = $1`],
    ['user_id', `UPDATE membership SET user_id = '${U.newbie}' WHERE id = $1`],
    ['created_at', `UPDATE membership SET created_at = created_at - interval '1 day' WHERE id = $1`],
  ])('所有者改编辑那一行的 %s：42501，行不变', async (_col, sql) => {
    await rolledBack(async (tx) => {
      const before = await memberById(tx, M.editor)
      await asMember(tx, 'owner')
      expectCode(await attempt(tx, sql, [M.editor]), '42501', `所有者改成员行 ${_col}`)
      expect(await memberById(tx, M.editor)).toEqual(before)
    })
  })

  it('管理员改自己那一行的 user_id（挂到外部账号）：42501', async () => {
    await rolledBack(async (tx) => {
      const before = await memberById(tx, M.admin)
      await asMember(tx, 'admin')
      expectCode(await attempt(tx, `UPDATE membership SET user_id = $2 WHERE id = $1`, [M.admin, U.newbie]), '42501', '管理员改自己行的 user_id')
      expect(await memberById(tx, M.admin)).toEqual(before)
    })
  })

  it('管理员一条 CTE 语句“删掉自己 + 所有者行 user_id 改成自己”：42501，整条回滚', async () => {
    await rolledBack(async (tx) => {
      const ownerBefore = await memberById(tx, M.owner)
      const adminBefore = await memberById(tx, M.admin)
      await asMember(tx, 'admin')
      const o = await attempt(
        tx,
        `WITH d AS (DELETE FROM membership WHERE tenant_id = $1 AND user_id = $2 RETURNING 1)
         UPDATE membership SET user_id = $2 WHERE tenant_id = $1 AND role = 'OWNER' AND EXISTS (SELECT 1 FROM d)`,
        [A, U.admin],
      )
      expectCode(o, '42501', 'CTE 删自己 + 接管所有者行')
      expect(await memberById(tx, M.owner), '所有者行不变').toEqual(ownerBefore)
      expect(await memberById(tx, M.admin), '管理员行仍在').toEqual(adminBefore)
      expect(await ownerUsers(tx, A)).toEqual([U.owner])
    })
  })

  it('管理员一条 CTE 语句“自己挂到别的账号 + 所有者行挂到自己”：42501，整条回滚', async () => {
    await rolledBack(async (tx) => {
      const ownerBefore = await memberById(tx, M.owner)
      const adminBefore = await memberById(tx, M.admin)
      await asMember(tx, 'admin')
      const o = await attempt(
        tx,
        `WITH d AS (UPDATE membership SET user_id = $3 WHERE tenant_id = $1 AND user_id = $2 RETURNING 1)
         UPDATE membership SET user_id = $2 WHERE tenant_id = $1 AND role = 'OWNER' AND EXISTS (SELECT 1 FROM d)`,
        [A, U.admin, U.newbie],
      )
      expectCode(o, '42501', 'CTE 改挂自己 + 接管所有者行')
      expect(await memberById(tx, M.owner), '所有者行不变').toEqual(ownerBefore)
      expect(await memberById(tx, M.admin), '管理员行不变').toEqual(adminBefore)
    })
  })

  it('跨租户：乙的所有者改甲的成员行 user_id：影响 0 行或 42501，行不变', async () => {
    await rolledBack(async (tx) => {
      const before = await memberById(tx, M.editor)
      await asMember(tx, 'ownerB', B)
      const o = await attempt(tx, `UPDATE membership SET user_id = $2 WHERE id = $1`, [M.editor, U.newbie])
      if (o.ok) expect(o.rowCount).toBe(0)
      else expect(o.code).toBe('42501')
      expect(await memberById(tx, M.editor)).toEqual(before)
    })
  })

  it('对照：app_platform 可以改成员行的 user_id、created_at', async () => {
    await rolledBack(async (tx) => {
      await asPlatform(tx)
      expectOk(await attempt(tx, `UPDATE membership SET user_id = $2 WHERE id = $1`, [M.editor, U.newbie]), '平台改 user_id')
      expectOk(await attempt(tx, `UPDATE membership SET created_at = created_at - interval '1 day' WHERE id = $1`, [M.editor]), '平台改 created_at')
      expect((await memberById(tx, M.editor))?.user_id).toBe(U.newbie)
    })
  })

  it('对照：所有者改编辑的角色、停用编辑照常可以；管理员删自己（单独一条）照常可以', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'owner')
      expectOk(await attempt(tx, `UPDATE membership SET role = 'SALES' WHERE id = $1`, [M.editor]), '所有者改编辑角色')
      expectOk(await attempt(tx, `UPDATE membership SET status = 'SUSPENDED', suspended_at = now() WHERE id = $1`, [M.editor]), '所有者停用编辑')
      const row = await memberById(tx, M.editor)
      expect([row?.role, row?.status]).toEqual(['SALES', 'SUSPENDED'])
    })
  })
})

// =====================================================================
describe.skipIf(!FULL)('C-2 · 所有者在提交时核对；取消人必须是本人', () => {
  it('真正提交：接手方只把原所有者降为 ADMIN 就提交 → 23514，整笔回滚、所有者不变', async () => {
    const r = await committed(async (tx) => {
      await seedCoolingEnded(tx, OT_D, D, U.ownerD, U.salesD)
      await asMember(tx, 'salesD', D)
      const o = await tx.query(`UPDATE membership SET role = 'ADMIN' WHERE id = $1`, [M.ownerD])
      expect(o.rowCount, '降级这一步本身执行成功（核对推迟到提交）').toBe(1)
    })
    expect(r.ok ? 'ok（应当提交失败）' : r.code, r.ok ? '' : r.message).toBe('23514')
    await rolledBack(async (tx) => {
      expect(await ownerUsers(tx, D)).toEqual([U.ownerD])
      expect((await memberById(tx, M.ownerD))?.role).toBe('OWNER')
      expect(await platformRow(tx, `SELECT 1 FROM ownership_transfer WHERE id = $1`, [OT_D]), '转让也随之回滚').toBeUndefined()
    })
  })

  it('重放：同一笔半截交换再提交一次仍是 23514，所有者仍不变', async () => {
    const r = await committed(async (tx) => {
      await seedCoolingEnded(tx, OT_D, D, U.ownerD, U.salesD)
      await asMember(tx, 'salesD', D)
      await tx.query(`UPDATE membership SET role = 'ADMIN' WHERE id = $1`, [M.ownerD])
    })
    expect(r.ok ? 'ok（应当提交失败）' : r.code).toBe('23514')
    await rolledBack(async (tx) => {
      expect(await ownerUsers(tx, D)).toEqual([U.ownerD])
    })
  })

  it('回滚事务内 SET CONSTRAINTS ALL IMMEDIATE：半截交换立即报 23514', async () => {
    await rolledBack(async (tx) => {
      await seedCoolingEnded(tx, OT, A, U.owner, U.sales)
      await asMember(tx, 'sales')
      expectOk(await attempt(tx, `UPDATE membership SET role = 'ADMIN' WHERE id = $1`, [M.owner]), '原所有者降为 ADMIN')
      expectCode(await attempt(tx, `SET CONSTRAINTS ALL IMMEDIATE`), '23514', '核对“恰好一位所有者”')
    })
  })

  it('对照：回滚事务内完整交换（先降后升）后 SET CONSTRAINTS ALL IMMEDIATE 不报错', async () => {
    await rolledBack(async (tx) => {
      await seedCoolingEnded(tx, OT, A, U.owner, U.sales)
      await asMember(tx, 'sales')
      expectOk(await attempt(tx, `UPDATE membership SET role = 'ADMIN' WHERE id = $1`, [M.owner]), '原所有者降为 ADMIN')
      expectOk(await attempt(tx, `UPDATE membership SET role = 'OWNER' WHERE id = $1`, [M.sales]), '接手方升为 OWNER')
      expectOk(await attempt(tx, `SET CONSTRAINTS ALL IMMEDIATE`), '核对', 0)
    })
  })

  it('对照：真正提交完整交换（先降后升、标完成）成功，新所有者落库', async () => {
    const r = await committed(async (tx) => {
      await seedCoolingEnded(tx, OT_E, E, U.ownerE, U.salesE)
      await asMember(tx, 'salesE', E)
      expect((await tx.query(`UPDATE membership SET role = 'ADMIN' WHERE id = $1`, [M.ownerE])).rowCount).toBe(1)
      expect((await tx.query(`UPDATE membership SET role = 'OWNER' WHERE id = $1`, [M.salesE])).rowCount).toBe(1)
      expect((await tx.query(`UPDATE ownership_transfer SET status = 'COMPLETED' WHERE id = $1`, [OT_E])).rowCount).toBe(1)
    })
    expect(r.ok ? 'ok' : `${r.code} ${r.message}`).toBe('ok')
    await rolledBack(async (tx) => {
      expect(await ownerUsers(tx, E)).toEqual([U.salesE])
      expect((await memberById(tx, M.ownerE))?.role).toBe('ADMIN')
      expect((await platformRow(tx, `SELECT status FROM ownership_transfer WHERE id = $1`, [OT_E]))?.status).toBe('COMPLETED')
    })
  })

  it.each([
    ['admin2', 'owner'],
    ['sales', 'owner'],
    ['owner', 'sales'],
  ] as const)('%s 取消转让时 cancelled_by 填 %s：42501，转让不变', async (who, other) => {
    await rolledBack(async (tx) => {
      await seedCoolingEnded(tx, OT, A, U.owner, U.sales)
      await asMember(tx, who)
      expectCode(
        await attempt(tx, `UPDATE ownership_transfer SET status = 'CANCELLED', cancelled_by = $2 WHERE id = $1`, [OT, U[other]]),
        '42501',
        `${who} 冒名 ${other} 取消`,
      )
      expect((await platformRow(tx, `SELECT status, cancelled_by FROM ownership_transfer WHERE id = $1`, [OT]))).toEqual({ status: 'COOLING_OFF', cancelled_by: null })
    })
  })

  it.each(['admin2', 'sales', 'owner'] as const)('对照：%s 取消转让、cancelled_by 填本人：成功', async (who) => {
    await rolledBack(async (tx) => {
      await seedCoolingEnded(tx, OT, A, U.owner, U.sales)
      await asMember(tx, who)
      expectOk(await attempt(tx, `UPDATE ownership_transfer SET status = 'CANCELLED', cancelled_by = $2 WHERE id = $1`, [OT, U[who]]), `${who} 本人取消`)
      const row = await platformRow(tx, `SELECT status, cancelled_by::text AS cancelled_by FROM ownership_transfer WHERE id = $1`, [OT])
      expect(row).toEqual({ status: 'CANCELLED', cancelled_by: U[who] })
    })
  })
})

// =====================================================================
describe.skipIf(!FULL)('C-3 · 买家程序会话读不到产品版本快照', () => {
  it('BUYER 程序会话读 product_revision：0 行（按编号、按租户都读不到）', async () => {
    await rolledBack(async (tx) => {
      await asProgram(tx, 'BUYER')
      expect((await tx.query(`SELECT id FROM product_revision WHERE tenant_id = $1`, [A])).rowCount).toBe(0)
      expect((await tx.query(`SELECT snapshot FROM product_revision WHERE id = $1`, [REV_A])).rowCount).toBe(0)
    })
  })
  it('对照：SYSTEM 程序会话读得到本租户的版本，读不到乙的', async () => {
    await rolledBack(async (tx) => {
      await asProgram(tx, 'SYSTEM')
      const r = await tx.query<{ id: string }>(`SELECT id::text AS id FROM product_revision ORDER BY id`)
      expect(r.rows.map((x) => x.id)).toEqual([REV_A])
    })
  })
  it('对照：OWNER、VIEWER 照常读得到；FINANCE 读不到', async () => {
    await rolledBack(async (tx) => {
      for (const who of ['owner', 'viewer'] as const) {
        await asMember(tx, who)
        expect((await tx.query(`SELECT id FROM product_revision WHERE id = $1`, [REV_A])).rowCount, who).toBe(1)
      }
      await asMember(tx, 'finance')
      expect((await tx.query(`SELECT id FROM product_revision WHERE id = $1`, [REV_A])).rowCount, 'finance').toBe(0)
    })
  })
})

// =====================================================================
describe.skipIf(!FULL)('C-4 · 删除或挪走自主度行也要 autopilot.grant', () => {
  it.each(['sales', 'viewer'] as const)('%s DELETE autonomy_setting：42501，行仍在', async (who) => {
    await rolledBack(async (tx) => {
      await setLevel(tx, A, 'social.post', 'L1')
      await asMember(tx, who)
      expectCode(await attempt(tx, `DELETE FROM autonomy_setting WHERE tenant_id = $1 AND action = 'social.post'`, [A]), '42501', `${who} 删自主度`)
      expect(await levelOf(tx, A, 'social.post')).toBe('L1')
    })
  })
  it.each(['sales', 'viewer'] as const)('%s 只改 action 列：42501，行不变', async (who) => {
    await rolledBack(async (tx) => {
      await setLevel(tx, A, 'social.post', 'L0')
      await asMember(tx, who)
      expectCode(
        await attempt(tx, `UPDATE autonomy_setting SET action = 'social.post_moved' WHERE tenant_id = $1 AND action = 'social.post'`, [A]),
        '42501',
        `${who} 改 action`,
      )
      expect(await levelOf(tx, A, 'social.post')).toBe('L0')
      expect(await levelOf(tx, A, 'social.post_moved')).toBeUndefined()
    })
  })
  it.each(['owner', 'admin'] as const)('对照：%s 删除、改 action 都可以', async (who) => {
    await rolledBack(async (tx) => {
      await setLevel(tx, A, 'social.post', 'L1')
      await setLevel(tx, A, 'social.reply', 'L1')
      await asMember(tx, who)
      expectOk(await attempt(tx, `DELETE FROM autonomy_setting WHERE tenant_id = $1 AND action = 'social.post'`, [A]), `${who} 删`)
      expectOk(await attempt(tx, `UPDATE autonomy_setting SET action = 'social.reply_x' WHERE tenant_id = $1 AND action = 'social.reply'`, [A]), `${who} 改 action`)
      expect(await levelOf(tx, A, 'social.post')).toBeUndefined()
      expect(await levelOf(tx, A, 'social.reply_x')).toBe('L1')
    })
  })
  it('对照：SYSTEM 程序会话删除、改 action 都可以', async () => {
    await rolledBack(async (tx) => {
      await setLevel(tx, A, 'social.post', 'L1')
      await setLevel(tx, A, 'social.reply', 'L1')
      await asProgram(tx, 'SYSTEM')
      expectOk(await attempt(tx, `DELETE FROM autonomy_setting WHERE tenant_id = $1 AND action = 'social.post'`, [A]), '系统删')
      expectOk(await attempt(tx, `UPDATE autonomy_setting SET action = 'social.reply_x' WHERE tenant_id = $1 AND action = 'social.reply'`, [A]), '系统改 action')
      expect(await levelOf(tx, A, 'social.post')).toBeUndefined()
    })
  })
  it('跨租户：甲的所有者删乙的自主度：0 行，乙的行仍在', async () => {
    await rolledBack(async (tx) => {
      await setLevel(tx, B, 'social.post', 'L1')
      await asMember(tx, 'owner')
      const o = await attempt(tx, `DELETE FROM autonomy_setting WHERE tenant_id = $1`, [B])
      if (o.ok) expect(o.rowCount).toBe(0)
      else expect(o.code).toBe('42501')
      expect(await levelOf(tx, B, 'social.post')).toBe('L1')
    })
  })
})

// =====================================================================
describe.skipIf(!FULL)('C-5 · 断开账号时跳过发布中的帖子', () => {
  const statusOf = async (tx: Queryable, id: string) =>
    platformRow(tx, `SELECT status, cancel_reason FROM social_post WHERE id = $1`, [id])

  it('有 SENDING 尝试时断开账号成功；在途帖子不变，其他待发帖子以 ACCOUNT_DISCONNECTED 取消；乙不受影响', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'owner')
      expectOk(await attempt(tx, `UPDATE social_post SET status = 'SCHEDULED' WHERE id = $1`, [POST.sending]), '所有者排期在途帖子')
      expectOk(await attempt(tx, `UPDATE social_post SET status = 'SCHEDULED' WHERE id = $1`, [POST.scheduled]), '所有者排期另一条')
      await asPlatform(tx)
      expectOk(
        await attempt(tx, `INSERT INTO post_attempt (tenant_id, post_id, attempt_no, provider) VALUES ($1, $2, 1, 'BUNDLE_SOCIAL')`, [A, POST.sending]),
        '登记发布尝试',
      )
      expect((await platformRow(tx, `SELECT status FROM post_attempt WHERE post_id = $1`, [POST.sending]))?.status).toBe('SENDING')
      const sendingBefore = await statusOf(tx, POST.sending)
      const bBefore = await statusOf(tx, POST.b)

      await asMember(tx, 'owner')
      expectOk(await attempt(tx, `UPDATE social_account SET status = 'DISCONNECTED' WHERE id = $1`, [ACC.a]), '断开账号')
      expect((await platformRow(tx, `SELECT status FROM social_account WHERE id = $1`, [ACC.a]))?.status).toBe('DISCONNECTED')
      expect(await statusOf(tx, POST.sending), '在途帖子保持原状态').toEqual(sendingBefore)
      expect(await statusOf(tx, POST.scheduled)).toEqual({ status: 'CANCELLED', cancel_reason: 'ACCOUNT_DISCONNECTED' })
      expect(await statusOf(tx, POST.pending)).toEqual({ status: 'CANCELLED', cancel_reason: 'ACCOUNT_DISCONNECTED' })
      expect(await statusOf(tx, POST.b), '乙的帖子不受影响').toEqual(bBefore)
    })
  })

  it('对照：尝试已 FAILED（可重试）时断开账号，该帖子同样被取消', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'owner')
      expectOk(await attempt(tx, `UPDATE social_post SET status = 'SCHEDULED' WHERE id = $1`, [POST.sending]), '排期')
      await asPlatform(tx)
      expectOk(
        await attempt(tx, `INSERT INTO post_attempt (tenant_id, post_id, attempt_no, provider) VALUES ($1, $2, 1, 'BUNDLE_SOCIAL')`, [A, POST.sending]),
        '登记发布尝试',
      )
      expectOk(await attempt(tx, `UPDATE post_attempt SET status = 'FAILED', retryable = true, error_code = 'rate_limited' WHERE post_id = $1`, [POST.sending]), '尝试失败')
      await asMember(tx, 'owner')
      expectOk(await attempt(tx, `UPDATE social_account SET status = 'DISCONNECTED' WHERE id = $1`, [ACC.a]), '断开账号')
      expect(await statusOf(tx, POST.sending)).toEqual({ status: 'CANCELLED', cancel_reason: 'ACCOUNT_DISCONNECTED' })
    })
  })
})

// =====================================================================
describe.skipIf(!FULL)('C-6 · 新建充值要钱包写权限、发起人只能是本人', () => {
  const insertTopup = (tx: Queryable, createdBy: string | null, tenant: string = A) =>
    attempt(tx, `INSERT INTO topup (tenant_id, currency, method, amount_minor, note, created_by) VALUES ($1, 'USD', 'MANUAL', 1000, 'dh2', $2)`, [
      tenant,
      createdBy,
    ])
  const count = async (tx: Queryable, tenant: string = A) => Number((await platformRow(tx, `SELECT count(*)::int AS n FROM topup WHERE tenant_id = $1`, [tenant]))?.n)

  it.each(['viewer', 'editor', 'sales', 'admin'] as const)('%s（无钱包写权限）插 topup：42501', async (who) => {
    await rolledBack(async (tx) => {
      await asMember(tx, who)
      expectCode(await insertTopup(tx, U[who]), '42501', `${who} 填本人`)
      expectCode(await insertTopup(tx, null), '42501', `${who} 不填发起人`)
      expect(await count(tx)).toBe(0)
    })
  })
  it.each(['owner', 'finance'] as const)('%s 以 created_by=别人 插入：42501', async (who) => {
    await rolledBack(async (tx) => {
      await asMember(tx, who)
      expectCode(await insertTopup(tx, who === 'owner' ? U.finance : U.owner), '42501', `${who} 冒名`)
      expect(await count(tx)).toBe(0)
    })
  })
  it.each(['owner', 'finance'] as const)('对照：%s 以 created_by=本人、为空插入成功', async (who) => {
    await rolledBack(async (tx) => {
      await asMember(tx, who)
      expectOk(await insertTopup(tx, U[who]), `${who} 本人`)
      expectOk(await insertTopup(tx, null), `${who} 为空`)
      expect(await count(tx)).toBe(2)
    })
  })
  it('买家程序会话插入：42501；系统程序会话可以', async () => {
    await rolledBack(async (tx) => {
      await asProgram(tx, 'BUYER')
      expectCode(await insertTopup(tx, null), '42501', '买家程序会话')
      expect(await count(tx)).toBe(0)
      await asProgram(tx, 'SYSTEM')
      expectOk(await insertTopup(tx, null), '系统程序会话')
      expect(await count(tx)).toBe(1)
    })
  })
  it('跨租户：甲的所有者给乙插 topup：42501', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'owner')
      expectCode(await insertTopup(tx, U.owner, B), '42501', '跨租户')
      expect(await count(tx, B)).toBe(0)
    })
  })
})

// =====================================================================
describe.skipIf(!FULL)('C-7 · 买家程序会话不能恢复停止开关、不能动自主度', () => {
  async function pause(tx: Queryable): Promise<string> {
    await asMember(tx, 'editor')
    const p = await attempt(tx, `INSERT INTO automation_switch (tenant_id, scope, paused_by_type, paused_by) VALUES ($1, 'ALL', 'TENANT', $2) RETURNING id::text AS id`, [
      A,
      U.editor,
    ])
    expectOk(p, '编辑按停止')
    return String(p.ok ? p.rows[0]?.id : '')
  }
  const resumedAt = async (tx: Queryable, id: string) => (await platformRow(tx, `SELECT resumed_at FROM automation_switch WHERE id = $1`, [id]))?.resumed_at

  it('BUYER 程序会话恢复停止开关：42501，仍是停止状态', async () => {
    await rolledBack(async (tx) => {
      const id = await pause(tx)
      await asProgram(tx, 'BUYER')
      expectCode(await attempt(tx, `UPDATE automation_switch SET resumed_at = now() WHERE id = $1`, [id]), '42501', '买家恢复')
      expect(await resumedAt(tx, id)).toBeNull()
    })
  })
  it('对照：SYSTEM 程序会话、OWNER 可以恢复', async () => {
    await rolledBack(async (tx) => {
      const id = await pause(tx)
      await asProgram(tx, 'SYSTEM')
      expectOk(await attempt(tx, `UPDATE automation_switch SET resumed_at = now() WHERE id = $1`, [id]), '系统恢复')
      expect(await resumedAt(tx, id)).not.toBeNull()
    })
    await rolledBack(async (tx) => {
      const id = await pause(tx)
      await asMember(tx, 'owner')
      expectOk(await attempt(tx, `UPDATE automation_switch SET resumed_at = now(), resumed_by = $2 WHERE id = $1`, [id, U.owner]), '所有者恢复')
    })
  })
  it('BUYER 程序会话插或改 autonomy_setting：42501，等级不变', async () => {
    await rolledBack(async (tx) => {
      await asProgram(tx, 'BUYER')
      expectCode(await attempt(tx, `INSERT INTO autonomy_setting (tenant_id, action, level) VALUES ($1, 'social.post', 'L2')`, [A]), '42501', '买家插')
      expect(await levelOf(tx, A, 'social.post')).toBeUndefined()
      await setLevel(tx, A, 'social.post', 'L0')
      await asProgram(tx, 'BUYER')
      expectCode(await attempt(tx, `UPDATE autonomy_setting SET level = 'L2' WHERE tenant_id = $1 AND action = 'social.post'`, [A]), '42501', '买家改')
      expectCode(await attempt(tx, `DELETE FROM autonomy_setting WHERE tenant_id = $1 AND action = 'social.post'`, [A]), '42501', '买家删')
      expect(await levelOf(tx, A, 'social.post')).toBe('L0')
    })
  })
  it('对照：SYSTEM 程序会话插、改 autonomy_setting 可以', async () => {
    await rolledBack(async (tx) => {
      await asProgram(tx, 'SYSTEM')
      expectOk(await attempt(tx, `INSERT INTO autonomy_setting (tenant_id, action, level) VALUES ($1, 'social.post', 'L1')`, [A]), '系统插')
      expectOk(await attempt(tx, `UPDATE autonomy_setting SET level = 'L2' WHERE tenant_id = $1 AND action = 'social.post'`, [A]), '系统改')
      expect(await levelOf(tx, A, 'social.post')).toBe('L2')
    })
  })
})
