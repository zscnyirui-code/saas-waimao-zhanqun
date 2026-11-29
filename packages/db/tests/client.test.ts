import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from '../src/client.ts'
import { ConnectionStateError, TransactionAbortedError, TransactionClosedError } from '../src/driver.ts'
import { createTestDb, type TestDb, type TestEngine, testEngine, testRange } from '../src/testing.ts'

const A = 'aaaaaaaa-0000-4000-8000-000000000001'
const B = 'bbbbbbbb-0000-4000-8000-000000000002'
const UA = 'aaaaaaaa-1111-4000-8000-000000000001'
const UB = 'bbbbbbbb-1111-4000-8000-000000000002'
const UC_SUSPENDED = 'cccccccc-1111-4000-8000-000000000003'
const STAFF = 'cccccccc-0000-4000-8000-000000000009'
const SYSTEM_STAFF = '00000000-0000-4000-8000-000000000000'
const STAFF_ACTION_ID = 'dddddddd-0000-4000-8000-000000000001'

interface Frz04Tx {
  readonly role: string
  readonly tenantId: string | null
  readonly userId: string | null
  query<R = Record<string, unknown>>(text: string, params?: readonly unknown[]): Promise<{ rows: R[]; rowCount: number }>
}

interface Frz04Db {
  asAuth<T>(
    ctx: { userId?: string | null; lookup?: { email?: string; phone?: string; tokenHash?: string; idpSubject?: string } },
    fn: (tx: Frz04Tx) => Promise<T>,
  ): Promise<T>
  asSystem<T>(ctx: { workflowKey: string; runId: string; tenantId?: string | null }, fn: (tx: Frz04Tx) => Promise<T>): Promise<T>
  asPlatform<T>(ctx: { staffId: string; reason: string; tenantId?: string | null; staffActionId?: string | null }, fn: (tx: Frz04Tx) => Promise<T>): Promise<T>
  asTenant<T>(
    ctx: { tenantId: string; userId?: string | null; actor?: 'MEMBER' | 'SYSTEM' | 'BUYER'; readOnly?: boolean },
    fn: (tx: Frz04Tx) => Promise<T>,
  ): Promise<T>
}

type Frz04CreateDb = (driver: TestDb['appDriver'], opts?: { roles?: readonly string[]; entry?: 'edge' | 'admin' | 'ops' | 'worker' | 'all' }) => Frz04Db

// FRZ-04（R-035、R-036、R-044）落地后的入口形状。裁定（FRZ-04 负责人）：asTenant 的 actor 必填——成员会话带 userId 写 MEMBER，
// 租户内程序写 SYSTEM 或 BUYER。下面的用例统一经这个形状调用（实现补齐类型之前，类型检查也不会因多出 actor 而报错）。
const frz = (x: TestDb): Frz04Db => x.db as unknown as Frz04Db
const createFrz04Db = createDb as unknown as Frz04CreateDb
/** 要全部迁移的用例（membership.status、0955 的 app_auth、0960 的系统账号）：单段模式下跳过 */
const FULL = testRange() === null

// 沙盒里两种引擎都跑：直接驱动 PGlite，以及经内存桥走真实的 node-postgres 驱动。TEST_DB=real 时只跑真实库。
const ENGINES: TestEngine[] = testEngine() === 'real' ? ['real'] : ['pglite', 'bridge']

describe.each(ENGINES)('带上下文的数据访问层（%s）', (engine) => {
  let t: TestDb
  beforeAll(async () => {
    t = await createTestDb({ engine })
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
        ('${A}','tenant-a','A Co','甲公司','MY','lighting','1.0'),
        ('${B}','tenant-b','B Co','乙公司','SG','appliance','1.0');
      INSERT INTO user_account (id, email, display_name) VALUES ('${UA}','a@example.com','甲'), ('${UB}','b@example.com','乙');
      INSERT INTO membership (tenant_id, user_id, role) VALUES ('${A}','${UA}','OWNER'), ('${B}','${UB}','OWNER');
      INSERT INTO inquiry (tenant_id, channel, message, buyer_email) VALUES
        ('${A}','WEB_FORM','need lamps','x@example.com'), ('${B}','WEB_FORM','need kettles','y@example.com');
      RESET ROLE;`)
    if (FULL) {
      await t.admin.exec(`
        SET ROLE app_platform;
        INSERT INTO user_account (id, email, display_name) VALUES ('${UC_SUSPENDED}','c@example.com','甲的停用成员'), ('${STAFF}','staff@platform.example','员工');
        INSERT INTO membership (tenant_id, user_id, role) VALUES ('${A}','${UC_SUSPENDED}','EDITOR');
        UPDATE membership SET status = 'SUSPENDED', suspended_at = now() WHERE user_id = '${UC_SUSPENDED}';
        INSERT INTO staff_account (user_id, role) VALUES ('${STAFF}','OPERATIONS');
        RESET ROLE;`)
    }
  })
  afterAll(async () => {
    await t.close()
  })

  const countInquiries = async (tenantId: string): Promise<number> =>
    (await frz(t).asTenant({ tenantId, actor: 'SYSTEM' }, (tx) => tx.query<{ n: number }>('SELECT count(*)::int AS n FROM inquiry'))).rows[0]?.n ?? -1

  it('测试库的引擎与设定一致', async () => {
    expect(t.engine).toBe(engine)
    expect(t.kind).toBe(engine === 'pglite' ? 'pglite' : 'pg')
  })

  it('身份与线上一致：迁移和造数据用的是不带超级权限的库所有者，应用事务里是登录角色', async () => {
    const owner = await t.admin.query<{ s: string; super: boolean; bypass: boolean }>(
      'SELECT session_user::text AS s, r.rolsuper AS super, r.rolbypassrls AS bypass FROM pg_roles r WHERE r.rolname = session_user',
    )
    expect(owner.rows[0]).toEqual({ s: 'app_owner', super: false, bypass: false })
    const app = await frz(t).asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) =>
      tx.query<{ s: string; c: string }>('SELECT session_user::text AS s, current_user::text AS c'),
    )
    expect(app.rows[0]).toEqual({ s: 'app_login', c: 'app_user' })
  })

  it('库所有者不切角色时，被强制的行级安全挡住，一行业务数据也读不到', async () => {
    const r = await t.admin.query<{ n: number }>('SELECT count(*)::int AS n FROM tenant')
    expect(r.rows[0]?.n).toBe(0)
    const i = await t.admin.query<{ n: number }>('SELECT count(*)::int AS n FROM inquiry')
    expect(i.rows[0]?.n).toBe(0)
  })

  it('asTenant 只看得见自己租户的数据', async () => {
    const rows = await frz(t).asTenant({ tenantId: A, userId: UA, actor: 'MEMBER' }, (tx) =>
      tx.query<{ tenant_id: string; message: string }>('SELECT tenant_id, message FROM inquiry'),
    )
    expect(rows.rows).toHaveLength(1)
    expect(rows.rows[0]?.tenant_id).toBe(A)
    const tenants = await frz(t).asTenant({ tenantId: B, userId: UB, actor: 'MEMBER' }, (tx) => tx.query<{ id: string }>('SELECT id FROM tenant'))
    expect(tenants.rows.map((r) => r.id)).toEqual([B])
  })

  it('用甲的身份写乙的数据被数据库拒绝', async () => {
    await expect(
      frz(t).asTenant({ tenantId: A, userId: UA, actor: 'MEMBER' }, (tx) =>
        tx.query("INSERT INTO inquiry (tenant_id, channel, message) VALUES ($1,'WEB_FORM','hack')", [B]),
      ),
    ).rejects.toThrow(/row-level security/i)
    const upd = await frz(t).asTenant({ tenantId: A, userId: UA, actor: 'MEMBER' }, (tx) =>
      tx.query("UPDATE inquiry SET message = 'tampered' WHERE tenant_id = $1", [B]),
    )
    expect(upd.rowCount).toBe(0)
    expect(await countInquiries(B)).toBe(1)
  })

  it('事务里抛错会回滚', async () => {
    await expect(
      frz(t).asTenant({ tenantId: A, userId: UA, actor: 'MEMBER' }, async (tx) => {
        await tx.query("INSERT INTO inquiry (tenant_id, channel, message) VALUES ($1,'WEB_FORM','will rollback')", [A])
        throw new Error('boom')
      }),
    ).rejects.toThrow('boom')
    expect(await countInquiries(A)).toBe(1)
  })

  it('事务里有语句出错、被业务代码接住之后，不会假装提交成功', async () => {
    await expect(
      frz(t).asTenant({ tenantId: A, userId: UA, actor: 'MEMBER' }, async (tx) => {
        await tx.query("INSERT INTO inquiry (tenant_id, channel, message) VALUES ($1,'WEB_FORM','lost write')", [A])
        await tx.query('SELECT 1/0').catch(() => {}) // “出错就忽略”的写法
        return 'looks fine'
      }),
    ).rejects.toBeInstanceOf(TransactionAbortedError)
    expect(await countInquiries(A)).toBe(1)
  })

  it('tx 带出回调之后不能再用，不会落进别的租户的事务里', async () => {
    let leaked: { query: (sql: string) => Promise<unknown> } | null = null
    await frz(t).asTenant({ tenantId: A, userId: UA, actor: 'MEMBER' }, async (tx) => {
      leaked = tx
      await tx.query('SELECT 1')
    })
    const stale = leaked as unknown as { query: (sql: string) => Promise<unknown> }
    await expect(stale.query('SELECT 1')).rejects.toBeInstanceOf(TransactionClosedError)
    // 乙的事务进行中，甲泄漏出去的 tx 也不能借道
    const seen = await frz(t).asTenant({ tenantId: B, userId: UB, actor: 'MEMBER' }, async (tx) => {
      await expect(stale.query('SELECT message FROM inquiry')).rejects.toBeInstanceOf(TransactionClosedError)
      return tx.query<{ tid: string }>('SELECT app_tenant_id()::text AS tid')
    })
    expect(seen.rows[0]?.tid).toBe(B)
  })

  it('事务里用会话级的 SET ROLE 会被发现，残留不会带给下一个事务', async () => {
    await expect(t.db.asPlatform({ staffId: STAFF, reason: '测试会话级角色残留' }, (tx) => tx.query('SET ROLE app_platform'))).rejects.toBeInstanceOf(
      ConnectionStateError,
    )
    const after = await frz(t).asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) =>
      tx.query<{ c: string; n: number }>('SELECT current_user::text AS c, (SELECT count(*)::int FROM inquiry) AS n'),
    )
    expect(after.rows[0]).toEqual({ c: 'app_user', n: 1 })
  })

  it('事务结束后角色与租户设置不残留', async () => {
    await frz(t).asTenant({ tenantId: A, userId: UA, actor: 'MEMBER' }, (tx) => tx.query('SELECT 1'))
    const r = await t.admin.query<{ role: string; current: string; tenant: string | null }>(
      "SELECT current_setting('role') AS role, current_user::text AS current, nullif(current_setting('app.tenant_id', true), '') AS tenant",
    )
    expect(r.rows[0]).toEqual({ role: 'none', current: 'app_owner', tenant: null })
  })

  it('tx 上能读到当前角色与租户', async () => {
    const seen = await frz(t).asTenant({ tenantId: A, userId: UA, actor: 'MEMBER' }, async (tx) => {
      const r = await tx.query<{ role: string; tid: string; uid: string }>(
        'SELECT current_user::text AS role, app_tenant_id()::text AS tid, app_user_id()::text AS uid',
      )
      return { tx: { role: tx.role, tenantId: tx.tenantId, userId: tx.userId }, row: r.rows[0] }
    })
    expect(seen.tx).toEqual({ role: 'app_user', tenantId: A, userId: UA })
    expect(seen.row).toEqual({ role: 'app_user', tid: A, uid: UA })
  })

  it('不合法的租户标识直接拒绝，不拼进 SQL', async () => {
    await expect(frz(t).asTenant({ tenantId: "x'; DROP TABLE tenant; --", actor: 'SYSTEM' }, (tx) => tx.query('SELECT 1'))).rejects.toThrow(/UUID/)
    await expect(t.db.asPublic({ tenantId: 'not-a-uuid' }, (tx) => tx.query('SELECT 1'))).rejects.toThrow(/UUID/)
  })

  it('不允许嵌套开事务；事务结束后，在它里面启动的后续工作可以正常开新事务', async () => {
    await expect(
      frz(t).asTenant({ tenantId: A, actor: 'SYSTEM' }, () => frz(t).asTenant({ tenantId: B, actor: 'SYSTEM' }, (tx) => tx.query('SELECT 1'))),
    ).rejects.toThrow(/不允许/)
    const ok = await frz(t).asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query<{ one: number }>('SELECT 1 AS one'))
    expect(ok.rows[0]?.one).toBe(1)
    // 事务回调里排了一个定时器，等事务提交后再开一个新事务：不应被当成嵌套
    let later: Promise<number> | null = null
    await frz(t).asTenant({ tenantId: A, actor: 'SYSTEM' }, async (tx) => {
      await tx.query('SELECT 1')
      later = new Promise<number>((resolve, reject) => {
        setTimeout(() => {
          countInquiries(B).then(resolve, reject)
        }, 30)
      })
    })
    expect(await (later as unknown as Promise<number>)).toBe(1)
  })

  it('asPlatform 可跨租户，但必须写明理由', async () => {
    await expect(t.db.asPlatform({ staffId: STAFF, reason: ' ' }, (tx) => tx.query('SELECT 1'))).rejects.toThrow(/理由/)
    const r = await t.db.asPlatform({ staffId: STAFF, reason: '处理工单 #1' }, (tx) =>
      tx.query<{ c: string; n: number; staff: string; why: string }>(
        'SELECT current_user::text AS c, (SELECT count(*)::int FROM inquiry) AS n, app_staff_id()::text AS staff, app_access_reason() AS why',
      ),
    )
    expect(r.rows[0]).toEqual({ c: 'app_platform', n: 2, staff: STAFF, why: '处理工单 #1' })
  })

  it('asPublic 确实切到了买家端角色，而且默认没有任何表权限', async () => {
    const who = await t.db.asPublic({ tenantId: A }, (tx) => tx.query<{ c: string }>('SELECT current_user::text AS c'))
    expect(who.rows[0]?.c).toBe('app_public')
    await expect(t.db.asPublic({ tenantId: A }, (tx) => tx.query('SELECT * FROM inquiry'))).rejects.toThrow(/permission denied for table inquiry/i)
    await expect(t.db.asPublic({ tenantId: A }, (tx) => tx.query('SELECT * FROM tenant'))).rejects.toThrow(/permission denied for table tenant/i)
  })

  it('进程没有开放的角色，调用即报错', async () => {
    const edgeOnly = createDb(t.appDriver, { roles: ['app_public'] })
    expect(edgeOnly.roles).toEqual(['app_public'])
    await expect((edgeOnly as unknown as Frz04Db).asTenant({ tenantId: A, userId: UA, actor: 'MEMBER' }, (tx) => tx.query('SELECT 1'))).rejects.toThrow(
      /没有开放/,
    )
    await expect(edgeOnly.asPlatform({ staffId: STAFF, reason: '不该成功' }, (tx) => tx.query('SELECT 1'))).rejects.toThrow(/没有开放/)
    const ok = await edgeOnly.asPublic({ tenantId: A }, (tx) => tx.query<{ c: string }>('SELECT current_user::text AS c'))
    expect(ok.rows[0]?.c).toBe('app_public')
  })

  it('并发的事务互不串上下文', async () => {
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) => {
        const tenantId = i % 2 === 0 ? A : B
        return frz(t).asTenant({ tenantId, actor: 'SYSTEM' }, async (tx) => {
          const r = await tx.query<{ tid: string; n: number }>('SELECT app_tenant_id()::text AS tid, (SELECT count(*)::int FROM inquiry) AS n')
          return { expected: tenantId, got: r.rows[0]?.tid, n: r.rows[0]?.n }
        })
      }),
    )
    for (const r of results) {
      expect(r.got).toBe(r.expected)
      expect(r.n).toBe(1)
    }
  })

  // ---------- FRZ-04：会话身份（R-035、R-036、R-038 第 3 款、R-044） ----------
  it('asTenant 不带 actor 一律拒绝（裁定：actor 必填，成员与程序要分得清）', async () => {
    const legacy = t.db as unknown as { asTenant: (ctx: { tenantId: string; userId?: string }, fn: (tx: Frz04Tx) => Promise<unknown>) => Promise<unknown> }
    await expect(legacy.asTenant({ tenantId: A, userId: UA }, (tx) => tx.query('SELECT 1'))).rejects.toThrow()
    await expect(legacy.asTenant({ tenantId: A }, (tx) => tx.query('SELECT 1'))).rejects.toThrow()
  })

  it.skipIf(!FULL)('停用的成员进不了租户：MEMBER 设好上下文后核对 ACTIVE 成员关系（R-038 第 3 款）', async () => {
    await expect(frz(t).asTenant({ tenantId: A, userId: UC_SUSPENDED, actor: 'MEMBER' }, (tx) => tx.query('SELECT 1'))).rejects.toThrow()
    const ok = await frz(t).asTenant({ tenantId: A, userId: UA, actor: 'MEMBER' }, (tx) =>
      tx.query<{ init: string }>(`SELECT current_setting('app.initiator', true) AS init`),
    )
    expect(ok.rows[0]?.init).toBe('MEMBER')
  })

  it('商户后台入口（admin）只接受 MEMBER，程序会话要在 worker 入口开', async () => {
    const admin = createFrz04Db(t.appDriver, { entry: 'admin' })
    await expect(admin.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query('SELECT 1'))).rejects.toThrow()
    const worker = createFrz04Db(t.appDriver, { entry: 'worker' })
    const r = await worker.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) =>
      tx.query<{ uid: string | null; init: string }>(`SELECT app_user_id()::text AS uid, current_setting('app.initiator', true) AS init`),
    )
    expect(r.rows[0]).toEqual({ uid: null, init: 'SYSTEM' })
  })

  it.skipIf(!FULL)('asSystem 以固定编号的系统员工账号与 system:<工作流键>:<运行编号> 的理由切到 app_platform（只给 worker 入口）', async () => {
    const run = 'dddddddd-9999-4000-8000-000000000001'
    const r = await createFrz04Db(t.appDriver, { entry: 'worker' }).asSystem({ workflowKey: 'frz04.client_check', runId: run }, (tx) =>
      tx.query<{ c: string; staff: string; why: string }>(`SELECT current_user::text AS c, app_staff_id()::text AS staff, app_access_reason() AS why`),
    )
    expect(r.rows[0]).toEqual({ c: 'app_platform', staff: SYSTEM_STAFF, why: `system:frz04.client_check:${run}` })
    await expect(
      createFrz04Db(t.appDriver, { entry: 'ops' }).asSystem({ workflowKey: 'frz04.client_check', runId: run }, (tx) => tx.query('SELECT 1')),
    ).rejects.toThrow()
  })

  it('asPlatform 的 staffActionId 设进 app.staff_action_id（R-044、R-048）', async () => {
    const r = await frz(t).asPlatform({ staffId: STAFF, reason: '验收：带员工操作编号', staffActionId: STAFF_ACTION_ID }, (tx) =>
      tx.query<{ v: string }>(`SELECT current_setting('app.staff_action_id', true) AS v`),
    )
    expect(r.rows[0]?.v).toBe(STAFF_ACTION_ID)
  })

  it.skipIf(!FULL)('asAuth 切到 app_auth、不设租户；本人会话只看得见自己的账号（R-036）', async () => {
    const r = await frz(t).asAuth({ userId: UA }, (tx) =>
      tx.query<{ c: string; tid: string | null; ids: string[] }>(
        `SELECT current_user::text AS c, app_tenant_id()::text AS tid, ARRAY(SELECT id::text FROM user_account ORDER BY id) AS ids`,
      ),
    )
    expect(r.rows[0]).toEqual({ c: 'app_auth', tid: null, ids: [UA] })
  })
})
