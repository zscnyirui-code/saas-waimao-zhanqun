// Real wallet figures for the wallet home page: balance, spend this month and the latest ledger entries of the workspace.

import { readWalletFinancialSnapshotInTx, requireActiveWalletMemberRole, toIsoString } from '@/app/api/wallet/_shared'
import type { WalletOverview } from '@/components/desktop/ops-wallet-workbench'
import { hasConfiguredDatabaseUrl } from '@/server/api-http'
import { getDb } from '@/server/db'
import { paymentSandboxAllowed, SANDBOX_PROVIDER, SANDBOX_TASK_KEY } from '@/server/payment-sandbox'
import type { AdminSession } from '@/server/session'

export async function loadPaymentSandbox(session: AdminSession): Promise<boolean> {
  if (!hasConfiguredDatabaseUrl()) return false
  const db = await getDb()
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) => paymentSandboxAllowed(tx, session.tenantId))
}

export async function loadWalletOverview(session: AdminSession): Promise<WalletOverview | null> {
  if (!hasConfiguredDatabaseUrl()) return null
  const db = await getDb()
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await requireActiveWalletMemberRole(tx, session)
    const wallet = await readWalletFinancialSnapshotInTx(tx, session.tenantId)
    if (!wallet.currency) return null
    const rows = await tx.query<{
      id: string
      created_at: Date | string
      kind: string
      amount: string
      balance: string
      task_key: string | null
      provider: string | null
    }>(
      `SELECT l.id::text AS id, l.created_at, l.kind, l.amount_micros::text AS amount, l.balance_after_micros::text AS balance, u.task_key, t.provider
         FROM wallet_ledger l
         LEFT JOIN usage_charge u ON u.tenant_id = l.tenant_id AND u.id = l.usage_charge_id
         LEFT JOIN topup t ON t.tenant_id = l.tenant_id AND t.id = l.topup_id
        WHERE l.tenant_id = $1::uuid ORDER BY l.seq DESC LIMIT 50`,
      [session.tenantId],
    )
    return {
      currency: wallet.currency,
      availableMicros: String(wallet.availableMicros ?? 0n),
      spentMicros: String(wallet.monthlySpendMicros ?? 0n),
      entries: rows.rows.map((r) => ({
        id: r.id,
        at: toIsoString(r.created_at),
        kind: r.kind,
        amountMicros: r.amount,
        balanceMicros: r.balance,
        taskKey: r.task_key,
        sandbox: r.provider === SANDBOX_PROVIDER || r.task_key === SANDBOX_TASK_KEY,
      })),
    }
  })
}
