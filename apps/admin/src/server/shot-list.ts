import { AppError, assertCan, can, isRole, ROLES } from '@platform/core'
import type { Db } from '@platform/db'
import type { AdminSession } from './session'

const pageSize = 50
const readerRoles = ROLES.filter((role) => can({ role }, 'content_plan.manage', 'read'))
const columns = 's.id, s.description, s.guidance, s.aspect_ratio, s.status, s.created_at, s.resolved_at'

type Shot = {
  id: string
  description: string
  guidance: string
  aspect_ratio: string | null
  status: 'OPEN' | 'FULFILLED' | 'DISMISSED'
  created_at: Date
  resolved_at: Date | null
}

function present(s: Shot) {
  return {
    id: s.id,
    description: s.description,
    guidance: s.guidance,
    aspectRatio: s.aspect_ratio,
    status: s.status,
    createdAt: s.created_at.toISOString(),
    resolvedAt: s.resolved_at?.toISOString() ?? null,
  }
}

const memberFrom = `FROM membership m JOIN tenant t ON t.id = m.tenant_id
  WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.status = 'ACTIVE' AND t.status IN ('ONBOARDING','ACTIVE')`

export function listShotItems(db: Db, session: AdminSession, planId: string, after: string | null) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    type Row = { may_read: boolean; plan_id: string | null } & (Shot | { id: null })
    // 即使是空计划或最后一页，也保留计划这一行；不另发存在性查询。
    const { rows } = await tx.query<Row>(
      `WITH access AS (SELECT m.tenant_id, m.role = ANY($5::text[]) AS may_read ${memberFrom})
       SELECT a.may_read, p.id AS plan_id, ${columns}
       FROM access a
       LEFT JOIN content_plan p ON a.may_read AND p.tenant_id = a.tenant_id AND p.id = $3
       LEFT JOIN LATERAL (
         SELECT ${columns} FROM shot_list_item s
         WHERE s.tenant_id = a.tenant_id AND s.content_plan_id = p.id AND ($4::uuid IS NULL OR s.id > $4)
         ORDER BY s.id LIMIT $6
       ) s ON true ORDER BY s.id`,
      [session.tenantId, session.userId, planId, after, readerRoles, pageSize + 1],
    )
    if (!rows[0]?.may_read) throw new AppError('forbidden', '不能查看拍摄清单')
    if (rows[0].plan_id === null) throw new AppError('not_found', '计划不存在')
    const items = rows.slice(0, pageSize).flatMap((row) => (row.id === null ? [] : [present(row)]))
    return { items, nextCursor: rows.length > pageSize ? (items.at(-1)?.id ?? null) : null }
  })
}

export function dismissShotItem(db: Db, session: AdminSession, planId: string, itemId: string) {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    // 持共享锁直到事务结束，避免撤销权限或停用租户时仍按旧权限写。
    const membership = await tx.query<{ role: string }>(`SELECT m.role ${memberFrom} FOR SHARE OF t, m`, [session.tenantId, session.userId])
    const role = membership.rows[0]?.role
    if (!isRole(role)) throw new AppError('forbidden', '不能处理拍摄清单')
    assertCan({ role }, 'content_plan.manage', 'write')

    const scope = 's.tenant_id = $1 AND s.content_plan_id = $2 AND s.id = $3'
    const keys = [session.tenantId, planId, itemId]
    const updated = await tx.query<Shot>(`UPDATE shot_list_item s SET status = 'DISMISSED' WHERE ${scope} AND s.status = 'OPEN' RETURNING ${columns}`, keys)
    if (updated.rows[0]) return present(updated.rows[0])

    // 若条件更新等过另一个事务，此时用新快照读赢家的终态；重试不重复触发更新时间。
    const { rows } = await tx.query<Shot>(`SELECT ${columns} FROM shot_list_item s WHERE ${scope}`, keys)
    const item = rows[0]
    if (!item) throw new AppError('not_found', '拍摄项不存在')
    if (item.status !== 'DISMISSED') throw new AppError('conflict', '拍摄项不能忽略')
    return present(item)
  })
}
