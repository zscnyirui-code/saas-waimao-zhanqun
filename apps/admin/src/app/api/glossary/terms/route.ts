// B7-01: the merchant reads, adds and changes standard translations. Roles and tenant scope are checked in the repository.
import { publicUrl } from '@platform/access-gate'
import { ERROR_CODES, isAppError, isSiteLocale } from '@platform/core'
import { listMerchantGlossaryTerms } from '@platform/db-repositories/merchant-glossary-list'
import { upsertMerchantGlossaryTerm } from '@platform/db-repositories/merchant-glossary-term'
import { z } from 'zod'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }

function failure(code: 'invalid_input' | 'unauthenticated' | 'forbidden' | 'external_unavailable', status: number = ERROR_CODES[code]) {
  return Response.json({ code }, { status, headers })
}

function failureFrom(error: unknown) {
  if (isAppError(error) && (error.code === 'forbidden' || error.code === 'invalid_input')) return failure(error.code)
  if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
  return failure('external_unavailable')
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const params = new URL(request.url).searchParams
    const seen = new Set<string>()
    for (const name of params.keys()) {
      if (!['sourceLocale', 'targetLocale', 'after'].includes(name) || seen.has(name)) return failure('invalid_input')
      seen.add(name)
    }
    const after = params.get('after')
    if (after?.includes('\0')) return failure('invalid_input')
    const page = await listMerchantGlossaryTerms(await getDb(), session, {
      sourceLocale: params.get('sourceLocale') ?? '',
      targetLocale: params.get('targetLocale') ?? '',
      ...(after === null ? {} : { afterSourceTerm: after }),
    })
    return Response.json(page, { headers })
  } catch (error) {
    return failureFrom(error)
  }
}

const term = z.string().refine((value) => value.trim().length > 0 && !value.includes('\0') && !/[\uD800-\uDFFF]/u.test(value))
const locale = z.string().refine(isSiteLocale)
const change = z
  .strictObject({ sourceLocale: locale, sourceTerm: term, targetLocale: locale, target: term })
  .refine((input) => input.sourceLocale !== input.targetLocale)

async function readChange(request: Request) {
  if (!request.body) return failure('invalid_input')
  const reader = request.body.getReader()
  const bytes = new Uint8Array(4096)
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value.byteLength > bytes.length - size) {
        void reader.cancel().catch(() => {})
        return failure('invalid_input', 413)
      }
      bytes.set(value, size)
      size += value.byteLength
    }
    const json = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size))
    const parsed = change.safeParse(JSON.parse(json))
    return parsed.success ? parsed.data : failure('invalid_input')
  } catch {
    return failure('invalid_input')
  } finally {
    reader.releaseLock()
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const url = publicUrl(request)
    if (request.headers.get('origin') !== url.origin) return failure('forbidden')
    if (url.search) return failure('invalid_input')
    if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') return failure('invalid_input', 415)
    const input = await readChange(request)
    if (input instanceof Response) return input

    const changed = await upsertMerchantGlossaryTerm(await getDb(), session, input)
    return Response.json({ changed }, { headers })
  } catch (error) {
    return failureFrom(error)
  }
}
