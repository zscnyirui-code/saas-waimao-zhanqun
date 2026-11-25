import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDb, type TestDb } from '../src/testing.ts'

const A = 'aaaaaaaa-0000-4000-8000-000000000001'
const B = 'bbbbbbbb-0000-4000-8000-000000000002'
const UA = 'aaaaaaaa-1111-4000-8000-000000000001'
const UB = 'bbbbbbbb-1111-4000-8000-000000000002'
const STAFF = 'cccccccc-0000-4000-8000-000000000009'

describe('带上下文的数据访问层', () => {
  let t: TestDb
  beforeAll(async () => {
    t = await createTestDb()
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
  })
  afterAll(async () => {
    await t.close()
  })

  it('测试库的引擎与 TEST_DB 的设定一致', async () => {
    const wantReal = (process.env.TEST_DB ?? 'pglite') === 'real'
    expect(t.kind).toBe(wantReal ? 'pg' : 'pglite')
    const v = await t.admin.query<{ version: string }>('SELECT version() AS version')
    // PGlite 的版本串里带有 “PGlite”；真实库没有
    expect(/pglite/i.test(v.rows[0]?.version ?? '')).toBe(!wantReal)
  })

  it('asTenant 只看得见自己租户的数据', async () => {
    const rows = await t.db.asTenant({ tenantId: A, userId: UA }, (tx) =>
      tx.query<{ tenant_id: string; message: string }>('SELECT tenant_id, message FROM inquiry'),
    )
    expect(rows.rows).toHaveLength(1)
    expect(rows.rows[0]?.tenant_id).toBe(A)
    const tenants = await t.db.asTenant({ tenantId: B, userId: UB }, (tx) => tx.query<{ id: string }>('SELECT id FROM tenant'))
    expect(tenants.rows.map((r) => r.id)).toEqual([B])
  })

  it('用甲的身份写乙的数据被数据库拒绝', async () => {
    await expect(
      t.db.asTenant({ tenantId: A, userId: UA }, (tx) =>
        tx.query("INSERT INTO inquiry (tenant_id, channel, message) VALUES ($1,'WEB_FORM','hack')", [B]),
      ),
    ).rejects.toThrow(/row-level security/i)
    const upd = await t.db.asTenant({ tenantId: A, userId: UA }, (tx) =>
      tx.query("UPDATE inquiry SET message = 'tampered' WHERE tenant_id = $1", [B]),
    )
    expect(upd.rowCount).toBe(0)
  })

  it('事务里抛错会回滚', async () => {
    await expect(
      t.db.asTenant({ tenantId: A, userId: UA }, async (tx) => {
        await tx.query("INSERT INTO inquiry (tenant_id, channel, message) VALUES ($1,'WEB_FORM','will rollback')", [A])
        throw new Error('boom')
      }),
    ).rejects.toThrow('boom')
    const n = await t.db.asTenant({ tenantId: A }, (tx) => tx.query<{ n: number }>('SELECT count(*)::int AS n FROM inquiry'))
    expect(n.rows[0]?.n).toBe(1)
  })

  it('事务结束后角色与租户设置不残留', async () => {
    await t.db.asTenant({ tenantId: A, userId: UA }, (tx) => tx.query('SELECT 1'))
    const r = await t.admin.query<{ role: string; tenant: string | null }>(
      "SELECT current_user::text AS role, nullif(current_setting('app.tenant_id', true), '') AS tenant",
    )
    expect(r.rows[0]?.role).not.toBe('app_user')
    expect(r.rows[0]?.tenant ?? null).toBeNull()
  })

  it('tx 上能读到当前角色与租户', async () => {
    const seen = await t.db.asTenant({ tenantId: A, userId: UA }, async (tx) => {
      const r = await tx.query<{ role: string; tid: string; uid: string }>(
        'SELECT current_user::text AS role, app_tenant_id()::text AS tid, app_user_id()::text AS uid',
      )
      return { tx: { role: tx.role, tenantId: tx.tenantId, userId: tx.userId }, row: r.rows[0] }
    })
    expect(seen.tx).toEqual({ role: 'app_user', tenantId: A, userId: UA })
    expect(seen.row).toEqual({ role: 'app_user', tid: A, uid: UA })
  })

  it('不合法的租户标识直接拒绝，不拼进 SQL', async () => {
    await expect(t.db.asTenant({ tenantId: "x'; DROP TABLE tenant; --" }, (tx) => tx.query('SELECT 1'))).rejects.toThrow(/UUID/)
    await expect(t.db.asPublic({ tenantId: 'not-a-uuid' }, (tx) => tx.query('SELECT 1'))).rejects.toThrow(/UUID/)
  })

  it('不允许嵌套开事务', async () => {
    await expect(
      t.db.asTenant({ tenantId: A }, () => t.db.asTenant({ tenantId: B }, (tx) => tx.query('SELECT 1'))),
    ).rejects.toThrow(/不允许/)
    // 出错之后还能正常用
    const ok = await t.db.asTenant({ tenantId: A }, (tx) => tx.query<{ one: number }>('SELECT 1 AS one'))
    expect(ok.rows[0]?.one).toBe(1)
  })

  it('asPlatform 可跨租户，但必须写明理由', async () => {
    await expect(t.db.asPlatform({ staffId: STAFF, reason: ' ' }, (tx) => tx.query('SELECT 1'))).rejects.toThrow(/理由/)
    const r = await t.db.asPlatform({ staffId: STAFF, reason: '处理工单 #1' }, (tx) =>
      tx.query<{ n: number; staff: string; why: string }>(
        'SELECT (SELECT count(*)::int FROM inquiry) AS n, app_staff_id()::text AS staff, app_access_reason() AS why',
      ),
    )
    expect(r.rows[0]).toEqual({ n: 2, staff: STAFF, why: '处理工单 #1' })
  })

  it('asPublic 默认没有任何表权限', async () => {
    await expect(t.db.asPublic({ tenantId: A }, (tx) => tx.query('SELECT * FROM inquiry'))).rejects.toThrow(/permission denied/i)
    await expect(t.db.asPublic({ tenantId: A }, (tx) => tx.query('SELECT * FROM tenant'))).rejects.toThrow(/permission denied/i)
  })

  it('并发的事务互不串上下文', async () => {
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) => {
        const tenantId = i % 2 === 0 ? A : B
        return t.db.asTenant({ tenantId }, async (tx) => {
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
})
