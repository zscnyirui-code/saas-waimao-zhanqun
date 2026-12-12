// B7-01：商户按明确的源语言和目标语言维护普通术语。
import { AppError, isSiteLocale } from '@platform/core'
import type { Db } from '@platform/db'
import { assertNonEmptyText, assertUuidInput, insertAuditLog } from './helpers.ts'

interface MerchantMember {
  readonly tenantId: string
  readonly userId: string
}

interface MerchantGlossaryTermChange {
  readonly sourceLocale: string
  readonly sourceTerm: string
  readonly targetLocale: string
  readonly target: string
}

/** 成员身份由认证调用方提供；仅在实际创建或修改普通词条时返回 true。 */
export async function upsertMerchantGlossaryTerm(db: Db, member: MerchantMember, change: MerchantGlossaryTermChange): Promise<boolean> {
  const tenantId = assertUuidInput(member.tenantId, 'tenantId')
  const userId = assertUuidInput(member.userId, 'userId')
  const { sourceLocale, targetLocale } = change
  if (!isSiteLocale(sourceLocale) || !isSiteLocale(targetLocale) || sourceLocale === targetLocale) {
    throw new AppError('invalid_input', 'two distinct supported site locales are required')
  }
  const sourceTerm = assertNonEmptyText(change.sourceTerm, 'sourceTerm')
  const target = assertNonEmptyText(change.target, 'target')

  return db.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
    const permission = await tx.query<{ allowed: boolean }>("SELECT app_member_can($1::uuid, 'fact.manage', 'write') AS allowed", [tenantId])
    if (!permission.rows[0]?.allowed) throw new AppError('forbidden', 'glossary write access required')

    // 在唯一键持锁时同时判断禁译状态及目标文本；重试或并发的相同写入不再写审计。
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO glossary_term (tenant_id, source_locale, source_term, locale, target, origin)
       VALUES ($1::uuid, $2, $3, $4, $5, 'MERCHANT')
       ON CONFLICT (tenant_id, source_locale, source_term, locale) DO UPDATE
         SET target=EXCLUDED.target, origin='MERCHANT'
         WHERE NOT glossary_term.do_not_translate AND glossary_term.target IS DISTINCT FROM EXCLUDED.target
       RETURNING id`,
      [tenantId, sourceLocale, sourceTerm, targetLocale, target],
    )
    const row = rows[0]
    if (!row) return false

    await insertAuditLog(tx, {
      tenantId,
      actor: { type: 'USER', id: userId },
      action: 'glossary.upsert_term',
      targetType: 'GLOSSARY_TERM',
      targetId: row.id,
      metadata: { sourceLocale, targetLocale },
    })
    return true
  })
}
