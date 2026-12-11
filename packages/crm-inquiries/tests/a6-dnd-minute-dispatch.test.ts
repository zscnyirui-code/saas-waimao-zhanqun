import { createAdapterSuite } from '@platform/adapters'
import { describe, expect, it, vi } from 'vitest'
import { createCrmInquiriesService, createNotificationsAndCrmProHub, type NotificationEventCode } from '../src/index.ts'

type Window = {
  readonly quietStartMinute?: number | null
  readonly quietEndMinute?: number | null
  readonly dndStartHourLocal?: number
  readonly dndEndHourLocal?: number
}

function setup(timeZone = 'UTC') {
  let at = '2026-01-06T14:30:00Z'
  const tenantId = 'synthetic-a6'
  const userId = 'member'
  const recipientEmail = 'member@example.test'
  const { mail } = createAdapterSuite({ profile: 'local' })
  const unused = (): never => {
    throw new Error('unexpected wallet or fact lookup')
  }
  const deps = { mail, now: () => new Date(at), audit: { async record() {} }, walletForTenant: unused, factsForTenant: unused }
  const sender = vi.fn(async () => ({ ok: true }))
  const hub = createNotificationsAndCrmProHub({ ...deps, crm: createCrmInquiriesService(deps), channelSender: sender })
  return {
    sender,
    setTime(value: string) {
      at = value
    },
    set(window: Window) {
      hub.setMemberNotificationPreference({ tenantId, userId, timeZone, locale: 'en', preferredChannels: ['EMAIL'], ...window })
    },
    dispatch(eventCode: NotificationEventCode = 'WALLET_BALANCE_LOW', coalesceWindowMs?: number) {
      return hub.dispatchNotification({ tenantId, recipientUserId: userId, recipientEmail, eventCode, coalesceWindowMs })
    },
    flush: () => hub.flushCoalescedNotifications(tenantId, userId, recipientEmail),
  }
}

describe('A6 minute-based quiet hours in actual notification dispatch', () => {
  it('uses member-local minutes, with inclusive start and exclusive end in UTC+05:45', async () => {
    const f = setup('Asia/Kathmandu')
    f.set({ quietStartMinute: 9 * 60 + 15, quietEndMinute: 9 * 60 + 37 })
    for (const [at, expected] of [
      ['2026-01-06T03:29:59Z', 'DELIVERED'],
      ['2026-01-06T03:30:00Z', 'DEFERRED_DND'],
      ['2026-01-06T03:51:59Z', 'DEFERRED_DND'],
      ['2026-01-06T03:52:00Z', 'DELIVERED'],
    ] as const) {
      f.setTime(at)
      expect((await f.dispatch()).status).toBe(expected)
    }
    expect(f.sender).toHaveBeenCalledTimes(2)
  })

  it('rechecks the same overnight interval when flushing; queued items are retained and drained once', async () => {
    const f = setup()
    f.set({ quietStartMinute: 23 * 60 + 52, quietEndMinute: 7 })
    f.setTime('2026-01-06T23:51:59Z')
    expect((await f.dispatch('WALLET_BALANCE_LOW', 5000)).status).toBe('BATCH_QUEUED')
    expect((await f.dispatch('WALLET_BALANCE_LOW', 5000)).status).toBe('BATCH_QUEUED')
    for (const at of ['2026-01-06T23:52:00Z', '2026-01-07T00:00:00Z', '2026-01-07T00:06:59Z']) {
      f.setTime(at)
      expect(await f.flush()).toEqual({ flushedBatches: 0, mergedCount: 0 })
    }
    expect(f.sender).not.toHaveBeenCalled()
    f.setTime('2026-01-07T00:07:00Z')
    expect(await f.flush()).toEqual({ flushedBatches: 1, mergedCount: 2 })
    expect(await f.flush()).toEqual({ flushedBatches: 0, mergedCount: 0 })
    expect(f.sender).toHaveBeenCalledTimes(1)
  })

  it('bypasses quiet minutes for security events, but not ordinary notifications', async () => {
    const f = setup()
    f.set({ quietStartMinute: 14 * 60 + 29, quietEndMinute: 14 * 60 + 31 })
    expect(await f.dispatch()).toMatchObject({ status: 'DEFERRED_DND', bypassedDndForSecurity: false })
    expect(await f.dispatch('SECURITY_NEW_DEVICE_LOGIN')).toMatchObject({ status: 'DELIVERED', bypassedDndForSecurity: true, deliveredChannel: 'EMAIL' })
    expect(f.sender).toHaveBeenCalledTimes(1)
  })

  it('legacy hours can replace minutes and vice versa; an absent or null minute pair can disable quiet hours', async () => {
    const f = setup()
    const hours = { dndStartHourLocal: 14, dndEndHourLocal: 15 }
    const minutes = { quietStartMinute: 871, quietEndMinute: 875 }
    f.set(hours)
    expect((await f.dispatch()).status).toBe('DEFERRED_DND')
    f.set(minutes)
    expect((await f.dispatch()).status).toBe('DELIVERED') // 14:30 is before 14:31
    f.setTime('2026-01-06T14:31:00Z')
    expect((await f.dispatch()).status).toBe('DEFERRED_DND')
    f.set({ quietStartMinute: null, quietEndMinute: null })
    expect((await f.dispatch()).status).toBe('DELIVERED')
    f.set(minutes)
    f.set(hours)
    f.setTime('2026-01-06T14:50:00Z')
    expect((await f.dispatch()).status).toBe('DEFERRED_DND')
    f.set({})
    expect((await f.dispatch()).status).toBe('DELIVERED')
  })

  it.each([
    ['start only', { quietStartMinute: 1 }],
    ['end only', { quietEndMinute: 1 }],
    ['single null', { quietStartMinute: null }],
    ['null and integer', { quietStartMinute: null, quietEndMinute: 7 }],
    ['equal', { quietStartMinute: 25, quietEndMinute: 25 }],
    ['negative', { quietStartMinute: -1, quietEndMinute: 5 }],
    ['one day', { quietStartMinute: 10, quietEndMinute: 1440 }],
    ['fraction', { quietStartMinute: 7.5, quietEndMinute: 8 }],
    ['mixed units', { quietStartMinute: 0, quietEndMinute: 1, dndStartHourLocal: 3, dndEndHourLocal: 4 }],
  ] as const)('rejects %s without overwriting the prior quiet window', async (_label, invalid) => {
    const f = setup()
    f.set({ dndStartHourLocal: 14, dndEndHourLocal: 15 })
    expect(() => f.set(invalid)).toThrow(expect.objectContaining({ code: 'invalid_input' }))
    expect((await f.dispatch()).status).toBe('DEFERRED_DND')
    expect(f.sender).not.toHaveBeenCalled()
  })

  it('accepts both extremes (23:59 and 00:00) as a single-minute window', async () => {
    const f = setup()
    f.set({ quietStartMinute: 1439, quietEndMinute: 0 })
    f.setTime('2026-01-06T23:59:45Z')
    expect((await f.dispatch()).status).toBe('DEFERRED_DND')
    f.setTime('2026-01-07T00:00:00Z')
    expect((await f.dispatch()).status).toBe('DELIVERED')
  })
})
