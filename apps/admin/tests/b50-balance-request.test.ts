// @vitest-environment happy-dom
// Batch 50: the dialog defaults to the first open instalment and offers no quote that cannot take a request.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type MerchantQuotesSnapshotView, SalesQuotesDesktop } from '@/components/desktop/sales-quotes'
import { PaymentCreateDialog } from '@/components/sales/payment-create-dialog'
import { getPaymentCopy } from '@/components/sales/payment-messages'

const uuid = (n: number) => `3c000000-0000-4000-8000-00000000000${n}`
const quote = (n: number, extra: Record<string, unknown> = {}) => ({
  id: uuid(n),
  status: 'ACCEPTED',
  number: `QT-2026-000${n}`,
  currency: 'USD',
  totalMinor: '240000',
  ...extra,
})
const plan = (first: string, second: string) => ({
  milestoneCount: 2,
  milestones: [
    { seq: 1, amountMinor: '72000', state: first },
    { seq: 2, amountMinor: '168000', state: second },
  ],
})
const psp = { id: uuid(8), provider: 'airwallex', mode: 'TEST', credentialLast4: null }

describe('b50 payment request dialog', () => {
  let root: Root
  const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}', { status: 403 }))
  beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true))
  afterEach(async () => {
    await act(async () => root.unmount())
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
    fetcher.mockClear()
  })

  async function open(quotes: unknown[], locale: 'en' | 'zh-CN' = 'en') {
    vi.stubGlobal('fetch', fetcher)
    root = createRoot(document.body.appendChild(document.createElement('div')))
    await act(async () =>
      root.render(
        createElement(
          PaymentCreateDialog as never,
          {
            open: true,
            onOpenChange: () => {},
            copy: getPaymentCopy(locale),
            locale,
            plannedQuoteIds: new Set<string>([uuid(1)]),
            quotes,
            channels: { pspConnections: [psp], paymentLinks: [], enabledLinkDomains: [], payoutAccounts: [] },
            onCreated: () => {},
          } as never,
        ),
      ),
    )
  }
  const seq = () => document.querySelector<HTMLSelectElement>('select[name="milestoneSeq"]') as HTMLSelectElement
  const button = () => document.querySelector<HTMLButtonElement>('[data-payments-action="submit-create"]') as HTMLButtonElement
  const submit = () =>
    act(async () => {
      document.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })

  it.each([
    ['en', ['#1 · USD 720.00 · Paid', '#2 · USD 1,680.00 · Open']],
    ['zh-CN', ['#1 · USD 720.00 · 已收', '#2 · USD 1,680.00 · 待收']],
  ] as const)('shows each instalment with its amount and state and picks the first open one (%s)', async (locale, labels) => {
    await open([quote(1, plan('paid', 'open'))], locale)
    expect([...seq().options].map((o) => o.textContent)).toEqual(labels)
    expect([...seq().options].map((o) => o.disabled)).toEqual([true, false])
    expect(seq().value).toBe('2')
    await submit()
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)).milestoneSeq).toBe(2)
  })

  it('cannot submit when every instalment is paid or requested', async () => {
    await open([quote(1, plan('paid', 'requested'))])
    expect([...seq().options].map((o) => o.disabled)).toEqual([true, true])
    expect(button().disabled).toBe(true)
    expect(document.querySelector('[data-payment-footer]')?.textContent).toContain('Every instalment of this quote already has a payment request')
  })

  it('preselects a requested deposit, not the balance, which can still be chosen', async () => {
    await open([quote(1, plan('requested', 'open'))])
    expect([...seq().options].map((o) => o.textContent)).toEqual(['#1 · USD 720.00 · Requested, not paid yet', '#2 · USD 1,680.00 · Open'])
    expect([...seq().options].map((o) => o.disabled)).toEqual([true, false])
    expect(seq().value).toBe('1')
    expect(button().disabled).toBe(true)
    expect(document.querySelector('[data-payment-footer]')?.textContent).toContain('Choose a later one to request it ahead')
    await act(async () => {
      seq().value = '2'
      seq().dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(button().disabled).toBe(false)
    await submit()
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)).milestoneSeq).toBe(2)
  })

  it('leaves out a withdrawn or lapsed quote and says when none is left', async () => {
    await open([quote(1, { status: 'SENT', notRequestable: true }), quote(2)])
    const options = [...(document.querySelector<HTMLSelectElement>('select[name="quoteId"]')?.options ?? [])]
    expect(options.map((o) => o.value)).toEqual([uuid(2)])
    await act(async () => root.unmount())
    document.body.innerHTML = ''
    await open([quote(1, { status: 'SENT', notRequestable: true })])
    expect(document.querySelector('form')?.textContent).toContain('No quote can take a payment request now')
  })
})

describe('b50 the quote screen names what it will request', () => {
  let root: Root
  afterEach(async () => {
    await act(async () => root.unmount())
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })
  const button = () => document.querySelector<HTMLButtonElement>('[data-quote-live-action="create-payment-request"]') as HTMLButtonElement
  const beside = () => button().parentElement?.textContent ?? ''

  async function view(locale: 'en' | 'zh-CN', first: string, second: string) {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const snapshot = {
      quotes: [{ ...quote(1, plan(first, second)), kind: 'QUOTE', displayStatus: 'accepted', updatedAtIso: '2026-12-20T00:00:00.000Z' }],
      paymentRequests: [],
      channels: { pspConnections: [psp], payoutAccounts: [], paymentLinks: [], enabledLinkDomains: [] },
    } as unknown as MerchantQuotesSnapshotView
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit = {}) =>
      init.method === 'POST'
        ? Response.json(
            {
              paymentRequest: {
                id: 'p1',
                quoteId: uuid(1),
                milestoneSeq: 2,
                currency: 'USD',
                amountMinor: '168000',
                status: 'PENDING',
                label: 'Balance',
                expiresAtIso: '2027-01-01T00:00:00.000Z',
              },
            },
            { status: 201 },
          )
        : Response.json(snapshot),
    )
    root = createRoot(document.body.appendChild(document.createElement('div')))
    await act(async () => root.render(createElement(SalesQuotesDesktop, { locale, liveEnabled: true, canCreate: true, initialSnapshot: snapshot })))
    const open = [...document.querySelectorAll('button')].find((b) => b.textContent === (locale === 'en' ? 'View' : '查看'))
    await act(async () => open?.click())
  }

  it.each([
    ['en', 'Request instalment 2 of 2 · USD 1,680.00', 'Requested instalment 2 of 2 · USD 1,680.00'],
    ['zh-CN', '发起第 2/2 期收款 · USD 1,680.00', '已发起第 2/2 期收款 · USD 1,680.00'],
  ] as const)('names the instalment and amount before and after (%s)', async (locale, before, after) => {
    await view(locale, 'paid', 'open')
    expect(button().textContent).toBe(before)
    expect(button().disabled).toBe(false)
    await act(async () => button().click())
    expect(beside()).toContain(after)
    // nothing is left to ask for from here
    expect(button().disabled).toBe(true)
  })

  it('is disabled with the reason while the earlier instalment is requested and not paid', async () => {
    await view('en', 'requested', 'open')
    expect(button().textContent).toBe('Request instalment 1 of 2 · USD 720.00')
    expect(button().disabled).toBe(true)
    expect(beside()).toContain('Instalment 1 is requested and not paid yet')
  })
})
