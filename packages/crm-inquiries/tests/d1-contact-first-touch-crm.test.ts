// D1-CONTACT-FIRST-TOUCH-CRM: unselected CONTACT_FORM preserves first-touch utmSource and sanitized local landingPath (#854).
import { createAdapterSuite } from '@platform/adapters'
import type { TenantContext } from '@platform/core'
import { describe, expect, it, vi } from 'vitest'
import { createCrmInquiriesService, type InquirySubmissionInput } from '../src/index.ts'

const tenantAOwner: TenantContext = {
  tenantId: 'tenant-a-contact',
  userId: 'owner-a',
  membershipId: 'mem-owner-a',
  role: 'OWNER',
  grants: [],
  trustLevel: 'T1',
  locale: 'en',
  timeZone: 'UTC',
  requestId: 'req-ft-a',
  ip: null,
  country: 'US',
}

const tenantBOwner: TenantContext = {
  tenantId: 'tenant-b-contact',
  userId: 'owner-b',
  membershipId: 'mem-owner-b',
  role: 'OWNER',
  grants: [],
  trustLevel: 'T1',
  locale: 'en',
  timeZone: 'UTC',
  requestId: 'req-ft-b',
  ip: null,
  country: 'DE',
}

function createFixture() {
  let currentNow = new Date('2026-12-21T10:00:00Z')
  const { mail } = createAdapterSuite({ profile: 'local' })
  const sendMailSpy = vi.spyOn(mail, 'sendMail').mockResolvedValue({ sandbox: true, messageId: 'stub', deduplicated: false })
  const unexpected = (): never => {
    throw new Error('Unexpected wallet mutation or fact lookup')
  }
  const crm = createCrmInquiriesService({
    mail,
    now: () => currentNow,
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
  return {
    crm,
    sendMailSpy,
    advanceMinutes: (minutes: number) => {
      currentNow = new Date(currentNow.getTime() + minutes * 60 * 1000)
    },
  }
}

function baseContactInput(overrides: Partial<InquirySubmissionInput> = {}): InquirySubmissionInput {
  return {
    tenantId: tenantAOwner.tenantId,
    idempotencyKey: 'ft-contact-1',
    entryKind: 'CONTACT_FORM',
    buyerName: 'Alex Buyer',
    buyerEmail: 'alex@buyer.example.test',
    message: 'General question about your OEM manufacturing capabilities.',
    turnstileVerified: true,
    hasValidMxRecord: true,
    sourceIpForRateLimit: '198.51.100.10',
    resolvedCountryCode: 'US',
    ...overrides,
  }
}

describe('D1-CONTACT-FIRST-TOUCH-CRM: first-touch attribution for unselected CONTACT_FORM', () => {
  it('Group 1: productless CONTACT_FORM retains first utmSource and strips query/hash from local landingPath', async () => {
    const { crm, sendMailSpy } = createFixture()
    const input = baseContactInput({
      utmSource: '  google_ads  ',
      landingPath: '/contact?utm_campaign=winter&ref=123#form-anchor',
    })

    const created = await crm.submitInquiry(input)
    expect(created.created).toBe(true)
    expect(created.deduplicated).toBe(false)
    expect(created.inquiry.productIds).toEqual([])
    expect(created.inquiry.utmSource).toBe('google_ads')
    expect(created.inquiry.landingPath).toBe('/contact')

    const inbox = crm.listMerchantInquiries(tenantAOwner)
    expect(inbox).toHaveLength(1)
    expect(inbox[0]?.utmSource).toBe('google_ads')
    expect(inbox[0]?.landingPath).toBe('/contact')

    // Public buyer receipt must not include attribution fields.
    expect(sendMailSpy).toHaveBeenCalledTimes(1)
    const sentMail = sendMailSpy.mock.calls[0]?.[0]
    expect(sentMail?.subject).not.toContain('google_ads')
    expect(sentMail?.bodyText).not.toContain('google_ads')
    expect(sentMail?.bodyText).not.toContain('/contact')
  })

  it('rejects non-local landingPath (protocol-relative, full URL, whitespace/backslash)', async () => {
    const { crm } = createFixture()
    const cases = ['//evil.example.com/contact', 'https://evil.example.com/contact', '/contact\\bad', '/contact bad']
    for (let i = 0; i < cases.length; i += 1) {
      const res = await crm.submitInquiry(
        baseContactInput({
          idempotencyKey: `ft-bad-path-${i}`,
          buyerEmail: `buyer${i}@corp.example.test`,
          utmSource: 'newsletter',
          landingPath: cases[i],
        }),
      )
      expect(res.inquiry.utmSource).toBe('newsletter')
      expect('landingPath' in res.inquiry).toBe(false)
    }
  })

  it('Group 2: product inquiry keeps first utmSource and sanitized landingPath', async () => {
    const { crm } = createFixture()
    const res = await crm.submitInquiry(
      baseContactInput({
        idempotencyKey: 'ft-product-1',
        entryKind: 'QUOTE_FORM',
        buyerEmail: 'prod@corp.example.test',
        productIds: ['SKU-LED-100'],
        requestedQuantity: 200,
        utmSource: 'linkedin',
        landingPath: '/products/led-100?size=lg#specs',
      }),
    )

    expect(res.inquiry.productIds).toEqual(['SKU-LED-100'])
    expect(res.inquiry.utmSource).toBe('linkedin')
    expect(res.inquiry.landingPath).toBe('/products/led-100')
  })

  it('Group 3: missing utmSource and landingPath remain undefined and are never guessed', async () => {
    const { crm } = createFixture()
    const res = await crm.submitInquiry(
      baseContactInput({
        idempotencyKey: 'ft-missing-1',
        buyerEmail: 'none@corp.example.test',
        sourceSocialPostId: 'social-post-99',
      }),
    )

    expect(res.inquiry.sourceSocialPostId).toBe('social-post-99')
    expect('utmSource' in res.inquiry).toBe(false)
    expect('landingPath' in res.inquiry).toBe(false)
  })

  it('same-key retry with changed attribution never overwrites first values', async () => {
    const { crm } = createFixture()
    const first = await crm.submitInquiry(
      baseContactInput({
        idempotencyKey: 'ft-retry-1',
        utmSource: 'organic_search',
        landingPath: '/about?tab=team#top',
      }),
    )
    const replay = await crm.submitInquiry(
      baseContactInput({
        idempotencyKey: 'ft-retry-1',
        utmSource: 'paid_social',
        landingPath: '/promo/flash',
      }),
    )

    expect(replay.deduplicated).toBe(true)
    expect(replay.inquiry.id).toBe(first.inquiry.id)
    expect(replay.inquiry.utmSource).toBe('organic_search')
    expect(replay.inquiry.landingPath).toBe('/about')
  })

  it('short-window merge adding a product after productless CONTACT_FORM never overwrites first-touch attribution', async () => {
    const { crm, advanceMinutes } = createFixture()
    const first = await crm.submitInquiry(
      baseContactInput({
        idempotencyKey: 'ft-merge-1',
        buyerEmail: 'merge@corp.example.test',
        utmSource: 'trade_show_qr',
        landingPath: '/contact?booth=A1#inquiry',
      }),
    )
    expect(first.inquiry.productIds).toEqual([])
    expect(first.inquiry.utmSource).toBe('trade_show_qr')
    expect(first.inquiry.landingPath).toBe('/contact')

    advanceMinutes(4)

    const merged = await crm.submitInquiry(
      baseContactInput({
        idempotencyKey: 'ft-merge-2',
        entryKind: 'QUOTE_FORM',
        buyerEmail: 'merge@corp.example.test',
        productIds: ['LAMP-PRO-9'],
        requestedQuantity: 50,
        utmSource: 'different_source',
        landingPath: '/products/lamp-pro-9?ref=later',
      }),
    )

    expect(merged.deduplicated).toBe(false)
    expect(merged.inquiry.id).toBe(first.inquiry.id)
    expect(merged.inquiry.mergedSubmissionCount).toBe(2)
    expect(merged.inquiry.productIds).toEqual(['LAMP-PRO-9'])
    expect(merged.inquiry.requestedQuantity).toBe(50)
    // First-touch values preserved untouched!
    expect(merged.inquiry.utmSource).toBe('trade_show_qr')
    expect(merged.inquiry.landingPath).toBe('/contact')
  })

  it('enforces cross-tenant isolation and skips attribution on spam / synthetic probes', async () => {
    const { crm } = createFixture()
    await crm.submitInquiry(
      baseContactInput({
        idempotencyKey: 'ft-tenant-a',
        utmSource: 'partner_a',
        landingPath: '/contact',
      }),
    )
    const spam = await crm.submitInquiry(
      baseContactInput({
        idempotencyKey: 'ft-spam-1',
        buyerEmail: 'spam@mailinator.com',
        honeypotValue: 'bot',
        utmSource: 'spam_src',
        landingPath: '/contact',
      }),
    )
    const probe = await crm.submitInquiry(
      baseContactInput({
        idempotencyKey: 'ft-probe-1',
        buyerEmail: 'probe@platform.example.test',
        syntheticProbe: true,
        utmSource: 'probe_src',
        landingPath: '/contact',
      }),
    )

    expect(spam.inquiry.quarantinedAsSpam).toBe(true)
    expect('utmSource' in spam.inquiry).toBe(false)
    expect(probe.inquiry.syntheticProbe).toBe(true)
    expect('utmSource' in probe.inquiry).toBe(false)

    expect(crm.listMerchantInquiries(tenantAOwner)).toHaveLength(1)
    expect(crm.listMerchantInquiries(tenantBOwner)).toHaveLength(0)
  })
})
