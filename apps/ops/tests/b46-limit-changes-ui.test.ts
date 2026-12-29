// @vitest-environment happy-dom
// Batch 46: staff see what a limit change did; emptying a field warns when the default is below what is used.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it } from 'vitest'
import { StaffAuditWorkbench } from '../src/app/staff-audit/staff-audit-workbench.tsx'
import { TenantLimits } from '../src/components/workbench/tenant-limits.tsx'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const GB = 1024 ** 3
const change = { limit: 'storageBytes', from: null, to: 20 * GB, reason: 'Agreed in ticket 7' } as const

async function mount(node: ReturnType<typeof h>) {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => root.render(node))
  return { host, done: () => act(async () => root.unmount()).then(() => host.remove()) }
}
const limits = (members: number, used: number, storage: number) => ({
  members: { limit: members, own: true, used },
  sites: { limit: 1, own: false },
  customDomains: { limit: 2, own: false },
  storageBytes: { limit: String(storage), own: true },
  monthlyPageviews: { limit: null, own: false },
})

it('warns for an empty field only when the default is below the use', async () => {
  const over = await mount(
    h(TenantLimits, { tenantId: 't', locale: 'en', limits: limits(30, 12, 20 * GB), canChange: true, storageUsedBytes: String(11 * GB) }),
  )
  expect(over.host.querySelector('[data-storage-warning]')?.textContent).toContain('11 GB')
  expect(over.host.querySelector('[data-member-warning]')?.textContent).toContain('12')
  await over.done()
  const under = await mount(
    h(TenantLimits, { tenantId: 't', locale: 'en', limits: limits(30, 10, 20 * GB), canChange: true, storageUsedBytes: String(10 * GB) }),
  )
  expect(under.host.querySelector('[data-storage-warning], [data-member-warning]')).toBeNull()
  await under.done()
})

it('lists the changes on the tenant page', async () => {
  const page = await mount(
    h(TenantLimits, {
      tenantId: 't',
      locale: 'en',
      limits: limits(10, 1, 20 * GB),
      canChange: false,
      changes: [{ ...change, id: 'a', at: '2026-12-29 09:00' }],
    }),
  )
  const text = page.host.querySelector('[data-limit-changes]')?.textContent
  expect(text).toContain('Storage: platform default → 20 GB')
  expect(text).toContain('Agreed in ticket 7')
  await page.done()
})

it('shows them in the audit list', async () => {
  const item = {
    safeKey: 'k',
    auditShortRef: 'AUD-1',
    occurredAtIso: '2026-12-29T00:00:00.000Z',
    occurredAtMalaysia: '2026-12-29 08:00',
    operatorShortRef: 'STF-1',
    tenantShortRef: 'TNT-1',
    targetType: 'staff_action',
    targetShortRef: 'OBJ-1',
    actionType: 'FREE_LIMIT_ADJUST',
    riskLevel: 'NORMAL' as const,
    reason: 'Storage limit changed by the platform',
    requestId: 'REQ-1',
    limitChange: { ...change, limit: 'members' as const, from: 10, to: 25 },
  }
  const page = await mount(
    h(StaffAuditWorkbench, {
      locale: 'en',
      currentStaffId: 's',
      currentStaffRole: 'SUPPORT',
      initialPage: { items: [item], nextCursor: null, hasMore: false },
      autoFetchOnMount: false,
    } as never),
  )
  expect(page.host.querySelector('[data-audit-row="k"]')?.textContent).toContain('Members: 10 → 25')
  expect(page.host.querySelector('[data-audit-mobile-card="k"]')?.textContent).toContain('Agreed in ticket 7')
  await page.done()
})
