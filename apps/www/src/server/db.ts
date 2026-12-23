// 官网邀请码开户查验专用只读数据库单例（惰性初始化，GET /api/health 等路由绝不触发连接）。
import type { Db, Tx } from '../../../../packages/db/src/client.ts'
import { connectFromEnv, DB_ENTRIES, type DbEntry } from '../../../../packages/db/src/connect.ts'

export type { Db, Tx }

const globalForWwwDb = globalThis as unknown as { __platformWwwDb?: Promise<Db> }

function resolveWwwDbEntry(env: Readonly<Record<string, string | undefined>>): DbEntry {
  const candidate = env.DB_ENTRY ?? 'admin'
  if (!Object.hasOwn(DB_ENTRIES, candidate)) {
    throw new Error(`无效的 DB_ENTRY：${candidate}`)
  }
  return candidate as DbEntry
}

export function hasConfiguredWwwDatabase(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return Boolean(env.DATABASE_URL?.trim())
}

export function getWwwDb(): Promise<Db> {
  if (!globalForWwwDb.__platformWwwDb) {
    globalForWwwDb.__platformWwwDb = connectFromEnv({ entry: resolveWwwDbEntry(process.env) }).catch((err) => {
      globalForWwwDb.__platformWwwDb = undefined
      throw err
    })
  }
  return globalForWwwDb.__platformWwwDb
}
