// D4-02: change only the calendar date on an open deal assigned to this member.
import { publicUrl } from '@platform/access-gate'
import { ERROR_CODES, isoDateSchema } from '@platform/core'
import { z } from 'zod'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

const headers = { 'Cache-Control': 'private, no-store' }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// PostgreSQL dates have no year zero. Never convert the requested calendar day to a timestamp.
const day = isoDateSchema.refine((s) => !s.startsWith('0000')).nullable()
const input = z.strictObject({ expectedNextFollowUpOn: day, nextFollowUpOn: day })
function failure(
  code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'not_found' | 'conflict' | 'external_unavailable',
  status: number = ERROR_CODES[code],
) {
  return Response.json({ code }, { status, headers })
}
async function readEdit(request: Request) {
  if (!request.body) return failure('invalid_input')
  const reader = request.body.getReader()
  const bytes = new Uint8Array(1024)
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
    const r = input.safeParse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size))))
    return r.success ? r.data : failure('invalid_input')
  } catch {
    return failure('invalid_input')
  } finally {
    reader.releaseLock()
  }
}

export async function PUT(request: Request, context: { params: Promise<{ dealId: string }> }): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const url = publicUrl(request)
    if (request.headers.get('origin') !== url.origin) return failure('forbidden')
    const { dealId } = await context.params
    if (url.search || dealId.length !== 36 || !uuid.test(dealId)) return failure('invalid_input')
    if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') return failure('invalid_input', 415)
    const edit = await readEdit(request)
    if (edit instanceof Response) return edit
    const { nextFollowUpOn, expectedNextFollowUpOn } = edit
    const db = await getDb()
    return await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      const { rows: members } = await tx.query<{ id: string }>(
        `SELECT m.id FROM membership m JOIN tenant t ON t.id=m.tenant_id
           WHERE m.tenant_id=$1 AND m.user_id=$2 AND m.status='ACTIVE' AND t.status IN ('ACTIVE','ONBOARDING')
           FOR SHARE OF t,m`,
        [session.tenantId, session.userId],
      )
      const member = members[0]
      if (!member) return failure('forbidden')
      const { rows: allowed } = await tx.query("SELECT 1 WHERE app_member_can($1::uuid,'inquiry.reply','write')", [session.tenantId])
      if (!allowed.length) return failure('forbidden')
      const scope = [session.tenantId, dealId, member.id]
      // Format the SQL DATE without shifting it through the session's time zone.
      const { rows } = await tx.query<{ stage: string; date: string | null }>(
        "SELECT stage,to_char(next_follow_up_on::timestamp without time zone,'YYYY-MM-DD') AS date FROM deal WHERE tenant_id=$1 AND id=$2 AND owner_membership_id=$3 FOR UPDATE",
        scope,
      )
      const deal = rows[0]
      if (!deal) return failure('not_found')
      if (deal.stage === 'WON' || deal.stage === 'LOST') return failure('conflict')
      if (deal.date === nextFollowUpOn) return Response.json({ nextFollowUpOn, changed: false }, { headers })
      if (deal.date !== expectedNextFollowUpOn) return failure('conflict')
      await tx.query('UPDATE deal SET next_follow_up_on=$4::date WHERE tenant_id=$1 AND id=$2 AND owner_membership_id=$3', [...scope, nextFollowUpOn])
      await tx.query(
        `INSERT INTO audit_log(tenant_id,actor_type,actor_id,action,target_type,target_id,metadata)
         VALUES($1,'USER',$2,'deal.follow_up.reschedule','deal',$3,'{"field":"next_follow_up_on"}'::jsonb)`,
        [session.tenantId, session.userId, dealId],
      )
      return Response.json({ nextFollowUpOn, changed: true }, { headers })
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
