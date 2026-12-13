// A6-04 / #241: member-local quiet minutes and distinct #241 digest windows must compose.
import { createAdapterSuite } from '@platform/adapters'
import { AppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createCrmInquiriesService, createNotificationsAndCrmProHub } from '../src/index.ts'

const target = { tenantId: 's2-digest', recipientUserId: 'fixture-editor', recipientEmail: 'editor@example.test' }
const local = (time: string, tomorrow = false) => new Date('2026-01-' + (tomorrow ? '13' : '12') + 'T' + time + '+05:30')
const none = { flushedBatches: 0, mergedCount: 0 }
const pair = { flushedBatches: 1, mergedCount: 2 }

function fixture(behavior: 'quiet-after-first' | 'reject-second') {
  let at = local('22:38:00')
  const attempts: { eventId: string; title: string; sentAt: string }[] = []
  const rejected = new AppError('precondition_failed', 'synthetic digest rejection')
  const unexpected = (): never => {
    throw new Error('no audit, wallet or fact calls expected')
  }
  const deps = {
    mail: createAdapterSuite({ profile: 'local' }).mail,
    audit: { record: unexpected },
    walletForTenant: unexpected,
    factsForTenant: unexpected,
    now: () => new Date(at),
  }
  const hub = createNotificationsAndCrmProHub({
    ...deps,
    crm: createCrmInquiriesService(deps),
    channelSender: async (channel, recipient, payload) => {
      const { eventId, title } = JSON.parse(payload) as { eventId: string; title: string }
      attempts.push({ eventId, title, sentAt: at.toISOString() })
      if (channel !== 'EMAIL' || recipient !== target.recipientEmail) throw new AppError('invalid_input', 'unexpected synthetic route')
      if (attempts.length === 1 && behavior === 'quiet-after-first') at = local('22:45:00')
      // A hard application failure, not an unavailable transport (which legitimately falls back).
      if (attempts.length === 2 && behavior === 'reject-second') throw rejected
      return { ok: true }
    },
  })
  const minutes = { quietStartMinute: 22 * 60 + 45, quietEndMinute: 7 * 60 + 15 }
  hub.setMemberNotificationPreference({
    tenantId: target.tenantId,
    userId: target.recipientUserId,
    locale: 'en',
    timeZone: 'Asia/Kolkata',
    preferredChannels: ['EMAIL'],
    ...minutes,
  })
  return {
    attempts,
    rejected,
    set(time: Date) {
      at = time
    },
    queueTwoWindows: async () => {
      // First event anchors a 5-minute window. The third event at the precise boundary starts a new one.
      for (const localTime of ['22:38:00', '22:42:59.999', '22:43:00', '22:43:00.001']) {
        at = local(localTime)
        const result = await hub.dispatchNotification({ ...target, eventCode: 'QUOTE_BUYER_VIEWED', coalesceWindowMs: 300_000 })
        expect(result.status).toBe('BATCH_QUEUED')
      }
      expect(attempts).toEqual([])
    },
    flush: () => hub.flushCoalescedNotifications(target.tenantId, target.recipientUserId, target.recipientEmail),
  }
}

async function throughQuietHours(f: ReturnType<typeof fixture>, n: number) {
  for (const time of [local('22:45:00'), local('00:00:00', true), local('07:14:59.999', true)]) {
    f.set(time)
    expect(await f.flush()).toEqual(none)
    expect(f.attempts).toHaveLength(n)
  }
  f.set(local('07:15:00', true))
  expect(await f.flush()).toEqual(pair)
  expect(await f.flush()).toEqual(none)
  expect(f.attempts).toHaveLength(n + 1)
  expect(f.attempts.at(-1)?.sentAt).toBe('2026-01-13T01:45:00.000Z')
}

describe('A6 recipient-local 22:45–07:15 across digest windows', () => {
  it('quiet starts while the first pair is sending: wait through local midnight and release only the second pair at 07:15', async () => {
    const f = fixture('quiet-after-first')
    await f.queueTwoWindows()
    f.set(local('22:44:59.999'))
    expect(await f.flush()).toEqual(pair)
    expect(f.attempts.map((a) => a.sentAt)).toEqual(['2026-01-12T17:14:59.999Z'])
    await throughQuietHours(f, 1)
    expect(f.attempts.map((a) => a.title)).toEqual(['Buyer viewed your quote (2 notifications)', 'Buyer viewed your quote (2 notifications)'])
    expect(new Set(f.attempts.map((a) => a.eventId)).size).toBe(2)
  })

  it('before quiet, manual flush delivers even the still-open second window and retries only its failed digest', async () => {
    const f = fixture('reject-second')
    await f.queueTwoWindows()
    f.set(local('22:43:01'))
    await expect(f.flush()).rejects.toBe(f.rejected)
    expect(f.attempts).toHaveLength(2)
    f.set(local('22:44:59.999'))
    expect(await f.flush()).toEqual(pair)
    expect(await f.flush()).toEqual(none)
    expect(f.attempts).toHaveLength(3)
    const ids = f.attempts.map((a) => a.eventId)
    expect(ids[0]).not.toBe(ids[1])
    expect(ids[1]).toBeTruthy()
    expect(ids[2]).toBe(ids[1])
  })

  it('a failed second window cannot retry in quiet; after quiet the original digest ID is reused without replaying the first', async () => {
    const f = fixture('reject-second')
    await f.queueTwoWindows()
    f.set(local('22:44:59.999'))
    await expect(f.flush()).rejects.toBe(f.rejected)
    expect(f.attempts).toHaveLength(2)
    const [delivered, failed] = f.attempts
    expect(delivered?.title).toBe('Buyer viewed your quote (2 notifications)')
    expect(failed?.title).toBe(delivered?.title)
    expect(failed?.eventId).toBeTruthy()
    expect(failed?.eventId).not.toBe(delivered?.eventId)
    await throughQuietHours(f, 2)
    expect(f.attempts[2]?.eventId).toBe(failed?.eventId)
    expect(f.attempts[2]?.title).toBe(failed?.title)
  })
})
