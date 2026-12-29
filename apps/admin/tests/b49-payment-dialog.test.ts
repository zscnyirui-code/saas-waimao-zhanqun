// @vitest-environment happy-dom
// Batch 49: the payment request dialog says beside its button why it cannot submit, and offers no fully paid quote.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PaymentCreateDialog } from '@/components/sales/payment-create-dialog'
import { getPaymentCopy } from '@/components/sales/payment-messages'

const uuid = (n: number) => `3b000000-0000-4000-8000-00000000000${n}`
const quote = (n: number, extra: Record<string, unknown> = {}) => ({
  id: uuid(n),
  status: 'ACCEPTED',
  number: `QT-2026-000${n}`,
  currency: 'USD',
  totalMinor: '100',
  payoutAccountId: null,
  payoutAddable: true,
  ...extra,
})
const psp = { id: uuid(8), provider: 'airwallex', mode: 'TEST', credentialLast4: null }

describe('b49 payment request dialog', () => {
  let root: Root
  const fetcher = vi.fn()
  beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true))
  afterEach(async () => {
    await act(async () => root.unmount())
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
    fetcher.mockReset()
  })

  async function open(quotes: unknown[], channels: Record<string, unknown> = {}) {
    vi.stubGlobal('fetch', fetcher)
    root = createRoot(document.body.appendChild(document.createElement('div')))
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
            quotes,
            channels: { pspConnections: [], paymentLinks: [], enabledLinkDomains: [], payoutAccounts: [], ...channels },
            onCreated: () => {},
          } as never,
        ),
      ),
    )
  }
  const button = () => document.querySelector<HTMLButtonElement>('[data-payments-action="submit-create"]') as HTMLButtonElement
  /** the part of the dialog that stays on screen with the button, outside the scrolling form */
  const besideButton = () => button().closest('[data-payment-footer]')?.textContent ?? ''
  const click = (selector: string) => act(async () => document.querySelector<HTMLInputElement>(selector)?.click())

  it('disables a bank transfer without a usable account and says why beside the button', async () => {
    await open([quote(1)], { pspConnections: [psp] })
    expect(button().disabled).toBe(false)
    await click('input[value="BANK_TRANSFER"]')
    expect(button().disabled).toBe(true)
    expect(besideButton()).toContain('Turn on a USD account under Settings')
    expect(button().getAttribute('aria-describedby')).toBeTruthy()
  })

  it('shows a refusal beside the button and moves focus to it', async () => {
    fetcher.mockResolvedValue(Response.json({ code: 'conflict', reason: 'quote_expired' }, { status: 409 }))
    await open([quote(1)], { pspConnections: [psp] })
    await act(async () => {
      document.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    const alert = button().closest('[data-payment-footer]')?.querySelector<HTMLElement>('[role="alert"]')
    expect(alert?.textContent).toBe(getPaymentCopy('en').createDialog.submitFailedQuoteExpired)
    expect(document.activeElement).toBe(alert)
  })

  it('does not offer a fully paid quote, and says so when the server is asked for one by hand', async () => {
    await open([quote(1, { paidInFull: true }), quote(2)], { pspConnections: [psp] })
    const options = [...(document.querySelector<HTMLSelectElement>('select[name="quoteId"]')?.options ?? [])]
    expect(options.map((o) => o.value)).toEqual([uuid(2)])
    fetcher.mockResolvedValue(Response.json({ code: 'conflict', reason: 'quote_paid_in_full' }, { status: 409 }))
    await act(async () => {
      document.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(besideButton()).toContain('already paid in full')
  })

  it('says every issued quote is paid, not that none is issued', async () => {
    await open([quote(1, { paidInFull: true })], { pspConnections: [psp] })
    const form = document.querySelector('form')?.textContent ?? ''
    expect(form).toContain('Every issued quote is already paid in full')
    expect(form).not.toContain('No issued quotes')
    expect(getPaymentCopy('en').createDialog.submitFailedPaidInFull).not.toContain('refunded')
    expect(getPaymentCopy('zh-CN').createDialog.submitFailedPaidInFull).not.toContain('退款')
  })
})
