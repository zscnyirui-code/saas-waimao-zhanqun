import { createAdapterSuite } from '@platform/adapters'
import { expect, it } from 'vitest'
import { createCrmInquiriesService, createNotificationsAndCrmProHub, type NotificationChannelKind } from '../src/index.ts'

it('A6-06: two digest windows in one flush each get one attempt per channel and one inbox fallback', async () => {
  let now = Date.parse('2026-12-01T12:00:00Z')
  const attempts: NotificationChannelKind[] = []
  const unused = (): never => {
    throw new Error('unexpected dependency')
  }
  const deps = {
    mail: createAdapterSuite({ profile: 'local' }).mail,
    audit: { record: unused },
    walletForTenant: unused,
    factsForTenant: unused,
    now: () => new Date(now),
  }
  const hub = createNotificationsAndCrmProHub({
    ...deps,
    crm: createCrmInquiriesService(deps),
    channelSender: async (channel) => {
      attempts.push(channel)
      return { ok: false }
    },
  })
  const tenantId = 'test-tenant'
  const userId = 'test-member'
  const email = 'member@example.test'
  hub.setMemberNotificationPreference({
    tenantId,
    userId,
    locale: 'en',
    timeZone: 'UTC',
    preferredChannels: ['WEB_PUSH', 'EMAIL', 'WEB_PUSH', 'EMAIL'],
  })

  const event = { tenantId, recipientUserId: userId, recipientEmail: email, eventCode: 'SITE_PUBLISH_COMPLETED' as const, coalesceWindowMs: 60_000 }
  await hub.dispatchNotification(event)
  now += event.coalesceWindowMs
  await hub.dispatchNotification(event)
  expect(attempts).toEqual([])
  expect(await hub.flushCoalescedNotifications(tenantId, userId, email)).toEqual({ flushedBatches: 2, mergedCount: 2 })
  expect(attempts).toEqual(['WEB_PUSH', 'EMAIL', 'IN_APP', 'WEB_PUSH', 'EMAIL', 'IN_APP'])
  const inbox = hub.listInAppInbox(tenantId, userId)
  expect(inbox).toHaveLength(2)
  expect(new Set(inbox.map((entry) => entry.eventId)).size).toBe(2)
})
