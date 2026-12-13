// FIX-DB-ENTRY 验收：生产进程的数据库入口必须把 entry 一路传到 createDb，入口守卫（程序会话 SYSTEM / BUYER、asSystem
// 只给 worker 与本机 all）才在真实进程里生效。期望值只取自任务契约：
//   1. connect.ts 导出 createEntryDb(driver, entry)，等价于 createDb(driver, { roles: DB_ENTRIES[entry].roles, entry })，
//      connectFromEnv 经它建 Db；
//   2. admin 入口：asTenant 的 SYSTEM / BUYER 被拒（“这个入口不允许租户内程序会话”），asSystem 被拒（“这个入口不允许系统员工账号”），
//      MEMBER 与 asAuth 照常；db.roles 等于 DB_ENTRIES.admin.roles；
//   3. edge、ops 同样拒绝程序会话与 asSystem；worker 允许 SYSTEM；
//   4. 拒绝发生在任何 SQL 发出之前（没开事务、没发查询）；
//   5. connectFromEnv 返回的 Db 真的带着 entry（经 vi.mock 替换 driver.ts 的 createPgPool / pgDriver 这条缝，不靠源码字符串匹配）。
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Driver, Queryable, QueryResult } from '../src/driver.ts'

const FAKE_URL = 'postgres://fix-db-entry.invalid/fake'

// vi.mock 会被提升到文件顶部，共享状态要用 vi.hoisted
const seam = vi.hoisted(() => ({
  /** connectFromEnv 拿到的驱动转发到这里（用例里换成 PGlite 的应用驱动或桩） */
  target: null as unknown as import('../src/driver.ts').Driver | null,
  transactions: 0,
  queries: 0,
  poolEnded: 0,
}))

vi.mock('../src/driver.ts', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../src/driver.ts')>()
  const FAKE = Symbol('fix-db-entry-fake-pool')
  return {
    ...orig,
    createPgPool(config: { connectionString?: string; application_name?: string }) {
      if (config?.connectionString !== FAKE_URL) return orig.createPgPool(config as never)
      const entry = String(config.application_name ?? '').replace(/^platform-/, '') as keyof typeof import('../src/entries.ts').DB_ENTRIES
      return {
        [FAKE]: true,
        entry,
        // 启动时的身份核对：返回一个“干净的登录角色”，可切换的角色恰好是这类进程的那几个
        async query() {
          const { DB_ENTRIES } = await import('../src/entries.ts')
          return {
            rows: [
              {
                login: DB_ENTRIES[entry]?.login ?? 'unknown',
                super: false,
                bypassrls: false,
                replication: false,
                inherit: false,
                createrole: false,
                createdb: false,
                owns_tables: 0,
                owns_other: 0,
                direct_grants: 0,
                member_of: [...(DB_ENTRIES[entry]?.roles ?? [])].sort(),
                inherited: null,
                not_settable: null,
                admin_of: null,
                param_grants: null,
                create_schemas: null,
                create_db: false,
                other_deps: null,
                presets: null,
                lc_messages: 'C',
                row_security: 'on',
                session_replication_role: 'origin',
              },
            ],
          }
        },
        async end() {
          seam.poolEnded++
        },
      }
    },
    pgDriver(pool: unknown, opts?: unknown) {
      if (!(pool && typeof pool === 'object' && FAKE in pool)) return orig.pgDriver(pool as never, opts as never)
      const fwd = (): import('../src/driver.ts').Driver => {
        if (!seam.target) throw new Error('测试没有设置 seam.target')
        return seam.target
      }
      const d: import('../src/driver.ts').Driver = {
        kind: 'pg',
        query: (text, params) => {
          seam.queries++
          return fwd().query(text, params)
        },
        exec: (sql) => fwd().exec(sql),
        execInTransaction: (sql) => fwd().execInTransaction(sql),
        transaction: (fn) => {
          seam.transactions++
          return fwd().transaction(fn)
        },
        withSessionLock: (key, fn) => fwd().withSessionLock(key, fn),
        close: async () => {},
      }
      return d
    },
  }
})

// 在 vi.mock 之后导入（vitest 会提升 mock，导入顺序只是可读性）
const connectModule = await import('../src/connect.ts')
const { DB_ENTRIES, connectFromEnv } = connectModule
const { createTestDb, testRange } = await import('../src/testing.ts')
type TestDb = Awaited<ReturnType<typeof createTestDb>>
type DbEntry = keyof typeof DB_ENTRIES

const createEntryDb = (connectModule as unknown as { createEntryDb?: (driver: Driver, entry: DbEntry) => import('../src/client.ts').Db }).createEntryDb

const T = 'fdbe0000-0000-4000-8000-00000000000a'
const U = 'fdbe0000-1111-4000-8000-00000000000a'
const PROGRAM_RE = /这个入口不允许租户内程序会话（SYSTEM \/ BUYER）/
const SYSTEM_RE = /这个入口不允许系统员工账号（asSystem）/

/** 桩驱动：记录有没有开事务、发查询；任何 SQL 都不该到这里 */
function spyDriver(): Driver & { calls: string[] } {
  const calls: string[] = []
  const fail = (what: string) => {
    calls.push(what)
    return Promise.reject(new Error(`桩驱动不该被调用：${what}`))
  }
  return {
    kind: 'pg',
    calls,
    query: <R>(text: string): Promise<QueryResult<R>> => fail(`query ${text}`) as Promise<QueryResult<R>>,
    exec: (sql: string) => fail(`exec ${sql}`) as Promise<void>,
    execInTransaction: (sql: string) => fail(`execInTransaction ${sql}`) as Promise<void>,
    transaction: <T>(_fn: (q: Queryable) => Promise<T>) => fail('transaction') as Promise<T>,
    withSessionLock: <T>() => fail('withSessionLock') as Promise<T>,
    close: async () => {},
  }
}

const noop = async () => 'ran'
const sysCtx = { workflowKey: 'fix.db_entry', runId: 'run-1', tenantId: T }

describe('FIX-DB-ENTRY createEntryDb 的接口与入口守卫（桩驱动，不发 SQL）', () => {
  it('FIX-DB-ENTRY connect.ts 导出 createEntryDb 函数', () => {
    expect(typeof createEntryDb).toBe('function')
  })

  it('FIX-DB-ENTRY 每个入口的 db.roles 等于 DB_ENTRIES[entry].roles', () => {
    for (const entry of Object.keys(DB_ENTRIES) as DbEntry[]) {
      const db = createEntryDb!(spyDriver(), entry)
      expect([...db.roles].sort(), entry).toEqual([...DB_ENTRIES[entry].roles].sort())
    }
    expect([...createEntryDb!(spyDriver(), 'admin').roles].sort()).toEqual(['app_auth', 'app_user'])
  })

  for (const entry of ['admin', 'edge', 'ops'] as const) {
    it(`FIX-DB-ENTRY ${entry} 入口：asTenant 的 SYSTEM、BUYER 被拒，且一条 SQL 都没发`, async () => {
      const d = spyDriver()
      const db = createEntryDb!(d, entry)
      await expect(db.asTenant({ tenantId: T, actor: 'SYSTEM' }, noop)).rejects.toThrow(PROGRAM_RE)
      await expect(db.asTenant({ tenantId: T, actor: 'BUYER' }, noop)).rejects.toThrow(PROGRAM_RE)
      expect(d.calls).toEqual([])
    })

    it(`FIX-DB-ENTRY ${entry} 入口：asSystem 被拒，且一条 SQL 都没发`, async () => {
      const d = spyDriver()
      const db = createEntryDb!(d, entry)
      await expect(db.asSystem(sysCtx, noop)).rejects.toThrow(SYSTEM_RE)
      await expect(db.asSystem({ workflowKey: 'fix.db_entry', runId: 'run-2' }, noop)).rejects.toThrow(SYSTEM_RE)
      expect(d.calls).toEqual([])
    })
  }

  it('FIX-DB-ENTRY worker 入口：SYSTEM 会话与 asSystem 不被入口守卫拦（会走到驱动开事务）', async () => {
    const d = spyDriver()
    const db = createEntryDb!(d, 'worker')
    // 桩驱动拒绝一切，所以这里失败的原因只能是“桩驱动被调用”，而不是入口守卫
    await expect(db.asTenant({ tenantId: T, actor: 'SYSTEM' }, noop)).rejects.toThrow(/桩驱动不该被调用：transaction/)
    await expect(db.asSystem(sysCtx, noop)).rejects.toThrow(/桩驱动不该被调用：transaction/)
    expect(d.calls).toEqual(['transaction', 'transaction'])
  })
})

describe('FIX-DB-ENTRY connectFromEnv 经入口建 Db（替换连接池与驱动，身份核对照常执行）', () => {
  const env = (extra: Record<string, string> = {}) => ({ DATABASE_URL: FAKE_URL, APP_PROFILE: 'production', ...extra }) as NodeJS.ProcessEnv

  it('FIX-DB-ENTRY connectFromEnv(admin)：db.roles 是 admin 的角色，SYSTEM / BUYER / asSystem 被拒且没开事务、没发查询', async () => {
    seam.target = spyDriver()
    seam.transactions = 0
    seam.queries = 0
    const db = await connectFromEnv({ entry: 'admin', env: env() })
    expect([...db.roles].sort()).toEqual([...DB_ENTRIES.admin.roles].sort())
    await expect(db.asTenant({ tenantId: T, actor: 'SYSTEM' }, noop)).rejects.toThrow(PROGRAM_RE)
    await expect(db.asTenant({ tenantId: T, actor: 'BUYER' }, noop)).rejects.toThrow(PROGRAM_RE)
    await expect(db.asSystem(sysCtx, noop)).rejects.toThrow(SYSTEM_RE)
    expect(seam.transactions).toBe(0)
    expect(seam.queries).toBe(0)
    expect((seam.target as ReturnType<typeof spyDriver>).calls).toEqual([])
  })

  for (const entry of ['edge', 'ops'] as const) {
    it(`FIX-DB-ENTRY connectFromEnv(${entry})：程序会话与 asSystem 被拒且没开事务`, async () => {
      seam.target = spyDriver()
      seam.transactions = 0
      const db = await connectFromEnv({ entry, env: env() })
      expect([...db.roles].sort()).toEqual([...DB_ENTRIES[entry].roles].sort())
      // edge 没有 app_user 角色：即使入口守卫失效也会被角色检查拦下，但必须是入口守卫的报错（先于角色检查、先于 SQL）
      await expect(db.asTenant({ tenantId: T, actor: 'SYSTEM' }, noop)).rejects.toThrow(PROGRAM_RE)
      await expect(db.asSystem(sysCtx, noop)).rejects.toThrow(SYSTEM_RE)
      expect(seam.transactions).toBe(0)
    })
  }

  it('FIX-DB-ENTRY connectFromEnv(worker)：SYSTEM 会话与 asSystem 越过入口守卫，走到驱动开事务', async () => {
    seam.target = spyDriver()
    seam.transactions = 0
    const db = await connectFromEnv({ entry: 'worker', env: env() })
    await expect(db.asTenant({ tenantId: T, actor: 'SYSTEM' }, noop)).rejects.toThrow(/桩驱动不该被调用：transaction/)
    await expect(db.asSystem(sysCtx, noop)).rejects.toThrow(/桩驱动不该被调用：transaction/)
    expect(seam.transactions).toBe(2)
  })
})

// 真库语义（PGlite）：admin 入口的 MEMBER 与 asAuth 照常；worker 的 SYSTEM 会话真能进租户。要全部迁移（app_auth、成员表）
describe.skipIf(testRange() !== null)('FIX-DB-ENTRY 入口在 PGlite 上的行为', () => {
  let t: TestDb
  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
        ('${T}', 'fix-db-entry-a', 'Fix Entry A', '入口甲', 'MY', 'lighting', '1.0');
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ('${U}', 'fix-db-entry@example.com', '甲老板', now());
      INSERT INTO membership (tenant_id, user_id, role) VALUES ('${T}', '${U}', 'OWNER');
      RESET ROLE;`)
  })
  afterAll(async () => {
    await t?.close()
  })

  const who = (tx: Queryable) =>
    tx
      .query<{ role: string; tid: string | null; uid: string | null; program: boolean }>(
        `SELECT current_user::text AS role, app_tenant_id()::text AS tid, app_user_id()::text AS uid, app_is_program_session() AS program`,
      )
      .then((r) => r.rows[0])

  it('FIX-DB-ENTRY createEntryDb(admin)：MEMBER 会话照常进自己的租户', async () => {
    const db = createEntryDb!(t.appDriver, 'admin')
    expect(await db.asTenant({ tenantId: T, userId: U, actor: 'MEMBER' }, who)).toEqual({ role: 'app_user', tid: T, uid: U, program: false })
  })

  it('FIX-DB-ENTRY createEntryDb(admin)：asAuth 照常（切到 app_auth）', async () => {
    const db = createEntryDb!(t.appDriver, 'admin')
    const r = await db.asAuth({ lookup: { email: 'fix-db-entry@example.com' } }, (tx) => tx.query<{ role: string }>('SELECT current_user::text AS role'))
    expect(r.rows[0]?.role).toBe('app_auth')
  })

  it('FIX-DB-ENTRY createEntryDb(admin)：SYSTEM 会话在真库上被拒，没有越过成员核对读到租户', async () => {
    const db = createEntryDb!(t.appDriver, 'admin')
    let ran = false
    await expect(
      db.asTenant({ tenantId: T, actor: 'SYSTEM' }, async (tx) => {
        ran = true
        return who(tx)
      }),
    ).rejects.toThrow(PROGRAM_RE)
    expect(ran).toBe(false)
  })

  it('FIX-DB-ENTRY createEntryDb(worker)：SYSTEM 会话能进租户，是程序会话', async () => {
    const db = createEntryDb!(t.appDriver, 'worker')
    expect(await db.asTenant({ tenantId: T, actor: 'SYSTEM' }, who)).toEqual({ role: 'app_user', tid: T, uid: null, program: true })
  })

  it('FIX-DB-ENTRY connectFromEnv(admin) 转发到 PGlite：MEMBER 照常、SYSTEM 被拒；connectFromEnv(worker)：SYSTEM 照常', async () => {
    seam.target = t.appDriver
    const env = { DATABASE_URL: FAKE_URL, APP_PROFILE: 'production' } as NodeJS.ProcessEnv
    const admin = await connectFromEnv({ entry: 'admin', env })
    expect((await admin.asTenant({ tenantId: T, userId: U, actor: 'MEMBER' }, who))?.uid).toBe(U)
    await expect(admin.asTenant({ tenantId: T, actor: 'SYSTEM' }, who)).rejects.toThrow(PROGRAM_RE)
    const worker = await connectFromEnv({ entry: 'worker', env })
    expect((await worker.asTenant({ tenantId: T, actor: 'SYSTEM' }, who))?.program).toBe(true)
  })
})
