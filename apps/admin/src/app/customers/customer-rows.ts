import { listCustomersInDb } from '@platform/db-repositories/customer-list'
import type { DesktopCustomerRow } from '@/components/desktop/sales-view-state'
import { hasConfiguredDatabaseUrl } from '@/server/api-http'
import { getDb } from '@/server/db'

const LIMIT = 1000

/** Saved contacts as table rows. null without a database or customer access. */
export async function loadCustomerRows(session: { tenantId: string; userId: string }) {
  if (!hasConfiguredDatabaseUrl()) return null
  try {
    const list = await listCustomersInDb(await getDb(), session.tenantId, session.userId, LIMIT)
    if (!list) return null
    const rows: DesktopCustomerRow[] = list.items.map((c) => ({
      id: c.id,
      company: c.company,
      contact: c.contact,
      email: c.email ?? '—',
      country: c.country ?? '—',
      domain: c.email?.split('@')[1] ?? '—',
      inquiriesCount: c.inquiries,
      // No order amounts are recorded per contact, so none is shown
      revenueAmount: 0,
      revenueDisplay: '—',
      lastInteraction: c.lastActivityOn,
      stage: c.stage,
      tag: '—',
      source: c.source ?? '—',
      owner: c.owner ?? '—',
    }))
    const truncated = list.total > rows.length
    return { rows, truncated, total: list.total, stageTotals: truncated ? { ...list.stageTotals, all: list.total } : undefined }
  } catch (error) {
    console.error('customers: list unavailable', error)
    return null
  }
}
