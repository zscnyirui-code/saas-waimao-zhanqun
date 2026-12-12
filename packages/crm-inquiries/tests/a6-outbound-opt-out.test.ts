import { createAdapterSuite } from '@platform/adapters'
import { describe, expect, it, vi } from 'vitest'
import { createCrmInquiriesService, createNotificationsAndCrmProHub, type NotificationChannelKind } from '../src/index.ts'

const input = { tenantId: 'demo', recipientUserId: 'member', recipientEmail: 'owner@example.test', eventCode: 'WALLET_BALANCE_LOW' } as const

function setup(accept: (channel: NotificationChannelKind) => boolean = () => true) {
  const { mail } = createAdapterSuite({ profile: 'local' })
  const unused = (): never => {
    throw new Error('unexpected billing or fact lookup')
  }
  const deps = { mail, audit: { record: async () => {} }, walletForTenant: unused, factsForTenant: unused }
  const channelSender = vi.fn(async (channel: NotificationChannelKind) => ({ ok: accept(channel) }))
  const hub = createNotificationsAndCrmProHub({ ...deps, crm: createCrmInquiriesService(deps), channelSender })
  const prefer = (preferredChannels: readonly NotificationChannelKind[]) =>
    hub.setMemberNotificationPreference({
      tenantId: input.tenantId,
      userId: input.recipientUserId,
      locale: 'en',
      timeZone: 'UTC',
      preferredChannels,
    })
  const attempts = () => channelSender.mock.calls.map(([channel]) => channel)
  return { hub, prefer, attempts }
}

describe('A6-04 explicit outbound opt-out', () => {
  it('distinguishes an empty selection from unset defaults and keeps one in-app item', async () => {
    const { hub, prefer, attempts } = setup()
    prefer([])
    const result = await hub.dispatchNotification(input)
    expect(result.deliveredChannel).toBe('IN_APP')
    expect(attempts()).toEqual(['IN_APP'])
    expect(hub.listInAppInbox(input.tenantId, input.recipientUserId).map((item) => item.eventId)).toEqual([result.eventId])
    const peer = await hub.dispatchNotification({ ...input, recipientUserId: 'peer' })
    expect(peer.deliveredChannel).toBe('EMAIL')
  })

  it('does not fall back to email if the in-app-only adapter declines', async () => {
    const { hub, prefer, attempts } = setup((channel) => channel !== 'IN_APP')
    prefer(['IN_APP'])
    const result = await hub.dispatchNotification(input)
    expect(result.deliveredChannel).toBe('IN_APP')
    expect(attempts()).toEqual(['IN_APP'])
    expect(hub.listInAppInbox(input.tenantId, input.recipientUserId)).toHaveLength(1)
  })

  it('uses the current opt-out when a previously queued digest is flushed', async () => {
    const { hub, prefer, attempts } = setup()
    prefer(['EMAIL'])
    expect((await hub.dispatchNotification({ ...input, coalesceWindowMs: 5000 })).status).toBe('BATCH_QUEUED')
    prefer([])
    expect(await hub.flushCoalescedNotifications(input.tenantId, input.recipientUserId, input.recipientEmail)).toEqual({ flushedBatches: 1, mergedCount: 1 })
    expect(attempts()).toEqual(['IN_APP'])
    expect(hub.listInAppInbox(input.tenantId, input.recipientUserId)).toHaveLength(1)
  })

  it('preserves the email fallback after an enabled outbound push fails', async () => {
    const { hub, prefer, attempts } = setup((channel) => channel !== 'WEB_PUSH')
    prefer(['WEB_PUSH'])
    expect((await hub.dispatchNotification(input)).deliveredChannel).toBe('EMAIL')
    expect(attempts()).toEqual(['WEB_PUSH', 'EMAIL'])
  })
})
