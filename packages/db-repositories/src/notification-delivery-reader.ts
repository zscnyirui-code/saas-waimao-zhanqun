// A6-06/14：一条站内通知的站外渠道送达状态。读取不回放投递，也不暴露订阅、服务商编号或失败详情。
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

export interface MemberDeliveryStatus {
  readonly id: string
  readonly channel: 'WEB_PUSH' | 'EMAIL' | 'WHATSAPP' | 'TELEGRAM' | 'WECHAT' | 'ZALO'
  readonly status: 'QUEUED' | 'SENT' | 'DELIVERED' | 'FAILED' | 'SKIPPED'
  readonly attempts: number
  readonly fallbackOfId: string | null
  readonly sentAt: string | null
  readonly deliveredAt: string | null
  readonly failedAt: string | null
}

interface DeliveryRow {
  id: string
  channel: MemberDeliveryStatus['channel']
  status: MemberDeliveryStatus['status']
  attempts: number
  fallback_of_id: string | null
  sent_at: Date | string | null
  delivered_at: Date | string | null
  failed_at: Date | string | null
}

const asIso = (value: Date | string | null): string | null => (value === null ? null : new Date(value).toISOString())

export function createNotificationDeliveryReader(db: Db) {
  return {
    /** tenantId 与 userId 必须来自已验证的成员会话。不存在、非本人和无站外投递均返回空列表。 */
    async listForMember(input: { tenantId: string; userId: string; notificationId: string }): Promise<readonly MemberDeliveryStatus[]> {
      const tenantId = assertUuidInput(input.tenantId, 'tenantId')
      const userId = assertUuidInput(input.userId, 'userId')
      const notificationId = assertUuidInput(input.notificationId, 'notificationId')
      return db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
        const { rows } = await tx.query<DeliveryRow>(
          `SELECT d.id, d.channel, d.status, d.attempts, d.fallback_of_id, d.sent_at, d.delivered_at, d.failed_at
             FROM notification n
             JOIN notification_delivery d ON d.tenant_id = n.tenant_id AND d.notification_id = n.id
            WHERE n.tenant_id = $1::uuid AND n.user_id = $2::uuid AND n.id = $3::uuid
            ORDER BY d.created_at ASC, d.id ASC`,
          [tenantId, userId, notificationId],
        )
        return rows.map((row) => ({
          id: row.id,
          channel: row.channel,
          status: row.status,
          attempts: row.attempts,
          fallbackOfId: row.fallback_of_id,
          sentAt: asIso(row.sent_at),
          deliveredAt: asIso(row.delivered_at),
          failedAt: asIso(row.failed_at),
        }))
      })
    },
  }
}
