// 两种驱动必须给出同样的结果：默认引擎 PGlite 下通过的代码，换到真实库不能算错。
// 同一组断言在每种引擎上各跑一遍。
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDb, type TestDb, type TestEngine, testEngine } from '../src/testing.ts'

const STAFF = 'cccccccc-0000-4000-8000-000000000009'
const ENGINES: TestEngine[] = testEngine() === 'real' ? ['real'] : ['pglite', 'bridge']

describe.each(ENGINES)('驱动的取值与传参语义（%s）', (engine) => {
  let t: TestDb
  const run = <R>(sql: string, params?: unknown[]) => t.db.asPlatform({ staffId: STAFF, reason: '驱动语义测试' }, (tx) => tx.query<R>(sql, params))

  beforeAll(async () => {
    t = await createTestDb({ engine })
    await t.admin.exec(`
      CREATE TABLE driver_probe (id serial PRIMARY KEY, j jsonb, tags text[], n int8, d date);
      GRANT ALL ON driver_probe TO app_platform; GRANT USAGE ON SEQUENCE driver_probe_id_seq TO app_platform;`)
  })
  afterAll(async () => {
    await t.close()
  })

  it('整数：int8 和 count 是 number；超出安全范围直接报错', async () => {
    const r = await run<{ i8: unknown; c: unknown; i4: unknown; a8: unknown }>('SELECT 12345::int8 AS i8, count(*) AS c, 7::int4 AS i4, ARRAY[1, 2, NULL]::int8[] AS a8')
    expect(r.rows[0]).toEqual({ i8: 12345, c: 1, i4: 7, a8: [1, 2, null] })
    await expect(run('SELECT 9007199254740993::int8 AS big')).rejects.toThrow(/安全整数/)
  })

  it('numeric 和 sum(bigint) 是字符串，不经过浮点', async () => {
    const r = await run<{ num: unknown; s: unknown }>('SELECT 1.50::numeric AS num, sum(x) AS s FROM (VALUES (5::int8), (7::int8)) v(x)')
    expect(r.rows[0]).toEqual({ num: '1.50', s: '12' })
  })

  // 第四轮审查 L9、L17：pg 驱动原先把 numeric[] 经过浮点解析（丢精度）、把 interval[] 解析成对象，PGlite 下两者都是字符串
  it('L9 L17 numeric[] 与 interval[] 的元素是字符串：不经过浮点、不丢精度，空值是 null', async () => {
    const r = await run<{ na: unknown; ia: unknown }>(
      "SELECT ARRAY[1.10, 12345678901234567890.123456789, NULL]::numeric[] AS na, ARRAY['1 day'::interval, NULL, '1 day 02:00:00'::interval] AS ia",
    )
    expect(r.rows[0]).toEqual({ na: ['1.10', '12345678901234567890.123456789', null], ia: ['1 day', null, '1 day 02:00:00'] })
  })

  it('日期是 YYYY-MM-DD 字符串，不随进程时区偏移；时间戳是 Date', async () => {
    const r = await run<{ d: unknown; da: unknown; ts: unknown; iv: unknown }>(
      "SELECT DATE '2026-03-01' AS d, ARRAY[DATE '2026-03-01', NULL] AS da, TIMESTAMPTZ '2026-03-01T12:00:00Z' AS ts, INTERVAL '1 day 2 hours' AS iv",
    )
    const row = r.rows[0] as { d: unknown; da: unknown; ts: Date; iv: unknown }
    expect(row.d).toBe('2026-03-01')
    expect(row.da).toEqual(['2026-03-01', null])
    expect(row.ts).toBeInstanceOf(Date)
    expect(row.ts.toISOString()).toBe('2026-03-01T12:00:00.000Z')
    expect(row.iv).toBe('1 day 02:00:00')
  })

  it('rowCount：有返回行时是行数，否则是受影响的行数', async () => {
    const ins = await run('INSERT INTO driver_probe (n) VALUES (1), (2), (3) RETURNING id')
    expect(ins.rowCount).toBe(3)
    const sel = await run('SELECT * FROM driver_probe')
    expect(sel.rowCount).toBe(3)
    const upd = await run('UPDATE driver_probe SET n = n + 1 WHERE n >= 2')
    expect(upd.rowCount).toBe(2)
    const none = await run('UPDATE driver_probe SET n = 0 WHERE n > 1000')
    expect(none.rowCount).toBe(0)
  })

  it('json 参数：对象和已序列化的字符串可以，数组不能直接绑', async () => {
    const obj = await run<{ j: unknown }>('INSERT INTO driver_probe (j) VALUES ($1) RETURNING j', [{ a: 1 }])
    expect(obj.rows[0]?.j).toEqual({ a: 1 })
    const str = await run<{ j: unknown }>('INSERT INTO driver_probe (j) VALUES ($1) RETURNING j', [JSON.stringify([1, 2])])
    expect(str.rows[0]?.j).toEqual([1, 2])
    await expect(run('INSERT INTO driver_probe (j) VALUES ($1)', [[1, 2]])).rejects.toThrow()
  })

  it('数组参数绑到数组列', async () => {
    const r = await run<{ tags: unknown }>('INSERT INTO driver_probe (tags) VALUES ($1) RETURNING tags', [['a', 'b']])
    expect(r.rows[0]?.tags).toEqual(['a', 'b'])
  })

  it('一条 query 里不能塞多条语句', async () => {
    await expect(run('SELECT 1; SELECT 2')).rejects.toThrow(/multiple commands/i)
    await expect(run("SELECT 1; DELETE FROM driver_probe WHERE 'x' = $1", ['x'])).rejects.toThrow(/multiple commands/i)
    const still = await run<{ n: number }>('SELECT count(*)::int AS n FROM driver_probe')
    expect(still.rows[0]?.n).toBeGreaterThan(0)
  })
})
