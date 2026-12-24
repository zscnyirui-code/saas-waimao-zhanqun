// A6-01/05：持久记录本人站内通知的首次已读，用于后续判断是否还需提醒。不派发通知。
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

type ReadReceiptRow = { id: string; read_at: Date | string }
export type NotificationReadReceipt = { readonly id: string; readonly readAt: string }

export function createNotificationReadState(db: Db) {
  return {
    /** 身份参数取自已认证的会话。不可见的通知与不存在的通知同样返回 null。 */
    async markReadForMember(input: { tenantId: string; userId: string; notificationId: string }): Promise<NotificationReadReceipt | null> {
      const tenantId = assertUuidInput(input.tenantId, 'tenantId')
      const userId = assertUuidInput(input.userId, 'userId')
      const notificationId = assertUuidInput(input.notificationId, 'notificationId')
      const params = [tenantId, userId, notificationId]
      return db.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
        const changed = await tx.query<ReadReceiptRow>(
          `UPDATE notification SET read_at = clock_timestamp()
            WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND id = $3::uuid AND read_at IS NULL
            RETURNING id, read_at`,
          params,
        )
        // 已读（含并发调用已完成更新）时只读原值；重复打开不会改写首次已读时间。
        const row =
          changed.rows[0] ??
          (
            await tx.query<ReadReceiptRow>(
              `SELECT id, read_at FROM notification
            WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND id = $3::uuid AND read_at IS NOT NULL`,
              params,
            )
          ).rows[0]
        return row ? { id: row.id, readAt: new Date(row.read_at).toISOString() } : null
      })
    },

    /**
     * 站内收件箱批量已读：只动本人的行。all 为真时连同列表 50 条以外的未读一起标记。
     * 返回本次标记的与 ids 中本人原已读的编号；别人的编号不出现。
     */
    async markInboxReadForMember(input: { tenantId: string; userId: string; ids: readonly string[]; all: boolean }) {
      const tenantId = assertUuidInput(input.tenantId, 'tenantId')
      const userId = assertUuidInput(input.userId, 'userId')
      const ids = input.ids.map((id) => assertUuidInput(id, 'notificationId'))
      return db.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
        const changed = await tx.query<ReadReceiptRow>(
          `UPDATE notification SET read_at = clock_timestamp()
            WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND channel = 'IN_APP' AND read_at IS NULL
              AND ($3::boolean OR id = ANY($4::uuid[]))
            RETURNING id, read_at`,
          [tenantId, userId, input.all, ids],
        )
        const listed = await tx.query<ReadReceiptRow>(
          `SELECT id, read_at FROM notification
            WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND read_at IS NOT NULL AND id = ANY($3::uuid[])`,
          [tenantId, userId, ids],
        )
        const rows = [...changed.rows, ...listed.rows]
        return {
          ids: [...new Set(rows.map((row) => row.id))],
          readAt: rows[0] ? new Date(rows[0].read_at).toISOString() : new Date().toISOString(),
        }
      })
    },
  }
}
