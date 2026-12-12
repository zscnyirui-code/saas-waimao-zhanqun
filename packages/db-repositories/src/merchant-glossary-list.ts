// B7-01：按租户和明确的源语言 / 目标语言对分页读取普通术语。
import { AppError, isSiteLocale } from '@platform/core'
import type { Db } from '@platform/db'
import { assertNonEmptyText, assertUuidInput } from './helpers.ts'

interface MerchantMember {
  readonly tenantId: string
  readonly userId: string
}

interface MerchantGlossaryListQuery {
  readonly sourceLocale: string
  readonly targetLocale: string
  readonly limit?: number
  readonly afterSourceTerm?: string
}

interface MerchantGlossaryPage {
  readonly terms: readonly { readonly sourceTerm: string; readonly target: string }[]
  readonly nextSourceTerm: string | null
}

/** 成员身份由认证调用方提供。仅在确有下一页时返回原词游标。 */
export async function listMerchantGlossaryTerms(db: Db, member: MerchantMember, input: MerchantGlossaryListQuery): Promise<MerchantGlossaryPage> {
  const tenantId = assertUuidInput(member.tenantId, 'tenantId')
  const userId = assertUuidInput(member.userId, 'userId')
  const { sourceLocale, targetLocale } = input
  if (!isSiteLocale(sourceLocale) || !isSiteLocale(targetLocale) || sourceLocale === targetLocale) {
    throw new AppError('invalid_input', 'two distinct supported site locales are required')
  }
  const limit = input.limit === undefined ? 50 : input.limit
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new AppError('invalid_input', 'limit must be an integer between 1 and 100')
  }
  const cursor = input.afterSourceTerm === undefined ? null : assertNonEmptyText(input.afterSourceTerm, 'afterSourceTerm')

  return db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const permission = await tx.query<{ allowed: boolean }>("SELECT app_member_can($1::uuid, 'fact.manage', 'read') AS allowed", [tenantId])
    if (!permission.rows[0]?.allowed) throw new AppError('forbidden', 'glossary read access required')

    // 唯一键包含租户、源语、原词、目标语。在已固定租户和语言对时，只需按原词续页。
    const { rows } = await tx.query<{ source_term: string; target: string }>(
      `SELECT source_term, target FROM glossary_term
       WHERE tenant_id = $1::uuid AND source_locale = $2 AND locale = $3 AND NOT do_not_translate
         AND ($4::text IS NULL OR source_term > $4::text)
       ORDER BY source_term ASC LIMIT $5::integer`,
      [tenantId, sourceLocale, targetLocale, cursor, limit + 1],
    )
    const terms = rows.slice(0, limit).map(({ source_term, target }) => ({ sourceTerm: source_term, target }))
    return { terms, nextSourceTerm: rows.length > limit ? (terms.at(-1)?.sourceTerm ?? null) : null }
  })
}
