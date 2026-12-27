// D3-09 follow-up reminders and the D3-10 daily send counter. A reply that went out 3, 7 or 14 days ago with nothing after it
// gets one FOLLOW_UP task unless the buyer has written since (idempotent per reply and stage); the list is brought up to date when the member opens Inquiries.
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import type { AdminSession } from '@/server/session'

type Tx = Parameters<Parameters<Db['asTenant']>[1]>[0]

export interface FollowUpReminder {
  readonly id: string
  readonly inquiryId: string
  readonly buyer: string
  readonly stageDays: number
  readonly sentAt: string
  readonly draft: { readonly language: string; readonly subject: string; readonly body: string }
}

export interface FollowUpSnapshot {
  readonly reminders: readonly FollowUpReminder[]
  readonly sending: { readonly sentToday: number; readonly dailyLimit: number; readonly paused: boolean }
}

interface DueRow {
  draft_id: string
  inquiry_id: string
  buyer: string
  language: string
  sent_at: Date
  stage: number
}

/** Members who may reply; a salesperson limited to own inquiries only sees those. */
async function ownOnly(tx: Tx): Promise<boolean> {
  const row = (
    await tx.query<{ can_reply: boolean; own_only: boolean }>(
      `SELECT app_member_can(app_tenant_id(), 'inquiry.reply', 'write') AS can_reply,
              (m.role = 'SALES' AND t.sales_sees_own_inquiries_only) AS own_only
         FROM membership m JOIN tenant t ON t.id = m.tenant_id
        WHERE m.tenant_id = app_tenant_id() AND m.user_id = app_user_id() AND m.status = 'ACTIVE'`,
    )
  ).rows[0]
  if (!row?.can_reply) throw new AppError('forbidden', 'insufficient permission to follow up on inquiries')
  return row.own_only
}

/** A fixed, promise-free text (D3-02); the member edits it before sending. */
function followUpDraft(language: string, sentAt: Date) {
  const date = sentAt.toISOString().slice(0, 10)
  return language.startsWith('zh')
    ? { language, subject: '跟进：您的询盘', body: `您好：\n\n想跟进一下我们 ${date} 就您的询盘发出的回复。如有疑问或需要更多资料，请直接回复本邮件。\n\n此致` }
    : {
        language: 'en',
        subject: 'Following up on your inquiry',
        body: `Hello,\n\nI am following up on the reply we sent on ${date} about your inquiry. If you have any questions or need more details, just reply to this email.\n\nBest regards`,
      }
}

export function syncFollowUps(db: Db, session: AdminSession): Promise<FollowUpSnapshot> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const mine = await ownOnly(tx)
    // The latest reply that did not bounce or fail; if that one is still queued, nothing has gone out to wait on.
    const due = (
      await tx.query<DueRow>(
        `WITH last AS (
           SELECT DISTINCT ON (d.inquiry_id) d.id, d.inquiry_id, d.language, d.sent_at, o.status AS mail_status
             FROM reply_draft d
             LEFT JOIN outbound_message o ON o.tenant_id = d.tenant_id AND o.reply_draft_id = d.id
            WHERE d.tenant_id = app_tenant_id() AND d.status = 'SENT'
              AND coalesce(o.status, '') NOT IN ('FAILED', 'BOUNCED', 'SUPPRESSED')
            ORDER BY d.inquiry_id, d.sent_at DESC)
         SELECT l.id AS draft_id, l.inquiry_id, coalesce(i.buyer_name, i.buyer_company, i.buyer_email, '') AS buyer, l.language, l.sent_at,
                CASE WHEN l.sent_at <= now() - interval '14 days' THEN 14 WHEN l.sent_at <= now() - interval '7 days' THEN 7 ELSE 3 END AS stage
           FROM last l
           JOIN inquiry i ON i.tenant_id = app_tenant_id() AND i.id = l.inquiry_id
          WHERE l.sent_at <= now() - interval '3 days' AND coalesce(l.mail_status, '') NOT IN ('QUEUED', 'COMPLAINED')
            AND i.is_test = false AND i.status NOT IN ('WON', 'LOST', 'SPAM')
            AND NOT EXISTS (SELECT 1 FROM inbound_message b WHERE b.tenant_id = app_tenant_id() AND b.inquiry_id = l.inquiry_id
                              AND NOT b.automatic AND b.received_at > l.sent_at)
            AND (NOT $1::boolean OR i.assignee_id = app_user_id())
            AND NOT EXISTS (SELECT 1 FROM task k WHERE k.tenant_id = i.tenant_id AND k.status = 'DONE'
                              AND k.idempotency_key LIKE 'followup:' || l.id::text || ':%')
          ORDER BY l.sent_at
          LIMIT 50`,
        [mine],
      )
    ).rows

    const keys = due.map((row) => `followup:${row.draft_id}:${row.stage}d`)
    // Replied again, closed, or moved on to the next stage: the old reminder is withdrawn
    await tx.query(
      `UPDATE task k SET status = 'CANCELLED'
        WHERE k.tenant_id = app_tenant_id() AND k.kind = 'FOLLOW_UP' AND k.status = 'OPEN' AND k.idempotency_key LIKE 'followup:%'
          AND NOT (k.idempotency_key = ANY($1::text[]))
          AND (NOT $2::boolean OR EXISTS (SELECT 1 FROM inquiry i WHERE i.tenant_id = k.tenant_id AND i.id = k.inquiry_id AND i.assignee_id = app_user_id()))`,
      [keys, mine],
    )
    const reminders: FollowUpReminder[] = []
    for (const [index, row] of due.entries()) {
      const task = (
        await tx.query<{ id: string }>(
          `INSERT INTO task (tenant_id, kind, title, due_at, inquiry_id, idempotency_key)
           VALUES (app_tenant_id(), 'FOLLOW_UP', $1, $2::timestamptz + make_interval(days => $3::int), $4::uuid, $5)
           ON CONFLICT (tenant_id, idempotency_key) DO UPDATE SET status = 'OPEN' WHERE task.status <> 'DONE'
           RETURNING id`,
          [`Follow up: no news ${row.stage} days after the reply`, row.sent_at, row.stage, row.inquiry_id, keys[index]],
        )
      ).rows[0]
      if (!task) continue
      reminders.push({
        id: task.id,
        inquiryId: row.inquiry_id,
        buyer: row.buyer,
        stageDays: row.stage,
        sentAt: row.sent_at.toISOString(),
        draft: followUpDraft(row.language, row.sent_at),
      })
    }

    const sending = (
      await tx.query<{ sent_today: number; daily_limit: number; paused: boolean }>(
        `SELECT s.sent_today, s.daily_limit,
                EXISTS (SELECT 1 FROM inquiry_setting p WHERE p.tenant_id = app_tenant_id() AND p.sending_paused_at IS NOT NULL) AS paused
           FROM d3_daily_send_state(app_tenant_id()) s`,
      )
    ).rows[0]
    return {
      reminders,
      sending: { sentToday: sending?.sent_today ?? 0, dailyLimit: sending?.daily_limit ?? 0, paused: sending?.paused ?? false },
    }
  })
}

/** `dismiss` stops reminders for that reply; `draft` stores the follow-up text as the inquiry's reply draft. */
export async function actOnFollowUp(db: Db, session: AdminSession, taskId: string, action: 'dismiss' | 'draft') {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const mine = await ownOnly(tx)
    const row = (
      await tx.query<{ inquiry_id: string; language: string; sent_at: Date }>(
        `SELECT k.inquiry_id, d.language, d.sent_at
           FROM task k
           JOIN inquiry i ON i.tenant_id = k.tenant_id AND i.id = k.inquiry_id
           JOIN reply_draft d ON d.tenant_id = k.tenant_id AND d.inquiry_id = k.inquiry_id AND d.id::text = split_part(k.idempotency_key, ':', 2)
          WHERE k.tenant_id = app_tenant_id() AND k.id = $1::uuid AND k.kind = 'FOLLOW_UP' AND k.status = 'OPEN'
            AND (NOT $2::boolean OR i.assignee_id = app_user_id())
          FOR UPDATE OF k`,
        [taskId, mine],
      )
    ).rows[0]
    if (!row) throw new AppError('not_found', 'follow-up reminder not found')

    if (action === 'dismiss') {
      await tx.query(`UPDATE task SET status = 'DONE' WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [taskId])
    } else {
      const draft = followUpDraft(row.language, row.sent_at)
      // An unsent draft the member already has is kept as it is
      await tx.query(
        `INSERT INTO reply_draft (tenant_id, inquiry_id, author_type, tone, language, subject, body, idempotency_key, created_by)
         SELECT app_tenant_id(), $1::uuid, 'USER', 'FOLLOW_UP', $2, $3, $4, $5, app_user_id()
          WHERE NOT EXISTS (SELECT 1 FROM reply_draft WHERE tenant_id = app_tenant_id() AND inquiry_id = $1::uuid AND status = 'DRAFT')
         ON CONFLICT (tenant_id, idempotency_key) DO NOTHING`,
        [row.inquiry_id, draft.language, draft.subject, draft.body, `followup:${taskId}`],
      )
    }
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES (app_tenant_id(), 'USER', app_user_id(), $1, 'TASK', $2::uuid, jsonb_build_object('inquiryId', $3::text))`,
      [action === 'dismiss' ? 'inquiry.followup_dismissed' : 'inquiry.followup_drafted', taskId, row.inquiry_id],
    )
    return { inquiryId: row.inquiry_id }
  })
}
