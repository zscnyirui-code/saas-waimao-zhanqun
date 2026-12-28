// @vitest-environment happy-dom
// Batch 39: amounts with three decimals on /quotes, and no program words in the quote texts.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type MerchantQuotesSnapshotView, SalesQuotesDesktop } from '@/components/desktop/sales-quotes'

const quote = (currency: string) => ({
  id: '5d0a52a2-0000-4000-8000-000000000001',
  kind: 'QUOTE',
  status: 'DRAFT',
  locale: 'en',
  number: null,
  currency,
  totalMinor: '18500',
  incoterm: null,
  incotermPlace: null,
  paymentTerms: null,
  leadTime: null,
  validUntilIso: '2099-01-01T00:00:00.000Z',
  lineCount: 1,
  hasIssuedVersion: false,
  lines: [{ id: 'l1', position: 0, kind: 'ITEM', description: 'LED', quantity: '1', unit: 'pcs', unitPriceMinor: '18500', amountMinor: '18500' }],
})

describe('b39 quote amounts and words', () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 200 })),
    )
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  const render = async (props: Record<string, unknown>, locale = 'en') => {
    await act(async () => root.render(null))
    await act(async () => root.render(h(SalesQuotesDesktop, { locale, title: 'Quotes', liveEnabled: true, ...props })))
  }

  it.each([
    ['KWD', '18.500'],
    ['USD', '185.00'],
    ['JPY', '18500'],
  ])('%s shows the stored minor units with its own number of decimals', async (currency, shown) => {
    window.history.replaceState(null, '', '/quotes')
    const snapshot = {
      quotes: [quote(currency)],
      paymentRequests: [],
      channels: { pspConnections: [], payoutAccounts: [], paymentLinks: [], enabledLinkDomains: [] },
    } as unknown as MerchantQuotesSnapshotView
    await render({ initialSnapshot: snapshot })
    expect(document.body.textContent).toContain(`${currency} ${shown}`)
  })

  it.each(['en', 'zh-CN'])('%s: the blank-price texts say what happens without "null"', async (locale) => {
    window.history.replaceState(null, '', '/quotes?fromInquiry=5d0a52a2-0000-4000-8000-000000000009&new=1&line=LED&qty=10')
    await render(
      { initialSnapshot: { quotes: [], paymentRequests: [], channels: { pspConnections: [], payoutAccounts: [], paymentLinks: [], enabledLinkDomains: [] } } },
      locale,
    )
    expect(document.body.textContent).not.toContain('null')
    const blank = document.querySelector('[data-quote-price-source="blank_draft"]') as HTMLButtonElement
    expect(blank).not.toBeNull()
    await act(async () => blank.click())
    expect(document.body.textContent).not.toContain('null')
  })
})
