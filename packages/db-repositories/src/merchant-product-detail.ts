import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import type { PgProductRow } from './extended-sql-repos.ts'
import { assertUuidInput } from './helpers.ts'

export type MerchantProductDetail = Pick<PgProductRow, 'id' | 'categoryId' | 'sku' | 'modelNo' | 'nameZh' | 'slug' | 'status'>

/** B4-02：member 来自已认证的商户会话。这里读取商户主数据，不决定买家可见性。 */
export async function readMerchantProductDetail(db: Db, member: { tenantId: string; userId: string }, productId: string): Promise<MerchantProductDetail> {
  const tenantId = assertUuidInput(member?.tenantId, 'tenantId')
  const userId = assertUuidInput(member?.userId, 'userId')
  const product = assertUuidInput(productId, 'productId')

  try {
    return await db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      // 同一快照内核权与取数。仅有权的成员可区分“商品不存在”和“无权查看”。
      const { rows } = await tx.query<MerchantProductDetail | { id: null }>(
        `SELECT p.id, p.category_id AS "categoryId", p.sku, p.model_no AS "modelNo", p.name_zh AS "nameZh", p.slug, p.status
           FROM tenant t
           LEFT JOIN product p ON p.tenant_id = t.id AND p.id = $2
          WHERE t.id = $1 AND t.status IN ('ONBOARDING', 'ACTIVE')
            AND app_member_can(t.id, 'product.manage', 'read')`,
        [tenantId, product],
      )
      const row = rows[0]
      if (!row) throw new AppError('forbidden', '不能查看产品')
      if (row.id === null) throw new AppError('not_found', '产品不存在')
      return row
    })
  } catch (error) {
    // asTenant 在进入业务查询前就会拒绝非在任成员。
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') {
      throw new AppError('forbidden', '不能查看产品')
    }
    throw error
  }
}
