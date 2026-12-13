// D4-02: a calendar date on an assigned deal; real migrations/roles and actual merchant HTTP entry.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PUT } from '../src/app/api/crm/deals/[dealId]/follow-up/route'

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
  const path = '/api/crm/deals/' + id + '/follow-up'
  const headers = new Headers({ 'content-type': 'application/json' })
  if (origin !== null) headers.set('origin', origin)
  return PUT(new Request(base + path + query, { method: 'PUT', headers, body: JSON.stringify(body) }), { params: Promise.resolve({ dealId: id }) })
}
const edit = (expectedNextFollowUpOn: string | null, nextFollowUpOn: string | null) => ({ expectedNextFollowUpOn, nextFollowUpOn })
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
      [tenant, 'd4-date-' + tenant.slice(0, 10), tenantStatus],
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
      "INSERT INTO deal(id,tenant_id,title,stage,amount_minor,currency,owner_membership_id,next_follow_up_on) VALUES($1,$2,'Original deal title',$3,12500,'USD',$4,NULL)",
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
        await tx.query('SELECT action,actor_type,actor_id,target_type,target_id FROM audit_log WHERE tenant_id=$1 AND action=$2', [
          tenant,
          'deal.follow_up.reschedule',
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

describe('D4-02 calendar-date rescheduling on own open deal', () => {
  it('accepts the assigned sales member, stores a leap day literally, keeps neighboring fields and creates exactly one transaction audit', async () => {
    const f = await fixture()
    currentSession.mockResolvedValue(f.sales)
    const original = await f.dbState()
    await result(await put(f.assigned, edit(null, '2032-02-29')), 200, { nextFollowUpOn: '2032-02-29', changed: true })
    await result(await put(f.assigned, edit(null, '2032-02-29')), 200, { nextFollowUpOn: '2032-02-29', changed: false })
    const now = await f.dbState()
    expect(now.row).toEqual({ ...original.row, date: '2032-02-29' })
    expect(now.side).toEqual(original.side)
    expect(now.audits).toEqual([
      { action: 'deal.follow_up.reschedule', actor_type: 'USER', actor_id: f.sales.userId, target_type: 'deal', target_id: f.assigned },
    ])
    await result(await put(f.assigned, edit('2030-01-01', null)), 409, { code: 'conflict' })
    expect(await f.dbState()).toEqual(now)
    await result(await put(f.assigned, edit('2032-02-29', null)), 200, { nextFollowUpOn: null, changed: true })
    expect((await f.dbState()).row).toEqual(original.row)
  })
  it('accepts the calendar endpoints without local timezone conversion', async () => {
    const f = await fixture('NEW', 'ONBOARDING')
    currentSession.mockResolvedValue(f.sales)
    await result(await put(f.assigned, edit(null, '0001-01-01')), 200, { nextFollowUpOn: '0001-01-01', changed: true })
    await result(await put(f.assigned, edit('0001-01-01', '9999-12-31')), 200, { nextFollowUpOn: '9999-12-31', changed: true })
    expect((await f.dbState()).row?.date).toBe('9999-12-31')
  })
  it('cannot update an unassigned, foreign, nonexistent or colleague-owned deal even as tenant owner', async () => {
    const f = await fixture(),
      other = await fixture()
    currentSession.mockResolvedValue(f.boss)
    for (const id of [f.assigned, f.unassigned, other.assigned, randomUUID()]) await result(await put(id, edit(null, '2030-01-02')), 404, { code: 'not_found' })
    expect((await f.dbState()).audits).toHaveLength(0)
  })
  it('requires real active membership and inquiry reply permission; suspended tenant or fake role cannot authorize', async () => {
    const f = await fixture(),
      other = await fixture(),
      paused = await fixture('NEW', 'SUSPENDED')
    for (const [session, id] of [
      [{ ...f.viewer, role: 'OWNER' }, f.assigned],
      [{ tenantId: f.tenant, userId: other.sales.userId }, f.assigned],
      [paused.sales, paused.assigned],
    ] as const) {
      currentSession.mockResolvedValue(session)
      await result(await put(id, edit(null, '2032-02-29')), 403, { code: 'forbidden' })
    }
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("UPDATE membership SET status='SUSPENDED',suspended_at=now() WHERE id=$1", [f.mid])
    })
    currentSession.mockResolvedValue(f.sales)
    await result(await put(f.assigned, edit(null, '2032-02-29')), 403, { code: 'forbidden' })
    expect((await f.dbState()).audits).toHaveLength(0)
  })
  it('leaves closed deals unchanged, including a request repeating an existing value', async () => {
    for (const stage of ['WON', 'LOST']) {
      const f = await fixture(stage)
      currentSession.mockResolvedValue(f.sales)
      const before = await f.dbState()
      await result(await put(f.assigned, edit(null, null)), 409, { code: 'conflict' })
      await result(await put(f.assigned, edit(null, '2030-03-02')), 409, { code: 'conflict' })
      expect(await f.dbState()).toEqual(before)
    }
  })
  it('rejects no session, missing/foreign origin, invalid date, timestamp, scope overrides, missing and extra fields', async () => {
    const f = await fixture()
    currentSession.mockResolvedValue(null)
    await result(await put(f.assigned, edit(null, null)), 401, { code: 'unauthenticated' })
    currentSession.mockResolvedValue(f.sales)
    for (const origin of [null, 'https://other.example.test']) await result(await put(f.assigned, edit(null, null), '', origin), 403, { code: 'forbidden' })
    for (const body of [
      edit(null, '2031-02-29'),
      edit(null, '0000-01-01'),
      edit('2025-04-31', null),
      edit(null, '2026-03-01T00:00:00Z'),
      { nextFollowUpOn: null },
      { expectedNextFollowUpOn: null },
      { ...edit(null, '2030-06-01'), stage: 'WON' },
      edit(null, '2030-6-01'),
    ]) {
      await result(await put(f.assigned, body), 400, { code: 'invalid_input' })
    }
    await result(await put(f.assigned, edit(null, null), '?tenantId=' + f.tenant), 400, { code: 'invalid_input' })
    await result(await put('not-a-uuid', edit(null, null)), 400, { code: 'invalid_input' })
    expect((await f.dbState()).audits).toHaveLength(0)
  })
  it('rolls back the date if its audit is rejected, without exposing the error', async () => {
    const f = await fixture()
    currentSession.mockResolvedValue(f.sales)
    const before = await f.dbState()
    await t.admin.exec(
      `ALTER TABLE audit_log ADD CONSTRAINT fixture_d4_reject_audit CHECK (tenant_id <> '${f.tenant}'::uuid OR action <> 'deal.follow_up.reschedule') NOT VALID`,
    )
    try {
      await result(await put(f.assigned, edit(null, '2030-01-01')), 503, { code: 'external_unavailable' })
      expect(await f.dbState()).toEqual(before)
    } finally {
      await t.admin.exec('ALTER TABLE audit_log DROP CONSTRAINT fixture_d4_reject_audit')
    }
  })
})
