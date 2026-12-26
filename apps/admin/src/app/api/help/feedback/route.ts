// A7-01：帮助指南下的“哪里不合适”反馈，记到本人名下的 feedback（0140）。
import { AppError } from '@platform/core'
import { negotiateAdminLocale } from '@platform/i18n'
import { cookies } from 'next/headers'
import { z } from 'zod'
import { LOCALE_COOKIE } from '@/i18n/request'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'
import { PRIVATE_HEADERS, readJsonWrite, stableId, ticketError, ticketFailure } from '@/server/support-ticket-thread'

export const dynamic = 'force-dynamic'

const schema = z.strictObject({
  slug: z.string().min(1).max(200),
  context: z.string().min(1).max(128),
  reason: z.enum(['OUTDATED', 'INACCURATE', 'INCOMPLETE']),
  comment: z.string().trim().max(1000),
  idempotencyKey: z.string().trim().min(1).max(128),
})

export async function POST(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return ticketFailure('unauthenticated')
    const input = await readJsonWrite(request)
    if (input instanceof Response) return input
    const parsed = schema.safeParse(input.body)
    if (!parsed.success) return ticketFailure('invalid_input')
    const { slug, context, reason, idempotencyKey } = parsed.data
    // 库里的原因清单没有“与当前界面不符”：记为 OTHER，并在说明里写明
    const stored = reason === 'OUTDATED' ? 'OTHER' : reason
    const comment = [reason === 'OUTDATED' ? 'OUTDATED' : '', parsed.data.comment].filter(Boolean).join(': ') || null
    const locale = negotiateAdminLocale((await cookies()).get(LOCALE_COOKIE)?.value, request.headers.get('Accept-Language'))
    const id = stableId(`a7-help-feedback-v1:${session.tenantId}:${session.userId}:${idempotencyKey}`)

    const db = await getDb()
    const created = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      const guide = await tx.query<{ id: string }>(
        `SELECT id FROM help_article
          WHERE kind = 'GUIDE' AND status = 'PUBLISHED' AND published_at <= CURRENT_TIMESTAMP
            AND slug = $1 AND locale = $2 AND context_keys @> ARRAY[$3]::text[]`,
        [slug, locale, context],
      )
      const article = guide.rows[0]
      if (!article) throw new AppError('not_found', 'Guide not found')
      const inserted = await tx.query(
        `INSERT INTO feedback (id, tenant_id, user_id, task_key, subject_type, subject_id, reason, comment)
         VALUES ($1, $2, $3, 'help.guide', 'HELP_ARTICLE', $4, $5, $6) ON CONFLICT (id) DO NOTHING RETURNING id`,
        [id, session.tenantId, session.userId, article.id, stored, comment],
      )
      if (inserted.rows.length > 0) return true
      const same = await tx.query(
        `SELECT 1 FROM feedback WHERE tenant_id = $1 AND id = $2 AND subject_id = $3 AND reason = $4 AND comment IS NOT DISTINCT FROM $5`,
        [session.tenantId, id, article.id, stored, comment],
      )
      if (same.rows.length === 0) throw new AppError('idempotency_conflict', 'Conflicting feedback on idempotency key')
      return false
    })
    return Response.json({ ok: true }, { status: created ? 201 : 200, headers: PRIVATE_HEADERS })
  } catch (error) {
    return ticketError(error)
  }
}
