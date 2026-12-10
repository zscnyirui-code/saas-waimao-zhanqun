// A3-02：打开向导只建立或读取租户的持久进度；不推进步骤，也不重置草稿。
import { AppError, assertCan, isRole } from '@platform/core'
import type { Db } from '@platform/db'
import type { AdminSession } from './session'

type Progress = { id: string; status: 'IN_PROGRESS' | 'COMPLETED'; currentStep: string; completedSteps: string[] }
// 对客户端只公开这四列。不要把 step_data、成员或其他租户数据带出事务。
const progressColumns = 'id, status, current_step AS "currentStep", completed_steps AS "completedSteps"'

export async function startOrResumeOnboarding(db: Db, session: AdminSession): Promise<Progress> {
  const { tenantId, userId } = session
  return db.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
    // 先锁租户、再锁成员，直到进度事务提交；有效成员也不能代停用或关闭的租户开启向导。
    const membership = await tx.query<{ role: string }>(
      `SELECT m.role FROM tenant t JOIN membership m ON m.tenant_id = t.id
        WHERE t.id = $1 AND t.status IN ('ONBOARDING', 'ACTIVE') AND m.user_id = $2 AND m.status = 'ACTIVE'
        FOR SHARE OF t, m`,
      [tenantId, userId],
    )
    const role = membership.rows[0]?.role
    if (!isRole(role)) throw new AppError('forbidden', '无权打开向导')
    assertCan({ role }, 'fact.manage', 'write')

    const created = await tx.query<Progress>(
      `INSERT INTO onboarding_session (tenant_id, started_by) VALUES ($1, $2)
       ON CONFLICT (tenant_id) DO NOTHING RETURNING ${progressColumns}`,
      [tenantId, userId],
    )
    const fresh = created.rows[0]
    if (fresh) {
      await tx.query(
        `INSERT INTO onboarding_event (tenant_id, session_id, event, step, actor_id)
         VALUES ($1, $2, 'STEP_ENTERED', $3, $4)`,
        [tenantId, fresh.id, fresh.currentStep, userId],
      )
      return fresh
    }

    // 用独立 SQL 语句：READ COMMITTED 新快照能看见刚赢得唯一键竞争的事务。恢复已有进度不落 UPDATE。
    const existing = await tx.query<Progress>(`SELECT ${progressColumns} FROM onboarding_session WHERE tenant_id = $1`, [tenantId])
    const progress = existing.rows[0]
    if (!progress) throw new AppError('external_unavailable', '暂时无法读取向导进度')
    return progress
  })
}
