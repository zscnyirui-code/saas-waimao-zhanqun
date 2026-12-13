// E4-04 / A2-02,05. Tenant and user IDs come from the authenticated member session.
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

export interface DisputeStatus {
  readonly id: string
  readonly status: 'OPEN' | 'SUBMITTED' | 'WON' | 'LOST'
  readonly evidenceDueAtIso: string | null
  readonly evidenceSubmittedAtIso: string | null
  readonly closedAtIso: string | null
}

type Timestamp = Date | string | null
type DisputeRow =
  | { id: null }
  | { id: string; status: DisputeStatus['status']; evidence_due_at: Timestamp; evidence_submitted_at: Timestamp; closed_at: Timestamp }

const iso = (value: Timestamp): string | null => (value === null ? null : new Date(value).toISOString())

export async function getDisputeStatusInDb(db: Db, tenantId: string, userId: string, disputeId: string): Promise<DisputeStatus | null> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const user = assertUuidInput(userId, 'userId')
  const dispute = assertUuidInput(disputeId, 'disputeId')

  try {
    return await db.asTenant({ tenantId: tenant, userId: user, actor: 'MEMBER', readOnly: true }, async (tx) => {
      // Use the OPEN queue's access rule, but read the stored state even after the dispute leaves that queue.
      const { rows } = await tx.query<DisputeRow>(
        `SELECT d.id, d.status, d.evidence_due_at, d.evidence_submitted_at, d.closed_at
           FROM tenant t
           JOIN membership m ON m.tenant_id = t.id AND m.user_id = $2 AND m.status = 'ACTIVE'
           LEFT JOIN dispute d ON d.tenant_id = t.id AND d.id = $3
          WHERE t.id = $1 AND t.status IN ('ONBOARDING', 'ACTIVE')
            AND app_member_can(t.id, 'refund.create', 'read')`,
        [tenant, user, dispute],
      )
      const row = rows[0]
      if (!row) throw new AppError('forbidden', 'dispute access required')
      if (row.id === null) return null
      return {
        id: row.id,
        status: row.status,
        evidenceDueAtIso: iso(row.evidence_due_at),
        evidenceSubmittedAtIso: iso(row.evidence_submitted_at),
        closedAtIso: iso(row.closed_at),
      }
    })
  } catch (error) {
    // The database entry also checks membership before running the query.
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') {
      throw new AppError('forbidden', 'dispute access required')
    }
    throw error
  }
}
