// 这个进程的数据库入口。商户后台只开放它用得到的角色（见 @platform/db 的 DB_ENTRIES）；
// 连接身份在第一次使用时核对，对不上就拒绝工作。
import { connectFromEnv, type Db, DB_ENTRIES, type DbEntry } from '@platform/db'
import { createPreviewDb, previewEnabled } from './dev-preview'

const globalForDb = globalThis as unknown as { __platformDb?: Promise<Db> }

function entry(): DbEntry {
  const v = process.env.DB_ENTRY ?? 'admin'
  if (!Object.hasOwn(DB_ENTRIES, v)) throw new Error(`DB_ENTRY 写法不对：${v}`)
  return v as DbEntry
}

/** 开发模式下模块会被反复重新加载：把连接池挂在 globalThis 上，免得越建越多 */
export function getDb(): Promise<Db> {
  if (!globalForDb.__platformDb) {
    // 本机预览（APP_PROFILE=local 且 ADMIN_DB=pglite）：进程内 PGlite 加演示数据，见 dev-preview.ts
    const connect = previewEnabled() ? createPreviewDb() : connectFromEnv({ entry: entry() })
    globalForDb.__platformDb = connect.catch((e) => {
      globalForDb.__platformDb = undefined
      throw e
    })
  }
  return globalForDb.__platformDb
}
