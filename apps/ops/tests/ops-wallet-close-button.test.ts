// @vitest-environment happy-dom
// OPS /wallet-metering: a waiting request has a Withdraw button for its author and a Refuse button for everyone else.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { WalletMeteringWorkbench } from '../src/app/wallet-metering/wallet-metering-workbench'

afterEach(() => vi.unstubAllGlobals())

const review = (reviewId: string, initiatorStaffId: string) => ({
  reviewId,
  initiatorStaffId,
  actionType: 'COMPENSATION_GRANT',
  tenantId: 'a3000000-0000-4000-8000-000000000001',
  tenantName: 'Alpha',
  currency: 'USD',
  amountMinor: '100',
  reason: 'Outage',
  requestedAt: '2026-12-28T00:00:00Z',
})

it('closes a request with a reason', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const posted: unknown[] = []
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') posted.push(JSON.parse(String(init.body)))
    return Response.json({
      canWrite: true,
      providerConnected: true,
      tenants: [
        {
          tenantId: 'a3000000-0000-4000-8000-000000000001',
          tenantName: 'Alpha',
          currency: 'USD',
          balanceMinor: '0',
          compensationBalanceMinor: '0',
          freeQuotaCapUnits: '0',
        },
      ],
      ledgerEntries: [],
      pendingReviews: [review('mine-id', 'me'), review('their-id', 'other')],
      reconciliationItems: [],
      monthlyFeeLedger: [],
    })
  })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(h(WalletMeteringWorkbench, { locale: 'en', currentStaffId: 'me', currentStaffRole: 'OPS_RISK', autoFetchOnMount: true })))
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
  const buttons = [...host.querySelectorAll<HTMLButtonElement>('[data-wallet-review-action="open-close"]')]
  expect(buttons.map((b) => b.textContent)).toEqual(['Withdraw', 'Refuse'])
  await act(async () => buttons[1]?.click())
  const box = host.querySelector<HTMLTextAreaElement>('textarea[name="closeReason"]')
  if (!box) throw new Error('reason box')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(box, 'Wrong merchant')
    box.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => box.closest('form')?.requestSubmit())
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
  expect(posted).toEqual([{ reviewId: 'their-id', decision: 'CLOSE', reviewReason: 'Wrong merchant' }])
  await act(async () => root.unmount())
})
