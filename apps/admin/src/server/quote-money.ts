// E1-07: a quote with a payment request that can still take money, or holds some, cannot get a new version. Money on any
// earlier version counts too. Callers hold the row lock on the quote, which creating a payment request takes as well.
import type { Queryable } from '@platform/db'
import { KEPT, SENT_BACK } from './order-tracking'

/** `versions(id)`: the quote $1 and every version it revises */
const VERSIONS = `WITH RECURSIVE versions AS (
   SELECT id, revises_quote_id FROM quote WHERE tenant_id = app_tenant_id() AND id = $1::uuid
   UNION SELECT q.id, q.revises_quote_id FROM quote q JOIN versions v ON q.id = v.revises_quote_id WHERE q.tenant_id = app_tenant_id())`

/**
 * Closes requests past their expiry that are still stored as PENDING, so money arriving late cannot be booked on a
 * replaced version. A bank transfer stays payable past its date (the buyer's page says so), so it is left open: the
 * seller cancels it first, which tells the buyer. Run before quoteHasOpenPayment: it waits for a reconciliation holding one of these rows, and the
 * check then sees what that booked.
 */
export async function expireLapsedRequests(tx: Queryable, quoteId: string): Promise<void> {
  await tx.query(
    `${VERSIONS}
     UPDATE payment_request SET status = 'EXPIRED'
      WHERE tenant_id = app_tenant_id() AND quote_id IN (SELECT id FROM versions) AND status = 'PENDING' AND method <> 'BANK_TRANSFER' AND expires_at <= now()`,
    [quoteId],
  )
}

export async function quoteHasOpenPayment(tx: Queryable, quoteId: string): Promise<boolean> {
  const res = await tx.query<{ open: boolean }>(
    `${VERSIONS}
     SELECT EXISTS (SELECT 1 FROM payment_request pr
       WHERE pr.tenant_id = app_tenant_id() AND pr.quote_id IN (SELECT id FROM versions) AND (
         pr.status IN ('PROCESSING', 'DISPUTED')
         OR (pr.status = 'PENDING' AND (pr.method = 'BANK_TRANSFER' OR pr.expires_at > now()))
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
