// 带角色与租户上下文的数据访问入口。
// 规则（方案 §4.5）：每个事务开头设置数据库角色与当前租户；业务代码拿不到“不带上下文”的连接。
//   asTenant   → 角色 app_user：只看得见 app.tenant_id 指定的租户
//   asPublic   → 角色 app_public：买家端，只能读已发布内容、写入询盘
//   asPlatform → 角色 app_platform：运营台，可跨租户；调用方必须给出员工与理由，由业务层写审计日志
// 一个进程只开放它用得到的入口（买家端进程只有 asPublic），其余入口调用即报错。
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
export const DB_ROLES = ['app_user', 'app_public', 'app_platform'] as const
export type DbRole = (typeof DB_ROLES)[number]

export interface Tx extends Queryable {
  readonly role: DbRole
  readonly tenantId: string | null
  readonly userId: string | null
}

export interface Db {
  /** 这个入口开放了哪些角色 */
  readonly roles: readonly DbRole[]
  asTenant<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>): Promise<T>
  asPublic<T>(ctx: PublicCtx, fn: (tx: Tx) => Promise<T>): Promise<T>
  asPlatform<T>(ctx: PlatformCtx, fn: (tx: Tx) => Promise<T>): Promise<T>
  close(): Promise<void>
}

function assertUuid(v: string, what: string): string {
  if (typeof v !== 'string' || !UUID_RE.test(v)) throw new Error(`${what} 不是合法的 UUID`)
  return v.toLowerCase()
}

export interface CreateDbOptions {
  /** 这个进程允许用的角色；不传则三个都允许（测试与本机的全功能进程） */
  roles?: readonly DbRole[]
}

export function createDb(driver: Driver, opts: CreateDbOptions = {}): Db {
  const roles = Object.freeze([...(opts.roles ?? DB_ROLES)])
  // 标记“当前异步上下文里正开着一个事务”。存的是对象：事务一结束就置 done，
  // 这样事务回调里启动的后续异步工作（定时器等）不会一直被当成“还在事务里”。
  const active = new AsyncLocalStorage<{ done: boolean }>()

  async function scoped<T>(
    role: DbRole,
    settings: { tenantId: string | null; userId: string | null; staffId: string | null; reason: string | null },
    fn: (tx: Tx) => Promise<T>,
  ): Promise<T> {
    if (!roles.includes(role)) throw new Error(`这个进程没有开放数据库角色 ${role}`)
    const current = active.getStore()
    if (current && !current.done) {
      // 嵌套会在 PGlite 上死锁，在真实库上会悄悄换成另一个连接、破坏事务语义
      throw new Error('不允许在数据库事务里再开一个带上下文的事务；请把 tx 传下去')
    }
    const marker = { done: false }
    return active.run(marker, async () => {
      try {
        return await driver.transaction(async (q) => {
          // 角色名是常量，不接受外部输入
          await q.query(`SET LOCAL ROLE ${role}`)
          // search_path 里把 pg_temp 明确放到最后：不列出来时临时表所在的模式会被最先查找，
          // 一张同名临时表就能盖住真表、截获写入（连接池里残留的临时表另由驱动的残留检查拦下）
          await q.query(
            `SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true),
                    set_config('app.staff_id', $3, true), set_config('app.access_reason', $4, true),
                    set_config('search_path', 'public, pg_temp', true),
                    set_config('row_security', 'on', true)`,
            [settings.tenantId ?? '', settings.userId ?? '', settings.staffId ?? '', settings.reason ?? ''],
          )
          // q 在事务结束时由驱动置为失效，tx 带出回调之后再用会直接报错
          const tx: Tx = { role, tenantId: settings.tenantId, userId: settings.userId, query: (text, params) => q.query(text, params) }
          return await fn(tx)
        })
      } finally {
        marker.done = true
      }
    })
  }

  // 三个入口都是 async：参数校验失败也以 rejected Promise 的形式返回，调用方只需要处理一种错误路径
  return {
    roles,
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
