// D2-INQUIRY-LAST-ACTIVITY-RETENTION (R-056 × D2-07 × D2-11):
// 本地 CRM 以同会话新键非重放买家补充顺延默认 12 个月保留期；不改收件时间、10 分钟合并窗口与 2 小时首响 SLA；
// 幂等重放、商户读取/摘要与内部协作备注均不续期。
import { createAdapterSuite } from '@platform/adapters'
import type { TenantContext } from '@platform/core'
import { describe, expect, it, vi } from 'vitest'
import { createCrmInquiriesService, createNotificationsAndCrmProHub } from '../src/index.ts'

const TENANT_ID = 'tenant-last-activity-crm'

const OWNER_CTX: TenantContext = {
  tenantId: TENANT_ID,
  userId: 'owner-1',
  membershipId: 'mem-owner-1',
  role: 'OWNER',
  grants: [],
  trustLevel: 'T1',
  locale: 'en',
  timeZone: 'UTC',
  requestId: 'req-last-activity',
  ip: null,
  country: 'DE',
}

describe('D2-INQUIRY-LAST-ACTIVITY-RETENTION 合并询盘按买家最后一次有效补充计算保留期', () => {
  it('同会话新键非重放补充顺延默认 12 个月；不改收件时间、10 分钟合并窗口与 2 小时首响；重放、读取与内部备注不续期', async () => {
    const { mail } = createAdapterSuite({ profile: 'local' })
    vi.spyOn(mail, 'sendMail').mockResolvedValue({ sandbox: true, messageId: 'sandbox-msg', deduplicated: false })

    const t0 = Date.parse('2027-05-10T23:56:00.000Z')
    const t1 = Date.parse('2027-05-11T00:04:00.000Z') // +8 min（跨 UTC 日，仍在首笔 10 分钟合并窗口内）
    let now = t0

    const offline = vi.fn((): never => {
      throw new Error('No wallet charge, external channel, or fact read in retention test')
    })

    const crm = createCrmInquiriesService({
      mail,
      now: () => new Date(now),
      audit: { record: async () => {} },
      factsForTenant: offline,
      walletForTenant: () => ({
        available: async () => ({ availableMicros: 0, currency: 'USD' }),
        charge: offline,
        hold: offline,
        release: offline,
        settle: offline,
      }),
    })

    const hub = createNotificationsAndCrmProHub({
      crm,
      mail,
      now: () => new Date(now),
      audit: { record: async () => {} },
      factsForTenant: offline,
      walletForTenant: offline,
      channelSender: offline,
      outboundWebhookSender: offline,
      resolveWebhookHostIps: offline,
    })

    // T0: 买家甲与买家乙各提交首笔普通询盘
    const firstAlpha = await crm.submitInquiry({
      tenantId: TENANT_ID,
      idempotencyKey: 'alpha-initial',
      entryKind: 'CONTACT_FORM',
      buyerName: 'Alpha Buyer',
      buyerEmail: 'alpha@buyer.example.test',
      message: 'Please quote 200 industrial floodlights.',
      turnstileVerified: true,
      hasValidMxRecord: true,
      sourceIpForRateLimit: '198.51.100.11',
      resolvedCountryCode: 'DE',
    })
    const firstBeta = await crm.submitInquiry({
      tenantId: TENANT_ID,
      idempotencyKey: 'beta-initial',
      entryKind: 'CONTACT_FORM',
      buyerName: 'Beta Buyer',
      buyerEmail: 'beta@buyer.example.test',
      message: 'Please quote 150 street luminaires.',
      turnstileVerified: true,
      hasValidMxRecord: true,
      sourceIpForRateLimit: '198.51.100.12',
      resolvedCountryCode: 'DE',
    })
    expect(firstAlpha.deduplicated).toBe(false)
    expect(firstBeta.deduplicated).toBe(false)

    // T1 (+8 min): 买家甲换新幂等键追加需求 -> 归并入同会话，但 createdAtIso 与 firstRespondedAtIso 不变
    now = t1
    const followUpAlpha = await crm.submitInquiry({
      tenantId: TENANT_ID,
      idempotencyKey: 'alpha-followup',
      entryKind: 'CONTACT_FORM',
      buyerName: 'Alpha Buyer',
      buyerEmail: 'alpha@buyer.example.test',
      message: 'Also confirm IP66 packaging and FOB Hamburg delivery time.',
      turnstileVerified: true,
      hasValidMxRecord: true,
      sourceIpForRateLimit: '198.51.100.11',
      resolvedCountryCode: 'DE',
    })
    expect(followUpAlpha.deduplicated).toBe(false)
    expect(followUpAlpha.inquiry.id).toBe(firstAlpha.inquiry.id)
    expect(followUpAlpha.inquiry.mergedSubmissionCount).toBe(2)
    expect(followUpAlpha.inquiry.createdAtIso).toBe('2027-05-10T23:56:00.000Z')
    expect(followUpAlpha.inquiry.firstRespondedAtIso).toBeNull()

    // 2 小时首响 SLA 仍从首笔 createdAtIso (T0) 起算，绝不被 T1 推迟 8 分钟
    now = t0 + 120 * 60_000 - 1
    expect(crm.findOverdueUnrespondedInquiries(TENANT_ID)).toEqual([])
    now = t0 + 120 * 60_000
    expect(crm.findOverdueUnrespondedInquiries(TENANT_ID).map((row) => row.id)).toEqual([firstAlpha.inquiry.id, firstBeta.inquiry.id])

    // 半年后执行幂等重放、收件箱读取、AI 摘要读取与添加内部协作备注：均不得顺延保留期
    now = Date.parse('2027-11-15T12:00:00.000Z')
    const replayBeta = await crm.submitInquiry({
      tenantId: TENANT_ID,
      idempotencyKey: 'beta-initial',
      entryKind: 'CONTACT_FORM',
      buyerName: 'Beta Buyer',
      buyerEmail: 'beta@buyer.example.test',
      message: 'Please quote 150 street luminaires.',
      turnstileVerified: true,
      hasValidMxRecord: true,
      sourceIpForRateLimit: '198.51.100.12',
      resolvedCountryCode: 'DE',
    })
    expect(replayBeta.deduplicated).toBe(true)
    expect(replayBeta.inquiry.id).toBe(firstBeta.inquiry.id)

    const replayAlphaFollowUp = await crm.submitInquiry({
      tenantId: TENANT_ID,
      idempotencyKey: 'alpha-followup',
      entryKind: 'CONTACT_FORM',
      buyerName: 'Alpha Buyer',
      buyerEmail: 'alpha@buyer.example.test',
      message: 'Also confirm IP66 packaging and FOB Hamburg delivery time.',
      turnstileVerified: true,
      hasValidMxRecord: true,
      sourceIpForRateLimit: '198.51.100.11',
      resolvedCountryCode: 'DE',
    })
    expect(replayAlphaFollowUp.deduplicated).toBe(true)

    expect(crm.listMerchantInquiries(OWNER_CTX)).toHaveLength(2)
    hub.summarizeAndDetectInquiryLanguage(OWNER_CTX, firstAlpha.inquiry.id)
    hub.summarizeAndDetectInquiryLanguage(OWNER_CTX, firstBeta.inquiry.id)
    await hub.addInquiryInternalNote(OWNER_CTX, {
      inquiryId: firstAlpha.inquiry.id,
      body: 'Internal check @sales-1 prepare Hamburg freight table',
    })
    await hub.addInquiryInternalNote(OWNER_CTX, {
      inquiryId: firstBeta.inquiry.id,
      body: 'Internal check waiting for updated photometric file',
    })

    // 次年 T0 满 12 个月：仅单次往来的乙到期，合并补充过的甲必须仍在收件箱中
    const dueT0 = Date.parse('2028-05-10T23:56:00.000Z')
    const dueT1 = Date.parse('2028-05-11T00:04:00.000Z')

    now = dueT0 - 1
    expect(crm.purgeExpiredInquiries(TENANT_ID)).toEqual({ deletedSpam: 0, deletedExpiredNormal: 0 })
    expect(crm.listMerchantInquiries(OWNER_CTX).map((r) => r.id)).toEqual([firstAlpha.inquiry.id, firstBeta.inquiry.id])

    now = dueT0
    expect(crm.purgeExpiredInquiries(TENANT_ID)).toEqual({ deletedSpam: 0, deletedExpiredNormal: 1 })
    expect(crm.listMerchantInquiries(OWNER_CTX).map((r) => r.id)).toEqual([firstAlpha.inquiry.id])

    // 次年 T1 满 12 个月前 1ms 仍保留甲，到点清理甲（绝不被半年后的重放/读取/内部备注续期到 11 月）
    now = dueT1 - 1
    expect(crm.purgeExpiredInquiries(TENANT_ID)).toEqual({ deletedSpam: 0, deletedExpiredNormal: 0 })
    expect(crm.listMerchantInquiries(OWNER_CTX).map((r) => r.id)).toEqual([firstAlpha.inquiry.id])

    now = dueT1
    expect(crm.purgeExpiredInquiries(TENANT_ID)).toEqual({ deletedSpam: 0, deletedExpiredNormal: 1 })
    expect(crm.listMerchantInquiries(OWNER_CTX)).toEqual([])
    expect(offline).not.toHaveBeenCalled()
  })

  it('10 分钟短时合并窗口仍锚定首笔 createdAtIso，不被中间补充无限滑动顺延', async () => {
    const { mail } = createAdapterSuite({ profile: 'local' })
    vi.spyOn(mail, 'sendMail').mockResolvedValue({ sandbox: true, messageId: 'sandbox-msg', deduplicated: false })

    const t0 = Date.parse('2027-05-10T23:56:00.000Z')
    let now = t0
    const crm = createCrmInquiriesService({
      mail,
      now: () => new Date(now),
      audit: { record: async () => {} },
      factsForTenant: () => {
        throw new Error('No fact read')
      },
      walletForTenant: () => ({
        available: async () => ({ availableMicros: 0, currency: 'USD' }),
        charge: async () => {
          throw new Error('No charge')
        },
        hold: async () => {
          throw new Error('No hold')
        },
        release: async () => {},
        settle: async () => {},
      }),
    })

    const s1 = await crm.submitInquiry({
      tenantId: TENANT_ID,
      idempotencyKey: 'win-1',
      entryKind: 'CONTACT_FORM',
      buyerName: 'Window Buyer',
      buyerEmail: 'window@buyer.example.test',
      message: 'First message at T0.',
      turnstileVerified: true,
      hasValidMxRecord: true,
      sourceIpForRateLimit: '198.51.100.21',
      resolvedCountryCode: 'DE',
    })

    // T0 + 8 min 合并进首笔会话
    now = t0 + 8 * 60_000
    const s2 = await crm.submitInquiry({
      tenantId: TENANT_ID,
      idempotencyKey: 'win-2',
      entryKind: 'CONTACT_FORM',
      buyerName: 'Window Buyer',
      buyerEmail: 'window@buyer.example.test',
      message: 'Second message at T0 + 8m.',
      turnstileVerified: true,
      hasValidMxRecord: true,
      sourceIpForRateLimit: '198.51.100.21',
      resolvedCountryCode: 'DE',
    })
    expect(s2.inquiry.id).toBe(s1.inquiry.id)

    // T0 + 10 min + 1 ms（距 T2 仅 2 分钟，但已超出首笔 10 分钟窗口）必须新建独立会话
    now = t0 + 10 * 60_000 + 1
    const s3 = await crm.submitInquiry({
      tenantId: TENANT_ID,
      idempotencyKey: 'win-3',
      entryKind: 'CONTACT_FORM',
      buyerName: 'Window Buyer',
      buyerEmail: 'window@buyer.example.test',
      message: 'Third message outside initial 10m window.',
      turnstileVerified: true,
      hasValidMxRecord: true,
      sourceIpForRateLimit: '198.51.100.21',
      resolvedCountryCode: 'DE',
    })
    expect(s3.inquiry.id).not.toBe(s1.inquiry.id)
    expect(s3.inquiry.mergedSubmissionCount).toBe(1)
  })
})
