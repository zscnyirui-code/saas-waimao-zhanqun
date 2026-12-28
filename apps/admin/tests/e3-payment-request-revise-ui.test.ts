// @vitest-environment happy-dom
// Page item #83 /quotes/payments/[requestId]: an edit supersedes the request, so the page moves to the revised one.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { toShortEntityRef } from '@/app/quotes/payments/[requestId]/payment-request-detail-model'
import { PaymentRequestDetailWorkbench } from '@/app/quotes/payments/[requestId]/payment-request-detail-workbench'

const LINK_A = '3a000000-0000-4000-8000-000000000062'
const LINK_B = '3b000000-0000-4000-8000-000000000061'

describe('#83 payment request revision', () => {
  it('opens the revised request after an edit, since the old one is expired', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {})
    vi.stubGlobal('fetch', async () => Response.json({ receiptId: 'r-1', paymentRequest: { id: LINK_B, status: 'PENDING', amountMinor: '50000' } }))
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    const initialSnapshot = {
      b007Connected: true,
      b008Connected: true,
      detailEndpointConnected: true,
      viewerRole: 'OWNER',
      paymentRequest: {
        id: LINK_A,
        milestoneSeq: 1,
        milestoneKind: 'DEPOSIT' as const,
        method: 'PAYMENT_LINK' as const,
        status: 'PENDING' as const,
        currency: 'USD',
        amountMinor: '50000',
        paidMinor: '0',
        expiresAtIso: '2030-01-01T00:00:00.000Z',
      },
      events: [],
    }
    await act(async () => {
      root.render(createElement(PaymentRequestDetailWorkbench, { requestId: LINK_A, locale: 'en', initialSnapshot, pollingEnabled: false }))
    })
    const click = async (selector: string) => {
      const found = host.querySelector<HTMLElement>(selector)
      if (!found) throw new Error(`missing ${selector}`)
      await act(async () => found.click())
    }
    await click('[data-pr-action-trigger="edit"]')
    await click('dialog input[type="checkbox"]')
    const code = host.querySelector<HTMLInputElement>('[data-ox01-input]')
    if (!code) throw new Error('missing code field')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(code, '123456')
      code.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click('[data-pr-confirm-submit="edit"]')
    // the receipt names the request that now stands, not the one the edit expired
    const receipt = host.querySelector('[data-pr-receipt="edit"]')?.textContent ?? ''
    expect(receipt).toContain(toShortEntityRef(LINK_B, 'PRQ'))
    expect(receipt).not.toContain(toShortEntityRef(LINK_A, 'PRQ'))
    const done = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Done')
    await act(async () => done?.click())
    expect(assign).toHaveBeenCalledWith(`/quotes/payments/${LINK_B}`)
    await act(async () => root.unmount())
  })
})

describe('#83 a payment request that is not there', () => {
  it('says not found when both routes answer 404', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async () => Response.json({ code: 'not_found' }, { status: 404 }))
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    await act(async () => {
      root.render(createElement(PaymentRequestDetailWorkbench, { requestId: LINK_A, locale: 'en', pollingEnabled: false }))
    })
    await act(async () => {})
    expect(host.querySelector('[data-workbench-state]')?.getAttribute('data-workbench-state')).toBe('notFound')
    expect(host.textContent).toContain('Payment request not found')
    expect(host.textContent).not.toMatch(/unconnected|404/i)
    await act(async () => root.unmount())
  })
})
