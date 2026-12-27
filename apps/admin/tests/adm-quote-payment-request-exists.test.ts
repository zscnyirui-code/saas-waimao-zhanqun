// @vitest-environment happy-dom
// Asking again for a payment request says one exists and links to /payments instead of blaming pricing or permissions.
import { expect, it } from 'vitest'
import { paymentRequestFailure } from '@/components/desktop/sales-quotes'

it.each([
  ['en', 'A payment request already exists for this quote.', 'Open Payment requests'],
  ['zh-CN', '这份报价已经有收款请求。', '打开收款请求页'],
])('%s', (locale, text, action) => {
  expect(paymentRequestFailure(locale, { reason: 'payment_request_exists' })).toEqual({ text, action })
  expect(paymentRequestFailure(locale, {}).action).toBeNull()
})
