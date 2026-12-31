// One server call held at a time, for the tests of review round 2 of PR #2299. It imports nothing of the app, so a mock can use it.
/** The calls of a colour, in order (the read, the check, the save, the answer of the save), and those of a look */
export type Call = 'read' | 'check' | 'save' | 'saved' | 'look' | 'look saved'

const door = { at: null as Call | null, reached: false, open: () => {} }
/** The next call of this kind waits until `letGo` */
export const hold = (at: Call) => {
  door.at = at
  door.reached = false
}
export const isHeld = () => door.reached
export const letGo = () => {
  door.at = null
  door.open()
  door.open = () => {}
}
export const pass = async (call: Call) => {
  if (door.at !== call) return
  door.at = null
  door.reached = true
  await new Promise<void>((go) => {
    door.open = go
  })
}

/** The calls that are on their way to the server, a held one among them, and how often one began or ended */
export const calls = { open: 0, moves: 0 }
export const counted = async <T>(call: () => Promise<T>): Promise<T> => {
  calls.open += 1
  calls.moves += 1
  try {
    return await call()
  } finally {
    calls.open -= 1
    calls.moves += 1
  }
}

type Timer = Parameters<typeof clearTimeout>[0]
const waiting = new Map<object, () => void>()
/**
 * Timers for the pause after a choice (800 ms) that end only when the test says so: it loses no time on them, and on a slow
 * machine they do not end too early. The timers of the autosave are longer. The short fixed waits of
 * the shared helpers (60 to 120 ms) are cut to 10 ms, so a test that uses this waits for what it needs by itself.
 */
export const stoppedPauses = () => {
  waiting.clear()
  const start = globalThis.setTimeout
  const stop = globalThis.clearTimeout
  return {
    setTimeout: (run: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) => {
      if (ms < 500 || ms > 1_000) return start(run, ms >= 60 && ms <= 120 ? 10 : ms, ...args)
      const timer = {}
      waiting.set(timer, () => run(...args))
      return timer
    },
    clearTimeout: (timer: Timer) => {
      if (!waiting.delete(timer as object)) stop(timer)
    },
  }
}
/** Ends the pauses there are; false when there was none */
export const endPauses = () => {
  const due = [...waiting.values()]
  waiting.clear()
  for (const run of due) run()
  return due.length > 0
}
