// D5 website chat, merchant side: the conversations the storefront stored, replies, takeover and the on/off switch.
import { randomUUID } from 'node:crypto'
import type { Db, Tx } from '@platform/db'
import { visibleInquirySql } from './own-inquiry-sql.ts'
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

// A2-06 as in the inbox: with the workspace switch on, SALES keeps only chats tied to an inquiry assigned to them and to
// none of a colleague's. A chat without a lead counts as unassigned, which the inbox hides too.
const visibleChatSql = (alias: string) =>
  `NOT EXISTS (SELECT 1 FROM membership vm JOIN tenant vt ON vt.id = vm.tenant_id
                WHERE vm.tenant_id = ${alias}.tenant_id AND vm.user_id = app_user_id() AND vm.role = 'SALES'
                  AND vt.sales_sees_own_inquiries_only
                  AND (NOT EXISTS (SELECT 1 FROM inquiry a WHERE a.tenant_id = vm.tenant_id AND a.conversation_id = ${alias}.id
                                    AND a.assignee_id = vm.user_id)
                       OR d5_chat_has_colleague_lead(${alias}.id)))`

/** §5.5 chat retention: a website chat goes, with its messages, once its purge date passed and it has been quiet. */
export async function purgeExpiredChats(db: Db): Promise<number> {
  return db.asSystem({ workflowKey: 'd5.chat_retention', runId: 'purge' }, async (tx) => {
    const res = await tx.query<{ n: number }>(
      `WITH gone AS (DELETE FROM conversation
                      WHERE channel = 'WEB_CHAT' AND pii_purge_after < current_date
                        AND coalesce(last_message_at, created_at) < now() - interval '90 days'
                  RETURNING 1)
       SELECT count(*)::int AS n FROM gone`,
    )
    return res.rows[0]?.n ?? 0
  })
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
    const channel = await tx.query<{ hub_inbox_id: string | null; web_chat_enabled: boolean }>(
      `SELECT hub_inbox_id, web_chat_enabled FROM channel_account WHERE tenant_id = $1::uuid AND channel = 'WEB_CHAT' AND status = 'ACTIVE'`,
      [session.tenantId],
    )
    let chatwootAccountId: string | null = null
    await tx.query('SAVEPOINT chatwoot_map_check')
    try {
      const extMap = await tx.query<{ external_id: string }>(
        `SELECT external_id FROM ext_tenant_map WHERE tenant_id = $1::uuid AND system = 'chatwoot' AND status = 'ACTIVE' LIMIT 1`,
        [session.tenantId],
      )
      chatwootAccountId = extMap.rows[0]?.external_id ?? null
      await tx.query('RELEASE SAVEPOINT chatwoot_map_check')
    } catch {
      await tx.query('ROLLBACK TO SAVEPOINT chatwoot_map_check')
    }
    const chatwootInboxId = channel.rows.find((r) => Boolean(r.hub_inbox_id) && !String(r.hub_inbox_id).startsWith('builtin:'))?.hub_inbox_id ?? null
    const chatwootBase = process.env.CHATWOOT_BASE_URL?.trim().replace(/\/+$/, '')
    const chatwootConnected = Boolean(chatwootBase) && (chatwootInboxId !== null || chatwootAccountId !== null)
    // Link out to the Chatwoot inbox (no iframe: Chatwoot sends frame-blocking headers). Null until connected.
    const chatwootInboxUrl =
      chatwootConnected && chatwootBase && chatwootAccountId
        ? chatwootInboxId
          ? `${chatwootBase}/app/accounts/${encodeURIComponent(chatwootAccountId)}/inbox/${encodeURIComponent(chatwootInboxId)}`
          : `${chatwootBase}/app/accounts/${encodeURIComponent(chatwootAccountId)}/conversations`
        : null
    // Admin never holds the Turnstile secret; TURNSTILE_GATE_READY=1 (set by app-env when the pair is complete
    // in secrets.json) is the honest signal that the storefront can verify visitors.
    const visitorGateReady = Boolean(
      (process.env.TURNSTILE_SITE_KEY?.trim() || process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim()) &&
        (process.env.TURNSTILE_SECRET_KEY?.trim() || process.env.TURNSTILE_GATE_READY === '1'),
    )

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
                               AND ${visibleInquirySql('q')}
                             ORDER BY q.created_at DESC LIMIT 1) i ON true
        WHERE c.tenant_id = $1::uuid AND c.channel = 'WEB_CHAT' AND ${visibleChatSql('c')}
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
    return {
      enabled: channel.rows.some((r) => r.web_chat_enabled !== false),
      chatwootConnected,
      chatwootInboxUrl,
      visitorGateReady,
      canReply: can.reply,
      canManage: can.manage,
      conversations,
    }
  })
}

export async function loadLiveChatMessages(db: Db, session: AdminSession, id: string): Promise<LiveChatMessage[] | 'forbidden' | 'not_found'> {
  return db.asTenant({ ...memberCtx(session), readOnly: true }, async (tx) => {
    if (!(await access(tx, session)).view) return 'forbidden'
    const found = await tx.query(
      `SELECT 1 FROM conversation c WHERE c.tenant_id = $1::uuid AND c.id = $2::uuid AND c.channel = 'WEB_CHAT' AND ${visibleChatSql('c')}`,
      [session.tenantId, id],
    )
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
  const res = await tx.query(
    `SELECT 1 FROM conversation c WHERE c.tenant_id = $1::uuid AND c.id = $2::uuid AND c.channel = 'WEB_CHAT' AND ${visibleChatSql('c')} FOR UPDATE`,
    [session.tenantId, id],
  )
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
