// The quote drawer sends only a stored channel. It used to build https://<allowlisted domain>/invoice_<quote> by itself.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { storedPaymentChannel } from '@/components/desktop/sales-quotes'

const none = { pspConnections: [], payoutAccounts: [], paymentLinks: [], enabledLinkDomains: ['pay.example.test'] }

describe('payment link from the quote drawer', () => {
  it('is nothing when only a domain is allowlisted', () => {
    expect(storedPaymentChannel(none)).toBeNull()
    expect(readFileSync(new URL('../src/components/desktop/sales-quotes.tsx', import.meta.url), 'utf8')).not.toContain('/invoice_')
  })

  it('is the stored link', () => {
    expect(storedPaymentChannel({ ...none, paymentLinks: [{ id: 'link-1', label: 'L', url: 'https://pay.example.test/me' }] })).toEqual({
      method: 'PAYMENT_LINK',
      paymentLinkId: 'link-1',
    })
  })
})
