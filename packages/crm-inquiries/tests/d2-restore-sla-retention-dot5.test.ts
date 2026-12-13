// D2-03/05/09/11：只用商户公开操作改变分类，不改收件箱或清理器的内部状态。
import { createAdapterSuite } from '@platform/adapters'
import type { TenantContext } from '@platform/core'
import { expect, it, vi } from 'vitest'
import { createCrmInquiriesService } from '../src/index.ts'

const tenantId = 'merchant-restore'
const owner: TenantContext = {
  tenantId,
  userId: 'owner',
  membershipId: 'owner-member',
  role: 'OWNER',
  grants: [],
  trustLevel: 'T1',
  locale: 'en',
  timeZone: 'UTC',
  requestId: 'review-inquiry',
  ip: null,
  country: 'MY',
}

it('捞回误标询盘不重置两小时首响、不重复回执；清理按恢复后的分类与原始接收时间计算', async () => {
  const { mail } = createAdapterSuite({ profile: 'local' })
  expect(mail.impl).toBe('sandbox')
  await mail.provisionTenant(tenantId, 'provision-restore')
  const send = vi.spyOn(mail, 'sendMail')
  const received = Date.parse('2027-03-01T08:00:00Z')
  let now = received
  const unexpected = (): never => {
    throw new Error('This workflow must not mutate the wallet or read facts')
  }
  const crm = createCrmInquiriesService({
    mail,
    now: () => new Date(now),
    audit: { record: async () => {} },
    factsForTenant: unexpected,
    walletForTenant: () => ({
      available: async () => ({ availableMicros: 0, currency: 'USD' }),
      charge: unexpected,
      hold: unexpected,
      release: unexpected,
      settle: unexpected,
    }),
  })
  const submit = async (key: string) => {
    const { inquiry } = await crm.submitInquiry({
      tenantId,
      idempotencyKey: key,
      entryKind: 'QUOTE_FORM',
      buyerName: key,
      buyerEmail: key + '@lighting.example.test',
      message: 'Please quote 100 outdoor lights.',
      turnstileVerified: true,
      hasValidMxRecord: true,
      sourceIpForRateLimit: '192.0.2.15',
      resolvedCountryCode: 'MY',
    })
    expect(inquiry).toMatchObject({ status: 'NEW', createdAtIso: new Date(received).toISOString(), firstRespondedAtIso: null })
    return inquiry
  }
  const inbox = (includeSpam = false) => crm.listMerchantInquiries(owner, { includeSpam })
  const overdue = () => crm.findOverdueUnrespondedInquiries(tenantId)
  const receipts = () =>
    mail
      .listInboxForTenant(tenantId)
      .map((entry) => entry.to)
      .sort()
  const buyer = await submit('alex')
  const control = await submit('sam')
  expect(receipts()).toEqual([buyer.buyerEmail, control.buyerEmail])
  expect(inbox()).toHaveLength(2)

  for (const item of [buyer, control]) await crm.transitionInquiryStatus(owner, item.id, 'SPAM')
  expect(inbox()).toEqual([])
  expect(inbox(true)).toHaveLength(2)

  now = received + 90 * 60_000
  await crm.transitionInquiryStatus(owner, buyer.id, 'NEW')
  expect(inbox()).toEqual([buyer])
  now = received + 120 * 60_000 - 1
  expect(overdue()).toEqual([])
  now += 1
  expect(overdue()).toEqual([buyer])
  now += 60_000
  const handled = await crm.transitionInquiryStatus(owner, buyer.id, 'IN_PROGRESS')
  expect(handled).toMatchObject({ id: buyer.id, firstRespondedAtIso: new Date(now).toISOString() })
  expect(overdue()).toEqual([])

  const purge = () => crm.purgeExpiredInquiries(tenantId)
  const unchanged = { deletedSpam: 0, deletedExpiredNormal: 0 }
  now = received + 30 * 86_400_000 - 1
  expect(purge()).toEqual(unchanged)
  expect(inbox(true)).toHaveLength(2)
  now += 1
  expect(purge()).toEqual({ deletedSpam: 1, deletedExpiredNormal: 0 })
  expect(inbox(true)).toEqual([handled])

  // 跨过闰日：默认十二个月不能按 365 天或从捞回时间重新起算。
  now = Date.parse('2028-03-01T08:00:00Z') - 1
  expect(purge()).toEqual(unchanged)
  expect(inbox()).toEqual([handled])
  now += 1
  expect(purge()).toEqual({ deletedSpam: 0, deletedExpiredNormal: 1 })
  expect(inbox(true)).toEqual([])
  expect(purge()).toEqual(unchanged)
  expect(send).toHaveBeenCalledTimes(2)
  expect(receipts()).toEqual([buyer.buyerEmail, control.buyerEmail])
})
