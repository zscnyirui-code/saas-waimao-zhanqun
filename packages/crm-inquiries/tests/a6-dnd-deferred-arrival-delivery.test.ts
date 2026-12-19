import { createAdapterSuite } from '@platform/adapters'
import { describe, expect, it, vi } from 'vitest'
import { createCrmInquiriesService, createNotificationsAndCrmProHub } from '../src/index.ts'

const tenantId = 'synthetic-dnd-merchant'
const recipientUserId = 'synthetic-dnd-owner'
const recipientEmail = 'owner@dnd-fixture.invalid'
const beforeQuiet = '2026-01-06T13:59:50.000Z' // Shanghai 21:59:50.
const duringQuiet = '2026-01-06T14:01:00.000Z'
const lastQuietSecond = '2026-01-06T23:59:59.000Z'
const quietEnds = '2026-01-07T00:00:00.000Z'

function fixture(at: string) {
  let current = at
  const { mail } = createAdapterSuite({ profile: 'local' })
  const unused = (): never => { throw new Error('Unexpected wallet or facts access') }
  const deps = {
    mail, now: () => new Date(current), audit: { async record() {} },
    walletForTenant: unused, factsForTenant: unused,
  }
  const channelSender = vi.fn(async (_channel: string, _recipient: string, _payload: string) => ({ ok: true }))
  const hub = createNotificationsAndCrmProHub({ ...deps, crm: createCrmInquiriesService(deps), channelSender })
  hub.setMemberNotificationPreference({
    tenantId, userId: recipientUserId, locale: 'en', timeZone: 'Asia/Shanghai', preferredChannels: ['EMAIL'],
    dndStartHourLocal: 22, dndEndHourLocal: 8,
  })
  return {
    sender: channelSender,
    shift: (time: string) => { current = time },
    receive: () => hub.dispatchNotification({
      tenantId, recipientUserId, recipientEmail, eventCode: 'INQUIRY_NEW_RECEIVED', coalesceWindowMs: 5000,
    }),
    flush: () => hub.flushCoalescedNotifications(tenantId, recipientUserId, recipientEmail),
  }
}

describe('A6-04: an accepted, deferred inquiry digest does not disappear during quiet hours', () => {
  it('retains a new inquiry arriving during quiet hours and sends it once at the end', async () => {
    const f = fixture(duringQuiet)
    const received = await f.receive()
    expect(received.status).toMatch(/^(DEFERRED_DND|BATCH_QUEUED)$/)
    expect(received.deliveredChannel).toBeNull()
    expect(f.sender).not.toHaveBeenCalled()

    f.shift(lastQuietSecond)
    expect(await f.flush()).toEqual({ flushedBatches: 0, mergedCount: 0 })
    expect(f.sender).not.toHaveBeenCalled()

    f.shift(quietEnds)
    expect(await f.flush()).toEqual({ flushedBatches: 1, mergedCount: 1 })
    expect(f.sender).toHaveBeenCalledExactlyOnceWith('EMAIL', recipientEmail, expect.any(String))
    expect(await f.flush()).toEqual({ flushedBatches: 0, mergedCount: 0 })
    expect(f.sender).toHaveBeenCalledTimes(1)
  })

  it('control: an inquiry already queued before quiet hours uses the same working flush path', async () => {
    const f = fixture(beforeQuiet)
    expect((await f.receive()).status).toBe('BATCH_QUEUED')
    f.shift(lastQuietSecond)
    expect(await f.flush()).toEqual({ flushedBatches: 0, mergedCount: 0 })
    expect(f.sender).not.toHaveBeenCalled()
    f.shift(quietEnds)
    expect(await f.flush()).toEqual({ flushedBatches: 1, mergedCount: 1 })
    expect(f.sender).toHaveBeenCalledExactlyOnceWith('EMAIL', recipientEmail, expect.any(String))
  })
})
