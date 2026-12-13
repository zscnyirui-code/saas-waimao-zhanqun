import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import type { AdminSession } from './session'

type Row =
  | { status: null }
  | { status: 'NOT_SUBMITTED' | 'IN_REVIEW' | 'APPROVED' | 'NEEDS_INFO' | 'REJECTED'; review_round: number; appeal_used: boolean; next_review_at: Date | null }

// kyb_case 每个租户最多一行。没有在册所有者行代表拒绝；有所有者但没有案件才返回 null。
// 在同一快照复核当前权限并只读进度列，不读证明资料、审核原因或标识符。
const query = `
  SELECT k.status, k.review_round, k.appeal_used, k.next_review_at
  FROM membership m JOIN tenant t ON t.id = m.tenant_id
  LEFT JOIN kyb_case k ON k.tenant_id = m.tenant_id
  WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.status = 'ACTIVE' AND m.role = 'OWNER'
    AND t.status IN ('ONBOARDING', 'ACTIVE') AND app_member_can(m.tenant_id, 'kyb.manage', 'read')`

export function readKybCaseStatus(db: Db, session: AdminSession) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { rows } = await tx.query<Row>(query, [session.tenantId, session.userId])
    const row = rows[0]
    if (!row) throw new AppError('forbidden', '不能查看企业验证状态')
    if (row.status === null) return null
    return {
      status: row.status,
      reviewRound: row.review_round,
      appealUsed: row.appeal_used,
      nextReviewAt: row.next_review_at?.toISOString() ?? null,
    }
  })
}
