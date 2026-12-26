// D4-01 (R-121): merge a duplicate customer into the one that stays. The database function does the whole move in one
// transaction and takes workspace and member from the session.
import type { Db } from '@platform/db'
import type { AdminSession } from './session'

export type ContactMergeResult =
  | { readonly outcome: 'merged'; readonly inquiries: number; readonly quotes: number; readonly activities: number }
  | { readonly outcome: 'already_merged' | 'forbidden' | 'invalid' | 'not_found' | 'privacy_pending' | 'too_many_tags' }

export function mergeContacts(db: Db, session: AdminSession, survivorId: string, mergedId: string): Promise<ContactMergeResult> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const { rows } = await tx.query<{ result: ContactMergeResult }>('SELECT d4_merge_contacts($1::uuid, $2::uuid) AS result', [survivorId, mergedId])
    if (!rows[0]) throw new Error('contact merge returned nothing')
    return rows[0].result
  })
}
