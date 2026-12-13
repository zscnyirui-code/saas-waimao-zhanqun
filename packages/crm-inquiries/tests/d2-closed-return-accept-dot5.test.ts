// D1-06/08, D2-03/04/07, D4-01: service regression, not a live mailbox or a database test.
import { createAdapterSuite } from '@platform/adapters'
import type { TenantContext } from '@platform/core'
import { expect, it, vi } from 'vitest'
import { createCrmInquiriesService } from '../src/index.ts'

const tenantId = 'return-buyer'
const buyerEmail = 'buyer@lighting.example.test'
const original = 'Could you quote the warehouse fixtures?'
const repeat = 'I have a new project for outdoor lighting.'
const detail = 'Please include the IP rating as well.'

function member(userId: string, role: 'OWNER' | 'SALES'): TenantContext {
  return {
    tenantId,
    userId,
    role,
    membershipId: 'membership-' + userId,
    grants: [],
    trustLevel: 'T1',
    locale: 'en',
    timeZone: 'UTC',
    requestId: 'request-' + userId,
    ip: null,
    country: 'MY',
  }
}

it.each(['WON', 'LOST'] as const)('keeps a %s inquiry intact when the buyer returns inside the merge window', async (outcome) => {
  const { mail } = createAdapterSuite({ profile: 'local' })
  expect(mail.impl).toBe('sandbox')
  await mail.provisionTenant(tenantId, 'provision-return-buyer')
  const send = vi.spyOn(mail, 'sendMail')
  let time = Date.parse('2026-12-13T08:00:00Z')
  const unexpected = (): never => {
    throw new Error('Unexpected wallet mutation or fact lookup')
  }
  const crm = createCrmInquiriesService({
    mail,
    now: () => new Date(time),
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
  const owner = member('owner', 'OWNER')
  const first = member('first', 'SALES')
  const second = member('second', 'SALES')
  crm.setAssignmentPolicy(tenantId, { mode: 'ROUND_ROBIN', salesMemberIds: [first.userId, second.userId] })
  const submit = (idempotencyKey: string, message: string) =>
    crm.submitInquiry({
      tenantId,
      idempotencyKey,
      entryKind: 'QUOTE_FORM',
      buyerName: 'Buyer',
      buyerEmail,
      message,
      turnstileVerified: true,
      hasValidMxRecord: true,
      sourceIpForRateLimit: '192.0.2.97',
      resolvedCountryCode: 'SE',
    })
  const inbox = (sales: TenantContext) => crm.listMerchantInquiries(sales, { salesOwnOnly: true })

  const { inquiry: initial } = await submit('first-request', original)
  expect(initial).toMatchObject({ status: 'NEW', assignedToUserId: first.userId, mergedSubmissionCount: 1 })
  await crm.transitionInquiryStatus(owner, initial.id, 'IN_PROGRESS')
  const closed = await crm.transitionInquiryStatus(owner, initial.id, outcome)
  expect(closed).toMatchObject({ id: initial.id, status: outcome, message: original })

  time += 30_000
  const { inquiry: next, deduplicated } = await submit('second-request', repeat)
  expect(deduplicated).toBe(false)
  expect(next.id).not.toBe(initial.id)
  expect(next).toMatchObject({
    contactId: initial.contactId,
    status: 'NEW',
    assignedToUserId: second.userId,
    message: repeat,
    mergedSubmissionCount: 1,
  })
  expect(send).toHaveBeenCalledTimes(2)
  expect(await submit('first-request', original)).toMatchObject({ deduplicated: true, inquiry: { id: initial.id } })
  expect(send).toHaveBeenCalledTimes(2)

  time += 15_000
  const appended = await submit('follow-up', detail)
  expect(appended).toMatchObject({ deduplicated: false, inquiry: { id: next.id, mergedSubmissionCount: 2 } })
  expect(await submit('follow-up', detail)).toMatchObject({ deduplicated: true, inquiry: { id: next.id, mergedSubmissionCount: 2 } })

  expect(inbox(first)).toEqual([closed])
  const active = inbox(second)
  expect(active).toMatchObject([{ id: next.id, contactId: initial.contactId, status: 'NEW', assignedToUserId: second.userId, mergedSubmissionCount: 2 }])
  expect(active[0]?.message).not.toContain(original)
  expect(active[0]?.message.split(repeat)).toHaveLength(2)
  expect(active[0]?.message.split(detail)).toHaveLength(2)
  expect(crm.listMerchantInquiries(owner)).toHaveLength(2)
  expect(crm.listContacts(tenantId)).toMatchObject([{ id: initial.contactId, email: buyerEmail, inquiryCount: 2 }])
  expect(send).toHaveBeenCalledTimes(3)
  expect(mail.listInboxForTenant(tenantId).filter((entry) => entry.to === buyerEmail)).toHaveLength(3)
})
