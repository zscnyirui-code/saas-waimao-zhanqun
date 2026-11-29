// 事务结束后的残留检查：哪些算残留、哪些不算（FRZ-03 第四轮审查 L2、L4、L11、L18）。
// 每组用例用自己的测试库：修复之前，PGlite 唯一的会话被污染后会连累同一个库上之后的所有事务。
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { APP_KEYS, ConnectionStateError, dirty, parseSettings, pgliteDriver, pgliteTypeOptions, SESSION_SETTINGS_SQL, TRANSACTION_ONLY_APP_KEYS } from '../src/driver.ts'
import { MIGRATIONS_DIR } from '../src/migrations.ts'
import { createTestDb, type TestDb, type TestEngine, testEngine } from '../src/testing.ts'

const A = '00000000-0000-4000-8000-0000000000a1'
const ENGINES: TestEngine[] = testEngine() === 'real' ? ['real'] : ['pglite', 'bridge']

async function seeded(engine: TestEngine): Promise<TestDb> {
  const t = await createTestDb({ engine })
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
      ('${A}','tenant-a','A Co','甲公司','MY','lighting','1.0');
    RESET ROLE;`)
  return t
}

const write = (t: TestDb, message: string) =>
  t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query<{ ok: number }>("INSERT INTO inquiry (tenant_id, channel, message) VALUES ($1, 'WEB_FORM', $2) RETURNING 1 AS ok", [A, message]))
const readOnlyNow = (t: TestDb) => t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query<{ ro: string }>("SELECT current_setting('transaction_read_only') AS ro"))

describe.each(ENGINES)('L2 事务级参数不是会话残留（%s）', (engine) => {
  let t: TestDb
  beforeAll(async () => {
    t = await seeded(engine)
  })
  afterAll(async () => {
    await t.close()
  })

  // 放在最前面：在还没被污染的会话上确认 default_transaction_* 仍在比较之列
  it('L2 会话级的 SET SESSION CHARACTERISTICS 仍会被发现（default_transaction_read_only），之后的事务照常可写', async () => {
    const err = await t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query('SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY')).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ConnectionStateError)
    expect((err as Error).message).toMatch(/default_transaction_read_only/)
    expect((await write(t, 'after-session-characteristics')).rows[0]?.ok).toBe(1)
    expect((await readOnlyNow(t)).rows[0]?.ro).toBe('off')
  })

  it('L2 回调里 SET TRANSACTION READ ONLY（不带 LOCAL）不报错、确实生效；之后的事务照常，而且不是只读的', async () => {
    const seen = await t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, async (tx) => {
      await tx.query('SELECT 1')
      await tx.query('SET TRANSACTION READ ONLY')
      return (await tx.query<{ ro: string }>("SELECT current_setting('transaction_read_only') AS ro")).rows[0]?.ro
    })
    expect(seen).toBe('on')
    for (let i = 0; i < 3; i++) {
      const r = await t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query<{ one: number }>('SELECT 1 AS one'))
      expect(r.rows[0]?.one).toBe(1)
    }
    expect((await write(t, 'after-set-transaction-read-only')).rows[0]?.ok).toBe(1)
    expect((await readOnlyNow(t)).rows[0]?.ro).toBe('off')
  })

  it('L2 回调里 SET TRANSACTION READ WRITE 不报错，之后的事务照常', async () => {
    await expect(
      t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, async (tx) => {
        await tx.query('SELECT 1')
        await tx.query('SET TRANSACTION READ WRITE')
      }),
    ).resolves.toBeUndefined()
    expect((await write(t, 'after-set-transaction-read-write')).rows[0]?.ok).toBe(1)
  })

  it('L2 事务开头 SET TRANSACTION ISOLATION LEVEL SERIALIZABLE, READ ONLY, DEFERRABLE（三个事务级参数都动了）不报错，之后的事务照常', async () => {
    const seen = await t.appDriver.transaction(async (q) => {
      await q.query('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE, READ ONLY, DEFERRABLE')
      return (await q.query<{ iso: string; ro: string; d: string }>("SELECT current_setting('transaction_isolation') AS iso, current_setting('transaction_read_only') AS ro, current_setting('transaction_deferrable') AS d")).rows[0]
    })
    expect(seen).toEqual({ iso: 'serializable', ro: 'on', d: 'on' })
    // 下一个事务回到各自的默认值（default_transaction_*），不带上一个事务的设置
    const next = await t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) =>
      tx.query<{ iso: string; diso: string; ro: string; d: string; dd: string }>(
        "SELECT current_setting('transaction_isolation') AS iso, current_setting('default_transaction_isolation') AS diso, current_setting('transaction_read_only') AS ro, current_setting('transaction_deferrable') AS d, current_setting('default_transaction_deferrable') AS dd",
      ),
    )
    const row = next.rows[0] as { iso: string; diso: string; ro: string; d: string; dd: string }
    expect(row.iso).toBe(row.diso)
    expect(row.d).toBe(row.dd)
    expect(row.ro).toBe('off')
    expect((await write(t, 'after-set-transaction-isolation')).rows[0]?.ok).toBe(1)
  })
})

describe.each(ENGINES)('L4 L11 临时模式里的任何对象都算残留（%s）', (engine) => {
  let t: TestDb
  beforeAll(async () => {
    t = await seeded(engine)
  })
  afterAll(async () => {
    await t.close()
  })

  const cases: [string, string, string][] = [
    ['临时域', 'CREATE DOMAIN pg_temp.l4_dom AS int', 'SELECT count(*)::int AS n FROM pg_catalog.pg_type WHERE typnamespace = pg_catalog.pg_my_temp_schema()'],
    ['临时枚举类型', "CREATE TYPE pg_temp.l4_enum AS ENUM ('a', 'b')", 'SELECT count(*)::int AS n FROM pg_catalog.pg_type WHERE typnamespace = pg_catalog.pg_my_temp_schema()'],
    ['临时运算符', 'CREATE OPERATOR pg_temp.<<<>>> (LEFTARG = int, RIGHTARG = int, FUNCTION = int4pl)', 'SELECT count(*)::int AS n FROM pg_catalog.pg_operator WHERE oprnamespace = pg_catalog.pg_my_temp_schema()'],
    ['临时排序规则', 'CREATE COLLATION pg_temp.l4_coll FROM "C"', 'SELECT count(*)::int AS n FROM pg_catalog.pg_collation WHERE collnamespace = pg_catalog.pg_my_temp_schema()'],
  ]
  for (const [label, ddl, probe] of cases) {
    it(`L4 L11 ${label}留在连接上会被发现（数据已提交），下一个事务里看不到它`, async () => {
      const err = await t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query(ddl)).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(ConnectionStateError)
      expect((err as ConnectionStateError).committed).toBe(true)
      expect((err as Error).message).toMatch(/临时/)
      const r = await t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query<{ n: number }>(probe))
      expect(r.rows[0]?.n).toBe(0)
    })
  }

  it('L11 APP_KEYS 列出的每个键，会话级地设了都会被发现，下一个事务读不到那个值', async () => {
    expect(Array.isArray(APP_KEYS)).toBe(true)
    const leaked = 'l11-leak-probe-0123456789abcdef'
    for (const key of APP_KEYS) {
      const err = await t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query('SELECT set_config($1, $2, false)', [key, leaked])).catch((e: unknown) => e)
      expect(err, key).toBeInstanceOf(ConnectionStateError)
      expect((err as Error).message, key).toContain(key)
      const seen = await t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query<{ v: string }>("SELECT coalesce(current_setting($1, true), '') AS v", [key]))
      expect(seen.rows[0]?.v, key).not.toBe(leaked)
    }
  })
})

describe('L11 迁移里策略和函数读的 app.* 键都在残留检查之内', () => {
  // 只在事务内使用、事务结束即失效的键：不经过带上下文的事务，残留检查管不到，所以单独列出并写明理由。
  //   app.migration_token  迁移器自己的暗号：同一个 exec 的 BEGIN…COMMIT 里 set_config(…, true) 设下、在同一个事务里读，事务结束即失效
  const TX_ONLY_KEYS = new Set(['app.migration_token'])

  it('L11 扫描 migrations 里所有 current_setting(\'app.…\') 用到的键：要么在 APP_KEYS 里，要么在“只在事务内使用”的清单里', () => {
    const used = new Map<string, Set<string>>()
    for (const name of readdirSync(MIGRATIONS_DIR).filter((n) => n.endsWith('.sql'))) {
      const sql = readFileSync(join(MIGRATIONS_DIR, name), 'utf8')
      for (const m of sql.matchAll(/current_setting\s*\(\s*'(app\.[^']+)'/gi)) {
        const key = m[1] as string
        if (!used.has(key)) used.set(key, new Set())
        used.get(key)?.add(name)
      }
    }
    // 至少能扫到基线里租户上下文的那几个键，说明扫描本身有效
    expect([...used.keys()]).toEqual(expect.arrayContaining(['app.tenant_id', 'app.user_id', 'app.staff_id', 'app.access_reason']))
    expect(Array.isArray(APP_KEYS)).toBe(true)
    const checked = new Set<string>(APP_KEYS as readonly string[])
    const outside = [...used].filter(([key]) => !checked.has(key) && !TX_ONLY_KEYS.has(key)).map(([key, files]) => `${key}（${[...files].join('、')}）`)
    expect(outside, '这些 app.* 键被迁移读取，却不在 APP_KEYS 里：会话级地设了会原样带给同一条连接上的下一个请求').toEqual([])
  })

  // 第六轮决定 3：上面自带的 TX_ONLY_KEYS 保留作独立守卫，同时要求它与 driver.ts 导出的清单一致
  it('G3 测试自带的 TX_ONLY_KEYS 与 driver.ts 导出的 TRANSACTION_ONLY_APP_KEYS 集合相等', () => {
    expect(Array.isArray(TRANSACTION_ONLY_APP_KEYS)).toBe(true)
    expect([...new Set<string>(TRANSACTION_ONLY_APP_KEYS)].sort()).toEqual([...TX_ONLY_KEYS].sort())
    expect(TRANSACTION_ONLY_APP_KEYS.length, 'TRANSACTION_ONLY_APP_KEYS 里不应有重复的键').toBe(TX_ONLY_KEYS.size)
  })
})

// ---------------------------------------------------------------- G2：SESSION_SETTINGS_SQL 的两个过滤条件（第五轮复核成立的第 2、4 条）

describe('G2 SESSION_SETTINGS_SQL 用替身表核对：只取 session 来源，只排除三个事务级参数', () => {
  let pg: PGlite
  beforeAll(async () => {
    pg = new PGlite()
    await pg.waitReady
  })
  afterAll(async () => {
    await pg.close()
  })

  // 每种来源各一行（只有 session 来源的应当参与比较），外加 session 来源的六个事务相关参数
  const ROWS: [name: string, setting: string, source: string][] = [
    ['search_path', 'pg_temp, public', 'session'],
    ['log_min_messages', 'warning', 'configuration file'],
    ['client_encoding', 'UTF8', 'client'],
    ['wal_buffers', '512', 'override'],
    ['enable_seqscan', 'on', 'default'],
    ['work_mem', '8MB', 'database'],
    ['statement_timeout', '30s', 'user'],
    ['TimeZone', 'UTC', 'environment variable'],
    ['port', '5432', 'command line'],
    ['transaction_isolation', 'serializable', 'session'],
    ['transaction_read_only', 'on', 'session'],
    ['transaction_deferrable', 'on', 'session'],
    ['default_transaction_read_only', 'on', 'session'],
    ['default_transaction_isolation', 'serializable', 'session'],
    ['default_transaction_deferrable', 'on', 'session'],
  ]
  const TX_LEVEL = new Set(['transaction_isolation', 'transaction_read_only', 'transaction_deferrable'])
  const lit = (s: string): string => `'${s.replace(/'/g, "''")}'`

  it('G2 把唯一的 pg_catalog.pg_settings 换成 (VALUES …) AS s(name, setting, source)：结果恰好是 source 为 session、且不是 transaction_isolation/read_only/deferrable 的行', async () => {
    expect(SESSION_SETTINGS_SQL.split('pg_catalog.pg_settings').length, 'SESSION_SETTINGS_SQL 里应当恰好出现一次 pg_catalog.pg_settings').toBe(2)
    const fake = `(VALUES ${ROWS.map(([n, v, s]) => `(${lit(n)}, ${lit(v)}, ${lit(s)})`).join(', ')}) AS s(name, setting, source)`
    const r = await pg.query<{ settings: string }>(`SELECT ${SESSION_SETTINGS_SQL.replace('pg_catalog.pg_settings', fake)} AS settings`)
    const got = String(r.rows[0]?.settings ?? '')
      .split('\n')
      .filter(Boolean)
      .sort()
    const expected = ROWS.filter(([n, , s]) => s === 'session' && !TX_LEVEL.has(n))
      .map(([n, v]) => `${n}=${v}`)
      .sort()
    expect(expected).toEqual(['default_transaction_deferrable=on', 'default_transaction_isolation=serializable', 'default_transaction_read_only=on', 'search_path=pg_temp, public'])
    expect(got).toEqual(expected)
  })
})

describe.each(ENGINES)('G2 会话级的 SET SESSION CHARACTERISTICS（隔离级别、DEFERRABLE）会被发现（%s）', (engine) => {
  let t: TestDb
  beforeAll(async () => {
    t = await seeded(engine)
  })
  afterAll(async () => {
    await t.close()
  })
  const defaults = () =>
    t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) =>
      tx.query<{ iso: string; diso: string; dd: string }>(
        "SELECT current_setting('transaction_isolation') AS iso, current_setting('default_transaction_isolation') AS diso, current_setting('default_transaction_deferrable') AS dd",
      ),
    )

  it('G2 回调里 SET SESSION CHARACTERISTICS AS TRANSACTION ISOLATION LEVEL SERIALIZABLE：报 ConnectionStateError（default_transaction_isolation），之后的事务回到 read committed', async () => {
    const err = await t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query('SET SESSION CHARACTERISTICS AS TRANSACTION ISOLATION LEVEL SERIALIZABLE')).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ConnectionStateError)
    expect((err as Error).message).toMatch(/default_transaction_isolation/)
    expect((await defaults()).rows[0]).toEqual({ iso: 'read committed', diso: 'read committed', dd: 'off' })
    expect((await write(t, 'after-g2-isolation')).rows[0]?.ok).toBe(1)
  })

  it('G2 回调里 SET SESSION CHARACTERISTICS AS TRANSACTION DEFERRABLE：报 ConnectionStateError（default_transaction_deferrable），之后的事务不带它', async () => {
    const err = await t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query('SET SESSION CHARACTERISTICS AS TRANSACTION DEFERRABLE')).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ConnectionStateError)
    expect((err as Error).message).toMatch(/default_transaction_deferrable/)
    expect((await defaults()).rows[0]).toEqual({ iso: 'read committed', diso: 'read committed', dd: 'off' })
    expect((await write(t, 'after-g2-deferrable')).rows[0]?.ok).toBe(1)
  })
})

// ---------------------------------------------------------------- L9：pglite 驱动回滚路径上的残留检查、读状态失败后的会话复位

/** 轮询一个计数直到为 0（真实库上被丢弃的连接要等后端进程退出才放锁），最多 5 秒；返回最后一次的值 */
async function untilZero(read: () => Promise<number>): Promise<number> {
  let n = -1
  for (let i = 0; i < 50; i++) {
    n = await read()
    if (n === 0) break
    await new Promise((r) => setTimeout(r, 100))
  }
  return n
}

describe.each(ENGINES)('L9 回调抛错走回滚路径时同样查残留（%s；pglite 只有一个共享会话）', (engine) => {
  let t: TestDb
  beforeAll(async () => {
    t = await seeded(engine)
  })
  afterAll(async () => {
    await t.close()
  })
  const advisoryLocks = (key: number) => async (): Promise<number> =>
    (await t.admin.query<{ n: number }>("SELECT count(*)::int AS n FROM pg_catalog.pg_locks WHERE locktype = 'advisory' AND objid = $1", [key])).rows[0]?.n ?? -1
  const nextIsClean = async (): Promise<void> => {
    for (let i = 0; i < 3; i++) {
      const r = await t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) =>
        tx.query<{ st: string; p: number }>("SELECT current_setting('statement_timeout') AS st, (SELECT count(*)::int FROM pg_catalog.pg_prepared_statements WHERE name LIKE 'l9\\_%') AS p"),
      )
      expect(r.rows[0]?.st).not.toBe('4321ms')
      expect(r.rows[0]?.p).toBe(0)
    }
    expect((await write(t, `after-l9-${Date.now()}`)).rows[0]?.ok).toBe(1)
  }
  /** 残留被清掉（调用方拿到回调自己抛的错）或被报出（ConnectionStateError），两种都可以 */
  const expectCleanedOrReported = (err: unknown, probe: string): void => {
    expect(err).toBeInstanceOf(Error)
    expect(err instanceof ConnectionStateError || (err as Error).message.includes(probe), String(err)).toBe(true)
  }

  it('L9 回调里设了会话级参数、拿了会话级咨询锁之后抛错：锁被释放，参数不带给下一个事务，下一个事务照常', async () => {
    const probe = '探针：L9 设参数、持锁之后回调抛错'
    const err = await t.db
      .asTenant({ tenantId: A, actor: 'SYSTEM' }, async (tx) => {
        await tx.query('SET statement_timeout = 4321')
        await tx.query('SELECT pg_advisory_lock(919191)')
        throw new Error(probe)
      })
      .catch((e: unknown) => e)
    expectCleanedOrReported(err, probe)
    expect(await untilZero(advisoryLocks(919191))).toBe(0)
    await nextIsClean()
  })

  it('L9 回调里 PREPARE 之后抛错：预备语句不带给下一个事务，下一个事务照常', async () => {
    const probe = '探针：L9 PREPARE 之后回调抛错'
    const err = await t.db
      .asTenant({ tenantId: A, actor: 'SYSTEM' }, async (tx) => {
        await tx.query('PREPARE l9_probe AS SELECT 1')
        throw new Error(probe)
      })
      .catch((e: unknown) => e)
    expectCleanedOrReported(err, probe)
    await nextIsClean()
  })
})

describe('L9 pglite 驱动：读连接状态失败之后也要把会话复位（只有一个会话，不复位就带给下一个事务）', () => {
  let real: PGlite
  beforeAll(async () => {
    real = new PGlite({ ...pgliteTypeOptions })
    await real.waitReady
  })
  afterAll(async () => {
    await real.close()
  })

  /** 包一层假 db：verb（COMMIT 或 ROLLBACK）执行完之后的下一次调用（状态查询）抛一次错，之后一切照常 */
  const failingAfter = (verb: RegExp) => {
    let armed = true
    let failNext = false
    const injected = new Error('探针：L9 结束事务之后读连接状态失败')
    const fail = (): void => {
      if (failNext) {
        failNext = false
        throw injected
      }
    }
    const fake = {
      query: async (text: string, params?: unknown[], opts?: unknown) => {
        fail()
        return real.query(text, params, opts as never)
      },
      exec: async (sql: string, opts?: unknown) => {
        fail()
        const r = await real.exec(sql, opts as never)
        if (armed && verb.test(sql)) {
          armed = false
          failNext = true
        }
        return r
      },
      close: async () => {},
    }
    return { driver: pgliteDriver(fake as unknown as PGlite), injected, fired: () => !armed }
  }
  const residue = async (driver: ReturnType<typeof pgliteDriver>) =>
    driver.transaction(
      async (q) =>
        (
          await q.query<{ st: string; tmp: number; locks: number }>(
            "SELECT current_setting('statement_timeout') AS st, (SELECT count(*)::int FROM pg_catalog.pg_class WHERE relnamespace = pg_catalog.pg_my_temp_schema()) AS tmp, (SELECT count(*)::int FROM pg_catalog.pg_locks WHERE locktype = 'advisory' AND pid = pg_catalog.pg_backend_pid()) AS locks",
          )
        ).rows[0],
    )

  it('L9 提交之后读状态失败：报 ConnectionStateError（committed 为真）；留下的会话级参数、临时表、咨询锁都被复位，下一个事务照常', async () => {
    const { driver, injected, fired } = failingAfter(/^\s*COMMIT\s*;?\s*$/i)
    const err = await driver
      .transaction(async (q) => {
        await q.query('SET statement_timeout = 4321')
        await q.query('CREATE TEMP TABLE l9_tmp (x int)')
        await q.query('SELECT pg_advisory_lock(929292)')
      })
      .catch((e: unknown) => e)
    expect(fired()).toBe(true)
    expect(err).toBeInstanceOf(ConnectionStateError)
    expect((err as ConnectionStateError).committed).toBe(true)
    expect((err as Error).cause === injected || (err as Error).message.includes(injected.message)).toBe(true)
    await expect(residue(driver)).resolves.toEqual({ st: '0', tmp: 0, locks: 0 })
  })

  it('L9 回调抛错、回滚之后读状态失败：调用方拿到回调的错误；会话级咨询锁被复位，下一个事务照常', async () => {
    const { driver, fired } = failingAfter(/^\s*ROLLBACK\s*;?\s*$/i)
    const probe = '探针：L9 持锁之后回调抛错（回滚后读状态失败）'
    const err = await driver
      .transaction(async (q) => {
        await q.query('SELECT pg_advisory_lock(939393)')
        throw new Error(probe)
      })
      .catch((e: unknown) => e)
    expect(fired()).toBe(true)
    expect(err).toBeInstanceOf(Error)
    expect(err instanceof ConnectionStateError || (err as Error).message.includes(probe), String(err)).toBe(true)
    await expect(residue(driver)).resolves.toEqual({ st: '0', tmp: 0, locks: 0 })
  })
})

// ---------------------------------------------------------------- 纯函数：dirty 与 parseSettings（L18）

/** 现有状态行的形状（STATE_SQL 的各列）；这里只动用例关心的那一列，其余都是“没有残留”的值 */
const cleanRow = (over: Record<string, string | number> = {}): Record<string, string | number> => ({
  role: 'none',
  ...Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`a${i}`, ''])),
  temp_objects: 0,
  cursors: 0,
  listening: 0,
  advisory_locks: 0,
  prepared: 0,
  settings: '',
  ...over,
})

describe('L18 残留比较的纯函数', () => {
  it('L18 parseSettings：一行一个 name=value，值里可以再有等号，空行跳过', () => {
    const m = parseSettings('DateStyle=ISO, MDY\nsearch_path=public, pg_temp\n\napplication_name=a=b')
    expect([...m.entries()]).toEqual([
      ['DateStyle', 'ISO, MDY'],
      ['search_path', 'public, pg_temp'],
      ['application_name', 'a=b'],
    ])
    expect(parseSettings('').size).toBe(0)
  })

  it('L18 dirty：完全干净、与基线一致时不报', () => {
    expect(dirty(cleanRow(), { settings: '', prepared: 0 })).toBeNull()
    expect(dirty(cleanRow(), null)).toBeNull()
  })

  it('L18 dirty：基线里就有、值没变的会话级设置不报（例如连接建立时就带着的设置）', () => {
    const settings = 'DateStyle=ISO, MDY\nsearch_path=public, pg_temp'
    expect(dirty(cleanRow({ settings }), { settings, prepared: 0 })).toBeNull()
  })

  it('L18 dirty：基线里有但值变了、基线里没有的新设置、基线里有现在没了的，都要报出名字', () => {
    const base = { settings: 'DateStyle=ISO, MDY\nsearch_path=public', prepared: 0 }
    expect(dirty(cleanRow({ settings: 'DateStyle=ISO, MDY\nsearch_path=pg_temp, public' }), base)).toMatch(/search_path/)
    expect(dirty(cleanRow({ settings: 'DateStyle=ISO, MDY\nrow_security=off\nsearch_path=public' }), base)).toMatch(/row_security/)
    expect(dirty(cleanRow({ settings: 'search_path=public' }), base)).toMatch(/DateStyle/)
    // 没有基线（第一次用之前就失败了）时，任何会话级设置都要报
    expect(dirty(cleanRow({ settings: 'statement_timeout=4321' }), null)).toMatch(/statement_timeout/)
  })

  it('L18 dirty：基线里已有的预备语句不算残留，比基线多出来的才算', () => {
    expect(dirty(cleanRow({ prepared: 2 }), { settings: '', prepared: 2 })).toBeNull()
    expect(dirty(cleanRow({ prepared: 3 }), { settings: '', prepared: 2 })).toMatch(/预备语句/)
  })

  it('L18 dirty：角色没复位要报', () => {
    expect(dirty(cleanRow({ role: 'app_platform' }), { settings: '', prepared: 0 })).toMatch(/app_platform/)
  })
})
