import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockRequireApiSession = vi.fn()
const mockRequireJsonMutationSession = vi.fn()
const mockGetDb = vi.fn()

vi.mock('@/server/api-http', async () => {
  const actual = await vi.importActual<typeof import('@/server/api-http')>('@/server/api-http')
  return {
    ...actual,
    requireApiSession: () => mockRequireApiSession(),
    requireJsonMutationSession: (req: Request) => mockRequireJsonMutationSession(req),
  }
})

vi.mock('@/server/db', () => ({
  getDb: () => mockGetDb(),
}))

import { GET as getAutoTopup, PUT as putAutoTopup } from '@/app/api/wallet/auto-topup/route'
import { GET as getBudgets, PUT as putBudgets } from '@/app/api/wallet/budgets/route'
import { GET as getHolds } from '@/app/api/wallet/holds/route'
import { GET as getTopups } from '@/app/api/wallet/topups/route'

const SESSION = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  userId: '22222222-2222-4222-8222-222222222222',
  email: 'owner@example.com',
  role: 'OWNER',
}

function createFakeDb(queryHandler: (sql: string, params?: unknown[]) => { rows: unknown[] }) {
  const calls: Array<{ opts: Record<string, unknown>; sql: string; params?: unknown[] }> = []
  return {
    calls,
    db: {
      asTenant: async (
        opts: Record<string, unknown>,
        fn: (tx: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }) => Promise<unknown>,
      ) => {
        return fn({
          query: async (sql: string, params?: unknown[]) => {
            calls.push({ opts, sql, params })
            return queryHandler(sql, params)
          },
        })
      },
    },
  }
}

describe('wallet live API handlers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockRequireApiSession.mockResolvedValue(SESSION)
    mockRequireJsonMutationSession.mockImplementation(async (req: Request) => ({
      session: SESSION,
      body: await req.json(),
    }))
  })

  it('GET /api/wallet/budgets passes actor MEMBER and converts micros to cents', async () => {
    const fake = createFakeDb((sql) => {
      if (sql.includes('FROM membership')) return { rows: [{ role: 'OWNER' }] }
      if (sql.includes('FROM wallet')) return { rows: [{ currency: 'USD' }] }
      if (sql.includes('FROM budget')) {
        return {
          rows: [
            { scope: 'TOTAL', limit_micros: '500000000', updated_at: '2026-12-23T01:00:00.000Z' },
            { scope: 'SOCIAL', limit_micros: '120000000', updated_at: '2026-12-23T01:05:00.000Z' },
          ],
        }
      }
      return { rows: [] }
    })
    mockGetDb.mockResolvedValue(fake.db)

    const res = await getBudgets(new Request('https://admin.example.com/api/wallet/budgets'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.walletOpened).toBe(true)
    expect(body.monthlyTotalCents).toBe(50000)
    expect(body.categories.socialMarketingCents).toBe(12000)
    expect(body.categories.inquiryHandlingCents).toBe(0)
    expect(body.updatedAt).toBe('2026-12-23T01:05:00.000Z')
    expect(fake.calls[0]?.opts.actor).toBe('MEMBER')
  })

  it('PUT /api/wallet/budgets returns 404 when wallet is not opened yet', async () => {
    const fake = createFakeDb((sql) => {
      if (sql.includes('FROM membership')) return { rows: [{ role: 'OWNER' }] }
      if (sql.includes('FROM wallet')) return { rows: [] }
      return { rows: [] }
    })
    mockGetDb.mockResolvedValue(fake.db)

    const res = await putBudgets(
      new Request('https://admin.example.com/api/wallet/budgets', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          monthlyTotalCents: 10000,
          categories: {
            socialMarketingCents: 2000,
            inquiryHandlingCents: 3000,
            siteSupportCents: 3000,
            weeklyReportCents: 2000,
          },
        }),
      }),
    )
    expect(res.status).toBe(404)
  })

  it('GET /api/wallet/holds maps DB statuses and redacts UUIDs', async () => {
    const fake = createFakeDb((sql) => {
      if (sql.includes('FROM membership')) return { rows: [{ role: 'OWNER' }] }
      if (sql.includes('FROM hold')) {
        return {
          rows: [
            {
              id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeffff',
              status: 'ACTIVE',
              amount_micros: '25000000',
              ceiling_micros: '37500000',
              settled_micros: null,
              task_key: 'social.batch_generate',
              budget_scope: 'SOCIAL',
              created_at: '2026-12-23T01:00:00.000Z',
              closed_at: null,
            },
          ],
        }
      }
      return { rows: [] }
    })
    mockGetDb.mockResolvedValue(fake.db)

    const res = await getHolds(new Request('https://admin.example.com/api/wallet/holds'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.items).toHaveLength(1)
    expect(body.items[0].holdId).toBe('HLD-AAAAFFFF')
    expect(body.items[0].status).toBe('paused_overrun')
    expect(body.items[0].originalEstimateCents).toBe(2500)
    expect(body.items[0].requestedNewCapCents).toBe(3750)
    expect(fake.calls[0]?.opts.actor).toBe('MEMBER')
  })

  it('GET /api/wallet/auto-topup reports honest debitChannelConnected false when no payment ref', async () => {
    const fake = createFakeDb((sql) => {
      if (sql.includes('FROM membership')) return { rows: [{ role: 'OWNER' }] }
      if (sql.includes('FROM wallet')) {
        return {
          rows: [
            {
              auto_topup_enabled: false,
              auto_topup_threshold_micros: '200000000',
              auto_topup_amount_minor: '50000',
              auto_topup_monthly_cap_minor: '200000',
              has_payment_ref: false,
              updated_at: '2026-12-23T01:00:00.000Z',
            },
          ],
        }
      }
      if (sql.includes('FROM topup')) return { rows: [{ used_minor: '15000' }] }
      return { rows: [] }
    })
    mockGetDb.mockResolvedValue(fake.db)

    const res = await getAutoTopup(new Request('https://admin.example.com/api/wallet/auto-topup'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.walletOpened).toBe(true)
    expect(body.debitChannelConnected).toBe(false)
    expect(body.triggerThresholdCents).toBe(20000)
    expect(body.monthlyUsedCents).toBe(15000)
  })

  it('PUT /api/wallet/auto-topup rejects monthlyCapCents smaller than singleTopupCents', async () => {
    const res = await putAutoTopup(
      new Request('https://admin.example.com/api/wallet/auto-topup', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          enabled: true,
          triggerThresholdCents: 1000,
          singleTopupCents: 5000,
          monthlyCapCents: 2000,
        }),
      }),
    )
    expect(res.status).toBe(400)
  })

  it('GET /api/wallet/topups redacts UUIDs and passes actor MEMBER', async () => {
    const fake = createFakeDb((sql) => {
      if (sql.includes('FROM membership')) return { rows: [{ role: 'OWNER' }] }
      if (sql.includes('FROM topup')) {
        return {
          rows: [
            {
              id: '99999999-8888-4777-8666-555555554444',
              currency: 'USD',
              method: 'MANUAL',
              status: 'PENDING',
              amount_minor: '100000',
              fee_minor: '0',
              credited_micros: null,
              is_auto: false,
              bank_reference: 'BNK-001',
              note: 'wire slip',
              created_at: '2026-12-23T01:00:00.000Z',
            },
          ],
        }
      }
      return { rows: [] }
    })
    mockGetDb.mockResolvedValue(fake.db)

    const res = await getTopups(new Request('https://admin.example.com/api/wallet/topups'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.items).toHaveLength(1)
    expect(body.items[0].id).toBe('TOP-99994444')
    expect(fake.calls[0]?.opts.actor).toBe('MEMBER')
  })
})
