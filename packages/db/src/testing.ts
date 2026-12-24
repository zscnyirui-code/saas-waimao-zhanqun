// 测试用数据库。三种引擎，接口相同：
//   pglite（默认）  进程内的 PGlite，直接驱动。沙盒内可用，每次拿到一个全新的库。
//   bridge          同一个 PGlite，但应用入口走真实的 node-postgres 驱动和连接池，经内存里的一条管道相连，
//                   不占端口。用来在沙盒里覆盖线上那条驱动代码（类型解析、提交校验、连接归还）。
//   real            真实 PostgreSQL 上的一个临时库（要能连本机端口，沙盒内做不到）。按迁移文件集合的哈希先建一个模板库
//                   （同一组迁移只建一次），每个测试库从它克隆（CREATE DATABASE … TEMPLATE），不再各自跑一遍迁移。
// 三种引擎下的身份都和线上一致：迁移以库所有者执行（不是超级用户），应用入口以登录角色 app_login 执行。
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Duplex } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { vector } from '@electric-sql/pglite-pgvector'
import type pg from 'pg'
import { createDb, type Db } from './client.ts'
import { createPgPool, createSerialQueue, type Driver, pgDriver, pgliteDriver, pgliteTypeOptions, serialized } from './driver.ts'
import { loadMigrations, type MigrationFile, migrateUp } from './migrations.ts'

export type TestEngine = 'pglite' | 'bridge' | 'real'

export interface TestDb {
  /** 带角色与租户上下文的入口，和线上代码用的是同一个；连接身份是 app_login */
  db: Db
  /** 库所有者的身份（不是超级用户），只用于造数据和做断言 */
  admin: Driver
  /** db 底下的那个驱动：只给“用同一条连接另建一个受限入口”这类测试用 */
  appDriver: Driver
  engine: TestEngine
  /** 底层驱动的种类：pglite 引擎是 'pglite'，bridge 与 real 是 'pg' */
  kind: 'pglite' | 'pg'
  /** 以所有者身份执行一段多语句 SQL，并收集 NOTICE */
  execWithNotices(sql: string): Promise<string[]>
  /** 只有 bridge 引擎有：把所有连接以错误断开（模拟数据库重启、网络中断），并复位后端会话 */
  breakConnections?: () => Promise<void>
  close(): Promise<void>
}

/** 测试入口从环境变量取“只验证哪一段编号”；对真实库跑迁移的脚本不读这个变量 */
export const testRange = (env: NodeJS.ProcessEnv = process.env): string | null => env.PLATFORM_DB_ONLY_RANGE || null
export const loadTestMigrations = (): MigrationFile[] => loadMigrations(undefined, { range: testRange() })

export function testEngine(env: NodeJS.ProcessEnv = process.env): TestEngine {
  const v = env.TEST_DB ?? 'pglite'
  if (v !== 'pglite' && v !== 'bridge' && v !== 'real') throw new Error(`TEST_DB 只能是 pglite、bridge 或 real：${v}`)
  return v
}

const HERE = dirname(fileURLToPath(import.meta.url))
const CACHE_DIR = join(HERE, '..', 'node_modules', '.cache', 'platform-db')
/** 夹具的准备方式变了就加一：旧快照自动作废 */
const FIXTURE_VERSION = 3
const PGLITE_VERSION: string = (
  JSON.parse(readFileSync(join(HERE, '..', 'node_modules', '@electric-sql', 'pglite', 'package.json'), 'utf8')) as { version: string }
).version

/** 超级用户做的准备：和 tools/dev/stack.mjs 在全新集群上做的一样 */
const BOOTSTRAP_SQL = `
  DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_owner') THEN CREATE ROLE app_owner LOGIN CREATEROLE CREATEDB; END IF;
  END $$;
  CREATE EXTENSION IF NOT EXISTS vector;
  ALTER SCHEMA public OWNER TO app_owner;`
const AS_OWNER = 'SET SESSION AUTHORIZATION app_owner'
/** 应用入口的每个事务都以登录角色的身份开始；提交或回滚后自动还原 */
const AS_APP_LOGIN = 'SET LOCAL SESSION AUTHORIZATION app_login'

function fingerprint(files: MigrationFile[]): string {
  const h = createHash('sha256').update(`pglite ${PGLITE_VERSION} fixture ${FIXTURE_VERSION}\0`)
  // 按 SQL 原文算：调用方传入的文件就算改过内容、沿用旧的 sha256，也不会拿到别人的快照
  for (const f of files) h.update(f.name).update('\0').update(f.sql).update('\0')
  return h.digest('hex').slice(0, 24)
}

const newPgliteInstance = (loadDataDir?: Blob): PGlite => new PGlite({ extensions: { vector }, ...pgliteTypeOptions, ...(loadDataDir ? { loadDataDir } : {}) })

/** 只做过 BOOTSTRAP_SQL 的空库。初始化数据目录约占从零建库的三分之一，所以存一份空库快照；里面没有任何迁移，迁移照样逐个执行 */
async function emptyPglite(): Promise<PGlite> {
  const key = createHash('sha256').update(`pglite ${PGLITE_VERSION} fixture ${FIXTURE_VERSION}\0${BOOTSTRAP_SQL}`).digest('hex').slice(0, 24)
  const snap = join(CACHE_DIR, `empty-${key}.tar`)
  if (existsSync(snap)) {
    try {
      const pg = newPgliteInstance(new Blob([readFileSync(snap)]))
      await pg.waitReady
      return pg
    } catch {
      // 快照坏了就当它不存在
    }
  }
  const pg = newPgliteInstance()
  await pg.waitReady
  await pg.exec(BOOTSTRAP_SQL)
  await saveSnapshot(pg, snap)
  return pg
}

/** 先写临时文件再改名：几个测试进程同时写也不会读到半份。缓存只是加速，写不了不影响测试 */
async function saveSnapshot(pg: PGlite, snap: string): Promise<boolean> {
  try {
    mkdirSync(CACHE_DIR, { recursive: true })
    const dump = await pg.dumpDataDir('none')
    const tmp = `${snap}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
    writeFileSync(tmp, Buffer.from(await dump.arrayBuffer()))
    renameSync(tmp, snap)
    return true
  } catch {
    return false
  }
}

/** 一个迁移好的 PGlite，会话身份是库所有者 */
async function migratedPglite(files: MigrationFile[], useCache: boolean): Promise<PGlite> {
  const snap = join(CACHE_DIR, `migrated-${fingerprint(files)}.tar`)
  if (useCache && existsSync(snap)) {
    try {
      const pg = newPgliteInstance(new Blob([readFileSync(snap)]))
      await pg.waitReady
      await pg.exec(AS_OWNER)
      return pg
    } catch {
      // 快照坏了就当它不存在，重新迁移
    }
  }
  const pg = await emptyPglite()
  await pg.exec(AS_OWNER)
  await migrateUp(pgliteDriver(pg), { files, allowMissing: true })
  if (useCache && (await saveSnapshot(pg, snap))) {
    try {
      pruneCache(snap)
    } catch {
      // 清不掉旧快照不影响测试
    }
  }
  return pg
}

/** 只留最近的几份快照：迁移每改一次就多一份，不清理会涨到几个 GB */
function pruneCache(keep: string): void {
  const KEEP = 12
  const mtime = (p: string): number => {
    try {
      return statSync(p).mtimeMs
    } catch {
      return 0
    }
  }
  const entries = readdirSync(CACHE_DIR)
    .filter((n) => n.startsWith('migrated-'))
    .map((n) => join(CACHE_DIR, n))
  const others = entries.filter((p) => p.endsWith('.tar') && p !== keep).sort((a, b) => mtime(b) - mtime(a))
  for (const p of others.slice(KEEP - 1)) rmSync(p, { force: true })
  // 一小时以前留下的临时文件是写到一半被打断的
  for (const p of entries.filter((e) => e.endsWith('.tmp'))) if (Date.now() - mtime(p) > 3_600_000) rmSync(p, { force: true })
}

// ---------------------------------------------------------------- 内存桥：node-postgres ↔ PGlite

function frame(type: string, body: Buffer): Buffer {
  const b = Buffer.alloc(5 + body.length)
  b.write(type, 0, 'latin1')
  b.writeInt32BE(4 + body.length, 1)
  body.copy(b, 5)
  return b
}
const cstr = (s: string): Buffer => Buffer.concat([Buffer.from(s, 'utf8'), Buffer.from([0])])

interface Bridge {
  /** 给 pg.Pool 的 stream 选项用 */
  stream: () => Duplex
  /** 等所有管道把已经收到的数据处理完（包括连接终止时的会话复位） */
  idle(): Promise<void>
  /** 把所有管道以错误销毁，像网络中断那样；后端会话随之复位（未结束的事务回滚） */
  breakAll(): Promise<void>
}

/** 每条“连接”都是内存里的一条管道，另一头是同一个 PGlite 会话 */
function createBridge(db: PGlite): Bridge {
  const chains = new Set<{ current: Promise<unknown> }>()
  const live = new Set<Duplex>()
  const stream = (): Duplex => {
    let started = false
    const state = { current: Promise.resolve() as Promise<unknown> }
    chains.add(state)
    let chain: Promise<unknown> = Promise.resolve()
    const s = new Duplex({
      read() {},
      write(chunk: Buffer, _enc, cb) {
        chain = chain
          .then(async () => {
            if (!started) {
              // 启动包：握手由这里代答（免认证、就绪）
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
              // Terminate：真实的连接断开时，会话状态（未结束的事务、会话级的角色与设置）跟着消失。
              // 这里所有“连接”共用一个会话，所以显式复位，再回到夹具的常态身份。
              // （DISCARD ALL 不能和别的语句写在同一条多语句里，所以分三次执行）
              for (const sql of ['ROLLBACK', 'DISCARD ALL', AS_OWNER]) await db.exec(sql).catch(() => {})
              return
            }
            const res = await db.execProtocolRaw(new Uint8Array(chunk))
            if (res.length) s.push(Buffer.from(res))
          })
          .then(
            () => cb(),
            (e: Error) => cb(e),
          )
        state.current = chain
      },
    })
    live.add(s)
    s.on('close', () => live.delete(s))
    const sock = s as Duplex & Record<string, unknown>
    sock.connect = () => {
      setImmediate(() => s.emit('connect'))
    }
    for (const noop of ['setNoDelay', 'setKeepAlive', 'ref', 'unref']) sock[noop] = () => {}
    return s
  }
  return {
    stream,
    async idle() {
      // 先让出一轮事件循环，让连接池把“终止”写进管道，再等各条管道处理完
      await new Promise((resolve) => setImmediate(resolve))
      await Promise.all([...chains].map((c) => c.current.catch(() => {})))
    },
    async breakAll() {
      for (const s of [...live]) s.destroy(new Error('模拟网络中断：连接被对端重置'))
      await Promise.all([...chains].map((c) => c.current.catch(() => {})))
      // 真实的后端会话随连接一起消失；这里共用一个会话，显式复位
      for (const sql of ['ROLLBACK', 'DISCARD ALL', AS_OWNER]) await db.exec(sql).catch(() => {})
    },
  }
}

/** 内存桥上，连接被丢弃后的会话复位是异步的；出错之后等它做完，后面的断言才有确定的起点 */
function settleAfterError(driver: Driver, bridge: Bridge): Driver {
  const settle = async <T>(p: Promise<T>): Promise<T> => {
    try {
      return await p
    } catch (e) {
      await bridge.idle()
      throw e
    }
  }
  return {
    ...driver,
    query: (text, params) => settle(driver.query(text, params)),
    exec: (sql) => settle(driver.exec(sql)),
    execInTransaction: (sql) => settle(driver.execInTransaction(sql)),
    transaction: (fn) => settle(driver.transaction(fn)),
  } as Driver
}

// ---------------------------------------------------------------- 入口

export interface CreateTestDbOptions {
  files?: MigrationFile[]
  /** PGlite 迁移快照，默认开；要让迁移真的再跑一遍时传 false（仍从空库快照起步） */
  cache?: boolean
  engine?: TestEngine
}

export async function createTestDb(opts: CreateTestDbOptions = {}): Promise<TestDb> {
  const files = opts.files ?? loadTestMigrations()
  const engine = opts.engine ?? testEngine()
  if (engine === 'real') return createRealTestDb(files)

  const pglite = await migratedPglite(files, opts.cache ?? true)
  // 所有者和应用入口共用同一个会话，必须排同一条队
  const queue = createSerialQueue()
  const admin = pgliteDriver(pglite, { queue })
  let app: Driver
  let pool: pg.Pool | null = null
  let bridge: Bridge | null = null
  if (engine === 'bridge') {
    // 只有一个后端会话，连接池也只能有一条连接
    bridge = createBridge(pglite)
    pool = createPgPool({ max: 1, stream: bridge.stream as unknown as pg.PoolConfig['stream'], host: 'inmemory', user: 'app_login', database: 'postgres' })
    app = serialized(settleAfterError(pgDriver(pool, { txPreamble: AS_APP_LOGIN }), bridge), queue)
  } else {
    app = pgliteDriver(pglite, { queue, txPreamble: AS_APP_LOGIN })
  }
  return {
    db: createDb(app),
    admin,
    appDriver: app,
    ...(bridge ? { breakConnections: () => (bridge as Bridge).breakAll() } : {}),
    engine,
    kind: engine === 'bridge' ? 'pg' : 'pglite',
    execWithNotices: (sql: string) =>
      queue.run(async () => {
        const notices: string[] = []
        try {
          await pglite.exec(sql, { onNotice: (n) => notices.push(String(n.message ?? '')) })
        } finally {
          await pglite.exec('ROLLBACK; RESET ROLE').catch(() => {})
        }
        return notices
      }),
    async close() {
      if (pool) await pool.end().catch(() => {})
      await pglite.close()
    },
  }
}

/** 空库（不应用任何迁移），会话身份是库所有者；用来测迁移器本身 */
export async function createEmptyPglite(): Promise<{ driver: Driver; close(): Promise<void> }> {
  const pglite = newPgliteInstance()
  await pglite.waitReady
  await pglite.exec(BOOTSTRAP_SQL)
  await pglite.exec(AS_OWNER)
  return { driver: pgliteDriver(pglite), close: () => pglite.close() }
}

// ---------------------------------------------------------------- 真实库：模板库与收尾
//
// 角色是整个集群共用的。以前每个测试文件各建一个库、各跑一遍全部迁移，并行时迁移里“先查不存在再建角色”的 DO 块互相竞争
// （23505，pg_authid_rolname_index），整套也很慢。现在按迁移文件集合的哈希建一个模板库，同一组迁移只跑一次，
// 测试库都用 CREATE DATABASE … TEMPLATE 克隆。互斥靠维护连接上的会话级咨询锁：所有测试进程的维护连接（TEST_DATABASE_URL）
// 连的是同一个库，咨询锁按库区分，所以跨进程有效。
//   - 克隆持共享锁：多个进程可以同时从同一个模板克隆；
//   - 建模板、删旧模板持排他锁：等正在进行的克隆都做完再动手，删不到别人正在用的模板。
// 模板先建在一个临时名字下、迁移成功后再改名，半途失败（或进程被杀）不会留下一个“看起来建好了”的模板。

/** 本工具建的模板库的命名前缀：清理旧模板时只认这个前缀，别的库一概不动 */
const REAL_TEMPLATE_PREFIX = 'platform_test_tpl_'
/** 模板库的咨询锁键（随便定的常数；与迁移器的锁不在同一个库里，也不重号） */
const REAL_TEMPLATE_LOCK_KEY = 7_420_250_002
/** 收尾时等测试库上其他会话退出的上限 */
const SESSION_DRAIN_MS = 10_000
/** 模板的准备方式变了就加一：旧模板自动作废 */
const REAL_TEMPLATE_VERSION = 1

const ident = (s: string): string => `"${s.replace(/"/g, '""')}"`
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
/** 等 p 完成，最多 ms 毫秒（不论成败都不抛）；到点就不再等，计时器随即清掉，不拖住进程退出 */
async function settleWithin(p: Promise<unknown>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined
  try {
    await Promise.race([
      p.then(noop, noop),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}
const noop = (): void => {}
const withDb = (url: string, name: string): string => {
  const u = new URL(url)
  u.pathname = `/${name}`
  return u.toString()
}

/** 迁移文件集合（文件名与内容哈希）决定模板：改了、加了、删了任何一个迁移，模板名就变 */
function realTemplateName(files: MigrationFile[]): string {
  const h = createHash('sha256').update(`real template ${REAL_TEMPLATE_VERSION}\0`)
  for (const f of files) h.update(f.name).update('\0').update(f.sha256).update('\0')
  return `${REAL_TEMPLATE_PREFIX}${h.digest('hex').slice(0, 16)}`
}

type Sql = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[]; rowCount: number | null }> }

interface SessionRow {
  usename: string | null
  application_name: string | null
  state: string | null
}

/**
 * 等库 db 上的其他会话全部退出，最多 timeoutMs 毫秒；返回超时时还在的会话（全部退出时为空）。
 * 连接池的 end() 不等后端进程退出就返回（pg-pool 对每条连接调 client.end() 但不等它完成），被丢弃的连接也一样，
 * 所以关完池子之后库上常常还挂着正在退出的后端。看不到别人会话的 state 时（库所有者没有登录角色的统计权限）显示为空。
 * 只看带用户的会话（usesysid 非空）：自动清理进程没有用户，DROP DATABASE 会自己叫它退出，不用等。
 */
async function drainSessions(c: Sql, db: string, timeoutMs = SESSION_DRAIN_MS): Promise<SessionRow[]> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const r = await c.query(
      'SELECT usename::text AS usename, application_name, state FROM pg_catalog.pg_stat_activity WHERE datname = $1 AND usesysid IS NOT NULL AND pid <> pg_catalog.pg_backend_pid()',
      [db],
    )
    const rows = r.rows as SessionRow[]
    if (rows.length === 0 || Date.now() >= deadline) return rows
    await sleep(100)
  }
}

const describeSessions = (rows: SessionRow[]): string =>
  rows.map((s) => `${s.usename ?? '（未知角色）'}／${s.application_name || '（无应用名）'}／${s.state ?? '（看不到状态）'}`).join('、')

/**
 * 删掉库 db：先等上面的其他会话全部退出（最多 10 秒），再不带 FORCE 地 DROP——已经从 pg_stat_activity 里消失、还没退出进程表的后端
 * 由 DROP 自己等（PostgreSQL 最多等 5 秒）。不带 FORCE 是因为 FORCE 要去终止它们，而库所有者无权终止登录角色的后端
 * （报 permission denied to terminate process）。超时仍有会话就报错，列出它们的 usename、application_name、state（不列查询文本）；
 * 报错之前还是试一次 WITH (FORCE)，能删掉就不留垃圾库。
 */
async function dropDatabase(c: Sql, db: string): Promise<void> {
  const left = await drainSessions(c, db)
  if (left.length > 0) {
    await c.query(`DROP DATABASE IF EXISTS ${ident(db)} WITH (FORCE)`).catch(() => {})
    throw new Error(
      `测试库 ${db} 上还有 ${left.length} 个会话，等了 ${SESSION_DRAIN_MS / 1000} 秒也没退出：${describeSessions(left)}。多半是有连接借出后没有归还`,
    )
  }
  await c.query(`DROP DATABASE IF EXISTS ${ident(db)}`)
}

/** 在临时名字下建库、跑全部迁移、关掉连接、改成模板名。调用方持排他锁 */
async function buildRealTemplate(c: pg.PoolClient, ownerUrl: string, files: MigrationFile[], template: string): Promise<void> {
  const building = `${template}_b${randomBytes(4).toString('hex')}`
  await c.query(`CREATE DATABASE ${ident(building)}`)
  // 迁移器持咨询锁时独占一条连接，上限至少要是 2
  const pool = createPgPool({ connectionString: withDb(ownerUrl, building), max: 2 })
  try {
    await migrateUp(pgDriver(pool), { files, allowMissing: true })
  } catch (e) {
    await pool.end().catch(() => {})
    await dropDatabase(c, building).catch(() => {})
    throw e
  }
  await pool.end()
  // 改名与之后的克隆都要求没有别的会话连着它
  const left = await drainSessions(c, building)
  if (left.length > 0) throw new Error(`模板库 ${building} 建好之后还有 ${left.length} 个会话没有退出：${describeSessions(left)}`)
  await c.query(`ALTER DATABASE ${ident(building)} RENAME TO ${ident(template)}`)
}

/** 删掉本工具留下的旧模板（迁移文件变了）和建到一半的残骸；只认本工具的前缀。调用方持排他锁，删不掉的（有人连着）跳过 */
async function dropStaleTemplates(c: pg.PoolClient, keep: string): Promise<void> {
  const r = await c.query<{ datname: string }>('SELECT datname::text AS datname FROM pg_catalog.pg_database WHERE starts_with(datname, $1) AND datname <> $2', [
    REAL_TEMPLATE_PREFIX,
    keep,
  ])
  for (const { datname } of r.rows) await c.query(`DROP DATABASE IF EXISTS ${ident(datname)}`).catch(() => {})
}

const databaseExists = async (c: pg.PoolClient, db: string): Promise<boolean> =>
  ((await c.query('SELECT 1 FROM pg_catalog.pg_database WHERE datname = $1', [db])).rowCount ?? 0) > 0

/** 从这组迁移对应的模板克隆出测试库 name；模板不存在就先建（建的同时删掉旧模板） */
async function cloneRealTestDb(maintenance: pg.Pool, ownerUrl: string, files: MigrationFile[], name: string): Promise<void> {
  const template = realTemplateName(files)
  const c = await maintenance.connect()
  let destroy = false
  const unlock = async (fn: 'pg_advisory_unlock' | 'pg_advisory_unlock_shared'): Promise<void> => {
    // 解不了锁多半是连接坏了：丢弃连接，会话一结束锁自然释放
    await c.query(`SELECT pg_catalog.${fn}($1)`, [REAL_TEMPLATE_LOCK_KEY]).catch(() => {
      destroy = true
    })
  }
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      await c.query('SELECT pg_catalog.pg_advisory_lock_shared($1)', [REAL_TEMPLATE_LOCK_KEY])
      let cloned = false
      try {
        if (await databaseExists(c, template)) {
          await c.query(`CREATE DATABASE ${ident(name)} TEMPLATE ${ident(template)}`)
          cloned = true
        }
      } finally {
        await unlock('pg_advisory_unlock_shared')
      }
      if (cloned) return
      await c.query('SELECT pg_catalog.pg_advisory_lock($1)', [REAL_TEMPLATE_LOCK_KEY])
      try {
        // 拿到排他锁之后再看一次：别的进程可能刚刚建好
        if (!(await databaseExists(c, template))) {
          await dropStaleTemplates(c, template)
          await buildRealTemplate(c, ownerUrl, files, template)
        }
      } finally {
        await unlock('pg_advisory_unlock')
      }
    }
    throw new Error(`测试模板库 ${template} 建好之后又被删掉了（多半有另一组迁移文件的真实库测试在同时运行，互相替换模板）：等它跑完再重跑`)
  } catch (e) {
    destroy = true
    throw e
  } finally {
    c.release(destroy ? true : undefined)
  }
}

async function createRealTestDb(files: MigrationFile[]): Promise<TestDb> {
  const ownerUrl = process.env.TEST_DATABASE_URL
  const appUrl = process.env.TEST_APP_DATABASE_URL
  if (!ownerUrl || !appUrl) {
    throw new Error(
      'TEST_DB=real 时必须设置 TEST_DATABASE_URL（库所有者 app_owner）和 TEST_APP_DATABASE_URL（应用登录角色 app_login）；用 node tools/dev/with-db-env.mjs --real -- <命令>',
    )
  }
  const name = `test_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`
  const maintenance = createPgPool({ connectionString: ownerUrl, max: 1 })
  try {
    await cloneRealTestDb(maintenance, ownerUrl, files, name)
  } catch (e) {
    await maintenance.end().catch(() => {})
    throw e
  }
  const ownerPool = createPgPool({ connectionString: withDb(ownerUrl, name), max: 2 })
  const appPool = createPgPool({ connectionString: withDb(appUrl, name), max: 8 })
  const admin = pgDriver(ownerPool)
  const drop = async (): Promise<void> => {
    try {
      // 先结束所有池（借出未还的连接会让 end() 一直等：最多等 10 秒，之后由 dropDatabase 列出残留会话）
      await settleWithin(Promise.allSettled([appPool.end(), ownerPool.end()]), SESSION_DRAIN_MS)
      await dropDatabase(maintenance, name)
    } finally {
      await maintenance.end().catch(() => {})
    }
  }
  const app = pgDriver(appPool)
  return {
    db: createDb(app),
    admin,
    appDriver: app,
    engine: 'real',
    kind: 'pg',
    async execWithNotices(sql: string) {
      const notices: string[] = []
      const c = await ownerPool.connect()
      const onNotice = (n: { message?: string }) => notices.push(String(n.message ?? ''))
      c.on('notice', onNotice)
      let destroy = false
      try {
        await c.query(sql)
      } finally {
        c.off('notice', onNotice)
        await c.query('ROLLBACK; RESET ROLE').catch(() => {
          destroy = true
        })
        c.release(destroy ? true : undefined)
      }
      return notices
    },
    close: drop,
  }
}
