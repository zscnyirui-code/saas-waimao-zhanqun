import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

type Category = {
  id: string
  parentId: string | null
  depth: 1 | 2 | 3
  nameZh: string
  slug: string
  packCategoryCode: string | null
  sortOrder: number
}
type Row = Category | { id: null } | { id: string; depth: null }

/** B4-01：用商户会话的成员身份读取整棵分类树。后台名称不以站点译名或行业包代码代替。 */
export async function listMerchantProductCategoryTree(db: Db, member: { tenantId: string; userId: string }): Promise<readonly Category[]> {
  const tenantId = assertUuidInput(member.tenantId, 'tenantId')
  const userId = assertUuidInput(member.userId, 'userId')
  try {
    return await db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      // 0330 限定最多三级。只查两代祖先，按本次查询的实际父链计算深度，避免移动节点后依赖旧层级。
      const { rows } = await tx.query<Row>(
        `SELECT c.id, c.parent_id AS "parentId", c.name_zh AS "nameZh", c.slug,
                c.pack_category_code AS "packCategoryCode", c.sort_order AS "sortOrder",
                CASE WHEN c.parent_id IS NULL THEN 1
                     WHEN p.id IS NOT NULL AND p.parent_id IS NULL THEN 2
                     WHEN g.id IS NOT NULL AND g.parent_id IS NULL THEN 3
                END AS depth
           FROM tenant t
           LEFT JOIN product_category c ON c.tenant_id = t.id
           LEFT JOIN product_category p ON p.tenant_id = c.tenant_id AND p.id = c.parent_id
           LEFT JOIN product_category g ON g.tenant_id = p.tenant_id AND g.id = p.parent_id
          WHERE t.id = $1 AND t.status IN ('ONBOARDING', 'ACTIVE') AND app_member_can(t.id, 'product.manage', 'read')
          ORDER BY depth, c.sort_order, c.id`,
        [tenantId],
      )
      // 授权但没有分类时 LEFT JOIN 仍有一行。对不合法的旧父链不捏造根节点，也不返回残树。
      if (!rows.length) throw new AppError('forbidden', '不能查看产品分类')
      const tree: Category[] = []
      for (const row of rows) {
        if (row.id === null) continue
        if (row.depth === null) throw new AppError('conflict', '产品分类父链不符合三级结构')
        tree.push(row)
      }
      return tree
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') {
      throw new AppError('forbidden', '不能查看产品分类')
    }
    throw error
  }
}
