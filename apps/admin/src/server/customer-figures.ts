// What each customer's quotes came to: confirmed money kept, per currency, and how many quote numbers were accepted.
import type { Db } from '@platform/db'
import { KEPT } from './order-tracking'

export interface CustomerFigures {
  /** confirmed payments net of money sent back; currencies are never added together */
  readonly received: readonly { readonly currency: string; readonly amountMinor: string }[]
  readonly acceptance: { readonly accepted: number; readonly sent: number }
}

/** By contact id. Empty when the member may not read quotes; each quote belongs to one customer, as in the timeline. */
export async function readCustomerFigures(
  db: Db,
  session: { readonly tenantId: string; readonly userId: string },
): Promise<ReadonlyMap<string, CustomerFigures>> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const allowed = (
      await tx.query<{ ok: boolean }>(
        `SELECT app_member_can(app_tenant_id(), 'inquiry.view', 'read') AND app_member_can(app_tenant_id(), 'quote.create', 'read') AS ok`,
      )
    ).rows[0]?.ok
    if (!allowed) return new Map()

    // What a sales member limited to their own work may read is the row level security's call, on quotes and payments alike
    const { rows } = await tx.query<{ contact_id: string; sent: number; accepted: number; received: CustomerFigures['received'] }>(
      `WITH theirs AS MATERIALIZED (
         -- one quote, one customer: the quote's own contact, else its inquiry's
         SELECT coalesce(q.contact_id, i.contact_id) AS contact_id, q.id AS quote_id, q.tenant_id, q.kind, q.number, q.accepted_at
           FROM quote q LEFT JOIN inquiry i ON i.tenant_id = q.tenant_id AND i.id = q.inquiry_id
          WHERE q.tenant_id = app_tenant_id() AND q.status <> 'DRAFT' AND i.is_test IS NOT TRUE
            AND coalesce(q.contact_id, i.contact_id) IS NOT NULL
       ), counts AS (
         -- versions of one number are one quote
         SELECT contact_id, count(DISTINCT (kind, number))::int AS sent,
                count(DISTINCT (kind, number)) FILTER (WHERE accepted_at IS NOT NULL)::int AS accepted
           FROM theirs GROUP BY contact_id
       ), money AS MATERIALIZED (
         SELECT x.contact_id, pr.currency, sum(${KEPT})::text AS amount
           FROM theirs x
           JOIN payment_request pr ON pr.tenant_id = x.tenant_id AND pr.quote_id = x.quote_id
          WHERE pr.status = 'SUCCEEDED' AND pr.livemode IS DISTINCT FROM false
          GROUP BY x.contact_id, pr.currency HAVING sum(${KEPT}) > 0
       ), listed AS (
         SELECT contact_id, json_agg(json_build_object('currency', currency, 'amountMinor', amount) ORDER BY currency) AS received
           FROM money GROUP BY contact_id
       )
       SELECT c.contact_id, c.sent, c.accepted, coalesce(l.received, '[]') AS received
         FROM counts c LEFT JOIN listed l USING (contact_id)`,
    )
    return new Map(rows.map((r) => [r.contact_id, { received: r.received, acceptance: { accepted: r.accepted, sent: r.sent } }]))
  })
}

/** Mail domains of the workspace's own members: a buyer record there says nothing about which company it is. */
export async function readOwnMailDomains(db: Db, session: { readonly tenantId: string; readonly userId: string }): Promise<ReadonlySet<string>> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { rows } = await tx.query<{ domain: string }>(
      `SELECT DISTINCT split_part(lower(u.email::text), '@', 2) AS domain
         FROM membership m JOIN user_account u ON u.id = m.user_id
        WHERE m.tenant_id = app_tenant_id() AND m.status = 'ACTIVE'`,
    )
    return new Set(rows.map((r) => r.domain))
  })
}
