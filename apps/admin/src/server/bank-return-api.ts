// E4-03 for bank transfers. The platform never holds or moves money: the owner or finance sends it back from their own bank and
// records that here, after their two-factor code. These rows are never a refund carried out by a payment provider.
import { AppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { z } from 'zod'
import { assertTenantPermission } from './payment-request-detail-api'
import { verifyRefundStepUp } from './refund-step-up'
import type { AdminSession } from './session'

export const bankReturnSchema = z.strictObject({
  amountMinor: z.string().regex(/^[1-9][0-9]{0,17}$/),
  currency: z.string().regex(/^[A-Z]{3}$/),
  returnedOn: z.iso.date(),
  bankReference: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9][A-Z0-9_/-]{3,63}$/),
  reason: z.string().trim().min(1).max(500),
  confirmedSentByUs: z.literal(true),
})

interface RequestMoney {
  method: string
  status: string
  currency: string
  received_minor: string
  returned_minor: string
}

async function readMoney(tx: Tx, requestId: string): Promise<RequestMoney> {
  const res = await tx.query<RequestMoney>(
    `SELECT pr.method, pr.status, pr.currency,
            greatest(
              CASE WHEN pr.paid_at IS NULL THEN 0 ELSE pr.amount_minor END,
              (SELECT coalesce(sum(c.amount_minor), 0) FROM bank_transfer_claim c
                WHERE c.tenant_id = pr.tenant_id AND c.payment_request_id = pr.id AND c.status = 'ACCEPTED')
            )::text AS received_minor,
            (SELECT coalesce(sum(b.amount_minor), 0)::text FROM bank_return b
              WHERE b.tenant_id = pr.tenant_id AND b.payment_request_id = pr.id) AS returned_minor
       FROM payment_request pr
      WHERE pr.tenant_id = app_tenant_id() AND pr.id = $1::uuid`,
    [requestId],
  )
  const row = res.rows[0]
  if (!row) throw new AppError('not_found', 'payment request not found')
  return row
}

export async function listBankReturns(db: Db, session: AdminSession, requestId: string) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await assertTenantPermission(tx, 'payment_request.create', 'read')
    const money = await readMoney(tx, requestId)
    const allowed = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'refund.create', 'write') AS allowed`)
    const rows = await tx.query<{ id: string; amount_minor: string; returned_on: string; bank_reference: string; reason: string; created_at: Date }>(
      `SELECT id, amount_minor::text AS amount_minor, to_char(returned_on, 'YYYY-MM-DD') AS returned_on, bank_reference, reason, created_at
         FROM bank_return
        WHERE tenant_id = app_tenant_id() AND payment_request_id = $1::uuid
        ORDER BY created_at, id`,
      [requestId],
    )
    const remaining = BigInt(money.received_minor) - BigInt(money.returned_minor)
    return {
      method: money.method,
      currency: money.currency,
      receivedMinor: money.received_minor,
      returnedMinor: money.returned_minor,
      remainingMinor: remaining.toString(),
      canRecord: Boolean(allowed.rows[0]?.allowed) && money.method === 'BANK_TRANSFER' && money.status === 'SUCCEEDED' && remaining > 0n,
      movedByPlatform: false as const,
      returns: rows.rows.map((r) => ({
        id: r.id,
        amountMinor: r.amount_minor,
        returnedOn: r.returned_on,
        bankReference: r.bank_reference,
        reason: r.reason,
        recordedAt: r.created_at.toISOString(),
      })),
    }
  })
}

function assertRecordable(money: RequestMoney, input: z.infer<typeof bankReturnSchema>): void {
  if (money.method !== 'BANK_TRANSFER' || money.status !== 'SUCCEEDED') throw new AppError('conflict', 'no received bank transfer to return')
  if (input.currency !== money.currency) throw new AppError('invalid_input', 'currency does not match the payment request')
  if (BigInt(money.returned_minor) + BigInt(input.amountMinor) > BigInt(money.received_minor)) {
    throw new AppError('conflict', 'amount exceeds what is left of the received money')
  }
}

export async function recordBankReturn(db: Db, session: AdminSession, requestId: string, input: z.infer<typeof bankReturnSchema>, stepUpCode: string | null) {
  // Tomorrow is accepted: the bank's date can be ahead of UTC.
  if (input.returnedOn > new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)) throw new AppError('invalid_input', 'date is in the future')
  // Role, ownership and amount come before the code, so nobody types a code for a record that cannot be saved.
  await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await assertTenantPermission(tx, 'refund.create', 'write')
    assertRecordable(await readMoney(tx, requestId), input)
  })
  await verifyRefundStepUp(db, session, stepUpCode)
  await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await assertTenantPermission(tx, 'refund.create', 'write')
    await tx.query(`SELECT id FROM payment_request WHERE tenant_id = app_tenant_id() AND id = $1::uuid FOR UPDATE`, [requestId])
    assertRecordable(await readMoney(tx, requestId), input)
    await tx.query(
      `INSERT INTO bank_return (tenant_id, payment_request_id, currency, amount_minor, returned_on, bank_reference, reason,
                                recorded_by, recorded_mfa_at)
       VALUES (app_tenant_id(), $1::uuid, $2, $3::bigint, $4::date, $5, $6, app_user_id(), now())`,
      [requestId, input.currency, input.amountMinor, input.returnedOn, input.bankReference, input.reason],
    )
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES (app_tenant_id(), 'USER', app_user_id(), 'payment_request.bank_return', 'PAYMENT_REQUEST', $1::uuid, $2::jsonb)`,
      [requestId, JSON.stringify({ amountMinor: input.amountMinor, currency: input.currency, bankReference: input.bankReference })],
    )
  })
  return listBankReturns(db, session, requestId)
}
