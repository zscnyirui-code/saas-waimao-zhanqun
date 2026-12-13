// Dot3 S2 · E1. Pure document rendering at a fixed business instant; no clock or external service.
import { createHash } from 'node:crypto'
import { AppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createTransactionalDocsEngine, type ProformaInvoiceRenderInput, type RenderedProformaDocument } from '../src/index.ts'

type Input = ProformaInvoiceRenderInput
type Status = Input['quote']['status']
type Banner = RenderedProformaDocument['statusBanner']
const engine = createTransactionalDocsEngine()
const deadline = '2032-03-01T00:00:00.125+08:00'
const before = '2032-02-29T16:00:00.124Z'
const at = '2032-02-29T16:00:00.125Z'
const after = '2032-02-29T16:00:00.126Z'

function input(status: Status, nowIso: string, locale: Input['locale'] = 'en'): Input {
  return {
    quote: {
      id: 'sample-quote',
      quoteNumber: 'PI-SAMPLE',
      version: 1,
      tenantId: 'e1000000-0000-4000-8000-000000000009',
      inquiryId: 'sample-inquiry',
      currency: 'USD',
      incoterm: 'FOB',
      taxResponsibilityHint: 'Sample terms',
      lines: [{ sku: 'Sample', description: 'Fixture', quantity: 3, unitPriceMinor: 125 }],
      totalAmountMinor: 375,
      payoutAccountId: 'sample-payout',
      verificationQrToken: 'sample-check',
      buyerViewToken: 'sample-view',
      validUntilIso: deadline,
      status,
      approvedByUserId: status === 'DRAFT' ? null : 'sample-owner',
    },
    sellerLegalName: 'Sample Seller',
    sellerAddress: 'Sample address',
    buyerCompanyName: 'Sample Buyer',
    buyerContactName: 'Sample Contact',
    maskedBeneficiaryAccount: '****',
    beneficiaryBankName: 'Sample Bank',
    verificationBaseUrl: 'https://sample.invalid',
    locale,
    nowIso,
  }
}

function expectBanner(snapshot: Input, expected: Banner) {
  const original = structuredClone(snapshot)
  const result = engine.renderProformaInvoice(snapshot)
  expect(snapshot).toStrictEqual(original)
  expect(result.statusBanner).toBe(expected)
  const words =
    snapshot.locale === 'en'
      ? { OFFICIAL_ACTIVE: 'OFFICIAL ACTIVE PROFORMA INVOICE', EXPIRED_QUOTE: 'EXPIRED QUOTE', DRAFT_NOT_VALID_FOR_PAYMENT: 'DRAFT' }
      : { OFFICIAL_ACTIVE: '正式生效单据', EXPIRED_QUOTE: '报价单已过期', DRAFT_NOT_VALID_FOR_PAYMENT: '草稿预览' }
  expect(result.plainText.startsWith('[' + words[expected])).toBe(true)
  expect(result.html).toContain(words[expected])
  if (expected !== 'OFFICIAL_ACTIVE') {
    expect(result.html).not.toContain(words.OFFICIAL_ACTIVE)
    expect(result.plainText).not.toContain(words.OFFICIAL_ACTIVE)
  }
  expect(result.html).toContain(deadline)
  expect(result.plainText).toContain(deadline)
  expect(result.contentSha256).toBe(createHash('sha256').update(result.html, 'utf8').digest('hex'))
  return result
}

describe.each([
  ['SENT', 'en'],
  ['VIEWED', 'zh-CN'],
] as const)('E1: approved %s proforma (%s)', (status, locale) => {
  it('is active one millisecond before the deadline', () => {
    expectBanner(input(status, before, locale), 'OFFICIAL_ACTIVE')
  })
  it('is already expired at the exact UTC deadline', () => {
    expectBanner(input(status, at, locale), 'EXPIRED_QUOTE')
  })
  it('treats the identical local timestamp and the equivalent negative offset as expired, with identical output', () => {
    const local = expectBanner(input(status, deadline, locale), 'EXPIRED_QUOTE')
    const west = expectBanner(input(status, '2032-02-29T08:00:00.125-08:00', locale), 'EXPIRED_QUOTE')
    expect(west).toStrictEqual(local)
  })
  it('remains expired one millisecond later', () => {
    expectBanner(input(status, after, locale), 'EXPIRED_QUOTE')
  })
})

describe('E1: preserve other lifecycle decisions when the unaccepted offer boundary changes', () => {
  it('keeps draft and unapproved snapshots nonpayable', () => {
    expectBanner(input('DRAFT', after), 'DRAFT_NOT_VALID_FOR_PAYMENT')
    const base = input('SENT', at, 'zh-CN')
    expectBanner({ ...base, quote: { ...base.quote, approvedByUserId: null } }, 'DRAFT_NOT_VALID_FOR_PAYMENT')
  })
  it.each(['EXPIRED', 'SUPERSEDED'] as const)('keeps %s expired even before the deadline', (status) => {
    expectBanner(input(status, before), 'EXPIRED_QUOTE')
  })
  it.each(['ACCEPTED', 'CONVERTED_TO_ORDER'] as const)('retains the prior strict-after rule for %s', (status) => {
    expectBanner(input(status, at), 'OFFICIAL_ACTIVE')
    expectBanner(input(status, after), 'EXPIRED_QUOTE')
  })
  it('still rejects mismatched totals and gives the existing cooldown guard priority', () => {
    const base = input('VIEWED', at)
    const mismatch = { ...base, quote: { ...base.quote, totalAmountMinor: 376 } }
    for (const [snapshot, code] of [
      [mismatch, 'invalid_input'],
      [{ ...mismatch, payoutAccountInCooldown: true }, 'precondition_failed'],
      [{ ...base, payoutAccountInCooldown: true }, 'precondition_failed'],
    ] as const) {
      const original = structuredClone(snapshot)
      let failure: unknown
      try {
        engine.renderProformaInvoice(snapshot)
      } catch (error) {
        failure = error
      }
      expect(snapshot).toStrictEqual(original)
      expect(failure).toBeInstanceOf(AppError)
      expect(failure).toMatchObject({ code })
    }
  })
})
