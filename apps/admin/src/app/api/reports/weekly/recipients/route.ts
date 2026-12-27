// G4-04：查看或登记周报额外收件人；所有者始终隐式接收。此处不生成或发送周报。
import { publicUrl } from '@platform/access-gate'
import { ERROR_CODES } from '@platform/core'
import { z } from 'zod'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

const headers = { 'Cache-Control': 'private, no-store' }
const userIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const schema = z.union([
  z.strictObject({ userId: z.string().regex(userIdPattern) }),
  z.strictObject({ email: z.string().trim().min(3).max(320).regex(emailPattern) }),
])
type RecipientLookup = z.infer<typeof schema>
const maxBytes = 4096

function failure(code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'not_found' | 'external_unavailable', status: number = ERROR_CODES[code]) {
  return Response.json({ code }, { status, headers })
}

async function parseRecipientTarget(request: Request): Promise<RecipientLookup | Response> {
  if (!request.body) return failure('invalid_input')
  const reader = request.body.getReader()
  const bytes = new Uint8Array(maxBytes)
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      if (value.byteLength > maxBytes - size) {
        void reader.cancel().catch(() => {})
        return failure('invalid_input', 413)
      }
      bytes.set(value, size)
      size += value.byteLength
    }
    const parsed = schema.safeParse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size))))
    return parsed.success ? parsed.data : failure('invalid_input')
  } catch {
    return failure('invalid_input')
  } finally {
    reader.releaseLock()
  }
}

const pageSize = 50

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const params = new URL(request.url).searchParams
    const after = params.get('after')
    if (request.body !== null || params.size > 1 || (params.size === 1 && (after === null || after.length !== 36 || !userIdPattern.test(after)))) {
      return failure('invalid_input')
    }

    const db = await getDb()
    const { rows } = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query<{ userId: string | null }>(
        `SELECT page.user_id AS "userId"
         FROM tenant t JOIN membership actor ON actor.tenant_id=t.id AND actor.user_id=$2
         LEFT JOIN LATERAL (
           SELECT r.user_id FROM weekly_report_recipient r
           JOIN membership m ON m.tenant_id=r.tenant_id AND m.user_id=r.user_id AND m.role<>'OWNER'
           WHERE r.tenant_id=t.id AND ($3::uuid IS NULL OR r.user_id>$3::uuid)
           ORDER BY r.user_id LIMIT $4
         ) page ON true
         WHERE t.id=$1 AND t.status IN ('ACTIVE','ONBOARDING') AND actor.status='ACTIVE' AND actor.role='OWNER'
         ORDER BY page.user_id`,
        [session.tenantId, session.userId, after, pageSize + 1],
      ),
    )
    // 零行是未授权；所有者的空配置返回一行 NULL。不按目标成员状态过滤：配置不等于投递资格。
    if (rows.length === 0) return failure('forbidden')
    const items = rows.slice(0, pageSize).filter((row): row is { userId: string } => row.userId !== null)
    return Response.json({ items, nextCursor: rows.length > pageSize ? items[pageSize - 1]?.userId : null }, { headers })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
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
    const target = await parseRecipientTarget(request)
    if (target instanceof Response) return target

    const db = await getDb()
    return await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      // 先锁定可写租户和操作者，再根据其当前身份授权，避免与停用、降权并发。
      const actor = await tx.query(
        `SELECT 1 FROM membership m JOIN tenant t ON t.id=m.tenant_id
         WHERE m.tenant_id=$1 AND m.user_id=$2 AND m.status='ACTIVE'
           AND t.status IN ('ONBOARDING','ACTIVE') FOR SHARE OF t,m`,
        [session.tenantId, session.userId],
      )
      if (!actor.rows.length) return failure('forbidden')
      const permission = await tx.query<{ allowed: boolean }>("SELECT app_member_can($1,'member.manage','write') AS allowed", [session.tenantId])
      if (!permission.rows[0]?.allowed) return failure('forbidden')

      const member =
        'userId' in target
          ? await tx.query<{ userId: string; role: string }>(
              'SELECT user_id AS "userId", role FROM membership WHERE tenant_id=$1 AND user_id=$2 AND status=\'ACTIVE\' FOR SHARE',
              [session.tenantId, target.userId],
            )
          : await tx.query<{ userId: string; role: string }>(
              `SELECT m.user_id AS "userId", m.role
                 FROM membership m
                 JOIN user_account u ON u.id = m.user_id
                WHERE m.tenant_id = $1
                  AND lower(u.email) = lower($2)
                  AND m.status = 'ACTIVE'
                FOR SHARE OF m`,
              [session.tenantId, target.email],
            )
      if (!member.rows.length) return failure('not_found')
      const resolvedUserId = member.rows[0]?.userId
      if (!resolvedUserId || member.rows[0]?.role === 'OWNER') return Response.json({ changed: false }, { headers })

      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO weekly_report_recipient(tenant_id,user_id,added_by) VALUES ($1,$2,$3)
         ON CONFLICT (tenant_id,user_id) DO NOTHING RETURNING id`,
        [session.tenantId, resolvedUserId, session.userId],
      )
      const row = inserted.rows[0]
      if (row) {
        await tx.query(
          `INSERT INTO audit_log(tenant_id,actor_type,actor_id,action,target_type,target_id)
           VALUES($1,'USER',$2,'weekly_report_recipient.add','weekly_report_recipient',$3)`,
          [session.tenantId, session.userId, row.id],
        )
      }
      return Response.json({ changed: Boolean(row) }, { headers })
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
