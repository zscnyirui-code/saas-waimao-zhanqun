// @vitest-environment happy-dom
// E1-06: sending a quote from the phone creates the buyer's link. The platform keeps only a hash of it and sends no
// e-mail, so the page must hand the link to the merchant there and then; otherwise nobody can ever open the quote.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MobileQuotesView } from '@/app/mobile/quotes/mobile-quotes-view'

const FIRST = '11111111-1111-4111-8111-111111111101'
const SECOND = '22222222-2222-4222-8222-222222222202'
const LINKS: Record<string, string> = {
  [FIRST]: 'https://acme.example.test/en/quote?token=first-token',
  [SECOND]: 'https://acme.example.test/en/quote?token=second-token',
}
const quote = (id: string) => ({
  id,
  kind: 'QUOTE',
  status: 'DRAFT',
  number: null,
  currency: 'USD',
  totalMinor: '210000',
  incoterm: null,
  incotermPlace: null,
  paymentTerms: null,
  leadTime: null,
  validUntilIso: '2099-12-30T23:59:59.000Z',
  lineCount: 1,
  hasIssuedVersion: false,
})
const line = {
  id: 'line-1',
  position: 0,
  kind: 'ITEM',
  productId: null,
  description: 'Brass valve',
  quantity: '500',
  unit: 'pcs',
  unitPriceMinor: '420',
  amountMinor: '210000',
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

describe('mobile quote send hands over the buyer link', () => {
  let host: HTMLDivElement
  let root: Root
  /** Answers for POST …/send, same fields as the real route */
  let sendResponse: (id: string) => Response
  const sends: string[] = []

  beforeEach(() => {
    sends.length = 0
    sendResponse = (id) =>
      json({
        quote: { ...quote(id), status: 'SENT', number: id === FIRST ? 'QT-2026-0001' : 'QT-2026-0002', hasIssuedVersion: true },
        emailDispatched: false,
        buyerViewUrl: LINKS[id],
      })
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async (input: unknown, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/merchant/quotes') return json({ quotes: [quote(FIRST), quote(SECOND)], paymentRequests: [], channels: { payoutAccounts: [] } })
      const [, id = '', action] = /^\/api\/merchant\/quotes\/([^/]+)(\/send)?$/.exec(url) ?? []
      if (action && init?.method === 'POST') {
        sends.push(id)
        return sendResponse(id)
      }
      if (id) return json({ quote: quote(id), lines: [line] })
      throw new Error(`Unexpected request: ${url}`)
    })
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  const click = async (selector: string) => {
    const el = host.querySelector<HTMLElement>(selector)
    if (!el) throw new Error(`Missing element: ${selector}`)
    await act(async () => el.click())
  }
  const open = (locale: string) => act(async () => root.render(h(MobileQuotesView, { locale, autoLoad: true })))
  const approve = async () => {
    await click('[data-quotes-action="approve"]')
    await click('button[data-quotes-send-action="confirm"]')
  }
  const links = () => [...host.querySelectorAll('a')].map((a) => a.getAttribute('href')).filter((href) => href?.includes('token='))

  it.each(['zh-CN', 'en'])('shows the link to pass on after sending (%s)', async (locale) => {
    await open(locale)
    expect(links()).toEqual([])
    await approve()
    expect(sends).toEqual([FIRST])
    expect(host.querySelector('[data-quotes-status="sent"]')?.textContent).toContain('QT-2026-0001')
    expect(links()).toEqual([LINKS[FIRST]])
    // Readable, so it can be selected and copied into a chat or an e-mail
    expect(host.textContent).toContain(LINKS[FIRST])
  })

  it('shows the link of the quote sent last', async () => {
    await open('en')
    await approve()
    await approve()
    expect(sends).toEqual([FIRST, SECOND])
    expect(host.querySelector('[data-quotes-status="sent"]')?.textContent).toContain('QT-2026-0002')
    expect(links().at(-1)).toBe(LINKS[SECOND])
  })

  it('shows no link when sending is refused', async () => {
    sendResponse = () => json({ error: 'conflict' }, 409)
    await open('en')
    await approve()
    expect(sends).toEqual([FIRST])
    expect(host.querySelector('[data-quotes-status="sent"]')).toBeNull()
    expect(links()).toEqual([])
  })
})
