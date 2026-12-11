// B7-01 / B6-12：按租户已经选定的行业包版本初始化词库；仅填空缺，不重置商户词条。
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput, insertAuditLog } from './helpers.ts'

/** 返回实际新增的词条数。调用方不能指定其他行业包、版本或目标租户的词条。 */
export async function seedGlossaryFromSelectedPack(db: Db, member: { readonly tenantId: string; readonly userId: string }): Promise<number> {
  const tenantId = assertUuidInput(member.tenantId, 'tenantId')
  const userId = assertUuidInput(member.userId, 'userId')

  return db.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
    const { rows } = await tx.query<{ allowed: boolean }>("SELECT app_member_can($1::uuid, 'fact.manage', 'write') AS allowed", [tenantId])
    if (!rows[0]?.allowed) throw new AppError('forbidden', 'glossary write access required')

    const { rowCount } = await tx.query(
      `INSERT INTO glossary_term (tenant_id, source_locale, source_term, locale, target, do_not_translate, note, origin)
       SELECT t.id, s.source_locale, s.source_term, s.locale, s.target, s.do_not_translate, s.note, 'PACK_SEED'
         FROM tenant t
         JOIN pack_version v ON (v.pack_code, v.version) = (t.industry_pack, t.industry_pack_version)
         JOIN pack_term s ON s.pack_version_id = v.id
        WHERE t.id = $1::uuid AND v.status IN ('PUBLISHED', 'RETIRED')
        ORDER BY s.source_locale, s.source_term, s.locale
       ON CONFLICT (tenant_id, source_locale, source_term, locale) DO NOTHING`,
      [tenantId],
    )
    if (rowCount > 0) {
      await insertAuditLog(tx, {
        tenantId,
        actor: { type: 'USER', id: userId },
        action: 'glossary.seed_from_pack',
        targetType: 'TENANT',
        targetId: tenantId,
        metadata: { inserted: rowCount },
      })
    }
    return rowCount
  })
}
