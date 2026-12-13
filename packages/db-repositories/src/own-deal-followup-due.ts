// D4-02 / A2-02 / A2-05. Tenant and user come from the authenticated member session.
import { AppError, isoDateSchema } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

export interface OwnDueDealFollowUp {
  readonly id: string
  readonly expectedNextFollowUpOn: string
}

type DueRow = { id: null } | { id: string; day: string }

// Match the follow-up editor's calendar-day range. PostgreSQL has no year zero.
const cutoffDay = isoDateSchema.refine((day) => !day.startsWith('0000'))

export async function listOwnDueDealFollowUpsInDb(db: Db, tenantId: string, userId: string, throughOn: string): Promise<readonly OwnDueDealFollowUp[]> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const user = assertUuidInput(userId, 'userId')
  const cutoff = cutoffDay.safeParse(throughOn)
  if (!cutoff.success) throw new AppError('invalid_input', 'throughOn must be a real YYYY-MM-DD calendar date')

  try {
    return await db.asTenant({ tenantId: tenant, userId: user, actor: 'MEMBER', readOnly: true }, async (tx) => {
      // Keep eligibility and the due list in one snapshot. The left join returns a NULL
      // row for an authorized member with no due deals, but no rows for denied access.
      const { rows } = await tx.query<DueRow>(
        `SELECT d.id, to_char(d.next_follow_up_on::timestamp, 'YYYY-MM-DD') AS day
           FROM tenant t
           JOIN membership m ON m.tenant_id = t.id AND m.user_id = $2 AND m.status = 'ACTIVE'
           LEFT JOIN deal d ON d.tenant_id = t.id AND d.owner_membership_id = m.id
             AND d.stage NOT IN ('WON', 'LOST')
             AND d.next_follow_up_on BETWEEN DATE '0001-01-01' AND $3::date
          WHERE t.id = $1 AND t.status IN ('ACTIVE', 'ONBOARDING') AND app_member_can(t.id, 'inquiry.reply', 'write')
          ORDER BY d.next_follow_up_on ASC, d.id ASC
          LIMIT 50`,
        [tenant, user, cutoff.data],
      )
      if (!rows.length) throw new AppError('forbidden', 'deal edit access required')
      const items: OwnDueDealFollowUp[] = []
      for (const row of rows) {
        if (row.id !== null) items.push({ id: row.id, expectedNextFollowUpOn: row.day })
      }
      return items
    })
  } catch (error) {
    // asTenant checks membership before entering the callback.
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') {
      throw new AppError('forbidden', 'deal edit access required')
    }
    throw error
  }
}
