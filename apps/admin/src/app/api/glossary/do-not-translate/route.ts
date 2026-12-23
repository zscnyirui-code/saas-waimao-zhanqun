// This inventory lists stored locks; unlike candidate lookup, the caller need not already know the terms.
import { publicUrl } from '@platform/access-gate'
import { ERROR_CODES, isAppError, isSiteLocale } from '@platform/core'
import { setMerchantGlossaryLock } from '@platform/db-repositories/merchant-glossary-lock'
import { z } from 'zod'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }
const pageSize = 50
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i

function failure(code: 'invalid_input' | 'unauthenticated' | 'forbidden' | 'external_unavailable', status: number = ERROR_CODES[code]) {
  return Response.json({ code }, { status, headers })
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
    const source = params.get('sourceLocale')
    const target = params.get('targetLocale')
    const after = params.get('after')
    if (!source || !target || !isSiteLocale(source) || !isSiteLocale(target) || source === target || (after !== null && !uuid.test(after))) {
      return failure('invalid_input')
    }

    const db = await getDb()
    const { rows } = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query<{ id: string | null; sourceTerm: string | null }>(
        `SELECT g.id, g.source_term AS "sourceTerm"
         FROM tenant t
         JOIN membership m ON m.tenant_id=t.id AND m.user_id=$2 AND m.status='ACTIVE'
         LEFT JOIN LATERAL (
           SELECT id, source_term FROM glossary_term
           WHERE tenant_id=t.id AND source_locale=$3 AND locale=$4 AND do_not_translate
             AND ($5::uuid IS NULL OR id>$5::uuid)
           ORDER BY id LIMIT $6
         ) g ON true
         WHERE t.id=$1 AND t.status IN ('ACTIVE','ONBOARDING') AND app_member_can(t.id,'fact.manage','read')
         ORDER BY g.id`,
        [session.tenantId, session.userId, source, target, after, pageSize + 1],
      ),
    )
    // An authorized empty result has one null row from the lateral join. A denied request has none.
    if (rows.length === 0) return failure('forbidden')
    const items = rows[0]?.id === null ? [] : rows.slice(0, pageSize)
    return Response.json({ items, nextCursor: rows.length > pageSize ? items.at(-1)?.id : null }, { headers })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}

// Preserve exact spellings: reject blank or unrepresentable text rather than normalizing a key.
const term = z.string().refine((value) => value.trim().length > 0 && !value.includes('\0') && !/[\uD800-\uDFFF]/u.test(value))
const locale = z.string().refine(isSiteLocale)
const key = { sourceLocale: locale, sourceTerm: term, targetLocale: locale }
const change = z
  .discriminatedUnion('locked', [z.strictObject({ ...key, locked: z.literal(true) }), z.strictObject({ ...key, locked: z.literal(false), target: term })])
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

    const changed = await setMerchantGlossaryLock(await getDb(), session, input)
    return Response.json({ changed }, { headers })
  } catch (error) {
    if (isAppError(error) && (error.code === 'forbidden' || error.code === 'invalid_input')) return failure(error.code)
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
