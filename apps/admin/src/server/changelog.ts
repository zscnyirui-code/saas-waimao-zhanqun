import type { Db } from '@platform/db'
import type { EnabledAdminLocale } from '@platform/i18n'
import type { AdminSession } from './session'

type ChangelogRow = { slug: string; title: string; bodyMd: string; publishedAt: Date }

export async function listPublishedChangelog(db: Db, session: AdminSession, locale: EnabledAdminLocale) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { rows } = await tx.query<ChangelogRow>(
      `SELECT slug, title, body_md AS "bodyMd", published_at AS "publishedAt"
         FROM help_article
        WHERE kind = 'CHANGELOG' AND status = 'PUBLISHED' AND locale = $1
          AND published_at <= CURRENT_TIMESTAMP
        ORDER BY published_at DESC, slug COLLATE "C" ASC
        LIMIT 50`,
      [locale],
    )
    return rows.map((row) => ({ ...row, publishedAt: row.publishedAt.toISOString() }))
  })
}
