// D4 / I5-04：商户为某个买家提交的数据导出、删除申请。成员对 data_subject_request 台账只读，
// 所以记成 DATA_SUBJECT_REQUEST 工单由平台处理；这里不导出也不删除任何数据。
// 工单 context 不用 kind 键：成员本人的数据主体请求页按它认自己的请求。
import type { Db, Queryable } from '@platform/db'
import type { AdminSession } from './session'

export type PrivacyAction = 'export' | 'erase'

type Row = { id: string; action: PrivacyAction; status: string; created_at: Date; replies?: string[]; file_until?: Date | null }

const toRecord = (row: Row) => ({
  receiptId: row.id,
  action: row.action,
  status: row.status === 'RESOLVED' || row.status === 'CLOSED' ? 'CLOSED' : 'SUBMITTED',
  requestedAtIso: new Date(row.created_at).toISOString(),
  /** 平台的回复，删除类的回执就在里面 */
  replies: row.replies ?? [],
  /** 本人还能下载买家数据文件到什么时候 */
  exportFileUntil: row.file_until?.toISOString() ?? null,
})

/** 看得到这位买家的成员才能读写；viewer 不能申请删除。 */
export async function contactPrivacyAccess(tx: Queryable, { tenantId, userId }: AdminSession, contactId: string, action?: PrivacyAction, hold = false) {
  const me = (
    await tx.query<{ allowed: boolean; role: string; own_only: boolean }>(
      `SELECT app_member_can($1,'inquiry.view','read') AS allowed, m.role,
              (m.role='SALES' AND t.sales_sees_own_inquiries_only) AS own_only
         FROM membership m JOIN tenant t ON t.id=m.tenant_id
        WHERE t.id=$1 AND m.user_id=$2 AND m.status='ACTIVE' AND t.status IN ('ONBOARDING','ACTIVE')`,
      [tenantId, userId],
    )
  ).rows[0]
  if (!me?.allowed || (action === 'erase' && me.role === 'VIEWER')) return 'forbidden' as const
  const contact = await tx.query(
    `SELECT 1 FROM contact c WHERE c.tenant_id=$1::uuid AND c.id=$2::uuid
       AND (NOT $3::boolean OR c.created_by=$4::uuid
            OR EXISTS (SELECT 1 FROM inquiry i WHERE i.tenant_id=c.tenant_id AND i.contact_id=c.id AND i.assignee_id=$4::uuid)
            OR (SELECT al.metadata->>'toMemberId' FROM audit_log al
                 WHERE al.tenant_id=c.tenant_id AND al.action='contact.handoff' AND al.target_id=c.id
                 ORDER BY al.created_at DESC, al.id DESC LIMIT 1) = $4::text)
     -- filing holds the record until commit, so a merge waits and then sees the request
     ${hold ? 'FOR KEY SHARE' : ''}`,
    [tenantId, contactId, me.own_only, userId],
  )
  return contact.rows.length ? ('ok' as const) : ('not_found' as const)
}

export async function listContactPrivacyRequests(db: Db, session: AdminSession, contactId: string) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const access = await contactPrivacyAccess(tx, session, contactId)
    if (access !== 'ok') return access
    const { rows } = await tx.query<Row>(
      `SELECT id, context->>'action' AS action, status, created_at,
              ARRAY(SELECT m.body FROM ticket_message m WHERE m.tenant_id = ticket.tenant_id AND m.ticket_id = ticket.id AND m.author_type = 'STAFF'
                    ORDER BY m.created_at, m.id) AS replies,
              (SELECT f.expires_at FROM dsar_export_file f WHERE f.tenant_id = ticket.tenant_id AND f.ticket_id = ticket.id) AS file_until
         FROM ticket
        WHERE tenant_id=$1::uuid AND category='DATA_SUBJECT_REQUEST' AND context->>'privacyContactId'=$2
        ORDER BY created_at DESC, id DESC LIMIT 50`,
      [session.tenantId, contactId],
    )
    return { requests: rows.map(toRecord) }
  })
}

export function fileContactPrivacyRequest(db: Db, session: AdminSession, contactId: string, action: PrivacyAction) {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const access = await contactPrivacyAccess(tx, session, contactId, action, true)
    if (access !== 'ok') return access
    return fileContactPrivacyInTx(tx, session, { contactId }, action)
  })
}

/**
 * The ticket, its first message and the audit entry; the caller has checked access. A buyer known only by address (no
 * contact record) is named by the public request, never by the address itself.
 */
export async function fileContactPrivacyInTx(
  tx: Queryable,
  session: AdminSession,
  buyer: { readonly contactId: string } | { readonly requestId: string },
  action: PrivacyAction,
) {
  const [context, about, targetType, targetId] =
    'contactId' in buyer
      ? [{ privacyContactId: buyer.contactId }, `for contact ${buyer.contactId}`, 'contact', buyer.contactId]
      : [{ privacyRequestId: buyer.requestId }, 'for a data request from the public site', 'data_subject_request', buyer.requestId]
  const subject = `Buyer data ${action === 'erase' ? 'erasure' : 'export'} request`
  const { rows } = await tx.query<Row>(
    `INSERT INTO ticket (tenant_id, category, subject, source, opened_by, context)
     VALUES ($1, 'DATA_SUBJECT_REQUEST', $2, 'ADMIN', $3, $4::jsonb)
     RETURNING id, context->>'action' AS action, status, created_at`,
    [session.tenantId, subject, session.userId, JSON.stringify({ ...context, action })],
  )
  const row = rows[0]
  if (!row) throw new Error('privacy request was not saved')
  await tx.query(`INSERT INTO ticket_message (tenant_id, ticket_id, author_type, author_id, body) VALUES ($1, $2, 'USER', $3, $4)`, [
    session.tenantId,
    row.id,
    session.userId,
    `${subject} ${about}`,
  ])
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
     VALUES ($1, 'USER', $2, 'contact.privacy_request', $3, $4, $5::jsonb)`,
    [session.tenantId, session.userId, targetType, targetId, JSON.stringify({ action, ticketId: row.id })],
  )
  return toRecord(row)
}
