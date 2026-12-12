import { createAdapterSuite } from '@platform/adapters'
import { describe, expect, it } from 'vitest'
import { createCrmInquiriesService, createNotificationsAndCrmProHub } from '../src/index.ts'

const tenantId = 'notification-demo'
const recipientUserId = 'sandbox-member'
const recipientEmail = 'member@example.test'
const firstAt = Date.parse('2026-12-10T21:54:00.000Z')
const minute = 60_000
const windowMs = 5 * minute

function harness() {
  let nowMs = firstAt
  let onFirstSend: (() => void | Promise<void>) | undefined
  const titles: string[] = []
  const unused = (): never => {
    throw new Error('unexpected dependency')
  }
  const deps = {
    mail: createAdapterSuite({ profile: 'local' }).mail,
    audit: { record: unused },
    walletForTenant: unused,
    factsForTenant: unused,
    now: () => new Date(nowMs),
  }
  const hub = createNotificationsAndCrmProHub({
    ...deps,
    crm: createCrmInquiriesService(deps),
    channelSender: async (_channel, _recipient, payload) => {
      const { title } = JSON.parse(payload) as { title: string }
      titles.push(title)
      if (titles.length === 1) await onFirstSend?.()
      return { ok: true }
    },
  })
  hub.setMemberNotificationPreference({
    tenantId,
    userId: recipientUserId,
    locale: 'en',
    timeZone: 'UTC',
    preferredChannels: ['EMAIL'],
    dndStartHourLocal: 22,
    dndEndHourLocal: 8,
  })
  return {
    titles,
    setClock: (iso: string) => {
      nowMs = Date.parse(iso)
    },
    duringFirstSend: (fn: () => void | Promise<void>) => {
      onFirstSend = fn
    },
    queueAt: async (offsetMs: number) => {
      nowMs = firstAt + offsetMs
      const result = await hub.dispatchNotification({
        tenantId,
        recipientUserId,
        recipientEmail,
        eventCode: 'QUOTE_BUYER_VIEWED',
        coalesceWindowMs: windowMs,
      })
      expect(result.status).toBe('BATCH_QUEUED')
    },
    flush: () => hub.flushCoalescedNotifications(tenantId, recipientUserId, recipientEmail),
  }
}

function signal() {
  let fire: () => void = () => {}
  const ready = new Promise<void>((resolve) => {
    fire = resolve
  })
  return { ready, fire }
}

const single = 'Buyer viewed your quote (1 notification)'
const pair = 'Buyer viewed your quote (2 notifications)'

// Only the established package entry points are exercised; the transport never sends a real notification.
describe('A6: coalesced notification windows', () => {
  it('uses a half-open window anchored on the first event rather than a sliding cutoff', async () => {
    const f = harness()
    for (const offset of [0, windowMs - 1, windowMs, windowMs + 1]) await f.queueAt(offset)
    expect(f.titles).toEqual([])

    expect(await f.flush()).toEqual({ flushedBatches: 2, mergedCount: 4 })
    expect(f.titles).toEqual([pair, pair])
    expect(await f.flush()).toEqual({ flushedBatches: 0, mergedCount: 0 })
  })

  it('still lets an explicit flush deliver an open window immediately', async () => {
    const f = harness()
    await f.queueAt(0)
    expect(await f.flush()).toEqual({ flushedBatches: 1, mergedCount: 1 })
    await f.queueAt(1)
    expect(await f.flush()).toEqual({ flushedBatches: 1, mergedCount: 1 })
    expect(f.titles).toEqual([single, single])
  })

  it('rechecks quiet hours between windows of the same event type and preserves the unsent window', async () => {
    const f = harness()
    await f.queueAt(0)
    await f.queueAt(windowMs)
    f.duringFirstSend(() => f.setClock('2026-12-10T22:00:00.000Z'))
    expect(await f.flush()).toEqual({ flushedBatches: 1, mergedCount: 1 })
    expect(await f.flush()).toEqual({ flushedBatches: 0, mergedCount: 0 })
    expect(f.titles).toEqual([single])

    f.setClock('2026-12-11T08:00:00.000Z')
    expect(await f.flush()).toEqual({ flushedBatches: 1, mergedCount: 1 })
    expect(await f.flush()).toEqual({ flushedBatches: 0, mergedCount: 0 })
    expect(f.titles).toEqual([single, single])
  })

  it('does not lose or duplicate an event queued while an explicit flush sends another', async () => {
    const f = harness()
    const started = signal()
    const release = signal()
    f.duringFirstSend(async () => {
      started.fire()
      await release.ready
    })
    await f.queueAt(0)
    const firstFlush = f.flush()
    await started.ready
    await f.queueAt(1)
    const overlappingFlush = f.flush()
    release.fire()
    const results = await Promise.all([firstFlush, overlappingFlush])
    results.push(await f.flush())
    expect(results.reduce((total, item) => total + item.mergedCount, 0)).toBe(2)
    expect(f.titles).toEqual([single, single])
    expect(await f.flush()).toEqual({ flushedBatches: 0, mergedCount: 0 })
  })
})
