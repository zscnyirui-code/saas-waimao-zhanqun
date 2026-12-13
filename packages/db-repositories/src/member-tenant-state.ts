import { AppError } from '@platform/core'
import type { Tx } from '@platform/db'

/**
 * A2-05：在调用方已有的 MEMBER 事务内读取当前租户，不接受客户端指定的租户或成员。
 * 只核对成员与租户状态，不代替业务权限判断，也不把本次结果当作后续写入的授权。
 */
export async function readMemberTenantState(tx: Tx): Promise<{ status: 'ONBOARDING' | 'ACTIVE' }> {
  if (tx.role !== 'app_user' || !tx.tenantId || !tx.userId) throw new AppError('forbidden', '需要已认证的成员事务')

  // R-035 / R-038：以数据库当前身份为准，app_member_role 只返回仍在任的成员角色。
  const { rows } = await tx.query<{ status: string }>(
    `SELECT t.status
       FROM tenant t
      WHERE t.id = app_tenant_id()
        AND app_initiator() = 'MEMBER'
        AND app_member_role(t.id, app_user_id()) IS NOT NULL`,
  )
  const status = rows[0]?.status
  if (status !== 'ONBOARDING' && status !== 'ACTIVE') throw new AppError('forbidden', '当前租户不可用')
  return { status }
}
