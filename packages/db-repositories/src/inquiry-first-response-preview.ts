// D2-05：仅预览当前仍待首次响应的超时询盘数，不写升级记录、不发送提醒。
import { AppError } from '@platform/core'
import { DB_ENTRIES, type Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

export async function previewOverdueFirstResponses(db: Db, input: { tenantId: string }): Promise<{ overdueCount: string }> {
  const workerRoles = DB_ENTRIES.worker.roles
  if (db.roles.length !== workerRoles.length || !workerRoles.every((role) => db.roles.includes(role))) {
    throw new AppError('forbidden', '询盘超时预览只能使用 worker 数据库入口')
  }
  const tenantId = assertUuidInput(input.tenantId, 'tenantId')
  return db.asTenant({ tenantId, actor: 'SYSTEM', readOnly: true }, async (tx) => {
    // 先匹配可见租户：不存在时没有结果行，存在但没有超时询盘时才是零。
    const result = await tx.query<{ overdueCount: string }>(
      `SELECT (SELECT count(*)::text
                 FROM public.inquiry i
                WHERE i.tenant_id = t.id AND i.status = 'NEW' AND i.first_replied_at IS NULL AND NOT i.is_test
                  AND i.received_at <= now() - coalesce(s.first_response_target_minutes, 120) * interval '1 minute') AS "overdueCount"
         FROM public.tenant t
         LEFT JOIN public.inquiry_setting s ON s.tenant_id = t.id
        WHERE t.id = $1::uuid`,
      [tenantId],
    )
    const row = result.rows[0]
    if (!row) throw new AppError('not_found', '未找到指定租户')
    return { overdueCount: row.overdueCount }
  })
}
