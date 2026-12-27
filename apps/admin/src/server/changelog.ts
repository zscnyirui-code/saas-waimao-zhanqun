import type { Db } from '@platform/db'
import type { EnabledAdminLocale } from '@platform/i18n'
import { pickNoticeText } from '@/components/ui/notification-drawer-model'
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
    // Platform announcements this member received; withdrawing one deletes its notification, so it leaves this list too
    const announced = await tx.query<{ id: string; title: Record<string, string>; body: Record<string, string>; publishedAt: Date }>(
      `SELECT id::text AS id, payload -> 'title' AS title, payload -> 'body' AS body, created_at AS "publishedAt"
         FROM notification
        WHERE tenant_id = app_tenant_id() AND user_id = app_user_id() AND event_type = 'announcement.published'
        ORDER BY created_at DESC, id
        LIMIT 50`,
    )
    const notices = announced.rows.flatMap((n) => {
      const title = pickNoticeText(n.title, locale)
      return title?.trim() ? [{ slug: `notice-${n.id}`, title, bodyMd: pickNoticeText(n.body, locale) ?? '', publishedAt: n.publishedAt }] : []
    })
    return [...rows, ...notices]
      .sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime())
      .slice(0, 50)
      .map((row) => ({ ...row, publishedAt: row.publishedAt.toISOString() }))
  })
}
