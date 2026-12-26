// The ops API sends hundredths for every currency; a currency without decimals is shown without them.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { formatWalletMinorBalance } from '@/app/tenant-directory/tenant-directory-model'
import { TenantDetailWorkbench } from '@/components/workbench/tenant-detail'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), usePathname: () => '/' }))

const page = (currency: string, balanceMinor: string) =>
  renderToStaticMarkup(
    h(TenantDetailWorkbench, {
      tenantId: 'a1000000-0000-4000-8000-000000000001',
      locale: 'en',
      wallet: { currency, balanceMinor },
      liveDetail: {
        connected: true,
        detail: { tenant: { trustLevel: 'T0', siteStatus: 'ACTIVE' }, edgeRoutes: [], pendingActions: [], recentAuditLogs: [] },
      } as never,
    }),
  )

it('the tenant page and the directory show VND without decimals', () => {
  expect(page('VND', '50000000')).toMatch(/VND 500000(?![.\d])/)
  expect(page('USD', '20000')).toContain('USD 200.00')
  expect(formatWalletMinorBalance(50_000_000n, 'VND')).toBe('VND 500,000')
  expect(formatWalletMinorBalance(20_000n, 'USD')).toBe('USD 200.00')
})
