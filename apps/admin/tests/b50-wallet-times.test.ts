// @vitest-environment happy-dom
// Charge times are shown in the reader's own zone, with the zone named, never as the stored ISO text.

import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { WalletRefundDisputeWorkbench } from '@/app/wallet/refund-dispute/wallet-refund-dispute-workbench'
import { WalletRefundInvoiceWorkbench } from '@/app/wallet/refund-invoice-sample/wallet-refund-invoice-workbench'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => '/wallet' }))

const ISO = '2026-12-16T06:22:33.123Z'
const SHOWN = '2026-12-16 14:22 GMT+8'

describe('charge times on the wallet refund pages', () => {
  beforeAll(() => {
    vi.stubEnv('TZ', 'Asia/Shanghai')
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  })
  afterAll(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  const text = async (element: Parameters<ReturnType<typeof createRoot>['render']>[0]) => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    await act(async () => root.render(element))
    const out = document.body.textContent ?? ''
    await act(async () => root.unmount())
    host.remove()
    return out
  }

  it('on the refund and invoice page', async () => {
    const out = await text(
      createElement(WalletRefundInvoiceWorkbench, {
        locale: 'en',
        autoFetch: false,
        initialSnapshot: {
          serviceConnected: true,
          usageItems: [
            { id: 'u1', title: 'Translation', serviceModule: 'm', occurredAt: ISO, quantityDisplay: '1', billedAmountDisplay: 'USD 1.00', status: 'settled' },
          ],
        },
      }),
    )
    expect(out).toContain(SHOWN)
    expect(out).not.toContain(ISO)
  })

  it('on the refund and dispute page', async () => {
    const out = await text(
      createElement(WalletRefundDisputeWorkbench, {
        locale: 'en',
        autoFetch: false,
        initialSnapshot: {
          ledgerConnected: true,
          usageCharges: [{ id: 'c1', title: 'Translation', settledAt: ISO, amountMinor: '100', currency: 'USD' }],
        },
      }),
    )
    expect(out).toContain(SHOWN)
    expect(out).not.toContain(ISO)
  })
})
