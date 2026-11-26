// 测试用数据库。三种引擎，接口相同：
//   pglite（默认）  进程内的 PGlite，直接驱动。沙盒内可用，每次拿到一个全新的库。
//   bridge          同一个 PGlite，但应用入口走真实的 node-postgres 驱动和连接池，经内存里的一条管道相连，
//                   不占端口。用来在沙盒里覆盖线上那条驱动代码（类型解析、提交校验、连接归还）。
//   real            真实 PostgreSQL 上的一个临时库（要能连本机端口，沙盒内做不到）。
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
const PGLITE_VERSION: string = (JSON.parse(readFileSync(join(HERE, '..', 'node_modules', '@electric-sql', 'pglite', 'package.json'), 'utf8')) as { version: string }).version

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
  for (const f of files) h.update(f.name).update('\0').update(f.sha256).update('\0')
  return h.digest('hex').slice(0, 24)
}

const newPgliteInstance = (loadDataDir?: Blob): PGlite => new PGlite({ extensions: { vector }, ...pgliteTypeOptions, ...(loadDataDir ? { loadDataDir } : {}) })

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
  const pg = newPgliteInstance()
  await pg.waitReady
  await pg.exec(BOOTSTRAP_SQL)
  await pg.exec(AS_OWNER)
  await migrateUp(pgliteDriver(pg), { files, allowMissing: true })
  if (useCache) {
    try {
      mkdirSync(CACHE_DIR, { recursive: true })
      const dump = await pg.dumpDataDir('none')
      const tmp = `${snap}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
      writeFileSync(tmp, Buffer.from(await dump.arrayBuffer()))
      renameSync(tmp, snap)
      pruneCache(snap)
    } catch {
      // 缓存只是加速，写不了不影响测试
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
  const others = entries
    .filter((p) => p.endsWith('.tar') && p !== keep)
    .sort((a, b) => mtime(b) - mtime(a))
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
  return { ...driver, query: (text, params) => settle(driver.query(text, params)), exec: (sql) => settle(driver.exec(sql)), transaction: (fn) => settle(driver.transaction(fn)) } as Driver
}

// ---------------------------------------------------------------- 入口

export interface CreateTestDbOptions {
  files?: MigrationFile[]
  cache?: boolean
  engine?: TestEngine
}

export async function createTestDb(opts: CreateTestDbOptions = {}): Promise<TestDb> {
  const files = opts.files ?? loadTestMigrations()
  const engine = opts.engine ?? testEngine()
  if (engine === 'real') return createRealTestDb(files)

  const pglite = await migratedPglite(files, opts.cache ?? !opts.files)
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

async function createRealTestDb(files: MigrationFile[]): Promise<TestDb> {
  const ownerUrl = process.env.TEST_DATABASE_URL
  const appUrl = process.env.TEST_APP_DATABASE_URL
  if (!ownerUrl || !appUrl) {
    throw new Error('TEST_DB=real 时必须设置 TEST_DATABASE_URL（库所有者 app_owner）和 TEST_APP_DATABASE_URL（应用登录角色 app_login）；用 node tools/dev/with-db-env.mjs --real -- <命令>')
  }
  const name = `test_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`
  const withDb = (url: string): string => {
    const u = new URL(url)
    u.pathname = `/${name}`
    return u.toString()
  }
  const maintenance = createPgPool({ connectionString: ownerUrl, max: 1 })
  await maintenance.query(`CREATE DATABASE "${name}"`)
  const ownerPool = createPgPool({ connectionString: withDb(ownerUrl), max: 2 })
  const appPool = createPgPool({ connectionString: withDb(appUrl), max: 8 })
  const admin = pgDriver(ownerPool)
  const drop = async (): Promise<void> => {
    await appPool.end().catch(() => {})
    await ownerPool.end().catch(() => {})
    await maintenance.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
    await maintenance.end()
  }
  try {
    await migrateUp(admin, { files, allowMissing: true })
  } catch (e) {
    await drop()
    throw e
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
