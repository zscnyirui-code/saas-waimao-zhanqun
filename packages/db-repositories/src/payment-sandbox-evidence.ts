// E2-10：只说明本地是否有符合既有数据库规则的记录，不验证支付机构，不代表可以切换为正式收款。
import { AppError } from '@platform/core'
import { DB_ENTRIES, type Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

export async function readRecordedSandboxSuccess(db: Db, input: { tenantId: string; connectionId: string }): Promise<{ hasRecordedSandboxSuccess: boolean }> {
  const tenantId = assertUuidInput(input?.tenantId, 'tenantId')
  const connectionId = assertUuidInput(input?.connectionId, 'connectionId')
  // 仅接受已核对的 worker 角色集合；即使本机全功能入口也不能代作这个只读任务。
  const workerRoles = DB_ENTRIES.worker.roles
  if (db.roles.length !== workerRoles.length || !workerRoles.every((role) => db.roles.includes(role))) {
    throw new AppError('forbidden', '只允许 worker 数据库入口检查沙箱记录')
  }
  return db.asTenant({ tenantId, actor: 'SYSTEM', readOnly: true }, async (tx) => {
    // 与 0620 的切换前置条件保持一致：用同一个快照确认连接可见并检查当前状态，而不是历史事件。
    const result = await tx.query<{ hasRecordedSandboxSuccess: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM payment_request pr
          WHERE pr.tenant_id = c.tenant_id AND pr.psp_connection_id = c.id
            AND pr.livemode = false AND pr.status IN ('SUCCEEDED', 'REFUNDED')
       ) AS "hasRecordedSandboxSuccess"
         FROM psp_connection c WHERE c.tenant_id = $1::uuid AND c.id = $2::uuid`,
      [tenantId, connectionId],
    )
    const row = result.rows[0]
    if (!row) throw new AppError('not_found', '未找到支付连接')
    return { hasRecordedSandboxSuccess: row.hasRecordedSandboxSuccess }
  })
}
