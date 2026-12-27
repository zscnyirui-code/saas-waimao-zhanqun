// @vitest-environment happy-dom
// Batch 28: the payment pages show the money that stayed, the stored state after a cancel, and no zeros without access.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import en from '@/app/quotes/payments/[requestId]/messages.en.json'
import zh from '@/app/quotes/payments/[requestId]/messages.zh-CN.json'
import { normalizePaymentRequestDetailSnapshot } from '@/app/quotes/payments/[requestId]/payment-request-detail-model'
import { shownPaymentStatus } from '@/components/sales/payment-model'
import { PaymentRequestsWorkbench } from '@/components/sales/payment-requests-workbench'

vi.mock('next/link', () => ({ default: (props: Record<string, unknown>) => createElement('a', props) }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const item = {
  id: '28d00000-0000-4000-8000-000000000001',
  status: 'SUCCEEDED',
  currency: 'USD',
  amountMinor: '17500',
  paidMinor: '17500',
  method: 'BANK_TRANSFER' as const,
  expiresAtIso: '2030-01-01T00:00:00.000Z',
}
const read = (keptMinor?: string) =>
  normalizePaymentRequestDetailSnapshot({ paymentRequest: item, ...(keptMinor === undefined ? {} : { reconciliation: { keptMinor } }) }, item.id).paymentRequest

describe('batch 28 payment pages', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('shows what stayed of a returned payment', () => {
    expect(read()).toMatchObject({ status: 'SUCCEEDED', paidMinor: 17500n, remainingMinor: 0n })
    // the request is closed once money went back: the buyer page asks for nothing more, and neither does this one
    expect(read('10000')).toMatchObject({ status: 'SUCCEEDED', paidMinor: 10000n, remainingMinor: 0n })
    expect(read('0')).toMatchObject({ status: 'REFUNDED', paidMinor: 0n, remainingMinor: 0n })
    expect(shownPaymentStatus({ status: 'SUCCEEDED', returnedInFull: true })).toBe('REFUNDED')
  })

  it('says a voided request is Expired, as the database stores it', () => {
    expect(en.actions.items.cancel.receiptTitle).toContain('Expired')
    expect(zh.actions.items.cancel.receiptTitle).toContain('已过期')
    expect(`${en.actions.items.cancel.receiptNote}${zh.actions.items.cancel.receiptNote}`).not.toMatch(/cancelled|取消/)
  })

  it.each(['en', 'zh-CN'] as const)('shows a viewer the access message and no counts (%s)', async (locale) => {
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 403 }))
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    await act(async () => {
      root.render(createElement(PaymentRequestsWorkbench, { locale }))
    })
    await act(async () => {})
    expect(host.querySelector('[data-payments-state="error"]')).not.toBeNull()
    expect(host.querySelector('form[action="/payments"]')).toBeNull()
    expect(host.textContent).not.toMatch(/(All|全部)\s*0/)
    await act(async () => root.unmount())
    host.remove()
  })
})
