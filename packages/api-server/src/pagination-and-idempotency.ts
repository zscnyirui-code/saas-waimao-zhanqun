// 游标分页统一校验（limit 1..100）与按租户 + 过程名 + 幂等键隔离的写请求重放缓存。

import { createHash } from 'node:crypto'
import { AppError } from '@platform/core'
import type { CursorPageRequest, CursorPageResult } from './types.ts'

const DEFAULT_PAGE_LIMIT = 20
const MAX_PAGE_LIMIT = 100

/** 游标分页：校验 limit 在 1..100 整数范围内，并基于条目 id 游标做无遗漏无重复切片 */
export function paginateByCursor<T extends { readonly id: string }>(rows: readonly T[], req?: CursorPageRequest): CursorPageResult<T> {
  const rawLimit = req?.limit ?? DEFAULT_PAGE_LIMIT
  if (typeof rawLimit !== 'number' || !Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > MAX_PAGE_LIMIT) {
    throw new AppError('invalid_input', `limit must be an integer between 1 and ${MAX_PAGE_LIMIT}`)
  }

  if (rows.length === 0) {
    return { items: [], nextCursor: null }
  }

  let startIndex = 0
  const rawCursor = req?.cursor
  if (typeof rawCursor === 'string' && rawCursor.length > 0) {
    const matchedIndex = rows.findIndex((item) => item.id === rawCursor)
    if (matchedIndex < 0) {
      throw new AppError('invalid_input', 'cursor does not match any item in result set')
    }
    startIndex = matchedIndex + 1
  }

  const items = rows.slice(startIndex, startIndex + rawLimit)
  const hasMore = startIndex + rawLimit < rows.length
  const lastItem = items[items.length - 1]
  const nextCursor = hasMore && lastItem ? lastItem.id : null

  return {
    items,
    nextCursor,
  }
}

function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return value
  }
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue)
  }
  const obj = value as Record<string, unknown>
  const sorted: Record<string, unknown> = {}
  for (const key of Object.keys(obj).sort()) {
    const child = obj[key]
    if (child !== undefined) {
      sorted[key] = canonicalizeValue(child)
    }
  }
  return sorted
}

export function computeCanonicalPayloadHash(payload: Record<string, unknown>): string {
  const canonicalJson = JSON.stringify(canonicalizeValue(payload))
  return createHash('sha256').update(canonicalJson).digest('hex')
}

export function extractIdempotencyKey(request: Request, sanitizedInput: Record<string, unknown>): string | null {
  const headerKey = request.headers.get('x-idempotency-key') ?? request.headers.get('idempotency-key')
  if (typeof headerKey === 'string' && headerKey.trim().length > 0) {
    return headerKey.trim()
  }
  const bodyKey = sanitizedInput.idempotencyKey
  if (typeof bodyKey === 'string' && bodyKey.trim().length > 0) {
    return bodyKey.trim()
  }
  return null
}

interface CachedIdempotentEntry {
  readonly payloadHash: string
  readonly responseData: unknown
}

export interface IdempotencyStore {
  execute<T>(scope: { tenantId: string; procedureName: string; idempotencyKey: string; payload: Record<string, unknown> }, fn: () => Promise<T>): Promise<T>
}

export function createIdempotencyStore(): IdempotencyStore {
  const entries = new Map<string, CachedIdempotentEntry>()

  return {
    async execute<T>(
      scope: { tenantId: string; procedureName: string; idempotencyKey: string; payload: Record<string, unknown> },
      fn: () => Promise<T>,
    ): Promise<T> {
      const cacheKey = `${scope.tenantId}\0${scope.procedureName}\0${scope.idempotencyKey}`
      const payloadHash = computeCanonicalPayloadHash(scope.payload)
      const existing = entries.get(cacheKey)

      if (existing) {
        if (existing.payloadHash !== payloadHash) {
          throw new AppError('idempotency_conflict', 'idempotency key reused with mutated payload')
        }
        return structuredClone(existing.responseData) as T
      }

      const result = await fn()
      entries.set(cacheKey, {
        payloadHash,
        responseData: structuredClone(result),
      })
      return result
    },
  }
}
