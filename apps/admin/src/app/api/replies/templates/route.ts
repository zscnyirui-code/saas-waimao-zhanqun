// D3-07: list template names (no text), or create one.
import { ERROR_CODES } from '@platform/core'
import { createManagedReplyTemplateInDb } from '@platform/db-repositories/managed-reply-template'
import { z } from 'zod'
import { unknownVariables } from '@/app/inquiries/templates/variables'
import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'
const newTemplate = z.strictObject({
  purpose: z.string(),
  name: z.string(),
  language: z.string().max(35),
  subject: z.string().nullable(),
  body: z.string(),
})
const headers = { 'Cache-Control': 'private, no-store' }
const pageSize = 50
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
type Template = { id: string; name: string; purpose: string; language: string }
function failure(code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'external_unavailable') {
  return Response.json({ code }, { status: ERROR_CODES[code], headers })
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const cursors = new URL(request.url).searchParams.getAll('after')
    const after = cursors[0] ?? null
    if (cursors.length > 1 || (after !== null && (after.length !== 36 || !uuid.test(after)))) return failure('invalid_input')

    const db = await getDb()
    const { rows } = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
      // The permission check and page share one database snapshot. A permitted empty page
      // returns one null-extended row; a missing permission returns no rows at all.
      tx.query<Template | { id: null; name: null; purpose: null; language: null }>(
        `SELECT t.id,t.name,t.purpose,t.language
         FROM (SELECT 1 WHERE app_member_can($1::uuid,'inquiry.reply','write')) AS permitted
         LEFT JOIN LATERAL (
           SELECT id,name,purpose,language FROM reply_template
           WHERE tenant_id=$1 AND ($2::uuid IS NULL OR id>$2)
           ORDER BY id LIMIT $3
         ) AS t ON true ORDER BY t.id`,
        [session.tenantId, after, pageSize + 1],
      ),
    )
    if (!rows.length) return failure('forbidden')
    const items = rows.slice(0, pageSize).filter((row): row is Template => row.id !== null)
    return Response.json({ items, nextCursor: rows.length > pageSize ? items.at(-1)?.id : null }, { headers })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const mutation = await requireJsonMutationSession(request, { maxBytes: 100_000 })
    if (mutation instanceof Response) return mutation
    const parsed = newTemplate.safeParse(mutation.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const unknown = unknownVariables(`${parsed.data.subject ?? ''}\n${parsed.data.body}`)
    if (unknown.length) return jsonFailure('invalid_input', 400, { unknownVariables: unknown })
    const { session } = mutation
    return jsonOk(await createManagedReplyTemplateInDb(await getDb(), session.tenantId, session.userId, parsed.data), 201)
  } catch (error) {
    return mapRouteError(error)
  }
}
