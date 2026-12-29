// @vitest-environment happy-dom
// Batch 48: for an accepted quote without an account the dialog names the account the buyer will get.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PaymentCreateDialog } from '@/components/sales/payment-create-dialog'
import { getPaymentCopy } from '@/components/sales/payment-messages'

const account = (id: number, currency: string) => ({
  id: `3a000000-0000-4000-8000-00000000001${id}`,
  label: null,
  bankName: `${currency} Bank`,
  currency,
  accountLast4: `000${id}`,
})
const quote = { id: '3a000000-0000-4000-8000-000000000001', status: 'ACCEPTED', number: 'QT-2026-0001', currency: 'USD', totalMinor: '100' }

describe('b48 payment dialog, account added after acceptance', () => {
  let host: HTMLDivElement | undefined
  afterEach(() => {
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('offers only accounts of the quote currency, says the buyer will get them, and sends the one shown', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}', { status: 403 }))
    vi.stubGlobal('fetch', fetcher)
    host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    await act(async () =>
      root.render(
        createElement(
          PaymentCreateDialog as never,
          {
            open: true,
            onOpenChange: () => {},
            copy: getPaymentCopy('en'),
            locale: 'en',
            plannedQuoteIds: new Set<string>(),
            quotes: [{ ...quote, payoutAccountId: null, payoutAddable: true }],
            channels: { pspConnections: [], paymentLinks: [], enabledLinkDomains: [], payoutAccounts: [account(1, 'EUR'), account(2, 'USD')] },
            onCreated: () => {},
          } as never,
        ),
      ),
    )
    const select = document.querySelector<HTMLSelectElement>('select[name="payoutAccountId"]')
    expect([...(select?.options ?? [])].map((o) => o.textContent)).toEqual(['USD Bank · USD (•••• 0002)'])
    expect(document.querySelector('[data-payout-adding]')?.textContent).toContain('the buyer will see these bank details')
    await act(async () => {
      document.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)).payoutAccountId).toBe(account(2, 'USD').id)
    await act(async () => root.unmount())
  })

  it('preselects nothing when several accounts could be added, and sends only the one chosen', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}', { status: 403 }))
    vi.stubGlobal('fetch', fetcher)
    host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    await act(async () =>
      root.render(
        createElement(
          PaymentCreateDialog as never,
          {
            open: true,
            onOpenChange: () => {},
            copy: getPaymentCopy('en'),
            locale: 'en',
            plannedQuoteIds: new Set<string>(),
            quotes: [{ ...quote, payoutAccountId: null, payoutAddable: true }],
            channels: { pspConnections: [], paymentLinks: [], enabledLinkDomains: [], payoutAccounts: [account(1, 'USD'), account(2, 'USD')] },
            onCreated: () => {},
          } as never,
        ),
      ),
    )
    const select = document.querySelector<HTMLSelectElement>('select[name="payoutAccountId"]') as HTMLSelectElement
    const submit = () =>
      act(async () => {
        document.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })
    expect(select.value).toBe('')
    expect(select.required).toBe(true)
    await submit()
    expect(fetcher).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Choose the receiving account')
    await act(async () => {
      select.value = account(2, 'USD').id
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await submit()
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)).payoutAccountId).toBe(account(2, 'USD').id)
    await act(async () => root.unmount())
  })
})
