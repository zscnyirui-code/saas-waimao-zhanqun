import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockCurrentSession = vi.fn()
const mockGetDb = vi.fn()

vi.mock('@/server/session', () => ({
  currentSession: () => mockCurrentSession(),
  requireSession: () => mockCurrentSession(),
}))

vi.mock('@/server/db', () => ({
  getDb: () => mockGetDb(),
}))

import { POST } from '@/app/api/r4/partners/route'
import { loadR4PartnersAndExtensions } from '@/server/r4-partner-extensions-store'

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

describe('Track 6 P0: agency grant, revocation & E5/extension fault isolation', () => {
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

  it('sends a browser form post back to the page with the error code instead of a JSON document', async () => {
    mockGetDb.mockResolvedValue({
      asTenant: async (_ctx: unknown, fn: (tx: { query: () => Promise<{ rows: unknown[] }> }) => Promise<unknown>) =>
        fn({ query: async () => ({ rows: [{ role: 'EDITOR' }] }) }),
    })

    const request = makeFormRequest({ action: 'authorize_partner', returnTo: '/partners' })
    request.headers.set('accept', 'text/html,application/xhtml+xml')
    const res = await POST(request)
    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toBe('https://admin.residential-agent.com/partners?error=forbidden')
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

  it('isolates commission policy states (verified OFF, missing_row, query_failed) without wiping saved brands or enabled extensions', async () => {
    let commMode: 'verified_off' | 'missing' | 'fail' = 'verified_off'
    let extFail = false

    mockGetDb.mockResolvedValue({
      asTenant: async (_ctx: unknown, fn: (tx: { query: (sql: string) => Promise<{ rows: unknown[] }> }) => Promise<unknown>) =>
        fn({
          query: async (sql: string) => {
            if (sql.includes('FROM tenant_brand_profile')) {
              return {
                rows: [{ id: 'b-1', brand_code: 'northlight', brand_name: 'Northlight', tone: 'TECHNICAL', is_primary: true }],
              }
            }
            if (sql.includes('FROM tenant_extension_capability')) {
              if (extFail) throw new Error('simulated extension query failure')
              return {
                rows: [{ capability_code: 'A6_12_ZALO_NOTIFY', enabled: true }],
              }
            }
            if (sql.includes('FROM platform_commission_config')) {
              if (commMode === 'fail') throw new Error('simulated policy table error')
              if (commMode === 'missing') return { rows: [] }
              return {
                rows: [{ commission_enabled: false, default_rate_bps: 0, collection_mode: 'DISABLED', advance_notice_days: 30 }],
              }
            }
            return { rows: [] }
          },
        }),
    })

    // 1) Verified OFF row
    const s1 = await loadR4PartnersAndExtensions(SESSION)
    expect(s1.commissionPolicyState).toBe('verified')
    expect(s1.commissionEnabled).toBe(false)
    expect(s1.commissionRateBps).toBe(0)
    expect(s1.brands).toHaveLength(1)
    expect(s1.enabledMap.A6_12_ZALO_NOTIFY).toBe(true)

    // 2) Missing policy row -> unverified, saved brand & enabled extension preserved
    commMode = 'missing'
    const s2 = await loadR4PartnersAndExtensions(SESSION)
    expect(s2.commissionPolicyState).toBe('missing_row')
    expect(s2.commissionPolicyReadable).toBe(false)
    expect(s2.commissionEnabled).toBeNull()
    expect(s2.brands).toHaveLength(1)
    expect(s2.enabledMap.A6_12_ZALO_NOTIFY).toBe(true)

    // 3) Policy query failure -> query_failed, saved brand & enabled extension STILL preserved!
    commMode = 'fail'
    const s3 = await loadR4PartnersAndExtensions(SESSION)
    expect(s3.commissionPolicyState).toBe('query_failed')
    expect(s3.commissionPolicyReadable).toBe(false)
    expect(s3.brands).toHaveLength(1)
    expect(s3.extensionsReadState).toBe('verified')
    expect(s3.enabledMap.A6_12_ZALO_NOTIFY).toBe(true)

    // 4) Extension query failure itself -> extensionsReadState = query_failed (UI locks controls instead of assuming OFF)
    commMode = 'verified_off'
    extFail = true
    const s4 = await loadR4PartnersAndExtensions(SESSION)
    expect(s4.commissionPolicyState).toBe('verified')
    expect(s4.extensionsReadState).toBe('query_failed')
    expect(s4.brands).toHaveLength(1)
  })
})
