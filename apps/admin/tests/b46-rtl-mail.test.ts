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

const sends = {
  reminder: () => paymentReminderMail({ ...input, locale: 'ar' }),
  cancelled: () => paymentCancelledMail({ ...input, locale: 'ar' }),
}

describe('Arabic payment mails', () => {
  it('isolate the names, never what a buyer copies', () => {
    const mail = sends.reminder()
    expect(mail.subject).toContain(iso(SELLER))
    expect(mail.text).toContain(iso(SELLER))
    expect(mail.text).toContain(iso('30% deposit.'))
  })

  it('give the quote number, the amount, the date and the bank reference a clean line of their own', () => {
    for (const [name, send] of Object.entries(sends)) {
      const mail = send()
      expect(mail.subject, name).toContain('QT-2026-0007')
      expect(mail.subject, name).not.toContain('\u2068QT')
      const lines = mail.text.split('\n')
      expect(lines, name).toContain('QT-2026-0007')
      expect(
        lines.some((line) => /^[^\u0600-\u06ff\u2068\u2069]*360\.00[^\u0600-\u06ff\u2068\u2069]*$/.test(line)),
        name,
      ).toBe(true)
    }
    const lines = sends.reminder().text.split('\n')
    expect(lines).toContain('2099-01-05')
    expect(lines).toContain('QT-2026-0007 / 1')
    expect(lines.find((line) => line.includes(input.viewUrl))).not.toMatch(/[\u2068\u2069]/)
  })

  it('leave the other languages as they were', () => {
    for (const locale of ['en', 'zh-CN', 'zh-TW']) {
      const mail = paymentReminderMail({ ...input, locale })
      expect(`${mail.subject}\n${mail.text}`, locale).not.toMatch(/[\u2068\u2069]/)
    }
  })
})
