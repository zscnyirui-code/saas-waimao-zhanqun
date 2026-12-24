// Charges already deducted from this workspace's wallet, newest first, one page at a time.
import { z } from 'zod'
import { microsPerMinorUnit, requireActiveWalletMemberRole, toBigIntSafe, toShortWalletCode } from '@/app/api/wallet/_shared'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { SANDBOX_TASK_KEY } from '@/server/payment-sandbox'

export const dynamic = 'force-dynamic'

const querySchema = z.strictObject({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
})

interface UsageRow {
  id: string
  at: string
  task_key: string
  run_id: string | null
  currency: string
  input_tokens: string
  output_tokens: string
  quantity: string
  price_micros: string
  amount: string
  balance: string
  model: string | null
  input_price: string | null
  output_price: string | null
  status: 'SETTLED' | 'DISPUTED' | 'ADJUSTED'
}

/** Prices are in US dollars, up to 6 decimals */
function usd(micros: bigint): string {
  const fraction = String(micros % 1_000_000n)
    .padStart(6, '0')
    .replace(/0{1,4}$/, '')
  return `USD ${micros / 1_000_000n}.${fraction}`
}

function unitPrice(row: UsageRow): string {
  if (row.input_price !== null && row.output_price !== null) {
    return `${usd(toBigIntSafe(row.input_price))} / 1M input · ${usd(toBigIntSafe(row.output_price))} / 1M output`
  }
  const quantity = toBigIntSafe(row.quantity)
  return quantity > 0n ? `${usd(toBigIntSafe(row.price_micros) / quantity)} × ${quantity}` : ''
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const parsed = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams))
    if (!parsed.success) return jsonFailure('invalid_input')
    const { page, pageSize } = parsed.data

    const db = await getDb()
    const payload = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session)
      // A charge under a hold is deducted when the hold settles, so its ledger entry hangs on the hold
      const from = `FROM usage_charge u
           JOIN wallet_ledger l ON l.tenant_id = u.tenant_id AND l.kind = 'USAGE' AND (l.usage_charge_id = u.id OR l.hold_id = u.hold_id)
          WHERE u.tenant_id = $1::uuid`
      const total = await tx.query<{ n: number }>(`SELECT count(*)::int AS n ${from}`, [session.tenantId])
      const rows = await tx.query<UsageRow>(
        `SELECT c.*, p.model, p.input_price_per_mtok_micros::text AS input_price, p.output_price_per_mtok_micros::text AS output_price,
                CASE WHEN EXISTS (SELECT 1 FROM wallet_ledger r WHERE r.tenant_id = $1::uuid AND r.reverses_entry_id = c.entry_id) THEN 'ADJUSTED'
                     WHEN EXISTS (SELECT 1 FROM ticket t WHERE t.tenant_id = $1::uuid AND t.category = 'BILLING_DISPUTE'
                                     AND t.context->>'usageChargeId' = c.id) THEN 'DISPUTED'
                     ELSE 'SETTLED' END AS status
           FROM (SELECT u.id::text AS id, to_char(u.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI "UTC"') AS at, u.task_key, u.run_id::text AS run_id,
                        u.currency, u.input_tokens::text AS input_tokens, u.output_tokens::text AS output_tokens, u.quantity::text AS quantity,
                        u.price_micros::text AS price_micros, u.amount_micros::text AS amount, l.balance_after_micros::text AS balance,
                        l.id AS entry_id, l.seq, u.occurred_at, u.price_item_id
                   ${from}
                  ORDER BY l.seq DESC, u.occurred_at DESC, u.id LIMIT $2 OFFSET $3) c
           LEFT JOIN price_item p ON p.id = c.price_item_id
          ORDER BY c.seq DESC, c.occurred_at DESC, c.id`,
        [session.tenantId, pageSize, (page - 1) * pageSize],
      )
      return {
        connected: true,
        page,
        pageSize,
        totalItems: total.rows[0]?.n ?? 0,
        items: rows.rows.map((row) => {
          const perMinor = microsPerMinorUnit(row.currency)
          return {
            id: toShortWalletCode(row.id, 'USG'),
            occurredAt: row.at,
            summary: row.task_key === SANDBOX_TASK_KEY ? 'SANDBOX test charge, no real money spent' : row.task_key,
            modelName: row.model ?? '',
            inputTokens: Number(row.input_tokens),
            outputTokens: Number(row.output_tokens),
            unitPriceLabel: unitPrice(row),
            currency: row.currency,
            // Keep exact settled ledger units; minor fields remain for older clients only.
            deductedMicros: row.amount,
            balanceAfterMicros: row.balance,
            deductedMinor: String(toBigIntSafe(row.amount) / perMinor),
            balanceAfterMinor: String(toBigIntSafe(row.balance) / perMinor),
            taskId: toShortWalletCode(row.run_id ?? row.id, 'TSK'),
            status: row.status,
          }
        }),
      }
    })
    return jsonOk(payload)
  } catch (error) {
    return mapRouteError(error)
  }
}
