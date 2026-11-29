// 会话安全：事务结束后连接上不能留下任何会带给下一个请求的会话级状态；事务进行中连接断了不能把进程带崩。
// 来自数据层复审（FRZ-03 第二轮）的两条中危与几条低危，每条都配一个能抓住退化的用例。
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ConnectionStateError, isTransactionControl, pgTypes, TransactionControlError } from '../src/driver.ts'
import { createTestDb, type TestDb, type TestEngine, testEngine } from '../src/testing.ts'

const A = '00000000-0000-4000-8000-0000000000a1'
const B = '00000000-0000-4000-8000-0000000000b2'
const STAFF = '00000000-0000-4000-8000-0000000000f1'
const ENGINES: TestEngine[] = testEngine() === 'real' ? ['real'] : ['pglite', 'bridge']

describe('事务控制语句的识别', () => {
  it('结束或开始事务的语句被认出来（大小写、开头的注释与空白都不影响）', () => {
    for (const s of [';COMMIT', ' ; ;commit', '/* a /* 嵌套 */ b */ COMMIT', '-- 只用回车结尾的行注释\rCOMMIT', '/* x */;/* y */ END', 'COMMIT', 'commit', ' COMMIT WORK', 'ROLLBACK', 'rollback work', 'END', 'end transaction', 'ABORT', 'BEGIN', 'begin isolation level serializable', 'START TRANSACTION', "PREPARE TRANSACTION 'x'", '-- 注释\nCOMMIT', '/* 注释 */ rollback', '/* a */ /* b */\n -- c\n end'])
      expect(isTransactionControl(s), s).toBe(true)
  })
  it('部分回滚与普通语句不算', () => {
    for (const s of ['SAVEPOINT a', 'RELEASE SAVEPOINT a', 'ROLLBACK TO SAVEPOINT a', 'rollback to a', 'ROLLBACK WORK TO SAVEPOINT a', 'ROLLBACK TRANSACTION TO a', 'SELECT 1', "SELECT 'commit'", 'INSERT INTO t VALUES (1)', 'beginning', 'ending', 'committed'])
      expect(isTransactionControl(s), s).toBe(false)
  })
  // 第四轮审查 L7、L19：PostgreSQL 把注释当空白，关键字之间夹注释也是同一条语句。按“词”取关键字，词与词之间同样跳过空白和注释
  it('L7 L19 关键字之间夹着注释也认得出（PREPARE/**/TRANSACTION、START/**/TRANSACTION）', () => {
    for (const s of [
      "PREPARE/**/TRANSACTION 'x'",
      'START/**/TRANSACTION',
      "prepare/* 说明 */transaction 'x'",
      'START -- 行注释\n TRANSACTION',
      'START -- 只用回车结尾的行注释\rTRANSACTION',
      "PREPARE /* a /* 嵌套 */ b */ TRANSACTION 'x'",
      '/* 开头 */ START /* 中间 */ TRANSACTION ISOLATION LEVEL SERIALIZABLE',
    ])
      expect(isTransactionControl(s), s).toBe(true)
  })
  it('L19 部分回滚的关键字之间夹注释时不能误拒（ROLLBACK/*c*/TO s1、ROLLBACK -- c 换行 TO s1）', () => {
    for (const s of ['ROLLBACK/*c*/TO s1', 'ROLLBACK -- c\n TO s1', 'ROLLBACK /* a */ WORK /* b */ TO SAVEPOINT s1', 'rollback/**/transaction/**/to s1', 'ROLLBACK -- c\r TO SAVEPOINT s1'])
      expect(isTransactionControl(s), s).toBe(false)
  })
  it('L7 L19 注释夹在关键字之间时，PREPARE 一个普通预备语句仍不算事务控制，单独的 ROLLBACK 仍算', () => {
    expect(isTransactionControl('PREPARE/**/p1 AS SELECT 1')).toBe(false)
    expect(isTransactionControl('ROLLBACK/**/')).toBe(true)
    expect(isTransactionControl('ROLLBACK /* x */ WORK')).toBe(true)
  })
})

describe('数组字面量的解析（pg 驱动）', () => {
  const dateArray = pgTypes.getTypeParser(1182 as Parameters<typeof pgTypes.getTypeParser>[0], 'text') as (v: string) => unknown
  const int8Array = pgTypes.getTypeParser(1016 as Parameters<typeof pgTypes.getTypeParser>[0], 'text') as (v: string) => unknown
  it('带引号的元素照样解析；带引号的 NULL 是字符串，不是空值', () => {
    expect(dateArray('{"2026-01-02",NULL,"NULL"}')).toEqual(['2026-01-02', null, 'NULL'])
    expect(dateArray('{"2026-01-02","2026-01-03"}')).toEqual(['2026-01-02', '2026-01-03'])
  })
  it('非 1 下界的前缀被去掉，元素照常解析', () => {
    expect(int8Array('[0:2]={1,2,3}')).toEqual([1, 2, 3])
    expect(int8Array('[1:2]={"7","8"}')).toEqual([7, 8])
    expect(int8Array('{{1,2},{3,4}}')).toEqual([
      [1, 2],
      [3, 4],
    ])
  })
})

describe.each(ENGINES)('会话安全（%s）', (engine) => {
  let t: TestDb
  beforeAll(async () => {
    t = await createTestDb({ engine })
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
        ('${A}','tenant-a','A Co','甲公司','MY','lighting','1.0'),
        ('${B}','tenant-b','B Co','乙公司','SG','appliance','1.0');
      RESET ROLE;`)
  })
  afterAll(async () => {
    await t.close()
  })

  const tempRelations = async (): Promise<number> =>
    (await t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query<{ n: number }>('SELECT count(*)::int AS n FROM pg_catalog.pg_class WHERE relnamespace = pg_catalog.pg_my_temp_schema()'))).rows[0]?.n ?? -1
  const inquiriesOf = async (tenantId: string): Promise<number> =>
    (await t.db.asTenant({ tenantId, actor: 'SYSTEM' }, (tx) => tx.query<{ n: number }>('SELECT count(*)::int AS n FROM inquiry'))).rows[0]?.n ?? -1

  it('事务里建的临时表在提交后被发现：报错并注明数据已提交，下一个事务里看不到它', async () => {
    const err = await t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query('CREATE TEMP TABLE leaked_probe (x int)')).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ConnectionStateError)
    expect((err as ConnectionStateError).committed).toBe(true)
    expect((err as Error).message).toMatch(/临时/)
    expect(await tempRelations()).toBe(0)
  })

  it('同名临时表盖不住真表：事务里 pg_temp 排在搜索路径最后，写入落进真表', async () => {
    const before = await inquiriesOf(A)
    const err = await t.db
      .asTenant({ tenantId: A, actor: 'SYSTEM' }, async (tx) => {
        await tx.query('CREATE TEMP TABLE inquiry (tenant_id uuid, channel text, message text)')
        await tx.query("INSERT INTO inquiry (tenant_id, channel, message) VALUES ($1, 'WEB_FORM', 'shadow?')", [A])
      })
      .catch((e: unknown) => e)
    // 写入落进了真表（提交了），临时表本身随后被残留检查发现
    expect(err).toBeInstanceOf(ConnectionStateError)
    expect(await inquiriesOf(A)).toBe(before + 1)
    expect(await tempRelations()).toBe(0)
  })

  it('会话级地改租户设置会被发现', async () => {
    await expect(t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query("SELECT set_config('app.tenant_id', $1, false)", [B]))).rejects.toBeInstanceOf(ConnectionStateError)
    const seen = await t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query<{ t: string }>("SELECT current_setting('app.tenant_id', true) AS t"))
    expect(seen.rows[0]?.t).toBe(A)
  })

  it('会话级地改 search_path、statement_timeout 会被发现，并且不留给下一个事务', async () => {
    await expect(t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query("SELECT set_config('search_path', 'pg_temp, public', false)"))).rejects.toThrow(/search_path/)
    await expect(t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query('SET statement_timeout = 4321'))).rejects.toThrow(/statement_timeout/)
    const r = await t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query<{ st: string }>("SELECT current_setting('statement_timeout') AS st"))
    expect(r.rows[0]?.st).not.toBe('4321ms')
  })

  it('L20 清单之外的会话级设置也会被发现（报的是 ConnectionStateError），并且不留给下一个事务（row_security、array_nulls、transaction_timeout）', async () => {
    // transaction_timeout 是 PostgreSQL 17 才有的参数：更低的版本上 SET 会直接报“没有这个参数”，信息里同样带着名字，不能算数
    const version = (await t.admin.query<{ v: number }>("SELECT current_setting('server_version_num')::int AS v")).rows[0]?.v ?? 0
    const sqls = ['SET row_security = off', 'SET array_nulls = off', ...(version >= 170000 ? ["SET transaction_timeout = '5min'"] : [])]
    for (const sql of sqls) {
      const name = (sql.match(/SET (\w+)/) as RegExpMatchArray)[1] as string
      const err = await t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query(sql)).catch((e: unknown) => e)
      expect(err, sql).toBeInstanceOf(ConnectionStateError)
      expect((err as Error).message, sql).toMatch(new RegExp(name))
    }
    // row_security=off 若残留，下一个事务的普通查询会报 query would be affected by row-level security policy
    expect(await inquiriesOf(A)).toBeGreaterThanOrEqual(0)
    const r = await t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query<{ rs: string; an: string }>("SELECT current_setting('row_security') AS rs, current_setting('array_nulls') AS an"))
    expect(r.rows[0]).toEqual({ rs: 'on', an: 'on' })
  })

  it('client_encoding 被改了会被发现，下一个租户写入的中文不会变乱码', async () => {
    await expect(t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query("SET client_encoding = 'LATIN1'"))).rejects.toThrow(/client_encoding/)
    const r = await t.db.asTenant({ tenantId: B, actor: 'SYSTEM' }, async (tx) => {
      await tx.query("INSERT INTO inquiry (tenant_id, channel, message) VALUES ($1, 'WEB_FORM', '需要灯具')", [B])
      return tx.query<{ n: number; o: number }>("SELECT length(message) AS n, octet_length(message) AS o FROM inquiry WHERE message = '需要灯具'")
    })
    expect(r.rows[0]).toEqual({ n: 4, o: 12 })
  })

  it('预备语句（PREPARE）与临时函数留在连接上会被发现', async () => {
    await expect(t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query('PREPARE leaked_stmt AS SELECT 1'))).rejects.toThrow(/预备语句/)
    await expect(
      t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query('CREATE FUNCTION pg_temp.leak_probe() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$')),
    ).rejects.toThrow(/临时/)
    const r = await t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) =>
      tx.query<{ p: number; f: number }>(
        'SELECT (SELECT count(*)::int FROM pg_prepared_statements) AS p, (SELECT count(*)::int FROM pg_proc WHERE pronamespace = pg_my_temp_schema()) AS f',
      ),
    )
    expect(r.rows[0]).toEqual({ p: 0, f: 0 })
  })

  it('还在 LISTEN 会被发现', async () => {
    await expect(t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query('LISTEN leaked_channel'))).rejects.toThrow(/LISTEN/)
  })

  it('会话级地改用户、员工、访问理由这些上下文也会被发现', async () => {
    for (const key of ['app.user_id', 'app.staff_id', 'app.access_reason']) {
      await expect(t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query("SELECT set_config($1, 'x', false)", [key])), key).rejects.toThrow(new RegExp(key.replace('.', '\\.')))
    }
  })

  it('事务因先前的错误没能提交时，残留错误注明“没有提交”（committed 为假）', async () => {
    const err = await t.db
      .asTenant({ tenantId: A, actor: 'SYSTEM' }, async (tx) => {
        await tx.query('SELECT pg_advisory_lock(515151)')
        await tx.query('SELECT 1/0').catch(() => {})
      })
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ConnectionStateError)
    expect((err as ConnectionStateError).committed).toBe(false)
  })

  it('提交后还开着的游标（WITH HOLD）会被发现', async () => {
    await expect(t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query('DECLARE held_probe CURSOR WITH HOLD FOR SELECT 1'))).rejects.toThrow(/游标/)
  })

  it('会话级咨询锁会被发现，并且被释放', async () => {
    await expect(t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query('SELECT pg_advisory_lock(424242)'))).rejects.toThrow(/咨询锁/)
    // 真实库上被丢弃的连接要等后端进程退出才放锁：轮询最多 5 秒
    let n = -1
    for (let i = 0; i < 50; i++) {
      n = (await t.admin.query<{ n: number }>("SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND objid = 424242")).rows[0]?.n ?? -1
      if (n === 0) break
      await new Promise((r) => setTimeout(r, 100))
    }
    expect(n).toBe(0)
  })

  it('回调里自己发 COMMIT / ROLLBACK 被拒绝，事务照常由驱动回滚', async () => {
    const before = await inquiriesOf(A)
    await expect(
      t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, async (tx) => {
        await tx.query("INSERT INTO inquiry (tenant_id, channel, message) VALUES ($1, 'WEB_FORM', 'half')", [A])
        await tx.query('COMMIT')
      }),
    ).rejects.toBeInstanceOf(TransactionControlError)
    expect(await inquiriesOf(A)).toBe(before)
    await expect(t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query('/* x */ rollback'))).rejects.toBeInstanceOf(TransactionControlError)
  })

  it('部分回滚（SAVEPOINT / ROLLBACK TO）照常可用', async () => {
    const before = await inquiriesOf(A)
    await t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, async (tx) => {
      await tx.query("INSERT INTO inquiry (tenant_id, channel, message) VALUES ($1, 'WEB_FORM', 'kept')", [A])
      await tx.query('SAVEPOINT s1')
      await tx.query("INSERT INTO inquiry (tenant_id, channel, message) VALUES ($1, 'WEB_FORM', 'undone')", [A])
      await tx.query('ROLLBACK TO SAVEPOINT s1')
    })
    expect(await inquiriesOf(A)).toBe(before + 1)
  })

  it.runIf(engine === 'bridge')('事务进行中连接断了：事务以错误结束，进程不退出，之后的事务照常', async () => {
    const breakAll = t.breakConnections
    if (!breakAll) throw new Error('bridge 引擎应当提供 breakConnections')
    const unhandled: unknown[] = []
    const onUncaught = (e: unknown): void => {
      unhandled.push(e)
    }
    process.on('uncaughtException', onUncaught)
    try {
      await expect(
      t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, async (tx) => {
        await tx.query('SELECT 1')
        await breakAll()
        await tx.query('SELECT 2')
      }),
    ).rejects.toThrow()
      await new Promise((r) => setTimeout(r, 50))
    } finally {
      process.off('uncaughtException', onUncaught)
    }
    expect(unhandled).toEqual([])
    const r = await t.db.asPlatform({ staffId: STAFF, reason: '断连之后的连通性检查' }, (tx) => tx.query<{ n: number }>('SELECT count(*)::int AS n FROM tenant'))
    expect(r.rows[0]?.n).toBe(2)
  })

  // 第四轮审查 M3：'SELECT 1; SELECT 1/0' 是隐式事务，PostgreSQL 自己就回滚了，测不到 exec 里的 ROLLBACK。
  // 多语句里自带 BEGIN 时出错，连接停在已中止的事务里，必须靠 exec 回滚掉（迁移器正是 exec('BEGIN; …; COMMIT;')）
  it.runIf(engine !== 'pglite')('M3 L20 pg 驱动的 exec：自带 BEGIN 的多语句出错后会回滚，同一个池接着用照常（迁移器的写法也一样）', async () => {
    await expect(t.appDriver.exec('BEGIN; SELECT 1/0')).rejects.toThrow()
    await expect(t.appDriver.exec('SELECT 1')).resolves.toBeUndefined()
    await expect(t.appDriver.exec('BEGIN;\nSELECT 1;\nSELECT 1/0;\nCOMMIT;')).rejects.toThrow()
    await expect(t.appDriver.exec('SELECT 1')).resolves.toBeUndefined()
    const r = await t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query<{ one: number }>('SELECT 1 AS one'))
    expect(r.rows[0]?.one).toBe(1)
  })

  it.runIf(engine !== 'pglite')('L20 pg 驱动的 withSessionLock 持锁期间锁在、结束后释放', async () => {
    const lockCount = async (): Promise<number> =>
      (await t.admin.query<{ n: number }>("SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND objid = 737373")).rows[0]?.n ?? -1
    let during = -1
    await t.appDriver.withSessionLock(737373, async () => {
      during = await lockCount()
    })
    expect(during).toBe(1)
    expect(await lockCount()).toBe(0)
  })

  // 第四轮审查 L7、L19：关键字之间夹注释时，回调里的事务控制语句同样被拒绝；部分回滚同样放行
  it('L7 回调里发 PREPARE/**/TRANSACTION、START/**/TRANSACTION 被拒绝（TransactionControlError），事务照常回滚', async () => {
    const before = await inquiriesOf(A)
    await expect(
      t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, async (tx) => {
        await tx.query("INSERT INTO inquiry (tenant_id, channel, message) VALUES ($1, 'WEB_FORM', 'prepared?')", [A])
        await tx.query("PREPARE/**/TRANSACTION 'l7_probe'")
      }),
    ).rejects.toBeInstanceOf(TransactionControlError)
    await expect(t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query('START/**/TRANSACTION'))).rejects.toBeInstanceOf(TransactionControlError)
    expect(await inquiriesOf(A)).toBe(before)
  })

  it('L19 部分回滚的关键字之间夹注释（ROLLBACK/*c*/TO s1、ROLLBACK -- c 换行 TO s1）照常可用', async () => {
    const before = await inquiriesOf(A)
    await t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, async (tx) => {
      await tx.query("INSERT INTO inquiry (tenant_id, channel, message) VALUES ($1, 'WEB_FORM', 'kept-l19')", [A])
      await tx.query('SAVEPOINT s1')
      await tx.query("INSERT INTO inquiry (tenant_id, channel, message) VALUES ($1, 'WEB_FORM', 'undone-l19-a')", [A])
      await tx.query('ROLLBACK/*c*/TO s1')
      await tx.query("INSERT INTO inquiry (tenant_id, channel, message) VALUES ($1, 'WEB_FORM', 'undone-l19-b')", [A])
      await tx.query('ROLLBACK -- c\n TO s1')
    })
    expect(await inquiriesOf(A)).toBe(before + 1)
  })

  // 第四轮审查 L3、L10：pg 驱动在“回调抛错 → ROLLBACK 加状态检查”这条路径上也要查残留。
  // 会话级咨询锁、预备语句不随回滚消失：不查就会把它们留给同一条连接上的下一个请求
  it.runIf(engine !== 'pglite')('L10 回调拿了会话级咨询锁之后抛错：锁被释放（或连接被丢弃），下一个事务照常', async () => {
    await expect(
      t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, async (tx) => {
        await tx.query('SELECT pg_advisory_lock(616161)')
        throw new Error('探针：持锁之后回调抛错')
      }),
    ).rejects.toThrow()
    // 真实库上被丢弃的连接要等后端进程退出才放锁：轮询最多 5 秒
    let n = -1
    for (let i = 0; i < 50; i++) {
      n = (await t.admin.query<{ n: number }>("SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND objid = 616161")).rows[0]?.n ?? -1
      if (n === 0) break
      await new Promise((r) => setTimeout(r, 100))
    }
    expect(n).toBe(0)
    for (let i = 0; i < 3; i++) {
      const r = await t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query<{ one: number }>('SELECT 1 AS one'))
      expect(r.rows[0]?.one).toBe(1)
    }
  })

  it.runIf(engine !== 'pglite')('L10 回调里 PREPARE 之后抛错：预备语句不留给下一个事务，下一个事务照常', async () => {
    await expect(
      t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, async (tx) => {
        await tx.query('PREPARE l10_probe AS SELECT 1')
        throw new Error('探针：PREPARE 之后回调抛错')
      }),
    ).rejects.toThrow()
    for (let i = 0; i < 3; i++) {
      const r = await t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query<{ p: number }>("SELECT count(*)::int AS p FROM pg_prepared_statements WHERE name = 'l10_probe'"))
      expect(r.rows[0]?.p).toBe(0)
    }
  })

  it.runIf(engine !== 'pglite')('int8[] 带非 1 下界的前缀、date[] 带空值，pg 驱动照样解析', async () => {
    const r = await t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query<{ a: unknown; d: unknown }>("SELECT '[0:2]={1,2,3}'::int8[] AS a, ARRAY['2026-01-02'::date, NULL] AS d"))
    expect(r.rows[0]).toEqual({ a: [1, 2, 3], d: ['2026-01-02', null] })
  })
})
