import type { Permission } from '@platform/core'
import { isValidUuid } from './api-http'
import { canImportContacts } from './contact-import-failures'
import { getDb } from './db'
import type { AdminSession } from './session'

/**
 * 只用于界面显隐：当前成员对某项权限有没有访问级别（与数据库 app_member_can 同一张矩阵，含单独授权）。
 * 接口和数据库的守卫才是准绳；这里只有数据库明确回答“没有”才隐藏，读不出来按原样显示。
 */
export async function memberMay(session: AdminSession, permission: Permission, mode: 'read' | 'write' = 'write'): Promise<boolean> {
  // 标识不是 UUID 的会话不可能是库里的成员，不必查
  if (!isValidUuid(session.tenantId) || !isValidUuid(session.userId)) return true
  try {
    const db = await getDb()
    const allowed = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const res = await tx.query<{ allowed: boolean }>('SELECT app_member_can($1::uuid, $2, $3) AS allowed', [session.tenantId, permission, mode])
      return res.rows[0]?.allowed
    })
    return allowed !== false
  } catch {
    return true
  }
}

/** 一次读出多项查看权限，只用于界面显隐；和 memberMay 一样，读不出来按有权限显示。 */
export async function memberReads(session: AdminSession, permissions: readonly Permission[]): Promise<(permission: Permission) => boolean> {
  if (!isValidUuid(session.tenantId) || !isValidUuid(session.userId)) return () => true
  try {
    const db = await getDb()
    const res = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query<{ permission: string }>(`SELECT p AS permission FROM unnest($2::text[]) AS p WHERE NOT app_member_can($1::uuid, p, 'read')`, [
        session.tenantId,
        [...permissions],
      ]),
    )
    const refused = new Set(res.rows.map((r) => r.permission))
    return (permission) => !refused.has(permission)
  } catch {
    return () => true
  }
}

/** 少数接口按角色而不是按权限项判断（主动开发、隐私请求、工单、数据导出）。读不出来返回 null，界面按原样显示。 */
export async function memberRole(session: AdminSession): Promise<'OWNER' | 'ADMIN' | 'EDITOR' | 'SALES' | 'FINANCE' | 'VIEWER' | null> {
  if (!isValidUuid(session.tenantId) || !isValidUuid(session.userId)) return null
  try {
    const db = await getDb()
    const res = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query<{ role: 'OWNER' | 'ADMIN' | 'EDITOR' | 'SALES' | 'FINANCE' | 'VIEWER' }>('SELECT role FROM membership WHERE tenant_id = $1 AND user_id = $2', [
        session.tenantId,
        session.userId,
      ]),
    )
    return res.rows[0]?.role ?? null
  } catch {
    return null
  }
}

/** 导入联系人和“新增客户”走同一个接口：它还要求业务员能看全部客户。读不出来按原样显示。 */
export async function mayImportContacts(session: AdminSession): Promise<boolean> {
  if (!isValidUuid(session.tenantId) || !isValidUuid(session.userId)) return true
  try {
    const db = await getDb()
    return await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) => canImportContacts(tx, session))
  } catch {
    return true
  }
}
