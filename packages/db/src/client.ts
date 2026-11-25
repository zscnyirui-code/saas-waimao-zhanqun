// 带角色与租户上下文的数据访问入口。
// 规则（方案 §4.5）：每个事务开头设置数据库角色与当前租户；业务代码拿不到“不带上下文”的连接。
//   asTenant   → 角色 app_user：只看得见 app.tenant_id 指定的租户
//   asPublic   → 角色 app_public：买家端，只能读已发布内容、写入询盘
//   asPlatform → 角色 app_platform：运营台，可跨租户；调用方必须给出员工与理由，由业务层写审计日志
import { AsyncLocalStorage } from 'node:async_hooks'
import type { Driver, Queryable } from './driver.ts'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface TenantCtx {
  tenantId: string
  userId?: string | null
}
export interface PublicCtx {
  tenantId: string
}
export interface PlatformCtx {
  staffId: string
  /** 为什么要跨租户操作；会进审计日志 */
  reason: string
  /** 只操作某一个租户时填上，策略里可据此进一步收紧 */
  tenantId?: string | null
}
export type DbRole = 'app_user' | 'app_public' | 'app_platform'

export interface Tx extends Queryable {
  readonly role: DbRole
  readonly tenantId: string | null
  readonly userId: string | null
}

export interface Db {
  readonly driver: Driver
  asTenant<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>): Promise<T>
  asPublic<T>(ctx: PublicCtx, fn: (tx: Tx) => Promise<T>): Promise<T>
  asPlatform<T>(ctx: PlatformCtx, fn: (tx: Tx) => Promise<T>): Promise<T>
  close(): Promise<void>
}

function assertUuid(v: string, what: string): string {
  if (typeof v !== 'string' || !UUID_RE.test(v)) throw new Error(`${what} 不是合法的 UUID`)
  return v.toLowerCase()
}

export function createDb(driver: Driver): Db {
  const active = new AsyncLocalStorage<true>()

  async function scoped<T>(
    role: DbRole,
    settings: { tenantId: string | null; userId: string | null; staffId: string | null; reason: string | null },
    fn: (tx: Tx) => Promise<T>,
  ): Promise<T> {
    if (active.getStore()) {
      // 嵌套会在 PGlite 上死锁，在真实库上会悄悄换成另一个连接、破坏事务语义
      throw new Error('不允许在数据库事务里再开一个带上下文的事务；请把 tx 传下去')
    }
    return active.run(true, () =>
      driver.transaction(async (q) => {
        // 角色名是常量，不接受外部输入
        await q.query(`SET LOCAL ROLE ${role}`)
        await q.query(
          `SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true),
                  set_config('app.staff_id', $3, true), set_config('app.access_reason', $4, true)`,
          [settings.tenantId ?? '', settings.userId ?? '', settings.staffId ?? '', settings.reason ?? ''],
        )
        const tx: Tx = { role, tenantId: settings.tenantId, userId: settings.userId, query: q.query.bind(q) }
        return fn(tx)
      }),
    )
  }

  // 三个入口都是 async：参数校验失败也以 rejected Promise 的形式返回，调用方只需要处理一种错误路径
  return {
    driver,
    async asTenant(ctx, fn) {
      const tenantId = assertUuid(ctx.tenantId, 'tenantId')
      const userId = ctx.userId ? assertUuid(ctx.userId, 'userId') : null
      return scoped('app_user', { tenantId, userId, staffId: null, reason: null }, fn)
    },
    async asPublic(ctx, fn) {
      const tenantId = assertUuid(ctx.tenantId, 'tenantId')
      return scoped('app_public', { tenantId, userId: null, staffId: null, reason: null }, fn)
    },
    async asPlatform(ctx, fn) {
      const staffId = assertUuid(ctx.staffId, 'staffId')
      if (!ctx.reason || ctx.reason.trim().length < 4) throw new Error('跨租户操作必须写明理由（至少 4 个字符）')
      const tenantId = ctx.tenantId ? assertUuid(ctx.tenantId, 'tenantId') : null
      return scoped('app_platform', { tenantId, userId: null, staffId, reason: ctx.reason.trim() }, fn)
    },
    close: () => driver.close(),
  }
}
