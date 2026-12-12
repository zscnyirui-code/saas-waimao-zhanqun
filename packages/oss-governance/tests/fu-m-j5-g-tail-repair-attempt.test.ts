import { describe, expect, it } from 'vitest'
import { mayFinalizeRepairAttempt, planRepairAttempt } from '../src/repair-attempt.ts'

// This contract consumes only row snapshots, attempt numbers and millisecond
// timestamps. No database, scheduler, wall clock or lifecycle adapter is used.
const startedAtMs = 10_000
const leaseMs = 250
const expiresAtMs = startedAtMs + leaseMs
const running = Object.freeze({ status: 'RUNNING' as const, attempts: 3, startedAtMs })
const succeeded = Object.freeze({ status: 'SUCCEEDED' as const, attempts: 3, startedAtMs })
const failed = Object.freeze({ status: 'FAILED' as const, attempts: 3, startedAtMs })

describe('single-system repair: lease and attempt ownership (pure)', () => {
  it('leaves work owned by the current attempt while its lease is valid', () => {
    expect(planRepairAttempt(running, expiresAtMs - 1, leaseMs)).toEqual({ kind: 'busy' })
  })

  it('preserves the existing strict-expiry boundary at the exact deadline', () => {
    expect(planRepairAttempt(running, expiresAtMs, leaseMs)).toEqual({ kind: 'busy' })
  })

  it('assigns the next attempt number after the lease expires', () => {
    expect(planRepairAttempt(running, expiresAtMs + 1, leaseMs)).toEqual({ kind: 'claim', attempt: 4 })
  })

  it('assigns the next attempt to an already failed repair without waiting for a lease', () => {
    expect(planRepairAttempt(failed, startedAtMs, leaseMs)).toEqual({ kind: 'claim', attempt: 4 })
  })

  it('rejects results labelled with an earlier attempt or an unclaimed later attempt', () => {
    expect(mayFinalizeRepairAttempt(running, 2)).toBe(false)
    expect(mayFinalizeRepairAttempt(running, 4)).toBe(false)
  })

  it('accepts a result from the current running attempt', () => {
    expect(mayFinalizeRepairAttempt(running, 3)).toBe(true)
  })

  it('does not accept another result once that attempt has stopped running', () => {
    expect(mayFinalizeRepairAttempt(failed, 3)).toBe(false)
    expect(mayFinalizeRepairAttempt(succeeded, 3)).toBe(false)
  })

  it('never reopens a successful terminal step even after the nominal lease ends', () => {
    expect(planRepairAttempt(succeeded, expiresAtMs + 1, leaseMs)).toEqual({ kind: 'done' })
  })
})
