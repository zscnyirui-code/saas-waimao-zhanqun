// #2296, review round 1 (S6): in memory, a later submission of the same buyer joins the first inquiry and never replaces the delivery
// address given before, as for telephone and company. Anyone who knows an e-mail address can post with it.
import { createAdapterSuite } from '@platform/adapters'
import { expect, it, vi } from 'vitest'
import { createCrmInquiriesService, type InquirySubmissionInput } from '../src/index.ts'

const FIRST = 'Industriestr. 14, 80331 Munich'
const LATER = '1 Other Quay, Rotterdam'

function submission(key: string, extra: Partial<InquirySubmissionInput>, tenantId = 'shop-a'): InquirySubmissionInput {
  return {
    tenantId,
    idempotencyKey: `address-merge-${key}`,
    entryKind: 'CONTACT_FORM',
    buyerName: 'Clara Meyer',
    buyerEmail: 'clara@office.example.test',
    message: `Please quote, ${key}.`,
    turnstileVerified: true,
    hasValidMxRecord: true,
    sourceIpForRateLimit: '192.0.2.61',
    resolvedCountryCode: 'DE',
    ...extra,
  }
}

function service() {
  const { mail } = createAdapterSuite({ profile: 'local' })
  expect(mail.sandbox).toBe(true)
  vi.spyOn(mail, 'sendMail').mockResolvedValue({ sandbox: true, messageId: 'stub', deduplicated: false })
  const unexpected = (): never => {
    throw new Error('Unexpected wallet mutation or fact lookup')
  }
  return createCrmInquiriesService({
    mail,
    now: () => new Date('2026-12-13T09:00:00Z'),
    audit: { record: async () => {} },
    factsForTenant: unexpected,
    walletForTenant: () => ({
      available: async () => ({ availableMicros: 0, currency: 'USD' }),
      hold: unexpected,
      charge: unexpected,
      release: unexpected,
      settle: unexpected,
    }),
  })
}

it('keeps the first address, telephone and company when a later submission brings others', async () => {
  const crm = service()
  const first = await crm.submitInquiry(submission('one', { shippingAddress: FIRST, buyerPhone: '+49 89 1234567', companyName: 'Meyer GmbH' }))
  const later = await crm.submitInquiry(submission('two', { shippingAddress: LATER, buyerPhone: '+31 10 7654321', companyName: 'Other BV' }))
  expect(later.inquiry).toMatchObject({ id: first.inquiry.id, mergedSubmissionCount: 2, buyerPhone: '+49 89 1234567', companyName: 'Meyer GmbH' })
  expect(later.inquiry.shippingAddress).toBe(FIRST)
})

it('takes the address of a later submission when there was none, and keeps it from then on, also when a post is repeated', async () => {
  const crm = service()
  const second = submission('two', { shippingAddress: FIRST })
  const third = submission('three', { shippingAddress: LATER })
  await crm.submitInquiry(submission('one', {}))
  expect((await crm.submitInquiry(second)).inquiry.shippingAddress).toBe(FIRST)
  await crm.submitInquiry(third)
  for (const replay of [third, second, third]) {
    const again = await crm.submitInquiry(replay)
    expect(again.deduplicated).toBe(true)
    expect(again.inquiry).toMatchObject({ shippingAddress: FIRST, mergedSubmissionCount: 3 })
  }
})

it('a submission to another shop with the same e-mail address leaves this one alone', async () => {
  const crm = service()
  const here = await crm.submitInquiry(submission('one', { shippingAddress: FIRST }))
  const there = await crm.submitInquiry(submission('one', { shippingAddress: LATER }, 'shop-b'))
  expect(there.inquiry.id).not.toBe(here.inquiry.id)
  expect(there.inquiry.shippingAddress).toBe(LATER)
  expect((await crm.submitInquiry(submission('one', {}))).inquiry.shippingAddress).toBe(FIRST)
})
