// A6-04: persist the current member's local quiet-hours override. No delivery or time-zone changes.
import { publicUrl } from '@platform/access-gate'
import { ERROR_CODES } from '@platform/core'
import { z } from 'zod'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

const headers = { 'Cache-Control': 'private, no-store' }
const hour = z.number().int().min(0).max(23)
function validZone(zone: string) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone })
    return true
  } catch {
    return false
  }
}
const pair = z.union([
  z.strictObject({ startHour: hour, endHour: hour, timeZone: z.string().max(64).refine(validZone).optional() }).refine((p) => p.startHour !== p.endHour),
  z.strictObject({ startHour: z.null(), endHour: z.null() }),
])
function failure(code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'external_unavailable', status: number = ERROR_CODES[code]) {
  return Response.json({ code }, { status, headers })
}
async function readPair(request: Request) {
  if (!request.body) return failure('invalid_input')
  const reader = request.body.getReader()
  const bytes = new Uint8Array(1024)
  let n = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value.byteLength > bytes.length - n) {
        void reader.cancel().catch(() => {})
        return failure('invalid_input', 413)
      }
      bytes.set(value, n)
      n += value.byteLength
    }
    const parsed = pair.safeParse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, n))))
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
    const input = await readPair(request)
    if (input instanceof Response) return input

    const args = [session.tenantId, session.userId]
    const db = await getDb()
    return await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      const active = await tx.query(
        `SELECT 1 FROM membership m JOIN tenant t ON t.id=m.tenant_id
         WHERE t.id=$1 AND m.user_id=$2 AND m.status='ACTIVE' AND t.status IN ('ACTIVE','ONBOARDING')
         FOR SHARE OF t,m`,
        args,
      )
      if (!active.rows.length) return failure('forbidden')
      let changedId: string | undefined
      if (input.startHour === null) {
        const { rows } = await tx.query<{ id: string; only_quiet: boolean }>(
          `SELECT id, channels IS NULL AND digest IS NULL AS only_quiet
           FROM notification_pref WHERE tenant_id=$1 AND user_id=$2 AND event_type='*'
           AND quiet_start_minute IS NOT NULL FOR UPDATE`,
          args,
        )
        const row = rows[0]
        if (row) {
          // Keep explicit empty channel lists and false digest, not just truthy preferences.
          if (row.only_quiet) await tx.query('DELETE FROM notification_pref WHERE tenant_id=$1 AND user_id=$2 AND id=$3', [...args, row.id])
          else
            await tx.query(
              'UPDATE notification_pref SET quiet_start_minute=NULL, quiet_end_minute=NULL, updated_by=$2 WHERE tenant_id=$1 AND user_id=$2 AND id=$3',
              [...args, row.id],
            )
          changedId = row.id
        }
      } else {
        const { rows } = await tx.query<{ id: string }>(
          `INSERT INTO notification_pref(tenant_id,user_id,event_type,quiet_start_minute,quiet_end_minute,updated_by)
           VALUES($1,$2,'*',$3,$4,$2)
           ON CONFLICT ON CONSTRAINT notification_pref_one_row DO UPDATE SET
             quiet_start_minute=EXCLUDED.quiet_start_minute, quiet_end_minute=EXCLUDED.quiet_end_minute, updated_by=EXCLUDED.updated_by
           WHERE (notification_pref.quiet_start_minute, notification_pref.quiet_end_minute)
             IS DISTINCT FROM (EXCLUDED.quiet_start_minute, EXCLUDED.quiet_end_minute)
           RETURNING id`,
          [...args, input.startHour * 60, input.endHour * 60],
        )
        changedId = rows[0]?.id
      }
      if (input.startHour !== null && input.timeZone) await tx.query('UPDATE user_account SET time_zone=$2 WHERE id=$1', [session.userId, input.timeZone])
      if (changedId)
        await tx.query(
          `INSERT INTO audit_log(tenant_id,actor_type,actor_id,action,target_type,target_id,metadata)
         VALUES($1,'USER',$2,'notification.quiet_hours_updated','notification_pref',$3,'{"field":"quiet_hours"}'::jsonb)`,
          [...args, changedId],
        )
      return Response.json(input, { headers })
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
