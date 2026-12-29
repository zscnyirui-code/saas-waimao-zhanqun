// @vitest-environment happy-dom
// Batch 27, quotes and payments: what the merchant sees for the data the server returns (see b27-quotes-walk-faults.test.ts).
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QuoteEditorWorkbench } from '@/app/quotes/editor/[quoteId]/quote-editor-workbench'
import { PaymentRequestDetailWorkbench } from '@/app/quotes/payments/[requestId]/payment-request-detail-workbench'
import { type MerchantQuotesSnapshotView, SalesQuotesDesktop } from '@/components/desktop/sales-quotes'
import { PaymentCreateDialog } from '@/components/sales/payment-create-dialog'
import { getPaymentCopy } from '@/components/sales/payment-messages'
import type { PaymentWorkbenchSnapshot } from '@/components/sales/payment-model'
import { PaymentRequestsWorkbench } from '@/components/sales/payment-requests-workbench'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {} }), usePathname: () => '/quotes' }))

const quoteId = '3a000000-0000-4000-8000-000000000001'
const account = { id: '3a000000-0000-4000-8000-000000000011', label: null, bankName: 'Walk Bank', currency: 'USD', accountLast4: '4567' }
const channels = { pspConnections: [], payoutAccounts: [account], paymentLinks: [], enabledLinkDomains: [] }
const quote = {
  id: quoteId,
  kind: 'QUOTE',
  status: 'ACCEPTED',
  number: 'QT-2026-0001',
  currency: 'USD',
  totalMinor: '925000',
  incoterm: 'FOB',
  incotermPlace: 'Ningbo',
  paymentTerms: null,
  leadTime: null,
  validUntilIso: '2027-01-15T00:00:00.000Z',
  lineCount: 1,
  hasIssuedVersion: true,
  lines: [{ id: 'l1', kind: 'ITEM', description: 'Linear 60W', quantity: '500', unit: 'pcs', unitPriceMinor: '1850', amountMinor: '925000' }],
}
const request = {
  id: '3a000000-0000-4000-8000-000000000021',
  quoteId,
  quoteNumber: 'QT-2026-0001',
  milestoneSeq: 1,
  milestoneKind: 'DEPOSIT',
  label: '30% deposit',
  method: 'BANK_TRANSFER' as const,
  provider: null,
  status: 'PENDING',
  currency: 'USD',
  amountMinor: '277500',
  livemode: null,
  settlementEnvironment: 'OFFLINE_MANUAL',
  expiresAtIso: '2027-01-03T13:14:00.000Z',
}

describe('batch 27 quotes and payments screens', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 403 })),
    )
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  const mount = async (node: ReactNode) => {
    await act(async () => root.render(node))
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
  }
  const quotesList = (snapshot: Partial<MerchantQuotesSnapshotView>, locale = 'en') =>
    mount(
      h(SalesQuotesDesktop, {
        locale,
        liveEnabled: true,
        initialSnapshot: { quotes: [quote], paymentRequests: [], channels, ...snapshot },
      }),
    )

  it('1: a refused read of one quote shows no placeholder quote', async () => {
    for (const [locale, words] of [
      ['en', 'Access restricted'],
      ['zh-CN', '访问受限'],
    ] as const) {
      await mount(h(QuoteEditorWorkbench, { key: locale, quoteId, locale }))
      expect(host.textContent).toContain(words)
      expect(host.textContent).not.toMatch(/QTE-|Unassigned|USD/)
      expect(host.querySelector('[data-quote-status]')).toBeNull()
    }
  })

  it('2: a quote sent without an account says a new quote is needed and offers no account', async () => {
    const dialog = async (payoutAccountId: string | null, locale: 'en' | 'zh-CN') => {
      await mount(
        h(PaymentCreateDialog, {
          key: `${locale}-${payoutAccountId}`,
          open: true,
          onOpenChange: () => {},
          copy: getPaymentCopy(locale),
          locale,
          plannedQuoteIds: new Set<string>(),
          quotes: [{ ...quote, payoutAccountId }],
          channels,
          onCreated: () => {},
        }),
      )
      return document.body
    }
    let body = await dialog(null, 'en')
    expect(body.querySelector('select[name="payoutAccountId"]')).toBeNull()
    expect(body.querySelector('[data-payout-problem]')?.textContent).toContain('duplicate the quote and send the new one')
    body = await dialog(null, 'zh-CN')
    expect(body.querySelector('[data-payout-problem]')?.textContent).toContain('复制报价并发出新的一份')
    body = await dialog(account.id, 'en')
    expect(body.querySelector('[data-payout-problem]')).toBeNull()
    expect(body.querySelector<HTMLSelectElement>('select[name="payoutAccountId"]')?.value).toBe(account.id)
  })

  it('3: a waiting transfer proof is counted as in review and the row says so', async () => {
    const initialSnapshot: PaymentWorkbenchSnapshot = { quotes: [quote], paymentRequests: [{ ...request, slipWaiting: true }], channels }
    await mount(h(PaymentRequestsWorkbench, { locale: 'en', initialSnapshot }))
    expect(host.querySelector('tbody [data-payment-status]')?.getAttribute('data-payment-status')).toBe('PROCESSING')
    const tile = [...host.querySelectorAll('p')].find((p) => p.textContent === 'Slip Review / Processing')
    expect(tile?.nextElementSibling?.textContent).toBe('1')
  })

  it('4: the quote list says in words what has arrived', async () => {
    const paid = { ...request, status: 'SUCCEEDED' }
    for (const [locale, part, full] of [
      ['en', 'Part paid: USD 2,775.00 of USD 9,250.00 received', 'Paid in full: USD 9,250.00 of USD 9,250.00 received'],
      ['zh-CN', '部分收款：已收 USD 2,775.00，总额 USD 9,250.00', '已收齐：已收 USD 9,250.00，总额 USD 9,250.00'],
    ] as const) {
      await act(async () => root.render(null))
      await quotesList({ quotes: [{ ...quote, paidMinor: '277500' }], paymentRequests: [paid] }, locale)
      expect(host.querySelector('tbody')?.textContent).toContain(part)
      expect(host.textContent).not.toMatch(/SUCCEEDED|OFFLINE_MANUAL/)
      await act(async () => root.render(null))
      await quotesList({ quotes: [{ ...quote, paidMinor: '925000' }], paymentRequests: [paid] }, locale)
      expect(host.querySelector('tbody')?.textContent).toContain(full)
    }
    await act(async () => root.render(null))
    await quotesList({ paymentRequests: [{ ...request, slipWaiting: true }] })
    expect(host.querySelector('tbody')?.textContent).toContain('Transfer proof waiting for review')
  })

  it('5: viewing an accepted, priced quote does not call its price pending', async () => {
    await quotesList({})
    const view = [...host.querySelectorAll('button')].find((b) => b.textContent === 'View')
    await act(async () => view?.click())
    const sheet = document.querySelector('[role="dialog"]')
    expect(sheet?.textContent).toContain('Linear 60W')
    expect(sheet?.textContent).not.toMatch(/Price source pending|cannot send until priced/)
  })

  it('6: an issued quote shows its state where a send instruction would be', async () => {
    for (const [status, locale, words] of [
      ['SENT', 'en', 'the buyer sees it through its link'],
      ['VIEWED', 'en', 'The buyer has viewed this quote'],
      ['ACCEPTED', 'en', 'The buyer has accepted this quote'],
      ['SENT', 'zh-CN', '买家通过报价链接查看'],
      ['VIEWED', 'zh-CN', '买家已查看这份报价'],
      ['ACCEPTED', 'zh-CN', '买家已接受这份报价'],
    ] as const) {
      await act(async () => root.render(null))
      await quotesList({ quotes: [{ ...quote, status }] }, locale)
      const view = [...host.querySelectorAll('button')].find((b) => b.textContent === (locale === 'en' ? 'View' : '查看'))
      await act(async () => view?.click())
      const summary = document.querySelector('[data-quote-send-summary]')
      expect(summary?.textContent).toContain(words)
      expect(summary?.textContent).not.toMatch(/approving and sending|批准并发送|发送前/)
    }
  })

  it("7: the payment's own page shows the same state as the list while a transfer proof waits", async () => {
    const detail = (status: string, submittedSlipCount: number) => ({
      viewerRole: 'OWNER',
      paymentRequest: { ...request, status },
      reconciliation: { submittedSlipCount },
    })
    const badge = () => host.querySelector('[data-detail-status]')
    const actions = () => [...host.querySelectorAll<HTMLButtonElement>('button')].map((b) => `${b.textContent}:${b.disabled}`)
    for (const locale of ['en', 'zh-CN'] as const) {
      const words = getPaymentCopy(locale).statusBadges.PROCESSING
      await act(async () => root.render(null))
      await mount(h(PaymentRequestDetailWorkbench, { locale, requestId: request.id, initialSnapshot: detail('PENDING', 0) }))
      const pending = badge()?.textContent
      expect(pending).not.toBe(words)
      const before = actions()
      await act(async () => root.render(null))
      await mount(h(PaymentRequestDetailWorkbench, { locale, requestId: request.id, initialSnapshot: detail('PENDING', 1) }))
      expect(badge()?.textContent).toBe(words)
      // Only the words change: the stored state and the actions on offer stay
      expect(badge()?.getAttribute('data-detail-status')).toBe('PENDING')
      expect(actions()).toEqual(before)

      // The same answer when the page reads the detail itself
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(JSON.stringify(detail('PENDING', 1)), { status: 200 })),
      )
      await act(async () => root.render(null))
      await mount(h(PaymentRequestDetailWorkbench, { locale, requestId: request.id }))
      expect(badge()?.textContent).toBe(words)
    }
    await act(async () => root.render(null))
    await mount(h(PaymentRequestDetailWorkbench, { locale: 'en', requestId: request.id, initialSnapshot: detail('SUCCEEDED', 1) }))
    expect(badge()?.textContent).toBe('Paid')
  })
})
