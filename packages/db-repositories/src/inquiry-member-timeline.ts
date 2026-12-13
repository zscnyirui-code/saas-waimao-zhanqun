// D2-02 / A2-06. Tenant and user come from the authenticated member session.
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

export interface MemberInquiryEventSummary {
  readonly id: string
  readonly type: string
  readonly createdAtIso: string
}

type TimelineRow = { id: null } | { id: string; type: string; created_at: Date | string }

export async function listMemberInquiryTimelineInDb(
  db: Db,
  tenantId: string,
  userId: string,
  inquiryId: string,
): Promise<readonly MemberInquiryEventSummary[]> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const user = assertUuidInput(userId, 'userId')
  const inquiry = assertUuidInput(inquiryId, 'inquiryId')

  try {
    return await db.asTenant({ tenantId: tenant, userId: user, actor: 'MEMBER', readOnly: true }, async (tx) => {
      // The same snapshot decides inbox visibility and event order. An authorized
      // reader gets one NULL row for a missing, hidden or empty timeline.
      const { rows } = await tx.query<TimelineRow>(
        `SELECT e.id, e.type, e.created_at
           FROM tenant t
           JOIN membership m ON m.tenant_id = t.id AND m.user_id = $2 AND m.status = 'ACTIVE'
           LEFT JOIN inquiry i ON i.tenant_id = t.id AND i.id = $3 AND NOT i.is_test AND i.status <> 'SPAM'
             AND (m.role <> 'SALES' OR NOT t.sales_sees_own_inquiries_only OR i.assignee_id = m.user_id)
           LEFT JOIN inquiry_event e ON e.tenant_id = i.tenant_id AND e.inquiry_id = i.id
          WHERE t.id = $1 AND app_member_can(t.id, 'inquiry.view', 'read')
          ORDER BY e.created_at DESC, e.id ASC
          LIMIT 20`,
        [tenant, user, inquiry],
      )
      if (!rows.length) throw new AppError('forbidden', 'inquiry read access required')
      const events: MemberInquiryEventSummary[] = []
      for (const row of rows) {
        if (row.id === null) continue
        events.push({ id: row.id, type: row.type, createdAtIso: new Date(row.created_at).toISOString() })
      }
      return events
    })
  } catch (error) {
    // asTenant checks membership before entering the callback.
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') {
      throw new AppError('forbidden', 'inquiry read access required')
    }
    throw error
  }
}
