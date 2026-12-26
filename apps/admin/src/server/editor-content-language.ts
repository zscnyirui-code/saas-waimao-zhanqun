// 网站内容语言与界面语言是两回事：编辑器默认打开网站默认语言的内容，并如实说明发布后首页 / 显示哪种语言。
import type { Db } from '@platform/db'
import type { PageSession } from './pages'

export type ContentLanguage = 'en' | 'zh-CN'

export type ContentLanguageInfo = {
  readonly defaultLocale: ContentLanguage
  readonly enabled: readonly ContentLanguage[]
  /** 默认语言的首页是否已有草稿 */
  readonly defaultDraft: boolean
  /** 线上版本的首页 / 是否已经是默认语言的内容 */
  readonly defaultLive: boolean
}

const isContentLanguage = (v: unknown): v is ContentLanguage => v === 'en' || v === 'zh-CN'

/** 没有站点，或默认语言不是编辑器支持的语种时返回 null（编辑器按原样打开） */
export async function loadContentLanguage(db: Db, session: PageSession): Promise<ContentLanguageInfo | null> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ default_locale: string; locales: string[] | null; default_draft: boolean; default_live: boolean }>(
      `SELECT s.default_locale, s.locales,
              EXISTS (SELECT 1 FROM page p WHERE p.tenant_id = s.tenant_id AND p.site_id = s.id AND p.page_type = 'HOME'
                        AND jsonb_exists(p.draft_data -> 'locales', s.default_locale)) AS default_draft,
              EXISTS (SELECT 1 FROM site_release r
                        JOIN site_spec_version v ON v.id = r.spec_version_id AND v.tenant_id = r.tenant_id
                       CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(v.spec -> 'pages') = 'array' THEN v.spec -> 'pages' ELSE '[]'::jsonb END) AS e(entry)
                       WHERE r.id = s.current_release_id AND r.tenant_id = s.tenant_id
                         AND ((e.entry ->> 'route' = '/' AND e.entry ->> 'locale' = s.default_locale)
                           OR (e.entry ->> 'type' = 'HOME' AND jsonb_exists(e.entry -> 'document' -> 'locales', s.default_locale)))) AS default_live
         FROM site s WHERE s.tenant_id = $1 ORDER BY s.created_at LIMIT 1`,
      [session.tenantId],
    )
    const row = res.rows[0]
    if (!row || !isContentLanguage(row.default_locale)) return null
    return {
      defaultLocale: row.default_locale,
      enabled: (row.locales ?? []).filter(isContentLanguage),
      defaultDraft: row.default_draft,
      defaultLive: row.default_live,
    }
  })
}
