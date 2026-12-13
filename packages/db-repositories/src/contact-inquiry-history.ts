// D4-01 / D4-03: tenant and member IDs come from the authenticated session.
import { AppError, type inquiryMachine } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

export interface ContactInquirySummary {
  readonly id: string
  readonly status: Exclude<(typeof inquiryMachine.states)[number], 'SPAM'>
  readonly channel: string
  readonly receivedAtIso: string
}

type HistoryRow = { id: null } | { id: string; status: ContactInquirySummary['status']; channel: string; received_at: Date | string }

export async function listContactInquiryHistoryInDb(db: Db, tenantId: string, userId: string, inquiryId: string): Promise<readonly ContactInquirySummary[]> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const user = assertUuidInput(userId, 'userId')
  const anchor = assertUuidInput(inquiryId, 'inquiryId')

  try {
    return await db.asTenant({ tenantId: tenant, userId: user, actor: 'MEMBER', readOnly: true }, async (tx) => {
      // Apply the same visibility rules to both sides without materializing the entire inbox.
      // Only an authorized reader gets a NULL row when the anchor or its history is absent.
      const { rows } = await tx.query<HistoryRow>(
        `WITH reader AS (
           SELECT t.id AS tenant_id, m.user_id, (m.role = 'SALES' AND t.sales_sees_own_inquiries_only) AS own_only
             FROM tenant t
             JOIN membership m ON m.tenant_id = t.id AND m.user_id = $2 AND m.status = 'ACTIVE'
            WHERE t.id = $1 AND app_member_can(t.id, 'inquiry.view', 'read')
         ), visible AS NOT MATERIALIZED (
           SELECT i.tenant_id, i.contact_id, i.id, i.status, i.channel, i.received_at, i.created_at
             FROM reader r
             JOIN inquiry i ON i.tenant_id = r.tenant_id
            WHERE i.contact_id IS NOT NULL AND NOT i.is_test AND i.status <> 'SPAM'
              AND (NOT r.own_only OR i.assignee_id = r.user_id)
         )
         SELECT h.id, h.status, h.channel, h.received_at
           FROM reader r
           LEFT JOIN visible a ON a.tenant_id = r.tenant_id AND a.id = $3
           LEFT JOIN visible h ON h.tenant_id = a.tenant_id AND h.contact_id = a.contact_id AND h.id <> a.id
          ORDER BY h.received_at DESC, h.created_at DESC, h.id ASC
          LIMIT 20`,
        [tenant, user, anchor],
      )
      if (!rows.length) throw new AppError('forbidden', 'inquiry read access required')
      const summaries: ContactInquirySummary[] = []
      for (const row of rows) {
        if (row.id === null) continue
        summaries.push({ id: row.id, status: row.status, channel: row.channel, receivedAtIso: new Date(row.received_at).toISOString() })
      }
      return summaries
    })
  } catch (error) {
    // asTenant checks membership before entering the callback.
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') {
      throw new AppError('forbidden', 'inquiry read access required')
    }
    throw error
  }
}
