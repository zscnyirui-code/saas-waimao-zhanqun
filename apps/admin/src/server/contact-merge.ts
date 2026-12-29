// D4-01 (R-121): merge a duplicate customer into the one that stays. The database function does the whole move in one
// transaction and takes workspace and member from the session.
import type { Db } from '@platform/db'
import { withdrawQuoteApproval } from './quote-approval'
import type { AdminSession } from './session'

export type ContactMergeResult =
  | { readonly outcome: 'merged'; readonly inquiries: number; readonly quotes: number; readonly activities: number }
  | { readonly outcome: 'already_merged' | 'forbidden' | 'invalid' | 'not_found' | 'privacy_pending' | 'too_many_tags' }

// stored as the reason the draft came back, so it is written in both languages
const MERGED_REASON = '客户记录已合并，请重新提交审批。The customer record was merged: submit the quote for approval again.'

export function mergeContacts(db: Db, session: AdminSession, survivorId: string, mergedId: string): Promise<ContactMergeResult> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    // the merge rewrites these drafts, after which their waiting approval could never be given
    const drafts = await tx.query<{ id: string }>(
      `SELECT id::text AS id FROM quote WHERE tenant_id = app_tenant_id() AND contact_id = $1::uuid AND status = 'DRAFT'`,
      [mergedId],
    )
    const { rows } = await tx.query<{ result: ContactMergeResult }>('SELECT d4_merge_contacts($1::uuid, $2::uuid) AS result', [survivorId, mergedId])
    if (!rows[0]) throw new Error('contact merge returned nothing')
    if (rows[0].result.outcome === 'merged') for (const draft of drafts.rows) await withdrawQuoteApproval(tx, draft.id, MERGED_REASON)
    return rows[0].result
  })
}
