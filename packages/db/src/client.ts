// 带角色与租户上下文的数据访问入口。
// 规则（方案 §4.5）：每个事务开头设置数据库角色与当前租户；业务代码拿不到“不带上下文”的连接。
//   asTenant   → 角色 app_user：R-035 的四种会话身份（MEMBER / SYSTEM / BUYER；平台程序走 asPlatform）
//   asPublic   → 角色 app_public：买家端，只能读已发布内容、写入询盘
//   asPlatform → 角色 app_platform：运营台，可跨租户；调用方必须给出员工与理由，由业务层写审计日志
//   asAuth     → 角色 app_auth：登录与认证流程（选定租户之前），按事务级 app.lookup_* 精确放行单行
//   asSystem   → 角色 app_platform + 固定编号的系统员工账号（R-035 ④）
// 一个进程只开放它用得到的入口（买家端进程只有 asPublic），其余入口调用即报错。
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import type { Driver, Queryable } from './driver.ts'
import { DB_ENTRIES } from './entries.ts'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const PHONE_RE = /^\+[1-9][0-9]{6,14}$/
const HASH_RE = /^[0-9a-f]{64}$/i
/** 系统员工账号的固定编号：接口约定（FRZ-04 负责人裁定，写入 DATABASE.md，所有测试统一用） */
export const SYSTEM_STAFF_ID = '00000000-0000-4000-8000-000000000000'

export type TenantActor = 'MEMBER' | 'SYSTEM' | 'BUYER'

export interface TenantCtx {
  tenantId: string
  userId?: string | null
  /** R-035：成员会话写 MEMBER；租户内程序写 SYSTEM 或 BUYER（类型上暂可省略，运行时必填） */
  actor?: TenantActor
  /** R-069：只读代入用只读事务 */
  readOnly?: boolean
}
export interface PublicCtx {
  tenantId: string
}
export interface PlatformCtx {
  staffId: string
  /** 为什么要跨租户操作；会进审计日志。4–500 字 */
  reason: string
  /** 只操作某一个租户时填上，策略里可据此进一步收紧 */
  tenantId?: string | null
  /** R-044：员工操作编号（staff_action.id） */
  staffActionId?: string | null
}
export interface AuthLookup {
  email?: string
  phone?: string
  tokenHash?: string
  idpSubject?: string
}
export interface AuthCtx {
  userId?: string | null
  lookup?: AuthLookup
}
export interface SystemCtx {
  workflowKey: string
  runId: string
  tenantId?: string | null
}
export const DB_ROLES = ['app_user', 'app_public', 'app_platform', 'app_auth'] as const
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
  asAuth<T>(ctx: AuthCtx, fn: (tx: Tx) => Promise<T>): Promise<T>
  asSystem<T>(ctx: SystemCtx, fn: (tx: Tx) => Promise<T>): Promise<T>
  close(): Promise<void>
}

function assertUuid(v: string, what: string): string {
  if (typeof v !== 'string' || !UUID_RE.test(v)) throw new Error(`${what} 不是合法的 UUID`)
  return v.toLowerCase()
}
function normalizeEmail(v: string): string {
  const s = String(v).trim().toLowerCase()
  if (!EMAIL_RE.test(s)) throw new Error('邮箱查找值格式不对')
  return s
}
function normalizePhone(v: string): string {
  const s = String(v).trim()
  if (!PHONE_RE.test(s)) throw new Error('手机号要 E.164 格式（+国家码开头）')
  return s
}
function normalizeHash(v: string): string {
  const s = String(v).trim().toLowerCase()
  if (!HASH_RE.test(s)) throw new Error('令牌哈希要 64 位十六进制')
  return s
}
function normalizeSubject(v: string): string {
  const s = String(v).trim()
  if (!/^[A-Za-z0-9|._:@/-]{1,255}$/.test(s)) throw new Error('IdP 主体标识格式不对')
  return s
}

export interface CreateDbOptions {
  /** 这个进程允许用的角色；不传则全部允许（测试与本机的全功能进程） */
  roles?: readonly DbRole[]
  /** 进程入口（connectFromEnv 的 entry）；决定哪些入口（程序会话 / 认证 / 系统账号）可用 */
  entry?: string
}

export function createDb(driver: Driver, opts: CreateDbOptions = {}): Db {
  const entry = opts.entry ?? 'all'
  const entryRoles = entry in DB_ENTRIES ? DB_ENTRIES[entry as keyof typeof DB_ENTRIES].roles : DB_ROLES
  const roles = Object.freeze([...(opts.roles ?? entryRoles)]) as readonly DbRole[]
  // 标记“当前异步上下文里正开着一个事务”。存的是对象：事务一结束就置 done，
  // 这样事务回调里启动的后续异步工作（定时器等）不会一直被当成“还在事务里”。
  const active = new AsyncLocalStorage<{ done: boolean }>()

  async function scoped<T>(
    role: DbRole,
    settings: {
      tenantId: string | null
      userId: string | null
      staffId: string | null
      reason: string | null
      actor?: string | null
      readOnly?: boolean
      staffActionId?: string | null
      lookup?: { email?: string; phone?: string; digest?: string; subject?: string } | null
      requireActiveMember?: boolean
    },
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
          if (settings.readOnly) await q.query('SET TRANSACTION READ ONLY')
          // 角色名是常量，不接受外部输入
          await q.query(`SET LOCAL ROLE ${role}`)
          // search_path 里把 pg_temp 明确放到最后：不列出来时临时表所在的模式会被最先查找，
          // 一张同名临时表就能盖住真表、截获写入（连接池里残留的临时表另由驱动的残留检查拦下）
          await q.query(
            `SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true),
                    set_config('app.staff_id', $3, true), set_config('app.access_reason', $4, true),
                    set_config('app.initiator', $5, true), set_config('app.request_id', $6, true),
                    set_config('app.staff_action_id', $7, true),
                    set_config('app.lookup_email', $8, true), set_config('app.lookup_phone', $9, true),
                    set_config('app.lookup_hash', $10, true), set_config('app.lookup_idp_subject', $11, true),
                    set_config('search_path', 'public, pg_temp', true),
                    set_config('row_security', 'on', true)`,
            [
              settings.tenantId ?? '',
              settings.userId ?? '',
              settings.staffId ?? '',
              settings.reason ?? '',
              settings.actor ?? '',
              randomUUID(),
              settings.staffActionId ?? '',
              settings.lookup?.email ?? '',
              settings.lookup?.phone ?? '',
              settings.lookup?.digest ?? '',
              settings.lookup?.subject ?? '',
            ],
          )
          if (settings.requireActiveMember && settings.tenantId && settings.userId) {
            const r = await q.query<{ ok: boolean }>(
              `SELECT EXISTS (SELECT 1 FROM membership m WHERE m.tenant_id = $1::uuid AND m.user_id = $2::uuid AND coalesce(to_jsonb(m) ->> 'status', 'ACTIVE') = 'ACTIVE') AS ok`,
              [settings.tenantId, settings.userId],
            )
            if (!r.rows[0]?.ok) throw new Error('该用户不是此租户的 ACTIVE 成员')
          }
          // q 在事务结束时由驱动置为失效，tx 带出回调之后再用会直接报错
          const tx: Tx = { role, tenantId: settings.tenantId, userId: settings.userId, query: (text, params) => q.query(text, params) }
          return await fn(tx)
        })
      } finally {
        marker.done = true
      }
    })
  }

  const programSessionEntries = new Set(['worker', 'all'])
  const systemEntries = new Set(['worker', 'all'])
  const scopedEntryFor = (kind: 'program' | 'system'): void => {
    if (kind === 'program' && !programSessionEntries.has(entry)) throw new Error('这个入口不允许租户内程序会话（SYSTEM / BUYER）')
    if (kind === 'system' && !systemEntries.has(entry)) throw new Error('这个入口不允许系统员工账号（asSystem）')
  }

  // 入口都是 async：参数校验失败也以 rejected Promise 的形式返回，调用方只需要处理一种错误路径
  return {
    roles,
    async asTenant(ctx, fn) {
      const tenantId = assertUuid(ctx.tenantId, 'tenantId')
      const actor = ctx.actor
      if (actor !== 'MEMBER' && actor !== 'SYSTEM' && actor !== 'BUYER') throw new Error('actor 必填：MEMBER / SYSTEM / BUYER')
      if (actor === 'MEMBER') {
        if (!ctx.userId) throw new Error('成员会话必须带 userId')
        const userId = assertUuid(ctx.userId, 'userId')
        return scoped('app_user', { tenantId, userId, staffId: null, reason: null, actor, readOnly: ctx.readOnly, requireActiveMember: true }, fn)
      }
      scopedEntryFor('program')
      if (ctx.userId) throw new Error('程序会话（SYSTEM / BUYER）没有用户，不接受 userId')
      return scoped('app_user', { tenantId, userId: null, staffId: null, reason: null, actor, readOnly: ctx.readOnly }, fn)
    },
    async asPublic(ctx, fn) {
      const tenantId = assertUuid(ctx.tenantId, 'tenantId')
      return scoped('app_public', { tenantId, userId: null, staffId: null, reason: null }, fn)
    },
    async asPlatform(ctx, fn) {
      const staffId = assertUuid(ctx.staffId, 'staffId')
      const reason = String(ctx.reason ?? '').trim()
      if (reason.length < 4) throw new Error('跨租户操作必须写明理由（至少 4 个字符）')
      if (reason.length > 500) throw new Error('跨租户操作的理由最多 500 个字符')
      const tenantId = ctx.tenantId ? assertUuid(ctx.tenantId, 'tenantId') : null
      const staffActionId = ctx.staffActionId ? assertUuid(ctx.staffActionId, 'staffActionId') : null
      return scoped('app_platform', { tenantId, userId: null, staffId, reason, staffActionId }, fn)
    },
    async asAuth(ctx, fn) {
      const userId = ctx.userId ? assertUuid(ctx.userId, 'userId') : null
      const lookup: { email?: string; phone?: string; digest?: string; subject?: string } = {}
      if (ctx.lookup?.email !== undefined) lookup.email = normalizeEmail(ctx.lookup.email)
      if (ctx.lookup?.phone !== undefined) lookup.phone = normalizePhone(ctx.lookup.phone)
      if (ctx.lookup?.tokenHash !== undefined) lookup.digest = normalizeHash(ctx.lookup.tokenHash)
      if (ctx.lookup?.idpSubject !== undefined) lookup.subject = normalizeSubject(ctx.lookup.idpSubject)
      return scoped('app_auth', { tenantId: null, userId, staffId: null, reason: null, lookup }, fn)
    },
    async asSystem(ctx, fn) {
      scopedEntryFor('system')
      const workflowKey = String(ctx.workflowKey ?? '')
      if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(workflowKey)) throw new Error('workflowKey 格式不对（点分小写）')
      const runId = String(ctx.runId ?? '')
      if (!/^[A-Za-z0-9._:-]{1,128}$/.test(runId)) throw new Error('runId 格式不对')
      const tenantId = ctx.tenantId ? assertUuid(ctx.tenantId, 'tenantId') : null
      return scoped('app_platform', { tenantId, userId: null, staffId: SYSTEM_STAFF_ID, reason: `system:${workflowKey}:${runId}` }, fn)
    },
    close: () => driver.close(),
  }
}
