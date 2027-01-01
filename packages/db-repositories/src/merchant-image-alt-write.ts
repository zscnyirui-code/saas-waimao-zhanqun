import { AppError, OPEN_SITE_LOCALES } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput, insertAuditLog } from './helpers.ts'

function validText(value: unknown): value is string {
  return typeof value === 'string' && !/[\0\uD800-\uDFFF]/u.test(value)
}

/** B5-03：按会话身份与该语言的已读原值保存图片替代文本。null 基线代表未填写，不用于删除。 */
export async function saveMerchantImageAltText(
  db: Db,
  member: { readonly tenantId: string; readonly userId: string },
  assetId: string,
  locale: string,
  expected: string | null,
  next: string,
): Promise<boolean> {
  const tenantId = assertUuidInput(member?.tenantId, 'tenantId')
  const userId = assertUuidInput(member?.userId, 'userId')
  const imageId = assertUuidInput(assetId, 'assetId')
  if (!OPEN_SITE_LOCALES.some((key) => key === locale)) throw new AppError('invalid_input', '无效的站点语言')
  // 旧值必须能原样回传（数据库 btrim 只去普通空格）；新值不允许全空白。
  if (expected !== null && (!validText(expected) || !/[^ ]/.test(expected))) throw new AppError('invalid_input', '无效的替代文本基线')
  if (!validText(next) || !next.trim()) throw new AppError('invalid_input', '无效的图片替代文本')

  try {
    return await db.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
      const membership = await tx.query(
        `SELECT 1 FROM tenant t JOIN membership m ON m.tenant_id=t.id
         WHERE t.id=$1 AND m.user_id=$2 AND m.status='ACTIVE' AND t.status IN ('ONBOARDING','ACTIVE')
         FOR SHARE OF t,m`,
        [tenantId, userId],
      )
      if (!membership.rows.length) throw new AppError('forbidden', '不能编辑图片替代文本')
      // 取得行锁后用新语句复核成员权限。
      const permission = await tx.query<{ allowed: boolean }>("SELECT app_member_can($1, 'product.manage', 'write') AS allowed", [tenantId])
      if (!permission.rows[0]?.allowed) throw new AppError('forbidden', '不能编辑图片替代文本')

      const key = [tenantId, imageId, locale]
      const { rows } = await tx.query<{ alt: string | null }>(
        `SELECT alt_text ->> $3::text AS alt FROM asset
         WHERE tenant_id=$1 AND id=$2 AND kind='IMAGE' FOR UPDATE`,
        key,
      )
      const image = rows[0]
      if (!image) throw new AppError('not_found', '图片不存在')
      if (image.alt === next) return false
      if (image.alt !== expected) throw new AppError('conflict', '替代文本已变更，请重新读取')

      const saved = await tx.query(
        `UPDATE asset SET alt_text=jsonb_set(alt_text, ARRAY[$3::text], to_jsonb($4::text), true)
         WHERE tenant_id=$1 AND id=$2 AND kind='IMAGE'`,
        [...key, next],
      )
      if (saved.rowCount !== 1) throw new AppError('conflict', '替代文本已变更，请重新读取')
      await insertAuditLog(tx, {
        tenantId,
        actor: { type: 'USER', id: userId },
        action: 'asset.alt_text.save',
        targetType: 'ASSET',
        targetId: imageId,
        metadata: { locale },
      })
      return true
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') throw new AppError('forbidden', '不能编辑图片替代文本')
    throw error
  }
}
