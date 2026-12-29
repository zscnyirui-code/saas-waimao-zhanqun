// A6-05: setting the tenant's two timers does not dispatch or reschedule a notification.
import { publicUrl } from '@platform/access-gate'
import { ERROR_CODES, isAppError } from '@platform/core'
import { readTenantInquiryEscalation } from '@platform/db-repositories/notification-inquiry-escalation'
import { z } from 'zod'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }
const maxBytes = 4096
const schema = z.strictObject({
  remindMinutes: z.number().int().min(1).max(1440),
  escalateMinutes: z.number().int().min(1).max(10080),
})
// Owner-approved 2026-12-28 (A5): escalation earlier than the reminder is a
// merchant error, not a valid setting. Equal minutes stay allowed, matching
// the settings-panel client validation (escalate_before_remind).
const escalateBeforeRemind = {
  code: 'invalid_input',
  reason: 'escalate_before_remind',
  message: '升级时间不能早于提醒时间：请把未处理升级分钟数设为大于或等于未读提醒分钟数。',
} as const
function failure(code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'external_unavailable', status: number = ERROR_CODES[code]) {
  return Response.json({ code }, { status, headers })
}
async function readThresholds(request: Request) {
  if (!request.body) return failure('invalid_input')
  const bytes = new Uint8Array(maxBytes)
  const reader = request.body.getReader()
  let length = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      if (value.byteLength > bytes.length - length) {
        void reader.cancel().catch(() => {})
        return failure('invalid_input', 413)
      }
      bytes.set(value, length)
      length += value.byteLength
    }
    const result = schema.safeParse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length))))
    return result.success ? result.data : failure('invalid_input')
  } catch {
    return failure('invalid_input')
  } finally {
    reader.releaseLock()
  }
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    if (new URL(request.url).search) return failure('invalid_input')

    const { remindMinutes, escalateMinutes } = await readTenantInquiryEscalation(await getDb(), session)
    return Response.json({ remindMinutes, escalateMinutes }, { headers })
  } catch (error) {
    if (isAppError(error) && (error.code === 'unauthenticated' || error.code === 'forbidden' || error.code === 'invalid_input')) return failure(error.code)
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
    const body = await readThresholds(request)
    if (body instanceof Response) return body
    if (body.escalateMinutes < body.remindMinutes) {
      return Response.json(escalateBeforeRemind, { status: ERROR_CODES.invalid_input, headers })
    }

    const db = await getDb()
    return await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      const { tenantId, userId } = session
      const actor = await tx.query(
        `SELECT 1 FROM membership m JOIN tenant t ON t.id=m.tenant_id
         WHERE m.tenant_id=$1 AND m.user_id=$2 AND m.status='ACTIVE'
           AND t.status IN ('ONBOARDING','ACTIVE') FOR SHARE OF t,m`,
        [tenantId, userId],
      )
      if (!actor.rows.length) return failure('forbidden')
      const guard = await tx.query<{ allowed: boolean }>("SELECT app_member_can($1,'member.manage','write') AS allowed", [tenantId])
      if (!guard.rows[0]?.allowed) return failure('forbidden')

      // The NULLS NOT DISTINCT constraint identifies one tenant-wide '*' row. Leave its other preferences untouched.
      const result = await tx.query<{ id: string }>(
        `INSERT INTO notification_pref AS pref (tenant_id,user_id,event_type,inquiry_remind_minutes,inquiry_escalate_minutes,updated_by)
         VALUES ($1,NULL,'*',$2,$3,$4)
         ON CONFLICT ON CONSTRAINT notification_pref_one_row DO UPDATE
           SET inquiry_remind_minutes=EXCLUDED.inquiry_remind_minutes, inquiry_escalate_minutes=EXCLUDED.inquiry_escalate_minutes, updated_by=EXCLUDED.updated_by
         WHERE (pref.inquiry_remind_minutes,pref.inquiry_escalate_minutes) IS DISTINCT FROM (EXCLUDED.inquiry_remind_minutes,EXCLUDED.inquiry_escalate_minutes)
         RETURNING id`,
        [tenantId, body.remindMinutes, body.escalateMinutes, userId],
      )
      const row = result.rows[0]
      if (row) {
        await tx.query(
          `INSERT INTO audit_log(tenant_id,actor_type,actor_id,action,target_type,target_id,metadata)
           VALUES($1,'USER',$2,'notification.inquiry_escalation.update','notification_pref',$3,'{}'::jsonb)`,
          [tenantId, userId, row.id],
        )
      }
      return Response.json({ changed: Boolean(row) }, { headers })
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
