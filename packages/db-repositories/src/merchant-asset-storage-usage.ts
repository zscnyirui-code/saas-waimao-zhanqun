import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

type AssetStorageUsage = {
  readonly assetBytes: string
  readonly renditionBytes: string
  readonly totalBytes: string
}

/**
 * B5-09：按当前素材和派生文件记录计算逻辑字节数，非对象存储的物理占用或计费依据。
 * 相同摘要的不同素材、另存的编辑结果各计一次。删除后不再计入已级联删除的派生文件。
 */
export async function getMerchantAssetStorageUsage(db: Db, member: { readonly tenantId: string; readonly userId: string }): Promise<AssetStorageUsage> {
  const tenantId = assertUuidInput(member.tenantId, 'tenantId')
  const userId = assertUuidInput(member.userId, 'userId')

  try {
    return await db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      // 同一快照核权并分别求和，避免一份素材因多种派生规格被重复计算。
      // SUM(bigint) 为 numeric；先在库内相加，再转十进制文本，避免 JS 数值精度损失。
      const { rows } = await tx.query<AssetStorageUsage>(
        `SELECT a.bytes::text AS "assetBytes", r.bytes::text AS "renditionBytes",
                (a.bytes + r.bytes)::text AS "totalBytes"
           FROM tenant t
           CROSS JOIN LATERAL (SELECT COALESCE(sum(size_bytes), 0) AS bytes FROM asset WHERE tenant_id = t.id) a
           CROSS JOIN LATERAL (SELECT COALESCE(sum(size_bytes), 0) AS bytes FROM asset_rendition WHERE tenant_id = t.id) r
          WHERE t.id = $1 AND t.status IN ('ONBOARDING', 'ACTIVE') AND app_member_can(t.id, 'product.manage', 'read')`,
        [tenantId],
      )
      if (!rows[0]) throw new AppError('forbidden', '不能查看素材存储用量')
      return rows[0]
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') {
      throw new AppError('forbidden', '不能查看素材存储用量')
    }
    throw error
  }
}
