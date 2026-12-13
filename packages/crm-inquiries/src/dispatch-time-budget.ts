// A service-owned deadline for ordered async work; it does not forcibly terminate dependencies.
import { AppError } from '@platform/core'

interface Clock {
  now(): number
  setTimer(fn: () => void, delayMs: number): () => void
}

const systemClock: Clock = {
  now: () => performance.now(),
  setTimer(fn, delayMs) {
    const timer = setTimeout(fn, delayMs)
    return () => clearTimeout(timer)
  },
}

const MAX_TIMER_MS = 2_147_483_647
const CUTOFF = Symbol('cutoff')

export async function runDispatchWithinDeadline<R, P extends { readonly ok: true }, B extends { readonly ok: false }>(
  records: readonly R[],
  callbacks: {
    prepare(record: R, signal: AbortSignal, stillOpen: () => boolean): Promise<P | B>
    send(record: R, prepared: P, signal: AbortSignal): Promise<boolean>
    audit(record: R, blocked: B, signal: AbortSignal): Promise<void>
    onDeadline?(record: R, signal: AbortSignal): Promise<void>
  },
  { deadlineMs = 15_000, clock = systemClock }: { deadlineMs?: number; clock?: Clock } = {},
): Promise<{ delivered: number }> {
  if (!Number.isInteger(deadlineMs) || deadlineMs <= 0 || deadlineMs > MAX_TIMER_MS) throw new AppError('invalid_input', 'invalid webhook dispatch deadline')

  if (records.length === 0) return { delivered: 0 }
  const endsAt = clock.now() + deadlineMs
  const controller = new AbortController()
  const { signal } = controller
  function stillOpen(): boolean {
    if (!signal.aborted && clock.now() >= endsAt) controller.abort()
    return !signal.aborted
  }
  function wake() {
    // Rounding can wake a timer early; avoid accepting a result at/after the actual deadline when the event loop wakes late.
    if (stillOpen()) cancelTimer = clock.setTimer(wake, Math.max(1, Math.ceil(endsAt - clock.now())))
  }
  let cancelTimer = clock.setTimer(wake, deadlineMs)

  function within<T>(start: () => Promise<T>): Promise<T | typeof CUTOFF> {
    if (!stillOpen()) return Promise.resolve(CUTOFF)
    return new Promise((resolve, reject) => {
      const expired = () => resolve(CUTOFF)
      signal.addEventListener('abort', expired, { once: true })
      const failed = (error: unknown) => {
        signal.removeEventListener('abort', expired)
        if (stillOpen()) reject(error)
        else resolve(CUTOFF)
      }
      try {
        // Keep both handlers on the underlying promise even if abort wins.
        Promise.resolve(start()).then((value) => {
          signal.removeEventListener('abort', expired)
          resolve(stillOpen() ? value : CUTOFF)
        }, failed)
      } catch (error) {
        failed(error)
      }
    })
  }

  let delivered = 0
  try {
    // Only handle records present at entry; registrations can grow while a callback is pending.
    const queue = records.slice().values()
    let next = queue.next()
    // A record stays pending until its primary audit/send actually starts. If the cutoff wins
    // beforehand, this item is still eligible for one best-effort deadline notice.
    const startAction = <T>(action: () => Promise<T>) =>
      within(() => {
        next = queue.next()
        return action()
      })
    while (!next.done) {
      const record = next.value
      const plan = await within(() => callbacks.prepare(record, signal, stillOpen))
      if (plan === CUTOFF || !stillOpen()) break

      if (!plan.ok) {
        try {
          if ((await startAction(() => callbacks.audit(record, plan, signal))) === CUTOFF) break
        } catch {
          // Failure of best-effort bookkeeping does not block other records.
        }
      } else {
        const accepted = await startAction(() => callbacks.send(record, plan, signal))
        if (accepted === CUTOFF || !stillOpen()) break
        if (accepted) delivered++
      }
    }

    // Notify only the finite input snapshot, without waiting for persistence or scheduling a retry loop.
    if (callbacks.onDeadline) {
      while (!next.done) {
        try {
          void Promise.resolve(callbacks.onDeadline(next.value, signal)).catch(() => {})
        } catch {
          // A synchronous audit failure is also best effort.
        }
        next = queue.next()
      }
    }
    return { delivered }
  } finally {
    cancelTimer()
  }
}
