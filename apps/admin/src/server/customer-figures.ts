// What each customer's quotes came to: confirmed money kept, per currency, and how many quote numbers were accepted.
import type { Db } from '@platform/db'
import { KEPT } from './order-tracking'
import { visibleInquirySql } from './own-inquiry-sql'

export interface CustomerFigures {
  /** confirmed payments net of money sent back; currencies are never added together */
  readonly received: readonly { readonly currency: string; readonly amountMinor: string }[]
  readonly acceptance: { readonly accepted: number; readonly sent: number }
}

/** By contact id. Empty when the member may not read quotes; quotes are matched to customers as the timeline does. */
export async function readCustomerFigures(
  db: Db,
  session: { readonly tenantId: string; readonly userId: string },
): Promise<ReadonlyMap<string, CustomerFigures>> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const member = (
      await tx.query<{ own_only: boolean }>(
        `SELECT (m.role = 'SALES' AND t.sales_sees_own_inquiries_only) AS own_only
           FROM membership m JOIN tenant t ON t.id = m.tenant_id
          WHERE m.tenant_id = app_tenant_id() AND m.user_id = app_user_id() AND m.status = 'ACTIVE'
            AND app_member_can(t.id, 'inquiry.view', 'read') AND app_member_can(t.id, 'quote.create', 'read')`,
      )
    ).rows[0]
    if (!member) return new Map()

    const { rows } = await tx.query<{ contact_id: string; sent: number; accepted: number; received: CustomerFigures['received'] }>(
      `WITH theirs AS (
         SELECT i.contact_id, q.id AS quote_id, q.tenant_id, q.kind, q.number, q.accepted_at
           FROM quote q JOIN inquiry i ON i.tenant_id = q.tenant_id AND i.id = q.inquiry_id
          WHERE q.tenant_id = app_tenant_id() AND q.status <> 'DRAFT' AND i.contact_id IS NOT NULL AND NOT i.is_test AND ${visibleInquirySql('i')}
         UNION
         SELECT q.contact_id, q.id, q.tenant_id, q.kind, q.number, q.accepted_at
           FROM quote q
          WHERE q.tenant_id = app_tenant_id() AND q.status <> 'DRAFT' AND q.contact_id IS NOT NULL AND NOT $1::boolean
       ), counts AS (
         -- versions of one number are one quote
         SELECT contact_id, count(DISTINCT (kind, number))::int AS sent,
                count(DISTINCT (kind, number)) FILTER (WHERE accepted_at IS NOT NULL)::int AS accepted
           FROM theirs GROUP BY contact_id
       ), money AS (
         SELECT x.contact_id, pr.currency, sum(${KEPT})::text AS amount
           FROM theirs x
           JOIN payment_request pr ON pr.tenant_id = x.tenant_id AND pr.quote_id = x.quote_id
          WHERE pr.status = 'SUCCEEDED' AND pr.livemode IS DISTINCT FROM false
          GROUP BY x.contact_id, pr.currency HAVING sum(${KEPT}) > 0
       )
       SELECT c.contact_id, c.sent, c.accepted,
              coalesce((SELECT json_agg(json_build_object('currency', m.currency, 'amountMinor', m.amount) ORDER BY m.currency)
                          FROM money m WHERE m.contact_id = c.contact_id), '[]') AS received
         FROM counts c`,
      [member.own_only],
    )
    return new Map(rows.map((r) => [r.contact_id, { received: r.received, acceptance: { accepted: r.accepted, sent: r.sent } }]))
  })
}
