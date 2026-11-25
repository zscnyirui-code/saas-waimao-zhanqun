// 测试用数据库。默认是进程内的 PGlite（沙盒内可用，每次拿到一个全新的库）；
// TEST_DB=real 时在真实 PostgreSQL 上建一个临时库（要能连本机端口，沙盒内做不到）。
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { vector } from '@electric-sql/pglite-pgvector'
import { createDb, type Db } from './client.ts'
import { type Driver, pgDriver, pgliteDriver } from './driver.ts'
import { loadMigrations, type MigrationFile, migrateUp } from './migrations.ts'

export interface TestDb {
  /** 带角色与租户上下文的入口，和线上代码用的是同一个 */
  db: Db
  /** 库的所有者身份（PGlite 里是超级用户），只用于造数据和做断言 */
  admin: Driver
  kind: 'pglite' | 'pg'
  /** 执行一段多语句 SQL，并收集 NOTICE（只有 PGlite 能收集） */
  execWithNotices(sql: string): Promise<string[]>
  close(): Promise<void>
}

const CACHE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'node_modules', '.cache', 'platform-db')

function fingerprint(files: MigrationFile[]): string {
  const h = createHash('sha256')
  for (const f of files) h.update(f.name).update('\0').update(f.sha256).update('\0')
  return h.digest('hex').slice(0, 24)
}

async function newPglite(files: MigrationFile[], useCache: boolean): Promise<PGlite> {
  const snap = join(CACHE_DIR, `migrated-${fingerprint(files)}.tar`)
  if (useCache && existsSync(snap)) {
    try {
      const blob = new Blob([readFileSync(snap)])
      const pg = new PGlite({ extensions: { vector }, loadDataDir: blob })
      await pg.waitReady
      return pg
    } catch {
      // 快照坏了就当它不存在，重新迁移
    }
  }
  const pg = new PGlite({ extensions: { vector } })
  await pg.waitReady
  await migrateUp(pgliteDriver(pg), { files })
  if (useCache) {
    try {
      mkdirSync(CACHE_DIR, { recursive: true })
      const dump = await pg.dumpDataDir('none')
      const tmp = `${snap}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
      writeFileSync(tmp, Buffer.from(await dump.arrayBuffer()))
      renameSync(tmp, snap)
    } catch {
      // 缓存只是加速，写不了不影响测试
    }
  }
  return pg
}

export async function createTestDb(opts: { files?: MigrationFile[]; cache?: boolean } = {}): Promise<TestDb> {
  const files = opts.files ?? loadMigrations()
  if ((process.env.TEST_DB ?? 'pglite') === 'real') return createRealTestDb(files)
  const pg = await newPglite(files, opts.cache ?? !opts.files)
  const admin = pgliteDriver(pg)
  return {
    db: createDb(admin),
    admin,
    kind: 'pglite',
    async execWithNotices(sql: string) {
      const notices: string[] = []
      await pg.exec(sql, { onNotice: (n) => notices.push(String(n.message ?? '')) })
      return notices
    },
    close: () => pg.close(),
  }
}

/** 空库（不应用任何迁移），用来测迁移器本身 */
export async function createEmptyPglite(): Promise<{ driver: Driver; close(): Promise<void> }> {
  const pg = new PGlite({ extensions: { vector } })
  await pg.waitReady
  return { driver: pgliteDriver(pg), close: () => pg.close() }
}

async function createRealTestDb(files: MigrationFile[]): Promise<TestDb> {
  const url = process.env.TEST_DATABASE_URL
  if (!url) throw new Error('TEST_DB=real 时必须设置 TEST_DATABASE_URL（用库所有者 app_owner 的连接串）')
  const { default: pgmod } = await import('pg')
  const name = `test_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`
  const adminPool = new pgmod.Pool({ connectionString: url, max: 1 })
  await adminPool.query(`CREATE DATABASE "${name}"`)
  const u = new URL(url)
  u.pathname = `/${name}`
  const pool = new pgmod.Pool({ connectionString: u.toString(), max: 8 })
  const admin = pgDriver(pool)
  try {
    await migrateUp(admin, { files })
  } catch (e) {
    await pool.end()
    await adminPool.query(`DROP DATABASE IF EXISTS "${name}"`)
    await adminPool.end()
    throw e
  }
  return {
    db: createDb(admin),
    admin,
    kind: 'pg',
    async execWithNotices(sql: string) {
      const notices: string[] = []
      const c = await pool.connect()
      const onNotice = (n: { message?: string }) => notices.push(String(n.message ?? ''))
      c.on('notice', onNotice)
      try {
        await c.query(sql)
      } finally {
        c.off('notice', onNotice)
        await c.query('RESET ROLE').catch(() => {})
        c.release()
      }
      return notices
    },
    async close() {
      await pool.end()
      await adminPool.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
      await adminPool.end()
    },
  }
}
