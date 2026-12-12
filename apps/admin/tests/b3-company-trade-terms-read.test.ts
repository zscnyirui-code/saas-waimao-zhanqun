// B3-02: actual GET handler, all migrations and tenant membership checks; only the cookie lookup is stubbed.
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from '../src/app/api/company/trade-terms/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
const a = 'b3020000-0000-4000-8000-000000000001'
const b = 'b3020000-0000-4000-8000-000000000002'
const c = 'b3020000-0000-4000-8000-000000000003'
const viewer = 'b3020000-1111-4000-8000-000000000001'
const sales = 'b3020000-1111-4000-8000-000000000002'
const suspended = 'b3020000-1111-4000-8000-000000000003'
const terms = {
  incoterms: ['CPT', 'FCA'],
  ports: ['Da Nang'],
  payment_methods: ['T/T'],
  sample_policy: 'on request',
  warranty: '12 months',
  after_sales: 'email',
}
let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
    ('${a}', 'b3-terms-a', 'A Co.', 'A', 'VN', 'lighting', '1.0'),
    ('${b}', 'b3-terms-b', 'B Co.', 'B', 'VN', 'lighting', '1.0'),
    ('${c}', 'b3-terms-c', 'C Co.', 'C', 'VN', 'lighting', '1.0');
    INSERT INTO user_account (id, email, display_name) VALUES ('${viewer}', 'reader@example.test', 'V'),
      ('${sales}', 'sales@example.test', 'S'), ('${suspended}', 'former@example.test', 'F');
    INSERT INTO membership (tenant_id, user_id, role, status, suspended_at) VALUES
      ('${a}', '${viewer}', 'VIEWER', 'ACTIVE', NULL), ('${b}', '${viewer}', 'EDITOR', 'ACTIVE', NULL),
      ('${c}', '${viewer}', 'OWNER', 'ACTIVE', NULL), ('${a}', '${sales}', 'SALES', 'ACTIVE', NULL),
      ('${a}', '${suspended}', 'EDITOR', 'SUSPENDED', now());
    INSERT INTO company_profile (tenant_id, trade_terms, contacts, intro_zh) VALUES
      ('${a}', '${JSON.stringify(terms)}', '{"email":{"value":"internal@example.test","public":false}}', 'Internal introduction'),
      ('${b}', '{"ports":["Penang"]}', '{}', NULL);
    RESET ROLE;
  `)
}, 120_000)
afterAll(async () => {
  await t?.close()
})
beforeEach(() => {
  currentSession.mockReset()
  getDb.mockReset().mockResolvedValue(t.db)
})

describe('B3-02 GET /api/company/trade-terms', () => {
  it('reads only the terms from the session tenant in a read-only transaction', async () => {
    currentSession.mockResolvedValue({ tenantId: a, userId: viewer })
    const asTenant = vi.fn(t.db.asTenant.bind(t.db))
    getDb.mockResolvedValue({ asTenant })
    const res = await GET()
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(await res.json()).toEqual({ tradeTerms: terms })
    expect(asTenant.mock.calls[0]?.[0]).toMatchObject({ tenantId: a, userId: viewer, actor: 'MEMBER', readOnly: true })
    currentSession.mockResolvedValue({ tenantId: b, userId: viewer })
    expect(await (await GET()).json()).toEqual({ tradeTerms: { ports: ['Penang'] } })
  })
  it('does not invent terms or create a profile when none is configured', async () => {
    currentSession.mockResolvedValue({ tenantId: c, userId: viewer })
    expect(await (await GET()).json()).toEqual({ tradeTerms: null })
    const result = await t.db.asTenant({ tenantId: c, userId: viewer, actor: 'MEMBER' }, (tx) => tx.query('SELECT tenant_id FROM company_profile'))
    expect(result.rows).toEqual([])
  })
  it('requires a session before opening the database', async () => {
    currentSession.mockResolvedValue(null)
    const res = await GET()
    expect(res.status).toBe(401)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(getDb).not.toHaveBeenCalled()
  })
  it.each([
    ['role without profile access', a, sales],
    ['suspended', a, suspended],
    ['not a member', b, sales],
  ])('refuses %s without exposing profile data', async (_, tenantId, userId) => {
    currentSession.mockResolvedValue({ tenantId, userId })
    const res = await GET()
    expect(res.status).toBe(403)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(await res.json()).toEqual({ code: 'forbidden' })
  })
  it('does not expose database failure details or cache failures', async () => {
    currentSession.mockResolvedValue({ tenantId: a, userId: viewer })
    getDb.mockRejectedValue(new Error('sensitive database details'))
    const res = await GET()
    expect(res.status).toBe(503)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(await res.json()).toEqual({ code: 'external_unavailable' })
  })
})
