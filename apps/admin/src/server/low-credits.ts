// Whether the workspace's credits are used up, or at the low-balance line the merchant set.

import type { Tx } from '@platform/db'

export async function readLowCredits(tx: Tx, tenantId: string): Promise<'empty' | 'low' | null> {
  const res = await tx.query<{ state: 'empty' | 'low' | null }>(
    `SELECT CASE WHEN b.available_micros <= 0 THEN 'empty'
                 WHEN w.low_balance_threshold_micros > 0 AND b.available_micros <= w.low_balance_threshold_micros THEN 'low' END AS state
       FROM wallet w JOIN balance_gate b ON b.tenant_id = w.tenant_id
      WHERE w.tenant_id = $1::uuid`,
    [tenantId],
  )
  return res.rows[0]?.state ?? null
}
