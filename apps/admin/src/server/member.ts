// 后台各业务页面共用：读取当前会话在本租户的成员身份（角色与单独授权），并按 @platform/core 的权限矩阵判断。
// 只在调用方已经开好的租户事务里查（db.asTenant），租户号、用户号只取会话。
import { AppError, accessOf, isRole, type Access, type Member, type Permission, type Role } from '@platform/core'
import type { Db, Tx } from '@platform/db'

export type AdminSessionLike = { tenantId: string; userId: string }

export interface CurrentMember extends Member {
  membershipId: string
  userId: string
  role: Role
  grants: readonly string[]
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const ctxOf = (s: AdminSessionLike) => ({ tenantId: s.tenantId, userId: s.userId, actor: 'MEMBER' as const })

/** 本租户、本用户、在职的成员身份；没有或已停用抛 forbidden */
export async function loadMember(tx: Tx, session: AdminSessionLike): Promise<CurrentMember> {
  const r = await tx.query<{ id: string; role: string }>(`SELECT id, role FROM membership WHERE tenant_id = $1 AND user_id = $2 AND status = 'ACTIVE'`, [
    session.tenantId,
    session.userId,
  ])
  const row = r.rows[0]
  if (!row || !isRole(row.role)) throw new AppError('forbidden', 'not an active member of this tenant')
  const g = await tx.query<{ permission: string }>(`SELECT permission FROM role_grant WHERE tenant_id = $1 AND membership_id = $2 AND revoked_at IS NULL`, [
    session.tenantId,
    row.id,
  ])
  return { membershipId: row.id, userId: session.userId, role: row.role, grants: g.rows.map((x) => x.permission) }
}

/** 不够就抛 forbidden；够时返回访问级别与附带条件 */
export function requireAccess(member: Member, permission: Permission, mode: 'read' | 'write'): Access {
  const a = accessOf(member, permission)
  const ok = mode === 'write' ? a.level === 'write' : a.level !== 'none'
  if (!ok) throw new AppError('forbidden', `role ${member.role} lacks ${permission} (${mode})`)
  return a
}

export function canWrite(member: Member, permission: Permission): boolean {
  return accessOf(member, permission).level === 'write'
}

export function assertUuid(v: unknown, what = 'id'): string {
  if (typeof v !== 'string' || !UUID_RE.test(v)) throw new AppError('invalid_input', `${what} must be a uuid`)
  return v.toLowerCase()
}

/** @platform/db 的 asTenant 在会话不是本租户在职成员时抛的普通错误（packages/db/src/client.ts）；这里统一转成 forbidden */
const NOT_MEMBER_MESSAGE = '该用户不是此租户的 ACTIVE 成员'

export async function asMember<T>(db: Db, session: AdminSessionLike, fn: (tx: Tx) => Promise<T>): Promise<T> {
  try {
    return await db.asTenant(ctxOf(session), fn)
  } catch (e) {
    if (e instanceof Error && !(e instanceof AppError) && e.message === NOT_MEMBER_MESSAGE)
      throw new AppError('forbidden', 'not an active member of this tenant')
    throw e
  }
}
