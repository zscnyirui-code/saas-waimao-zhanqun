// A6-05 independently verifies only tenant threshold persistence, not reminder dispatch or billing.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from '../src/app/api/notifications/inquiry-escalation/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
const origin = 'https://merchant.example.test'
const endpoint = origin + '/api/notifications/inquiry-escalation'
const minutes = (remindMinutes: unknown, escalateMinutes: unknown) => ({ remindMinutes, escalateMinutes })
const send = (value: unknown, headers: Record<string, string> = {}, url = endpoint) =>
  POST(new Request(url, { method: 'POST', headers: { origin, 'content-type': 'application/json', ...headers }, body: JSON.stringify(value) }))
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

interface FixtureOptions {
  role?: 'OWNER' | 'ADMIN' | 'EDITOR' | 'VIEWER'
  suspendedTenant?: boolean
  suspendedMember?: boolean
  pref?: boolean
}
async function fixture({ role = 'OWNER', suspendedTenant = false, suspendedMember = false, pref = false }: FixtureOptions = {}) {
  const tenantId = randomUUID(),
    userId = randomUUID()
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,$2,'Business','Business','VN','lighting','1.0',$3)",
      [tenantId, 'threshold-' + tenantId.slice(0, 12), suspendedTenant ? 'SUSPENDED' : 'ACTIVE'],
    )
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,$2,'Manager')", [userId, userId + '@example.test'])
    await tx.query("INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES($1,$2,$3,$4,CASE WHEN $4='SUSPENDED' THEN now() END)", [
      tenantId,
      userId,
      role,
      suspendedMember ? 'SUSPENDED' : 'ACTIVE',
    ])
    if (pref) {
      await tx.query(
        "INSERT INTO notification_pref(tenant_id,user_id,event_type,channels,digest,quiet_start_minute,quiet_end_minute) VALUES ($1,NULL,'*',ARRAY['EMAIL'],true,1320,420)",
        [tenantId],
      )
      await tx.query(
        "INSERT INTO notification_pref(tenant_id,user_id,event_type,channels,digest) VALUES ($1,NULL,'inquiry.received',ARRAY['WEB_PUSH'],true), ($1,$2,'*',ARRAY['ZALO'],false)",
        [tenantId, userId],
      )
    }
  })
  const state = () =>
    t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const rows = await tx.query<{
        id: string
        user_id: string | null
        event_type: string
        channels: string[] | null
        digest: boolean | null
        quiet_start_minute: number | null
        quiet_end_minute: number | null
        r: number | null
        e: number | null
        updated_by: string | null
        at: string
      }>(
        `SELECT id,user_id,event_type,channels,digest,quiet_start_minute,quiet_end_minute,inquiry_remind_minutes AS r,inquiry_escalate_minutes AS e,
              updated_by,updated_at::text AS at FROM notification_pref WHERE tenant_id=$1 ORDER BY id`,
        [tenantId],
      )
      const audits = await tx.query('SELECT actor_type,actor_id,action,target_type,metadata FROM audit_log WHERE tenant_id=$1 ORDER BY created_at,id', [
        tenantId,
      ])
      const sideEffects = await tx.query(
        `SELECT
      (SELECT count(*)::int FROM notification WHERE tenant_id=$1) AS notices,
      (SELECT count(*)::int FROM notification_delivery WHERE tenant_id=$1) AS deliveries,
      (SELECT count(*)::int FROM usage_charge WHERE tenant_id=$1) AS charges,
      (SELECT count(*)::int FROM wallet_ledger WHERE tenant_id=$1) AS ledger`,
        [tenantId],
      )
      const defaults = rows.rows.filter((row) => row.user_id === null && row.event_type === '*')
      const neighbors = rows.rows.filter((row) => row.user_id !== null || row.event_type !== '*')
      return { defaults, neighbors, audits: audits.rows, sideEffects: sideEffects.rows[0] }
    })
  return { session: { tenantId, userId }, state }
}

describe('A6-05 POST /api/notifications/inquiry-escalation', () => {
  it('inserts one tenant-wide default, stamps the authenticated owner and makes retries side-effect free', async () => {
    const f = await fixture()
    currentSession.mockResolvedValue(f.session)
    const before = await f.state()
    expect(before.defaults).toEqual([])
    const first = await send(minutes(5, 30))
    expect(first.status).toBe(200)
    expect(first.headers.get('cache-control')).toContain('no-store')
    expect(await first.json()).toMatchObject({ changed: true })
    const after = await f.state()
    expect(after.defaults).toHaveLength(1)
    expect(after.defaults[0]).toMatchObject({
      r: 5,
      e: 30,
      updated_by: f.session.userId,
      channels: null,
      digest: null,
      quiet_start_minute: null,
      quiet_end_minute: null,
    })
    expect(after.audits.slice(before.audits.length)).toEqual([expect.objectContaining({ actor_type: 'USER', actor_id: f.session.userId })])
    expect(after.sideEffects).toEqual(before.sideEffects)
    expect(await (await send(minutes(5, 30))).json()).toMatchObject({ changed: false })
    expect(await f.state()).toEqual(after)
  })

  it('an administrator edits independent inclusive bounds without replacing the preference row, its sibling settings or another tenant', async () => {
    const f = await fixture({ role: 'ADMIN', pref: true }),
      other = await fixture({ pref: true })
    currentSession.mockResolvedValue(f.session)
    const before = await f.state(),
      untouched = await other.state()
    for (const [r, e] of [
      [1, 10080],
      // Owner-approved 2026-12-28 (A5): equal minutes are the inclusive bound;
      // escalation earlier than the reminder is rejected (see below).
      [1440, 1440],
    ] as const) {
      expect((await send(minutes(r, e))).status).toBe(200)
      const now = await f.state()
      expect(now.defaults).toEqual([{ ...before.defaults[0], r, e, updated_by: f.session.userId, at: expect.any(String) }])
      expect(now.neighbors).toEqual(before.neighbors)
      expect(now.sideEffects).toEqual(before.sideEffects)
    }
    expect(await other.state()).toEqual(untouched)
    // Owner-approved 2026-12-28 (A5): reverse timing must be rejected
    // server-side with a clear merchant error and leave stored settings intact.
    const settled = await f.state()
    for (const [r, e] of [
      [1440, 1],
      [45, 10],
    ] as const) {
      const rejected = await send(minutes(r, e))
      expect(rejected.status).toBe(400)
      expect(await rejected.json()).toMatchObject({ code: 'invalid_input', reason: 'escalate_before_remind' })
      expect(await f.state()).toEqual(settled)
    }
  })

  it('does not partially apply invalid or missing numbers or accept client-selected tenant, actor or event scope', async () => {
    const f = await fixture({ pref: true })
    currentSession.mockResolvedValue(f.session)
    const before = await f.state()
    for (const invalid of [
      minutes(0, 30),
      minutes(1441, 30),
      minutes(5, 0),
      minutes(5, 10081),
      minutes(1.25, 30),
      minutes(1, 2.5),
      minutes('5', 30),
      minutes(5, null),
      { remindMinutes: 5 },
      { escalateMinutes: 30 },
      [5, 30],
      { ...minutes(5, 30), tenantId: randomUUID() },
      { ...minutes(5, 30), updatedBy: randomUUID() },
      { ...minutes(5, 30), eventType: 'inquiry.received' },
    ])
      expect((await send(invalid)).status).toBe(400)
    expect((await send(minutes(5, 30), { origin: 'https://other.example.test' })).status).toBe(403)
    expect((await send(minutes(5, 30), { 'content-type': 'text/plain' })).status).toBe(415)
    expect(await f.state()).toEqual(before)
  })

  it('refuses unauthenticated, cross-tenant, inactive and insufficiently privileged users without changing settings', async () => {
    currentSession.mockResolvedValue(null)
    expect((await send(minutes(5, 30))).status).toBe(401)
    expect(getDb).not.toHaveBeenCalled()
    const source = await fixture()
    for (const opts of [{ role: 'EDITOR' }, { role: 'VIEWER' }, { role: 'ADMIN', suspendedMember: true }, { suspendedTenant: true }, {}] as const) {
      const f = await fixture(opts),
        before = await f.state()
      currentSession.mockResolvedValue(Object.keys(opts).length ? f.session : { ...f.session, userId: source.session.userId })
      expect((await send(minutes(5, 30))).status).toBe(403)
      expect(await f.state()).toEqual(before)
    }
  })

  it('concurrent identical first writes create exactly one default and one audit record', async () => {
    const f = await fixture()
    currentSession.mockResolvedValue(f.session)
    const before = await f.state()
    const results = await Promise.all([send(minutes(9, 120)), send(minutes(9, 120))])
    expect(results.map((r) => r.status)).toEqual([200, 200])
    expect((await Promise.all(results.map((r) => r.json()))).map((b) => b.changed).sort()).toEqual([false, true])
    const after = await f.state()
    expect(after.defaults).toHaveLength(1)
    expect(after.defaults[0]).toMatchObject({ r: 9, e: 120 })
    expect(after.audits).toHaveLength(before.audits.length + 1)
    expect(after.sideEffects).toEqual(before.sideEffects)
  })

  it('rolls back a preference change if its audit cannot be persisted', async () => {
    const f = await fixture({ pref: true })
    currentSession.mockResolvedValue(f.session)
    const before = await f.state()
    await t.admin.exec(`ALTER TABLE audit_log ADD CONSTRAINT test_a6_thresholds_audit CHECK (tenant_id <> '${f.session.tenantId}'::uuid) NOT VALID`)
    try {
      const failed = await send(minutes(7, 24))
      expect(failed.status).toBe(503)
      expect(await failed.json()).toEqual({ code: 'external_unavailable' })
      expect(await f.state()).toEqual(before)
    } finally {
      await t.admin.exec('ALTER TABLE audit_log DROP CONSTRAINT test_a6_thresholds_audit')
    }
  })
})
