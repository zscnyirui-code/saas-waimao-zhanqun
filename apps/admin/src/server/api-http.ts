// 商户后台同源 HTTP JSON 路由公共守卫：
// 统一执行 Cache-Control: private, no-store、会话认证、同源 Origin 校验、application/json 检查、
// 有界 UTF-8 请求体读取、原型污染防护与 AppError 错误码映射，杜绝客户端传入 tenantId/userId。

import { publicUrl } from '@platform/access-gate'
import { ERROR_CODES, type ErrorCode, isAppError } from '@platform/core'
import { storageFullOf } from '@platform/db-repositories/storage-quota'
import { type AdminSession, currentSession } from '@/server/session'
import { InfectedUpload } from '@/server/virus-scan'

export const NO_STORE_HEADERS = { 'Cache-Control': 'private, no-store' } as const
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type ApiFailureCode =
  | 'unauthenticated'
  | 'forbidden'
  | 'invalid_input'
  | 'not_found'
  | 'conflict'
  | 'precondition_failed'
  | 'validation_failed'
  | 'external_unavailable'

export function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value)
}

export function hasConfiguredDatabaseUrl(): boolean {
  return Boolean(process.env.DATABASE_URL?.trim())
}

export function jsonOk(payload: unknown, status = 200): Response {
  return Response.json(payload, { status, headers: NO_STORE_HEADERS })
}

export function jsonFailure(code: ApiFailureCode, statusOverride?: number, extra?: Readonly<Record<string, unknown>>): Response {
  return Response.json({ code, error: code, ...(extra ?? {}) }, { status: statusOverride ?? ERROR_CODES[code], headers: NO_STORE_HEADERS })
}

function isHandledCode(code: ErrorCode): code is ApiFailureCode {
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

// The only error details a browser is told: the page words each one itself
const CLIENT_REASONS: ReadonlySet<unknown> = new Set([
  'infected',
  'buyer_erased',
  'previous_accepted',
  'payment_open',
  'request_refunded',
  'reply_has_placeholder',
  'draft_changed',
  'claim_first',
  'assigned_elsewhere',
  'not_claimable',
  'reminder_daily_limit',
  'request_expired',
  'account_unavailable',
  'expired_validity',
  'approval_waiting',
])

export function mapRouteError(error: unknown): Response {
  if (error instanceof InfectedUpload) return jsonFailure('validation_failed', 422, { reason: error.code })
  if (isAppError(error) && isHandledCode(error.code)) {
    const full = storageFullOf(error)
    if (full) return jsonFailure(error.code, undefined, { reason: 'storage_full', ...full })
    const reason = (error.details as { reason?: unknown } | undefined)?.reason
    return jsonFailure(error.code, undefined, CLIENT_REASONS.has(reason) ? { reason } : undefined)
  }
  if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') {
    return jsonFailure('forbidden')
  }
  const pgCode = (error as { code?: unknown } | null)?.code
  if (pgCode === '42501') return jsonFailure('forbidden')
  if (pgCode === '23505') return jsonFailure('conflict')
  return jsonFailure('external_unavailable')
}

export async function requireApiSession(): Promise<AdminSession | Response> {
  const session = await currentSession()
  if (!session) return jsonFailure('unauthenticated')
  return session
}

export async function requireJsonMutationSession(
  request: Request,
  options?: { readonly maxBytes?: number; readonly allowQuery?: boolean },
): Promise<{ readonly session: AdminSession; readonly body: unknown } | Response> {
  const session = await currentSession()
  if (!session) return jsonFailure('unauthenticated')

  const url = publicUrl(request)
  if (request.headers.get('origin') !== url.origin) return jsonFailure('forbidden')
  if (!options?.allowQuery && url.search) return jsonFailure('invalid_input')

  const mediaType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  if (mediaType !== 'application/json') return jsonFailure('invalid_input', 415)

  const maxBytes = options?.maxBytes ?? 32_768
  if (!request.body) return jsonFailure('invalid_input')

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
          return jsonFailure('invalid_input', 413)
        }
        chunks.push(value)
      }
    }
  } finally {
    reader.releaseLock()
  }
  if (total === 0) return jsonFailure('invalid_input')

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
      return jsonFailure('invalid_input')
    }
    return { session, body: parsed }
  } catch {
    return jsonFailure('invalid_input')
  }
}
