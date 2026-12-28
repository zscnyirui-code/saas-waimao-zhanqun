// @vitest-environment happy-dom
// R-046 on the wallet page: a role is offered only the kinds of adjustment it may make, with a note instead of the others.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import en from '@/app/wallet-metering/messages.en.json'
import { PriceListPanel } from '@/app/wallet-metering/price-list-panel'
import { WalletMeteringWorkbench } from '@/app/wallet-metering/wallet-metering-workbench'

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)

async function render(element: ReturnType<typeof createElement>, body: unknown): Promise<HTMLElement> {
  vi.stubGlobal('fetch', async () => Response.json(body))
  const host = document.body.appendChild(document.createElement('div'))
  await act(async () => createRoot(host).render(element))
  await act(async () => {})
  return host
}
const offered = (host: HTMLElement) => Array.from(host.querySelectorAll<HTMLInputElement>('input[name="actionType"]'), (input) => input.value)
const workbench = (role: string, adjustActions: string[]) =>
  render(createElement(WalletMeteringWorkbench, { locale: 'en', currentStaffId: 'me', currentStaffRole: role, liveData: true }), {
    canWrite: true,
    adjustActions,
    providerConnected: true,
    tenants: [{ tenantId: 't-1', tenantName: 'Acme', currency: 'USD', balanceMinor: '0', compensationBalanceMinor: '0', freeQuotaCapUnits: '0' }],
    ledgerEntries: [],
    pendingReviews: [],
    reconciliationItems: [],
    monthlyFeeLedger: [],
  })

describe('wallet page by staff role', () => {
  it('lets finance adjust money and tells operations that finance does', async () => {
    const finance = await workbench('FINANCE_OPS', ['MANUAL_CREDIT', 'REVERSAL', 'COMPENSATION_GRANT'])
    expect(offered(finance)).toEqual(['MANUAL_CREDIT', 'REVERSAL', 'COMPENSATION_GRANT'])
    expect(finance.querySelector('[data-readonly-guard]')).toBeNull()
    const operations = await workbench('OPERATIONS', ['COMPENSATION_GRANT', 'FREE_QUOTA_CAP_ADJUST'])
    expect(offered(operations)).toEqual(['COMPENSATION_GRANT', 'FREE_QUOTA_CAP_ADJUST'])
    expect(operations.querySelector<HTMLInputElement>('input[name="actionType"]:checked')?.value).toBe('COMPENSATION_GRANT')
    expect(operations.textContent).toContain(en.wallet.financeOnlyNote)
  })

  it('shows no publish button to a role that may not publish', async () => {
    const draft = { id: 'd', version: 2, status: 'DRAFT', markupBps: 3000, effectiveFrom: null, publishedBy: null, note: 'n', inEffect: false, items: [] }
    const host = await render(createElement(PriceListPanel, { locale: 'en' }), {
      canWrite: true,
      canPublish: false,
      lists: [draft],
      models: [],
      rates: [],
    })
    expect(host.textContent).toContain('A platform administrator publishes this draft.')
    expect(Array.from(host.querySelectorAll('button'), (b) => b.textContent)).not.toContain('Publish version')
  })
})
