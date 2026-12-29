import { isPublicEmailDomain } from '@platform/crm-inquiries/spam-and-intake'
import { listCustomersInDb } from '@platform/db-repositories/customer-list'
import type { DesktopCustomerRow } from '@/components/desktop/sales-view-state'
import { merchantMoney } from '@/lib/money'
import { hasConfiguredDatabaseUrl } from '@/server/api-http'
import { readCustomerFigures, readOwnMailDomains } from '@/server/customer-figures'
import { getDb } from '@/server/db'

const LIMIT = 500
const SUGGESTED = 5
/** Typed where no company is known; two records sharing one of these have nothing in common. */
const NO_COMPANY = new Set(['n/a', 'na', 'n.a.', 'none', '无', '没有', '个人'])

/** Keys under which two records may be one customer: the same company name, or the same company mail domain. */
function matchKeys(c: { companyName: string; email: string | null }, ownDomains: ReadonlySet<string>): readonly string[] {
  const name = c.companyName.trim().toLowerCase()
  // a real name has at least two letters or digits
  const named = /[\p{L}\p{N}][^\p{L}\p{N}]*[\p{L}\p{N}]/u.test(name) && !NO_COMPANY.has(name)
  const domain = c.email?.split('@')[1]?.toLowerCase()
  const company = domain && !isPublicEmailDomain(domain) && !ownDomains.has(domain)
  return [...(named ? [`name:${name}`] : []), ...(company ? [`mail:${domain}`] : [])]
}

/** Saved contacts as table rows. null without a database or customer access. */
export async function loadCustomerRows(session: { tenantId: string; userId: string }) {
  if (!hasConfiguredDatabaseUrl()) return null
  try {
    const db = await getDb()
    const list = await listCustomersInDb(db, session.tenantId, session.userId, LIMIT)
    if (!list) return null
    const [figures, ownDomains] = await Promise.all([readCustomerFigures(db, session), readOwnMailDomains(db, session)])
    const byKey = new Map<string, (typeof list.items)[number][]>()
    for (const c of list.items) {
      for (const key of matchKeys(c, ownDomains)) {
        const group = byKey.get(key)
        if (group) group.push(c)
        else byKey.set(key, [c])
      }
    }
    const matches = (c: (typeof list.items)[number]) => {
      const found = new Map(matchKeys(c, ownDomains).flatMap((key) => (byKey.get(key) ?? []).map((other) => [other.id, other])))
      found.delete(c.id)
      return [...found.values()]
    }
    const rows: DesktopCustomerRow[] = list.items.map((c) => {
      const duplicates = matches(c)
      return {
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
        revenueCurrencies: figures.get(c.id)?.received.map((r) => r.currency) ?? [],
        acceptance: figures.get(c.id)?.acceptance ?? null,
        duplicates: duplicates
          .slice(0, SUGGESTED)
          .map((other) => ({ id: other.id, contactName: other.contact, company: other.companyName, email: other.email ?? '' })),
        duplicateCount: duplicates.length,
        lastInteraction: c.lastActivityOn,
        stage: c.stage,
        tag: '—',
        source: c.source ?? '—',
        owner: c.owner ?? '—',
      }
    })
    return { rows, truncated: list.total > rows.length }
  } catch (error) {
    console.error('customers: list unavailable', error)
    return null
  }
}
