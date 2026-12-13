import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

const pageSize = 50
type Variant = { id: string; model_no: string; sku: string | null; option_values: Record<string, unknown>; sort_order: number }
type Row = { product_found: boolean; cursor_found: boolean } & (Variant | { id: null })

/** B4-03：身份取自商户会话。已保存的规格组合只供商户核对，不是对买家公开的确认事实。 */
export async function listMerchantProductVariants(db: Db, member: { tenantId: string; userId: string }, productId: string, after: string | null = null) {
  const tenantId = assertUuidInput(member.tenantId, 'tenantId')
  const userId = assertUuidInput(member.userId, 'userId')
  const product = assertUuidInput(productId, 'productId')
  const cursor = after === null ? null : assertUuidInput(after, 'after')
  try {
    return await db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      // 单条语句内复核权限、产品和锚点。LEFT JOIN 区分无权、产品不存在和已到末页。
      const { rows } = await tx.query<Row>(
        `SELECT p.id IS NOT NULL AS product_found, ($3::uuid IS NULL OR anchor.id IS NOT NULL) AS cursor_found,
                v.id, v.model_no, v.sku, v.option_values, v.sort_order
           FROM tenant t
           LEFT JOIN product p ON p.tenant_id = t.id AND p.id = $2
           LEFT JOIN product_variant anchor ON anchor.tenant_id = p.tenant_id AND anchor.product_id = p.id AND anchor.id = $3
           LEFT JOIN product_variant v ON v.tenant_id = p.tenant_id AND v.product_id = p.id
             AND ($3::uuid IS NULL OR (v.sort_order, v.id) > (anchor.sort_order, anchor.id))
          WHERE t.id = $1 AND t.status IN ('ONBOARDING', 'ACTIVE') AND app_member_can(t.id, 'product.manage', 'read')
          ORDER BY v.sort_order, v.id LIMIT $4`,
        [tenantId, product, cursor, pageSize + 1],
      )
      const first = rows[0]
      if (!first) throw new AppError('forbidden', '不能查看产品变体')
      if (!first.product_found) throw new AppError('not_found', '产品不存在')
      if (!first.cursor_found) throw new AppError('invalid_input', '无效的变体游标')

      const items = rows
        .slice(0, pageSize)
        .flatMap((v) => (v.id === null ? [] : [{ id: v.id, modelNo: v.model_no, sku: v.sku, optionValues: v.option_values, sortOrder: v.sort_order }]))
      return { items, nextCursor: rows.length > pageSize ? (items.at(-1)?.id ?? null) : null }
    })
  } catch (error) {
    // asTenant 可在进入业务查询前拒绝非在任成员。
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') {
      throw new AppError('forbidden', '不能查看产品变体')
    }
    throw error
  }
}
