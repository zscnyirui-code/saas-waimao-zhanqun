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
  // table_registry 自己强制了行级安全，所有者也读不到；切到运营角色读
  await t.admin.exec('SET ROLE app_platform')
  registry = await q<Reg>('SELECT table_name, kind, module, append_only, public_read FROM table_registry ORDER BY table_name')
  await t.admin.exec('RESET ROLE')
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

  it('三个行级安全角色不能登录、不是超级用户、不能绕过行级安全；登录角色不继承权限', async () => {
    const roles = await q<{ rolname: string; rolcanlogin: boolean; rolsuper: boolean; rolbypassrls: boolean; rolinherit: boolean }>(
      `SELECT rolname, rolcanlogin, rolsuper, rolbypassrls, rolinherit FROM pg_roles WHERE rolname IN ('app_user', 'app_public', 'app_platform', 'app_login') ORDER BY 1`,
    )
    expect(roles.map((r) => r.rolname)).toEqual(['app_login', 'app_platform', 'app_public', 'app_user'])
    for (const r of roles) {
      expect(r.rolsuper, `${r.rolname} 不应是超级用户`).toBe(false)
      expect(r.rolbypassrls, `${r.rolname} 不应能绕过行级安全`).toBe(false)
      if (r.rolname === 'app_login') {
        expect(r.rolcanlogin).toBe(true)
        expect(r.rolinherit, 'app_login 不应继承权限').toBe(false)
      } else expect(r.rolcanlogin, `${r.rolname} 不应能直接登录`).toBe(false)
    }
  })
})
