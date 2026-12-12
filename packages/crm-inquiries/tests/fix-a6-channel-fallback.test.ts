// A6-06 / A6-10 独立验收：合成租户、离线通道；不触发真实发送或扣款。
import { createAdapterSuite } from '@platform/adapters'
import { AppError, type FactReader, type WalletGate } from '@platform/core'
import { describe, expect, it, vi } from 'vitest'
import { createCrmInquiriesService, createNotificationsAndCrmProHub, type NotificationChannelKind, type NotificationsAndCrmProDeps } from '../src/index.ts'

const tenantId = 'fixture-tenant'
const userId = 'fixture-member'
const dispatchInput = { tenantId, recipientUserId: userId, recipientEmail: 'owner@example.test', eventCode: 'DOMAIN_SSL_ISSUE' as const }

function harness(options: {
  channels: NotificationChannelKind[]
  channelSender?: NotificationsAndCrmProDeps['channelSender']
  failMail?: boolean
  charge?: WalletGate['charge']
}) {
  const signingSecret = ['independent', 'fixture', 'offline', 'channel-fallback'].join('-')
  const { mail } = createAdapterSuite({ profile: 'local', signingSecret })
  if (options.failMail) vi.spyOn(mail, 'sendMail').mockRejectedValue(new Error('transport offline'))
  const factsForTenant = (): FactReader => ({ getMany: async () => new Map(), confirmedFor: async () => [] })
  const walletForTenant = (): WalletGate => ({
    available: async () => ({ availableMicros: 10_000_000, currency: 'USD' }),
    charge: options.charge ?? (async () => {}),
    hold: async ({ estimateMicrosUsd }) => ({ holdId: 'test-hold', amountMicros: estimateMicrosUsd, currency: 'USD' }),
    release: async () => {},
    settle: async () => {},
  })
  const deps = { mail, factsForTenant, walletForTenant, audit: { record: async () => {} }, now: () => new Date('2026-12-07T12:00:00Z') }
  const hub = createNotificationsAndCrmProHub({
    ...deps,
    crm: createCrmInquiriesService(deps),
    signingSecret,
    ...(options.channelSender ? { channelSender: options.channelSender } : {}),
  })
  hub.setMemberNotificationPreference({
    tenantId, userId, timeZone: 'UTC', locale: 'en', preferredChannels: options.channels, whatsappPaidOptIn: true,
  })
  return hub
}

describe('A6-06 渠道拒绝与副作用边界', () => {
  it('首选推送暂时不可用时只发一封备用邮件', async () => {
    const attempts: NotificationChannelKind[] = []
    const hub = harness({
      channels: ['WEB_PUSH', 'EMAIL'],
      channelSender: async (channel) => {
        attempts.push(channel)
        if (channel === 'WEB_PUSH') throw new Error('transport offline')
        return { ok: true }
      },
    })
    const result = await hub.dispatchNotification(dispatchInput)
    expect(result).toMatchObject({ status: 'FALLBACK_DELIVERED', deliveredChannel: 'EMAIL', walletChargedMicros: 0 })
    expect(attempts).toEqual(['WEB_PUSH', 'EMAIL'])
    expect(hub.listInAppInbox(tenantId, userId)).toEqual([])
  })

  it('没有自定义发送器时，内置邮件出错仍投递到本租户本人站内信', async () => {
    const hub = harness({ channels: ['EMAIL', 'IN_APP'], failMail: true })
    const result = await hub.dispatchNotification(dispatchInput)
    expect(result).toMatchObject({ status: 'FALLBACK_DELIVERED', deliveredChannel: 'IN_APP' })
    expect(hub.listInAppInbox(tenantId, userId).map((entry) => entry.eventId)).toEqual([result.eventId])
    expect(hub.listInAppInbox('other-tenant', userId)).toEqual([])
    expect(hub.listInAppInbox(tenantId, 'other-member')).toEqual([])
  })

  it('渠道明确拒绝授权时不尝试其他通道', async () => {
    const denied = new AppError('forbidden', 'policy denied')
    const send = vi.fn(async () => { throw denied })
    const hub = harness({ channels: ['WEB_PUSH', 'EMAIL'], channelSender: send })
    await expect(hub.dispatchNotification(dispatchInput)).rejects.toBe(denied)
    expect(send).toHaveBeenCalledTimes(1)
    expect(hub.listInAppInbox(tenantId, userId)).toEqual([])
  })

  it('付费通道已经投递，记账失败时不重复投递', async () => {
    const failure = new Error('ledger unavailable')
    const charge = vi.fn(async () => { throw failure })
    const attempts: NotificationChannelKind[] = []
    const hub = harness({ channels: ['WHATSAPP_TEMPLATE', 'EMAIL'], charge, channelSender: async (channel) => {
      attempts.push(channel)
      return { ok: true }
    } })
    await expect(hub.dispatchNotification(dispatchInput)).rejects.toBe(failure)
    expect(attempts).toEqual(['WHATSAPP_TEMPLATE'])
    expect(charge).toHaveBeenCalledTimes(1)
    expect(hub.listInAppInbox(tenantId, userId)).toEqual([])
  })
})
