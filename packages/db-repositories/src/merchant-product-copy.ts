import { AppError, OPEN_SITE_LOCALES } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

export interface MerchantProductCopy {
  readonly locale: (typeof OPEN_SITE_LOCALES)[number]
  readonly title: string
  readonly description: string | null
  readonly sellingPoints: readonly string[]
  readonly applications: readonly string[]
}

type CopyRow = { product_found: boolean } & (MerchantProductCopy | { locale: null })

/** B4-07：读取已认证商户指定的文案，不做买家语言协商。商品存在但尚未保存该语言时返回 null。 */
export async function readMerchantProductCopy(
  db: Db,
  member: { tenantId: string; userId: string },
  productId: string,
  locale: string,
): Promise<MerchantProductCopy | null> {
  const tenantId = assertUuidInput(member?.tenantId, 'tenantId')
  const userId = assertUuidInput(member?.userId, 'userId')
  const product = assertUuidInput(productId, 'productId')
  if (!OPEN_SITE_LOCALES.some((value) => value === locale)) throw new AppError('invalid_input', '产品文案语言尚未开放')

  try {
    return await db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      // 同一快照内区分无权、商品不存在、缺少指定语言三种结果。
      const { rows } = await tx.query<CopyRow>(
        `SELECT p.id IS NOT NULL AS product_found, c.locale, c.title, c.description, c.selling_points AS "sellingPoints", c.applications
           FROM tenant t
           LEFT JOIN product p ON p.tenant_id = t.id AND p.id = $2
           LEFT JOIN product_copy c ON c.tenant_id = p.tenant_id AND c.product_id = p.id AND c.locale = $3
          WHERE t.id = $1 AND t.status IN ('ONBOARDING', 'ACTIVE')
            AND app_member_can(t.id, 'product.manage', 'read')`,
        [tenantId, product, locale],
      )
      const row = rows[0]
      if (!row) throw new AppError('forbidden', '不能查看产品文案')
      if (!row.product_found) throw new AppError('not_found', '产品不存在')
      if (row.locale === null) return null
      const { title, description, sellingPoints, applications } = row
      // PostgreSQL text[] 仍允许空元素或多维数组，不把它们伪装成一维字符串列表。
      if (![sellingPoints, applications].every((list) => Array.isArray(list) && list.every((item) => typeof item === 'string'))) {
        throw new AppError('internal', '产品文案列表格式无效')
      }
      return { locale: row.locale, title, description, sellingPoints, applications }
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') {
      throw new AppError('forbidden', '不能查看产品文案')
    }
    throw error
  }
}
