// D4-02: merchant-provided forecast only, through the real tenant/member HTTP and database boundary.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PUT } from '../src/app/api/crm/deals/[dealId]/forecast/route'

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
const base = 'https://merchant.example.test'
function put(id: string, body: unknown, query = '', origin: string | null = base) {
  const path = '/api/crm/deals/' + id + '/forecast'
  const headers = new Headers({ 'content-type': 'application/json' })
  if (origin !== null) headers.set('origin', origin)
  return PUT(new Request(base + path + query, { method: 'PUT', headers, body: JSON.stringify(body) }), { params: Promise.resolve({ dealId: id }) })
}
const price = (amountMinor: string, currency: string) => ({ amountMinor, currency })
type Forecast = ReturnType<typeof price> | null
const change = (expected: Forecast, forecast: Forecast) => ({ expected, forecast })
const zero = price('0', 'USD'),
  max = price('9007199254740991', 'EUR')
async function result(r: Response, code: number, body: unknown) {
  expect(r.status).toBe(code)
  expect(r.headers.get('cache-control')).toContain('private')
  expect(r.headers.get('cache-control')).toContain('no-store')
  expect(await r.json()).toEqual(body)
}
async function fixture(stage = 'IN_PROGRESS', tenantStatus = 'ACTIVE') {
  const tenant = randomUUID(),
    assigned = randomUUID(),
    unassigned = randomUUID()
  const sales = { tenantId: tenant, userId: randomUUID() },
    boss = { tenantId: tenant, userId: randomUUID() },
    viewer = { tenantId: tenant, userId: randomUUID() }
  const mid = randomUUID(),
    bid = randomUUID(),
    vid = randomUUID()
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,$2,'Vendor','Vendor','VN','lighting','1.0',$3)",
      [tenant, 'd4-forecast-' + tenant.slice(0, 10), tenantStatus],
    )
    for (const [session, m, role] of [
      [sales, mid, 'SALES'],
      [boss, bid, 'OWNER'],
      [viewer, vid, 'VIEWER'],
    ] as const) {
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,$2,'Member')", [session.userId, session.userId + '@example.test'])
      await tx.query('INSERT INTO membership(id,tenant_id,user_id,role) VALUES($1,$2,$3,$4)', [m, tenant, session.userId, role])
    }
    await tx.query(
      "INSERT INTO deal(id,tenant_id,title,stage,amount_minor,currency,owner_membership_id,next_follow_up_on) VALUES($1,$2,'Original deal title',$3,NULL,NULL,$4,'2032-02-29')",
      [assigned, tenant, stage, mid],
    )
    await tx.query("INSERT INTO deal(id,tenant_id,title) VALUES($1,$2,'Unassigned')", [unassigned, tenant])
  })
  async function dbState() {
    return t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const row = (
        await tx.query(
          'SELECT title, stage, amount_minor::text AS amount,currency,owner_membership_id AS owner,next_follow_up_on::text AS date,closed_at::text AS closed FROM deal WHERE id=$1',
          [assigned],
        )
      ).rows[0]
      const audits = (
        await tx.query('SELECT action,actor_type,actor_id,target_type,target_id,metadata FROM audit_log WHERE tenant_id=$1 AND action=$2', [
          tenant,
          'crm.deal_forecast_updated',
        ])
      ).rows
      const side = (
        await tx.query(
          'SELECT (SELECT count(*) FROM activity WHERE tenant_id=$1)::int AS activities,(SELECT count(*) FROM task WHERE tenant_id=$1)::int AS tasks,(SELECT count(*) FROM event_outbox WHERE tenant_id=$1)::int AS events',
          [tenant],
        )
      ).rows[0]
      return { row, audits, side }
    })
  }
  return { tenant, assigned, unassigned, sales, boss, viewer, mid, dbState }
}

describe('D4-02 own open deal forecast · exact minor-unit pair, no external action', () => {
  it('round-trips the largest application-safe integer without precision loss, saves zero, changes just currency, and explicitly clears both columns', async () => {
    const f = await fixture('NEGOTIATING', 'ONBOARDING')
    currentSession.mockResolvedValue(f.sales)
    const before = await f.dbState()
    for (const [n, [expected, forecast]] of (
      [
        [null, max],
        [max, zero],
        [zero, price('0', 'JPY')],
        [price('0', 'JPY'), null],
      ] as const
    ).entries()) {
      await result(await put(f.assigned, change(expected, forecast)), 200, { forecast })
      const now = await f.dbState()
      expect(now.row).toEqual({ ...before.row, amount: forecast?.amountMinor ?? null, currency: forecast?.currency ?? null })
      expect(now.row?.date).toBe('2032-02-29')
      expect(now.side).toEqual(before.side)
      expect(now.audits).toHaveLength(n + 1)
      for (const a of now.audits) {
        expect(a).toMatchObject({
          action: 'crm.deal_forecast_updated',
          actor_type: 'USER',
          actor_id: f.sales.userId,
          target_type: 'deal',
          target_id: f.assigned,
        })
        expect(a.metadata).toMatchObject({ changed: true })
        expect(JSON.stringify(a.metadata)).not.toMatch(/"(?:amount|amountMinor|currency)"|9007199254740991|USD|JPY|EUR/)
      }
    }
  })
  it('allows an existing legacy full-width bigint to be cleared with exact expected text, without admitting any new unsafe forecast', async () => {
    const f = await fixture()
    currentSession.mockResolvedValue(f.sales)
    const legacy = price('9223372036854775807', 'EUR')
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query('UPDATE deal SET amount_minor=$1::bigint,currency=$2 WHERE id=$3', [legacy.amountMinor, legacy.currency, f.assigned])
    })
    const before = await f.dbState()
    for (const amount of ['9007199254740992', legacy.amountMinor]) {
      await result(await put(f.assigned, change(legacy, price(amount, 'EUR'))), 400, { code: 'invalid_input' })
    }
    await result(await put(f.assigned, change(price('9223372036854775806', 'EUR'), null)), 409, { code: 'conflict' })
    expect(await f.dbState()).toEqual(before)
    await result(await put(f.assigned, change(legacy, null)), 200, { forecast: null })
    expect((await f.dbState()).row).toEqual({ ...before.row, amount: null, currency: null })
  })
  it('checks both expected values, honors successful replay before stale check, and never audits unchanged or conflicting attempts', async () => {
    const f = await fixture()
    currentSession.mockResolvedValue(f.sales)
    await result(await put(f.assigned, change(null, null)), 200, { forecast: null })
    expect((await f.dbState()).audits).toHaveLength(0)
    await result(await put(f.assigned, change(null, max)), 200, { forecast: max })
    const after = await f.dbState()
    await result(await put(f.assigned, change(null, max)), 200, { forecast: max })
    for (const stale of [null, price('9223372036854775806', 'EUR'), price(max.amountMinor, 'USD')]) {
      await result(await put(f.assigned, change(stale, zero)), 409, { code: 'conflict' })
    }
    expect(await f.dbState()).toEqual(after)
  })
  it('does not allow even the tenant owner to change another assignee, unassigned, nonexistent or other-tenant prospects', async () => {
    const f = await fixture(),
      other = await fixture()
    currentSession.mockResolvedValue(f.boss)
    for (const id of [f.assigned, f.unassigned, other.assigned, randomUUID()]) {
      await result(await put(id, change(null, zero)), 404, { code: 'not_found' })
    }
    expect((await f.dbState()).audits).toHaveLength(0)
    expect((await other.dbState()).audits).toHaveLength(0)
  })
  it('requires an operating tenant, active real membership, and inquiry.reply write authority; request role cannot elevate', async () => {
    const f = await fixture(),
      other = await fixture(),
      paused = await fixture('NEW', 'SUSPENDED')
    for (const [session, id] of [
      [{ ...f.viewer, role: 'OWNER' }, f.assigned],
      [{ tenantId: f.tenant, userId: other.sales.userId }, f.assigned],
      [paused.sales, paused.assigned],
    ] as const) {
      currentSession.mockResolvedValue(session)
      await result(await put(id, change(null, zero)), 403, { code: 'forbidden' })
    }
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("UPDATE membership SET status='SUSPENDED',suspended_at=now() WHERE id=$1", [f.mid])
    })
    currentSession.mockResolvedValue(f.sales)
    await result(await put(f.assigned, change(null, zero)), 403, { code: 'forbidden' })
    expect((await f.dbState()).audits).toHaveLength(0)
  })
  it('rejects both actual edits and apparent no-ops on won/lost deals without disclosing a forecast', async () => {
    for (const stage of ['WON', 'LOST']) {
      const f = await fixture(stage)
      currentSession.mockResolvedValue(f.sales)
      const before = await f.dbState()
      for (const target of [null, max]) await result(await put(f.assigned, change(null, target)), 409, { code: 'conflict' })
      expect(await f.dbState()).toEqual(before)
    }
  })
  it('rejects unsafe numbers, malformed units or currencies, missing/extra/scope fields, and invalid origins before mutation', async () => {
    const f = await fixture()
    currentSession.mockResolvedValue(null)
    await result(await put(f.assigned, change(null, zero)), 401, { code: 'unauthenticated' })
    currentSession.mockResolvedValue(f.sales)
    for (const origin of [null, 'https://other.example.test']) await result(await put(f.assigned, change(null, zero), '', origin), 403, { code: 'forbidden' })
    for (const invalid of [0, 9223372036854776000, '01', '+1', '-1', '1.0', '1e7', ' 10', '100\n', '9223372036854775808']) {
      for (const b of [
        { expected: null, forecast: { amountMinor: invalid, currency: 'USD' } },
        { expected: { amountMinor: invalid, currency: 'USD' }, forecast: null },
      ]) {
        await result(await put(f.assigned, b), 400, { code: 'invalid_input' })
      }
    }
    for (const body of [
      { expected: null },
      { forecast: null },
      change(null, price('1', 'usd')),
      change(null, price('1', 'US')),
      change(null, price('1', 'USD\n')),
      { expected: null, forecast: { amountMinor: '1' } },
      { expected: null, forecast: { ...zero, ownerMembershipId: f.mid } },
      { ...change(null, zero), stage: 'WON' },
      { ...change(null, zero), nextFollowUpOn: null },
    ]) {
      await result(await put(f.assigned, body), 400, { code: 'invalid_input' })
    }
    await result(await put(f.assigned, change(null, zero), '?tenantId=' + f.tenant), 400, { code: 'invalid_input' })
    await result(await put('not-a-uuid', change(null, zero)), 400, { code: 'invalid_input' })
    expect((await f.dbState()).audits).toHaveLength(0)
  })
  it('rolls back the forecast pair when its audit fails and never returns DB details', async () => {
    const f = await fixture()
    currentSession.mockResolvedValue(f.sales)
    const before = await f.dbState()
    await t.admin.exec(
      `ALTER TABLE audit_log ADD CONSTRAINT fixture_d4_forecast_reject CHECK (tenant_id <> '${f.tenant}'::uuid OR action <> 'crm.deal_forecast_updated') NOT VALID`,
    )
    try {
      await result(await put(f.assigned, change(null, max)), 503, { code: 'external_unavailable' })
      expect(await f.dbState()).toEqual(before)
    } finally {
      await t.admin.exec('ALTER TABLE audit_log DROP CONSTRAINT fixture_d4_forecast_reject')
    }
  })
})
