// 两种驱动、同一个接口：真实 PostgreSQL（pg）与进程内的 PGlite。
// 业务代码不直接用这里的东西，只用 client.ts 里带角色与租户上下文的事务。
//
// 两种驱动在这里被拉齐到同一套语义，并由 tests/driver.test.ts 钉住：
//   int8 → number（超出安全整数范围直接报错，不悄悄丢精度）   numeric → string   date → 'YYYY-MM-DD' 字符串
//   interval → 字符串   timestamptz → Date   json/jsonb → 已解析的值
//   rowCount：有返回行时是行数，否则是受影响的行数
//   query 只接受单条语句（多语句只能走 exec）；数组不能直接绑到 json/jsonb 参数（先 JSON.stringify）
import type { PGlite, PGliteOptions } from '@electric-sql/pglite'
import pg from 'pg'

export interface QueryResult<R> {
  rows: R[]
  rowCount: number
}
export interface Queryable {
  query<R = Record<string, unknown>>(text: string, params?: readonly unknown[]): Promise<QueryResult<R>>
}
export interface Driver extends Queryable {
  readonly kind: 'pg' | 'pglite'
  /** 多语句、无参数，仅供迁移与测试脚本使用。出错时会把连接上未结束的事务回滚掉。 */
  exec(sql: string): Promise<void>
  /**
   * 独占一个连接跑完整个事务；fn 抛错则回滚。交给 fn 的句柄在事务结束的那一刻失效：
   * 之后再用它查询会直接报错，不会落到别的事务里去。
   */
  transaction<T>(fn: (q: Queryable) => Promise<T>): Promise<T>
  /** 持有一把会话级的咨询锁跑完 fn，用来让并发的迁移器排队 */
  withSessionLock<T>(key: number, fn: () => Promise<T>): Promise<T>
  close(): Promise<void>
}

export class TransactionClosedError extends Error {
  constructor() {
    super('事务已结束，这个 tx 不能再用：检查是否漏了 await，或把 tx 带出了回调')
    this.name = 'TransactionClosedError'
  }
}
export class TransactionAbortedError extends Error {
  constructor() {
    super('事务已被先前出错的语句中止，没有提交：事务里的语句出错后不能接住了当没事，要让错误抛出去')
    this.name = 'TransactionAbortedError'
  }
}
export class ConnectionStateError extends Error {
  constructor(detail: string) {
    super(`事务结束后连接上残留了角色或租户设置（${detail}）：事务里不允许用会话级的 SET ROLE / SET`)
    this.name = 'ConnectionStateError'
  }
}

// ---------------------------------------------------------------- 取值与传参的统一规则

const OID = { INT8: 20, JSON: 114, INT8_ARRAY: 1016, DATE: 1082, DATE_ARRAY: 1182, INTERVAL: 1186, NUMERIC: 1700, JSONB: 3802 } as const

function parseInt8(value: string): number {
  const n = Number(value)
  if (!Number.isSafeInteger(n)) throw new RangeError(`int8 的值超出了安全整数范围：${value}（查询里改用 ::text 或 ::numeric 取回）`)
  return n
}
const asIs = (value: string): string => value

/** 解析元素不带引号的数组字面量：{1,2,NULL}、{{1,2},{3,4}}。只用于 int8[] 和 date[]。 */
function parseSimpleArray<T>(literal: string, element: (v: string) => T): unknown[] {
  let i = 0
  const parse = (): unknown[] => {
    const out: unknown[] = []
    i++ // {
    let token = ''
    let hasToken = false
    const flush = (): void => {
      if (hasToken) out.push(token === 'NULL' ? null : element(token))
      token = ''
      hasToken = false
    }
    for (; i < literal.length; i++) {
      const ch = literal[i]
      if (ch === '{') {
        out.push(parse())
      } else if (ch === '}') {
        flush()
        return out
      } else if (ch === ',') {
        flush()
      } else {
        token += ch
        hasToken = true
      }
    }
    throw new Error(`数组字面量不完整：${literal}`)
  }
  return parse()
}

function jsonParam(value: unknown): string {
  if (Array.isArray(value)) throw new TypeError('数组不能直接绑到 json / jsonb 参数：先 JSON.stringify')
  return typeof value === 'string' ? value : JSON.stringify(value)
}

/** 给 pg.Pool 用的类型解析表 */
export const pgTypes: pg.CustomTypesConfig = {
  getTypeParser(oid: number, format?: string) {
    if (format !== 'binary') {
      if (oid === OID.INT8) return parseInt8
      if (oid === OID.INT8_ARRAY) return (v: string) => parseSimpleArray(v, parseInt8)
      if (oid === OID.DATE || oid === OID.INTERVAL) return asIs
      if (oid === OID.DATE_ARRAY) return (v: string) => parseSimpleArray(v, asIs)
    }
    // biome-ignore lint/suspicious/noExplicitAny: pg 的重载签名按 format 区分，这里原样转交
    return pg.types.getTypeParser(oid, format as any)
  },
}

/** 给 new PGlite(…) 用的解析与序列化表：与上面的 pgTypes 等价 */
export const pgliteTypeOptions: Pick<PGliteOptions, 'parsers' | 'serializers'> = {
  parsers: { [OID.INT8]: parseInt8, [OID.DATE]: asIs, [OID.INTERVAL]: asIs, [OID.NUMERIC]: asIs },
  serializers: { [OID.JSON]: jsonParam, [OID.JSONB]: jsonParam },
}

/** 建连接池：统一带上类型解析表，连接出错（数据库重启等）时不让进程因未处理的事件崩掉 */
export function createPgPool(config: pg.PoolConfig): pg.Pool {
  const pool = new pg.Pool({ ...config, types: pgTypes })
  pool.on('error', () => {})
  return pool
}

// ---------------------------------------------------------------- 事务句柄

function guard(run: Queryable['query']): { q: Queryable; close(): void } {
  let open = true
  return {
    q: {
      query: ((text: string, params?: readonly unknown[]) => (open ? run(text, params) : Promise.reject(new TransactionClosedError()))) as Queryable['query'],
    },
    close: () => {
      open = false
    },
  }
}

const STATE_SQL = "SELECT current_setting('role') AS role, coalesce(current_setting('app.tenant_id', true), '') AS tenant"
interface StateRow {
  role: string
  tenant: string
}
const dirty = (s: StateRow | undefined): string | null => (!s ? '读不到连接状态' : s.role !== 'none' ? `role=${s.role}` : s.tenant !== '' ? 'app.tenant_id 非空' : null)

export interface DriverOptions {
  /**
   * 事务开头紧跟在 BEGIN 后面执行的语句。只给测试夹具用：在共用一个会话的 PGlite 上
   * 用 SET LOCAL SESSION AUTHORIZATION 模拟“以应用登录角色连接”。线上不设。
   */
  txPreamble?: string
}

// ---------------------------------------------------------------- 真实 PostgreSQL

export function pgDriver(pool: pg.Pool, opts: DriverOptions = {}): Driver {
  const begin = opts.txPreamble ? `BEGIN; ${opts.txPreamble}` : 'BEGIN'
  const run = async <R>(c: pg.Pool | pg.PoolClient, text: string, params?: readonly unknown[]): Promise<QueryResult<R>> => {
    // 一律走扩展协议：即使没有参数，也不允许一条 query 里塞多条语句
    // （queryMode 是 pg 8.9 起支持的选项，类型声明里还没有）
    const config = { text, values: (params ?? []) as unknown[], queryMode: 'extended' } as pg.QueryConfig
    const r = await c.query(config)
    return { rows: r.rows as R[], rowCount: r.rowCount ?? 0 }
  }
  return {
    kind: 'pg',
    query: (text, params) => run(pool, text, params),
    async exec(sql: string) {
      const c = await pool.connect()
      let destroy = false
      try {
        await c.query(sql)
      } catch (e) {
        // 多语句里自带 BEGIN 时，出错会把连接留在中止的事务里；回滚掉再放回池
        await c.query('ROLLBACK').catch(() => {
          destroy = true
        })
        throw e
      } finally {
        c.release(destroy ? true : undefined)
      }
    },
    async transaction<T>(fn: (q: Queryable) => Promise<T>): Promise<T> {
      const c = await pool.connect()
      let destroy = false
      const end = async (verb: 'COMMIT' | 'ROLLBACK'): Promise<string> => {
        // 结束事务和检查连接状态放在一次往返里
        const res = (await c.query(`${verb}; ${STATE_SQL}`)) as unknown as pg.QueryResult[]
        const problem = dirty(res[1]?.rows[0] as StateRow | undefined)
        if (problem) {
          destroy = true
          throw new ConnectionStateError(problem)
        }
        return res[0]?.command ?? ''
      }
      const g = guard((text, params) => run(c, text, params))
      try {
        await c.query(begin)
        let out: T
        try {
          out = await fn(g.q)
        } catch (e) {
          g.close()
          await end('ROLLBACK').catch(() => {
            destroy = true
          })
          throw e
        }
        g.close()
        let tag: string
        try {
          tag = await end('COMMIT')
        } catch (e) {
          destroy = true
          throw e
        }
        if (tag === 'ROLLBACK') throw new TransactionAbortedError()
        return out
      } catch (e) {
        g.close()
        throw e
      } finally {
        // 状态不明的连接不放回池里，避免把残留的角色与租户设置带给下一个请求
        c.release(destroy ? true : undefined)
      }
    },
    async withSessionLock<T>(key: number, fn: () => Promise<T>): Promise<T> {
      const c = await pool.connect()
      try {
        await c.query('SELECT pg_advisory_lock($1)', [key])
        try {
          return await fn()
        } finally {
          await c.query('SELECT pg_advisory_unlock($1)', [key]).catch(() => {})
        }
      } finally {
        c.release()
      }
    },
    async close() {
      await pool.end()
    },
  }
}

// ---------------------------------------------------------------- PGlite

/** 单连接上的排队器：PGlite 只有一个会话，事务之间必须串行。同一个 PGlite 上的多个驱动要共用一个。 */
export interface SerialQueue {
  run<T>(job: () => Promise<T>): Promise<T>
}
export function createSerialQueue(): SerialQueue {
  let tail: Promise<unknown> = Promise.resolve()
  return {
    run<T>(job: () => Promise<T>): Promise<T> {
      const next = tail.then(job, job)
      tail = next.catch(() => {})
      return next
    },
  }
}

export function pgliteDriver(db: PGlite, opts: DriverOptions & { queue?: SerialQueue } = {}): Driver {
  const queue = opts.queue ?? createSerialQueue()
  const raw: Queryable['query'] = async <R>(text: string, params?: readonly unknown[]) => {
    const r = await db.query<R>(text, params as unknown[] | undefined)
    return { rows: r.rows, rowCount: r.rows.length > 0 ? r.rows.length : (r.affectedRows ?? 0) }
  }
  return {
    kind: 'pglite',
    query: (text, params) => queue.run(() => raw(text, params)),
    exec: (sql) =>
      queue.run(async () => {
        try {
          await db.exec(sql)
        } catch (e) {
          await db.exec('ROLLBACK').catch(() => {})
          throw e
        }
      }),
    transaction: <T>(fn: (q: Queryable) => Promise<T>) =>
      queue.run(async () => {
        const end = async (verb: 'COMMIT' | 'ROLLBACK'): Promise<string> => {
          const res = await db.exec(`${verb}; ${STATE_SQL}`)
          const problem = dirty(res[1]?.rows[0] as StateRow | undefined)
          if (problem) {
            // 只有一个会话，没法像连接池那样把它扔掉：复位之后照样报错
            await db.exec("RESET ROLE; SELECT set_config('app.tenant_id', '', false), set_config('app.user_id', '', false), set_config('app.staff_id', '', false), set_config('app.access_reason', '', false)").catch(() => {})
            throw new ConnectionStateError(problem)
          }
          return (res[0] as { command?: string } | undefined)?.command ?? ''
        }
        const g = guard(raw)
        await db.exec('BEGIN')
        let out: T
        try {
          if (opts.txPreamble) await db.exec(opts.txPreamble)
          out = await fn(g.q)
        } catch (e) {
          g.close()
          await end('ROLLBACK').catch(() => {})
          throw e
        }
        g.close()
        const tag = await end('COMMIT')
        if (tag === 'ROLLBACK') throw new TransactionAbortedError()
        return out
      }),
    withSessionLock: (_key, fn) => fn(),
    close: () => db.close(),
  }
}

/** 让一个驱动的每次调用都经过给定的排队器（测试里同一个 PGlite 会话上挂两种驱动时用） */
export function serialized(driver: Driver, queue: SerialQueue): Driver {
  return {
    kind: driver.kind,
    query: (text, params) => queue.run(() => driver.query(text, params)),
    exec: (sql) => queue.run(() => driver.exec(sql)),
    transaction: (fn) => queue.run(() => driver.transaction(fn)),
    withSessionLock: (key, fn) => driver.withSessionLock(key, fn),
    close: () => driver.close(),
  }
}
