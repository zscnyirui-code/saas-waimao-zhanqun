// @vitest-environment happy-dom
// A fresh install allows no payment link domain: the merchant is told that, and a refused host is named.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { missingChannelNotice } from '@/components/desktop/sales-quotes'
import { PaymentCreateDialog } from '@/components/sales/payment-create-dialog'
import { getPaymentCopy } from '@/components/sales/payment-messages'
import type { PaymentChannelsSnapshot } from '@/components/sales/payment-model'

const none: PaymentChannelsSnapshot = { pspConnections: [], payoutAccounts: [], paymentLinks: [], enabledLinkDomains: [] }
const QUOTE = {
  id: '11111111-1111-4111-8111-111111111111',
  kind: 'PROFORMA',
  status: 'SENT',
  number: 'PI-1',
  currency: 'USD',
  totalMinor: '1000',
  incoterm: null,
  incotermPlace: null,
  paymentTerms: null,
  leadTime: null,
  validUntilIso: null,
  lineCount: 1,
  hasIssuedVersion: true,
  milestoneCount: 1,
}

let container: HTMLDivElement
let root: Root
const fetchMock = vi.fn<typeof fetch>()

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

const mount = (locale: string, channels: PaymentChannelsSnapshot) =>
  act(async () =>
    root.render(
      h(PaymentCreateDialog, {
        open: true,
        onOpenChange: () => {},
        copy: getPaymentCopy(locale),
        locale,
        plannedQuoteIds: new Set<string>(),
        quotes: [QUOTE],
        channels,
        onCreated: () => {},
      }),
    ),
  )
const linkRadio = () => document.querySelector<HTMLInputElement>('input[name="paymentMethod"][value="PAYMENT_LINK"]')
const described = () => document.getElementById(linkRadio()?.getAttribute('aria-describedby') ?? '')?.textContent

describe('payment link option in the create dialog', () => {
  it.each([
    ['en', 'Payment links are not available yet. Use bank transfer.'],
    ['zh-CN', '收款链接暂未开放，请使用银行电汇。'],
  ])('%s: is disabled with a plain reason when no domain is allowed', async (locale, reason) => {
    await mount(locale, none)
    expect(linkRadio()?.disabled).toBe(true)
    expect(described()).toBe(reason)
    // nothing else on the screen sends the merchant to the disabled option
    expect(document.body.textContent).not.toContain(getPaymentCopy(locale).createDialog.noPspHint)
  })

  it('stays usable for a link already stored, without offering a new one', async () => {
    await mount('en', { ...none, paymentLinks: [{ id: QUOTE.id, label: 'L', url: 'https://pay.example.test/me' }] })
    expect(linkRadio()?.disabled).toBe(false)
    expect(document.querySelector('option[value="__custom__"]')).toBeNull()
  })

  it.each([
    ['en', 'paypal.me is not on the list of allowed payment link domains.'],
    ['zh-CN', 'paypal.me 不在允许的收款链接域名名单中。'],
  ])('%s: names the allowed domains and the refused host', async (locale, message) => {
    fetchMock.mockReset().mockResolvedValue(Response.json({ code: 'invalid_input', reason: 'payment_link_host_not_allowed' }, { status: 400 }))
    await mount(locale, { ...none, enabledLinkDomains: ['buy.stripe.com'] })
    expect(linkRadio()?.disabled).toBe(false)
    await act(async () => linkRadio()?.click())
    expect(document.body.textContent).toContain('buy.stripe.com')
    const url = document.querySelector<HTMLInputElement>('input[name="paymentLinkUrl"]') as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(url, 'https://PayPal.me/shop')
      url.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      document.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(message)
  })
})

describe('quote page with no channel to send', () => {
  it('does not ask for a link when none can be added', () => {
    expect(missingChannelNotice('en', none).text).toBe('No payment provider is connected, and payment links are not available yet. Use bank transfer.')
    expect(missingChannelNotice('zh-CN', none).text).toBe('尚未启用支付机构，收款链接暂未开放，请使用银行电汇。')
  })

  it('asks for a link when a domain is allowed', () => {
    const notice = missingChannelNotice('en', { ...none, enabledLinkDomains: ['buy.stripe.com'] })
    expect(notice.text).toContain('No payment link is registered')
    expect(notice.action).toBe('Add a payment link on Payment requests')
  })
})
