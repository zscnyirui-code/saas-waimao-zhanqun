import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockSession = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  userId: '22222222-2222-4222-8222-222222222222',
  sessionId: '33333333-3333-4333-8333-333333333333',
}

const mockQuery = vi.fn()
const mockDb = {
  asTenant: vi.fn(async (_ctx: unknown, fn: (tx: { query: typeof mockQuery }) => Promise<unknown>) => fn({ query: mockQuery })),
}

vi.mock('@/server/api-http', async () => {
  const actual = await vi.importActual<typeof import('@/server/api-http')>('@/server/api-http')
  return {
    ...actual,
    requireApiSession: vi.fn(async () => mockSession),
  }
})

vi.mock('@/server/session', () => ({ currentSession: vi.fn(async () => mockSession) }))

vi.mock('@/server/db', () => ({
  getDb: vi.fn(async () => mockDb),
}))

import { POST as postHoldDecision } from '@/app/api/wallet/holds/[holdId]/decision/route'
import { GET as getWalletRates } from '@/app/api/wallet/rates/route'
import { GET as getTopupDetail } from '@/app/api/wallet/topups/[topupId]/route'

describe('missing live wallet API routes', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('GET /api/wallet/rates returns available: false when fx_rate is empty', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ role: 'OWNER' }] }).mockResolvedValueOnce({ rows: [] })

    const res = await getWalletRates(new Request('https://admin.example.com/api/wallet/rates'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toEqual({ baseCurrency: 'USD', available: false, rates: [] })
  })

  it('GET /api/wallet/rates returns live FX rates from fx_rate', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ role: 'OWNER' }] }).mockResolvedValueOnce({
      rows: [
        {
          quote_currency: 'VND',
          rate: '25400.00000000',
          effective_date: '2026-12-22',
          source: 'central-bank',
          created_at: '2026-12-22T01:00:00Z',
        },
      ],
    })

    const res = await getWalletRates(new Request('https://admin.example.com/api/wallet/rates'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.available).toBe(true)
    expect(body.rates[0].quoteCurrency).toBe('VND')
    expect(body.rates[0].rate).toBe('25400.00000000')
  })

  it('GET /api/wallet/topups/[topupId] resolves short code TOP-XXXXYYYY and returns 404 when missing', async () => {
    const rawId = 'aaaa1111-2222-4333-8444-55556666bbbb'
    mockQuery.mockResolvedValueOnce({ rows: [{ role: 'OWNER' }] }).mockResolvedValueOnce({
      rows: [
        {
          id: rawId,
          currency: 'USD',
          method: 'ONLINE',
          status: 'CREDITED',
          amount_minor: '50000',
          fee_minor: '0',
          credited_micros: '500000000',
          is_auto: false,
          bank_reference: 'REF-1',
          note: null,
          created_at: '2026-12-22T00:00:00Z',
          credited_at: '2026-12-22T00:02:00Z',
        },
      ],
    })

    const resOk = await getTopupDetail(new Request('https://admin.example.com/api/wallet/topups/TOP-AAAABBBB'), {
      params: Promise.resolve({ topupId: 'TOP-AAAABBBB' }),
    })
    expect(resOk.status).toBe(200)
    const bodyOk = await resOk.json()
    expect(bodyOk.id).toBe('TOP-AAAABBBB')
    expect(bodyOk.status).toBe('succeeded')

    mockQuery.mockResolvedValueOnce({ rows: [{ role: 'OWNER' }] }).mockResolvedValueOnce({ rows: [] })
    const res404 = await getTopupDetail(new Request('https://admin.example.com/api/wallet/topups/TOP-DEADBEEF'), {
      params: Promise.resolve({ topupId: 'TOP-DEADBEEF' }),
    })
    expect(res404.status).toBe(404)
  })

  it('POST /api/wallet/holds/[holdId]/decision approves with VND 1M scaling and stops active holds', async () => {
    const holdUuid = 'cccc1111-2222-4333-8444-55556666dddd'
    mockQuery
      .mockResolvedValueOnce({ rows: [{ role: 'FINANCE' }] })
      .mockResolvedValueOnce({
        rows: [
          {
            id: holdUuid,
            currency: 'VND',
            status: 'ACTIVE',
            amount_micros: '100000000',
            ceiling_micros: '150000000',
            task_key: 'social.publish',
            closed_at: null,
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [] })

    const resApprove = await postHoldDecision(
      new Request('https://admin.example.com/api/wallet/holds/HLD-CCCCDDDD/decision', {
        method: 'POST',
        headers: { origin: 'https://admin.example.com', 'content-type': 'application/json' },
        body: JSON.stringify({ decision: 'approve', requestedNewCapMinor: 250 }),
      }),
      { params: Promise.resolve({ holdId: 'HLD-CCCCDDDD' }) },
    )
    expect(resApprove.status).toBe(200)
    const bodyApprove = await resApprove.json()
    expect(bodyApprove.ceilingMicros).toBe('250000000')
    expect(bodyApprove.decision).toBe('approved')

    mockQuery
      .mockResolvedValueOnce({ rows: [{ role: 'OWNER' }] })
      .mockResolvedValueOnce({
        rows: [
          {
            id: holdUuid,
            currency: 'VND',
            status: 'ACTIVE',
            amount_micros: '100000000',
            ceiling_micros: '250000000',
            task_key: 'social.publish',
            closed_at: null,
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [{ closed_at: '2026-12-22T04:00:00Z' }] })

    const resStop = await postHoldDecision(
      new Request('https://admin.example.com/api/wallet/holds/HLD-CCCCDDDD/decision', {
        method: 'POST',
        headers: { origin: 'https://admin.example.com', 'content-type': 'application/json' },
        body: JSON.stringify({ decision: 'stop' }),
      }),
      { params: Promise.resolve({ holdId: 'HLD-CCCCDDDD' }) },
    )
    expect(resStop.status).toBe(200)
    expect((await resStop.json()).status).toBe('RELEASED')
  })

  it('POST /api/wallet/holds/[holdId]/decision returns 409 for already closed holds', async () => {
    const holdUuid = 'eeee1111-2222-4333-8444-55556666ffff'
    mockQuery.mockResolvedValueOnce({ rows: [{ role: 'OWNER' }] }).mockResolvedValueOnce({
      rows: [
        {
          id: holdUuid,
          currency: 'USD',
          status: 'RELEASED',
          amount_micros: '1000000',
          ceiling_micros: '1500000',
          task_key: 'social.publish',
          closed_at: '2026-12-22T01:00:00Z',
        },
      ],
    })

    const res = await postHoldDecision(
      new Request('https://admin.example.com/api/wallet/holds/HLD-EEEEFFFF/decision', {
        method: 'POST',
        headers: { origin: 'https://admin.example.com', 'content-type': 'application/json' },
        body: JSON.stringify({ decision: 'stop' }),
      }),
      { params: Promise.resolve({ holdId: 'HLD-EEEEFFFF' }) },
    )
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('hold_already_closed')
  })
})
