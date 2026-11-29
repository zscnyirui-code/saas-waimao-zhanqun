// FRZ-04 验收：数据库会话的身份（R-035、R-036、R-044、R-069、R-142）在数据访问层落地。期望值只取自规格：
//   .eng/runtime/review/frz04-rulings-draft.md「### R-035」「### R-036」「### R-044」「### R-069」「### R-142」与第四节 4.2（client.ts、connect.ts、driver.ts）。
// 接口形状沿用 Gemini 在 client.test.ts 里声明的 Frz04Db（asAuth({ userId?, lookup? })、asSystem({ workflowKey, runId })、
// asPlatform({ …, staffActionId? })、asTenant({ …, actor?, readOnly? })、createDb(driver, { entry })）。
// 现在这些入口还没加：用例因“不是函数”或断言不符而失败，这是预期的。
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as clientModule from '../src/client.ts'
import * as connectModule from '../src/connect.ts'
import * as driverModule from '../src/driver.ts'
import { createTestDb, type TestDb, type TestEngine, testEngine, testRange } from '../src/testing.ts'

const A = 'f0430000-0000-4000-8000-00000000000a'
const B = 'f0430000-0000-4000-8000-00000000000b'
const UA = 'f0430000-1111-4000-8000-00000000000a'
const U_SUSP = 'f0430000-1111-4000-8000-000000000005'
const UB = 'f0430000-1111-4000-8000-00000000000b'
const STAFF = 'f0430000-2222-4000-8000-000000000001'
const RUN = 'f0430000-9999-4000-8000-000000000001'
/** 系统员工账号的固定编号：接口约定（FRZ-04 负责人裁定，写入 DATABASE.md，所有测试统一用） */
const SYSTEM_STAFF_ID = '00000000-0000-4000-8000-000000000000'

interface Tx {
  readonly role: string
  query<R = Record<string, unknown>>(text: string, params?: readonly unknown[]): Promise<{ rows: R[]; rowCount: number }>
}
type Fn<T> = (tx: Tx) => Promise<T>
interface Db {
  asTenant<T>(ctx: { tenantId: string; userId?: string | null; actor?: 'MEMBER' | 'SYSTEM' | 'BUYER'; readOnly?: boolean }, fn: Fn<T>): Promise<T>
  asPlatform<T>(ctx: { staffId: string; reason: string; tenantId?: string | null; staffActionId?: string | null }, fn: Fn<T>): Promise<T>
  asAuth<T>(ctx: { userId?: string | null; lookup?: { email?: string; phone?: string; tokenHash?: string; idpSubject?: string } }, fn: Fn<T>): Promise<T>
  asSystem<T>(ctx: { workflowKey: string; runId: string; tenantId?: string | null }, fn: Fn<T>): Promise<T>
}
const createDb = clientModule.createDb as unknown as (driver: TestDb['appDriver'], opts?: { roles?: readonly string[]; entry?: string }) => Db

const ENGINES: TestEngine[] = testEngine() === 'real' ? ['real'] : ['pglite', 'bridge']

describe('会话身份的常量（4.2：connect.ts、client.ts、driver.ts）', () => {
  it('DB_ENTRIES：admin、ops、all 加 app_auth；worker 不变（R-036）', () => {
    const entries = connectModule.DB_ENTRIES as unknown as Record<string, { login: string; roles: readonly string[] }>
    const roles = (k: string) => [...(entries[k]?.roles ?? [])].sort()
    expect(roles('edge')).toEqual(['app_public'])
    expect(roles('admin')).toEqual(['app_auth', 'app_user'])
    expect(roles('ops')).toEqual(['app_auth', 'app_platform'])
    expect(roles('worker')).toEqual(['app_platform', 'app_user'])
    expect(roles('all')).toEqual(['app_auth', 'app_platform', 'app_public', 'app_user'])
  })

  it('DB_ROLES 加 app_auth（R-036）', () => {
    expect([...(clientModule.DB_ROLES as readonly string[])].sort()).toEqual(['app_auth', 'app_platform', 'app_public', 'app_user'])
  })

  it('APP_KEYS 加上发起者、查找值、请求编号、会话编号、员工操作编号（R-035、R-036、R-044、R-129、R-142）', () => {
    const keys = new Set(driverModule.APP_KEYS as readonly string[])
    for (const k of [
      'app.tenant_id',
      'app.user_id',
      'app.staff_id',
      'app.access_reason',
      'app.buyer_token',
      'app.initiator',
      'app.lookup_hash',
      'app.lookup_email',
      'app.lookup_phone',
      'app.lookup_idp_subject',
      'app.request_id',
      'app.session_id',
      'app.staff_action_id',
    ]) {
      expect(keys.has(k), `APP_KEYS 缺 ${k}`).toBe(true)
    }
  })
})

// 要全部迁移（0955 的 app_auth 授权、0960 的系统账号）：单段模式（PLATFORM_DB_ONLY_RANGE）下跳过
describe.skipIf(testRange() !== null).each(ENGINES)('带上下文的入口按会话身份收紧（%s）', (engine) => {
  let t: TestDb
  let systemStaff: string | null = null
  beforeAll(async () => {
    t = await createTestDb({ engine })
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
        ('${A}', 'frz04-sid-a', 'Sid A', '身份甲', 'MY', 'lighting', '1.0'), ('${B}', 'frz04-sid-b', 'Sid B', '身份乙', 'SG', 'lighting', '1.0');
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES
        ('${UA}', 'sid-a@example.com', '甲老板', now()), ('${U_SUSP}', 'sid-susp@example.com', '甲停用', now()),
        ('${UB}', 'sid-b@example.com', '乙老板', now()), ('${STAFF}', 'sid-staff@platform.example', '员工', now());
      INSERT INTO membership (tenant_id, user_id, role) VALUES ('${A}', '${UA}', 'OWNER'), ('${A}', '${U_SUSP}', 'EDITOR'), ('${B}', '${UB}', 'OWNER');
      UPDATE membership SET status = 'SUSPENDED', suspended_at = now() WHERE user_id = '${U_SUSP}';
      INSERT INTO staff_account (user_id, role) VALUES ('${STAFF}', 'OPERATIONS');
      RESET ROLE;`)
    systemStaff = await t.admin
      .transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        return (await tx.query<{ id: string }>('SELECT user_id::text AS id FROM staff_account WHERE is_system LIMIT 1')).rows[0]?.id ?? null
      })
      .catch(() => null)
  })
  afterAll(async () => {
    await t.close()
  })
  const db = (entry?: string): Db => createDb(t.appDriver, entry ? { entry } : {})
  const ctxRow = (tx: Tx) =>
    tx
      .query<{ role: string; tid: string | null; uid: string | null; init: string | null; program: boolean }>(
        `SELECT current_user::text AS role, app_tenant_id()::text AS tid, app_user_id()::text AS uid,
                nullif(current_setting('app.initiator', true), '') AS init, app_is_program_session() AS program`,
      )
      .then((r) => r.rows[0])

  // ---------- asTenant：actor（R-035、R-038 第 3 款） ----------
  it('MEMBER：设 app.user_id 与 app.initiator=MEMBER，不是程序会话', async () => {
    const r = await db().asTenant({ tenantId: A, userId: UA, actor: 'MEMBER' }, ctxRow)
    expect(r).toEqual({ role: 'app_user', tid: A, uid: UA, init: 'MEMBER', program: false })
  })

  it('MEMBER 必须带 userId；停用的成员、别的租户的人进不了这个租户（设好上下文后核对 ACTIVE 成员关系）', async () => {
    await expect(db().asTenant({ tenantId: A, actor: 'MEMBER' }, ctxRow)).rejects.toThrow()
    await expect(db().asTenant({ tenantId: A, userId: U_SUSP, actor: 'MEMBER' }, ctxRow)).rejects.toThrow()
    await expect(db().asTenant({ tenantId: A, userId: UB, actor: 'MEMBER' }, ctxRow), '乙的老板拿着甲的租户编号进甲').rejects.toThrow()
    const own = await db().asTenant({ tenantId: B, userId: UB, actor: 'MEMBER' }, ctxRow)
    expect(own?.tid).toBe(B)
  })

  it('SYSTEM、BUYER：不设 app.user_id，app.initiator 为 SYSTEM / BUYER，是程序会话', async () => {
    expect(await db().asTenant({ tenantId: A, actor: 'SYSTEM' }, ctxRow)).toEqual({ role: 'app_user', tid: A, uid: null, init: 'SYSTEM', program: true })
    expect(await db().asTenant({ tenantId: A, actor: 'BUYER' }, ctxRow)).toEqual({ role: 'app_user', tid: A, uid: null, init: 'BUYER', program: true })
  })

  it('SYSTEM、BUYER 不接受 userId（程序会话没有用户）', async () => {
    await expect(db().asTenant({ tenantId: A, userId: UA, actor: 'SYSTEM' }, ctxRow)).rejects.toThrow()
  })

  it('商户后台入口（admin）只接受 MEMBER；程序会话只给 worker 与本机 all 入口', async () => {
    await expect(db('admin').asTenant({ tenantId: A, actor: 'SYSTEM' }, ctxRow)).rejects.toThrow()
    await expect(db('admin').asTenant({ tenantId: A, actor: 'BUYER' }, ctxRow)).rejects.toThrow()
    expect((await db('admin').asTenant({ tenantId: A, userId: UA, actor: 'MEMBER' }, ctxRow))?.uid).toBe(UA)
    expect((await db('worker').asTenant({ tenantId: A, actor: 'SYSTEM' }, ctxRow))?.program).toBe(true)
  })

  it('R-069：只读代入用只读事务，写入被库拒绝', async () => {
    const ro = await db().asTenant({ tenantId: A, userId: UA, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query<{ ro: string }>(`SELECT current_setting('transaction_read_only') AS ro`).then((r) => r.rows[0]?.ro),
    )
    expect(ro).toBe('on')
    await expect(
      db().asTenant({ tenantId: A, userId: UA, actor: 'MEMBER', readOnly: true }, (tx) =>
        tx.query(`INSERT INTO inquiry (tenant_id, channel, message) VALUES ($1, 'WEB_FORM', 'read-only probe')`, [A]),
      ),
    ).rejects.toThrow(/read-only/i)
  })

  it('R-142 第 3 款：每个事务设 app.request_id（形状与 audit_log.request_id 一致），两次事务不同', async () => {
    const get = () =>
      db().asTenant({ tenantId: A, userId: UA, actor: 'MEMBER' }, (tx) =>
        tx.query<{ r: string }>(`SELECT current_setting('app.request_id', true) AS r`).then((x) => x.rows[0]?.r ?? ''),
      )
    const r1 = await get()
    const r2 = await get()
    expect(r1).toMatch(/^[A-Za-z0-9._:-]{1,128}$/)
    expect(r2).toMatch(/^[A-Za-z0-9._:-]{1,128}$/)
    expect(r1).not.toBe(r2)
  })

  // ---------- asAuth（R-036） ----------
  it('asAuth：切到 app_auth、不设租户，查找值按格式校验后设进 app.lookup_*', async () => {
    const r = await db().asAuth({ lookup: { email: 'sid-a@example.com' } }, (tx) =>
      tx
        .query<{ role: string; tid: string | null; email: string | null; n: number }>(
          `SELECT current_user::text AS role, app_tenant_id()::text AS tid, nullif(current_setting('app.lookup_email', true), '') AS email,
                  (SELECT count(*)::int FROM user_account) AS n`,
        )
        .then((x) => x.rows[0]),
    )
    expect(r).toEqual({ role: 'app_auth', tid: null, email: 'sid-a@example.com', n: 1 })
  })

  it('asAuth：格式不对的查找值直接拒绝，不拼进 SQL', async () => {
    const probe = (tx: Tx) => tx.query('SELECT 1')
    await expect(db().asAuth({ lookup: { email: "x' OR '1'='1" } }, probe)).rejects.toThrow()
    await expect(db().asAuth({ lookup: { email: 'not-an-email' } }, probe)).rejects.toThrow()
    await expect(db().asAuth({ lookup: { phone: '12345' } }, probe), '手机号要 E.164').rejects.toThrow()
    await expect(db().asAuth({ lookup: { tokenHash: 'xyz' } }, probe), '令牌哈希要 64 位十六进制').rejects.toThrow()
    await expect(db().asAuth({ userId: 'not-a-uuid' }, probe)).rejects.toThrow(/UUID/)
  })

  it('asAuth：邮箱查找值一律小写（大写写法要么拒绝，要么按小写设）', async () => {
    expect(typeof (db() as unknown as Record<string, unknown>).asAuth, 'createDb 应提供 asAuth').toBe('function')
    let stored: string | null | undefined
    try {
      stored = await db().asAuth({ lookup: { email: 'SID-A@Example.COM' } }, (tx) =>
        tx.query<{ e: string | null }>(`SELECT nullif(current_setting('app.lookup_email', true), '') AS e`).then((x) => x.rows[0]?.e),
      )
    } catch {
      stored = undefined
    }
    if (stored !== undefined) expect(stored).toBe('sid-a@example.com')
  })

  it('asAuth 只在开放了 app_auth 的入口能用：worker、edge 没有', async () => {
    await expect(db('worker').asAuth({ lookup: { email: 'sid-a@example.com' } }, (tx) => tx.query('SELECT 1'))).rejects.toThrow()
    await expect(db('edge').asAuth({ lookup: { email: 'sid-a@example.com' } }, (tx) => tx.query('SELECT 1'))).rejects.toThrow()
    const ok = await db('admin').asAuth({ lookup: { email: 'sid-a@example.com' } }, (tx) => tx.query<{ c: string }>('SELECT current_user::text AS c'))
    expect(ok.rows[0]?.c).toBe('app_auth')
  })

  // ---------- asSystem（R-035 ④） ----------
  it('asSystem：app_platform + 系统员工账号 + 理由 system:<工作流键>:<运行编号>，库里认得是平台程序', async () => {
    expect(systemStaff, '库里应有 is_system 的系统员工账号，编号固定').toBe(SYSTEM_STAFF_ID)
    const r = await db('worker').asSystem({ workflowKey: 'retention.daily', runId: RUN }, (tx) =>
      tx
        .query<{ role: string; staff: string | null; why: string | null; sys: boolean }>(
          `SELECT current_user::text AS role, app_staff_id()::text AS staff, app_access_reason() AS why, app_is_system_staff() AS sys`,
        )
        .then((x) => x.rows[0]),
    )
    expect(r).toEqual({ role: 'app_platform', staff: SYSTEM_STAFF_ID, why: `system:retention.daily:${RUN}`, sys: true })
  })

  it('asSystem 只给 worker 入口：运营台（ops）与商户后台（admin）开不了', async () => {
    await expect(db('ops').asSystem({ workflowKey: 'retention.daily', runId: RUN }, (tx) => tx.query('SELECT 1'))).rejects.toThrow()
    await expect(db('admin').asSystem({ workflowKey: 'retention.daily', runId: RUN }, (tx) => tx.query('SELECT 1'))).rejects.toThrow()
  })

  it('运营台登录身份冒充不了系统账号：session_user = app_login_ops 时 app_is_system_staff() 为假', async (ctx) => {
    if (engine === 'real') ctx.skip()
    expect(systemStaff, '库里应有 is_system 的系统员工账号，编号固定').toBe(SYSTEM_STAFF_ID)
    const r = await t.appDriver.transaction(async (tx) => {
      await tx.query('SET LOCAL SESSION AUTHORIZATION app_login_ops')
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`SELECT set_config('app.staff_id', $1, true), set_config('app.access_reason', 'system:frz04.spoof:run-1', true)`, [SYSTEM_STAFF_ID])
      return (await tx.query<{ s: string; sys: boolean }>('SELECT session_user::text AS s, app_is_system_staff() AS sys')).rows[0]
    })
    expect(r).toEqual({ s: 'app_login_ops', sys: false })
  })

  // ---------- asPlatform（R-044、R-142） ----------
  it('asPlatform：理由 4–500 字（超过 500 字拒绝，否则写审计时整笔失败）', async () => {
    const probe = (tx: Tx) => tx.query('SELECT 1')
    await expect(db().asPlatform({ staffId: STAFF, reason: '短' }, probe)).rejects.toThrow()
    await expect(db().asPlatform({ staffId: STAFF, reason: '长'.repeat(501) }, probe)).rejects.toThrow()
    const ok = await db().asPlatform({ staffId: STAFF, reason: '长'.repeat(500) }, (tx) =>
      tx.query<{ n: number }>('SELECT length(app_access_reason())::int AS n'),
    )
    expect(ok.rows[0]?.n).toBe(500)
  })

  it('asPlatform：可选的 staffActionId 设进 app.staff_action_id（UUID 校验，不拼进 SQL）', async () => {
    const id = 'f0430000-5a00-4000-8000-000000000001'
    const r = await db().asPlatform({ staffId: STAFF, reason: '验收：员工操作编号', staffActionId: id }, (tx) =>
      tx.query<{ v: string }>(`SELECT current_setting('app.staff_action_id', true) AS v`).then((x) => x.rows[0]?.v),
    )
    expect(r).toBe(id)
    await expect(db().asPlatform({ staffId: STAFF, reason: '验收：坏编号', staffActionId: "x'; --" }, (tx) => tx.query('SELECT 1'))).rejects.toThrow(/UUID/)
    const none = await db().asPlatform({ staffId: STAFF, reason: '验收：不带编号' }, (tx) =>
      tx.query<{ v: string }>(`SELECT coalesce(current_setting('app.staff_action_id', true), '') AS v`).then((x) => x.rows[0]?.v),
    )
    expect(none).toBe('')
  })
})
