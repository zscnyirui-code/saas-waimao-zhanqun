// @vitest-environment happy-dom
// Batch 29, quotes drawer: document language, the missing bank account, and a member who may not send.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type MerchantQuotesSnapshotView, SalesQuotesDesktop } from '@/components/desktop/sales-quotes'

const quote = {
  id: '5d0a52a2-0000-4000-8000-000000000001',
  kind: 'QUOTE',
  status: 'DRAFT',
  locale: 'en',
  number: null,
  currency: 'USD',
  totalMinor: '24000',
  incoterm: null,
  incotermPlace: null,
  paymentTerms: null,
  leadTime: null,
  validUntilIso: '2099-01-01T00:00:00.000Z',
  lineCount: 1,
  hasIssuedVersion: false,
  lines: [{ id: 'l1', position: 0, kind: 'ITEM', description: 'LED', quantity: '10', unit: 'pcs', unitPriceMinor: '2400', amountMinor: '24000' }],
}

const snapshot = (channels: Partial<MerchantQuotesSnapshotView['channels']> = {}, status = 'DRAFT') =>
  ({
    quotes: [{ ...quote, status }],
    paymentRequests: [],
    channels: { pspConnections: [], payoutAccounts: [], paymentLinks: [], enabledLinkDomains: [], ...channels },
  }) as unknown as MerchantQuotesSnapshotView

describe('b29 quotes drawer', () => {
  let host: HTMLDivElement
  let root: Root
  const calls: { url: string; method: string; body: Record<string, unknown> }[] = []

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    calls.length = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, method: init?.method ?? 'GET', body: JSON.parse(String(init?.body ?? '{}')) })
        return new Response(JSON.stringify({ approvalId: 'a', quote }), { status: 200 })
      }),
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

  // A draft lives in the drawer once a new quote is saved (stored drafts open in the editor instead)
  async function newForm(props: Record<string, unknown>, locale = 'en') {
    window.history.replaceState(null, '', '/quotes?fromInquiry=5d0a52a2-0000-4000-8000-000000000009&new=1&line=LED&qty=10')
    await act(async () => root.render(null))
    await act(async () => root.render(h(SalesQuotesDesktop, { locale, title: 'Quotes', liveEnabled: true, ...props })))
    await choose('currency', 'USD')
    const price = find('[data-quote-line-field="unitPriceMinor"]') as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(price, '2400')
      price.dispatchEvent(new Event('input', { bubbles: true }))
    })
    return document.querySelector('[role="dialog"]') as HTMLElement
  }
  async function choose(field: string, value: string) {
    const select = find(`[data-quote-term-field="${field}"]`) as HTMLSelectElement
    await act(async () => {
      select.value = value
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
  }
  const press = (action: string) => act(async () => find(`[data-quote-live-action="${action}"]`)?.click())

  async function view(props: Record<string, unknown>) {
    await act(async () => root.render(h(SalesQuotesDesktop, { locale: 'en', title: 'Quotes', liveEnabled: true, ...props })))
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'View')?.click())
  }
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)

  it('leaves a new quote to the buyer language, then shows it and sends a change', async () => {
    await newForm({ initialSnapshot: snapshot() }, 'zh-CN')
    await press('save-draft')
    const post = calls.find((c) => c.method === 'POST')
    expect(post?.body.inquiryId).toBe('5d0a52a2-0000-4000-8000-000000000009')
    expect(post?.body).not.toHaveProperty('locale')
    expect((find('[data-quote-term-field="locale"]') as HTMLSelectElement).value).toBe('en')
    await choose('locale', 'zh-TW')
    await press('save-draft')
    expect(
      calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.body.locale]),
      find('[role="dialog"]')?.textContent ?? '',
    ).toEqual([
      ['POST', undefined],
      ['PATCH', 'zh-TW'],
    ])
  })

  it('warns before sending that no bank account can take the money', async () => {
    await newForm({ initialSnapshot: snapshot() })
    const warning = find('[data-quote-bank-warning]')
    expect(warning?.textContent).toContain('No USD receiving account is active yet')
    expect(warning?.querySelector('a')?.getAttribute('href')).toBe('/settings/payments')
    await press('save-draft')
    expect((find('[data-quote-live-action="approve-send"]') as HTMLButtonElement).disabled).toBe(false)

    await newForm({ initialSnapshot: snapshot({ payoutAccounts: [{ id: 'p', label: 'x', bankName: 'B', currency: 'USD', accountLast4: '1234' }] }) })
    expect(find('[data-quote-bank-warning]')).toBeNull()
    await newForm({ initialSnapshot: snapshot({ pspConnections: [{ id: 'c', provider: 'stripe', mode: 'LIVE', credentialLast4: '1' }] }) })
    expect(find('[data-quote-bank-warning]')).toBeNull()
  })

  it('gives a member who may not send Submit for approval', async () => {
    const sheet = await newForm({ initialSnapshot: snapshot(), canSend: false })
    expect(find('[data-quote-live-action="approve-send"]')).toBeNull()
    expect(sheet.textContent).toContain('member allowed to send quotes approves it')
    await press('save-draft')
    await press('submit-approval')
    expect(calls.at(-1)?.url).toBe(`/api/merchant/quotes/${quote.id}/submit-approval`)
    expect(find('[data-quote-approval-note]')?.textContent).toContain('Submitted for approval')
  })

  it('does not say an issued quote was sent to the buyer', async () => {
    await view({ initialSnapshot: snapshot({}, 'SENT'), canSend: false })
    const summary = find('[data-quote-send-summary]')?.textContent ?? ''
    expect(summary).not.toContain('sent to the buyer')
    expect(summary).toContain('The system sends no email')
    expect(summary).toContain('ask the approver')
  })
  it('opens a row from its number, for the phone width where the actions are off screen', async () => {
    await act(async () => root.render(h(SalesQuotesDesktop, { locale: 'en', title: 'Q', liveEnabled: true, initialSnapshot: snapshot() })))
    const link = () => host.querySelector<HTMLElement>('tbody th > *')
    expect(link()?.getAttribute('href')).toBe(`/quotes/editor/${quote.id}`)
    expect(link()?.className).toContain('max-md:min-h-11')

    await act(async () => root.render(null))
    await act(async () => root.render(h(SalesQuotesDesktop, { locale: 'en', title: 'Q', liveEnabled: true, initialSnapshot: snapshot({}, 'SENT') })))
    await act(async () => link()?.click())
    expect(find('[role="dialog"] [data-quote-send-summary]')).not.toBeNull()
  })
})
