import { AppError, assertCan, can, isRole, ROLES } from '@platform/core'
import type { Db } from '@platform/db'
import type { AdminSession } from './session'

type Kind = 'RELATED' | 'ACCESSORY' | 'ALTERNATIVE'
export const isRelationKind = (s: string): s is Kind => s === 'RELATED' || s === 'ACCESSORY' || s === 'ALTERNATIVE'

type Relation = { id: string; related_product_id: string; kind: Kind; sort_order: number; created_at: Date }
const pageSize = 50
const readerRoles = ROLES.filter((role) => can({ role }, 'product.manage', 'read'))
const columns = 'r.id, r.related_product_id, r.kind, r.sort_order, r.created_at'
const memberFrom = `FROM membership m JOIN tenant t ON t.id = m.tenant_id
  WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.status = 'ACTIVE' AND t.status IN ('ONBOARDING','ACTIVE')`

function present(r: Relation) {
  return { id: r.id, relatedProductId: r.related_product_id, kind: r.kind, sortOrder: r.sort_order, createdAt: r.created_at.toISOString() }
}

export function listProductRelations(db: Db, session: AdminSession, productId: string, after: string | null) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    type Row = { may_read: boolean; product_found: boolean } & (Relation | { id: null })
    const { rows } = await tx.query<Row>(
      `WITH access AS (SELECT m.tenant_id, m.role = ANY($5::text[]) AS may_read ${memberFrom})
       SELECT a.may_read, p.id IS NOT NULL AS product_found, ${columns} FROM access a
       LEFT JOIN product p ON a.may_read AND p.tenant_id = a.tenant_id AND p.id = $3
       LEFT JOIN product_relation r ON r.tenant_id = p.tenant_id AND r.product_id = p.id AND ($4::uuid IS NULL OR r.id > $4)
       ORDER BY r.id LIMIT $6`,
      [session.tenantId, session.userId, productId, after, readerRoles, pageSize + 1],
    )
    if (!rows[0]?.may_read) throw new AppError('forbidden', '不能查看产品关联')
    if (!rows[0].product_found) throw new AppError('not_found', '产品不存在')
    const items = rows.slice(0, pageSize).flatMap((row) => (row.id === null ? [] : [present(row)]))
    return { items, nextCursor: rows.length > pageSize ? (items.at(-1)?.id ?? null) : null }
  })
}

export function putProductRelation(db: Db, session: AdminSession, productId: string, relatedProductId: string, kind: Kind) {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const membership = await tx.query<{ role: string }>(`SELECT m.role ${memberFrom} FOR SHARE OF t, m`, [session.tenantId, session.userId])
    const role = membership.rows[0]?.role
    if (!isRole(role)) throw new AppError('forbidden', '不能编辑产品关联')
    assertCan({ role }, 'product.manage', 'write')

    // 两个产品在本租户内都必须存在。在插入期间阻止删除；相反方向的请求也按相同顺序取锁。
    const products = await tx.query('SELECT id FROM product WHERE tenant_id = $1 AND id IN ($2, $3) ORDER BY id FOR KEY SHARE', [
      session.tenantId,
      productId,
      relatedProductId,
    ])
    if (products.rows.length !== 2) throw new AppError('not_found', '产品不存在')

    const key = [session.tenantId, productId, relatedProductId, kind]
    // 同一方向、同一类型只有一条；不使用无效 UPDATE，否则重放也会产生新的行版本。
    for (let attempt = 0; attempt < 2; attempt++) {
      const inserted = await tx.query<Relation>(
        `INSERT INTO product_relation AS r (tenant_id, product_id, related_product_id, kind) VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id, product_id, related_product_id, kind) DO NOTHING RETURNING ${columns}`,
        key,
      )
      if (inserted.rows[0]) return present(inserted.rows[0])
      // 等待另一事务插入后，用新快照取赢家的原始记录；若这条边恰被删除，仅重试一次。
      const existing = await tx.query<Relation>(
        `SELECT ${columns} FROM product_relation r WHERE r.tenant_id = $1 AND r.product_id = $2 AND r.related_product_id = $3 AND r.kind = $4 FOR KEY SHARE`,
        key,
      )
      if (existing.rows[0]) return present(existing.rows[0])
    }
    throw new AppError('conflict', '产品关联正在被修改')
  })
}
