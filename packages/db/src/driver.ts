// 两种驱动、同一个接口：真实 PostgreSQL（pg）与进程内的 PGlite。
// 业务代码不直接用这里的东西，只用 client.ts 里带角色与租户上下文的事务。
import type { PGlite } from '@electric-sql/pglite'
import type pg from 'pg'

export interface QueryResult<R> {
  rows: R[]
  rowCount: number
}
export interface Queryable {
  query<R = Record<string, unknown>>(text: string, params?: readonly unknown[]): Promise<QueryResult<R>>
}
export interface Driver extends Queryable {
  readonly kind: 'pg' | 'pglite'
  /** 多语句、无参数，仅供迁移与测试脚本使用 */
  exec(sql: string): Promise<void>
  /** 独占一个连接跑完整个事务；fn 抛错则回滚 */
  transaction<T>(fn: (q: Queryable) => Promise<T>): Promise<T>
  close(): Promise<void>
}

// ---------- 真实 PostgreSQL ----------
export function pgDriver(pool: pg.Pool): Driver {
  return {
    kind: 'pg',
    async query<R>(text: string, params?: readonly unknown[]) {
      const r = await pool.query(text, params as unknown[] | undefined)
      return { rows: r.rows as R[], rowCount: r.rowCount ?? 0 }
    },
    async exec(sql: string) {
      const c = await pool.connect()
      try {
        await c.query(sql)
      } finally {
        c.release()
      }
    },
    async transaction<T>(fn: (q: Queryable) => Promise<T>): Promise<T> {
      const c = await pool.connect()
      let broken = false
      try {
        await c.query('BEGIN')
        const q: Queryable = {
          async query<R>(text: string, params?: readonly unknown[]) {
            const r = await c.query(text, params as unknown[] | undefined)
            return { rows: r.rows as R[], rowCount: r.rowCount ?? 0 }
          },
        }
        const out = await fn(q)
        await c.query('COMMIT')
        return out
      } catch (e) {
        try {
          await c.query('ROLLBACK')
        } catch {
          broken = true
        }
        throw e
      } finally {
        // 回滚都失败的连接不放回池里，避免把残留的角色与租户设置带给下一个请求
        c.release(broken ? true : undefined)
      }
    },
    async close() {
      await pool.end()
    },
  }
}

// ---------- PGlite（单连接：事务之间用互斥锁串行）----------
export function pgliteDriver(db: PGlite): Driver {
  let tail: Promise<unknown> = Promise.resolve()
  function serialize<T>(job: () => Promise<T>): Promise<T> {
    const run = tail.then(job, job)
    tail = run.catch(() => {})
    return run
  }
  const raw: Queryable = {
    async query<R>(text: string, params?: readonly unknown[]) {
      const r = await db.query<R>(text, params as unknown[] | undefined)
      return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length }
    },
  }
  return {
    kind: 'pglite',
    query: (text, params) => serialize(() => raw.query(text, params)),
    exec: (sql) => serialize(async () => void (await db.exec(sql))),
    transaction: <T>(fn: (q: Queryable) => Promise<T>) =>
      serialize(async () => {
        await db.exec('BEGIN')
        try {
          const out = await fn(raw)
          await db.exec('COMMIT')
          return out
        } catch (e) {
          await db.exec('ROLLBACK').catch(() => {})
          throw e
        } finally {
          // 事务外不应残留角色：SET LOCAL 随事务结束失效，这里再兜一次底
          await db.exec('RESET ROLE').catch(() => {})
        }
      }),
    close: () => db.close(),
  }
}
