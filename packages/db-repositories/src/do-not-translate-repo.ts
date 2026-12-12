// B7-02 · 按一次翻译涉及的候选原词，读取商户明确保护的品牌名、型号和专有名词。
import { AppError, isSiteLocale } from '@platform/core'
import type { Db } from '@platform/db'
import { assertNonEmptyText, assertUuidInput } from './helpers.ts'

interface Member {
  readonly tenantId: string
  readonly userId: string
}

interface Query {
  readonly sourceLocale: string
  readonly targetLocale: string
  readonly candidates: readonly string[]
}

/** 返回输入顺序下去重的精确命中，不分词、不猜测“碰巧与原文相同”的译文。 */
export async function lookupDoNotTranslateTerms(db: Db, member: Member, query: Query): Promise<readonly string[]> {
  const tenantId = assertUuidInput(member.tenantId, 'tenantId')
  const userId = assertUuidInput(member.userId, 'userId')
  const { sourceLocale, targetLocale, candidates } = query
  if (!isSiteLocale(sourceLocale) || !isSiteLocale(targetLocale) || sourceLocale === targetLocale) {
    throw new AppError('invalid_input', 'two different supported site locales are required')
  }
  if (!Array.isArray(candidates) || candidates.length > 256) throw new AppError('invalid_input', 'at most 256 candidate terms are allowed')
  const terms = [...new Set(candidates.map((term) => assertNonEmptyText(term, 'candidate')))]

  return db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const permission = await tx.query<{ allowed: boolean }>("SELECT app_member_can($1::uuid, 'fact.manage', 'read') AS allowed", [tenantId])
    if (!permission.rows[0]?.allowed) throw new AppError('forbidden', 'glossary read access required')
    if (terms.length === 0) return []

    const { rows } = await tx.query<{ source_term: string }>(
      `SELECT source_term FROM glossary_term
       WHERE tenant_id=$1 AND source_locale=$2 AND locale=$3 AND do_not_translate AND source_term=ANY($4::text[])`,
      [tenantId, sourceLocale, targetLocale, terms],
    )
    const protectedTerms = new Set(rows.map((row) => row.source_term))
    return terms.filter((term) => protectedTerms.has(term))
  })
}
