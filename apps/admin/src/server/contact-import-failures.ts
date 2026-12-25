// D4-06：导入失败行。只记行号、字段和原因码（审计日志只增不改，不能放任何 CSV 单元格内容）。
import { randomUUID } from 'node:crypto'
import type { Queryable } from '@platform/db'
import type { AdminSession } from './session'

export const IMPORT_FAILURES_ACTION = 'contact.csv_import_failures'

export interface ImportFailure {
  readonly rowNumber: number
  readonly field: string
  readonly reason: string
}

/** 与导入同一套权限：能写询盘，且不是只看自己询盘的业务员。不是在职成员时返回 false。 */
export async function canImportContacts(tx: Queryable, { tenantId, userId }: AdminSession): Promise<boolean> {
  const { rows } = await tx.query<{ allowed: boolean }>(
    `SELECT app_member_can($1,'inquiry.view','read') AND app_member_can($1,'inquiry.reply','write')
            AND NOT (m.role='SALES' AND t.sales_sees_own_inquiries_only) AS allowed
     FROM membership m JOIN tenant t ON t.id=m.tenant_id WHERE t.id=$1 AND m.user_id=$2 AND m.status='ACTIVE'`,
    [tenantId, userId],
  )
  return rows[0]?.allowed ?? false
}

export async function recordImportFailures(tx: Queryable, { tenantId, userId }: AdminSession, failures: readonly ImportFailure[]) {
  if (!failures.length) return
  await tx.query(
    `INSERT INTO audit_log(tenant_id,actor_type,actor_id,action,target_type,target_id,metadata)
     VALUES($1,'USER',$2,$3,'contact_import',$4,$5::jsonb)`,
    [tenantId, userId, IMPORT_FAILURES_ACTION, randomUUID(), JSON.stringify({ failures })],
  )
}
