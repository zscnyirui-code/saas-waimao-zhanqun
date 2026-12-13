// D1-05/06: ordinary in-memory product inquiries, no transport or external attribution.
import { createAdapterSuite } from '@platform/adapters'
import type { TenantContext } from '@platform/core'
import { expect, it, vi } from 'vitest'
import { createCrmInquiriesService, type InquirySubmissionInput } from '../src/index.ts'

const owner: TenantContext = {
  tenantId: 'desk-shop',
  userId: 'owner',
  membershipId: 'desk-owner',
  role: 'OWNER',
  grants: [],
  trustLevel: 'T1',
  locale: 'en',
  timeZone: 'UTC',
  requestId: 'source-inbox',
  ip: null,
  country: 'DE',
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

function productInquiry(buyer: string): InquirySubmissionInput {
  return {
    tenantId: owner.tenantId,
    idempotencyKey: `desk-source-${buyer}`,
    entryKind: 'QUOTE_FORM',
    buyerName: buyer,
    buyerEmail: `${buyer}@office.example.test`,
    message: 'Please send me a quote for this desk.',
    productIds: ['DESK-A-01'],
    sourceSocialPostId: `post-${buyer}`,
    turnstileVerified: true,
    hasValidMxRecord: true,
    sourceIpForRateLimit: '192.0.2.48',
    resolvedCountryCode: 'DE',
  }
}

it('keeps each buyer’s original source and landing path for the same product, even on a changed replay', async () => {
  const { crm, receipts } = fixture()
  const a = { ...productInquiry('alice'), utmSource: 'newsletter', landingPath: '/products/desk' }
  const b = { ...productInquiry('bob'), utmSource: 'catalog', landingPath: '/collections/office' }
  const firstA = await crm.submitInquiry(a)
  const firstB = await crm.submitInquiry(b)
  const replayA = await crm.submitInquiry({ ...a, utmSource: 'other', landingPath: '/sale' })
  const replayB = await crm.submitInquiry(b)
  const inbox = crm.listMerchantInquiries(owner)
  expect(firstA.inquiry.id).not.toBe(firstB.inquiry.id)
  expect(inbox).toHaveLength(2)
  expect(receipts.mock.calls.map(([mail]) => mail.to)).toEqual([a.buyerEmail, b.buyerEmail])
  for (const [input, first, replay] of [
    [a, firstA, replayA],
    [b, firstB, replayB],
  ] as const) {
    expect(first.deduplicated).toBe(false)
    expect(replay.deduplicated).toBe(true)
    const id = first.inquiry.id
    for (const row of [first.inquiry, replay.inquiry, inbox.find((item) => item.id === id)]) {
      expect(row).toMatchObject({
        id,
        buyerEmail: input.buyerEmail,
        productIds: ['DESK-A-01'],
        sourceSocialPostId: input.sourceSocialPostId,
        mergedSubmissionCount: 1,
      })
      expect.soft(row).toMatchObject({ utmSource: input.utmSource, landingPath: input.landingPath })
    }
  }
})

it.each(['/desk?campaign=spring#details', '/desk#details'])('keeps only the local path from %s', async (landingPath) => {
  const { crm } = fixture()
  const input = { ...productInquiry('casey'), utmSource: 'brochure', landingPath }
  const first = await crm.submitInquiry(input)
  const replay = await crm.submitInquiry(input)
  const inbox = crm.listMerchantInquiries(owner)
  expect(inbox).toHaveLength(1)
  for (const row of [first.inquiry, replay.inquiry, ...inbox]) {
    expect(row).toMatchObject({ id: first.inquiry.id, utmSource: 'brochure', landingPath: '/desk' })
  }
})

it('does not infer missing campaign or landing fields from the linked post or product', async () => {
  const { crm } = fixture()
  const input = productInquiry('drew')
  const first = await crm.submitInquiry(input)
  const replay = await crm.submitInquiry(input)
  const inbox = crm.listMerchantInquiries(owner)
  expect(inbox).toHaveLength(1)
  for (const row of [first.inquiry, replay.inquiry, ...inbox]) {
    expect(row).toMatchObject({ id: first.inquiry.id, productIds: ['DESK-A-01'], sourceSocialPostId: 'post-drew' })
    if ('utmSource' in row) expect(row.utmSource ?? null).toBeNull()
    if ('landingPath' in row) expect(row.landingPath ?? null).toBeNull()
  }
})
