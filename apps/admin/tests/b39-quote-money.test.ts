// @vitest-environment happy-dom
// Batch 39: amounts with three decimals on /quotes, and no program words in the quote texts.
import { act, createElement as h, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QuoteEditorWorkbench } from '@/app/quotes/editor/[quoteId]/quote-editor-workbench'
import { type MerchantQuotesSnapshotView, SalesQuotesDesktop } from '@/components/desktop/sales-quotes'
import { MinorAmountCheck } from '@/components/sales/minor-price-hint'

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
    ['JPY', '18,500'],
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

function Field({ currency, locale }: { currency: string; locale: string }) {
  const [value, setValue] = useState('')
  return h(
    'div',
    null,
    h('input', { id: 'f', value, onChange: (e: { target: { value: string } }) => setValue(e.target.value) }),
    h(MinorAmountCheck, { id: 'f-check', locale, currency, text: value, onUse: setValue }),
  )
}

// Prices are typed in minor units: the field says so, offers the fix for what people write as money, and warns about
// an amount under 1.00 before it goes to a buyer.
describe('b39 minor-unit fields', () => {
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

  async function type(currency: string, text: string, locale = 'en') {
    await act(async () => root.render(null))
    await act(async () => root.render(h(Field, { currency, locale })))
    const input = host.querySelector('input') as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, text)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const live = host.querySelector('[aria-live="polite"]') as HTMLElement
    return { input, said: () => live.textContent ?? '', use: () => live.querySelector('button') }
  }

  it.each([
    ['USD', '18.50', 'Use USD 18.50', '1850'],
    ['USD', '18,50', 'Use USD 18.50', '1850'],
    ['KWD', '1.5', 'Use KWD 1.500', '1500'],
    ['USD', '18', 'Use USD 18.00', '1800'],
    ['KWD', '18', 'Use KWD 18.000', '18000'],
  ])('%s %s offers "%s" and takes it only on the click', async (currency, typed, button, stored) => {
    const field = await type(currency, typed)
    expect(field.input.value).toBe(typed)
    expect(field.use()?.textContent).toBe(button)
    await act(async () => field.use()?.click())
    expect(field.input.value).toBe(stored)
    expect(field.said()).toContain(`${currency} ${button.split(' ')[2]}`)
  })

  it('warns under 1.00, shows the amount otherwise, and guesses nothing', async () => {
    expect((await type('USD', '18')).said()).toContain('This is USD 0.18. Did you mean USD 18.00?')
    expect((await type('USD', '18', 'zh-CN')).said()).toContain('这是 USD 0.18。你是想填 USD 18.00 吗？')
    const fine = await type('USD', '1850')
    expect(fine.said()).toBe('= USD 18.50')
    expect((await type('JPY', '18')).use()).toBeNull()
    for (const [currency, text] of [
      ['USD', '1,850'],
      ['USD', '1.850,00'],
      ['KWD', '1,850'],
      ['JPY', '18.50'],
      ['USD', '18.505'],
    ] as const) {
      const field = await type(currency, text)
      expect(field.use(), `${currency} ${text}`).toBeNull()
      expect(field.said()).toMatch(/digits only/)
    }
  })

  it('the /quotes form says the unit with an example and repeats the warning beside the approve button', async () => {
    window.history.replaceState(null, '', '/quotes?fromInquiry=5d0a52a2-0000-4000-8000-000000000009&new=1&line=LED&qty=10')
    const channels = { pspConnections: [], payoutAccounts: [], paymentLinks: [], enabledLinkDomains: [] }
    await act(async () =>
      root.render(
        h(SalesQuotesDesktop, { locale: 'en', title: 'Quotes', liveEnabled: true, initialSnapshot: { quotes: [], paymentRequests: [], channels } } as never),
      ),
    )
    const currency = document.querySelector('[data-quote-term-field="currency"]') as HTMLSelectElement
    await act(async () => {
      currency.value = 'USD'
      currency.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(document.body.textContent).toContain('type 1850 for USD 18.50')
    const price = document.querySelector('[data-quote-line-field="unitPriceMinor"]') as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(price, '18')
      price.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(price.getAttribute('aria-describedby')).toContain('price-check')
    const review = document.querySelector('[data-quote-amount-review]') as HTMLElement
    expect(review.textContent).toContain('USD 0.18')
    expect(review.textContent).toContain('USD 1.80')
    expect(review.textContent).toContain('This is USD 0.18. Did you mean USD 18.00?')
  })
})

describe('b39 editor confirmation', () => {
  it('lists each unit price and repeats the warning', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const line = (n: number, price: string) => ({
      id: `l${n}`,
      sku: '',
      description: `Part ${n}`,
      quantity: '10',
      unit: 'pcs',
      unitPriceMinor: price,
      taxBps: 0,
    })
    await act(async () =>
      root.render(
        h(QuoteEditorWorkbench, {
          quoteId: quote('USD').id,
          locale: 'en',
          autoFetch: false,
          initialSnapshot: {
            actorRole: 'SALES',
            canDirectSend: true,
            emailConfigured: true,
            quote: { ...quote('USD'), version: 1, freightMinor: '35', discountMinor: '0', lines: [line(1, '18'), line(2, '1850')] },
          },
        } as never),
      ),
    )
    await act(async () => (host.querySelector('[data-quote-action="open-send-confirm"]') as HTMLButtonElement).click())
    const list = host.querySelector('dialog[data-dialog-kind="send-confirm"] [data-send-summary="lines"]')?.textContent ?? ''
    for (const words of ['Part 1', 'USD 0.18', 'Part 2', 'USD 18.50', 'Did you mean USD 18.00?', 'Did you mean USD 35.00?']) expect(list).toContain(words)
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })
})
