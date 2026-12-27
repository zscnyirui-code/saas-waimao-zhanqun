// The language of a quote document: the buyer's, not the admin UI's.
import { OPEN_SITE_LOCALES } from '@platform/core'
import type { Tx } from '@platform/db'

export type QuoteLocale = (typeof OPEN_SITE_LOCALES)[number]

/** A stored buyer language as a language the buyer page has, or null. */
export function toQuoteLocale(value: string | null | undefined): QuoteLocale | null {
  const code = value?.trim().toLowerCase() ?? ''
  if (/^zh[-_](tw|hk|mo|hant)\b/.test(code)) return 'zh-TW'
  const primary = code.split(/[-_]/)[0]
  if (primary === 'zh') return 'zh-CN'
  return OPEN_SITE_LOCALES.find((locale) => locale === primary) ?? null
}

/** The inquiry's language, then the customer's, then the site's default, then English. */
export async function defaultQuoteLocale(tx: Tx, inquiryId: string | null, contactId: string | null): Promise<QuoteLocale> {
  const row = (
    await tx.query<{ inquiry: string | null; contact: string | null; site: string | null }>(
      `SELECT (SELECT i.language FROM inquiry i WHERE i.tenant_id = app_tenant_id() AND i.id = $1::uuid) AS inquiry,
              (SELECT c.language FROM contact c WHERE c.tenant_id = app_tenant_id()
                  AND c.id = coalesce($2::uuid, (SELECT i.contact_id FROM inquiry i WHERE i.tenant_id = app_tenant_id() AND i.id = $1::uuid))) AS contact,
              (SELECT s.default_locale FROM site s WHERE s.tenant_id = app_tenant_id() ORDER BY s.created_at ASC LIMIT 1) AS site`,
      [inquiryId, contactId],
    )
  ).rows[0]
  return toQuoteLocale(row?.inquiry) ?? toQuoteLocale(row?.contact) ?? toQuoteLocale(row?.site) ?? 'en'
}
