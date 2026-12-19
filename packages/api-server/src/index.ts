// @platform/api-server：商户后台与平台运营台纯后端过程路由器，落实零裸接口、租户隔离、RBAC、步进验证、幂等重放与错误码映射。

import { randomUUID } from 'node:crypto'
import { AppError, isPermission, pickLocale, STAFF_ROLES, type StaffRole } from '@platform/core'
import { assertApiServerBootEnvironment, resolveApiServerProfile, runApiServerBootGuard } from './boot-guard.ts'
import { registerBuiltinProcedures } from './builtin-procedures.ts'
import { getLocalizedErrorMessage, mapErrorCodeToHttpStatus, resolvePublicErrorLocale, toPublicErrorResponse } from './error-mapping.ts'
import { createIdempotencyStore, extractIdempotencyKey, paginateByCursor } from './pagination-and-idempotency.ts'
import type { AdminProcedureSpec, CreatePlatformApiServerDeps, OpsProcedureSpec, OpsStaffContext, PlatformApiServer, SessionResolverResult } from './types.ts'

export * from './types.ts'
export { assertApiServerBootEnvironment, resolveApiServerProfile, runApiServerBootGuard }

const RPC_PREFIX = '/api/rpc/'
const STAFF_ROLE_SET: ReadonlySet<string> = new Set(STAFF_ROLES)

// 与商户后台 #306 一致：仅正权重参与协商，同权重保留原顺序。运营台仍走原有规则。
function merchantBrowserLocale(header: string | null): 'zh-CN' | 'en' {
  const requested = (header ?? '')
    .split(',')
    .map((part) => {
      const [tag, q] = part.trim().split(/[ \t]*;[ \t]*q=/i)
      return { tag: tag ?? '', q: q === undefined ? 1 : Number(q) }
    })
    // 只把可能匹配公开错误文案的语言族传给协商器；未知标签不应影响错误响应。
    .filter((item) => item.q > 0 && item.q <= 1 && /^(?:en|zh)(?:-[a-z0-9]{1,8})*$/i.test(item.tag))
    .sort((a, b) => b.q - a.q)
    .map((item) => item.tag)
  return pickLocale(requested, ['zh-CN', 'en'] as const, 'zh-CN')
}

function extractProcedureName(request: Request): string | null {
  let pathname: string
  try {
    pathname = new URL(request.url).pathname
  } catch {
    return null
  }
  if (!pathname.startsWith(RPC_PREFIX)) {
    return null
  }
  const procName = pathname.slice(RPC_PREFIX.length).replace(/\/+$/, '')
  return procName.length > 0 ? procName : null
}

function extractBearerCredential(request: Request): string | null {
  const rawHeader = request.headers.get('authorization')
  if (typeof rawHeader !== 'string') {
    return null
  }
  const match = /^Bearer\s+(.+)$/i.exec(rawHeader.trim())
  if (!match) {
    return null
  }
  const credential = match[1]?.trim() ?? ''
  return credential.length > 0 ? credential : null
}

async function parseJsonBodyObject(request: Request): Promise<Record<string, unknown>> {
  if (request.method.toUpperCase() !== 'POST') {
    throw new AppError('invalid_input', 'RPC requests must use HTTP POST')
  }
  const rawText = await request.text()
  if (rawText.trim().length === 0) {
    return {}
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    throw new AppError('invalid_input', 'invalid JSON request body')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new AppError('invalid_input', 'request body must be a JSON object')
  }
  return parsed as Record<string, unknown>
}

function jsonOkResponse(data: unknown): Response {
  return new Response(JSON.stringify({ ok: true, data }), {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
    },
  })
}

export function createPlatformApiServer(deps: CreatePlatformApiServerDeps): PlatformApiServer {
  // B-017：启动入口强制校验运行档位，NODE_ENV=production 且未显式设置合法 APP_PROFILE 时立即失败关闭
  resolveApiServerProfile({ env: deps.env, nodeEnv: deps.nodeEnv })

  const adminProcedures = new Map<string, AdminProcedureSpec<Record<string, unknown>, unknown>>()
  const opsProcedures = new Map<string, OpsProcedureSpec<Record<string, unknown>, unknown>>()
  const idempotencyStore = createIdempotencyStore()

  function registerAdminProcedure<TInput extends Record<string, unknown>, TOutput>(spec: AdminProcedureSpec<TInput, TOutput>): void {
    if (!spec || typeof spec.name !== 'string' || spec.name.trim().length === 0) {
      throw new AppError('invalid_input', 'admin procedure name must be a non-empty string')
    }
    const name = spec.name.trim()
    if (!isPermission(spec.permission)) {
      throw new AppError('invalid_input', `admin procedure "${name}" must declare a valid Permission`)
    }
    if (spec.mode !== 'read' && spec.mode !== 'write') {
      throw new AppError('invalid_input', `admin procedure "${name}" must declare mode "read" or "write"`)
    }
    if (typeof spec.handler !== 'function') {
      throw new AppError('invalid_input', `admin procedure "${name}" must declare a handler function`)
    }
    if (adminProcedures.has(name)) {
      throw new AppError('conflict', `duplicate admin procedure "${name}"`)
    }
    adminProcedures.set(name, {
      ...spec,
      name,
      handler: spec.handler as (ctx: Parameters<AdminProcedureSpec['handler']>[0], input: Record<string, unknown>) => Promise<unknown> | unknown,
    })
  }

  function registerOpsProcedure<TInput extends Record<string, unknown>, TOutput>(spec: OpsProcedureSpec<TInput, TOutput>): void {
    if (!spec || typeof spec.name !== 'string' || spec.name.trim().length === 0) {
      throw new AppError('invalid_input', 'ops procedure name must be a non-empty string')
    }
    const name = spec.name.trim()
    if (!Array.isArray(spec.allowedStaffRoles) || spec.allowedStaffRoles.length === 0) {
      throw new AppError('invalid_input', `ops procedure "${name}" must declare non-empty allowedStaffRoles`)
    }
    for (const role of spec.allowedStaffRoles) {
      if (!STAFF_ROLE_SET.has(role)) {
        throw new AppError('invalid_input', `ops procedure "${name}" declares invalid staff role "${String(role)}"`)
      }
    }
    if (typeof spec.requiresCrossTenantTicket !== 'boolean') {
      throw new AppError('invalid_input', `ops procedure "${name}" must declare requiresCrossTenantTicket`)
    }
    if (typeof spec.handler !== 'function') {
      throw new AppError('invalid_input', `ops procedure "${name}" must declare a handler function`)
    }
    if (opsProcedures.has(name)) {
      throw new AppError('conflict', `duplicate ops procedure "${name}"`)
    }
    opsProcedures.set(name, {
      ...spec,
      name,
      allowedStaffRoles: [...spec.allowedStaffRoles],
      handler: spec.handler as (staff: OpsStaffContext, input: Record<string, unknown>) => Promise<unknown> | unknown,
    })
  }

  registerBuiltinProcedures(deps.runtime, registerAdminProcedure, registerOpsProcedure)

  async function handleAdminFetch(request: Request): Promise<Response> {
    let sessionLocale: SessionResolverResult['locale']
    try {
      const credential = extractBearerCredential(request)
      if (!credential) {
        throw new AppError('unauthenticated', 'missing bearer authorization')
      }

      const session = await deps.resolveAdminSession(credential)
      if (!session) {
        throw new AppError('unauthenticated', 'invalid admin session')
      }
      sessionLocale = session.locale

      const procedureName = extractProcedureName(request)
      if (!procedureName) {
        throw new AppError('not_found', 'RPC procedure path not found')
      }
      const spec = adminProcedures.get(procedureName)
      if (!spec) {
        throw new AppError('not_found', `unknown admin procedure: ${procedureName}`)
      }

      const rawBody = await parseJsonBodyObject(request)
      // 强制剥离请求体中伪造的 tenantId，仅信任已鉴权会话绑定的租户上下文
      const { tenantId: _spoofedTenantId, ...sanitizedInput } = rawBody

      const ctx = deps.runtime.tenancy.switchTenantContext({
        userId: session.userId,
        targetTenantId: session.tenantId,
        locale: session.locale,
        timeZone: session.timeZone,
        requestId: randomUUID(),
      })

      deps.runtime.tenancy.assertAccess(ctx, spec.permission, spec.mode, {
        ownerConsented: sanitizedInput.ownerConsented === true,
      })

      if (spec.requiresStepUp) {
        deps.runtime.tenancy.assertStepUpFresh(ctx)
      }

      const executeHandler = async () => await spec.handler(ctx, sanitizedInput)

      const idempotencyKey = spec.mode === 'write' && spec.idempotentWrite ? extractIdempotencyKey(request, sanitizedInput) : null
      const result = idempotencyKey
        ? await idempotencyStore.execute(
            {
              tenantId: ctx.tenantId,
              procedureName: spec.name,
              idempotencyKey,
              payload: sanitizedInput,
            },
            executeHandler,
          )
        : await executeHandler()

      return jsonOkResponse(result)
    } catch (err) {
      const locale = sessionLocale ? resolvePublicErrorLocale(sessionLocale) : merchantBrowserLocale(request.headers.get('accept-language'))
      return toPublicErrorResponse(err, locale)
    }
  }

  async function handleOpsFetch(request: Request): Promise<Response> {
    const locale = resolvePublicErrorLocale(undefined, request.headers.get('accept-language'))
    try {
      const credential = extractBearerCredential(request)
      if (!credential) {
        throw new AppError('unauthenticated', 'missing bearer authorization')
      }

      const staffSession = deps.resolveOpsStaffSession ? await deps.resolveOpsStaffSession(credential) : null
      if (!staffSession) {
        throw new AppError('unauthenticated', 'invalid ops staff session')
      }
      if (!STAFF_ROLE_SET.has(staffSession.staffRole)) {
        throw new AppError('forbidden', 'invalid staff role')
      }

      const procedureName = extractProcedureName(request)
      if (!procedureName) {
        throw new AppError('not_found', 'RPC procedure path not found')
      }
      const spec = opsProcedures.get(procedureName)
      if (!spec) {
        throw new AppError('not_found', `unknown ops procedure: ${procedureName}`)
      }

      if (!spec.allowedStaffRoles.includes(staffSession.staffRole)) {
        throw new AppError('forbidden', 'staff role not allowed for this procedure')
      }

      const rawBody = await parseJsonBodyObject(request)
      const ticketId = typeof rawBody.ticketId === 'string' ? rawBody.ticketId.trim() : ''
      const reason = typeof rawBody.reason === 'string' ? rawBody.reason.trim() : ''

      if (spec.requiresCrossTenantTicket && (ticketId.length === 0 || reason.length === 0)) {
        throw new AppError('validation_failed', 'cross-tenant ops procedure requires non-empty ticketId and reason')
      }

      const staffCtx: OpsStaffContext = {
        staffId: staffSession.staffId,
        staffRole: staffSession.staffRole as StaffRole,
        ticketId,
        reason,
        requestId: randomUUID(),
      }

      const result = await spec.handler(staffCtx, rawBody)

      if (spec.requiresCrossTenantTicket) {
        const targetTenantId = typeof rawBody.tenantId === 'string' ? rawBody.tenantId.trim() : ''
        if (targetTenantId.length > 0) {
          await deps.runtime.growthOps.executeStaffCrossTenantAction({
            staffId: staffCtx.staffId,
            staffRole: staffCtx.staffRole,
            targetTenantId,
            ticketId: staffCtx.ticketId,
            reason: staffCtx.reason,
            action: spec.name,
          })
        }
      }

      return jsonOkResponse(result)
    } catch (err) {
      return toPublicErrorResponse(err, locale)
    }
  }

  return {
    registerAdminProcedure,
    registerOpsProcedure,
    listAdminProcedures: () =>
      Array.from(adminProcedures.values()).map((spec) => ({
        name: spec.name,
        permission: spec.permission,
        mode: spec.mode,
      })),
    listOpsProcedures: () =>
      Array.from(opsProcedures.values()).map((spec) => ({
        name: spec.name,
        allowedStaffRoles: [...spec.allowedStaffRoles],
      })),
    mapErrorCodeToHttpStatus,
    getLocalizedErrorMessage,
    paginateByCursor,
    handleAdminFetch,
    handleOpsFetch,
  }
}
