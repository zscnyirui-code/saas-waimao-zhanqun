import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockCurrentSession = vi.fn()
const mockGetDb = vi.fn()

vi.mock('@/server/session', () => ({
  currentSession: () => mockCurrentSession(),
}))

vi.mock('@/server/db', () => ({
  getDb: () => mockGetDb(),
}))

import { POST } from '@/app/api/r4/partners/route'

const SESSION = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  userId: '22222222-2222-4222-8222-222222222222',
}

function makeFormRequest(fields: Record<string, string>) {
  const form = new FormData()
  for (const [k, v] of Object.entries(fields)) form.set(k, v)
  return new Request('https://admin.residential-agent.com/api/r4/partners', {
    method: 'POST',
    headers: { origin: 'https://admin.residential-agent.com' },
    body: form,
  })
}

describe('Track 6 P0: agency grant & revocation role boundaries', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockCurrentSession.mockResolvedValue(SESSION)
  })

  it('rejects authorize_partner from non-OWNER/ADMIN members with 403 and zero inserts', async () => {
    const queries: string[] = []
    mockGetDb.mockResolvedValue({
      asTenant: async (_ctx: unknown, fn: (tx: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }) => Promise<unknown>) =>
        fn({
          query: async (sql: string) => {
            queries.push(sql)
            if (sql.includes('FROM membership')) return { rows: [{ role: 'EDITOR' }] }
            return { rows: [] }
          },
        }),
    })

    const res = await POST(
      makeFormRequest({
        action: 'authorize_partner',
        agencyName: 'Rogue Agency',
        agencyContactEmail: 'rogue@agency.test',
        accessScope: 'OPERATE_NO_PAYOUT',
      }),
    )
    expect(res.status).toBe(403)
    expect(queries.some((s) => s.includes('INSERT INTO partner_agency_link'))).toBe(false)
  })

  it('rejects payout-capable FULL_DELEGATED accessScope even from OWNER with 400 payout_access_scope_forbidden', async () => {
    const queries: string[] = []
    mockGetDb.mockResolvedValue({
      asTenant: async (_ctx: unknown, fn: (tx: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }) => Promise<unknown>) =>
        fn({
          query: async (sql: string) => {
            queries.push(sql)
            if (sql.includes('FROM membership')) return { rows: [{ role: 'OWNER' }] }
            return { rows: [] }
          },
        }),
    })

    const res = await POST(
      makeFormRequest({
        action: 'authorize_partner',
        agencyName: 'Payout Takeover Agency',
        agencyContactEmail: 'owner@agency.test',
        accessScope: 'FULL_DELEGATED',
      }),
    )
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe('payout_access_scope_forbidden')
    expect(queries.some((s) => s.includes('INSERT INTO partner_agency_link'))).toBe(false)
  })

  it('allows OWNER to revoke_partner and scopes UPDATE to tenant_id', async () => {
    const linkId = '33333333-3333-4333-8333-333333333333'
    const calls: Array<{ sql: string; params?: unknown[] }> = []
    mockGetDb.mockResolvedValue({
      asTenant: async (_ctx: unknown, fn: (tx: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }) => Promise<unknown>) =>
        fn({
          query: async (sql: string, params?: unknown[]) => {
            calls.push({ sql, params })
            if (sql.includes('FROM membership')) return { rows: [{ role: 'OWNER' }] }
            if (sql.includes('UPDATE partner_agency_link')) return { rows: [{ id: linkId }] }
            return { rows: [] }
          },
        }),
    })

    const res = await POST(
      makeFormRequest({
        action: 'revoke_partner',
        linkId,
      }),
    )
    expect(res.status).toBe(303)
    const rev = calls.find((c) => c.sql.includes('UPDATE partner_agency_link'))
    expect(rev).toBeTruthy()
    expect(rev?.params).toEqual([SESSION.tenantId, linkId])
  })

  it('returns 404 partner_link_not_found when revoking unknown or cross-tenant linkId', async () => {
    mockGetDb.mockResolvedValue({
      asTenant: async (_ctx: unknown, fn: (tx: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }) => Promise<unknown>) =>
        fn({
          query: async (sql: string) => {
            if (sql.includes('FROM membership')) return { rows: [{ role: 'OWNER' }] }
            return { rows: [] }
          },
        }),
    })

    const res = await POST(
      makeFormRequest({
        action: 'revoke_partner',
        linkId: '44444444-4444-4444-8444-444444444444',
      }),
    )
    expect(res.status).toBe(404)
    expect((await res.json()).code).toBe('partner_link_not_found')
  })
})
