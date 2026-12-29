// Batch 46: in an Arabic plain-text mail, an English company name, a reference, an amount or a date keeps its own order
// (Unicode isolates); links and the bank reference a buyer copies carry no invisible characters.
import { describe, expect, it } from 'vitest'
import { paymentCancelledMail, paymentReminderMail } from '@/server/payment-request-mail'

const iso = (value: string) => `\u2068${value}\u2069`
const SELLER = 'Lumen Bright Trading Co., Ltd.'
const input = {
  seller: SELLER,
  number: 'QT-2026-0007',
  label: '30% deposit.',
  remainingMinor: 36000n,
  amountMinor: 36000n,
  currency: 'USD',
  expiresAt: new Date('2099-01-05T00:00:00Z'),
  viewUrl: 'https://shop.example/ar/quote?token=abc',
  paymentUrl: null,
  transferReference: 'QT-2026-0007 / 1',
  note: undefined,
}

describe('Arabic payment mails', () => {
  it('isolate the parts that are not Arabic', () => {
    const mail = paymentReminderMail({ ...input, locale: 'ar' })
    expect(mail.subject).toContain(iso(SELLER))
    expect(mail.subject).toContain(iso('QT-2026-0007'))
    expect(mail.text).toContain(iso('30% deposit.'))
    expect(mail.text).toContain(iso('2099-01-05'))
    expect(mail.text).toMatch(/\u2068[^\u2069]*360\.00[^\u2069]*\u2069/)
    expect(mail.text).toContain(`${input.viewUrl}`)
    expect(
      mail.text
        .split('\n')
        .filter((line) => line.includes(input.viewUrl) || line.includes(' / 1'))
        .join(''),
    ).not.toMatch(/[\u2068\u2069]/)
    // on a line of its own, so it reads left to right and is copied clean
    expect(mail.text.split('\n')).toContain('QT-2026-0007 / 1')
    expect(paymentCancelledMail({ ...input, locale: 'ar' }).text).toContain(iso(SELLER))
  })

  it('leave the other languages as they were', () => {
    for (const locale of ['en', 'zh-CN', 'zh-TW']) {
      const mail = paymentReminderMail({ ...input, locale })
      expect(`${mail.subject}\n${mail.text}`, locale).not.toMatch(/[\u2068\u2069]/)
    }
  })
})
