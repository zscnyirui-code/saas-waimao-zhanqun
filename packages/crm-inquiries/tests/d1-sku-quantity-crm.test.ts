// D1-01/06/10: synthetic, in-memory submission and authorized merchant reads only.
import { createAdapterSuite } from '@platform/adapters'
import type { TenantContext } from '@platform/core'
import { expect, it, vi } from 'vitest'
import { createCrmInquiriesService, type InquirySubmissionInput } from '../src/index.ts'

const tenantId = 'sku-test-shop'
const owner: TenantContext = {
  tenantId,
  userId: 'merchant',
  membershipId: 'merchant-membership',
  role: 'OWNER',
  grants: [],
  trustLevel: 'T1',
  locale: 'en',
  timeZone: 'UTC',
  requestId: 'sku-inbox',
  ip: null,
  country: 'DE',
}
const message = 'Please send me more details about this desk.'
const sku = 'DESK-A-01'

function request(buyer: string, quantity?: number): InquirySubmissionInput {
  return {
    tenantId,
    idempotencyKey: 'desk-request-' + buyer,
    entryKind: 'QUOTE_FORM',
    buyerName: buyer,
    buyerEmail: buyer + '@office.example.test',
    message,
    productIds: [sku],
    sourceSocialPostId: 'source-' + buyer,
    ...(quantity === undefined ? {} : { requestedQuantity: quantity }),
    turnstileVerified: true,
    hasValidMxRecord: true,
    sourceIpForRateLimit: '192.0.2.48',
    resolvedCountryCode: 'DE',
  }
}

function fixture() {
  const { mail } = createAdapterSuite({ profile: 'local' })
  expect(mail.sandbox).toBe(true)
  const receipts = vi.spyOn(mail, 'sendMail').mockResolvedValue({ sandbox: true, messageId: 'stub', deduplicated: false })
  const unexpected = (): never => {
    throw new Error('Unexpected wallet mutation or fact lookup')
  }
  const crm = createCrmInquiriesService({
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
  return { crm, receipts }
}

it('retains each buyer’s structured quantity through submission, interleaved replay and the merchant inbox', async () => {
  const { crm, receipts } = fixture()
  const a = request('alice', 37)
  const b = request('bob', 84)
  const first = await crm.submitInquiry(a)
  const second = await crm.submitInquiry(b)
  const replayA = await crm.submitInquiry(a)
  const replayB = await crm.submitInquiry(b)
  expect([first, second, replayA, replayB].map((result) => result.deduplicated)).toEqual([false, false, true, true])
  expect(first.inquiry.id).not.toBe(second.inquiry.id)
  expect(receipts).toHaveBeenCalledTimes(2)
  const inbox = crm.listMerchantInquiries(owner)
  expect(inbox).toHaveLength(2)
  for (const [original, replay, buyer, quantity] of [
    [first, replayA, 'alice', 37],
    [second, replayB, 'bob', 84],
  ] as const) {
    const { id } = original.inquiry
    for (const row of [original.inquiry, replay.inquiry, inbox.find((item) => item.id === id)]) {
      expect(row).toMatchObject({
        id,
        buyerEmail: buyer + '@office.example.test',
        productIds: [sku],
        sourceSocialPostId: 'source-' + buyer,
        message,
        mergedSubmissionCount: 1,
        intentTier: 'HIGH_INTENT',
        intentReasons: expect.arrayContaining(['specific_quantity', 'specific_product_interest']),
      })
      expect.soft(row).toHaveProperty('requestedQuantity', quantity)
    }
  }
})

it('does not replace the original quantity when a stale retry carries a different value under the same key', async () => {
  const { crm, receipts } = fixture()
  const first = await crm.submitInquiry(request('alice', 37))
  const replay = await crm.submitInquiry(request('alice', 84))
  expect(replay.deduplicated).toBe(true)
  expect(receipts).toHaveBeenCalledTimes(1)
  expect(replay.inquiry).toMatchObject({ id: first.inquiry.id, requestedQuantity: 37 })
  expect(crm.listMerchantInquiries(owner)).toMatchObject([{ id: first.inquiry.id, requestedQuantity: 37 }])
})

it('does not infer quantity from product codes or numbers in the message when no field was supplied', async () => {
  const { crm } = fixture()
  const input = { ...request('charlie'), message: 'Could you send the 2026 catalogue?' }
  const { inquiry } = await crm.submitInquiry(input)
  const replay = await crm.submitInquiry(input)
  expect(replay.deduplicated).toBe(true)
  const inbox = crm.listMerchantInquiries(owner)
  expect(inbox).toHaveLength(1)
  for (const item of [inquiry, replay.inquiry, ...inbox]) {
    expect(item).toMatchObject({ id: inquiry.id, productIds: [sku], message: input.message })
    expect(item.intentReasons).not.toContain('specific_quantity')
    expect(item).not.toHaveProperty('requestedQuantity')
  }
})
