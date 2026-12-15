// docs/API.md §1/§3/§4 商户后台与平台运营台纯后端过程路由、强制权限声明、会话租户绑定与错误码 HTTP 映射契约。

import type { AdminLocale, ErrorCode, Permission, StaffRole, TenantContext } from '@platform/core'
import type { PlatformBackendRuntime } from '@platform/orchestration'

export interface AdminProcedureSpec<TInput = Record<string, unknown>, TOutput = unknown> {
  readonly name: string
  /** docs/API.md §3：每个过程必须显式声明所需权限与读写模式；缺失者注册期直接抛错拒绝上线 */
  readonly permission: Permission
  readonly mode: 'read' | 'write'
  readonly requiresStepUp?: boolean
  readonly idempotentWrite?: boolean
  readonly handler: (ctx: TenantContext, sanitizedInput: TInput) => Promise<TOutput> | TOutput
}

export interface OpsStaffContext {
  readonly staffId: string
  readonly staffRole: StaffRole
  readonly ticketId: string
  readonly reason: string
  readonly requestId: string
}

export interface OpsProcedureSpec<TInput = Record<string, unknown>, TOutput = unknown> {
  readonly name: string
  readonly allowedStaffRoles: readonly StaffRole[]
  readonly requiresCrossTenantTicket: boolean
  readonly handler: (staff: OpsStaffContext, input: TInput) => Promise<TOutput> | TOutput
}

export interface CursorPageRequest {
  readonly cursor?: string | null
  readonly limit?: number
}

export interface CursorPageResult<TItem> {
  readonly items: readonly TItem[]
  readonly nextCursor: string | null
}

export interface SessionResolverResult {
  readonly userId: string
  readonly tenantId: string
  readonly locale?: AdminLocale
  readonly timeZone?: string
}

export interface PlatformApiServer {
  /** 注册新的后台过程（校验权限声明非空且无重名） */
  registerAdminProcedure<TInput extends Record<string, unknown>, TOutput>(spec: AdminProcedureSpec<TInput, TOutput>): void
  registerOpsProcedure<TInput extends Record<string, unknown>, TOutput>(spec: OpsProcedureSpec<TInput, TOutput>): void
  listAdminProcedures(): readonly { readonly name: string; readonly permission: Permission; readonly mode: 'read' | 'write' }[]
  listOpsProcedures(): readonly { readonly name: string; readonly allowedStaffRoles: readonly StaffRole[] }[]

  /** 错误码确定性映射至 HTTP 状态码（docs/API.md §4）与中英文双语公开提示文案（绝不泄露内部堆栈） */
  mapErrorCodeToHttpStatus(code: ErrorCode): number
  getLocalizedErrorMessage(code: ErrorCode, locale: 'zh-CN' | 'en'): string

  /** 游标分页统一校验与切片（limit 严格限制 1..100） */
  paginateByCursor<T extends { readonly id: string }>(rows: readonly T[], req?: CursorPageRequest): CursorPageResult<T>

  /** 标准 Web Fetch 处理器：供 apps/admin 与 apps/ops 的 /api/rpc/[procedure] 直接挂载 */
  handleAdminFetch(request: Request): Promise<Response>
  handleOpsFetch(request: Request): Promise<Response>
}

export interface CreatePlatformApiServerDeps {
  readonly runtime: PlatformBackendRuntime
  /** 会话令牌解析回调（支持测试注入或对接 adapters.auth） */
  readonly resolveAdminSession: (bearerOrCookieToken: string) => Promise<SessionResolverResult | null> | SessionResolverResult | null
  readonly resolveOpsStaffSession?: (
    bearerToken: string,
  ) => Promise<{ readonly staffId: string; readonly staffRole: StaffRole } | null> | { readonly staffId: string; readonly staffRole: StaffRole } | null
  /** B-017 启动档位守卫可选环境映射（未提供时默认读取 process.env） */
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly nodeEnv?: string | undefined
}
