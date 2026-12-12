// A6-01：铃铛未读点覆盖整个站内收件箱，不依赖当前页，也不修改已读状态。
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

/** 身份取自已认证成员的会话，只返回是否有未读消息，不读取通知内容。 */
export function hasUnreadInAppNotification(db: Db, member: { readonly tenantId: string; readonly userId: string }): Promise<boolean> {
  const tenantId = assertUuidInput(member.tenantId, 'tenantId')
  const userId = assertUuidInput(member.userId, 'userId')
  return db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const result = await tx.query(
      `SELECT 1 FROM notification
        WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND channel = 'IN_APP' AND read_at IS NULL
        LIMIT 1`,
      [tenantId, userId],
    )
    return result.rows.length > 0
  })
}
