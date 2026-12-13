import { createAdapterSuite } from '@platform/adapters'
import { expect, it, vi } from 'vitest'
import { createCrmInquiriesService, createNotificationsAndCrmProHub, type NotificationChannelKind } from '../src/index.ts'

it('A6-04/06/07: one member, two tenants: quiet opt-out and failed push route separate pre-quiet inquiry digests exactly once', async () => {
  let instant = '2030-01-01T16:59:59Z'
  const member = 'shared-member'
  const email = 'member@example.test'
  const eventCode = 'INQUIRY_NEW_RECEIVED'
  const { mail } = createAdapterSuite({ profile: 'local' })
  const mailSpy = vi.spyOn(mail, 'sendMail').mockRejectedValue(new Error('no mail transport expected'))
  const unused = vi.fn((): never => {
    throw new Error('unexpected dependency')
  })
  const deps = { now: () => new Date(instant), mail, audit: { record: unused }, walletForTenant: unused, factsForTenant: unused }
  const attempts: { channel: NotificationChannelKind; recipient: string; tenantId: string; title: string; eventId: string; eventCode: string }[] = []
  const hub = createNotificationsAndCrmProHub({
    ...deps,
    crm: createCrmInquiriesService(deps),
    channelSender: async (channel, recipient, payload) => {
      const message = JSON.parse(payload)
      attempts.push({ channel, recipient, tenantId: message.tenantId, title: message.title, eventId: message.eventId, eventCode: message.eventCode })
      return { ok: channel !== 'WEB_PUSH' }
    },
  })
  const preference = (tenantId: string, optOut = false) =>
    hub.setMemberNotificationPreference({
      tenantId,
      userId: member,
      locale: optOut ? 'zh-CN' : 'en',
      preferredChannels: optOut ? [] : ['WEB_PUSH'],
      timeZone: tenantId === 'alpha' ? 'Asia/Kathmandu' : 'UTC',
      quietStartMinute: 22 * 60 + 45,
      quietEndMinute: 7 * 60 + 15,
    })
  const flush = (tenantId: string, userId = member) => hub.flushCoalescedNotifications(tenantId, userId, email)
  const empty = { flushedBatches: 0, mergedCount: 0 }
  preference('alpha')
  preference('beta')
  for (const tenantId of ['alpha', 'beta', 'alpha', 'beta', 'beta']) {
    const queued = await hub.dispatchNotification({ tenantId, recipientUserId: member, recipientEmail: email, eventCode, coalesceWindowMs: 30_000 })
    expect(queued.status).toBe('BATCH_QUEUED')
  }

  // 22:45 in Kathmandu, but 17:00 in beta. A different member must not drain either queue.
  instant = '2030-01-01T17:00:00Z'
  preference('alpha', true)
  expect(await flush('alpha')).toEqual(empty)
  expect(await flush('beta', 'peer')).toEqual(empty)
  expect(attempts).toEqual([])

  const beta = await Promise.all([flush('beta'), flush('beta')])
  expect(beta).toContainEqual({ flushedBatches: 1, mergedCount: 3 })
  expect(beta).toContainEqual(empty)
  expect(attempts).toHaveLength(2)
  const betaId = attempts[0]?.eventId
  expect(betaId).toBeTruthy()
  const digest = { tenantId: 'beta', title: 'New inquiry (3 notifications)', eventCode, eventId: betaId }
  expect(attempts).toEqual([
    { ...digest, channel: 'WEB_PUSH', recipient: member },
    { ...digest, channel: 'EMAIL', recipient: email },
  ])
  expect(hub.listInAppInbox('beta', member)).toEqual([])

  instant = '2030-01-02T01:29:59Z'
  expect(await flush('alpha')).toEqual(empty)
  expect(hub.listInAppInbox('alpha', member)).toEqual([])
  instant = '2030-01-02T01:30:00Z' // 07:15 in Kathmandu
  expect(await flush('alpha', 'peer')).toEqual(empty)
  expect(await flush('alpha')).toEqual({ flushedBatches: 1, mergedCount: 2 })
  expect(await flush('alpha')).toEqual(empty)
  expect(await flush('beta')).toEqual(empty)
  expect(attempts).toHaveLength(3)
  expect(attempts[2]).toMatchObject({ tenantId: 'alpha', channel: 'IN_APP', recipient: member, title: '新询盘（2 条通知）', eventCode })
  const inbox = hub.listInAppInbox('alpha', member)
  expect(inbox).toHaveLength(1)
  expect(inbox[0]).toMatchObject({ eventCode, eventId: attempts[2]?.eventId, summary: expect.stringContaining('新询盘（2 条通知）') })
  expect(inbox[0]?.eventId).toBeTruthy()
  expect(inbox[0]?.eventId).not.toBe(betaId)
  expect(hub.listInAppInbox('alpha', 'peer')).toEqual([])
  expect(hub.listInAppInbox('beta', member)).toEqual([])
  expect(mailSpy).not.toHaveBeenCalled()
  expect(unused).not.toHaveBeenCalled()
})
