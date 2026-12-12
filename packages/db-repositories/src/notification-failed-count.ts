// A6-06：仅读单个租户当前所有渠道均告失败的通知数，不重试或生成任何送达动作。
import { AppError } from '@platform/core'
import { DB_ENTRIES, type Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

export async function readAllChannelsFailedCount(db: Db, tenantId: string): Promise<{ failedNotifications: string }> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const workerRoles = DB_ENTRIES.worker.roles
  if (db.roles.length !== workerRoles.length || !workerRoles.every((role) => db.roles.includes(role))) {
    throw new AppError('forbidden', 'Notification failure counts require the worker database entry')
  }
  return db.asTenant({ tenantId: tenant, actor: 'SYSTEM', readOnly: true }, async (tx) => {
    // 0154 已由投递触发器汇总父记录；此处不能按失败投递行计数。
    const { rows } = await tx.query<{ failedNotifications: string }>(
      `SELECT count(*)::text AS "failedNotifications" FROM notification WHERE tenant_id = $1::uuid AND status = 'FAILED'`,
      [tenant],
    )
    const count = rows[0]?.failedNotifications
    if (typeof count !== 'string' || !/^\d+$/.test(count)) throw new AppError('internal', 'Invalid notification count')
    return { failedNotifications: count }
  })
}
