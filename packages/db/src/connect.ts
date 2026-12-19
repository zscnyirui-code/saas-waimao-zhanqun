// 按环境变量建立应用用的数据库入口。
// 应用进程用登录角色连接：它自己没有任何表权限，只能在事务里切换成行级安全角色。
// 每类进程一个登录角色，只开放它用得到的那几个角色（0006_login_roles.sql）：
//   edge    买家站点与买家端接口   → app_public
//   admin   商户后台               → app_user
//   ops     平台运营台             → app_platform
//   worker  工作流与回调接口       → app_user、app_platform
//   all     本机与测试的全功能进程 → 三个都有（生产环境不给这个角色设口令）
import { createDb, type Db } from './client.ts'
import { createPgPool, type Driver, pgDriver } from './driver.ts'

import { DB_ENTRIES, type DbEntry } from './entries.ts'

export { DB_ENTRIES, type DbEntry }

interface Identity {
  login: string
  super: boolean
  bypassrls: boolean
  replication: boolean
  inherit: boolean
  createrole: boolean
  createdb: boolean
  owns_tables: number
  owns_other: number
  direct_grants: number
  member_of: string[] | null
  inherited: string[] | null
  not_settable: string[] | null
  admin_of: string[] | null
  param_grants: string[] | null
  create_schemas: string[] | null
  create_db: boolean
  other_deps: string[] | null
  presets: string[] | null
  lc_messages: string | null
  row_security: string | null
  session_replication_role: string | null
}

/** 报错里最多列出几个对象（库所有者拥有几百个对象，全列出来没法读） */
const LIST_LIMIT = 8
const listed = (items: string[]): string => `[${items.slice(0, LIST_LIMIT).join('、')}${items.length > LIST_LIMIT ? `……共 ${items.length} 项` : ''}]`

/**
 * 预设参数（ALTER ROLE … SET、ALTER DATABASE … SET 写进 pg_db_role_setting 的默认值）的放行规则。
 * 这类设置在登录时生效，来源是 user / database，不是 session——事务结束后的残留检查只比 source = 'session' 的设置，看不到它们；
 * 一条 ALTER ROLE 登录角色 SET app.tenant_id = '…' 就是跨进程、跨重启的默认租户。
 *   - 登录角色自己的预设（setrole = 登录角色，不论哪个库）：只许用下面这几个键（超时、内存、连接名、JIT，都不影响权限与隔离），别的一律拒绝；
 *   - 当前库的库级预设（setrole = 0、setdatabase = 当前库）与全体角色的预设（ALTER ROLE ALL SET，setrole = 0、setdatabase = 0，
 *     同样作用于登录角色）：不许有 app.* 键和 PRESET_FORBIDDEN 里的键，别的放行（例如运维给整个库设的 statement_timeout、TimeZone）。
 * 键名不区分大小写比较（PostgreSQL 的参数名本来就不区分）。报错只列键名，不列值。
 */
const LOGIN_PRESET_ALLOWED = [
  'statement_timeout',
  'lock_timeout',
  'idle_in_transaction_session_timeout',
  'idle_session_timeout',
  'transaction_timeout',
  'work_mem',
  'application_name',
  'jit',
] as const
const PRESET_FORBIDDEN = [
  'role',
  'session_authorization',
  'search_path',
  'session_replication_role',
  'row_security',
  'default_transaction_read_only',
  'default_transaction_isolation',
  'default_transaction_deferrable',
] as const
const sqlList = (items: readonly string[]): string => items.map((s) => `'${s}'`).join(', ')

/**
 * 服务器消息语言：提交结果的分类（driver.ts 的 commitRejectedByServer）要看严重级别，而 node-postgres 只带出会被翻译的 S 字段、
 * 拿不到不翻译的 V 字段。lc_messages 不是英文时，服务器明确拒绝的提交（40001、23505……）也会被当成“结果不明”。
 * 所以只接受 C、POSIX 或 en 开头的取值（不区分大小写）。C.UTF-8 这类写法不在放行之列，统一改成 C。
 */
const ENGLISH_MESSAGES_RE = /^(c|posix|en.*)$/i

/**
 * 连接身份必须是“什么权限都没有、只能切角色”的登录角色。拿着库所有者或超级用户的连接串启动应用，
 * 行级安全看起来照常工作，其实事务里一句 RESET ROLE 就能绕开——所以启动时核对一次，不符就拒绝启动。
 *
 * 成员关系按闭包算（pg_has_role），不只看直接授予，也不只看“可切换”的边：
 *   MEMBER：经任何一条成员关系链能到的角色（含预定义角色）必须恰好是这类进程的那几个；
 *   USAGE：不能不切角色就直接用上任何角色的权限（PG16 起继承由每条授权自己的 INHERIT 选项决定，rolinherit 只是默认值）；
 *   SET：这类进程的每个角色都必须能切过去；
 *   ADMIN：对任何角色都不能有 ADMIN OPTION（直接的 pg_auth_members.admin_option，或经成员关系链间接拿到的）——
 *          有了它，被注入的进程就能把自己的角色永久转授给别的登录角色，而别的进程只在启动时核对一次，察觉不到。
 * 权限种类不按清单查，而是一次看全：
 *   - 所有权与直接授权看 pg_shdepend（refobjid 是登录角色，deptype 'o' 拥有、'a' 出现在权限列表里）：
 *     不分对象种类（表、列、序列、函数、模式、类型、运算符、排序规则……）、不分库，一条都不许有；
 *     唯一放行的是当前数据库上直接授给它、不带转授权的 CONNECT 与 TEMPORARY（收回 PUBLIC 的连接权后要单独授给登录角色）。
 *     迁移（packages/db/migrations）与开发服务栈（tools/dev/stack.mjs）都没有给登录角色做过成员关系以外的直接授权，
 *     所以不需要别的放行项。成员关系本身在 pg_auth_members 里，不在 pg_shdepend 里（那里只记授权人）。
 *   - 参数权限（GRANT SET / ALTER SYSTEM ON PARAMETER）看 pg_parameter_acl，授给它的、授给 PUBLIC 的都算：
 *     例如能设 session_replication_role=replica，普通触发器和外键检查就失效了；
 *   - 在任何模式（临时模式除外）或当前数据库上有 CREATE 权限，含经 PUBLIC 得到的：能建对象就能影响之后的请求；
 *   - 拥有表、函数、模式、类型、数据库的单独报一遍数量（拥有策略用到的函数就能把它删掉、让策略失效）。
 * 另有两项不属于权限、但同样要在启动时核对的：
 *   - 预设参数（pg_db_role_setting，规则见 LOGIN_PRESET_ALLOWED 上方的说明）：登录时生效、残留检查看不到；
 *   - 服务器消息语言 lc_messages 必须是英文（C、POSIX 或 en 开头）：提交结果的分类依赖英文的严重级别。
 * 报错里列对象时按描述文本（C 排序规则）排序，只列前 8 项：同一个库每次启动列出的都一样。
 */
function describeDbEntryValue(entry: unknown): string {
  if (typeof entry === 'string') return `'${entry}'`
  if (entry === null) return 'null'
  if (typeof entry === 'undefined') return 'undefined'
  if (Array.isArray(entry)) return 'Array'
  return typeof entry
}

function assertValidDbEntry(entry: unknown): DbEntry {
  if (typeof entry !== 'string' || !Object.hasOwn(DB_ENTRIES, entry)) {
    throw new Error(`无效的数据库进程入口 entry（收到 ${describeDbEntryValue(entry)}）；应用进程必须显式指定 edge、admin、ops 或 worker（本机测试可用 all）`)
  }
  return entry as DbEntry
}

export async function assertAppIdentity(pool: { query: (sql: string) => Promise<{ rows: unknown[] }> }, entry: DbEntry): Promise<void> {
  const validEntry = assertValidDbEntry(entry)
  const expected = [...DB_ENTRIES[validEntry].roles].sort()
  const r = await pool.query(`
    WITH me AS (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = session_user),
         reach AS (SELECT g.oid, g.rolname::text AS name FROM pg_catalog.pg_roles g, me
                    WHERE g.oid <> me.oid AND pg_catalog.pg_has_role(session_user, g.oid, 'MEMBER')),
         db AS (SELECT oid, datacl FROM pg_catalog.pg_database WHERE datname = pg_catalog.current_database()),
         dep AS (SELECT d.classid, d.objid, d.objsubid, d.dbid, d.deptype FROM pg_catalog.pg_shdepend d, me
                  WHERE d.refclassid = 'pg_catalog.pg_authid'::pg_catalog.regclass AND d.refobjid = me.oid AND d.deptype IN ('o', 'a')),
         -- 唯一放行的：当前数据库的权限列表里，凡是提到登录角色的项都是“别人授给它、不带转授权的 CONNECT 或 TEMPORARY”
         allowed AS (SELECT dep.classid, dep.objid FROM dep, db, me
                      WHERE dep.deptype = 'a' AND dep.classid = 'pg_catalog.pg_database'::pg_catalog.regclass AND dep.objid = db.oid
                        AND NOT EXISTS (SELECT 1 FROM pg_catalog.aclexplode(db.datacl) a
                                         WHERE (a.grantee = me.oid OR a.grantor = me.oid)
                                           AND NOT (a.grantee = me.oid AND a.grantor <> me.oid AND NOT a.is_grantable
                                                    AND a.privilege_type IN ('CONNECT', 'TEMPORARY'))))
    SELECT session_user::text AS login, r.rolsuper AS super, r.rolbypassrls AS bypassrls, r.rolreplication AS replication,
           r.rolinherit AS inherit, r.rolcreaterole AS createrole, r.rolcreatedb AS createdb,
           (SELECT count(*)::int FROM pg_catalog.pg_class c WHERE c.relowner = r.oid) AS owns_tables,
           ((SELECT count(*) FROM pg_catalog.pg_proc WHERE proowner = r.oid) + (SELECT count(*) FROM pg_catalog.pg_namespace WHERE nspowner = r.oid)
            + (SELECT count(*) FROM pg_catalog.pg_type WHERE typowner = r.oid) + (SELECT count(*) FROM pg_catalog.pg_database WHERE datdba = r.oid))::int AS owns_other,
           (SELECT count(*)::int FROM information_schema.role_table_grants g
             WHERE g.grantee = session_user AND g.table_schema = 'public') AS direct_grants,
           (SELECT array_agg(name ORDER BY name) FROM reach) AS member_of,
           (SELECT array_agg(name ORDER BY name) FROM reach WHERE pg_catalog.pg_has_role(session_user, reach.oid, 'USAGE')) AS inherited,
           (SELECT array_agg(name ORDER BY name) FROM reach WHERE NOT pg_catalog.pg_has_role(session_user, reach.oid, 'SET')) AS not_settable,
           (SELECT array_agg(DISTINCT g.rolname::text ORDER BY g.rolname::text) FROM pg_catalog.pg_roles g
             WHERE g.oid <> r.oid
               AND (pg_catalog.pg_has_role(session_user, g.oid, 'MEMBER WITH ADMIN OPTION')
                    OR EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m WHERE m.member = r.oid AND m.roleid = g.oid AND m.admin_option))) AS admin_of,
           (SELECT array_agg(p.parname::text ORDER BY p.parname) FROM pg_catalog.pg_parameter_acl p
             WHERE EXISTS (SELECT 1 FROM pg_catalog.aclexplode(p.paracl) a WHERE a.grantee IN (r.oid, 0) OR a.grantor = r.oid)) AS param_grants,
           (SELECT array_agg(n.nspname::text ORDER BY n.nspname) FROM pg_catalog.pg_namespace n
             WHERE n.oid <> pg_catalog.pg_my_temp_schema() AND NOT pg_catalog.pg_is_other_temp_schema(n.oid)
               AND n.nspname NOT LIKE 'pg\\_toast\\_temp\\_%' AND pg_catalog.has_schema_privilege(session_user, n.oid, 'CREATE')) AS create_schemas,
           pg_catalog.has_database_privilege(session_user, (SELECT oid FROM db), 'CREATE') AS create_db,
           -- 按描述文本排序（不能写 ORDER BY 1：聚合里的 1 是常量，等于不排序），报错只列前 8 项，排序不定的话每次启动列出的不一样
           (SELECT array_agg(o.d ORDER BY o.d COLLATE "C") FROM (
              SELECT CASE WHEN dep.dbid IN (0, (SELECT oid FROM db))
                          THEN coalesce(pg_catalog.pg_describe_object(dep.classid, dep.objid, dep.objsubid), dep.classid::pg_catalog.regclass::text || ' ' || dep.objid)
                          ELSE '数据库 ' || coalesce((SELECT datname::text FROM pg_catalog.pg_database WHERE oid = dep.dbid), dep.dbid::text) || ' 里的对象' END
                     || CASE dep.deptype WHEN 'o' THEN '（拥有）' ELSE '（授权）' END AS d
                FROM dep WHERE NOT EXISTS (SELECT 1 FROM allowed WHERE allowed.classid = dep.classid AND allowed.objid = dep.objid)) o) AS other_deps,
           -- 预设参数：登录角色自己的（任何库）只许白名单里的键；当前库的库级预设、全体角色的预设不许有 app.* 与危险键。只取键名
           (SELECT array_agg(p.k ORDER BY p.k COLLATE "C") FROM (
              SELECT DISTINCT pg_catalog.split_part(c.cfg, '=', 1) AS k
                FROM pg_catalog.pg_db_role_setting s CROSS JOIN LATERAL pg_catalog.unnest(s.setconfig) AS c(cfg)
               WHERE (s.setrole = r.oid AND pg_catalog.lower(pg_catalog.split_part(c.cfg, '=', 1)) NOT IN (${sqlList(LOGIN_PRESET_ALLOWED)}))
                  OR (s.setrole = 0 AND s.setdatabase IN (0, (SELECT oid FROM db))
                      AND (pg_catalog.lower(pg_catalog.split_part(c.cfg, '=', 1)) LIKE 'app.%'
                           OR pg_catalog.lower(pg_catalog.split_part(c.cfg, '=', 1)) IN (${sqlList(PRESET_FORBIDDEN)})))) p) AS presets,
           pg_catalog.current_setting('lc_messages') AS lc_messages,
           pg_catalog.current_setting('row_security') AS row_security,
           pg_catalog.current_setting('session_replication_role') AS session_replication_role
    FROM pg_catalog.pg_roles r WHERE r.rolname = session_user`)
  const id = r.rows[0] as Identity | undefined
  if (!id) throw new Error('读不到数据库连接的身份')
  const problems: string[] = []
  if (id.super) problems.push('是超级用户')
  if (id.bypassrls) problems.push('能绕过行级安全')
  if (id.replication) problems.push('有复制权限')
  if (id.inherit) problems.push('会继承所属角色的权限（rolinherit：以后的授权默认继承）')
  if ((id.inherited ?? []).length > 0) problems.push(`不切角色就能直接用上 [${(id.inherited ?? []).join(', ')}] 的权限（继承）`)
  if (id.createrole || id.createdb) problems.push('能建角色或建库')
  if ((id.admin_of ?? []).length > 0) problems.push(`对 ${listed(id.admin_of ?? [])} 有 ADMIN OPTION（能把这些角色转授给别人）`)
  if ((id.param_grants ?? []).length > 0) problems.push(`被授予了参数权限（直接或经 PUBLIC）：${listed(id.param_grants ?? [])}`)
  if ((id.create_schemas ?? []).length > 0) problems.push(`能在模式 ${listed(id.create_schemas ?? [])} 里建对象（CREATE 权限，含经 PUBLIC 得到的）`)
  if (id.create_db) problems.push('能在当前数据库里建模式（数据库的 CREATE 权限）')
  if (id.owns_tables > 0) problems.push(`拥有 ${id.owns_tables} 张表（多半是库所有者的连接串）`)
  if (id.owns_other > 0) problems.push(`拥有 ${id.owns_other} 个函数、模式、类型或数据库`)
  if (id.direct_grants > 0) problems.push('被直接授予了表权限')
  if ((id.other_deps ?? []).length > 0)
    problems.push(`拥有或被直接授权的对象 ${listed(id.other_deps ?? [])}（登录角色不能拥有任何对象；直接授权只放行当前数据库上的 CONNECT 与 TEMPORARY）`)
  const actual = [...(id.member_of ?? [])].sort()
  if (expected.join(',') !== actual.join(','))
    problems.push(`可切换的角色（按成员关系闭包算，含只能继承、不能切换的）是 [${actual.join(', ')}]，这类进程应当是 [${expected.join(', ')}]`)
  else if ((id.not_settable ?? []).length > 0) problems.push(`切不到 [${(id.not_settable ?? []).join(', ')}]`)
  if ((id.presets ?? []).length > 0) {
    problems.push(
      `有不允许的预设参数 ${listed(id.presets ?? [])}（ALTER ROLE … SET、ALTER DATABASE … SET 留下的默认值，登录时生效，事务结束后的残留检查看不到。登录角色自己的预设只许设各项超时、work_mem、application_name、jit；当前库与全体角色的预设不许动 app.* 与角色、会话身份、搜索路径、复制角色、行级安全、默认事务属性。用 ALTER ROLE … RESET 或 ALTER DATABASE … RESET 去掉）`,
    )
  }
  const lc = String(id.lc_messages ?? '')
  if (!ENGLISH_MESSAGES_RE.test(lc))
    problems.push(`服务器消息语言 lc_messages 是 '${lc}'，不是英文：提交结果的分类要靠英文的严重级别，请在服务器配置里设 lc_messages = 'C'`)
  const rowSecurity = String(id.row_security ?? '')
  if (rowSecurity.toLowerCase() !== 'on') problems.push(`当前会话的 row_security 是 '${rowSecurity}'（必须为 'on'）`)
  const replRole = String(id.session_replication_role ?? '')
  if (replRole.toLowerCase() !== 'origin') problems.push(`当前会话的 session_replication_role 是 '${replRole}'（必须为 'origin'）`)
  if (problems.length)
    throw new Error(
      `数据库连接身份 ${id.login} 不能用于 ${entry} 进程：${problems.join('；')}。应用要用登录角色 ${DB_ENTRIES[entry].login} 的连接串（DATABASE_URL）。`,
    )
}

export interface ConnectOptions {
  entry: DbEntry
  env?: NodeJS.ProcessEnv
}

/** 建连接池、核对连接身份，返回只开放了这类进程所需角色的入口 */
export async function connectFromEnv(opts: ConnectOptions): Promise<Db> {
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) {
    throw new Error('connectFromEnv 必须传入包含显式数据库进程入口 entry 的配置对象（edge、admin、ops、worker 或本机 all）')
  }
  const entry = assertValidDbEntry((opts as { entry?: unknown }).entry)
  const env = opts.env ?? process.env
  // 全功能入口能切到全部四个行级安全角色，只给本机开发和测试用；线上每类进程只用自己的最小权限入口
  if (entry === 'all' && env.APP_PROFILE !== 'local')
    throw new Error(`全功能入口 all 只在 APP_PROFILE=local 时可用（现在是 ${env.APP_PROFILE ?? '未设置'}）；应用进程请用 edge、admin、ops 或 worker`)
  const url = env.DATABASE_URL
  if (!url) throw new Error('缺少 DATABASE_URL（应用登录角色的连接串；迁移用的是另一个变量 DATABASE_OWNER_URL）')
  const pool = createPgPool({
    connectionString: url,
    max: Number(env.PG_POOL_MAX ?? 10),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    application_name: env.APP_NAME ?? `platform-${entry}`,
    // 兜底：单条语句最多跑 30 秒；事务里发呆超过 60 秒由数据库掐断，免得一直占着连接和锁
    statement_timeout: Number(env.PG_STATEMENT_TIMEOUT_MS ?? 30_000),
    idle_in_transaction_session_timeout: Number(env.PG_IDLE_TX_TIMEOUT_MS ?? 60_000),
  })
  try {
    await assertAppIdentity(pool, entry)
  } catch (e) {
    await pool.end().catch(() => {})
    throw e
  }
  return createEntryDb(pgDriver(pool), entry)
}

/**
 * 按进程入口建 Db：只开放这个入口的角色，并把入口本身传给 createDb，入口守卫（程序会话、系统员工账号）才按入口生效。
 * FIX-DB-ENTRY：运行时强制核验 entry 合法性，防止缺失或非法 entry 退化为 createDb 的缺省 all 全角色权限。
 */
export function createEntryDb(driver: Driver, entry: DbEntry): Db {
  const validEntry = assertValidDbEntry(entry)
  return createDb(driver, { roles: DB_ENTRIES[validEntry].roles, entry: validEntry })
}
