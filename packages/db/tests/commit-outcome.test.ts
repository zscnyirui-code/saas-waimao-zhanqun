// 提交结果与连接丢弃（FRZ-03 第四轮审查 M1、M2、M3）。
// 这里不用测试库，而是直接把故障注入到驱动底下：
//   - 脚本化的假 pg.Pool：每条 SQL 的结果或错误由用例决定，release 的参数被记下来（真值 = 连接被丢弃）；
//   - 包一层的假 PGlite：在指定的那一次调用上抛错；
//   - 内存里的“会断线的连接”：应用一侧是真的 node-postgres 与 pg.Pool，服务端是 PGlite，
//     COMMIT 在服务端执行完以后把连接掐断，看真实客户端给出的错误被驱动怎样处理。
import { EventEmitter } from 'node:events'
import { Duplex } from 'node:stream'
import { PGlite } from '@electric-sql/pglite'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ConnectionStateError, createPgPool, pgDriver, pgliteDriver, pgliteTypeOptions } from '../src/driver.ts'
import { CommitOutcomeUnknownError } from '../src/index.ts'
import { createTestDb, type TestDb } from '../src/testing.ts'

// ---------------------------------------------------------------- 脚本化的假 pg.Pool

/** 一条“干净”的连接状态：现有 STATE_SQL 的各列都取“没有残留”的值（缺的列按没有残留处理） */
const CLEAN_ROW: Record<string, unknown> = {
  role: 'none',
  settings: '',
  prepared: 0,
  temp_objects: 0,
  cursors: 0,
  listening: 0,
  advisory_locks: 0,
  ...Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`a${i}`, ''])),
}

type Script = (text: string) => unknown

/** 默认应答：事务控制语句给对应的命令标签，其余一律给一行干净状态；多条语句给结果数组（与 pg 一致） */
function defaultReply(text: string): unknown {
  const one = (stmt: string): unknown => {
    const verb = /^\s*([A-Za-z]+)/.exec(stmt)?.[1]?.toUpperCase() ?? ''
    if (verb === 'BEGIN' || verb === 'COMMIT' || verb === 'ROLLBACK' || verb === 'SET') return { command: verb, rows: [], rowCount: null }
    return { command: 'SELECT', rows: [{ ...CLEAN_ROW }], rowCount: 1 }
  }
  const stmts = text
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)
  return stmts.length > 1 ? stmts.map(one) : one(text)
}

class FakeClient extends EventEmitter {
  readonly sql: string[] = []
  readonly released: unknown[] = []
  private readonly script: Script
  constructor(script: Script) {
    super()
    this.script = script
  }
  async query(arg: string | { text: string }): Promise<unknown> {
    const text = typeof arg === 'string' ? arg : arg.text
    this.sql.push(text)
    return this.script(text)
  }
  release(err?: unknown): void {
    this.released.push(err)
  }
}

/** 每次 connect 都给同一个假连接；script 返回 undefined 时走默认应答 */
function fakePool(script: (text: string, client: FakeClient) => unknown): { pool: pg.Pool; client: FakeClient } {
  const client: FakeClient = new FakeClient((text) => {
    const r = script(text, client)
    return r === undefined ? defaultReply(text) : r
  })
  const pool = {
    connect: async () => client,
    query: (arg: string | { text: string }) => client.query(arg),
    end: async () => {},
    on: () => pool,
  }
  return { pool: pool as unknown as pg.Pool, client }
}

const isCommit = (text: string): boolean => /^\s*COMMIT\s*;?\s*$/i.test(text)

/** 服务器返回的错误（node-postgres 里是 pg.DatabaseError，带 SQLSTATE 与严重级别） */
function serverError(code: string, severity: string): pg.DatabaseError {
  const e = new pg.DatabaseError(`探针：服务器返回 ${severity} ${code}`, 0, 'error')
  e.code = code
  e.severity = severity
  return e
}

/** 服务器回来的 DatabaseError，却没有 SQLSTATE（code 为空）；严重级别写的是 ERROR，免得被严重级别一项先认成结果不明 */
function databaseErrorWithoutCode(): pg.DatabaseError {
  const e = new pg.DatabaseError('探针：服务器返回 ERROR，却没有 SQLSTATE', 0, 'error')
  e.severity = 'ERROR'
  return e
}

/** 在 COMMIT 这一步抛出给定错误，返回驱动抛出的错误与假连接 */
async function commitFailsWith(injected: unknown): Promise<{ err: unknown; client: FakeClient }> {
  const { pool, client } = fakePool((text) => {
    if (isCommit(text)) throw injected
    return undefined
  })
  const err = await pgDriver(pool)
    .transaction(async (q) => {
      await q.query('INSERT INTO probe VALUES (1)')
    })
    .then(
      () => null,
      (e: unknown) => e,
    )
  return { err, client }
}

describe('假 pool 本身可用（对照）', () => {
  it('事务正常结束：回调的结果原样返回，连接放回池里（release 不带丢弃标记）', async () => {
    const { pool, client } = fakePool(() => undefined)
    await expect(pgDriver(pool).transaction(async (q) => (await q.query('SELECT 1')).rowCount)).resolves.toBe(1)
    expect(client.sql.some(isCommit)).toBe(true)
    expect(client.released).toHaveLength(1)
    expect(client.released[0]).toBeFalsy()
  })
})

describe('M1 COMMIT 这一步出错：区分“服务器拒绝提交”与“结果不明”（pg 驱动）', () => {
  const unknownCases: [string, () => unknown][] = [
    ['连接层错误，没有 SQLSTATE', () => new Error('Connection terminated unexpectedly')],
    ['套接字被重置：Node 的网络错误码不是 SQLSTATE', () => Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET', errno: -54, syscall: 'read' })],
    ['08 类连接异常（08006）', () => serverError('08006', 'ERROR')],
    ['08 类连接异常（08P01）', () => serverError('08P01', 'ERROR')],
    ['57P01 管理员终止会话', () => serverError('57P01', 'FATAL')],
    ['57P01 即使严重级别写的是 ERROR', () => serverError('57P01', 'ERROR')],
    ['57P02 崩溃后关闭', () => serverError('57P02', 'FATAL')],
    ['57P03 现在连不上', () => serverError('57P03', 'FATAL')],
    ['57 类的其他错误（57014，严重级别 ERROR）：类别是 57 就不算普通错误', () => serverError('57014', 'ERROR')],
    ['FATAL，类别不在 08、57', () => serverError('XX000', 'FATAL')],
    ['PANIC', () => serverError('XX000', 'PANIC')],
    // 第六轮决定 10（第五轮 L7）：严重级别取自会被翻译的 S 字段，认不出来就按结果不明；没有 SQLSTATE 的 DatabaseError 同样按结果不明
    ['L7 严重级别被翻译成中文（40001，“错误”）：认不出就按结果不明', () => serverError('40001', '错误')],
    ['L7 严重级别被翻译成中文（XX000，“致命错误”）', () => serverError('XX000', '致命错误')],
    ['L7 没有 SQLSTATE 的 DatabaseError（严重级别写的是 ERROR）', () => databaseErrorWithoutCode()],
  ]
  for (const [label, make] of unknownCases) {
    it(`M1 ${label} → CommitOutcomeUnknownError（committed: 'unknown'，cause 是原错误），连接被丢弃`, async () => {
      const injected = make()
      const { err, client } = await commitFailsWith(injected)
      expect(err).toBeInstanceOf(CommitOutcomeUnknownError)
      expect(err).toBeInstanceOf(Error)
      expect((err as { committed: unknown }).committed).toBe('unknown')
      expect((err as Error).cause).toBe(injected)
      expect(client.released).toHaveLength(1)
      expect(client.released[0]).toBeTruthy()
    })
  }

  const ordinaryCases: [string, () => pg.DatabaseError][] = [
    ['40001 序列化失败', () => serverError('40001', 'ERROR')],
    ['23505 延迟检查的唯一约束冲突', () => serverError('23505', 'ERROR')],
    ['40P01 死锁', () => serverError('40P01', 'ERROR')],
  ]
  for (const [label, make] of ordinaryCases) {
    it(`M1 服务器拒绝提交的普通错误（${label}）：没有提交，原样抛出，不包装`, async () => {
      const injected = make()
      const { err } = await commitFailsWith(injected)
      expect(err).toBe(injected)
    })
  }

  it('M1 新错误类从 @platform/db 的入口导出，是 Error 的子类', () => {
    expect(typeof CommitOutcomeUnknownError).toBe('function')
    expect(CommitOutcomeUnknownError.prototype).toBeInstanceOf(Error)
  })
})

describe('M2 提交成功、随后的状态查询失败：ConnectionStateError 且 committed === true', () => {
  it('M2 pg 驱动（假 pool）：COMMIT 正常返回，紧接着的状态查询抛错 → committed 为真，连接被丢弃', async () => {
    const injected = new Error('探针：提交之后读连接状态失败')
    let committed = false
    const { pool, client } = fakePool((text) => {
      if (isCommit(text)) {
        committed = true
        return { command: 'COMMIT', rows: [], rowCount: null }
      }
      // 提交之后的任何一次查询都失败（也就是状态查询）
      if (committed) throw injected
      return undefined
    })
    const err = await pgDriver(pool)
      .transaction(async (q) => {
        await q.query('INSERT INTO probe VALUES (1)')
      })
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ConnectionStateError)
    expect((err as ConnectionStateError).committed).toBe(true)
    // 抛出的确实是状态查询那次失败，不是别处出错
    expect((err as Error).cause === injected || (err as Error).message.includes(injected.message)).toBe(true)
    expect(client.released).toHaveLength(1)
    expect(client.released[0]).toBeTruthy()
  })

  describe('M2 pglite 驱动（包一层假 db）', () => {
    let real: PGlite
    beforeAll(async () => {
      real = new PGlite({ ...pgliteTypeOptions })
      await real.waitReady
      await real.exec('CREATE TABLE m2_probe (x int)')
    })
    afterAll(async () => {
      await real.close()
    })

    it('M2 COMMIT 正常、提交后的第一次调用（状态查询）抛错 → committed 为真，会话复位后下一个事务照常', async () => {
      const injected = new Error('探针：pglite 上提交之后读连接状态失败')
      // 只注入一次：第一笔事务提交之后的第一次调用失败，之后一切照常
      let armed = true
      let failNext = false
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
          if (armed && isCommit(sql)) {
            armed = false
            failNext = true
          }
          return r
        },
        close: () => real.close(),
      }
      const driver = pgliteDriver(fake as unknown as PGlite)
      const err = await driver
        .transaction(async (q) => {
          await q.query('INSERT INTO m2_probe VALUES (1)')
        })
        .catch((e: unknown) => e)
      expect(err).toBeInstanceOf(ConnectionStateError)
      expect((err as ConnectionStateError).committed).toBe(true)
      expect((err as Error).cause === injected || (err as Error).message.includes(injected.message)).toBe(true)
      expect((await real.query<{ n: number }>('SELECT count(*)::int AS n FROM m2_probe')).rows[0]?.n).toBe(1)
      await expect(driver.transaction(async (q) => (await q.query<{ one: number }>('SELECT 1 AS one')).rows[0]?.one)).resolves.toBe(1)
    })
  })
})

describe('M3 pg 驱动的 exec：ROLLBACK 本身失败时连接被丢弃', () => {
  it('M3 exec 出错、随后的 ROLLBACK 也失败 → 报的是 exec 的原错误（不被 ROLLBACK 的错误盖掉），连接被丢弃', async () => {
    const execError = serverError('22012', 'ERROR')
    const { pool, client } = fakePool((text) => {
      if (/^\s*ROLLBACK\s*;?\s*$/i.test(text)) throw new Error('探针：ROLLBACK 也失败了')
      if (text.includes('1/0')) throw execError
      return undefined
    })
    const err = await pgDriver(pool)
      .exec('BEGIN; SELECT 1/0')
      .then(
        () => null,
        (e: unknown) => e,
      )
    expect(err).not.toBeNull()
    expect(err === execError || (err as Error).cause === execError).toBe(true)
    expect(client.released).toHaveLength(1)
    expect(client.released[0]).toBeTruthy()
  })

  it('M3 exec 成功：连接放回池里（对照）', async () => {
    const { pool, client } = fakePool(() => undefined)
    await expect(pgDriver(pool).exec('SELECT 1')).resolves.toBeUndefined()
    expect(client.released).toHaveLength(1)
    expect(client.released[0]).toBeFalsy()
  })
})

// ---------------------------------------------------------------- L5 L8：COMMIT 根本没发出（第六轮决定 8）

/**
 * 像 node-postgres 那样的假连接：一旦发出过 'error' 事件（连接已死），之后的查询在本地直接被拒绝、不发报文
 * （node-postgres 报 Client has encountered a connection error and is not queryable）。client.sql 记下驱动尝试过的每条语句。
 */
function brittlePool(): { pool: pg.Pool; client: FakeClient } {
  let broken = false
  const { pool, client } = fakePool(() => {
    if (broken) throw new Error('Client has encountered a connection error and is not queryable')
    return undefined
  })
  client.on('error', () => {
    broken = true
  })
  return { pool, client }
}

describe('L5 L8 COMMIT 发出之前连接就已经出错：一定没提交，抛出连接上记录的原错误，连接丢弃（pg 驱动）', () => {
  const cases: [string, () => Error][] = [
    ['会话被 idle_in_transaction_session_timeout 掐断（FATAL 25P03）', () => serverError('25P03', 'FATAL')],
    ['套接字被重置（ECONNRESET）', () => Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET', errno: -54, syscall: 'read' })],
  ]
  for (const [label, make] of cases) {
    it(`L5 L8 回调返回之前连接发出了 error（${label}）→ 调用方拿到原错误本身（不是 CommitOutcomeUnknownError，信息里没有“COMMIT 已发出”），COMMIT 没有发出，连接被丢弃`, async () => {
      const injected = make()
      const { pool, client } = brittlePool()
      const err = await pgDriver(pool)
        .transaction(async (q) => {
          await q.query('INSERT INTO probe VALUES (1)')
          client.emit('error', injected)
        })
        .then(
          () => null,
          (e: unknown) => e,
        )
      expect(err).not.toBeInstanceOf(CommitOutcomeUnknownError)
      expect(err).toBe(injected)
      expect(String((err as Error).message)).not.toContain('COMMIT 已发出')
      expect(client.sql.some(isCommit), client.sql.join('\n')).toBe(false)
      expect(client.released).toHaveLength(1)
      expect(client.released[0]).toBeTruthy()
    })
  }

  // 决定 8 的后半句：COMMIT 往返途中出错的维持 M1 的分类。node-postgres 在连接断开时先在连接上发 error、再让进行中的查询失败，
  // 所以“COMMIT 出错之后再看连接有没有出过错”分不清没发出与发出后断线——这条钉住检查必须在发 COMMIT 之前做
  it('L5 L8 对照：COMMIT 已经发出、往返途中连接才出错（连接上先发 error，COMMIT 随之失败）→ 仍按 M1 判为结果不明', async () => {
    const injected = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET', errno: -54, syscall: 'read' })
    const { pool, client } = fakePool((text, c) => {
      if (isCommit(text)) {
        c.emit('error', injected)
        throw injected
      }
      return undefined
    })
    const err = await pgDriver(pool)
      .transaction(async (q) => {
        await q.query('INSERT INTO probe VALUES (1)')
      })
      .then(
        () => null,
        (e: unknown) => e,
      )
    expect(err).toBeInstanceOf(CommitOutcomeUnknownError)
    expect((err as Error).cause).toBe(injected)
    expect(client.sql.some(isCommit)).toBe(true)
    expect(client.released).toHaveLength(1)
    expect(client.released[0]).toBeTruthy()
  })

  it('L5 L8 以借出期间记下的出错为准：假连接即使还能查询，连接发出过 error 之后 COMMIT 也不发出，抛原错误', async () => {
    const injected = serverError('25P03', 'FATAL')
    const { pool, client } = fakePool(() => undefined)
    const err = await pgDriver(pool)
      .transaction(async (q) => {
        await q.query('INSERT INTO probe VALUES (1)')
        client.emit('error', injected)
      })
      .then(
        () => null,
        (e: unknown) => e,
      )
    expect(err).toBe(injected)
    expect(client.sql.some(isCommit), client.sql.join('\n')).toBe(false)
    expect(client.released).toHaveLength(1)
    expect(client.released[0]).toBeTruthy()
  })
})

describe('L8 内存桥（真实 node-postgres ↔ PGlite）：回调执行期间连接被断开、回调正常返回', () => {
  const A = '00000000-0000-4000-8000-0000000000a1'
  let t: TestDb
  beforeAll(async () => {
    t = await createTestDb({ engine: 'bridge' })
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
        ('${A}','tenant-a','A Co','甲公司','MY','lighting','1.0');
      RESET ROLE;`)
  })
  afterAll(async () => {
    await t.close()
  })

  it('L8 写入一行之后连接断开 → 调用方拿到连接上记录的原错误（不是 CommitOutcomeUnknownError，信息里没有“COMMIT 已发出”），这一行没有提交，进程不退出，之后的事务照常', async () => {
    const breakAll = t.breakConnections
    if (!breakAll) throw new Error('bridge 引擎应当提供 breakConnections')
    const unhandled: unknown[] = []
    const onUncaught = (e: unknown): void => {
      unhandled.push(e)
    }
    process.on('uncaughtException', onUncaught)
    let err: unknown
    try {
      err = await t.db
        .asTenant({ tenantId: A, actor: 'SYSTEM' }, async (tx) => {
          await tx.query("INSERT INTO inquiry (tenant_id, channel, message) VALUES ($1, 'WEB_FORM', 'l8-never-committed')", [A])
          await breakAll()
          // 回调接着做别的事（让出事件循环）：node-postgres 在下一轮才在连接上发出 error，这里等它发出之后再返回，
          // 也就是“COMMIT 之前连接就已经出错”的情形（不让出的话 COMMIT 会先写进已断的管道，那属于往返途中出错，按 M1 分类）
          await new Promise((r) => setTimeout(r, 20))
        })
        .then(
          () => null,
          (e: unknown) => e,
        )
      await new Promise((r) => setTimeout(r, 50))
    } finally {
      process.off('uncaughtException', onUncaught)
    }
    expect(unhandled).toEqual([])
    expect(err).toBeInstanceOf(Error)
    expect(err).not.toBeInstanceOf(CommitOutcomeUnknownError)
    expect((err as Error).message).not.toContain('COMMIT 已发出')
    // 连接上记录的错误：管道被销毁时的那个错误，或 node-postgres 随后报的连接意外终止
    expect((err as Error).message).toMatch(/模拟网络中断|Connection terminated/)
    const r = await t.db.asTenant({ tenantId: A, actor: 'SYSTEM' }, (tx) => tx.query<{ n: number }>("SELECT count(*)::int AS n FROM inquiry WHERE message = 'l8-never-committed'"))
    expect(r.rows[0]?.n).toBe(0)
  })
})

// ---------------------------------------------------------------- 会断线的连接：真实的 node-postgres ↔ PGlite

function frame(type: string, body: Buffer): Buffer {
  const b = Buffer.alloc(5 + body.length)
  b.write(type, 0, 'latin1')
  b.writeInt32BE(4 + body.length, 1)
  body.copy(b, 5)
  return b
}
const cstr = (s: string): Buffer => Buffer.concat([Buffer.from(s, 'utf8'), Buffer.from([0])])

/** 应答里第一条标签为 COMMIT 的 CommandComplete 消息结束的位置；没有则为 -1 */
function commitCompleteEnd(res: Buffer): number {
  let i = 0
  while (i + 5 <= res.length) {
    const type = String.fromCharCode(res[i] as number)
    const len = res.readInt32BE(i + 1)
    const end = i + 1 + len
    if (type === 'C' && res.toString('utf8', i + 5, end - 1) === 'COMMIT') return end
    i = end
  }
  return -1
}

type CutMode = 'reset' | 'close' | 'half'

/**
 * 每条“连接”是内存里的一条管道，另一头是同一个 PGlite 会话。armCut() 之后，服务端一旦执行完 COMMIT：
 *   reset  不回应答，以套接字被重置的错误销毁连接；
 *   close  不回应答，对端正常关闭；
 *   half   只送出 CommandComplete（COMMIT），不送 ReadyForQuery，随即关闭。
 * （node-postgres 以底层流的 close 事件判断连接断开，所以“正常关闭”也要销毁流，只是不带错误。）
 */
function cuttingBridge(db: PGlite) {
  let armed: CutMode | null = null
  const stream = (): Duplex => {
    let started = false
    let chain: Promise<unknown> = Promise.resolve()
    // 断线动作放到写回调之后再做，免得在写到一半时销毁流
    let after: (() => void) | null = null
    const s = new Duplex({
      read() {},
      write(chunk: Buffer, _enc, cb) {
        chain = chain
          .then(async () => {
            if (!started) {
              started = true
              s.push(
                Buffer.concat([
                  frame('R', Buffer.from([0, 0, 0, 0])),
                  frame('S', Buffer.concat([cstr('server_version'), cstr('18.0')])),
                  frame('S', Buffer.concat([cstr('client_encoding'), cstr('UTF8')])),
                  frame('S', Buffer.concat([cstr('standard_conforming_strings'), cstr('on')])),
                  frame('S', Buffer.concat([cstr('integer_datetimes'), cstr('on')])),
                  frame('K', Buffer.from([0, 0, 0, 1, 0, 0, 0, 2])),
                  frame('Z', Buffer.from('I')),
                ]),
              )
              return
            }
            if (chunk[0] === 0x58) {
              // Terminate：真实连接断开时未结束的事务随会话消失；这里共用一个会话，显式回滚
              await db.exec('ROLLBACK').catch(() => {})
              return
            }
            const res = Buffer.from(await db.execProtocolRaw(new Uint8Array(chunk)))
            const cut = armed ? commitCompleteEnd(res) : -1
            if (armed && cut >= 0) {
              const mode = armed
              armed = null
              if (mode === 'reset') {
                after = () => s.destroy(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET', errno: -54, syscall: 'read' }))
              } else {
                if (mode === 'half') s.push(res.subarray(0, cut))
                after = () => {
                  s.push(null)
                  setImmediate(() => s.destroy())
                }
              }
              return
            }
            if (res.length) s.push(res)
          })
          .then(
            () => {
              cb()
              const act = after
              after = null
              if (act) setImmediate(act)
            },
            (e: Error) => cb(e),
          )
      },
    })
    const sock = s as Duplex & Record<string, unknown>
    sock.connect = () => {
      setImmediate(() => s.emit('connect'))
    }
    for (const noop of ['setNoDelay', 'setKeepAlive', 'ref', 'unref']) sock[noop] = () => {}
    return s
  }
  return {
    stream,
    armCut(mode: CutMode) {
      armed = mode
    },
  }
}

describe('M1 真实的 node-postgres：COMMIT 在服务端已生效、应答没送到', () => {
  let db: PGlite
  let bridge: ReturnType<typeof cuttingBridge>
  let pool: pg.Pool
  beforeAll(async () => {
    db = new PGlite({ ...pgliteTypeOptions })
    await db.waitReady
    await db.exec('CREATE TABLE m1_probe (k text PRIMARY KEY)')
    bridge = cuttingBridge(db)
    pool = createPgPool({ max: 1, stream: bridge.stream as unknown as pg.PoolConfig['stream'], host: 'inmemory', user: 'postgres', database: 'postgres' })
  })
  afterAll(async () => {
    await pool.end().catch(() => {})
    await db.close()
  })
  const rows = async (k: string): Promise<number> => (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM m1_probe WHERE k = $1', [k])).rows[0]?.n ?? -1

  for (const mode of ['reset', 'close', 'half'] as const) {
    it(`M1 断线方式 ${mode}：调用方拿到 CommitOutcomeUnknownError（committed: 'unknown'），数据其实已经提交；连接被丢弃，之后的事务照常`, async () => {
      const driver = pgDriver(pool)
      // 先用一次，让这条连接记下基线
      await driver.transaction(async (q) => {
        await q.query('SELECT 1')
      })
      bridge.armCut(mode)
      const err = await driver
        .transaction(async (q) => {
          await q.query('INSERT INTO m1_probe (k) VALUES ($1)', [mode])
        })
        .catch((e: unknown) => e)
      expect(err).toBeInstanceOf(CommitOutcomeUnknownError)
      expect((err as { committed: unknown }).committed).toBe('unknown')
      expect((err as Error).cause).toBeInstanceOf(Error)
      expect(await rows(mode)).toBe(1)
      // 出过错的连接不放回池里
      expect(pool.idleCount).toBe(0)
      const again = await driver.transaction(async (q) => (await q.query<{ n: number }>('SELECT count(*)::int AS n FROM m1_probe')).rows[0]?.n)
      expect(again).toBeGreaterThanOrEqual(1)
    })
  }
})
