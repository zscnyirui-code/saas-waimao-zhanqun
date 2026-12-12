import { setImmediate as nextTurn } from 'node:timers/promises'
import { describe, expect, it, vi } from 'vitest'
import { runDispatchWithinDeadline } from '../src/dispatch-time-budget.ts'

// Unit tests of the timing seam, not a sender or a guarantee of durable side effects.
// Historical contract: 074039c / fix-m-i6-dns-b.test.ts (shared 15 s budget);
// 3d60c1c / fix-m-i6-dns-b-review.test.ts (invalid configured budgets are rejected).
const READY = { ok: true } as const
const BLOCKED: { readonly ok: false; readonly reason: string } = { ok: false, reason: 'not_ready' }
type Prepared = typeof READY | typeof BLOCKED
type Row = Readonly<Record<string, never>>
const row = (): Row => Object.freeze({})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

function manualTime() {
  let now = 731
  const timers = new Set<{ due: number; fire(): void }>()
  return {
    now: () => now,
    setTimer(fire: () => void, delayMs: number) {
      const task = { due: now + delayMs, fire }
      timers.add(task)
      return () => {
        timers.delete(task)
      }
    },
    advance(ms: number, runTimers = true) {
      now += ms
      if (!runTimers) return
      for (const task of [...timers].sort((a, b) => a.due - b.due)) {
        if (task.due <= now && timers.delete(task)) task.fire()
      }
    },
  }
}

function callbacks() {
  return {
    prepare: vi.fn(async (_row: Row, _signal: AbortSignal): Promise<Prepared> => READY),
    send: vi.fn(async (_row: Row, _prepared: typeof READY, _signal: AbortSignal) => true),
    audit: vi.fn(async (_row: Row, _blocked: typeof BLOCKED, _signal: AbortSignal) => {}),
  }
}

// Drains already-scheduled work; never waits for the application callback itself.
function watch<T>(promise: Promise<T>) {
  const seen: { values: T[]; errors: unknown[] } = { values: [], errors: [] }
  void promise.then(
    (value) => {
      seen.values.push(value)
    },
    (error) => {
      seen.errors.push(error)
    },
  )
  return seen
}

describe('dispatch time budget (opaque records and in-memory callbacks only)', () => {
  it('counts only callbacks that report delivery on time and retains the existing result shape', async () => {
    const ops = callbacks()
    ops.send.mockResolvedValueOnce(false)
    const first = row(),
      second = row()
    await expect(runDispatchWithinDeadline([first, second], ops, { clock: manualTime() })).resolves.toEqual({ delivered: 1 })
    expect(ops.prepare.mock.calls[0]?.[0]).toBe(first)
    expect(ops.prepare.mock.calls[1]?.[0]).toBe(second)
    expect(ops.send).toHaveBeenCalledTimes(2)
  })

  it('shares one deadline between records; expiry notifies cooperative work without counting its late result', async () => {
    const clock = manualTime(),
      ops = callbacks()
    const active = deferred<boolean>()
    let notified = 0
    ops.send
      .mockImplementationOnce(async () => {
        clock.advance(7)
        return true
      })
      .mockImplementationOnce(async (_r, _p, signal) => {
        signal.addEventListener(
          'abort',
          () => {
            notified++
            active.resolve(true)
          },
          { once: true },
        )
        return active.promise
      })
    const seen = watch(runDispatchWithinDeadline([row(), row(), row()], ops, { deadlineMs: 10, clock }))
    await nextTurn()
    expect(ops.send).toHaveBeenCalledTimes(2)
    clock.advance(2)
    await nextTurn()
    expect(seen.values).toEqual([])
    clock.advance(1)
    await nextTurn()
    expect(notified).toBe(1)
    expect(seen).toEqual({ values: [{ delivered: 1 }], errors: [] })
    expect(ops.prepare).toHaveBeenCalledTimes(2)
    expect(ops.send).toHaveBeenCalledTimes(2)
  })

  it('never starts sending when preparation reaches the cutoff before the timer callback runs', async () => {
    const clock = manualTime(),
      ops = callbacks()
    ops.prepare.mockImplementationOnce(async () => {
      clock.advance(5, false)
      return READY
    })
    const seen = watch(runDispatchWithinDeadline([row(), row()], ops, { deadlineMs: 5, clock }))
    await nextTurn()
    expect(ops.send).not.toHaveBeenCalled()
    expect(ops.prepare).toHaveBeenCalledTimes(1)
    clock.advance(0)
    await nextTurn()
    expect(seen).toEqual({ values: [{ delivered: 0 }], errors: [] })
  })

  it('does not count a successful completion at the cutoff even if its timer has not fired', async () => {
    const clock = manualTime(),
      ops = callbacks()
    ops.send.mockImplementationOnce(async () => {
      clock.advance(5, false)
      return true
    })
    const seen = watch(runDispatchWithinDeadline([row(), row()], ops, { deadlineMs: 5, clock }))
    await nextTurn()
    expect(ops.prepare).toHaveBeenCalledTimes(1)
    clock.advance(0)
    await nextTurn()
    expect(seen).toEqual({ values: [{ delivered: 0 }], errors: [] })
    expect(ops.send).toHaveBeenCalledTimes(1)
  })

  it('omitting the deadline gives 15,000 ms; an uncooperative preparation can reject after dispatch returns', async () => {
    const clock = manualTime(),
      ops = callbacks()
    const later = deferred<Prepared>()
    ops.prepare.mockImplementationOnce(() => later.promise)
    const seen = watch(runDispatchWithinDeadline([row(), row()], ops, { clock }))
    await nextTurn()
    clock.advance(14_999)
    await nextTurn()
    expect(seen.values).toEqual([])
    clock.advance(1)
    await nextTurn()
    expect(seen).toEqual({ values: [{ delivered: 0 }], errors: [] })
    // No catch is attached by the test. Vitest must see no unhandled rejection.
    later.reject(new Error('fixture finished late'))
    await nextTurn()
    expect(ops.prepare).toHaveBeenCalledTimes(1)
    expect(ops.send).not.toHaveBeenCalled()
    expect(seen).toEqual({ values: [{ delivered: 0 }], errors: [] })
  })

  it('late rejection from an uncooperative sending callback does not change the result or start another callback', async () => {
    const clock = manualTime(),
      ops = callbacks()
    const later = deferred<boolean>()
    ops.send.mockImplementationOnce(() => later.promise)
    const seen = watch(runDispatchWithinDeadline([row(), row()], ops, { deadlineMs: 3, clock }))
    await nextTurn()
    expect(ops.send).toHaveBeenCalledTimes(1)
    clock.advance(3)
    await nextTurn()
    expect(seen).toEqual({ values: [{ delivered: 0 }], errors: [] })
    later.reject(new Error('fixture finished late'))
    await nextTurn()
    expect(ops.prepare).toHaveBeenCalledTimes(1)
    expect(ops.send).toHaveBeenCalledTimes(1)
    expect(seen).toEqual({ values: [{ delivered: 0 }], errors: [] })
  })

  it('an unfinished best-effort audit cannot hold the result open past the common deadline', async () => {
    const clock = manualTime(),
      ops = callbacks()
    const later = deferred<void>()
    ops.prepare.mockResolvedValueOnce(BLOCKED)
    ops.audit.mockImplementationOnce(() => later.promise)
    const seen = watch(runDispatchWithinDeadline([row()], ops, { deadlineMs: 4, clock }))
    await nextTurn()
    expect(ops.audit).toHaveBeenCalledTimes(1)
    clock.advance(4)
    await nextTurn()
    expect(seen).toEqual({ values: [{ delivered: 0 }], errors: [] })
    later.reject(new Error('fixture audit did not finish'))
    await nextTurn()
    expect(ops.send).not.toHaveBeenCalled()
    expect(seen).toEqual({ values: [{ delivered: 0 }], errors: [] })
  })

  it('can notify bookkeeping for the unfinished preparation and unstarted record without awaiting it', async () => {
    const clock = manualTime(),
      ops = callbacks()
    const preparing = deferred<Prepared>(),
      auditOne = deferred<void>(),
      auditTwo = deferred<void>()
    const first = row(),
      second = row()
    ops.prepare.mockImplementationOnce(() => preparing.promise)
    const onDeadline = vi
      .fn((_row: Row, _signal: AbortSignal) => Promise.resolve())
      .mockImplementationOnce(() => auditOne.promise)
      .mockImplementationOnce(() => auditTwo.promise)
    const seen = watch(runDispatchWithinDeadline([first, second], { ...ops, onDeadline }, { deadlineMs: 4, clock }))
    await nextTurn()
    clock.advance(4)
    await nextTurn()
    expect(seen).toEqual({ values: [{ delivered: 0 }], errors: [] })
    expect(onDeadline).toHaveBeenCalledTimes(2)
    const recorded = onDeadline.mock.calls.map(([record]) => record)
    expect(recorded.filter((record) => record === first)).toHaveLength(1)
    expect(recorded.filter((record) => record === second)).toHaveLength(1)
    expect(onDeadline.mock.calls.every(([, signal]) => signal.aborted)).toBe(true)
    // The dispatcher returns before these callbacks settle. None asserts persistence.
    preparing.resolve(READY)
    auditOne.reject(new Error('fixture expired notice did not finish'))
    auditTwo.resolve()
    await nextTurn()
    expect(ops.prepare).toHaveBeenCalledTimes(1)
    expect(ops.send).not.toHaveBeenCalled()
    expect(seen).toEqual({ values: [{ delivered: 0 }], errors: [] })
  })

  it.each([0, -1, 2.5, NaN, Infinity, 2_147_483_648])('rejects invalid explicit budget %s before work starts', async (deadlineMs) => {
    const ops = callbacks()
    await expect(Promise.resolve().then(() => runDispatchWithinDeadline([row()], ops, { deadlineMs, clock: manualTime() }))).rejects.toMatchObject({
      code: 'invalid_input',
    })
    expect(ops.prepare).not.toHaveBeenCalled()
    expect(ops.send).not.toHaveBeenCalled()
    expect(ops.audit).not.toHaveBeenCalled()
  })

  it.each([1, 2_147_483_647])('accepts the valid endpoint %s', async (deadlineMs) => {
    await expect(runDispatchWithinDeadline([row()], callbacks(), { deadlineMs, clock: manualTime() })).resolves.toEqual({ delivered: 1 })
  })
})
