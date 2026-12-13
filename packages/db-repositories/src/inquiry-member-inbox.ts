// D2-01 / A2-06: tenant and user must come from the authenticated session.
import { AppError, type inquiryMachine } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

export interface MemberInquirySummary {
  readonly id: string
  readonly status: Exclude<(typeof inquiryMachine.states)[number], 'SPAM'>
  readonly channel: string
  readonly receivedAtIso: string
}

type InboxRow = { id: null } | { id: string; status: MemberInquirySummary['status']; channel: string; received_at: Date | string }

export async function listMemberInquiryInboxInDb(db: Db, tenantId: string, userId: string): Promise<readonly MemberInquirySummary[]> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const user = assertUuidInput(userId, 'userId')
  try {
    return await db.asTenant({ tenantId: tenant, userId: user, actor: 'MEMBER', readOnly: true }, async (tx) => {
      // Keep permission, assignment scope and summaries in one statement snapshot.
      // The LEFT JOIN preserves one null row for an authorized but empty inbox.
      const { rows } = await tx.query<InboxRow>(
        `SELECT i.id, i.status, i.channel, i.received_at
           FROM tenant t
           JOIN membership m ON m.tenant_id = t.id AND m.user_id = $2 AND m.status = 'ACTIVE'
           LEFT JOIN inquiry i ON i.tenant_id = t.id AND NOT i.is_test AND i.status <> 'SPAM'
             AND (m.role <> 'SALES' OR NOT t.sales_sees_own_inquiries_only OR i.assignee_id = m.user_id)
          WHERE t.id = $1 AND app_member_can(t.id, 'inquiry.view', 'read')
          ORDER BY i.received_at DESC, i.created_at DESC, i.id ASC`,
        [tenant, user],
      )
      if (!rows.length) throw new AppError('forbidden', 'inquiry read access required')
      const summaries: MemberInquirySummary[] = []
      for (const row of rows) {
        if (row.id === null) continue
        summaries.push({ id: row.id, status: row.status, channel: row.channel, receivedAtIso: new Date(row.received_at).toISOString() })
      }
      return summaries
    })
  } catch (error) {
    // asTenant rejects inactive members before entering the callback.
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') {
      throw new AppError('forbidden', 'inquiry read access required')
    }
    throw error
  }
}
