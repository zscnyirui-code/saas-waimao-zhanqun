// @vitest-environment happy-dom
// Batch 40: a price the quote dialog will not save is explained with the same example as the field, not with program words.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SalesQuotesDesktop } from '@/components/desktop/sales-quotes'

afterEach(() => vi.unstubAllGlobals())

describe('b40 refused unit price', () => {
  it.each([
    ['en', 'type 1850 for USD 18.50'],
    ['zh-CN', '填 1850 表示 USD 18.50'],
  ])('%s: saving 18.50 says what to type', async (locale, example) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const fetcher = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetcher)
    window.history.replaceState(null, '', '/quotes?fromInquiry=5d0a52a2-0000-4000-8000-000000000009&new=1&line=LED&qty=10')
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const snapshot = { quotes: [], paymentRequests: [], channels: { pspConnections: [], payoutAccounts: [], paymentLinks: [], enabledLinkDomains: [] } }
    await act(async () => root.render(h(SalesQuotesDesktop, { locale, title: 'Quotes', liveEnabled: true, initialSnapshot: snapshot } as never)))
    const input = document.querySelector('[data-quote-line-field="unitPriceMinor"]') as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, '18.50')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const before = fetcher.mock.calls.length
    await act(async () => (document.querySelector('[data-quote-live-action="save-draft"]') as HTMLButtonElement).click())
    const alerts = [...document.querySelectorAll('[role="alert"]')].map((node) => node.textContent).join(' ')
    expect(alerts).toContain(example)
    expect(alerts).not.toMatch(/最小货币单位|minor-unit integer/)
    expect(fetcher.mock.calls.length).toBe(before)
    await act(async () => root.unmount())
    host.remove()
  })
})
