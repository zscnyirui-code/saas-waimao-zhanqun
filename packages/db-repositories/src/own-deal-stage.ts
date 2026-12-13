// D4-02 / A2-02 / A2-05. Tenant and user come from the authenticated member session.
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

export interface OwnDealStage {
  readonly id: string
  readonly stage: 'NEW' | 'IN_PROGRESS' | 'QUOTED' | 'NEGOTIATING' | 'WON' | 'LOST'
}

type StageRow = OwnDealStage | { id: null; stage: null }

export async function getOwnDealStageInDb(db: Db, tenantId: string, userId: string, dealId: string): Promise<OwnDealStage | null> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const user = assertUuidInput(userId, 'userId')
  const deal = assertUuidInput(dealId, 'dealId')

  try {
    return await db.asTenant({ tenantId: tenant, userId: user, actor: 'MEMBER', readOnly: true }, async (tx) => {
      // Keep the editor's permission and assignment checks in one snapshot, but include closed deals.
      // No row means access was denied; a NULL deal means there is no current match for this member.
      const { rows } = await tx.query<StageRow>(
        `SELECT d.id, d.stage
           FROM tenant t
           JOIN membership m ON m.tenant_id = t.id AND m.user_id = $2 AND m.status = 'ACTIVE'
           LEFT JOIN deal d ON d.tenant_id = t.id AND d.owner_membership_id = m.id AND d.id = $3
          WHERE t.id = $1 AND t.status IN ('ACTIVE', 'ONBOARDING') AND app_member_can(t.id, 'inquiry.reply', 'write')`,
        [tenant, user, deal],
      )
      const row = rows[0]
      if (!row) throw new AppError('forbidden', 'deal edit access required')
      return row.id === null ? null : { id: row.id, stage: row.stage }
    })
  } catch (error) {
    // asTenant checks membership before entering the callback.
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') {
      throw new AppError('forbidden', 'deal edit access required')
    }
    throw error
  }
}
