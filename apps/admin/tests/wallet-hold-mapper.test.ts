import { describe, expect, it } from 'vitest'
import { normalizeOverrunHoldsResponse } from '../src/app/wallet/budget-overrun/wallet-budget-overrun-model'

describe('normalizeOverrunHoldsResponse', () => {
  it('preserves null actualSpentCents for unsettled ACTIVE reservations and maps ACTIVE to active', () => {
    const holds = normalizeOverrunHoldsResponse([
      {
        holdId: 'HLD-UNSETTLED',
        taskName: 'Active reservation',
        originalEstimateCents: '25000',
        reservedMinor: '25000',
        actualSpentCents: null,
        settledMinor: null,
        status: 'ACTIVE',
      },
    ])
    expect(holds).toHaveLength(1)
    expect(holds[0]?.status).toBe('active')
    expect(holds[0]?.actualSpentCents).toBeNull()
    expect(holds[0]?.reservedMinor).toBe(25000n)
    expect(holds[0]?.exceeds150x).toBe(false)
    expect(holds[0]?.multiplierLabel).toBe('—')
  })

  it('maps unrecognized hold statuses to unknown instead of defaulting to paused_overrun', () => {
    const holds = normalizeOverrunHoldsResponse([
      {
        holdId: 'HLD-MYSTERY',
        taskName: 'Unknown state',
        originalEstimateCents: '1000',
        actualSpentCents: null,
        status: 'FUTURE_STATE',
      },
    ])
    expect(holds).toHaveLength(1)
    expect(holds[0]?.status).toBe('unknown')
    expect(holds[0]?.actualSpentCents).toBeNull()
  })

  it('maps RELEASED to stopped and SETTLED to settled', () => {
    const holds = normalizeOverrunHoldsResponse([
      { holdId: 'HLD-REL', originalEstimateCents: '100', actualSpentCents: null, status: 'RELEASED' },
      { holdId: 'HLD-SET', originalEstimateCents: '100', settledMinor: '80', status: 'SETTLED' },
    ])
    expect(holds[0]?.status).toBe('stopped')
    expect(holds[0]?.actualSpentCents).toBeNull()
    expect(holds[1]?.status).toBe('settled')
    expect(holds[1]?.actualSpentCents).toBe(80n)
  })
})
