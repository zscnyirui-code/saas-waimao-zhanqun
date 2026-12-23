// D4-02: correct the assigned member's internal forecast, not a quote or a payment.
import { publicUrl } from '@platform/access-gate'
import { ERROR_CODES, isCurrencyCode } from '@platform/core'
import { z } from 'zod'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

const headers = { 'Cache-Control': 'private, no-store' }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const currency = z.string().length(3).refine(isCurrencyCode)
// Compare canonical decimal strings. Old PostgreSQL bigint values may be wider than a safe application amount.
const pair = (max: string) =>
  z
    .strictObject({
      amountMinor: z
        .string()
        .min(1)
        .max(max.length)
        .refine((s) => !/[^0-9]/.test(s) && (s === '0' || s[0] !== '0') && (s.length < max.length || s <= max)),
      currency,
    })
    .nullable()
const editSchema = z.strictObject({ expected: pair('9223372036854775807'), forecast: pair('9007199254740991') })

function failure(
  code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'not_found' | 'conflict' | 'external_unavailable',
  status: number = ERROR_CODES[code],
) {
  return Response.json({ code }, { status, headers })
}

async function readEdit(request: Request) {
  if (!request.body) return failure('invalid_input')
  const reader = request.body.getReader()
  const buf = new Uint8Array(1024)
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value.byteLength > buf.length - size) {
        void reader.cancel().catch(() => {})
        return failure('invalid_input', 413)
      }
      buf.set(value, size)
      size += value.byteLength
    }
    const r = editSchema.safeParse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, size))))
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
    const { tenantId, userId } = session
    return await (await getDb()).asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
      const { rows: members } = await tx.query<{ id: string }>(
        `SELECT m.id FROM membership m JOIN tenant t ON t.id=m.tenant_id
         WHERE m.tenant_id=$1 AND m.user_id=$2 AND m.status='ACTIVE' AND t.status IN ('ACTIVE','ONBOARDING')
         FOR SHARE OF t,m`,
        [tenantId, userId],
      )
      const member = members[0]
      if (!member) return failure('forbidden')
      const { rows: allowed } = await tx.query("SELECT 1 WHERE app_member_can($1::uuid,'inquiry.reply','write')", [tenantId])
      if (!allowed.length) return failure('forbidden')
      const scope = [tenantId, dealId, member.id]
      const { rows } = await tx.query<{ stage: string; amount: string | null; currency: string | null }>(
        `SELECT stage,amount_minor::text AS amount,currency FROM deal
         WHERE tenant_id=$1 AND id=$2 AND owner_membership_id=$3 FOR UPDATE`,
        scope,
      )
      const deal = rows[0]
      if (!deal) return failure('not_found')
      if (deal.stage === 'WON' || deal.stage === 'LOST') return failure('conflict')
      const { expected, forecast } = edit
      const matches = (value: typeof expected) => (value?.amountMinor ?? null) === deal.amount && (value?.currency ?? null) === deal.currency
      if (matches(forecast)) return Response.json({ forecast }, { headers })
      if (!matches(expected)) return failure('conflict')
      await tx.query(`UPDATE deal SET amount_minor=$4::bigint,currency=$5 WHERE tenant_id=$1 AND id=$2 AND owner_membership_id=$3`, [
        ...scope,
        forecast?.amountMinor ?? null,
        forecast?.currency ?? null,
      ])
      await tx.query(
        `INSERT INTO audit_log(tenant_id,actor_type,actor_id,action,target_type,target_id,metadata)
                      VALUES($1,'USER',$2,'crm.deal_forecast_updated','deal',$3,'{"changed":true}'::jsonb)`,
        [tenantId, userId, dealId],
      )
      return Response.json({ forecast }, { headers })
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
