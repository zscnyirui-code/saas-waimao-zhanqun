// 两种驱动、同一个接口：真实 PostgreSQL（pg）与进程内的 PGlite。
// 业务代码不直接用这里的东西，只用 client.ts 里带角色与租户上下文的事务。
//
// 两种驱动在这里被拉齐到同一套语义，并由 tests/driver.test.ts 钉住：
//   int8 → number（超出安全整数范围直接报错，不悄悄丢精度）   numeric → string   date → 'YYYY-MM-DD' 字符串
//   interval → 字符串   timestamptz → Date   json/jsonb → 已解析的值
//   numeric[]、interval[]、date[] 的元素是字符串，int8[] 的元素是 number（空值都是 null）
//   rowCount：有返回行时是行数，否则是受影响的行数
//   query 只接受单条语句（多语句只能走 exec，迁移器走 execInTransaction）；数组不能直接绑到 json/jsonb 参数（先 JSON.stringify）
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
   * 在一个事务里执行一段多语句、无参数的 SQL，仅供迁移器使用：BEGIN 由驱动和 sql 一起发，COMMIT 单独一次往返，
   * sql 自己不要写事务控制语句。提交结果的分类与 transaction 相同：正常返回就是已提交；CommitOutcomeUnknownError 是结果不明；
   * 其余错误都是没提交（sql 出错、COMMIT 发出之前连接就已出错、服务器明确拒绝提交），连接上的事务已回滚或连接已丢弃。
   */
  execInTransaction(sql: string): Promise<void>
  /**
   * 独占一个连接跑完整个事务；fn 抛错则回滚。交给 fn 的句柄在事务结束的那一刻失效：
   * 之后再用它查询会直接报错，不会落到别的事务里去。
   * 提交结果怎么看：正常返回就是已提交；ConnectionStateError 看它的 committed；CommitOutcomeUnknownError 是结果不明
   * （COMMIT 发出后连接断了，可能已提交）；其余错误都是没提交——包括 COMMIT 发出之前连接就已出错（例如回调执行期间
   * 会话被 idle_in_transaction_session_timeout 掐断、网络中断）：这时驱动不发 COMMIT，抛出连接上记录的原错误。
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
  constructor(detail: string, committed = false, options?: { cause?: unknown }) {
    super(
      `事务结束后连接上残留了会话级状态（${detail}）：事务里不允许用会话级的 SET、SET ROLE、临时表等临时对象、WITH HOLD 游标、LISTEN、会话级咨询锁。连接已丢弃。${committed ? '这笔事务的数据已经提交，不要重试。' : ''}`,
      options,
    )
    this.name = 'ConnectionStateError'
    this.committed = committed
  }
}
/**
 * COMMIT 已经发出，却没拿到服务器的明确答复（连接中断、会话被终止、服务器致命错误）：事务可能已经提交，也可能没有。
 * 服务器在提交生效之后、应答送达之前断开，这个窗口在真实库上就存在。连接已丢弃。
 * 调用方不能把它当成“没提交”直接重试：写入要靠业务唯一键或幂等键保证重试不会重复，或者先查结果再决定。
 * COMMIT 根本没发出去（发之前连接就已出错）时不报这个错，报的是连接上记录的原错误：那种情况一定没提交。
 * message 只给需要换一种说法的调用方（例如迁移器要写明是哪个文件、该怎么核对）；cause 一律是原错误。
 */
export class CommitOutcomeUnknownError extends Error {
  /** 提交结果不明：既不是 true 也不是 false */
  readonly committed = 'unknown' as const
  constructor(cause: unknown, message?: string) {
    super(
      message ??
        `提交结果不明：COMMIT 已发出，但没有收到服务器的确认（${cause instanceof Error ? cause.message : String(cause)}）。数据可能已经提交，也可能没有；连接已丢弃。不要直接重试：先查结果，或靠业务唯一键、幂等键保证重试不会重复写入`,
      { cause },
    )
    this.name = 'CommitOutcomeUnknownError'
  }
}
export class TransactionControlError extends Error {
  constructor(statement: string) {
    super(`事务由驱动管理，回调里不能自己结束或开始事务：${statement.slice(0, 40)}（要部分回滚请用 SAVEPOINT 与 ROLLBACK TO SAVEPOINT）`)
    this.name = 'TransactionControlError'
  }
}

// ---------------------------------------------------------------- 取值与传参的统一规则

const OID = {
  INT8: 20,
  JSON: 114,
  INT8_ARRAY: 1016,
  DATE: 1082,
  DATE_ARRAY: 1182,
  INTERVAL: 1186,
  INTERVAL_ARRAY: 1187,
  NUMERIC_ARRAY: 1231,
  NUMERIC: 1700,
  JSONB: 3802,
} as const

function parseInt8(value: string): number {
  const n = Number(value)
  if (!Number.isSafeInteger(n)) throw new RangeError(`int8 的值超出了安全整数范围：${value}（查询里改用 ::text 或 ::numeric 取回）`)
  return n
}
const asIs = (value: string): string => value

/**
 * 解析数组字面量：{1,2,NULL}、{{1,2},{3,4}}、带引号的元素 {"a b","NULL"}（带引号的 NULL 是字符串，不是空值）、
 * 非 1 下界的前缀 [0:2]={1,2,3}（下界信息丢掉，按 JS 数组从 0 开始）。只用于 int8[]、date[]、numeric[]、interval[]
 * （元素里不会有带引号的花括号这类复杂情形；别的数组类型交给 pg-types 默认的解析）。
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
      // numeric[] 默认会经过浮点（丢精度），interval[] 默认会变成对象：与 PGlite 拉齐成字符串
      if (oid === OID.DATE_ARRAY || oid === OID.NUMERIC_ARRAY || oid === OID.INTERVAL_ARRAY) return (v: string) => parseSimpleArray(v, asIs)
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
 * 从 from 起跳过不改变含义的部分，返回跳过之后的位置：空白、行注释（到 \n 或 \r 为止）、块注释（PostgreSQL 的块注释可以嵌套）。
 * semicolons 为真时连分号（空语句）一起跳过：只在语句开头这样做；词与词之间的分号是语句的结尾，不跳。
 * JS 的 \s 比 PostgreSQL 认的空白多（例如不换行空格），多跳过的只会让判断偏向“是事务控制语句”，方向是安全的。
 */
function skipNoise(text: string, from = 0, semicolons = true): number {
  let i = from
  for (;;) {
    while (i < text.length && (/\s/.test(text[i] as string) || (semicolons && text[i] === ';'))) i++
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
    return i
  }
}

/** 按 PostgreSQL 的词法切出一个词（关键字和标识符一样切）：字母、下划线或任何非 ASCII 字符开头，后面还可以有数字和 $ */
const WORD_RE = /[A-Za-z_\u{80}-\u{10FFFF}][A-Za-z0-9_$\u{80}-\u{10FFFF}]*/uy

/**
 * 语句开头的前 n 个词。词与词之间同样跳过空白和注释（PostgreSQL 把注释当空白：PREPARE 与 TRANSACTION 之间夹一段块注释，仍是 PREPARE TRANSACTION）；
 * 碰到不是词的东西（分号、引号、运算符……）就停。只把 ASCII 字母转成小写，与 PostgreSQL 认关键字的方式一致。
 */
function leadingWords(text: string, n: number): string[] {
  const words: string[] = []
  let i = skipNoise(text)
  while (words.length < n) {
    WORD_RE.lastIndex = i
    const m = WORD_RE.exec(text)
    if (!m) break
    words.push(m[0].replace(/[A-Z]/g, (c) => c.toLowerCase()))
    i = skipNoise(text, i + m[0].length, false)
  }
  return words
}

/** 是不是结束或开始事务的语句（query 只收单条语句，看开头就够）。SAVEPOINT、RELEASE、ROLLBACK [WORK | TRANSACTION] TO 不在此列。 */
export function isTransactionControl(text: string): boolean {
  const [w1, w2, w3] = leadingWords(text, 3)
  switch (w1) {
    case 'begin':
    case 'commit':
    case 'end':
    case 'abort':
      return true
    case 'start':
    case 'prepare':
      return w2 === 'transaction'
    case 'rollback':
      return !(w2 === 'to' || ((w2 === 'work' || w2 === 'transaction') && w3 === 'to'))
    default:
      return false
  }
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
 * 例外：transaction_isolation、transaction_read_only、transaction_deferrable 三个事务级参数不比。不带 LOCAL 的
 * SET TRANSACTION … 会让它们的来源变成 session，可每个事务开头都会从 default_transaction_* 重新取值，带不到下一个事务；
 * 而且它们复位不了（RESET 会报 cannot be reset），不排除的话 PGlite 唯一的会话会一直报错。
 * default_transaction_* 仍在比较之列：会话级的 SET SESSION CHARACTERISTICS 照样拦得住。
 * app.* 这类占位变量不在 pg_settings 里，另行检查（只查 APP_KEYS 列出的那几个）。
 *
 * 导出只为让测试直接核对这里的两个过滤条件：来源只取 session、排除的恰好是上面三个事务级参数。它们写在 SQL 里，
 * 纯函数 dirty 看不到来源；沙盒里的 PGlite 又重载不了配置（pg_reload_conf() 返回 false），行为用例造不出“配置文件来源的设置变了”。
 * 来源条件一旦放宽（例如 source <> 'default'），真实库重载配置、改了配置文件里的某个设置之后，每条在重载之前记下基线的
 * 池连接，下一笔事务都会在提交后报 ConnectionStateError（committed=true）并被丢弃（读代码推断，沙盒里验证不了）。
 * 写法是一个带括号的标量子查询，可以直接 SELECT ${SESSION_SETTINGS_SQL}；测试可以把其中唯一的 pg_catalog.pg_settings
 * 换成自己造的表（name、setting、source 三列），核对哪些行会参与比较。
 */
export const SESSION_SETTINGS_SQL = `(SELECT coalesce(string_agg(name || '=' || setting, E'\\n' ORDER BY name), '') FROM pg_catalog.pg_settings
  WHERE source = 'session' AND name NOT IN ('transaction_isolation', 'transaction_read_only', 'transaction_deferrable'))`
/**
 * 残留检查要核对的 app.* 占位变量。占位变量不在 pg_settings 里，没法“全部比一遍”，只能按这份清单查：
 * 策略和函数读的每一个 app.* 键都必须列在这里，否则会话级地设了它（set_config(…, false)）会原样带给同一条连接上的下一个请求。
 * tests/session-residue.test.ts 扫描 migrations 里所有 current_setting('app.…')，既不在这份清单里、也不在“只在事务内使用”的清单里就失败。
 * 那份事务内清单测试里自己抄了一份（TX_ONLY_KEYS），并不引用下面的 TRANSACTION_ONLY_APP_KEYS：两处内容要保持一致，加键时一起加。
 *   app.tenant_id、app.user_id、app.staff_id、app.access_reason  带上下文的事务开头由 client.ts 设置
 *   app.inbound_mail_domain 收信域名：发信事务里 set_config(..., true)，1354 的触发器据此换回复地址
 *   app.visitor_seed 访客去重种子：业务代码在事务里 set_config('app.visitor_seed', 种子, true)，1203 的浏览量函数读它
 *   app.visitor_country 访问来自哪个国家：同上，1253 的触发器读它
 *   app.buyer_token  买家凭链接查看报价：业务代码在事务里 set_config('app.buyer_token', 令牌, true)，0610 的策略按它的哈希放行
 */
export const APP_KEYS = [
  'app.inbound_mail_domain',
  'app.tenant_id',
  'app.user_id',
  'app.staff_id',
  'app.access_reason',
  'app.buyer_token',
  'app.initiator',
  'app.lookup_hash',
  'app.lookup_email',
  'app.lookup_phone',
  'app.lookup_idp_subject',
  'app.request_id',
  'app.session_id',
  'app.staff_action_id',
  'app.visitor_seed',
  'app.visitor_country',
] as const
/**
 * 只在事务内使用、事务结束即失效、不经过带上下文的事务的 app.* 键：残留检查管不到它们，也不需要管。
 *   app.migration_token  迁移器自己的暗号（migrations.ts）：同一次 exec 的 BEGIN…COMMIT 里以 set_config(…, true) 设下、
 *                        在同一个事务里读，事务一结束就失效；应用的连接上不会出现
 * 往这里加键之前先想清楚：只要有一处会话级地设它、而策略又读它，就会跨请求泄漏——那样的键应当进 APP_KEYS。
 */
export const TRANSACTION_ONLY_APP_KEYS = ['app.migration_token'] as const
/** 这条连接第一次用于事务时记下的样子；事务结束后要回到它 */
export interface Baseline {
  settings: string
  prepared: number
}
const BASELINE_SQL = `SELECT ${SESSION_SETTINGS_SQL} AS settings, (SELECT count(*) FROM pg_catalog.pg_prepared_statements)::int AS prepared`
/**
 * 事务结束后查一次连接状态。临时对象一项看“临时模式里有没有任何对象”：临时表、视图、序列、函数、域、枚举等类型、
 * 运算符、排序规则……每个直接放在模式里的对象都在 pg_depend 里登记了对所在模式的依赖，按它数就不会漏掉哪一类
 * （索引、行类型这类挂在别的对象下面的，随它们的主对象一起算）。走 pg_depend 的引用索引；这条连接还没建过临时模式时
 * （pg_my_temp_schema() = 0，绝大多数连接）直接短路为 0，不查表。
 */
const STATE_SQL = `SELECT current_setting('role') AS role,
  ${APP_KEYS.map((k, i) => `coalesce(current_setting('${k}', true), '') AS a${i}`).join(', ')},
  CASE WHEN pg_catalog.pg_my_temp_schema() = 0::pg_catalog.oid THEN 0
       ELSE (SELECT count(*) FROM pg_catalog.pg_depend
              WHERE refclassid = 'pg_catalog.pg_namespace'::pg_catalog.regclass AND refobjid = pg_catalog.pg_my_temp_schema())::int END AS temp_objects,
  (SELECT count(*) FROM pg_catalog.pg_cursors WHERE name <> '')::int AS cursors,
  (SELECT count(*) FROM pg_catalog.pg_listening_channels())::int AS listening,
  (SELECT count(*) FROM pg_catalog.pg_locks WHERE pid = pg_catalog.pg_backend_pid() AND locktype = 'advisory')::int AS advisory_locks,
  (SELECT count(*) FROM pg_catalog.pg_prepared_statements)::int AS prepared,
  ${SESSION_SETTINGS_SQL} AS settings`
/** STATE_SQL 的一行：role、a0…（APP_KEYS 依次对应）、temp_objects、cursors、listening、advisory_locks、prepared、settings */
export type StateRow = Record<string, string | number>
const toBaseline = (row: Record<string, unknown> | undefined): Baseline | null =>
  row ? { settings: String(row.settings ?? ''), prepared: Number(row.prepared ?? 0) } : null
/** 把 SESSION_SETTINGS_SQL 的结果拆成 名字 → 值：一行一个 name=value，值里可以再有等号，空行跳过 */
export const parseSettings = (text: string): Map<string, string> => {
  const m = new Map<string, string>()
  for (const line of text.split('\n')) {
    if (!line) continue
    const eq = line.indexOf('=')
    m.set(eq < 0 ? line : line.slice(0, eq), eq < 0 ? '' : line.slice(eq + 1))
  }
  return m
}
/**
 * 比较事务结束后的连接状态与基线，返回残留的说明（干净时返回 null）。纯函数：
 * 会话级设置只和基线比（基线里就有、值没变的不报）；预备语句只报比基线多出来的；角色、APP_KEYS、临时对象、游标、
 * LISTEN、会话级咨询锁一律要求为空。来源不是 session 的设置在 SESSION_SETTINGS_SQL 里就已经滤掉，不会进到这里。
 */
export function dirty(s: StateRow | undefined, baseline: Baseline | null): string | null {
  if (!s) return '读不到连接状态'
  const problems: string[] = []
  if (s.role !== 'none') problems.push(`role=${s.role}`)
  APP_KEYS.forEach((k, i) => {
    if (s[`a${i}`] !== '') problems.push(`${k} 非空`)
  })
  if (Number(s.temp_objects) > 0) problems.push(`临时模式里还有 ${s.temp_objects} 个对象（临时表、临时函数、临时类型等）`)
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
 * 出过错的连接不放回池里。记下第一次的错误（node-postgres 断线时常常接连发两次：先是原因，例如 FATAL 25P03 或套接字错误，
 * 再是 Connection terminated unexpectedly），提交之前据此判断“连接已经坏了、COMMIT 不用发了”。
 */
function borrow(c: pg.PoolClient): { failed(): boolean; error(): unknown; release(destroy: boolean): void } {
  let failed = false
  let first: unknown
  const onError = (e: unknown): void => {
    if (!failed) first = e
    failed = true
  }
  c.on('error', onError)
  return {
    failed: () => failed,
    error: () => first,
    release(destroy: boolean) {
      c.removeListener('error', onError)
      c.release(destroy || failed ? true : undefined)
    },
  }
}

/**
 * 发 COMMIT 之前先看借出的连接是不是已经出过错：出过错就一定没提交（node-postgres 对已出错的连接直接在本地拒绝查询，
 * COMMIT 根本发不出去），返回要抛的原错误；没出错返回 undefined。这一步必须在发 COMMIT 之前做：node-postgres 断线时
 * 先在连接上发 error、再让进行中的查询失败，COMMIT 出错之后再看就分不清“没发出”与“发出后断线”。
 */
function failedBeforeCommit(b: { failed(): boolean; error(): unknown }): unknown {
  if (!b.failed()) return undefined
  return b.error() ?? new Error('连接在提交之前已经出错：没有发出 COMMIT，事务没有提交')
}

/**
 * COMMIT 这一步的错误是不是“服务器明确拒绝了提交”：服务器回的普通错误——node-postgres 的 DatabaseError，
 * 带五位 SQLSTATE，严重级别是 ERROR，类别既不是 08（连接异常）也不是 57（操作员干预）。这时事务一定没提交
 * （例如延迟检查的约束冲突、序列化失败），错误原样抛出。
 * 其余一律算结果不明：没有 SQLSTATE 的连接层错误（套接字被重置、对端关闭、只收到半个应答）、没有 SQLSTATE 的 DatabaseError、
 * 08 类、57 类整类（例如同步复制等待中被 57P01 掐断时，本地其实已经提交；57014 也算）、严重级别是 FATAL 或 PANIC 的。
 * 严重级别取自服务器回的 S 字段：服务器把消息本地化（lc_messages 不是英文）时这个字段也会被翻译，
 * 认不出来就按结果不明处理——宁可保守。部署前提是 lc_messages 为英文（C），由启动时的身份核对（connect.ts）把关。
 * 迁移器（execInTransaction）用的是同一套分类。
 */
function commitRejectedByServer(e: unknown): boolean {
  if (!(e instanceof pg.DatabaseError)) return false
  const code = typeof e.code === 'string' ? e.code : ''
  if (!/^[0-9A-Z]{5}$/.test(code)) return false
  if (e.severity !== 'ERROR') return false
  return !code.startsWith('08') && !code.startsWith('57')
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
    async execInTransaction(sql: string) {
      const c = await pool.connect()
      const b = borrow(c)
      let destroy = false
      try {
        try {
          await c.query(`BEGIN;\n${sql}`)
        } catch (e) {
          // COMMIT 还没发，一定没提交：回滚掉再放回池，回滚不了（连接已坏）就丢弃
          await c.query('ROLLBACK').catch(() => {
            destroy = true
          })
          throw e
        }
        const broken = failedBeforeCommit(b)
        if (broken !== undefined) {
          destroy = true
          throw broken
        }
        let tag: string
        try {
          tag = (await c.query('COMMIT')).command ?? ''
        } catch (e) {
          destroy = true
          if (commitRejectedByServer(e)) throw e
          throw new CommitOutcomeUnknownError(e)
        }
        if (tag === 'ROLLBACK') throw new TransactionAbortedError()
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
          throw new ConnectionStateError(`读不到连接状态：${e instanceof Error ? e.message : String(e)}`, committed, { cause: e })
        }
        const problem = dirty(row, baselines.get(c) ?? null)
        if (problem) {
          destroy = true
          throw new ConnectionStateError(problem, committed)
        }
      }
      // 提交单独一次往返，与之后的状态检查分开：
      //   - 发 COMMIT 之前连接就已出错（回调执行期间会话被掐断、网络中断）：一定没提交，不发 COMMIT，抛连接上记录的原错误；
      //   - COMMIT 返回了：标签是 COMMIT 就是提交了（之后的检查出错一定带着 committed=true），标签是 ROLLBACK 就是事务已中止；
      //   - COMMIT 出错：服务器明确拒绝（普通 ERROR）时一定没提交，原样抛出；连接中断、会话被终止、致命错误时结果不明，
      //     抛 CommitOutcomeUnknownError。这几种情况连接都丢弃。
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
        const broken = failedBeforeCommit(b)
        if (broken !== undefined) {
          destroy = true
          throw broken
        }
        let tag: string
        try {
          tag = (await c.query('COMMIT')).command ?? ''
        } catch (e) {
          destroy = true
          if (commitRejectedByServer(e)) throw e
          throw new CommitOutcomeUnknownError(e)
        }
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
    // 进程内的引擎没有“应答在路上丢了”这回事：COMMIT 出错一定是服务器拒绝了提交（例如延迟检查的约束冲突），原样抛出
    execInTransaction: (sql) =>
      queue.run(async () => {
        try {
          await db.exec(`BEGIN;\n${sql}`)
          const tag = ((await db.exec('COMMIT'))[0] as { command?: string } | undefined)?.command ?? ''
          if (tag === 'ROLLBACK') throw new TransactionAbortedError()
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
            row = (await db.exec(STATE_SQL))[0]?.rows[0] as StateRow | undefined
          } catch (e) {
            await resetSession(db, baseline).catch(() => {})
            throw new ConnectionStateError(`读不到连接状态：${e instanceof Error ? e.message : String(e)}`, committed, { cause: e })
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
  for (const sql of ['RESET ROLE', 'DISCARD TEMP', 'CLOSE ALL', 'UNLISTEN *', 'SELECT pg_advisory_unlock_all()', 'DEALLOCATE ALL'])
    await db.exec(sql).catch(() => {})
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
    execInTransaction: (sql) => queue.run(() => driver.execInTransaction(sql)),
    transaction: (fn) => queue.run(() => driver.transaction(fn)),
    withSessionLock: (key, fn) => driver.withSessionLock(key, fn),
    close: () => driver.close(),
  }
}
