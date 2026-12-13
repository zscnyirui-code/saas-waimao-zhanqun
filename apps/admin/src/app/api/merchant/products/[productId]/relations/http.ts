import { ERROR_CODES, isAppError } from '@platform/core'

export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const headers = { 'Cache-Control': 'private, no-store' }

export function failure(code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'not_found' | 'conflict' | 'external_unavailable') {
  return Response.json({ error: code }, { status: ERROR_CODES[code], headers })
}

export function fromError(e: unknown) {
  if (isAppError(e) && (e.code === 'forbidden' || e.code === 'unauthenticated' || e.code === 'not_found' || e.code === 'conflict')) return failure(e.code)
  // asTenant 在业务查询前也会拒绝非在册成员。
  if (e instanceof Error && e.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
  return failure('external_unavailable')
}
