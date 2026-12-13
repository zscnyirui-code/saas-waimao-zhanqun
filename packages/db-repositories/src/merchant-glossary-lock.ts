// B7-02：商户在明确的源语言 / 目标语言对上设置或解除禁译；不改其他语言的词条。
import { AppError, isSiteLocale } from '@platform/core'
import type { Db } from '@platform/db'
import { assertNonEmptyText, assertUuidInput, insertAuditLog } from './helpers.ts'

type Change = {
  readonly sourceLocale: string
  readonly sourceTerm: string
  readonly targetLocale: string
} & ({ readonly locked: true } | { readonly locked: false; readonly target: string })

/** 设置时译文即原词；解除时须提供希望使用的译法，不猜测或还原不存在的历史译文。返回是否真的改变了词条。 */
export async function setMerchantGlossaryLock(db: Db, member: { readonly tenantId: string; readonly userId: string }, change: Change): Promise<boolean> {
  const tenantId = assertUuidInput(member.tenantId, 'tenantId')
  const userId = assertUuidInput(member.userId, 'userId')
  const sourceTerm = assertNonEmptyText(change.sourceTerm, 'sourceTerm')
  const { sourceLocale, targetLocale, locked } = change
  if (!isSiteLocale(sourceLocale) || !isSiteLocale(targetLocale) || sourceLocale === targetLocale || typeof locked !== 'boolean') {
    throw new AppError('invalid_input', 'a lock state and two distinct supported site locales are required')
  }
  const target = locked ? sourceTerm : assertNonEmptyText(change.target, 'target')

  return db.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
    // A membership can remain ACTIVE after its tenant is suspended or closed. Hold both rows
    // until the glossary change and its redacted audit commit.
    const membership = await tx.query(
      `SELECT 1 FROM tenant t JOIN membership m ON m.tenant_id=t.id
       WHERE t.id=$1::uuid AND m.user_id=$2::uuid AND m.status='ACTIVE'
         AND t.status IN ('ONBOARDING','ACTIVE')
       FOR SHARE OF t,m`,
      [tenantId, userId],
    )
    if (!membership.rows.length) throw new AppError('forbidden', 'glossary write access required')

    // Read the current role in a new statement after acquiring the locks, not in the pre-wait snapshot.
    const permission = await tx.query<{ allowed: boolean }>("SELECT app_member_can($1::uuid, 'fact.manage', 'write') AS allowed", [tenantId])
    if (!permission.rows[0]?.allowed) throw new AppError('forbidden', 'glossary write access required')

    const query = locked
      ? `INSERT INTO glossary_term (tenant_id, source_locale, source_term, locale, target, do_not_translate, origin)
         VALUES ($1::uuid, $2, $3, $4, $5, true, 'MERCHANT')
         ON CONFLICT (tenant_id, source_locale, source_term, locale) DO UPDATE
           SET target=EXCLUDED.target, do_not_translate=true, origin='MERCHANT'
           WHERE NOT glossary_term.do_not_translate
         RETURNING id`
      : `UPDATE glossary_term SET target=$5, do_not_translate=false, origin='MERCHANT'
         WHERE tenant_id=$1::uuid AND source_locale=$2 AND source_term=$3 AND locale=$4 AND do_not_translate
         RETURNING id`
    const result = await tx.query<{ id: string }>(query, [tenantId, sourceLocale, sourceTerm, targetLocale, target])
    const row = result.rows[0]
    if (!row) return false
    await insertAuditLog(tx, {
      tenantId,
      actor: { type: 'USER', id: userId },
      action: 'glossary.set_lock',
      targetType: 'GLOSSARY_TERM',
      targetId: row.id,
      metadata: { sourceLocale, targetLocale, locked },
    })
    return true
  })
}
