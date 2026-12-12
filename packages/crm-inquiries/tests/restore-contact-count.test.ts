import { createAdapterSuite } from '@platform/adapters'
import type { TenantContext } from '@platform/core'
import { describe, expect, it } from 'vitest'
import type { InquirySubmissionInput } from '../src/index.ts'
import { createCrmInquiriesService } from '../src/index.ts'

const tenantId = 'tenant-contact-count'
const buyerEmail = 'buyer@acmerobotics.de'
const owner: TenantContext = {
  tenantId,
  userId: 'owner-1',
  membershipId: 'owner-membership',
  role: 'OWNER',
  grants: [],
  trustLevel: 'T1',
  locale: 'en',
  timeZone: 'UTC',
  requestId: 'restore-count-test',
  ip: '192.0.2.10',
  country: 'DE',
}

function setup() {
  const suite = createAdapterSuite({ profile: 'local', signingSecret: 'synthetic-restore-test-only' })
  let now = Date.parse('2026-11-15T10:00:00.000Z')
  const noWalletWrite = () => {
    throw new Error('test must not modify the wallet')
  }
  const service = createCrmInquiriesService({
    mail: suite.mail,
    audit: { async record() {} },
    walletForTenant: () => ({
      available: async () => ({ availableMicros: 0, currency: 'USD' }),
      hold: noWalletWrite,
      settle: noWalletWrite,
      release: noWalletWrite,
      charge: noWalletWrite,
    }),
    factsForTenant() {
      throw new Error('inquiry intake must not read facts')
    },
    now: () => new Date(now),
  })
  const submit = (overrides: Partial<InquirySubmissionInput> = {}) =>
    service.submitInquiry({
      tenantId,
      idempotencyKey: 'inquiry-1',
      entryKind: 'QUOTE_FORM',
      buyerName: 'Synthetic Buyer',
      buyerEmail,
      message: 'Hello, I would like to learn more.',
      turnstileVerified: true,
      hasValidMxRecord: true,
      sourceIpForRateLimit: '192.0.2.1',
      resolvedCountryCode: 'DE',
      ...overrides,
    })
  const contacts = () => service.listContacts(tenantId)
  const transition = (id: string, status: 'SPAM' | 'NEW') =>
    service.transitionInquiryStatus(owner, id, status)
  return {
    submit,
    contacts,
    transition,
    advanceBeyondShortMergeWindow() {
      now += 120 * 60_000
    },
  }
}

describe('D2 spam reclassification preserves the D4 count of distinct inquiries', () => {
  it('does not count the same accepted inquiry again on repeated restores', async () => {
    const h = setup()
    const { inquiry } = await h.submit()
    expect(h.contacts()).toMatchObject([{ id: inquiry.contactId, email: buyerEmail, inquiryCount: 1 }])

    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await h.transition(inquiry.id, 'SPAM')).status).toBe('SPAM')
      const restored = await h.transition(inquiry.id, 'NEW')
      expect(restored).toMatchObject({ id: inquiry.id, contactId: inquiry.contactId, status: 'NEW' })
      expect(h.contacts()).toMatchObject([{ id: inquiry.contactId, inquiryCount: 1 }])
    }
  })

  it('counts a previously quarantined inquiry once when first accepted', async () => {
    const h = setup()
    const { inquiry } = await h.submit({ turnstileVerified: false })
    expect(inquiry.status).toBe('SPAM')
    expect(h.contacts()).toEqual([])

    const restored = await h.transition(inquiry.id, 'NEW')
    expect(restored.status).toBe('NEW')
    expect(h.contacts()).toMatchObject([{ id: restored.contactId, email: buyerEmail, inquiryCount: 1 }])
  })

  it('counts two distinct inquiries for the same contact once each, even after restore', async () => {
    const h = setup()
    const { inquiry: first } = await h.submit()
    h.advanceBeyondShortMergeWindow()
    const { inquiry: second } = await h.submit({ idempotencyKey: 'inquiry-2' })
    expect(second.id).not.toBe(first.id)
    expect(second.contactId).toBe(first.contactId)
    expect(h.contacts()).toMatchObject([{ id: first.contactId, inquiryCount: 2 }])

    for (const id of [first.id, second.id]) {
      await h.transition(id, 'SPAM')
      await h.transition(id, 'NEW')
    }
    expect(h.contacts()).toMatchObject([{ id: first.contactId, inquiryCount: 2 }])
  })
})
