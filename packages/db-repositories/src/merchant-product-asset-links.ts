import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

const pageSize = 50

type AssetLink = {
  assetId: string
  variantId: string | null
  role: 'MAIN' | 'GALLERY' | 'VIDEO' | 'DATASHEET' | 'MANUAL' | 'PHOTOMETRIC' | 'CERTIFICATE'
  sortOrder: number
  confirmed: boolean
}
type Row = { product_found: boolean; cursor_found: boolean } & (AssetLink | { assetId: null })

/** B4-06：身份来自商户会话。confirmed 只表示已确认这条关联，不代表素材可公开。 */
export async function listMerchantProductAssetLinks(db: Db, member: { tenantId: string; userId: string }, productId: string, after: string | null = null) {
  const tenantId = assertUuidInput(member.tenantId, 'tenantId')
  const userId = assertUuidInput(member.userId, 'userId')
  const product = assertUuidInput(productId, 'productId')
  const cursor = after === null ? null : assertUuidInput(after, 'after')

  try {
    return await db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      // 同一素材可以关联多个产品，必须在当前产品下取得锚点及其排序值。
      // 同一快照内核权，保留无关联时的空行，以区分空页、无权和产品不存在。
      const { rows } = await tx.query<Row>(
        `SELECT p.id IS NOT NULL AS product_found, ($3::uuid IS NULL OR anchor.asset_id IS NOT NULL) AS cursor_found,
                a.asset_id AS "assetId", a.variant_id AS "variantId", a.role,
                a.sort_order AS "sortOrder", a.confirmed_at IS NOT NULL AS confirmed
           FROM tenant t
           LEFT JOIN product p ON p.tenant_id = t.id AND p.id = $2
           LEFT JOIN product_asset anchor ON anchor.tenant_id = p.tenant_id AND anchor.product_id = p.id AND anchor.asset_id = $3
           LEFT JOIN product_asset a ON a.tenant_id = p.tenant_id AND a.product_id = p.id
             AND ($3::uuid IS NULL OR (a.sort_order, a.asset_id) > (anchor.sort_order, anchor.asset_id))
          WHERE t.id = $1 AND t.status IN ('ONBOARDING', 'ACTIVE') AND app_member_can(t.id, 'product.manage', 'read')
          ORDER BY a.sort_order, a.asset_id LIMIT $4`,
        [tenantId, product, cursor, pageSize + 1],
      )
      const first = rows[0]
      if (!first) throw new AppError('forbidden', '不能查看产品素材关联')
      if (!first.product_found) throw new AppError('not_found', '产品不存在')
      if (!first.cursor_found) throw new AppError('invalid_input', '无效的产品素材游标')

      const items: AssetLink[] = []
      for (const row of rows.slice(0, pageSize)) {
        if (row.assetId === null) continue
        const { assetId, variantId, role, sortOrder, confirmed } = row
        items.push({ assetId, variantId, role, sortOrder, confirmed })
      }
      return { items, nextCursor: rows.length > pageSize ? (items.at(-1)?.assetId ?? null) : null }
    })
  } catch (error) {
    // asTenant 也可能先于业务查询拒绝非在任成员。
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') {
      throw new AppError('forbidden', '不能查看产品素材关联')
    }
    throw error
  }
}
