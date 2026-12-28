// @vitest-environment happy-dom
// What the merchant reads about the payment mail: after creating a request, and on the panel once the request changes.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BuyerPaymentMail, buyerMailNotice, PAYMENT_REQUEST_CHANGED } from '../src/components/sales/buyer-payment-mail'
import { getPaymentCopy } from '../src/components/sales/payment-messages'

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

describe('payment mail wording', () => {
  it('no page still says the buyer is not mailed', () => {
    for (const locale of ['en', 'zh-CN'] as const) {
      expect(JSON.stringify(getPaymentCopy(locale))).not.toMatch(/not e-mailed to the buyer|不会发邮件给买家/)
    }
  })

  it('says in one line what became of the mail, in both languages', () => {
    for (const state of ['sent', 'queued', 'failed', 'unconfirmed', 'suppressed', 'no_email', 'paused', 'none'] as const) {
      expect(buyerMailNotice('en', state)).toMatch(/[a-z]{3}/)
      expect(buyerMailNotice('zh-CN', state)).toMatch(/[一-龥]{3}/)
    }
    expect(buyerMailNotice('en', 'sent')).not.toBe(buyerMailNotice('en', 'queued'))
  })

  it('the panel drops "Send again" as soon as the request is changed', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ buyerMail: 'sent', canSend: false, blocked: 'not_pending' }))
    await act(async () => root.render(createElement(BuyerPaymentMail, { locale: 'en', requestId: 'r1', initial: { buyerMail: 'sent', canSend: true } })))
    expect(host.querySelector('button')?.textContent).toBe('Send again')
    await act(async () => {
      window.dispatchEvent(new Event(PAYMENT_REQUEST_CHANGED))
    })
    expect(host.querySelector('button')).toBeNull()
    expect(host.textContent).toContain('no longer waiting for payment')
  })

  it('gives the reason next to an earlier "Sent" when sending is stopped', async () => {
    await act(async () =>
      root.render(createElement(BuyerPaymentMail, { locale: 'en', requestId: 'r1', initial: { buyerMail: 'sent', canSend: false, blocked: 'suppressed' } })),
    )
    expect(host.textContent).toContain('do-not-send list')
  })
})
