// A6-05: opening an inquiry reads the member's own "new inquiry" notice for it, so the unread reminder leaves it alone.
import type { Db } from '@platform/db'
import { visibleInquirySql } from './own-inquiry-sql'
import type { AdminSession } from './session'

/** Sent by a list that shows the row it selected by itself. */
export const PREVIEW_HEADER = 'x-inquiry-preview'

/** Next.js and browsers mark the requests they make ahead of a visit. */
export const isPrefetch = (headers: Headers): boolean =>
  headers.has('next-router-prefetch') ||
  headers.has('next-router-segment-prefetch') ||
  `${headers.get('purpose')} ${headers.get('sec-purpose')}`.includes('prefetch')

/** Never fails the read it accompanies. Only an inquiry the member may see counts as opened. */
export async function markInquiryNoticeRead(db: Db, session: AdminSession, inquiryId: string): Promise<void> {
  try {
    await db.asTenant({ ...session, actor: 'MEMBER' }, (tx) =>
      tx.query(
        `UPDATE notification n SET read_at = clock_timestamp()
           FROM inquiry i
          WHERE i.tenant_id = app_tenant_id() AND i.id = $1::uuid AND app_member_can(i.tenant_id, 'inquiry.view', 'read')
            AND ${visibleInquirySql('i')}
            AND n.tenant_id = i.tenant_id AND n.user_id = app_user_id() AND n.read_at IS NULL
            AND n.dedupe_key = 'inquiry.received:' || i.id`,
        [inquiryId],
      ),
    )
  } catch (error) {
    console.warn('inquiry notice not marked read:', error instanceof Error ? error.message : 'unknown error')
  }
}
