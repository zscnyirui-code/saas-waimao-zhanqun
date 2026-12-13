import { ERROR_CODES, isAppError } from '@platform/core'

export const headers = { 'Cache-Control': 'private, no-store' }
export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function versionNumber(value: string | null): number | null {
  if (value === null || !/^[1-9][0-9]{0,9}$/.test(value)) return null
  const n = Number(value)
  return n <= 2147483647 ? n : null
}

export function failure(code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'not_found' | 'external_unavailable') {
  return Response.json({ error: code }, { status: ERROR_CODES[code], headers })
}

export function fromError(e: unknown) {
  if (isAppError(e) && (e.code === 'forbidden' || e.code === 'not_found' || e.code === 'unauthenticated')) return failure(e.code)
  // asTenant 在进入回调前也会拒绝失效成员。
  if (e instanceof Error && e.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
  return failure('external_unavailable')
}
