// E1-01 / E1-05: synthetic snapshots through the public, offline rendering entry point.
import { createHash } from 'node:crypto'
import { AppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createTransactionalDocsEngine, type ProformaInvoiceRenderInput as Input } from '../src/index.ts'

const engine = createTransactionalDocsEngine()
const deadline = '2032-06-01T00:00:00.000Z'
const sample = { sku: 'SAMPLE-01', description: 'Complimentary sample', quantity: 2, unitPriceMinor: 0 }

function invoice(status: Input['quote']['status'], locale: Input['locale'], approvedByUserId: string | null = 'test-approver'): Input {
  return {
    quote: {
      id: 'synthetic-quote',
      quoteNumber: 'PI-TEST',
      version: 1,
      tenantId: 'e1000000-0000-4000-8000-000000000011',
      inquiryId: 'test-inquiry',
      currency: 'USD',
      incoterm: 'FOB',
      taxResponsibilityHint: 'Sample terms',
      lines: [],
      totalAmountMinor: 0,
      payoutAccountId: 'test-payout',
      verificationQrToken: 'test-verification',
      buyerViewToken: 'test-view',
      validUntilIso: deadline,
      status,
      approvedByUserId,
    },
    sellerLegalName: 'Sample Seller',
    sellerAddress: 'Sample Address',
    buyerCompanyName: 'Sample Buyer',
    buyerContactName: 'Sample Contact',
    beneficiaryBankName: 'Fixture Bank',
    maskedBeneficiaryAccount: '****-TEST',
    verificationBaseUrl: 'https://sample.invalid',
    locale,
    nowIso: '2032-05-31T23:59:59.999Z',
  }
}

function expectRefusal(input: Input, code: AppError['code'] = 'invalid_input') {
  const original = structuredClone(input)
  let failure: unknown
  try {
    engine.renderProformaInvoice(input)
  } catch (error) {
    failure = error
  }
  expect(input).toStrictEqual(original)
  expect(failure).toBeInstanceOf(AppError)
  expect(failure).toMatchObject({ code })
}

describe('E1: an approved proforma needs a line, not a positive total', () => {
  it.each([
    ['SENT', 'en'],
    ['SENT', 'zh-CN'],
    ['VIEWED', 'en'],
    ['VIEWED', 'zh-CN'],
    ['ACCEPTED', 'en'],
    ['CONVERTED_TO_ORDER', 'zh-CN'],
    ['EXPIRED', 'en'],
    ['SUPERSEDED', 'zh-CN'],
  ] as const)('rejects an approved empty %s snapshot in %s even when its total is zero', (status, locale) => {
    expectRefusal(invoice(status, locale))
  })

  it.each([
    ['DRAFT', 'en', null],
    ['DRAFT', 'zh-CN', 'test-approver'],
    ['SENT', 'zh-CN', null],
  ] as const)('preserves the nonpayable empty preview for %s (%s)', (status, locale, approver) => {
    const input = invoice(status, locale, approver)
    const original = structuredClone(input)
    const doc = engine.renderProformaInvoice(input)
    expect(input).toStrictEqual(original)
    expect(doc.statusBanner).toBe('DRAFT_NOT_VALID_FOR_PAYMENT')
    for (const text of [doc.html, doc.plainText]) {
      expect(text).toContain(locale === 'en' ? 'DO NOT PAY' : '请勿付款')
      expect(text).not.toContain(input.beneficiaryBankName)
      expect(text).not.toContain(input.maskedBeneficiaryAccount)
      expect(text).not.toContain(doc.verificationUrl)
    }
  })

  it.each([
    ['SENT', 'en'],
    ['VIEWED', 'zh-CN'],
  ] as const)('renders an actual free sample in %s (%s) and respects the deadline', (status, locale) => {
    const base = invoice(status, locale)
    const input = { ...base, quote: { ...base.quote, lines: [{ ...sample }] } }
    const original = structuredClone(input)
    const doc = engine.renderProformaInvoice(input)
    expect(doc.statusBanner).toBe('OFFICIAL_ACTIVE')
    for (const text of [doc.html, doc.plainText]) {
      expect(text).toContain(sample.sku)
      expect(text).toContain(sample.description)
      expect(text).toContain(locale === 'en' ? 'Total Amount: USD 0.00' : '合计总金额: USD 0.00')
    }
    expect(doc.contentSha256).toBe(createHash('sha256').update(doc.html).digest('hex'))
    expect(engine.renderProformaInvoice({ ...input, nowIso: deadline }).statusBanner).toBe('EXPIRED_QUOTE')
    expect(input).toStrictEqual(original)
  })

  it('still prioritizes the payout cooldown even for an empty expired offer', () => {
    expectRefusal({ ...invoice('VIEWED', 'zh-CN'), nowIso: deadline, payoutAccountInCooldown: true }, 'precondition_failed')
  })

  it('still checks the total of a populated invoice and rejects aggregate overflow', () => {
    const base = invoice('SENT', 'en')
    const paid = { ...sample, quantity: 1, unitPriceMinor: 1 }
    expectRefusal({ ...base, quote: { ...base.quote, lines: [paid] } })
    const max = Number.MAX_SAFE_INTEGER
    const lines = [paid, { ...paid, sku: 'OTHER', unitPriceMinor: max }]
    expectRefusal({ ...base, quote: { ...base.quote, lines, totalAmountMinor: max } })
  })
})
