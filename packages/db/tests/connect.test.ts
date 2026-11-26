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
    it('拥有数据库：拒绝', async () => {
      const db = ((await pg.query<{ d: string }>('SELECT current_database() AS d')).rows[0] as { d: string }).d
      await base(`ALTER DATABASE ${db} OWNER TO probe_login;`)
      try {
        await expect(assertAppIdentity(await as('probe_login'), 'admin')).rejects.toThrow(/数据库/)
      } finally {
        await pg.exec(`SET SESSION AUTHORIZATION postgres; ALTER DATABASE ${db} OWNER TO postgres;`)
        await cleanup()
      }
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
