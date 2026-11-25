// 按环境变量建立应用用的数据库入口。应用进程用登录角色 app_login 连接：
// 它自己没有任何表权限，只能在事务里切换成三个行级安全角色之一。
import pg from 'pg'
import { createDb, type Db } from './client.ts'
import { pgDriver } from './driver.ts'

export function connectFromEnv(env: NodeJS.ProcessEnv = process.env): Db {
  const url = env.DATABASE_URL
  if (!url) throw new Error('缺少 DATABASE_URL')
  const pool = new pg.Pool({
    connectionString: url,
    max: Number(env.PG_POOL_MAX ?? 10),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    application_name: env.APP_NAME ?? 'platform',
  })
  // 连接出错（数据库重启等）时不要让进程因未处理的事件崩掉；下一次取连接会重连
  pool.on('error', () => {})
  return createDb(pgDriver(pool))
}
