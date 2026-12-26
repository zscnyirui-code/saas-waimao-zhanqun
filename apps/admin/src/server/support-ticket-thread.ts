// A7-02：提交人本人读工单往来、以自己名义回复、关闭与重新打开。全部经商户事务（RLS），再按 opened_by 收窄到本人。
import { createHash } from 'node:crypto'
import { publicUrl } from '@platform/access-gate'
import { AppError, ERROR_CODES, type ErrorCode } from '@platform/core'
import type { Db, Queryable } from '@platform/db'
import type { AdminSession } from './session'

export const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store' }
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function ticketFailure(code: ErrorCode, status: number = ERROR_CODES[code]): Response {
  return Response.json({ code }, { status, headers: PRIVATE_HEADERS })
}

export function ticketError(error: unknown): Response {
  if (error instanceof AppError) return ticketFailure(error.code)
  if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return ticketFailure('forbidden')
  return ticketFailure('external_unavailable')
}

/** 同源 JSON 写请求的入口检查；不通过时返回要直接回给客户端的响应 */
export async function readJsonWrite(request: Request): Promise<{ body: unknown } | Response> {
  const url = publicUrl(request)
  if (request.headers.get('origin') !== url.origin) return ticketFailure('forbidden')
  if (url.search) return ticketFailure('invalid_input')
  if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
    return ticketFailure('invalid_input', 415)
  }
  const text = await request.text()
  if (text.length > 16384) return ticketFailure('invalid_input', 413)
  try {
    return { body: JSON.parse(text) }
  } catch {
    return ticketFailure('invalid_input')
  }
}

export function stableId(scope: string): string {
  const bytes = createHash('sha256').update(scope).digest().subarray(0, 16)
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80
  return bytes.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-')
}

export interface TicketSummary {
  subject: string
  category: string
  priority: string
}

/** 本人工单的标题等，给专页首屏用（列表接口按约定只返回进度字段） */
export async function listOwnTicketSummaries(db: Db, session: AdminSession): Promise<Record<string, TicketSummary>> {
  const { rows } = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query<TicketSummary & { id: string }>(
      `SELECT id, subject, category, priority FROM ticket
        WHERE tenant_id = $1::uuid AND opened_by = $2::uuid AND source = 'ADMIN' AND category IN ('GENERAL', 'SITE')
        ORDER BY created_at DESC, id DESC LIMIT 50`,
      [session.tenantId, session.userId],
    ),
  )
  return Object.fromEntries(rows.map(({ id, ...summary }) => [id, summary]))
}

export async function getOwnTicketThread(db: Db, session: AdminSession, ticketId: string) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const found = await tx.query<TicketSummary & { status: string; role: string }>(
      `SELECT t.subject, t.category, t.priority, t.status, m.role
         FROM ticket t JOIN membership m ON m.tenant_id = t.tenant_id AND m.user_id = t.opened_by AND m.status = 'ACTIVE'
        WHERE t.tenant_id = $1::uuid AND t.opened_by = $2::uuid AND t.id = $3::uuid`,
      [session.tenantId, session.userId, ticketId],
    )
    const ticket = found.rows[0]
    if (!ticket) throw new AppError('not_found', 'Ticket not found')
    const messages = await tx.query<{ id: string; authorType: string; body: string; createdAt: Date }>(
      `SELECT id, author_type AS "authorType", body, created_at AS "createdAt" FROM ticket_message
        WHERE tenant_id = $1::uuid AND ticket_id = $2::uuid ORDER BY created_at, id`,
      [session.tenantId, ticketId],
    )
    const { role, ...rest } = ticket
    return {
      ...rest,
      canWrite: role !== 'VIEWER',
      messages: messages.rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() })),
    }
  })
}

/** 可写成员 + 本人工单，锁行后返回当前状态 */
async function lockOwnTicket(tx: Queryable, session: AdminSession, ticketId: string): Promise<string> {
  const member = await tx.query<{ role: string }>(
    `SELECT m.role FROM membership m JOIN tenant t ON t.id = m.tenant_id
      WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.status = 'ACTIVE' AND t.status IN ('ONBOARDING', 'ACTIVE')`,
    [session.tenantId, session.userId],
  )
  const role = member.rows[0]?.role
  if (!role || role === 'VIEWER') throw new AppError('forbidden', 'Active writable membership required')
  await tx.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [session.tenantId, `a7_ticket:${ticketId}`])
  const ticket = await tx.query<{ status: string }>('SELECT status FROM ticket WHERE tenant_id = $1 AND opened_by = $2 AND id = $3', [
    session.tenantId,
    session.userId,
    ticketId,
  ])
  const status = ticket.rows[0]?.status
  if (!status) throw new AppError('not_found', 'Ticket not found')
  return status
}

async function audit(tx: Queryable, session: AdminSession, action: string, ticketId: string): Promise<void> {
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
     VALUES ($1, 'USER', $2, $3, 'ticket', $4, '{}'::jsonb)`,
    [session.tenantId, session.userId, action, ticketId],
  )
}

export async function replyToOwnTicket(db: Db, session: AdminSession, ticketId: string, body: string, idempotencyKey: string) {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const status = await lockOwnTicket(tx, session, ticketId)
    const messageId = stableId(`a7-ticket-reply-v1:${session.tenantId}:${session.userId}:${ticketId}:${idempotencyKey}`)
    const existing = await tx.query<{ body: string }>('SELECT body FROM ticket_message WHERE tenant_id = $1 AND id = $2', [session.tenantId, messageId])
    if (existing.rows[0]) {
      if (existing.rows[0].body !== body) throw new AppError('idempotency_conflict', 'Conflicting reply on idempotency key')
      return { id: messageId, status, created: false }
    }
    if (status === 'CLOSED') throw new AppError('conflict', 'Reopen the ticket before replying')
    await tx.query(
      `INSERT INTO ticket_message (id, tenant_id, ticket_id, author_type, author_id, body)
       VALUES ($1, $2, $3, 'USER', $4, $5)`,
      [messageId, session.tenantId, ticketId, session.userId, body],
    )
    // 商户回复后工单回到处理队列
    if (status !== 'OPEN') await tx.query("UPDATE ticket SET status = 'OPEN' WHERE tenant_id = $1 AND id = $2", [session.tenantId, ticketId])
    await audit(tx, session, 'support.ticket.reply', ticketId)
    return { id: messageId, status: 'OPEN', created: true }
  })
}

export async function setOwnTicketStatus(db: Db, session: AdminSession, ticketId: string, next: 'OPEN' | 'CLOSED') {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const status = await lockOwnTicket(tx, session, ticketId)
    if (status !== next) {
      await tx.query('UPDATE ticket SET status = $3 WHERE tenant_id = $1 AND id = $2', [session.tenantId, ticketId, next])
      await audit(tx, session, next === 'CLOSED' ? 'support.ticket.close' : 'support.ticket.reopen', ticketId)
    }
    return { status: next }
  })
}
