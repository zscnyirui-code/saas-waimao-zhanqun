// B3-02: edit profile labels only; this route never creates a payment instruction or changes a quote.
import { publicUrl } from '@platform/access-gate'
import { ERROR_CODES } from '@platform/core'
import { z } from 'zod'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

const headers = { 'Cache-Control': 'private, no-store' }
const maxBytes = 32_768
const label = z
  .string()
  .min(1)
  .max(128)
  .refine(
    (s) =>
      s.trim().length > 0 &&
      Array.from(s).every((c) => {
        const n = c.codePointAt(0) ?? 0
        return n >= 32 && !(n >= 127 && n <= 159) && !(n >= 0xd800 && n <= 0xdfff)
      }),
  )
const schema = z.strictObject({
  // Preserve the exact observed value (including legacy duplicates); apply today's limits only to newly stored labels.
  expectedPaymentMethods: z.array(z.string()).nullable(),
  paymentMethods: z
    .array(label)
    .max(32)
    .refine((items) => new Set(items).size === items.length)
    .nullable(),
})

function failure(
  code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'not_found' | 'conflict' | 'external_unavailable',
  status: number = ERROR_CODES[code],
) {
  return Response.json({ code }, { status, headers })
}
async function parseBody(req: Request) {
  if (!req.body) return failure('invalid_input')
  const reader = req.body.getReader()
  const data = new Uint8Array(maxBytes)
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value.byteLength > maxBytes - size) {
        void reader.cancel().catch(() => {})
        return failure('invalid_input', 413)
      }
      data.set(value, size)
      size += value.byteLength
    }
    const result = schema.safeParse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, size))))
    return result.success ? result.data : failure('invalid_input')
  } catch {
    return failure('invalid_input')
  } finally {
    reader.releaseLock()
  }
}

export async function PUT(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const url = publicUrl(request)
    if (request.headers.get('origin') !== url.origin) return failure('forbidden')
    if (url.search) return failure('invalid_input')
    if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') return failure('invalid_input', 415)
    const body = await parseBody(request)
    if (body instanceof Response) return body

    const { expectedPaymentMethods, paymentMethods } = body
    const db = await getDb()
    return await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      const guard = await tx.query(
        `SELECT 1 FROM membership m JOIN tenant t ON t.id=m.tenant_id
        WHERE t.id=$1 AND m.user_id=$2 AND m.status='ACTIVE' AND t.status IN ('ONBOARDING','ACTIVE')
          AND app_member_can($1,'fact.manage','write') FOR SHARE OF t,m`,
        [session.tenantId, session.userId],
      )
      if (!guard.rows.length) return failure('forbidden')
      // Compare the one key under a row lock. An adjacent trade-terms edit cannot invalidate or overwrite this change.
      const profile = await tx.query<{ value: unknown }>("SELECT trade_terms->'payment_methods' AS value FROM company_profile WHERE tenant_id=$1 FOR UPDATE", [
        session.tenantId,
      ])
      const row = profile.rows[0]
      if (!row) return failure('not_found')
      const same = (value: string[] | null) =>
        row.value === null
          ? value === null
          : Array.isArray(row.value) && value !== null && row.value.length === value.length && row.value.every((s, i) => s === value[i])
      if (same(paymentMethods)) return Response.json({ paymentMethods, changed: false }, { headers })
      if (!same(expectedPaymentMethods)) return failure('conflict')
      await tx.query(
        `UPDATE company_profile SET trade_terms=CASE WHEN $2::jsonb IS NULL THEN trade_terms-'payment_methods'
        ELSE jsonb_set(trade_terms,'{payment_methods}',$2::jsonb) END WHERE tenant_id=$1`,
        [session.tenantId, paymentMethods === null ? null : JSON.stringify(paymentMethods)],
      )
      await tx.query(
        `INSERT INTO audit_log(tenant_id,actor_type,actor_id,action,target_type,target_id,metadata)
        VALUES($1,'USER',$2,'company_profile.payment_methods.set','COMPANY_PROFILE',$1,'{"field":"payment_methods"}'::jsonb)`,
        [session.tenantId, session.userId],
      )
      return Response.json({ paymentMethods, changed: true }, { headers })
    })
  } catch (e) {
    if (e instanceof Error && e.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
