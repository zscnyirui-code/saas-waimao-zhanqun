import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

export interface TenantInquiryEscalation {
  readonly remindMinutes: number
  readonly escalateMinutes: number
}

/** A6-05、R-071：身份来自已认证的成员会话。此处不读取 D2 首响目标，也不触发通知。 */
export async function readTenantInquiryEscalation(db: Db, member: { readonly tenantId: string; readonly userId: string }): Promise<TenantInquiryEscalation> {
  const tenantId = assertUuidInput(member.tenantId, 'tenantId')
  const userId = assertUuidInput(member.userId, 'userId')
  try {
    return await db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      // 先限定有效成员，再左联唯一的租户默认行。只有缺配置才逐列使用系统默认值，无权访问不能回落。
      const { rows } = await tx.query<TenantInquiryEscalation>(
        `SELECT COALESCE(p.inquiry_remind_minutes, 5) AS "remindMinutes",
                COALESCE(p.inquiry_escalate_minutes, 30) AS "escalateMinutes"
           FROM membership m
           JOIN tenant t ON t.id = m.tenant_id
           LEFT JOIN notification_pref p ON p.tenant_id = m.tenant_id AND p.user_id IS NULL AND p.event_type = '*'
          WHERE m.tenant_id = $1::uuid AND m.user_id = $2::uuid AND m.status = 'ACTIVE'
            AND t.status IN ('ONBOARDING', 'ACTIVE')`,
        [tenantId, userId],
      )
      const settings = rows[0]
      if (!settings) throw new AppError('forbidden', '无权查看本租户的询盘提醒设置')
      return settings
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') {
      throw new AppError('forbidden', '无权查看本租户的询盘提醒设置')
    }
    throw error
  }
}
