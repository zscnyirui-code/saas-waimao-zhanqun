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
  /** 残留是在提交之后才查出来的：数据已经提交，调用方不要重试这笔业务 */
  readonly committed: boolean
  constructor(detail: string, committed = false) {
    super(
      `事务结束后连接上残留了会话级状态（${detail}）：事务里不允许用会话级的 SET、SET ROLE、临时表、WITH HOLD 游标、LISTEN、会话级咨询锁。连接已丢弃。${committed ? '这笔事务的数据已经提交，不要重试。' : ''}`,
    )
    this.name = 'ConnectionStateError'
    this.committed = committed
  }
}
export class TransactionControlError extends Error {
  constructor(statement: string) {
    super(`事务由驱动管理，回调里不能自己结束或开始事务：${statement.slice(0, 40)}（要部分回滚请用 SAVEPOINT 与 ROLLBACK TO SAVEPOINT）`)
    this.name = 'TransactionControlError'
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

/**
 * 解析数组字面量：{1,2,NULL}、{{1,2},{3,4}}、带引号的元素 {"a b","NULL"}（带引号的 NULL 是字符串，不是空值）、
 * 非 1 下界的前缀 [0:2]={1,2,3}（下界信息丢掉，按 JS 数组从 0 开始）。只用于 int8[] 和 date[]。
 */
function parseSimpleArray<T>(literal: string, element: (v: string) => T): unknown[] {
  let i = 0
  if (literal.startsWith('[')) {
    const eq = literal.indexOf('=')
    if (eq < 0) throw new Error(`数组字面量不完整：${literal}`)
    i = eq + 1
  }
  const parse = (): unknown[] => {
    const out: unknown[] = []
    i++ // {
    let token = ''
    let hasToken = false
    let quoted = false
    const flush = (): void => {
      if (hasToken) out.push(!quoted && token === 'NULL' ? null : element(token))
      token = ''
      hasToken = false
      quoted = false
    }
    for (; i < literal.length; i++) {
      const ch = literal[i]
      if (ch === '"') {
        quoted = true
        hasToken = true
        for (i++; i < literal.length && literal[i] !== '"'; i++) {
          if (literal[i] === '\\') i++
          token += literal[i]
        }
      } else if (ch === '{') {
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

/**
 * 跳过语句开头不改变含义的部分：空白、分号（空语句）、行注释（到 \n 或 \r 为止）、块注释（PostgreSQL 的块注释可以嵌套）。
 * JS 的 \s 比 PostgreSQL 认的空白多（例如不换行空格），多跳过的只会让判断偏向“是事务控制语句”，方向是安全的。
 */
function skipNoise(text: string): string {
  let i = 0
  for (;;) {
    while (i < text.length && (/\s/.test(text[i] as string) || text[i] === ';')) i++
    if (text.startsWith('--', i)) {
      while (i < text.length && text[i] !== '\n' && text[i] !== '\r') i++
      continue
    }
    if (text.startsWith('/*', i)) {
      let depth = 1
      i += 2
      while (i < text.length && depth > 0) {
        if (text.startsWith('/*', i)) {
          depth++
          i += 2
        } else if (text.startsWith('*/', i)) {
          depth--
          i += 2
        } else i++
      }
      continue
    }
    return text.slice(i)
  }
}

/** 是不是结束或开始事务的语句（query 只收单条语句，看开头就够）。SAVEPOINT、RELEASE、ROLLBACK TO 不在此列。 */
export function isTransactionControl(text: string): boolean {
  return /^(begin|start\s+transaction|commit|end|abort|rollback(?!\s+(work\s+|transaction\s+)?to\b)|prepare\s+transaction)\b/i.test(skipNoise(text))
}

function guard(run: Queryable['query']): { q: Queryable; close(): void } {
  let open = true
  return {
    q: {
      query: ((text: string, params?: readonly unknown[]) => {
        if (!open) return Promise.reject(new TransactionClosedError())
        // 回调里自己发 COMMIT / ROLLBACK：前半段已提交，后半段跑在事务与租户上下文之外——直接拒绝
        if (typeof text === 'string' && isTransactionControl(text)) return Promise.reject(new TransactionControlError(text))
        return run(text, params)
      }) as Queryable['query'],
    },
    close: () => {
      open = false
    },
  }
}

/**
 * 会话级来源的全部设置（name=setting，按名字排序，一行一个）。不按清单逐项比：清单外的设置照样会带给下一个请求
 * （例如 client_encoding 残留会让下一个租户写入的中文变乱码，row_security=off 会让这条连接上之后的请求全部失败）。
 * SET LOCAL 在事务结束时自动还原，不会出现在这里；配置文件、启动参数来源的设置也不在内，所以服务器重载配置不会误报。
 * app.* 这类占位变量不在 pg_settings 里，另行检查。
 */
const SESSION_SETTINGS_SQL = `(SELECT coalesce(string_agg(name || '=' || setting, E'\\n' ORDER BY name), '') FROM pg_catalog.pg_settings WHERE source = 'session')`
const APP_KEYS = ['app.tenant_id', 'app.user_id', 'app.staff_id', 'app.access_reason'] as const
/** 这条连接第一次用于事务时记下的样子；事务结束后要回到它 */
interface Baseline {
  settings: string
  prepared: number
}
const BASELINE_SQL = `SELECT ${SESSION_SETTINGS_SQL} AS settings, (SELECT count(*) FROM pg_catalog.pg_prepared_statements)::int AS prepared`
const STATE_SQL = `SELECT current_setting('role') AS role,
  ${APP_KEYS.map((k, i) => `coalesce(current_setting('${k}', true), '') AS a${i}`).join(', ')},
  (SELECT count(*) FROM pg_catalog.pg_class WHERE relnamespace = pg_catalog.pg_my_temp_schema())::int
    + (SELECT count(*) FROM pg_catalog.pg_proc WHERE pronamespace = pg_catalog.pg_my_temp_schema())::int AS temp_objects,
  (SELECT count(*) FROM pg_catalog.pg_cursors WHERE name <> '')::int AS cursors,
  (SELECT count(*) FROM pg_catalog.pg_listening_channels())::int AS listening,
  (SELECT count(*) FROM pg_catalog.pg_locks WHERE pid = pg_catalog.pg_backend_pid() AND locktype = 'advisory')::int AS advisory_locks,
  (SELECT count(*) FROM pg_catalog.pg_prepared_statements)::int AS prepared,
  ${SESSION_SETTINGS_SQL} AS settings`
type StateRow = Record<string, string | number>
const toBaseline = (row: Record<string, unknown> | undefined): Baseline | null => (row ? { settings: String(row.settings ?? ''), prepared: Number(row.prepared ?? 0) } : null)
const parseSettings = (text: string): Map<string, string> => {
  const m = new Map<string, string>()
  for (const line of text.split('\n')) {
    if (!line) continue
    const eq = line.indexOf('=')
    m.set(eq < 0 ? line : line.slice(0, eq), eq < 0 ? '' : line.slice(eq + 1))
  }
  return m
}
function dirty(s: StateRow | undefined, baseline: Baseline | null): string | null {
  if (!s) return '读不到连接状态'
  const problems: string[] = []
  if (s.role !== 'none') problems.push(`role=${s.role}`)
  APP_KEYS.forEach((k, i) => {
    if (s[`a${i}`] !== '') problems.push(`${k} 非空`)
  })
  if (Number(s.temp_objects) > 0) problems.push(`有 ${s.temp_objects} 个临时表、临时函数等临时对象`)
  if (Number(s.cursors) > 0) problems.push(`有 ${s.cursors} 个没关的游标`)
  if (Number(s.listening) > 0) problems.push('还在 LISTEN')
  if (Number(s.advisory_locks) > 0) problems.push(`持有 ${s.advisory_locks} 把会话级咨询锁`)
  if (Number(s.prepared) > (baseline?.prepared ?? 0)) problems.push(`多了 ${Number(s.prepared) - (baseline?.prepared ?? 0)} 条预备语句（PREPARE）`)
  const now = parseSettings(String(s.settings ?? ''))
  const base = parseSettings(baseline?.settings ?? '')
  const changed = [...new Set([...now.keys(), ...base.keys()])].filter((k) => now.get(k) !== base.get(k)).sort()
  if (changed.length) problems.push(`会话级设置变了：${changed.map((k) => `${k}=${now.has(k) ? now.get(k) : '（已复位）'}`).join('、')}`)
  return problems.length ? problems.join('，') : null
}

export interface DriverOptions {
  /**
   * 事务开头紧跟在 BEGIN 后面执行的语句。只给测试夹具用：在共用一个会话的 PGlite 上
   * 用 SET LOCAL SESSION AUTHORIZATION 模拟“以应用登录角色连接”。线上不设。
   */
  txPreamble?: string
}

// ---------------------------------------------------------------- 真实 PostgreSQL

/**
 * 借出连接期间挂一个 error 监听：事务进行中数据库重启、主备切换、网络中断、或会话被
 * idle_in_transaction_session_timeout 掐断时，pg 会在连接对象上发 error 事件；没人监听就是未处理的事件，整个进程退出。
 * 出过错的连接不放回池里。
 */
function borrow(c: pg.PoolClient): { failed(): boolean; release(destroy: boolean): void } {
  let failed = false
  const onError = (): void => {
    failed = true
  }
  c.on('error', onError)
  return {
    failed: () => failed,
    release(destroy: boolean) {
      c.removeListener('error', onError)
      c.release(destroy || failed ? true : undefined)
    },
  }
}

export function pgDriver(pool: pg.Pool, opts: DriverOptions = {}): Driver {
  const begin = opts.txPreamble ? `BEGIN; ${opts.txPreamble}` : 'BEGIN'
  const baselines = new WeakMap<pg.PoolClient, Baseline>()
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
      const b = borrow(c)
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
        b.release(destroy)
      }
    },
    async transaction<T>(fn: (q: Queryable) => Promise<T>): Promise<T> {
      const c = await pool.connect()
      const b = borrow(c)
      let destroy = false
      const checkState = async (committed: boolean): Promise<void> => {
        let row: StateRow | undefined
        try {
          row = (await c.query(STATE_SQL)).rows[0] as StateRow | undefined
        } catch (e) {
          destroy = true
          throw new ConnectionStateError(`读不到连接状态：${e instanceof Error ? e.message : String(e)}`, committed)
        }
        const problem = dirty(row, baselines.get(c) ?? null)
        if (problem) {
          destroy = true
          throw new ConnectionStateError(problem, committed)
        }
      }
      // 提交单独一次往返：这样出错就一定是没提交（提交失败或事务已中止），提交成功之后的检查出错一定带着 committed
      const end = async (verb: 'COMMIT' | 'ROLLBACK'): Promise<string> => {
        if (verb === 'ROLLBACK') {
          const res = (await c.query(`ROLLBACK; ${STATE_SQL}`)) as unknown as pg.QueryResult[]
          const problem = dirty(res[1]?.rows[0] as StateRow | undefined, baselines.get(c) ?? null)
          if (problem) {
            destroy = true
            throw new ConnectionStateError(problem, false)
          }
          return res[0]?.command ?? ''
        }
        const tag = (await c.query('COMMIT')).command ?? ''
        await checkState(tag === 'COMMIT')
        return tag
      }
      const g = guard((text, params) => run(c, text, params))
      try {
        if (!baselines.has(c)) {
          const base = toBaseline((await c.query(BASELINE_SQL)).rows[0] as Record<string, unknown> | undefined)
          if (base) baselines.set(c, base)
        }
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
        // 状态不明的连接不放回池里，避免把残留的会话状态带给下一个请求
        b.release(destroy)
      }
    },
    async withSessionLock<T>(key: number, fn: () => Promise<T>): Promise<T> {
      // 注意：持锁期间独占池里的一条连接，fn 里要再取连接，池的上限至少要是 2
      const c = await pool.connect()
      const b = borrow(c)
      let destroy = false
      try {
        await c.query('SELECT pg_advisory_lock($1)', [key])
        try {
          return await fn()
        } finally {
          await c.query('SELECT pg_advisory_unlock($1)', [key]).catch(() => {
            destroy = true
          })
        }
      } finally {
        b.release(destroy)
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
  let baseline: Baseline | null = null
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
          const tag = ((await db.exec(verb))[0] as { command?: string } | undefined)?.command ?? ''
          const committed = verb === 'COMMIT' && tag === 'COMMIT'
          let row: StateRow | undefined
          try {
            // 走简单协议：扩展协议下正在执行的这条查询本身就是一个匿名游标
            row = ((await db.exec(STATE_SQL))[0]?.rows[0] as StateRow | undefined)
          } catch (e) {
            await resetSession(db, baseline).catch(() => {})
            throw new ConnectionStateError(`读不到连接状态：${e instanceof Error ? e.message : String(e)}`, committed)
          }
          const problem = dirty(row, baseline)
          if (problem) {
            // 只有一个会话，没法像连接池那样把它扔掉：逐项复位到基线之后照样报错
            await resetSession(db, baseline).catch(() => {})
            throw new ConnectionStateError(problem, committed)
          }
          return tag
        }
        const g = guard(raw)
        if (!baseline) baseline = toBaseline((await db.query(BASELINE_SQL)).rows[0] as Record<string, unknown> | undefined)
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

/** PGlite 的单个会话上把残留状态逐项复位（DISCARD ALL 会连会话身份一起重置，测试夹具的身份就丢了，所以不用它） */
async function resetSession(db: PGlite, baseline: Baseline | null): Promise<void> {
  for (const sql of ['RESET ROLE', 'DISCARD TEMP', 'CLOSE ALL', 'UNLISTEN *', 'SELECT pg_advisory_unlock_all()', 'DEALLOCATE ALL']) await db.exec(sql).catch(() => {})
  await db.exec(`SELECT ${APP_KEYS.map((k) => `set_config('${k}', '', false)`).join(', ')}`)
  // 会话级设置回到基线：基线里没有的复位，基线里有、值变了的改回去
  const row = (await db.query<{ s: string }>(`SELECT ${SESSION_SETTINGS_SQL} AS s`)).rows[0]
  const now = parseSettings(row?.s ?? '')
  const base = parseSettings(baseline?.settings ?? '')
  for (const [name, value] of now) {
    if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(name)) continue
    if (!base.has(name)) await db.exec(`RESET ${name}`).catch(() => {})
    else if (base.get(name) !== value) await db.query('SELECT set_config($1, $2, false)', [name, base.get(name)]).catch(() => {})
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
