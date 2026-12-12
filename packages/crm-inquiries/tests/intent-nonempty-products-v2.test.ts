import { createAdapterSuite } from '@platform/adapters'
import { describe, expect, it } from 'vitest'
import type { InquirySubmissionInput } from '../src/index.ts'
import { createCrmInquiriesService } from '../src/index.ts'

function createHarness() {
  const suite = createAdapterSuite({
    profile: 'local',
    signingSecret: 'synthetic-intent-unit-test-only',
  })
  return {
    suite,
    service: createCrmInquiriesService({
      mail: suite.mail,
      audit: { async record() {} },
      walletForTenant() {
        throw new Error('synthetic inquiry must not touch the wallet')
      },
      factsForTenant() {
        throw new Error('synthetic inquiry must not read facts')
      },
      now: () => new Date('2026-11-15T10:00:00.000Z'),
    }),
  }
}

const input: InquirySubmissionInput = {
  tenantId: 'tenant-intent-probe',
  idempotencyKey: 'intent-probe',
  entryKind: 'QUOTE_FORM',
  buyerName: 'Synthetic Buyer',
  buyerEmail: 'buyer@acmerobotics.de',
  message: 'Hello, I would like to learn more.',
  turnstileVerified: true,
  hasValidMxRecord: true,
  sourceIpForRateLimit: '192.0.2.1',
  resolvedCountryCode: 'DE',
  syntheticProbe: true,
}

describe('D1 product interest uses the products retained on the inquiry', () => {
  it.each([
    ['no list', undefined],
    ['empty list', []],
    ['blank values', [' ', '\t', '\u00a0']],
  ] as const)('keeps a three-point inquiry NORMAL with %s', async (_label, productIds) => {
    const { service, suite } = createHarness()
    const result = await service.submitInquiry({
      ...input,
      ...(productIds === undefined ? {} : { productIds: [...productIds] }),
    })
    expect(result.inquiry.productIds).toEqual([])
    expect(result.inquiry.intentTier).toBe('NORMAL')
    expect(new Set(result.inquiry.intentReasons)).toEqual(
      new Set(['corporate_email_domain', 'quote_or_cart_entry']),
    )
    expect(result.inquiry.spamScore).toBe(0)
    expect(result.notificationChannel).toBe('NONE')
    expect(suite.mail.listInboxForTenant(input.tenantId)).toEqual([])
  })

  it('raises genuine product interest exactly once and retains only normalized IDs', async () => {
    const { service } = createHarness()
    const { inquiry } = await service.submitInquiry({
      ...input,
      productIds: [' ', ' motor-x1 ', 'motor-x1', '\t'],
    })
    expect(inquiry.productIds).toEqual(['motor-x1'])
    expect(inquiry.intentTier).toBe('HIGH_INTENT')
    expect(inquiry.intentReasons.filter((reason) => reason === 'specific_product_interest')).toHaveLength(1)
  })

  it('does not let an idempotent replay replace the original intent or products', async () => {
    const { service } = createHarness()
    const original = await service.submitInquiry({ ...input, productIds: [' '] })
    const replay = await service.submitInquiry({ ...input, productIds: ['motor-x1'] })
    expect(replay.deduplicated).toBe(true)
    expect(replay.inquiry.id).toBe(original.inquiry.id)
    expect(replay.inquiry.intentTier).toBe('NORMAL')
    expect(replay.inquiry.intentReasons).not.toContain('specific_product_interest')
    expect(replay.inquiry.productIds).toEqual([])
  })
})
