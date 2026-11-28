// 全库不变量：不管哪条迁移、谁写的表，都必须满足的隔离与约定。
// 新加一张表却忘了登记、忘了行级安全、外键没带 tenant_id、给了买家端多余的权限——都会在这里失败。
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDb, type TestDb } from '../src/testing.ts'

// 基线里的特例，逐条写明原因；新增特例必须在这里登记并说明
const TENANT_ID_NULLABLE = new Set(['audit_log']) // 平台级操作没有租户；租户删除后置空保留
const TENANT_ID_IS_ID = new Set(['tenant']) // 租户表自身：id 就是租户标识
const PLATFORM_USER_PRIVS: Record<string, string[]> = { user_account: ['SELECT', 'UPDATE'] } // 本人可改自己的资料

let t: TestDb
const q = <R>(sql: string, params: unknown[] = []) => t.admin.query<R>(sql, params).then((r) => r.rows)

interface Reg {
  table_name: string
  kind: 'TENANT' | 'PLATFORM' | 'INTERNAL'
  module: string
  append_only: boolean
  public_read: boolean
}
let registry: Reg[] = []
const kindOf = (name: string) => registry.find((r) => r.table_name === name)?.kind

beforeAll(async () => {
  t = await createTestDb()
  // 登记簿是内部表：启用了行级安全但不强制，所有者（迁移）能读写
  registry = await q<Reg>('SELECT table_name, kind, module, append_only, public_read FROM table_registry ORDER BY table_name')
})
afterAll(async () => {
  await t.close()
})

describe('全库不变量', () => {
  it('每张表都登记了，登记的表也都存在', async () => {
    // 分区表的子分区不单独登记
    const tables = await q<{ name: string }>(
      `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition ORDER BY 1`,
    )
    const actual = tables.map((x) => x.name)
    const registered = registry.map((r) => r.table_name)
    expect(actual.filter((n) => !registered.includes(n)), '有表没有在 table_registry 里登记').toEqual([])
    expect(registered.filter((n) => !actual.includes(n)), 'table_registry 里登记了不存在的表').toEqual([])
  })

  it('业务表全部启用并强制行级安全', async () => {
    const rows = await q<{ name: string; rls: boolean; force: boolean }>(
      `SELECT c.relname AS name, c.relrowsecurity AS rls, c.relforcerowsecurity AS force
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition`,
    )
    const bad = rows.filter((r) => kindOf(r.name) !== 'INTERNAL' && !(r.rls && r.force)).map((r) => r.name)
    expect(bad, '这些表没有启用或没有强制行级安全').toEqual([])
    // 内部表只有迁移写，不强制；但也必须启用行级安全，并且只能是这两张
    const internal = rows.filter((r) => kindOf(r.name) === 'INTERNAL')
    expect(internal.map((r) => r.name).sort()).toEqual(['schema_migration', 'table_registry'])
    expect(internal.filter((r) => !r.rls).map((r) => r.name), '内部表也要启用行级安全').toEqual([])
  })

  it('租户表有 tenant_id，商户角色的每条策略都限定在当前租户或当前用户', async () => {
    const cols = await q<{ table_name: string; is_nullable: string }>(
      `SELECT table_name, is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'tenant_id'`,
    )
    const pols = await q<{ tablename: string; policyname: string; roles: string[]; cmd: string; qual: string | null; with_check: string | null }>(
      `SELECT tablename, policyname, roles::text[] AS roles, cmd, qual, with_check FROM pg_policies WHERE schemaname = 'public'`,
    )
    const problems: string[] = []
    for (const r of registry.filter((x) => x.kind === 'TENANT')) {
      const col = cols.find((c) => c.table_name === r.table_name)
      if (TENANT_ID_IS_ID.has(r.table_name)) {
        // 租户表自身不需要 tenant_id 列
      } else if (!col) problems.push(`${r.table_name}：没有 tenant_id 列`)
      else if (col.is_nullable === 'YES' && !TENANT_ID_NULLABLE.has(r.table_name)) problems.push(`${r.table_name}：tenant_id 可为空`)
      const mine = pols.filter((p) => p.tablename === r.table_name && p.roles.includes('app_user'))
      if (mine.length === 0) problems.push(`${r.table_name}：没有给 app_user 的策略`)
      for (const p of mine) {
        const text = `${p.qual ?? ''} ${p.with_check ?? ''}`
        if (!/app_tenant_id\(\)|app_user_id\(\)/.test(text)) problems.push(`${r.table_name}.${p.policyname}：app_user 的策略没有限定租户或用户`)
      }
      for (const p of pols.filter((x) => x.tablename === r.table_name && (x.roles.includes('public') || x.roles.includes('app_public')))) {
        const text = `${p.qual ?? ''} ${p.with_check ?? ''}`
        if (!/app_tenant_id\(\)/.test(text)) problems.push(`${r.table_name}.${p.policyname}：买家端或 PUBLIC 的策略没有限定租户`)
      }
    }
    expect(problems).toEqual([])
  })

  it('租户表之间的外键都带上 tenant_id，数据库层面就不可能跨租户引用', async () => {
    const fks = await q<{ conname: string; from_table: string; to_table: string; from_cols: string[] }>(
      `SELECT con.conname, cf.relname AS from_table, ct.relname AS to_table,
              ARRAY(SELECT a.attname::text FROM unnest(con.conkey) k JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k) AS from_cols
       FROM pg_constraint con
       JOIN pg_class cf ON cf.oid = con.conrelid JOIN pg_class ct ON ct.oid = con.confrelid
       JOIN pg_namespace n ON n.oid = cf.relnamespace
       WHERE con.contype = 'f' AND n.nspname = 'public' AND NOT cf.relispartition`,
    )
    const bad = fks
      .filter((f) => kindOf(f.from_table) === 'TENANT' && kindOf(f.to_table) === 'TENANT' && !TENANT_ID_IS_ID.has(f.to_table))
      .filter((f) => !f.from_cols.includes('tenant_id'))
      .map((f) => `${f.from_table}.${f.conname} → ${f.to_table}（列：${f.from_cols.join(',')}）`)
    expect(bad, '这些外键没有带 tenant_id').toEqual([])
  })

  it('平台表：商户角色最多只读', async () => {
    const privs = await q<{ table_name: string; privilege_type: string }>(
      `SELECT table_name, privilege_type FROM information_schema.role_table_grants WHERE table_schema = 'public' AND grantee = 'app_user'`,
    )
    const problems: string[] = []
    for (const r of registry.filter((x) => x.kind === 'PLATFORM')) {
      const allowed = PLATFORM_USER_PRIVS[r.table_name] ?? ['SELECT']
      for (const p of privs.filter((x) => x.table_name === r.table_name)) {
        if (!allowed.includes(p.privilege_type)) problems.push(`${r.table_name}：app_user 有 ${p.privilege_type} 权限`)
      }
    }
    for (const r of registry.filter((x) => x.kind === 'INTERNAL')) {
      if (privs.some((x) => x.table_name === r.table_name)) problems.push(`${r.table_name}：内部表不应授权给 app_user`)
    }
    expect(problems).toEqual([])
  })

  it('买家端角色只在登记为 public_read 的表上有权限', async () => {
    const privs = await q<{ table_name: string; privilege_type: string }>(
      `SELECT table_name, privilege_type FROM information_schema.role_table_grants WHERE table_schema = 'public' AND grantee = 'app_public'`,
    )
    const colPrivs = await q<{ table_name: string }>(
      `SELECT DISTINCT table_name FROM information_schema.column_privileges WHERE table_schema = 'public' AND grantee = 'app_public'`,
    )
    const touched = new Set([...privs.map((p) => p.table_name), ...colPrivs.map((p) => p.table_name)])
    const allowed = new Set(registry.filter((r) => r.public_read).map((r) => r.table_name))
    expect([...touched].filter((n) => !allowed.has(n)).sort(), '买家端角色在这些表上有权限，但没有登记 public_read').toEqual([])
    const destructive = privs.filter((p) => ['DELETE', 'TRUNCATE'].includes(p.privilege_type)).map((p) => `${p.table_name}:${p.privilege_type}`)
    expect(destructive, '买家端角色不应有删除权限').toEqual([])
  })

  it('只增不改的表：任何应用角色都没有改、删、清空的权限', async () => {
    const privs = await q<{ table_name: string; grantee: string; privilege_type: string }>(
      `SELECT table_name, grantee, privilege_type FROM information_schema.role_table_grants
       WHERE table_schema = 'public' AND grantee IN ('app_user', 'app_public', 'app_platform', 'app_login', 'PUBLIC')
         AND privilege_type IN ('UPDATE', 'DELETE', 'TRUNCATE')`,
    )
    const names = new Set(registry.filter((r) => r.append_only).map((r) => r.table_name))
    expect(privs.filter((p) => names.has(p.table_name)).map((p) => `${p.table_name}:${p.grantee}:${p.privilege_type}`)).toEqual([])
  })

  it('没有任何表授权给 PUBLIC，登录角色自身没有任何表权限', async () => {
    const privs = await q<{ table_name: string; grantee: string; privilege_type: string }>(
      `SELECT table_name, grantee, privilege_type FROM information_schema.role_table_grants
       WHERE table_schema = 'public' AND grantee IN ('PUBLIC', 'app_login')`,
    )
    expect(privs.map((p) => `${p.table_name}:${p.grantee}:${p.privilege_type}`)).toEqual([])
  })

  it('不用浮点数和 money 类型存任何东西；金额列用整数的最小货币单位', async () => {
    const cols = await q<{ table_name: string; column_name: string; data_type: string }>(
      `SELECT table_name, column_name, data_type FROM information_schema.columns
       WHERE table_schema = 'public' AND data_type IN ('real', 'double precision', 'money')`,
    )
    expect(cols.map((c) => `${c.table_name}.${c.column_name}:${c.data_type}`)).toEqual([])
    const money = await q<{ table_name: string; column_name: string; data_type: string }>(
      `SELECT table_name, column_name, data_type FROM information_schema.columns
       WHERE table_schema = 'public' AND (column_name LIKE '%\\_minor' OR column_name LIKE '%\\_micros') AND data_type NOT IN ('bigint', 'integer')`,
    )
    expect(money.map((c) => `${c.table_name}.${c.column_name}:${c.data_type}`), '以 _minor / _micros 结尾的列必须是整数').toEqual([])
  })

  it('时间一律带时区：没有 timestamp without time zone 的列', async () => {
    const cols = await q<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND data_type = 'timestamp without time zone'`,
    )
    expect(cols.map((c) => `${c.table_name}.${c.column_name}`), '这些列要改成 timestamptz：不带时区的时间在不同驱动、不同机器上会被解释成不同的时刻').toEqual([])
  })

  it('各类进程的登录角色：能登录、不继承、什么表权限都没有，只能切到自己那几个角色', async () => {
    const want: Record<string, string[]> = {
      app_login: ['app_auth', 'app_platform', 'app_public', 'app_user'],
      app_login_admin: ['app_auth', 'app_user'],
      app_login_edge: ['app_public'],
      app_login_ops: ['app_auth', 'app_platform'],
      app_login_worker: ['app_platform', 'app_user'],
    }
    const rows = await q<{ login: string; canlogin: boolean; inherit: boolean; super: boolean; bypass: boolean; createrole: boolean; settable: string[] | null; inheritable: number; grants: number }>(
      `SELECT r.rolname::text AS login, r.rolcanlogin AS canlogin, r.rolinherit AS inherit, r.rolsuper AS super, r.rolbypassrls AS bypass, r.rolcreaterole AS createrole,
              (SELECT array_agg(g.rolname::text ORDER BY g.rolname) FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid WHERE m.member = r.oid AND m.set_option) AS settable,
              (SELECT count(*)::int FROM pg_auth_members m WHERE m.member = r.oid AND m.inherit_option) AS inheritable,
              (SELECT count(*)::int FROM information_schema.role_table_grants t WHERE t.grantee = r.rolname AND t.table_schema = 'public') AS grants
       FROM pg_roles r WHERE r.rolname LIKE 'app!_login%' ESCAPE '!' ORDER BY 1`,
    )
    expect(rows.map((r) => r.login)).toEqual(Object.keys(want).sort())
    for (const r of rows) {
      expect({ login: r.login, canlogin: r.canlogin, inherit: r.inherit, super: r.super, bypass: r.bypass, createrole: r.createrole, inheritable: r.inheritable, grants: r.grants }).toEqual({
        login: r.login, canlogin: true, inherit: false, super: false, bypass: false, createrole: false, inheritable: 0, grants: 0,
      })
      expect(r.settable ?? [], `${r.login} 可切换的角色`).toEqual(want[r.login])
    }
    const retentionHolders = await q<{ login: string }>(
      `SELECT r.rolname::text AS login FROM pg_roles r
       WHERE r.rolname LIKE 'app!_login%' ESCAPE '!' AND pg_has_role(r.rolname, 'app_retention', 'MEMBER')
       ORDER BY 1`,
    )
    expect(retentionHolders, '任何登录角色均不能拥有或继承 app_retention').toEqual([])
  })

  it('库所有者能切到五个无登录角色做数据修复，但不继承它们的权限', async () => {
    const rows = await q<{ role: string; inherit: boolean; set: boolean }>(
      `SELECT g.rolname::text AS role, bool_or(m.inherit_option) AS inherit, bool_or(m.set_option) AS set
       FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid JOIN pg_roles o ON o.oid = m.member
       WHERE o.rolname = session_user AND g.rolname IN ('app_user', 'app_public', 'app_platform', 'app_auth', 'app_retention') GROUP BY 1 ORDER BY 1`,
    )
    expect(rows).toEqual([
      { role: 'app_auth', inherit: false, set: true },
      { role: 'app_platform', inherit: false, set: true },
      { role: 'app_public', inherit: false, set: true },
      { role: 'app_retention', inherit: false, set: true },
      { role: 'app_user', inherit: false, set: true },
    ])
  })

  it('五个行级安全与专用角色不能登录、不是超级用户、不能绕过行级安全；登录角色不继承权限', async () => {
    const roles = await q<{ rolname: string; rolcanlogin: boolean; rolsuper: boolean; rolbypassrls: boolean; rolinherit: boolean }>(
      `SELECT rolname, rolcanlogin, rolsuper, rolbypassrls, rolinherit FROM pg_roles WHERE rolname IN ('app_user', 'app_public', 'app_platform', 'app_auth', 'app_retention', 'app_login') ORDER BY 1`,
    )
    expect(roles.map((r) => r.rolname)).toEqual(['app_auth', 'app_login', 'app_platform', 'app_public', 'app_retention', 'app_user'])
    for (const r of roles) {
      expect(r.rolsuper, `${r.rolname} 不应是超级用户`).toBe(false)
      expect(r.rolbypassrls, `${r.rolname} 不应能绕过行级安全`).toBe(false)
      if (r.rolname === 'app_login') {
        expect(r.rolcanlogin).toBe(true)
        expect(r.rolinherit, 'app_login 不应继承权限').toBe(false)
      } else expect(r.rolcanlogin, `${r.rolname} 不应能直接登录`).toBe(false)
    }
  })

  it('五个无登录角色不是任何角色的成员，彼此之间也没有成员关系（否则登录角色能经它们一层层切到别的角色）', async () => {
    const edges = await q<{ member: string; role: string }>(
      `SELECT mr.rolname AS member, rr.rolname AS role FROM pg_auth_members m
         JOIN pg_roles mr ON mr.oid = m.member JOIN pg_roles rr ON rr.oid = m.roleid
        WHERE mr.rolname IN ('app_user', 'app_public', 'app_platform', 'app_auth', 'app_retention') ORDER BY 1, 2`,
    )
    expect(edges).toEqual([])
  })

  it('R-037 public 模式下所有 SECURITY DEFINER 函数固定 search_path 且属主在允许名单内', async () => {
    const allowedOwners = new Set(['app_owner', 'app_platform', 'app_auth', 'app_retention'])
    const defs = await q<{ name: string; owner: string; proconfig: string[] | null }>(
      `SELECT p.proname || '(' || oidvectortypes(p.proargtypes) || ')' AS name,
              pg_get_userbyid(p.proowner)::text AS owner,
              p.proconfig
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.prosecdef = true
       ORDER BY 1`,
    )
    expect(defs.length).toBeGreaterThan(0)
    const badSearchPath = defs.filter((f) => !(f.proconfig ?? []).some((c) => /^search_path=public,\s*pg_temp$/.test(c))).map((f) => `${f.name} (${JSON.stringify(f.proconfig)})`)
    const badOwner = defs.filter((f) => !allowedOwners.has(f.owner)).map((f) => `${f.name} (owner=${f.owner})`)
    expect(badSearchPath, 'SECURITY DEFINER 函数必须显式设置 search_path=public, pg_temp').toEqual([])
    expect(badOwner, 'SECURITY DEFINER 函数属主超出白名单').toEqual([])
  })
})
