import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

export interface MemberNotificationBindingStatus {
  readonly channel: 'EMAIL' | 'TELEGRAM' | 'WECHAT' | 'WHATSAPP' | 'ZALO'
  readonly verificationRecorded: boolean
}

/** A6-01：身份仅取自经验证的成员会话。存在验证记录不等于可投递或已授权发送。 */
export async function listMemberNotificationBindingStatus(
  db: Db,
  member: { readonly tenantId: string; readonly userId: string },
): Promise<readonly MemberNotificationBindingStatus[]> {
  const tenantId = assertUuidInput(member.tenantId, 'tenantId')
  const userId = assertUuidInput(member.userId, 'userId')
  try {
    return await db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      // 在同一快照内复核成员与租户。有效成员即使尚未绑定也保留一行，与无权访问区分。
      const { rows } = await tx.query<{ channel: MemberNotificationBindingStatus['channel'] | null; verificationRecorded: boolean }>(
        `SELECT b.channel, b.verified_at IS NOT NULL AS "verificationRecorded"
           FROM membership m
           JOIN tenant t ON t.id = m.tenant_id
           LEFT JOIN notification_binding b ON b.tenant_id = m.tenant_id AND b.user_id = m.user_id
          WHERE m.tenant_id = $1::uuid AND m.user_id = $2::uuid AND m.status = 'ACTIVE'
            AND t.status IN ('ONBOARDING', 'ACTIVE')
          ORDER BY b.channel COLLATE "C"`,
        [tenantId, userId],
      )
      if (!rows.length) throw new AppError('forbidden', '不能查看通知渠道绑定')
      return rows.flatMap(({ channel, verificationRecorded }) => (channel === null ? [] : [{ channel, verificationRecorded }]))
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') {
      throw new AppError('forbidden', '不能查看通知渠道绑定')
    }
    throw error
  }
}
