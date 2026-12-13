import { AppError, type SiteLocale } from '@platform/core'
import type { Db } from '@platform/db'
import type { AdminSession } from './session'

const pageSize = 50
const locales = ['en', 'zh-CN', 'zh-TW'] as const satisfies readonly SiteLocale[]
const access = `WITH member_access AS (
  SELECT m.tenant_id FROM membership m JOIN tenant t ON t.id = m.tenant_id
  WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.status = 'ACTIVE' AND t.status IN ('ONBOARDING','ACTIVE')
    AND app_member_can(m.tenant_id, 'page.edit', 'read')
)`

type HistoryRow = { draft_version: number | null } & ({ version: null } | { version: number; author_type: 'AI' | 'USER' | 'SYSTEM'; created_at: Date })

export function listSavedVersions(db: Db, session: AdminSession, pageId: string, before: number | null) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { rows } = await tx.query<HistoryRow>(
      `${access}
       SELECT p.draft_version, v.version, v.author_type, v.created_at FROM member_access a
       LEFT JOIN page p ON p.tenant_id = a.tenant_id AND p.id = $3
       LEFT JOIN page_version v ON v.tenant_id = a.tenant_id AND v.page_id = p.id AND ($4::int IS NULL OR v.version < $4)
       ORDER BY v.version DESC LIMIT $5`,
      [session.tenantId, session.userId, pageId, before, pageSize + 1],
    )
    const first = rows[0]
    if (!first) throw new AppError('forbidden', '不能查看页面版本')
    if (first.draft_version === null) throw new AppError('not_found', '页面不存在')
    const versions = rows
      .slice(0, pageSize)
      .flatMap((v) => (v.version === null ? [] : [{ version: v.version, authorType: v.author_type, createdAt: v.created_at.toISOString() }]))
    return { currentDraftVersion: first.draft_version, versions, nextBefore: rows.length > pageSize ? (versions.at(-1)?.version ?? null) : null }
  })
}

type DiffRow = {
  found: boolean
  locale: (typeof locales)[number]
  change: 'ADDED' | 'REMOVED' | 'CHANGED' | 'UNCHANGED' | 'ABSENT_BOTH' | 'UNAVAILABLE'
}

export function compareSavedVersions(db: Db, session: AdminSession, pageId: string, from: number, to: number) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    // SQL NULL 表示没有这个键；JSON null 是已存但不能比较的值。只把分类带出数据库。
    const { rows } = await tx.query<DiffRow>(
      `${access}
       SELECT f.version IS NOT NULL AND t.version IS NOT NULL AS found, l.locale,
              CASE WHEN jsonb_typeof(d.old_value) <> 'object' OR jsonb_typeof(d.new_value) <> 'object' THEN 'UNAVAILABLE'
                   WHEN d.old_value IS NULL AND d.new_value IS NULL THEN 'ABSENT_BOTH'
                   WHEN d.old_value IS NULL THEN 'ADDED'
                   WHEN d.new_value IS NULL THEN 'REMOVED'
                   WHEN d.old_value = d.new_value THEN 'UNCHANGED' ELSE 'CHANGED' END AS change
       FROM member_access a CROSS JOIN unnest($6::text[]) WITH ORDINALITY AS l(locale, seq)
       LEFT JOIN page p ON p.tenant_id = a.tenant_id AND p.id = $3
       LEFT JOIN page_version f ON f.tenant_id = a.tenant_id AND f.page_id = p.id AND f.version = $4
       LEFT JOIN page_version t ON t.tenant_id = a.tenant_id AND t.page_id = p.id AND t.version = $5
       CROSS JOIN LATERAL (SELECT f.data -> 'locales' -> l.locale AS old_value, t.data -> 'locales' -> l.locale AS new_value) d
       ORDER BY l.seq`,
      [session.tenantId, session.userId, pageId, from, to, locales],
    )
    if (!rows[0]) throw new AppError('forbidden', '不能比较页面版本')
    if (!rows[0].found) throw new AppError('not_found', '页面版本不存在')
    return { fromVersion: from, toVersion: to, locales: rows.map(({ locale, change }) => ({ locale, change })) }
  })
}
