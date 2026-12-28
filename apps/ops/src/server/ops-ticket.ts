// 运营台支持工单：读取真实工单与往来、领取、以员工身份回复、标记解决与关闭（ticket / ticket_message），每次都写 audit_log。

import { createHash, randomUUID } from 'node:crypto'
import { AppError, type StaffRole } from '@platform/core'
import type { getOpsDb } from '@/server/db'
import { notifyTicketAnswer } from '@/server/ops-notify'
import { listSupportAccess, type OpsSupportAccess } from '@/server/ops-support-access'
import { isValidOpsUuid, verifyOpsPlatformStaffInDb } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'

type OpsDb = Awaited<ReturnType<typeof getOpsDb>>

/** 可以领取、回复、解决和关闭工单的员工角色；其余角色只读 */
export const OPS_TICKET_WRITE_ROLES: readonly StaffRole[] = ['PLATFORM_ADMIN', 'OPERATIONS', 'SUPPORT']

/** SQL on ticket `t`: the data requests /dsar-workflow lists (the same keys as open-dsar-sql) */
const DSAR_WORKFLOW = `(t.category = 'DATA_SUBJECT_REQUEST' AND t.context ?| array['kind', 'privacyContactId', 'privacyRequestId'])`

export interface OpsTicketView {
  readonly id: string
  readonly tenantId: string
  readonly tenantName: string
  readonly category: string
  readonly priority: string
  readonly status: 'OPEN' | 'WAITING_CUSTOMER' | 'RESOLVED' | 'CLOSED'
  readonly subject: string
  readonly source: string
  /** A data request: resolved and closed in /dsar-workflow only */
  readonly finishedInDsarWorkflow: boolean
  readonly assigneeId: string | null
  readonly assigneeName: string | null
  readonly createdAt: string
  readonly firstResponseDueAt: string | null
  readonly firstRespondedAt: string | null
  /** 这张工单发起过的支持访问申请（A2-08） */
  readonly supportAccess: readonly OpsSupportAccess[]
  readonly messages: readonly {
    readonly id: string
    readonly authorType: 'USER' | 'STAFF' | 'SYSTEM'
    readonly authorName: string | null
    readonly body: string
    readonly attachmentCount: number
    readonly createdAt: string
  }[]
}

interface TicketActor {
  readonly staffId: string
  readonly ticketId: string
  readonly email?: string
  /** 受限测试会话只能看这几个租户 */
  readonly tenantIds?: readonly string[]
}

const iso = (value: unknown): string | null => (value ? new Date(value as string | Date).toISOString() : null)

function ticketUuid(raw: string): string {
  if (!isValidOpsUuid(raw)) throw new AppError('not_found', 'Ticket not found')
  return raw.toLowerCase()
}

export async function readOpsTicketFromDb(db: OpsDb, input: TicketActor): Promise<OpsTicketView> {
  const ticketId = ticketUuid(input.ticketId)
  const reason = '运营台读取支持工单与往来消息'
  const staff = await verifyOpsPlatformStaffInDb(db, { staffId: input.staffId, email: input.email, reason })
  return db.asPlatform({ staffId: staff.staffId, reason }, async (tx) => {
    const found = await tx.query<Record<string, unknown>>(
      `SELECT t.id, t.tenant_id, coalesce(nullif(tn.display_name_zh, ''), tn.legal_name, tn.slug) AS tenant_name,
              t.category, t.priority, t.status, t.subject, t.source, t.assignee_id, a.display_name AS assignee_name,
              t.created_at, t.first_response_due_at, t.first_responded_at, ${DSAR_WORKFLOW} AS dsar
         FROM ticket t
         JOIN tenant tn ON tn.id = t.tenant_id
         LEFT JOIN user_account a ON a.id = t.assignee_id
        WHERE t.id = $1::uuid AND ($2::uuid[] IS NULL OR t.tenant_id = ANY($2::uuid[]))`,
      [ticketId, input.tenantIds ?? null],
    )
    const row = found.rows[0]
    if (!row) throw new AppError('not_found', 'Ticket not found')
    const messages = await tx.query<Record<string, unknown>>(
      `SELECT m.id, m.author_type, u.display_name AS author_name, m.body, jsonb_array_length(m.attachments) AS attachment_count, m.created_at
         FROM ticket_message m
         LEFT JOIN user_account u ON u.id = m.author_id
        WHERE m.tenant_id = $1::uuid AND m.ticket_id = $2::uuid
        ORDER BY m.created_at, m.id`,
      [row.tenant_id, ticketId],
    )
    const supportAccess = await listSupportAccess(tx, ticketId)
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, access_reason)
       VALUES ($1::uuid, 'STAFF', $2::uuid, 'support.ticket.read', 'ticket', $3::uuid, $4)`,
      [row.tenant_id, staff.staffId, ticketId, reason],
    )
    return {
      id: String(row.id),
      tenantId: String(row.tenant_id),
      tenantName: String(row.tenant_name),
      category: String(row.category),
      priority: String(row.priority),
      status: row.status as OpsTicketView['status'],
      subject: String(row.subject),
      source: String(row.source),
      finishedInDsarWorkflow: row.dsar === true,
      assigneeId: (row.assignee_id as string | null) ?? null,
      assigneeName: (row.assignee_name as string | null) ?? null,
      createdAt: iso(row.created_at) as string,
      firstResponseDueAt: iso(row.first_response_due_at),
      firstRespondedAt: iso(row.first_responded_at),
      supportAccess,
      messages: messages.rows.map((m) => ({
        id: String(m.id),
        authorType: m.author_type as 'USER' | 'STAFF' | 'SYSTEM',
        authorName: (m.author_name as string | null) ?? null,
        body: String(m.body),
        attachmentCount: Number(m.attachment_count),
        createdAt: iso(m.created_at) as string,
      })),
    }
  })
}

/** 同一员工同一幂等键重复提交只落一条消息 */
function replyMessageId(ticketId: string, staffId: string, key: string): string {
  const hex = createHash('sha256').update(`ops-ticket-reply-v1:${ticketId}:${staffId}:${key}`).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

export type OpsTicketCommand =
  | { readonly action: 'claim' }
  | { readonly action: 'reply'; readonly body: string; readonly idempotencyKey: string }
  | { readonly action: 'resolve' }
  | { readonly action: 'close' }

const ACTION_REASONS: Readonly<Record<OpsTicketCommand['action'], string>> = {
  claim: '运营台领取支持工单',
  reply: '运营台回复支持工单',
  resolve: '运营台标记支持工单已解决',
  close: '运营台关闭支持工单',
}

export async function mutateOpsTicketInDb(db: OpsDb, input: TicketActor & OpsTicketCommand): Promise<void> {
  const ticketId = ticketUuid(input.ticketId)
  const reason = ACTION_REASONS[input.action]
  const staff = await verifyOpsPlatformStaffInDb(db, { staffId: input.staffId, reason, allowedRoles: OPS_TICKET_WRITE_ROLES })
  await db.asPlatform({ staffId: staff.staffId, reason }, async (tx) => {
    const found = await tx.query<{ tenant_id: string; status: string; assignee_id: string | null; dsar: boolean }>(
      `SELECT tenant_id, status, assignee_id, ${DSAR_WORKFLOW} AS dsar FROM ticket t WHERE id = $1::uuid FOR UPDATE`,
      [ticketId],
    )
    const ticket = found.rows[0]
    if (!ticket) throw new AppError('not_found', 'Ticket not found')

    const tell = (event: 'ticket.replied' | 'ticket.closed', key: string, status?: 'RESOLVED' | 'CLOSED') =>
      notifyTicketAnswer(tx, { tenantId: ticket.tenant_id, ticketId, event, key, status })

    const audit = (action: string) =>
      tx.query(
        `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, access_reason)
         VALUES ($1::uuid, 'STAFF', $2::uuid, $3, 'ticket', $4::uuid, $5)`,
        [ticket.tenant_id, staff.staffId, action, ticketId, reason],
      )

    if (input.action === 'claim') {
      if (ticket.assignee_id === staff.staffId) return
      if (ticket.assignee_id || ticket.status === 'CLOSED') throw new AppError('conflict', 'Ticket cannot be claimed')
      await tx.query('UPDATE ticket SET assignee_id = $2::uuid WHERE id = $1::uuid', [ticketId, staff.staffId])
      await audit('support.ticket.claim')
      return
    }

    // ending these here would leave the buyer's request open for good: /dsar-workflow finishes both together
    if (ticket.dsar && (input.action === 'resolve' || input.action === 'close')) {
      throw new AppError('precondition_failed', 'Data request tickets are finished in /dsar-workflow')
    }

    if (input.action === 'resolve') {
      if (ticket.status === 'RESOLVED') return
      if (ticket.status === 'CLOSED') throw new AppError('conflict', 'Ticket is closed')
      await tx.query(`UPDATE ticket SET status = 'RESOLVED', assignee_id = COALESCE(assignee_id, $2::uuid) WHERE id = $1::uuid`, [ticketId, staff.staffId])
      await audit('support.ticket.resolve')
      // one notice per closure, so a reopened ticket is announced again
      await tell('ticket.closed', `${ticketId}:${randomUUID()}`, 'RESOLVED')
      return
    }

    if (input.action === 'close') {
      if (ticket.status === 'CLOSED') return
      await tx.query(`UPDATE ticket SET status = 'CLOSED', assignee_id = COALESCE(assignee_id, $2::uuid) WHERE id = $1::uuid`, [ticketId, staff.staffId])
      await audit('support.ticket.close')
      // closing a resolved ticket ends the same closure
      if (ticket.status !== 'RESOLVED') await tell('ticket.closed', `${ticketId}:${randomUUID()}`, 'CLOSED')
      return
    }

    if (ticket.status === 'CLOSED') throw new AppError('conflict', 'Ticket is closed')
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO ticket_message (id, tenant_id, ticket_id, author_type, author_id, body)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'STAFF', $4::uuid, $5)
       ON CONFLICT (id) DO NOTHING
       RETURNING id`,
      [replyMessageId(ticketId, staff.staffId, input.idempotencyKey), ticket.tenant_id, ticketId, staff.staffId, input.body],
    )
    if (inserted.rows.length === 0) return
    if (ticket.status === 'OPEN') await tx.query(`UPDATE ticket SET status = 'WAITING_CUSTOMER' WHERE id = $1::uuid`, [ticketId])
    await audit('support.ticket.reply')
    await tell('ticket.replied', String(inserted.rows[0]?.id))
  })
}
