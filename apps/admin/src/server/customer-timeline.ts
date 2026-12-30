// What is stored about one customer, newest first: inquiries, mail both ways, quotes with the buyer's messages, and money.
import type { Db } from '@platform/db'
import { redactEmailsInText } from './merchant-inquiry-patch-events'
import { visibleInquirySql } from './own-inquiry-sql'

export const CUSTOMER_TIMELINE_LIMIT = 50

export type TimelineKind =
  | 'inquiry'
  | 'inquiryLost'
  | 'replySent'
  | 'replyQueued'
  | 'replyFailed'
  | 'replyReceived'
  | 'quoteSent'
  | 'quoteViewed'
  | 'quoteAccepted'
  | 'quoteMessage'
  | 'quoteWithdrawn'
  | 'quoteExpired'
  | 'paymentReceived'
  | 'paymentReturned'

export interface TimelineEvent {
  readonly kind: TimelineKind
  readonly at: string
  /** an inquiry reference or a quote number */
  readonly reference: string | null
  readonly href: string | null
  readonly amountMinor: string | null
  readonly currency: string | null
  /** what the buyer typed on a quote (needs quote read, as that page does), or why the team marked an inquiry lost */
  readonly text: string | null
  /** money through a provider's test mode: none really moved */
  readonly test: boolean
}

/** null when the member may not see this customer. Visibility is the inbox's: see own-inquiry-sql. */
export async function readCustomerTimeline(
  db: Db,
  session: { readonly tenantId: string; readonly userId: string },
  contactId: string,
): Promise<{ readonly events: readonly TimelineEvent[]; readonly more: boolean } | null> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    // the same customers the list shows this member
    const gate = await tx.query<{ quotes: boolean; redacted: boolean }>(
      `SELECT m.role = 'VIEWER' AS redacted,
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
            -- one quote, one customer: its own contact, else its inquiry's. Who may read it is the row level security's call.
            AND coalesce(q.contact_id, (SELECT i.contact_id FROM inquiry i
                                         WHERE i.tenant_id = q.tenant_id AND i.id = q.inquiry_id AND NOT i.is_test)) = $1::uuid
       ), events AS (
         SELECT 'inquiry' AS kind, s.received_at AS at, s.receipt_ref AS reference, '/inquiries/' || s.id AS href,
                NULL::text AS "amountMinor", NULL::text AS currency, NULL::text AS text, false AS test
           FROM seen s
         UNION ALL
         -- the reason typed with "Mark lost" is the note saved in the same transaction
         SELECT 'inquiryLost', e.created_at, s.receipt_ref, '/inquiries/' || s.id, NULL, NULL,
                (SELECT n.payload->>'body' FROM inquiry_event n
                  WHERE n.tenant_id = e.tenant_id AND n.inquiry_id = e.inquiry_id AND n.type = 'NOTE' AND n.created_at = e.created_at
                  LIMIT 1), false
           FROM inquiry_event e JOIN seen s ON s.id = e.inquiry_id
          WHERE e.tenant_id = app_tenant_id() AND e.type = 'STATUS_CHANGE' AND e.payload->>'to' = 'LOST'
         UNION ALL
         SELECT CASE WHEN o.status IN ('SENT', 'DELIVERED') THEN 'replySent' WHEN o.status = 'QUEUED' THEN 'replyQueued' ELSE 'replyFailed' END,
                coalesce(o.sent_at, o.created_at), s.receipt_ref, '/inquiries/' || s.id, NULL, NULL, NULL, false
           FROM outbound_message o JOIN seen s ON s.id = o.inquiry_id
          WHERE o.tenant_id = app_tenant_id() AND o.kind = 'REPLY'
         UNION ALL
         SELECT 'replyReceived', m.received_at, s.receipt_ref, '/inquiries/' || s.id, NULL, NULL, NULL, false
           FROM inbound_message m JOIN seen s ON s.id = m.inquiry_id
          WHERE m.tenant_id = app_tenant_id() AND NOT m.automatic
         UNION ALL
         SELECT e.kind, e.at, q.number, '/quotes', q.total_minor::text, q.currency, NULL, false
           FROM quotes q
          CROSS JOIN LATERAL (VALUES ('quoteSent', q.sent_at), ('quoteViewed', q.first_viewed_at), ('quoteAccepted', q.accepted_at)) e(kind, at)
          WHERE e.at IS NOT NULL
         UNION ALL
         -- the system's note on acceptance carries accepted_at and is already the accepted entry
         SELECT 'quoteMessage', m.created_at, q.number, '/quotes/editor/' || q.id, NULL, NULL, m.body, false
           FROM quote_comment m JOIN quotes q ON q.id = m.quote_id
          WHERE m.tenant_id = app_tenant_id() AND m.created_at IS DISTINCT FROM q.accepted_at
         UNION ALL
         SELECT 'quoteWithdrawn', a.created_at, q.number, '/quotes', q.total_minor::text, q.currency, NULL, false
           FROM audit_log a JOIN quotes q ON q.id = a.target_id
          WHERE a.tenant_id = app_tenant_id() AND a.action = 'quote.withdraw'
         UNION ALL
         -- a withdrawn link did not expire, and a version replaced by a later one is not an expiry the buyer saw
         SELECT 'quoteExpired', q.valid_until, q.number, '/quotes', q.total_minor::text, q.currency, NULL, false
           FROM quotes q
          WHERE q.status IN ('SENT', 'VIEWED', 'EXPIRED') AND q.public_token_hash IS NOT NULL AND q.valid_until <= now()
            AND NOT EXISTS (SELECT 1 FROM quote n WHERE n.tenant_id = q.tenant_id AND n.revises_quote_id = q.id AND n.status <> 'DRAFT')
         UNION ALL
         SELECT 'paymentReceived', p.paid_at, q.number, '/quotes/payments/' || p.id, p.amount_minor::text, p.currency, NULL, p.livemode IS FALSE
           FROM payment_request p JOIN quotes q ON q.id = p.quote_id
          WHERE p.tenant_id = app_tenant_id() AND p.paid_at IS NOT NULL
         UNION ALL
         SELECT 'paymentReturned', b.created_at, q.number, '/quotes/payments/' || p.id, b.amount_minor::text, b.currency, NULL, p.livemode IS FALSE
           FROM bank_return b
           JOIN payment_request p ON p.tenant_id = b.tenant_id AND p.id = b.payment_request_id
           JOIN quotes q ON q.id = p.quote_id
          WHERE b.tenant_id = app_tenant_id()
         UNION ALL
         SELECT 'paymentReturned', f.succeeded_at, q.number, '/quotes/payments/' || p.id, f.amount_minor::text, f.currency, NULL, p.livemode IS FALSE
           FROM refund f
           JOIN payment_request p ON p.tenant_id = f.tenant_id AND p.id = f.payment_request_id
           JOIN quotes q ON q.id = p.quote_id
          WHERE f.tenant_id = app_tenant_id() AND f.status = 'SUCCEEDED'
       )
       SELECT kind, at, reference, href, "amountMinor", currency, text, test FROM events ORDER BY at DESC, kind LIMIT $3`,
      [contactId, member.quotes, CUSTOMER_TIMELINE_LIMIT + 1],
    )
    return {
      events: rows.slice(0, CUSTOMER_TIMELINE_LIMIT).map((row) => ({
        ...row,
        at: new Date(row.at).toISOString(),
        text: row.text && member.redacted && row.kind === 'inquiryLost' ? redactEmailsInText(row.text) : row.text,
      })),
      more: rows.length > CUSTOMER_TIMELINE_LIMIT,
    }
  })
}
