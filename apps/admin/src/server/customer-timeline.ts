// What is stored about one customer, newest first: inquiries, mail both ways, quotes and money.
import type { Db } from '@platform/db'
import { visibleInquirySql } from './own-inquiry-sql'

export const CUSTOMER_TIMELINE_LIMIT = 50

export type TimelineKind =
  | 'inquiry'
  | 'replySent'
  | 'replyQueued'
  | 'replyFailed'
  | 'replyReceived'
  | 'quoteSent'
  | 'quoteViewed'
  | 'quoteAccepted'
  | 'paymentReceived'
  | 'paymentReturned'

export interface TimelineEvent {
  readonly kind: TimelineKind
  readonly at: string
  /** an inquiry reference or a quote number; no free text, so nothing a read-only role may not see */
  readonly reference: string | null
  readonly href: string | null
  readonly amountMinor: string | null
  readonly currency: string | null
}

/** null when the member may not see this customer. Visibility is the inbox's: see own-inquiry-sql. */
export async function readCustomerTimeline(
  db: Db,
  session: { readonly tenantId: string; readonly userId: string },
  contactId: string,
): Promise<{ readonly events: readonly TimelineEvent[]; readonly more: boolean } | null> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    // the same customers the list shows this member
    const gate = await tx.query<{ own_only: boolean; quotes: boolean }>(
      `SELECT (m.role = 'SALES' AND t.sales_sees_own_inquiries_only) AS own_only,
              app_member_can(t.id, 'quote.create', 'read') AS quotes
         FROM membership m
         JOIN tenant t ON t.id = m.tenant_id
         JOIN contact c ON c.tenant_id = t.id AND c.id = $1::uuid
        WHERE m.tenant_id = app_tenant_id() AND m.user_id = app_user_id() AND m.status = 'ACTIVE'
          AND app_member_can(t.id, 'inquiry.view', 'read')
          AND (NOT (m.role = 'SALES' AND t.sales_sees_own_inquiries_only) OR c.created_by = m.user_id
               OR EXISTS (SELECT 1 FROM inquiry a WHERE a.tenant_id = t.id AND a.contact_id = c.id AND a.assignee_id = m.user_id))`,
      [contactId],
    )
    const member = gate.rows[0]
    if (!member) return null

    const { rows } = await tx.query<Omit<TimelineEvent, 'at'> & { at: Date | string }>(
      `WITH seen AS (
         SELECT i.id, i.tenant_id, i.receipt_ref, i.received_at FROM inquiry i
          WHERE i.tenant_id = app_tenant_id() AND i.contact_id = $1::uuid AND NOT i.is_test AND ${visibleInquirySql('i')}
       ), quotes AS (
         SELECT q.* FROM quote q
          WHERE q.tenant_id = app_tenant_id() AND $2::boolean AND q.status <> 'DRAFT'
            AND (q.inquiry_id IN (SELECT id FROM seen) OR (NOT $3::boolean AND q.contact_id = $1::uuid))
       ), events AS (
         SELECT 'inquiry' AS kind, s.received_at AS at, s.receipt_ref AS reference, '/inquiries/' || s.id AS href,
                NULL::text AS "amountMinor", NULL::text AS currency
           FROM seen s
         UNION ALL
         SELECT CASE WHEN o.status IN ('SENT', 'DELIVERED') THEN 'replySent' WHEN o.status = 'QUEUED' THEN 'replyQueued' ELSE 'replyFailed' END,
                coalesce(o.sent_at, o.created_at), s.receipt_ref, '/inquiries/' || s.id, NULL, NULL
           FROM outbound_message o JOIN seen s ON s.id = o.inquiry_id
          WHERE o.tenant_id = app_tenant_id() AND o.kind = 'REPLY'
         UNION ALL
         SELECT 'replyReceived', m.received_at, s.receipt_ref, '/inquiries/' || s.id, NULL, NULL
           FROM inbound_message m JOIN seen s ON s.id = m.inquiry_id
          WHERE m.tenant_id = app_tenant_id() AND NOT m.automatic
         UNION ALL
         SELECT e.kind, e.at, q.number, '/quotes', q.total_minor::text, q.currency
           FROM quotes q
          CROSS JOIN LATERAL (VALUES ('quoteSent', q.sent_at), ('quoteViewed', q.first_viewed_at), ('quoteAccepted', q.accepted_at)) e(kind, at)
          WHERE e.at IS NOT NULL
         UNION ALL
         SELECT 'paymentReceived', p.paid_at, q.number, '/quotes/payments/' || p.id, p.amount_minor::text, p.currency
           FROM payment_request p JOIN quotes q ON q.id = p.quote_id
          WHERE p.tenant_id = app_tenant_id() AND p.paid_at IS NOT NULL
         UNION ALL
         SELECT 'paymentReturned', b.created_at, q.number, '/quotes/payments/' || p.id, b.amount_minor::text, b.currency
           FROM bank_return b
           JOIN payment_request p ON p.tenant_id = b.tenant_id AND p.id = b.payment_request_id
           JOIN quotes q ON q.id = p.quote_id
          WHERE b.tenant_id = app_tenant_id()
         UNION ALL
         SELECT 'paymentReturned', f.succeeded_at, q.number, '/quotes/payments/' || p.id, f.amount_minor::text, f.currency
           FROM refund f
           JOIN payment_request p ON p.tenant_id = f.tenant_id AND p.id = f.payment_request_id
           JOIN quotes q ON q.id = p.quote_id
          WHERE f.tenant_id = app_tenant_id() AND f.status = 'SUCCEEDED'
       )
       SELECT kind, at, reference, href, "amountMinor", currency FROM events ORDER BY at DESC, kind LIMIT $4`,
      [contactId, member.quotes, member.own_only, CUSTOMER_TIMELINE_LIMIT + 1],
    )
    return {
      events: rows.slice(0, CUSTOMER_TIMELINE_LIMIT).map((row) => ({ ...row, at: new Date(row.at).toISOString() })),
      more: rows.length > CUSTOMER_TIMELINE_LIMIT,
    }
  })
}
