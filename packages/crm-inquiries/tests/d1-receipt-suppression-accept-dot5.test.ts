// D1-06/08, D2-07: buyer auto-receipts in the in-process CRM. Neither a merchant delivery receipt nor a live mail / database test.
import { createAdapterSuite } from '@platform/adapters'
import type { TenantContext } from '@platform/core'
import { expect, it, vi } from 'vitest'
import { createCrmInquiriesService, type InquirySubmissionInput } from '../src/index.ts'

const a = 'receipt-a'
const b = 'receipt-b'
const buyer = 'buyer@merchant.example.test'
const initial = 'Please quote twelve LED wall panels for our building.'
const followUp = 'Please also include the lead time.'

function owner(tenantId: string): TenantContext {
  return {
    tenantId,
    userId: 'owner',
    membershipId: 'owner-' + tenantId,
    role: 'OWNER',
    grants: [],
    trustLevel: 'T1',
    locale: 'en',
    timeZone: 'UTC',
    requestId: 'request-' + tenantId,
    ip: null,
    country: 'MY',
  }
}

async function fixture() {
  const { mail } = createAdapterSuite({ profile: 'local' })
  expect(mail.impl).toBe('sandbox')
  for (const id of [a, b]) await mail.provisionTenant(id, 'provision-' + id)
  // Keep the actual suppression check and sandbox outbox. Count attempts separately from accepted messages.
  const send = vi.spyOn(mail, 'sendMail')
  const unexpected = (): never => {
    throw new Error('Unexpected wallet mutation or fact lookup')
  }
  const crm = createCrmInquiriesService({
    mail,
    audit: { record: async () => {} },
    factsForTenant: unexpected,
    walletForTenant: () => ({
      available: async () => ({ availableMicros: 0, currency: 'USD' }),
      hold: unexpected,
      charge: unexpected,
      release: unexpected,
      settle: unexpected,
    }),
    now: () => new Date('2026-12-13T00:00:00Z'),
  })
  const submit = (tenantId: string, follow = false) => {
    const input: InquirySubmissionInput = {
      tenantId,
      entryKind: 'CONTACT_FORM',
      idempotencyKey: follow ? 'follow-up' : 'initial',
      buyerName: 'Buyer',
      buyerEmail: buyer,
      message: follow ? followUp : initial,
      turnstileVerified: true,
      hasValidMxRecord: true,
      sourceIpForRateLimit: '192.0.2.55',
      resolvedCountryCode: 'DE',
    }
    return crm.submitInquiry(input)
  }
  const suppress = () => mail.addSuppression(a, '  Buyer@Merchant.Example.Test  ')
  const receipts = (id: string) => mail.listInboxForTenant(id).filter((m) => m.to === buyer)
  const attempts = (id: string) =>
    send.mock.calls.flatMap(([input], i) => (input.tenantId === id && input.to.trim().toLowerCase() === buyer ? [send.mock.settledResults[i]] : []))
  return { crm, submit, suppress, receipts, attempts }
}

it('a suppressed buyer still has one merchant-visible inquiry and contact; replays do not retry either rejected receipt', async () => {
  const { crm, submit, suppress, receipts, attempts } = await fixture()
  await suppress()
  const first = await submit(a)
  const { id, contactId } = first.inquiry
  expect(first).toMatchObject({ deduplicated: false, inquiry: { status: 'NEW', quarantinedAsSpam: false, mergedSubmissionCount: 1 } })
  expect(await submit(a)).toMatchObject({ deduplicated: true, inquiry: { id, mergedSubmissionCount: 1 } })
  expect(attempts(a)).toMatchObject([{ type: 'rejected', value: { code: 'gate_blocked' } }])
  expect(crm.listMerchantInquiries(owner(a))).toMatchObject([{ id, contactId, message: initial }])

  expect(await submit(a, true)).toMatchObject({ deduplicated: false, inquiry: { id, contactId, mergedSubmissionCount: 2 } })
  expect(await submit(a, true)).toMatchObject({ deduplicated: true, inquiry: { id, mergedSubmissionCount: 2 } })
  const inbox = crm.listMerchantInquiries(owner(a))
  expect(inbox).toMatchObject([{ id, tenantId: a, contactId, status: 'NEW', mergedSubmissionCount: 2 }])
  expect(inbox[0]?.message).toContain(initial)
  expect(inbox[0]?.message.split(followUp)).toHaveLength(2)
  expect(crm.listContacts(a)).toMatchObject([{ id: contactId, tenantId: a, email: buyer, inquiryCount: 1 }])
  expect(attempts(a)).toMatchObject([
    { type: 'rejected', value: { code: 'gate_blocked' } },
    { type: 'rejected', value: { code: 'gate_blocked' } },
  ])
  expect(receipts(a)).toEqual([])
})

it('the same address and submission key in another tenant get one sandbox receipt, without sharing contacts or messages', async () => {
  const { crm, submit, suppress, receipts, attempts } = await fixture()
  await suppress()
  const blocked = await submit(a)
  const allowed = await submit(b)
  expect(allowed.deduplicated).toBe(false)
  expect(allowed.inquiry.id).not.toBe(blocked.inquiry.id)
  expect(allowed.inquiry.contactId).not.toBe(blocked.inquiry.contactId)
  await submit(a, true)
  expect(await submit(b)).toMatchObject({ deduplicated: true, inquiry: { id: allowed.inquiry.id } })
  expect(crm.listMerchantInquiries(owner(a))).toMatchObject([{ id: blocked.inquiry.id, tenantId: a, mergedSubmissionCount: 2 }])
  expect(crm.listMerchantInquiries(owner(b))).toMatchObject([{ id: allowed.inquiry.id, tenantId: b, message: initial, mergedSubmissionCount: 1 }])
  expect(crm.listContacts(a)).toMatchObject([{ tenantId: a, id: blocked.inquiry.contactId, inquiryCount: 1 }])
  expect(crm.listContacts(b)).toMatchObject([{ tenantId: b, id: allowed.inquiry.contactId, inquiryCount: 1 }])
  expect(receipts(a)).toEqual([])
  expect(attempts(b)).toMatchObject([{ type: 'fulfilled', value: { sandbox: true, deduplicated: false } }])
  expect(receipts(b)).toMatchObject([{ tenantId: b, to: buyer, sandbox: true }])
})
