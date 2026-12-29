import { PUBLIC_EMAIL_DOMAINS } from '@platform/crm-inquiries/spam-and-intake'
import { listCustomersInDb } from '@platform/db-repositories/customer-list'
import type { DesktopCustomerRow } from '@/components/desktop/sales-view-state'
import { merchantMoney } from '@/lib/money'
import { hasConfiguredDatabaseUrl } from '@/server/api-http'
import { readCustomerFigures } from '@/server/customer-figures'
import { getDb } from '@/server/db'

const LIMIT = 500

/** Keys under which two records may be one customer: the same company name, or the same company mail domain. */
function matchKeys(c: { companyName: string; email: string | null }): readonly string[] {
  const name = c.companyName.trim().toLowerCase()
  const domain = c.email?.split('@')[1]?.toLowerCase()
  return [...(name ? [`name:${name}`] : []), ...(domain && !PUBLIC_EMAIL_DOMAINS.has(domain) ? [`mail:${domain}`] : [])]
}

/** Saved contacts as table rows. null without a database or customer access. */
export async function loadCustomerRows(session: { tenantId: string; userId: string }) {
  if (!hasConfiguredDatabaseUrl()) return null
  try {
    const db = await getDb()
    const list = await listCustomersInDb(db, session.tenantId, session.userId, LIMIT)
    if (!list) return null
    const figures = await readCustomerFigures(db, session)
    const byKey = new Map<string, (typeof list.items)[number][]>()
    for (const c of list.items) for (const key of matchKeys(c)) byKey.set(key, [...(byKey.get(key) ?? []), c])
    const rows: DesktopCustomerRow[] = list.items.map((c) => ({
      id: c.id,
      dealIds: c.dealIds,
      company: c.company,
      companyName: c.companyName,
      contact: c.contact,
      email: c.email ?? '—',
      country: c.country ?? '—',
      domain: c.email?.split('@')[1] ?? '—',
      inquiriesCount: c.inquiries,
      // sorting only; the text lists every currency on its own
      revenueAmount: Number(figures.get(c.id)?.received[0]?.amountMinor ?? 0),
      revenueDisplay:
        figures
          .get(c.id)
          ?.received.map((r) => merchantMoney(r.amountMinor, r.currency))
          .join(' · ') || '—',
      acceptance: figures.get(c.id)?.acceptance ?? null,
      duplicates: [...new Map(matchKeys(c).flatMap((key) => (byKey.get(key) ?? []).map((other) => [other.id, other]))).values()]
        .filter((other) => other.id !== c.id)
        .map((other) => ({ id: other.id, contactName: other.contact, company: other.companyName, email: other.email ?? '' })),
      lastInteraction: c.lastActivityOn,
      stage: c.stage,
      tag: '—',
      source: c.source ?? '—',
      owner: c.owner ?? '—',
    }))
    return { rows, truncated: list.total > rows.length }
  } catch (error) {
    console.error('customers: list unavailable', error)
    return null
  }
}
