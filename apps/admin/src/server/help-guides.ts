import type { Db } from '@platform/db'
import type { EnabledAdminLocale } from '@platform/i18n'
import type { AdminSession } from './session'

type Guide = { slug: string; title: string; bodyMd: string; publishedAt: Date }

export async function listHelpGuides(db: Db, session: AdminSession, locale: EnabledAdminLocale, context: string) {
  // 0140：指南由平台共用。经商户只读事务验证当前成员；RLS 只按发布状态过滤，排期另行校验。
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { rows } = await tx.query<Guide>(
      `SELECT slug, title, body_md AS "bodyMd", published_at AS "publishedAt"
         FROM help_article
        WHERE kind = 'GUIDE' AND status = 'PUBLISHED' AND published_at <= CURRENT_TIMESTAMP
          AND locale = $1 AND context_keys @> ARRAY[$2]::text[]
        ORDER BY published_at DESC, slug COLLATE "C" ASC`,
      [locale, context],
    )
    return rows.map((row) => ({ ...row, publishedAt: row.publishedAt.toISOString() }))
  })
}
