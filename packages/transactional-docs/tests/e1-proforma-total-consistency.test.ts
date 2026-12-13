// Dot3 S2 · E1-01 / E1-05. Pure rendering of synthetic, already approved snapshots.
import { createHash } from 'node:crypto'
import { AppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createTransactionalDocsEngine, type ProformaInvoiceRenderInput } from '../src/index.ts'

const engine = createTransactionalDocsEngine()
const max = Number.MAX_SAFE_INTEGER
type Input = ProformaInvoiceRenderInput
type Lines = Input['quote']['lines']

function line(sku: string, quantity: number, unitPriceMinor: number) {
  return { sku, description: 'Sample item', quantity, unitPriceMinor }
}

function invoice(
  totalAmountMinor: number,
  lines: Lines = [line('A', 3, 399), line('B', 2, 27), line('C', 1, 0)],
  currency = 'USD',
  locale: Input['locale'] = 'en',
): Input {
  return {
    quote: {
      id: 'fixture-quote',
      quoteNumber: 'PI-SAMPLE',
      version: 1,
      tenantId: 'e1000000-0000-4000-8000-000000000008',
      inquiryId: 'fixture-inquiry',
      currency,
      incoterm: 'FOB',
      taxResponsibilityHint: 'Sample terms',
      lines,
      totalAmountMinor,
      payoutAccountId: 'fixture-payout',
      verificationQrToken: 'sample-check',
      buyerViewToken: 'sample-view',
      validUntilIso: '2027-02-01T00:00:00.000Z',
      status: 'SENT',
      approvedByUserId: 'sample-owner',
    },
    sellerLegalName: 'Sample Seller',
    sellerAddress: 'Sample address',
    buyerCompanyName: 'Sample Buyer',
    buyerContactName: 'Sample Contact',
    maskedBeneficiaryAccount: '****',
    beneficiaryBankName: 'Sample Bank',
    verificationBaseUrl: 'https://sample.invalid',
    locale,
    nowIso: '2027-01-01T00:00:00.000Z',
  }
}

function expectRejected(input: Input, code: AppError['code'] = 'invalid_input') {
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

function expectValid(input: Input, total: string) {
  const original = structuredClone(input)
  const result = engine.renderProformaInvoice(input)
  expect(input).toStrictEqual(original)
  expect(result.statusBanner).toBe('OFFICIAL_ACTIVE')
  const label = input.locale === 'zh-CN' ? '合计总金额' : 'Total Amount'
  expect(result.plainText).toContain(`${label}: ${total}`)
  expect(result.html).toContain(`${label}: ${total}`)
  expect(result.contentSha256).toBe(createHash('sha256').update(result.html, 'utf8').digest('hex'))
  return result
}

describe('E1: the proforma total must equal the exact sum of its line subtotals', () => {
  // 3 x 399 + 2 x 27 + 1 x 0 = 1,251 minor units, irrespective of currency exponent.
  it.each([
    ['USD', 'en', 'USD 11.97', 'USD 0.54', 'USD 12.51'],
    ['JPY', 'zh-CN', 'JPY 1,197', 'JPY 54', 'JPY 1,251'],
    ['KWD', 'en', 'KWD 1.197', 'KWD 0.054', 'KWD 1.251'],
  ] as const)('retains both line subtotals, total and content digest for %s', (currency, locale, a, b, total) => {
    const result = expectValid(invoice(1251, undefined, currency, locale), total)
    for (const subtotal of [a, b]) {
      expect(result.html).toContain(subtotal)
      expect(result.plainText).toContain(subtotal)
    }
  })
  it.each([1250, 1252])('rejects a total of %i without changing the quote or repricing', (total) => {
    expectRejected(invoice(total))
  })
  it('also rejects a one-yen discrepancy on a single line', () => {
    expectRejected(invoice(1201, [line('Y', 3, 400)], 'JPY', 'zh-CN'))
  })
  it('renders a zero total when all items are complimentary', () => {
    expectValid(invoice(0, [line('S', 3, 0)]), 'USD 0.00')
  })
  it('does not treat a zero total as an omitted value', () => {
    expectRejected(invoice(0, [line('A', 1, 1)]))
  })
  it('accepts the exact safe limit from multiple nonzero terms', () => {
    expectValid(invoice(max, [line('X', 2, 4503599627370495), line('Y', 1, 1)]), 'USD 90,071,992,547,409.91')
  })
  it('rejects aggregate overflow even when the two subtotals and supplied total are individually safe', () => {
    expectRejected(invoice(max, [line('X', 2, 4503599627370495), line('Y', 1, 2)]))
  })
  it('continues to reject an overflowing single subtotal', () => {
    expectRejected(invoice(max, [line('X', 2, 4503599627370496)]))
  })
  it('keeps quantity and unit price on the original integer contract, even for exact products', () => {
    expectRejected(invoice(3, [line('A', 1.5, 2)]))
    expectRejected(invoice(3, [line('B', 2, 1.5)]))
  })
  it('leaves the existing cooldown decision ahead of total validation', () => {
    expectRejected({ ...invoice(1250), payoutAccountInCooldown: true }, 'precondition_failed')
  })
})
