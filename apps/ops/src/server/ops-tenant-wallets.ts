import type { Tx } from '../../../../packages/db/src/client.ts'

export interface OpsTenantWallet {
  readonly currency: string
  /** Hundredths of the currency unit, as a string so large balances stay exact */
  readonly balanceMinor: string
  /** Present when the balance has a part below a hundredth, which `balanceMinor` cuts off */
  readonly balanceMicros?: string
}

/** Current wallet balance of each listed tenant that has a wallet; needs a platform transaction */
export async function loadOpsTenantWallets(tx: Tx, tenantIds: readonly string[]): Promise<ReadonlyMap<string, OpsTenantWallet>> {
  const res = await tx.query<{ tenant_id: string; currency: string; balance_minor: string; fine: string | null }>(
    `SELECT w.tenant_id, w.currency, (coalesce(g.balance_micros, 0) / 10000)::text AS balance_minor,
            CASE WHEN coalesce(g.balance_micros, 0) % 10000 <> 0 THEN g.balance_micros::text END AS fine
       FROM wallet w LEFT JOIN balance_gate g ON g.tenant_id = w.tenant_id
      WHERE w.tenant_id = ANY($1::uuid[])`,
    [tenantIds],
  )
  return new Map(res.rows.map((r) => [r.tenant_id, { currency: r.currency, balanceMinor: r.balance_minor, ...(r.fine ? { balanceMicros: r.fine } : {}) }]))
}

/** The bank transfer code each listed tenant sees on its own transfer page; needs a platform transaction */
export async function loadOpsTenantRemittanceCodes(tx: Tx, tenantIds: readonly string[]): Promise<Record<string, string>> {
  const res = await tx.query<{ tenant_id: string; remittance_code: string }>(
    'SELECT tenant_id, remittance_code FROM wallet WHERE tenant_id = ANY($1::uuid[])',
    [tenantIds],
  )
  return Object.fromEntries(res.rows.map((r) => [r.tenant_id, r.remittance_code]))
}
