// POST /api/wallet/sandbox-charges: spends a little SANDBOX credit of the signed-in workspace through the normal charge path
// (usage_charge, whose trigger writes the ledger). It never touches paid balance. Repeating a requestId charges once.
import { AppError } from '@platform/core'
import { z } from 'zod'
import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { paymentSandboxAllowed, paymentUnavailable, SANDBOX_TASK_KEY } from '@/server/payment-sandbox'
import { readWalletFinancialSnapshotInTx, requireActiveWalletMemberRole } from '../_shared'

export const dynamic = 'force-dynamic'

const bodySchema = z.strictObject({ requestId: z.uuid() })

export async function POST(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    const parsed = bodySchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const { session } = gated
    const db = await getDb()
    const receipt = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session, { requireFinanceWrite: true })
      if (!(await paymentSandboxAllowed(tx, session.tenantId))) return 'unavailable'
      await tx.query('SELECT tenant_id FROM balance_gate WHERE tenant_id = $1::uuid FOR UPDATE', [session.tenantId])

      const key = `sandbox:${parsed.data.requestId}`
      const find = async () =>
        (
          await tx.query<{ amount: string }>('SELECT amount_micros::text AS amount FROM usage_charge WHERE tenant_id = $1::uuid AND idempotency_key = $2', [
            session.tenantId,
            key,
          ])
        ).rows[0]

      let charge = await find()
      const alreadyCharged = charge !== undefined
      if (!charge) {
        const before = await readWalletFinancialSnapshotInTx(tx, session.tenantId)
        if (!before.sandboxMicros) throw new AppError('validation_failed', 'No sandbox credit yet')
        // USD 1.30 at the private sandbox price (migration 1178), which no other charge can use
        await tx.query(
          `INSERT INTO usage_charge (tenant_id, currency, idempotency_key, charge_kind, task_key, user_id, price_list_id, price_item_id,
                                     quantity, cost_micros, markup_bps, price_micros, fx_rate_id, fx_rate, amount_micros)
           SELECT w.tenant_id, w.currency, $2, 'THIRD_PARTY', $3, $4::uuid, '5a4d0000-0000-4000-8000-000000000001', '5a4d0000-0000-4000-8000-000000000002',
                  1, 1000000, 3000, 1300000, f.id, f.rate, CASE WHEN w.currency = 'USD' THEN 1300000 ELSE ceil(1300000 * f.rate) END
             FROM wallet w
             LEFT JOIN LATERAL (
               SELECT r.id, r.rate FROM fx_rate r WHERE r.quote_currency = w.currency AND r.effective_date <= current_date
                ORDER BY r.effective_date DESC LIMIT 1
             ) f ON true
            WHERE w.tenant_id = $1::uuid AND (w.currency = 'USD' OR f.id IS NOT NULL)`,
          [session.tenantId, key, SANDBOX_TASK_KEY, session.userId],
        )
        charge = await find()
        if (!charge) throw new AppError('precondition_failed', 'No exchange rate for the wallet currency')
        const amount = BigInt(charge.amount)
        if (before.sandboxMicros < amount) {
          throw new AppError('validation_failed', 'Not enough sandbox credit for a test charge')
        }
      }

      const wallet = await readWalletFinancialSnapshotInTx(tx, session.tenantId)
      return {
        sandbox: true,
        alreadyCharged,
        currency: wallet.currency,
        chargedMicros: charge.amount,
        availableMicros: String(wallet.availableMicros ?? 0n),
      }
    })
    if (receipt === 'unavailable') return paymentUnavailable()
    return jsonOk(receipt, receipt.alreadyCharged ? 200 : 201)
  } catch (error) {
    // The database refuses to go below zero or to touch paid balance
    if ((error as { code?: unknown } | null)?.code === '23514') return jsonFailure('validation_failed')
    return mapRouteError(error)
  }
}
