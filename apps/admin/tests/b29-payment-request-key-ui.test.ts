// @vitest-environment happy-dom
// Batch 29: the quote desk sent one fixed idempotency key per quote, so after a request was closed (returned in full,
// expired) the next one was refused as already existing.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { BankSlipPanel } from '@/app/quotes/payments/[requestId]/bank-slip-panel'
import { type MerchantQuotesSnapshotView, SalesQuotesDesktop } from '@/components/desktop/sales-quotes'

describe('batch 29 payment request from the quote desk', () => {
  it('uses a new idempotency key for each request', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const keys: string[] = []
    const snapshot = {
      quotes: [
        {
          id: '29b00000-0000-4000-8000-000000000001',
          kind: 'QUOTE',
          number: 'QT-2026-0001',
          status: 'ACCEPTED',
          displayStatus: 'accepted',
          currency: 'USD',
          totalMinor: '17500',
          createdAtIso: '2026-12-20T00:00:00.000Z',
          updatedAtIso: '2026-12-20T00:00:00.000Z',
        },
      ],
      paymentRequests: [],
      channels: { pspConnections: [{ id: 'c', provider: 'PAYPAL', mode: 'TEST' }], payoutAccounts: [], paymentLinks: [], enabledLinkDomains: [] },
    } as unknown as MerchantQuotesSnapshotView
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit = {}) => {
      if (init.method === 'POST') keys.push((JSON.parse(String(init.body)) as { idempotencyKey: string }).idempotencyKey)
      return new Response(JSON.stringify(init.method === 'POST' ? { code: 'conflict' } : snapshot), { status: init.method === 'POST' ? 409 : 200 })
    })
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    await act(async () => root.render(h(SalesQuotesDesktop, { locale: 'en', liveEnabled: true, canCreate: true, initialSnapshot: snapshot })))
    const press = async () => {
      const button = await vi.waitFor(() => {
        const found = document.querySelector<HTMLButtonElement>('[data-quote-live-action="create-payment-request"]')
        if (!found || found.disabled) throw new Error('not ready')
        return found
      })
      await act(async () => button.click())
    }
    const view = [...document.querySelectorAll('button')].find((b) => b.textContent === 'View')
    await act(async () => view?.click())
    await press()
    await press()
    expect(keys).toHaveLength(2)
    expect(new Set(keys).size).toBe(2)
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })
})

describe('batch 29 slip panel on a returned request', () => {
  it.each([
    ['en', 'Reject this slip'],
    ['zh-CN', '请拒绝这张水单'],
  ] as const)('%s offers no accept and says what to do', async (locale, sentence) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async () =>
      Response.json({
        paymentRequest: { currency: 'USD', amountMinor: '17500', status: 'REFUNDED' },
        bankSlips: [
          {
            id: 's',
            source: 'BUYER',
            status: 'SUBMITTED',
            currency: 'USD',
            amountMinor: '17500',
            payerReference: null,
            slipStorageKey: 'k',
            createdAtIso: '2026-12-20T00:00:00.000Z',
            reviewNote: null,
          },
        ],
      }),
    )
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    await act(async () => root.render(h(BankSlipPanel, { requestId: 'r', locale })))
    await vi.waitFor(() => expect(host.querySelector('[data-slip-reject]')).not.toBeNull())
    expect(host.querySelector('[data-slip-confirm]')).toBeNull()
    expect(host.querySelector('[data-slip-refunded]')?.textContent).toContain(sentence)
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })
})
