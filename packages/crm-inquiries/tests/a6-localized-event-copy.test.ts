import { createAdapterSuite } from '@platform/adapters'
import type { AdminLocale } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createCrmInquiriesService, createNotificationsAndCrmProHub, type NotificationChannelKind, STANDARD_NOTIFICATION_EVENTS } from '../src/index.ts'

function makeHub() {
  const mail = createAdapterSuite({ profile: 'local' }).mail
  const unused = (): never => {
    throw new Error('unexpected dependency')
  }
  const deps = { mail, audit: { record: unused }, walletForTenant: unused, factsForTenant: unused }
  const delivered: { title: string; summary: string; eventCode: string }[] = []
  const hub = createNotificationsAndCrmProHub({
    ...deps,
    crm: createCrmInquiriesService(deps),
    channelSender: async (_channel, _to, payload) => {
      delivered.push(JSON.parse(payload))
      return { ok: true }
    },
  })
  const prefer = (tenantId: string, locale: AdminLocale, channel: NotificationChannelKind = 'WEB_PUSH') =>
    hub.setMemberNotificationPreference({ tenantId, userId: 'member', locale, timeZone: 'UTC', preferredChannels: [channel] })
  return { hub, delivered, prefer }
}

const recipient = { tenantId: 'first', recipientUserId: 'member', recipientEmail: 'merchant@example.test' }

describe('A6-07: member-language event copy', () => {
  it('uses the recipient locale, a redacted event-specific title, and the same copy in the inbox', async () => {
    const { hub, delivered, prefer } = makeHub()
    prefer('first', 'zh-CN', 'IN_APP')
    prefer('second', 'en')
    const details = {
      ...recipient,
      eventCode: 'INQUIRY_NEW_RECEIVED' as const,
      rawSubjectName: 'LED panels\r\ncontact@example.com',
      rawBuyerEmail: 'buyer@example.test',
      rawBuyerMessage: 'private note',
    }
    const chinese = await hub.dispatchNotification(details)
    const english = await hub.dispatchNotification({ ...details, tenantId: 'second' })
    expect(delivered[0]?.title).toMatch(/^新询盘：LED panels/)
    expect(delivered[1]?.title).toMatch(/^New inquiry: LED panels/)
    expect(chinese.redactedSummary).toBe(delivered[0]?.summary)
    expect(english.redactedSummary).toBe(delivered[1]?.summary)
    expect(hub.listInAppInbox('first', 'member')[0]?.summary).toBe(chinese.redactedSummary)
    expect(hub.listInAppInbox('second', 'member')).toHaveLength(0)
    expect(JSON.stringify(delivered)).not.toMatch(/contact@example|buyer@example|private note|\\r|\\n/)
  })

  it('provides distinct human-readable headings for every supported event and keeps routing codes separate', async () => {
    const { hub, delivered, prefer } = makeHub()
    for (const locale of ['zh-CN', 'en'] as const) {
      prefer('first', locale)
      const headings = new Set<string>()
      for (const eventCode of STANDARD_NOTIFICATION_EVENTS) {
        await hub.dispatchNotification({ ...recipient, eventCode })
        const entry = delivered.at(-1)
        expect(entry?.eventCode).toBe(eventCode)
        expect(entry?.title).toEqual(expect.any(String))
        expect(entry?.title).not.toContain(eventCode)
        expect(entry?.title).toMatch(locale === 'zh-CN' ? /\p{Script=Han}/u : /[a-z]/)
        if (entry) headings.add(entry.title)
      }
      expect(headings.size).toBe(STANDARD_NOTIFICATION_EVENTS.length)
    }
  })

  it('uses the platform default without a preference and the member’s latest language when rendering a digest', async () => {
    const { hub, delivered, prefer } = makeHub()
    await hub.dispatchNotification({ ...recipient, eventCode: 'WALLET_BALANCE_LOW' })
    expect(delivered[0]?.title).toBe('钱包余额不足')
    prefer('first', 'en')
    const grouped = { ...recipient, eventCode: 'QUOTE_BUYER_VIEWED' as const, coalesceWindowMs: 60_000 }
    await hub.dispatchNotification({ ...grouped, rawSubjectName: 'private digest detail' })
    await hub.dispatchNotification(grouped)
    prefer('first', 'zh-CN')
    await hub.flushCoalescedNotifications('first', 'member', recipient.recipientEmail)
    expect(delivered).toHaveLength(2)
    expect(delivered[1]?.title).toContain('2')
    expect(delivered[1]?.title).toContain('报价')
    expect(delivered[1]?.summary).not.toContain('private digest detail')
  })
})
