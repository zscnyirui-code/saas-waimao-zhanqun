// D3-05 / A6-06: send a queued reply or alert inside the member's request, after the queueing transaction committed. The row
// is claimed first and its id is the provider's idempotency key, so it is handed over once; SENT only with a message id.
import { sendResendMail } from '@platform/adapters'
import type { Db } from '@platform/db'
import type { AdminSession } from '@/server/session'
import { resendConfig } from '@/server/verification-mail'

type Tx = Parameters<Parameters<Db['asTenant']>[1]>[0]

export interface DispatchResult {
  readonly status: string
  readonly deliveryEnvironment: 'LIVE' | 'SANDBOX_QUEUE'
  readonly failureReason: string | null
}

const UNSENT: DispatchResult = { status: 'QUEUED', deliveryEnvironment: 'SANDBOX_QUEUE', failureReason: null }

/** Sender address is the platform's verified one (shown under the merchant's name); replies go to the merchant's mailbox. */
export async function replySenderInTx(tx: Tx, fallbackFrom: string): Promise<{ readonly fromEmail: string; readonly replyToEmail: string | null }> {
  const res = await tx.query<{ reply_to: string | null }>(
    `SELECT coalesce((SELECT reply_to_email FROM inquiry_setting WHERE tenant_id = app_tenant_id()),
                     (SELECT email FROM user_account WHERE id = app_user_id())) AS reply_to`,
  )
  return { fromEmail: (senderAddress() ?? fallbackFrom).toLowerCase(), replyToEmail: res.rows[0]?.reply_to?.toLowerCase() ?? null }
}

function senderAddress(): string | null {
  const configured = resendConfig()?.from
  return configured ? (configured.match(/<([^>]+)>/)?.[1] ?? configured) : null
}

/** A timeout, dropped connection or provider fault does not say the mail was not accepted. */
export const MAYBE_ACCEPTED = '^(provider_unreachable|provider_rejected:5)'

/** A resend of such a failure reuses the first row's key, so the provider does not deliver the same mail twice. A resend to
 *  another address is a different message and keeps its own key. */
export async function replyKeyInTx(tx: Tx, outboundId: string): Promise<string> {
  const res = await tx.query<{ id: string }>(
    `WITH RECURSIVE chain AS (
       SELECT id, idempotency_key, to_email, 0 AS depth FROM outbound_message WHERE tenant_id = app_tenant_id() AND id = $1::uuid
       UNION ALL
       SELECT p.id, p.idempotency_key, p.to_email, c.depth + 1
         FROM chain c
         JOIN outbound_message p ON p.tenant_id = app_tenant_id() AND c.idempotency_key = 'resend:' || p.id
          AND p.to_email = c.to_email AND p.status = 'FAILED' AND p.failure_reason ~ $2)
     SELECT id FROM chain ORDER BY depth DESC LIMIT 1`,
    [outboundId, MAYBE_ACCEPTED],
  )
  return res.rows[0]?.id ?? outboundId
}

async function alertKeyInTx(tx: Tx, deliveryId: string): Promise<string> {
  const res = await tx.query<{ id: string }>(
    `WITH RECURSIVE chain AS (
       SELECT id, fallback_of_id, 0 AS depth FROM notification_delivery WHERE tenant_id = app_tenant_id() AND id = $1::uuid
       UNION ALL
       SELECT p.id, p.fallback_of_id, c.depth + 1
         FROM chain c
         JOIN notification_delivery p ON p.tenant_id = app_tenant_id() AND p.id = c.fallback_of_id
          AND p.status = 'FAILED' AND p.error ~ $2)
     SELECT id FROM chain ORDER BY depth DESC LIMIT 1`,
    [deliveryId, MAYBE_ACCEPTED],
  )
  return res.rows[0]?.id ?? deliveryId
}

export async function dispatchQueuedReply(db: Db, session: AdminSession, outboundId: string): Promise<DispatchResult> {
  const config = resendConfig()
  if (!config) return UNSENT
  const memberCtx = { ...session, actor: 'MEMBER' } as const

  const claimed = await db.asTenant(memberCtx, async (tx) => {
    const res = await tx.query<{ from_name: string | null; to_email: string; reply_to_email: string | null; subject: string; body_text: string }>(
      `SELECT * FROM d3_claim_outbound_reply($1::uuid, 'resend')`,
      [outboundId],
    )
    const row = res.rows[0]
    return row && { ...row, ...(await replySenderInTx(tx, '')), replyTo: row.reply_to_email, key: await replyKeyInTx(tx, outboundId) }
  })
  if (claimed) {
    const name = (claimed.from_name ?? '').replace(/["<>\r\n]/g, '').trim()
    const result = await sendResendMail(config.apiKey, {
      from: name ? `"${name}" <${claimed.fromEmail}>` : claimed.fromEmail,
      to: claimed.to_email,
      replyTo: claimed.replyTo ?? claimed.replyToEmail,
      subject: claimed.subject,
      text: claimed.body_text,
      idempotencyKey: claimed.key,
    })
    await db.asTenant(memberCtx, async (tx) => {
      await tx.query('SELECT d3_record_outbound_result($1::uuid, $2, $3)', [
        outboundId,
        'messageId' in result ? result.messageId : null,
        'failure' in result ? result.failure : null,
      ])
      // Only an accepted mail answers the inquiry. The first-reply time is set by the database (migration 1003).
      if ('messageId' in result) {
        await tx.query(
          `UPDATE inquiry SET status = 'IN_PROGRESS'
            WHERE tenant_id = app_tenant_id() AND status = 'NEW'
              AND id = (SELECT inquiry_id FROM outbound_message WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND status = 'SENT')`,
          [outboundId],
        )
      }
    })
  }

  const row = await db.asTenant({ ...memberCtx, readOnly: true }, async (tx) => {
    const res = await tx.query<{ status: string; failure_reason: string | null }>(
      'SELECT status, failure_reason FROM outbound_message WHERE tenant_id = app_tenant_id() AND id = $1::uuid',
      [outboundId],
    )
    return res.rows[0]
  })
  return row ? { status: row.status, deliveryEnvironment: 'LIVE', failureReason: row.failure_reason } : UNSENT
}

/** The member's own queued email alert: same claim-send-store, on the columns notification_delivery already has. */
export async function dispatchQueuedAlert(db: Db, session: AdminSession, deliveryId: string): Promise<DispatchResult> {
  const config = resendConfig()
  if (!config) return UNSENT
  const memberCtx = { ...session, actor: 'MEMBER' } as const

  const claimed = await db.asTenant(memberCtx, async (tx) => {
    const res = await tx.query<{ email: string | null }>(
      `UPDATE notification_delivery d SET provider = 'resend', attempts = d.attempts + 1, not_before = now() + interval '2 minutes'
        WHERE d.tenant_id = app_tenant_id() AND d.id = $1::uuid AND d.status = 'QUEUED' AND d.channel = 'EMAIL'
          AND d.provider_message_id IS NULL AND (d.provider IS NULL OR d.not_before <= now())
          AND EXISTS (SELECT 1 FROM notification n WHERE n.tenant_id = d.tenant_id AND n.id = d.notification_id AND n.user_id = app_user_id())
          AND NOT EXISTS (SELECT 1 FROM suppression_list s JOIN user_account u ON lower(u.email) = s.email
                           WHERE s.tenant_id = d.tenant_id AND u.id = app_user_id())
        RETURNING (SELECT email FROM user_account WHERE id = app_user_id()) AS email`,
      [deliveryId],
    )
    const email = res.rows[0]?.email
    return email ? { email, key: await alertKeyInTx(tx, deliveryId) } : undefined
  })
  if (claimed) {
    const result = await sendResendMail(config.apiKey, {
      from: config.from,
      to: claimed.email,
      subject: 'Inquiry alert / 询盘提醒',
      text: 'You have an inquiry alert. Sign in to your workspace and open Inquiries to see it.\n你有一条询盘提醒，请登录商户后台，在“询盘”中查看。',
      idempotencyKey: claimed.key,
    })
    await db.asTenant(memberCtx, (tx) =>
      'messageId' in result
        ? tx.query(
            `UPDATE notification_delivery SET status = 'SENT', provider_message_id = $2
              WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND status = 'QUEUED'`,
            [deliveryId, result.messageId],
          )
        : tx.query(
            `UPDATE notification_delivery SET status = 'FAILED', error_code = 'provider_rejected', error = left($2, 2000)
              WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND status = 'QUEUED'`,
            [deliveryId, result.failure],
          ),
    )
  }

  const row = await db.asTenant({ ...memberCtx, readOnly: true }, async (tx) => {
    const res = await tx.query<{ status: string; error: string | null }>(
      'SELECT status, error FROM notification_delivery WHERE tenant_id = app_tenant_id() AND id = $1::uuid',
      [deliveryId],
    )
    return res.rows[0]
  })
  return row ? { status: row.status, deliveryEnvironment: 'LIVE', failureReason: row.error } : UNSENT
}
