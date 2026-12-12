// B1-12：只登记新的持久化尝试；不读取原件、不运行解析器，也不改写过去的尝试。
import { AppError, assertCan, isRole } from '@platform/core'
import type { Db } from '@platform/db'
import type { AdminSession } from './session'

type Job = { id: string; attempt: number; status: 'PENDING' | 'PROCESSING' | 'DONE' | 'PARTIAL' | 'FAILED' }
const lastAttempt = 20 // 与 0300_b1_intake 的 parse_job.attempt 约束一致。

export async function enqueueParseRetry(db: Db, { tenantId, userId }: AdminSession, jobId: string): Promise<Job> {
  return db.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
    const membership = await tx.query<{ role: string }>(
      `SELECT m.role FROM tenant t JOIN membership m ON m.tenant_id = t.id
         WHERE t.id = $1 AND t.status IN ('ONBOARDING','ACTIVE') AND m.user_id = $2 AND m.status = 'ACTIVE'
         FOR SHARE OF t, m`,
      [tenantId, userId],
    )
    const role = membership.rows[0]?.role
    if (!isRole(role)) throw new AppError('forbidden', '不能重试解析')
    assertCan({ role }, 'fact.manage', 'write')

    // 先按可见任务定位并锁住原件；同一原件的重试串行，扫描状态在事务内不变。
    const file = (
      await tx.query<{ id: string; scan_status: string }>(
        `SELECT f.id, f.scan_status FROM parse_job j
           JOIN source_file f ON f.tenant_id = j.tenant_id AND f.id = j.source_file_id
           WHERE j.tenant_id = $1 AND j.id = $2 FOR UPDATE OF f`,
        [tenantId, jobId],
      )
    ).rows[0]
    if (!file) throw new AppError('not_found', '任务不存在')
    if (file.scan_status !== 'CLEAN') throw new AppError('conflict', '原件不能重试')

    // 锁等待结束后用新语句读取最新提交的尝试，而不依赖等待前的快照。
    const job = (
      await tx.query<Pick<Job, 'attempt' | 'status'> & { pipeline_version: string }>(
        `SELECT attempt, status, pipeline_version FROM parse_job
           WHERE tenant_id = $1 AND source_file_id = $2 AND id = $3 FOR SHARE`,
        [tenantId, file.id, jobId],
      )
    ).rows[0]
    if (!job) throw new AppError('not_found', '任务不存在')
    if ((job.status !== 'FAILED' && job.status !== 'PARTIAL') || job.attempt >= lastAttempt) throw new AppError('conflict', '该次尝试不能重试')

    const nextAttempt = job.attempt + 1
    const next = (
      await tx.query<Job>(
        `SELECT id, attempt, status FROM parse_job WHERE tenant_id = $1 AND source_file_id = $2 AND attempt > $3
           ORDER BY attempt LIMIT 1`,
        [tenantId, file.id, job.attempt],
      )
    ).rows[0]
    if (next) {
      if (next.attempt !== nextAttempt) throw new AppError('conflict', '已有更新的尝试')
      return next // 重放只返回固定后继，即使它已再次失败，也不改文件摘要。
    }

    // 其余字段使用数据库默认值，不复制旧进度、错误、映射或工作流。
    const created = (
      await tx.query<Job>(
        `INSERT INTO parse_job (tenant_id, source_file_id, attempt, pipeline_version)
           VALUES ($1, $2, $3, $4) RETURNING id, attempt, status`,
        [tenantId, file.id, nextAttempt, job.pipeline_version],
      )
    ).rows[0]
    if (!created) throw new AppError('external_unavailable', '未能排队')
    const summary = await tx.query("UPDATE source_file SET parse_status = 'PENDING', parse_error = NULL WHERE tenant_id = $1 AND id = $2", [tenantId, file.id])
    if (summary.rowCount !== 1) throw new AppError('external_unavailable', '未能更新原件摘要')
    return created
  })
}
