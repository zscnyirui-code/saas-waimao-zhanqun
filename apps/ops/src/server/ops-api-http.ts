import { publicUrl } from '@platform/access-gate'
import { isOpsQaSessionAllowed } from '@/server/qa-session-policy'
// 平台运营台（apps/ops）同源 HTTP JSON 路由守卫：
// 统一强制 Cache-Control: private, no-store、2FA Cookie + PostgreSQL 真库 UUID 平台员工校验、
// 同源 Origin 防 CSRF、application/json 检查、32KB 请求体边界、原型污染拦截与伪造 staffId 拒绝。

import { ERROR_CODES, type ErrorCode, isAppError } from '@platform/core'
import { cookies } from 'next/headers'
import { getOpsDb } from '@/server/db'
import { OPS_SESSION_COOKIE, type OpsStaffSession, resolveOpsSessionSecret, verifyOpsSession } from '@/server/staff-session'
import { type OpsVerifiedStaff, verifyOpsPlatformStaffInDb } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'

export const OPS_NO_STORE_HEADERS = { 'Cache-Control': 'private, no-store' } as const

export type OpsApiFailureCode =
  | 'unauthenticated'
  | 'forbidden'
  | 'invalid_input'
  | 'not_found'
  | 'conflict'
  | 'precondition_failed'
  | 'validation_failed'
  | 'external_unavailable'

export function opsJsonOk(payload: unknown, status = 200): Response {
  return Response.json(payload, { status, headers: OPS_NO_STORE_HEADERS })
}

export function opsJsonFailure(code: OpsApiFailureCode, statusOverride?: number, extra?: Readonly<Record<string, unknown>>): Response {
  return Response.json({ code, error: code, ...(extra ?? {}) }, { status: statusOverride ?? ERROR_CODES[code], headers: OPS_NO_STORE_HEADERS })
}

function isHandledCode(code: ErrorCode): code is OpsApiFailureCode {
  return (
    code === 'unauthenticated' ||
    code === 'forbidden' ||
    code === 'invalid_input' ||
    code === 'not_found' ||
    code === 'conflict' ||
    code === 'precondition_failed' ||
    code === 'validation_failed'
  )
}

export function mapOpsRouteError(error: unknown): Response {
  if (isAppError(error) && isHandledCode(error.code)) {
    return opsJsonFailure(error.code)
  }
  const pgCode = (error as { code?: unknown } | null)?.code
  if (pgCode === '42501') return opsJsonFailure('forbidden')
  if (pgCode === '23505' || pgCode === '23514') return opsJsonFailure('conflict')
  return opsJsonFailure('external_unavailable')
}

export async function currentOpsCookieSession(): Promise<OpsStaffSession | null> {
  const secret = resolveOpsSessionSecret()
  if (!secret) return null
  const store = await cookies()
  const rawToken = store.get(OPS_SESSION_COOKIE)?.value
  const session = await verifyOpsSession(rawToken, secret)
  if (!session || !isOpsQaSessionAllowed(session)) return null
  // 带服务端会话号的 Cookie 以 session 表为准：退出登录吊销后，旧 Cookie 立即失效
  if (session.sessionId) {
    try {
      await verifyOpsPlatformStaffInDb(await getOpsDb(), {
        staffId: session.staffId,
        email: session.email,
        sessionId: session.sessionId,
        ...(session.qaTenantIds ? { allowedRoles: ['REVIEWER', 'SUPPORT'] as const } : {}),
      })
    } catch {
      return null
    }
  }
  return session
}

export async function requireOpsApiStaff(
  reason?: string,
): Promise<{ readonly staff: OpsVerifiedStaff; readonly db: Awaited<ReturnType<typeof getOpsDb>>; readonly qaTenantIds?: readonly string[] } | Response> {
  const cookieSession = await currentOpsCookieSession()
  if (!cookieSession) return opsJsonFailure('unauthenticated')
  const db = await getOpsDb()
  const staff = await verifyOpsPlatformStaffInDb(db, {
    staffId: cookieSession.staffId,
    email: cookieSession.email,
    reason,
  })
  if (cookieSession.qaTenantIds && staff.staffRole !== 'REVIEWER' && staff.staffRole !== 'SUPPORT') return opsJsonFailure('forbidden')
  return { staff, db, qaTenantIds: cookieSession.qaTenantIds }
}

export async function requireOpsJsonMutation(
  request: Request,
  options?: { readonly maxBytes?: number; readonly allowQuery?: boolean; readonly reason?: string },
): Promise<
  { readonly staff: OpsVerifiedStaff; readonly db: Awaited<ReturnType<typeof getOpsDb>>; readonly body: Readonly<Record<string, unknown>> } | Response
> {
  // nginx 后面 request.url 是进程自己的地址，要按浏览器看到的源比较
  const url = publicUrl(request)
  if (request.headers.get('origin') !== url.origin) {
    return opsJsonFailure('forbidden')
  }
  if (!options?.allowQuery && url.search) {
    return opsJsonFailure('invalid_input')
  }

  const auth = await requireOpsApiStaff(options?.reason)
  if (auth instanceof Response) return auth
  if (auth.qaTenantIds) return opsJsonFailure('forbidden')

  const mediaType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  if (mediaType !== 'application/json') {
    return opsJsonFailure('invalid_input', 415)
  }

  const maxBytes = options?.maxBytes ?? 32_768
  if (!request.body) return opsJsonFailure('invalid_input')

  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value && value.byteLength > 0) {
        total += value.byteLength
        if (total > maxBytes) {
          void reader.cancel().catch(() => {})
          return opsJsonFailure('invalid_input', 413)
        }
        chunks.push(value)
      }
    }
  } finally {
    reader.releaseLock()
  }
  if (total === 0) return opsJsonFailure('invalid_input')

  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }

  let hasForbiddenProtoKey = false
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(merged)
    const parsed: unknown = JSON.parse(text, (key, val) => {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        hasForbiddenProtoKey = true
      }
      return val
    })
    if (hasForbiddenProtoKey || parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return opsJsonFailure('invalid_input')
    }
    const record = parsed as Record<string, unknown>
    // 严禁客户端请求体传入 staffId / actorId / resolvedBy 等会话身份字段
    if ('staffId' in record || 'actorId' in record || 'resolvedBy' in record) {
      return opsJsonFailure('invalid_input')
    }
    return { staff: auth.staff, db: auth.db, body: record }
  } catch {
    return opsJsonFailure('invalid_input')
  }
}
