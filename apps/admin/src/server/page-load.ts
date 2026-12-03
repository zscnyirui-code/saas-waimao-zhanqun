// 询盘页面的数据装载：把“数据库连不上”“不是成员”这两种情况转成页面能显示的状态，而不是整页报错。
import { AppError } from '@platform/core'
import { getDb } from '@/server/db'

export type Loaded<T> = { ok: true; data: T } | { ok: false; reason: 'db_down' | 'no_member' | 'invalid_input' }

export async function load<T>(fn: (db: Awaited<ReturnType<typeof getDb>>) => Promise<T>): Promise<Loaded<T>> {
  let db: Awaited<ReturnType<typeof getDb>>
  try {
    db = await getDb()
  } catch (e) {
    console.error('[admin] database unavailable:', e instanceof Error ? e.message : e)
    return { ok: false, reason: 'db_down' }
  }
  try {
    return { ok: true, data: await fn(db) }
  } catch (e) {
    if (e instanceof AppError && e.code === 'forbidden') return { ok: false, reason: 'no_member' }
    if (e instanceof AppError && e.code === 'invalid_input') return { ok: false, reason: 'invalid_input' }
    if (e instanceof AppError) throw e
    console.error('[admin] query failed:', e instanceof Error ? e.message : e)
    return { ok: false, reason: 'db_down' }
  }
}
