import { createAdapterSuite } from '@platform/adapters'
import { describe, expect, it } from 'vitest'
import { createCrmInquiriesService, createNotificationsAndCrmProHub } from '../src/index.ts'

const tenantId = 'subject-test'
const member = { tenantId, recipientUserId: 'owner', recipientEmail: 'merchant@example.test' }

async function setup() {
  // Do not inject channelSender: the test must inspect the message handed to the real local mail adapter.
  const { mail } = createAdapterSuite({ profile: 'local' })
  await mail.provisionTenant(tenantId, 'subject-test-provision')
  const unused = (): never => {
    throw new Error('unexpected dependency')
  }
  const deps = { mail, audit: { record: unused }, walletForTenant: unused, factsForTenant: unused }
  const hub = createNotificationsAndCrmProHub({ ...deps, crm: createCrmInquiriesService(deps) })
  return { mail, hub }
}

describe('A6-07 localized notification subjects in the sandbox email envelope', () => {
  it('uses the default Chinese event title even without a preference', async () => {
    const { mail, hub } = await setup()
    const result = await hub.dispatchNotification({ ...member, eventCode: 'WALLET_BALANCE_LOW' })
    expect(result.deliveredChannel).toBe('EMAIL')
    expect(mail.listInboxForTenant(tenantId)).toHaveLength(1)
    expect(mail.listInboxForTenant(tenantId)[0]).toMatchObject({
      to: member.recipientEmail,
      subject: '钱包余额不足',
      bodyText: result.redactedSummary,
      sandbox: true,
    })
  })

  it('retains the English event heading and safe subject details when push falls back to email', async () => {
    const { mail, hub } = await setup()
    hub.setMemberNotificationPreference({ tenantId, userId: 'owner', timeZone: 'UTC', locale: 'en', preferredChannels: ['WEB_PUSH'] })
    const result = await hub.dispatchNotification({
      ...member,
      eventCode: 'INQUIRY_NEW_RECEIVED',
      rawSubjectName: 'LED panels\r\ncontact@example.test',
      rawBuyerMessage: 'internal note',
    })
    expect(result.status).toBe('FALLBACK_DELIVERED')
    expect(result.deliveredChannel).toBe('EMAIL')
    const messages = mail.listInboxForTenant(tenantId)
    expect(messages).toHaveLength(1)
    const [message] = messages
    expect(message?.subject).toMatch(/^New inquiry: LED panels/)
    expect(message?.subject).not.toMatch(/contact@example|internal note|\r|\n/)
    expect(message?.bodyText).toBe(result.redactedSummary)
  })

  it('puts the localized digest title and count, not individual subjects, on the email', async () => {
    const { mail, hub } = await setup()
    hub.setMemberNotificationPreference({ tenantId, userId: 'owner', timeZone: 'UTC', locale: 'en', preferredChannels: ['EMAIL'] })
    const item = { ...member, eventCode: 'QUOTE_BUYER_VIEWED' as const, coalesceWindowMs: 60_000 }
    await hub.dispatchNotification({ ...item, rawSubjectName: 'first subject' })
    await hub.dispatchNotification({ ...item, rawSubjectName: 'another subject' })
    expect(mail.listInboxForTenant(tenantId)).toHaveLength(0)
    const flushed = await hub.flushCoalescedNotifications(tenantId, 'owner', member.recipientEmail)
    expect(flushed).toEqual({ flushedBatches: 1, mergedCount: 2 })
    const messages = mail.listInboxForTenant(tenantId)
    expect(messages).toHaveLength(1)
    expect(messages[0]?.subject).toBe('Buyer viewed your quote (2 notifications)')
  })
})
