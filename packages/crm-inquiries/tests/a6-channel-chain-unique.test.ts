import { createAdapterSuite } from '@platform/adapters'
import { describe, expect, it } from 'vitest'
import { createCrmInquiriesService, createNotificationsAndCrmProHub, type NotificationChannelKind } from '../src/index.ts'

const recipient = { tenantId: 'demo', recipientUserId: 'member', recipientEmail: 'member@example.test' }
const notification = { ...recipient, eventCode: 'WALLET_BALANCE_LOW' as const }

function harness(choices: NotificationChannelKind[], succeeds: (channel: NotificationChannelKind) => boolean) {
  const attempts: NotificationChannelKind[] = []
  const unused = (): never => {
    throw new Error('unexpected dependency')
  }
  const deps = { mail: createAdapterSuite({ profile: 'local' }).mail, audit: { record: unused }, walletForTenant: unused, factsForTenant: unused }
  const hub = createNotificationsAndCrmProHub({
    ...deps,
    crm: createCrmInquiriesService(deps),
    channelSender: async (channel) => {
      attempts.push(channel)
      return { ok: succeeds(channel) }
    },
  })
  hub.setMemberNotificationPreference({
    tenantId: recipient.tenantId,
    userId: recipient.recipientUserId,
    timeZone: 'UTC',
    locale: 'en',
    preferredChannels: choices,
  })
  return { hub, attempts }
}

describe('A6-06: one attempt per distinct channel in one dispatch', () => {
  it('tries failed channels only once, retaining first-choice order before email fallback', async () => {
    const { hub, attempts } = harness(['TELEGRAM', 'WEB_PUSH', 'TELEGRAM', 'WEB_PUSH'], (channel) => channel === 'EMAIL')
    expect(await hub.dispatchNotification(notification)).toMatchObject({ status: 'FALLBACK_DELIVERED', deliveredChannel: 'EMAIL' })
    expect(attempts).toEqual(['TELEGRAM', 'WEB_PUSH', 'EMAIL'])
  })

  it('starts fresh for the next event rather than suppressing a previously failed channel', async () => {
    let pushAvailable = false
    const { hub, attempts } = harness(['WEB_PUSH', 'WEB_PUSH', 'EMAIL'], (channel) => channel === 'EMAIL' || (channel === 'WEB_PUSH' && pushAvailable))
    const first = await hub.dispatchNotification(notification)
    pushAvailable = true
    const second = await hub.dispatchNotification(notification)
    expect(first.deliveredChannel).toBe('EMAIL')
    expect(second).toMatchObject({ status: 'DELIVERED', deliveredChannel: 'WEB_PUSH' })
    expect(attempts).toEqual(['WEB_PUSH', 'EMAIL', 'WEB_PUSH'])
  })

  it('applies the same channel order when a queued digest is flushed', async () => {
    const { hub, attempts } = harness(['WEB_PUSH', 'WEB_PUSH'], (channel) => channel === 'EMAIL')
    await hub.dispatchNotification({ ...notification, coalesceWindowMs: 60_000 })
    await hub.dispatchNotification({ ...notification, coalesceWindowMs: 60_000 })
    expect(attempts).toEqual([])
    const merged = await hub.flushCoalescedNotifications(recipient.tenantId, recipient.recipientUserId, recipient.recipientEmail)
    expect(merged).toEqual({ flushedBatches: 1, mergedCount: 2 })
    expect(attempts).toEqual(['WEB_PUSH', 'EMAIL'])
  })

  it('does not enable an external channel for a repeated in-app-only choice', async () => {
    const { hub, attempts } = harness(['IN_APP', 'IN_APP'], () => false)
    const delivered = await hub.dispatchNotification(notification)
    expect(delivered.deliveredChannel).toBe('IN_APP')
    expect(attempts).toEqual(['IN_APP'])
    expect(hub.listInAppInbox(recipient.tenantId, recipient.recipientUserId)).toHaveLength(1)
  })
})
