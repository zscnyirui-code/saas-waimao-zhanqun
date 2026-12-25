// D5 website chat, merchant side: the conversations the storefront stored, replies, takeover and the on/off switch.
import { randomUUID } from 'node:crypto'
import type { Db, Tx } from '@platform/db'
import type { AdminSession } from './session'

export type LiveChatOutcome = 'ok' | 'forbidden' | 'not_found'

export interface LiveChatConversation {
  readonly id: string
  readonly handledBy: 'AI' | 'HUMAN'
  readonly status: 'OPEN' | 'RESOLVED'
  readonly language: string | null
  readonly lastMessageAt: string | null
  readonly preview: string
  readonly waiting: boolean
  readonly buyerName: string | null
  readonly inquiryId: string | null
}

export interface LiveChatMessage {
  readonly id: string
  readonly from: 'BUYER' | 'AI' | 'USER' | 'SYSTEM'
  readonly body: string
  readonly sentAt: string
}

const memberCtx = ({ tenantId, userId }: AdminSession) => ({ tenantId, userId, actor: 'MEMBER' as const })

async function access(tx: Tx, session: AdminSession) {
  const res = await tx.query<{ view: boolean; reply: boolean; manage: boolean }>(
    `SELECT app_member_can($1::uuid, 'inquiry.view', 'read') AS view,
            app_member_can($1::uuid, 'inquiry.reply', 'write') AS reply,
            app_member_can($1::uuid, 'site.publish', 'write') AS manage`,
    [session.tenantId],
  )
  return res.rows[0] ?? { view: false, reply: false, manage: false }
}

const audit = (tx: Tx, session: AdminSession, action: string, targetType: string, targetId: string | null) =>
  tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id)
     VALUES ($1::uuid, 'USER', $2::uuid, $3, $4, $5::uuid)`,
    [session.tenantId, session.userId, action, targetType, targetId],
  )

export async function loadLiveChat(db: Db, session: AdminSession) {
  return db.asTenant({ ...memberCtx(session), readOnly: true }, async (tx) => {
    const can = await access(tx, session)
    if (!can.view) return null
    const channel = await tx.query(`SELECT 1 FROM channel_account WHERE tenant_id = $1::uuid AND channel = 'WEB_CHAT' AND status = 'ACTIVE'`, [
      session.tenantId,
    ])
    const rows = await tx.query<{
      id: string
      handled_by: 'AI' | 'HUMAN'
      status: 'OPEN' | 'RESOLVED'
      language: string | null
      last_message_at: Date | string | null
      preview: string | null
      last_buyer_at: Date | string | null
      last_user_at: Date | string | null
      buyer_name: string | null
      inquiry_id: string | null
    }>(
      `SELECT c.id::text AS id, c.handled_by, c.status, c.language, c.last_message_at,
              (SELECT left(m.body, 160) FROM message m WHERE m.tenant_id = c.tenant_id AND m.conversation_id = c.id
                  AND m.sender_type IN ('BUYER', 'USER') ORDER BY m.sent_at DESC LIMIT 1) AS preview,
              (SELECT max(m.sent_at) FROM message m WHERE m.tenant_id = c.tenant_id AND m.conversation_id = c.id AND m.sender_type = 'BUYER') AS last_buyer_at,
              (SELECT max(m.sent_at) FROM message m WHERE m.tenant_id = c.tenant_id AND m.conversation_id = c.id AND m.sender_type = 'USER') AS last_user_at,
              i.buyer_name, i.id::text AS inquiry_id
         FROM conversation c
         LEFT JOIN LATERAL (SELECT q.id, q.buyer_name FROM inquiry q WHERE q.tenant_id = c.tenant_id AND q.conversation_id = c.id
                             ORDER BY q.created_at DESC LIMIT 1) i ON true
        WHERE c.tenant_id = $1::uuid AND c.channel = 'WEB_CHAT'
        ORDER BY c.last_message_at DESC NULLS LAST LIMIT 100`,
      [session.tenantId],
    )
    const conversations: LiveChatConversation[] = rows.rows.map((r) => ({
      id: r.id,
      handledBy: r.handled_by,
      status: r.status,
      language: r.language,
      lastMessageAt: r.last_message_at ? new Date(r.last_message_at).toISOString() : null,
      preview: r.preview ?? '',
      waiting: r.status === 'OPEN' && r.last_buyer_at !== null && (r.last_user_at === null || new Date(r.last_user_at) < new Date(r.last_buyer_at)),
      buyerName: r.buyer_name,
      inquiryId: r.inquiry_id,
    }))
    return { enabled: channel.rows.length > 0, canReply: can.reply, canManage: can.manage, conversations }
  })
}

export async function loadLiveChatMessages(db: Db, session: AdminSession, id: string): Promise<LiveChatMessage[] | 'forbidden' | 'not_found'> {
  return db.asTenant({ ...memberCtx(session), readOnly: true }, async (tx) => {
    if (!(await access(tx, session)).view) return 'forbidden'
    const found = await tx.query(`SELECT 1 FROM conversation WHERE tenant_id = $1::uuid AND id = $2::uuid AND channel = 'WEB_CHAT'`, [session.tenantId, id])
    if (found.rows.length === 0) return 'not_found'
    const rows = await tx.query<{ id: string; sender_type: LiveChatMessage['from']; body: string | null; sent_at: Date | string }>(
      `SELECT id::text AS id, sender_type, body, sent_at FROM message
        WHERE tenant_id = $1::uuid AND conversation_id = $2::uuid ORDER BY sent_at, id LIMIT 500`,
      [session.tenantId, id],
    )
    return rows.rows.map((r) => ({ id: r.id, from: r.sender_type, body: r.body ?? '', sentAt: new Date(r.sent_at).toISOString() }))
  })
}

async function lockConversation(tx: Tx, session: AdminSession, id: string): Promise<boolean> {
  const res = await tx.query(`SELECT 1 FROM conversation WHERE tenant_id = $1::uuid AND id = $2::uuid AND channel = 'WEB_CHAT' FOR UPDATE`, [
    session.tenantId,
    id,
  ])
  return res.rows.length > 0
}

/** A reply also takes the conversation over, so no automatic answer talks over the person. */
export async function replyLiveChat(db: Db, session: AdminSession, id: string, body: string): Promise<LiveChatOutcome> {
  return db.asTenant(memberCtx(session), async (tx) => {
    if (!(await access(tx, session)).reply) return 'forbidden'
    if (!(await lockConversation(tx, session, id))) return 'not_found'
    await tx.query(
      `INSERT INTO message (tenant_id, conversation_id, sender_type, sender_user_id, channel, body, idempotency_key, sent_at)
       VALUES ($1::uuid, $2::uuid, 'USER', $3::uuid, 'WEB_CHAT', $4, $5, clock_timestamp())`,
      [session.tenantId, id, session.userId, body, `chat:${randomUUID()}`],
    )
    await tx.query(
      `UPDATE conversation SET handled_by = 'HUMAN', status = 'OPEN', last_message_at = clock_timestamp() WHERE tenant_id = $1::uuid AND id = $2::uuid`,
      [session.tenantId, id],
    )
    await audit(tx, session, 'chat.reply_sent', 'conversation', id)
    return 'ok'
  })
}

export async function updateLiveChat(
  db: Db,
  session: AdminSession,
  id: string,
  change: { handledBy?: 'AI' | 'HUMAN'; status?: 'OPEN' | 'RESOLVED' },
): Promise<LiveChatOutcome> {
  return db.asTenant(memberCtx(session), async (tx) => {
    if (!(await access(tx, session)).reply) return 'forbidden'
    if (!(await lockConversation(tx, session, id))) return 'not_found'
    await tx.query(
      `UPDATE conversation SET handled_by = coalesce($3, handled_by), status = coalesce($4, status) WHERE tenant_id = $1::uuid AND id = $2::uuid`,
      [session.tenantId, id, change.handledBy ?? null, change.status ?? null],
    )
    await audit(
      tx,
      session,
      change.status ? `chat.${change.status.toLowerCase()}` : change.handledBy === 'HUMAN' ? 'chat.taken_over' : 'chat.returned_to_ai',
      'conversation',
      id,
    )
    return 'ok'
  })
}

export async function setWebChatEnabled(db: Db, session: AdminSession, enabled: boolean): Promise<void> {
  await db.asTenant(memberCtx(session), async (tx) => {
    await tx.query('SELECT d5_set_web_chat($1)', [enabled])
    await audit(tx, session, enabled ? 'chat.enabled' : 'chat.disabled', 'channel_account', null)
  })
}
