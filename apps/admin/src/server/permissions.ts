// 服务端动作的角色权限：按库里的成员角色与权限矩阵（app_member_can，与 packages/core 的 PERMISSION_MATRIX 同源）判断。
// 租户号与用户号只取会话；不是本租户成员、或角色没有该权限，一律 forbidden。
import { AppError, type Permission } from '@platform/core'
import type { Db } from '@platform/db'
import type { PageSession } from './pages.ts'

/** @platform/db 的 asTenant 在开事务前核对在任成员身份，不是时抛这条消息（见 packages/db/src/client.ts） */
const NOT_ACTIVE_MEMBER = '该用户不是此租户的 ACTIVE 成员'

export async function memberCan(db: Db, session: PageSession, permission: Permission, mode: 'read' | 'write' = 'write'): Promise<boolean> {
  try {
    return await checkInTenant(db, session, permission, mode)
  } catch (e) {
    // 非成员、跨租户、已停用：没有权限；其他数据库错误照常抛出
    if (e instanceof Error && e.message === NOT_ACTIVE_MEMBER) return false
    throw e
  }
}

function checkInTenant(db: Db, session: PageSession, permission: Permission, mode: 'read' | 'write'): Promise<boolean> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
    const r = await tx.query<{ ok: boolean | null }>(`SELECT app_member_can($1::uuid, $2, $3) AS ok`, [session.tenantId, permission, mode])
    return r.rows[0]?.ok === true
  })
}

export async function assertMemberCan(db: Db, session: PageSession, permission: Permission, mode: 'read' | 'write' = 'write'): Promise<void> {
  if (!(await memberCan(db, session, permission, mode))) throw new AppError('forbidden', `没有 ${permission} 权限`)
}
