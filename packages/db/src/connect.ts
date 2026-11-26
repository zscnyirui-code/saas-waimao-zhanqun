// 按环境变量建立应用用的数据库入口。
// 应用进程用登录角色连接：它自己没有任何表权限，只能在事务里切换成行级安全角色。
// 每类进程一个登录角色，只开放它用得到的那几个角色（0006_login_roles.sql）：
//   edge    买家站点与买家端接口   → app_public
//   admin   商户后台               → app_user
//   ops     平台运营台             → app_platform
//   worker  工作流与回调接口       → app_user、app_platform
//   all     本机与测试的全功能进程 → 三个都有（生产环境不给这个角色设口令）
import { createDb, type Db, type DbRole } from './client.ts'
import { createPgPool, pgDriver } from './driver.ts'

export const DB_ENTRIES = {
  edge: { login: 'app_login_edge', roles: ['app_public'] },
  admin: { login: 'app_login_admin', roles: ['app_user'] },
  ops: { login: 'app_login_ops', roles: ['app_platform'] },
  worker: { login: 'app_login_worker', roles: ['app_user', 'app_platform'] },
  all: { login: 'app_login', roles: ['app_user', 'app_public', 'app_platform'] },
} as const satisfies Record<string, { login: string; roles: readonly DbRole[] }>
export type DbEntry = keyof typeof DB_ENTRIES

interface Identity {
  login: string
  super: boolean
  bypassrls: boolean
  inherit: boolean
  createrole: boolean
  createdb: boolean
  owns_tables: number
  direct_grants: number
  settable: string[] | null
}

/**
 * 连接身份必须是“什么权限都没有、只能切角色”的登录角色。拿着库所有者或超级用户的连接串启动应用，
 * 行级安全看起来照常工作，其实事务里一句 RESET ROLE 就能绕开——所以启动时核对一次，不符就拒绝启动。
 */
export async function assertAppIdentity(pool: { query: (sql: string) => Promise<{ rows: unknown[] }> }, entry: DbEntry): Promise<void> {
  const r = await pool.query(`
    SELECT session_user::text AS login, r.rolsuper AS super, r.rolbypassrls AS bypassrls, r.rolinherit AS inherit,
           r.rolcreaterole AS createrole, r.rolcreatedb AS createdb,
           (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND c.relowner = r.oid) AS owns_tables,
           (SELECT count(*)::int FROM information_schema.role_table_grants g
             WHERE g.grantee = session_user AND g.table_schema = 'public') AS direct_grants,
           -- 能切到的角色要按成员关系递归算：甲能切到乙、乙又能切到丙，甲就能经乙切到丙（只沿 SET 选项为真的边）
           (WITH RECURSIVE reach(oid) AS (
              SELECT m.roleid FROM pg_auth_members m WHERE m.member = (SELECT oid FROM pg_roles WHERE rolname = session_user) AND m.set_option
              UNION
              SELECT m.roleid FROM pg_auth_members m JOIN reach ON m.member = reach.oid WHERE m.set_option
            ) SELECT array_agg(g.rolname::text ORDER BY g.rolname) FROM reach JOIN pg_roles g ON g.oid = reach.oid) AS settable
    FROM pg_roles r WHERE r.rolname = session_user`)
  const id = r.rows[0] as Identity | undefined
  if (!id) throw new Error('读不到数据库连接的身份')
  const problems: string[] = []
  if (id.super) problems.push('是超级用户')
  if (id.bypassrls) problems.push('能绕过行级安全')
  if (id.inherit) problems.push('会继承所属角色的权限')
  if (id.createrole || id.createdb) problems.push('能建角色或建库')
  if (id.owns_tables > 0) problems.push(`拥有 ${id.owns_tables} 张表（多半是库所有者的连接串）`)
  if (id.direct_grants > 0) problems.push('被直接授予了表权限')
  const expected = [...DB_ENTRIES[entry].roles].sort()
  const actual = [...(id.settable ?? [])].sort()
  if (expected.join(',') !== actual.join(',')) problems.push(`可切换的角色是 [${actual.join(', ')}]，这类进程应当是 [${expected.join(', ')}]`)
  if (problems.length) throw new Error(`数据库连接身份 ${id.login} 不能用于 ${entry} 进程：${problems.join('；')}。应用要用登录角色 ${DB_ENTRIES[entry].login} 的连接串（DATABASE_URL）。`)
}

export interface ConnectOptions {
  entry: DbEntry
  env?: NodeJS.ProcessEnv
}

/** 建连接池、核对连接身份，返回只开放了这类进程所需角色的入口 */
export async function connectFromEnv(opts: ConnectOptions): Promise<Db> {
  const env = opts.env ?? process.env
  const url = env.DATABASE_URL
  if (!url) throw new Error('缺少 DATABASE_URL（应用登录角色的连接串；迁移用的是另一个变量 DATABASE_OWNER_URL）')
  const pool = createPgPool({
    connectionString: url,
    max: Number(env.PG_POOL_MAX ?? 10),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    application_name: env.APP_NAME ?? `platform-${opts.entry}`,
    // 兜底：单条语句最多跑 30 秒；事务里发呆超过 60 秒由数据库掐断，免得一直占着连接和锁
    statement_timeout: Number(env.PG_STATEMENT_TIMEOUT_MS ?? 30_000),
    idle_in_transaction_session_timeout: Number(env.PG_IDLE_TX_TIMEOUT_MS ?? 60_000),
  })
  try {
    await assertAppIdentity(pool, opts.entry)
  } catch (e) {
    await pool.end().catch(() => {})
    throw e
  }
  return createDb(pgDriver(pool), { roles: DB_ENTRIES[opts.entry].roles })
}
