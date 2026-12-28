// A salesperson answers only what they have claimed. Owners and admins answer any inquiry.
import { AppError } from '@platform/core'
import type { Tx } from '@platform/db'

export const CLAIM_FIRST = 'claim_first'

export async function assertClaimed(tx: Tx, inquiryId: string): Promise<void> {
  const res = await tx.query(
    `SELECT 1 FROM membership m
       JOIN inquiry i ON i.tenant_id = m.tenant_id AND i.id = $1::uuid
      WHERE m.tenant_id = app_tenant_id() AND m.user_id = app_user_id() AND m.role = 'SALES' AND i.assignee_id IS DISTINCT FROM m.user_id`,
    [inquiryId],
  )
  if (res.rows.length) throw new AppError('forbidden', 'claim the inquiry first', { reason: CLAIM_FIRST })
}
