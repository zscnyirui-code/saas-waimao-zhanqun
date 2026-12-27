// I5-04 / I5-01: the data requests buyers sent from this merchant's public site. The merchant is the controller: it reads
// them here and files the existing export / erasure ticket (contact-privacy) for the buyer's contact record.
// Relative and package imports only, so the ops tests can drive the merchant step.
import { AppError } from '@platform/core'
import type { Db, Queryable } from '@platform/db'
import { contactPrivacyAccess, fileContactPrivacyInTx, type PrivacyAction } from './contact-privacy.ts'
import type { AdminSession } from './session.ts'

const KINDS = { ACCESS: 'lookup', PORTABILITY: 'portability', RECTIFICATION: 'rectification', ERASURE: 'erasure' } as const

type Row = {
  id: string
  request_type: keyof typeof KINDS
  status: string
  requester_name: string | null
  requester_email: string
  details: string | null
  received_at: Date
  due_at: Date | null
  action: PrivacyAction | null
  ticket_id: string | null
  ticket_status: string | null
  outcome_note: string | null
  replies: string[]
  file_until: Date | null
  has_record: boolean
}

/** Who may see these: the inquiry permission; a sales member limited to own inquiries sees none; a viewer sees no contact. */
async function access(tx: Queryable, { tenantId, userId }: AdminSession) {
  const me = (
    await tx.query<{ role: string; allowed: boolean }>(
      `SELECT m.role, app_member_can($1, 'inquiry.view', 'read') AND NOT (m.role = 'SALES' AND t.sales_sees_own_inquiries_only) AS allowed
         FROM membership m JOIN tenant t ON t.id = m.tenant_id
        WHERE t.id = $1 AND m.user_id = $2 AND m.status = 'ACTIVE'`,
      [tenantId, userId],
    )
  ).rows[0]
  return me?.allowed ? { contact: me.role !== 'VIEWER' } : null
}

/** $2 is the requester's address */
const CONTACT_MATCH = `SELECT c.id FROM contact c WHERE c.tenant_id = $1::uuid AND (lower(c.email) = lower($2)
    OR EXISTS (SELECT 1 FROM inquiry i WHERE i.tenant_id = c.tenant_id AND i.contact_id = c.id AND lower(i.buyer_email) = lower($2)))
  ORDER BY (lower(c.email) = lower($2)) DESC NULLS LAST, c.created_at LIMIT 1`

export const BUYER_PAGE_SIZE = 50

/** How many requests there are to page through; 0 for a member who sees none. */
export function countBuyerRequests(db: Db, session: AdminSession) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    if (!(await access(tx, session))) return 0
    const { rows } = await tx.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM data_subject_request WHERE tenant_id = $1::uuid AND subject_kind = 'BUYER'`,
      [session.tenantId],
    )
    return rows[0]?.n ?? 0
  })
}

export function listBuyerRequests(db: Db, session: AdminSession, page = 1) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const may = await access(tx, session)
    if (!may) return []
    const { rows } = await tx.query<Row>(
      `SELECT d.id, d.request_type, d.status, d.requester_name, d.requester_email, d.details, d.received_at, d.due_at, d.outcome_note,
              d.ticket_id, k.context->>'action' AS action, k.status AS ticket_status,
              ARRAY(SELECT m.body FROM ticket_message m WHERE m.tenant_id = d.tenant_id AND m.ticket_id = d.ticket_id AND m.author_type = 'STAFF'
                    ORDER BY m.created_at, m.id) AS replies,
              (SELECT f.expires_at FROM dsar_export_file f WHERE f.tenant_id = d.tenant_id AND f.ticket_id = d.ticket_id) AS file_until,
              i5_address_held(d.requester_email) AS has_record
         FROM data_subject_request d
         LEFT JOIN ticket k ON k.tenant_id = d.tenant_id AND k.id = d.ticket_id
        WHERE d.tenant_id = $1::uuid AND d.subject_kind = 'BUYER'
        ORDER BY d.status IN ('COMPLETED', 'REJECTED'), d.due_at, d.id LIMIT $2::int OFFSET $3::int`,
      [session.tenantId, BUYER_PAGE_SIZE, (page - 1) * BUYER_PAGE_SIZE],
    )
    return rows.map((r) => ({
      id: r.id,
      kind: KINDS[r.request_type],
      status: r.status,
      requesterName: may.contact ? r.requester_name : null,
      requesterEmail: may.contact ? r.requester_email : null,
      note: r.details ?? '',
      createdAt: r.received_at.toISOString(),
      dueAt: (r.due_at ?? new Date(r.received_at.getTime() + 30 * 86_400_000)).toISOString(),
      hasRecord: r.has_record,
      outcomeNote: may.contact ? r.outcome_note : null,
      step:
        r.ticket_id && r.action
          ? {
              ticketId: r.ticket_id,
              action: r.action,
              status: r.ticket_status === 'RESOLVED' || r.ticket_status === 'CLOSED' ? 'CLOSED' : 'SUBMITTED',
              replies: r.replies,
              exportFileUntil: r.file_until?.toISOString() ?? null,
            }
          : null,
    }))
  })
}

async function stepTarget(tx: Queryable, session: AdminSession, requestId: string) {
  const may = await access(tx, session)
  const request = (
    await tx.query<{ request_type: string; status: string; requester_email: string; ticket_id: string | null }>(
      `SELECT request_type, status, requester_email, ticket_id FROM data_subject_request
        WHERE tenant_id = $1::uuid AND id = $2::uuid AND subject_kind = 'BUYER'`,
      [session.tenantId, requestId],
    )
  ).rows[0]
  if (!request) return 'not_found' as const
  if (!may?.contact) return 'forbidden' as const
  if (request.ticket_id || request.status === 'COMPLETED' || request.status === 'REJECTED') return 'conflict' as const
  if (request.request_type === 'RECTIFICATION') return 'precondition_failed' as const
  const action: PrivacyAction = request.request_type === 'ERASURE' ? 'erase' : 'export'
  const contact = (await tx.query<{ id: string }>(CONTACT_MATCH, [session.tenantId, request.requester_email])).rows[0]
  if (contact) {
    const allowed = await contactPrivacyAccess(tx, session, contact.id, action, true)
    return allowed === 'ok' ? { action, contactId: contact.id } : allowed
  }
  // no contact: the address may still be on inquiries, lists and leads; the step then names the request instead
  const held = await tx.query<{ held: boolean; active: boolean }>(
    `SELECT i5_address_held($2) AS held, EXISTS (SELECT 1 FROM tenant t WHERE t.id = $1::uuid AND t.status IN ('ONBOARDING', 'ACTIVE')) AS active`,
    [session.tenantId, request.requester_email],
  )
  if (!held.rows[0]?.held) return 'precondition_failed' as const
  return held.rows[0].active ? { action, contactId: null } : ('forbidden' as const)
}

/** What stands in the way of filing the step, checked before an authenticator code is used; 'ok' when nothing does. */
export function checkBuyerRequestStep(db: Db, session: AdminSession, requestId: string) {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const target = await stepTarget(tx, session, requestId)
    return typeof target === 'string' ? target : ('ok' as const)
  })
}

/** Files the export or erasure ticket for the buyer and ties the request to it, in one transaction. */
export function fileBuyerRequestStep(db: Db, session: AdminSession, requestId: string) {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const target = await stepTarget(tx, session, requestId)
    if (typeof target === 'string') return target
    const subject = target.contactId ? { contactId: target.contactId } : { requestId }
    const filed = await fileContactPrivacyInTx(tx, session, subject, target.action)
    const linked = await tx.query<{ ok: boolean }>('SELECT i5_link_buyer_request($1::uuid, $2::uuid) AS ok', [requestId, filed.receiptId])
    // someone else filed it meanwhile: the ticket just written is rolled back with it
    if (!linked.rows[0]?.ok) throw new AppError('conflict', 'This request already has a step')
    return 'ok' as const
  })
}

/** Finishes a request that needs no ticket, with what was done; the caller has the merchant's confirmation. */
export function answerBuyerRequest(db: Db, session: AdminSession, requestId: string, note: string) {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const may = await access(tx, session)
    const request = (
      await tx.query<{ status: string; ticket_id: string | null }>(
        `SELECT status, ticket_id FROM data_subject_request WHERE tenant_id = $1::uuid AND id = $2::uuid AND subject_kind = 'BUYER'`,
        [session.tenantId, requestId],
      )
    ).rows[0]
    if (!request) return 'not_found' as const
    if (!may?.contact) return 'forbidden' as const
    if (request.ticket_id || request.status === 'COMPLETED' || request.status === 'REJECTED') return 'conflict' as const
    const done = await tx.query<{ ok: boolean }>('SELECT i5_answer_buyer_request($1::uuid, $2) AS ok', [requestId, note])
    // the database refuses an erasure the workspace holds a contact for
    if (!done.rows[0]?.ok) return 'precondition_failed' as const
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id)
       VALUES ($1, 'USER', $2, 'privacy.request.answer', 'data_subject_request', $3)`,
      [session.tenantId, session.userId, requestId],
    )
    return 'ok' as const
  })
}
