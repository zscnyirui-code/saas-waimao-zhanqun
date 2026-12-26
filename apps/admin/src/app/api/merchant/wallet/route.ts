// Wallet figures for /wallet/usage-ledger, read from the same wallet snapshot and ledger as the wallet home page.
import { z } from 'zod'
import {
  canDisputeCharge,
  canWriteWalletFinance,
  microsPerMinorUnit,
  readWalletFinancialSnapshotInTx,
  requireActiveWalletMemberRole,
  toBigIntSafe,
  toShortWalletCode,
} from '@/app/api/wallet/_shared'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

const ADJUSTMENTS_PAGE_SIZE = 50
const querySchema = z.strictObject({ adjustmentsPage: z.coerce.number().int().min(1).max(100_000).default(1) })

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const parsed = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams))
    if (!parsed.success) return jsonFailure('invalid_input')
    const { adjustmentsPage } = parsed.data

    const db = await getDb()
    const payload = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const role = await requireActiveWalletMemberRole(tx, session)
      const wallet = await readWalletFinancialSnapshotInTx(tx, session.tenantId)
      const perMinor = microsPerMinorUnit(wallet.currency)
      const cap = await tx.query<{ limit_micros: string }>(
        "SELECT limit_micros::text AS limit_micros FROM budget WHERE tenant_id = $1::uuid AND scope = 'TOTAL' AND period = 'MONTHLY' LIMIT 1",
        [session.tenantId],
      )
      const adjustmentTotal = await tx.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM wallet_ledger WHERE tenant_id = $1::uuid AND kind IN ('ADJUSTMENT', 'COMPENSATION')",
        [session.tenantId],
      )
      const adjustments = await tx.query<{ id: string; at: string; amount: string; reason: string | null }>(
        `SELECT l.id::text AS id, to_char(l.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI "UTC"') AS at, l.amount_micros::text AS amount,
                COALESCE(l.reason, g.reason) AS reason
           FROM wallet_ledger l
           LEFT JOIN credit_grant g ON g.tenant_id = l.tenant_id AND g.id = l.credit_grant_id
          WHERE l.tenant_id = $1::uuid AND l.kind IN ('ADJUSTMENT', 'COMPENSATION')
          ORDER BY l.seq DESC LIMIT $2 OFFSET $3`,
        [session.tenantId, ADJUSTMENTS_PAGE_SIZE, (adjustmentsPage - 1) * ADJUSTMENTS_PAGE_SIZE],
      )
      const limit = cap.rows[0]?.limit_micros
      return {
        connected: true,
        // 没有钱包就没有结算币种；页面不显示金额
        walletOpened: wallet.walletOpened,
        canWrite: canWriteWalletFinance(role),
         canDispute: canDisputeCharge(role),
        pspConfigured: false, // no payment company is connected yet
        currency: wallet.walletOpened ? wallet.currency : null,
        availableBalanceMicros: String(wallet.availableMicros ?? 0n),
        monthlyUsageMicros: String(wallet.monthlySpendMicros ?? 0n),
        monthlyBudgetCapMicros: limit ?? null,
        availableBalanceMinor: String((wallet.availableMicros ?? 0n) / perMinor),
        monthlyUsageMinor: String((wallet.monthlySpendMicros ?? 0n) / perMinor),
        monthlyBudgetCapMinor: limit === undefined ? null : String(toBigIntSafe(limit) / perMinor),
        adjustmentsPage,
        adjustmentsTotalPages: Math.max(1, Math.ceil((adjustmentTotal.rows[0]?.n ?? 0) / ADJUSTMENTS_PAGE_SIZE)),
        adjustments: adjustments.rows.map((row) => {
          const micros = toBigIntSafe(row.amount)
          return {
            id: toShortWalletCode(row.id, 'ADJ'),
            recordedAt: row.at,
            direction: micros < 0n ? 'DEBIT' : 'CREDIT',
            deltaMicros: String(micros < 0n ? -micros : micros),
            deltaMinor: String((micros < 0n ? -micros : micros) / perMinor),
            reason: row.reason ?? '',
          }
        }),
      }
    })
    return jsonOk(payload)
  } catch (error) {
    return mapRouteError(error)
  }
}
