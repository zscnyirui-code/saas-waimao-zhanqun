import type { Tx } from '../../../../packages/db/src/client.ts'

export interface OpsTenantWallet {
  readonly currency: string
  /** Hundredths of the currency unit, as a string so large balances stay exact */
  readonly balanceMinor: string
}

/** Current wallet balance of each listed tenant that has a wallet; needs a platform transaction */
export async function loadOpsTenantWallets(tx: Tx, tenantIds: readonly string[]): Promise<ReadonlyMap<string, OpsTenantWallet>> {
  const res = await tx.query<{ tenant_id: string; currency: string; balance_minor: string }>(
    `SELECT w.tenant_id, w.currency, (coalesce(g.balance_micros, 0) / 10000)::text AS balance_minor
       FROM wallet w LEFT JOIN balance_gate g ON g.tenant_id = w.tenant_id
      WHERE w.tenant_id = ANY($1::uuid[])`,
    [tenantIds],
  )
  return new Map(res.rows.map((r) => [r.tenant_id, { currency: r.currency, balanceMinor: r.balance_minor }]))
}
