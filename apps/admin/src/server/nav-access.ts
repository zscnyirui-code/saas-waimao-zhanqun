// Which navigation entries this member has no right to open, per the role table in 00-共用规范.md 5.2.
// Navigation only: every page and API behind an entry checks the role itself.
import { hasConfiguredDatabaseUrl, isValidUuid } from './api-http'
import { getDb } from './db'
import type { AdminSession } from './session'

/** An entry shows when the member may read at least one of these; role_grant grants count (app_member_can reads them). */
const SITE = ['page.edit', 'site.publish', 'domain.manage']
const QUOTES = ['quote.create', 'quote.send', 'payment_request.create', 'refund.create']
const MARKETING = ['social.connect', 'content_plan.manage', 'autopilot.grant']
const AUTOMATION = ['autopilot.grant', 'inquiry.reply', 'content_plan.manage']
const NEEDS: Record<string, readonly string[]> = {
  '/inquiries': ['inquiry.view'],
  '/live-chat': ['inquiry.view'],
  '/customers': ['inquiry.view'],
  '/quotes': QUOTES,
  '/site': SITE,
  '/site/pages': ['page.edit'],
  '/site/pages/live': ['page.edit'],
  '/site/theme': ['page.edit'],
  '/site/domains': ['domain.manage'],
  '/site/releases': ['site.publish'],
  '/editor': ['page.edit'],
  '/seo': ['page.edit'],
  '/products': ['product.manage'],
  '/mobile/products': ['product.manage'],
  '/assets': ['product.manage'],
  '/facts': ['fact.manage'],
  '/content': ['fact.manage'],
  '/marketing': MARKETING,
  '/marketing/accounts': ['social.connect'],
  '/marketing/plans': ['content_plan.manage'],
  '/marketing/posts': ['content_plan.manage'],
  '/marketing/grants': ['autopilot.grant'],
  '/automation': AUTOMATION,
  '/mobile/approvals': AUTOMATION,
  '/wallet': ['wallet.manage'],
}

/** The hrefs to leave out of the navigation. The local demo workspace has no database row and keeps every entry. */
export async function hiddenNavHrefs(session: AdminSession): Promise<string[]> {
  if (!hasConfiguredDatabaseUrl() || !isValidUuid(session.tenantId) || !isValidUuid(session.userId)) return []
  const db = await getDb()
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ permission: string }>(`SELECT p AS permission FROM unnest($2::text[]) AS p WHERE app_member_can($1::uuid, p, 'read')`, [
      session.tenantId,
      [...new Set(Object.values(NEEDS).flat())],
    ])
    const held = new Set(res.rows.map((r) => r.permission))
    return Object.entries(NEEDS)
      .filter(([, any]) => !any.some((permission) => held.has(permission)))
      .map(([href]) => href)
  })
}
