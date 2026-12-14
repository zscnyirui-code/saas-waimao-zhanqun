import { ERROR_CODES, isAppError } from '@platform/core'

export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const headers = { 'Cache-Control': 'private, no-store' }

type Failure = 'unauthenticated' | 'forbidden' | 'invalid_input' | 'not_found' | 'conflict' | 'external_unavailable'

export function failure(code: Failure) {
  return Response.json({ error: code }, { status: ERROR_CODES[code], headers })
}

export function fromError(e: unknown) {
  if (isAppError(e) && (e.code === 'forbidden' || e.code === 'not_found' || e.code === 'conflict' || e.code === 'unauthenticated')) return failure(e.code)
  // asTenant 在业务查询前复核成员资格，目前用普通 Error 表示拒绝。
  if (e instanceof Error && e.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
  return failure('external_unavailable')
}
