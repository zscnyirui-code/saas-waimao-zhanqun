// D1-04 / D2-03 / D2-09 / D3-10: quarantine review, spam marking and undo, and re-queueing failed deliveries.
// Everything runs as the signed-in member (DB_ENTRY=admin), so RLS, column grants and the mail triggers apply.

import { createHash } from 'node:crypto'
import { AppError, type inquiryMachine, type Role } from '@platform/core'
import type { Db } from '@platform/db'
import { z } from 'zod'
import { dispatchQueuedAlert, dispatchQueuedReply, MAYBE_ACCEPTED, replyKeyInTx } from '@/server/reply-dispatch'
import type { AdminSession } from '@/server/session'
import { resendConfig } from '@/server/verification-mail'
import { recordReplyDiscard } from './ai-confirmation'
import { assertClaimed } from './inquiry-claim'
import { FROM_REPLY_BOX, mayHaveArrived, replyOrder, STUCK } from './reply-order'

type Tx = Parameters<Parameters<Db['asTenant']>[1]>[0]

export const releaseSchema = z.strictObject({ sourceBox: z.literal('quarantine'), targetBox: z.literal('inbox'), restore: z.literal(true).optional() })

export const spamSchema = z.union([
  z.strictObject({ sourceBox: z.literal('quarantine'), confirmSpam: z.literal(true), addToSuppression: z.boolean() }),
  z.strictObject({
    mode: z.enum(['ARCHIVE_ONLY', 'BLOCK_SENDER_EMAIL', 'BLOCK_SENDER_DOMAIN']),
    reasonCode: z.enum(['UNSOLICITED_SEO_AD', 'PHISHING_SCAM', 'COMPETITOR_SCRAPING', 'MALICIOUS_ATTACHMENT']),
    blockTarget: z.string().max(320).nullable().optional(),
    note: z.string().max(500).optional(),
  }),
])

export const resendSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('original') }),
  z.strictObject({ mode: z.literal('fallback'), fallbackEmail: z.string().trim().toLowerCase().pipe(z.email().max(320)) }),
])

export const retrySchema = z.strictObject({ channel: z.string().min(1).max(20) })

/** Why a resend was refused; the pages turn each into a sentence. */
export type ResendRefusal =
  | 'not_failed'
  | 'suppressed'
  | 'auto_mail'
  | 'fallback_unsupported'
  | 'channel_unsupported'
  | 'already_resent'
  | 'newer_reply_sent'
  | 'sending_paused'
  | 'quarantined'

async function viewer(tx: Tx) {
  const row = (
    await tx.query<{ role: Role; can_view: boolean; can_reply: boolean; sales_own_only: boolean }>(
      `SELECT m.role,
              app_member_can(app_tenant_id(), 'inquiry.view', 'read') AS can_view,
              app_member_can(app_tenant_id(), 'inquiry.reply', 'write') AS can_reply,
              t.sales_sees_own_inquiries_only AS sales_own_only
         FROM membership m
         JOIN tenant t ON t.id = m.tenant_id
        WHERE m.tenant_id = app_tenant_id() AND m.user_id = app_user_id()
          AND m.status = 'ACTIVE' AND t.status IN ('ONBOARDING', 'ACTIVE')`,
    )
  ).rows[0]
  if (!row?.can_view) throw new AppError('forbidden', 'insufficient permission to access inquiries')
  return { canReply: row.can_reply, ownOnly: row.role === 'SALES' && row.sales_own_only, piiRedacted: row.role === 'VIEWER' }
}

/** Runs `work` with the inquiry row locked, after the reply permission and the own-rows rule. */
function onInquiry<T>(
  db: Db,
  session: AdminSession,
  inquiryId: string,
  work: (tx: Tx, inquiry: { status: string; held: boolean; email: string | null }) => Promise<T>,
): Promise<T> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const ctx = await viewer(tx)
    if (!ctx.canReply) throw new AppError('forbidden', 'insufficient permission to update inquiry')
    const row = (
      await tx.query<{ status: string; held_for_review: boolean; buyer_email: string | null; assignee_id: string | null }>(
        `SELECT status, held_for_review, buyer_email, assignee_id FROM inquiry
          WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND is_test = false FOR UPDATE`,
        [inquiryId],
      )
    ).rows[0]
    if (!row || (ctx.ownOnly && row.assignee_id !== session.userId)) throw new AppError('not_found', 'inquiry not found')
    return work(tx, { status: row.status, held: row.held_for_review, email: row.buyer_email?.trim().toLowerCase() || null })
  })
}

async function addEvent(tx: Tx, inquiryId: string, type: 'STATUS_CHANGE' | 'RISK_FLAG', payload: Record<string, unknown>): Promise<string> {
  const res = await tx.query<{ id: string }>(
    `INSERT INTO inquiry_event (tenant_id, inquiry_id, actor_type, actor_id, type, payload)
     VALUES (app_tenant_id(), $1::uuid, 'USER', app_user_id(), $2, $3::jsonb) RETURNING id`,
    [inquiryId, type, JSON.stringify(payload)],
  )
  return res.rows[0]?.id ?? ''
}

async function audit(tx: Tx, inquiryId: string, action: string, metadata: Record<string, unknown>): Promise<void> {
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
     VALUES (app_tenant_id(), 'USER', app_user_id(), $2, 'INQUIRY', $1::uuid, $3::jsonb)`,
    [inquiryId, action, JSON.stringify(metadata)],
  )
}

async function changeStatus(tx: Tx, inquiryId: string, from: string, to: InquiryState, extra: Record<string, unknown> = {}): Promise<string> {
  await tx.query('UPDATE inquiry SET status = $2 WHERE tenant_id = app_tenant_id() AND id = $1::uuid', [inquiryId, to])
  await audit(tx, inquiryId, 'inquiry.status_changed', { from, to })
  return addEvent(tx, inquiryId, 'STATUS_CHANGE', { from, to, ...extra })
}

/**
 * Returns the id of the entry this block relies on: the one added now, or one an earlier spam mark added.
 * Null when the merchant listed the address some other way, so that no undo removes it.
 */
async function suppress(tx: Tx, email: string): Promise<string | null> {
  const res = await tx.query<{ id: string }>(
    `INSERT INTO suppression_list (tenant_id, email, reason, created_by)
     VALUES (app_tenant_id(), $1, 'MANUAL', app_user_id())
     ON CONFLICT (tenant_id, email) DO NOTHING RETURNING id`,
    [email],
  )
  if (res.rows[0]) return res.rows[0].id
  const shared = await tx.query<{ id: string }>(
    `SELECT s.id FROM suppression_list s
      WHERE s.tenant_id = app_tenant_id() AND s.email = $1
        AND EXISTS (SELECT 1 FROM inquiry_event e WHERE e.tenant_id = s.tenant_id AND e.payload->>'suppressionId' = s.id::text)`,
    [email],
  )
  return shared.rows[0]?.id ?? null
}

// ---------------------------------------------------------------- quarantine

/**
 * The status the pages show. An inquiry held for review is stored as SPAM (nothing goes out, reports leave it out), but it
 * is not spam until a member confirms that, and the database keeps its normal deletion date until then.
 */
export const SHOWN_STATUS_SQL = `CASE WHEN inquiry.held_for_review THEN 'QUARANTINED' ELSE inquiry.status END`

/** Ends the review: from here on it is spam. */
const confirmAsSpam = (tx: Tx, inquiryId: string) =>
  tx.query('UPDATE inquiry SET held_for_review = false WHERE tenant_id = app_tenant_id() AND id = $1::uuid', [inquiryId])

const HIT_REASONS: Readonly<Record<string, string>> = {
  honeypot_triggered: 'HONEYPOT_TRIGGERED',
  disposable_or_invalid_email_domain: 'DISPOSABLE_DOMAIN',
  invalid_mx_record: 'DISPOSABLE_DOMAIN',
  excessive_outbound_links: 'LINK_FLOOD',
  multiple_outbound_links: 'LINK_FLOOD',
  promotional_spam_keywords: 'SUSPICIOUS_CONTENT',
  turnstile_failed: 'SUSPICIOUS_CONTENT',
  ip_rate_limited: 'SUSPICIOUS_CONTENT',
}

function hitReason(reasons: unknown, score: number | null): string {
  for (const reason of Array.isArray(reasons) ? reasons : []) {
    const code = HIT_REASONS[String(reason)]
    if (code) return code
  }
  return score === null ? 'MARKED_BY_MEMBER' : 'HIGH_RISK_SCORE'
}

const redactContacts = (text: string): string => text.replace(/[^\s@]+@[^\s@]+\.[A-Za-z]{2,}/g, '***@***').replace(/\+?\d[\d ()-]{6,}\d/g, '***')

export async function listQuarantine(db: Db, session: AdminSession) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const ctx = await viewer(tx)
    // A confirmation counts only for the current stay in SPAM: marking again after a release shows the row again.
    const res = await tx.query<{
      id: string
      buyer_name: string | null
      buyer_company: string | null
      buyer_country: string | null
      buyer_email: string | null
      message: string
      spam_score: string | null
      spam_reasons: unknown
      received_at: Date
    }>(
      `SELECT i.id, i.buyer_name, i.buyer_company, i.buyer_country::text AS buyer_country, i.buyer_email, i.message,
              i.spam_score, i.spam_reasons, i.received_at
         FROM inquiry i
        WHERE i.tenant_id = app_tenant_id() AND i.status = 'SPAM' AND i.is_test = false
          AND ($1::boolean = false OR i.assignee_id = app_user_id())
          AND NOT EXISTS (
            SELECT 1 FROM inquiry_event c
             WHERE c.tenant_id = i.tenant_id AND c.inquiry_id = i.id AND c.type = 'RISK_FLAG' AND c.payload->>'kind' = 'inquiry.spam_confirmed'
               AND c.created_at >= coalesce((SELECT max(s.created_at) FROM inquiry_event s
                     WHERE s.tenant_id = i.tenant_id AND s.inquiry_id = i.id AND s.type = 'STATUS_CHANGE' AND s.payload->>'to' = 'SPAM'), i.received_at))
        ORDER BY i.received_at DESC, i.id DESC
        LIMIT 100`,
      [ctx.ownOnly],
    )
    return {
      box: 'quarantine' as const,
      items: res.rows.map((r) => {
        const score = r.spam_score === null ? null : Number(r.spam_score)
        const clean = (text: string) => (ctx.piiRedacted ? redactContacts(text) : text)
        return {
          id: r.id,
          box: 'quarantine' as const,
          status: 'SPAM' as const,
          sourceRegion: r.buyer_country?.trim() ?? null,
          buyerName: r.buyer_name ? clean(r.buyer_name) : null,
          buyerCompany: r.buyer_company ? clean(r.buyer_company) : null,
          buyerEmail: ctx.piiRedacted ? null : r.buyer_email,
          messagePreview: clean(r.message).slice(0, 120),
          riskScore: score === null ? null : Math.round(score * 100),
          hitReasonCode: hitReason(r.spam_reasons, score),
          receivedAtIso: r.received_at.toISOString(),
        }
      }),
    }
  })
}

export function releaseInquiry(db: Db, session: AdminSession, inquiryId: string, restore: boolean = false) {
  return onInquiry(db, session, inquiryId, async (tx, inquiry) => {
    if (inquiry.status !== 'SPAM') throw new AppError('conflict', 'inquiry is not in quarantine')
    await leaveSpam(tx, inquiryId, restore)
    // "not spam" also unblocks this sender
    if (inquiry.email) {
      await tx.query(
        `DELETE FROM inquiry_sender_block
          WHERE tenant_id = app_tenant_id() AND ((kind = 'EMAIL' AND value = $1) OR (kind = 'DOMAIN' AND value = split_part($1, '@', 2)))`,
        [inquiry.email],
      )
    }
    return { released: true as const }
  })
}

// ---------------------------------------------------------------- spam

export function confirmQuarantinedSpam(db: Db, session: AdminSession, inquiryId: string, addToSuppression: boolean) {
  return onInquiry(db, session, inquiryId, async (tx, inquiry) => {
    if (inquiry.status !== 'SPAM') throw new AppError('conflict', 'inquiry is not in quarantine')
    const suppressionId = addToSuppression && inquiry.email ? await suppress(tx, inquiry.email) : null
    if (inquiry.held) await confirmAsSpam(tx, inquiryId)
    await addEvent(tx, inquiryId, 'RISK_FLAG', { kind: 'inquiry.spam_confirmed', ...(suppressionId ? { suppressionId } : {}) })
    await audit(tx, inquiryId, 'inquiry.spam_confirmed', { addToSuppression })
    const entry =
      addToSuppression && inquiry.email
        ? (
            await tx.query<{ id: string; created_at: Date }>('SELECT id, created_at FROM suppression_list WHERE tenant_id = app_tenant_id() AND email = $1', [
              inquiry.email,
            ])
          ).rows[0]
        : undefined
    const [local = '', domain = ''] = (inquiry.email ?? '').split('@')
    return {
      confirmedSpam: true as const,
      suppressionAdded: Boolean(entry),
      suppression: entry
        ? {
            id: entry.id,
            recipientEmailSha256: createHash('sha256')
              .update(inquiry.email ?? '', 'utf8')
              .digest('hex'),
            maskedHint: `${local.slice(0, Math.min(2, local.length - 1))}***@${domain}`,
            reason: 'SPAM_COMPLAINT' as const,
            createdAtIso: entry.created_at.toISOString(),
          }
        : null,
    }
  })
}

/** The marking event of the current stay in SPAM. */
type InquiryState = (typeof inquiryMachine.states)[number]

const RESTORE_AFTER_NEW: Readonly<Record<string, readonly InquiryState[]>> = {
  IN_PROGRESS: ['IN_PROGRESS'],
  QUOTED: ['QUOTED'],
  LOST: ['LOST'],
  NEGOTIATING: ['IN_PROGRESS', 'NEGOTIATING'],
  WON: ['IN_PROGRESS', 'WON'],
}

/**
 * Back along moves the state machine allows: SPAM only returns to NEW, the rest follows from there. With `restore`,
 * it goes on to the status the last move into spam came from; NEW when nothing recorded one (screened on arrival).
 */
async function leaveSpam(tx: Tx, inquiryId: string, restore: boolean): Promise<InquiryState> {
  const { rows } = await tx.query<{ from: string | null }>(
    `SELECT payload->>'from' AS "from" FROM inquiry_event
      WHERE tenant_id = app_tenant_id() AND inquiry_id = $1::uuid AND type = 'STATUS_CHANGE' AND payload->>'to' = 'SPAM'
      ORDER BY created_at DESC LIMIT 1`,
    [inquiryId],
  )
  const earlier = restore ? (rows[0]?.from ?? 'NEW') : 'NEW'
  let from: InquiryState = 'SPAM'
  for (const to of ['NEW', ...(RESTORE_AFTER_NEW[earlier] ?? [])] as const) {
    await changeStatus(tx, inquiryId, from, to)
    from = to
  }
  return from
}

async function spamMark(tx: Tx, inquiryId: string): Promise<{ id: string } | undefined> {
  return (
    await tx.query<{ id: string }>(
      `SELECT id FROM inquiry_event
        WHERE tenant_id = app_tenant_id() AND inquiry_id = $1::uuid AND type = 'STATUS_CHANGE' AND payload->>'to' = 'SPAM'
        ORDER BY created_at DESC LIMIT 1`,
      [inquiryId],
    )
  ).rows[0]
}

export function markSpam(
  db: Db,
  session: AdminSession,
  inquiryId: string,
  input: { readonly mode: 'ARCHIVE_ONLY' | 'BLOCK_SENDER_EMAIL' | 'BLOCK_SENDER_DOMAIN'; readonly reasonCode: string; readonly note?: string },
) {
  return onInquiry(db, session, inquiryId, async (tx, inquiry) => {
    const block = input.mode !== 'ARCHIVE_ONLY'
    if (block && !inquiry.email) throw new AppError('conflict', 'inquiry has no sender address to block')
    const kind = input.mode === 'BLOCK_SENDER_DOMAIN' ? 'DOMAIN' : 'EMAIL'
    if (block && inquiry.email) {
      await tx.query(
        `INSERT INTO inquiry_sender_block (tenant_id, kind, value, inquiry_id, created_by)
         VALUES (app_tenant_id(), $1, $2, $3::uuid, app_user_id()) ON CONFLICT DO NOTHING`,
        [kind, kind === 'DOMAIN' ? inquiry.email.split('@')[1] : inquiry.email, inquiryId],
      )
    }
    // the do-not-send list holds single addresses, so a domain block adds nothing to it
    const suppressionId = input.mode === 'BLOCK_SENDER_EMAIL' && inquiry.email ? await suppress(tx, inquiry.email) : null
    const details = {
      reasonCode: input.reasonCode,
      ...(input.note ? { note: input.note } : {}),
      ...(block ? { blocked: true, blockKind: kind } : {}),
      ...(suppressionId ? { suppressionId } : {}),
    }
    let id: string
    if (inquiry.held) {
      await confirmAsSpam(tx, inquiryId)
      await audit(tx, inquiryId, 'inquiry.status_changed', { from: 'QUARANTINED', to: 'SPAM' })
      id = await addEvent(tx, inquiryId, 'STATUS_CHANGE', { from: 'QUARANTINED', to: 'SPAM', ...details })
    } else if (inquiry.status === 'SPAM') {
      const mark = (await spamMark(tx, inquiryId))?.id ?? null
      id = mark ?? inquiryId
      if (block) {
        // a repeated press records nothing new
        const recorded = await tx.query(
          `SELECT 1 FROM inquiry_event
            WHERE tenant_id = app_tenant_id() AND inquiry_id = $1::uuid AND payload->>'blocked' = 'true'
              AND payload->>'suppressionId' IS NOT DISTINCT FROM $3
              AND coalesce(payload->>'blockKind', 'EMAIL') = $4
              AND created_at >= coalesce((SELECT created_at FROM inquiry_event WHERE id = $2::uuid), '-infinity')`,
          [inquiryId, mark, suppressionId, kind],
        )
        if (!recorded.rows.length) {
          const eventId = await addEvent(tx, inquiryId, 'RISK_FLAG', { kind: 'inquiry.sender_blocked', ...details })
          await audit(tx, inquiryId, 'inquiry.sender_blocked', { reasonCode: input.reasonCode, eventId, suppressionId })
        }
      }
    } else {
      id = await changeStatus(tx, inquiryId, inquiry.status, 'SPAM', details)
    }
    return { spamAction: { id, undoAvailable: true } }
  })
}

export function undoSpam(db: Db, session: AdminSession, inquiryId: string, restore: boolean = false) {
  return onInquiry(db, session, inquiryId, async (tx, inquiry) => {
    if (inquiry.status !== 'SPAM') throw new AppError('conflict', 'inquiry is not marked as spam')
    const mark = await spamMark(tx, inquiryId)
    await tx.query('DELETE FROM inquiry_sender_block WHERE tenant_id = app_tenant_id() AND inquiry_id = $1::uuid', [inquiryId])
    if (mark) {
      // only the entries this mark relied on and no other inquiry still marked as spam relies on;
      // the RLS policy limits deletion to manual ones
      await tx.query(
        `DELETE FROM suppression_list s
          WHERE s.tenant_id = app_tenant_id()
            AND NOT EXISTS (
              SELECT 1 FROM inquiry_event o
                JOIN inquiry i ON i.tenant_id = o.tenant_id AND i.id = o.inquiry_id AND i.status = 'SPAM'
               WHERE o.tenant_id = s.tenant_id AND o.inquiry_id <> $1::uuid AND o.payload->>'suppressionId' = s.id::text
                 AND o.created_at >= coalesce((SELECT max(c.created_at) FROM inquiry_event c
                       WHERE c.tenant_id = o.tenant_id AND c.inquiry_id = o.inquiry_id AND c.type = 'STATUS_CHANGE' AND c.payload->>'to' = 'SPAM'), i.received_at))
            AND s.id::text IN (
            SELECT e.payload->>'suppressionId' FROM inquiry_event e, inquiry_event m
             WHERE m.id = $2::uuid AND e.tenant_id = app_tenant_id() AND e.inquiry_id = $1::uuid AND e.created_at >= m.created_at)`,
        [inquiryId, mark.id],
      )
    }
    // the plain undo returns it to NEW; "Not spam" asks for the status it had
    return { restored: true as const, status: await leaveSpam(tx, inquiryId, restore) }
  })
}

/** An active product of this workspace is linked to the inquiry, so that a reply draft has its facts */
export function linkInquiryProduct(db: Db, session: AdminSession, inquiryId: string, productId: string) {
  return onInquiry(db, session, inquiryId, async (tx) => {
    await assertClaimed(tx, inquiryId)
    const product = await tx.query("SELECT 1 FROM product WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND status = 'ACTIVE'", [productId])
    if (!product.rows.length) throw new AppError('not_found', 'product not found')
    await tx.query(
      `UPDATE inquiry SET product_ids = array_append(product_ids, $2::uuid)
        WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND NOT ($2::uuid = ANY(product_ids))`,
      [inquiryId, productId],
    )
    await audit(tx, inquiryId, 'inquiry.product_linked', { productId })
    return { linked: true as const }
  })
}

/** The member keeps their own text instead of the model's */
export function discardAiReply(db: Db, session: AdminSession, inquiryId: string) {
  return onInquiry(db, session, inquiryId, async (tx) => {
    await assertClaimed(tx, inquiryId)
    await recordReplyDiscard(tx, session.userId, inquiryId)
    return { discarded: true as const }
  })
}

// ---------------------------------------------------------------- resend and retry

export interface RequeuedDelivery {
  readonly deliveryId: string
  readonly targetEmail: string | null
  readonly delivery: {
    readonly id: string
    readonly channel: string
    readonly status: string
    readonly recipientMasked: string | null
    readonly attempts: number
    readonly updatedAtIso: string
  }
}

type Requeue = RequeuedDelivery | { readonly refused: ResendRefusal }

const DEAD = new Set(['FAILED', 'BOUNCED', 'SUPPRESSED', 'SKIPPED'])

function queued(id: string, status: string, email: string | null, at: Date): Requeue {
  // the new row has itself failed since: it has its own entry in the log, resend that one
  if (DEAD.has(status)) return { refused: 'already_resent' }
  return {
    deliveryId: id,
    targetEmail: email,
    delivery: {
      id,
      channel: 'email',
      status: status.toLowerCase(),
      recipientMasked: email?.replace(/^([^@]*)@/, (_all, local: string) => `${local.slice(0, Math.min(2, local.length - 1))}***@`) ?? null,
      attempts: 1,
      updatedAtIso: at.toISOString(),
    },
  }
}

async function requeueMail(tx: Tx, inquiryId: string, deliveryId: string, fallbackEmail: string | null): Promise<Requeue | null> {
  const failed = (
    await tx.query<{
      kind: string
      status: string
      to_email: string
      reply_draft_id: string | null
      provider: string | null
      failure_reason: string | null
      stuck: boolean
      created_at: Date
    }>(
      `SELECT kind, status, to_email, reply_draft_id, provider, failure_reason, created_at, ${STUCK} AS stuck FROM outbound_message WHERE tenant_id = app_tenant_id() AND inquiry_id = $1::uuid AND id = $2::uuid`,
      [inquiryId, deliveryId],
    )
  ).rows[0]
  if (!failed) return null
  if (failed.kind === 'REPLY') await assertClaimed(tx, inquiryId)

  // One resend per failed message: a second press finds the first one (the inquiry row lock orders them).
  const key = `resend:${deliveryId}`
  const existing = (
    await tx.query<{ id: string; status: string; to_email: string; stuck: boolean; created_at: Date }>(
      `SELECT id, status, to_email, created_at, ${STUCK} AS stuck FROM outbound_message WHERE tenant_id = app_tenant_id() AND idempotency_key = $1`,
      [key],
    )
  ).rows[0]
  // a copy still waiting is about to be sent by this press, so it is checked like a new one
  if (existing && existing.status !== 'QUEUED') return queued(existing.id, existing.status, existing.to_email, existing.created_at)

  // the buyer has a later reply by now: sending this one again would hand them the outdated answer
  const replaced = async (copy: string): Promise<boolean> => {
    const replies = (
      await tx.query<{
        id: string
        status: string
        idempotency_key: string | null
        failure_reason: string | null
        provider: string | null
        at: string
        stuck: boolean
        from_reply_box: boolean
      }>(
        `SELECT id, status, idempotency_key, failure_reason, provider, (extract(epoch FROM created_at) * 1000000)::bigint::text AS at,
                ${STUCK} AS stuck, ${FROM_REPLY_BOX} AS from_reply_box
           FROM outbound_message WHERE tenant_id = app_tenant_id() AND inquiry_id = $1::uuid AND kind = 'REPLY'`,
        [inquiryId],
      )
    ).rows
    const order = replyOrder(replies.map((r) => ({ id: r.id, idempotencyKey: r.idempotency_key, at: Number(r.at), fromReplyBox: r.from_reply_box })))
    // a later row the buyer cannot have (refused, or never handed over) replaces nothing
    return replies.some((r) => mayHaveArrived({ ...r, failureReason: r.failure_reason }) && order(r.id) > order(copy))
  }
  if (existing) {
    // a copy that has been waiting is judged as itself, so one for a removed member is replaced (below)
    if (existing.stuck && resendConfig() !== null) return requeueMail(tx, inquiryId, existing.id, null)
    if (await replaced(existing.id)) return { refused: 'newer_reply_sent' }
    return queued(existing.id, existing.status, existing.to_email, existing.created_at)
  }

  const unsent = failed.stuck && failed.kind === 'REPLY' && fallbackEmail === null && resendConfig() !== null
  if (!unsent && failed.status !== 'FAILED' && failed.status !== 'BOUNCED') {
    return { refused: failed.status === 'SUPPRESSED' ? 'suppressed' : 'not_failed' }
  }
  if (failed.kind !== 'REPLY' || !failed.reply_draft_id) return { refused: 'auto_mail' }
  if (await replaced(deliveryId)) return { refused: 'newer_reply_sent' }
  const target = fallbackEmail ?? failed.to_email
  const blocked = await tx.query('SELECT 1 FROM suppression_list WHERE tenant_id = app_tenant_id() AND email = $1', [target])
  if (blocked.rows.length) return { refused: 'suppressed' }
  const paused = await tx.query('SELECT 1 FROM inquiry_setting WHERE tenant_id = app_tenant_id() AND sending_paused_at IS NOT NULL')
  if (paused.rows.length) return { refused: 'sending_paused' }
  // the buyer was told to answer a person who has been removed since; an address the owner set stays
  const gone =
    (
      await tx.query(
        `SELECT 1 FROM outbound_message o JOIN user_account u ON lower(u.email) = o.reply_to_email
           JOIN membership m ON m.tenant_id = o.tenant_id AND m.user_id = u.id AND m.status <> 'ACTIVE'
          WHERE o.tenant_id = app_tenant_id() AND o.id = $1::uuid
            AND o.reply_to_email IS DISTINCT FROM (SELECT s.reply_to_email FROM inquiry_setting s WHERE s.tenant_id = o.tenant_id)`,
        [deliveryId],
      )
    ).rows.length > 0
  if (unsent) {
    // Never handed to the provider, under this key or an earlier one: close it and send a new one. Its addresses cannot be
    // edited. Claiming first lets only one press do this.
    const closable = gone && failed.provider === null && (await replyKeyInTx(tx, deliveryId)) === deliveryId
    const claim = closable ? await tx.query(`SELECT id FROM d3_claim_outbound_reply($1::uuid, 'resend')`, [deliveryId]) : null
    if (!claim?.rows.length) return queued(deliveryId, 'QUEUED', failed.to_email, failed.created_at)
    await tx.query(`SELECT d3_record_outbound_result($1::uuid, NULL, 'reply_to_removed')`, [deliveryId])
  }
  // what the provider may have accepted is resent as it was: it goes under the same key, which only takes the same mail
  const asItWas = target === failed.to_email && new RegExp(MAYBE_ACCEPTED).test(failed.failure_reason ?? '')

  // a draft is sent only once, so the resend carries a copy of it
  const draft = (
    await tx.query<{ id: string }>(
      `INSERT INTO reply_draft (tenant_id, inquiry_id, template_id, author_type, tone, language, subject, body, translation, translation_locale, attachments, created_by)
       SELECT tenant_id, inquiry_id, template_id, author_type, tone, language, subject, body, translation, translation_locale, attachments, app_user_id()
         FROM reply_draft WHERE tenant_id = app_tenant_id() AND id = $1::uuid
       RETURNING id`,
      [failed.reply_draft_id],
    )
  ).rows[0]
  const sent = (
    await tx.query<{ id: string; created_at: Date }>(
      `INSERT INTO outbound_message (tenant_id, inquiry_id, conversation_id, reply_draft_id, kind, from_email, from_name, to_email, reply_to_email,
                                     subject, body_text, body_html, attachments, idempotency_key, approved_by, approved_at)
       SELECT tenant_id, inquiry_id, conversation_id, $2::uuid, 'REPLY', from_email, from_name, $3,
              CASE WHEN $5 THEN (SELECT lower(email) FROM user_account WHERE id = app_user_id()) ELSE reply_to_email END,
              subject, body_text, body_html, attachments, $4, app_user_id(), now()
         FROM outbound_message WHERE tenant_id = app_tenant_id() AND id = $1::uuid
       RETURNING id, created_at`,
      [deliveryId, draft?.id, target, key, gone && !asItWas],
    )
  ).rows[0]
  if (!sent) throw new AppError('conflict', 'the reply could not be queued')
  await audit(tx, inquiryId, 'inquiry.reply_resent', { from: deliveryId, to: sent.id, fallback: fallbackEmail !== null })
  return queued(sent.id, 'QUEUED', target, sent.created_at)
}

/** The member's own alert about this inquiry (notification rows are visible to their recipient only). */
async function requeueAlert(tx: Tx, inquiryId: string, deliveryId: string, fallbackEmail: string | null): Promise<Requeue | null> {
  const failed = (
    await tx.query<{ notification_id: string; channel: string; status: string; stuck: boolean; created_at: Date }>(
      `SELECT d.notification_id, d.channel, d.status, d.created_at,
              (d.status = 'QUEUED' AND d.provider_message_id IS NULL AND d.updated_at < now() - interval '2 minutes') AS stuck
         FROM notification_delivery d
         JOIN notification n ON n.tenant_id = d.tenant_id AND n.id = d.notification_id
        WHERE d.tenant_id = app_tenant_id() AND d.id = $2::uuid AND n.user_id = app_user_id()
          AND (n.payload->>'inquiry_id' = $1::text OR n.payload->>'inquiryId' = $1::text)`,
      [inquiryId, deliveryId],
    )
  ).rows[0]
  if (!failed) return null
  if (fallbackEmail !== null) return { refused: 'fallback_unsupported' }

  const existing = (
    await tx.query<{ id: string; status: string; created_at: Date }>(
      'SELECT id, status, created_at FROM notification_delivery WHERE tenant_id = app_tenant_id() AND fallback_of_id = $1::uuid',
      [deliveryId],
    )
  ).rows[0]
  if (existing) return queued(existing.id, existing.status, null, existing.created_at)

  if (failed.stuck && failed.channel === 'EMAIL' && resendConfig()) return queued(deliveryId, 'QUEUED', null, failed.created_at)
  if (failed.status !== 'FAILED') return { refused: 'not_failed' }
  // push needs a live device subscription and WhatsApp is billed per message: only email alerts are re-queued here
  if (failed.channel !== 'EMAIL') return { refused: 'channel_unsupported' }
  const sent = (
    await tx.query<{ id: string; created_at: Date }>(
      `INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key, fallback_of_id)
       VALUES (app_tenant_id(), $1::uuid, 'EMAIL', $2, $3::uuid) RETURNING id, created_at`,
      [failed.notification_id, `retry:${deliveryId}`, deliveryId],
    )
  ).rows[0]
  if (!sent) throw new AppError('conflict', 'the alert could not be queued')
  await audit(tx, inquiryId, 'inquiry.alert_requeued', { from: deliveryId, to: sent.id })
  return queued(sent.id, 'QUEUED', null, sent.created_at)
}

export async function requeueDelivery(db: Db, session: AdminSession, inquiryId: string, deliveryId: string, fallbackEmail: string | null): Promise<Requeue> {
  // transaction 1: every check, and the row to send
  const found = await onInquiry(db, session, inquiryId, async (tx, inquiry) => {
    const mail = inquiry.status === 'SPAM' ? { refused: 'quarantined' as const } : await requeueMail(tx, inquiryId, deliveryId, fallbackEmail)
    const result = mail ?? (await requeueAlert(tx, inquiryId, deliveryId, fallbackEmail))
    if (!result) throw new AppError('not_found', 'delivery not found')
    return { result, alert: !mail }
  })
  const { result } = found
  if ('refused' in result) return result
  // then send outside it; the claim lets a repeat press find the row taken
  const sent = await (found.alert ? dispatchQueuedAlert : dispatchQueuedReply)(db, session, result.deliveryId)
  if (sent.deliveryEnvironment !== 'LIVE') return result
  return { ...result, delivery: { ...result.delivery, status: sent.status.toLowerCase() } }
}
