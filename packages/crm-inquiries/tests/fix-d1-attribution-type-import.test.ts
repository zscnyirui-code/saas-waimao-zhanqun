// D1-05/06, D2-07: a single product inquiry retains its first attribution across submissions.
import { createAdapterSuite } from '@platform/adapters'
import type { TenantContext } from '@platform/core'
import { expect, expectTypeOf, it, vi } from 'vitest'
import { createCrmInquiriesService, type InquiryRecord, type InquirySubmissionInput, type InquirySubmissionResult } from '../src/index.ts'

it('marks only the creating call, not its attributed record, a replay or a merged follow-up', async () => {
  const owner: TenantContext = {
    tenantId: 'lamp-shop',
    userId: 'merchant',
    membershipId: 'lamp-owner',
    role: 'OWNER',
    grants: [],
    trustLevel: 'T1',
    locale: 'en',
    timeZone: 'UTC',
    requestId: 'lamp-inbox',
    ip: null,
    country: 'DE',
  }
  const { mail } = createAdapterSuite({ profile: 'local' })
  expect(mail.sandbox).toBe(true)
  vi.spyOn(mail, 'sendMail').mockResolvedValue({ sandbox: true, messageId: 'stub', deduplicated: false })
  const unexpected = (): never => {
    throw new Error('Unexpected wallet mutation or fact lookup')
  }
  const crm = createCrmInquiriesService({
    mail,
    now: () => new Date('2026-12-13T10:00:00Z'),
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
  const input: InquirySubmissionInput = {
    tenantId: owner.tenantId,
    idempotencyKey: 'request',
    entryKind: 'QUOTE_FORM',
    buyerName: 'Alex',
    buyerEmail: 'alex@studio.example.test',
    message: 'Please quote this reading lamp.',
    productIds: ['LAMP-01'],
    turnstileVerified: true,
    hasValidMxRecord: true,
    sourceIpForRateLimit: '192.0.2.12',
    resolvedCountryCode: 'DE',
    utmSource: 'newsletter',
    landingPath: '/products/lamp?edition=2#details',
  }
  const first = await crm.submitInquiry(input)
  expectTypeOf(first).toEqualTypeOf<InquirySubmissionResult>()
  expectTypeOf(first.created).toEqualTypeOf<true | undefined>()
  expectTypeOf(first.inquiry).toEqualTypeOf<InquiryRecord>()
  expectTypeOf(first.inquiry.utmSource).toEqualTypeOf<string | undefined>()
  expectTypeOf(first.inquiry.landingPath).toEqualTypeOf<string | undefined>()
  const later = { ...input, utmSource: 'catalog', landingPath: '/sale' }
  const replay = await crm.submitInquiry(later)
  const followUp = await crm.submitInquiry({ ...later, idempotencyKey: 'finish', message: 'Is it available in brass?' })
  expect(first).toMatchObject({ created: true, deduplicated: false })
  expect(replay.deduplicated).toBe(true)
  expect(followUp.deduplicated).toBe(false)
  expect(replay).not.toHaveProperty('created')
  expect(followUp).not.toHaveProperty('created')

  const inbox = crm.listMerchantInquiries(owner)
  expect(inbox).toHaveLength(1)
  for (const [row, mergedSubmissionCount] of [
    [first.inquiry, 1],
    [replay.inquiry, 1],
    [followUp.inquiry, 2],
    [inbox[0], 2],
  ] as const) {
    expect(row).toMatchObject({ id: first.inquiry.id, productIds: ['LAMP-01'], utmSource: 'newsletter', landingPath: '/products/lamp', mergedSubmissionCount })
    expect(row).not.toHaveProperty('created')
  }
})
