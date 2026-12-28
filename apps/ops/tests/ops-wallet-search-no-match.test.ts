// @vitest-environment happy-dom
// OPS /wallet-metering: a search that matches nothing keeps the search box.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { WalletMeteringWorkbench } from '../src/app/wallet-metering/wallet-metering-workbench'

afterEach(() => vi.unstubAllGlobals())

it('keeps the search box when the keyword matches nothing', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', async () =>
    Response.json({
      canWrite: true,
      providerConnected: true,
      tenants: [],
      ledgerEntries: [],
      pendingReviews: [],
      reconciliationItems: [],
      monthlyFeeLedger: [],
    }),
  )
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () =>
    root.render(
      h(WalletMeteringWorkbench, {
        locale: 'en',
        currentStaffId: 'staff',
        currentStaffRole: 'OPS_RISK',
        autoFetchOnMount: true,
        initialFilters: { keyword: 'nobody' },
      }),
    ),
  )
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
  expect(host.querySelector<HTMLInputElement>('input[name="keyword"]')?.value).toBe('nobody')
  expect(host.querySelector('[data-wallet-metering-state="empty"]')).toBeNull()
  expect(host.querySelector('[data-wallet-metering-no-match]')?.textContent).toContain('Nothing found')
  await act(async () => root.unmount())
})
