import { expect, it } from 'vitest'
import { runDispatchWithinDeadline } from '../src/dispatch-time-budget.ts'

const items = ['first', 'second']
const prepare = async () => ({ ok: false as const })
const send = async () => { throw new Error('no send belongs in this bookkeeping fixture') }

it('each blocked item gets exactly one notice when cutoff falls before its ordinary audit starts', async () => {
  // One virtual tick per clock read. No dependency on a particular number of reads.
  let sawOnlyDeadline = false
  let sawOnlyOrdinary = false
  for (let budget = 1; budget <= 24; budget++) {
    let tick = 0
    const ordinary: string[] = []
    const deadline: string[] = []
    const result = await runDispatchWithinDeadline(items, {
      prepare, send,
      audit: async (item) => { ordinary.push(item) },
      onDeadline: async (item) => { deadline.push(item) },
    }, { deadlineMs: budget, clock: { now: () => tick++, setTimer: () => () => {} } })
    expect(result).toEqual({ delivered: 0 })
    expect([...ordinary, ...deadline].sort(), `virtual budget ${budget}`).toEqual(items)
    if (deadline.length === items.length) sawOnlyDeadline = true
    if (ordinary.length === items.length) sawOnlyOrdinary = true
  }
  expect([sawOnlyDeadline, sawOnlyOrdinary]).toEqual([true, true])
})

function latch() {
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  return { wait, release }
}

it('an ordinary audit already waiting at cutoff is not reclassified or repeated', async () => {
  const entered = latch()
  const persisted = latch()
  const notices: string[] = []
  let tick = 0
  let wake = () => {}
  const result = runDispatchWithinDeadline(items, {
    prepare, send,
    audit: (item) => { notices.push('ordinary:' + item); entered.release(); return persisted.wait },
    onDeadline: async (item) => { notices.push('deadline:' + item) },
  }, { deadlineMs: 10, clock: { now: () => tick, setTimer: (fn) => { wake = fn; return () => {} } } })
  await entered.wait
  tick = 10
  wake()
  expect(await result).toEqual({ delivered: 0 })
  expect(notices).toEqual(['ordinary:first', 'deadline:second'])
  persisted.release()
  await Promise.resolve()
  expect(notices).toEqual(['ordinary:first', 'deadline:second'])
})
