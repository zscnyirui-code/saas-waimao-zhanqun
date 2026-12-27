import { getDb } from '@/server/db'
import type { AdminSession } from '@/server/session'
import { readWalletFinancialSnapshotInTx, requireActiveWalletMemberRole } from '../../api/wallet/_shared'
import type { BillingAdjustmentEntryInput, UsageLineItemInput } from './wallet-billing-model'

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
      kind: 'USAGE' | 'ADJUSTMENT' | 'COMPENSATION'
      amount_micros: string
      occurred: string
      charge_kind: string | null
      task_key: string | null
      input_tokens: string | null
      output_tokens: string | null
      reason: string | null
    }>(
      `SELECT l.id, l.kind, l.amount_micros::text AS amount_micros,
              to_char(l.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS occurred,
              u.charge_kind, u.task_key, u.input_tokens::text AS input_tokens, u.output_tokens::text AS output_tokens, l.reason
         FROM wallet_ledger l
         LEFT JOIN LATERAL (SELECT min(x.charge_kind) AS charge_kind, min(x.task_key) AS task_key,
                                  sum(x.input_tokens) AS input_tokens, sum(x.output_tokens) AS output_tokens
                             FROM usage_charge x WHERE x.tenant_id = l.tenant_id AND (x.id = l.usage_charge_id OR x.hold_id = l.hold_id)) u ON true
        WHERE l.tenant_id = $1::uuid
          AND l.kind IN ('USAGE', 'ADJUSTMENT', 'COMPENSATION')
          AND l.reverses_entry_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM wallet_ledger r WHERE r.tenant_id = l.tenant_id AND r.reverses_entry_id = l.id)
          AND l.created_at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' - interval '2 months'
        ORDER BY l.seq DESC`,
      [session.tenantId],
    )

    const usageItems: UsageLineItemInput[] = []
    const adjustments: BillingAdjustmentEntryInput[] = []
    for (const row of res.rows) {
      const period = row.occurred.slice(0, 7)
      if (row.kind !== 'USAGE') {
        adjustments.push({ id: row.id, period, recordedAt: row.occurred, reason: row.reason ?? row.kind, deltaCents: -toCents(row.amount_micros) })
        continue
      }
      const sandbox = row.task_key === SANDBOX_TASK
      const tokens = Number(row.input_tokens ?? 0) + Number(row.output_tokens ?? 0)
      usageItems.push({
        id: row.id,
        period,
        occurredAt: row.occurred,
        category: row.charge_kind === 'MODEL' ? 'model' : 'pass_through',
        modelOrChannel: sandbox ? 'SANDBOX test charge (no real money)' : (row.task_key ?? row.kind),
        tokensCount: tokens > 0 ? tokens : null,
        unitRateNote: sandbox ? 'SANDBOX' : (row.charge_kind ?? ''),
        taskId: row.id,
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
    }
  })
}

/** The current UTC month and the two before it, newest first */
export function recentBillingPeriods(now = new Date()): string[] {
  return [0, 1, 2].map((back) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1)).toISOString().slice(0, 7))
}
