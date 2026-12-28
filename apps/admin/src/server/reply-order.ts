// Which reply of an inquiry is later. The resend button makes a copy now of an older reply, so the copy keeps that reply's
// place. A reply sent from the reply box counts by its own time, also when it carries a lost mail's key.
import { MAYBE_ACCEPTED } from './reply-dispatch'

/** SQL column: sent from the reply box (only that send records REPLY_SENT, the resend button does not). */
export const FROM_REPLY_BOX = `EXISTS (SELECT 1 FROM inquiry_event e WHERE e.tenant_id = app_tenant_id() AND e.inquiry_id = outbound_message.inquiry_id
  AND e.type = 'REPLY_SENT' AND e.payload->>'outboundMessageId' = outbound_message.id::text)`

/** A row left QUEUED this long while mail is configured was never handed over (see mayHaveArrived). */
export const STUCK = `(status = 'QUEUED' AND updated_at < now() - interval '2 minutes')`

/** Sent or on its way, or possibly accepted: a lost answer, or handed over and still waiting. */
export function mayHaveArrived(row: { status: string; failureReason: string | null; provider: string | null; stuck: boolean }): boolean {
  if (row.status === 'FAILED') return new RegExp(MAYBE_ACCEPTED).test(row.failureReason ?? '')
  if (row.status === 'QUEUED') return !row.stuck || row.provider !== null
  return !['BOUNCED', 'SUPPRESSED', 'SKIPPED'].includes(row.status)
}

export interface ReplyRow {
  readonly id: string
  readonly idempotencyKey: string | null
  /** any unit that compares: rows of one inquiry only */
  readonly at: number
  readonly fromReplyBox?: boolean
}

export function replyOrder(rows: readonly ReplyRow[]): (id: string) => number {
  const byId = new Map(rows.map((row) => [row.id, row]))
  return (id) => {
    let row = byId.get(id)
    for (let steps = 0; row && !row.fromReplyBox && steps < rows.length; steps += 1) {
      const origin = byId.get(/^resend:(.+)$/.exec(row.idempotencyKey ?? '')?.[1] ?? '')
      if (!origin) break
      row = origin
    }
    return row?.at ?? 0
  }
}
