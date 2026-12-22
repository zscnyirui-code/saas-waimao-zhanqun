import { createAdapterSuite } from '@platform/adapters'
import { AppError, type FactReader, type FactRecord, type WalletGate } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { type CrmInquiriesDeps, createCrmInquiriesService, createNotificationsAndCrmProHub, type InquirySubmissionInput } from '../src/index.ts'

function createEmptyFactReader(): FactReader {
  return {
    getMany: async () => new Map<string, FactRecord>(),
    confirmedFor: async () => [],
  }
}

function createWalletMock(initialBalanceMicros: number) {
  let balance = initialBalanceMicros
  const charges: Array<{ taskKey: string; costMicrosUsd: number; idempotencyKey: string }> = []
  const chargedKeys = new Set<string>()

  const wallet: WalletGate = {
    hold: async (input) => ({
      holdId: `hold-${input.idempotencyKey}`,
      amountMicros: input.estimateMicrosUsd,
      currency: 'USD',
    }),
    settle: async () => undefined,
    release: async () => undefined,
    available: async () => ({ availableMicros: balance, currency: 'USD' }),
    charge: async (input) => {
      if (chargedKeys.has(input.idempotencyKey)) {
        return
      }
      if (balance < input.costMicrosUsd) {
        throw new AppError('insufficient_balance', 'insufficient balance')
      }
      chargedKeys.add(input.idempotencyKey)
      balance -= input.costMicrosUsd
      charges.push({
        taskKey: input.taskKey,
        costMicrosUsd: input.costMicrosUsd,
        idempotencyKey: input.idempotencyKey,
      })
    },
  }

  return {
    wallet,
    charges,
    getBalance: () => balance,
  }
}

function buildInquiry(overrides: Partial<InquirySubmissionInput> = {}): InquirySubmissionInput {
  return {
    tenantId: 'tenant-r',
    idempotencyKey: 'inq-1',
    entryKind: 'QUOTE_FORM',
    buyerName: 'Buyer One',
    buyerEmail: 'buyer@acme.test',
    message: 'Need quote for 500 LED panels FOB',
    turnstileVerified: true,
    hasValidMxRecord: true,
    sourceIpForRateLimit: '203.0.113.10',
    resolvedCountryCode: 'DE',
    ...overrides,
  }
}

describe('A6-D1-MERCHANT-NOTIFICATION-RECEIPT: delivery confirmation and billing semantics', () => {
  it('charges wallet only after paid push delivery is confirmed and replays idempotently without double charge', async () => {
    const walletMock = createWalletMock(10_000)
    const notifyAttempts: Array<'PAID_PUSH' | 'EMAIL_FREE'> = []
    const crm = createCrmInquiriesService({
      mail: createAdapterSuite({ profile: 'local' }).mail,
      audit: { record: async () => undefined },
      walletForTenant: () => walletMock.wallet,
      factsForTenant: () => createEmptyFactReader(),
      merchantNotifier: async ({ channel }) => {
        notifyAttempts.push(channel)
        return { ok: true }
      },
    })

    const first = await crm.submitInquiry(buildInquiry({ idempotencyKey: 'idem-ok-1' }))
    expect(first.merchantNotified).toBe(true)
    expect(first.notificationChannel).toBe('PAID_PUSH')
    expect(first.notificationReceipt).toEqual({
      deliveryStatus: 'DELIVERED',
      channel: 'PAID_PUSH',
      billingMode: 'METERED_PAID',
      chargedMicros: 1_000,
      attemptFailed: false,
    })
    expect(notifyAttempts).toEqual(['PAID_PUSH'])
    expect(walletMock.charges).toHaveLength(1)
    expect(walletMock.getBalance()).toBe(9_000)

    // 幂等重放不重复投递、不重复扣费，回执保持一致
    const replay = await crm.submitInquiry(buildInquiry({ idempotencyKey: 'idem-ok-1' }))
    expect(replay.deduplicated).toBe(true)
    expect(replay.notificationReceipt).toEqual(first.notificationReceipt)
    expect(notifyAttempts).toEqual(['PAID_PUSH'])
    expect(walletMock.charges).toHaveLength(1)
  })

  it('does not charge wallet when paid push fails and degrades cleanly to free email fallback', async () => {
    const walletMock = createWalletMock(10_000)
    const crm = createCrmInquiriesService({
      mail: createAdapterSuite({ profile: 'local' }).mail,
      audit: { record: async () => undefined },
      walletForTenant: () => walletMock.wallet,
      factsForTenant: () => createEmptyFactReader(),
      merchantNotifier: async ({ channel }) => {
        if (channel === 'PAID_PUSH') return { ok: false }
        return { ok: true }
      },
    })

    const res = await crm.submitInquiry(buildInquiry({ idempotencyKey: 'idem-fallback-1' }))
    expect(res.merchantNotified).toBe(true)
    expect(res.notificationChannel).toBe('EMAIL_FREE')
    expect(res.notificationReceipt).toEqual({
      deliveryStatus: 'DEGRADED_FALLBACK',
      channel: 'EMAIL_FREE',
      billingMode: 'FREE_INCLUDED',
      chargedMicros: 0,
      attemptFailed: true,
    })
    expect(walletMock.charges).toHaveLength(0)
    expect(walletMock.getBalance()).toBe(10_000)
  })

  it('reports FAILED with zero charge when both paid push and free email fail', async () => {
    const walletMock = createWalletMock(10_000)
    const crm = createCrmInquiriesService({
      mail: createAdapterSuite({ profile: 'local' }).mail,
      audit: { record: async () => undefined },
      walletForTenant: () => walletMock.wallet,
      factsForTenant: () => createEmptyFactReader(),
      merchantNotifier: async ({ channel }) => {
        if (channel === 'PAID_PUSH') {
          throw new AppError('external_unavailable', 'push gateway down')
        }
        return { ok: false }
      },
    })

    const res = await crm.submitInquiry(buildInquiry({ idempotencyKey: 'idem-fail-1' }))
    expect(res.merchantNotified).toBe(false)
    expect(res.notificationChannel).toBe('NONE')
    expect(res.notificationReceipt).toEqual({
      deliveryStatus: 'FAILED',
      channel: 'NONE',
      billingMode: 'NONE',
      chargedMicros: 0,
      attemptFailed: true,
    })
    expect(walletMock.charges).toHaveLength(0)
  })

  it('marks zero-balance degradation and skipped spam/probe receipts distinctly', async () => {
    const walletMock = createWalletMock(0)
    const crm = createCrmInquiriesService({
      mail: createAdapterSuite({ profile: 'local' }).mail,
      audit: { record: async () => undefined },
      walletForTenant: () => walletMock.wallet,
      factsForTenant: () => createEmptyFactReader(),
      merchantNotifier: async () => ({ ok: true }),
    })

    const zeroBalance = await crm.submitInquiry(buildInquiry({ idempotencyKey: 'idem-zero-1' }))
    expect(zeroBalance.notificationReceipt).toEqual({
      deliveryStatus: 'DEGRADED_FALLBACK',
      channel: 'EMAIL_FREE',
      billingMode: 'FREE_INCLUDED',
      chargedMicros: 0,
      attemptFailed: false,
    })

    const probe = await crm.submitInquiry(buildInquiry({ idempotencyKey: 'idem-probe-1', syntheticProbe: true }))
    expect(probe.notificationReceipt).toEqual({
      deliveryStatus: 'SKIPPED',
      channel: 'NONE',
      billingMode: 'NONE',
      chargedMicros: 0,
      attemptFailed: false,
    })
  })

  it('enforces free Telegram/Email vs receipt-confirmed paid WhatsApp template billing in hub', async () => {
    const walletMock = createWalletMock(20_000)
    let waAccept = false
    const deps: CrmInquiriesDeps = {
      mail: createAdapterSuite({ profile: 'local' }).mail,
      audit: { record: async () => undefined },
      walletForTenant: () => walletMock.wallet,
      factsForTenant: () => createEmptyFactReader(),
    }
    const hub = createNotificationsAndCrmProHub({
      ...deps,
      crm: createCrmInquiriesService(deps),
      channelSender: async (channel) => {
        if (channel === 'WHATSAPP_TEMPLATE') return { ok: waAccept }
        return { ok: true }
      },
    })
    hub.setMemberNotificationPreference({
      tenantId: 'tenant-r',
      userId: 'user-r',
      locale: 'en',
      timeZone: 'UTC',
      preferredChannels: ['WHATSAPP_TEMPLATE', 'TELEGRAM', 'EMAIL'],
      whatsappPaidOptIn: true,
    })

    // WhatsApp 发送失败时不扣费，回退免费 Telegram 通道且扣费为 0
    const failedWa = await hub.dispatchNotification({
      tenantId: 'tenant-r',
      recipientUserId: 'user-r',
      recipientEmail: 'owner@acme.test',
      eventCode: 'INQUIRY_NEW_RECEIVED',
    })
    expect(failedWa.status).toBe('FALLBACK_DELIVERED')
    expect(failedWa.deliveredChannel).toBe('TELEGRAM')
    expect(failedWa.walletChargedMicros).toBe(0)
    expect(walletMock.charges).toHaveLength(0)

    // WhatsApp 投递成功回执确认后才扣 5,000 micros
    waAccept = true
    const okWa = await hub.dispatchNotification({
      tenantId: 'tenant-r',
      recipientUserId: 'user-r',
      recipientEmail: 'owner@acme.test',
      eventCode: 'INQUIRY_NEW_RECEIVED',
    })
    expect(okWa.status).toBe('DELIVERED')
    expect(okWa.deliveredChannel).toBe('WHATSAPP_TEMPLATE')
    expect(okWa.walletChargedMicros).toBe(5_000)
    expect(walletMock.charges).toHaveLength(1)
  })
})
