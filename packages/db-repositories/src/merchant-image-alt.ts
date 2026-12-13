import { AppError, OPEN_SITE_LOCALES } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

/** B5-03：按认证会话查询本租户图片的单语替代文本，不作语言回退或发布判断。 */
export async function getMerchantImageAltText(
  db: Db,
  member: { readonly tenantId: string; readonly userId: string },
  assetId: string,
  locale: string,
): Promise<string | null> {
  const tenantId = assertUuidInput(member.tenantId, 'tenantId')
  const userId = assertUuidInput(member.userId, 'userId')
  const imageId = assertUuidInput(assetId, 'assetId')
  if (!OPEN_SITE_LOCALES.some((key) => key === locale)) throw new AppError('invalid_input', '无效的站点语言')

  try {
    return await db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      // 同一快照内核权并区分图片不存在与尚未填写该语言。不取回整份多语言文案。
      const { rows } = await tx.query<{ found: boolean; alt: string | null }>(
        `SELECT a.id IS NOT NULL AS found, a.alt_text ->> $3::text AS alt
           FROM tenant t
           LEFT JOIN asset a ON a.tenant_id = t.id AND a.id = $2 AND a.kind = 'IMAGE'
          WHERE t.id = $1 AND t.status IN ('ONBOARDING', 'ACTIVE') AND app_member_can(t.id, 'product.manage', 'read')`,
        [tenantId, imageId, locale],
      )
      const image = rows[0]
      if (!image) throw new AppError('forbidden', '不能查看图片替代文本')
      if (!image.found) throw new AppError('not_found', '图片不存在')
      return image.alt
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') {
      throw new AppError('forbidden', '不能查看图片替代文本')
    }
    throw error
  }
}
