// E1-07: a quote with a payment request that can still take money, or holds some, cannot get a new version. Callers
// hold the row lock on the quote, which creating a payment request takes as well.
import type { Queryable } from '@platform/db'
import { KEPT, SENT_BACK } from './order-tracking'

export async function quoteHasOpenPayment(tx: Queryable, quoteId: string): Promise<boolean> {
  const res = await tx.query<{ open: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM payment_request pr
       WHERE pr.tenant_id = app_tenant_id() AND pr.quote_id = $1::uuid AND (
         pr.status IN ('PROCESSING', 'DISPUTED')
         OR (pr.status = 'PENDING' AND pr.expires_at > now())
         OR (pr.status = 'SUCCEEDED' AND pr.livemode IS DISTINCT FROM false AND ${KEPT} > 0)
         -- part of the amount arrived on a request that is not settled
         OR (pr.status <> 'SUCCEEDED' AND pr.status <> 'REFUNDED' AND
             (SELECT coalesce(sum(c.amount_minor), 0) FROM bank_transfer_claim c
               WHERE c.tenant_id = pr.tenant_id AND c.payment_request_id = pr.id AND c.status = 'ACCEPTED') > ${SENT_BACK})
         OR EXISTS (SELECT 1 FROM bank_transfer_claim c
               WHERE c.tenant_id = pr.tenant_id AND c.payment_request_id = pr.id AND c.status = 'SUBMITTED'))) AS open`,
    [quoteId],
  )
  return res.rows[0]?.open === true
}
