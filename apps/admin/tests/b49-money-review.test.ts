// @vitest-environment happy-dom
// Batch 49 review: searching by a grouped amount, and no currency named before one is chosen.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { OpsWalletWorkbench } from '@/components/desktop/ops-wallet-workbench'
import { type MerchantQuotesSnapshotView, SalesQuotesDesktop } from '@/components/desktop/sales-quotes'
import { merchantMoney } from '@/lib/money'

const snapshot = {
  quotes: [
    {
      id: '5d0a52a2-0000-4000-8000-000000000001',
      kind: 'QUOTE',
      status: 'SENT',
      locale: 'en',
      number: 'QT-2026-0001',
      currency: 'USD',
      totalMinor: '925000',
      validUntilIso: '2099-01-01T00:00:00.000Z',
      lineCount: 0,
      hasIssuedVersion: true,
      lines: [],
    },
  ],
  paymentRequests: [],
  channels: { pspConnections: [], payoutAccounts: [], paymentLinks: [], enabledLinkDomains: [] },
} as unknown as MerchantQuotesSnapshotView

describe('b49 review', () => {
  it('finds a quote by its amount typed with or without grouping', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 200 })),
    )
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    await act(async () => root.render(h(SalesQuotesDesktop, { locale: 'en', title: 'Quotes', liveEnabled: true, initialSnapshot: snapshot } as never)))
    const search = host.querySelector<HTMLInputElement>('[data-quote-filter="search"]') as HTMLInputElement
    const found = async (text: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(search, text)
        search.dispatchEvent(new Event('input', { bubbles: true }))
      })
      return (host.querySelector('tbody')?.textContent ?? '').includes('QT-2026-0001')
    }
    expect([await found('9250'), await found('9250.00'), await found('9,250'), await found('9,250.00'), await found('9251')]).toEqual([
      true,
      true,
      true,
      true,
      false,
    ])
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  it.each(['en', 'zh-CN'] as const)('%s: an unopened wallet names no currency', (locale) => {
    const overview = {
      unopened: true,
      currency: 'USD',
      availableMicros: '0',
      spentMicros: '0',
      sandboxMicros: '0',
      entries: [],
      categoryMicros: {},
    }
    const html = renderToStaticMarkup(h(OpsWalletWorkbench, { locale, overview: overview as never }))
    const shown = [...html.matchAll(/>([^<>]*0\.00[^<>]*)</g)].map((m) => m[1])
    expect(shown.length).toBeGreaterThan(1)
    for (const text of shown) expect(text).not.toMatch(/USD|CNY|MYR|SGD|VND|[$¥€£]/)
  })

  it('never invents a currency for an amount without one', () => {
    expect(merchantMoney('125000', '')).toBe('1,250.00')
    expect(merchantMoney('-5', '  ')).toBe('-0.05')
  })
})
