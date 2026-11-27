// 应用启动时的连接身份核对，以及口令摘要的算法。
// 这里要换着身份连同一个库，只有进程内的 PGlite 能做到（它的初始身份是超级用户，可以任意切会话身份）；
// 真实库上这段核对由各应用启动时实际走到。
import { PGlite } from '@electric-sql/pglite'
import { vector } from '@electric-sql/pglite-pgvector'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assertAppIdentity, connectFromEnv, DB_ENTRIES, type DbEntry } from '../src/connect.ts'
import { pgliteDriver, pgliteTypeOptions } from '../src/driver.ts'
import { migrateUp } from '../src/migrations.ts'
import { alterRolePasswordSql, planLoginPasswords, scramMatches, scramVerifier } from '../src/scram.ts'
import { loadTestMigrations } from '../src/testing.ts'

let pg: PGlite
const as = async (role: string): Promise<{ query: (sql: string) => Promise<{ rows: unknown[] }> }> => {
  await pg.exec(`SET SESSION AUTHORIZATION ${role}`)
  return { query: (sql: string) => pg.query(sql) }
}

beforeAll(async () => {
  pg = new PGlite({ extensions: { vector }, ...pgliteTypeOptions })
  await pg.waitReady
  await pg.exec('CREATE ROLE app_owner LOGIN CREATEROLE CREATEDB; CREATE EXTENSION IF NOT EXISTS vector; ALTER SCHEMA public OWNER TO app_owner; SET SESSION AUTHORIZATION app_owner;')
  await migrateUp(pgliteDriver(pg), { files: loadTestMigrations() })
})
afterAll(async () => {
  await pg.close()
})

describe('应用启动时核对连接身份', () => {
  it('每类进程用自己的登录角色时通过', async () => {
    for (const [entry, def] of Object.entries(DB_ENTRIES)) {
      await expect(assertAppIdentity(await as(def.login), entry as DbEntry), entry).resolves.toBeUndefined()
    }
  })

  it('拿库所有者的连接串启动应用被拒绝', async () => {
    await expect(assertAppIdentity(await as('app_owner'), 'admin')).rejects.toThrow(/app_owner.*(拥有|建角色)/s)
  })

  it('拿超级用户的连接串启动应用被拒绝', async () => {
    await expect(assertAppIdentity(await as('postgres'), 'all')).rejects.toThrow(/超级用户/)
  })

  it('登录角色与进程类型对不上时被拒绝：买家端进程不能用能切到别的角色的连接', async () => {
    await expect(assertAppIdentity(await as('app_login'), 'edge')).rejects.toThrow(/可切换的角色/)
    await expect(assertAppIdentity(await as('app_login_worker'), 'edge')).rejects.toThrow(/可切换的角色/)
    await expect(assertAppIdentity(await as('app_login_edge'), 'admin')).rejects.toThrow(/可切换的角色/)
    await expect(assertAppIdentity(await as('app_login_ops'), 'worker')).rejects.toThrow(/可切换的角色/)
  })

  it('经过中间角色才能切到的角色也算：买家端角色被授予了平台角色时，买家端进程被拒绝', async () => {
    await pg.exec('SET SESSION AUTHORIZATION app_owner; GRANT app_platform TO app_public WITH SET TRUE, INHERIT FALSE;')
    try {
      await expect(assertAppIdentity(await as('app_login_edge'), 'edge')).rejects.toThrow(/可切换的角色.*app_platform/s)
    } finally {
      await pg.exec('SET SESSION AUTHORIZATION app_owner; REVOKE app_platform FROM app_public;')
    }
    await expect(assertAppIdentity(await as('app_login_edge'), 'edge')).resolves.toBeUndefined()
  })

  describe('每一项检查单独都能拦下（造一个只违反这一项的登录角色）', () => {
    // 基准：与商户后台进程的登录角色同样的权限形状，此时能通过；每个用例只在基准上多加一处违规
    const grants = (): string => DB_ENTRIES.admin.roles.map((r) => `GRANT ${r} TO probe_login WITH SET TRUE, INHERIT FALSE;`).join(' ')
    const base = async (extra: string): Promise<void> => {
      await pg.exec(`SET SESSION AUTHORIZATION postgres; DROP ROLE IF EXISTS probe_login; CREATE ROLE probe_login LOGIN NOINHERIT; ${grants()} ${extra}`)
    }
    const cleanup = async (): Promise<void> => {
      await pg.exec('SET SESSION AUTHORIZATION postgres; REASSIGN OWNED BY probe_login TO app_owner; DROP OWNED BY probe_login; DROP ROLE IF EXISTS probe_login; SET SESSION AUTHORIZATION app_owner;')
    }

    it('基准形状通过', async () => {
      await base('')
      try {
        await expect(assertAppIdentity(await as('probe_login'), 'admin')).resolves.toBeUndefined()
      } finally {
        await cleanup()
      }
    })
    it('会继承所属角色的权限：拒绝', async () => {
      await base('ALTER ROLE probe_login INHERIT;')
      try {
        await expect(assertAppIdentity(await as('probe_login'), 'admin')).rejects.toThrow(/继承/)
      } finally {
        await cleanup()
      }
    })
    it('能绕过行级安全：拒绝', async () => {
      await base('ALTER ROLE probe_login BYPASSRLS;')
      try {
        await expect(assertAppIdentity(await as('probe_login'), 'admin')).rejects.toThrow(/绕过行级安全/)
      } finally {
        await cleanup()
      }
    })
    it('能建库：拒绝', async () => {
      await base('ALTER ROLE probe_login CREATEDB;')
      try {
        await expect(assertAppIdentity(await as('probe_login'), 'admin')).rejects.toThrow(/建角色或建库/)
      } finally {
        await cleanup()
      }
    })
    it('能建角色：拒绝', async () => {
      await base('ALTER ROLE probe_login CREATEROLE;')
      try {
        await expect(assertAppIdentity(await as('probe_login'), 'admin')).rejects.toThrow(/建角色或建库/)
      } finally {
        await cleanup()
      }
    })
    it('拥有表：拒绝', async () => {
      await base('CREATE TABLE public.probe_owned (id int); ALTER TABLE public.probe_owned OWNER TO probe_login;')
      try {
        await expect(assertAppIdentity(await as('probe_login'), 'admin')).rejects.toThrow(/拥有 1 张表/)
      } finally {
        await pg.exec('SET SESSION AUTHORIZATION postgres; DROP TABLE IF EXISTS public.probe_owned;')
        await cleanup()
      }
    })
  })

  describe('经继承、预定义角色或对象所有权拿到的权限也算（不只看可切换的边）', () => {
    const grants = (): string => DB_ENTRIES.admin.roles.map((r) => `GRANT ${r} TO probe_login WITH SET TRUE, INHERIT FALSE;`).join(' ')
    const base = async (extra: string): Promise<void> => {
      await pg.exec(`SET SESSION AUTHORIZATION postgres; DROP ROLE IF EXISTS probe_login; CREATE ROLE probe_login LOGIN NOINHERIT; ${grants()} ${extra}`)
    }
    const cleanup = async (): Promise<void> => {
      await pg.exec('SET SESSION AUTHORIZATION postgres; REASSIGN OWNED BY probe_login TO app_owner; DROP OWNED BY probe_login; DROP ROLE IF EXISTS probe_login; SET SESSION AUTHORIZATION app_owner;')
    }
    const rejects = async (extra: string, pattern: RegExp): Promise<void> => {
      await base(extra)
      try {
        await expect(assertAppIdentity(await as('probe_login'), 'admin')).rejects.toThrow(pattern)
      } finally {
        await cleanup()
      }
    }

    it('买家端角色经一条“可继承、不可切换”的授权拿到平台角色：买家端进程被拒绝', async () => {
      await pg.exec('SET SESSION AUTHORIZATION postgres; GRANT app_platform TO app_public WITH INHERIT TRUE, SET FALSE;')
      try {
        await expect(assertAppIdentity(await as('app_login_edge'), 'edge')).rejects.toThrow(/app_platform/)
      } finally {
        await pg.exec('SET SESSION AUTHORIZATION postgres; REVOKE app_platform FROM app_public; SET SESSION AUTHORIZATION app_owner;')
      }
    })
    it('登录角色自己被授予了“可继承、不可切换”的别的角色：拒绝', async () => {
      await rejects('GRANT app_platform TO probe_login WITH INHERIT TRUE, SET FALSE;', /app_platform/)
    })
    it('应有的角色本身按授权单独设成了可继承（rolinherit 仍为假）：拒绝', async () => {
      await rejects('GRANT app_user TO probe_login WITH INHERIT TRUE;', /继承/)
    })
    it('被授予了预定义角色（例如能读全部数据的 pg_read_all_data）：拒绝', async () => {
      await rejects('GRANT pg_read_all_data TO probe_login WITH INHERIT TRUE, SET FALSE;', /pg_read_all_data/)
    })
    it('有复制权限：拒绝', async () => {
      await rejects('ALTER ROLE probe_login REPLICATION;', /复制权限/)
    })
    it('拥有策略要用的函数（能把它删掉，让策略失效）：拒绝', async () => {
      await rejects('ALTER FUNCTION app_tenant_id() OWNER TO probe_login;', /拥有 \d+ 个函数/)
    })
    // 第四轮审查 L12：所有报错都以“数据库连接身份…”开头，/数据库/ 等于只断言了“抛错”；
    // 拥有数据库还会隐式成为 pg_database_owner 的成员、先被可达角色比对拦下，所以要断言所有权这一项本身
    it('L12 拥有数据库：拒绝，并且报出所有权这一项', async () => {
      const db = ((await pg.query<{ d: string }>('SELECT current_database() AS d')).rows[0] as { d: string }).d
      await base(`ALTER DATABASE ${db} OWNER TO probe_login;`)
      try {
        await expect(assertAppIdentity(await as('probe_login'), 'admin')).rejects.toThrow(/拥有 \d+ 个函数、模式、类型或数据库/)
      } finally {
        await pg.exec(`SET SESSION AUTHORIZATION postgres; ALTER DATABASE ${db} OWNER TO postgres;`)
        await cleanup()
      }
    })
    it('L12 拥有模式：拒绝', async () => {
      await base('CREATE SCHEMA l12_probe_schema AUTHORIZATION probe_login;')
      try {
        await expect(assertAppIdentity(await as('probe_login'), 'admin')).rejects.toThrow(/拥有 \d+ 个函数、模式、类型或数据库/)
      } finally {
        await pg.exec('SET SESSION AUTHORIZATION postgres; DROP SCHEMA IF EXISTS l12_probe_schema CASCADE;')
        await cleanup()
      }
    })
    it('L12 拥有类型：拒绝', async () => {
      await base("CREATE TYPE public.l12_probe_type AS ENUM ('a'); ALTER TYPE public.l12_probe_type OWNER TO probe_login;")
      try {
        await expect(assertAppIdentity(await as('probe_login'), 'admin')).rejects.toThrow(/拥有 \d+ 个函数、模式、类型或数据库/)
      } finally {
        await pg.exec('SET SESSION AUTHORIZATION postgres; DROP TYPE IF EXISTS public.l12_probe_type;')
        await cleanup()
      }
    })
    it('L12 应有角色的成员边是 SET FALSE（切不过去）：拒绝，报“切不到”', async () => {
      await rejects('GRANT app_user TO probe_login WITH SET FALSE;', /切不到 \[app_user\]/)
    })
  })

  // 第四轮审查 L1、L15：权限种类不能按清单查漏。每个用例只在“商户后台”的基准形状上多加一处违规（基准形状本身能通过，见上面）。
  // 这些检查的报错措辞没有规定，这里只断言是被身份核对拒绝的（报错以“数据库连接身份 probe_login 不能用于 admin 进程”开头）。
  describe('L1 L15 管理权、参数权限、CREATE 权限、直接授权与所有权（pg_shdepend 一次覆盖）', () => {
    const REJECTED = /数据库连接身份 probe_login 不能用于 admin 进程/
    const grants = (): string => DB_ENTRIES.admin.roles.map((r) => `GRANT ${r} TO probe_login WITH SET TRUE, INHERIT FALSE;`).join(' ')
    const base = async (extra: string): Promise<void> => {
      await pg.exec(`SET SESSION AUTHORIZATION postgres; DROP ROLE IF EXISTS probe_login; CREATE ROLE probe_login LOGIN NOINHERIT; ${grants()} ${extra}`)
    }
    const cleanup = async (): Promise<void> => {
      await pg.exec('SET SESSION AUTHORIZATION postgres; REASSIGN OWNED BY probe_login TO app_owner; DROP OWNED BY probe_login; DROP ROLE IF EXISTS probe_login; SET SESSION AUTHORIZATION app_owner;')
    }
    /** 造出违规形状、按商户后台进程核对一次、清理掉；核对的结果原样带出来（after 是清理前要额外执行的 SQL） */
    const check = async (extra: string, after = ''): Promise<void> => {
      await base(extra)
      let failure: unknown = null
      try {
        await assertAppIdentity(await as('probe_login'), 'admin')
      } catch (e) {
        failure = e
      } finally {
        if (after) await pg.exec(`SET SESSION AUTHORIZATION postgres; ${after}`)
        await cleanup()
      }
      if (failure) throw failure
    }
    const currentDb = async (): Promise<string> => ((await pg.query<{ d: string }>('SELECT current_database() AS d')).rows[0] as { d: string }).d

    it('L1 L15 对应有的角色带 ADMIN OPTION（能把这个角色转授给别的登录角色）：拒绝', async () => {
      await expect(check('GRANT app_user TO probe_login WITH ADMIN OPTION;')).rejects.toThrow(REJECTED)
    })
    it('L15 被授予了参数权限（GRANT SET ON PARAMETER session_replication_role）：拒绝', async () => {
      await expect(check('GRANT SET ON PARAMETER session_replication_role TO probe_login;')).rejects.toThrow(REJECTED)
    })
    it('L1 L15 在 public 模式上有 CREATE 权限：拒绝', async () => {
      await expect(check('GRANT CREATE ON SCHEMA public TO probe_login;')).rejects.toThrow(REJECTED)
    })
    it('L15 在当前数据库上有 CREATE 权限：拒绝', async () => {
      const db = await currentDb()
      await expect(check(`GRANT CREATE ON DATABASE ${db} TO probe_login;`)).rejects.toThrow(REJECTED)
    })
    it('L1 L15 列级授权（GRANT SELECT (id) ON tenant）：拒绝', async () => {
      await expect(check('GRANT SELECT (id) ON tenant TO probe_login;')).rejects.toThrow(REJECTED)
    })
    it('L1 序列授权：拒绝', async () => {
      await expect(check('CREATE SEQUENCE public.l1_probe_seq; GRANT USAGE ON SEQUENCE public.l1_probe_seq TO probe_login;', 'DROP SEQUENCE IF EXISTS public.l1_probe_seq;')).rejects.toThrow(REJECTED)
    })
    it('L1 其他直接授权（函数的 EXECUTE、模式的 USAGE）：拒绝', async () => {
      await expect(check('GRANT EXECUTE ON FUNCTION app_tenant_id() TO probe_login;')).rejects.toThrow(REJECTED)
      await expect(check('GRANT USAGE ON SCHEMA public TO probe_login;')).rejects.toThrow(REJECTED)
    })
    it('L1 拥有运算符、排序规则这类不在原清单里的对象：拒绝', async () => {
      await expect(
        check(
          'CREATE OPERATOR public.<<<>>> (LEFTARG = int, RIGHTARG = int, FUNCTION = int4pl); ALTER OPERATOR public.<<<>>> (int, int) OWNER TO probe_login;',
          'DROP OPERATOR IF EXISTS public.<<<>>> (int, int);',
        ),
      ).rejects.toThrow(REJECTED)
      await expect(
        check('CREATE COLLATION public.l1_probe_coll FROM "C"; ALTER COLLATION public.l1_probe_coll OWNER TO probe_login;', 'DROP COLLATION IF EXISTS public.l1_probe_coll;'),
      ).rejects.toThrow(REJECTED)
    })
    it('L1 只放行当前数据库上的 CONNECT 与 TEMPORARY：直接授了这两项照样通过', async () => {
      const db = await currentDb()
      await expect(check(`GRANT CONNECT, TEMPORARY ON DATABASE ${db} TO probe_login;`)).resolves.toBeUndefined()
    })
    it('L1 别的数据库上的直接授权不在放行之列（GRANT CONNECT ON DATABASE template1）：拒绝', async () => {
      await expect(check('GRANT CONNECT ON DATABASE template1 TO probe_login;')).rejects.toThrow(REJECTED)
    })
  })

  it('被直接授予了表权限的登录角色被拒绝', async () => {
    await pg.exec('SET SESSION AUTHORIZATION app_owner; CREATE TABLE identity_probe (id int); GRANT SELECT ON identity_probe TO app_login_ops;')
    try {
      await expect(assertAppIdentity(await as('app_login_ops'), 'ops')).rejects.toThrow(/直接授予/)
    } finally {
      await pg.exec('SET SESSION AUTHORIZATION app_owner; DROP TABLE identity_probe;')
    }
  })
})

// ---------------------------------------------------------------- 第六轮（FRZ-03 r6）：G1、L1 预设参数、L6、L7

/**
 * 身份核对每一项的报错片段：已有各项以 connect.ts 现有措辞为准，“预设参数”“lc_messages”两项按第六轮决定 5、10。
 * 断言“只报这几项”时逐项看片段在不在，不按“；”切分——直接授权一项的括号说明里自带分号。
 */
const ITEM = {
  超级用户: /是超级用户/,
  绕过行级安全: /能绕过行级安全/,
  复制权限: /有复制权限/,
  默认继承: /会继承所属角色的权限/,
  继承: /不切角色就能直接用上/,
  建角色建库: /能建角色或建库/,
  ADMIN: /有 ADMIN OPTION/,
  参数权限: /被授予了参数权限/,
  模式CREATE: /能在模式 \[/,
  数据库CREATE: /能在当前数据库里建模式/,
  拥有表: /拥有 \d+ 张表/,
  拥有其他: /拥有 \d+ 个函数、模式、类型或数据库/,
  表权限: /被直接授予了表权限/,
  直接授权: /拥有或被直接授权的对象/,
  可切换: /可切换的角色/,
  切不到: /切不到 \[/,
  预设参数: /预设参数/,
  lc_messages: /lc_messages/,
} as const
type Item = keyof typeof ITEM

const dbName = async (): Promise<string> => ((await pg.query<{ d: string }>('SELECT current_database() AS d')).rows[0] as { d: string }).d
const probeGrants = (entry: DbEntry): string => DB_ENTRIES[entry].roles.map((r) => `GRANT ${r} TO probe_login WITH SET TRUE, INHERIT FALSE;`).join(' ')

/**
 * 在 entry 这类进程的基准形状（与它的登录角色同样的成员关系，能通过核对）上多执行 extra（超级用户身份），
 * 以 probe_login 按 entry 核对一次。返回核对抛出的错误，通过时返回 null；造形状本身出错则直接抛出。
 * 不论结果如何，都以超级用户执行 after，再删掉 probe_login（DROP OWNED 撤不掉授给 PUBLIC 的权限，要在 after 里撤）。
 */
async function probeOutcome(extra: string, opts: { after?: string; entry?: DbEntry } = {}): Promise<Error | null> {
  const entry = opts.entry ?? 'admin'
  try {
    await pg.exec(`SET SESSION AUTHORIZATION postgres; DROP ROLE IF EXISTS probe_login; CREATE ROLE probe_login LOGIN NOINHERIT; ${probeGrants(entry)} ${extra}`)
    try {
      await assertAppIdentity(await as('probe_login'), entry)
      return null
    } catch (e) {
      return e instanceof Error ? e : new Error(String(e))
    }
  } finally {
    await pg.exec(`SET SESSION AUTHORIZATION postgres; ${opts.after ?? ''}`)
    await pg.exec('SET SESSION AUTHORIZATION postgres; REASSIGN OWNED BY probe_login TO app_owner; DROP OWNED BY probe_login; DROP ROLE IF EXISTS probe_login; SET SESSION AUTHORIZATION app_owner;')
  }
}

/** 断言是被身份核对拒绝的，报出的恰好是 items 这几项（每项的片段都在，别的项的片段都不在）；返回报错原文 */
function expectOnly(err: Error | null, entry: DbEntry, items: Item[]): string {
  expect(err, '应当被身份核对拒绝').toBeInstanceOf(Error)
  const msg = (err as Error).message
  expect(msg).toContain(`数据库连接身份 probe_login 不能用于 ${entry} 进程`)
  for (const [name, re] of Object.entries(ITEM) as [Item, RegExp][]) {
    if (items.includes(name)) expect(msg, `应当报出“${name}”一项：${msg}`).toMatch(re)
    else expect(msg, `不应报出“${name}”一项：${msg}`).not.toMatch(re)
  }
  return msg
}

/** 键名作为一个完整的词出现在报错里（app.tenant_id 里的点按字面匹配；role 不能只是 session_replication_role 的一部分） */
const keyListed = (msg: string, key: string): boolean => new RegExp(`(^|[^A-Za-z0-9_.])${key.replace(/\./g, '\\.')}([^A-Za-z0-9_]|$)`).test(msg)

// 第五轮复核成立的第 1、3 条：直接授给 probe_login 的形状同时在 pg_shdepend 里留下 'a' 记录、被“直接授权”一项一并拦下，
// 钉不住专项检查。这里造只有这一项拦得下的形状（授给 PUBLIC 的不进 pg_shdepend），断言这一项自己的片段、且没有别的项。
describe('G1 只有这一项拦得下的形状：断言这一项自己的报错片段，且报错里没有别的项', () => {
  it('G1 模式 CREATE 经 PUBLIC（GRANT CREATE ON SCHEMA public TO PUBLIC）：只报模式 CREATE 一项', async () => {
    const err = await probeOutcome('GRANT CREATE ON SCHEMA public TO PUBLIC;', { after: 'REVOKE CREATE ON SCHEMA public FROM PUBLIC;' })
    const msg = expectOnly(err, 'admin', ['模式CREATE'])
    expect(msg).toMatch(/能在模式 \[[^\]]*public/)
  })

  it('G1 数据库 CREATE 经 PUBLIC（GRANT CREATE ON DATABASE 当前库 TO PUBLIC）：只报数据库 CREATE（建模式）一项', async () => {
    const db = await dbName()
    const err = await probeOutcome(`GRANT CREATE ON DATABASE "${db}" TO PUBLIC;`, { after: `REVOKE CREATE ON DATABASE "${db}" FROM PUBLIC;` })
    expectOnly(err, 'admin', ['数据库CREATE'])
  })

  it('G1 参数权限经 PUBLIC（GRANT SET ON PARAMETER session_replication_role TO PUBLIC）：只报参数权限一项', async () => {
    const err = await probeOutcome('GRANT SET ON PARAMETER session_replication_role TO PUBLIC;', { after: 'REVOKE SET ON PARAMETER session_replication_role FROM PUBLIC;' })
    const msg = expectOnly(err, 'admin', ['参数权限'])
    expect(msg).toContain('session_replication_role')
  })

  it('G1 当前库的 CONNECT 带转授权（GRANT CONNECT … TO probe_login WITH GRANT OPTION）：只报直接授权一项（只放行不带转授权的）', async () => {
    const db = await dbName()
    const err = await probeOutcome(`GRANT CONNECT ON DATABASE "${db}" TO probe_login WITH GRANT OPTION;`, { after: `REVOKE CONNECT ON DATABASE "${db}" FROM probe_login CASCADE;` })
    const msg = expectOnly(err, 'admin', ['直接授权'])
    expect(msg).toContain(db)
    expect(msg).toContain('（授权）')
  })

  // admin 这类单角色进程上，经中间角色拿到的 ADMIN 还会让可达角色对不上（被“可切换的角色”一项拦下）；
  // 所以按 worker 核对：中间角色 app_user 本身就是 worker 应有的角色，它对 app_platform 有 ADMIN OPTION，app_user 授给了 probe_login
  it('G1 经成员关系链间接拿到的 ADMIN OPTION（中间角色 app_user 对 app_platform 有 ADMIN OPTION，app_user 授给 probe_login）：按 worker 核对只报 ADMIN OPTION 一项', async () => {
    const err = await probeOutcome('GRANT app_platform TO app_user WITH ADMIN OPTION, INHERIT FALSE, SET FALSE;', { entry: 'worker', after: 'REVOKE app_platform FROM app_user;' })
    const msg = expectOnly(err, 'worker', ['ADMIN'])
    expect(msg).toMatch(/对 \[app_platform\] 有 ADMIN OPTION/)
  })

  it('G1 直接 GRANT CREATE ON DATABASE 当前库 TO probe_login：同时报数据库 CREATE 与直接授权两项（直接授权只放行 CONNECT 与 TEMPORARY）', async () => {
    const db = await dbName()
    const err = await probeOutcome(`GRANT CREATE ON DATABASE "${db}" TO probe_login;`, { after: `REVOKE CREATE ON DATABASE "${db}" FROM probe_login;` })
    const msg = expectOnly(err, 'admin', ['数据库CREATE', '直接授权'])
    expect(msg).toContain(db)
  })

  it('G1 清理后基准形状照样通过（admin 与 worker）', async () => {
    expect(await probeOutcome('')).toBeNull()
    expect(await probeOutcome('', { entry: 'worker' })).toBeNull()
  })
})

// 第六轮决定 5：残留检查只比较 source = 'session' 的设置，按角色或按库预设的 app.tenant_id 之类发现不了，
// 一旦写进去就是跨进程、跨重启的默认租户。身份核对加“预设参数”一项。
describe('L1 预设参数（pg_db_role_setting）', () => {
  const VALUE = '00000000-0000-4000-8000-00000000dead'
  const ROLE_BLACKLIST: [string, string][] = [
    ['role', "'app_user'"],
    ['session_authorization', "'app_user'"],
    ['search_path', "'pg_temp, public'"],
    ['session_replication_role', 'replica'],
    ['row_security', 'off'],
    ['default_transaction_read_only', 'on'],
    ['default_transaction_isolation', "'serializable'"],
  ]

  it('L1 预设参数 ALTER ROLE probe_login SET app.tenant_id：拒绝，报“预设参数”并列出键名，不列值', async () => {
    const err = await probeOutcome(`ALTER ROLE probe_login SET app.tenant_id = '${VALUE}';`)
    const msg = expectOnly(err, 'admin', ['预设参数'])
    expect(keyListed(msg, 'app.tenant_id'), msg).toBe(true)
    expect(msg).not.toContain(VALUE)
  })

  it('L1 预设参数 ALTER ROLE probe_login SET statement_timeout = 30s：通过', async () => {
    expect(await probeOutcome("ALTER ROLE probe_login SET statement_timeout = '30s';")).toBeNull()
  })

  it('L1 预设参数 登录角色自己的预设只用白名单里的键（statement_timeout、lock_timeout、idle_in_transaction_session_timeout、idle_session_timeout、transaction_timeout、work_mem、application_name、jit）：通过', async () => {
    const sets = ["statement_timeout = '30s'", "lock_timeout = '5s'", "idle_in_transaction_session_timeout = '60s'", "idle_session_timeout = '10min'", "transaction_timeout = '5min'", "work_mem = '8MB'", "application_name = 'platform-admin'", 'jit = off']
    expect(await probeOutcome(sets.map((s) => `ALTER ROLE probe_login SET ${s};`).join(' '))).toBeNull()
  })

  it('L1 预设参数 登录角色自己的预设用了白名单之外的键（synchronous_commit）：拒绝，列出键名', async () => {
    const err = await probeOutcome('ALTER ROLE probe_login SET synchronous_commit = off;')
    const msg = expectOnly(err, 'admin', ['预设参数'])
    expect(keyListed(msg, 'synchronous_commit'), msg).toBe(true)
  })

  it('L1 预设参数 登录角色自己的预设里每个危险键都拒绝（role、session_authorization、search_path、session_replication_role、row_security、default_transaction_read_only、default_transaction_isolation）', async () => {
    for (const [key, value] of ROLE_BLACKLIST) {
      const err = await probeOutcome(`ALTER ROLE probe_login SET ${key} = ${value};`)
      const msg = expectOnly(err, 'admin', ['预设参数'])
      expect(keyListed(msg, key), `${key}：${msg}`).toBe(true)
    }
  })

  it('L1 预设参数 登录角色限定在某个库的预设同样算，不论哪个库（IN DATABASE template1 SET app.tenant_id、IN DATABASE 当前库 SET search_path）：拒绝', async () => {
    const other = await probeOutcome(`ALTER ROLE probe_login IN DATABASE template1 SET app.tenant_id = '${VALUE}';`)
    const msg = expectOnly(other, 'admin', ['预设参数'])
    expect(keyListed(msg, 'app.tenant_id'), msg).toBe(true)
    expect(msg).not.toContain(VALUE)
    const db = await dbName()
    const here = await probeOutcome(`ALTER ROLE probe_login IN DATABASE "${db}" SET search_path = 'pg_temp, public';`)
    expect(keyListed(expectOnly(here, 'admin', ['预设参数']), 'search_path')).toBe(true)
  })

  it('L1 预设参数 ALTER DATABASE 当前库 SET app.user_id：拒绝，列出键名不列值', async () => {
    const db = await dbName()
    const v = '00000000-0000-4000-8000-00000000beef'
    const err = await probeOutcome(`ALTER DATABASE "${db}" SET app.user_id = '${v}';`, { after: `ALTER DATABASE "${db}" RESET ALL;` })
    const msg = expectOnly(err, 'admin', ['预设参数'])
    expect(keyListed(msg, 'app.user_id'), msg).toBe(true)
    expect(msg).not.toContain(v)
  })

  it('L1 预设参数 当前库的库级预设里每个危险键都拒绝（role、search_path、session_replication_role、row_security、default_transaction_read_only、default_transaction_isolation）', async () => {
    const db = await dbName()
    for (const [key, value] of ROLE_BLACKLIST.filter(([k]) => k !== 'session_authorization')) {
      const err = await probeOutcome(`ALTER DATABASE "${db}" SET ${key} = ${value};`, { after: `ALTER DATABASE "${db}" RESET ALL;` })
      const msg = expectOnly(err, 'admin', ['预设参数'])
      expect(keyListed(msg, key), `${key}：${msg}`).toBe(true)
    }
  })

  it('L1 预设参数 当前库的库级预设里不在黑名单的键（statement_timeout，以及白名单之外的 TimeZone）：通过（白名单只管登录角色自己的预设）', async () => {
    const db = await dbName()
    expect(await probeOutcome(`ALTER DATABASE "${db}" SET statement_timeout = '45s'; ALTER DATABASE "${db}" SET TimeZone = 'UTC';`, { after: `ALTER DATABASE "${db}" RESET ALL;` })).toBeNull()
  })

  it('L1 预设参数 别的库的库级预设（ALTER DATABASE template1 SET app.user_id）只作用于那个库：通过', async () => {
    expect(await probeOutcome("ALTER DATABASE template1 SET app.user_id = 'x';", { after: 'ALTER DATABASE template1 RESET ALL;' })).toBeNull()
  })
})

// 第六轮决定 9：other_deps 的 array_agg 以前按常量 1 排序（等于不排序），报错只列前 8 项，同一个库两次启动列出的可能不同
describe('L6 报错里列出的对象按描述文本排序', () => {
  it('L6 十张表乱序建、乱序授权给登录角色：直接授权一项列出的是名字排在前面的 8 张（l6_t_a … l6_t_h），并注明共 10 项', async () => {
    const order = ['j', 'c', 'h', 'a', 'f', 'b', 'i', 'e', 'd', 'g']
    const err = await probeOutcome(order.map((l) => `CREATE TABLE public.l6_t_${l} (id int); GRANT SELECT ON public.l6_t_${l} TO probe_login;`).join(' '), {
      after: order.map((l) => `DROP TABLE IF EXISTS public.l6_t_${l};`).join(' '),
    })
    expect(err).toBeInstanceOf(Error)
    const msg = (err as Error).message
    const part = /拥有或被直接授权的对象 \[([^\]]*)\]/.exec(msg)?.[1] ?? ''
    expect(part, msg).toMatch(/共 10 项/)
    expect([...part.matchAll(/l6_t_([a-j])/g)].map((m) => m[1]), msg).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'])
  })
})

// 第六轮决定 10：pg-protocol 只带出会被翻译的严重级别（S 字段），提交结果的分类依赖英文；身份核对要求 lc_messages 是 C、POSIX 或英文。
// PGlite 实测：默认 lc_messages 为 C（来源是配置文件），SET lc_messages 接受任意取值（不校验区域是否存在）。
describe('L7 服务器消息语言（lc_messages）', () => {
  it('L7 本测试引擎默认的 lc_messages 是 C，基准形状通过（对照）', async () => {
    expect((await pg.query<{ v: string }>("SELECT current_setting('lc_messages') AS v")).rows[0]?.v).toBe('C')
    expect(await probeOutcome('')).toBeNull()
  })

  it("L7 lc_messages = 'zh_CN.UTF-8'：拒绝，只报 lc_messages 一项，并说明要在服务器配置里设 lc_messages = 'C'", async () => {
    const err = await probeOutcome("SET lc_messages = 'zh_CN.UTF-8';", { after: 'RESET lc_messages;' })
    const msg = expectOnly(err, 'admin', ['lc_messages'])
    expect(msg).toMatch(/lc_messages\s*=\s*'C'/)
  })

  it("L7 lc_messages = 'de_DE.UTF-8'：拒绝", async () => {
    const err = await probeOutcome("SET lc_messages = 'de_DE.UTF-8';", { after: 'RESET lc_messages;' })
    expectOnly(err, 'admin', ['lc_messages'])
  })

  it('L7 lc_messages 是 C、POSIX，或以 en 开头（不区分大小写：en_US.UTF-8、EN_GB.utf8）：通过', async () => {
    for (const v of ['C', 'POSIX', 'en_US.UTF-8', 'EN_GB.utf8']) {
      expect(await probeOutcome(`SET lc_messages = '${v}';`, { after: 'RESET lc_messages;' }), v).toBeNull()
    }
  })
})

describe('口令摘要（SCRAM-SHA-256）', () => {
  it('和 PostgreSQL 自己算出来的一致：取它存的盐和轮数重算，逐字节相同', async () => {
    await pg.exec("SET SESSION AUTHORIZATION postgres; SET password_encryption = 'scram-sha-256'; CREATE ROLE scram_probe LOGIN PASSWORD 'correct horse 电池';")
    const stored = await pg.query<{ rolpassword: string }>("SELECT rolpassword FROM pg_authid WHERE rolname = 'scram_probe'")
    const verifier = stored.rows[0]?.rolpassword ?? ''
    expect(verifier).toMatch(/^SCRAM-SHA-256\$\d+:/)
    expect(scramMatches(verifier, 'correct horse 电池')).toBe(true)
    expect(scramMatches(verifier, 'correct horse')).toBe(false)
  })

  it('发给服务器的是摘要，服务器原样存下，不含明文', async () => {
    const sql = alterRolePasswordSql('scram_probe', 's3cret-pass')
    expect(sql).not.toContain('s3cret-pass')
    await pg.exec(`SET SESSION AUTHORIZATION postgres; ${sql}`)
    const stored = await pg.query<{ rolpassword: string }>("SELECT rolpassword FROM pg_authid WHERE rolname = 'scram_probe'")
    expect(sql).toContain(stored.rows[0]?.rolpassword)
    expect(scramMatches(stored.rows[0]?.rolpassword, 's3cret-pass')).toBe(true)
  })

  // 第四轮审查 L20：PostgreSQL 先对口令做 SASLprep（含 NFKC）再算摘要；不做规范化，全角字符的口令就对不上
  it('L20 口令先做 NFKC 规范化：全角字母数字的口令与 PostgreSQL 自己算出的摘要一致，规范化前后两种写法都匹配', async () => {
    const pw = 'Ｐａｓｓ１２３ ｗｏｒｄ 电池'
    expect(pw.normalize('NFKC')).toBe('Pass123 word 电池')
    await pg.exec(`SET SESSION AUTHORIZATION postgres; SET password_encryption = 'scram-sha-256'; CREATE ROLE scram_nfkc_probe LOGIN PASSWORD '${pw}';`)
    const stored = await pg.query<{ rolpassword: string }>("SELECT rolpassword FROM pg_authid WHERE rolname = 'scram_nfkc_probe'")
    const verifier = stored.rows[0]?.rolpassword ?? ''
    expect(verifier).toMatch(/^SCRAM-SHA-256\$\d+:/)
    expect(scramMatches(verifier, pw)).toBe(true)
    expect(scramMatches(verifier, pw.normalize('NFKC'))).toBe(true)
    expect(scramMatches(verifier, 'Pass123 word')).toBe(false)
  })

  it('每次生成的盐不同；角色名不合法或口令为空时拒绝', () => {
    expect(scramVerifier('x')).not.toBe(scramVerifier('x'))
    expect(() => alterRolePasswordSql("app_login'; DROP ROLE x; --", 'p')).toThrow(/角色名/)
    expect(() => scramVerifier('')).toThrow(/不能为空/)
  })
})

describe('登录角色的口令与全功能入口只给本机', () => {
  const all = { PG_APP_PASSWORD: 'p0', PG_EDGE_PASSWORD: 'p1', PG_ADMIN_PASSWORD: 'p2', PG_OPS_PASSWORD: 'p3', PG_WORKER_PASSWORD: 'p4' }
  it('显式 APP_PROFILE=local：五个登录角色都设口令，不禁止登录', () => {
    const plan = planLoginPasswords({ ...all, APP_PROFILE: 'local' })
    expect(plan.set.map(([r]) => r).sort()).toEqual(['app_login', 'app_login_admin', 'app_login_edge', 'app_login_ops', 'app_login_worker'])
    expect(plan.disable).toEqual([])
  })
  it('没设 APP_PROFILE 或不是 local：给 app_login 设口令被拒绝', () => {
    expect(() => planLoginPasswords(all)).toThrow(/app_login/)
    expect(() => planLoginPasswords({ ...all, APP_PROFILE: 'production' })).toThrow(/app_login/)
  })
  it('不是 local 且不给 app_login 口令：其余角色照常设口令，app_login 被禁止登录', () => {
    const { PG_APP_PASSWORD: _drop, ...rest } = all
    for (const env of [rest, { ...rest, APP_PROFILE: 'staging' }]) {
      const plan = planLoginPasswords(env)
      expect(plan.set.map(([r]) => r).sort()).toEqual(['app_login_admin', 'app_login_edge', 'app_login_ops', 'app_login_worker'])
      expect(plan.disable).toEqual(['app_login'])
    }
  })
  it('全功能入口 all 只在 APP_PROFILE=local 时可用（在连库之前就拒绝）', async () => {
    await expect(connectFromEnv({ entry: 'all', env: { DATABASE_URL: 'postgres://nobody@127.0.0.1:1/x', APP_PROFILE: 'production' } })).rejects.toThrow(/APP_PROFILE=local/)
    await expect(connectFromEnv({ entry: 'all', env: { DATABASE_URL: 'postgres://nobody@127.0.0.1:1/x' } })).rejects.toThrow(/APP_PROFILE=local/)
  })
})
