import { getDb } from '@/server/db'
import type { AdminSession } from '@/server/session'
import { readWalletFinancialSnapshotInTx, requireActiveWalletMemberRole, toShortWalletCode } from '../../api/wallet/_shared'
import type { BalanceMovement, BillingAdjustmentEntryInput, UsageLineItemInput } from './wallet-billing-model'

const SANDBOX_TASK = 'sandbox.test_charge'
// Hundredths of the wallet currency, with their fraction: rows are added exactly and rounded nowhere
const toCents = (micros: string | bigint): number => Number(micros) / 10_000

export async function readBillingLedger(session: AdminSession) {
  const db = await getDb()
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await requireActiveWalletMemberRole(tx, session)
    const snapshot = await readWalletFinancialSnapshotInTx(tx, session.tenantId)
    const res = await tx.query<{
      id: string
      kind: 'USAGE' | 'ADJUSTMENT' | 'COMPENSATION' | 'REFUND'
      amount_micros: string
      occurred: string
      charge_id: string | null
      run_id: string | null
      charge_kind: string | null
      task_key: string | null
      input_tokens: string | null
      cached_tokens: string | null
      output_tokens: string | null
      reason: string | null
    }>(
      // one row per charge: a settled hold may hold several, each with its own reference and amount. A reversal or refund is
      // a line of its own in the month it was made, and what it takes back keeps its line: together they make the balance
      `SELECT l.id, l.kind, coalesce(-u.amount_micros, l.amount_micros)::text AS amount_micros,
              to_char(l.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS occurred,
              u.id::text AS charge_id, u.run_id::text AS run_id, u.charge_kind, u.task_key,
              u.input_tokens::text AS input_tokens, u.cached_tokens::text AS cached_tokens, u.output_tokens::text AS output_tokens, l.reason
         FROM wallet_ledger l
         LEFT JOIN usage_charge u ON u.tenant_id = l.tenant_id AND l.kind = 'USAGE' AND (u.id = l.usage_charge_id OR u.hold_id = l.hold_id)
        WHERE l.tenant_id = $1::uuid
          AND l.kind IN ('USAGE', 'ADJUSTMENT', 'COMPENSATION', 'REFUND')
          AND l.created_at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' - interval '2 months'
        ORDER BY l.seq DESC, u.occurred_at DESC, u.id`,
      [session.tenantId],
    )
    // Every entry, per month of its time, the same rule as the lines: what the balance did, so that a statement ties to
    // it. A month opens with all that came before it, whatever order the entries were numbered in
    const moved = await tx.query<{ period: string; opening: string; topups: string; sandbox: string; other: string; closing: string }>(
      `WITH monthly AS (
         SELECT to_char(l.created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS period,
                coalesce(sum(l.amount_micros) FILTER (WHERE l.kind = 'TOPUP'), 0) AS topups,
                coalesce(sum(l.amount_micros) FILTER (
                  WHERE l.kind = 'TOPUP' AND t.provider IN ('sandbox', 'airwallex_sandbox')), 0) AS sandbox,
                coalesce(sum(l.amount_micros) FILTER (WHERE l.kind <> 'TOPUP'), 0) AS other
           FROM wallet_ledger l LEFT JOIN topup t ON t.tenant_id = l.tenant_id AND t.id = l.topup_id
          WHERE l.tenant_id = $1::uuid
          GROUP BY 1)
       SELECT period,
              (sum(topups + other) OVER w - topups - other)::text AS opening,
              topups::text AS topups, sandbox::text AS sandbox, other::text AS other,
              (sum(topups + other) OVER w)::text AS closing
         FROM monthly WINDOW w AS (ORDER BY period) ORDER BY period`,
      [session.tenantId],
    )
    const movements: BalanceMovement[] = moved.rows.map((r) => ({
      period: r.period,
      openingCents: toCents(r.opening),
      topupCents: toCents(r.topups),
      sandboxTopupCents: toCents(r.sandbox),
      otherCents: toCents(r.other),
      closingCents: toCents(r.closing),
    }))

    const usageItems: UsageLineItemInput[] = []
    const adjustments: BillingAdjustmentEntryInput[] = []
    for (const row of res.rows) {
      const period = row.occurred.slice(0, 7)
      if (row.kind !== 'USAGE') {
        adjustments.push({
          id: row.id,
          period,
          recordedAt: row.occurred,
          reason: row.reason ?? (row.kind === 'REFUND' ? 'Refund / 退款' : row.kind),
          deltaCents: -toCents(row.amount_micros),
        })
        continue
      }
      const sandbox = row.task_key === SANDBOX_TASK
      // input_tokens holds the fresh ones only
      const tokens = Number(row.input_tokens ?? 0) + Number(row.cached_tokens ?? 0) + Number(row.output_tokens ?? 0)
      // the reference the usage ledger and a dispute use for the same charge
      const reference = row.charge_id ? toShortWalletCode(row.charge_id, 'USG') : row.id
      usageItems.push({
        id: reference,
        period,
        occurredAt: row.occurred,
        category: row.charge_kind === 'MODEL' ? 'model' : 'pass_through',
        modelOrChannel: sandbox ? 'SANDBOX test charge (no real money)' : (row.task_key ?? row.kind),
        tokensCount: tokens > 0 ? tokens : null,
        unitRateNote: sandbox ? 'SANDBOX' : (row.charge_kind ?? ''),
        taskId: row.charge_id ? toShortWalletCode(row.run_id ?? row.charge_id, 'TSK') : row.id,
        amountCents: Math.round(-toCents(row.amount_micros)),
        // the billing view shows and adds this one: rows are rounded nowhere
        ...(Number.isInteger(toCents(row.amount_micros)) ? {} : { exactCents: -toCents(row.amount_micros) }),
      })
    }

    const profile = (
      await tx.query<{ legal_name: string; tax_id: string; registered_address: string; billing_email: string }>(
        'SELECT legal_name, tax_id, registered_address, billing_email FROM invoice_profile WHERE tenant_id = $1::uuid LIMIT 1',
        [session.tenantId],
      )
    ).rows[0]

    return {
      taxProfile: profile
        ? { legalTitle: profile.legal_name, taxId: profile.tax_id, billingEmail: profile.billing_email, addressPhone: profile.registered_address }
        : null,
      currency: snapshot.currency,
      balanceCents: snapshot.walletOpened ? toCents(snapshot.availableMicros ?? 0n) : null,
      sandboxCents: toCents(snapshot.sandboxMicros ?? 0n),
      usageItems,
      adjustments,
      movements,
    }
  })
}

/** The current UTC month and the two before it, newest first */
export function recentBillingPeriods(now = new Date()): string[] {
  return [0, 1, 2].map((back) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1)).toISOString().slice(0, 7))
}
