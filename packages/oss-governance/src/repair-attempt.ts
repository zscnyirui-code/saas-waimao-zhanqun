interface RepairState {
  readonly status: 'PENDING' | 'RUNNING' | 'FAILED' | 'SUCCEEDED'
  readonly attempts: number
  readonly startedAtMs: number | null
}

export function planRepairAttempt(state: RepairState, nowMs: number, leaseMs: number): { kind: 'busy' } | { kind: 'done' } | { kind: 'claim'; attempt: number } {
  if (state.status === 'SUCCEEDED') return { kind: 'done' }
  if (state.status === 'RUNNING' && (state.startedAtMs === null || nowMs - state.startedAtMs <= leaseMs)) return { kind: 'busy' }
  return { kind: 'claim', attempt: state.attempts + 1 }
}

export function mayFinalizeRepairAttempt(state: Pick<RepairState, 'status' | 'attempts'>, claimedAttempt: number): boolean {
  return state.status === 'RUNNING' && state.attempts === claimedAttempt
}
