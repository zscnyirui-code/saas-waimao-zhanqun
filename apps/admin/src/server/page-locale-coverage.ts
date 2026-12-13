import { AppError, type SiteLocale } from '@platform/core'
import type { Db } from '@platform/db'
import type { AdminSession } from './session'

// C5-09 固定展示这三个 R1 语言；排列不取决于站点配置或翻译记录的插入顺序。
const locales = ['en', 'zh-CN', 'zh-TW'] as const satisfies readonly SiteLocale[]
type Row = {
  page_found: boolean
  locale: (typeof locales)[number]
  enabled: boolean
  has_draft: boolean
  status: 'UP_TO_DATE' | 'STALE' | 'MANUAL_LOCKED' | null
  source_locale: SiteLocale | null
}

// 在库内判断是否存有对象（包括 {}），不读出正文，也不据此推断翻译质量或发布状态。
const query = `
  SELECT p.id IS NOT NULL AS page_found, l.locale,
         coalesce(l.locale = ANY(s.locales), false) AS enabled,
         coalesce(jsonb_typeof(p.draft_data -> 'locales' -> l.locale) = 'object', false) AS has_draft,
         ts.status, ts.source_locale
  FROM membership m JOIN tenant t ON t.id = m.tenant_id
  CROSS JOIN unnest($4::text[]) WITH ORDINALITY AS l(locale, seq)
  LEFT JOIN (page p JOIN site s ON s.tenant_id = p.tenant_id AND s.id = p.site_id)
    ON p.tenant_id = m.tenant_id AND p.id = $3
  LEFT JOIN translation_status ts ON ts.tenant_id = m.tenant_id AND ts.page_id = p.id AND ts.locale = l.locale
  WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.status = 'ACTIVE'
    AND t.status IN ('ONBOARDING', 'ACTIVE') AND app_member_can(m.tenant_id, 'page.edit', 'read')
  ORDER BY l.seq`

export function readPageLocaleCoverage(db: Db, session: AdminSession, pageId: string) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { rows } = await tx.query<Row>(query, [session.tenantId, session.userId, pageId, locales])
    if (!rows[0]) throw new AppError('forbidden', '不能查看页面语言状态')
    if (!rows[0].page_found) throw new AppError('not_found', '页面不存在')
    return rows.map((r) => ({ locale: r.locale, enabled: r.enabled, hasDraft: r.has_draft, status: r.status, sourceLocale: r.source_locale }))
  })
}
