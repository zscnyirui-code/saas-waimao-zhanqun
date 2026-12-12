// B3-02: merchant-facing PUT and existing GET, with real migrations, database permissions and audit rows.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PUT } from '../src/app/api/company/trade-terms/payment-methods/route'
import { GET } from '../src/app/api/company/trade-terms/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
let t: TestDb
beforeAll(async () => {
  t = await createTestDb()
}, 120_000)
afterAll(async () => {
  await t?.close()
})
beforeEach(() => {
  currentSession.mockReset()
  getDb.mockReset().mockResolvedValue(t.db)
})
const site = 'https://merchant.example.test'
const url = site + '/api/company/trade-terms/payment-methods'
const edit = (expectedPaymentMethods: unknown, paymentMethods: unknown) => ({ expectedPaymentMethods, paymentMethods })
const send = (body: unknown, extra: Record<string, string> = {}) =>
  PUT(new Request(url, { method: 'PUT', headers: { origin: site, 'content-type': 'application/json', ...extra }, body: JSON.stringify(body) }))
const neighbors = { incoterms: ['FCA'], ports: ['Da Nang'], sample_policy: 'samples', warranty: 'twelve months', after_sales: 'after sale' }
async function fixture(role = 'OWNER', profile = true) {
  const tenantId = randomUUID(),
    userId = randomUUID(),
    session = { tenantId, userId }
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES($1,$2,'Business','Business','VN','lighting','1.0')",
      [tenantId, 'pay-' + tenantId.slice(0, 12)],
    )
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,$2,'Member')", [userId, userId + '@example.test'])
    await tx.query('INSERT INTO membership(tenant_id,user_id,role) VALUES($1,$2,$3)', [tenantId, userId, role])
    if (profile) await tx.query('INSERT INTO company_profile(tenant_id,trade_terms) VALUES($1,$2::jsonb)', [tenantId, JSON.stringify(neighbors)])
  })
  return {
    session,
    audit: () =>
      t.db.asTenant(
        { ...session, actor: 'MEMBER' },
        async (tx) =>
          (
            await tx.query(
              "SELECT action,actor_id,metadata FROM audit_log WHERE tenant_id=$1 AND action='company_profile.payment_methods.set' ORDER BY created_at",
              [tenantId],
            )
          ).rows,
      ),
  }
}
describe('B3 merchant payment methods', () => {
  it('saves ordered multilingual labels, preserves all adjacent terms and never puts values into audit metadata', async () => {
    const f = await fixture('EDITOR'),
      other = await fixture()
    currentSession.mockResolvedValue(f.session)
    const saved = ['T/T', '信用证（L/C）']
    const res = await send(edit(null, saved))
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(await res.json()).toEqual({ paymentMethods: saved, changed: true })
    expect(await (await GET()).json()).toEqual({ tradeTerms: { ...neighbors, payment_methods: saved } })
    expect(await f.audit()).toEqual([{ action: 'company_profile.payment_methods.set', actor_id: f.session.userId, metadata: { field: 'payment_methods' } }])
    currentSession.mockResolvedValue(other.session)
    expect(await (await GET()).json()).toEqual({ tradeTerms: neighbors })
  })
  it('distinguishes an empty list from removing the key; identical and retried changes do not audit again', async () => {
    const f = await fixture()
    currentSession.mockResolvedValue(f.session)
    expect(await (await send(edit(null, []))).json()).toEqual({ paymentMethods: [], changed: true })
    expect(await (await send(edit(null, []))).json()).toEqual({ paymentMethods: [], changed: false })
    expect(await (await GET()).json()).toEqual({ tradeTerms: { ...neighbors, payment_methods: [] } })
    expect((await send(edit(null, ['Cash']))).status).toBe(409)
    expect(await (await send(edit([], null))).json()).toEqual({ paymentMethods: null, changed: true })
    expect(await (await GET()).json()).toEqual({ tradeTerms: neighbors })
    expect(await (await send(edit([], null))).json()).toEqual({ paymentMethods: null, changed: false })
    expect(await f.audit()).toHaveLength(2)
  })
  it('rejects malformed bodies, foreign origins, other fields and unreasonable labels without writing', async () => {
    const f = await fixture()
    currentSession.mockResolvedValue(f.session)
    for (const bad of [
      edit(null, 'Cash'),
      edit(null, [' ']),
      edit(null, [5]),
      edit(null, ['A', 'A']),
      edit(0, ['A']),
      { paymentMethods: ['A'] },
      { ...edit(null, ['A']), tenantId: randomUUID() },
      edit(null, ['A'.repeat(129)]),
      edit(null, ['bad\u0000text']),
    ])
      expect((await send(bad)).status).toBe(400)
    expect((await send(edit(null, []), { origin: 'https://other.example.test' })).status).toBe(403)
    expect((await send(edit(null, []), { 'content-type': 'text/plain' })).status).toBe(415)
    expect((await send(edit(null, ['Z'.repeat(33000)]))).status).toBe(413)
    expect(await (await GET()).json()).toEqual({ tradeTerms: neighbors })
    expect(await f.audit()).toEqual([])
  })
  it('forbids unauthorized members and never creates missing company profiles', async () => {
    currentSession.mockResolvedValue(null)
    expect((await send(edit(null, ['Cash']))).status).toBe(401)
    const viewer = await fixture('VIEWER'),
      sales = await fixture('SALES'),
      empty = await fixture('OWNER', false)
    for (const own of [viewer, sales]) {
      currentSession.mockResolvedValue(own.session)
      expect((await send(edit(null, ['Cash']))).status).toBe(403)
    }
    currentSession.mockResolvedValue({ ...viewer.session, userId: empty.session.userId })
    expect((await send(edit(null, []))).status).toBe(403)
    currentSession.mockResolvedValue(empty.session)
    expect((await send(edit(null, []))).status).toBe(404)
    expect(await (await GET()).json()).toEqual({ tradeTerms: null })
  })
  it('does not overwrite malformed historical lists or write for a suspended membership', async () => {
    const f = await fixture('EDITOR')
    currentSession.mockResolvedValue(f.session)
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`UPDATE company_profile SET trade_terms=jsonb_set(trade_terms,'{payment_methods}','[17]') WHERE tenant_id=$1`, [f.session.tenantId])
    })
    expect((await send(edit(null, ['Cash']))).status).toBe(409)
    expect(await (await GET()).json()).toEqual({ tradeTerms: { ...neighbors, payment_methods: [17] } })
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("UPDATE membership SET status='SUSPENDED',suspended_at=now() WHERE tenant_id=$1 AND user_id=$2", [f.session.tenantId, f.session.userId])
    })
    expect((await send(edit(null, []))).status).toBe(403)
  })
  it('two concurrent distinct edits of the same prior value cannot overwrite one another', async () => {
    const f = await fixture()
    currentSession.mockResolvedValue(f.session)
    const r = await Promise.all([send(edit(null, ['A'])), send(edit(null, ['B']))])
    expect(r.map((x) => x.status).sort()).toEqual([200, 409])
    expect(await f.audit()).toHaveLength(1)
  })
  it('rolls back a change when its audit cannot be recorded', async () => {
    const f = await fixture()
    currentSession.mockResolvedValue(f.session)
    await t.admin.exec(
      `ALTER TABLE audit_log ADD CONSTRAINT test_b3_payment_methods_audit CHECK (tenant_id <> '${f.session.tenantId}'::uuid OR action <> 'company_profile.payment_methods.set') NOT VALID`,
    )
    try {
      const res = await send(edit(null, ['Cash']))
      expect(res.status).toBe(503)
      expect(await res.json()).toEqual({ code: 'external_unavailable' })
      expect(await (await GET()).json()).toEqual({ tradeTerms: neighbors })
    } finally {
      await t.admin.exec('ALTER TABLE audit_log DROP CONSTRAINT test_b3_payment_methods_audit')
    }
  })
})
