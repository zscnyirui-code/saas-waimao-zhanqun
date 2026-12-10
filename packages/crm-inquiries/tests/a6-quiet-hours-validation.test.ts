import { createAdapterSuite } from '@platform/adapters'
import { describe, expect, it, vi } from 'vitest'
import { createCrmInquiriesService, createNotificationsAndCrmProHub, type MemberNotificationPreference } from '../src/index.ts'

const prefs = { tenantId: 'demo', userId: 'member', locale: 'en', timeZone: 'UTC', preferredChannels: ['EMAIL'] } as const
const input = { tenantId: prefs.tenantId, recipientUserId: prefs.userId, recipientEmail: 'owner@example.test', eventCode: 'WALLET_BALANCE_LOW' } as const

type Hours = Pick<MemberNotificationPreference, 'dndStartHourLocal' | 'dndEndHourLocal'>

function fixture() {
  const { mail } = createAdapterSuite({ profile: 'local' })
  const unused = (): never => {
    throw new Error('unexpected wallet or facts access')
  }
  const deps = { mail, now: () => new Date('2026-12-10T23:30:00Z'), audit: { record: async () => {} }, walletForTenant: unused, factsForTenant: unused }
  const sender = vi.fn(async () => ({ ok: true }))
  const hub = createNotificationsAndCrmProHub({ ...deps, crm: createCrmInquiriesService(deps), channelSender: sender })
  return { hub, sender }
}

describe('A6-04 设置免打扰时段', () => {
  it.each<Hours>([
    { dndStartHourLocal: 22 },
    { dndEndHourLocal: 8 },
    { dndStartHourLocal: 3, dndEndHourLocal: 3 },
    { dndStartHourLocal: -1, dndEndHourLocal: 5 },
    { dndStartHourLocal: 0, dndEndHourLocal: 24 },
    { dndStartHourLocal: 21.5, dndEndHourLocal: 7 },
    { dndStartHourLocal: 0, dndEndHourLocal: Number.NaN },
  ])('非法时段 %j 返回稳定错误，原时段保持有效', async (hours) => {
    const { hub, sender } = fixture()
    hub.setMemberNotificationPreference({ ...prefs, dndStartHourLocal: 23, dndEndHourLocal: 0 })
    expect(() => hub.setMemberNotificationPreference({ ...prefs, ...hours })).toThrow(expect.objectContaining({ code: 'invalid_input' }))
    expect((await hub.dispatchNotification(input)).status).toBe('DEFERRED_DND')
    expect(sender).not.toHaveBeenCalled()
  })

  it('可接受日间时段，两个边界均省略才清除免打扰', async () => {
    const { hub, sender } = fixture()
    hub.setMemberNotificationPreference({ ...prefs, dndStartHourLocal: 0, dndEndHourLocal: 23 })
    expect((await hub.dispatchNotification(input)).status).toBe('DELIVERED')
    hub.setMemberNotificationPreference({ ...prefs, dndStartHourLocal: 23, dndEndHourLocal: 0 })
    expect((await hub.dispatchNotification(input)).status).toBe('DEFERRED_DND')
    hub.setMemberNotificationPreference(prefs)
    expect((await hub.dispatchNotification(input)).status).toBe('DELIVERED')
    expect(sender).toHaveBeenCalledTimes(2)
  })
})
