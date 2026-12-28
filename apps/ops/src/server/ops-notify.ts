// 运营台发给商户成员的站内消息（notification，IN_APP）：与触发它的动作在同一事务里写。
import type { getOpsDb } from '@/server/db'

type OpsDb = Awaited<ReturnType<typeof getOpsDb>>
type OpsTx = Parameters<Parameters<OpsDb['asPlatform']>[1]>[0]

/** tenantIds 为 null 表示全部未关闭的商户；roles 为 null 表示全部在职成员。返回新写入的条数。 */
export async function notifyMerchantMembers(
  tx: OpsTx,
  input: {
    readonly tenantIds: readonly string[] | null
    readonly roles: readonly string[] | null
    readonly eventType: string
    readonly payload: unknown
    readonly dedupeKey: string
  },
): Promise<number> {
  const res = await tx.query(
    `INSERT INTO notification (tenant_id, user_id, channel, template_key, payload, status, dedupe_key, event_type)
     SELECT m.tenant_id, m.user_id, 'IN_APP', $3, $4::jsonb, 'DELIVERED', $5, $3
       FROM membership m JOIN tenant t ON t.id = m.tenant_id
      WHERE m.status = 'ACTIVE' AND t.status <> 'CLOSED'
        AND ($1::uuid[] IS NULL OR m.tenant_id = ANY ($1::uuid[]))
        AND ($2::text[] IS NULL OR m.role = ANY ($2::text[]))
     ON CONFLICT (tenant_id, user_id, dedupe_key) DO NOTHING
     RETURNING id`,
    [input.tenantIds, input.roles, input.eventType, JSON.stringify(input.payload), input.dedupeKey],
  )
  return res.rows.length
}

/** The event for an answer on this ticket, chosen by the merchant page that shows it; null when no page does. */
function answerEvent(
  ticket: { category: string; source: string; opened_by: string | null; context: Record<string, unknown>; buyer_request: boolean },
  event: 'ticket.replied' | 'ticket.closed',
): string | null {
  const { context } = ticket
  switch (ticket.category) {
    case 'GENERAL':
    case 'SITE':
      // /settings/tickets lists a member's own tickets from the dashboard
      return ticket.source === 'ADMIN' && ticket.opened_by ? event : null
    case 'BILLING_DISPUTE':
      // /wallet/refund-dispute shows the answer beside the disputed charge
      return context.usageChargeId ? 'wallet.dispute_answered' : null
    case 'DATA_SUBJECT_REQUEST':
      if (context.kind || ticket.buyer_request) return 'privacy.request_answered'
      return context.privacyContactId ? 'contact.privacy_answered' : null
    default:
      return null
  }
}

/**
 * Tells the member who opened a ticket (else the owners and admins) that staff answered or closed it: bell, plus an e-mail
 * queued for the notification sweep. Once per dedupe key. ticketId null is a buyer's public request closed without a ticket.
 */
export async function notifyTicketAnswer(
  tx: OpsTx,
  input: {
    readonly tenantId: string
    readonly ticketId: string | null
    readonly event: 'ticket.replied' | 'ticket.closed'
    readonly key: string
    /** what closing meant, for the e-mail */
    readonly status?: 'RESOLVED' | 'CLOSED'
  },
): Promise<void> {
  let event: string | null = 'privacy.request_answered'
  let openedBy: string | null = null
  if (input.ticketId) {
    const ticket = (
      await tx.query<{ category: string; source: string; opened_by: string | null; context: Record<string, unknown>; buyer_request: boolean }>(
        `SELECT t.category, t.source, t.opened_by, t.context,
                EXISTS (SELECT 1 FROM data_subject_request d WHERE d.tenant_id = t.tenant_id AND d.ticket_id = t.id AND d.subject_kind = 'BUYER') AS buyer_request
           FROM ticket t WHERE t.tenant_id = $1::uuid AND t.id = $2::uuid`,
        [input.tenantId, input.ticketId],
      )
    ).rows[0]
    if (!ticket) return
    event = answerEvent(ticket, input.event)
    openedBy = ticket.opened_by
  }
  if (!event) return
  await tx.query(`SELECT a6_emit($1::uuid, $2, $3, $6::jsonb, $4::text[], $5::uuid)`, [
    input.tenantId,
    event,
    `${event}:${input.key}`,
    openedBy ? [] : ['member.manage'],
    openedBy,
    JSON.stringify(input.status ? { status: input.status } : {}),
  ])
}
