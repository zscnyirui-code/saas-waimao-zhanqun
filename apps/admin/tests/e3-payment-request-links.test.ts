// A merchant reaches /quotes/payments/[requestId] from the quote list, not by typing the address.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SalesQuotesDesktop } from '@/components/desktop/sales-quotes'

const QUOTE = '3a000000-0000-4000-8000-000000000041'
const REQUEST = '3a000000-0000-4000-8000-000000000061'

describe('/quotes links to the payment request', () => {
  it('links the payment status of a quote to its payment request', () => {
    const html = renderToStaticMarkup(
      createElement(SalesQuotesDesktop, {
        locale: 'en',
        liveEnabled: true,
        initialSnapshot: {
          quotes: [
            {
              id: QUOTE,
              number: 'QT-2026-0001',
              kind: 'QUOTE',
              status: 'SENT',
              currency: 'USD',
              totalMinor: '1000',
              validUntilIso: null,
              customerName: 'Nordic Lumen',
            },
          ],
          paymentRequests: [
            {
              id: REQUEST,
              quoteId: QUOTE,
              quoteNumber: 'QT-2026-0001',
              label: 'Deposit',
              status: 'PENDING',
              currency: 'USD',
              amountMinor: '1000',
              settlementEnvironment: 'OFFLINE_MANUAL',
              expiresAtIso: '2030-01-01T00:00:00.000Z',
            },
          ],
          channels: { pspConnections: [], paymentLinks: [] },
        } as never,
      }),
    )
    expect(html).toContain(`href="/quotes/payments/${REQUEST}"`)
  })
})
