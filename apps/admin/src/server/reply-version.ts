// D3：回复草稿的版本号。页面带回它看到的版本，保存与发送在行锁内核对：别人改过、别人已经回复、或上一封不知道有没有发到，
// 都拒绝并说明原因。没带版本号的调用方不核对。
import { createHash } from 'node:crypto'
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { jsonFailure } from '@/server/api-http'
import { MAYBE_ACCEPTED } from '@/server/reply-dispatch'

type Tx = Parameters<Parameters<Db['asTenant']>[1]>[0]

export interface VersionedDraftRow {
  readonly id: string
  readonly status: string
  readonly tone: string | null
  readonly language: string
  readonly subject: string | null
  readonly body: string
  readonly translation: string | null
  readonly translation_locale: string | null
  readonly pending_fields: unknown
  /** Of the platform mail that carried this draft, if there is one. */
  readonly outbound_status?: string | null
  readonly outbound_failure?: string | null
  readonly answer_id?: string | null
}

/** The newest reply of the inquiry the buyer has, or may have. */
export const answerSql = (inquiryId: string) => `(SELECT a.id FROM reply_draft a
  LEFT JOIN outbound_message ao ON ao.tenant_id = a.tenant_id AND ao.reply_draft_id = a.id
 WHERE a.tenant_id = app_tenant_id() AND a.inquiry_id = ${inquiryId} AND a.status = 'SENT'
   AND (ao.id IS NULL OR ao.status NOT IN ('FAILED', 'BOUNCED', 'SUPPRESSED') OR (ao.status = 'FAILED' AND ao.failure_reason ~ '${MAYBE_ACCEPTED}'))
 ORDER BY a.sent_at DESC, a.created_at DESC LIMIT 1)`

/** 'maybe': the mail was handed over and the provider's answer is unknown, so the buyer may have it. */
export function draftOutcome(row: VersionedDraftRow): 'open' | 'answered' | 'maybe' | 'failed' {
  if (row.status !== 'SENT') return 'open'
  const mail = row.outbound_status ?? ''
  if (mail !== 'FAILED' && mail !== 'BOUNCED' && mail !== 'SUPPRESSED') return 'answered'
  return mail === 'FAILED' && maybeSent(mail, row.outbound_failure) ? 'maybe' : 'failed'
}

export function maybeSent(status: string, failureReason: string | null | undefined): boolean {
  return status === 'FAILED' && new RegExp(MAYBE_ACCEPTED).test(failureReason ?? '')
}

export function draftVersion(row: VersionedDraftRow, answered = ['answered', 'maybe'].includes(draftOutcome(row))): string {
  const pending = Array.isArray(row.pending_fields) ? (row.pending_fields as { key?: string; kind?: string; label?: string }[]) : []
  const content = [row.id, answered, row.tone, row.language, row.subject, row.body, row.translation, row.translation_locale]
  const hash = createHash('sha256')
    .update(JSON.stringify([...content, pending.map((f) => [f.key, f.kind, f.label])]))
    .digest('hex')
    .slice(0, 27)
  return `${hash}.${answered ? row.id : (row.answer_id ?? '')}`
}
const answerOf = (version: string) => version.slice(28)
const sameText = (row: VersionedDraftRow, mine: VersionedDraftRow) =>
  draftVersion({ ...row, answer_id: null }, false) === draftVersion({ ...mine, id: row.id, answer_id: null }, false)

export type ReplyRefusal = 'already_answered' | 'maybe_sent' | 'draft_changed' | 'pending_fields' | 'open_marks'

export function replyRefused(reason: ReplyRefusal, message: string): AppError {
  return new AppError('conflict', message, { reason })
}

/** The route's answer for a refusal above, so the page can say why; null for every other error. */
export function replyRefusalResponse(error: unknown): Response | null {
  const reason = error instanceof AppError ? (error.details as { reason?: string } | undefined)?.reason : undefined
  return reason ? jsonFailure('conflict', undefined, { reason }) : null
}

/** Call with the inquiry row locked. `seen` null: the page showed no reply at all. */
export async function assertDraftSeenInTx(tx: Tx, inquiryId: string, seen: string | null, mine: VersionedDraftRow): Promise<void> {
  const current = (
    await tx.query<VersionedDraftRow & Record<string, unknown>>(
      `SELECT d.id, d.status, d.tone, d.language, d.subject, d.body, d.translation, d.translation_locale, d.pending_fields,
              o.status AS outbound_status, o.failure_reason AS outbound_failure, ${answerSql('$1::uuid')} AS answer_id
         FROM reply_draft d
         LEFT JOIN outbound_message o ON o.tenant_id = d.tenant_id AND o.reply_draft_id = d.id
        WHERE d.tenant_id = app_tenant_id() AND d.inquiry_id = $1::uuid AND d.status <> 'DISCARDED'
        ORDER BY (d.status = 'DRAFT') DESC, d.updated_at DESC, d.created_at DESC
        LIMIT 1`,
      [inquiryId],
    )
  ).rows[0]
  if (!current) {
    if (seen === null) return
    throw replyRefused('draft_changed', 'the saved reply is gone')
  }
  const outcome = draftOutcome(current)
  // a mail nobody received leaves the inquiry unanswered, whether the page saw the draft before or after that send
  const accepted = outcome === 'failed' ? [draftVersion(current, false), draftVersion(current, true)] : [draftVersion(current)]
  if (seen !== null && accepted.includes(seen)) return
  const seenAnswer = seen === null ? '' : answerOf(seen)
  if (outcome === 'open' && seenAnswer !== (current.answer_id ?? ''))
    throw replyRefused(seen === null ? 'draft_changed' : 'already_answered', 'answered since this page read it')
  // the member's own save landed but its answer was lost
  if (outcome === 'open' && sameText(current, mine)) return
  const reason = outcome === 'maybe' ? 'maybe_sent' : outcome === 'answered' ? 'already_answered' : 'draft_changed'
  throw replyRefused(reason, 'the reply was changed or sent since this page read it')
}
