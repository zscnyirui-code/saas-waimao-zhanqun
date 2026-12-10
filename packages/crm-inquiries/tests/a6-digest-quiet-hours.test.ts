import { createAdapterSuite } from '@platform/adapters'
import { describe, expect, it, vi } from 'vitest'
import { createCrmInquiriesService, createNotificationsAndCrmProHub, type NotificationEventCode } from '../src/index.ts'

const userId = 'member'
const email = 'owner@example.test'
const beforeQuiet = '2026-01-06T13:59:59Z' // Shanghai 21:59:59
const starts = '2026-01-06T14:00:00Z'
const ends = '2026-01-07T00:00:00Z'

function fixture() {
  let at = beforeQuiet
  const now = () => new Date(at)
  const { mail } = createAdapterSuite({ profile: 'local' })
  const unused = (): never => {
    throw new Error('unexpected wallet or facts access')
  }
  const deps = { mail, now, audit: { record: async () => {} }, walletForTenant: unused, factsForTenant: unused }
  const sender = vi.fn(async () => ({ ok: true }))
  const hub = createNotificationsAndCrmProHub({ ...deps, crm: createCrmInquiriesService(deps), channelSender: sender })
  const quiet = (tenantId: string, timeZone: string) =>
    hub.setMemberNotificationPreference({ tenantId, userId, locale: 'en', timeZone, preferredChannels: ['EMAIL'], dndStartHourLocal: 22, dndEndHourLocal: 8 })
  const queue = (tenantId: string, eventCode: NotificationEventCode = 'WALLET_BALANCE_LOW') =>
    hub.dispatchNotification({ tenantId, recipientUserId: userId, recipientEmail: email, eventCode, coalesceWindowMs: 5000 })
  const flush = (tenantId: string) => hub.flushCoalescedNotifications(tenantId, userId, email)
  return {
    sender,
    quiet,
    queue,
    flush,
    setTime: (value: string) => {
      at = value
    },
  }
}

describe('A6-04 合并通知在实际发送时尊重个人免打扰', () => {
  it('本地跨午夜时段开始时不投递，结束时将原队列恰好发送一次', async () => {
    const f = fixture()
    f.quiet('alpha', 'Asia/Shanghai')
    expect((await f.queue('alpha')).status).toBe('BATCH_QUEUED')
    expect((await f.queue('alpha')).status).toBe('BATCH_QUEUED')
    f.setTime(starts)
    expect(await f.flush('alpha')).toEqual({ flushedBatches: 0, mergedCount: 0 })
    f.setTime('2026-01-06T23:59:59Z')
    expect(await f.flush('alpha')).toEqual({ flushedBatches: 0, mergedCount: 0 })
    expect(f.sender).not.toHaveBeenCalled()
    f.setTime(ends)
    expect(await f.flush('alpha')).toEqual({ flushedBatches: 1, mergedCount: 2 })
    expect(await f.flush('alpha')).toEqual({ flushedBatches: 0, mergedCount: 0 })
    expect(f.sender).toHaveBeenCalledTimes(1)
  })

  it('队列接纳后修改时区仅影响这个租户的当前成员', async () => {
    const f = fixture()
    for (const tenant of ['alpha', 'beta']) {
      f.quiet(tenant, 'UTC')
      await f.queue(tenant)
    }
    f.setTime(starts)
    f.quiet('alpha', 'Asia/Shanghai')
    expect(await f.flush('alpha')).toEqual({ flushedBatches: 0, mergedCount: 0 })
    expect(await f.flush('beta')).toEqual({ flushedBatches: 1, mergedCount: 1 })
    f.quiet('alpha', 'UTC')
    expect(await f.flush('alpha')).toEqual({ flushedBatches: 1, mergedCount: 1 })
  })

  it('两批之间进入免打扰，仅清掉已实际投递的第一批', async () => {
    const f = fixture()
    f.quiet('alpha', 'Asia/Shanghai')
    await f.queue('alpha', 'WALLET_BALANCE_LOW')
    await f.queue('alpha', 'INQUIRY_NEW_RECEIVED')
    f.sender.mockImplementationOnce(async () => {
      f.setTime(starts)
      return { ok: true }
    })
    expect(await f.flush('alpha')).toEqual({ flushedBatches: 1, mergedCount: 1 })
    expect(f.sender).toHaveBeenCalledTimes(1)
    f.setTime(ends)
    expect(await f.flush('alpha')).toEqual({ flushedBatches: 1, mergedCount: 1 })
    expect(f.sender).toHaveBeenCalledTimes(2)
  })
})
